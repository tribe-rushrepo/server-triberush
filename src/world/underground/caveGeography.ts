import type { RockSizeTier } from '../../models/types.js';
import {
  ARCHIPELAGO_ISLANDS,
  BEACH_BAND_PX,
  getIslandSignedDistance
} from '../terrain/islandArchipelago.js';
import { isPointInMainlandRiver } from '../terrain/mainlandRiver.js';
import { createSeededRng } from '../terrain/terrainContours.js';

export { generateCaveChunkRocks } from './caveRockGenerator.js';

export type CaveEntranceLook = 0 | 1 | 2 | 3;

export const CAVE_CHUNK_SIZE = 2048;
export const CAVE_ROCK_CELL_SIZE = 256;
export const CAVE_PORTAL_INTERACT_RADIUS = 185;
export const CAVE_EXIT_WALK_RADIUS = 88;
export const CAVE_WATER_SHALLOW_MULT = 0.65;
export const CAVE_WATER_DEEP_MULT = 0.50;

export const IRON_ROCK_HP_BY_TIER: Record<RockSizeTier, number> = {
  S: 95,
  M: 240,
  L: 540,
  XL: 980
};

export const IRON_ROCK_DROP_RANGE_BY_TIER: Record<RockSizeTier, readonly [number, number]> = {
  S: [2, 3],
  M: [4, 5],
  L: [7, 9],
  XL: [12, 15]
};

export const IRON_ROCK_BONUS_STONE_BY_TIER: Record<RockSizeTier, number> = {
  S: 1,
  M: 2,
  L: 3,
  XL: 5
};

export const CAVE_ROCK_RADIUS_BY_TIER: Record<RockSizeTier, number> = {
  S: 34,
  M: 62,
  L: 106,
  XL: 148
};

export const CAVE_STONE_HP_BY_TIER: Record<RockSizeTier, number> = {
  S: 52,
  M: 145,
  L: 340,
  XL: 620
};

export const CAVE_COAL_HP_BY_TIER: Record<RockSizeTier, number> = {
  S: 56,
  M: 160,
  L: 380,
  XL: 680
};

export const CAVE_BASE_DROP_BY_TIER: Record<RockSizeTier, number> = {
  S: 3,
  M: 4,
  L: 5,
  XL: 8
};

export interface SurfaceCaveEntrance {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly islandId: number;
  readonly regionName: string;
  readonly isSnow: boolean;
  readonly look: CaveEntranceLook;
  /** Direction vector pointing outward into the carved shining daylight exit tunnel. */
  readonly exitAngle: number;
  /** Underground player spawn point inside the entry hall just inward of the daylight tunnel. */
  readonly spawnX: number;
  readonly spawnY: number;
  /** Bright open daylight threshold inside the cave wall where walking/clicking exits to this entrance. */
  readonly exitMouthX: number;
  readonly exitMouthY: number;
  /** Massive Subterranean Water Cave center carved near this cave entrance. */
  readonly waterCaveX: number;
  readonly waterCaveY: number;
  readonly waterCaveRadius: number;
  /** Linked alternate daylight exit tunnel across the Water Cave routing to a DIFFERENT Surface Cave Entrance! */
  readonly linkedTargetEntranceId: number;
  readonly linkedExitEntryX: number;
  readonly linkedExitEntryY: number;
  readonly linkedExitMouthX: number;
  readonly linkedExitMouthY: number;
  readonly linkedExitAngle: number;
}

export interface CaveUndergroundExitTarget {
  readonly kind: 'direct' | 'linked';
  readonly sourceEntranceId: number;
  readonly targetEntranceId: number;
  readonly targetSurfaceX: number;
  readonly targetSurfaceY: number;
  readonly targetRegionName: string;
  readonly targetIsSnow: boolean;
  readonly entryX: number;
  readonly entryY: number;
  readonly mouthX: number;
  readonly mouthY: number;
  readonly angle: number;
}

export interface CaveFieldSample {
  readonly openness: number;
  readonly walkable: boolean;
  readonly waterDepth: number;
  readonly isSnowCave: boolean;
}

export function hashCave2D(ix: number, iy: number, seed: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const entranceCacheByKey = new Map<string, SurfaceCaveEntrance[]>();
const exitListCacheByKey = new Map<string, CaveUndergroundExitTarget[]>();

function makeEntranceRecord(params: {
  id: number;
  x: number;
  y: number;
  islandId: number;
  regionName: string;
  isSnow: boolean;
  look: CaveEntranceLook;
  exitAngle: number;
  waterAngle: number;
  waterDist: number;
  waterRadius: number;
}): Omit<SurfaceCaveEntrance, 'linkedTargetEntranceId'> {
  const { id, x, y, islandId, regionName, isSnow, look, exitAngle, waterAngle, waterDist, waterRadius } = params;
  const exCos = Math.cos(exitAngle);
  const exSin = Math.sin(exitAngle);
  const spawnX = Math.round(x - exCos * 115);
  const spawnY = Math.round(y - exSin * 115);
  const exitMouthX = Math.round(x + exCos * 235);
  const exitMouthY = Math.round(y + exSin * 235);

  const wCos = Math.cos(waterAngle);
  const wSin = Math.sin(waterAngle);
  const waterCaveX = Math.round(x + wCos * waterDist);
  const waterCaveY = Math.round(y + wSin * waterDist);

  // Place linked alternate shining daylight exit tunnel on the far bank of the Massive Water Cave!
  const linkedExitAngle = waterAngle;
  const linkedExitEntryX = Math.round(waterCaveX + wCos * (waterRadius + 240));
  const linkedExitEntryY = Math.round(waterCaveY + wSin * (waterRadius + 240));
  const linkedExitMouthX = Math.round(linkedExitEntryX + wCos * 235);
  const linkedExitMouthY = Math.round(linkedExitEntryY + wSin * 235);

  return {
    id,
    x: Math.round(x),
    y: Math.round(y),
    islandId,
    regionName,
    isSnow,
    look,
    exitAngle,
    spawnX,
    spawnY,
    exitMouthX,
    exitMouthY,
    waterCaveX,
    waterCaveY,
    waterCaveRadius: Math.round(waterRadius),
    linkedExitEntryX,
    linkedExitEntryY,
    linkedExitMouthX,
    linkedExitMouthY,
    linkedExitAngle
  };
}

export function getSurfaceCaveEntrances(worldSeed: number, worldSize: number): readonly SurfaceCaveEntrance[] {
  const cacheKey = `${worldSeed}:${worldSize}`;
  const cached = entranceCacheByKey.get(cacheKey);
  if (cached) return cached;

  const rng = createSeededRng((worldSeed ^ 0x6a09e667) >>> 0);
  const rawList: Array<Omit<SurfaceCaveEntrance, 'linkedTargetEntranceId'>> = [];
  let nextId = 1;

  if (worldSize < 50000) {
    // Compact / test world: 4 distinct cave entrance looks distributed around the center
    const cx = worldSize * 0.5;
    const cy = worldSize * 0.5;
    const span = Math.max(700, Math.min(2600, worldSize * 0.24));
    const spots: ReadonlyArray<[number, number, string, number, number]> = [
      [cx - span, cy - span * 0.4, 'West Mossy Cavern', -Math.PI * 0.75, 0.2],
      [cx + span, cy - span * 0.45, 'East Root Hollow', -Math.PI * 0.25, Math.PI * 0.85],
      [cx - span * 0.85, cy + span * 0.65, 'South Basalt Crag', Math.PI * 0.72, -0.35],
      [cx + span * 0.9, cy + span * 0.6, 'Spring Limestone Grotto', Math.PI * 0.25, -Math.PI * 0.78]
    ];
    for (let i = 0; i < spots.length; i++) {
      const [sx, sy, label, exA, wA] = spots[i];
      rawList.push(
        makeEntranceRecord({
          id: nextId++,
          x: sx,
          y: sy,
          islandId: 0,
          regionName: label,
          isSnow: false,
          look: (i & 3) as CaveEntranceLook,
          exitAngle: exA,
          waterAngle: wA,
          waterDist: 920,
          waterRadius: 360
        })
      );
    }
  } else {
    // Full 520k Archipelago World: dense Oak continent cave network (~15% continent presence)
    // Strictly EXCLUDING all Snow biomes so ZERO caves spawn on or link to Snow continents/islands!
    const minSpacing = 2600;
    const isClearOfExisting = (x: number, y: number): boolean => {
      for (let i = 0; i < rawList.length; i++) {
        if (Math.hypot(rawList[i].x - x, rawList[i].y - y) < minSpacing) return false;
      }
      return true;
    };

    // Guaranteed approachable starter caves on Mainland Heartland near Spawn (260k, 260k)
    const mainIsl = ARCHIPELAGO_ISLANDS[0];
    const starterCandidates: ReadonlyArray<[number, number, string]> = [
      [258420, 258520, 'Heartland West Cavern'],
      [261750, 258380, 'Heartland North Hollow'],
      [258320, 261680, 'Heartland Basalt Gorge'],
      [262180, 261840, 'Heartland Spring Grotto']
    ];
    for (let i = 0; i < starterCandidates.length; i++) {
      const [sx, sy, label] = starterCandidates[i];
      if (isPointInMainlandRiver(sx, sy, worldSize, 460)) continue;
      if (getIslandSignedDistance(mainIsl, sx, sy) > -(BEACH_BAND_PX + 750)) continue;
      const exA = -Math.PI * 0.72 + i * 1.45;
      const wA = exA + Math.PI * 0.92;
      rawList.push(
        makeEntranceRecord({
          id: nextId++,
          x: sx,
          y: sy,
          islandId: mainIsl.id,
          regionName: label,
          isSnow: false,
          look: (i & 3) as CaveEntranceLook,
          exitAngle: exA,
          waterAngle: wA,
          waterDist: 1450,
          waterRadius: 560
        })
      );
    }

    // Populate abundant cave mouths strictly across Oak continents & Oak islands (0 on Snow biomes!)
    for (let idx = 0; idx < ARCHIPELAGO_ISLANDS.length; idx++) {
      const isl = ARCHIPELAGO_ISLANDS[idx];
      if (isl.biome === 'snow') continue;
      const areaM = isl.areaPxSq / 1_000_000;
      const desired = isl.isMain
        ? 16
        : isl.isContinent
          ? Math.max(12, Math.min(20, Math.round(areaM * 0.0085)))
          : Math.max(2, Math.min(5, Math.round(areaM * 0.011)));
      const bb = isl.bbox;
      let placed = 0;
      for (let attempt = 0; attempt < desired * 28 && placed < desired; attempt++) {
        const px = bb.minX + rng() * (bb.maxX - bb.minX);
        const py = bb.minY + rng() * (bb.maxY - bb.minY);
        if (getIslandSignedDistance(isl, px, py) > -(BEACH_BAND_PX + 860)) continue;
        if (isPointInMainlandRiver(px, py, worldSize, 520)) continue;
        if (!isClearOfExisting(px, py)) continue;
        const look = ((nextId - 1) & 3) as CaveEntranceLook;
        const exA = (rng() * 2 - 1) * Math.PI;
        const wA = exA + Math.PI * (0.85 + rng() * 0.3);
        const suffix = ['Cavern', 'Hollow', 'Crag', 'Grotto'][look];
        rawList.push(
          makeEntranceRecord({
            id: nextId++,
            x: px,
            y: py,
            islandId: isl.id,
            regionName: `${isl.name} ${suffix}`,
            isSnow: false,
            look,
            exitAngle: exA,
            waterAngle: wA,
            waterDist: 1420 + rng() * 240,
            waterRadius: 540 + rng() * 110
          })
        );
        placed++;
      }
    }
  }

  // Wire each entrance's linked alternate exit cleanly as true 1:1 symmetric bidirectional pairs (2k <-> 2k+1)
  const total = rawList.length;
  const finalList: SurfaceCaveEntrance[] = rawList.map((entry, idx) => {
    let targetIdx = idx;
    if (total === 2) {
      targetIdx = idx === 0 ? 1 : 0;
    } else if (total > 2) {
      if (total % 2 === 1 && idx >= total - 3) {
        // Clean 3-cycle for odd tail so every entrance has a distinct valid exit target
        targetIdx = idx === total - 1 ? total - 3 : idx + 1;
      } else {
        targetIdx = idx % 2 === 0 ? idx + 1 : idx - 1;
      }
    }
    return {
      ...entry,
      linkedTargetEntranceId: rawList[targetIdx].id
    };
  });

  entranceCacheByKey.set(cacheKey, finalList);
  return finalList;
}

export function getCaveUndergroundExits(
  worldSeed: number,
  worldSize: number
): readonly CaveUndergroundExitTarget[] {
  const cacheKey = `${worldSeed}:${worldSize}`;
  const cached = exitListCacheByKey.get(cacheKey);
  if (cached) return cached;

  const entrances = getSurfaceCaveEntrances(worldSeed, worldSize);
  const byId = new Map<number, SurfaceCaveEntrance>();
  for (let i = 0; i < entrances.length; i++) byId.set(entrances[i].id, entrances[i]);

  const exits: CaveUndergroundExitTarget[] = [];
  for (let i = 0; i < entrances.length; i++) {
    const e = entrances[i];
    // 1. Direct return daylight tunnel right at this surface cave's (x, y)
    exits.push({
      kind: 'direct',
      sourceEntranceId: e.id,
      targetEntranceId: e.id,
      targetSurfaceX: e.x,
      targetSurfaceY: e.y + 135,
      targetRegionName: e.regionName,
      targetIsSnow: e.isSnow,
      entryX: e.x,
      entryY: e.y,
      mouthX: e.exitMouthX,
      mouthY: e.exitMouthY,
      angle: e.exitAngle
    });
    // 2. Linked alternate daylight exit tunnel across the Massive Water Cave -> another Surface Cave Entrance!
    const linked = byId.get(e.linkedTargetEntranceId) || e;
    exits.push({
      kind: 'linked',
      sourceEntranceId: e.id,
      targetEntranceId: linked.id,
      targetSurfaceX: linked.x,
      targetSurfaceY: linked.y + 135,
      targetRegionName: linked.regionName,
      targetIsSnow: linked.isSnow,
      entryX: e.linkedExitEntryX,
      entryY: e.linkedExitEntryY,
      mouthX: e.linkedExitMouthX,
      mouthY: e.linkedExitMouthY,
      angle: e.linkedExitAngle
    });
  }

  exitListCacheByKey.set(cacheKey, exits);
  return exits;
}

export function pointToSegmentDist(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq <= 0.0001) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
  return Math.hypot(px - (ax + abx * t), py - (ay + aby * t));
}

export type CaveSubBiomeKind = 0 | 1 | 2; // 0: Mossy Root Cavern, 1: Deep Basalt & Iron Vein, 2: Crystal Grotto

export function sampleCaveSubBiomeAt(wx: number, wy: number, worldSeed: number): CaveSubBiomeKind {
  const bx = wx * 0.00024 + (worldSeed % 521) * 0.031;
  const by = wy * 0.00024 + ((worldSeed >>> 7) % 509) * 0.037;
  const v = Math.sin(bx + Math.cos(by * 1.1) * 0.6) + Math.cos(by - Math.sin(bx * 0.9) * 0.6);
  if (v < -0.45) return 0;
  if (v > 0.45) return 2;
  return 1;
}

/**
 * Seals solid pitch-dark cliff rock in a rounded horseshoe pocket behind and beside
 * an underground tunnel mouth while carving a crisp walkable front throat into the doorway.
 * Guarantees cave entrances and exits NEVER float in open floor with walkable space behind them.
 */
function applySealedTunnelPocket(
  wx: number,
  wy: number,
  entryX: number,
  entryY: number,
  angle: number,
  seed: number,
  openness: number,
  waterDepth: number
): { openness: number; waterDepth: number } {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const dx = wx - entryX;
  const dy = wy - entryY;
  const u = dx * cos + dy * sin;
  const v = -dx * sin + dy * cos;

  if (u < -30 || u > 660 || Math.abs(v) > 460) {
    return { openness, waterDepth };
  }

  const relU = u - 285;
  const ang = Math.atan2(v, relU);
  const wobble = Math.sin(ang * 3 + seed * 1.7) * 26 + Math.cos(ang * 5 - seed * 1.1) * 14;
  const pocketDist = Math.hypot(relU * 0.80, v * 0.90) + wobble;

  const frontMask = Math.max(0, Math.min(1, (u - 18) / 72));
  const outerMask = Math.max(0, Math.min(1, (385 - pocketDist) / 110));
  const sealStrength = frontMask * outerMask;

  let nextOpen = openness;
  let nextWater = waterDepth;
  if (sealStrength > 0.001) {
    const sealedVal = openness * (1 - sealStrength) + -0.44 * sealStrength;
    if (sealedVal < nextOpen) nextOpen = sealedVal;
    if (sealStrength > 0.25) nextWater = 0;
  }

  const clampedU = Math.max(0, Math.min(242, u));
  const throatDist = Math.hypot(u - clampedU, v);
  if (throatDist < 102) {
    const throatOpen = 0.92 * (1 - throatDist / 102);
    if (throatOpen > nextOpen) nextOpen = throatOpen;
    nextWater = 0;
  }

  return { openness: nextOpen, waterDepth: nextWater };
}

/**
 * Deterministic 520k-scale Continuous Cave SDF + Massive Subterranean Water Caves.
 * Pure math, zero pre-allocation -> O(1) memory across the entire 520,000 x 520,000 world!
 */
export function sampleCaveFieldAt(
  wx: number,
  wy: number,
  worldSeed: number,
  worldSize: number
): CaveFieldSample {
  const edgeMargin = 420;
  if (wx < edgeMargin || wy < edgeMargin || wx > worldSize - edgeMargin || wy > worldSize - edgeMargin) {
    return { openness: -1, walkable: false, waterDepth: 0, isSnowCave: false };
  }

  // Smooth multi-octave continuous cavern labyrinth carving branching halls & natural rock pillars
  const sx = wx * 0.00145 + (worldSeed % 997) * 0.013;
  const sy = wy * 0.00145 + ((worldSeed >>> 8) % 991) * 0.017;
  const warpX = sx + Math.sin(sy * 1.18) * 0.72;
  const warpY = sy + Math.cos(sx * 1.12) * 0.72;
  const baseNoise =
    Math.sin(warpX) * Math.cos(warpY) * 0.72 +
    Math.sin((warpX + warpY) * 1.85) * 0.24 +
    Math.cos((warpX - warpY) * 2.15) * 0.16;

  // Keep caves comfortably navigable everywhere across the full map scale (broad branching halls!)
  let openness = baseNoise + 0.34;
  let waterDepth = 0;

  // Periodic Macro Massive Water Caves throughout the continuous 520k subterranean expanse (every 4096 px cell)
  const macroCell = 4096;
  const mcx = Math.floor(wx / macroCell);
  const mcy = Math.floor(wy / macroCell);
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cx = mcx + dx;
      const cy = mcy + dy;
      const roll = hashCave2D(cx, cy, worldSeed ^ 0x3c6ef372);
      if (roll > 0.38) continue; // ~38% of 4096px macro regions host a Massive Subterranean Water Cave!
      const lx = (cx + 0.28 + hashCave2D(cx, cy, worldSeed ^ 0x510e527f) * 0.44) * macroCell;
      const ly = (cy + 0.28 + hashCave2D(cx, cy, worldSeed ^ 0x9b05688c) * 0.44) * macroCell;
      const lRad = 520 + hashCave2D(cx, cy, worldSeed ^ 0x1f83d9ab) * 290;
      const ang = Math.atan2(wy - ly, wx - lx);
      const organicR = lRad * (1 + Math.sin(ang * 3 + cx) * 0.14 + Math.cos(ang * 5 - cy) * 0.08);
      const dist = Math.hypot(wx - lx, wy - ly);
      if (dist < organicR + 280) {
        // Carve huge vaulted cavern ceiling around every Massive Water Cave!
        const hallBoost = Math.max(0, 1 - dist / (organicR + 280)) * 1.15;
        openness = Math.max(openness, -0.05 + hallBoost);
        // Central rocky iron-ore islet inside large water caves
        const isletDist = Math.hypot(wx - (lx - 24), wy - (ly + 14));
        if (dist < organicR && isletDist > 128) {
          const depth = Math.max(0, Math.min(1, 1 - dist / organicR));
          if (depth > waterDepth) waterDepth = depth;
        }
      }
    }
  }

  // Guarantee carved Entry Halls, Shining Daylight Exit Tunnels, Water Cave Basins & Connecting Passages
  const entrances = getSurfaceCaveEntrances(worldSeed, worldSize);
  for (let i = 0; i < entrances.length; i++) {
    const e = entrances[i];
    const quickDx = Math.abs(wx - e.waterCaveX);
    const quickDy = Math.abs(wy - e.waterCaveY);
    if ((quickDx > 3600 || quickDy > 3600) && (Math.abs(wx - e.x) > 1600 || Math.abs(wy - e.y) > 1600)) {
      continue;
    }

    // 1. Entry cavern hall around (e.x, e.y)
    const dEntry = Math.hypot(wx - e.x, wy - e.y);
    if (dEntry < 520) {
      openness = Math.max(openness, 0.85 * (1 - dEntry / 520));
    }

    // 2. Broad corridor linking entry hall -> Massive Water Cave -> Linked Alternate Exit!
    const dBridgeA = pointToSegmentDist(wx, wy, e.x, e.y, e.waterCaveX, e.waterCaveY);
    if (dBridgeA < 230) {
      openness = Math.max(openness, 0.78 * (1 - dBridgeA / 230));
    }
    const dBridgeB = pointToSegmentDist(wx, wy, e.waterCaveX, e.waterCaveY, e.linkedExitEntryX, e.linkedExitEntryY);
    if (dBridgeB < 230) {
      openness = Math.max(openness, 0.78 * (1 - dBridgeB / 230));
    }

    // 3. Guaranteed Massive Water Cave Basin with central Iron-Ore rocky islet
    const dWater = Math.hypot(wx - e.waterCaveX, wy - e.waterCaveY);
    const angW = Math.atan2(wy - e.waterCaveY, wx - e.waterCaveX);
    const orgWR = e.waterCaveRadius * (1 + Math.sin(angW * 3 + e.id) * 0.13 + Math.cos(angW * 5 - e.id) * 0.07);
    if (dWater < orgWR + 290) {
      openness = Math.max(openness, 0.92 * (1 - dWater / (orgWR + 290)));
      const dIslet = Math.hypot(wx - (e.waterCaveX - 18), wy - (e.waterCaveY + 12));
      if (dWater < orgWR && dIslet > 132) {
        const wD = Math.max(0, Math.min(1, 1 - dWater / orgWR));
        if (wD > waterDepth) waterDepth = wD;
      }
    }

    // 4. Linked Alternate Daylight Exit Hall
    const dLinkedHall = Math.hypot(wx - e.linkedExitEntryX, wy - e.linkedExitEntryY);
    if (dLinkedHall < 360) {
      openness = Math.max(openness, 0.85 * (1 - dLinkedHall / 360));
    }

    // 5. Sealed Horseshoe Rock Pockets behind & flanking both Return Entrance and Linked Far-Exit
    const directRes = applySealedTunnelPocket(wx, wy, e.x, e.y, e.exitAngle, e.id, openness, waterDepth);
    openness = directRes.openness;
    waterDepth = directRes.waterDepth;

    const linkedRes = applySealedTunnelPocket(
      wx,
      wy,
      e.linkedExitEntryX,
      e.linkedExitEntryY,
      e.linkedExitAngle,
      e.id * 31 + 7,
      openness,
      waterDepth
    );
    openness = linkedRes.openness;
    waterDepth = linkedRes.waterDepth;
  }

  // Caves belong strictly to Oak landmasses and never connect to Snow biomes
  return {
    openness,
    walkable: openness >= 0,
    waterDepth,
    isSnowCave: false
  };
}

export function getCaveMovementSpeedMultiplier(
  wx: number,
  wy: number,
  worldSeed: number,
  worldSize: number
): number {
  const sample = sampleCaveFieldAt(wx, wy, worldSeed, worldSize);
  if (sample.waterDepth > 0.42) return CAVE_WATER_DEEP_MULT;
  if (sample.waterDepth > 0.05) return CAVE_WATER_SHALLOW_MULT;
  return 1.0;
}

export function isPointInCaveWater(
  wx: number,
  wy: number,
  worldSeed: number,
  worldSize: number
): boolean {
  return sampleCaveFieldAt(wx, wy, worldSeed, worldSize).waterDepth > 0.05;
}

/**
 * Smooth wall-slide collision resolver for the 520k cave layer (1:1 Server & Client prediction!).
 */
export function resolveCaveWallCollision(
  x: number,
  y: number,
  radius: number,
  worldSeed: number,
  worldSize: number
): { x: number; y: number } {
  let rx = Math.max(460, Math.min(worldSize - 460, x));
  let ry = Math.max(460, Math.min(worldSize - 460, y));
  const probe = Math.max(22, radius);
  const eps = 28;
  for (let iter = 0; iter < 4; iter++) {
    const s = sampleCaveFieldAt(rx, ry, worldSeed, worldSize);
    // Keep a small solid-wall buffer proportional to player radius
    if (s.openness >= 0.04) break;
    const gx =
      sampleCaveFieldAt(rx + eps, ry, worldSeed, worldSize).openness -
      sampleCaveFieldAt(rx - eps, ry, worldSeed, worldSize).openness;
    const gy =
      sampleCaveFieldAt(rx, ry + eps, worldSeed, worldSize).openness -
      sampleCaveFieldAt(rx, ry - eps, worldSeed, worldSize).openness;
    const gLen = Math.hypot(gx, gy);
    if (gLen <= 0.0001) break;
    const push = Math.min(probe * 1.15, (0.06 - s.openness) * 190 + 6);
    rx += (gx / gLen) * push;
    ry += (gy / gLen) * push;
  }
  return { x: rx, y: ry };
}
