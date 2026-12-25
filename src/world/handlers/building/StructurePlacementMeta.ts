import { CONFIG } from '../../../config/index.js';
import type { StructureKind } from '../../../models/types.js';
import type { WorldRoomContext } from '../roomContext.js';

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
  'furnace',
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
    case 'furnace':
      return {
        tilesW: 1,
        tilesH: 1,
        rotatable: false,
        perPlayerCap: CONFIG.MAX_FURNACES_PER_PLAYER,
        worldCap: CONFIG.MAX_WORLD_FURNACES,
        maxHp: CONFIG.FURNACE_MAX_HP,
        score: 35,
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

/**
 * Destroys ONLY natural trees, rocks, and bushes whose actual collision circle overlaps
 * the placed Tribe Totem footprint, leaving non-colliding surrounding resources untouched.
 */
export function clearCollidingResourcesAtCircle(
  ctx: WorldRoomContext,
  cx: number,
  cy: number,
  clearRadius: number,
  now: number
): { treesCleared: number; rocksCleared: number; bushesCleared: number } {
  let treesCleared = 0;
  let rocksCleared = 0;
  let bushesCleared = 0;

  const trees = ctx.world.queryNearbyTrees(cx, cy);
  for (let i = 0; i < trees.length; i++) {
    const t = trees[i];
    if (t.destroyedAt !== null) continue;
    const minD = clearRadius + t.trunkRadius;
    if ((t.x - cx) * (t.x - cx) + (t.y - cy) * (t.y - cy) >= minD * minD) continue;
    t.hp = 0;
    t.destroyedAt = now;
    ctx.world.alteredTreeIds.add(t.id);
    ctx.pendingTreeRespawns.add(t);
    ctx.world.removeSolidCollider('tree', t.id, t.x, t.y, t.trunkRadius);
    ctx.emitRosterEvent({ type: 'TREE_HIT', id: t.id, hp: 0, maxHp: t.maxHp, destroyed: true });
    treesCleared++;
  }

  const rocks = ctx.world.queryNearbyRocks(cx, cy);
  for (let i = 0; i < rocks.length; i++) {
    const r = rocks[i];
    if (r.destroyedAt !== null) continue;
    const minD = clearRadius + r.radius;
    if ((r.x - cx) * (r.x - cx) + (r.y - cy) * (r.y - cy) >= minD * minD) continue;
    r.hp = 0;
    r.destroyedAt = now;
    ctx.world.alteredRockIds.add(r.id);
    ctx.pendingRockRespawns.add(r);
    ctx.world.removeSolidCollider('rock', r.id, r.x, r.y, r.radius);
    ctx.emitRosterEvent({ type: 'ROCK_HIT', id: r.id, hp: 0, maxHp: r.maxHp, destroyed: true });
    rocksCleared++;
  }

  const bushes = ctx.world.queryNearbyBushes(cx, cy);
  for (let i = 0; i < bushes.length; i++) {
    const b = bushes[i];
    if (b.destroyedAt !== null) continue;
    const minD = clearRadius + b.radius;
    if ((b.x - cx) * (b.x - cx) + (b.y - cy) * (b.y - cy) >= minD * minD) continue;
    b.hp = 0;
    b.destroyedAt = now;
    b.hasFruit = false;
    ctx.world.alteredBushIds.add(b.id);
    ctx.pendingBushRespawns.add(b);
    ctx.emitRosterEvent({
      type: 'BUSH_HIT',
      id: b.id,
      hp: 0,
      maxHp: b.maxHp,
      hasFruit: false,
      destroyed: true
    });
    bushesCleared++;
  }

  return { treesCleared, rocksCleared, bushesCleared };
}

function circleIntersectsBox(
  nx: number,
  ny: number,
  r: number,
  cx: number,
  cy: number,
  halfW: number,
  halfH: number
): boolean {
  const qx = Math.max(cx - halfW, Math.min(nx, cx + halfW));
  const qy = Math.max(cy - halfH, Math.min(ny, cy + halfH));
  const dx = nx - qx;
  const dy = ny - qy;
  return dx * dx + dy * dy < r * r;
}

/**
 * Destroys ONLY natural trees, rocks, and bushes colliding with a rectangular build footprint
 * (structures, timber box huts, walls, farmland tiles, floor tiles), leaving non-colliding nodes intact.
 */
export function clearCollidingResourcesInBox(
  ctx: WorldRoomContext,
  cx: number,
  cy: number,
  halfW: number,
  halfH: number,
  now: number
): { treesCleared: number; rocksCleared: number; bushesCleared: number } {
  let treesCleared = 0;
  let rocksCleared = 0;
  let bushesCleared = 0;

  const trees = ctx.world.queryNearbyTrees(cx, cy);
  for (let i = 0; i < trees.length; i++) {
    const t = trees[i];
    if (t.destroyedAt !== null) continue;
    if (!circleIntersectsBox(t.x, t.y, t.trunkRadius + 4, cx, cy, halfW, halfH)) continue;
    t.hp = 0;
    t.destroyedAt = now;
    ctx.world.alteredTreeIds.add(t.id);
    ctx.pendingTreeRespawns.add(t);
    ctx.world.removeSolidCollider('tree', t.id, t.x, t.y, t.trunkRadius);
    ctx.emitRosterEvent({ type: 'TREE_HIT', id: t.id, hp: 0, maxHp: t.maxHp, destroyed: true });
    treesCleared++;
  }

  const rocks = ctx.world.queryNearbyRocks(cx, cy);
  for (let i = 0; i < rocks.length; i++) {
    const r = rocks[i];
    if (r.destroyedAt !== null) continue;
    if (!circleIntersectsBox(r.x, r.y, r.radius + 4, cx, cy, halfW, halfH)) continue;
    r.hp = 0;
    r.destroyedAt = now;
    ctx.world.alteredRockIds.add(r.id);
    ctx.pendingRockRespawns.add(r);
    ctx.world.removeSolidCollider('rock', r.id, r.x, r.y, r.radius);
    ctx.emitRosterEvent({ type: 'ROCK_HIT', id: r.id, hp: 0, maxHp: r.maxHp, destroyed: true });
    rocksCleared++;
  }

  const bushes = ctx.world.queryNearbyBushes(cx, cy);
  for (let i = 0; i < bushes.length; i++) {
    const b = bushes[i];
    if (b.destroyedAt !== null) continue;
    if (!circleIntersectsBox(b.x, b.y, b.radius + 4, cx, cy, halfW, halfH)) continue;
    b.hp = 0;
    b.destroyedAt = now;
    b.hasFruit = false;
    ctx.world.alteredBushIds.add(b.id);
    ctx.pendingBushRespawns.add(b);
    ctx.emitRosterEvent({
      type: 'BUSH_HIT',
      id: b.id,
      hp: 0,
      maxHp: b.maxHp,
      hasFruit: false,
      destroyed: true
    });
    bushesCleared++;
  }

  return { treesCleared, rocksCleared, bushesCleared };
}
