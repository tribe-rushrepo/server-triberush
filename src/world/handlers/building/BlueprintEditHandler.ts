import { CONFIG } from '../../../config/index.js';
import { getItemDef, isBlueprintOnlyPlaceable } from '../../../data/items/index.js';
import type {
  BlueprintPlacementMode,
  BlueprintTargetKind,
  ItemId,
  RotationQuarter,
  WallOrientation,
  WorldPlacedChest,
  WorldPlacedStructure,
  WorldPlacedTorch,
  WorldPlacedTotem,
  WorldPlacedWall
} from '../../../models/types.js';
import { placeBuildableEntityCore } from './BuildingHandler.js';
import {
  canStructureCoexistInsideBoxHut,
  doesChestOverlapAnyStructure,
  doesStructureOverlapAnyWall,
  doesWallOverlapAnyStructure,
  getStructureFootprintHalfExtents
} from './BoxHutInteriorHelper.js';
import { findFloorTileByIdCore, getEffectiveStructureTiles } from './BenchAndFloorHandler.js';
import { unregisterStructureCollidersCore } from './buildingLimitHelper.js';
import { isPlayerOnSurfaceLayer } from '../player/playerStateGuards.js';
import { removePoleBannerCore } from './PoleBannerHandler.js';
import {
  countPlayersAboardBoat,
  getVaultBoatStatus,
  syncBoatBlueprintForOwner,
  syncTribeBlueprintToOnlineMembers
} from './TotemLifecycleHandler.js';
import { snapGridLine, snapTileCenter, type WorldRoomContext } from '../roomContext.js';

export function handleBlueprintPlaceBuildCore(
  ctx: WorldRoomContext,
  playerId: string,
  itemId: ItemId,
  targetX: number,
  targetY: number,
  orientation?: WallOrientation,
  rotationQuarter?: RotationQuarter,
  placementMode?: BlueprintPlacementMode
): {
  ok: boolean;
  usedStored?: boolean;
  chest?: WorldPlacedChest;
  torch?: WorldPlacedTorch;
  wall?: WorldPlacedWall;
  totem?: WorldPlacedTotem;
  structure?: WorldPlacedStructure;
  error?: string;
} {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };
  if (!isPlayerOnSurfaceLayer(player)) return { ok: false, error: 'Structures can only be built on the surface.' };
  if (ctx.countPlayerItem(player, 'blueprint') < 1) {
    return { ok: false, error: 'Hold a Base Blueprint to build structures.' };
  }
  const itemDef = getItemDef(itemId);
  if (!itemDef || !isBlueprintOnlyPlaceable(itemDef) || itemDef.adminOnlyVehicle) {
    return { ok: false, error: 'Invalid buildable item.' };
  }
  if (itemDef.inDevelopment) return { ok: false, error: `${itemDef.name} is currently In Development.` };

  const requiresTotem =
    itemDef.placeable.requiresTotem !== false &&
    itemDef.id !== 'tribe_totem' &&
    itemDef.id !== 'pole_banner';
  if (requiresTotem || itemDef.id === 'tribe_totem' || itemDef.id === 'pole_banner') {
    if (!player.tribeId) return { ok: false, error: 'Create or join a Tribe before building on the Blueprint.' };
    if (!ctx.tribeManager.hasBuildPermission(player)) return { ok: false, error: 'Only the Chief, High Chief, or Chieftains can build on the Blueprint.' };
  }

  const vaultKey = player.tribeId || player.id;
  const storedCount = ctx.blueprintService.getStoredBuildCount(vaultKey, itemDef.id);
  if (placementMode === 'stored' && storedCount <= 0) return { ok: false, error: 'No stored copies left in Blueprint Vault.' };
  const useStored = placementMode === 'craft' ? false : storedCount > 0;

  if (itemDef.id === 'pirate_boat') {
    const boatStat = getVaultBoatStatus(ctx, player);
    if (!useStored && boatStat.loadedBoatsCount + storedCount >= CONFIG.MAX_PIRATE_BOATS_PER_TRIBE) {
      return {
        ok: false,
        error: `Maximum ${CONFIG.MAX_PIRATE_BOATS_PER_TRIBE} Boats can be crafted per Tribe (${CONFIG.MAX_PIRATE_BOATS_PER_TRIBE}/${CONFIG.MAX_PIRATE_BOATS_PER_TRIBE}). Retrieve or use a stored boat instead.`
      };
    }
    if (useStored && boatStat.loadedBoatsCount >= CONFIG.MAX_PIRATE_BOATS_PER_TRIBE) {
      return {
        ok: false,
        error: `All ${CONFIG.MAX_PIRATE_BOATS_PER_TRIBE} Tribe Boats are already loaded on the water.`
      };
    }
  }

  if (itemDef.id === 'tribe_totem' && !useStored) {
    const bpSummary = ctx.getBlueprintSummaryForPlayer(player);
    if (!bpSummary.totemAvailableToCraft) {
      return {
        ok: false,
        error: 'Your Tribe already has a Totem placed or saved. Load Base instead.'
      };
    }
  }

  if (!useStored) {
    const recipe = itemDef.recipe;
    if (!recipe) return { ok: false, error: 'This structure has no build recipe.' };
    for (const cost of recipe.costs) {
      if (ctx.countPlayerItem(player, cost.itemId) < cost.count) {
        const costDef = getItemDef(cost.itemId);
        return {
          ok: false,
          error: `Need ${cost.count} ${costDef ? costDef.name : cost.itemId} to build ${itemDef.name}.`
        };
      }
    }
  }

  const res = placeBuildableEntityCore(
    ctx,
    player,
    itemDef,
    targetX,
    targetY,
    orientation,
    rotationQuarter,
    () => {
      if (useStored) {
        return ctx.blueprintService.consumeStoredBuildWithHp(vaultKey, itemDef.id).initialHp;
      } else if (itemDef.recipe) {
        for (const cost of itemDef.recipe.costs) {
          ctx.deductPlayerItem(player, cost.itemId, cost.count);
        }
      }
      return undefined;
    }
  );

  if (!res.ok) return { ok: false, error: res.error };
  if (player.tribeId) {
    syncTribeBlueprintToOnlineMembers(ctx, player.tribeId);
  } else {
    ctx.syncPlayerInventory(player);
  }
  return {
    ok: true,
    usedStored: useStored,
    chest: res.chest,
    torch: res.torch,
    wall: res.wall,
    totem: res.totem,
    structure: res.structure
  };
}

export function handleBlueprintRemoveEntityCore(
  ctx: WorldRoomContext,
  playerId: string,
  targetKind: BlueprintTargetKind,
  targetId: number
): { ok: boolean; storedItemId?: ItemId; storedCount?: number; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };
  if (!isPlayerOnSurfaceLayer(player)) return { ok: false, error: 'Return to the surface to remove structures.' };
  if (ctx.countPlayerItem(player, 'blueprint') < 1) {
    return { ok: false, error: 'Hold a Base Blueprint to remove structures.' };
  }
  const nowRm = Date.now();
  if (nowRm < player.combatUntil) {
    return { ok: false, error: 'Cannot remove structures during Combat Mode.' };
  }
  const maxRmDist = 360;

  let mappedItemId: ItemId | null = null;
  let storedDamagedHp: { hp: number; maxHp: number } | undefined;
  let entityX = player.x;
  let entityY = player.y;
  let label = 'Build';

  if (targetKind === 'wall') {
    const wall = ctx.placedWalls.get(targetId);
    if (!wall) return { ok: false, error: 'Wall not found.' };
    if (!ctx.canTribeManageEntity(player, wall.ownerId, wall.tribeId)) {
      return {
        ok: false,
        error: 'Only the Tribe Host or members with Build Permission can remove this wall.'
      };
    }
    if (Math.hypot(wall.x - player.x, wall.y - player.y) > maxRmDist) return { ok: false, error: 'Walk closer to remove this wall.' };
    if (wall.lastDamagedAt > 0 && nowRm - wall.lastDamagedAt < CONFIG.BLUEPRINT_RAID_LOCK_MS) return { ok: false, error: 'Raid Lock active: wall took damage within the last 60s.' };
    const halfW = wall.orientation === 'h' ? wall.length / 2 : wall.thickness / 2;
    const halfH = wall.orientation === 'h' ? wall.thickness / 2 : wall.length / 2;
    ctx.placedWalls.delete(wall.id);
    ctx.world.removeBoxCollider('wall', wall.id, wall.x, wall.y, halfW, halfH);
    ctx.emitRosterEvent({
      type: 'WALL_HIT',
      id: wall.id,
      hp: 0,
      maxHp: wall.maxHp,
      destroyed: true
    });
    const is1x1Wall = wall.length <= CONFIG.WALL_1X1_LENGTH + 4;
    const isStoneWall = wall.wallTier === 'stone';
    mappedItemId = isStoneWall
      ? is1x1Wall ? 'stone_wall_1x1' : 'stone_wall'
      : is1x1Wall ? 'wooden_wall_1x1' : 'wooden_wall';
    storedDamagedHp = { hp: wall.hp, maxHp: wall.maxHp };
    entityX = wall.x;
    entityY = wall.y;
    label = isStoneWall
      ? is1x1Wall ? 'Stone Wall (1x1)' : 'Stone Wall'
      : is1x1Wall ? 'Wooden Wall (1x1)' : 'Wooden Wall';
  } else if (targetKind === 'structure') {
    const s = ctx.placedStructures.get(targetId);
    if (!s) return { ok: false, error: 'Structure not found.' };
    if (!ctx.canTribeManageEntity(player, s.ownerId, s.tribeId)) {
      return {
        ok: false,
        error: 'Only the Tribe Host or members with Build Permission can remove this structure.'
      };
    }
    if (Math.hypot(s.x - player.x, s.y - player.y) > (s.kind === 'townhall' ? 440 : maxRmDist)) return { ok: false, error: 'Walk closer to remove this structure.' };
    if (s.lastDamagedAt > 0 && nowRm - s.lastDamagedAt < CONFIG.BLUEPRINT_RAID_LOCK_MS) return { ok: false, error: 'Raid Lock active: structure took damage within the last 60s.' };
    if (s.kind === 'haybale' && s.hp < s.maxHp) {
      return { ok: false, error: 'Cannot pick up a damaged Haybale.' };
    }
    ctx.removeStructureEntity(s);
    ctx.emitRosterEvent({
      type: 'STRUCTURE_HIT',
      id: s.id,
      hp: 0,
      maxHp: s.maxHp,
      destroyed: true
    });
    mappedItemId = s.kind;
    storedDamagedHp = { hp: s.hp, maxHp: s.maxHp };
    entityX = s.x;
    entityY = s.y;
    label =
      s.kind === 'dock_hut' ? 'Coastal Dock & Hut'
        : s.kind === 'hut' ? 'Circular Hut'
        : s.kind === 'hut_box' ? 'Timber Box Hut'
        : s.kind === 'townhall' ? 'Townhall'
        : s.kind === 'bench_chair' ? 'Bench Chair'
        : s.kind === 'windmill' ? 'Grain Windmill'
        : s.kind === 'composter' ? 'Oak Composter'
        : s.kind === 'wall_gate' ? 'Wooden Wall Gate'
        : s.kind === 'water_wheel' ? 'Water Wheel'
        : s.kind === 'well_water' ? 'Well Water'
        : s.kind === 'haybale' ? 'Haybale'
        : s.kind === 'watchtower' ? 'Wooden Watchtower'
        : s.kind === 'furnace' ? 'Stone Furnace'
        : s.kind === 'cooking_pot' ? 'Cooking Pot' : 'Campfire';
  } else if (targetKind === 'chest') {
    const chest = ctx.placedChests.get(targetId);
    if (!chest) return { ok: false, error: 'Chest not found.' };
    if (!ctx.canTribeManageEntity(player, chest.ownerId, chest.ownerTribeId)) {
      return {
        ok: false,
        error: 'Only the Tribe Host or members with Build Permission can remove this chest.'
      };
    }
    if (Math.hypot(chest.x - player.x, chest.y - player.y) > maxRmDist) return { ok: false, error: 'Walk closer to remove this chest.' };
    for (let i = 0; i < chest.slots.length; i++) {
      const slot = chest.slots[i];
      if (!slot || slot.count <= 0) continue;
      const leftover = ctx.addItemToSlots(player.inventory, player.unlockedSlots, slot.itemId, slot.count, slot.durability);
      if (leftover > 0) ctx.spawnGroundDrop(slot.itemId, leftover, chest.x, chest.y, undefined, undefined, false, slot.durability);
      chest.slots[i] = null;
    }
    ctx.placedChests.delete(chest.id);
    ctx.world.removeSolidCollider('chest', chest.id, chest.x, chest.y, chest.radius);
    ctx.emitRosterEvent({ type: 'CHEST_REMOVED', id: chest.id });
    mappedItemId = chest.variant === 'barrel' ? 'storage_barrel' : 'wooden_chest';
    entityX = chest.x;
    entityY = chest.y;
    label = chest.variant === 'barrel' ? 'Storage Barrel' : 'Wooden Chest';
  } else if (targetKind === 'floor_tile') {
    const ft = findFloorTileByIdCore(ctx, targetId);
    if (!ft) return { ok: false, error: 'Floor tile not found.' };
    if (!ctx.canTribeManageEntity(player, ft.ownerId, ft.tribeId)) {
      return { ok: false, error: 'Only Tribe builders can remove this floor tile.' };
    }
    if (Math.hypot(ft.gx - player.x, ft.gy - player.y) > maxRmDist) return { ok: false, error: 'Walk closer to remove this floor tile.' };
    ctx.placedFloorTiles.delete(ft.key);
    ctx.emitRosterEvent({ type: 'FLOOR_TILE_REMOVED', key: ft.key, id: ft.id });
    mappedItemId = ft.kind;
    entityX = ft.gx;
    entityY = ft.gy;
    label = ft.kind === 'stone_tile' ? 'Stone Floor Tile' : 'Wooden Floor Tile';
  } else if (targetKind === 'torch') {
    const torch = ctx.placedTorches.get(targetId);
    if (!torch) return { ok: false, error: 'Torch not found.' };
    if (!ctx.canTribeManageEntity(player, torch.ownerId, torch.ownerTribeId)) {
      return {
        ok: false,
        error: 'Only the Tribe Host or members with Build Permission can remove this torch.'
      };
    }
    if (Math.hypot(torch.x - player.x, torch.y - player.y) > maxRmDist) return { ok: false, error: 'Walk closer to remove this torch.' };
    ctx.placedTorches.delete(torch.id);
    ctx.emitRosterEvent({ type: 'TORCH_REMOVED', id: torch.id });
    mappedItemId = 'torch';
    entityX = torch.x;
    entityY = torch.y;
    label = 'Torch';
  } else if (targetKind === 'boat') {
    const boat = ctx.placedBoats.get(targetId);
    if (!boat) return { ok: false, error: 'Boat not found.' };
    const canManageBoat = boat.tribeId
      ? ctx.canTribeManageEntity(player, boat.ownerId, boat.tribeId) || boat.ownerId === player.id
      : boat.ownerId === player.id;
    if (!canManageBoat) {
      return {
        ok: false,
        error: 'Only the ship owner or Tribe builders can retrieve this Boat.'
      };
    }
    const nowBoat = Date.now();
    const vKeyBoat = player.tribeId || player.id;
    const cdRem = ctx.blueprintService.getBoatRetrieveCooldownRemainingMs(vKeyBoat, nowBoat);
    if (cdRem > 0) {
      const remS = Math.ceil(cdRem / 1000);
      return {
        ok: false,
        error: `Boat Retrieve is on cooldown (${Math.floor(remS / 60)}m ${String(remS % 60).padStart(2, '0')}s remaining).`
      };
    }
    if (countPlayersAboardBoat(ctx, boat) > 0) {
      return {
        ok: false,
        error: 'Cannot retrieve Boat while players are still present on board!'
      };
    }
    if (nowBoat - boat.lastDamagedAt < CONFIG.COMBAT_MODE_MS) {
      return { ok: false, error: 'Cannot retrieve Boat while it is taking damage in combat.' };
    }
    ctx.placedBoats.delete(boat.id);
    ctx.emitRosterEvent({ type: 'BOAT_REMOVED', id: boat.id });
    ctx.blueprintService.recordBoatRetrieveTimestamp(vKeyBoat, nowBoat);
    mappedItemId = 'pirate_boat';
    storedDamagedHp = { hp: boat.hp, maxHp: boat.maxHp };
    entityX = boat.x;
    entityY = boat.y;
    label = 'Boat';
  } else if (targetKind === 'totem') {
    const tBanner = ctx.placedTotems.get(targetId);
    if (tBanner && Math.hypot(tBanner.x - player.x, tBanner.y - player.y) > maxRmDist) return { ok: false, error: 'Walk closer to remove this Pole Banner.' };
    if (tBanner && tBanner.lastDamagedAt > 0 && nowRm - tBanner.lastDamagedAt < CONFIG.BLUEPRINT_RAID_LOCK_MS) return { ok: false, error: 'Raid Lock active: Pole Banner took damage within the last 60s.' };
    const rmBanner = removePoleBannerCore(ctx, player, targetId);
    if (!rmBanner.ok) return { ok: false, error: rmBanner.error };
    mappedItemId = 'pole_banner';
    if (typeof rmBanner.hp === 'number' && typeof rmBanner.maxHp === 'number') {
      storedDamagedHp = { hp: rmBanner.hp, maxHp: rmBanner.maxHp };
    }
    entityX = rmBanner.x ?? player.x;
    entityY = rmBanner.y ?? player.y;
    label = 'Pole Banner';
  }

  if (!mappedItemId) return { ok: false, error: 'Unsupported build type.' };

  const vaultKey = player.tribeId || player.id;
  if (mappedItemId === 'haybale') {
    const rem = ctx.addItemToSlots(player.inventory, player.unlockedSlots, 'haybale', 1);
    if (rem > 0) ctx.spawnGroundDrop('haybale', rem, entityX, entityY);
    ctx.syncStandingBaseAutosave(vaultKey);
    ctx.syncPlayerInventory(player);
    ctx.emitPlayerEvent(player.id, {
      type: 'ACTION_NOTICE',
      message: 'Picked up Haybale',
      x: Math.round(entityX),
      y: Math.round(entityY)
    });
    return { ok: true, storedItemId: mappedItemId, storedCount: 1 };
  }
  const nextCount = ctx.blueprintService.addStoredBuild(vaultKey, mappedItemId, 1, storedDamagedHp);
  ctx.syncStandingBaseAutosave(vaultKey);
  if (player.tribeId) {
    syncTribeBlueprintToOnlineMembers(ctx, player.tribeId);
  } else {
    ctx.syncPlayerInventory(player);
  }
  ctx.emitPlayerEvent(player.id, {
    type: 'ACTION_NOTICE',
    message: `Stored ${label} in Tribe Totem (${nextCount}x)`,
    x: Math.round(entityX),
    y: Math.round(entityY)
  });
  return { ok: true, storedItemId: mappedItemId, storedCount: nextCount };
}

export { handleBlueprintRotateEntityCore } from './BlueprintRotateHandler.js';

export function handleBlueprintMoveEntityCore(
  ctx: WorldRoomContext,
  playerId: string,
  targetKind: BlueprintTargetKind,
  targetId: number,
  targetX: number,
  targetY: number,
  orientation?: WallOrientation,
  rotationQuarter?: RotationQuarter
): { ok: boolean; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };
  if (!isPlayerOnSurfaceLayer(player)) return { ok: false, error: 'Return to the surface to move structures.' };
  if (ctx.countPlayerItem(player, 'blueprint') < 1) {
    return { ok: false, error: 'Hold a Base Blueprint to move structures.' };
  }
  const nowMv = Date.now();
  if (nowMv < player.combatUntil) {
    return { ok: false, error: 'Cannot move structures during Combat Mode.' };
  }

  if (targetKind === 'totem') {
    return {
      ok: false,
      error: 'Tribe Totem cannot be moved once placed.'
    };
  }

  const tribeClaims = ctx.totemService.findClaimsForTribe(player.tribeId, ctx.placedTotems.values());
  if (tribeClaims.length === 0) {
    return { ok: false, error: 'Must stay inside your Tribe Totem or Pole Banner territory.' };
  }
  const syncAfterMove = (claim: WorldPlacedTotem) => {
    if (claim.kind !== 'banner') ctx.syncStandingBaseAutosave(claim.tribeId || claim.ownerId);
    else ctx.markWorldStateDirty();
  };

  if (targetKind === 'wall') {
    const wall = ctx.placedWalls.get(targetId);
    if (!wall) return { ok: false, error: 'Wall not found.' };
    if (!ctx.canTribeManageEntity(player, wall.ownerId, wall.tribeId)) {
      return {
        ok: false,
        error: 'Only the Tribe Host or members with Build Permission can move this wall.'
      };
    }
    if (Math.hypot(wall.x - player.x, wall.y - player.y) > 360) return { ok: false, error: 'Walk closer to the wall before moving it.' };
    if (wall.lastDamagedAt > 0 && nowMv - wall.lastDamagedAt < CONFIG.BLUEPRINT_RAID_LOCK_MS) return { ok: false, error: 'Raid Lock active: wall took damage within the last 60s.' };
    const nextOri: WallOrientation =
      orientation === 'h' || orientation === 'v' ? orientation : wall.orientation;
    const is1x1Wall = wall.length <= CONFIG.WALL_1X1_LENGTH + 4;
    const placeX = is1x1Wall && nextOri === 'h' ? snapTileCenter(targetX) : snapGridLine(targetX);
    const placeY = is1x1Wall && nextOri === 'v' ? snapTileCenter(targetY) : snapGridLine(targetY);
    if (Math.hypot(placeX - player.x, placeY - player.y) > 235) {
      return { ok: false, error: 'Move closer to place the wall.' };
    }
    const moveWallClaim = ctx.totemService.findCoveringTribeClaim(
      player.tribeId,
      placeX,
      placeY,
      nextOri === 'h' ? wall.length / 2 - 2 : 0,
      nextOri === 'v' ? wall.length / 2 - 2 : 0,
      tribeClaims
    );
    if (!moveWallClaim) {
      return { ok: false, error: 'Wall must stay inside your Tribe Totem or Pole Banner territory.' };
    }
    for (const w of ctx.placedWalls.values()) {
      if (w.id === wall.id) continue;
      if (w.orientation === nextOri) {
        const minGap = (w.length + wall.length) / 2 - 2;
        if (nextOri === 'h' && w.y === placeY && Math.abs(w.x - placeX) < minGap) {
          return { ok: false, error: 'A wall already spans this grid line.' };
        }
        if (nextOri === 'v' && w.x === placeX && Math.abs(w.y - placeY) < minGap) {
          return { ok: false, error: 'A wall already spans this grid line.' };
        }
      }
    }
    const oldHalfW = wall.orientation === 'h' ? wall.length / 2 : wall.thickness / 2;
    const oldHalfH = wall.orientation === 'h' ? wall.thickness / 2 : wall.length / 2;
    ctx.world.removeBoxCollider('wall', wall.id, wall.x, wall.y, oldHalfW, oldHalfH);
    if (
      ctx.world.overlapsWaterOrMud(placeX, placeY, 16) ||
      ctx.world.overlapsAnySolid(placeX, placeY, 5) ||
      doesWallOverlapAnyStructure(ctx.placedStructures, placeX, placeY, nextOri, wall.length)
    ) {
      ctx.world.addBoxCollider({
        kind: 'wall',
        id: wall.id,
        x: wall.x,
        y: wall.y,
        halfW: oldHalfW,
        halfH: oldHalfH
      });
      return { ok: false, error: 'Blocked by obstacle or water.' };
    }
    wall.x = placeX;
    wall.y = placeY;
    wall.orientation = nextOri;
    const newHalfW = wall.orientation === 'h' ? wall.length / 2 : wall.thickness / 2;
    const newHalfH = wall.orientation === 'h' ? wall.thickness / 2 : wall.length / 2;
    ctx.world.addBoxCollider({
      kind: 'wall',
      id: wall.id,
      x: wall.x,
      y: wall.y,
      halfW: newHalfW,
      halfH: newHalfH
    });
    ctx.emitRosterEvent({ type: 'WALL_PLACED', wall });
    syncAfterMove(moveWallClaim);
    return { ok: true };
  }

  if (targetKind === 'structure') {
    const s = ctx.placedStructures.get(targetId);
    if (!s) return { ok: false, error: 'Structure not found.' };
    if (!ctx.canTribeManageEntity(player, s.ownerId, s.tribeId)) {
      return {
        ok: false,
        error: 'Only the Tribe Host or members with Build Permission can move this structure.'
      };
    }
    if (Math.hypot(s.x - player.x, s.y - player.y) > (s.kind === 'townhall' ? 440 : 360)) return { ok: false, error: 'Walk closer to the structure before moving it.' };
    if (s.lastDamagedAt > 0 && nowMv - s.lastDamagedAt < CONFIG.BLUEPRINT_RAID_LOCK_MS) return { ok: false, error: 'Raid Lock active: structure took damage within the last 60s.' };
    const nextRot: RotationQuarter =
      (s.kind === 'watchtower' || s.kind === 'dock_hut' || s.kind === 'hut_box' || s.kind === 'townhall' || s.kind === 'bench_chair' || s.kind === 'windmill' || s.kind === 'wall_gate' || s.kind === 'water_wheel' || s.kind === 'well_water' || s.kind === 'haybale') && typeof rotationQuarter === 'number'
        ? ((Math.floor(rotationQuarter) & 3) as RotationQuarter)
        : s.rotationQuarter;
    const baseTilesW = s.kind === 'bench_chair' ? 2 : s.kind === 'townhall' ? 7 : s.tilesW;
    const baseTilesH = s.kind === 'bench_chair' ? 1 : s.kind === 'townhall' ? 6 : s.tilesH;
    const eff = getEffectiveStructureTiles(baseTilesW, baseTilesH, nextRot);
    const placeX = eff.tilesW % 2 === 1 ? snapTileCenter(targetX) : snapGridLine(targetX);
    const placeY = eff.tilesH % 2 === 1 ? snapTileCenter(targetY) : snapGridLine(targetY);
    const halfW = (eff.tilesW * CONFIG.BUILD_GRID_SIZE) / 2;
    const halfH = (eff.tilesH * CONFIG.BUILD_GRID_SIZE) / 2;
    const maxMoveDist = s.kind === 'townhall' ? 380 : Math.max(260, (getItemDef(s.kind)?.placeable?.maxDistance ?? 196) + 64);
    if (Math.hypot(placeX - player.x, placeY - player.y) > maxMoveDist) {
      return { ok: false, error: 'Move closer to relocate this structure.' };
    }
    const moveStructClaim = ctx.totemService.findCoveringTribeClaim(
      player.tribeId,
      placeX,
      placeY,
      halfW - 2,
      halfH - 2,
      tribeClaims
    );
    if (!moveStructClaim) {
      return { ok: false, error: 'Structure must stay inside Tribe Totem or Pole Banner territory.' };
    }
    const isGateV = s.kind === 'wall_gate' && (nextRot & 1) === 1;
    const fpHalfW = s.kind === 'wall_gate' ? (isGateV ? 4 : 64) : halfW;
    const fpHalfH = s.kind === 'wall_gate' ? (isGateV ? 64 : 4) : halfH;
    if (doesStructureOverlapAnyWall(ctx.placedWalls, placeX, placeY, Math.max(4, fpHalfW - 4), Math.max(4, fpHalfH - 4))) {
      return { ok: false, error: 'Blocked by existing wall.' };
    }
    for (const other of ctx.placedStructures.values()) {
      if (other.id === s.id) continue;
      const oExt = getStructureFootprintHalfExtents(other);
      if (
        Math.abs(placeX - other.x) < fpHalfW + oExt.halfW - 4 &&
        Math.abs(placeY - other.y) < fpHalfH + oExt.halfH - 4
      ) {
        if (canStructureCoexistInsideBoxHut(s.kind, placeX, placeY, fpHalfW, fpHalfH, other)) continue;
        return { ok: false, error: 'Overlaps another structure.' };
      }
    }
    unregisterStructureCollidersCore(ctx, s);
    const checkR = s.kind === 'wall_gate' ? 14 : Math.max(18, Math.min(halfW, halfH) - 10);
    const blockedMove =
      ctx.farmingService.hasFarmlandInRect(placeX, placeY, Math.max(4, fpHalfW - 4), Math.max(4, fpHalfH - 4)) ||
      (s.kind === 'dock_hut'
        ? ctx.world.overlapsAnySolid(placeX, placeY, 64)
        : ctx.world.overlapsWaterOrMud(placeX, placeY, checkR) ||
          ctx.world.overlapsAnySolid(placeX, placeY, checkR));
    if (blockedMove) {
      ctx.registerStructureColliders(s);
      return { ok: false, error: 'Blocked by farmland, trees, rocks, or water.' };
    }
    s.x = placeX;
    s.y = placeY;
    s.tilesW = eff.tilesW;
    s.tilesH = eff.tilesH;
    s.rotationQuarter = nextRot;
    ctx.registerStructureColliders(s);
    ctx.emitRosterEvent({ type: 'STRUCTURE_PLACED', structure: s });
    syncAfterMove(moveStructClaim);
    return { ok: true };
  }

  if (targetKind === 'chest') {
    const chest = ctx.placedChests.get(targetId);
    if (!chest) return { ok: false, error: 'Chest not found.' };
    if (!ctx.canTribeManageEntity(player, chest.ownerId, chest.ownerTribeId)) {
      return {
        ok: false,
        error: 'Only the Tribe Host or members with Build Permission can move this chest.'
      };
    }
    if (Math.hypot(chest.x - player.x, chest.y - player.y) > 360) return { ok: false, error: 'Walk closer to the chest before moving it.' };
    const placeX = snapTileCenter(targetX);
    const placeY = snapTileCenter(targetY);
    if (Math.hypot(placeX - player.x, placeY - player.y) > 260) {
      return { ok: false, error: 'Move closer to place the chest.' };
    }
    const moveChestClaim = ctx.totemService.findCoveringTribeClaim(
      player.tribeId,
      placeX,
      placeY,
      31,
      31,
      tribeClaims
    );
    if (!moveChestClaim) {
      return { ok: false, error: 'Chest must stay inside Tribe Totem or Pole Banner territory.' };
    }
    ctx.world.removeSolidCollider('chest', chest.id, chest.x, chest.y, chest.radius);
    if (
      ctx.world.overlapsWaterOrMud(placeX, placeY, chest.radius) ||
      ctx.world.overlapsAnySolid(placeX, placeY, 21) ||
      doesChestOverlapAnyStructure(ctx.placedStructures, placeX, placeY) ||
      doesStructureOverlapAnyWall(ctx.placedWalls, placeX, placeY, 28, 28)
    ) {
      ctx.world.addSolidCollider({
        kind: 'chest',
        id: chest.id,
        x: chest.x,
        y: chest.y,
        radius: chest.radius
      });
      return { ok: false, error: 'Blocked by obstacle or water.' };
    }
    chest.x = placeX;
    chest.y = placeY;
    ctx.world.addSolidCollider({
      kind: 'chest',
      id: chest.id,
      x: chest.x,
      y: chest.y,
      radius: chest.radius
    });
    ctx.emitRosterEvent({
      type: 'CHEST_PLACED',
      chest: {
        id: chest.id,
        x: chest.x,
        y: chest.y,
        radius: chest.radius,
        ...(chest.variant ? { variant: chest.variant } : {}),
        ownerId: chest.ownerId,
        ownerTribeId: chest.ownerTribeId,
        signItemId: chest.signItemId ?? null
      }
    });
    syncAfterMove(moveChestClaim);
    return { ok: true };
  }

  if (targetKind === 'torch') {
    const torch = ctx.placedTorches.get(targetId);
    if (!torch) return { ok: false, error: 'Torch not found.' };
    if (!ctx.canTribeManageEntity(player, torch.ownerId, torch.ownerTribeId)) {
      return {
        ok: false,
        error: 'Only the Tribe Host or members with Build Permission can move this torch.'
      };
    }
    if (Math.hypot(torch.x - player.x, torch.y - player.y) > 360) return { ok: false, error: 'Walk closer to the Long Torch before moving it.' };
    const nextTorchOri: WallOrientation =
      orientation === 'h' || orientation === 'v' ? orientation : (torch.orientation || 'h');
    const placeX = snapGridLine(targetX);
    const placeY = snapGridLine(targetY);
    if (Math.hypot(placeX - player.x, placeY - player.y) > 235) {
      return { ok: false, error: 'Move closer to place the Long Torch.' };
    }
    const moveTorchClaim = ctx.totemService.findCoveringTribeClaimPoint(
      player.tribeId,
      placeX,
      placeY,
      12,
      tribeClaims
    );
    if (!moveTorchClaim) {
      return { ok: false, error: 'Long Torch must stay inside Tribe Totem or Pole Banner territory.' };
    }
    torch.x = placeX;
    torch.y = placeY;
    torch.orientation = nextTorchOri;
    ctx.emitRosterEvent({ type: 'TORCH_PLACED', torch });
    syncAfterMove(moveTorchClaim);
    return { ok: true };
  }

  return { ok: false, error: 'Unsupported move target.' };
}
