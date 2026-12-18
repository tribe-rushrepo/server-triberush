import type {
  BushKind,
  RockSizeTier,
  TreeKind,
  WorldBushNode,
  WorldLakeNode,
  WorldRockNode,
  WorldTallgrassFieldNode,
  WorldTreeNode
} from '../../models/types.js';
import {
  ARCHIPELAGO_ISLANDS,
  getNormalizedIslandRadialRatio
} from './islandArchipelago.js';
import { populateOuterIslandTallgrass } from './tallgrassFieldGen.js';
import {
  BAKED_LAKE_POLYGONS,
  createSeededRng,
  type SolidCollider,
  type SpeedZone
} from './terrainContours.js';

export interface OuterIslandsPopulateTarget {
  readonly seed: number;
  readonly size: number;
  readonly lakes: WorldLakeNode[];
  readonly tallgrassFields: WorldTallgrassFieldNode[];
  readonly trees: WorldTreeNode[];
  readonly rocks: WorldRockNode[];
  readonly bushes: WorldBushNode[];
  readonly treesById: Map<number, WorldTreeNode>;
  readonly rocksById: Map<number, WorldRockNode>;
  readonly bushesById: Map<number, WorldBushNode>;
  addSolidCollider(col: SolidCollider): void;
  addSpeedZone(zone: SpeedZone): void;
  registerTreeBucket(node: WorldTreeNode, marginRadius: number): void;
  registerRockBucket(node: WorldRockNode, marginRadius: number): void;
  registerBushBucket(node: WorldBushNode, marginRadius: number): void;
  registerTallgrassField(field: WorldTallgrassFieldNode): void;
  isPointInTallgrass(x: number, y: number, pad?: number): boolean;
  overlapsWaterOrMud(x: number, y: number, padding?: number): boolean;
  overlapsAnySolid(x: number, y: number, minGapRadius: number): boolean;
}

const OAK_SNOW_TRUNK_BY_KIND: Record<0 | 1 | 2 | 3 | 4, number> = {
  0: 29, 1: 35, 2: 26, 3: 28, 4: 30
};
const OAK_SNOW_CANOPY_BY_KIND: Record<0 | 1 | 2 | 3 | 4, number> = {
  0: 118, 1: 138, 2: 102, 3: 114, 4: 120
};
const OAK_SNOW_HP_BY_KIND: Record<0 | 1 | 2 | 3 | 4, number> = {
  0: 84, 1: 108, 2: 72, 3: 82, 4: 90
};

const COASTAL_TRUNK_BY_KIND: Record<5 | 6 | 7 | 8 | 9, number> = {
  5: 25, 6: 24, 7: 27, 8: 29, 9: 36
};
const COASTAL_CANOPY_BY_KIND: Record<5 | 6 | 7 | 8 | 9, number> = {
  5: 112, 6: 108, 7: 104, 8: 116, 9: 138
};
const COASTAL_HP_BY_KIND: Record<5 | 6 | 7 | 8 | 9, number> = {
  5: 78, 6: 74, 7: 76, 8: 84, 9: 112
};

const ROCK_RADIUS_BY_TIER: Record<RockSizeTier, number> = { S: 34, M: 62, L: 106, XL: 148 };
const ROCK_DROPS_BY_TIER: Record<RockSizeTier, 3 | 4 | 5 | 8> = { S: 3, M: 4, L: 5, XL: 8 };
const ROCK_STONE_HP_BY_TIER: Record<RockSizeTier, number> = { S: 52, M: 145, L: 340, XL: 620 };
const ROCK_COAL_HP_BY_TIER: Record<RockSizeTier, number> = { S: 56, M: 160, L: 380, XL: 680 };

/**
 * Deterministic Outer-Island & Snow Biome Generator (100% Backend <-> Frontend RNG parity).
 * - Snow Biome islands (biome === 'snow'): Frozen Lakes, Snowy Stone & Coal Rocks,
 *   Snow-capped reused Oak Trees (0..4), Snowy Blueberry & Bare Bushes (kind 3).
 * - Outer Oak islands (biome === 'oak'): Crocodile or Duck Lakes, Coastal Trees (5..9),
 *   Sculpted Rocks (4..6), and unified Berry Bushes (0..4).
 */
export function populateArchipelagoOuterIslands(target: OuterIslandsPopulateTarget): void {
  const rng = createSeededRng((target.seed ^ 0x517cc1b7) >>> 0);

  let nextLakeId = target.lakes.length > 0 ? target.lakes[target.lakes.length - 1].id + 1 : 1;
  let nextTreeId = target.trees.length > 0 ? target.trees[target.trees.length - 1].id + 1 : 1;
  let nextRockId = target.rocks.length > 0 ? target.rocks[target.rocks.length - 1].id + 1 : 1;
  let nextBushId = target.bushes.length > 0 ? target.bushes[target.bushes.length - 1].id + 1 : 1;

  for (let islIdx = 1; islIdx < ARCHIPELAGO_ISLANDS.length; islIdx++) {
    const isl = ARCHIPELAGO_ISLANDS[islIdx];
    const isSnow = isl.biome === 'snow';
    const areaScale = Math.min(3.5, Math.max(0.42, isl.areaPxSq / (Math.PI * 13000 * 13000)));
    const bb = isl.bbox;
    const bbW = bb.maxX - bb.minX;
    const bbH = bb.maxY - bb.minY;
    const sampleIslandPt = (_maxRad: number): { x: number; y: number } => ({
      x: Math.round(bb.minX + rng() * bbW),
      y: Math.round(bb.minY + rng() * bbH)
    });

    // 0. Frozen Lakes (abundant across Snow Tundras) & Crocodile / Duck Lakes (Oak Continents & Isles)
    const desiredLakes = isSnow
      ? Math.max(6, Math.min(18, Math.round(7.0 * areaScale)))
      : isl.isContinent
        ? Math.max(2, Math.min(4, Math.round(areaScale)))
        : 1;
    const lakeMaxRad = isSnow ? Math.min(0.84, isl.greenRatio - 0.03) : 0.78;
    let placedLakes = 0;
    for (let attempt = 0; attempt < desiredLakes * 30 && placedLakes < desiredLakes; attempt++) {
      const { x, y } = sampleIslandPt(lakeMaxRad);
      if (getNormalizedIslandRadialRatio(isl, x, y) > lakeMaxRad) continue;
      const outerRadius = isSnow
        ? Math.round(470 + rng() * 240)
        : Math.round(520 + rng() * 210);
      const innerRadius = Math.round(outerRadius * 0.58);
      if (target.overlapsWaterOrMud(x, y, outerRadius + (isSnow ? 240 : 360))) continue;
      const rotation = Number((rng() * Math.PI * 2).toFixed(3));
      const variant = Math.floor(rng() * 3) as 0 | 1 | 2;
      const lakeType: 'duck' | 'crocodile' | 'frozen' = isSnow
        ? 'frozen'
        : isl.id % 2 === 0
          ? 'crocodile'
          : 'duck';
      const lake: WorldLakeNode = {
        id: nextLakeId++,
        x,
        y,
        outerRadius,
        innerRadius,
        rotation,
        variant,
        lakeType
      };
      target.lakes.push(lake);
      const lakeWorldRx = outerRadius * ((276 * 2.32) / 640);
      const lakeWorldRy = outerRadius * ((248 * 2.32) / 640);
      const lakePoly = BAKED_LAKE_POLYGONS[variant];
      if (isSnow) {
        target.addSpeedZone({
          x,
          y,
          radius: Math.ceil(lakeWorldRx * 1.02),
          rx: lakeWorldRx,
          ry: lakeWorldRy,
          rotation,
          contour: lakePoly,
          multiplier: 1.22,
          isIce: true
        });
      } else {
        target.addSpeedZone({
          x,
          y,
          radius: Math.ceil(lakeWorldRx * 1.04),
          rx: lakeWorldRx,
          ry: lakeWorldRy,
          rotation,
          contour: lakePoly,
          multiplier: 0.65
        });
        target.addSpeedZone({
          x,
          y,
          radius: Math.ceil(lakeWorldRx * 0.56),
          rx: lakeWorldRx * 0.52,
          ry: lakeWorldRy * 0.52,
          rotation,
          contour: lakePoly,
          multiplier: 0.5
        });
      }
      placedLakes++;
    }

    // 0.5. Pure Swaying Tallgrass Fields (on every outer Oak & Snow island, clear of lakes/obstacles)
    populateOuterIslandTallgrass(
      {
        seed: target.seed,
        size: target.size,
        tallgrassFields: target.tallgrassFields,
        registerTallgrassField: (f) => target.registerTallgrassField(f),
        overlapsWaterOrMud: (x, y, pad) => target.overlapsWaterOrMud(x, y, pad)
      },
      isl,
      areaScale
    );

    // 1. Rocks (Snowy Stone & Snowy Coal on Snow islands; Basalt/Limestone/Ochre on Oak)
    const targetRocks = Math.min(180, Math.max(55, Math.round(130 * areaScale)));
    let placedRocks = 0;
    for (let attempt = 0; attempt < targetRocks * 8 && placedRocks < targetRocks; attempt++) {
      const { x, y } = sampleIslandPt(0.94);
      const ratio = getNormalizedIslandRadialRatio(isl, x, y);
      if (ratio > 0.94) continue;

      const tierRoll = rng();
      const sizeTier: RockSizeTier =
        tierRoll < 0.28 ? 'S' : tierRoll < 0.62 ? 'M' : tierRoll < 0.86 ? 'L' : 'XL';
      const radius = ROCK_RADIUS_BY_TIER[sizeTier];
      const matRoll = rng();
      const kind: 4 | 5 | 6 = matRoll < 0.34 ? 4 : matRoll < 0.67 ? 5 : 6;
      const hasCoal = isSnow
        ? kind === 4 || rng() < 0.32
        : kind === 4 || (kind === 6 && rng() < 0.25);

      if (target.overlapsWaterOrMud(x, y, radius + 42)) continue;
      if (target.isPointInTallgrass(x, y, radius + 28)) continue;
      if (target.overlapsAnySolid(x, y, radius + 34)) continue;

      const rotation = Number((rng() * Math.PI * 2).toFixed(3));
      const maxHp = hasCoal ? ROCK_COAL_HP_BY_TIER[sizeTier] : ROCK_STONE_HP_BY_TIER[sizeTier];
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
        destroyedAt: null,
        ...(isSnow ? { isSnow: true } : {})
      };
      target.rocks.push(node);
      target.rocksById.set(node.id, node);
      target.addSolidCollider({ kind: 'rock', id: node.id, x, y, radius });
      target.registerRockBucket(node, radius + 220);
      placedRocks++;
    }

    // 2. Trees (Dense Snowy Oak Forests 0..4 on Snow Biome; Coastal 5..9 on Oak continents/islands)
    const targetTrees = isSnow
      ? Math.min(2400, Math.max(920, Math.round(1050 * areaScale)))
      : Math.min(680, Math.max(195, Math.round(310 * areaScale)));
    const treeMaxRad = isSnow ? Math.min(0.86, isl.greenRatio + 0.04) : 0.93;
    const treeAttempts = isSnow ? targetTrees * 12 : targetTrees * 10;
    let placedTrees = 0;
    for (let attempt = 0; attempt < treeAttempts && placedTrees < targetTrees; attempt++) {
      const { x, y } = sampleIslandPt(treeMaxRad);
      const ratio = getNormalizedIslandRadialRatio(isl, x, y);
      if (ratio > treeMaxRad) continue;

      const kind = isSnow
        ? (Math.floor(rng() * 5) as 0 | 1 | 2 | 3 | 4)
        : ((5 + Math.floor(rng() * 5)) as 5 | 6 | 7 | 8 | 9);
      const scale = Number((0.9 + rng() * 0.32).toFixed(3));
      const trunkRadius = Math.round(
        (isSnow ? OAK_SNOW_TRUNK_BY_KIND[kind as 0 | 1 | 2 | 3 | 4] : COASTAL_TRUNK_BY_KIND[kind as 5 | 6 | 7 | 8 | 9]) * scale
      );
      const canopyRadius = Math.round(
        (isSnow ? OAK_SNOW_CANOPY_BY_KIND[kind as 0 | 1 | 2 | 3 | 4] : COASTAL_CANOPY_BY_KIND[kind as 5 | 6 | 7 | 8 | 9]) * scale
      );

      if (target.overlapsWaterOrMud(x, y, trunkRadius + 48)) continue;
      if (target.isPointInTallgrass(x, y, trunkRadius + 46)) continue;
      if (target.overlapsAnySolid(x, y, canopyRadius * (isSnow ? 0.44 : 0.56))) continue;

      const rotation = Number((rng() * Math.PI * 2).toFixed(3));
      const maxHp = isSnow
        ? OAK_SNOW_HP_BY_KIND[kind as 0 | 1 | 2 | 3 | 4]
        : COASTAL_HP_BY_KIND[kind as 5 | 6 | 7 | 8 | 9];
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
        destroyedAt: null,
        ...(isSnow ? { isSnow: true } : {})
      };
      target.trees.push(node);
      target.treesById.set(node.id, node);
      target.addSolidCollider({ kind: 'tree', id: node.id, x, y, radius: trunkRadius });
      target.registerTreeBucket(node, canopyRadius + 180);
      placedTrees++;
    }

    // 3. Bushes (Snowy Blueberry & Snowy Bare Bushes on Snow islands; Unified 0..4 on Oak)
    const targetBushes = isSnow
      ? Math.min(460, Math.max(170, Math.round(280 * areaScale)))
      : Math.min(240, Math.max(85, Math.round(195 * areaScale)));
    let placedBushes = 0;
    for (let attempt = 0; attempt < targetBushes * 7 && placedBushes < targetBushes; attempt++) {
      const { x, y } = sampleIslandPt(isSnow ? isl.greenRatio - 0.015 : 0.94);
      const ratio = getNormalizedIslandRadialRatio(isl, x, y);
      if (ratio > (isSnow ? isl.greenRatio - 0.015 : 0.94)) continue;

      const kind = (isSnow ? 3 : Math.floor(rng() * 5)) as BushKind; // kind 3 = Blueberry
      const radius = Math.round(33 + rng() * 14);
      const spawnsFruit = rng() < (isSnow ? 0.55 : 0.6);
      const stickDrops = (2 + Math.floor(rng() * 3)) as 2 | 3 | 4;
      if (target.overlapsWaterOrMud(x, y, radius + 24)) continue;
      if (target.isPointInTallgrass(x, y, radius + 20)) continue;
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
        destroyedAt: null,
        ...(isSnow ? { isSnow: true } : {})
      };
      target.bushes.push(node);
      target.bushesById.set(node.id, node);
      target.registerBushBucket(node, radius + 220);
      placedBushes++;
    }
  }
}
