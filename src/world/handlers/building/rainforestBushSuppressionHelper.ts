import { CONFIG } from '../../../config/index.js';
import type { WorldRoom } from '../../WorldRoom.js';
import type { WorldRoomContext } from '../roomContext.js';
import { farmlandKey } from '../../FarmingService.js';

const BUILD_GRID_SIZE = CONFIG.BUILD_GRID_SIZE;

/**
 * Exact 1:1 backend mirror of frontend `isClusterSuppressed` in `renderRainforestUndergrowth.ts`.
 * Guarantees a rainforest undergrowth bush (`kind === 13`) hidden visually inside a Tribe Totem,
 * Pole Banner, placed Structure, Floor Tile, or Farmland tile can never be hit or destroyed invisibly.
 */
export function isRainforestBushSuppressedByBuilds(
  ctx: Pick<WorldRoomContext, 'placedTotems' | 'placedStructures' | 'placedFloorTiles' | 'farmingService'>,
  cx: number,
  cy: number
): boolean {
  for (const t of ctx.placedTotems.values()) {
    const ax = typeof t.claimX === 'number' ? t.claimX : t.x;
    const ay = typeof t.claimY === 'number' ? t.claimY : t.y;
    const half = (t.sizeTiles * BUILD_GRID_SIZE) * 0.5 + 16;
    if (cx >= ax - half && cx <= ax + half && cy >= ay - half && cy <= ay + half) {
      return true;
    }
  }
  for (const s of ctx.placedStructures.values()) {
    const hw = (s.tilesW * BUILD_GRID_SIZE) * 0.5 + 36;
    const hh = (s.tilesH * BUILD_GRID_SIZE) * 0.5 + 36;
    if (cx >= s.x - hw && cx <= s.x + hw && cy >= s.y - hh && cy <= s.y + hh) {
      return true;
    }
  }
  if (ctx.placedFloorTiles.size > 0 || ctx.farmingService.tiles.size > 0) {
    const baseGx = Math.floor(cx / BUILD_GRID_SIZE) * BUILD_GRID_SIZE + BUILD_GRID_SIZE * 0.5;
    const baseGy = Math.floor(cy / BUILD_GRID_SIZE) * BUILD_GRID_SIZE + BUILD_GRID_SIZE * 0.5;
    for (let dy = -BUILD_GRID_SIZE; dy <= BUILD_GRID_SIZE; dy += BUILD_GRID_SIZE) {
      for (let dx = -BUILD_GRID_SIZE; dx <= BUILD_GRID_SIZE; dx += BUILD_GRID_SIZE) {
        const key = farmlandKey(baseGx + dx, baseGy + dy);
        if (ctx.placedFloorTiles.has(key) || ctx.farmingService.tiles.has(key)) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Clears any procedural rainforest undergrowth bushes (`kind === 13`) overlapping hydrated
 * Totems, Pole Banners, Structures, Floor Tiles, or Farmland on server boot/restore.
 */
export function clearSuppressedRainforestBushesForHydratedRoom(room: WorldRoom, now: number = Date.now()): void {
  const clearInRect = (cx: number, cy: number, halfPx: number): void => {
    const hits = room.world.rainforestBushes.collectInRect(
      cx,
      cy,
      halfPx,
      room.world.alteredBushIds,
      room.world.relocatedBushIds
    );
    for (let i = 0; i < hits.length; i++) {
      const b = hits[i];
      if (b.destroyedAt !== null) continue;
      b.hp = 0;
      b.destroyedAt = now;
      b.hasFruit = false;
      room.world.alteredBushIds.add(b.id);
    }
  };

  for (const t of room.placedTotems.values()) {
    const ax = typeof t.claimX === 'number' ? t.claimX : t.x;
    const ay = typeof t.claimY === 'number' ? t.claimY : t.y;
    clearInRect(ax, ay, (t.sizeTiles * BUILD_GRID_SIZE) * 0.5 + 16);
  }
  for (const s of room.placedStructures.values()) {
    const half = Math.max(s.tilesW, s.tilesH) * BUILD_GRID_SIZE * 0.5 + 36;
    clearInRect(s.x, s.y, half);
  }
  for (const ft of room.placedFloorTiles.values()) {
    clearInRect(ft.gx, ft.gy, BUILD_GRID_SIZE + 16);
  }
  for (const fm of room.farmingService.tiles.values()) {
    clearInRect(fm.gx, fm.gy, BUILD_GRID_SIZE + 16);
  }
}
