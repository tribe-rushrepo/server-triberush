import { CONFIG } from '../../../config/index.js';
import type {
  ActiveWorldPlayer,
  CompletedBuildingStructure,
  WorldPlacedWall
} from '../../../models/types.js';
import { isStructuralWallTier } from '../../structuralRoofEngine.js';
import type { WorldRoomContext } from '../roomContext.js';
import { syncWallAndNeighborCollidersCore } from './StructuralWallHelper.js';

export function recomputeAndSyncStructuralBuildingsCore(
  ctx: WorldRoomContext,
  opts?: { forceBroadcast?: boolean; suppressCollapseVfx?: boolean }
): { changed: boolean; collapsedTiles: Array<{ col: number; row: number }> } {
  const res = ctx.structuralRoofEngine.recompute(
    ctx.placedWalls,
    ctx.placedFloorTiles,
    ctx.placedStructures
  );
  if (res.changed || opts?.forceBroadcast) {
    ctx.emitRosterEvent({
      type: 'STRUCTURAL_BUILDINGS_SYNC',
      buildings: ctx.structuralRoofEngine.serializeAll(),
      ...(!opts?.suppressCollapseVfx && res.collapsedTiles.length > 0
        ? { collapsedTiles: res.collapsedTiles }
        : {})
    });
  }
  return res;
}

/**
 * Applies damage to a unified CompletedBuildingStructure (whether struck on a Build Wall,
 * Wall Door, or generated Roof section). Reaching 0 HP atomically destroys ALL connected
 * walls, doors, and roof sections belonging to this building while leaving interior chests,
 * stations, floor tiles, and Townhall Pillars intact.
 */
export function damageCompletedBuildingCore(
  ctx: WorldRoomContext,
  buildingId: number,
  damage: number,
  now: number,
  opts?: { dropSalvage?: boolean }
): { ok: boolean; destroyed: boolean; building?: CompletedBuildingStructure } {
  const building = ctx.structuralRoofEngine.buildingsById.get(buildingId);
  if (!building) return { ok: false, destroyed: false };

  const dmg = Math.max(1, Math.round(damage));
  building.hp = Math.max(0, building.hp - dmg);
  building.lastDamagedAt = now;

  const allPieceIds = [...building.wallIds, ...building.doorIds];
  const destroyed = building.hp <= 0;

  if (!destroyed) {
    const ratio = building.maxHp > 0 ? building.hp / building.maxHp : 1;
    for (let i = 0; i < allPieceIds.length; i++) {
      const w = ctx.placedWalls.get(allPieceIds[i]);
      if (!w) continue;
      w.lastDamagedAt = now;
      w.hpRatio = ratio;
    }
    ctx.markWorldStateDirty();
    ctx.broadcastProximityEvent(building.cx, building.cy, {
      type: 'STRUCTURAL_BUILDING_UPDATED',
      building: {
        ...building,
        enclosedTileKeys: [...building.enclosedTileKeys],
        wallIds: [...building.wallIds],
        doorIds: [...building.doorIds]
      }
    });
    return { ok: true, destroyed: false, building };
  }

  // Shared HP hit 0 -> atomically destroy all connected Build Walls, Wall Doors, and Roof!
  const destroyedWallIds: number[] = [];
  const removedSnapshots: WorldPlacedWall[] = [];
  for (let i = 0; i < allPieceIds.length; i++) {
    const wid = allPieceIds[i];
    const w = ctx.placedWalls.get(wid);
    if (!w) continue;
    removedSnapshots.push(w);
    destroyedWallIds.push(wid);
    ctx.placedWalls.delete(wid);
  }
  for (let i = 0; i < removedSnapshots.length; i++) {
    syncWallAndNeighborCollidersCore(ctx, removedSnapshots[i]);
  }

  if (opts?.dropSalvage !== false) {
    const woodDrops = Math.min(36, Math.max(6, Math.round(allPieceIds.length * 2)));
    const stoneDrops = Math.min(24, Math.max(4, Math.round(allPieceIds.length * 1.2)));
    ctx.spawnGroundDrop('wood', woodDrops, building.cx, building.cy);
    ctx.spawnGroundDrop('stone', stoneDrops, building.cx + 18, building.cy);
  }

  const tileKeysCopy = [...building.enclosedTileKeys];
  ctx.emitRosterEvent({
    type: 'STRUCTURAL_BUILDING_DESTROYED',
    buildingId: building.id,
    destroyedWallIds,
    tileKeys: tileKeysCopy,
    cx: building.cx,
    cy: building.cy
  });

  recomputeAndSyncStructuralBuildingsCore(ctx, { forceBroadcast: true });
  ctx.syncStandingBaseAutosave(building.tribeId || building.ownerId, now);
  ctx.markWorldStateDirty();
  return { ok: true, destroyed: true, building };
}

/**
 * Unified wall/door damage entrypoint for melee, arrows, hitscan, vehicles, spires, and NPCs.
 * Automatically routes hits on any piece belonging to a Completed Building Structure into
 * its shared HP pool; unenclosed walls & outdoor Wall Fences take normal piece damage.
 */
export function damageWallOrBuildingCore(
  ctx: WorldRoomContext,
  wallId: number,
  damage: number,
  now: number,
  opts?: { dropSalvage?: boolean }
): { ok: boolean; destroyed: boolean; wasSharedBuilding: boolean } {
  const wall = ctx.placedWalls.get(wallId);
  if (!wall) return { ok: false, destroyed: false, wasSharedBuilding: false };

  const sharedBuilding = ctx.structuralRoofEngine.getBuildingByWallId(wall.id);
  if (sharedBuilding) {
    const res = damageCompletedBuildingCore(ctx, sharedBuilding.id, damage, now, opts);
    return { ok: res.ok, destroyed: res.destroyed, wasSharedBuilding: true };
  }

  wall.hp = Math.max(0, wall.hp - Math.max(1, Math.round(damage)));
  wall.lastDamagedAt = now;
  wall.hpRatio = wall.maxHp > 0 ? wall.hp / wall.maxHp : 1;
  const destroyed = wall.hp <= 0;

  if (destroyed) {
    ctx.placedWalls.delete(wall.id);
    syncWallAndNeighborCollidersCore(ctx, wall);
    if (opts?.dropSalvage !== false) {
      ctx.spawnGroundDrop('wood', 3, wall.x, wall.y);
      if (isStructuralWallTier(wall.wallTier)) {
        ctx.spawnGroundDrop('stone', 2, wall.x + 10, wall.y);
      }
    }
    if (isStructuralWallTier(wall.wallTier)) {
      recomputeAndSyncStructuralBuildingsCore(ctx);
    }
    ctx.syncStandingBaseAutosave(wall.tribeId || wall.ownerId, now);
    ctx.markWorldStateDirty();
  }

  const payload = {
    type: 'WALL_HIT',
    id: wall.id,
    hp: wall.hp,
    maxHp: wall.maxHp,
    lastDamagedAt: wall.lastDamagedAt,
    destroyed
  };
  if (destroyed) ctx.emitRosterEvent(payload);
  else ctx.broadcastProximityEvent(wall.x, wall.y, payload);

  return { ok: true, destroyed, wasSharedBuilding: false };
}

/**
 * Finds the nearest hostile completed building whose generated roof footprint is struck
 * by an attacker's swing arc (allows attacking a roof section directly to damage shared HP).
 */
export function findHostileRoofTargetForSwing(
  ctx: WorldRoomContext,
  attacker: ActiveWorldPlayer,
  dirX: number,
  dirY: number,
  reach: number
): CompletedBuildingStructure | null {
  if (ctx.structuralRoofEngine.buildingsById.size === 0) return null;
  const tile = CONFIG.BUILD_GRID_SIZE;
  const maxDist = reach + 18;
  let best: { building: CompletedBuildingStructure; dist: number } | null = null;

  for (const b of ctx.structuralRoofEngine.buildingsById.values()) {
    if (b.ownerId === attacker.id || (attacker.tribeId && b.tribeId === attacker.tribeId)) {
      continue;
    }
    for (let i = 0; i < b.enclosedTileKeys.length; i++) {
      const tk = b.enclosedTileKeys[i];
      const sep = tk.indexOf(',');
      const col = Number(tk.slice(0, sep));
      const row = Number(tk.slice(sep + 1));
      const minX = col * tile;
      const maxX = minX + tile;
      const minY = row * tile;
      const maxY = minY + tile;
      const cx = Math.max(minX, Math.min(attacker.x, maxX));
      const cy = Math.max(minY, Math.min(attacker.y, maxY));
      const dx = cx - attacker.x;
      const dy = cy - attacker.y;
      const dist = Math.hypot(dx, dy);
      if (dist > maxDist) continue;
      const dot = dist > 0.001 ? (dx / dist) * dirX + (dy / dist) * dirY : 1;
      if (dist > 8 && dot < 0.25) continue;
      if (!best || dist < best.dist) {
        best = { building: b, dist };
      }
    }
  }

  return best ? best.building : null;
}

/**
 * Ray-tests a projectile/hitscan segment against hostile generated roof footprints.
 */
export function findFirstHostileRoofHitAlongRay(
  ctx: WorldRoomContext,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  ownerId: string,
  ownerTribeId: string | null,
  maxT: number
): { buildingId: number; t: number; x: number; y: number } | null {
  if (ctx.structuralRoofEngine.buildingsById.size === 0) return null;
  const tile = CONFIG.BUILD_GRID_SIZE;
  const dx = bx - ax;
  const dy = by - ay;
  let best: { buildingId: number; t: number; x: number; y: number } | null = null;
  let bestT = maxT;

  for (const b of ctx.structuralRoofEngine.buildingsById.values()) {
    if (b.ownerId === ownerId || (ownerTribeId && b.tribeId === ownerTribeId)) continue;
    for (let i = 0; i < b.enclosedTileKeys.length; i++) {
      const tk = b.enclosedTileKeys[i];
      const sep = tk.indexOf(',');
      const col = Number(tk.slice(0, sep));
      const row = Number(tk.slice(sep + 1));
      const minX = col * tile;
      const maxX = minX + tile;
      const minY = row * tile;
      const maxY = minY + tile;

      let tMin = 0;
      let tMax = bestT;
      if (Math.abs(dx) < 1e-8) {
        if (ax < minX || ax > maxX) continue;
      } else {
        const inv = 1 / dx;
        let t1 = (minX - ax) * inv;
        let t2 = (maxX - ax) * inv;
        if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
        tMin = Math.max(tMin, t1);
        tMax = Math.min(tMax, t2);
        if (tMin > tMax) continue;
      }
      if (Math.abs(dy) < 1e-8) {
        if (ay < minY || ay > maxY) continue;
      } else {
        const inv = 1 / dy;
        let t1 = (minY - ay) * inv;
        let t2 = (maxY - ay) * inv;
        if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
        tMin = Math.max(tMin, t1);
        tMax = Math.min(tMax, t2);
        if (tMin > tMax) continue;
      }
      if (tMin > 0.001 && tMin < bestT) {
        bestT = tMin;
        best = { buildingId: b.id, t: tMin, x: ax + dx * tMin, y: ay + dy * tMin };
      }
    }
  }
  return best;
}
