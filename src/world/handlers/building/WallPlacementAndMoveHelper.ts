import { CONFIG } from '../../../config/index.js';
import type { ItemDefinition } from '../../../data/items/index.js';
import type {
  ActiveWorldPlayer,
  WallOrientation,
  WorldPlacedTotem,
  WorldPlacedWall
} from '../../../models/types.js';
import {
  getWallOuterEndpoints,
  isStructuralWallTier,
  validateStructuralWallPlacement
} from '../../structuralRoofEngine.js';
import { snapGridLine, snapTileCenter, type WorldRoomContext } from '../roomContext.js';
import { doesWallOverlapAnyStructure } from './BoxHutInteriorHelper.js';
import { checkWallBuildLimits } from './buildingLimitHelper.js';
import { recomputeAndSyncStructuralBuildingsCore } from './StructuralBuildingDamageHandler.js';
import { syncWallAndNeighborCollidersCore } from './StructuralWallHelper.js';

export function placeWallEntityCore(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer,
  itemDef: ItemDefinition & { placeable: NonNullable<ItemDefinition['placeable']> },
  rawX: number,
  rawY: number,
  orientation: WallOrientation | undefined,
  tribeClaims: WorldPlacedTotem[],
  now: number,
  onConsumeCost: () => number | void,
  syncAfterPlace: (claim: WorldPlacedTotem) => void
): { ok: boolean; action?: 'wall_placed'; wall?: WorldPlacedWall; error?: string } {
  const placeCfg = itemDef.placeable;
  const wallTier = placeCfg.wallTier;
  const wallCapErr = checkWallBuildLimits(ctx, player.id, wallTier);
  if (wallCapErr) return { ok: false, error: wallCapErr };

  const wallOri: WallOrientation = orientation === 'v' ? 'v' : 'h';
  const length = placeCfg.length ?? CONFIG.WALL_LENGTH;
  const is1x1Wall = length <= CONFIG.WALL_1X1_LENGTH + 4;
  const placeX = is1x1Wall && wallOri === 'h' ? snapTileCenter(rawX) : snapGridLine(rawX);
  const placeY = is1x1Wall && wallOri === 'v' ? snapTileCenter(rawY) : snapGridLine(rawY);
  const thickness = placeCfg.thickness ?? CONFIG.WALL_THICKNESS;
  const halfW = wallOri === 'h' ? length / 2 : thickness / 2;
  const halfH = wallOri === 'h' ? thickness / 2 : length / 2;

  if (Math.hypot(placeX - player.x, placeY - player.y) > placeCfg.maxDistance + 48) {
    return { ok: false, error: 'Place wall closer to your marble.' };
  }
  const wallClaim = ctx.totemService.findCoveringTribeClaim(
    player.tribeId,
    placeX,
    placeY,
    wallOri === 'h' ? length / 2 - 2 : 0,
    wallOri === 'v' ? length / 2 - 2 : 0,
    tribeClaims
  );
  if (!wallClaim) {
    return { ok: false, error: 'Walls must stay inside your Tribe Totem or Pole Banner territory.' };
  }

  for (const w of ctx.placedWalls.values()) {
    if (w.orientation === wallOri) {
      const minGap = (w.length + length) / 2 - 2;
      if (wallOri === 'h' && w.y === placeY && Math.abs(w.x - placeX) < minGap) {
        return { ok: false, error: 'A wall already spans this grid line.' };
      }
      if (wallOri === 'v' && w.x === placeX && Math.abs(w.y - placeY) < minGap) {
        return { ok: false, error: 'A wall already spans this grid line.' };
      }
    }
  }

  const structErr = validateStructuralWallPlacement(
    ctx.placedWalls,
    ctx.placedFloorTiles,
    placeX,
    placeY,
    wallOri,
    length,
    wallTier,
    player.id,
    player.tribeId
  );
  if (structErr) return { ok: false, error: structErr };
  if (ctx.world.overlapsWaterOrMud(placeX, placeY, 16)) {
    return { ok: false, error: 'Cannot build wall over water or mud.' };
  }
  if (ctx.farmingService.hasFarmlandInRect(placeX, placeY, halfW, halfH)) {
    return { ok: false, error: 'Break Farmland Soil with a Pickaxe before building walls here.' };
  }
  if (ctx.world.overlapsAnySolid(placeX, placeY, 5)) {
    return { ok: false, error: 'Blocked by tree, rock, or structure.' };
  }
  if (doesWallOverlapAnyStructure(ctx.placedStructures, placeX, placeY, wallOri, length)) {
    return { ok: false, error: 'Cannot build walls inside a structure.' };
  }

  const overrideWallHp = onConsumeCost();
  const wallMaxHp = placeCfg.maxHp ?? CONFIG.WALL_MAX_HP;
  const initHp =
    typeof overrideWallHp === 'number' && overrideWallHp > 0
      ? Math.min(wallMaxHp, Math.round(overrideWallHp))
      : wallMaxHp;

  const wall: WorldPlacedWall = {
    id: ctx.nextWallId(),
    x: placeX,
    y: placeY,
    orientation: wallOri,
    ...(wallTier && wallTier !== 'wood' ? { wallTier } : {}),
    ...(wallTier === 'build_door' ? { doorOpen: false } : {}),
    length,
    thickness,
    hp: initHp,
    maxHp: wallMaxHp,
    hpRatio: wallMaxHp > 0 ? initHp / wallMaxHp : 1,
    ownerId: player.id,
    tribeId: player.tribeId,
    createdAt: now,
    lastDamagedAt: 0
  };
  ctx.placedWalls.set(wall.id, wall);
  syncWallAndNeighborCollidersCore(ctx, wall);
  player.structuresBuilt += 1;
  player.score += 15;

  ctx.emitRosterEvent({ type: 'WALL_PLACED', wall });
  if (isStructuralWallTier(wall.wallTier)) {
    recomputeAndSyncStructuralBuildingsCore(ctx);
  }
  syncAfterPlace(wallClaim);
  return { ok: true, action: 'wall_placed', wall };
}

export function moveWallEntityCore(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer,
  targetId: number,
  targetX: number,
  targetY: number,
  orientation: WallOrientation | undefined,
  tribeClaims: WorldPlacedTotem[],
  nowMv: number,
  syncAfterMove: (claim: WorldPlacedTotem) => void
): { ok: boolean; error?: string } {
  const wall = ctx.placedWalls.get(targetId);
  if (!wall) return { ok: false, error: 'Wall not found.' };
  if (!ctx.canTribeManageEntity(player, wall.ownerId, wall.tribeId)) {
    return {
      ok: false,
      error: 'Only the Tribe Host or members with Build Permission can move this wall.'
    };
  }
  const sharedMoveBld = ctx.structuralRoofEngine.getBuildingByWallId(wall.id);
  if (Math.hypot(wall.x - player.x, wall.y - player.y) > 360) {
    return { ok: false, error: 'Walk closer to the wall before moving it.' };
  }
  const latestMvHit = Math.max(wall.lastDamagedAt || 0, sharedMoveBld?.lastDamagedAt || 0);
  if (latestMvHit > 0 && nowMv - latestMvHit < CONFIG.BLUEPRINT_RAID_LOCK_MS) {
    return { ok: false, error: 'Raid Lock active: structure took damage within the last 60s.' };
  }
  const nextOri: WallOrientation =
    orientation === 'h' || orientation === 'v' ? orientation : wall.orientation;
  const is1x1Wall = wall.length <= CONFIG.WALL_1X1_LENGTH + 4;
  const placeX = is1x1Wall && nextOri === 'h' ? snapTileCenter(targetX) : snapGridLine(targetX);
  const placeY = is1x1Wall && nextOri === 'v' ? snapTileCenter(targetY) : snapGridLine(targetY);
  if (Math.hypot(placeX - player.x, placeY - player.y) > 235) {
    return { ok: false, error: 'Move closer to place the wall.' };
  }
  const moveWallClaim = ctx.totemService.findCoveringTribeClaim(
    player.tribeId,
    placeX,
    placeY,
    nextOri === 'h' ? wall.length / 2 - 2 : 0,
    nextOri === 'v' ? wall.length / 2 - 2 : 0,
    tribeClaims
  );
  if (!moveWallClaim) {
    return { ok: false, error: 'Wall must stay inside your Tribe Totem or Pole Banner territory.' };
  }
  for (const w of ctx.placedWalls.values()) {
    if (w.id === wall.id) continue;
    if (w.orientation === nextOri) {
      const minGap = (w.length + wall.length) / 2 - 2;
      if (nextOri === 'h' && w.y === placeY && Math.abs(w.x - placeX) < minGap) {
        return { ok: false, error: 'A wall already spans this grid line.' };
      }
      if (nextOri === 'v' && w.x === placeX && Math.abs(w.y - placeY) < minGap) {
        return { ok: false, error: 'A wall already spans this grid line.' };
      }
    }
  }
  const structMvErr = validateStructuralWallPlacement(
    ctx.placedWalls,
    ctx.placedFloorTiles,
    placeX,
    placeY,
    nextOri,
    wall.length,
    wall.wallTier,
    wall.ownerId,
    wall.tribeId,
    wall.id
  );
  if (structMvErr) return { ok: false, error: structMvErr };
  const oldPts = getWallOuterEndpoints(wall);
  const clearHalf = Math.max(wall.length / 2 + 12, CONFIG.WALL_LENGTH / 2 + 12);
  ctx.world.removeBoxCollider('wall', wall.id, wall.x, wall.y, clearHalf, clearHalf);
  if (
    ctx.world.overlapsWaterOrMud(placeX, placeY, 16) ||
    ctx.world.overlapsAnySolid(placeX, placeY, 5) ||
    doesWallOverlapAnyStructure(ctx.placedStructures, placeX, placeY, nextOri, wall.length)
  ) {
    syncWallAndNeighborCollidersCore(ctx, wall);
    return { ok: false, error: 'Blocked by obstacle or water.' };
  }
  wall.x = placeX;
  wall.y = placeY;
  wall.orientation = nextOri;
  syncWallAndNeighborCollidersCore(ctx, wall, oldPts);
  ctx.emitRosterEvent({ type: 'WALL_PLACED', wall });
  if (isStructuralWallTier(wall.wallTier)) {
    recomputeAndSyncStructuralBuildingsCore(ctx);
  }
  syncAfterMove(moveWallClaim);
  return { ok: true };
}
