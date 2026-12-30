import { CONFIG } from '../../../config/index.js';
import type { ItemDefinition } from '../../../data/items/index.js';
import type {
  ActiveWorldPlayer,
  FloorTileKind,
  RotationQuarter,
  SavedBlueprintFloorTileItem,
  WorldFloorTile,
  WorldPlacedStructure,
  WorldPlacedTotem
} from '../../../models/types.js';
import { snapTileCenter, type WorldRoomContext } from '../roomContext.js';
import { findOccludingWallOrClosedGate } from './StructureWallOcclusionHelper.js';
import { recomputeAndSyncStructuralBuildingsCore } from './StructuralBuildingDamageHandler.js';
import { clearBowStateForPlayer } from '../combat/BowAndQuiverHandler.js';
import { isPlayerGrabbedOrParalyzed, isPlayerOnSurfaceLayer } from '../player/playerStateGuards.js';

export function floorTileKey(gx: number, gy: number): string {
  return `${gx},${gy}`;
}

export function getEffectiveStructureTiles(
  baseW: number,
  baseH: number,
  rot: RotationQuarter = 0
): { tilesW: number; tilesH: number } {
  return (rot & 1) === 1 ? { tilesW: baseH, tilesH: baseW } : { tilesW: baseW, tilesH: baseH };
}

export function getBenchSeatPose(
  bench: Pick<WorldPlacedStructure, 'x' | 'y' | 'rotationQuarter'>,
  seatIdx: 0 | 1
): { x: number; y: number; angle: number } {
  const localX = seatIdx === 0 ? -28 : 28;
  const localY = 2;
  const rot = (bench.rotationQuarter & 3) as RotationQuarter;
  let rx = localX;
  let ry = localY;
  if (rot === 1) {
    rx = -localY;
    ry = localX;
  } else if (rot === 2) {
    rx = -localX;
    ry = -localY;
  } else if (rot === 3) {
    rx = localY;
    ry = -localX;
  }
  const rawAngle = Math.PI / 2 + (rot * Math.PI) / 2;
  let angle = rawAngle % (Math.PI * 2);
  if (angle > Math.PI) angle -= Math.PI * 2;
  if (angle < -Math.PI) angle += Math.PI * 2;
  return { x: Math.round(bench.x + rx), y: Math.round(bench.y + ry), angle };
}

export function getBenchStandPosition(
  ctx: WorldRoomContext,
  bench: Pick<WorldPlacedStructure, 'x' | 'y' | 'rotationQuarter'>,
  seatIdx: 0 | 1
): { x: number; y: number } {
  const pose = getBenchSeatPose(bench, seatIdx);
  const offsets: Array<[number, number]> = [
    [Math.cos(pose.angle) * 44, Math.sin(pose.angle) * 44],
    [-Math.cos(pose.angle) * 44, -Math.sin(pose.angle) * 44],
    [0, 0]
  ];
  for (let i = 0; i < offsets.length; i++) {
    const outX = pose.x + offsets[i][0];
    const outY = pose.y + offsets[i][1];
    const resolved = ctx.world.resolvePlayerPosition(outX, outY, CONFIG.PLAYER_RADIUS);
    if (!findOccludingWallOrClosedGate(pose.x, pose.y, resolved.x, resolved.y, ctx.placedWalls.values(), ctx.placedStructures.values())) {
      return resolved;
    }
  }
  return ctx.world.resolvePlayerPosition(pose.x, pose.y, CONFIG.PLAYER_RADIUS);
}

export function clearSeatedBenchForPlayer(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer,
  stepOut = true
): boolean {
  if (!player.seatedBenchId) return false;
  const bench = ctx.placedStructures.get(player.seatedBenchId);
  const prevSeat = player.seatedSeatIdx ?? 0;
  player.seatedBenchId = null;
  player.seatedSeatIdx = undefined;
  if (stepOut && bench && !player.isDead) {
    const pos = getBenchStandPosition(ctx, bench, prevSeat);
    player.x = pos.x;
    player.y = pos.y;
  }
  ctx.emitPlayerEvent(player.id, { type: 'BENCH_SEAT_STATE', benchId: null, seatIdx: null });
  return true;
}

export function releaseSeatedPlayersOnBench(ctx: WorldRoomContext, benchId: number): void {
  for (const p of ctx.playersById.values()) {
    if (p.seatedBenchId === benchId) {
      clearSeatedBenchForPlayer(ctx, p, true);
    }
  }
}

export function stepSeatedBenchPlayer(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer
): boolean {
  if (!player.seatedBenchId) return false;
  const bench = ctx.placedStructures.get(player.seatedBenchId);
  if (!bench || bench.kind !== 'bench_chair') {
    clearSeatedBenchForPlayer(ctx, player, false);
    return false;
  }
  if (Math.hypot(player.moveX, player.moveY) > 0.12 || Math.hypot(player.kbVx, player.kbVy) > 25) {
    clearSeatedBenchForPlayer(ctx, player, true);
    return false;
  }
  const pose = getBenchSeatPose(bench, player.seatedSeatIdx ?? 0);
  player.x = pose.x;
  player.y = pose.y;
  player.vx = 0;
  player.vy = 0;
  return true;
}

export function handleSitBenchCore(
  ctx: WorldRoomContext,
  playerId: string,
  structureId: number
): { ok: boolean; seated?: boolean; seatIdx?: 0 | 1; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };
  if (!isPlayerOnSurfaceLayer(player)) return { ok: false, error: 'Return to the surface first.' };
  if (player.aboardBoatId || player.aboardTankId || player.aboardViperId) return { ok: false, error: 'Exit your vehicle first.' };
  if (isPlayerGrabbedOrParalyzed(player)) return { ok: false, error: 'Cannot sit while immobilized.' };

  const bench = ctx.placedStructures.get(structureId);
  if (!bench || bench.kind !== 'bench_chair') {
    return { ok: false, error: 'Bench Chair not found.' };
  }

  if (player.seatedBenchId === bench.id) {
    clearSeatedBenchForPlayer(ctx, player, true);
    ctx.emitPlayerEvent(player.id, {
      type: 'ACTION_NOTICE',
      message: 'Stood up from Bench Chair',
      x: Math.round(player.x),
      y: Math.round(player.y)
    });
    return { ok: true, seated: false };
  }

  if (Math.hypot(bench.x - player.x, bench.y - player.y) > CONFIG.BENCH_INTERACT_RADIUS) {
    return { ok: false, error: 'Walk closer to sit on this Bench Chair.' };
  }
  if (findOccludingWallOrClosedGate(player.x, player.y, bench.x, bench.y, ctx.placedWalls.values(), ctx.placedStructures.values())) {
    return { ok: false, error: 'Blocked by a wall or closed gate.' };
  }

  const occupied = new Set<0 | 1>();
  for (const other of ctx.playersById.values()) {
    if (!other.isDead && other.id !== player.id && other.seatedBenchId === bench.id) {
      occupied.add(other.seatedSeatIdx ?? 0);
    }
  }
  const seatIdx: 0 | 1 | null = !occupied.has(0) ? 0 : !occupied.has(1) ? 1 : null;
  if (seatIdx === null) {
    return { ok: false, error: 'Bench Chair is full (2/2 seated).' };
  }

  const pose = getBenchSeatPose(bench, seatIdx);
  clearBowStateForPlayer(player);
  player.seatedBenchId = bench.id;
  player.seatedSeatIdx = seatIdx;
  player.x = pose.x;
  player.y = pose.y;
  player.angle = pose.angle;
  player.vx = 0;
  player.vy = 0;
  player.kbVx = 0;
  player.kbVy = 0;

  ctx.emitPlayerEvent(player.id, { type: 'BENCH_SEAT_STATE', benchId: bench.id, seatIdx });
  ctx.emitPlayerEvent(player.id, {
    type: 'ACTION_NOTICE',
    message: 'Seated on Bench · Move to stand up',
    x: pose.x,
    y: pose.y
  });
  return { ok: true, seated: true, seatIdx };
}

export function placeFloorTileCore(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer,
  itemDef: ItemDefinition,
  targetX: number,
  targetY: number,
  consumeCost: () => void
): { ok: boolean; floorTile?: WorldFloorTile; error?: string } {
  const kind: FloorTileKind =
    itemDef.placeable?.floorVariant === 'stone_tile' || itemDef.id === 'stone_tile'
      ? 'stone_tile'
      : 'wooden_tile';
  const gx = snapTileCenter(targetX);
  const gy = snapTileCenter(targetY);
  const maxDist = (itemDef.placeable?.maxDistance ?? 210) + 84;
  if (Math.hypot(gx - player.x, gy - player.y) > maxDist) {
    return { ok: false, error: 'Move closer to place floor tiles.' };
  }

  const tribeClaims = ctx.totemService.findClaimsForTribe(player.tribeId, ctx.placedTotems.values());
  const claim = ctx.totemService.findCoveringTribeClaim(
    player.tribeId,
    gx,
    gy,
    CONFIG.BUILD_GRID_SIZE * 0.45,
    CONFIG.BUILD_GRID_SIZE * 0.45,
    tribeClaims
  );
  if (!claim) {
    return { ok: false, error: 'Floor tiles must be placed inside your Tribe Totem or Pole Banner land.' };
  }
  if (player.tribeId && !ctx.tribeManager.hasBuildPermission(player)) {
    return { ok: false, error: 'Only Chief, High Chief, or Chieftains can place floor tiles.' };
  }

  const key = floorTileKey(gx, gy);
  if (ctx.placedFloorTiles.has(key)) {
    return { ok: false, error: 'A floor tile is already placed on this square.' };
  }
  if (ctx.world.overlapsWaterOrMud(gx, gy, 24)) {
    return { ok: false, error: 'Cannot place floor tiles on water, mud, or ocean.' };
  }
  if (ctx.farmingService.tiles.has(key)) {
    return { ok: false, error: 'Break Farmland Soil with a Pickaxe before laying floor tiles.' };
  }

  consumeCost();
  const tile: WorldFloorTile = {
    id: ctx.nextFloorTileId(),
    key,
    gx,
    gy,
    kind,
    ownerId: player.id,
    tribeId: claim.tribeId,
    createdAt: Date.now()
  };
  ctx.placedFloorTiles.set(key, tile);
  ctx.emitRosterEvent({ type: 'FLOOR_TILE_PLACED', tile });
  recomputeAndSyncStructuralBuildingsCore(ctx);
  ctx.markWorldStateDirty();
  if (claim.kind !== 'banner') {
    ctx.syncStandingBaseAutosave(claim.tribeId || claim.ownerId);
  }
  return { ok: true, floorTile: tile };
}

export function findFloorTileByIdCore(
  ctx: WorldRoomContext,
  tileId: number
): WorldFloorTile | undefined {
  for (const t of ctx.placedFloorTiles.values()) {
    if (t.id === tileId) return t;
  }
  return undefined;
}

export function purgeFloorTilesForTribeCore(ctx: WorldRoomContext, tribeId: string): boolean {
  let changed = false;
  for (const [key, t] of Array.from(ctx.placedFloorTiles.entries())) {
    if (t.tribeId === tribeId) {
      ctx.placedFloorTiles.delete(key);
      changed = true;
    }
  }
  if (changed) {
    ctx.emitRosterEvent({ type: 'FLOOR_TILES_SYNC', floorTiles: Array.from(ctx.placedFloorTiles.values()) });
  }
  return changed;
}

export function purgeFloorTilesForSoloOwnerCore(ctx: WorldRoomContext, ownerId: string): boolean {
  let changed = false;
  for (const [key, t] of Array.from(ctx.placedFloorTiles.entries())) {
    if (!t.tribeId && t.ownerId === ownerId) {
      ctx.placedFloorTiles.delete(key);
      changed = true;
    }
  }
  if (changed) {
    ctx.emitRosterEvent({ type: 'FLOOR_TILES_SYNC', floorTiles: Array.from(ctx.placedFloorTiles.values()) });
  }
  return changed;
}

export function packFloorTilesInTotemCore(
  ctx: WorldRoomContext,
  totem: WorldPlacedTotem,
  tribeId: string
): boolean {
  let changed = false;
  for (const [key, t] of Array.from(ctx.placedFloorTiles.entries())) {
    if (t.tribeId === tribeId && ctx.totemService.isPointInsideTotem(totem, t.gx, t.gy, -4)) {
      ctx.placedFloorTiles.delete(key);
      changed = true;
    }
  }
  if (changed) {
    ctx.emitRosterEvent({ type: 'FLOOR_TILES_SYNC', floorTiles: Array.from(ctx.placedFloorTiles.values()) });
  }
  return changed;
}

export function deployFloorTilesFromBlueprintCore(
  ctx: WorldRoomContext,
  tribe: { id: string; leaderId: string },
  cx: number,
  cy: number,
  savedFloorTiles: SavedBlueprintFloorTileItem[] | undefined,
  now: number,
  opts?: { skipSync?: boolean }
): WorldFloorTile[] {
  const deployed: WorldFloorTile[] = [];
  if (!Array.isArray(savedFloorTiles) || savedFloorTiles.length === 0) return deployed;
  for (const ft of savedFloorTiles) {
    const gx = snapTileCenter(cx + ft.dx);
    const gy = snapTileCenter(cy + ft.dy);
    const key = floorTileKey(gx, gy);
    const kind: FloorTileKind = ft.kind === 'stone_tile' ? 'stone_tile' : 'wooden_tile';
    const tile: WorldFloorTile = {
      id: ctx.nextFloorTileId(),
      key,
      gx,
      gy,
      kind,
      ownerId: tribe.leaderId,
      tribeId: tribe.id,
      createdAt: now
    };
    ctx.placedFloorTiles.set(key, tile);
    deployed.push(tile);
  }
  if (!opts?.skipSync) {
    ctx.emitRosterEvent({ type: 'FLOOR_TILES_SYNC', floorTiles: Array.from(ctx.placedFloorTiles.values()) });
  }
  return deployed;
}

export function hydrateFloorTilesCore(
  targetMap: Map<string, WorldFloorTile>,
  rawTiles: unknown,
  shiftPt: (x: number, y: number) => { x: number; y: number },
  hasTribe: (id: string) => boolean,
  bootNow: number
): number {
  let maxId = 0;
  if (!Array.isArray(rawTiles)) return 0;
  for (const raw of rawTiles) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Partial<WorldFloorTile>;
    if (typeof r.gx !== 'number' || typeof r.gy !== 'number') continue;
    if (r.tribeId && !hasTribe(String(r.tribeId))) continue;
    const p = shiftPt(r.gx, r.gy);
    const gx = snapTileCenter(p.x);
    const gy = snapTileCenter(p.y);
    const key = floorTileKey(gx, gy);
    const id = typeof r.id === 'number' && r.id > 0 ? Math.floor(r.id) : maxId + 1;
    targetMap.set(key, {
      id,
      key,
      gx,
      gy,
      kind: r.kind === 'stone_tile' ? 'stone_tile' : 'wooden_tile',
      ownerId: String(r.ownerId || ''),
      tribeId: r.tribeId ? String(r.tribeId) : null,
      createdAt: Number(r.createdAt) || bootNow
    });
    if (id > maxId) maxId = id;
  }
  return maxId;
}
