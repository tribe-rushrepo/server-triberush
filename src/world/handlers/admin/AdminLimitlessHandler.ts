import { CONFIG } from '../../../config/index.js';
import type { ActiveWorldPlayer } from '../../../models/types.js';
import type { TribeRushAuthService } from '../../../services/AuthService.js';
import {
  applyLimitlessDamageToAnimal,
  applyLimitlessDamageToPlayer,
  destroyEnvironmentInLimitlessRadius,
  isPlayerProtectedByInfinity
} from './LimitlessDestructionHelper.js';
import { isSameWorldLayer } from '../../underground/UndergroundService.js';
import { isPlayerGrabbedOrParalyzed, isPlayerOnSurfaceLayer } from '../player/playerStateGuards.js';
import {
  ABILITY_COOLDOWNS_MS,
  BLUE_LEASH_RADIUS,
  DOMAIN_RADIUS,
  LIMITLESS_GRANT_KEY,
  RED_FLASH_MAX_RANGE,
  canPlayerUseLimitlessFast,
  getLimitlessCooldownMap,
  getLimitlessState,
  normalizeLimitlessAngle,
  type ActiveBlueOrb,
  type ActiveDomainExpansion,
  type ActivePurpleCast,
  type ActiveRedBlast,
  type LimitlessAbilityKey
} from './AdminLimitlessState.js';
import type { WorldRoomContext } from '../roomContext.js';

export { LIMITLESS_GRANT_KEY, canPlayerUseLimitlessFast, type LimitlessAbilityKey } from './AdminLimitlessState.js';
export { applyLimitlessInfinityMovement, stepAdminLimitlessWorldCore } from './AdminLimitlessStep.js';

function stripLimitlessRevoked(ctx: WorldRoomContext, player: ActiveWorldPlayer, reason: string): void {
  player.hasLimitless = false;
  clearLimitlessStateForPlayer(ctx, player, true);
  console.warn(
    `[TRIBERUSH-SECURITY-ALERT] Limitless denied/revoked player=${player.id}(${player.username}) reason=${reason}`
  );
}

export function clearLimitlessStateForPlayer(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer,
  revoked = false
): void {
  const st = getLimitlessState(ctx);
  const wasActive = Boolean(player.limitlessActive || player.infinityActive);
  player.limitlessActive = false;
  player.infinityActive = false;
  player.limitlessCastLockUntil = 0;

  st.blueOrbs = st.blueOrbs.filter((b) => b.ownerId !== player.id);
  st.redBlasts = st.redBlasts.filter((r) => r.ownerId !== player.id);
  st.purpleCasts = st.purpleCasts.filter((p) => p.ownerId !== player.id);
  st.unlimitedNukes = st.unlimitedNukes.filter((n) => n.ownerId !== player.id);
  st.redFlashes = st.redFlashes.filter((rf) => rf.ownerId !== player.id);

  const hadDomain = st.domains.some((d) => d.ownerId === player.id);
  if (hadDomain) {
    st.domains = st.domains.filter((d) => d.ownerId !== player.id);
    for (const p of ctx.playersById.values()) {
      p.domainParalyzedUntil = 0;
      p.domainDamageAmpUntil = 0;
    }
    for (const a of ctx.animalService.animals) {
      a.domainParalyzedUntil = 0;
      a.domainDamageAmpUntil = 0;
    }
    ctx.broadcastProximityEvent(player.x, player.y, {
      type: 'LIMITLESS_FX',
      kind: 'domain_end',
      casterShortId: player.shortId
    });
  }

  if (wasActive || revoked) {
    ctx.emitPlayerEvent(player.id, {
      type: 'LIMITLESS_STANCE',
      shortId: player.shortId,
      active: false,
      infinityActive: false,
      revoked
    });
    ctx.emitRosterEvent({
      type: 'LIMITLESS_INFINITY_SYNC',
      shortId: player.shortId,
      infinityActive: false
    });
  }
}

/**
 * Toggle Limitless Mode ON/OFF with live Zero-Trust Supabase verification.
 * Disguised appearance: switching ON swaps ONLY the admin's local hotbar — their marble looks 100% normal!
 */
export async function handleToggleLimitlessAsync(params: {
  ctx: WorldRoomContext;
  playerId: string;
  authService: TribeRushAuthService;
  explicitActive?: boolean;
}): Promise<{ ok: boolean; active?: boolean }> {
  const { ctx, playerId, authService, explicitActive } = params;
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead || player.skyWalk) return { ok: false };
  if (!player.isAdmin) return { ok: false };

  if (!canPlayerUseLimitlessFast(player)) {
    const liveCheck = await authService.verifyAdminGrantAsync(playerId, LIMITLESS_GRANT_KEY, { forceFresh: true });
    if (ctx.playersById.get(playerId) !== player || player.isDead || player.skyWalk) return { ok: false };
    if (!liveCheck.allowed) {
      console.warn(
        `[TRIBERUSH-SECURITY-ALERT] Unauthorized LIMITLESS_TOGGLE player=${player.id}(${player.username}) reason=${liveCheck.reason || 'denied'}`
      );
      if (liveCheck.profile?.isAdmin) {
        const msg =
          liveCheck.reason?.startsWith('db_error:')
            ? `Limitless DB check failed (${liveCheck.reason}) — verify triberush_admin_grants & SUPABASE_SERVICE_ROLE_KEY`
            : 'Limitless grant row not found in public.triberush_admin_grants for your account';
        ctx.emitPlayerEvent(player.id, { type: 'ACTION_NOTICE', message: msg });
      }
      return { ok: false };
    }
    player.isAdmin = true;
    player.hasLimitless = true;
  } else {
    const liveCheck = await authService.verifyAdminGrantAsync(playerId, LIMITLESS_GRANT_KEY, { forceFresh: true });
    if (ctx.playersById.get(playerId) !== player || player.isDead || player.skyWalk) return { ok: false };
    if (!liveCheck.allowed) {
      stripLimitlessRevoked(ctx, player, 'grant_revoked_live');
      return { ok: false };
    }
  }

  const nextActive = typeof explicitActive === 'boolean' ? explicitActive : !Boolean(player.limitlessActive);
  if (!nextActive) {
    clearLimitlessStateForPlayer(ctx, player, false);
    return { ok: true, active: false };
  }

  // Mutual exclusivity: activating Limitless automatically dismisses Cryo Polearm stance
  if (player.polearmStanceActive) {
    player.polearmStanceActive = false;
    player.polearmComboStage = 0;
    ctx.emitRosterEvent({
      type: 'PLAYER_POLEARM_STANCE',
      shortId: player.shortId,
      active: false
    });
  }

  player.limitlessActive = true;
  ctx.emitPlayerEvent(player.id, {
    type: 'LIMITLESS_STANCE',
    shortId: player.shortId,
    active: true,
    infinityActive: Boolean(player.infinityActive),
    revoked: false
  });
  return { ok: true, active: true };
}

/**
 * Basic Attack (LMB / Space / STRIKE): 3-Hit Cursed-Energy Air-Impact Strike (Silent, zero chant).
 */
export function handleLimitlessBasicCore(
  ctx: WorldRoomContext,
  playerId: string,
  angle?: number
): { ok: boolean; swingHand?: 0 | 1; durationMs?: number } | null {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead || player.skyWalk || !canPlayerUseLimitlessFast(player) || !player.limitlessActive) {
    return null;
  }
  const now = Date.now();
  if (player.aboardTankId || player.aboardViperId || isPlayerGrabbedOrParalyzed(player, now)) return { ok: false };
  if (now < (player.limitlessCastLockUntil || 0)) return { ok: false };
  if (now - (player.limitlessLastBasicAt || 0) < 235) return { ok: false };

  const combo: 1 | 2 | 3 =
    now - (player.limitlessLastBasicAt || 0) < 880
      ? ((((player.limitlessBasicCombo || 0) % 3) + 1) as 1 | 2 | 3)
      : 1;
  player.limitlessBasicCombo = combo;
  player.limitlessLastBasicAt = now;
  player.angle = normalizeLimitlessAngle(angle, player.angle);
  player.lastSwingAt = now;
  player.swingHand = (combo % 2 === 1 ? 1 : 0) as 0 | 1;
  player.swingUntil = now + (combo === 3 ? 300 : 220);

  const heavy = combo === 3;
  const dx = Math.cos(player.angle);
  const dy = Math.sin(player.angle);
  const impactX = player.x + dx * (heavy ? 54 : 46);
  const impactY = player.y + dy * (heavy ? 54 : 46);
  const hitRange = heavy ? 166 : 126;
  const coneCos = heavy ? 0.32 : 0.4;
  const dmg = heavy ? 46 : combo === 2 ? 28 : 24;
  const kb = heavy ? 560 : 310;

  let landed = false;
  const nearbyPlayers = ctx.spatialGrid.queryNearby(player.x, player.y, hitRange + CONFIG.PLAYER_RADIUS * 2);
  for (let i = 0; i < nearbyPlayers.length; i++) {
    const t = nearbyPlayers[i];
    if (t.id === player.id || t.isDead || t.skyWalk || !isSameWorldLayer(player, t)) continue;
    const rx = t.x - player.x;
    const ry = t.y - player.y;
    const d = Math.hypot(rx, ry) || 1;
    if (d <= hitRange && ((rx / d) * dx + (ry / d) * dy >= coneCos || d < 48)) {
      if (
        applyLimitlessDamageToPlayer({
          ctx,
          actor: player,
          target: t,
          damage: dmg,
          kbVx: dx * kb,
          kbVy: dy * kb,
          weaponId: 'limitless_basic',
          weaponLabel: 'Limitless Air Strike',
          now
        })
      ) {
        landed = true;
      }
    }
  }

  if (isPlayerOnSurfaceLayer(player)) {
    const nearbyAnimals = ctx.animalService.queryNearby(player.x, player.y, hitRange + 28);
    for (let i = 0; i < nearbyAnimals.length; i++) {
      const a = nearbyAnimals[i];
      if (a.isDead) continue;
      const rx = a.x - player.x;
      const ry = a.y - player.y;
      const d = Math.hypot(rx, ry) || 1;
      if (d <= hitRange + a.radius && ((rx / d) * dx + (ry / d) * dy >= coneCos || d < 48)) {
        if (
          applyLimitlessDamageToAnimal({
            ctx,
            actor: player,
            animal: a,
            damage: dmg,
            kbVx: dx * kb,
            kbVy: dy * kb,
            weaponId: 'limitless_basic',
            now
          })
        ) {
          landed = true;
        }
      }
    }

    const envHits = destroyEnvironmentInLimitlessRadius({
      ctx,
      actor: player,
      cx: impactX + dx * 20,
      cy: impactY + dy * 20,
      radius: heavy ? 78 : 54,
      dmg: heavy ? 55 : 28,
      now,
      maxOps: 14
    });
    if (envHits > 0) landed = true;
  }

  ctx.broadcastProximityEvent(player.x, player.y, {
    type: 'LIMITLESS_FX',
    kind: 'basic',
    casterShortId: player.shortId,
    x: Math.round(impactX * 10) / 10,
    y: Math.round(impactY * 10) / 10,
    angle: Number(player.angle.toFixed(4)),
    combo,
    landed
  });

  return { ok: true, swingHand: player.swingHand, durationMs: heavy ? 300 : 220 };
}

/**
 * Cast [1] Blue, [2] Red, [3] Purple, [4] Infinity, or [5] Domain Expansion: Unlimited Void.
 */
export async function handleLimitlessCastAsync(params: {
  ctx: WorldRoomContext;
  playerId: string;
  authService: TribeRushAuthService;
  ability: LimitlessAbilityKey;
  angle?: number;
  targetX?: number;
  targetY?: number;
}): Promise<{ ok: boolean; error?: string }> {
  const { ctx, playerId, authService, ability } = params;
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead || player.skyWalk || !player.limitlessActive || !canPlayerUseLimitlessFast(player)) {
    return { ok: false };
  }
  if (player.aboardTankId || player.aboardViperId || isPlayerGrabbedOrParalyzed(player)) {
    return { ok: false };
  }

  const live = await authService.verifyAdminGrantAsync(playerId, LIMITLESS_GRANT_KEY);
  if (ctx.playersById.get(playerId) !== player || player.isDead || player.skyWalk || !player.limitlessActive) return { ok: false };
  if (player.aboardTankId || player.aboardViperId || isPlayerGrabbedOrParalyzed(player)) return { ok: false };
  if (!live.allowed) {
    stripLimitlessRevoked(ctx, player, `revoked_on_${ability}`);
    return { ok: false };
  }

  const st = getLimitlessState(ctx);
  const now = Date.now();

  if (ability === 'infinity') {
    player.infinityActive = !Boolean(player.infinityActive);
    ctx.emitPlayerEvent(player.id, {
      type: 'LIMITLESS_STANCE',
      shortId: player.shortId,
      active: true,
      infinityActive: player.infinityActive,
      revoked: false
    });
    ctx.emitRosterEvent({
      type: 'LIMITLESS_INFINITY_SYNC',
      shortId: player.shortId,
      infinityActive: player.infinityActive
    });
    return { ok: true };
  }

  if (now < (player.limitlessCastLockUntil || 0)) return { ok: false };
  const cds = getLimitlessCooldownMap(st, player.id);
  if (now < (cds[ability] || 0)) return { ok: false };

  const ang = normalizeLimitlessAngle(params.angle, player.angle);
  player.angle = ang;
  const id = st.seqId++;

  if (ability === 'blue') {
    const rawTx =
      typeof params.targetX === 'number' && Number.isFinite(params.targetX)
        ? params.targetX
        : player.x + Math.cos(ang) * 200;
    const rawTy =
      typeof params.targetY === 'number' && Number.isFinite(params.targetY)
        ? params.targetY
        : player.y + Math.sin(ang) * 200;
    const dx = rawTx - player.x;
    const dy = rawTy - player.y;
    const dist = Math.hypot(dx, dy) || 1;
    const clamped = Math.min(BLUE_LEASH_RADIUS, Math.max(90, dist));
    const tx = player.x + (dx / dist) * clamped;
    const ty = player.y + (dy / dist) * clamped;

    cds.blue = now + ABILITY_COOLDOWNS_MS.blue;
    player.limitlessCastLockUntil = now + 680;
    const orb: ActiveBlueOrb = {
      id,
      ownerId: player.id,
      ownerShortId: player.shortId,
      x: player.x + Math.cos(ang) * 44,
      y: player.y + Math.sin(ang) * 44,
      tx,
      ty,
      vx: 0,
      vy: 0,
      bornAt: now,
      igniteAt: now + 650,
      endAt: now + 5200,
      lastTickAt: now + 650,
      lastBroadcastAt: now
    };
    st.blueOrbs.push(orb);
    ctx.broadcastProximityEvent(player.x, player.y, {
      type: 'LIMITLESS_FX',
      kind: 'blue_cast',
      id,
      casterShortId: player.shortId,
      x: Math.round(orb.x),
      y: Math.round(orb.y),
      tx: Math.round(tx),
      ty: Math.round(ty),
      angle: Number(ang.toFixed(4)),
      durationMs: 5200
    });
    return { ok: true };
  }

  if (ability === 'red') {
    cds.red = now + ABILITY_COOLDOWNS_MS.red;
    player.limitlessCastLockUntil = now + 540;
    const blast: ActiveRedBlast = {
      id,
      ownerId: player.id,
      ownerShortId: player.shortId,
      stage: 'charge',
      angle: ang,
      x: player.x + Math.cos(ang) * 34,
      y: player.y + Math.sin(ang) * 34,
      bornAt: now,
      fireAt: now + 460,
      travelDist: 0,
      maxDist: 760
    };
    st.redBlasts.push(blast);
    ctx.broadcastProximityEvent(player.x, player.y, {
      type: 'LIMITLESS_FX',
      kind: 'red_charge',
      id,
      casterShortId: player.shortId,
      x: Math.round(blast.x),
      y: Math.round(blast.y),
      angle: Number(ang.toFixed(4))
    });
    return { ok: true };
  }

  if (ability === 'purple') {
    cds.purple = now + ABILITY_COOLDOWNS_MS.purple;
    player.limitlessCastLockUntil = now + 3200;
    const rawAimDist =
      typeof params.targetX === 'number' &&
      Number.isFinite(params.targetX) &&
      typeof params.targetY === 'number' &&
      Number.isFinite(params.targetY)
        ? Math.hypot(params.targetX - player.x, params.targetY - player.y)
        : 640;
    const clampedMaxDist = Math.round(Math.max(360, Math.min(780, rawAimDist)));
    const cast: ActivePurpleCast = {
      id,
      ownerId: player.id,
      ownerShortId: player.shortId,
      angle: ang,
      bornAt: now,
      releaseAt: now + 3050,
      released: false,
      orbX: player.x,
      orbY: player.y,
      travelDist: 0,
      maxDist: clampedMaxDist,
      lastDestructAt: 0
    };
    st.purpleCasts.push(cast);
    ctx.broadcastProximityEvent(player.x, player.y, {
      type: 'LIMITLESS_FX',
      kind: 'purple_start',
      id,
      casterShortId: player.shortId,
      x: Math.round(player.x),
      y: Math.round(player.y),
      angle: Number(ang.toFixed(4)),
      maxDist: clampedMaxDist
    });
    return { ok: true };
  }

  if (st.domains.some((d) => d.ownerId === player.id)) return { ok: false };
  cds.domain = now + ABILITY_COOLDOWNS_MS.domain;
  player.limitlessCastLockUntil = now + 3400;
  const dom: ActiveDomainExpansion = {
    id,
    ownerId: player.id,
    ownerShortId: player.shortId,
    originX: player.x,
    originY: player.y,
    bornAt: now,
    activeAt: now + 3350,
    endAt: now + 13350,
    lastTickAt: now + 3350
  };
  st.domains.push(dom);
  ctx.broadcastProximityEvent(player.x, player.y, {
    type: 'LIMITLESS_FX',
    kind: 'domain_start',
    id,
    casterShortId: player.shortId,
    x: Math.round(player.x),
    y: Math.round(player.y),
    radius: DOMAIN_RADIUS
  });
  return { ok: true };
}

/**
 * Live 15Hz cursor / touch-drag steering for active Lapse: BLUE orbs (strictly server-leashed <= 480px).
 */
export function handleLimitlessBlueSteerCore(
  ctx: WorldRoomContext,
  playerId: string,
  targetX: number,
  targetY: number
): void {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead || player.skyWalk || !player.limitlessActive || !canPlayerUseLimitlessFast(player)) return;
  if (!Number.isFinite(targetX) || !Number.isFinite(targetY)) return;
  const st = getLimitlessState(ctx);
  if (st.redBlasts.some((r) => r.ownerId === playerId)) return;

  const dx = targetX - player.x;
  const dy = targetY - player.y;
  const dist = Math.hypot(dx, dy) || 1;
  const clamped = Math.min(BLUE_LEASH_RADIUS, dist);
  const tx = player.x + (dx / dist) * clamped;
  const ty = player.y + (dy / dist) * clamped;

  for (const orb of st.blueOrbs) {
    if (orb.ownerId !== playerId) continue;
    orb.tx = tx;
    orb.ty = ty;
  }
}

/**
 * [6] RED/FLASH: Target ANY alive non-ally Enemy Player OR Wild Animal (<= 760px) ->
 * Hyper-speed Red Loop-Around -> Back Explosion -> Black Flash 1-Hit Obliteration Cutscene!
 */
export async function handleLimitlessRedFlashAsync(params: {
  ctx: WorldRoomContext;
  playerId: string;
  authService: TribeRushAuthService;
  targetKind: 'player' | 'animal';
  targetId: number;
}): Promise<{ ok: boolean; error?: string }> {
  const { ctx, playerId, authService, targetKind, targetId } = params;
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead || player.skyWalk || !player.limitlessActive || !canPlayerUseLimitlessFast(player)) {
    return { ok: false };
  }
  if (player.aboardTankId || player.aboardViperId || isPlayerGrabbedOrParalyzed(player)) {
    return { ok: false };
  }
  const live = await authService.verifyAdminGrantAsync(playerId, LIMITLESS_GRANT_KEY);
  if (ctx.playersById.get(playerId) !== player || player.isDead || player.skyWalk || !player.limitlessActive) return { ok: false };
  if (player.aboardTankId || player.aboardViperId || isPlayerGrabbedOrParalyzed(player)) return { ok: false };
  if (!live.allowed) {
    stripLimitlessRevoked(ctx, player, 'revoked_on_redflash');
    return { ok: false };
  }

  const st = getLimitlessState(ctx);
  const now = Date.now();
  if (now < (player.limitlessCastLockUntil || 0)) return { ok: false };
  const cds = getLimitlessCooldownMap(st, player.id);
  if (now < (cds.redflash || 0)) return { ok: false };
  if (st.redFlashes.some((rf) => rf.ownerId === player.id)) return { ok: false };

  let tx = 0;
  let ty = 0;
  let targetName = 'Target';
  let resolvedTargetId: string | number = targetId;

  if (targetKind === 'player') {
    const target = ctx.playersByShortId.get(targetId);
    if (!target || target.isDead || target.id === player.id) return { ok: false, error: 'Target player unavailable.' };
    if (!isSameWorldLayer(player, target)) return { ok: false, error: 'Target is on a different layer.' };
    if ((target.isAirborneInViper || target.skyWalk) || now < target.spawnProtectedUntil || isPlayerProtectedByInfinity(target)) {
      return { ok: false, error: 'Target is protected.' };
    }
    if (ctx.tribeManager.areAllies(player, target)) return { ok: false, error: 'Cannot Red/Flash a Tribe ally.' };
    if (Math.hypot(target.x - player.x, target.y - player.y) > RED_FLASH_MAX_RANGE) {
      return { ok: false, error: 'Target is out of Red/Flash range.' };
    }
    tx = target.x;
    ty = target.y;
    targetName = target.username;
    resolvedTargetId = target.id;
  } else {
    if (!isPlayerOnSurfaceLayer(player)) return { ok: false, error: 'No wildlife targets underground.' };
    const animal = ctx.animalService.animalsById.get(targetId);
    if (!animal || animal.isDead || animal.isHiddenByCycle) return { ok: false, error: 'Target animal unavailable.' };
    if (Math.hypot(animal.x - player.x, animal.y - player.y) > RED_FLASH_MAX_RANGE) {
      return { ok: false, error: 'Target is out of Red/Flash range.' };
    }
    tx = animal.x;
    ty = animal.y;
    targetName = animal.kind;
    resolvedTargetId = animal.id;
  }

  const dx = tx - player.x;
  const dy = ty - player.y;
  const d = Math.hypot(dx, dy) || 1;
  const ux = dx / d;
  const uy = dy / d;
  const px = -uy;
  const py = ux;

  const p0x = player.x + ux * 34;
  const p0y = player.y + uy * 34;
  const p1x = tx + ux * 145 + px * 210;
  const p1y = ty + uy * 145 + py * 210;
  const p2x = tx + ux * 280 - px * 80;
  const p2y = ty + uy * 280 - py * 80;
  const p3x = tx + ux * 36;
  const p3y = ty + uy * 36;
  const meetSafe = ctx.world.resolvePlayerPosition(tx - ux * 114, ty - uy * 114, CONFIG.PLAYER_RADIUS);
  const impactX = meetSafe.x + ux * 36;
  const impactY = meetSafe.y + uy * 36;

  cds.redflash = now + ABILITY_COOLDOWNS_MS.redflash;
  player.limitlessCastLockUntil = now + 3400;
  player.angle = Math.atan2(uy, ux);

  const id = st.seqId++;
  st.redFlashes.push({
    id,
    ownerId: player.id,
    ownerShortId: player.shortId,
    targetKind,
    targetId: resolvedTargetId,
    tStartX: tx,
    tStartY: ty,
    ux,
    uy,
    p3x,
    p3y,
    meetX: meetSafe.x,
    meetY: meetSafe.y,
    impactX,
    impactY,
    bornAt: now,
    gojoMoved: false,
    detonatedBack: false,
    executedKill: false
  });

  ctx.broadcastProximityEvent(tx, ty, {
    type: 'LIMITLESS_FX',
    kind: 'redflash_start',
    id,
    casterShortId: player.shortId,
    targetKind,
    targetShortId: targetId,
    targetName,
    p0x: Math.round(p0x),
    p0y: Math.round(p0y),
    p1x: Math.round(p1x),
    p1y: Math.round(p1y),
    p2x: Math.round(p2x),
    p2y: Math.round(p2y),
    p3x: Math.round(p3x),
    p3y: Math.round(p3y),
    meetX: Math.round(meetSafe.x),
    meetY: Math.round(meetSafe.y),
    impactX: Math.round(impactX),
    impactY: Math.round(impactY),
    tStartX: Math.round(tx),
    tStartY: Math.round(ty),
    ux: Number(ux.toFixed(4)),
    uy: Number(uy.toFixed(4))
  });
  return { ok: true };
}
