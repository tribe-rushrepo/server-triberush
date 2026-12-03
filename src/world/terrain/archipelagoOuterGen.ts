import type {
  BushKind,
  RockSizeTier,
  TreeKind,
  WorldBushNode,
  WorldRockNode,
  WorldTreeNode
} from '../../models/types.js';
import {
  ARCHIPELAGO_ISLANDS,
  getNormalizedIslandRadialRatio
} from './islandArchipelago.js';
import { createSeededRng, type SolidCollider } from './terrainContours.js';

export interface OuterIslandsPopulateTarget {
  readonly seed: number;
  readonly trees: WorldTreeNode[];
  readonly rocks: WorldRockNode[];
  readonly bushes: WorldBushNode[];
  readonly treesById: Map<number, WorldTreeNode>;
  readonly rocksById: Map<number, WorldRockNode>;
  readonly bushesById: Map<number, WorldBushNode>;
  addSolidCollider(col: SolidCollider): void;
  registerTreeBucket(node: WorldTreeNode, marginRadius: number): void;
  registerRockBucket(node: WorldRockNode, marginRadius: number): void;
  registerBushBucket(node: WorldBushNode, marginRadius: number): void;
  overlapsAnySolid(x: number, y: number, minGapRadius: number): boolean;
}

const COASTAL_TRUNK_BY_KIND: Record<5 | 6 | 7 | 8 | 9, number> = {
  5: 25, // Fruiting Coconut Palm
  6: 24, // Coastal Wind Palm
  7: 27, // Pandanus Screw Pine
  8: 29, // Coastal Sea Grape
  9: 36  // Island Banyan Fig
};

const COASTAL_CANOPY_BY_KIND: Record<5 | 6 | 7 | 8 | 9, number> = {
  5: 112,
  6: 108,
  7: 104,
  8: 116,
  9: 138
};

const COASTAL_HP_BY_KIND: Record<5 | 6 | 7 | 8 | 9, number> = {
  5: 78,
  6: 74,
  7: 76,
  8: 84,
  9: 112
};

const ROCK_RADIUS_BY_TIER: Record<RockSizeTier, number> = {
  S: 34,
  M: 62,
  L: 106,
  XL: 148
};

const ROCK_DROPS_BY_TIER: Record<RockSizeTier, 3 | 4 | 5 | 8> = {
  S: 3,
  M: 4,
  L: 5,
  XL: 8
};

const ROCK_HP_BY_TIER: Record<RockSizeTier, number> = {
  S: 56,
  M: 88,
  L: 128,
  XL: 185
};

/**
 * Deterministic Outer-Island Generator (Matches Frontend 100% RNG call-for-call!).
 * Phase 16: Evenly populates ALL 9 outer exploration islands everywhere with all 5 new
 * island tree species (5..9), all 3 sculpted rock types (4..6) in S/M/L/XL tiers,
 * and the unified mainland berry bush pool (0..4) across every island.
 */
export function populateArchipelagoOuterIslands(target: OuterIslandsPopulateTarget): void {
  const rng = createSeededRng((target.seed ^ 0x517cc1b7) >>> 0);

  let nextTreeId = target.trees.length > 0 ? target.trees[target.trees.length - 1].id + 1 : 1;
  let nextRockId = target.rocks.length > 0 ? target.rocks[target.rocks.length - 1].id + 1 : 1;
  let nextBushId = target.bushes.length > 0 ? target.bushes[target.bushes.length - 1].id + 1 : 1;

  for (let islIdx = 1; islIdx < ARCHIPELAGO_ISLANDS.length; islIdx++) {
    const isl = ARCHIPELAGO_ISLANDS[islIdx];
    const areaScale = (isl.rx * isl.ry) / (9500 * 9500);

    // 1. Sculpted Island Rocks (4=Black Basalt+Coal, 5=Limestone, 6=Ochre Granite) evenly everywhere
    const targetRocks = Math.max(65, Math.round(220 * areaScale));
    let placedRocks = 0;
    for (let attempt = 0; attempt < targetRocks * 10 && placedRocks < targetRocks; attempt++) {
      const ang = rng() * Math.PI * 2;
      const radFrac = Math.sqrt(rng()) * 0.94;
      const x = Math.round(isl.cx + Math.cos(ang) * isl.rx * radFrac * 1.12);
      const y = Math.round(isl.cy + Math.sin(ang) * isl.ry * radFrac * 1.12);
      const ratio = getNormalizedIslandRadialRatio(isl, x, y);
      if (ratio > 0.95) continue;

      const tierRoll = rng();
      const sizeTier: RockSizeTier =
        tierRoll < 0.28 ? 'S' : tierRoll < 0.62 ? 'M' : tierRoll < 0.86 ? 'L' : 'XL';
      const radius = ROCK_RADIUS_BY_TIER[sizeTier];

      const matRoll = rng();
      const kind: 4 | 5 | 6 = matRoll < 0.34 ? 4 : matRoll < 0.67 ? 5 : 6;
      const hasCoal = kind === 4 || (kind === 6 && rng() < 0.25);

      if (target.overlapsAnySolid(x, y, radius + 34)) continue;

      const rotation = Number((rng() * Math.PI * 2).toFixed(3));
      const maxHp = ROCK_HP_BY_TIER[sizeTier] + (hasCoal ? 8 : 0);
      const node: WorldRockNode = {
        id: nextRockId++,
        kind,
        sizeTier,
        x,
        y,
        radius,
        rotation,
        hasCoal,
        dropItemId: hasCoal ? 'coal' : 'stone',
        dropCount: ROCK_DROPS_BY_TIER[sizeTier],
        hp: maxHp,
        maxHp,
        destroyedAt: null
      };
      target.rocks.push(node);
      target.rocksById.set(node.id, node);
      target.addSolidCollider({ kind: 'rock', id: node.id, x, y, radius });
      target.registerRockBucket(node, radius + 220);
      placedRocks++;
    }

    // 2. All 5 Island Tree Species (5..9) evenly everywhere across the entire island
    const targetTrees = Math.max(180, Math.round(680 * areaScale));
    let placedTrees = 0;
    for (let attempt = 0; attempt < targetTrees * 10 && placedTrees < targetTrees; attempt++) {
      const ang = rng() * Math.PI * 2;
      const radFrac = Math.sqrt(rng()) * 0.94;
      const x = Math.round(isl.cx + Math.cos(ang) * isl.rx * radFrac * 1.12);
      const y = Math.round(isl.cy + Math.sin(ang) * isl.ry * radFrac * 1.12);
      const ratio = getNormalizedIslandRadialRatio(isl, x, y);
      if (ratio > 0.94) continue;

      const kind = (5 + Math.floor(rng() * 5)) as 5 | 6 | 7 | 8 | 9;
      const scale = Number((0.9 + rng() * 0.32).toFixed(3));
      const trunkRadius = Math.round(COASTAL_TRUNK_BY_KIND[kind] * scale);
      const canopyRadius = Math.round(COASTAL_CANOPY_BY_KIND[kind] * scale);

      if (target.overlapsAnySolid(x, y, canopyRadius * 0.54)) continue;

      const rotation = Number((rng() * Math.PI * 2).toFixed(3));
      const maxHp = COASTAL_HP_BY_KIND[kind];
      const logDrops: 3 | 4 = rng() < 0.5 ? 3 : 4;

      const node: WorldTreeNode = {
        id: nextTreeId++,
        kind: kind as TreeKind,
        x,
        y,
        scale,
        rotation,
        trunkRadius,
        canopyRadius,
        hp: maxHp,
        maxHp,
        logDrops,
        destroyedAt: null
      };
      target.trees.push(node);
      target.treesById.set(node.id, node);
      target.addSolidCollider({ kind: 'tree', id: node.id, x, y, radius: trunkRadius });
      target.registerTreeBucket(node, canopyRadius + 180);
      placedTrees++;
    }

    // 3. Unified Berry Bushes (0..4) identical to the Center Mainland, evenly everywhere
    const targetBushes = Math.max(110, Math.round(380 * areaScale));
    let placedBushes = 0;
    for (let attempt = 0; attempt < targetBushes * 8 && placedBushes < targetBushes; attempt++) {
      const ang = rng() * Math.PI * 2;
      const radFrac = Math.sqrt(rng()) * 0.95;
      const x = Math.round(isl.cx + Math.cos(ang) * isl.rx * radFrac * 1.12);
      const y = Math.round(isl.cy + Math.sin(ang) * isl.ry * radFrac * 1.12);
      const ratio = getNormalizedIslandRadialRatio(isl, x, y);
      if (ratio > 0.95) continue;

      const kind = Math.floor(rng() * 5) as BushKind;
      const radius = Math.round(33 + rng() * 14);
      const spawnsFruit = rng() < 0.6;
      const stickDrops = (2 + Math.floor(rng() * 3)) as 2 | 3 | 4;
      if (target.overlapsAnySolid(x, y, radius + 12)) continue;

      const rotation = Number((rng() * Math.PI * 2).toFixed(3));
      const node: WorldBushNode = {
        id: nextBushId++,
        kind,
        x,
        y,
        radius,
        rotation,
        spawnsFruit,
        hasFruit: spawnsFruit,
        fruitRegrowAt: null,
        stickDrops,
        hp: 36,
        maxHp: 36,
        destroyedAt: null
      };
      target.bushes.push(node);
      target.bushesById.set(node.id, node);
      target.registerBushBucket(node, radius + 220);
      placedBushes++;
    }
  }
}
