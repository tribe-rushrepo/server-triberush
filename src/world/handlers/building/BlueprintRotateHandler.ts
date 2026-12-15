import { CONFIG } from '../../../config/index.js';
import type { RotationQuarter, WallOrientation } from '../../../models/types.js';
import { getEffectiveStructureTiles, releaseSeatedPlayersOnBench } from './BenchAndFloorHandler.js';
import { doesWallOverlapAnyStructure } from './BoxHutInteriorHelper.js';
import { snapGridLine, snapTileCenter, type WorldRoomContext } from '../roomContext.js';

export function handleBlueprintRotateEntityCore(
  ctx: WorldRoomContext,
  playerId: string,
  targetKind: 'wall' | 'structure' | 'torch',
  targetId: number
): { ok: boolean; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };
  if (ctx.countPlayerItem(player, 'blueprint') < 1) {
    return { ok: false, error: 'Hold a Base Blueprint to rotate structures.' };
  }

  if (targetKind === 'torch') {
    const torch = ctx.placedTorches.get(targetId);
    if (!torch) return { ok: false, error: 'Long Torch not found.' };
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

  if (targetKind === 'structure') {
    const s = ctx.placedStructures.get(targetId);
    if (!s) return { ok: false, error: 'Structure not found.' };
    if (!ctx.canTribeManageEntity(player, s.ownerId, s.tribeId)) {
      return {
        ok: false,
        error: 'Only the Tribe Host or members with Build Permission can rotate this structure.'
      };
    }
    if (
      s.kind !== 'watchtower' &&
      s.kind !== 'dock_hut' &&
      s.kind !== 'wall_gate' &&
      s.kind !== 'hut_box' &&
      s.kind !== 'townhall' &&
      s.kind !== 'bench_chair' &&
      s.kind !== 'windmill' &&
      s.kind !== 'water_wheel' &&
      s.kind !== 'well_water' &&
      s.kind !== 'haybale'
    ) {
      return { ok: false, error: 'This structure cannot be rotated.' };
    }
    const nextRot = ((s.rotationQuarter + 1) & 3) as RotationQuarter;
    if (s.kind === 'townhall') {
      const eff = getEffectiveStructureTiles(7, 6, nextRot);
      const nextX = eff.tilesW % 2 === 1 ? snapTileCenter(s.x) : snapGridLine(s.x);
      const nextY = eff.tilesH % 2 === 1 ? snapTileCenter(s.y) : snapGridLine(s.y);
      const halfW = (eff.tilesW * CONFIG.BUILD_GRID_SIZE) / 2;
      const halfH = (eff.tilesH * CONFIG.BUILD_GRID_SIZE) / 2;
      const thClaims = ctx.totemService.findClaimsForTribe(
        s.tribeId ?? player.tribeId,
        ctx.placedTotems.values()
      );
      if (
        thClaims.length > 0 &&
        !ctx.totemService.findCoveringTribeClaim(
          s.tribeId ?? player.tribeId,
          nextX,
          nextY,
          halfW - 2,
          halfH - 2,
          thClaims
        )
      ) {
        return { ok: false, error: 'Rotated Townhall would extend outside Tribe territory.' };
      }
      ctx.world.removeBoxCollider('structure', s.id, s.x, s.y, 232, 232);
      const blockedRot =
        ctx.farmingService.hasFarmlandInRect(nextX, nextY, halfW - 4, halfH - 4) ||
        ctx.world.overlapsWaterOrMud(nextX, nextY, Math.min(halfW, halfH) - 10) ||
        ctx.world.overlapsAnySolid(nextX, nextY, Math.min(halfW, halfH) - 10);
      if (blockedRot) {
        ctx.registerStructureColliders(s);
        return { ok: false, error: 'Not enough clear space to rotate Townhall here.' };
      }
      s.x = nextX;
      s.y = nextY;
      s.tilesW = eff.tilesW;
      s.tilesH = eff.tilesH;
      s.rotationQuarter = nextRot;
    } else {
      if (s.kind === 'wall_gate') {
        ctx.world.removeBoxCollider('structure', s.id, s.x, s.y, 70, 70);
        ctx.world.removeSolidCollider('structure', s.id, s.x, s.y, 72);
      } else if (s.kind === 'hut_box') {
        ctx.world.removeBoxHutColliders(s.id, s.x, s.y);
      } else if (s.kind === 'bench_chair') {
        ctx.world.removeBoxCollider('structure', s.id, s.x, s.y, 68, 68);
        releaseSeatedPlayersOnBench(ctx, s.id);
      }
      s.rotationQuarter = nextRot;
      if (s.kind === 'bench_chair') {
        const eff = getEffectiveStructureTiles(2, 1, s.rotationQuarter);
        s.tilesW = eff.tilesW;
        s.tilesH = eff.tilesH;
      }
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
  const wallClaims = ctx.totemService.findClaimsForTribe(
    wall.tribeId ?? player.tribeId,
    ctx.placedTotems.values()
  );
  const nextOri: WallOrientation = wall.orientation === 'h' ? 'v' : 'h';
  const wallClaim = ctx.totemService.findCoveringTribeClaim(
    wall.tribeId ?? player.tribeId,
    wall.x,
    wall.y,
    nextOri === 'h' ? wall.length / 2 - 2 : 0,
    nextOri === 'v' ? wall.length / 2 - 2 : 0,
    wallClaims
  );
  if (wallClaims.length > 0 && !wallClaim) {
    return { ok: false, error: 'Rotated wall would extend outside Tribe territory.' };
  }
  if (doesWallOverlapAnyStructure(ctx.placedStructures, wall.x, wall.y, nextOri, wall.length)) {
    return { ok: false, error: 'Rotated wall would intersect a structure.' };
  }
  const oldHalfW = wall.orientation === 'h' ? wall.length / 2 : wall.thickness / 2;
  const oldHalfH = wall.orientation === 'h' ? wall.thickness / 2 : wall.length / 2;
  ctx.world.removeBoxCollider('wall', wall.id, wall.x, wall.y, oldHalfW, oldHalfH);

  wall.orientation = nextOri;
  const newHalfW = wall.orientation === 'h' ? wall.length / 2 : wall.thickness / 2;
  const newHalfH = wall.orientation === 'h' ? wall.thickness / 2 : wall.length / 2;
  ctx.world.addBoxCollider({
    kind: 'wall',
    id: wall.id,
    x: wall.x,
    y: wall.y,
    halfW: newHalfW,
    halfH: newHalfH
  });
  ctx.emitRosterEvent({ type: 'WALL_PLACED', wall });
  if (wallClaim && wallClaim.kind !== 'banner') {
    ctx.syncStandingBaseAutosave(wallClaim.tribeId || wallClaim.ownerId || wall.ownerId);
  } else {
    ctx.markWorldStateDirty();
  }
  return { ok: true };
}
