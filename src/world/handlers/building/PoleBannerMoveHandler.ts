import { CONFIG } from '../../../config/index.js';
import type {
  ActiveWorldPlayer,
  WorldFarmlandTile,
  WorldFloorTile,
  WorldPlacedChest,
  WorldPlacedStructure,
  WorldPlacedTorch,
  WorldPlacedTotem,
  WorldPlacedWall
} from '../../../models/types.js';
import { farmlandKey } from '../../FarmingService.js';
import { classifyArchipelagoPoint, isStrictLandGrassPoint } from '../../terrain/islandArchipelago.js';
import { isPlayerOnSurfaceLayer } from '../player/playerStateGuards.js';
import { snapGridLine, type WorldRoomContext } from '../roomContext.js';
import { getStructureFootprintHalfExtents } from './BoxHutInteriorHelper.js';
import { unregisterStructureCollidersCore } from './buildingLimitHelper.js';
import { clearWallColliderCore, registerWallColliderCore } from './StructuralWallHelper.js';
import { recomputeAndSyncStructuralBuildingsCore } from './StructuralBuildingDamageHandler.js';

export interface PoleBannerActionResult {
  ok: boolean;
  totem?: WorldPlacedTotem;
  movedCount?: number;
  isHidden?: boolean;
  error?: string;
}

function validateBannerManageAccess(
  ctx: WorldRoomContext,
  playerId: string,
  totemId: number,
  options: { requireNonCombat?: boolean; requireNoRaidLock?: boolean } = {}
): { ok: true; player: ActiveWorldPlayer; banner: WorldPlacedTotem; now: number } | { ok: false; error: string } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };
  if (!isPlayerOnSurfaceLayer(player)) {
    return { ok: false, error: 'Pole Banner actions are only available on the surface.' };
  }
  if (ctx.countPlayerItem(player, 'blueprint') < 1) {
    return { ok: false, error: 'Hold a Base Blueprint to manage Pole Banners.' };
  }
  const now = Date.now();
  if (options.requireNonCombat && now < player.combatUntil) {
    return { ok: false, error: 'Cannot move Pole Banners during Combat Mode.' };
  }
  const banner = ctx.placedTotems.get(totemId);
  if (!banner || banner.kind !== 'banner') {
    return { ok: false, error: 'Pole Banner not found.' };
  }
  if (!ctx.canTribeManageEntity(player, banner.ownerId, banner.tribeId)) {
    return {
      ok: false,
      error: 'Only the Chief, High Chief, or Chieftains can manage this Pole Banner.'
    };
  }
  if (
    options.requireNoRaidLock &&
    banner.lastDamagedAt > 0 &&
    now - banner.lastDamagedAt < CONFIG.BLUEPRINT_RAID_LOCK_MS
  ) {
    return { ok: false, error: 'Raid Lock active: Pole Banner took damage within the last 60s.' };
  }
  return { ok: true, player, banner, now };
}

function isPointDryForBanner(ctx: WorldRoomContext, x: number, y: number): boolean {
  if (ctx.world.size >= 50000) {
    const info = classifyArchipelagoPoint(x, y, ctx.world.size);
    if (info.isSeawater || info.radialRatio > 0.985) return false;
  }
  return !ctx.world.overlapsWaterOrMud(x, y, CONFIG.POLE_BANNER_RADIUS + 8);
}

function clearRainforestBushesInPlot(
  ctx: WorldRoomContext,
  centerX: number,
  centerY: number,
  sizeTiles: number,
  now: number
): void {
  const halfPx = (sizeTiles * CONFIG.BUILD_GRID_SIZE) / 2 + 16;
  const clearBushes = ctx.world.rainforestBushes.collectInRect(
    centerX,
    centerY,
    halfPx,
    ctx.world.alteredBushIds,
    ctx.world.relocatedBushIds
  );
  for (let i = 0; i < clearBushes.length; i++) {
    const b = clearBushes[i];
    if (b.destroyedAt !== null) continue;
    b.hp = 0;
    b.destroyedAt = now;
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
  }
}

/**
 * Move Pole: Relocates ONLY the Pole Banner post (x, y) anywhere inside its locked 10x10 plot
 * without moving or resizing claimX, claimY, or sizeTiles.
 */
export function movePoleBannerPostCore(
  ctx: WorldRoomContext,
  playerId: string,
  totemId: number,
  rawTargetX: number,
  rawTargetY: number
): PoleBannerActionResult {
  const access = validateBannerManageAccess(ctx, playerId, totemId, {
    requireNonCombat: true,
    requireNoRaidLock: true
  });
  if (!access.ok) return { ok: false, error: access.error };
  const { player, banner } = access;

  const placeX = snapGridLine(rawTargetX);
  const placeY = snapGridLine(rawTargetY);
  const claimX = typeof banner.claimX === 'number' ? banner.claimX : banner.x;
  const claimY = typeof banner.claimY === 'number' ? banner.claimY : banner.y;

  if (Math.hypot(placeX - player.x, placeY - player.y) > 740) {
    return { ok: false, error: 'Walk closer to relocate the Pole Banner post.' };
  }
  if (!ctx.totemService.isPointInsideTotem(banner, placeX, placeY, 16)) {
    return {
      ok: false,
      error: 'Pole post must stay inside its locked 10x10 territory plot.'
    };
  }
  if (!isPointDryForBanner(ctx, placeX, placeY)) {
    return { ok: false, error: 'Place Pole post on dry land or beach sand.' };
  }
  if (ctx.farmingService.hasFarmlandInRect(placeX, placeY, 14, 14)) {
    return { ok: false, error: 'Cannot place Pole post on top of farmland.' };
  }

  const hadCollider = !banner.isHidden;
  if (hadCollider) {
    ctx.world.removeSolidCollider('totem', banner.id, banner.x, banner.y, banner.radius);
  }
  const blocked = ctx.world.overlapsAnySolid(placeX, placeY, banner.radius + 6);
  if (blocked) {
    if (hadCollider) {
      ctx.world.addSolidCollider({
        kind: 'totem',
        id: banner.id,
        x: banner.x,
        y: banner.y,
        radius: banner.radius
      });
    }
    return { ok: false, error: 'Blocked by an obstacle or structure.' };
  }

  banner.x = placeX;
  banner.y = placeY;
  banner.claimX = claimX;
  banner.claimY = claimY;
  if (hadCollider) {
    ctx.world.addSolidCollider({
      kind: 'totem',
      id: banner.id,
      x: banner.x,
      y: banner.y,
      radius: banner.radius
    });
  }

  ctx.markWorldStateDirty();
  ctx.emitRosterEvent({
    type: 'TOTEM_PLACED',
    totem: ctx.totemService.serializeTotem(banner)
  });
  return { ok: true, totem: banner };
}

/**
 * Visibility Toggle: Hides or reveals a Pole Banner and its 10x10 border from everyone.
 * When hidden, its walk collider is also disabled; Tribe builders holding a Base Blueprint
 * still see a faint clickable ghost so they can toggle it back to Show at any time.
 */
export function togglePoleBannerVisibilityCore(
  ctx: WorldRoomContext,
  playerId: string,
  totemId: number,
  requestedHidden?: boolean
): PoleBannerActionResult {
  const access = validateBannerManageAccess(ctx, playerId, totemId);
  if (!access.ok) return { ok: false, error: access.error };
  const { player, banner } = access;

  const nextHidden =
    typeof requestedHidden === 'boolean' ? requestedHidden : !Boolean(banner.isHidden);
  if (Boolean(banner.isHidden) === nextHidden) {
    return { ok: true, totem: banner, isHidden: nextHidden };
  }

  banner.isHidden = nextHidden;
  if (nextHidden) {
    ctx.world.removeSolidCollider('totem', banner.id, banner.x, banner.y, banner.radius);
  } else {
    ctx.world.addSolidCollider({
      kind: 'totem',
      id: banner.id,
      x: banner.x,
      y: banner.y,
      radius: banner.radius
    });
  }

  ctx.markWorldStateDirty();
  ctx.emitRosterEvent({
    type: 'TOTEM_PLACED',
    totem: ctx.totemService.serializeTotem(banner)
  });
  ctx.emitPlayerEvent(player.id, {
    type: 'ACTION_NOTICE',
    message: nextHidden
      ? 'Pole Banner hidden from view (hold Blueprint to see ghost).'
      : 'Pole Banner is now visible.'
  });
  return { ok: true, totem: banner, isHidden: nextHidden };
}

/**
 * Move Building: Atomically relocates the entire 10x10 Pole Banner plot AND every friendly
 * wall, structure, chest (with items intact), torch, floor tile, farmland tile, and the pole
 * at its exact relative offset. Rolls back colliders cleanly if any entity is blocked.
 */
export function movePoleBannerBuildingCore(
  ctx: WorldRoomContext,
  playerId: string,
  totemId: number,
  rawTargetX: number,
  rawTargetY: number
): PoleBannerActionResult {
  const access = validateBannerManageAccess(ctx, playerId, totemId, {
    requireNonCombat: true,
    requireNoRaidLock: true
  });
  if (!access.ok) return { ok: false, error: access.error };
  const { player, banner, now } = access;

  const oldClaimX = typeof banner.claimX === 'number' ? banner.claimX : banner.x;
  const oldClaimY = typeof banner.claimY === 'number' ? banner.claimY : banner.y;
  const newClaimX = snapGridLine(rawTargetX);
  const newClaimY = snapGridLine(rawTargetY);
  const dx = newClaimX - oldClaimX;
  const dy = newClaimY - oldClaimY;

  if (dx === 0 && dy === 0) {
    return { ok: true, totem: banner, movedCount: 0 };
  }

  const sizeTiles = banner.sizeTiles || CONFIG.POLE_BANNER_SIZE_TILES;
  const halfPx = (sizeTiles * CONFIG.BUILD_GRID_SIZE) / 2;

  if (Math.hypot(newClaimX - player.x, newClaimY - player.y) > 880) {
    return { ok: false, error: 'Walk closer to relocate this Pole Banner outpost.' };
  }
  if (
    newClaimX - halfPx < 128 ||
    newClaimX + halfPx > ctx.world.size - 128 ||
    newClaimY - halfPx < 128 ||
    newClaimY + halfPx > ctx.world.size - 128
  ) {
    return { ok: false, error: 'Destination is too close to the world edge.' };
  }
  if (
    banner.tribeId &&
    ctx.totemService.doesBannerOverlapOtherClaims(
      newClaimX,
      newClaimY,
      sizeTiles,
      ctx.placedTotems.values(),
      banner.tribeId,
      banner.id
    )
  ) {
    return {
      ok: false,
      error: 'Outpost destination overlaps another Tribe claim or Pole Banner.'
    };
  }

  const otherOwnClaims: WorldPlacedTotem[] = [];
  for (const t of ctx.placedTotems.values()) {
    if (t.id !== banner.id && banner.tribeId && t.tribeId === banner.tribeId) {
      otherOwnClaims.push(t);
    }
  }
  const coveredByOtherOwn = (x: number, y: number): boolean =>
    otherOwnClaims.some((c) => ctx.totemService.isPointInsideTotem(c, x, y, 0));

  const movingWalls: WorldPlacedWall[] = [];
  const movingWallIds = new Set<number>();
  for (const w of ctx.placedWalls.values()) {
    if (banner.tribeId && w.tribeId !== banner.tribeId) continue;
    if (ctx.totemService.isPointInsideTotem(banner, w.x, w.y, 0) && !coveredByOtherOwn(w.x, w.y)) {
      if (w.lastDamagedAt > 0 && now - w.lastDamagedAt < CONFIG.BLUEPRINT_RAID_LOCK_MS) {
        return { ok: false, error: 'Raid Lock active on a wall inside this outpost.' };
      }
      movingWalls.push(w);
      movingWallIds.add(w.id);
    }
  }

  const movingStructures: WorldPlacedStructure[] = [];
  const movingStructIds = new Set<number>();
  for (const s of ctx.placedStructures.values()) {
    if (banner.tribeId && s.tribeId !== banner.tribeId) continue;
    if (ctx.totemService.isPointInsideTotem(banner, s.x, s.y, 0) && !coveredByOtherOwn(s.x, s.y)) {
      if (s.lastDamagedAt > 0 && now - s.lastDamagedAt < CONFIG.BLUEPRINT_RAID_LOCK_MS) {
        return { ok: false, error: 'Raid Lock active on a structure inside this outpost.' };
      }
      movingStructures.push(s);
      movingStructIds.add(s.id);
    }
  }

  const movingChests: WorldPlacedChest[] = [];
  for (const c of ctx.placedChests.values()) {
    if (banner.tribeId && c.ownerTribeId !== banner.tribeId) continue;
    if (ctx.totemService.isPointInsideTotem(banner, c.x, c.y, 0) && !coveredByOtherOwn(c.x, c.y)) {
      movingChests.push(c);
    }
  }

  const movingTorches: WorldPlacedTorch[] = [];
  for (const t of ctx.placedTorches.values()) {
    if (banner.tribeId && t.ownerTribeId !== banner.tribeId) continue;
    if (ctx.totemService.isPointInsideTotem(banner, t.x, t.y, 0) && !coveredByOtherOwn(t.x, t.y)) {
      movingTorches.push(t);
    }
  }

  const movingFloors: WorldFloorTile[] = [];
  const movingFloorKeys = new Set<string>();
  for (const ft of ctx.placedFloorTiles.values()) {
    if (banner.tribeId && ft.tribeId !== banner.tribeId) continue;
    if (ctx.totemService.isPointInsideTotem(banner, ft.gx, ft.gy, 0) && !coveredByOtherOwn(ft.gx, ft.gy)) {
      movingFloors.push(ft);
      movingFloorKeys.add(ft.key);
    }
  }

  const movingFarmland: WorldFarmlandTile[] = [];
  const movingFarmKeys = new Set<string>();
  for (const f of ctx.farmingService.tiles.values()) {
    if (banner.tribeId && f.tribeId !== banner.tribeId) continue;
    if (ctx.totemService.isPointInsideTotem(banner, f.gx, f.gy, 0) && !coveredByOtherOwn(f.gx, f.gy)) {
      movingFarmland.push(f);
      movingFarmKeys.add(f.key);
    }
  }

  const newPoleX = banner.x + dx;
  const newPoleY = banner.y + dy;
  if (!isPointDryForBanner(ctx, newPoleX, newPoleY)) {
    return { ok: false, error: 'Destination Pole Banner position must be on dry land or beach sand.' };
  }

  // Temporarily unregister all moving colliders for clean obstacle validation
  const hadBannerCollider = !banner.isHidden;
  const unregisterAllMoving = () => {
    if (hadBannerCollider) {
      ctx.world.removeSolidCollider('totem', banner.id, banner.x, banner.y, banner.radius);
    }
    for (const w of movingWalls) {
      clearWallColliderCore(ctx, w.id, w.x, w.y, w.length);
    }
    for (const s of movingStructures) {
      unregisterStructureCollidersCore(ctx, s, { releaseBench: false });
    }
    for (const c of movingChests) {
      ctx.world.removeSolidCollider('chest', c.id, c.x, c.y, c.radius);
    }
  };
  const registerAllMoving = () => {
    if (hadBannerCollider) {
      ctx.world.addSolidCollider({
        kind: 'totem',
        id: banner.id,
        x: banner.x,
        y: banner.y,
        radius: banner.radius
      });
    }
    for (const w of movingWalls) {
      registerWallColliderCore(ctx, w);
    }
    for (const s of movingStructures) {
      ctx.registerStructureColliders(s);
    }
    for (const c of movingChests) {
      ctx.world.addSolidCollider({ kind: 'chest', id: c.id, x: c.x, y: c.y, radius: c.radius });
    }
  };

  unregisterAllMoving();
  let blockReason: string | null = null;

  if (ctx.world.overlapsAnySolid(newPoleX, newPoleY, banner.radius + 6)) {
    blockReason = 'Destination Pole Banner spot is blocked by an obstacle.';
  }

  if (!blockReason) {
    for (const s of movingStructures) {
      const nx = s.x + dx;
      const ny = s.y + dy;
      const ext = getStructureFootprintHalfExtents(s);
      const checkR = s.kind === 'wall_gate' ? 14 : Math.max(18, Math.min(ext.halfW, ext.halfH) - 10);
      const hitsEnv =
        s.kind === 'dock_hut'
          ? ctx.world.overlapsAnySolid(nx, ny, 64)
          : ctx.world.overlapsWaterOrMud(nx, ny, checkR) || ctx.world.overlapsAnySolid(nx, ny, checkR);
      if (hitsEnv) {
        blockReason = 'A structure in this outpost is blocked by trees, rocks, or water at destination.';
        break;
      }
      for (const other of ctx.placedStructures.values()) {
        if (movingStructIds.has(other.id)) continue;
        const oExt = getStructureFootprintHalfExtents(other);
        if (
          Math.abs(nx - other.x) < ext.halfW + oExt.halfW - 4 &&
          Math.abs(ny - other.y) < ext.halfH + oExt.halfH - 4
        ) {
          blockReason = 'Outpost structures overlap another building at destination.';
          break;
        }
      }
      if (blockReason) break;
    }
  }

  if (!blockReason) {
    for (const w of movingWalls) {
      const nx = w.x + dx;
      const ny = w.y + dy;
      const checkR = w.length <= CONFIG.WALL_1X1_LENGTH + 4 ? 14 : 18;
      if (ctx.world.overlapsWaterOrMud(nx, ny, checkR) || ctx.world.overlapsAnySolid(nx, ny, checkR)) {
        blockReason = 'A wall in this outpost is blocked by terrain or water at destination.';
        break;
      }
      for (const other of ctx.placedWalls.values()) {
        if (movingWallIds.has(other.id)) continue;
        if (Math.hypot(nx - other.x, ny - other.y) < 36) {
          blockReason = 'Outpost walls overlap existing walls at destination.';
          break;
        }
      }
      if (blockReason) break;
    }
  }

  if (!blockReason) {
    for (const c of movingChests) {
      const nx = c.x + dx;
      const ny = c.y + dy;
      if (ctx.world.overlapsWaterOrMud(nx, ny, c.radius) || ctx.world.overlapsAnySolid(nx, ny, 21)) {
        blockReason = 'A chest in this outpost is blocked by terrain or water at destination.';
        break;
      }
    }
  }

  if (!blockReason) {
    for (const f of movingFarmland) {
      const nx = f.gx + dx;
      const ny = f.gy + dy;
      const nKey = farmlandKey(nx, ny);
      if (
        !isStrictLandGrassPoint(nx, ny, ctx.world.size, 0.015) ||
        ctx.world.overlapsWaterOrMud(nx, ny, 16) ||
        ctx.world.overlapsAnySolid(nx, ny, 16) ||
        (!movingFarmKeys.has(nKey) && ctx.farmingService.tiles.has(nKey)) ||
        (!movingFloorKeys.has(nKey) && ctx.placedFloorTiles.has(nKey))
      ) {
        blockReason = 'Farmland inside this outpost must land on clear dry grass.';
        break;
      }
    }
  }

  if (blockReason) {
    registerAllMoving();
    return { ok: false, error: blockReason };
  }

  // Commit atomic shift across all outpost entities
  banner.x = newPoleX;
  banner.y = newPoleY;
  banner.claimX = newClaimX;
  banner.claimY = newClaimY;

  for (const w of movingWalls) {
    w.x += dx;
    w.y += dy;
  }
  for (const s of movingStructures) {
    s.x += dx;
    s.y += dy;
  }
  for (const c of movingChests) {
    c.x += dx;
    c.y += dy;
  }
  for (const t of movingTorches) {
    t.x += dx;
    t.y += dy;
  }

  const oldFloorKeys: Array<{ key: string; id: number }> = [];
  for (const ft of movingFloors) {
    oldFloorKeys.push({ key: ft.key, id: ft.id });
    ctx.placedFloorTiles.delete(ft.key);
  }
  for (const ft of movingFloors) {
    ft.gx += dx;
    ft.gy += dy;
    ft.key = farmlandKey(ft.gx, ft.gy);
    ctx.placedFloorTiles.set(ft.key, ft);
  }

  const oldFarmMeta: Array<{ key: string; gx: number; gy: number }> = [];
  for (const f of movingFarmland) {
    oldFarmMeta.push({ key: f.key, gx: f.gx, gy: f.gy });
    ctx.farmingService.tiles.delete(f.key);
  }
  for (const f of movingFarmland) {
    f.gx += dx;
    f.gy += dy;
    f.key = farmlandKey(f.gx, f.gy);
    ctx.farmingService.tiles.set(f.key, f);
  }

  registerAllMoving();
  clearRainforestBushesInPlot(ctx, newClaimX, newClaimY, sizeTiles, now);
  ctx.animalService.expelFromPlayerBases(ctx.placedTotems, ctx.placedStructures);
  ctx.markWorldStateDirty();

  // Emit authoritative roster updates for all shifted entities
  ctx.emitRosterEvent({
    type: 'TOTEM_PLACED',
    totem: ctx.totemService.serializeTotem(banner)
  });
  for (const w of movingWalls) {
    ctx.emitRosterEvent({ type: 'WALL_PLACED', wall: w });
  }
  for (const s of movingStructures) {
    ctx.emitRosterEvent({ type: 'STRUCTURE_PLACED', structure: s });
  }
  for (const c of movingChests) {
    ctx.emitRosterEvent({
      type: 'CHEST_PLACED',
      chest: {
        id: c.id,
        x: c.x,
        y: c.y,
        radius: c.radius,
        ...(c.variant ? { variant: c.variant } : {}),
        ...(typeof c.rotationQuarter === 'number' ? { rotationQuarter: c.rotationQuarter } : {}),
        ownerId: c.ownerId,
        ownerTribeId: c.ownerTribeId,
        signItemId: c.signItemId ?? null
      }
    });
  }
  for (const t of movingTorches) {
    ctx.emitRosterEvent({ type: 'TORCH_PLACED', torch: t });
  }
  for (const oldF of oldFloorKeys) {
    ctx.emitRosterEvent({ type: 'FLOOR_TILE_REMOVED', key: oldF.key, id: oldF.id });
  }
  for (const ft of movingFloors) {
    ctx.emitRosterEvent({ type: 'FLOOR_TILE_PLACED', tile: ft });
  }
  for (const oldFm of oldFarmMeta) {
    ctx.emitRosterEvent({
      type: 'FARMLAND_REMOVED',
      key: oldFm.key,
      gx: oldFm.gx,
      gy: oldFm.gy
    });
  }
  for (const f of movingFarmland) {
    ctx.emitRosterEvent({ type: 'FARMLAND_UPDATED', tile: f });
  }
  recomputeAndSyncStructuralBuildingsCore(ctx, { suppressCollapseVfx: true });

  const movedCount =
    movingWalls.length +
    movingStructures.length +
    movingChests.length +
    movingTorches.length +
    movingFloors.length +
    movingFarmland.length;
  return { ok: true, totem: banner, movedCount };
}
