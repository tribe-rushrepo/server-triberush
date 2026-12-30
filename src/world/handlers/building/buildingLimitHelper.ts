import { CONFIG } from '../../../config/index.js';
import type { StructureKind, WorldPlacedStructure } from '../../../models/types.js';
import type { WorldRoomContext } from '../roomContext.js';
import { releaseSeatedPlayersOnBench } from './BenchAndFloorHandler.js';
import { unregisterSurvivalTentCollidersCore } from './SurvivalTentHandler.js';

interface StructureLimitSpec {
  perPlayer: number;
  world: number;
  label: string;
}

const STRUCTURE_LIMITS: Partial<Record<StructureKind, StructureLimitSpec>> = {
  townhall_pillar: { perPlayer: CONFIG.MAX_TOWNHALL_PILLARS_PER_TRIBE, world: CONFIG.MAX_WORLD_TOWNHALL_PILLARS, label: 'Townhall Pillars' },
  bench_chair: { perPlayer: CONFIG.MAX_BENCHES_PER_PLAYER, world: CONFIG.MAX_WORLD_BENCHES, label: 'Bench Chairs' },
  survival_tent: { perPlayer: CONFIG.MAX_SURVIVAL_TENTS_PER_PLAYER, world: CONFIG.MAX_WORLD_SURVIVAL_TENTS, label: 'Survival Tents' },
  windmill: { perPlayer: CONFIG.MAX_WINDMILLS_PER_PLAYER, world: CONFIG.MAX_WORLD_WINDMILLS, label: 'Windmills' },
  composter: { perPlayer: CONFIG.MAX_COMPOSTERS_PER_PLAYER, world: CONFIG.MAX_WORLD_COMPOSTERS, label: 'Composters' },
  water_wheel: { perPlayer: CONFIG.MAX_WATER_WHEELS_PER_PLAYER, world: CONFIG.MAX_WORLD_WATER_WHEELS, label: 'Water Wheels' },
  well_water: { perPlayer: CONFIG.MAX_WELLS_PER_PLAYER, world: CONFIG.MAX_WORLD_WELLS, label: 'Water Wells' },
  haybale: { perPlayer: CONFIG.MAX_HAYBALES_PER_PLAYER, world: CONFIG.MAX_WORLD_HAYBALES, label: 'Haybales' },
  dock_hut: { perPlayer: CONFIG.MAX_DOCK_HUTS_PER_PLAYER, world: CONFIG.MAX_WORLD_DOCK_HUTS, label: 'Coastal Docks' },
  watchtower: { perPlayer: CONFIG.MAX_WATCHTOWERS_PER_PLAYER, world: CONFIG.MAX_WORLD_WATCHTOWERS, label: 'Watchtowers' },
  campfire: { perPlayer: CONFIG.MAX_CAMPFIRES_PER_PLAYER, world: CONFIG.MAX_WORLD_CAMPFIRES, label: 'Campfires' },
  cooking_pot: { perPlayer: CONFIG.MAX_COOKING_POTS_PER_PLAYER, world: CONFIG.MAX_WORLD_COOKING_POTS, label: 'Cooking Pots' },
  furnace: { perPlayer: CONFIG.MAX_FURNACES_PER_PLAYER, world: CONFIG.MAX_WORLD_FURNACES, label: 'Stone Furnaces' },
  wall_gate: { perPlayer: CONFIG.MAX_WALL_GATES_PER_PLAYER, world: CONFIG.MAX_WORLD_WALL_GATES, label: 'Fence Gates' }
};

export function checkChestBuildLimits(
  ctx: WorldRoomContext,
  playerId: string,
  variant: 'chest' | 'barrel' = 'chest'
): string | null {
  if (ctx.placedChests.size >= CONFIG.MAX_WORLD_CHESTS) {
    return 'World container limit reached.';
  }
  const isBarrel = variant === 'barrel';
  let owned = 0;
  for (const c of ctx.placedChests.values()) {
    if (c.ownerId !== playerId) continue;
    if (isBarrel ? c.variant === 'barrel' : c.variant !== 'barrel') owned += 1;
  }
  const cap = isBarrel ? CONFIG.MAX_BARRELS_PER_PLAYER : CONFIG.MAX_CHESTS_PER_PLAYER;
  if (owned >= cap) {
    return isBarrel
      ? `Maximum ${cap} Storage Barrels per survivor.`
      : `Maximum ${cap} Wooden Chests per survivor.`;
  }
  return null;
}

export function checkTorchBuildLimits(ctx: WorldRoomContext, playerId: string): string | null {
  if (ctx.placedTorches.size >= CONFIG.MAX_WORLD_TORCHES) {
    return 'World torch limit reached.';
  }
  let owned = 0;
  for (const t of ctx.placedTorches.values()) {
    if (t.ownerId === playerId) owned += 1;
  }
  if (owned >= CONFIG.MAX_TORCHES_PER_PLAYER) {
    return `Maximum ${CONFIG.MAX_TORCHES_PER_PLAYER} Long Torches per survivor.`;
  }
  return null;
}

export function checkWallBuildLimits(
  ctx: WorldRoomContext,
  playerId: string,
  wallTier?: 'wood' | 'stone' | 'build' | 'build_door'
): string | null {
  if (wallTier === 'build') {
    let owned = 0;
    let total = 0;
    for (const w of ctx.placedWalls.values()) {
      if (w.wallTier !== 'build') continue;
      total += 1;
      if (w.ownerId === playerId) owned += 1;
    }
    if (total >= CONFIG.MAX_WORLD_BUILD_WALLS) return 'World Build Wall limit reached.';
    if (owned >= CONFIG.MAX_BUILD_WALLS_PER_PLAYER) {
      return `Maximum ${CONFIG.MAX_BUILD_WALLS_PER_PLAYER} Build Walls per survivor.`;
    }
    return null;
  }
  if (wallTier === 'build_door') {
    let owned = 0;
    let total = 0;
    for (const w of ctx.placedWalls.values()) {
      if (w.wallTier !== 'build_door') continue;
      total += 1;
      if (w.ownerId === playerId) owned += 1;
    }
    if (total >= CONFIG.MAX_WORLD_WALL_DOORS) return 'World Wall Door limit reached.';
    if (owned >= CONFIG.MAX_WALL_DOORS_PER_PLAYER) {
      return `Maximum ${CONFIG.MAX_WALL_DOORS_PER_PLAYER} Wall Doors per survivor.`;
    }
    return null;
  }
  let owned = 0;
  let total = 0;
  for (const w of ctx.placedWalls.values()) {
    if (w.wallTier === 'build' || w.wallTier === 'build_door') continue;
    total += 1;
    if (w.ownerId === playerId) owned += 1;
  }
  if (total >= CONFIG.MAX_WORLD_WALLS) {
    return 'World Wall Fence limit reached.';
  }
  if (owned >= CONFIG.MAX_WALLS_PER_PLAYER) {
    return `Maximum ${CONFIG.MAX_WALLS_PER_PLAYER} Wall Fences per survivor.`;
  }
  return null;
}

export function checkTownhallPillarTribeLimit(
  ctx: WorldRoomContext,
  tribeId: string | null | undefined,
  ignoreStructureId?: number
): string | null {
  if (!tribeId) {
    return 'Join or create a Tribe before placing a Townhall Pillar.';
  }
  let tribeCount = 0;
  let worldCount = 0;
  for (const s of ctx.placedStructures.values()) {
    if (s.kind !== 'townhall_pillar') continue;
    worldCount += 1;
    if (ignoreStructureId !== undefined && s.id === ignoreStructureId) continue;
    if (s.tribeId === tribeId) tribeCount += 1;
  }
  if (worldCount >= CONFIG.MAX_WORLD_TOWNHALL_PILLARS) {
    return 'World Townhall Pillar limit reached.';
  }
  if (tribeCount >= CONFIG.MAX_TOWNHALL_PILLARS_PER_TRIBE) {
    return 'Your Tribe already has a Townhall Pillar placed (Limit: 1 per Tribe). Move or store it first.';
  }
  return null;
}

export function checkStructureBuildLimits(
  ctx: WorldRoomContext,
  playerId: string,
  kind: StructureKind
): string | null {
  const spec = STRUCTURE_LIMITS[kind];
  if (!spec) return null;
  let owned = 0;
  let worldCount = 0;
  for (const s of ctx.placedStructures.values()) {
    if (s.kind !== kind) continue;
    worldCount += 1;
    if (s.ownerId === playerId) owned += 1;
  }
  if (worldCount >= spec.world) {
    return `World ${spec.label} limit reached.`;
  }
  if (owned >= spec.perPlayer) {
    return `Maximum ${spec.perPlayer} ${spec.label} per survivor.`;
  }
  return null;
}

/**
 * Authoritative shared collider removal for every multi-tile structure kind.
 * Used by remove, move, and rotate handlers so no kind ever leaks duplicate colliders.
 */
export function unregisterStructureCollidersCore(
  ctx: WorldRoomContext,
  s: WorldPlacedStructure,
  opts?: { releaseBench?: boolean }
): void {
  if (s.kind === 'townhall_pillar') {
    ctx.world.removeSolidCollider('structure', s.id, s.x, s.y, CONFIG.TOWNHALL_PILLAR_RADIUS);
  } else if (s.kind === 'bench_chair') {
    ctx.world.removeBoxCollider('structure', s.id, s.x, s.y, 68, 68);
    if (opts?.releaseBench !== false) {
      releaseSeatedPlayersOnBench(ctx, s.id);
    }
  } else if (s.kind === 'survival_tent') {
    unregisterSurvivalTentCollidersCore(ctx, s);
  } else if (s.kind === 'windmill' || s.kind === 'water_wheel') {
    ctx.world.removeSolidCollider('structure', s.id, s.x, s.y, 74);
  } else if (s.kind === 'well_water' || s.kind === 'furnace') {
    ctx.world.removeSolidCollider('structure', s.id, s.x, s.y, 44);
  } else if (s.kind === 'composter' || s.kind === 'haybale') {
    ctx.world.removeSolidCollider('structure', s.id, s.x, s.y, 26);
  } else if (s.kind === 'wall_gate') {
    ctx.world.removeBoxCollider('structure', s.id, s.x, s.y, 70, 70);
    ctx.world.removeSolidCollider('structure', s.id, s.x, s.y, 72);
  } else if (s.kind === 'dock_hut') {
    ctx.world.removeDockHutColliders(s.id, s.x, s.y);
  } else if (s.kind === 'watchtower') {
    ctx.world.removeWatchtowerColliders(s.id, s.x, s.y);
  } else if (s.kind === 'campfire' || s.kind === 'cooking_pot') {
    ctx.world.removeSolidCollider('structure', s.id, s.x, s.y, 38);
  }
}
