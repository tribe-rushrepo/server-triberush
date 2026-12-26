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
 * Deterministic closed Catmull-Rom spline subdivision with gentle multi-octave coastal cove
 * & headland scalloping producing natural non-self-intersecting bays and spits.
 */
function subdivideClosedSpline(
  ctrl: ReadonlyArray<readonly [number, number]>,
  subsPerSeg: number,
  islandId: number,
  isSnow: boolean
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
  const maxAmp = isSnow ? 115 : 210;
  const out: Array<readonly [number, number]> = [];
  for (let i = 0; i < m; i++) {
    const prev = raw[(i - 1 + m) % m];
    const curr = raw[i];
    const next = raw[(i + 1) % m];
    const tx = next[0] - prev[0];
    const ty = next[1] - prev[1];
    const tLen = Math.hypot(tx, ty) || 1;
    const localEdge = Math.min(Math.hypot(curr[0] - prev[0], curr[1] - prev[1]), Math.hypot(next[0] - curr[0], next[1] - curr[1]));
    const safeAmp = Math.min(maxAmp, localEdge * 0.16);
    const wave =
      Math.sin(curr[0] * 0.00083 + curr[1] * 0.00067 + islandId * 2.17 + 1.1) * 0.64 +
      Math.cos(curr[0] * 0.00171 - curr[1] * 0.00129 - islandId * 1.43) * 0.36;
    const nx = -ty / tLen;
    const ny = tx / tLen;
    const px = Math.max(8000, Math.min(ARCHIPELAGO_WORLD_SIZE - 8000, curr[0] + nx * wave * safeAmp));
    const py = Math.max(8000, Math.min(ARCHIPELAGO_WORLD_SIZE - 8000, curr[1] + ny * wave * safeAmp));
    out.push([Math.round(px), Math.round(py)]);
  }
  return out;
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
  const subs = Math.min(9, (def.subsPerSeg ?? 6) + 2);
  const poly = subdivideClosedSpline(expandedCtrl, subs, def.id, def.biome === 'snow');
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

  // 10..19: SCULPTED SINGLE-CONTOUR OUTER OAK ARCHIPELAGO ISLANDS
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
      [198000, 152000], [208000, 144000], [216000, 156000],
      [214000, 172000], [202000, 172000], [196000, 162000]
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
      [140000, 242000], [154000, 236000], [168000, 242000],
      [164000, 252000], [146000, 250000]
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
      [170000, 258000], [182000, 254000], [188000, 264000],
      [178000, 270000], [169000, 265000]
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
      [324000, 308000], [336000, 310000], [342000, 330000],
      [334000, 350000], [320000, 346000], [318000, 324000]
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
      [488000, 164000], [498000, 168000], [500000, 188000],
      [492000, 206000], [482000, 202000], [484000, 182000]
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
      [476000, 224000], [488000, 226000], [490000, 244000],
      [482000, 254000], [474000, 244000]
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
      [388000, 276000], [404000, 276000], [426000, 288000],
      [422000, 298000], [400000, 294000], [386000, 286000]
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
      [438000, 272000], [454000, 266000], [468000, 276000],
      [464000, 294000], [444000, 294000], [436000, 284000]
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
      [474000, 286000], [490000, 282000], [504000, 292000],
      [498000, 302000], [478000, 298000]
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
      [490000, 370000], [500000, 374000], [500000, 394000],
      [488000, 404000], [482000, 394000], [486000, 380000]
    ]
  }
];

export const ARCHIPELAGO_ISLANDS: readonly IslandSpec[] = RAW_LANDMASS_DEFS.map(buildLandmassSpec);
