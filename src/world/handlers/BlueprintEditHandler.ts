import { CONFIG } from '../../config/index.js';
import { getItemDef } from '../../data/items/index.js';
import type {
  BlueprintTargetKind,
  ItemId,
  RotationQuarter,
  WallOrientation,
  WorldPlacedChest,
  WorldPlacedStructure,
  WorldPlacedTorch,
  WorldPlacedTotem,
  WorldPlacedWall
} from '../../models/types.js';
import { placeBuildableEntityCore } from './BuildingHandler.js';
import { removePoleBannerCore } from './PoleBannerHandler.js';
import {
  countPlayersAboardBoat,
  getVaultBoatStatus,
  syncBoatBlueprintForOwner,
  syncTribeBlueprintToOnlineMembers
} from './TotemLifecycleHandler.js';
import { snapGridLine, snapTileCenter, type WorldRoomContext } from './roomContext.js';

export function handleBlueprintPlaceBuildCore(
  ctx: WorldRoomContext,
  playerId: string,
  itemId: ItemId,
  targetX: number,
  targetY: number,
  orientation?: WallOrientation,
  rotationQuarter?: RotationQuarter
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
  if (ctx.countPlayerItem(player, 'blueprint') < 1) {
    return { ok: false, error: 'Hold a Base Blueprint to build structures.' };
  }
  const itemDef = getItemDef(itemId);
  if (!itemDef || !itemDef.placeable) {
    return { ok: false, error: 'Invalid buildable item.' };
  }

  const requiresTotem =
    itemDef.placeable.requiresTotem !== false &&
    itemDef.id !== 'tribe_totem' &&
    itemDef.id !== 'pole_banner';
  if (requiresTotem || itemDef.id === 'tribe_totem' || itemDef.id === 'pole_banner') {
    if (!player.tribeId) {
      return { ok: false, error: 'Create or join a Tribe before building on the Blueprint.' };
    }
    if (!ctx.tribeManager.hasBuildPermission(player)) {
      return {
        ok: false,
        error: 'Only the Chief, High Chief, or Chieftains can build on the Blueprint.'
      };
    }
  }

  const vaultKey = player.tribeId || player.id;
  const storedCount = ctx.blueprintService.getStoredBuildCount(vaultKey, itemDef.id);
  const useStored = storedCount > 0;

  if (itemDef.id === 'pirate_boat') {
    const boatStat = getVaultBoatStatus(ctx, player);
    if (!useStored && boatStat.loadedBoatsCount + storedCount >= CONFIG.MAX_PIRATE_BOATS_PER_TRIBE) {
      return {
        ok: false,
        error: `Maximum ${CONFIG.MAX_PIRATE_BOATS_PER_TRIBE} Pirate Boats can be crafted per Tribe (${CONFIG.MAX_PIRATE_BOATS_PER_TRIBE}/${CONFIG.MAX_PIRATE_BOATS_PER_TRIBE}). Retrieve or use a stored boat instead.`
      };
    }
    if (useStored && boatStat.loadedBoatsCount >= CONFIG.MAX_PIRATE_BOATS_PER_TRIBE) {
      return {
        ok: false,
        error: `All ${CONFIG.MAX_PIRATE_BOATS_PER_TRIBE} Tribe Pirate Boats are already loaded on the sea.`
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
        ctx.blueprintService.consumeStoredBuild(vaultKey, itemDef.id);
      } else if (itemDef.recipe) {
        for (const cost of itemDef.recipe.costs) {
          ctx.deductPlayerItem(player, cost.itemId, cost.count);
        }
      }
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
  if (ctx.countPlayerItem(player, 'blueprint') < 1) {
    return { ok: false, error: 'Hold a Base Blueprint to remove structures.' };
  }
  if (Date.now() < player.combatUntil) {
    return { ok: false, error: 'Cannot remove structures during Combat Mode.' };
  }

  let mappedItemId: ItemId | null = null;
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
    mappedItemId = 'wooden_wall';
    entityX = wall.x;
    entityY = wall.y;
    label = 'Wooden Wall';
  } else if (targetKind === 'structure') {
    const s = ctx.placedStructures.get(targetId);
    if (!s) return { ok: false, error: 'Structure not found.' };
    if (!ctx.canTribeManageEntity(player, s.ownerId, s.tribeId)) {
      return {
        ok: false,
        error: 'Only the Tribe Host or members with Build Permission can remove this structure.'
      };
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
    entityX = s.x;
    entityY = s.y;
    label =
      s.kind === 'dock_hut' ? 'Coastal Dock & Hut'
        : s.kind === 'hut' ? 'Circular Hut'
        : s.kind === 'hut_box' ? 'Timber Box Hut'
        : s.kind === 'windmill' ? 'Grain Windmill'
        : s.kind === 'composter' ? 'Oak Composter'
        : s.kind === 'wall_gate' ? 'Wooden Wall Gate'
        : s.kind === 'watchtower' ? 'Wooden Watchtower'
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
    for (let i = 0; i < chest.slots.length; i++) {
      const slot = chest.slots[i];
      if (!slot || slot.count <= 0) continue;
      const leftover = ctx.addItemToSlots(
        player.inventory,
        player.unlockedSlots,
        slot.itemId,
        slot.count
      );
      if (leftover > 0) {
        ctx.spawnGroundDrop(slot.itemId, leftover, chest.x, chest.y);
      }
      chest.slots[i] = null;
    }
    ctx.placedChests.delete(chest.id);
    ctx.world.removeSolidCollider('chest', chest.id, chest.x, chest.y, chest.radius);
    ctx.emitRosterEvent({ type: 'CHEST_REMOVED', id: chest.id });
    mappedItemId = 'wooden_chest';
    entityX = chest.x;
    entityY = chest.y;
    label = 'Wooden Chest';
  } else if (targetKind === 'torch') {
    const torch = ctx.placedTorches.get(targetId);
    if (!torch) return { ok: false, error: 'Torch not found.' };
    if (!ctx.canTribeManageEntity(player, torch.ownerId, torch.ownerTribeId)) {
      return {
        ok: false,
        error: 'Only the Tribe Host or members with Build Permission can remove this torch.'
      };
    }
    ctx.placedTorches.delete(torch.id);
    ctx.emitRosterEvent({ type: 'TORCH_REMOVED', id: torch.id });
    mappedItemId = 'torch';
    entityX = torch.x;
    entityY = torch.y;
    label = 'Torch';
  } else if (targetKind === 'boat') {
    const boat = ctx.placedBoats.get(targetId);
    if (!boat) return { ok: false, error: 'Pirate Ship not found.' };
    const canManageBoat = boat.tribeId
      ? ctx.canTribeManageEntity(player, boat.ownerId, boat.tribeId) || boat.ownerId === player.id
      : boat.ownerId === player.id;
    if (!canManageBoat) {
      return {
        ok: false,
        error: 'Only the ship owner or Tribe builders can retrieve this Pirate Ship.'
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
        error: 'Cannot retrieve Pirate Boat while players are still present on board!'
      };
    }
    if (nowBoat - boat.lastDamagedAt < CONFIG.COMBAT_MODE_MS) {
      return { ok: false, error: 'Cannot retrieve Pirate Ship while it is taking damage in combat.' };
    }
    ctx.placedBoats.delete(boat.id);
    ctx.emitRosterEvent({ type: 'BOAT_REMOVED', id: boat.id });
    ctx.blueprintService.recordBoatRetrieveTimestamp(vKeyBoat, nowBoat);
    mappedItemId = 'pirate_boat';
    entityX = boat.x;
    entityY = boat.y;
    label = 'Pirate Boat';
  } else if (targetKind === 'totem') {
    const rmBanner = removePoleBannerCore(ctx, player, targetId);
    if (!rmBanner.ok) return { ok: false, error: rmBanner.error };
    mappedItemId = 'pole_banner';
    entityX = rmBanner.x ?? player.x;
    entityY = rmBanner.y ?? player.y;
    label = 'Pole Banner';
  }

  if (!mappedItemId) return { ok: false, error: 'Unsupported build type.' };

  const vaultKey = player.tribeId || player.id;
  const nextCount = ctx.blueprintService.addStoredBuild(vaultKey, mappedItemId, 1);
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

export function handleBlueprintRotateEntityCore(
  ctx: WorldRoomContext,
  playerId: string,
  targetKind: 'wall' | 'structure',
  targetId: number
): { ok: boolean; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };
  if (ctx.countPlayerItem(player, 'blueprint') < 1) {
    return { ok: false, error: 'Hold a Base Blueprint to rotate structures.' };
  }

  if (targetKind === 'structure') {
    const s = ctx.placedStructures.get(targetId);
    if (!s) return { ok: false, error: 'Structure not found.' };
    if (!ctx.canTribeManageEntity(player, s.ownerId, s.tribeId)) {
      return {
        ok: false,
        error: 'Only the Tribe Host or members with Build Permission can rotate this structure.'
      };
    }
    if (s.kind !== 'watchtower' && s.kind !== 'dock_hut' && s.kind !== 'wall_gate' && s.kind !== 'hut_box' && s.kind !== 'windmill') {
      return { ok: false, error: 'This structure cannot be rotated.' };
    }
    if (s.kind === 'wall_gate') {
      ctx.world.removeBoxCollider('structure', s.id, s.x, s.y, 70, 70);
      ctx.world.removeSolidCollider('structure', s.id, s.x, s.y, 72);
    }
    s.rotationQuarter = ((s.rotationQuarter + 1) & 3) as RotationQuarter;
    ctx.registerStructureColliders(s);
    ctx.emitRosterEvent({ type: 'STRUCTURE_PLACED', structure: s });
    const sTotem = ctx.totemService.findTotemForTribe(s.tribeId ?? player.tribeId, ctx.placedTotems.values());
    ctx.syncStandingBaseAutosave(sTotem?.tribeId || sTotem?.ownerId || s.ownerId);
    return { ok: true };
  }

  const wall = ctx.placedWalls.get(targetId);
  if (!wall) return { ok: false, error: 'Wall not found.' };
  if (!ctx.canTribeManageEntity(player, wall.ownerId, wall.tribeId)) {
    return {
      ok: false,
      error: 'Only the Tribe Host or members with Build Permission can rotate this wall.'
    };
  }
  const wallClaims = ctx.totemService.findClaimsForTribe(
    wall.tribeId ?? player.tribeId,
    ctx.placedTotems.values()
  );
  const nextOri: WallOrientation = wall.orientation === 'h' ? 'v' : 'h';
  const wallClaim = ctx.totemService.findCoveringTribeClaim(
    wall.tribeId ?? player.tribeId,
    wall.x,
    wall.y,
    nextOri === 'h' ? wall.length / 2 - 2 : 0,
    nextOri === 'v' ? wall.length / 2 - 2 : 0,
    wallClaims
  );
  if (wallClaims.length > 0 && !wallClaim) {
    return { ok: false, error: 'Rotated wall would extend outside Tribe territory.' };
  }
  const oldHalfW = wall.orientation === 'h' ? wall.length / 2 : wall.thickness / 2;
  const oldHalfH = wall.orientation === 'h' ? wall.thickness / 2 : wall.length / 2;
  ctx.world.removeBoxCollider('wall', wall.id, wall.x, wall.y, oldHalfW, oldHalfH);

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
  if (wallClaim && wallClaim.kind !== 'banner') {
    ctx.syncStandingBaseAutosave(wallClaim.tribeId || wallClaim.ownerId || wall.ownerId);
  } else {
    ctx.markWorldStateDirty();
  }
  return { ok: true };
}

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
  if (ctx.countPlayerItem(player, 'blueprint') < 1) {
    return { ok: false, error: 'Hold a Base Blueprint to move structures.' };
  }
  if (Date.now() < player.combatUntil) {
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
    const nextOri: WallOrientation =
      orientation === 'h' || orientation === 'v' ? orientation : wall.orientation;
    const placeX = snapGridLine(targetX);
    const placeY = snapGridLine(targetY);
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
        if (nextOri === 'h' && w.y === placeY && Math.abs(w.x - placeX) < wall.length - 2) {
          return { ok: false, error: 'A wall already spans this grid line.' };
        }
        if (nextOri === 'v' && w.x === placeX && Math.abs(w.y - placeY) < wall.length - 2) {
          return { ok: false, error: 'A wall already spans this grid line.' };
        }
      }
    }
    const oldHalfW = wall.orientation === 'h' ? wall.length / 2 : wall.thickness / 2;
    const oldHalfH = wall.orientation === 'h' ? wall.thickness / 2 : wall.length / 2;
    ctx.world.removeBoxCollider('wall', wall.id, wall.x, wall.y, oldHalfW, oldHalfH);
    if (
      ctx.world.overlapsWaterOrMud(placeX, placeY, 16) ||
      ctx.world.overlapsAnySolid(placeX, placeY, 12)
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
    const placeX = s.tilesW % 2 === 1 ? snapTileCenter(targetX) : snapGridLine(targetX);
    const placeY = s.tilesH % 2 === 1 ? snapTileCenter(targetY) : snapGridLine(targetY);
    const halfW = (s.tilesW * CONFIG.BUILD_GRID_SIZE) / 2;
    const halfH = (s.tilesH * CONFIG.BUILD_GRID_SIZE) / 2;
    if (Math.hypot(placeX - player.x, placeY - player.y) > 260) {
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
    for (const other of ctx.placedStructures.values()) {
      if (other.id === s.id) continue;
      const oHalfW = (other.tilesW * CONFIG.BUILD_GRID_SIZE) / 2;
      const oHalfH = (other.tilesH * CONFIG.BUILD_GRID_SIZE) / 2;
      if (
        Math.abs(placeX - other.x) < halfW + oHalfW - 4 &&
        Math.abs(placeY - other.y) < halfH + oHalfH - 4
      ) {
        return { ok: false, error: 'Overlaps another structure.' };
      }
    }
    const prevX = s.x;
    const prevY = s.y;
    if (s.kind === 'hut' || s.kind === 'hut_box') ctx.world.removeHutColliders(s.id, prevX, prevY);
    else if (s.kind === 'windmill') ctx.world.removeSolidCollider('structure', s.id, prevX, prevY, 74);
    else if (s.kind === 'composter') ctx.world.removeSolidCollider('structure', s.id, prevX, prevY, 26);
    else if (s.kind === 'wall_gate') { ctx.world.removeBoxCollider('structure', s.id, prevX, prevY, 70, 70); ctx.world.removeSolidCollider('structure', s.id, prevX, prevY, 72); }
    else if (s.kind === 'dock_hut') ctx.world.removeDockHutColliders(s.id, prevX, prevY);
    else if (s.kind === 'watchtower') ctx.world.removeWatchtowerColliders(s.id, prevX, prevY);
    else ctx.world.removeSolidCollider('structure', s.id, prevX, prevY, 38);
    const checkR = s.kind === 'wall_gate' ? 44 : Math.max(18, Math.min(halfW, halfH) - 10);
    const blockedMove =
      ctx.farmingService.hasFarmlandInRect(placeX, placeY, halfW - 4, halfH - 4) ||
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
    if ((s.kind === 'watchtower' || s.kind === 'dock_hut' || s.kind === 'hut_box' || s.kind === 'windmill' || s.kind === 'wall_gate') && typeof rotationQuarter === 'number') {
      s.rotationQuarter = (Math.floor(rotationQuarter) & 3) as RotationQuarter;
    }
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
    const placeX = snapTileCenter(targetX);
    const placeY = snapTileCenter(targetY);
    if (Math.hypot(placeX - player.x, placeY - player.y) > 210) {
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
      ctx.world.overlapsAnySolid(placeX, placeY, chest.radius + 4)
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
        ownerId: chest.ownerId,
        ownerTribeId: chest.ownerTribeId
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
    const placeX = snapTileCenter(targetX);
    const placeY = snapTileCenter(targetY);
    if (Math.hypot(placeX - player.x, placeY - player.y) > 210) {
      return { ok: false, error: 'Move closer to place the torch.' };
    }
    const moveTorchClaim = ctx.totemService.findCoveringTribeClaimPoint(
      player.tribeId,
      placeX,
      placeY,
      12,
      tribeClaims
    );
    if (!moveTorchClaim) {
      return { ok: false, error: 'Torch must stay inside Tribe Totem or Pole Banner territory.' };
    }
    torch.x = placeX;
    torch.y = placeY;
    ctx.emitRosterEvent({ type: 'TORCH_PLACED', torch });
    syncAfterMove(moveTorchClaim);
    return { ok: true };
  }

  return { ok: false, error: 'Unsupported move target.' };
}
