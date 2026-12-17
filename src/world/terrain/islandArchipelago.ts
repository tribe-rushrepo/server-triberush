/**
 * Deterministic 520,000 x 520,000 Vast 3x Archipelago & Snow Biome Geography (Shared Backend + Frontend Parity).
 */
import {
  ARCHIPELAGO_ISLANDS,
  ARCHIPELAGO_WORLD_SIZE,
  MAINLAND_LEGACY_OFFSET,
  type ArchipelagoZoneKind,
  type IslandBiomeKind,
  type IslandSpec
} from './islandCatalog.js';

export {
  ARCHIPELAGO_ISLANDS,
  ARCHIPELAGO_WORLD_SIZE,
  MAINLAND_LEGACY_OFFSET,
  type ArchipelagoZoneKind,
  type IslandBiomeKind,
  type IslandSpec
};

export function getIslandModulation(isl: IslandSpec, angle: number): number {
  let mod = 1;
  for (let i = 0; i < isl.lobes.length; i++) {
    const lobe = isl.lobes[i];
    mod += lobe[1] * Math.sin(lobe[0] * angle + lobe[2]);
  }
  return mod;
}

export function getIslandPointAt(
  isl: IslandSpec,
  angle: number,
  scale = 1
): { x: number; y: number } {
  const mod = getIslandModulation(isl, angle) * scale;
  const lx = Math.cos(angle) * isl.rx * mod;
  const ly = Math.sin(angle) * isl.ry * mod;
  const rot = isl.rotation || 0;
  if (rot === 0) {
    return { x: isl.cx + lx, y: isl.cy + ly };
  }
  const cosR = Math.cos(rot);
  const sinR = Math.sin(rot);
  return {
    x: isl.cx + lx * cosR - ly * sinR,
    y: isl.cy + lx * sinR + ly * cosR
  };
}

export function getNormalizedIslandRadialRatio(
  isl: IslandSpec,
  x: number,
  y: number
): number {
  const dx = x - isl.cx;
  const dy = y - isl.cy;
  const maxR = Math.max(isl.rx, isl.ry) * 1.68;
  // Fast bounding-box reject (skips trig & harmonics for 90%+ of islands)
  if (Math.abs(dx) > maxR || Math.abs(dy) > maxR) {
    return 999;
  }
  const rot = isl.rotation || 0;
  let lx = dx;
  let ly = dy;
  if (rot !== 0) {
    const cosR = Math.cos(-rot);
    const sinR = Math.sin(-rot);
    lx = dx * cosR - dy * sinR;
    ly = dx * sinR + dy * cosR;
  }
  const nx = lx / isl.rx;
  const ny = ly / isl.ry;
  const distSq = nx * nx + ny * ny;
  if (distSq > 2.65) {
    return 999;
  }
  const angle = Math.atan2(ny, nx);
  const mod = getIslandModulation(isl, angle);
  return Math.sqrt(distSq) / Math.max(0.35, mod);
}

export interface ArchipelagoPointInfo {
  zone: ArchipelagoZoneKind;
  island: IslandSpec | null;
  radialRatio: number;
  speedMult: number;
  blocksFoot: boolean;
  isSeawater: boolean;
  isSandy: boolean;
  isSnowy: boolean;
}

export const SHALLOW_SEA_MAX_RATIO = 1.042;
export const MID_SEA_MAX_RATIO = 1.125;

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
      speedMult: 1,
      blocksFoot: false,
      isSeawater: false,
      isSandy: false,
      isSnowy: false
    };
  }

  let bestIsl: IslandSpec | null = null;
  let bestRatio = 999;

  for (let i = 0; i < ARCHIPELAGO_ISLANDS.length; i++) {
    const isl = ARCHIPELAGO_ISLANDS[i];
    const r = getNormalizedIslandRadialRatio(isl, x, y);
    if (r < bestRatio) {
      bestRatio = r;
      bestIsl = isl;
      if (r <= 0.85) break;
    }
  }

  if (!bestIsl || bestRatio > MID_SEA_MAX_RATIO) {
    return {
      zone: 'deep_sea',
      island: bestIsl,
      radialRatio: bestRatio,
      speedMult: 0.55,
      blocksFoot: true,
      isSeawater: true,
      isSandy: false,
      isSnowy: false
    };
  }

  if (bestRatio > SHALLOW_SEA_MAX_RATIO) {
    return {
      zone: 'mid_sea',
      island: bestIsl,
      radialRatio: bestRatio,
      speedMult: 0.6,
      blocksFoot: true,
      isSeawater: true,
      isSandy: false,
      isSnowy: false
    };
  }

  if (bestRatio > 1.0) {
    return {
      zone: 'shallow_sea',
      island: bestIsl,
      radialRatio: bestRatio,
      speedMult: 0.68,
      blocksFoot: false,
      isSeawater: true,
      isSandy: false,
      isSnowy: false
    };
  }

  const isSnowBiome = bestIsl.biome === 'snow';
  if (bestRatio > bestIsl.greenRatio) {
    return {
      zone: isSnowBiome ? 'snow_sand' : 'beach_sand',
      island: bestIsl,
      radialRatio: bestRatio,
      speedMult: 1.0,
      blocksFoot: false,
      isSeawater: false,
      isSandy: true,
      isSnowy: isSnowBiome
    };
  }

  if (isSnowBiome) {
    const isSnowRim = bestRatio >= bestIsl.greenRatio - 0.1;
    return {
      zone: isSnowRim ? 'snow_coastal' : 'snow_turf',
      island: bestIsl,
      radialRatio: bestRatio,
      speedMult: 1.0,
      blocksFoot: false,
      isSeawater: false,
      isSandy: false,
      isSnowy: true
    };
  }

  if (bestIsl.isMain) {
    const isCoastalRim = bestRatio >= bestIsl.greenRatio - 0.1;
    return {
      zone: isCoastalRim ? 'main_coastal_grass' : 'main_grass',
      island: bestIsl,
      radialRatio: bestRatio,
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
  let bestRatio = 999;
  for (let i = 0; i < ARCHIPELAGO_ISLANDS.length; i++) {
    const r = getNormalizedIslandRadialRatio(ARCHIPELAGO_ISLANDS[i], x, y);
    if (r < bestRatio) {
      bestRatio = r;
      if (r <= 0.85) return r;
    }
  }
  return bestRatio;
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

/**
 * Returns true strictly when (x, y) lies inside dry island turf (green grass OR snow turf),
 * never on sandy beaches and never in shallow/deep seawater. Zero object allocation.
 */
export function isStrictLandGrassPoint(
  x: number,
  y: number,
  worldSize: number,
  marginRatio: number = 0.02
): boolean {
  if (worldSize < 50000) return true;
  let bestIsl: IslandSpec | null = null;
  let bestRatio = 999;
  for (let i = 0; i < ARCHIPELAGO_ISLANDS.length; i++) {
    const isl = ARCHIPELAGO_ISLANDS[i];
    const r = getNormalizedIslandRadialRatio(isl, x, y);
    if (r < bestRatio) {
      bestRatio = r;
      bestIsl = isl;
      if (r <= 0.85) break;
    }
  }
  if (!bestIsl || bestRatio > 1.0) return false;
  return bestRatio <= bestIsl.greenRatio - marginRatio;
}

export function clampFootPositionToIslandShalllows(
  x: number,
  y: number,
  worldSize: number,
  maxAllowedRatio: number = SHALLOW_SEA_MAX_RATIO - 0.003
): { x: number; y: number } {
  if (worldSize < 50000) return { x, y };

  let bestIsl: IslandSpec = ARCHIPELAGO_ISLANDS[0];
  let bestRatio = 999;
  for (let i = 0; i < ARCHIPELAGO_ISLANDS.length; i++) {
    const isl = ARCHIPELAGO_ISLANDS[i];
    const r = getNormalizedIslandRadialRatio(isl, x, y);
    if (r < bestRatio) {
      bestRatio = r;
      bestIsl = isl;
      if (r <= 0.85) break;
    } else if (r === 999 && bestRatio > maxAllowedRatio) {
      const approx = Math.hypot((x - isl.cx) / isl.rx, (y - isl.cy) / isl.ry);
      if (approx < bestRatio) {
        bestRatio = approx;
        bestIsl = isl;
      }
    }
  }

  if (bestRatio <= maxAllowedRatio) {
    return { x, y };
  }

  const dx = x - bestIsl.cx;
  const dy = y - bestIsl.cy;
  const rot = bestIsl.rotation || 0;
  const cosR = Math.cos(-rot);
  const sinR = Math.sin(-rot);
  const lx = (dx * cosR - dy * sinR) / bestIsl.rx;
  const ly = (dx * sinR + dy * cosR) / bestIsl.ry;
  const angle = Math.atan2(ly, lx);
  return getIslandPointAt(bestIsl, angle, maxAllowedRatio);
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
  // Unrotated (rot=0): Thin perimeter walls matching visual timber cabin (-148..+12 x -142..+114),
  // opening the entire 136x232 interior room with wide 72px West & East doors (-36..+36)!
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
    return {
      kind: 'structure' as const,
      id: structureId,
      x: x + rx,
      y: y + ry,
      halfW,
      halfH
    };
  });
}

export function getWatchtowerParapetBoxes(
  structureId: number,
  x: number,
  y: number,
  rotationQuarter: number = 0
): Array<{ kind: 'structure'; id: number; x: number; y: number; halfW: number; halfH: number }> {
  const rot = ((Math.round(rotationQuarter) % 4) + 4) % 4;
  // Unrotated (rot=0): North (-Y), West (-X), East (+X) parapet walls; South (+Y) ladder open for climbing!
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
    return {
      kind: 'structure' as const,
      id: structureId,
      x: x + rx,
      y: y + ry,
      halfW,
      halfH
    };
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
    if (Math.abs(x - p.x) <= p.halfW && Math.abs(y - p.y) <= p.halfH) {
      return true;
    }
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

  // If stepping off the deep-water edge of a coastal dock pier, clamp to the pier deck edge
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
      const nx = (x - ox) / isl.rx;
      const ny = (y - oy) / isl.ry;
      const d = Math.hypot(nx, ny);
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
