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
  MAINLAND_LEGACY_OFFSET,
  getNormalizedIslandRadialRatio
} from './islandArchipelago.js';
import { populateMainlandOuterRimTallgrass } from './tallgrassFieldGen.js';
import {
  BAKED_LAKE_POLYGONS,
  BAKED_POND_POLYGONS,
  createSeededRng,
  type SolidCollider,
  type SpeedZone
} from './terrainContours.js';

export interface MainlandOuterRimTarget {
  readonly seed: number;
  readonly size: number;
  readonly lakes: WorldLakeNode[];
  readonly ponds: WorldPondNode[];
  readonly mudPatches: WorldMudNode[];
  readonly tallgrassFields: WorldTallgrassFieldNode[];
  readonly fallenLogs: WorldFallenLogNode[];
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

const TRUNK_BY_KIND = [30, 38, 24, 30, 27, 25, 24, 29, 30, 38] as const;
const CANOPY_BY_KIND = [120, 144, 106, 118, 112, 122, 118, 124, 126, 144] as const;
const HP_BY_KIND = [84, 120, 64, 84, 72, 78, 74, 84, 88, 118] as const;
const RADIUS_BY_TIER: Record<RockSizeTier, number> = { S: 34, M: 62, L: 106, XL: 148 };
const DROPS_BY_TIER: Record<RockSizeTier, 3 | 4 | 5 | 8> = { S: 3, M: 4, L: 5, XL: 8 };
const STONE_HP_BY_TIER: Record<RockSizeTier, number> = { S: 52, M: 145, L: 340, XL: 620 };
const COAL_HP_BY_TIER: Record<RockSizeTier, number> = { S: 56, M: 160, L: 380, XL: 680 };

/**
 * Populates the expanded Mainland outer belt outside the legacy 25,600x25,600 core box
 * ([MAINLAND_LEGACY_OFFSET + 280 .. MAINLAND_LEGACY_OFFSET + 25320]) out to the full
 * Mainland coastline using an independent deterministic seed so zero existing central
 * trees, rocks, bushes, or standing player bases shift.
 * Matches frontend populateClientMainlandOuterRim() 100% RNG call-for-call.
 */
export function populateMainlandOuterRim(target: MainlandOuterRimTarget): void {
  const rng = createSeededRng((target.seed ^ 0x243f6a88) >>> 0);
  const mainIsl = ARCHIPELAGO_ISLANDS[0];
  const innerMin = MAINLAND_LEGACY_OFFSET + 280;
  const innerMax = MAINLAND_LEGACY_OFFSET + 25600 - 280;
  const bb = mainIsl.bbox;
  const bbW = bb.maxX - bb.minX;
  const bbH = bb.maxY - bb.minY;

  const sampleRimPt = (maxRatio: number): { x: number; y: number; ratio: number } | null => {
    const x = Math.round(bb.minX + rng() * bbW);
    const y = Math.round(bb.minY + rng() * bbH);
    if (x >= innerMin && x <= innerMax && y >= innerMin && y <= innerMax) return null;
    const ratio = getNormalizedIslandRadialRatio(mainIsl, x, y);
    if (ratio > maxRatio) return null;
    return { x, y, ratio };
  };

  let nextLakeId = target.lakes.length > 0 ? target.lakes[target.lakes.length - 1].id + 1 : 1;
  let nextPondId = target.ponds.length > 0 ? target.ponds[target.ponds.length - 1].id + 1 : 1;
  let nextMudId = target.mudPatches.length > 0 ? target.mudPatches[target.mudPatches.length - 1].id + 1 : 1;
  let nextLogId = target.fallenLogs.length > 0 ? target.fallenLogs[target.fallenLogs.length - 1].id + 1 : 1;
  let nextTreeId = target.trees.length > 0 ? target.trees[target.trees.length - 1].id + 1 : 1;
  let nextRockId = target.rocks.length > 0 ? target.rocks[target.rocks.length - 1].id + 1 : 1;
  let nextBushId = target.bushes.length > 0 ? target.bushes[target.bushes.length - 1].id + 1 : 1;
  let nextFlowerId = target.flowers.length > 0 ? target.flowers[target.flowers.length - 1].id + 1 : 1;

  // 0. Big Lakes & Crocodile Lakes across Colossal Hearthland outer continent
  const targetLakes = 110;
  let placedLakes = 0;
  for (let attempt = 0; attempt < targetLakes * 16 && placedLakes < targetLakes; attempt++) {
    const pt = sampleRimPt(0.80);
    if (!pt) continue;
    const outerRadius = Math.round(520 + rng() * 210);
    const innerRadius = Math.round(outerRadius * 0.58);
    if (target.overlapsWaterOrMud(pt.x, pt.y, outerRadius + 340)) continue;
    const rotation = Number((rng() * Math.PI * 2).toFixed(3));
    const variant = Math.floor(rng() * 3) as 0 | 1 | 2;
    const lakeType: 'duck' | 'crocodile' = placedLakes % 2 === 0 ? 'crocodile' : 'duck';
    const lake: WorldLakeNode = {
      id: nextLakeId++,
      x: pt.x,
      y: pt.y,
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
    target.addSpeedZone({
      x: pt.x,
      y: pt.y,
      radius: Math.ceil(lakeWorldRx * 1.04),
      rx: lakeWorldRx,
      ry: lakeWorldRy,
      rotation,
      contour: lakePoly,
      multiplier: 0.65
    });
    target.addSpeedZone({
      x: pt.x,
      y: pt.y,
      radius: Math.ceil(lakeWorldRx * 0.56),
      rx: lakeWorldRx * 0.52,
      ry: lakeWorldRy * 0.52,
      rotation,
      contour: lakePoly,
      multiplier: 0.5
    });
    placedLakes++;
  }

  // 1. Forest Ponds (scaled for Colossal Hearthland outer continent)
  const targetPonds = 220;
  let placedPonds = 0;
  for (let attempt = 0; attempt < targetPonds * 12 && placedPonds < targetPonds; attempt++) {
    const pt = sampleRimPt(0.85);
    if (!pt) continue;
    const radius = Math.round(135 + rng() * 65);
    if (target.overlapsWaterOrMud(pt.x, pt.y, radius + 190)) continue;
    const rotation = Number((rng() * Math.PI * 2).toFixed(3));
    const variant = Math.floor(rng() * 3) as 0 | 1 | 2;
    const pond: WorldPondNode = { id: nextPondId++, x: pt.x, y: pt.y, radius, rotation, variant };
    target.ponds.push(pond);
    const pondWorldRx = radius * ((132 * 2.48) / 340);
    const pondWorldRy = radius * ((118 * 2.48) / 340);
    target.addSpeedZone({
      x: pt.x,
      y: pt.y,
      radius: Math.ceil(pondWorldRx * 1.04),
      rx: pondWorldRx,
      ry: pondWorldRy,
      rotation,
      contour: BAKED_POND_POLYGONS[variant],
      multiplier: 0.62
    });
    placedPonds++;
  }

  // 2. Muddy Bog Patches
  const targetMuds = 220;
  let placedMuds = 0;
  for (let attempt = 0; attempt < targetMuds * 12 && placedMuds < targetMuds; attempt++) {
    const pt = sampleRimPt(0.85);
    if (!pt) continue;
    const radius = Math.round(145 + rng() * 75);
    if (target.overlapsWaterOrMud(pt.x, pt.y, radius + 150)) continue;
    const rotation = Number((rng() * Math.PI * 2).toFixed(3));
    const variant = Math.floor(rng() * 3) as 0 | 1 | 2;
    const mud: WorldMudNode = { id: nextMudId++, x: pt.x, y: pt.y, radius, rotation, variant };
    target.mudPatches.push(mud);
    const mudWorldRx = radius * ((126 * 2.44) / 320);
    const mudWorldRy = radius * ((112 * 2.44) / 320);
    target.addSpeedZone({
      x: pt.x,
      y: pt.y,
      radius: Math.ceil(mudWorldRx * 1.04),
      rx: mudWorldRx,
      ry: mudWorldRy,
      rotation,
      contour: BAKED_POND_POLYGONS[variant],
      multiplier: 0.52
    });
    placedMuds++;
  }

  // 2.5. Pure Swaying Tallgrass Fields (Mainland Outer Rim — placed before obstacles)
  populateMainlandOuterRimTallgrass({
    seed: target.seed,
    size: target.size,
    tallgrassFields: target.tallgrassFields,
    registerTallgrassField: (f) => target.registerTallgrassField(f),
    overlapsWaterOrMud: (x, y, pad) => target.overlapsWaterOrMud(x, y, pad)
  });

  // 3. Mossy Fallen Logs
  const targetLogs = 480;
  let placedLogs = 0;
  for (let attempt = 0; attempt < targetLogs * 10 && placedLogs < targetLogs; attempt++) {
    const pt = sampleRimPt(0.92);
    if (!pt) continue;
    if (target.overlapsWaterOrMud(pt.x, pt.y, 68)) continue;
    if (target.isPointInTallgrass(pt.x, pt.y, 64)) continue;
    if (target.overlapsAnySolid(pt.x, pt.y, 96)) continue;
    const rotation = Number((rng() * Math.PI * 2).toFixed(3));
    const variant = Math.floor(rng() * 2) as 0 | 1;
    const log: WorldFallenLogNode = {
      id: nextLogId++,
      x: pt.x,
      y: pt.y,
      coreRadius: 24,
      mossRadius: 62,
      rotation,
      variant
    };
    target.fallenLogs.push(log);
    target.addSolidCollider({ kind: 'log', id: log.id, x: pt.x, y: pt.y, radius: 24 });
    target.addSpeedZone({ x: pt.x, y: pt.y, radius: 62, multiplier: 0.78 });
    placedLogs++;
  }

  // 4. Amazon Rainforest Mainland Rim Trees (uniform full scale & density all the way to the beach treeline)
  const targetTrees = 28500;
  let placedTrees = 0;
  for (let attempt = 0; attempt < targetTrees * 6 && placedTrees < targetTrees; attempt++) {
    const pt = sampleRimPt(0.962);
    if (!pt) continue;
    if (target.overlapsWaterOrMud(pt.x, pt.y, 42)) continue;
    if (target.isPointInTallgrass(pt.x, pt.y, 52)) continue;
    const spRoll = rng();
    const kind: TreeKind =
      pt.ratio >= 0.82
        ? spRoll < 0.30
          ? 5
          : spRoll < 0.50
            ? 6
            : spRoll < 0.65
              ? 7
              : spRoll < 0.78
                ? 8
                : spRoll < 0.88
                  ? 9
                  : (Math.floor(((spRoll - 0.88) / 0.12) * 5) as TreeKind)
        : spRoll < 0.60
          ? (Math.floor((spRoll / 0.60) * 5) as TreeKind)
          : ((5 + Math.floor(((spRoll - 0.60) / 0.40) * 5)) as TreeKind);
    const scale = Number((1.04 + rng() * 0.36).toFixed(3));
    const trunkRadius = Math.round(TRUNK_BY_KIND[kind] * scale);
    const canopyRadius = Math.round(CANOPY_BY_KIND[kind] * scale);
    if (target.overlapsAnySolid(pt.x, pt.y, canopyRadius * 0.48)) continue;
    const rotation = Number((rng() * Math.PI * 2).toFixed(3));
    const maxHp = HP_BY_KIND[kind];
    const logDrops: 3 | 4 = rng() < 0.5 ? 3 : 4;
    const node: WorldTreeNode = {
      id: nextTreeId++,
      kind,
      x: pt.x,
      y: pt.y,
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
    target.addSolidCollider({ kind: 'tree', id: node.id, x: pt.x, y: pt.y, radius: trunkRadius });
    target.registerTreeBucket(node, trunkRadius + 220);
    placedTrees++;
  }

  // 5. Sculpted Oak & Island Stone/Coal Rocks (S, M, L, XL — equal density coast-to-core)
  const targetRocks = 10500;
  let placedRocks = 0;
  for (let attempt = 0; attempt < targetRocks * 6 && placedRocks < targetRocks; attempt++) {
    const pt = sampleRimPt(0.955);
    if (!pt) continue;
    const rockRoll = rng();
    const kind = (
      pt.ratio >= 0.80 || rockRoll >= 0.65
        ? 4 + Math.floor(rng() * 3)
        : Math.floor(rng() * 4)
    ) as 0 | 1 | 2 | 3 | 4 | 5 | 6;
    const tierRoll = rng();
    const sizeTier: RockSizeTier =
      tierRoll < 0.28 ? 'S' : tierRoll < 0.62 ? 'M' : tierRoll < 0.88 ? 'L' : 'XL';
    const radius = RADIUS_BY_TIER[sizeTier];
    const hasCoal = kind === 4 || rng() < 0.48;
    if (target.overlapsWaterOrMud(pt.x, pt.y, radius + 18)) continue;
    if (target.isPointInTallgrass(pt.x, pt.y, radius + 28)) continue;
    if (target.overlapsAnySolid(pt.x, pt.y, radius + 34)) continue;
    const rotation = Number((rng() * Math.PI * 2).toFixed(3));
    const maxHp = hasCoal ? COAL_HP_BY_TIER[sizeTier] : STONE_HP_BY_TIER[sizeTier];
    const node: WorldRockNode = {
      id: nextRockId++,
      kind,
      sizeTier,
      x: pt.x,
      y: pt.y,
      radius,
      rotation,
      hasCoal,
      dropItemId: hasCoal ? 'coal' : 'stone',
      dropCount: DROPS_BY_TIER[sizeTier],
      hp: maxHp,
      maxHp,
      destroyedAt: null
    };
    target.rocks.push(node);
    target.rocksById.set(node.id, node);
    target.addSolidCollider({ kind: 'rock', id: node.id, x: pt.x, y: pt.y, radius });
    target.registerRockBucket(node, radius + 220);
    placedRocks++;
  }

  // 6. Fruit & Berry Bushes (Kinds 0..4 — uniform up to beach edge)
  const targetBushes = 12800;
  let placedBushes = 0;
  for (let attempt = 0; attempt < targetBushes * 5 && placedBushes < targetBushes; attempt++) {
    const pt = sampleRimPt(0.955);
    if (!pt) continue;
    const kind = Math.floor(rng() * 5) as BushKind;
    const radius = Math.round(33 + rng() * 14);
    const spawnsFruit = rng() < 0.6;
    const stickDrops = (2 + Math.floor(rng() * 3)) as 2 | 3 | 4;
    if (target.overlapsWaterOrMud(pt.x, pt.y, radius + 10)) continue;
    if (target.isPointInTallgrass(pt.x, pt.y, radius + 20)) continue;
    if (target.overlapsAnySolid(pt.x, pt.y, radius + 16)) continue;
    const rotation = Number((rng() * Math.PI * 2).toFixed(3));
    const node: WorldBushNode = {
      id: nextBushId++,
      kind,
      x: pt.x,
      y: pt.y,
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

  // 7. Wildflowers (Kinds 0..4)
  const targetFlowers = 13800;
  let placedFlowers = 0;
  for (let attempt = 0; attempt < targetFlowers * 4 && placedFlowers < targetFlowers; attempt++) {
    const pt = sampleRimPt(0.9);
    if (!pt) continue;
    const kind = Math.floor(rng() * 5) as 0 | 1 | 2 | 3 | 4;
    const scale = Number((0.85 + rng() * 0.35).toFixed(3));
    if (target.overlapsWaterOrMud(pt.x, pt.y, 16)) continue;
    if (target.isPointInTallgrass(pt.x, pt.y, 18)) continue;
    if (target.overlapsAnySolid(pt.x, pt.y, 18)) continue;
    const rotation = Number((rng() * Math.PI * 2).toFixed(3));
    target.flowers.push({ id: nextFlowerId++, kind, x: pt.x, y: pt.y, scale, rotation });
    placedFlowers++;
  }
}
