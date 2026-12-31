import { CONFIG } from '../../../config/index.js';
import type { ActiveWorldPlayer } from '../../../models/types.js';
import {
  CAVE_EXIT_WALK_RADIUS,
  CAVE_PORTAL_INTERACT_RADIUS,
  type CaveUndergroundExitTarget
} from '../../underground/caveGeography.js';
import { MINESHAFT_PORTAL_INTERACT_RADIUS } from '../../underground/mineshaftGenerator.js';
import { clearPlayerInputQueue } from '../player/PlayerMovementStepHelper.js';
import { clearSeatedBenchForPlayer } from '../building/BenchAndFloorHandler.js';
import { clearBowStateForPlayer } from '../combat/BowAndQuiverHandler.js';
import { isPlayerGrabbedOrParalyzed } from '../player/playerStateGuards.js';
import type { WorldRoomContext } from '../roomContext.js';

export type UndergroundPortalAction =
  | 'enter_cave'
  | 'exit_cave'
  | 'enter_mineshaft'
  | 'exit_mineshaft';

export function emitUndergroundLayerStateToPlayer(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer,
  regionName: string
): void {
  const layer = player.worldLayer || 'surface';
  const instanceId = layer === 'mineshaft' ? (player.worldLayerInstanceId || 0) : 0;
  const currentDay = ctx.getDayCycleSnapshot().dayNumber;

  ctx.emitPlayerEvent(player.id, {
    type: 'UNDERGROUND_LAYER_STATE',
    layer,
    instanceId,
    x: Math.round(player.x * 10) / 10,
    y: Math.round(player.y * 10) / 10,
    regionName,
    ...(layer === 'mineshaft' && instanceId > 0
      ? { mineshaft: ctx.undergroundService.serializeMineshaftForClient(instanceId, currentDay) }
      : {}),
    ...(layer === 'cave'
      ? { alteredCaveRocks: ctx.undergroundService.getAlteredCaveRocksNear(player.x, player.y, Infinity) }
      : {}),
    drops: ctx.undergroundService.collectDropsForLayer(ctx, layer, instanceId)
  });
}

function transitionPlayerToLayer(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer,
  targetLayer: 'surface' | 'cave' | 'mineshaft',
  targetInstanceId: number,
  x: number,
  y: number,
  regionName: string,
  noticeText: string,
  now: number
): void {
  if (player.seatedBenchId) clearSeatedBenchForPlayer(ctx, player, true);
  clearBowStateForPlayer(player);
  clearPlayerInputQueue(player);
  player.worldLayer = targetLayer;
  player.worldLayerInstanceId = targetLayer === 'mineshaft' ? targetInstanceId : 0;
  player.x = x;
  player.y = y;
  player.vx = 0;
  player.vy = 0;
  player.kbVx = 0;
  player.kbVy = 0;
  player.iceVx = 0;
  player.iceVy = 0;
  player.undergroundPortalCooldownUntil = now + 1100;
  ctx.spatialGrid.insert(player);
  emitUndergroundLayerStateToPlayer(ctx, player, regionName);
  ctx.emitPlayerEvent(player.id, {
    type: 'ACTION_NOTICE',
    message: noticeText,
    x: Math.round(player.x),
    y: Math.round(player.y)
  });
}

export function findNearestCaveExitForPlayer(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer,
  maxDist: number
): CaveUndergroundExitTarget | null {
  const exits = ctx.undergroundService.getCaveExits();
  let best: CaveUndergroundExitTarget | null = null;
  let bestDist = maxDist;
  for (let i = 0; i < exits.length; i++) {
    const ex = exits[i];
    const dMouth = Math.hypot(player.x - ex.mouthX, player.y - ex.mouthY);
    if (dMouth < bestDist) {
      bestDist = dMouth;
      best = ex;
    }
  }
  return best;
}

export function handleUndergroundPortalCore(
  ctx: WorldRoomContext,
  playerId: string,
  action: UndergroundPortalAction,
  portalId?: number,
  now: number = Date.now()
): { ok: boolean; error?: string; layer?: 'surface' | 'cave' | 'mineshaft'; instanceId?: number } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };
  if (player.aboardBoatId || player.aboardTankId || player.aboardViperId) return { ok: false, error: 'Exit your vehicle before entering underground.' };
  if (isPlayerGrabbedOrParalyzed(player, now)) return { ok: false, error: 'Cannot use portals while immobilized.' };
  if (now < (player.undergroundPortalCooldownUntil || 0)) {
    return { ok: false };
  }

  const currentLayer = player.worldLayer || 'surface';

  if (action === 'enter_cave') {
    if (currentLayer !== 'surface') return { ok: false, error: 'Already underground.' };
    const entrances = ctx.undergroundService.getSurfaceCaveEntrances();
    let target = typeof portalId === 'number' ? entrances.find((e) => e.id === portalId) : undefined;
    if (!target) {
      let bestDist = CAVE_PORTAL_INTERACT_RADIUS;
      for (let i = 0; i < entrances.length; i++) {
        const d = Math.hypot(player.x - entrances[i].x, player.y - entrances[i].y);
        if (d <= bestDist) {
          bestDist = d;
          target = entrances[i];
        }
      }
    }
    if (!target) return { ok: false, error: 'Walk closer to a Cave Entrance.' };
    if (Math.hypot(player.x - target.x, player.y - target.y) > CAVE_PORTAL_INTERACT_RADIUS + 40) {
      return { ok: false, error: 'Walk closer to enter the Cave.' };
    }

    player.surfaceReturnX = target.x;
    player.surfaceReturnY = target.y + 135;
    transitionPlayerToLayer(
      ctx,
      player,
      'cave',
      0,
      target.spawnX,
      target.spawnY,
      target.regionName,
      `Entered ${target.regionName} (Massive Underground Cave)`,
      now
    );
    return { ok: true, layer: 'cave', instanceId: 0 };
  }

  if (action === 'exit_cave') {
    if (currentLayer !== 'cave') return { ok: false, error: 'You are not in a cave.' };
    const exit = findNearestCaveExitForPlayer(ctx, player, CAVE_PORTAL_INTERACT_RADIUS + 85);
    if (!exit) {
      return { ok: false, error: 'Walk into a shining daylight cave exit tunnel to surface.' };
    }
    const safe = ctx.world.resolvePlayerPosition(exit.targetSurfaceX, exit.targetSurfaceY, CONFIG.PLAYER_RADIUS);
    transitionPlayerToLayer(
      ctx,
      player,
      'surface',
      0,
      safe.x,
      safe.y,
      exit.targetRegionName,
      exit.kind === 'linked'
        ? `Emerged at ${exit.targetRegionName}!`
        : `Exited ${exit.targetRegionName}`,
      now
    );
    return { ok: true, layer: 'surface', instanceId: 0 };
  }

  if (action === 'enter_mineshaft') {
    if (currentLayer !== 'surface') return { ok: false, error: 'Already underground.' };
    const portals = ctx.undergroundService.getSurfaceMineshaftPortals();
    let target = typeof portalId === 'number' ? portals.find((p) => p.id === portalId) : undefined;
    if (!target) {
      let bestDist = MINESHAFT_PORTAL_INTERACT_RADIUS;
      for (let i = 0; i < portals.length; i++) {
        const d = Math.hypot(player.x - portals[i].x, player.y - portals[i].y);
        if (d <= bestDist) {
          bestDist = d;
          target = portals[i];
        }
      }
    }
    if (!target) return { ok: false, error: 'Walk closer to a Ruined Mineshaft.' };
    if (Math.hypot(player.x - target.x, player.y - target.y) > MINESHAFT_PORTAL_INTERACT_RADIUS + 40) {
      return { ok: false, error: 'Walk closer to enter the Ruined Mineshaft.' };
    }

    const currentDay = ctx.getDayCycleSnapshot().dayNumber;
    const inst = ctx.undergroundService.getOrCreateMineshaftInstance(target.id, currentDay);
    player.surfaceReturnX = target.x;
    player.surfaceReturnY = target.y + 135;
    transitionPlayerToLayer(
      ctx,
      player,
      'mineshaft',
      target.id,
      inst.spawnX,
      inst.spawnY,
      target.regionName,
      `Entered ${target.regionName} (Dive deeper for Iron Ore & Chests)`,
      now
    );
    return { ok: true, layer: 'mineshaft', instanceId: target.id };
  }

  if (action === 'exit_mineshaft') {
    if (currentLayer !== 'mineshaft' || !player.worldLayerInstanceId) {
      return { ok: false, error: 'You are not in a mineshaft.' };
    }
    const currentDay = ctx.getDayCycleSnapshot().dayNumber;
    const inst = ctx.undergroundService.getOrCreateMineshaftInstance(player.worldLayerInstanceId, currentDay);
    if (Math.hypot(player.x - inst.exitX, player.y - inst.exitY) > 210) {
      return { ok: false, error: 'Walk back to the sunlit mineshaft exit ramp to surface.' };
    }
    const portal = ctx.undergroundService
      .getSurfaceMineshaftPortals()
      .find((pt) => pt.id === player.worldLayerInstanceId);
    const rx = player.surfaceReturnX ?? portal?.x ?? ctx.world.size * 0.5;
    const ry = player.surfaceReturnY ?? (portal ? portal.y + 135 : ctx.world.size * 0.5);
    const safe = ctx.world.resolvePlayerPosition(rx, ry, CONFIG.PLAYER_RADIUS);
    transitionPlayerToLayer(
      ctx,
      player,
      'surface',
      0,
      safe.x,
      safe.y,
      portal?.regionName || 'Surface',
      `Exited ${portal?.regionName || 'Ruined Mineshaft'}`,
      now
    );
    return { ok: true, layer: 'surface', instanceId: 0 };
  }

  return { ok: false };
}

/**
 * Automatic walk-through exit when a player walks all the way into the bright open
 * daylight threshold of a Cave exit tunnel or the sunlit Ruined Mineshaft exit ramp!
 */
export function checkUndergroundWalkThroughExit(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer,
  now: number
): boolean {
  if (player.isDead || now < (player.undergroundPortalCooldownUntil || 0)) return false;
  if (player.worldLayer === 'cave') {
    const exit = findNearestCaveExitForPlayer(ctx, player, CAVE_EXIT_WALK_RADIUS);
    if (exit) {
      return handleUndergroundPortalCore(ctx, player.id, 'exit_cave', exit.sourceEntranceId, now).ok;
    }
  } else if (player.worldLayer === 'mineshaft' && player.worldLayerInstanceId) {
    const currentDay = ctx.getDayCycleSnapshot().dayNumber;
    const inst = ctx.undergroundService.getOrCreateMineshaftInstance(player.worldLayerInstanceId, currentDay);
    if (Math.hypot(player.x - inst.exitX, player.y - inst.exitY) <= 72) {
      return handleUndergroundPortalCore(ctx, player.id, 'exit_mineshaft', player.worldLayerInstanceId, now).ok;
    }
  }
  return false;
}
