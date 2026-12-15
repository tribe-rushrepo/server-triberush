/**
 * Phase 28: 520,000 x 520,000 Expanded Archipelago Catalog (3.00x Total Area).
 * - 18 larger, irregular, rotated multi-lobe islands placed in asymmetric maritime chains
 *   (never arranged in a circle around center).
 * - 11 Oak Biome islands (expanded Center Mainland + 10 scattered Oak islands).
 * - 7 Snow Biome islands across the Northern, Northwestern, Northeastern, and Far-West glacier sea.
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
  readonly dominantRockKind: 4 | 5 | 6; // 4=Basalt/Coal, 5=Limestone, 6=Ochre Granite
  readonly lobes: ReadonlyArray<readonly [number, number, number]>;
}

export const ARCHIPELAGO_ISLANDS: readonly IslandSpec[] = [
  // 0. Expanded Center Oak Mainland
  {
    id: 0,
    key: 'main',
    name: 'Center Mainland Island',
    biome: 'oak',
    cx: 260000,
    cy: 260000,
    rx: 16800,
    ry: 15800,
    rotation: -0.14,
    greenRatio: 0.915,
    isMain: true,
    dominantRockKind: 6,
    lobes: [
      [2, 0.085, 0.45],
      [3, 0.082, 1.75],
      [5, 0.045, 2.8],
      [7, 0.025, 0.9]
    ]
  },

  // 1..7: SNOW BIOME GLACIAL ARCHIPELAGO (Non-Circular North / NW / NE / Far-West Clusters)
  {
    id: 1,
    key: 'snow_frostfang',
    name: 'Frostfang Glacier Mainland',
    biome: 'snow',
    cx: 218000,
    cy: 74000,
    rx: 22400,
    ry: 13800,
    rotation: -0.22,
    greenRatio: 0.76,
    isMain: false,
    dominantRockKind: 4,
    lobes: [
      [2, 0.18, 0.3],
      [3, 0.12, 2.1],
      [4, 0.07, 0.9],
      [5, 0.05, 3.4]
    ]
  },
  {
    id: 2,
    key: 'snow_boreal',
    name: 'Boreal Fjord Peninsula',
    biome: 'snow',
    cx: 90000,
    cy: 86000,
    rx: 18200,
    ry: 12600,
    rotation: 0.42,
    greenRatio: 0.75,
    isMain: false,
    dominantRockKind: 5,
    lobes: [
      [2, 0.21, 1.2],
      [3, 0.13, 0.4],
      [5, 0.06, 2.1]
    ]
  },
  {
    id: 3,
    key: 'snow_whitecrown',
    name: 'Whitecrown Ice Shelf',
    biome: 'snow',
    cx: 372000,
    cy: 68000,
    rx: 19600,
    ry: 12200,
    rotation: 0.18,
    greenRatio: 0.76,
    isMain: false,
    dominantRockKind: 4,
    lobes: [
      [2, 0.19, 2.6],
      [3, 0.11, 1.5],
      [4, 0.08, 0.2]
    ]
  },
  {
    id: 4,
    key: 'snow_glacier',
    name: 'Glacier Split Atoll',
    biome: 'snow',
    cx: 452000,
    cy: 148000,
    rx: 14400,
    ry: 18400,
    rotation: -0.35,
    greenRatio: 0.74,
    isMain: false,
    dominantRockKind: 4,
    lobes: [
      [2, 0.20, 0.8],
      [3, 0.14, 2.8],
      [5, 0.05, 1.1]
    ]
  },
  {
    id: 5,
    key: 'snow_rimepine',
    name: 'Rimepine Drift Island',
    biome: 'snow',
    cx: 58000,
    cy: 198000,
    rx: 14200,
    ry: 19800,
    rotation: 0.25,
    greenRatio: 0.75,
    isMain: false,
    dominantRockKind: 5,
    lobes: [
      [2, 0.18, 1.9],
      [3, 0.12, 0.7],
      [4, 0.06, 3.1]
    ]
  },
  {
    id: 6,
    key: 'snow_tundra_cay',
    name: 'Tundra Spire Cay',
    biome: 'snow',
    cx: 152000,
    cy: 160000,
    rx: 12200,
    ry: 9600,
    rotation: -0.48,
    greenRatio: 0.72,
    isMain: false,
    dominantRockKind: 5,
    lobes: [
      [2, 0.16, 0.4],
      [3, 0.12, 2.3]
    ]
  },
  {
    id: 7,
    key: 'snow_permafrost',
    name: 'Permafrost Reach',
    biome: 'snow',
    cx: 326000,
    cy: 152000,
    rx: 13400,
    ry: 10600,
    rotation: 0.32,
    greenRatio: 0.73,
    isMain: false,
    dominantRockKind: 4,
    lobes: [
      [2, 0.15, 2.1],
      [3, 0.13, 1.0],
      [5, 0.05, 0.5]
    ]
  },

  // 8..17: EXPANDED SCATTERED OAK BIOME ISLANDS (Non-Circular Chains Across East / West / South)
  {
    id: 8,
    key: 'oak_emerald_fang',
    name: 'Emerald Fang Archipelago',
    biome: 'oak',
    cx: 394000,
    cy: 238000,
    rx: 17400,
    ry: 12400,
    rotation: -0.28,
    greenRatio: 0.74,
    isMain: false,
    dominantRockKind: 6,
    lobes: [
      [2, 0.18, 0.6],
      [3, 0.13, 2.4],
      [4, 0.06, 1.3]
    ]
  },
  {
    id: 9,
    key: 'oak_amber_plains',
    name: 'Amber Horse Plains',
    biome: 'oak',
    cx: 118000,
    cy: 294000,
    rx: 16800,
    ry: 13200,
    rotation: 0.16,
    greenRatio: 0.75,
    isMain: false,
    dominantRockKind: 5,
    lobes: [
      [2, 0.16, 2.2],
      [3, 0.11, 0.9],
      [5, 0.05, 2.8]
    ]
  },
  {
    id: 10,
    key: 'oak_serpent_reach',
    name: 'Serpent Mangrove Reach',
    biome: 'oak',
    cx: 456000,
    cy: 336000,
    rx: 14200,
    ry: 19200,
    rotation: 0.34,
    greenRatio: 0.74,
    isMain: false,
    dominantRockKind: 4,
    lobes: [
      [2, 0.20, 1.5],
      [3, 0.13, 0.2],
      [4, 0.07, 2.6]
    ]
  },
  {
    id: 11,
    key: 'oak_shadowclaw',
    name: 'Shadowclaw Jungle Isle',
    biome: 'oak',
    cx: 344000,
    cy: 380000,
    rx: 18400,
    ry: 13200,
    rotation: -0.18,
    greenRatio: 0.75,
    isMain: false,
    dominantRockKind: 6,
    lobes: [
      [2, 0.18, 0.9],
      [3, 0.12, 2.9],
      [5, 0.05, 0.4]
    ]
  },
  {
    id: 12,
    key: 'oak_peacock_crescent',
    name: 'Peacock Plume Crescent',
    biome: 'oak',
    cx: 214000,
    cy: 392000,
    rx: 16400,
    ry: 11200,
    rotation: 0.44,
    greenRatio: 0.74,
    isMain: false,
    dominantRockKind: 5,
    lobes: [
      [1, 0.09, 2.1],
      [2, 0.19, 0.4],
      [3, 0.10, 1.7]
    ]
  },
  {
    id: 13,
    key: 'oak_briar_highlands',
    name: 'Briar Bear Highlands',
    biome: 'oak',
    cx: 76000,
    cy: 398000,
    rx: 17600,
    ry: 14400,
    rotation: -0.32,
    greenRatio: 0.75,
    isMain: false,
    dominantRockKind: 6,
    lobes: [
      [2, 0.16, 2.8],
      [3, 0.12, 1.2],
      [4, 0.06, 0.5]
    ]
  },
  {
    id: 14,
    key: 'oak_sunken_shoals',
    name: 'Sunken Crown Shoals',
    biome: 'oak',
    cx: 152000,
    cy: 468000,
    rx: 15600,
    ry: 10600,
    rotation: 0.14,
    greenRatio: 0.73,
    isMain: false,
    dominantRockKind: 4,
    lobes: [
      [2, 0.20, 1.1],
      [3, 0.11, 2.5]
    ]
  },
  {
    id: 15,
    key: 'oak_corsair_ridge',
    name: 'Corsair Timber Ridge',
    biome: 'oak',
    cx: 298000,
    cy: 464000,
    rx: 18800,
    ry: 11600,
    rotation: -0.12,
    greenRatio: 0.75,
    isMain: false,
    dominantRockKind: 4,
    lobes: [
      [2, 0.18, 0.2],
      [3, 0.13, 2.0],
      [5, 0.05, 1.4]
    ]
  },
  {
    id: 16,
    key: 'oak_sunspit_cay',
    name: 'Sunspit Western Cay',
    biome: 'oak',
    cx: 48000,
    cy: 304000,
    rx: 11400,
    ry: 13800,
    rotation: 0.28,
    greenRatio: 0.71,
    isMain: false,
    dominantRockKind: 6,
    lobes: [
      [2, 0.17, 1.7],
      [3, 0.11, 0.6]
    ]
  },
  {
    id: 17,
    key: 'oak_talon_isle',
    name: 'Far East Talon Isle',
    biome: 'oak',
    cx: 458000,
    cy: 454000,
    rx: 15000,
    ry: 11800,
    rotation: -0.42,
    greenRatio: 0.73,
    isMain: false,
    dominantRockKind: 5,
    lobes: [
      [2, 0.19, 2.4],
      [3, 0.14, 0.9]
    ]
  }
];
