import { CONFIG } from '../../../config/index.js';
import type { ActiveWorldPlayer } from '../../../models/types.js';
import { tribeRushAuthService } from '../../../services/AuthService.js';
import { resolvePlayerOutOfBoats } from '../../pirateBoatCollision.js';
import { isPointInsideEnclosedStructure } from '../building/BoxHutInteriorHelper.js';
import { releasePlayerFromGrabBiteCore } from '../combat/WildlifeStatusHandler.js';
import { clearPlayerInputQueue } from '../player/PlayerMovementStepHelper.js';
import type { WorldRoomContext } from '../roomContext.js';

export const SKY_WALK_GRANT = 'sky_walk';
const pending = new WeakMap<ActiveWorldPlayer, symbol>();
const REVIEW_MS = 10_000;
const radius = CONFIG.PLAYER_RADIUS;

export interface SkyWalkState {
  mode: 'rising' | 'flying' | 'landing';
  since: number;
  safeX: number;
  safeY: number;
  expiresAt: number;
  reviewAt: number;
  reviewDeadline?: number;
}

function flightEvent(p: ActiveWorldPlayer, now: number) {
  return {
    type: 'SKY_WALK_STATE', shortId: p.shortId, mode: p.skyWalk?.mode ?? 'ground',
    elapsedMs: p.skyWalk ? Math.max(0, now - p.skyWalk.since) : 0
  };
}

export function skyWalkRoster(ctx: WorldRoomContext) {
  const now = Date.now();
  return Array.from(ctx.playersById.values()).filter(p => p.skyWalk).map(p => flightEvent(p, now));
}

function publish(ctx: WorldRoomContext, p: ActiveWorldPlayer, forced = false) {
  // Public transitions identify a roster entry only. Coordinates stay in scoped snapshots.
  ctx.emitRosterEvent({ ...flightEvent(p, Date.now()), forced });
  if (p.skyWalk?.mode === 'landing' || !p.skyWalk) {
    ctx.emitPlayerEvent(p.id, { type: 'SKY_WALK_POSITION', x: p.x, y: p.y });
  }
}

function clearMotion(p: ActiveWorldPlayer) {
  clearPlayerInputQueue(p);
  p.vx = p.vy = p.kbVx = p.kbVy = p.moveX = p.moveY = 0;
  p.isSprinting = false;
}

function clearGround(ctx: WorldRoomContext, p: ActiveWorldPlayer, x: number, y: number): boolean {
  const edge = radius + 14;
  if (Math.min(x, y, CONFIG.WORLD_SIZE - x, CONFIG.WORLD_SIZE - y) < edge ||
      ctx.world.overlapsWaterOrMud(x, y, radius) || ctx.world.overlapsAnySolid(x, y, radius) ||
      isPointInsideEnclosedStructure(ctx.placedStructures, x, y, radius)) return false;
  if (ctx.placedBoats.size && resolvePlayerOutOfBoats(ctx.placedBoats.values(), x, y, null, ctx.world).collided) return false;
  for (const other of ctx.playersById.values()) {
    if (other === p || other.isDead || (other.skyWalk && other.skyWalk.mode !== 'landing') ||
        (other.worldLayer && other.worldLayer !== 'surface')) continue;
    if (Math.hypot(x - other.x, y - other.y) < 2 * radius) return false;
  }
  for (const tank of ctx.placedTanks.values()) if (Math.hypot(x - tank.x, y - tank.y) < radius + 122) return false;
  for (const viper of ctx.placedVipers.values()) if (Math.hypot(x - viper.x, y - viper.y) < radius + 108) return false;
  return true;
}

function placeOnGround(ctx: WorldRoomContext, p: ActiveWorldPlayer, state: SkyWalkState) {
  if (clearGround(ctx, p, p.x, p.y)) return;
  for (let ring = 1; ring <= 6; ring++) {
    for (let i = 0; i < 12; i++) {
      const a = (i + ring * 0.5) * Math.PI / 6;
      const x = p.x + radius * 1.5 * ring * Math.cos(a);
      const y = p.y + radius * 1.5 * ring * Math.sin(a);
      if (clearGround(ctx, p, x, y)) { p.x = x; p.y = y; return; }
    }
  }
  let x = state.safeX, y = state.safeY;
  for (let i = 0; i < 8 && !clearGround(ctx, p, x, y); i++) {
    ({ x, y } = ctx.world.getRandomSafeSpawnPosition(Array.from(ctx.playersById.values()), p.tribeId));
  }
  p.x = x;
  p.y = y;
}

export function endSkyWalk(ctx: WorldRoomContext, p: ActiveWorldPlayer, forced = true) {
  pending.delete(p);
  if (!p.skyWalk) return;
  placeOnGround(ctx, p, p.skyWalk);
  clearMotion(p);
  delete p.skyWalk;
  publish(ctx, p, forced);
}

function revoke(ctx: WorldRoomContext, p: ActiveWorldPlayer) {
  p.hasSkyWalk = false;
  endSkyWalk(ctx, p);
  ctx.emitPlayerEvent(p.id, { type: 'SKY_WALK_REVOKED' });
}

function eligible(p: ActiveWorldPlayer) {
  return p.isAdmin && !p.isDead && !p.aboardBoatId && !p.aboardTankId && !p.aboardViperId &&
    !p.seatedBenchId && !p.limitlessActive && (!p.worldLayer || p.worldLayer === 'surface');
}

async function checkGrant(p: ActiveWorldPlayer) {
  try {
    const grant = await tribeRushAuthService.verifyAdminGrantAsync(p.id, SKY_WALK_GRANT, { forceFresh: true });
    if (grant.allowed && grant.profile?.isAdmin && !grant.profile.isBanned) return grant.expiresAt ?? Infinity;
  } catch { /* Fail closed if the identity provider cannot verify the grant. */ }
  return 0;
}

export async function toggleSkyWalk(
  ctx: WorldRoomContext, id: string, active: boolean, connected: () => boolean
): Promise<{ ok: boolean; error?: string }> {
  const p = ctx.playersById.get(id);
  if (!p || !connected()) return { ok: false };
  if (!active) {
    pending.delete(p);
    if (p.skyWalk?.mode === 'flying') {
      clearMotion(p);
      placeOnGround(ctx, p, p.skyWalk);
      p.skyWalk.mode = 'landing';
      p.skyWalk.since = Date.now();
      publish(ctx, p);
    }
    return { ok: true };
  }
  if (p.skyWalk || pending.has(p)) return { ok: true };
  if (!p.isAdmin) return { ok: false, error: 'Admin access required.' };
  const token = Symbol();
  pending.set(p, token);
  const expiresAt = await checkGrant(p);
  if (pending.get(p) !== token) return { ok: false };
  pending.delete(p);
  if (!connected() || ctx.playersById.get(id) !== p) return { ok: false };
  const now = Date.now();
  if (expiresAt <= now || !p.isAdmin) {
    revoke(ctx, p);
    return { ok: false, error: 'Sky Walk grant required.' };
  }
  if (!eligible(p) || !clearGround(ctx, p, p.x, p.y)) {
    return { ok: false, error: 'Stand on clear outdoor ground and exit other stances first.' };
  }
  if (p.grabbedByAnimalId != null) releasePlayerFromGrabBiteCore(ctx, p, false, now);
  clearMotion(p);
  p.bowChargeStartedAt = undefined;
  if (!p.polearmStanceActive) p.swingUntil = 0;
  p.venomUntil = p.electrifiedUntil = p.domainParalyzedUntil = p.domainDamageAmpUntil = 0;
  p.hasSkyWalk = true;
  p.skyWalk = { mode: 'rising', since: now, safeX: p.x, safeY: p.y, expiresAt, reviewAt: now + REVIEW_MS };
  publish(ctx, p);
  return { ok: true };
}

export function stepSkyWalk(ctx: WorldRoomContext, p: ActiveWorldPlayer, now: number): boolean {
  const s = p.skyWalk;
  if (!s) return false;
  if (!p.isAdmin || !p.hasSkyWalk || now >= s.expiresAt || now >= (s.reviewDeadline ?? Infinity)) {
    revoke(ctx, p);
    return false;
  }
  if (!eligible(p)) { endSkyWalk(ctx, p); return false; }
  if (s.mode === 'landing' && now - s.since >= 1600) {
    endSkyWalk(ctx, p, false);
    return false;
  }
  if (s.mode === 'rising' && now - s.since >= 1850) {
    s.mode = 'flying';
    s.since = now;
    publish(ctx, p);
  }
  if (s.mode === 'flying' && Math.hypot(p.x - s.safeX, p.y - s.safeY) > radius * 2 &&
      clearGround(ctx, p, p.x, p.y)) { s.safeX = p.x; s.safeY = p.y; }
  if (now >= s.reviewAt && !s.reviewDeadline) {
    s.reviewDeadline = now + 5000;
    void checkGrant(p).then(expiry => {
      if (p.skyWalk !== s || ctx.playersById.get(p.id) !== p) return;
      if (expiry <= Date.now() || !p.isAdmin) { revoke(ctx, p); return; }
      s.expiresAt = expiry;
      s.reviewAt = Date.now() + REVIEW_MS;
      s.reviewDeadline = undefined;
    });
  }
  return true;
}
