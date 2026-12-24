import { getSurfaceCaveEntrances } from './caveGeography.js';
import { getSurfaceMineshaftPortals } from './mineshaftGenerator.js';
import type { BoxCollider } from '../terrain/terrainContours.js';
import type {
  WorldBushNode,
  WorldFallenLogNode,
  WorldFlowerNode,
  WorldMushroomNode,
  WorldRockNode,
  WorldTreeNode
} from '../../models/types.js';

export interface UndergroundPortalClearingTarget {
  readonly seed: number;
  readonly size: number;
  readonly trees: WorldTreeNode[];
  readonly rocks: WorldRockNode[];
  readonly bushes: WorldBushNode[];
  readonly flowers: WorldFlowerNode[];
  readonly mushrooms: WorldMushroomNode[];
  readonly fallenLogs: WorldFallenLogNode[];
  readonly treesById: Map<number, WorldTreeNode>;
  readonly rocksById: Map<number, WorldRockNode>;
  readonly bushesById: Map<number, WorldBushNode>;
  readonly mushroomsById: Map<number, WorldMushroomNode>;
  removeSolidCollider(kind: 'tree' | 'rock' | 'log', id: number, x: number, y: number, radius: number): void;
  addBoxCollider(box: BoxCollider): void;
  rebuildNodeSpatialIndexes(): void;
}

interface PortalBoxRect {
  readonly x: number;
  readonly y: number;
  readonly halfX: number;
  readonly topY: number;
  readonly botY: number;
}

const MINESHAFT_TREE_RECT = { halfX: 340, topY: 280, botY: 360 } as const;
const MINESHAFT_PROP_RECT = { halfX: 275, topY: 230, botY: 285 } as const;
const CAVE_TREE_RECT = { halfX: 320, topY: 270, botY: 330 } as const;
const CAVE_PROP_RECT = { halfX: 260, topY: 220, botY: 270 } as const;

export const CAVE_BASE_EXCLUSION_RADIUS = 280;
export const MINESHAFT_BASE_EXCLUSION_RADIUS = 300;

function circleIntersectsSquareLocal(
  px: number,
  py: number,
  radius: number,
  sqX: number,
  sqY: number,
  halfPx: number
): boolean {
  const nx = Math.max(sqX - halfPx, Math.min(px, sqX + halfPx));
  const ny = Math.max(sqY - halfPx, Math.min(py, sqY + halfPx));
  const dx = px - nx;
  const dy = py - ny;
  return dx * dx + dy * dy < radius * radius;
}

export function findUndergroundPortalOverlappingSquare(
  cx: number,
  cy: number,
  halfPx: number,
  seed: number,
  size: number
): 'cave' | 'mineshaft' | null {
  const caves = getSurfaceCaveEntrances(seed, size);
  for (let i = 0; i < caves.length; i++) {
    if (circleIntersectsSquareLocal(caves[i].x, caves[i].y, CAVE_BASE_EXCLUSION_RADIUS, cx, cy, halfPx)) {
      return 'cave';
    }
  }
  const shafts = getSurfaceMineshaftPortals(seed, size);
  for (let i = 0; i < shafts.length; i++) {
    if (circleIntersectsSquareLocal(shafts[i].x, shafts[i].y, MINESHAFT_BASE_EXCLUSION_RADIUS, cx, cy, halfPx)) {
      return 'mineshaft';
    }
  }
  return null;
}

function buildPortalRects(seed: number, size: number, forTrees: boolean): PortalBoxRect[] {
  const caves = getSurfaceCaveEntrances(seed, size);
  const shafts = getSurfaceMineshaftPortals(seed, size);
  const rects: PortalBoxRect[] = [];
  const cR = forTrees ? CAVE_TREE_RECT : CAVE_PROP_RECT;
  const sR = forTrees ? MINESHAFT_TREE_RECT : MINESHAFT_PROP_RECT;
  for (let i = 0; i < caves.length; i++) {
    rects.push({ x: caves[i].x, y: caves[i].y, halfX: cR.halfX, topY: cR.topY, botY: cR.botY });
  }
  for (let i = 0; i < shafts.length; i++) {
    rects.push({ x: shafts[i].x, y: shafts[i].y, halfX: sR.halfX, topY: sR.topY, botY: sR.botY });
  }
  return rects;
}

function insideAnyRect(rects: PortalBoxRect[], x: number, y: number, pad: number): boolean {
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    if (
      x >= r.x - r.halfX - pad &&
      x <= r.x + r.halfX + pad &&
      y >= r.y - r.topY - pad &&
      y <= r.y + r.botY + pad
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Returns true if `(x, y)` sits inside any Surface Cave Entrance or Ruined Mineshaft clearing
 * (used when relocating chopped trees, rocks, or bushes so they never respawn on portals).
 */
export function isPointInUndergroundPortalClearing(
  x: number,
  y: number,
  seed: number,
  size: number,
  pad: number = 0,
  forTrees: boolean = false
): boolean {
  const rects = buildPortalRects(seed, size, forTrees);
  return insideAnyRect(rects, x, y, pad);
}

/**
 * Exact 3-box U-shaped solid archway colliders leaving the south entrance doorway wide open.
 * Matches rendered sprite silhouettes so players stop cleanly at the dark tunnel mouth.
 */
export function buildUndergroundPortalBoxColliders(seed: number, size: number): BoxCollider[] {
  const boxes: BoxCollider[] = [];
  const caves = getSurfaceCaveEntrances(seed, size);
  for (let i = 0; i < caves.length; i++) {
    const c = caves[i];
    const baseId = -800_000 - c.id * 4;
    boxes.push(
      { kind: 'structure', id: baseId - 1, x: c.x, y: c.y - 68, halfW: 126, halfH: 52 },
      { kind: 'structure', id: baseId - 2, x: c.x - 94, y: c.y + 12, halfW: 36, halfH: 48 },
      { kind: 'structure', id: baseId - 3, x: c.x + 94, y: c.y + 12, halfW: 36, halfH: 48 }
    );
  }
  const shafts = getSurfaceMineshaftPortals(seed, size);
  for (let i = 0; i < shafts.length; i++) {
    const s = shafts[i];
    const baseId = -900_000 - s.id * 4;
    boxes.push(
      { kind: 'structure', id: baseId - 1, x: s.x, y: s.y - 82, halfW: 150, halfH: 66 },
      { kind: 'structure', id: baseId - 2, x: s.x - 114, y: s.y + 8, halfW: 52, halfH: 48 },
      { kind: 'structure', id: baseId - 3, x: s.x + 114, y: s.y + 8, halfW: 56, halfH: 48 }
    );
  }
  return boxes;
}

/**
 * Post-generation clearing & collider registration for all Surface Cave Entrances and Ruined Mineshafts.
 * Zero RNG drift: removes only discrete terrain nodes overlapping portal aprons and adds solid cliff boxes.
 */
export function carveUndergroundPortalClearingsAndColliders(
  target: UndergroundPortalClearingTarget,
  deferSpatialRebuild = false
): boolean {
  const treeRects = buildPortalRects(target.seed, target.size, true);
  const propRects = buildPortalRects(target.seed, target.size, false);

  const filterInPlace = <T>(arr: T[], keep: (item: T) => boolean): boolean => {
    let w = 0;
    for (let i = 0; i < arr.length; i++) {
      if (keep(arr[i])) arr[w++] = arr[i];
    }
    const changed = w !== arr.length;
    arr.length = w;
    return changed;
  };

  const prunedTrees = filterInPlace(target.trees, (t) => {
    if (!insideAnyRect(treeRects, t.x, t.y, t.trunkRadius)) return true;
    target.treesById.delete(t.id);
    target.removeSolidCollider('tree', t.id, t.x, t.y, t.trunkRadius);
    return false;
  });
  const prunedRocks = filterInPlace(target.rocks, (r) => {
    if (!insideAnyRect(propRects, r.x, r.y, r.radius)) return true;
    target.rocksById.delete(r.id);
    target.removeSolidCollider('rock', r.id, r.x, r.y, r.radius);
    return false;
  });
  const prunedBushes = filterInPlace(target.bushes, (b) => {
    if (!insideAnyRect(propRects, b.x, b.y, b.radius)) return true;
    target.bushesById.delete(b.id);
    return false;
  });
  filterInPlace(target.fallenLogs, (lg) => {
    if (!insideAnyRect(propRects, lg.x, lg.y, lg.coreRadius)) return true;
    target.removeSolidCollider('log', lg.id, lg.x, lg.y, lg.coreRadius);
    return false;
  });
  filterInPlace(target.flowers, (fl) => !insideAnyRect(propRects, fl.x, fl.y, 16));
  const prunedMushrooms = filterInPlace(target.mushrooms, (m) => {
    if (!insideAnyRect(propRects, m.x, m.y, 16)) return true;
    target.mushroomsById.delete(m.id);
    return false;
  });

  const changed = prunedTrees || prunedRocks || prunedBushes || prunedMushrooms;
  if (changed && !deferSpatialRebuild) {
    target.rebuildNodeSpatialIndexes();
  }

  const boxes = buildUndergroundPortalBoxColliders(target.seed, target.size);
  for (let i = 0; i < boxes.length; i++) {
    target.addBoxCollider(boxes[i]);
  }
  return changed;
}
