import { CONFIG } from '../../../config/index.js';
import type { RotationQuarter, WallOrientation } from '../../../models/types.js';
import { getEffectiveStructureTiles } from './BenchAndFloorHandler.js';
import { doesWallOverlapAnyStructure } from './BoxHutInteriorHelper.js';
import { unregisterStructureCollidersCore } from './buildingLimitHelper.js';
import { getWallOuterEndpoints, isStructuralWallTier, validateStructuralWallPlacement } from '../../structuralRoofEngine.js';
import { syncWallAndNeighborCollidersCore } from './StructuralWallHelper.js';
import { recomputeAndSyncStructuralBuildingsCore } from './StructuralBuildingDamageHandler.js';
import { isPlayerOnSurfaceLayer } from '../player/playerStateGuards.js';
import { snapGridLine, snapTileCenter, type WorldRoomContext } from '../roomContext.js';

const BLUEPRINT_ROTATE_MAX_DIST = 340;

export function handleBlueprintRotateEntityCore(
  ctx: WorldRoomContext,
  playerId: string,
  targetKind: 'wall' | 'structure' | 'chest' | 'torch',
  targetId: number
): { ok: boolean; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };
  if (!isPlayerOnSurfaceLayer(player)) return { ok: false, error: 'Return to the surface to rotate structures.' };
  if (ctx.countPlayerItem(player, 'blueprint') < 1) {
    return { ok: false, error: 'Hold a Base Blueprint to rotate structures.' };
  }
  const now = Date.now();
  if (now < player.combatUntil) {
    return { ok: false, error: 'Cannot rotate structures during Combat Mode.' };
  }

  if (targetKind === 'torch') {
    const torch = ctx.placedTorches.get(targetId);
    if (!torch) return { ok: false, error: 'Long Torch not found.' };
    if (Math.hypot(torch.x - player.x, torch.y - player.y) > BLUEPRINT_ROTATE_MAX_DIST) {
      return { ok: false, error: 'Walk closer to rotate this Long Torch.' };
    }
    if (!ctx.canTribeManageEntity(player, torch.ownerId, torch.ownerTribeId)) {
      return { ok: false, error: 'Only Tribe builders can rotate this Long Torch.' };
    }
    torch.orientation = torch.orientation === 'v' ? 'h' : 'v';
    ctx.emitRosterEvent({ type: 'TORCH_PLACED', torch });
    const tTotem = ctx.totemService.findTotemForTribe(
      torch.ownerTribeId ?? player.tribeId,
      ctx.placedTotems.values()
    );
    ctx.syncStandingBaseAutosave(tTotem?.tribeId || tTotem?.ownerId || torch.ownerId);
    return { ok: true };
  }

  if (targetKind === 'chest') {
    const chest = ctx.placedChests.get(targetId);
    if (!chest) return { ok: false, error: 'Container not found.' };
    if (chest.variant !== 'barrel') {
      return { ok: false, error: 'Only Storage Barrels can be rotated.' };
    }
    if (Math.hypot(chest.x - player.x, chest.y - player.y) > BLUEPRINT_ROTATE_MAX_DIST) {
      return { ok: false, error: 'Walk closer to rotate this Storage Barrel.' };
    }
    if (!ctx.canTribeManageEntity(player, chest.ownerId, chest.ownerTribeId)) {
      return { ok: false, error: 'Only Tribe builders can rotate this Storage Barrel.' };
    }
    chest.rotationQuarter = (((chest.rotationQuarter ?? 0) + 1) & 3) as RotationQuarter;
    ctx.emitRosterEvent({
      type: 'CHEST_PLACED',
      chest: {
        id: chest.id,
        x: chest.x,
        y: chest.y,
        radius: chest.radius,
        variant: 'barrel',
        rotationQuarter: chest.rotationQuarter,
        ownerId: chest.ownerId,
        ownerTribeId: chest.ownerTribeId,
        signItemId: chest.signItemId ?? null
      }
    });
    const cTotem = ctx.totemService.findTotemForTribe(
      chest.ownerTribeId ?? player.tribeId,
      ctx.placedTotems.values()
    );
    ctx.syncStandingBaseAutosave(cTotem?.tribeId || cTotem?.ownerId || chest.ownerId);
    return { ok: true };
  }

  if (targetKind === 'structure') {
    const s = ctx.placedStructures.get(targetId);
    if (!s) return { ok: false, error: 'Structure not found.' };
    if (!ctx.canTribeManageEntity(player, s.ownerId, s.tribeId)) {
      return {
        ok: false,
        error: 'Only the Tribe Host or members with Build Permission can rotate this structure.'
      };
    }
    if (Math.hypot(s.x - player.x, s.y - player.y) > BLUEPRINT_ROTATE_MAX_DIST) {
      return { ok: false, error: 'Walk closer to rotate this structure.' };
    }
    if (s.lastDamagedAt > 0 && now - s.lastDamagedAt < CONFIG.BLUEPRINT_RAID_LOCK_MS) {
      return { ok: false, error: 'Raid Lock active: structure took damage within the last 60s.' };
    }
    if (
      s.kind !== 'watchtower' &&
      s.kind !== 'dock_hut' &&
      s.kind !== 'wall_gate' &&
      s.kind !== 'bench_chair' &&
      s.kind !== 'survival_tent' &&
      s.kind !== 'windmill' &&
      s.kind !== 'water_wheel' &&
      s.kind !== 'well_water' &&
      s.kind !== 'furnace' &&
      s.kind !== 'haybale'
    ) {
      return { ok: false, error: 'This structure cannot be rotated.' };
    }
    const nextRot = ((s.rotationQuarter + 1) & 3) as RotationQuarter;
    unregisterStructureCollidersCore(ctx, s);
    s.rotationQuarter = nextRot;
    if (s.kind === 'bench_chair') {
      const eff = getEffectiveStructureTiles(2, 1, s.rotationQuarter);
      s.tilesW = eff.tilesW;
      s.tilesH = eff.tilesH;
    }
    ctx.registerStructureColliders(s);
    ctx.emitRosterEvent({ type: 'STRUCTURE_PLACED', structure: s });
    const sTotem = ctx.totemService.findTotemForTribe(
      s.tribeId ?? player.tribeId,
      ctx.placedTotems.values()
    );
    ctx.syncStandingBaseAutosave(sTotem?.tribeId || sTotem?.ownerId || s.ownerId);
    return { ok: true };
  }

  const wall = ctx.placedWalls.get(targetId);
  if (!wall) return { ok: false, error: 'Wall not found.' };
  if (!ctx.canTribeManageEntity(player, wall.ownerId, wall.tribeId)) {
    return {
      ok: false,
      error: 'Only the Tribe Host or members with Build Permission can rotate this wall.'
    };
  }
  if (Math.hypot(wall.x - player.x, wall.y - player.y) > BLUEPRINT_ROTATE_MAX_DIST) {
    return { ok: false, error: 'Walk closer to rotate this wall.' };
  }
  const sharedRotBld = ctx.structuralRoofEngine.getBuildingByWallId(wall.id);
  const latestRotHit = Math.max(wall.lastDamagedAt || 0, sharedRotBld?.lastDamagedAt || 0);
  if (latestRotHit > 0 && now - latestRotHit < CONFIG.BLUEPRINT_RAID_LOCK_MS) {
    return { ok: false, error: 'Raid Lock active: structure took damage within the last 60s.' };
  }
  const wallClaims = ctx.totemService.findClaimsForTribe(
    wall.tribeId ?? player.tribeId,
    ctx.placedTotems.values()
  );
  const nextOri: WallOrientation = wall.orientation === 'h' ? 'v' : 'h';
  const is1x1 = wall.length <= CONFIG.WALL_1X1_LENGTH + 4;
  const nextX = is1x1 && nextOri === 'h' ? snapTileCenter(wall.x) : snapGridLine(wall.x);
  const nextY = is1x1 && nextOri === 'v' ? snapTileCenter(wall.y) : snapGridLine(wall.y);
  const wallClaim = ctx.totemService.findCoveringTribeClaim(
    wall.tribeId ?? player.tribeId,
    nextX,
    nextY,
    nextOri === 'h' ? wall.length / 2 - 2 : 0,
    nextOri === 'v' ? wall.length / 2 - 2 : 0,
    wallClaims
  );
  if (wallClaims.length > 0 && !wallClaim) {
    return { ok: false, error: 'Rotated wall would extend outside Tribe territory.' };
  }
  for (const w of ctx.placedWalls.values()) {
    if (w.id === wall.id) continue;
    if (w.orientation === nextOri) {
      const minGap = (w.length + wall.length) / 2 - 2;
      if (nextOri === 'h' && w.y === nextY && Math.abs(w.x - nextX) < minGap) {
        return { ok: false, error: 'A wall already spans this grid line.' };
      }
      if (nextOri === 'v' && w.x === nextX && Math.abs(w.y - nextY) < minGap) {
        return { ok: false, error: 'A wall already spans this grid line.' };
      }
    }
  }
  const structRotErr = validateStructuralWallPlacement(
    ctx.placedWalls,
    ctx.placedFloorTiles,
    nextX,
    nextY,
    nextOri,
    wall.length,
    wall.wallTier,
    wall.ownerId,
    wall.tribeId,
    wall.id
  );
  if (structRotErr) return { ok: false, error: structRotErr };
  if (doesWallOverlapAnyStructure(ctx.placedStructures, nextX, nextY, nextOri, wall.length)) {
    return { ok: false, error: 'Rotated wall would intersect a structure.' };
  }
  const oldPts = getWallOuterEndpoints(wall);
  const clearHalf = Math.max(wall.length / 2 + 12, CONFIG.WALL_LENGTH / 2 + 12);
  ctx.world.removeBoxCollider('wall', wall.id, wall.x, wall.y, clearHalf, clearHalf);

  wall.x = nextX;
  wall.y = nextY;
  wall.orientation = nextOri;
  syncWallAndNeighborCollidersCore(ctx, wall, oldPts);
  ctx.emitRosterEvent({ type: 'WALL_PLACED', wall });
  if (isStructuralWallTier(wall.wallTier)) {
    recomputeAndSyncStructuralBuildingsCore(ctx);
  }
  if (wallClaim && wallClaim.kind !== 'banner') {
    ctx.syncStandingBaseAutosave(wallClaim.tribeId || wallClaim.ownerId || wall.ownerId);
  } else {
    ctx.markWorldStateDirty();
  }
  return { ok: true };
}
