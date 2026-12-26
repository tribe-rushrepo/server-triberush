import type {
  BushKind,
  RockSizeTier,
  TreeKind,
  WorldBushNode,
  WorldFallenLogNode,
  WorldFlowerNode,
  WorldLakeNode,
  WorldMudNode,
  WorldPondNode,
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
  BAKED_POND_POLYGONS,
  createSeededRng,
  type SolidCollider,
  type SpeedZone
} from './terrainContours.js';

export interface OuterIslandsPopulateTarget {
  readonly seed: number;
  readonly size: number;
  readonly lakes: WorldLakeNode[];
  readonly ponds: WorldPondNode[];
  readonly mudPatches: WorldMudNode[];
  readonly fallenLogs: WorldFallenLogNode[];
  readonly tallgrassFields: WorldTallgrassFieldNode[];
  readonly trees: WorldTreeNode[];
  readonly rocks: WorldRockNode[];
  readonly bushes: WorldBushNode[];
  readonly flowers: WorldFlowerNode[];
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

const TREE_TRUNK_BY_KIND = [30, 38, 24, 30, 27, 25, 24, 29, 30, 38] as const;
const TREE_CANOPY_BY_KIND = [120, 144, 106, 118, 112, 122, 118, 124, 126, 144] as const;
const TREE_HP_BY_KIND = [84, 120, 64, 84, 72, 78, 74, 84, 88, 118] as const;

const ROCK_RADIUS_BY_TIER: Record<RockSizeTier, number> = { S: 34, M: 62, L: 106, XL: 148 };
const ROCK_DROPS_BY_TIER: Record<RockSizeTier, 3 | 4 | 5 | 8> = { S: 3, M: 4, L: 5, XL: 8 };
const ROCK_STONE_HP_BY_TIER: Record<RockSizeTier, number> = { S: 52, M: 145, L: 340, XL: 620 };
const ROCK_COAL_HP_BY_TIER: Record<RockSizeTier, number> = { S: 56, M: 160, L: 380, XL: 680 };

/**
 * Deterministic Continent, Outer-Island & Snow Biome Generator (100% Backend <-> Frontend RNG parity).
 * - Scales flora, boulders, lakes, ponds, mud, logs, tallgrass & flowers proportionally to true landmass area.
 * - Outer Oak continents & islands populate BOTH Oak biome trees (0..4) + island coastal trees (5..9),
 *   and BOTH Oak rocks (0..3) + coastal island rocks (4..6), alongside berry bushes, flowers, ponds & logs.
 * - Snow Tundras populate dense Frozen Lakes, Snowy Stone & Coal Rocks, Snowy Oak Trees (0..4) & Snowy Bushes.
 */
export function populateArchipelagoOuterIslands(target: OuterIslandsPopulateTarget): void {
  const rng = createSeededRng((target.seed ^ 0x517cc1b7) >>> 0);

  let nextLakeId = target.lakes.length > 0 ? target.lakes[target.lakes.length - 1].id + 1 : 1;
  let nextPondId = target.ponds.length > 0 ? target.ponds[target.ponds.length - 1].id + 1 : 1;
  let nextMudId = target.mudPatches.length > 0 ? target.mudPatches[target.mudPatches.length - 1].id + 1 : 1;
  let nextLogId = target.fallenLogs.length > 0 ? target.fallenLogs[target.fallenLogs.length - 1].id + 1 : 1;
  let nextTreeId = target.trees.length > 0 ? target.trees[target.trees.length - 1].id + 1 : 1;
  let nextRockId = target.rocks.length > 0 ? target.rocks[target.rocks.length - 1].id + 1 : 1;
  let nextBushId = target.bushes.length > 0 ? target.bushes[target.bushes.length - 1].id + 1 : 1;
  let nextFlowerId = target.flowers.length > 0 ? target.flowers[target.flowers.length - 1].id + 1 : 1;

  for (let islIdx = 1; islIdx < ARCHIPELAGO_ISLANDS.length; islIdx++) {
    const isl = ARCHIPELAGO_ISLANDS[islIdx];
    const isSnow = isl.biome === 'snow';
    const areaM = isl.areaPxSq / 1_000_000;
    const areaScale = Math.max(0.45, areaM / 530);
    const bb = isl.bbox;
    const bbW = bb.maxX - bb.minX;
    const bbH = bb.maxY - bb.minY;
    const sampleIslandPt = (): { x: number; y: number } => ({
      x: Math.round(bb.minX + rng() * bbW),
      y: Math.round(bb.minY + rng() * bbH)
    });

    // 0. Frozen Lakes (Snow Tundras) & Big Crocodile / Duck Lakes (Oak Continents & Islands)
    const desiredLakes = isSnow
      ? Math.max(8, Math.min(150, Math.round(areaM * 0.010)))
      : Math.max(4, Math.min(160, Math.round(areaM * 0.0105)));
    const lakeMaxRad = isSnow ? Math.min(0.84, isl.greenRatio - 0.03) : 0.78;
    let placedLakes = 0;
    for (let attempt = 0; attempt < desiredLakes * 16 && placedLakes < desiredLakes; attempt++) {
      const { x, y } = sampleIslandPt();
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
        : desiredLakes >= 2
          ? placedLakes % 2 === 0
            ? 'crocodile'
            : 'duck'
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

    // 0.25. Oak Continent & Island Forest Ponds, Muddy Bogs & Fallen Logs
    if (!isSnow) {
      const desiredPonds = Math.max(6, Math.min(320, Math.round(areaM * 0.020)));
      let placedPonds = 0;
      for (let attempt = 0; attempt < desiredPonds * 12 && placedPonds < desiredPonds; attempt++) {
        const { x, y } = sampleIslandPt();
        if (getNormalizedIslandRadialRatio(isl, x, y) > 0.85) continue;
        const radius = Math.round(135 + rng() * 65);
        if (target.overlapsWaterOrMud(x, y, radius + 190)) continue;
        const rotation = Number((rng() * Math.PI * 2).toFixed(3));
        const variant = Math.floor(rng() * 3) as 0 | 1 | 2;
        const pond: WorldPondNode = { id: nextPondId++, x, y, radius, rotation, variant };
        target.ponds.push(pond);
        const pondWorldRx = radius * ((132 * 2.48) / 340);
        const pondWorldRy = radius * ((118 * 2.48) / 340);
        target.addSpeedZone({
          x,
          y,
          radius: Math.ceil(pondWorldRx * 1.04),
          rx: pondWorldRx,
          ry: pondWorldRy,
          rotation,
          contour: BAKED_POND_POLYGONS[variant],
          multiplier: 0.62
        });
        placedPonds++;
      }

      const desiredMuds = Math.max(6, Math.min(320, Math.round(areaM * 0.020)));
      let placedMuds = 0;
      for (let attempt = 0; attempt < desiredMuds * 12 && placedMuds < desiredMuds; attempt++) {
        const { x, y } = sampleIslandPt();
        if (getNormalizedIslandRadialRatio(isl, x, y) > 0.85) continue;
        const radius = Math.round(145 + rng() * 75);
        if (target.overlapsWaterOrMud(x, y, radius + 150)) continue;
        const rotation = Number((rng() * Math.PI * 2).toFixed(3));
        const variant = Math.floor(rng() * 3) as 0 | 1 | 2;
        const mud: WorldMudNode = { id: nextMudId++, x, y, radius, rotation, variant };
        target.mudPatches.push(mud);
        const mudWorldRx = radius * ((126 * 2.44) / 320);
        const mudWorldRy = radius * ((112 * 2.44) / 320);
        target.addSpeedZone({
          x,
          y,
          radius: Math.ceil(mudWorldRx * 1.04),
          rx: mudWorldRx,
          ry: mudWorldRy,
          rotation,
          contour: BAKED_POND_POLYGONS[variant],
          multiplier: 0.52
        });
        placedMuds++;
      }
    }

    // 0.5. Pure Swaying Tallgrass Fields (on every outer Oak & Snow continent/island, clear of lakes/obstacles)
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

    if (!isSnow) {
      const desiredLogs = Math.max(14, Math.min(560, Math.round(areaM * 0.036)));
      let placedLogs = 0;
      for (let attempt = 0; attempt < desiredLogs * 10 && placedLogs < desiredLogs; attempt++) {
        const { x, y } = sampleIslandPt();
        if (getNormalizedIslandRadialRatio(isl, x, y) > 0.92) continue;
        if (target.overlapsWaterOrMud(x, y, 68)) continue;
        if (target.isPointInTallgrass(x, y, 64)) continue;
        if (target.overlapsAnySolid(x, y, 96)) continue;
        const rotation = Number((rng() * Math.PI * 2).toFixed(3));
        const variant = Math.floor(rng() * 2) as 0 | 1;
        const log: WorldFallenLogNode = {
          id: nextLogId++,
          x,
          y,
          coreRadius: 24,
          mossRadius: 62,
          rotation,
          variant
        };
        target.fallenLogs.push(log);
        target.addSolidCollider({ kind: 'log', id: log.id, x, y, radius: 24 });
        target.addSpeedZone({ x, y, radius: 62, multiplier: 0.78 });
        placedLogs++;
      }
    }

    // 1. Rocks (Snowy 4..6 on Snow; BOTH Oak 0..3 & Coastal Island 4..6 uniformly up to beach edge)
    const targetRocks = isSnow
      ? Math.max(200, Math.min(8500, Math.round(areaM * 0.50)))
      : Math.max(320, Math.min(15500, Math.round(areaM * 0.96)));
    let placedRocks = 0;
    for (let attempt = 0; attempt < targetRocks * 6 && placedRocks < targetRocks; attempt++) {
      const { x, y } = sampleIslandPt();
      const ratio = getNormalizedIslandRadialRatio(isl, x, y);
      if (ratio > 0.955) continue;

      const tierRoll = rng();
      const sizeTier: RockSizeTier =
        tierRoll < 0.28 ? 'S' : tierRoll < 0.62 ? 'M' : tierRoll < 0.86 ? 'L' : 'XL';
      const radius = ROCK_RADIUS_BY_TIER[sizeTier];
      const matRoll = rng();
      const coalRoll = rng();
      let kind: 0 | 1 | 2 | 3 | 4 | 5 | 6;
      if (isSnow) {
        kind = matRoll < 0.34 ? 4 : matRoll < 0.67 ? 5 : 6;
      } else if (ratio >= 0.80 || matRoll >= 0.55) {
        const sub = (matRoll >= 0.55 ? (matRoll - 0.55) / 0.45 : matRoll);
        kind = sub < 0.34 ? 4 : sub < 0.67 ? 5 : 6;
      } else {
        kind = Math.floor((matRoll / 0.55) * 4) as 0 | 1 | 2 | 3;
      }
      const hasCoal = isSnow
        ? kind === 4 || coalRoll < 0.32
        : kind === 4 || coalRoll < 0.45;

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

    // 2. Trees (Amazon Rainforest interlocking canopy coast-to-core on Oak; dense Snowy Oak on Snow)
    const targetTrees = isSnow
      ? Math.max(1050, Math.min(18000, Math.round(areaM * 1.10)))
      : Math.max(1000, Math.min(44000, Math.round(areaM * 3.10)));
    const treeMaxRad = isSnow ? Math.min(0.86, isl.greenRatio + 0.04) : 0.962;
    const treeAttempts = targetTrees * 4;
    let placedTrees = 0;
    for (let attempt = 0; attempt < treeAttempts && placedTrees < targetTrees; attempt++) {
      const { x, y } = sampleIslandPt();
      const ratio = getNormalizedIslandRadialRatio(isl, x, y);
      if (ratio > treeMaxRad) continue;

      const spRoll = rng();
      let kind: TreeKind;
      if (isSnow) {
        kind = Math.floor(spRoll * 5) as TreeKind;
      } else if (ratio >= 0.82) {
        kind =
          spRoll < 0.30
            ? 5
            : spRoll < 0.50
              ? 6
              : spRoll < 0.65
                ? 7
                : spRoll < 0.78
                  ? 8
                  : spRoll < 0.88
                    ? 9
                    : (Math.floor(((spRoll - 0.88) / 0.12) * 5) as TreeKind);
      } else if (spRoll < 0.58) {
        kind = Math.floor((spRoll / 0.58) * 5) as TreeKind;
      } else {
        kind = (5 + Math.floor(((spRoll - 0.58) / 0.42) * 5)) as TreeKind;
      }
      const scale = Number((isSnow ? 0.9 + rng() * 0.32 : 1.44 + rng() * 0.48).toFixed(3));
      const trunkRadius = Math.round(TREE_TRUNK_BY_KIND[kind] * (isSnow ? scale : scale * 0.74));
      const canopyRadius = Math.round(TREE_CANOPY_BY_KIND[kind] * scale);

      if (target.overlapsWaterOrMud(x, y, trunkRadius + 44)) continue;
      if (target.isPointInTallgrass(x, y, trunkRadius + 44)) continue;
      if (target.overlapsAnySolid(x, y, canopyRadius * (isSnow ? 0.44 : 0.25))) continue;

      const rotation = Number((rng() * Math.PI * 2).toFixed(3));
      const maxHp = TREE_HP_BY_KIND[kind];
      const logDrops: 3 | 4 = rng() < 0.5 ? 3 : 4;

      const node: WorldTreeNode = {
        id: nextTreeId++,
        kind,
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

    // 3. Bushes (Snowy Blueberry & Bare on Snow; Unified Berry Bushes 0..4 uniformly up to beach edge)
    const targetBushes = isSnow
      ? Math.max(280, Math.min(10500, Math.round(areaM * 0.62)))
      : Math.max(400, Math.min(18000, Math.round(areaM * 1.18)));
    let placedBushes = 0;
    for (let attempt = 0; attempt < targetBushes * 5 && placedBushes < targetBushes; attempt++) {
      const { x, y } = sampleIslandPt();
      const ratio = getNormalizedIslandRadialRatio(isl, x, y);
      if (ratio > (isSnow ? isl.greenRatio - 0.015 : 0.955)) continue;

      const kind = (isSnow ? 3 : Math.floor(rng() * 5)) as BushKind;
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

    // 4. Wildflowers (Kinds 0..4 across Oak continents & islands)
    if (!isSnow) {
      const targetFlowers = Math.max(360, Math.min(18000, Math.round(areaM * 1.15)));
      let placedFlowers = 0;
      for (let attempt = 0; attempt < targetFlowers * 4 && placedFlowers < targetFlowers; attempt++) {
        const { x, y } = sampleIslandPt();
        if (getNormalizedIslandRadialRatio(isl, x, y) > 0.90) continue;
        const kind = Math.floor(rng() * 5) as 0 | 1 | 2 | 3 | 4;
        const scale = Number((0.85 + rng() * 0.35).toFixed(3));
        if (target.overlapsWaterOrMud(x, y, 16)) continue;
        if (target.isPointInTallgrass(x, y, 18)) continue;
        if (target.overlapsAnySolid(x, y, 18)) continue;
        const rotation = Number((rng() * Math.PI * 2).toFixed(3));
        target.flowers.push({ id: nextFlowerId++, kind, x, y, scale, rotation });
        placedFlowers++;
      }
    }
  }
}
