import type {
  MushroomKind,
  WorldMushroomNode,
  WorldTreeNode
} from '../../models/types.js';
import {
  ARCHIPELAGO_ISLANDS,
  MAINLAND_LEGACY_OFFSET,
  getNormalizedIslandRadialRatio
} from './islandArchipelago.js';
import { createSeededRng } from './terrainContours.js';

export const MUSHROOM_KIND_TO_ITEM: readonly [
  'mushroom_red',
  'mushroom_brown',
  'mushroom_shiitake',
  'mushroom_lions_mane'
] = ['mushroom_red', 'mushroom_brown', 'mushroom_shiitake', 'mushroom_lions_mane'];

export interface MushroomGenTarget {
  readonly seed: number;
  readonly size: number;
  readonly trees: readonly WorldTreeNode[];
  readonly mushrooms: WorldMushroomNode[];
  readonly mushroomsById: Map<number, WorldMushroomNode>;
  registerMushroomBucket(node: WorldMushroomNode, marginRadius: number): void;
  isPointInTallgrass(x: number, y: number, pad?: number): boolean;
  overlapsWaterOrMud(x: number, y: number, padding?: number): boolean;
  overlapsAnySolid(x: number, y: number, minGapRadius: number): boolean;
}

/**
 * Deterministic Phase 22 Mushroom World Generation (Zero FPS drop, independent seed):
 * - Spawns Red, Brown, and Shiitake mushrooms across the Mainland AND all 9 Outer Islands.
 * - Spawns very rare Lion's Mane mushrooms (0.6% chance) hiding underneath Trees!
 */
export function populateWorldMushrooms(target: MushroomGenTarget): void {
  const rng = createSeededRng((target.seed ^ 0x517cc1b7) >>> 0);
  const isArchipelago = target.size >= 50000;
  const mainOrigin = isArchipelago ? MAINLAND_LEGACY_OFFSET : 0;
  const mainSpan = isArchipelago ? 25600 : target.size;
  const mainIsl = ARCHIPELAGO_ISLANDS[0];
  const scaleFactor = Math.min(12, (mainSpan / 6400) * (mainSpan / 6400));
  const margin = 260;

  let nextId = 1;
  const occ = new Map<number, Array<{ x: number; y: number }>>();
  const keyOf = (cx: number, cy: number) => (cy << 16) ^ cx;
  const addPoint = (x: number, y: number) => {
    const k = keyOf(Math.floor(x / 192), Math.floor(y / 192));
    let list = occ.get(k);
    if (!list) {
      list = [];
      occ.set(k, list);
    }
    list.push({ x, y });
  };
  const tooClose = (x: number, y: number, minDist: number): boolean => {
    const cx0 = Math.floor(x / 192);
    const cy0 = Math.floor(y / 192);
    const minSq = minDist * minDist;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const list = occ.get(keyOf(cx0 + dx, cy0 + dy));
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const ddx = x - list[i].x;
          const ddy = y - list[i].y;
          if (ddx * ddx + ddy * ddy < minSq) return true;
        }
      }
    }
    return false;
  };

  const pushNode = (kind: MushroomKind, x: number, y: number, scale: number, rot: number) => {
    const node: WorldMushroomNode = {
      id: nextId++,
      kind,
      x,
      y,
      scale,
      rotation: rot,
      pickedAt: null
    };
    target.mushrooms.push(node);
    target.mushroomsById.set(node.id, node);
    target.registerMushroomBucket(node, 110);
    addPoint(x, y);
  };

  // 1. Very rare (0.6%) Lion's Mane Mushroom hiding underneath Trees (Mainland + all 9 Outer Islands)
  for (let i = 0; i < target.trees.length; i++) {
    const tree = target.trees[i];
    if (rng() >= 0.006) continue;
    const hideAng = rng() * Math.PI * 2;
    const hideDist = tree.trunkRadius + 16 + rng() * 18;
    const mx = Math.round(tree.x + Math.cos(hideAng) * hideDist);
    const my = Math.round(tree.y + Math.sin(hideAng) * hideDist);
    const scale = Number((0.92 + rng() * 0.24).toFixed(3));
    const rot = Number((rng() * Math.PI * 2).toFixed(3));
    pushNode(3, mx, my, scale, rot);
  }

  // 2. Red (0), Brown (1), and Shiitake (2) Mushrooms across Mainland
  const targetMainMushrooms = Math.round(115 * scaleFactor);
  const mainMaxRatio = mainIsl.greenRatio - 0.02;
  let placedMain = 0;
  for (let attempt = 0; attempt < targetMainMushrooms * 5 && placedMain < targetMainMushrooms; attempt++) {
    const x = Math.round(mainOrigin + margin + rng() * (mainSpan - margin * 2));
    const y = Math.round(mainOrigin + margin + rng() * (mainSpan - margin * 2));
    if (isArchipelago && getNormalizedIslandRadialRatio(mainIsl, x, y) > mainMaxRatio) continue;
    if (target.overlapsWaterOrMud(x, y, 24)) continue;
    if (target.isPointInTallgrass(x, y, 24)) continue;
    if (target.overlapsAnySolid(x, y, 22)) continue;
    if (tooClose(x, y, 130)) continue;
    const kind = Math.floor(rng() * 3) as 0 | 1 | 2;
    const scale = Number((0.88 + rng() * 0.3).toFixed(3));
    const rot = Number((rng() * Math.PI * 2).toFixed(3));
    pushNode(kind, x, y, scale, rot);
    placedMain++;
  }

  // 3. Red, Brown, and Shiitake Mushrooms across Mainland Outer Rim + ALL Continents & Outer Islands
  if (isArchipelago) {
    // 3a. Mainland Outer Rim (outside 25,600x25,600 core box)
    const mbb = mainIsl.bbox;
    const mbbW = mbb.maxX - mbb.minX;
    const mbbH = mbb.maxY - mbb.minY;
    const innerMin = MAINLAND_LEGACY_OFFSET + 280;
    const innerMax = MAINLAND_LEGACY_OFFSET + 25600 - 280;
    const targetRim = 900;
    let placedRim = 0;
    for (let attempt = 0; attempt < targetRim * 6 && placedRim < targetRim; attempt++) {
      const x = Math.round(mbb.minX + rng() * mbbW);
      const y = Math.round(mbb.minY + rng() * mbbH);
      if (x >= innerMin && x <= innerMax && y >= innerMin && y <= innerMax) continue;
      if (getNormalizedIslandRadialRatio(mainIsl, x, y) > mainMaxRatio) continue;
      if (target.overlapsWaterOrMud(x, y, 24)) continue;
      if (target.isPointInTallgrass(x, y, 24)) continue;
      if (target.overlapsAnySolid(x, y, 22)) continue;
      if (tooClose(x, y, 130)) continue;
      const kind = Math.floor(rng() * 3) as 0 | 1 | 2;
      const scale = Number((0.88 + rng() * 0.3).toFixed(3));
      const rot = Number((rng() * Math.PI * 2).toFixed(3));
      pushNode(kind, x, y, scale, rot);
      placedRim++;
    }

    // 3b. All Outer Continents & Islands (uniform polygon bbox sampling)
    for (let islIdx = 1; islIdx < ARCHIPELAGO_ISLANDS.length; islIdx++) {
      const isl = ARCHIPELAGO_ISLANDS[islIdx];
      const areaM = isl.areaPxSq / 1_000_000;
      const targetIsl = Math.max(40, Math.min(1100, Math.round(areaM * 0.075)));
      const islMaxRatio = isl.greenRatio - 0.02;
      const bb = isl.bbox;
      const bbW = bb.maxX - bb.minX;
      const bbH = bb.maxY - bb.minY;
      let placedIsl = 0;
      for (let attempt = 0; attempt < targetIsl * 6 && placedIsl < targetIsl; attempt++) {
        const x = Math.round(bb.minX + rng() * bbW);
        const y = Math.round(bb.minY + rng() * bbH);
        if (getNormalizedIslandRadialRatio(isl, x, y) > islMaxRatio) continue;
        if (target.overlapsWaterOrMud(x, y, 24)) continue;
        if (target.isPointInTallgrass(x, y, 24)) continue;
        if (target.overlapsAnySolid(x, y, 22)) continue;
        if (tooClose(x, y, 130)) continue;
        const kind = Math.floor(rng() * 3) as 0 | 1 | 2;
        const scale = Number((0.88 + rng() * 0.3).toFixed(3));
        const rot = Number((rng() * Math.PI * 2).toFixed(3));
        pushNode(kind, x, y, scale, rot);
        placedIsl++;
      }
    }
  }
}
