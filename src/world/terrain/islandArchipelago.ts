/**
 * Deterministic 520,000 x 520,000 Unified Single-Polygon Continents & Archipelago Geography
 * (Shared Backend <-> Frontend 1:1 Parity).
 */
import {
  BEACH_BAND_PX,
  MID_SEA_PX,
  SHALLOW_SEA_PX,
  SHELF_SEA_PX,
  getIslandClosestCoast,
  getIslandSignedDistance,
  isPointInsidePolygon,
  sampleIslandPerimeterPoint,
  type ClosestShoreSample
} from './continentSdf.js';
import {
  ARCHIPELAGO_ISLANDS,
  ARCHIPELAGO_WORLD_SIZE,
  MAINLAND_LEGACY_OFFSET,
  getCoastalBeachWidthOffsetPx,
  type ArchipelagoZoneKind,
  type IslandBiomeKind,
  type IslandSpec
} from './islandCatalog.js';

export {
  ARCHIPELAGO_ISLANDS,
  ARCHIPELAGO_WORLD_SIZE,
  BEACH_BAND_PX,
  MAINLAND_LEGACY_OFFSET,
  MID_SEA_PX,
  SHALLOW_SEA_PX,
  SHELF_SEA_PX,
  getCoastalBeachWidthOffsetPx,
  getIslandClosestCoast,
  getIslandSignedDistance,
  isPointInsidePolygon,
  sampleIslandPerimeterPoint,
  type ArchipelagoZoneKind,
  type ClosestShoreSample,
  type IslandBiomeKind,
  type IslandSpec
};

export const SHALLOW_SEA_MAX_RATIO = 1.042;
export const MID_SEA_MAX_RATIO = 1.125;

export interface ArchipelagoPointInfo {
  zone: ArchipelagoZoneKind;
  island: IslandSpec | null;
  radialRatio: number;
  signedDistPx: number;
  speedMult: number;
  blocksFoot: boolean;
  isSeawater: boolean;
  isSandy: boolean;
  isSnowy: boolean;
}

export function signedDistToRatio(isl: IslandSpec, d: number): number {
  if (d <= -BEACH_BAND_PX) {
    return Math.max(0.05, isl.greenRatio - (-d - BEACH_BAND_PX) / 14000);
  }
  if (d <= 0) {
    return isl.greenRatio + (1.0 - isl.greenRatio) * ((d + BEACH_BAND_PX) / BEACH_BAND_PX);
  }
  if (d <= SHALLOW_SEA_PX) {
    return 1.0 + (SHALLOW_SEA_MAX_RATIO - 1.0) * (d / SHALLOW_SEA_PX);
  }
  if (d <= MID_SEA_PX) {
    return (
      SHALLOW_SEA_MAX_RATIO +
      (MID_SEA_MAX_RATIO - SHALLOW_SEA_MAX_RATIO) *
        ((d - SHALLOW_SEA_PX) / (MID_SEA_PX - SHALLOW_SEA_PX))
    );
  }
  return MID_SEA_MAX_RATIO + (d - MID_SEA_PX) / 14000;
}

export function ratioToSignedDist(isl: IslandSpec, ratio: number): number {
  if (ratio <= isl.greenRatio) {
    return -BEACH_BAND_PX - (isl.greenRatio - ratio) * 14000;
  }
  if (ratio <= 1.0) {
    const frac = (ratio - isl.greenRatio) / Math.max(0.001, 1.0 - isl.greenRatio);
    return -BEACH_BAND_PX * (1 - frac);
  }
  if (ratio <= SHALLOW_SEA_MAX_RATIO) {
    return SHALLOW_SEA_PX * ((ratio - 1.0) / (SHALLOW_SEA_MAX_RATIO - 1.0));
  }
  if (ratio <= MID_SEA_MAX_RATIO) {
    return (
      SHALLOW_SEA_PX +
      (MID_SEA_PX - SHALLOW_SEA_PX) *
        ((ratio - SHALLOW_SEA_MAX_RATIO) / (MID_SEA_MAX_RATIO - SHALLOW_SEA_MAX_RATIO))
    );
  }
  return MID_SEA_PX + (ratio - MID_SEA_MAX_RATIO) * 14000;
}

export function getIslandModulation(_isl: IslandSpec, _angle: number): number {
  return 1;
}

export function getIslandPointAt(
  isl: IslandSpec,
  angle: number,
  scale = 1
): { x: number; y: number } {
  const offsetPx = ratioToSignedDist(isl, scale);
  return sampleIslandPerimeterPoint(isl, angle, offsetPx);
}

export function getNormalizedIslandRadialRatio(
  isl: IslandSpec,
  x: number,
  y: number
): number {
  const d = getIslandSignedDistance(isl, x, y);
  if (d >= 999999) return 999;
  return signedDistToRatio(isl, d);
}

/**
 * Returns exact signed distance (in px) to the nearest unified landmass shoreline
 * (`< 0` inside dry land, `> 0` in ocean). Fast O(1) for interior & deep sea.
 */
export function getArchipelagoCoastalDistance(
  x: number,
  y: number,
  worldSize: number
): { distPx: number; island: IslandSpec | null } {
  if (worldSize < 50000) return { distPx: -6000, island: null };
  let bestD = 999999;
  let bestIsl: IslandSpec | null = null;
  let minBboxD = 999999;

  for (let i = 0; i < ARCHIPELAGO_ISLANDS.length; i++) {
    const isl = ARCHIPELAGO_ISLANDS[i];
    const d = getIslandSignedDistance(isl, x, y);
    if (d < bestD) {
      bestD = d;
      bestIsl = isl;
      if (d <= -4000) break;
    } else if (d >= 999999 && bestD >= 999999) {
      const bb = isl.bbox;
      const dx = x < bb.minX ? bb.minX - x : x > bb.maxX ? x - bb.maxX : 0;
      const dy = y < bb.minY ? bb.minY - y : y > bb.maxY ? y - bb.maxY : 0;
      const bd = Math.hypot(dx, dy);
      if (bd < minBboxD) {
        minBboxD = bd;
        bestIsl = isl;
      }
    }
  }

  return {
    distPx: bestD < 999999 ? bestD : Math.max(4400, minBboxD),
    island: bestIsl
  };
}

export function classifyArchipelagoPoint(
  x: number,
  y: number,
  worldSize: number
): ArchipelagoPointInfo {
  if (worldSize < 50000) {
    return {
      zone: 'main_grass',
      island: null,
      radialRatio: 0,
      signedDistPx: -6000,
      speedMult: 1,
      blocksFoot: false,
      isSeawater: false,
      isSandy: false,
      isSnowy: false
    };
  }

  let bestIsl: IslandSpec | null = null;
  let bestDist = 999999;

  for (let i = 0; i < ARCHIPELAGO_ISLANDS.length; i++) {
    const isl = ARCHIPELAGO_ISLANDS[i];
    const d = getIslandSignedDistance(isl, x, y);
    if (d < bestDist) {
      bestDist = d;
      bestIsl = isl;
      if (d <= -1400) break;
    }
  }

  if (!bestIsl || bestDist > MID_SEA_PX) {
    const ratio = bestIsl && bestDist < 999999 ? signedDistToRatio(bestIsl, bestDist) : 999;
    return {
      zone: 'deep_sea',
      island: bestIsl,
      radialRatio: ratio,
      signedDistPx: bestDist,
      speedMult: 0.55,
      blocksFoot: true,
      isSeawater: true,
      isSandy: false,
      isSnowy: false
    };
  }

  const bestRatio = signedDistToRatio(bestIsl, bestDist);

  if (bestDist > SHALLOW_SEA_PX) {
    return {
      zone: 'mid_sea',
      island: bestIsl,
      radialRatio: bestRatio,
      signedDistPx: bestDist,
      speedMult: 0.6,
      blocksFoot: true,
      isSeawater: true,
      isSandy: false,
      isSnowy: false
    };
  }

  if (bestDist > 0) {
    return {
      zone: 'shallow_sea',
      island: bestIsl,
      radialRatio: bestRatio,
      signedDistPx: bestDist,
      speedMult: 0.68,
      blocksFoot: false,
      isSeawater: true,
      isSandy: false,
      isSnowy: false
    };
  }

  const isSnowBiome = bestIsl.biome === 'snow';
  const localBeachPx = isSnowBiome
    ? BEACH_BAND_PX
    : BEACH_BAND_PX + getCoastalBeachWidthOffsetPx(bestIsl.id, x, y);
  if (bestDist > -localBeachPx) {
    return {
      zone: isSnowBiome ? 'snow_sand' : 'beach_sand',
      island: bestIsl,
      radialRatio: bestRatio,
      signedDistPx: bestDist,
      speedMult: 1.0,
      blocksFoot: false,
      isSeawater: false,
      isSandy: true,
      isSnowy: isSnowBiome
    };
  }

  if (isSnowBiome) {
    const isSnowRim = bestDist >= -BEACH_BAND_PX - 1250;
    return {
      zone: isSnowRim ? 'snow_coastal' : 'snow_turf',
      island: bestIsl,
      radialRatio: bestRatio,
      signedDistPx: bestDist,
      speedMult: 1.0,
      blocksFoot: false,
      isSeawater: false,
      isSandy: false,
      isSnowy: true
    };
  }

  if (bestIsl.isMain) {
    const isCoastalRim = bestDist >= -BEACH_BAND_PX - 1400;
    return {
      zone: isCoastalRim ? 'main_coastal_grass' : 'main_grass',
      island: bestIsl,
      radialRatio: bestRatio,
      signedDistPx: bestDist,
      speedMult: 1.0,
      blocksFoot: false,
      isSeawater: false,
      isSandy: false,
      isSnowy: false
    };
  }

  return {
    zone: 'island_lush',
    island: bestIsl,
    radialRatio: bestRatio,
    signedDistPx: bestDist,
    speedMult: 1.0,
    blocksFoot: false,
    isSeawater: false,
    isSandy: false,
    isSnowy: false
  };
}

export function getArchipelagoRadialRatioFast(
  x: number,
  y: number,
  worldSize: number
): number {
  if (worldSize < 50000) return 0;
  let bestDist = 999999;
  let bestIsl: IslandSpec | null = null;
  for (let i = 0; i < ARCHIPELAGO_ISLANDS.length; i++) {
    const isl = ARCHIPELAGO_ISLANDS[i];
    const d = getIslandSignedDistance(isl, x, y);
    if (d < bestDist) {
      bestDist = d;
      bestIsl = isl;
      if (d <= -1400) return signedDistToRatio(isl, d);
    }
  }
  return bestIsl && bestDist < 999999 ? signedDistToRatio(bestIsl, bestDist) : 999;
}

export function getArchipelagoSpeedMultFast(
  x: number,
  y: number,
  worldSize: number
): number {
  if (worldSize < 50000) return 1.0;
  const r = getArchipelagoRadialRatioFast(x, y, worldSize);
  if (r <= 1.0) return 1.0;
  if (r <= SHALLOW_SEA_MAX_RATIO) return 0.68;
  if (r <= MID_SEA_MAX_RATIO) return 0.6;
  return 0.55;
}

export function isStrictLandGrassPoint(
  x: number,
  y: number,
  worldSize: number,
  marginRatio: number = 0.02
): boolean {
  if (worldSize < 50000) return true;
  const marginPx = BEACH_BAND_PX + Math.max(0, marginRatio) * 10000;
  for (let i = 0; i < ARCHIPELAGO_ISLANDS.length; i++) {
    const d = getIslandSignedDistance(ARCHIPELAGO_ISLANDS[i], x, y);
    if (d <= -marginPx) return true;
  }
  return false;
}

export function clampFootPositionToIslandShalllows(
  x: number,
  y: number,
  worldSize: number,
  maxAllowedRatio: number = SHALLOW_SEA_MAX_RATIO - 0.003
): { x: number; y: number } {
  if (worldSize < 50000) return { x, y };

  const maxAllowedDist = SHALLOW_SEA_PX * Math.max(0.5, (maxAllowedRatio - 1.0) / (SHALLOW_SEA_MAX_RATIO - 1.0));
  let bestIsl: IslandSpec = ARCHIPELAGO_ISLANDS[0];
  let bestDist = 999999;
  let bestBboxDist = 999999;

  for (let i = 0; i < ARCHIPELAGO_ISLANDS.length; i++) {
    const isl = ARCHIPELAGO_ISLANDS[i];
    const d = getIslandSignedDistance(isl, x, y);
    if (d < bestDist) {
      bestDist = d;
      bestIsl = isl;
      if (d <= maxAllowedDist) return { x, y };
    } else if (d >= 999999 && bestDist >= 999999) {
      const bb = isl.bbox;
      const dx = x < bb.minX ? bb.minX - x : x > bb.maxX ? x - bb.maxX : 0;
      const dy = y < bb.minY ? bb.minY - y : y > bb.maxY ? y - bb.maxY : 0;
      const bd = Math.hypot(dx, dy);
      if (bd < bestBboxDist) {
        bestBboxDist = bd;
        bestIsl = isl;
      }
    }
  }

  if (bestDist <= maxAllowedDist) return { x, y };

  const shore = getIslandClosestCoast(bestIsl, x, y);
  return {
    x: shore.shoreX + shore.nx * maxAllowedDist,
    y: shore.shoreY + shore.ny * maxAllowedDist
  };
}

export interface WalkablePierZone {
  id: number;
  x: number;
  y: number;
  halfW: number;
  halfH: number;
}

export function getDockHutWingBoxes(
  structureId: number,
  x: number,
  y: number,
  rotationQuarter: number = 0
): Array<{ kind: 'structure'; id: number; x: number; y: number; halfW: number; halfH: number }> {
  const rot = ((Math.round(rotationQuarter) % 4) + 4) % 4;
  const localWings = [
    { lx: -68, ly: -136, hw: 80, hh: 6 },
    { lx: -68, ly: 108, hw: 80, hh: 6 },
    { lx: -142, ly: -89, hw: 6, hh: 53 },
    { lx: -142, ly: 75, hw: 6, hh: 39 },
    { lx: 6, ly: -89, hw: 6, hh: 53 },
    { lx: 6, ly: 75, hw: 6, hh: 39 }
  ];
  return localWings.map((w) => {
    let rx = w.lx;
    let ry = w.ly;
    let halfW = w.hw;
    let halfH = w.hh;
    if (rot === 1) {
      rx = -w.ly;
      ry = w.lx;
      halfW = w.hh;
      halfH = w.hw;
    } else if (rot === 2) {
      rx = -w.lx;
      ry = -w.ly;
    } else if (rot === 3) {
      rx = w.ly;
      ry = -w.lx;
      halfW = w.hh;
      halfH = w.hw;
    }
    return { kind: 'structure' as const, id: structureId, x: x + rx, y: y + ry, halfW, halfH };
  });
}

export function getWatchtowerParapetBoxes(
  structureId: number,
  x: number,
  y: number,
  rotationQuarter: number = 0
): Array<{ kind: 'structure'; id: number; x: number; y: number; halfW: number; halfH: number }> {
  const rot = ((Math.round(rotationQuarter) % 4) + 4) % 4;
  const localWalls = [
    { lx: 0, ly: -50, hw: 52, hh: 7 },
    { lx: -50, ly: 0, hw: 7, hh: 52 },
    { lx: 50, ly: 0, hw: 7, hh: 52 }
  ];
  return localWalls.map((w) => {
    let rx = w.lx;
    let ry = w.ly;
    let halfW = w.hw;
    let halfH = w.hh;
    if (rot === 1) {
      rx = -w.ly;
      ry = w.lx;
      halfW = w.hh;
      halfH = w.hw;
    } else if (rot === 2) {
      rx = -w.lx;
      ry = -w.ly;
    } else if (rot === 3) {
      rx = w.ly;
      ry = -w.lx;
      halfW = w.hh;
      halfH = w.hw;
    }
    return { kind: 'structure' as const, id: structureId, x: x + rx, y: y + ry, halfW, halfH };
  });
}

export function getWatchtowerLadderPoints(
  x: number,
  y: number,
  rotationQuarter: number = 0
): { ladderX: number; ladderY: number; dismountX: number; dismountY: number } {
  const rot = ((Math.round(rotationQuarter) % 4) + 4) % 4;
  const rotPt = (lx: number, ly: number): [number, number] => {
    if (rot === 1) return [-ly, lx];
    if (rot === 2) return [-lx, -ly];
    if (rot === 3) return [ly, -lx];
    return [lx, ly];
  };
  const [lx, ly] = rotPt(0, 52);
  const [dx, dy] = rotPt(0, 78);
  return { ladderX: x + lx, ladderY: y + ly, dismountX: x + dx, dismountY: y + dy };
}

export function isPointInsideAnyPier(
  piers: ReadonlyMap<number, WalkablePierZone>,
  x: number,
  y: number
): boolean {
  if (piers.size === 0) return false;
  for (const p of piers.values()) {
    if (Math.abs(x - p.x) <= p.halfW && Math.abs(y - p.y) <= p.halfH) return true;
  }
  return false;
}

export function clampFootPositionWithPiers(
  x: number,
  y: number,
  worldSize: number,
  piers: ReadonlyMap<number, WalkablePierZone>
): { x: number; y: number } {
  if (worldSize < 50000) return { x, y };
  if (isPointInsideAnyPier(piers, x, y)) return { x, y };

  const info = classifyArchipelagoPoint(x, y, worldSize);
  const maxRatio = SHALLOW_SEA_MAX_RATIO - 0.003;
  if (info.radialRatio <= maxRatio) return { x, y };

  for (const p of piers.values()) {
    if (Math.abs(x - p.x) <= p.halfW + 58 && Math.abs(y - p.y) <= p.halfH + 58) {
      return {
        x: Math.max(p.x - p.halfW + 8, Math.min(p.x + p.halfW - 8, x)),
        y: Math.max(p.y - p.halfH + 8, Math.min(p.y + p.halfH - 8, y))
      };
    }
  }

  return clampFootPositionToIslandShalllows(x, y, worldSize, maxRatio);
}

const LEGACY_85600_CENTERS: ReadonlyArray<readonly [number, number]> = [
  [42800, 42800],
  [12200, 12200],
  [43800, 12600],
  [71600, 15800],
  [12800, 43800],
  [73200, 43200],
  [16800, 71200],
  [43600, 73600],
  [70800, 71200],
  [60400, 27200]
];

export function migrateLegacyArchipelagoPoint(
  savedWorldSize: number | undefined,
  currentWorldSize: number,
  x: number,
  y: number
): { x: number; y: number } {
  if (currentWorldSize < 50000) return { x, y };
  if (savedWorldSize === currentWorldSize) return { x, y };
  if (!savedWorldSize || savedWorldSize < 50000) {
    return { x: x + MAINLAND_LEGACY_OFFSET, y: y + MAINLAND_LEGACY_OFFSET };
  }
  if (savedWorldSize === 85600 && currentWorldSize === ARCHIPELAGO_WORLD_SIZE) {
    let bestIdx = -1;
    let bestScore = Infinity;
    for (let i = 0; i < LEGACY_85600_CENTERS.length && i < ARCHIPELAGO_ISLANDS.length; i++) {
      const [ox, oy] = LEGACY_85600_CENTERS[i];
      const isl = ARCHIPELAGO_ISLANDS[i];
      const d = Math.hypot((x - ox) / isl.rx, (y - oy) / isl.ry);
      if (d <= 1.48 && d < bestScore) {
        bestScore = d;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      const [ox, oy] = LEGACY_85600_CENTERS[bestIdx];
      const isl = ARCHIPELAGO_ISLANDS[bestIdx];
      return { x: x + (isl.cx - ox), y: y + (isl.cy - oy) };
    }
  }
  const shift = Math.round((currentWorldSize - savedWorldSize) / 2);
  return { x: x + shift, y: y + shift };
}
