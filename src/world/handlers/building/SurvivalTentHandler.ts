import { CONFIG } from '../../../config/index.js';
import type { ActiveWorldPlayer, WorldPlacedStructure } from '../../../models/types.js';
import { isPlayerOnSurfaceLayer } from '../player/playerStateGuards.js';
import type { WorldRoomContext } from '../roomContext.js';

const TENT_WALL_OFFSET = 52;
const TENT_WALL_HALF_THICK = 9;
const TENT_WALL_HALF_LEN = 54;

/**
 * Registers two parallel side-wall box colliders along the pitched flanks of a 2x2 Survival Tent,
 * leaving an unobstructed 86u-wide walk-through tunnel open at BOTH opposite entrances.
 */
export function registerSurvivalTentCollidersCore(
  ctx: WorldRoomContext,
  s: WorldPlacedStructure
): void {
  unregisterSurvivalTentCollidersCore(ctx, s);
  const isEastWestTunnel = (s.rotationQuarter & 1) === 1;
  if (isEastWestTunnel) {
    ctx.world.addBoxCollider({
      kind: 'structure',
      id: s.id,
      x: s.x,
      y: s.y - TENT_WALL_OFFSET,
      halfW: TENT_WALL_HALF_LEN,
      halfH: TENT_WALL_HALF_THICK
    });
    ctx.world.addBoxCollider({
      kind: 'structure',
      id: s.id,
      x: s.x,
      y: s.y + TENT_WALL_OFFSET,
      halfW: TENT_WALL_HALF_LEN,
      halfH: TENT_WALL_HALF_THICK
    });
  } else {
    ctx.world.addBoxCollider({
      kind: 'structure',
      id: s.id,
      x: s.x - TENT_WALL_OFFSET,
      y: s.y,
      halfW: TENT_WALL_HALF_THICK,
      halfH: TENT_WALL_HALF_LEN
    });
    ctx.world.addBoxCollider({
      kind: 'structure',
      id: s.id,
      x: s.x + TENT_WALL_OFFSET,
      y: s.y,
      halfW: TENT_WALL_HALF_THICK,
      halfH: TENT_WALL_HALF_LEN
    });
  }
}

export function unregisterSurvivalTentCollidersCore(
  ctx: WorldRoomContext,
  s: WorldPlacedStructure
): void {
  ctx.world.removeBoxCollider('structure', s.id, s.x, s.y, 72, 72);
}

export function isPointInsideSurvivalTent(
  s: Pick<WorldPlacedStructure, 'kind' | 'x' | 'y' | 'rotationQuarter'>,
  x: number,
  y: number
): boolean {
  if (s.kind !== 'survival_tent') return false;
  const dx = x - s.x;
  const dy = y - s.y;
  const isEastWestTunnel = (s.rotationQuarter & 1) === 1;
  const lx = isEastWestTunnel ? dy : dx;
  const ly = isEastWestTunnel ? -dx : dy;
  return Math.abs(lx) <= 52 && Math.abs(ly) <= 62;
}

export function canPlayerUseSurvivalTentRespawn(
  player: Pick<ActiveWorldPlayer, 'id' | 'tribeId'>,
  tent: Pick<WorldPlacedStructure, 'kind' | 'ownerId' | 'tribeId'>
): boolean {
  if (tent.kind !== 'survival_tent') return false;
  if (tent.ownerId === player.id) return true;
  if (player.tribeId && tent.tribeId && tent.tribeId === player.tribeId) return true;
  return false;
}

export function syncRespawnTentToPlayerCore(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer
): void {
  const tent = player.homeHutId ? ctx.placedStructures.get(player.homeHutId) : null;
  if (tent && canPlayerUseSurvivalTentRespawn(player, tent)) {
    ctx.emitPlayerEvent(player.id, {
      type: 'RESPAWN_TENT_SYNC',
      tentId: tent.id,
      x: tent.x,
      y: tent.y
    });
  } else {
    if (player.homeHutId !== null) player.homeHutId = null;
    ctx.emitPlayerEvent(player.id, {
      type: 'RESPAWN_TENT_SYNC',
      tentId: null
    });
  }
}

export function restoreRespawnTentOnJoinCore(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer,
  savedHomeId: number | null | undefined
): void {
  const candidateId =
    typeof savedHomeId === 'number' && Number.isInteger(savedHomeId) && savedHomeId > 0
      ? savedHomeId
      : null;
  const tent = candidateId !== null ? ctx.placedStructures.get(candidateId) : null;
  player.homeHutId = tent && canPlayerUseSurvivalTentRespawn(player, tent) ? tent.id : null;
  syncRespawnTentToPlayerCore(ctx, player);
}

export function clearRespawnTentBindingsCore(
  ctx: WorldRoomContext,
  tentId: number
): void {
  for (const player of ctx.playersById.values()) {
    if (player.homeHutId !== tentId) continue;
    player.homeHutId = null;
    ctx.emitPlayerEvent(player.id, {
      type: 'RESPAWN_TENT_SYNC',
      tentId: null
    });
    ctx.emitPlayerEvent(player.id, {
      type: 'ACTION_NOTICE',
      message: 'Your Survival Tent was removed — respawn point cleared.'
    });
  }
}

export function handleSetRespawnTentCore(
  ctx: WorldRoomContext,
  playerId: string,
  structureId: number
): { ok: boolean; tentId?: number | null; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };
  if (!isPlayerOnSurfaceLayer(player)) {
    return { ok: false, error: 'Return to the surface to bind a Survival Tent.' };
  }
  const tent = ctx.placedStructures.get(structureId);
  if (!tent || tent.kind !== 'survival_tent') {
    return { ok: false, error: 'Survival Tent not found.' };
  }
  if (!canPlayerUseSurvivalTentRespawn(player, tent)) {
    return { ok: false, error: 'You can only set respawn at your own or your Tribe Survival Tent.' };
  }
  if (Math.hypot(tent.x - player.x, tent.y - player.y) > CONFIG.SURVIVAL_TENT_INTERACT_RADIUS) {
    return { ok: false, error: 'Walk closer to the Survival Tent to set your respawn point.' };
  }

  if (player.homeHutId === tent.id) {
    player.homeHutId = null;
    ctx.emitPlayerEvent(player.id, { type: 'RESPAWN_TENT_SYNC', tentId: null });
    ctx.emitPlayerEvent(player.id, {
      type: 'ACTION_NOTICE',
      message: 'Survival Tent respawn point cleared.'
    });
    return { ok: true, tentId: null };
  }

  player.homeHutId = tent.id;
  ctx.emitPlayerEvent(player.id, {
    type: 'RESPAWN_TENT_SYNC',
    tentId: tent.id,
    x: tent.x,
    y: tent.y
  });
  ctx.emitPlayerEvent(player.id, {
    type: 'ACTION_NOTICE',
    message: 'Respawn point set at Survival Tent.'
  });
  return { ok: true, tentId: tent.id };
}

export function resolveSurvivalTentRespawnCore(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer
): { x: number; y: number } | null {
  if (!player.homeHutId) return null;
  const tent = ctx.placedStructures.get(player.homeHutId);
  if (tent && canPlayerUseSurvivalTentRespawn(player, tent)) {
    return { x: tent.x, y: tent.y };
  }
  player.homeHutId = null;
  ctx.emitPlayerEvent(player.id, { type: 'RESPAWN_TENT_SYNC', tentId: null });
  ctx.emitPlayerEvent(player.id, {
    type: 'ACTION_NOTICE',
    message: 'Your Survival Tent is gone — respawning in the wild.'
  });
  return null;
}
