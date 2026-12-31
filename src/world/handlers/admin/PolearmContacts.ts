import { CONFIG } from '../../../config/index.js';
import type { ItemCombatConfig } from '../../../data/items/index.js';
import type { ActiveWorldPlayer, ItemId } from '../../../models/types.js';
import type { PolearmComboStageSpec } from './AdminPolearmHandler.js';
import { emitInfinityDeflectFx, isPlayerProtectedByInfinity } from './LimitlessDestructionHelper.js';
import { findOccludingWallOrClosedGate } from '../building/StructureWallOcclusionHelper.js';
import { isSameWorldLayer } from '../../underground/UndergroundService.js';
import { isPlayerOnSurfaceLayer } from '../player/playerStateGuards.js';
import type { WorldRoomContext } from '../roomContext.js';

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

export function resolvePolearmContact(
  ctx: WorldRoomContext, player: ActiveWorldPlayer, spec: PolearmComboStageSpec, angle: number, now: number,
  area?: { x: number; y: number; targets?: ReadonlySet<string> }
) {
  const origin = area ?? player;
  const dirX = Math.cos(angle);
  const dirY = Math.sin(angle);
  let nearbyPlayers = ctx.spatialGrid.queryNearby(
    origin.x,
    origin.y,
    spec.reach + CONFIG.PLAYER_RADIUS * 3
  );
  if (area || nearbyPlayers.length <= 1 && ctx.playersById.size > 1) {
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
    if (area?.targets && !area.targets.has('p' + target.shortId)) continue;
    if (target.id === player.id || target.isDead || target.isAirborneInViper || target.skyWalk) continue;
    if (!isSameWorldLayer(player, target)) continue;
    if (ctx.tribeManager.areAllies(player, target)) continue;
    if (now - target.lastDamagedAt < CONFIG.HIT_IFRAME_MS) continue;
    if (pLayer === 'surface' && findOccludingWallOrClosedGate(origin.x, origin.y, target.x, target.y, ctx.placedWalls.values(), ctx.placedStructures.values())) continue;

    const dx = target.x - origin.x;
    const dy = target.y - origin.y;
    const dist = Math.hypot(dx, dy);
    const maxReach = spec.reach + CONFIG.PLAYER_RADIUS;
    if (dist > maxReach) continue;

    const nx = dist > 0.001 ? dx / dist : dirX;
    const ny = dist > 0.001 ? dy / dist : dirY;
    const dot = nx * dirX + ny * dirY;
    if (!spec.fullCircle && dot < spec.coneDotMin) continue;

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
    if (spec.knockback) {
      target.kbVx = nx * spec.knockback;
      target.kbVy = ny * spec.knockback;
    }
    pvpHits += 1;

    combatCallbacks.onBroadcastProximityEvent(target.x, target.y, {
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
    Array.from(ctx.placedWalls.values()),
    Array.from(ctx.placedStructures.values()),
    { angle, area, coneDotMin: spec.fullCircle ? -1 : spec.coneDotMin }
  )
    : 0;

  return { pvpHits, animalHits };
}
