import { CONFIG } from '../../../config/index.js';
import type { StructureKind } from '../../../models/types.js';

export interface StructurePlacementSpec {
  tilesW: number;
  tilesH: number;
  rotatable: boolean;
  perPlayerCap: number;
  worldCap: number;
  maxHp: number;
  score: number;
  isFuelBurner?: boolean;
  isWindmill?: boolean;
}

export const MULTI_TILE_STRUCTURE_KINDS: ReadonlySet<string> = new Set<StructureKind>([
  'hut',
  'hut_box',
  'townhall',
  'bench_chair',
  'windmill',
  'composter',
  'wall_gate',
  'water_wheel',
  'well_water',
  'haybale',
  'watchtower',
  'campfire',
  'cooking_pot',
  'dock_hut'
]);

export function isMultiTileStructureKind(kind: string): kind is StructureKind {
  return MULTI_TILE_STRUCTURE_KINDS.has(kind);
}

export function getStructurePlacementSpec(kind: StructureKind): StructurePlacementSpec {
  switch (kind) {
    case 'dock_hut':
      return {
        tilesW: 5,
        tilesH: 5,
        rotatable: true,
        perPlayerCap: CONFIG.MAX_DOCK_HUTS_PER_PLAYER,
        worldCap: CONFIG.MAX_WORLD_DOCK_HUTS,
        maxHp: CONFIG.DOCK_HUT_MAX_HP,
        score: 60
      };
    case 'hut':
      return {
        tilesW: 3,
        tilesH: 3,
        rotatable: false,
        perPlayerCap: CONFIG.MAX_HUTS_PER_PLAYER,
        worldCap: CONFIG.MAX_WORLD_HUTS,
        maxHp: CONFIG.HUT_MAX_HP,
        score: 60
      };
    case 'hut_box':
      return {
        tilesW: 3,
        tilesH: 3,
        rotatable: true,
        perPlayerCap: CONFIG.MAX_HUT_BOXES_PER_PLAYER,
        worldCap: CONFIG.MAX_WORLD_HUT_BOXES,
        maxHp: CONFIG.HUT_BOX_MAX_HP,
        score: 60
      };
    case 'townhall':
      return {
        tilesW: 7,
        tilesH: 6,
        rotatable: true,
        perPlayerCap: CONFIG.MAX_TOWNHALLS_PER_PLAYER,
        worldCap: CONFIG.MAX_WORLD_TOWNHALLS,
        maxHp: CONFIG.TOWNHALL_MAX_HP,
        score: 180
      };
    case 'bench_chair':
      return {
        tilesW: 2,
        tilesH: 1,
        rotatable: true,
        perPlayerCap: CONFIG.MAX_BENCHES_PER_PLAYER,
        worldCap: CONFIG.MAX_WORLD_BENCHES,
        maxHp: CONFIG.BENCH_CHAIR_MAX_HP,
        score: 20
      };
    case 'windmill':
      return {
        tilesW: 3,
        tilesH: 3,
        rotatable: true,
        perPlayerCap: CONFIG.MAX_WINDMILLS_PER_PLAYER,
        worldCap: CONFIG.MAX_WORLD_WINDMILLS,
        maxHp: CONFIG.WINDMILL_MAX_HP,
        score: 75,
        isWindmill: true
      };
    case 'composter':
      return {
        tilesW: 1,
        tilesH: 1,
        rotatable: false,
        perPlayerCap: CONFIG.MAX_COMPOSTERS_PER_PLAYER,
        worldCap: CONFIG.MAX_WORLD_COMPOSTERS,
        maxHp: CONFIG.COMPOSTER_MAX_HP,
        score: 30
      };
    case 'wall_gate':
      return {
        tilesW: 2,
        tilesH: 2,
        rotatable: true,
        perPlayerCap: CONFIG.MAX_WALL_GATES_PER_PLAYER,
        worldCap: CONFIG.MAX_WORLD_WALL_GATES,
        maxHp: CONFIG.WALL_GATE_MAX_HP,
        score: 25
      };
    case 'water_wheel':
      return {
        tilesW: 3,
        tilesH: 3,
        rotatable: true,
        perPlayerCap: CONFIG.MAX_WATER_WHEELS_PER_PLAYER,
        worldCap: CONFIG.MAX_WORLD_WATER_WHEELS,
        maxHp: CONFIG.WATER_WHEEL_MAX_HP,
        score: 90
      };
    case 'well_water':
      return {
        tilesW: 2,
        tilesH: 2,
        rotatable: true,
        perPlayerCap: CONFIG.MAX_WELLS_PER_PLAYER,
        worldCap: CONFIG.MAX_WORLD_WELLS,
        maxHp: CONFIG.WELL_WATER_MAX_HP,
        score: 55
      };
    case 'haybale':
      return {
        tilesW: 1,
        tilesH: 1,
        rotatable: true,
        perPlayerCap: CONFIG.MAX_HAYBALES_PER_PLAYER,
        worldCap: CONFIG.MAX_WORLD_HAYBALES,
        maxHp: CONFIG.HAYBALE_MAX_HP,
        score: 12
      };
    case 'watchtower':
      return {
        tilesW: 2,
        tilesH: 2,
        rotatable: true,
        perPlayerCap: CONFIG.MAX_WATCHTOWERS_PER_PLAYER,
        worldCap: CONFIG.MAX_WORLD_WATCHTOWERS,
        maxHp: CONFIG.WATCHTOWER_MAX_HP,
        score: 45
      };
    case 'cooking_pot':
      return {
        tilesW: 2,
        tilesH: 2,
        rotatable: false,
        perPlayerCap: CONFIG.MAX_COOKING_POTS_PER_PLAYER,
        worldCap: CONFIG.MAX_WORLD_COOKING_POTS,
        maxHp: CONFIG.COOKING_POT_MAX_HP,
        score: 30,
        isFuelBurner: true
      };
    case 'campfire':
    default:
      return {
        tilesW: 2,
        tilesH: 2,
        rotatable: false,
        perPlayerCap: CONFIG.MAX_CAMPFIRES_PER_PLAYER,
        worldCap: CONFIG.MAX_WORLD_CAMPFIRES,
        maxHp: CONFIG.CAMPFIRE_MAX_HP,
        score: 30,
        isFuelBurner: true
      };
  }
}
