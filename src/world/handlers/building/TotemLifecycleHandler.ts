import { CONFIG } from '../../../config/index.js';
import { collectRoofAgesForTotem } from '../../roofAgingHelper.js';
import type {
  ActiveWorldPlayer,
  BrokenTotemCollapseZone,
  WorldFarmlandTile,
  WorldFloorTile,
  WorldPirateBoat,
  WorldPlacedChest,
  WorldPlacedObsidianSpire,
  WorldPlacedStructure,
  WorldPlacedTorch,
  WorldPlacedTotem,
  WorldPlacedWall
} from '../../../models/types.js';
import type { BlueprintSlotSummary } from '../../BlueprintService.js';
import { findUndergroundPortalOverlappingSquare } from '../../underground/portalClearingsAndColliders.js';
import { packFloorTilesInTotemCore } from './BenchAndFloorHandler.js';
import { recomputeAndSyncStructuralBuildingsCore } from './StructuralBuildingDamageHandler.js';
import { isPlayerOnSurfaceLayer } from '../player/playerStateGuards.js';
import type { WorldRoomContext } from '../roomContext.js';

export function countPlayersAboardBoat(
  ctx: WorldRoomContext,
  boat: WorldPirateBoat
): number {
  let count = 0;
  for (const p of ctx.playersById.values()) {
    if (!p.isDead && p.aboardBoatId === boat.id) {
      count += 1;
    }
  }
  return count;
}

export function getVaultBoatStatus(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer
): {
  boats: WorldPirateBoat[];
  loadedBoatsCount: number;
  emptyLoadedBoatsCount: number;
  occupiedLoadedBoatsCount: number;
} {
  const boats: WorldPirateBoat[] = [];
  let emptyLoadedBoatsCount = 0;
  let occupiedLoadedBoatsCount = 0;

  for (const b of ctx.placedBoats.values()) {
    if (player.tribeId && !b.tribeId && b.ownerId === player.id) {
      b.tribeId = player.tribeId;
    }
    const matches = player.tribeId
      ? b.tribeId === player.tribeId
      : !b.tribeId && b.ownerId === player.id;
    if (!matches) continue;
    boats.push(b);
    if (countPlayersAboardBoat(ctx, b) === 0) {
      emptyLoadedBoatsCount += 1;
    } else {
      occupiedLoadedBoatsCount += 1;
    }
  }

  return {
    boats,
    loadedBoatsCount: boats.length,
    emptyLoadedBoatsCount,
    occupiedLoadedBoatsCount
  };
}

export function syncBoatBlueprintForOwner(
  ctx: WorldRoomContext,
  tribeId: string | null | undefined,
  ownerId: string
): void {
  if (tribeId) {
    syncTribeBlueprintToOnlineMembers(ctx, tribeId);
    return;
  }
  const owner = ctx.playersById.get(ownerId);
  if (owner) ctx.syncPlayerInventory(owner);
}

export function handleBlueprintRetrieveBoatCore(
  ctx: WorldRoomContext,
  playerId: string
): { ok: boolean; boatId?: number; storedCount?: number; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead || !isPlayerOnSurfaceLayer(player)) return { ok: false, error: 'Player not available.' };
  if (ctx.countPlayerItem(player, 'blueprint') < 1) {
    return { ok: false, error: 'Hold or carry a Base Blueprint to retrieve your Boat.' };
  }
  const now = Date.now();
  if (now < player.combatUntil) {
    return { ok: false, error: 'Cannot retrieve Boat during Combat Mode.' };
  }

  const vaultKey = player.tribeId || player.id;
  const cdRemMs = ctx.blueprintService.getBoatRetrieveCooldownRemainingMs(vaultKey, now);
  if (cdRemMs > 0) {
    const totalSec = Math.ceil(cdRemMs / 1000);
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return {
      ok: false,
      error: `Boat Retrieve is on cooldown (${mins}m ${String(secs).padStart(2, '0')}s remaining).`
    };
  }

  const boatStat = getVaultBoatStatus(ctx, player);
  if (boatStat.loadedBoatsCount === 0) {
    return { ok: false, error: 'No Boat is currently loaded on the water.' };
  }

  const hasTribePerm = player.tribeId ? ctx.tribeManager.hasBuildPermission(player) : true;
  const permittedBoats = hasTribePerm
    ? boatStat.boats
    : boatStat.boats.filter((b) => b.ownerId === player.id);
  if (permittedBoats.length === 0) {
    return {
      ok: false,
      error: 'Only Chief, High Chief, Chieftains, or the ship builder can retrieve Tribe Boats.'
    };
  }

  const emptyBoats = permittedBoats.filter((b) => countPlayersAboardBoat(ctx, b) === 0);
  if (emptyBoats.length === 0) {
    return {
      ok: false,
      error: 'Cannot retrieve Boat while players are still present on board!'
    };
  }

  const safeBoats = emptyBoats.filter((b) => now - b.lastDamagedAt >= CONFIG.COMBAT_MODE_MS);
  if (safeBoats.length === 0) {
    return { ok: false, error: 'Cannot retrieve Boat while it is taking damage in combat.' };
  }

  safeBoats.sort((a, b) => {
    const aOwn = a.ownerId === player.id ? 0 : 1;
    const bOwn = b.ownerId === player.id ? 0 : 1;
    if (aOwn !== bOwn) return aOwn - bOwn;
    return Math.hypot(a.x - player.x, a.y - player.y) - Math.hypot(b.x - player.x, b.y - player.y);
  });

  const targetBoat = safeBoats[0];
  ctx.placedBoats.delete(targetBoat.id);
  ctx.emitRosterEvent({ type: 'BOAT_REMOVED', id: targetBoat.id });

  const remainingLoaded = boatStat.loadedBoatsCount - 1;
  const curStored = ctx.blueprintService.getStoredBuildCount(vaultKey, 'pirate_boat');
  let nextCount = curStored;
  if (remainingLoaded + curStored < CONFIG.MAX_PIRATE_BOATS_PER_TRIBE) {
    nextCount = ctx.blueprintService.addStoredBuild(vaultKey, 'pirate_boat', 1, {
      hp: targetBoat.hp,
      maxHp: targetBoat.maxHp
    });
  }
  ctx.blueprintService.recordBoatRetrieveTimestamp(vaultKey, now);
  syncBoatBlueprintForOwner(ctx, player.tribeId, player.id);
  ctx.emitPlayerEvent(player.id, {
    type: 'ACTION_NOTICE',
    message: `Retrieved Boat into Blueprint (${nextCount}x stored · 3:00 cooldown)`
  });
  return { ok: true, boatId: targetBoat.id, storedCount: nextCount };
}

function circleIntersectsSquare(
  cx: number,
  cy: number,
  radius: number,
  sqX: number,
  sqY: number,
  halfPx: number
): boolean {
  const nx = Math.max(sqX - halfPx, Math.min(cx, sqX + halfPx));
  const ny = Math.max(sqY - halfPx, Math.min(cy, sqY + halfPx));
  const dx = cx - nx;
  const dy = cy - ny;
  return dx * dx + dy * dy < radius * radius;
}

export function syncTribeBlueprintToOnlineMembers(
  ctx: WorldRoomContext,
  tribeId: string | null | undefined
): void {
  if (!tribeId) return;
  for (const p of ctx.playersById.values()) {
    if (p.tribeId === tribeId) {
      ctx.syncPlayerInventory(p);
    }
  }
}

export function findActiveCollapseZoneForPlayer(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer,
  now = Date.now()
): BrokenTotemCollapseZone | null {
  for (const z of ctx.brokenTotemZones.values()) {
    if (now >= z.expiresAt) continue;
    if ((player.tribeId && z.tribeId === player.tribeId) || (!player.tribeId && z.ownerId === player.id)) {
      return z;
    }
  }
  return null;
}

export function getBlueprintSummaryForPlayerCore(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer,
  now = Date.now()
): BlueprintSlotSummary {
  const vaultKey = player.tribeId || player.id;
  const canBuildOrLoad = Boolean(player.tribeId && ctx.tribeManager.hasBuildPermission(player));
  const hasStandingOrDormantTotem = Boolean(
    (player.tribeId &&
      ctx.totemService.findTotemForTribe(player.tribeId, ctx.placedTotems.values())) ||
      ctx.totemService.findTotemForOwner(player.id, ctx.placedTotems.values())
  );
  const hasTotemItemInInv = ctx.countPlayerItem(player, 'tribe_totem') > 0;
  const hasActiveCollapseZone = Boolean(findActiveCollapseZoneForPlayer(ctx, player, now));
  const boatStat = getVaultBoatStatus(ctx, player);

  const summary = ctx.blueprintService.getSummary(player, now, {
    vaultKey,
    canBuildOrLoad,
    hasStandingOrDormantTotem,
    hasTotemItemInInv,
    hasActiveCollapseZone,
    loadedBoatsCount: boatStat.loadedBoatsCount,
    emptyLoadedBoatsCount: boatStat.emptyLoadedBoatsCount,
    occupiedLoadedBoatsCount: boatStat.occupiedLoadedBoatsCount
  });
  if (player.isAdmin && player.hasAdminTank) {
    const tankCount = ctx.adminTankService.getAdminBlueprintCount(player.id);
    if (tankCount > 0) {
      summary.storedBuilds = { ...summary.storedBuilds, m1_abrams_tank: tankCount };
    }
  }
  if (player.isAdmin && player.hasAdminViper) {
    const viperCount = ctx.adminViperService.getAdminBlueprintCount(player.id);
    if (viperCount > 0) {
      summary.storedBuilds = { ...summary.storedBuilds, ah1z_viper: viperCount };
    }
  }
  if (player.isAdmin && player.hasAdminMagmaSpire) {
    const magmaCount = ctx.adminObsidianSpireService.getAdminBlueprintCount(player.id, 'magma');
    if (magmaCount > 0) {
      summary.storedBuilds = { ...summary.storedBuilds, admin_magma_spire: magmaCount };
    }
  }
  if (player.isAdmin && player.hasAdminElectricSpire) {
    const elecCount = ctx.adminObsidianSpireService.getAdminBlueprintCount(player.id, 'electric');
    if (elecCount > 0) {
      summary.storedBuilds = { ...summary.storedBuilds, admin_electric_spire: elecCount };
    }
  }
  return summary;
}

export function syncStandingBaseAutosaveCore(
  ctx: WorldRoomContext,
  keyOrOwnerId: string | null | undefined,
  now = Date.now()
): void {
  if (!keyOrOwnerId) return;
  let totem = ctx.totemService.findTotemForTribe(keyOrOwnerId, ctx.placedTotems.values());
  if (!totem) {
    const p = ctx.playersById.get(keyOrOwnerId);
    if (p?.tribeId) {
      totem = ctx.totemService.findTotemForTribe(p.tribeId, ctx.placedTotems.values());
    }
  }
  if (!totem) {
    totem = ctx.totemService.findTotemForOwner(keyOrOwnerId, ctx.placedTotems.values());
  }
  if (!totem) return;

  const vaultKey = totem.tribeId || totem.dormantOwnerId || totem.ownerId;
  const matchOwnerOrTribe = (entOwnerId: string, entTribeId: string | null | undefined): boolean => {
    if (totem!.tribeId) return entTribeId === totem!.tribeId;
    return !entTribeId && entOwnerId === vaultKey;
  };

  const walls: WorldPlacedWall[] = [];
  for (const w of ctx.placedWalls.values()) {
    if (!matchOwnerOrTribe(w.ownerId, w.tribeId)) continue;
    if (!ctx.totemService.isPointInsideTotem(totem, w.x, w.y, -4)) continue;
    walls.push(w);
  }

  const structures: WorldPlacedStructure[] = [];
  for (const s of ctx.placedStructures.values()) {
    if (!matchOwnerOrTribe(s.ownerId, s.tribeId)) continue;
    if (!ctx.totemService.isPointInsideTotem(totem, s.x, s.y, -4)) continue;
    structures.push(s);
  }

  const chests: WorldPlacedChest[] = [];
  for (const c of ctx.placedChests.values()) {
    if (!matchOwnerOrTribe(c.ownerId, c.ownerTribeId)) continue;
    if (!ctx.totemService.isPointInsideTotem(totem, c.x, c.y, -4)) continue;
    chests.push(c);
  }

  const torches: WorldPlacedTorch[] = [];
  for (const t of ctx.placedTorches.values()) {
    if (!matchOwnerOrTribe(t.ownerId, t.ownerTribeId)) continue;
    if (!ctx.totemService.isPointInsideTotem(totem, t.x, t.y, -4)) continue;
    torches.push(t);
  }

  const farmland: WorldFarmlandTile[] = [];
  for (const f of ctx.farmingService.tiles.values()) {
    if (!matchOwnerOrTribe(f.ownerId, f.tribeId)) continue;
    if (!ctx.totemService.isPointInsideTotem(totem, f.gx, f.gy, -4)) continue;
    farmland.push(f);
  }

  const floorTiles: WorldFloorTile[] = [];
  for (const ft of ctx.placedFloorTiles.values()) {
    if (!matchOwnerOrTribe(ft.ownerId, ft.tribeId)) continue;
    if (!ctx.totemService.isPointInsideTotem(totem, ft.gx, ft.gy, -4)) continue;
    floorTiles.push(ft);
  }

  const obsidianSpires: WorldPlacedObsidianSpire[] = [];
  for (const sp of ctx.placedObsidianSpires.values()) {
    if (!matchOwnerOrTribe(sp.ownerId, sp.tribeId)) continue;
    if (!ctx.totemService.isPointInsideTotem(totem, sp.x, sp.y, -16)) continue;
    obsidianSpires.push(sp);
  }

  ctx.blueprintService.saveSlot({
    ownerId: vaultKey,
    totem,
    walls,
    structures,
    chests,
    torches,
    farmland,
    floorTiles,
    obsidianSpires,
    roofAges: collectRoofAgesForTotem(ctx, totem),
    now
  });

  if (totem.tribeId) {
    syncTribeBlueprintToOnlineMembers(ctx, totem.tribeId);
  } else {
    const onlineOwner = ctx.playersById.get(vaultKey);
    if (onlineOwner) ctx.syncPlayerInventory(onlineOwner);
  }
}

export function findTerritoryObstructionCore(
  ctx: WorldRoomContext,
  cx: number,
  cy: number,
  halfPx: number
): string | null {
  // Natural trees, rocks, and bushes do NOT block Load Base; any node colliding with a
  // deployed structure, wall, chest, torch, totem, farmland, or floor tile is auto-cleared.
  // Check permanent water hazards first so players are never told to clear logs over a lake.
  for (let i = 0; i < ctx.world.lakes.length; i++) {
    const lk = ctx.world.lakes[i];
    if (circleIntersectsSquare(lk.x, lk.y, lk.outerRadius, cx, cy, halfPx)) return 'water';
  }
  for (let i = 0; i < ctx.world.ponds.length; i++) {
    const pd = ctx.world.ponds[i];
    if (circleIntersectsSquare(pd.x, pd.y, pd.radius, cx, cy, halfPx)) return 'water';
  }
  for (let i = 0; i < ctx.world.mudPatches.length; i++) {
    const md = ctx.world.mudPatches[i];
    if (circleIntersectsSquare(md.x, md.y, md.radius * 0.72, cx, cy, halfPx)) return 'mud';
  }
  for (let i = 0; i < ctx.world.fallenLogs.length; i++) {
    const l = ctx.world.fallenLogs[i];
    if (circleIntersectsSquare(l.x, l.y, l.coreRadius, cx, cy, halfPx)) return 'fallen logs';
  }
  if (ctx.world.overlapsTallgrassRect(cx, cy, halfPx, halfPx, 12)) {
    return 'tallgrass';
  }
  const portalHit = findUndergroundPortalOverlappingSquare(cx, cy, halfPx, ctx.world.seed, ctx.world.size);
  if (portalHit === 'cave') return 'a Cave Entrance';
  if (portalHit === 'mineshaft') return 'a Ruined Mineshaft';
  for (const w of ctx.placedWalls.values()) {
    if (Math.abs(w.x - cx) <= halfPx + 8 && Math.abs(w.y - cy) <= halfPx + 8) return 'existing builds';
  }
  for (const s of ctx.placedStructures.values()) {
    const sHalfW = (s.tilesW * CONFIG.BUILD_GRID_SIZE) / 2;
    const sHalfH = (s.tilesH * CONFIG.BUILD_GRID_SIZE) / 2;
    if (Math.abs(s.x - cx) < halfPx + sHalfW && Math.abs(s.y - cy) < halfPx + sHalfH) {
      return 'existing builds';
    }
  }
  for (const c of ctx.placedChests.values()) {
    if (circleIntersectsSquare(c.x, c.y, c.radius, cx, cy, halfPx)) return 'existing chests';
  }
  for (const t of ctx.placedTotems.values()) {
    if (circleIntersectsSquare(t.x, t.y, t.radius, cx, cy, halfPx)) return 'another Totem';
  }
  for (const sp of ctx.placedObsidianSpires.values()) {
    if (Math.abs(sp.x - cx) < halfPx + 64 && Math.abs(sp.y - cy) < halfPx + 64) return 'existing builds';
  }
  return null;
}

/**
 * Auto-saves all standing Tribe builds + Chest contents into the Tribe Totem Vault (`tribeId`)
 * and vanishes them cleanly from the map after 15 minutes with 0 members online.
 * Preserves the permanent Tribe and its member roster.
 */
export function packAndVanishTribeBaseCore(
  ctx: WorldRoomContext,
  tribeId: string,
  now = Date.now()
): boolean {
  const totem = ctx.totemService.findTotemForTribe(tribeId, ctx.placedTotems.values());
  if (!totem) return false;

  syncStandingBaseAutosaveCore(ctx, tribeId, now);

  ctx.placedTotems.delete(totem.id);
  ctx.world.removeSolidCollider('totem', totem.id, totem.x, totem.y, totem.radius);

  const wallIds: number[] = [];
  for (const w of Array.from(ctx.placedWalls.values())) {
    if (w.tribeId === tribeId && ctx.totemService.isPointInsideTotem(totem, w.x, w.y, -4)) {
      const halfW = w.orientation === 'h' ? w.length / 2 : w.thickness / 2;
      const halfH = w.orientation === 'h' ? w.thickness / 2 : w.length / 2;
      ctx.placedWalls.delete(w.id);
      ctx.world.removeBoxCollider('wall', w.id, w.x, w.y, halfW, halfH);
      wallIds.push(w.id);
    }
  }
  const structureIds: number[] = [];
  for (const s of Array.from(ctx.placedStructures.values())) {
    if (s.tribeId === tribeId && ctx.totemService.isPointInsideTotem(totem, s.x, s.y, -4)) {
      ctx.removeStructureEntity(s);
      structureIds.push(s.id);
    }
  }
  const chestIds: number[] = [];
  for (const c of Array.from(ctx.placedChests.values())) {
    if (c.ownerTribeId === tribeId && ctx.totemService.isPointInsideTotem(totem, c.x, c.y, -4)) {
      ctx.placedChests.delete(c.id);
      ctx.world.removeSolidCollider('chest', c.id, c.x, c.y, c.radius);
      chestIds.push(c.id);
    }
  }
  const torchIds: number[] = [];
  for (const t of Array.from(ctx.placedTorches.values())) {
    if (t.ownerTribeId === tribeId && ctx.totemService.isPointInsideTotem(totem, t.x, t.y, -4)) {
      ctx.placedTorches.delete(t.id);
      torchIds.push(t.id);
    }
  }
  packFloorTilesInTotemCore(ctx, totem, tribeId);
  recomputeAndSyncStructuralBuildingsCore(ctx);
  for (const sp of Array.from(ctx.placedObsidianSpires.values())) {
    if (sp.tribeId === tribeId && ctx.totemService.isPointInsideTotem(totem, sp.x, sp.y, -16)) {
      ctx.adminObsidianSpireService.removeSpireEntity(ctx, sp);
    }
  }
  if (
    ctx.farmingService.purgeInTotem(
      (_ownerId, entTribeId) => entTribeId === tribeId,
      (gx, gy) => ctx.totemService.isPointInsideTotem(totem, gx, gy, -4)
    )
  ) {
    ctx.emitRosterEvent({ type: 'FARMLAND_SYNC', farmland: ctx.farmingService.serializeAll() });
  }

  ctx.emitRosterEvent({
    type: 'BLUEPRINT_BASE_PACKED',
    totemId: totem.id,
    wallIds,
    structureIds,
    chestIds,
    torchIds
  });
  return true;
}

export function startBrokenTotemCollapseCore(
  ctx: WorldRoomContext,
  totem: WorldPlacedTotem,
  now = Date.now()
): void {
  const zoneKey = totem.tribeId || `owner:${totem.ownerId}`;
  const vaultKey = totem.tribeId || totem.ownerId;
  const zone: BrokenTotemCollapseZone = {
    id: totem.id,
    tribeId: totem.tribeId || '',
    tribeTag: totem.tribeTag,
    ownerId: totem.ownerId,
    x: typeof totem.claimX === 'number' ? totem.claimX : totem.x,
    y: typeof totem.claimY === 'number' ? totem.claimY : totem.y,
    sizeTiles: totem.sizeTiles,
    expiresAt: now + CONFIG.BROKEN_TOTEM_COLLAPSE_MS
  };
  ctx.blueprintService.clearSlot(vaultKey);
  ctx.brokenTotemZones.set(zoneKey, zone);

  ctx.emitRosterEvent({
    type: 'TOTEM_COLLAPSE_SYNC',
    zones: Array.from(ctx.brokenTotemZones.values())
  });

  if (totem.tribeId) {
    for (const p of ctx.playersById.values()) {
      if (p.tribeId !== totem.tribeId) continue;
      ctx.syncPlayerInventory(p);
      ctx.emitPlayerEvent(p.id, {
        type: 'ACTION_NOTICE',
        message: `Your Tribe Totem was broken! Chief, High Chief, or Chieftain must place a replacement Totem inside your ${zone.sizeTiles}x${zone.sizeTiles} territory within 3:00!`
      });
    }
  } else {
    const owner = ctx.playersById.get(totem.ownerId);
    if (owner) {
      ctx.syncPlayerInventory(owner);
      ctx.emitPlayerEvent(owner.id, {
        type: 'ACTION_NOTICE',
        message: `Your Tribe Totem was broken! Place a new Totem inside your ${zone.sizeTiles}x${zone.sizeTiles} territory within 3:00 or all builds and Chests will be destroyed!`
      });
    }
  }
}

export function stepDormantTotemsAndCollapseZonesCore(
  ctx: WorldRoomContext,
  now = Date.now()
): boolean {
  let changed = false;

  // 1. 15-Minute All-Members-Offline Unbreakable Totem Countdown
  for (const totem of Array.from(ctx.placedTotems.values())) {
    if (!totem.dormantExpiresAt) continue;

    if (totem.tribeId && !ctx.tribeManager.isAllMembersOffline(totem.tribeId, ctx.playersById)) {
      totem.dormantExpiresAt = null;
      totem.dormantOwnerId = null;
      ctx.emitRosterEvent({
        type: 'TOTEM_UPDATED',
        totem: ctx.totemService.serializeTotem(totem)
      });
      changed = true;
      continue;
    }

    if (now >= totem.dormantExpiresAt) {
      if (totem.kind === 'banner') {
        totem.dormantExpiresAt = null;
        totem.dormantOwnerId = null;
        ctx.emitRosterEvent({
          type: 'TOTEM_UPDATED',
          totem: ctx.totemService.serializeTotem(totem)
        });
        changed = true;
        continue;
      }
      if (totem.tribeId) {
        if (packAndVanishTribeBaseCore(ctx, totem.tribeId, now)) {
          changed = true;
        }
      } else {
        const ownerId = totem.dormantOwnerId || totem.ownerId;
        syncStandingBaseAutosaveCore(ctx, ownerId, now);
        ctx.placedTotems.delete(totem.id);
        ctx.world.removeSolidCollider('totem', totem.id, totem.x, totem.y, totem.radius);
        for (const sp of Array.from(ctx.placedObsidianSpires.values())) {
          if (!sp.tribeId && sp.ownerId === ownerId && ctx.totemService.isPointInsideTotem(totem, sp.x, sp.y, -16)) {
            ctx.adminObsidianSpireService.removeSpireEntity(ctx, sp);
          }
        }
        if (
          ctx.farmingService.purgeInTotem(
            (entOwnerId, entTribeId) => !entTribeId && entOwnerId === ownerId,
            (gx, gy) => ctx.totemService.isPointInsideTotem(totem, gx, gy, -4)
          )
        ) {
          ctx.emitRosterEvent({ type: 'FARMLAND_SYNC', farmland: ctx.farmingService.serializeAll() });
        }
        ctx.emitRosterEvent({
          type: 'BLUEPRINT_BASE_PACKED',
          totemId: totem.id,
          wallIds: [],
          structureIds: [],
          chestIds: [],
          torchIds: []
        });
        changed = true;
      }
    }
  }

  // 2. 3-Minute Broken-Totem Collapse Expiry -> permanently destroy ALL builds + Chests + Chest items
  let collapseRemoved = false;
  for (const [key, zone] of Array.from(ctx.brokenTotemZones.entries())) {
    if (now < zone.expiresAt) continue;
    ctx.brokenTotemZones.delete(key);
    collapseRemoved = true;
    changed = true;

    const halfPx = (zone.sizeTiles * CONFIG.BUILD_GRID_SIZE) / 2 + 4;
    const inZone = (x: number, y: number) =>
      Math.abs(x - zone.x) <= halfPx && Math.abs(y - zone.y) <= halfPx;
    const belongs = (entOwnerId: string, entTribeId: string | null | undefined) =>
      entOwnerId === zone.ownerId || Boolean(zone.tribeId && entTribeId === zone.tribeId);

    for (const w of Array.from(ctx.placedWalls.values())) {
      if (belongs(w.ownerId, w.tribeId) && inZone(w.x, w.y)) {
        const halfW = w.orientation === 'h' ? w.length / 2 : w.thickness / 2;
        const halfH = w.orientation === 'h' ? w.thickness / 2 : w.length / 2;
        ctx.placedWalls.delete(w.id);
        ctx.world.removeBoxCollider('wall', w.id, w.x, w.y, halfW, halfH);
        ctx.emitRosterEvent({ type: 'WALL_HIT', id: w.id, hp: 0, maxHp: w.maxHp, destroyed: true });
      }
    }
    for (const s of Array.from(ctx.placedStructures.values())) {
      if (belongs(s.ownerId, s.tribeId) && inZone(s.x, s.y)) {
        ctx.removeStructureEntity(s);
        ctx.emitRosterEvent({
          type: 'STRUCTURE_HIT',
          id: s.id,
          hp: 0,
          maxHp: s.maxHp,
          destroyed: true
        });
      }
    }
    for (const c of Array.from(ctx.placedChests.values())) {
      if (belongs(c.ownerId, c.ownerTribeId) && inZone(c.x, c.y)) {
        c.slots.fill(null);
        ctx.placedChests.delete(c.id);
        ctx.world.removeSolidCollider('chest', c.id, c.x, c.y, c.radius);
        ctx.emitRosterEvent({ type: 'CHEST_REMOVED', id: c.id });
      }
    }
    for (const t of Array.from(ctx.placedTorches.values())) {
      if (belongs(t.ownerId, t.ownerTribeId) && inZone(t.x, t.y)) {
        ctx.placedTorches.delete(t.id);
        ctx.emitRosterEvent({ type: 'TORCH_REMOVED', id: t.id });
      }
    }
    let removedAnyFloor = false;
    for (const [k, ft] of Array.from(ctx.placedFloorTiles.entries())) {
      if (belongs(ft.ownerId, ft.tribeId) && inZone(ft.gx, ft.gy)) {
        ctx.placedFloorTiles.delete(k);
        removedAnyFloor = true;
      }
    }
    if (removedAnyFloor) {
      ctx.emitRosterEvent({ type: 'FLOOR_TILES_SYNC', floorTiles: Array.from(ctx.placedFloorTiles.values()) });
    }
    if (ctx.farmingService.purgeInTotem((oid, tid) => belongs(oid, tid), (gx, gy) => inZone(gx, gy))) {
      ctx.emitRosterEvent({ type: 'FARMLAND_SYNC', farmland: ctx.farmingService.serializeAll() });
    }

    ctx.blueprintService.clearSlot(zone.tribeId || zone.ownerId);
    if (zone.tribeId) {
      for (const p of ctx.playersById.values()) {
        if (p.tribeId !== zone.tribeId) continue;
        ctx.syncPlayerInventory(p);
        ctx.emitPlayerEvent(p.id, {
          type: 'ACTION_NOTICE',
          message: '3:00 expired without a replacement Totem — all territory builds and Chests were destroyed!'
        });
      }
    } else {
      const onlineOwner = ctx.playersById.get(zone.ownerId);
      if (onlineOwner) {
        ctx.syncPlayerInventory(onlineOwner);
        ctx.emitPlayerEvent(onlineOwner.id, {
          type: 'ACTION_NOTICE',
          message: '3:00 expired without a replacement Totem — all territory builds and Chests were destroyed!'
        });
      }
    }
  }

  if (collapseRemoved) {
    recomputeAndSyncStructuralBuildingsCore(ctx);
    ctx.emitRosterEvent({
      type: 'TOTEM_COLLAPSE_SYNC',
      zones: Array.from(ctx.brokenTotemZones.values())
    });
  }
  if (changed) {
    ctx.markWorldStateDirty();
  }
  return changed;
}
