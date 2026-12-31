import { CONFIG } from '../../../config/index.js';
import type { ActiveWorldPlayer } from '../../../models/types.js';
import type { TribeRushAuthService } from '../../../services/AuthService.js';
import { getEffectiveStructureTiles } from '../building/BenchAndFloorHandler.js';
import { clearSeatedBenchForPlayer } from '../building/BenchAndFloorHandler.js';
import {
  applyLimitlessDamageToAnimal,
  buildLimitlessCombatCallbacks,
  emitInfinityDeflectFx,
  isOwnProtectedBuild,
  isPlayerProtectedByInfinity
} from './LimitlessDestructionHelper.js';
import { isDeerProtectedFromAttacker } from '../../animals/biomeWildlifeCatalog.js';
import { isSameWorldLayer } from '../../underground/UndergroundService.js';
import { isPlayerGrabbedOrParalyzed, isPlayerOnSurfaceLayer } from '../player/playerStateGuards.js';
import {
  findElevatedWatchtowerForPoint,
  getClosedWallGateHalfExtents,
  getWallHalfExtents,
  segmentIntersectsAabb
} from '../building/StructureWallOcclusionHelper.js';
import { damageCompletedBuildingCore, damageWallOrBuildingCore, findFirstHostileRoofHitAlongRay } from '../building/StructuralBuildingDamageHandler.js';
import type { WorldRoomContext } from '../roomContext.js';

export const BARRETT_M82_GRANT_KEY = 'weapon_barrett_m82a1';
export const BARRETT_ITEM_ID = 'barrett_m82a1';
export const BARRETT_MAG_SIZE = 10;
export const BARRETT_FIRE_COOLDOWN_MS = 560;
export const BARRETT_RELOAD_MS = 3350;
export const BARRETT_HIP_RANGE = 1100;
export const BARRETT_ADS_RANGE = 1780;

export function isBarrettAlias(token: string): boolean {
  const clean = token.trim().toLowerCase();
  return clean === 'm82' || clean === 'barrett_m82a1' || clean === 'barrett';
}

export function playerHasBarrettInInventory(player: ActiveWorldPlayer): boolean {
  for (let i = 0; i < player.unlockedSlots; i++) {
    if (player.inventory[i]?.itemId === BARRETT_ITEM_ID) return true;
  }
  return false;
}

export function stripUnauthorizedBarrettFromInventory(player: ActiveWorldPlayer): boolean {
  if (player.isAdmin && player.hasAdminBarrettM82) return false;
  let stripped = false;
  for (let i = 0; i < player.inventory.length; i++) {
    if (player.inventory[i]?.itemId === BARRETT_ITEM_ID) {
      player.inventory[i] = null;
      stripped = true;
    }
  }
  if (stripped) {
    player.m82Ammo = 0;
    player.m82ReloadingUntil = 0;
    player.inventoryDirty = true;
  }
  return stripped;
}

function stripBarrettRevoked(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer,
  reason: string
): void {
  player.hasAdminBarrettM82 = false;
  stripUnauthorizedBarrettFromInventory(player);
  ctx.syncPlayerInventory(player);
  console.warn(
    `[TRIBERUSH-SECURITY-ALERT] Barrett M82A1 denied/revoked player=${player.id}(${player.username}) reason=${reason}`
  );
}

function normalizeAngle(angle: number | undefined, fallback: number): number {
  if (typeof angle !== 'number' || !Number.isFinite(angle)) return fallback;
  let a = angle % (Math.PI * 2);
  if (a > Math.PI) a -= Math.PI * 2;
  if (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function segmentToCircleT(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  radius: number
): number | null {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(ax - cx, ay - cy) <= radius ? 0 : null;
  const t = Math.max(0, Math.min(1, ((cx - ax) * dx + (cy - ay) * dy) / lenSq));
  const px = ax + dx * t;
  const py = ay + dy * t;
  return (px - cx) * (px - cx) + (py - cy) * (py - cy) <= radius * radius ? t : null;
}

function collectRecipientsNearPoints(
  ctx: WorldRoomContext,
  alwaysIncludeId: string | null,
  points: ReadonlyArray<{ x: number; y: number; r: number }>
): string[] {
  const out: string[] = [];
  for (const p of ctx.playersById.values()) {
    if (alwaysIncludeId && p.id === alwaysIncludeId) {
      out.push(p.id);
      continue;
    }
    for (let i = 0; i < points.length; i++) {
      const pt = points[i];
      const dx = p.x - pt.x;
      const dy = p.y - pt.y;
      if (dx * dx + dy * dy <= pt.r * pt.r) {
        out.push(p.id);
        break;
      }
    }
  }
  return out;
}

/**
 * Handles `/give m82` (or `/give barrett_m82a1`) with Zero-Trust live SQL grant check.
 * Places 1x Barrett M82A1 into the first open Hotbar/Inventory slot (zero custom UI!).
 */
export async function handleAdminGiveBarrettAsync(params: {
  ctx: WorldRoomContext;
  actor: ActiveWorldPlayer;
  target: ActiveWorldPlayer;
  authService: TribeRushAuthService;
  now?: number;
}): Promise<{ ok: boolean; slotIndex?: number; error?: string }> {
  const { ctx, actor, target, authService } = params;
  const now = params.now ?? Date.now();
  if (!actor.isAdmin) return { ok: false, error: 'Unauthorized.' };

  const actorGrant = await authService.verifyAdminGrantAsync(actor.id, BARRETT_M82_GRANT_KEY, {
    forceFresh: true
  });
  if (!actorGrant.allowed) {
    stripBarrettRevoked(ctx, actor, actorGrant.reason || 'no_grant_row');
    ctx.emitPlayerEvent(actor.id, {
      type: 'ACTION_NOTICE',
      message: 'Barrett M82A1 requires an active Admin SQL grant (weapon_barrett_m82a1).'
    });
    return { ok: false, error: 'Missing Barrett SQL grant.' };
  }
  actor.hasAdminBarrettM82 = true;

  if (target.id !== actor.id) {
    if (!target.isAdmin) {
      ctx.emitPlayerEvent(actor.id, {
        type: 'ACTION_NOTICE',
        message: 'Cannot give Barrett M82A1 to a non-admin player.'
      });
      return { ok: false, error: 'Target is not an admin.' };
    }
    const targetGrant = await authService.verifyAdminGrantAsync(target.id, BARRETT_M82_GRANT_KEY, {
      forceFresh: true
    });
    if (!targetGrant.allowed) {
      ctx.emitPlayerEvent(actor.id, {
        type: 'ACTION_NOTICE',
        message: `${target.username} does not hold the weapon_barrett_m82a1 SQL grant.`
      });
      return { ok: false, error: 'Target lacks Barrett SQL grant.' };
    }
    target.hasAdminBarrettM82 = true;
  }

  if (target.isDead) {
    ctx.emitPlayerEvent(actor.id, {
      type: 'ACTION_NOTICE',
      message: `Cannot /give m82 while ${target.username} is dead.`
    });
    return { ok: false, error: 'Target is dead.' };
  }

  if (playerHasBarrettInInventory(target)) {
    target.m82Ammo = BARRETT_MAG_SIZE;
    target.m82ReloadingUntil = 0;
    ctx.emitPlayerEvent(actor.id, {
      type: 'ACTION_NOTICE',
      message: `${target.username} already holds Barrett M82A1 (mag topped to 10/10).`,
      x: Math.round(actor.x),
      y: Math.round(actor.y)
    });
    return { ok: true };
  }

  let openSlot = -1;
  for (let i = 0; i < target.unlockedSlots; i++) {
    if (!target.inventory[i]) {
      openSlot = i;
      break;
    }
  }
  if (openSlot < 0) {
    ctx.emitPlayerEvent(actor.id, {
      type: 'ACTION_NOTICE',
      message: `${target.username}'s inventory is full. Free a slot first.`
    });
    return { ok: false, error: 'Inventory full.' };
  }

  target.inventory[openSlot] = { itemId: BARRETT_ITEM_ID, count: 1 };
  target.m82Ammo = BARRETT_MAG_SIZE;
  target.m82ReloadingUntil = 0;
  target.urgentInventorySaveAt = now + 1500;
  ctx.syncPlayerInventory(target);

  console.log(
    `[TRIBERUSH-ADMIN-AUDIT] GIVE_M82 actor=${actor.id}(${actor.username}) -> target=${target.id}(${target.username}) slot=${openSlot + 1}`
  );
  ctx.emitPlayerEvent(actor.id, {
    type: 'ACTION_NOTICE',
    message: `Gave Barrett M82A1 to ${target.username} (Slot ${openSlot + 1})`,
    x: Math.round(actor.x),
    y: Math.round(actor.y)
  });
  if (target.id !== actor.id) {
    ctx.emitPlayerEvent(target.id, {
      type: 'ACTION_NOTICE',
      message: `Received Barrett M82A1 (Slot ${openSlot + 1})`,
      x: Math.round(target.x),
      y: Math.round(target.y)
    });
  }
  return { ok: true, slotIndex: openSlot };
}

function finalizeElapsedReload(player: ActiveWorldPlayer, now: number): void {
  if (player.m82ReloadingUntil && now >= player.m82ReloadingUntil) {
    player.m82Ammo = BARRETT_MAG_SIZE;
    player.m82ReloadingUntil = 0;
  }
}

export async function handleBarrettReloadAsync(params: {
  ctx: WorldRoomContext;
  playerId: string;
  authService: TribeRushAuthService;
  now?: number;
}): Promise<{ ok: boolean; durationMs?: number; error?: string }> {
  const { ctx, playerId, authService } = params;
  const now = params.now ?? Date.now();
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead || player.skyWalk || player.aboardTankId || player.aboardViperId) return { ok: false };
  if (player.inventory[player.activeSlot]?.itemId !== BARRETT_ITEM_ID) return { ok: false };

  const live = await authService.verifyAdminGrantAsync(playerId, BARRETT_M82_GRANT_KEY);
  if (ctx.playersById.get(playerId) !== player || player.isDead || player.skyWalk || player.inventory[player.activeSlot]?.itemId !== BARRETT_ITEM_ID) return { ok: false };
  if (!live.allowed) {
    stripBarrettRevoked(ctx, player, live.reason || 'revoked_on_reload');
    return { ok: false, error: 'Barrett M82A1 grant revoked.' };
  }

  finalizeElapsedReload(player, now);
  if (player.m82ReloadingUntil && now < player.m82ReloadingUntil) return { ok: false };
  const currentAmmo = typeof player.m82Ammo === 'number' ? player.m82Ammo : BARRETT_MAG_SIZE;
  if (currentAmmo >= BARRETT_MAG_SIZE) return { ok: false };

  player.m82ReloadingUntil = now + BARRETT_RELOAD_MS;
  const recipients = collectRecipientsNearPoints(ctx, player.id, [
    { x: player.x, y: player.y, r: 760 }
  ]);
  ctx.emitPlayersEvent(recipients, {
    type: 'M82_RELOAD_FX',
    shooterShortId: player.shortId,
    x: Math.round(player.x),
    y: Math.round(player.y),
    durationMs: BARRETT_RELOAD_MS
  });
  return { ok: true, durationMs: BARRETT_RELOAD_MS };
}

export async function handleBarrettFireAsync(params: {
  ctx: WorldRoomContext;
  playerId: string;
  authService: TribeRushAuthService;
  angle?: number;
  isAds?: boolean;
  now?: number;
}): Promise<{ ok: boolean; ammo?: number; hitKind?: string; error?: string }> {
  const { ctx, playerId, authService } = params;
  const now = params.now ?? Date.now();
  const isAds = Boolean(params.isAds);
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead || player.skyWalk || player.aboardTankId || player.aboardViperId) return { ok: false };
  if (isPlayerGrabbedOrParalyzed(player, now)) return { ok: false };
  if (player.inventory[player.activeSlot]?.itemId !== BARRETT_ITEM_ID) return { ok: false };

  const live = await authService.verifyAdminGrantAsync(playerId, BARRETT_M82_GRANT_KEY);
  if (ctx.playersById.get(playerId) !== player || player.isDead || player.skyWalk || player.aboardTankId || player.aboardViperId || isPlayerGrabbedOrParalyzed(player, now)) return { ok: false };
  if (player.inventory[player.activeSlot]?.itemId !== BARRETT_ITEM_ID) return { ok: false };
  if (!live.allowed) {
    stripBarrettRevoked(ctx, player, live.reason || 'revoked_on_fire');
    return { ok: false, error: 'Barrett M82A1 grant revoked.' };
  }

  finalizeElapsedReload(player, now);
  if (player.m82ReloadingUntil && now < player.m82ReloadingUntil) return { ok: false };
  if (now - (player.m82LastShotAt || 0) < BARRETT_FIRE_COOLDOWN_MS - 35) return { ok: false };

  if (typeof player.m82Ammo !== 'number') player.m82Ammo = BARRETT_MAG_SIZE;
  if (player.m82Ammo <= 0) {
    await handleBarrettReloadAsync({ ctx, playerId, authService, now });
    return { ok: false, ammo: 0, error: 'Reloading.' };
  }

  if (player.seatedBenchId) clearSeatedBenchForPlayer(ctx, player, true);

  const shotAngle = normalizeAngle(params.angle, player.angle);
  player.angle = shotAngle;
  player.m82Ammo -= 1;
  player.m82LastShotAt = now;

  const dirX = Math.cos(shotAngle);
  const dirY = Math.sin(shotAngle);
  const maxRange = isAds ? BARRETT_ADS_RANGE : BARRETT_HIP_RANGE;
  const ax = player.x;
  const ay = player.y;
  const bx = Math.max(24, Math.min(ctx.world.size - 24, ax + dirX * maxRange));
  const by = Math.max(24, Math.min(ctx.world.size - 24, ay + dirY * maxRange));
  const midX = (ax + bx) * 0.5;
  const midY = (ay + by) * 0.5;
  const segHalf = Math.hypot(bx - ax, by - ay) * 0.5 + 80;

  type RayHit =
    | { kind: 'wall'; t: number; x: number; y: number; wallId: number }
    | { kind: 'roof'; t: number; x: number; y: number; buildingId: number }
    | { kind: 'structure'; t: number; x: number; y: number; structureId: number }
    | { kind: 'obstacle'; t: number; x: number; y: number }
    | { kind: 'player'; t: number; x: number; y: number; target: ActiveWorldPlayer }
    | { kind: 'npc'; t: number; x: number; y: number; npcId: number }
    | { kind: 'animal'; t: number; x: number; y: number; animalId: number };

  let bestT = 1.0001;
  let bestHit: RayHit | null = null;
  const onSurface = isPlayerOnSurfaceLayer(player);
  const shooterWatchtower = onSurface
    ? findElevatedWatchtowerForPoint(ctx.placedStructures.values(), player.x, player.y)
    : null;
  const isElevated = shooterWatchtower !== null;

  if (onSurface && !isElevated) {
    for (const wall of ctx.placedWalls.values()) {
      if (wall.wallTier === 'build_door' && wall.doorOpen) continue;
      const { halfW, halfH } = getWallHalfExtents(wall);
      if (Math.abs(wall.x - midX) > halfW + segHalf || Math.abs(wall.y - midY) > halfH + segHalf) continue;
      const t = segmentIntersectsAabb(ax, ay, bx, by, wall.x - halfW - 3, wall.x + halfW + 3, wall.y - halfH - 3, wall.y + halfH + 3);
      if (t !== null && t < bestT) {
        bestT = t;
        bestHit = { kind: 'wall', t, x: ax + (bx - ax) * t, y: ay + (by - ay) * t, wallId: wall.id };
      }
    }
  } else if (onSurface && isElevated) {
    const rHit = findFirstHostileRoofHitAlongRay(ctx, ax, ay, bx, by, player.id, player.tribeId, bestT);
    if (rHit && rHit.t < bestT) {
      bestT = rHit.t;
      bestHit = { kind: 'roof', t: rHit.t, x: rHit.x, y: rHit.y, buildingId: rHit.buildingId };
    }
  }

  if (onSurface) {
    for (const s of ctx.placedStructures.values()) {
      if (s.kind === 'wall_gate' && (s.gateOpen || isElevated)) continue;
      if (s.kind === 'watchtower' && shooterWatchtower && s.id === shooterWatchtower.id) continue;
      if (s.kind !== 'wall_gate' && s.kind !== 'dock_hut' && s.kind !== 'watchtower') continue;
      let halfW: number;
      let halfH: number;
      if (s.kind === 'wall_gate') {
        const ext = getClosedWallGateHalfExtents(s);
        halfW = ext.halfW + 3;
        halfH = ext.halfH + 3;
      } else {
        const eff = getEffectiveStructureTiles(s.tilesW, s.tilesH, s.rotationQuarter);
        halfW = (eff.tilesW * CONFIG.BUILD_GRID_SIZE) / 2;
        halfH = (eff.tilesH * CONFIG.BUILD_GRID_SIZE) / 2;
      }
      if (Math.abs(s.x - midX) > halfW + segHalf || Math.abs(s.y - midY) > halfH + segHalf) continue;
      const t = segmentIntersectsAabb(ax, ay, bx, by, s.x - halfW, s.x + halfW, s.y - halfH, s.y + halfH);
      if (t !== null && t < bestT) {
        bestT = t;
        bestHit = { kind: 'structure', t, x: ax + (bx - ax) * t, y: ay + (by - ay) * t, structureId: s.id };
      }
    }

    for (const tr of ctx.world.queryNearbyTrees(midX, midY)) {
      if (tr.destroyedAt !== null) continue;
      const t = segmentToCircleT(ax, ay, bx, by, tr.x, tr.y, tr.trunkRadius + 2);
      if (t !== null && t < bestT) {
        bestT = t;
        bestHit = { kind: 'obstacle', t, x: ax + (bx - ax) * t, y: ay + (by - ay) * t };
      }
    }
    for (const rk of ctx.world.queryNearbyRocks(midX, midY)) {
      if (rk.destroyedAt !== null) continue;
      const t = segmentToCircleT(ax, ay, bx, by, rk.x, rk.y, rk.radius + 2);
      if (t !== null && t < bestT) {
        bestT = t;
        bestHit = { kind: 'obstacle', t, x: ax + (bx - ax) * t, y: ay + (by - ay) * t };
      }
    }
  }

  for (const p of ctx.playersById.values()) {
    if (p.isDead || p.id === player.id || p.isAirborneInViper || p.skyWalk || !isSameWorldLayer(player, p)) continue;
    if (ctx.tribeManager.areAllies(player, p)) continue;
    const t = segmentToCircleT(ax, ay, bx, by, p.x, p.y, CONFIG.PLAYER_RADIUS + 4);
    if (t !== null && t < bestT) {
      bestT = t;
      bestHit = { kind: 'player', t, x: ax + (bx - ax) * t, y: ay + (by - ay) * t, target: p };
    }
  }

  if (onSurface && ctx.npcTribeService) {
    for (const n of ctx.npcTribeService.queryNearbyNpcs(midX, midY, segHalf + 40)) {
      if (n.isDead) continue;
      const t = segmentToCircleT(ax, ay, bx, by, n.x, n.y, n.radius + 5);
      if (t !== null && t < bestT) {
        bestT = t;
        bestHit = { kind: 'npc', t, x: ax + (bx - ax) * t, y: ay + (by - ay) * t, npcId: n.id };
      }
    }
  }

  if (onSurface) {
    for (const a of ctx.animalService.queryNearby(midX, midY, segHalf + 40)) {
      if (a.isDead || a.isHiddenByCycle || a.isAirborne) continue;
      if (isDeerProtectedFromAttacker(player, a.kind)) continue;
      const t = segmentToCircleT(ax, ay, bx, by, a.x, a.y, a.radius + 5);
      if (t !== null && t < bestT) {
        bestT = t;
        bestHit = { kind: 'animal', t, x: ax + (bx - ax) * t, y: ay + (by - ay) * t, animalId: a.id };
      }
    }
  }

  const endX = bestHit ? bestHit.x : bx;
  const endY = bestHit ? bestHit.y : by;
  let impactKind: string = bestHit ? bestHit.kind : 'none';
  let goreEvent: { x: number; y: number; colorIndex: number; lethal: boolean } | null = null;

  if (bestHit?.kind === 'wall') {
    const wall = ctx.placedWalls.get(bestHit.wallId);
    if (wall && !isOwnProtectedBuild(player, wall.ownerId, wall.tribeId)) {
      damageWallOrBuildingCore(ctx, wall.id, isAds ? 420 : 280, now);
    }
  } else if (bestHit?.kind === 'roof') {
    damageCompletedBuildingCore(ctx, bestHit.buildingId, isAds ? 420 : 280, now);
    impactKind = 'wall';
  } else if (bestHit?.kind === 'structure') {
    const s = ctx.placedStructures.get(bestHit.structureId);
    if (s && !isOwnProtectedBuild(player, s.ownerId, s.tribeId)) {
      const dmg = isAds ? 420 : 280;
      s.hp = Math.max(0, s.hp - dmg);
      s.lastDamagedAt = now;
      const destroyed = s.hp <= 0;
      if (destroyed) {
        ctx.removeStructureEntity(s);
        ctx.spawnGroundDrop('wood', 6, s.x, s.y);
        ctx.syncStandingBaseAutosave(s.tribeId || s.ownerId, now);
        ctx.markWorldStateDirty();
      }
      const payload = { type: 'STRUCTURE_HIT', id: s.id, hp: s.hp, maxHp: s.maxHp, destroyed };
      if (destroyed) ctx.emitRosterEvent(payload);
      else ctx.broadcastProximityEvent(s.x, s.y, payload);
    }
  } else if (bestHit?.kind === 'player') {
    const target = bestHit.target;
    if (now < target.spawnProtectedUntil) {
      impactKind = 'blocked';
      ctx.emitPlayerEvent(player.id, {
        type: 'ACTION_NOTICE',
        message: 'Target has Spawn Protection',
        x: Math.round(target.x),
        y: Math.round(target.y)
      });
    } else if (isPlayerProtectedByInfinity(target)) {
      impactKind = 'blocked';
      emitInfinityDeflectFx(ctx, target, player.x, player.y);
    } else {
      if (now < player.spawnProtectedUntil) player.spawnProtectedUntil = 0;
      const domainAmp = now < (target.domainDamageAmpUntil || 0) ? 1.5 : 1;
      const dmg = Math.round((isAds ? 120 : 95) * domainAmp);
      player.combatUntil = now + CONFIG.COMBAT_MODE_MS;
      target.combatUntil = now + CONFIG.COMBAT_MODE_MS;
      target.lastDamagedAt = now;
      target.hp = Math.max(0, target.hp - dmg);
      target.kbVx = dirX * 680;
      target.kbVy = dirY * 680;
      const lethal = target.hp <= 0;
      goreEvent = { x: target.x, y: target.y, colorIndex: target.colorIndex, lethal };

      ctx.broadcastProximityEvent(target.x, target.y, {
        type: 'PLAYER_HIT',
        targetShortId: target.shortId,
        attackerShortId: player.shortId,
        damage: dmg,
        hp: target.hp,
        maxHp: target.maxHp,
        dirX: Number(dirX.toFixed(3)),
        dirY: Number(dirY.toFixed(3)),
        weaponId: BARRETT_ITEM_ID,
        attackerCombatRemainingMs: Math.max(0, player.combatUntil - now),
        targetCombatRemainingMs: Math.max(0, target.combatUntil - now)
      });
      ctx.syncPlayerInventory(player);
      if (lethal) {
        player.pvpKills += 1;
        player.score += 150;
        const attackerLabel = player.tribeTag ? `[${player.tribeTag}] ${player.username}` : player.username;
        const cause = `Eliminated by ${attackerLabel} with Barrett M82A1`;
        ctx.combatService.handlePlayerDeath(target, player, cause, buildLimitlessCombatCallbacks(ctx), 'Barrett M82A1');
        ctx.emitRosterEvent({ type: 'LEADERBOARD_SYNC', entries: ctx.getLeaderboardEntries() });
      } else {
        ctx.syncPlayerInventory(target);
      }
    }
  } else if (bestHit?.kind === 'npc' && ctx.npcTribeService) {
    const npc = ctx.npcTribeService.npcsById.get(bestHit.npcId);
    const nx = npc ? npc.x : bestHit.x;
    const ny = npc ? npc.y : bestHit.y;
    const dmgRes = ctx.npcTribeService.damageNpcWarrior(
      ctx, bestHit.npcId, isAds ? 160 : 120, dirX, dirY, 640, player, now
    );
    if (dmgRes.hit) goreEvent = { x: nx, y: ny, colorIndex: 1, lethal: dmgRes.killed };
    else impactKind = 'blocked';
  } else if (bestHit?.kind === 'animal') {
    const animal = ctx.animalService.animalsById.get(bestHit.animalId);
    if (animal && !animal.isDead) {
      applyLimitlessDamageToAnimal({
        ctx,
        actor: player,
        animal,
        damage: isAds ? 160 : 120,
        kbVx: dirX * 560,
        kbVy: dirY * 560,
        weaponId: BARRETT_ITEM_ID,
        now
      });
    }
  }

  const shotRecipients = collectRecipientsNearPoints(ctx, player.id, [
    { x: player.x, y: player.y, r: 1950 },
    { x: endX, y: endY, r: 1450 }
  ]);
  ctx.emitPlayersEvent(shotRecipients, {
    type: 'M82_SHOT_FX',
    shooterShortId: player.shortId,
    x: Math.round(player.x * 10) / 10,
    y: Math.round(player.y * 10) / 10,
    endX: Math.round(endX * 10) / 10,
    endY: Math.round(endY * 10) / 10,
    angle: Number(shotAngle.toFixed(4)),
    isAds,
    hitKind: impactKind,
    ammo: player.m82Ammo,
    maxAmmo: BARRETT_MAG_SIZE
  });

  if (goreEvent) {
    const goreRecipients = collectRecipientsNearPoints(ctx, player.id, [
      { x: goreEvent.x, y: goreEvent.y, r: 1650 }
    ]);
    ctx.emitPlayersEvent(goreRecipients, {
      type: 'M82_GORE_FX',
      x: Math.round(goreEvent.x * 10) / 10,
      y: Math.round(goreEvent.y * 10) / 10,
      angle: Number(shotAngle.toFixed(4)),
      colorIndex: goreEvent.colorIndex,
      lethal: goreEvent.lethal
    });
  }

  return { ok: true, ammo: player.m82Ammo, hitKind: impactKind };
}
