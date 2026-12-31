import { CONFIG } from '../../../config/index.js';
import type { ItemCombatConfig } from '../../../data/items/index.js';
import type { ActiveWorldPlayer, ItemId } from '../../../models/types.js';
import { clearLimitlessStateForPlayer } from './AdminLimitlessHandler.js';
import { emitInfinityDeflectFx, isPlayerProtectedByInfinity } from './LimitlessDestructionHelper.js';
import { findOccludingWallOrClosedGate } from '../building/StructureWallOcclusionHelper.js';
import { isSameWorldLayer } from '../../underground/UndergroundService.js';
import { isPlayerOnSurfaceLayer } from '../player/playerStateGuards.js';
import type { WorldRoomContext } from '../roomContext.js';

export interface PolearmComboStageSpec {
  stage: 1 | 2 | 3 | 4 | 5;
  durationMs: number;
  totalDmg: number;
  reach: number;
  knockback: number;
  fullCircle?: boolean;
  coneDotMin: number;
}

/**
 * Authoritative Admin Cryo Sovereign Polearm N1-N5 combo specification.
 * Durations strictly lock the next attack until the current animation finishes,
 * and total damage applies the Admin boost over standard stone_spear (18).
 */
export const POLEARM_COMBO_SPECS: Record<1 | 2 | 3 | 4 | 5, PolearmComboStageSpec> = {
  1: { stage: 1, durationMs: 560, totalDmg: 36, reach: 162, knockback: 260, coneDotMin: 0.15 },
  2: { stage: 2, durationMs: 680, totalDmg: 60, reach: 170, knockback: 290, fullCircle: true, coneDotMin: -1 },
  3: { stage: 3, durationMs: 760, totalDmg: 56, reach: 196, knockback: 340, coneDotMin: 0.25 },
  4: { stage: 4, durationMs: 880, totalDmg: 84, reach: 215, knockback: 380, coneDotMin: 0.18 },
  5: { stage: 5, durationMs: 1200, totalDmg: 114, reach: 255, knockback: 450, coneDotMin: 0.28 }
};

export const POLEARM_COMBO_RESET_IDLE_MS = 1800;

export function canPlayerUseFrostPolearm(player: ActiveWorldPlayer): boolean {
  return Boolean(player.isAdmin && player.hasFrostPolearm);
}

export function handleToggleAdminPolearmCore(
  ctx: WorldRoomContext,
  playerId: string,
  explicitActive?: boolean
): { ok: boolean; active?: boolean; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player) return { ok: false, error: 'Player not found.' };
  if (!canPlayerUseFrostPolearm(player)) {
    return { ok: false, error: 'Unauthorized: Cryo Polearm requires an Admin grant.' };
  }
  if (player.isDead || player.skyWalk) {
    return { ok: false, error: 'Cannot toggle Cryo Polearm while dead.' };
  }

  const nextActive =
    typeof explicitActive === 'boolean' ? explicitActive : !Boolean(player.polearmStanceActive);
  if (nextActive && player.limitlessActive) {
    clearLimitlessStateForPlayer(ctx, player, false);
  }
  player.polearmStanceActive = nextActive;
  player.polearmComboStage = 0;
  player.polearmLastAttackEndAt = 0;

  ctx.emitRosterEvent({
    type: 'PLAYER_POLEARM_STANCE',
    shortId: player.shortId,
    active: nextActive
  });

  ctx.emitPlayerEvent(player.id, {
    type: 'ACTION_NOTICE',
    message: nextActive
      ? 'Cryo Polearm summoned'
      : 'Cryo Polearm dismissed',
    x: Math.round(player.x),
    y: Math.round(player.y)
  });

  return { ok: true, active: nextActive };
}

function buildCombatStatsForPolearmStage(spec: PolearmComboStageSpec): ItemCombatConfig {
  return {
    cooldownMs: spec.durationMs,
    durationMs: spec.durationMs,
    reach: spec.reach,
    treeDmg: 0,
    bushDmg: 0,
    rockDmg: 0,
    combatDmg: spec.totalDmg,
    knockback: spec.knockback
  };
}

/**
 * Executes an authoritative Admin Cryo Sovereign Polearm N1-N5 combo stage.
 * Enforces strict server-side animation-completion lock (`now < player.swingUntil`).
 */
export function handleAdminPolearmSwingCore(
  ctx: WorldRoomContext,
  playerId: string,
  angle?: number
): {
  ok: boolean;
  swingHand?: 0 | 1;
  toolId?: ItemId;
  stage?: 1 | 2 | 3 | 4 | 5;
  durationMs?: number;
  blockedReason?: string;
  pvpHits?: number;
  animalHits?: number;
} | null {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead || player.skyWalk) return null;
  if (!canPlayerUseFrostPolearm(player) || !player.polearmStanceActive) {
    return null;
  }

  const now = Date.now();
  // Strict animation-completion lock (small 35ms network arrival jitter cushion only)
  if (now < player.swingUntil - 35) {
    return { ok: false, blockedReason: 'Wait up!' };
  }

  if (typeof angle === 'number' && Number.isFinite(angle)) {
    let a = angle % (Math.PI * 2);
    if (a > Math.PI) a -= Math.PI * 2;
    if (a < -Math.PI) a += Math.PI * 2;
    player.angle = a;
  }

  const lastEndAt = player.polearmLastAttackEndAt || 0;
  const prevStage = player.polearmComboStage || 0;
  const nextStageNum: 1 | 2 | 3 | 4 | 5 =
    prevStage >= 1 && prevStage < 5 && now - lastEndAt <= POLEARM_COMBO_RESET_IDLE_MS
      ? ((prevStage + 1) as 2 | 3 | 4 | 5)
      : 1;

  const spec = POLEARM_COMBO_SPECS[nextStageNum];
  player.polearmComboStage = nextStageNum;
  player.lastSwingAt = now;
  player.swingHand = (nextStageNum % 2 === 1 ? 1 : 0) as 0 | 1;
  player.swingUntil = now + spec.durationMs;
  player.polearmLastAttackEndAt = now + spec.durationMs;

  const dirX = Math.cos(player.angle);
  const dirY = Math.sin(player.angle);

  // Pick visual focal target (nearest enemy player or animal in range, else projected point)
  let targetX = player.x + dirX * Math.min(148, spec.reach * 0.72);
  let targetY = player.y + dirY * Math.min(148, spec.reach * 0.72);
  let bestTargetDist = Infinity;

  let nearbyPlayers = ctx.spatialGrid.queryNearby(
    player.x,
    player.y,
    spec.reach + CONFIG.PLAYER_RADIUS * 3
  );
  if (nearbyPlayers.length <= 1 && ctx.playersById.size > 1) {
    nearbyPlayers = Array.from(ctx.playersById.values());
  }

  // Resolve PvP hits with full 360-deg ring support on N2 and extended Cryo reach on N1-N5
  let pvpHits = 0;
  const prevKills = player.pvpKills;
  const pLayer = player.worldLayer || 'surface';
  const pInst = pLayer === 'mineshaft' ? (player.worldLayerInstanceId || 0) : 0;
  const combatCallbacks = {
    onSpawnDrop: (itemId: ItemId, count: number, ox: number, oy: number, dur?: number) =>
      ctx.spawnGroundDrop(itemId, count, ox, oy, undefined, undefined, false, dur, pLayer, pInst),
    onBroadcastProximityEvent: (x: number, y: number, payload: Record<string, unknown>) =>
      pLayer === 'surface'
        ? ctx.broadcastProximityEvent(x, y, payload)
        : ctx.undergroundService.broadcastToLayer(ctx, pLayer, pInst, payload, { x, y, maxDist: CONFIG.EVENT_AOI_RADIUS }),
    onBroadcastGlobalEvent: (payload: Record<string, unknown>) => ctx.emitRosterEvent(payload),
    onSendPlayerEvent: (pid: string, payload: Record<string, unknown>) =>
      ctx.emitPlayerEvent(pid, payload),
    onSyncInventory: (victim: ActiveWorldPlayer) => ctx.syncPlayerInventory(victim),
    onPlayerDied: (victim: ActiveWorldPlayer) => {
      ctx.clearPlayerInventoryPersistence(victim.id);
      ctx.clearSessionResume(victim.id);
    }
  };

  for (let i = 0; i < nearbyPlayers.length; i++) {
    const target = nearbyPlayers[i];
    if (target.id === player.id || target.isDead || target.isAirborneInViper || target.skyWalk) continue;
    if (!isSameWorldLayer(player, target)) continue;
    if (ctx.tribeManager.areAllies(player, target)) continue;
    if (now - target.lastDamagedAt < CONFIG.HIT_IFRAME_MS) continue;
    if (pLayer === 'surface' && findOccludingWallOrClosedGate(player.x, player.y, target.x, target.y, ctx.placedWalls.values(), ctx.placedStructures.values())) continue;

    const dx = target.x - player.x;
    const dy = target.y - player.y;
    const dist = Math.hypot(dx, dy);
    const maxReach = spec.reach + CONFIG.PLAYER_RADIUS;
    if (dist > maxReach) continue;

    const nx = dist > 0.001 ? dx / dist : dirX;
    const ny = dist > 0.001 ? dy / dist : dirY;
    const dot = nx * dirX + ny * dirY;
    if (!spec.fullCircle && dot < spec.coneDotMin) continue;

    if (dist < bestTargetDist) {
      bestTargetDist = dist;
      targetX = target.x;
      targetY = target.y;
    }

    if (now < target.spawnProtectedUntil) {
      ctx.emitPlayerEvent(player.id, {
        type: 'ACTION_NOTICE',
        message: 'Target has Spawn Protection',
        x: Math.round(target.x),
        y: Math.round(target.y)
      });
      continue;
    }

    if (isPlayerProtectedByInfinity(target)) {
      emitInfinityDeflectFx(ctx, target, player.x, player.y);
      continue;
    }

    if (now < player.spawnProtectedUntil) {
      player.spawnProtectedUntil = 0;
    }

    player.combatUntil = now + CONFIG.COMBAT_MODE_MS;
    target.combatUntil = now + CONFIG.COMBAT_MODE_MS;
    target.lastDamagedAt = now;
    target.hp = Math.max(0, target.hp - spec.totalDmg);
    target.kbVx = nx * spec.knockback;
    target.kbVy = ny * spec.knockback;
    pvpHits += 1;

    ctx.broadcastProximityEvent(target.x, target.y, {
      type: 'PLAYER_HIT',
      targetShortId: target.shortId,
      attackerShortId: player.shortId,
      damage: spec.totalDmg,
      hp: target.hp,
      maxHp: target.maxHp,
      dirX: Number(nx.toFixed(3)),
      dirY: Number(ny.toFixed(3)),
      weaponId: 'admin_frost_polearm',
      attackerCombatRemainingMs: Math.max(0, player.combatUntil - now),
      targetCombatRemainingMs: Math.max(0, target.combatUntil - now)
    });

    ctx.syncPlayerInventory(player);
    if (target.hp <= 0) {
      player.pvpKills += 1;
      player.score += 150;
      const attackerLabel = player.tribeTag
        ? `[${player.tribeTag}] ${player.username}`
        : player.username;
      const cause = `Eliminated by ${attackerLabel} with Cryo Sovereign Polearm`;
      ctx.combatService.handlePlayerDeath(
        target,
        player,
        cause,
        combatCallbacks,
        'Cryo Sovereign Polearm'
      );
    } else {
      ctx.syncPlayerInventory(target);
    }
  }

  if (player.pvpKills > prevKills) {
    ctx.emitRosterEvent({
      type: 'LEADERBOARD_SYNC',
      entries: ctx.getLeaderboardEntries()
    });
  }

  const animalStats = buildCombatStatsForPolearmStage(spec);
  const animalHits = isPlayerOnSurfaceLayer(player)
    ? ctx.animalService.resolveMeleeAnimalHits(
    player,
    'admin_frost_polearm',
    animalStats,
    {
      onSpawnDrop: (itemId, count, ox, oy) => ctx.spawnGroundDrop(itemId, count, ox, oy),
      onBroadcastProximityEvent: (x, y, payload) => ctx.broadcastProximityEvent(x, y, payload),
      onAnimalKilled: (killer, kind) => {
        killer.animalKills += 1;
        killer.score += 35;
        const updatedTotem = ctx.totemService.recordAnimalKillForTribe(
          killer.tribeId,
          kind,
          ctx.placedTotems.values()
        );
        if (updatedTotem) {
          ctx.emitRosterEvent({
            type: 'TOTEM_UPDATED',
            totem: ctx.totemService.serializeTotem(updatedTotem)
          });
        }
      }
    },
    now,
    undefined,
    undefined,
    ctx.placedWalls.values(),
    ctx.placedStructures.values()
  )
    : 0;

  ctx.broadcastProximityEvent(player.x, player.y, {
    type: 'POLEARM_COMBO_FX',
    attackerShortId: player.shortId,
    stage: nextStageNum,
    angle: Number(player.angle.toFixed(4)),
    x: Math.round(player.x * 10) / 10,
    y: Math.round(player.y * 10) / 10,
    targetX: Math.round(targetX * 10) / 10,
    targetY: Math.round(targetY * 10) / 10,
    durationMs: spec.durationMs
  });

  return {
    ok: true,
    swingHand: player.swingHand,
    toolId: 'admin_frost_polearm',
    stage: nextStageNum,
    durationMs: spec.durationMs,
    pvpHits,
    animalHits
  };
}
