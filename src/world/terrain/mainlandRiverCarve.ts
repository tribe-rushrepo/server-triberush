import type {
  WorldBushNode,
  WorldFallenLogNode,
  WorldFlowerNode,
  WorldLakeNode,
  WorldMudNode,
  WorldMushroomNode,
  WorldPondNode,
  WorldRockNode,
  WorldTallgrassFieldNode,
  WorldTreeNode
} from '../../models/types.js';
import type { SpeedZone } from './terrainContours.js';
import { isPointInMainlandRiver } from './mainlandRiver.js';

export interface BackendRiverCarveTarget {
  readonly size: number;
  readonly lakes: WorldLakeNode[];
  readonly ponds: WorldPondNode[];
  readonly mudPatches: WorldMudNode[];
  readonly fallenLogs: WorldFallenLogNode[];
  readonly trees: WorldTreeNode[];
  readonly rocks: WorldRockNode[];
  readonly bushes: WorldBushNode[];
  readonly flowers: WorldFlowerNode[];
  readonly mushrooms: WorldMushroomNode[];
  readonly tallgrassFields: WorldTallgrassFieldNode[];
  readonly lakesById: Map<number, WorldLakeNode>;
  readonly pondsById: Map<number, WorldPondNode>;
  readonly treesById: Map<number, WorldTreeNode>;
  readonly rocksById: Map<number, WorldRockNode>;
  readonly bushesById: Map<number, WorldBushNode>;
  readonly mushroomsById: Map<number, WorldMushroomNode>;
  readonly speedZoneBuckets: Map<number, SpeedZone[]>;
  removeSolidCollider(kind: 'tree' | 'rock' | 'log', id: number, x: number, y: number, radius: number): void;
  rebuildNodeSpatialIndexes(): void;
}

function pruneSpeedZonesAt(buckets: Map<number, SpeedZone[]>, x: number, y: number): void {
  for (const list of buckets.values()) {
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].x === x && list[i].y === y) list.splice(i, 1);
    }
  }
}

/**
 * Post-generation River Corridor Carve (zero RNG drift on existing biome nodes!).
 * Removes only natural terrain features overlapping the Mainland River so zero existing
 * lakes, mud patches, trees, rocks, or standing player bases outside the river ever shift.
 */
export function carveMainlandRiverCorridor(
  target: BackendRiverCarveTarget,
  deferSpatialRebuild = false
): boolean {
  const sz = target.size;
  if (sz < 50000) return false;

  const filterInPlace = <T>(arr: T[], keep: (item: T) => boolean): boolean => {
    let w = 0;
    for (let i = 0; i < arr.length; i++) {
      if (keep(arr[i])) arr[w++] = arr[i];
    }
    const changed = w !== arr.length;
    arr.length = w;
    return changed;
  };

  filterInPlace(target.lakes, (lk) => {
    if (!isPointInMainlandRiver(lk.x, lk.y, sz, lk.outerRadius + 64)) return true;
    target.lakesById.delete(lk.id);
    pruneSpeedZonesAt(target.speedZoneBuckets, lk.x, lk.y);
    return false;
  });
  filterInPlace(target.ponds, (pd) => {
    if (!isPointInMainlandRiver(pd.x, pd.y, sz, pd.radius + 54)) return true;
    target.pondsById.delete(pd.id);
    pruneSpeedZonesAt(target.speedZoneBuckets, pd.x, pd.y);
    return false;
  });
  filterInPlace(target.mudPatches, (md) => {
    if (!isPointInMainlandRiver(md.x, md.y, sz, md.radius + 48)) return true;
    pruneSpeedZonesAt(target.speedZoneBuckets, md.x, md.y);
    return false;
  });
  filterInPlace(target.fallenLogs, (lg) => {
    if (!isPointInMainlandRiver(lg.x, lg.y, sz, lg.mossRadius + 24)) return true;
    target.removeSolidCollider('log', lg.id, lg.x, lg.y, lg.coreRadius);
    pruneSpeedZonesAt(target.speedZoneBuckets, lg.x, lg.y);
    return false;
  });
  const prunedTrees = filterInPlace(target.trees, (t) => {
    if (!isPointInMainlandRiver(t.x, t.y, sz, t.trunkRadius + 36)) return true;
    target.treesById.delete(t.id);
    target.removeSolidCollider('tree', t.id, t.x, t.y, t.trunkRadius);
    return false;
  });
  const prunedRocks = filterInPlace(target.rocks, (r) => {
    if (!isPointInMainlandRiver(r.x, r.y, sz, r.radius + 26)) return true;
    target.rocksById.delete(r.id);
    target.removeSolidCollider('rock', r.id, r.x, r.y, r.radius);
    return false;
  });
  const prunedBushes = filterInPlace(target.bushes, (b) => {
    if (!isPointInMainlandRiver(b.x, b.y, sz, b.radius + 22)) return true;
    target.bushesById.delete(b.id);
    return false;
  });
  filterInPlace(target.flowers, (fl) => !isPointInMainlandRiver(fl.x, fl.y, sz, 24));
  const prunedMushrooms = filterInPlace(target.mushrooms, (m) => {
    if (!isPointInMainlandRiver(m.x, m.y, sz, 26)) return true;
    target.mushroomsById.delete(m.id);
    return false;
  });
  const prunedTallgrass = filterInPlace(target.tallgrassFields, (f) => {
    if (f.isSnow) return true;
    for (let i = 0; i < f.lobes.length; i++) {
      const l = f.lobes[i];
      if (isPointInMainlandRiver(l.cx, l.cy, sz, Math.max(l.rx, l.ry) + 32)) return false;
    }
    return true;
  });

  const changed = prunedTrees || prunedRocks || prunedBushes || prunedMushrooms || prunedTallgrass;
  if (changed && !deferSpatialRebuild) {
    target.rebuildNodeSpatialIndexes();
  }
  return changed;
}
