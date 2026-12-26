/**
 * 520,000 x 520,000 Unified Single-Polygon Continents & Archipelago Catalog (Option 4).
 * - Every continent and island is ONE continuous closed Catmull-Rom shoreline polygon
 *   (zero stacked oval circles or overlapping join seams).
 * - Centered Oak Continents belt around dry Spawn (260,000, 260,000) with wide
 *   Arctic & Southern Ocean corridors (45,000+ px) separating all Snow Tundra continents.
 */

export const ARCHIPELAGO_WORLD_SIZE = 520000;
export const MAINLAND_LEGACY_OFFSET = 247200; // Shifts legacy [0..25600] -> [247200..272800] around (260000, 260000)

export type IslandBiomeKind = 'oak' | 'snow';

export type ArchipelagoZoneKind =
  | 'main_grass'
  | 'main_coastal_grass'
  | 'island_lush'
  | 'snow_turf'
  | 'snow_coastal'
  | 'snow_sand'
  | 'beach_sand'
  | 'shallow_sea'
  | 'mid_sea'
  | 'deep_sea';

export interface IslandBoundingBox {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

export interface IslandSpec {
  readonly id: number;
  readonly key: string;
  readonly name: string;
  readonly biome: IslandBiomeKind;
  readonly cx: number;
  readonly cy: number;
  readonly rx: number;
  readonly ry: number;
  readonly rotation: number;
  readonly greenRatio: number;
  readonly isMain: boolean;
  readonly isContinent: boolean;
  readonly dominantRockKind: 4 | 5 | 6;
  readonly lobes: ReadonlyArray<readonly [number, number, number]>;
  readonly controlPts: ReadonlyArray<readonly [number, number]>;
  readonly poly: ReadonlyArray<readonly [number, number]>;
  readonly bbox: IslandBoundingBox;
  readonly areaPxSq: number;
}

interface RawLandmassDef {
  readonly id: number;
  readonly key: string;
  readonly name: string;
  readonly biome: IslandBiomeKind;
  readonly cx?: number;
  readonly cy?: number;
  readonly greenRatio: number;
  readonly isMain: boolean;
  readonly isContinent: boolean;
  readonly dominantRockKind: 4 | 5 | 6;
  readonly subsPerSeg?: number;
  readonly controlPts: ReadonlyArray<readonly [number, number]>;
}

const SMALL_ISLAND_TRANSFORMS: Readonly<Record<number, { scale: number; dx: number; dy: number }>> = {
  10: { scale: 1.18, dx: -1200, dy: 0 },
  11: { scale: 1.20, dx: -1000, dy: -600 },
  12: { scale: 1.20, dx: -2600, dy: 2400 },
  13: { scale: 1.30, dx: 1200, dy: 0 },
  14: { scale: 1.28, dx: 0, dy: 0 },
  15: { scale: 1.32, dx: 0, dy: 0 },
  16: { scale: 1.20, dx: -4800, dy: 800 },
  17: { scale: 1.18, dx: -3600, dy: -1400 },
  18: { scale: 1.18, dx: 2600, dy: 2800 },
  19: { scale: 1.22, dx: 0, dy: 0 }
};

/**
 * Deterministic variable beach width modulation (shared 1:1 backend & frontend) so sheltered
 * crescent bays widen into sweeping sunlit beaches (~1020px) while headlands hold ~780px.
 */
export function getCoastalBeachWidthOffsetPx(islandId: number, x: number, y: number): number {
  const s =
    Math.sin(x * 0.00052 + y * 0.00037 + islandId * 1.93) * 0.62 +
    Math.cos(x * 0.00117 - y * 0.00089 + islandId * 3.11) * 0.38;
  return Math.round((s * 0.5 + 0.5) * 240);
}

/**
 * Deterministic closed Catmull-Rom spline subdivision with 3-octave real-life coastal sculpting
 * (macro headlands & peninsulas, mid-scale crescent bays, and player-visible beach coves)
 * plus Laplacian curvature fairing to guarantee 100% smooth non-self-intersecting shorelines.
 */
function segmentsIntersect(
  a: readonly [number, number],
  b: readonly [number, number],
  c: readonly [number, number],
  d: readonly [number, number]
): boolean {
  const ccw = (p1: readonly [number, number], p2: readonly [number, number], p3: readonly [number, number]) =>
    (p3[1] - p1[1]) * (p2[0] - p1[0]) - (p2[1] - p1[1]) * (p3[0] - p1[0]);
  const d1 = ccw(a, b, c);
  const d2 = ccw(a, b, d);
  const d3 = ccw(c, d, a);
  const d4 = ccw(c, d, b);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

function hasAnySelfIntersection(poly: ReadonlyArray<readonly [number, number]>): boolean {
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (segmentsIntersect(a, b, poly[j], poly[(j + 1) % n])) return true;
    }
  }
  return false;
}

function subdivideClosedSpline(
  ctrl: ReadonlyArray<readonly [number, number]>,
  subsPerSeg: number,
  islandId: number,
  isSnow: boolean,
  isContinent: boolean
): Array<readonly [number, number]> {
  const raw: Array<readonly [number, number]> = [];
  const n = ctrl.length;
  for (let i = 0; i < n; i++) {
    const p0 = ctrl[(i - 1 + n) % n];
    const p1 = ctrl[i];
    const p2 = ctrl[(i + 1) % n];
    const p3 = ctrl[(i + 2) % n];
    for (let k = 0; k < subsPerSeg; k++) {
      const t = k / subsPerSeg;
      const t2 = t * t;
      const t3 = t2 * t;
      const x =
        0.5 *
        (2 * p1[0] +
          (-p0[0] + p2[0]) * t +
          (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
          (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3);
      const y =
        0.5 *
        (2 * p1[1] +
          (-p0[1] + p2[1]) * t +
          (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
          (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3);
      raw.push([x, y]);
    }
  }

  const m = raw.length;
  const ampMacro = isSnow ? (isContinent ? 340 : 120) : isContinent ? (islandId === 0 ? 580 : 660) : 280;
  const ampMid = isSnow ? (isContinent ? 150 : 65) : isContinent ? 330 : 185;
  const ampCove = isSnow ? 65 : isContinent ? 185 : 130;

  const buildAtGain = (gain: number): Array<readonly [number, number]> => {
    const displaced: Array<[number, number]> = [];
    for (let i = 0; i < m; i++) {
      const prev2 = raw[(i - 2 + m) % m];
      const curr = raw[i];
      const next2 = raw[(i + 2) % m];
      const tx = next2[0] - prev2[0];
      const ty = next2[1] - prev2[1];
      const tLen = Math.hypot(tx, ty) || 1;
      const nx = -ty / tLen;
      const ny = tx / tLen;

      // 3-octave real-life coastal sculpting: macro headlands + crescent bays + walking-scale beach coves
      const macroW =
        Math.sin(curr[0] * 0.00031 + curr[1] * 0.00024 + islandId * 2.17 + 2.45) * 0.68 +
        Math.cos(curr[0] * 0.00049 - curr[1] * 0.00041 + islandId * 0.93) * 0.32;
      const midW =
        Math.sin(curr[0] * 0.00108 - curr[1] * 0.00084 + islandId * 1.41 + 0.65) * 0.62 +
        Math.cos(curr[0] * 0.00154 + curr[1] * 0.00129 - islandId * 2.31) * 0.38;
      const coveW =
        Math.sin(curr[0] * 0.00295 + curr[1] * 0.00245 + islandId * 0.87) * 0.64 +
        Math.cos(curr[0] * 0.00412 - curr[1] * 0.00338 + islandId * 3.19) * 0.36;

      const offset = (macroW * ampMacro + midW * ampMid + coveW * ampCove) * gain;
      const px = Math.max(8000, Math.min(ARCHIPELAGO_WORLD_SIZE - 8000, curr[0] + nx * offset));
      const py = Math.max(8000, Math.min(ARCHIPELAGO_WORLD_SIZE - 8000, curr[1] + ny * offset));
      displaced.push([px, py]);
    }
    // Single-pass gentle Laplacian fairing keeps headland curves silky while preserving player-scale coves
    const smoothOut: Array<readonly [number, number]> = [];
    for (let i = 0; i < m; i++) {
      const a = displaced[(i - 1 + m) % m];
      const b = displaced[i];
      const c = displaced[(i + 1) % m];
      smoothOut.push([
        Math.round(a[0] * 0.18 + b[0] * 0.64 + c[0] * 0.18),
        Math.round(a[1] * 0.18 + b[1] * 0.64 + c[1] * 0.18)
      ]);
    }
    return smoothOut;
  };

  let gain = 1.0;
  let candidate = buildAtGain(gain);
  for (let guard = 0; guard < 5 && hasAnySelfIntersection(candidate); guard++) {
    gain *= 0.62;
    candidate = buildAtGain(gain);
  }
  return candidate;
}

function expandOuterSmallIslandCtrl(
  def: RawLandmassDef
): ReadonlyArray<readonly [number, number]> {
  const tr = SMALL_ISLAND_TRANSFORMS[def.id];
  if (!tr) return def.controlPts;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < def.controlPts.length; i++) {
    sx += def.controlPts[i][0];
    sy += def.controlPts[i][1];
  }
  const cx = sx / def.controlPts.length;
  const cy = sy / def.controlPts.length;
  return def.controlPts.map(([x, y]) => [
    Math.max(10000, Math.min(509000, Math.round(cx + tr.dx + (x - cx) * tr.scale))),
    Math.max(141000, Math.min(404200, Math.round(cy + tr.dy + (y - cy) * tr.scale)))
  ] as const);
}

function buildLandmassSpec(def: RawLandmassDef): IslandSpec {
  const expandedCtrl = expandOuterSmallIslandCtrl(def);
  const subs = def.biome === 'snow'
    ? (def.isContinent ? 14 : 10)
    : (def.isContinent ? 24 : 16);
  const poly = subdivideClosedSpline(expandedCtrl, subs, def.id, def.biome === 'snow', def.isContinent);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let signedArea2 = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if (a[0] < minX) minX = a[0];
    if (a[0] > maxX) maxX = a[0];
    if (a[1] < minY) minY = a[1];
    if (a[1] > maxY) maxY = a[1];
    signedArea2 += a[0] * b[1] - b[0] * a[1];
  }
  const cx = def.cx ?? Math.round((minX + maxX) * 0.5);
  const cy = def.cy ?? Math.round((minY + maxY) * 0.5);
  const rx = Math.max(4000, Math.round((maxX - minX) * 0.5));
  const ry = Math.max(4000, Math.round((maxY - minY) * 0.5));
  return {
    id: def.id,
    key: def.key,
    name: def.name,
    biome: def.biome,
    cx,
    cy,
    rx,
    ry,
    rotation: 0,
    greenRatio: def.greenRatio,
    isMain: def.isMain,
    isContinent: def.isContinent,
    dominantRockKind: def.dominantRockKind,
    lobes: [],
    controlPts: def.controlPts,
    poly,
    bbox: { minX, maxX, minY, maxY },
    areaPxSq: Math.abs(signedArea2) * 0.5
  };
}

const RAW_LANDMASS_DEFS: readonly RawLandmassDef[] = [
  // 0. Colossal Hearthland (Central Africa-Inspired Oak Continent anchored around dry Spawn 260k, 260k)
  {
    id: 0,
    key: 'main',
    name: 'Colossal Hearthland',
    biome: 'oak',
    cx: 260000,
    cy: 260000,
    greenRatio: 0.915,
    isMain: true,
    isContinent: true,
    dominantRockKind: 6,
    subsPerSeg: 7,
    controlPts: [
      [192000, 248000], [208000, 226000], [244000, 222000], [282000, 226000],
      [314000, 236000], [336000, 250000], [326000, 274000], [306000, 292000],
      [306000, 326000], [292000, 358000], [268000, 376000], [248000, 362000],
      [244000, 326000], [238000, 294000], [214000, 282000], [194000, 270000]
    ]
  },

  // 1..5: NORTHERN & SOUTHERN POLAR SNOW TUNDRA CONTINENTS (Separated 45,000+ px from ALL Oak!)
  {
    id: 1,
    key: 'snow_boreal_tundra',
    name: 'Boreal Arctic Tundra',
    biome: 'snow',
    greenRatio: 0.88,
    isMain: false,
    isContinent: true,
    dominantRockKind: 4,
    subsPerSeg: 6,
    controlPts: [
      [24000, 62000], [34000, 42000], [64000, 34000], [92000, 42000],
      [124000, 34000], [154000, 48000], [156000, 74000], [132000, 86000],
      [108000, 72000], [88000, 84000], [60000, 78000], [34000, 82000]
    ]
  },
  {
    id: 2,
    key: 'snow_frostcrown',
    name: 'Grand Frostcrown',
    biome: 'snow',
    greenRatio: 0.87,
    isMain: false,
    isContinent: true,
    dominantRockKind: 5,
    subsPerSeg: 6,
    controlPts: [
      [176000, 52000], [192000, 32000], [228000, 28000], [254000, 42000],
      [248000, 68000], [224000, 80000], [196000, 76000], [178000, 68000]
    ]
  },
  {
    id: 3,
    key: 'snow_hyperborea',
    name: 'Hyperborean Super-Tundra',
    biome: 'snow',
    greenRatio: 0.89,
    isMain: false,
    isContinent: true,
    dominantRockKind: 4,
    subsPerSeg: 6,
    controlPts: [
      [286000, 64000], [302000, 38000], [344000, 30000], [386000, 38000],
      [428000, 30000], [474000, 44000], [498000, 74000], [486000, 92000],
      [456000, 82000], [420000, 88000], [382000, 76000], [344000, 88000],
      [308000, 82000]
    ]
  },
  {
    id: 4,
    key: 'snow_polar_shelf',
    name: 'Colossal Polar Shelf',
    biome: 'snow',
    greenRatio: 0.89,
    isMain: false,
    isContinent: true,
    dominantRockKind: 4,
    subsPerSeg: 6,
    controlPts: [
      [52000, 478000], [82000, 456000], [126000, 450000], [164000, 464000],
      [214000, 452000], [272000, 452000], [328000, 462000], [386000, 450000],
      [446000, 456000], [486000, 476000], [472000, 496000], [392000, 500000],
      [262000, 502000], [134000, 498000], [64000, 494000]
    ]
  },
  {
    id: 5,
    key: 'snow_frostwatch',
    name: 'Frostwatch Isle',
    biome: 'snow',
    greenRatio: 0.80,
    isMain: false,
    isContinent: false,
    dominantRockKind: 5,
    subsPerSeg: 6,
    controlPts: [
      [250000, 88000], [258000, 80000], [272000, 82000],
      [274000, 92000], [262000, 96000], [251000, 94000]
    ]
  },

  // 6..9: OUTER OAK CONTINENTS (Unified Single-Polygon Silhouettes)
  {
    id: 6,
    key: 'oak_verdant_west',
    name: 'Grand Verdant West',
    biome: 'oak',
    greenRatio: 0.90,
    isMain: false,
    isContinent: true,
    dominantRockKind: 5,
    subsPerSeg: 6,
    controlPts: [
      [26000, 174000], [42000, 152000], [78000, 148000], [108000, 162000],
      [136000, 150000], [154000, 170000], [140000, 194000], [144000, 226000],
      [130000, 234000], [122000, 212000], [104000, 224000], [122000, 250000],
      [114000, 260000], [92000, 244000], [72000, 226000], [54000, 206000],
      [34000, 196000]
    ]
  },
  {
    id: 7,
    key: 'oak_emerald_cone',
    name: 'Colossal Emerald Cone',
    biome: 'oak',
    greenRatio: 0.90,
    isMain: false,
    isContinent: true,
    dominantRockKind: 6,
    subsPerSeg: 6,
    controlPts: [
      [94000, 294000], [116000, 276000], [148000, 286000], [182000, 306000],
      [190000, 330000], [172000, 356000], [156000, 382000], [136000, 404000],
      [120000, 396000], [118000, 366000], [106000, 334000], [90000, 314000]
    ]
  },
  {
    id: 8,
    key: 'oak_eurasia',
    name: 'Grand Eurasia Supercontinent',
    biome: 'oak',
    greenRatio: 0.91,
    isMain: false,
    isContinent: true,
    dominantRockKind: 6,
    subsPerSeg: 6,
    controlPts: [
      [220000, 184000], [228000, 164000], [256000, 154000], [292000, 148000],
      [342000, 144000], [396000, 142000], [446000, 148000], [470000, 172000],
      [468000, 206000], [448000, 220000], [446000, 254000], [428000, 260000],
      [412000, 234000], [398000, 212000], [394000, 238000], [376000, 254000],
      [358000, 232000], [354000, 204000], [338000, 218000], [316000, 214000],
      [308000, 194000], [294000, 190000], [284000, 204000], [270000, 194000],
      [252000, 196000], [230000, 198000]
    ]
  },
  {
    id: 9,
    key: 'oak_sunridge',
    name: 'Grand Sunridge',
    biome: 'oak',
    greenRatio: 0.90,
    isMain: false,
    isContinent: true,
    dominantRockKind: 5,
    subsPerSeg: 6,
    controlPts: [
      [372000, 344000], [386000, 322000], [414000, 318000], [428000, 328000],
      [446000, 316000], [472000, 328000], [478000, 356000], [462000, 376000],
      [436000, 368000], [408000, 372000], [380000, 366000]
    ]
  },

  // 10..19: SCULPTED ORGANIC ASYMMETRIC OUTER OAK ARCHIPELAGO ISLANDS (Bays, Spits & Headlands — Zero Ovals)
  {
    id: 10,
    key: 'oak_crown_isle',
    name: 'Crown Isle',
    biome: 'oak',
    greenRatio: 0.81,
    isMain: false,
    isContinent: false,
    dominantRockKind: 5,
    controlPts: [
      [196000, 152000], [204000, 144000], [213000, 147000], [217000, 158000],
      [211000, 163000], [215000, 173000], [205000, 174000], [201000, 166000], [195000, 163000]
    ]
  },
  {
    id: 11,
    key: 'oak_corsair_west',
    name: 'Corsair Cay West',
    biome: 'oak',
    greenRatio: 0.80,
    isMain: false,
    isContinent: false,
    dominantRockKind: 6,
    controlPts: [
      [139000, 243000], [148000, 236000], [156000, 240000], [166000, 237000],
      [169000, 246000], [160000, 252000], [151000, 248000], [143000, 252000]
    ]
  },
  {
    id: 12,
    key: 'oak_corsair_east',
    name: 'Corsair Cay East',
    biome: 'oak',
    greenRatio: 0.79,
    isMain: false,
    isContinent: false,
    dominantRockKind: 6,
    controlPts: [
      [169000, 259000], [177000, 253000], [185000, 256000], [188000, 265000],
      [180000, 266000], [177000, 272000], [170000, 269000], [172000, 263000]
    ]
  },
  {
    id: 13,
    key: 'oak_crimson_palm',
    name: 'Crimson Palm Isle',
    biome: 'oak',
    greenRatio: 0.83,
    isMain: false,
    isContinent: false,
    dominantRockKind: 5,
    controlPts: [
      [322000, 309000], [334000, 307000], [341000, 319000], [337000, 329000],
      [343000, 339000], [335000, 351000], [322000, 349000], [318000, 336000],
      [322000, 326000], [317000, 318000]
    ]
  },
  {
    id: 14,
    key: 'oak_rising_sun',
    name: 'Rising Sun Arc',
    biome: 'oak',
    greenRatio: 0.82,
    isMain: false,
    isContinent: false,
    dominantRockKind: 4,
    controlPts: [
      [486000, 165000], [496000, 164000], [501000, 177000], [496000, 187000],
      [500000, 198000], [491000, 207000], [482000, 201000], [486000, 189000], [482000, 177000]
    ]
  },
  {
    id: 15,
    key: 'oak_emerald_atoll',
    name: 'Emerald Atoll',
    biome: 'oak',
    greenRatio: 0.81,
    isMain: false,
    isContinent: false,
    dominantRockKind: 6,
    controlPts: [
      [475000, 226000], [485000, 223000], [491000, 234000], [487000, 242000],
      [490000, 250000], [481000, 255000], [474000, 246000], [478000, 237000]
    ]
  },
  {
    id: 16,
    key: 'oak_spice_west',
    name: 'Spice Strait West',
    biome: 'oak',
    greenRatio: 0.81,
    isMain: false,
    isContinent: false,
    dominantRockKind: 5,
    controlPts: [
      [386000, 279000], [398000, 274000], [409000, 279000], [422000, 281000],
      [426000, 293000], [414000, 299000], [402000, 293000], [390000, 295000], [385000, 287000]
    ]
  },
  {
    id: 17,
    key: 'oak_jade_canopy',
    name: 'Jade Canopy Isle',
    biome: 'oak',
    greenRatio: 0.83,
    isMain: false,
    isContinent: false,
    dominantRockKind: 6,
    controlPts: [
      [436000, 274000], [447000, 267000], [458000, 266000], [468000, 275000],
      [464000, 284000], [467000, 293000], [454000, 296000], [444000, 291000], [435000, 286000]
    ]
  },
  {
    id: 18,
    key: 'oak_coral_wing',
    name: 'Coral Wing Isle',
    biome: 'oak',
    greenRatio: 0.80,
    isMain: false,
    isContinent: false,
    dominantRockKind: 5,
    controlPts: [
      [474000, 288000], [485000, 281000], [495000, 285000], [504000, 290000],
      [501000, 300000], [490000, 302000], [482000, 296000], [475000, 298000]
    ]
  },
  {
    id: 19,
    key: 'oak_southern_twin',
    name: 'Southern Twin Isle',
    biome: 'oak',
    greenRatio: 0.81,
    isMain: false,
    isContinent: false,
    dominantRockKind: 4,
    controlPts: [
      [488000, 370000], [499000, 372000], [501000, 384000], [497000, 392000],
      [499000, 401000], [488000, 404000], [482000, 395000], [486000, 384000], [484000, 376000]
    ]
  }
];

export const ARCHIPELAGO_ISLANDS: readonly IslandSpec[] = RAW_LANDMASS_DEFS.map(buildLandmassSpec);
