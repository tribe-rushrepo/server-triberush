import { CONFIG } from '../../../config/index.js';
import type { StructureKind, WorldPlacedStructure } from '../../../models/types.js';
import type { WorldRoomContext } from '../roomContext.js';
import { releaseSeatedPlayersOnBench } from './BenchAndFloorHandler.js';

interface StructureLimitSpec {
  perPlayer: number;
  world: number;
  label: string;
}

const STRUCTURE_LIMITS: Partial<Record<StructureKind, StructureLimitSpec>> = {
  hut: { perPlayer: CONFIG.MAX_HUTS_PER_PLAYER, world: CONFIG.MAX_WORLD_HUTS, label: 'Circular Huts' },
  hut_box: { perPlayer: CONFIG.MAX_HUT_BOXES_PER_PLAYER, world: CONFIG.MAX_WORLD_HUT_BOXES, label: 'Timber Box Huts' },
  townhall: { perPlayer: CONFIG.MAX_TOWNHALLS_PER_PLAYER, world: CONFIG.MAX_WORLD_TOWNHALLS, label: 'Townhalls' },
  bench_chair: { perPlayer: CONFIG.MAX_BENCHES_PER_PLAYER, world: CONFIG.MAX_WORLD_BENCHES, label: 'Bench Chairs' },
  windmill: { perPlayer: CONFIG.MAX_WINDMILLS_PER_PLAYER, world: CONFIG.MAX_WORLD_WINDMILLS, label: 'Windmills' },
  composter: { perPlayer: Math.max(CONFIG.MAX_COMPOSTERS_PER_PLAYER, 16), world: CONFIG.MAX_WORLD_COMPOSTERS, label: 'Composters' },
  water_wheel: { perPlayer: CONFIG.MAX_WATER_WHEELS_PER_PLAYER, world: CONFIG.MAX_WORLD_WATER_WHEELS, label: 'Water Wheels' },
  well_water: { perPlayer: CONFIG.MAX_WELLS_PER_PLAYER, world: CONFIG.MAX_WORLD_WELLS, label: 'Water Wells' },
  haybale: { perPlayer: CONFIG.MAX_HAYBALES_PER_PLAYER, world: CONFIG.MAX_WORLD_HAYBALES, label: 'Haybales' },
  dock_hut: { perPlayer: CONFIG.MAX_DOCK_HUTS_PER_PLAYER, world: CONFIG.MAX_WORLD_DOCK_HUTS, label: 'Coastal Docks' },
  watchtower: { perPlayer: CONFIG.MAX_WATCHTOWERS_PER_PLAYER, world: CONFIG.MAX_WORLD_WATCHTOWERS, label: 'Watchtowers' },
  campfire: { perPlayer: CONFIG.MAX_CAMPFIRES_PER_PLAYER, world: CONFIG.MAX_WORLD_CAMPFIRES, label: 'Campfires' },
  cooking_pot: { perPlayer: CONFIG.MAX_COOKING_POTS_PER_PLAYER, world: CONFIG.MAX_WORLD_COOKING_POTS, label: 'Cooking Pots' },
  furnace: { perPlayer: CONFIG.MAX_FURNACES_PER_PLAYER, world: CONFIG.MAX_WORLD_FURNACES, label: 'Stone Furnaces' },
  wall_gate: { perPlayer: CONFIG.MAX_WALL_GATES_PER_PLAYER, world: CONFIG.MAX_WORLD_WALL_GATES, label: 'Wall Gates' }
};

export function checkChestBuildLimits(ctx: WorldRoomContext, playerId: string): string | null {
  if (ctx.placedChests.size >= CONFIG.MAX_WORLD_CHESTS) {
    return 'World chest limit reached.';
  }
  let owned = 0;
  for (const c of ctx.placedChests.values()) {
    if (c.ownerId === playerId) owned += 1;
  }
  if (owned >= CONFIG.MAX_CHESTS_PER_PLAYER) {
    return `Maximum ${CONFIG.MAX_CHESTS_PER_PLAYER} placed chests or barrels per survivor.`;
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

export function checkWallBuildLimits(ctx: WorldRoomContext, playerId: string): string | null {
  if (ctx.placedWalls.size >= CONFIG.MAX_WORLD_WALLS) {
    return 'World wall limit reached.';
  }
  let owned = 0;
  for (const w of ctx.placedWalls.values()) {
    if (w.ownerId === playerId) owned += 1;
  }
  if (owned >= CONFIG.MAX_WALLS_PER_PLAYER) {
    return `Maximum ${CONFIG.MAX_WALLS_PER_PLAYER} walls per survivor.`;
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
  if (s.kind === 'hut') {
    ctx.world.removeHutColliders(s.id, s.x, s.y);
  } else if (s.kind === 'hut_box') {
    ctx.world.removeBoxHutColliders(s.id, s.x, s.y);
  } else if (s.kind === 'townhall') {
    ctx.world.removeBoxCollider('structure', s.id, s.x, s.y, 232, 232);
  } else if (s.kind === 'bench_chair') {
    ctx.world.removeBoxCollider('structure', s.id, s.x, s.y, 68, 68);
    if (opts?.releaseBench !== false) {
      releaseSeatedPlayersOnBench(ctx, s.id);
    }
  } else if (s.kind === 'windmill' || s.kind === 'water_wheel') {
    ctx.world.removeSolidCollider('structure', s.id, s.x, s.y, 74);
  } else if (s.kind === 'well_water') {
    ctx.world.removeSolidCollider('structure', s.id, s.x, s.y, 44);
  } else if (s.kind === 'composter' || s.kind === 'haybale' || s.kind === 'furnace') {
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
