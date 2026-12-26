import type { WorldBushNode, WorldMushroomNode, WorldRockNode, WorldTreeNode } from '../../models/types.js';
import type { CompactColliderIndex } from './CompactColliderIndex.js';
import type { CompactNodeSpatialIndex } from './CompactNodeSpatialIndex.js';
import type { CompactRainforestBushStore } from './CompactRainforestBushStore.js';
import type { CompactWildGrassStore } from './CompactWildGrassStore.js';
import type { BoxCollider, SolidCollider } from './terrainContours.js';

export interface SameSeedWorldResetTarget {
  readonly treesById: Map<number, WorldTreeNode>;
  readonly rocksById: Map<number, WorldRockNode>;
  readonly bushesById: Map<number, WorldBushNode>;
  readonly mushroomsById: Map<number, WorldMushroomNode>;
  readonly alteredTreeIds: Set<number>;
  readonly alteredRockIds: Set<number>;
  readonly alteredBushIds: Set<number>;
  readonly alteredMushroomIds: Set<number>;
  readonly relocatedTreeIds: Set<number>;
  readonly relocatedRockIds: Set<number>;
  readonly relocatedBushIds: Set<number>;
  readonly originalTreePosById: Map<number, { x: number; y: number }>;
  readonly originalRockPosById: Map<number, { x: number; y: number }>;
  readonly originalBushPosById: Map<number, { x: number; y: number }>;
  readonly colliderIndex: CompactColliderIndex;
  readonly boxColliderBuckets: Map<number, BoxCollider[]>;
  readonly walkablePierZones: Map<number, unknown>;
  readonly treeIndex: CompactNodeSpatialIndex<WorldTreeNode>;
  readonly rockIndex: CompactNodeSpatialIndex<WorldRockNode>;
  readonly bushIndex: CompactNodeSpatialIndex<WorldBushNode>;
  readonly wildGrass: CompactWildGrassStore;
  readonly rainforestBushes: CompactRainforestBushStore;
  addSolidCollider(col: SolidCollider): void;
  removeSolidCollider(kind: 'tree' | 'rock' | 'chest' | 'log' | 'totem' | 'structure', id: number, x: number, y: number, radius: number): void;
}

/**
 * Restores a generated SeededWorld back to pristine Day-1 state in <1 ms and 0 MB heap
 * when the world seed has not changed — avoiding a 477,000-node regeneration freeze.
 */
export function resetSeededWorldSameSeedInPlace(target: SameSeedWorldResetTarget): void {
  // 1. Strip all player/structure dynamic colliders while preserving natural trees/rocks/logs & portal boxes
  target.colliderIndex.clearDynamicColliders();
  target.walkablePierZones.clear();
  for (const [key, list] of Array.from(target.boxColliderBuckets.entries())) {
    let w = 0;
    for (let i = 0; i < list.length; i++) {
      // Negative IDs are permanent underground cave/mineshaft portal cliff archways
      if (list[i].id < 0) list[w++] = list[i];
    }
    if (w === 0) target.boxColliderBuckets.delete(key);
    else list.length = w;
  }

  // 2. Restore relocated trees/rocks/bushes back to their exact deterministic seed coordinates
  for (const [id, orig] of target.originalTreePosById.entries()) {
    const t = target.treesById.get(id);
    if (!t) continue;
    if (t.destroyedAt === null) {
      target.removeSolidCollider('tree', t.id, t.x, t.y, t.trunkRadius);
    }
    t.x = orig.x;
    t.y = orig.y;
    t.hp = t.maxHp;
    t.destroyedAt = null;
    target.treeIndex.relocate(t);
    target.addSolidCollider({ kind: 'tree', id: t.id, x: t.x, y: t.y, radius: t.trunkRadius });
  }
  target.originalTreePosById.clear();

  for (const [id, orig] of target.originalRockPosById.entries()) {
    const r = target.rocksById.get(id);
    if (!r) continue;
    if (r.destroyedAt === null) {
      target.removeSolidCollider('rock', r.id, r.x, r.y, r.radius);
    }
    r.x = orig.x;
    r.y = orig.y;
    r.hp = r.maxHp;
    r.destroyedAt = null;
    target.rockIndex.relocate(r);
    target.addSolidCollider({ kind: 'rock', id: r.id, x: r.x, y: r.y, radius: r.radius });
  }
  target.originalRockPosById.clear();

  for (const [id, orig] of target.originalBushPosById.entries()) {
    const b = target.bushesById.get(id) ?? target.wildGrass.getById(id) ?? target.rainforestBushes.getById(id);
    if (!b) continue;
    b.x = orig.x;
    b.y = orig.y;
    b.hp = b.maxHp;
    b.destroyedAt = null;
    b.hasFruit = b.spawnsFruit;
    b.fruitRegrowAt = null;
    if (b.kind === 12) target.wildGrass.relocate(b);
    else if (b.kind === 13) target.rainforestBushes.relocate(b);
    else target.bushIndex.relocate(b);
  }
  target.originalBushPosById.clear();

  // 3. Restore altered (damaged / chopped / picked) trees, rocks, bushes, wildGrass, and mushrooms
  for (const id of target.alteredTreeIds) {
    const t = target.treesById.get(id);
    if (!t) continue;
    if (t.destroyedAt !== null) {
      t.destroyedAt = null;
      target.addSolidCollider({ kind: 'tree', id: t.id, x: t.x, y: t.y, radius: t.trunkRadius });
    }
    t.hp = t.maxHp;
  }
  for (const id of target.alteredRockIds) {
    const r = target.rocksById.get(id);
    if (!r) continue;
    if (r.destroyedAt !== null) {
      r.destroyedAt = null;
      target.addSolidCollider({ kind: 'rock', id: r.id, x: r.x, y: r.y, radius: r.radius });
    }
    r.hp = r.maxHp;
  }
  for (const id of target.alteredBushIds) {
    const b = target.bushesById.get(id);
    if (!b) continue;
    b.destroyedAt = null;
    b.hp = b.maxHp;
    b.hasFruit = b.spawnsFruit;
    b.fruitRegrowAt = null;
  }
  target.wildGrass.resetAll();
  target.rainforestBushes.resetAll();
  for (const id of target.alteredMushroomIds) {
    const m = target.mushroomsById.get(id);
    if (m) m.pickedAt = null;
  }

  target.alteredTreeIds.clear();
  target.alteredRockIds.clear();
  target.alteredBushIds.clear();
  target.alteredMushroomIds.clear();
  target.relocatedTreeIds.clear();
  target.relocatedRockIds.clear();
  target.relocatedBushIds.clear();
}
