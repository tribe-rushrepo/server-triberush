import { CONFIG } from '../../../config/index.js';
import type { ItemId, WallTier, WorldPlacedWall } from '../../../models/types.js';
import type { BoxCollider } from '../../terrain/terrainContours.js';
import { getWallOuterEndpoints, isStructuralWallTier } from '../../structuralRoofEngine.js';
import { isPlayerOnSurfaceLayer } from '../player/playerStateGuards.js';
import type { WorldRoomContext } from '../roomContext.js';
import { findOccludingWallOrClosedGate } from './StructureWallOcclusionHelper.js';

export function getWallItemId(wall: Pick<WorldPlacedWall, 'wallTier' | 'length'>): ItemId {
  const is1x1 = wall.length <= CONFIG.WALL_1X1_LENGTH + 4;
  if (wall.wallTier === 'build') return is1x1 ? 'build_wall_1x1' : 'build_wall_2x2';
  if (wall.wallTier === 'build_door') return is1x1 ? 'wall_door' : 'wall_door_2x2';
  if (wall.wallTier === 'stone') return is1x1 ? 'stone_wall_1x1' : 'stone_wall';
  return is1x1 ? 'wooden_wall_1x1' : 'wooden_wall';
}

export function getWallDisplayName(wall: Pick<WorldPlacedWall, 'wallTier' | 'length'>): string {
  const is1x1 = wall.length <= CONFIG.WALL_1X1_LENGTH + 4;
  if (wall.wallTier === 'build') return is1x1 ? 'Build Wall (1x1)' : 'Build Wall (2x2)';
  if (wall.wallTier === 'build_door') return is1x1 ? 'Wall Door (1x1)' : 'Wall Door (2x2)';
  if (wall.wallTier === 'stone') return is1x1 ? 'Stone Wall Fence (1x1)' : 'Stone Wall Fence';
  return is1x1 ? 'Wooden Wall Fence (1x1)' : 'Wooden Wall Fence';
}

export function getWallDefaultMaxHp(wallTier: WallTier | undefined, length: number): number {
  const is1x1 = length <= CONFIG.WALL_1X1_LENGTH + 4;
  if (wallTier === 'build') return is1x1 ? CONFIG.BUILD_WALL_1X1_MAX_HP : CONFIG.BUILD_WALL_2X2_MAX_HP;
  if (wallTier === 'build_door') return is1x1 ? CONFIG.WALL_DOOR_1X1_MAX_HP : CONFIG.WALL_DOOR_2X2_MAX_HP;
  if (wallTier === 'stone') return is1x1 ? CONFIG.STONE_WALL_1X1_MAX_HP : CONFIG.STONE_WALL_MAX_HP;
  return is1x1 ? CONFIG.WALL_1X1_MAX_HP : CONFIG.WALL_MAX_HP;
}

export function getWallDefaultThickness(wallTier: WallTier | undefined): number {
  return isStructuralWallTier(wallTier) ? CONFIG.BUILD_WALL_THICKNESS : CONFIG.WALL_THICKNESS;
}

function pointNear(ax: number, ay: number, bx: number, by: number): boolean {
  return Math.abs(ax - bx) <= 4 && Math.abs(ay - by) <= 4;
}

function snapEndpointKey(x: number, y: number): string {
  return `${Math.round(x / 8)},${Math.round(y / 8)}`;
}

/**
 * Indexes outer endpoints of all currently OPEN 1x1 Wall Doors once in O(W) so
 * batch wall collider registration runs in O(N) instead of O(W * N).
 */
export function buildOpen1x1DoorEndpointSet(
  placedWalls: ReadonlyMap<number, WorldPlacedWall>
): Set<string> | null {
  let set: Set<string> | null = null;
  for (const other of placedWalls.values()) {
    if (other.wallTier !== 'build_door' || !other.doorOpen) continue;
    if (other.length > CONFIG.WALL_1X1_LENGTH + 4) continue;
    if (!set) set = new Set<string>();
    const [[dx1, dy1], [dx2, dy2]] = getWallOuterEndpoints(other);
    set.add(snapEndpointKey(dx1, dy1));
    set.add(snapEndpointKey(dx2, dy2));
  }
  return set;
}

/**
 * Computes the effective solid BoxCollider for any wall or Wall Door.
 * - Open Wall Doors (1x1 & 2x2) return null (0 colliders inside the opening).
 * - Build Walls touching an OPEN 1x1 Wall Door trim that touching end back by 6px
 *   (hidden under the door jamb art), creating a generous 76px clear walkthrough gap
 *   around the 52px player marble even against room corners!
 */
export function computeEffectiveWallColliderBox(
  wall: WorldPlacedWall,
  placedWalls: ReadonlyMap<number, WorldPlacedWall>,
  open1x1DoorEndpoints?: ReadonlySet<string> | null
): BoxCollider | null {
  if (wall.wallTier === 'build_door' && wall.doorOpen) {
    return null;
  }

  if (wall.wallTier === 'build') {
    const [[x1, y1], [x2, y2]] = getWallOuterEndpoints(wall);
    let trimStart = 0;
    let trimEnd = 0;
    const trimPx = CONFIG.WALL_DOOR_1X1_JAMB_TRIM_PX;

    if (open1x1DoorEndpoints !== undefined) {
      if (open1x1DoorEndpoints && open1x1DoorEndpoints.size > 0) {
        if (open1x1DoorEndpoints.has(snapEndpointKey(x1, y1))) trimStart = trimPx;
        if (open1x1DoorEndpoints.has(snapEndpointKey(x2, y2))) trimEnd = trimPx;
      }
    } else {
      for (const other of placedWalls.values()) {
        if (other.id === wall.id) continue;
        if (other.wallTier !== 'build_door' || !other.doorOpen) continue;
        if (other.length > CONFIG.WALL_1X1_LENGTH + 4) continue;
        const [[dx1, dy1], [dx2, dy2]] = getWallOuterEndpoints(other);
        if (pointNear(x1, y1, dx1, dy1) || pointNear(x1, y1, dx2, dy2)) {
          trimStart = trimPx;
        }
        if (pointNear(x2, y2, dx1, dy1) || pointNear(x2, y2, dx2, dy2)) {
          trimEnd = trimPx;
        }
      }
    }

    const slimHalfThick = 6;
    if (wall.orientation === 'h') {
      const minX = x1 + trimStart;
      const maxX = x2 - trimEnd;
      const halfW = Math.max(4, (maxX - minX) / 2);
      return {
        kind: 'wall',
        id: wall.id,
        x: (minX + maxX) / 2,
        y: wall.y,
        halfW,
        halfH: slimHalfThick
      };
    } else {
      const minY = y1 + trimStart;
      const maxY = y2 - trimEnd;
      const halfH = Math.max(4, (maxY - minY) / 2);
      return {
        kind: 'wall',
        id: wall.id,
        x: wall.x,
        y: (minY + maxY) / 2,
        halfW: slimHalfThick,
        halfH
      };
    }
  }

  if (wall.wallTier === 'build_door') {
    const halfW = wall.orientation === 'h' ? wall.length / 2 : 8;
    const halfH = wall.orientation === 'h' ? 8 : wall.length / 2;
    return {
      kind: 'wall',
      id: wall.id,
      x: wall.x,
      y: wall.y,
      halfW,
      halfH
    };
  }

  const halfW = wall.orientation === 'h' ? wall.length / 2 : wall.thickness / 2;
  const halfH = wall.orientation === 'h' ? wall.thickness / 2 : wall.length / 2;
  return {
    kind: 'wall',
    id: wall.id,
    x: wall.x,
    y: wall.y,
    halfW,
    halfH
  };
}

export function clearWallColliderCore(
  ctx: WorldRoomContext,
  wallId: number,
  x: number,
  y: number,
  length: number
): void {
  const clearHalf = Math.max(length / 2 + 12, CONFIG.WALL_LENGTH / 2 + 12);
  ctx.world.removeBoxCollider('wall', wallId, x, y, clearHalf, clearHalf);
}

export function registerWallColliderCore(
  ctx: WorldRoomContext,
  wall: WorldPlacedWall,
  open1x1DoorEndpoints?: ReadonlySet<string> | null
): void {
  clearWallColliderCore(ctx, wall.id, wall.x, wall.y, wall.length);
  const box = computeEffectiveWallColliderBox(wall, ctx.placedWalls, open1x1DoorEndpoints);
  if (box) {
    ctx.world.addBoxCollider(box);
  }
}

export function registerWallCollidersBatchCore(
  ctx: WorldRoomContext,
  walls: ReadonlyArray<WorldPlacedWall>
): void {
  if (walls.length === 0) return;
  const openDoorEndpoints = buildOpen1x1DoorEndpointSet(ctx.placedWalls);
  for (let i = 0; i < walls.length; i++) {
    registerWallColliderCore(ctx, walls[i], openDoorEndpoints);
  }
}

/**
 * Re-registers `wall`'s collider (if still in placedWalls) AND any adjacent Build Wall
 * whose endpoint touches either endpoint of `wall` (or optional previous endpoints).
 */
export function syncWallAndNeighborCollidersCore(
  ctx: WorldRoomContext,
  wall: Pick<WorldPlacedWall, 'id' | 'x' | 'y' | 'orientation' | 'length'>,
  extraEndpoints?: Array<[number, number]>
): void {
  const live = ctx.placedWalls.get(wall.id);
  if (live) {
    registerWallColliderCore(ctx, live);
  } else {
    clearWallColliderCore(ctx, wall.id, wall.x, wall.y, wall.length);
  }

  const pts: Array<[number, number]> = [...getWallOuterEndpoints(wall)];
  if (extraEndpoints) {
    for (let i = 0; i < extraEndpoints.length; i++) pts.push(extraEndpoints[i]);
  }

  for (const other of ctx.placedWalls.values()) {
    if (other.id === wall.id || other.wallTier !== 'build') continue;
    const [[ox1, oy1], [ox2, oy2]] = getWallOuterEndpoints(other);
    let touches = false;
    for (let i = 0; i < pts.length; i++) {
      const [px, py] = pts[i];
      if (pointNear(ox1, oy1, px, py) || pointNear(ox2, oy2, px, py)) {
        touches = true;
        break;
      }
    }
    if (touches) {
      registerWallColliderCore(ctx, other);
    }
  }
}

/**
 * Symmetric doorway corner-slide assist (mirrored 1:1 on frontend client prediction):
 * When a player approaches an OPEN 1x1 Wall Door slightly off-center or diagonally,
 * smoothly glides them toward the doorway centerline so entering 1x1 doors feels effortless.
 */
export function applyDoorwayCornerSlideAssist(
  x: number,
  y: number,
  stepDx: number,
  stepDy: number,
  playerRadius: number,
  placedWalls: Iterable<WorldPlacedWall>
): { x: number; y: number } {
  const stepLen = Math.hypot(stepDx, stepDy);
  if (stepLen < 0.05) return { x, y };
  const dirX = stepDx / stepLen;
  const dirY = stepDy / stepLen;

  let outX = x;
  let outY = y;

  for (const w of placedWalls) {
    if (w.wallTier !== 'build_door' || !w.doorOpen) continue;
    if (w.length > CONFIG.WALL_1X1_LENGTH + 4) continue;
    const reachDepth = playerRadius + 24;
    if (w.orientation === 'h') {
      const dy = outY - w.y;
      if (Math.abs(dy) > reachDepth) continue;
      const dx = outX - w.x;
      if (Math.abs(dx) <= 2 || Math.abs(dx) > 30) continue;
      // Only assist if player is pushing toward or across the doorway plane
      const pushingThrough = (dy < 0 && dirY > 0.18) || (dy > 0 && dirY < -0.18) || Math.abs(dy) < 14;
      if (!pushingThrough) continue;
      const nudge = Math.min(Math.abs(dx), stepLen * 0.65);
      outX += dx > 0 ? -nudge : nudge;
      break;
    } else {
      const dx = outX - w.x;
      if (Math.abs(dx) > reachDepth) continue;
      const dy = outY - w.y;
      if (Math.abs(dy) <= 2 || Math.abs(dy) > 30) continue;
      const pushingThrough = (dx < 0 && dirX > 0.18) || (dx > 0 && dirX < -0.18) || Math.abs(dx) < 14;
      if (!pushingThrough) continue;
      const nudge = Math.min(Math.abs(dy), stepLen * 0.65);
      outY += dy > 0 ? -nudge : nudge;
      break;
    }
  }

  return { x: outX, y: outY };
}

/**
 * Toggles a friendly Wall Door (1x1 or 2x2) open/closed without ever disturbing
 * structural roof support or changing the owning CompletedBuildingStructure ID.
 */
export function handleToggleWallDoorCore(
  ctx: WorldRoomContext,
  playerId: string,
  wallId: number
): { ok: boolean; doorOpen?: boolean; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };
  if (!isPlayerOnSurfaceLayer(player)) return { ok: false, error: 'Return to the surface first.' };

  const wall = ctx.placedWalls.get(wallId);
  if (!wall || wall.wallTier !== 'build_door') {
    return { ok: false, error: 'Wall Door not found.' };
  }

  const isFriendly =
    wall.ownerId === player.id || Boolean(player.tribeId && wall.tribeId === player.tribeId);
  if (!isFriendly) {
    return { ok: false, error: 'Only Tribe members can open or close this Wall Door.' };
  }

  if (Math.hypot(wall.x - player.x, wall.y - player.y) > CONFIG.WALL_DOOR_INTERACT_RADIUS) {
    return { ok: false, error: 'Walk closer to open or close this Wall Door.' };
  }

  if (
    findOccludingWallOrClosedGate(
      player.x,
      player.y,
      wall.x,
      wall.y,
      ctx.placedWalls.values(),
      ctx.placedStructures.values(),
      wall.id
    )
  ) {
    return { ok: false, error: 'Blocked by a wall.' };
  }

  wall.doorOpen = !wall.doorOpen;
  syncWallAndNeighborCollidersCore(ctx, wall);

  // If closing the door, safely nudge any player standing in the threshold onto the nearest clear side
  if (!wall.doorOpen) {
    const pushRange = wall.length / 2 + CONFIG.PLAYER_RADIUS + 20;
    for (const p of ctx.playersById.values()) {
      if (p.isDead || p.skyWalk || !isPlayerOnSurfaceLayer(p)) continue;
      if (Math.abs(p.x - wall.x) > pushRange || Math.abs(p.y - wall.y) > pushRange) continue;
      const resolved = ctx.world.resolvePlayerPosition(p.x, p.y, CONFIG.PLAYER_RADIUS);
      p.x = resolved.x;
      p.y = resolved.y;
    }
  }

  ctx.markWorldStateDirty();
  ctx.emitRosterEvent({
    type: 'WALL_DOOR_TOGGLED',
    wallId: wall.id,
    doorOpen: Boolean(wall.doorOpen)
  });

  return { ok: true, doorOpen: Boolean(wall.doorOpen) };
}
