import { CONFIG } from '../../../config/index.js';
import { getItemDef } from '../../../data/items/index.js';
import type {
  ActiveWorldPlayer, RotationQuarter, StructureKind, WallOrientation, WorldPirateBoat,
  WorldPlacedChest, WorldPlacedStructure, WorldPlacedTorch, WorldPlacedTotem, WorldPlacedWall
} from '../../../models/types.js';
import { classifyArchipelagoPoint } from '../../terrain/islandArchipelago.js';
import { displacePlayersOverlappingBoat } from '../../pirateBoatCollision.js';
import { snapGridLine, snapTileCenter, type WorldRoomContext } from '../roomContext.js';
import { checkChestBuildLimits, checkStructureBuildLimits, checkTorchBuildLimits, checkWallBuildLimits } from './buildingLimitHelper.js';
import { clearBowStateForPlayer } from '../combat/BowAndQuiverHandler.js';
import { isPlayerOnSurfaceLayer } from '../player/playerStateGuards.js';
import { placePoleBannerCore } from './PoleBannerHandler.js';
import { isBucketItem, isHoeItem, isPickaxeItem, isShovelItem } from '../../FarmingService.js';
import { clearCollidingResourcesAtCircle, getStructurePlacementSpec, isMultiTileStructureKind } from './StructurePlacementMeta.js';
import {
  canStructureCoexistInsideBoxHut,
  doesChestOverlapAnyStructure,
  doesStructureOverlapAnyWall,
  doesWallOverlapAnyStructure,
  getStructureFootprintHalfExtents
} from './BoxHutInteriorHelper.js';
import { getEffectiveStructureTiles, placeFloorTileCore } from './BenchAndFloorHandler.js';
import {
  findActiveCollapseZoneForPlayer,
  getVaultBoatStatus,
  syncBoatBlueprintForOwner
} from './TotemLifecycleHandler.js';

export type PlaceBuildableResult = {
  ok: boolean;
  action?: 'healed' | 'chest_placed' | 'torch_placed' | 'wall_placed' | 'totem_placed' | 'structure_placed' | 'boat_placed' | 'floor_tile_placed';
  hp?: number; hunger?: number;
  chest?: WorldPlacedChest; torch?: WorldPlacedTorch; wall?: WorldPlacedWall;
  totem?: WorldPlacedTotem; structure?: WorldPlacedStructure; boat?: WorldPirateBoat;
  error?: string;
};

export function handleUseOrPlaceItemCore(
  ctx: WorldRoomContext,
  playerId: string,
  targetX?: number,
  targetY?: number,
  orientation?: WallOrientation,
  rotationQuarter?: RotationQuarter
): PlaceBuildableResult {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false };

  const slotItem = player.inventory[player.activeSlot];
  if (!slotItem) return { ok: false };

  const itemDef = getItemDef(slotItem.itemId);
  if (!itemDef) return { ok: false };

  const now = Date.now();
  clearBowStateForPlayer(player);

  if (itemDef.food) {
    if (player.lastEatAt && now - player.lastEatAt < CONFIG.EAT_COOLDOWN_MS) {
      return { ok: false };
    }
    player.lastEatAt = now;
    slotItem.count -= 1;
    if (slotItem.count <= 0) {
      player.inventory[player.activeSlot] = null;
    }
    const healAmount = itemDef.food.healAmount;
    const hungerAmount = itemDef.food.hungerAmount ?? 3;
    player.hp = Math.min(player.maxHp, player.hp + healAmount);
    player.hunger = Math.min(player.maxHunger, player.hunger + hungerAmount);
    ctx.syncPlayerInventory(player);
    ctx.broadcastProximityEvent(player.x, player.y, {
      type: 'PLAYER_HEALED',
      shortId: player.shortId,
      hp: Math.round(player.hp),
      maxHp: player.maxHp,
      hunger: Math.round(player.hunger),
      maxHunger: player.maxHunger,
      healAmount,
      hungerAmount
    });
    return { ok: true, action: 'healed', hp: player.hp, hunger: player.hunger };
  }

  const isUnderground = player.worldLayer === 'cave' || player.worldLayer === 'mineshaft';
  if (!itemDef.placeable) {
    const rx = typeof targetX === 'number' && Number.isFinite(targetX) ? targetX : player.x + Math.cos(player.angle) * 72;
    const ry = typeof targetY === 'number' && Number.isFinite(targetY) ? targetY : player.y + Math.sin(player.angle) * 72;
    if (isBucketItem(slotItem.itemId)) return ctx.farmingService.handleUseBucket(ctx, player, rx, ry) as PlaceBuildableResult;
    if (isUnderground) return { ok: false };
    if (isHoeItem(slotItem.itemId)) return ctx.farmingService.handleTillWithHoe(ctx, player, rx, ry) as PlaceBuildableResult;
    if (isPickaxeItem(slotItem.itemId)) return ctx.farmingService.handleBreakSoilWithPickaxe(ctx, player, rx, ry) as PlaceBuildableResult;
    if (isShovelItem(slotItem.itemId)) return ctx.farmingService.handleDigWithShovel(ctx, player, rx, ry) as PlaceBuildableResult;
    if (slotItem.itemId === 'wheat_seeds' || slotItem.itemId === 'corn_seed' || slotItem.itemId === 'potato_seed') {
      return ctx.farmingService.handlePlantSeed(ctx, player, rx, ry) as PlaceBuildableResult;
    }
    return { ok: false };
  }
  if (isUnderground) {
    ctx.emitPlayerEvent(player.id, { type: 'ACTION_NOTICE', message: 'Structures can only be built on the surface.' });
    return { ok: false, error: 'Structures can only be built on the surface.' };
  }

  return placeBuildableEntityCore(
    ctx,
    player,
    itemDef,
    targetX,
    targetY,
    orientation,
    rotationQuarter,
    () => {
      slotItem.count -= 1;
      if (slotItem.count <= 0) {
        player.inventory[player.activeSlot] = null;
      }
    }
  );
}

export function placeBuildableEntityCore(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer,
  itemDef: NonNullable<ReturnType<typeof getItemDef>>,
  targetX: number | undefined,
  targetY: number | undefined,
  orientation: WallOrientation | undefined,
  rotationQuarter: RotationQuarter | undefined,
  onConsumeCost: () => number | void
): PlaceBuildableResult {
  if (!itemDef.placeable) return { ok: false };
  if (!isPlayerOnSurfaceLayer(player)) return { ok: false, error: 'Structures can only be built on the surface.' };
  if (itemDef.inDevelopment) return { ok: false, error: `${itemDef.name} is currently In Development.` };
  const placeCfg = itemDef.placeable;
  const now = Date.now();

  const rawX =
    typeof targetX === 'number' && Number.isFinite(targetX)
      ? targetX
      : player.x + Math.cos(player.angle) * 72;
  const rawY =
    typeof targetY === 'number' && Number.isFinite(targetY)
      ? targetY
      : player.y + Math.sin(player.angle) * 72;

  // 0. Placing a Boat (Seawater or Wide Navigable River, allowed even outside Tribe Totem territory)
  if (placeCfg.kind === 'pirate_boat') {
    const placeX = Math.round(rawX);
    const placeY = Math.round(rawY);
    if (Math.hypot(placeX - player.x, placeY - player.y) > placeCfg.maxDistance + 84) {
      return { ok: false, error: 'Aim closer to nearby seawater or navigable river to launch the Boat.' };
    }
    const boatStat = getVaultBoatStatus(ctx, player);
    if (boatStat.loadedBoatsCount >= CONFIG.MAX_PIRATE_BOATS_PER_TRIBE) {
      return {
        ok: false,
        error: `Maximum ${CONFIG.MAX_PIRATE_BOATS_PER_TRIBE} Boats per Tribe.`
      };
    }
    if (ctx.placedBoats.size >= CONFIG.MAX_WORLD_PIRATE_BOATS) {
      return { ok: false, error: 'World Boat limit reached.' };
    }
    const check = ctx.pirateBoatService.canPlaceBoatAt(
      ctx.world,
      ctx.placedBoats.values(),
      placeX,
      placeY
    );
    if (!check.ok) return { ok: false, error: check.error };

    const overrideBoatHp = onConsumeCost();
    const boatMaxHp = placeCfg.maxHp ?? CONFIG.PIRATE_BOAT_MAX_HP;
    const boatHp = typeof overrideBoatHp === 'number' && overrideBoatHp > 0 ? Math.min(boatMaxHp, Math.round(overrideBoatHp)) : boatMaxHp;

    const boat: WorldPirateBoat = {
      id: ctx.nextBoatId(),
      x: placeX,
      y: placeY,
      angle: typeof rotationQuarter === 'number' ? ((rotationQuarter & 3) * Math.PI) / 2 : player.angle,
      wheelAngle: 0,
      speed: 0,
      angularVel: 0,
      hp: boatHp,
      maxHp: boatMaxHp,
      ownerId: player.id,
      tribeId: player.tribeId,
      helmPlayerId: null,
      helmShortId: 0,
      createdAt: now,
      lastDamagedAt: 0
    };
    ctx.placedBoats.set(boat.id, boat);
    displacePlayersOverlappingBoat(boat, ctx.playersById.values(), ctx.world, ctx.placedBoats.values());
    player.structuresBuilt += 1;
    player.score += 120;
    syncBoatBlueprintForOwner(ctx, boat.tribeId, boat.ownerId);
    ctx.emitRosterEvent({
      type: 'BOAT_PLACED',
      boat: ctx.pirateBoatService.serializeBoat(boat, ctx.playersById)
    });
    return { ok: true, action: 'boat_placed', boat };
  }

  // 0B. Placing a Pole Banner (10x10 Outpost Claim displaying 4-char Tribe Tag, fits Coastal Dock & all builds)
  if (placeCfg.kind === 'pole_banner') {
    return placePoleBannerCore(ctx, player, rawX, rawY, placeCfg.maxDistance, onConsumeCost);
  }

  // 1. Placing a Tribe Totem (Chief, High Chief, or Chieftain)
  if (placeCfg.kind === 'totem') {
    if (!player.tribeId) {
      return { ok: false, error: 'Create or join a Tribe before placing a Tribe Totem.' };
    }
    const myTribe = ctx.getTribeSummaries().find((t) => t.id === player.tribeId);
    if (!myTribe) return { ok: false, error: 'Tribe not found.' };
    if (!ctx.tribeManager.hasBuildPermission(player)) {
      return {
        ok: false,
        error: 'Only the Chief, High Chief, or Chieftains can place the Tribe Totem.'
      };
    }
    if (
      ctx.totemService.findTotemForTribe(player.tribeId, ctx.placedTotems.values()) ||
      ctx.totemService.findTotemForOwner(player.id, ctx.placedTotems.values())
    ) {
      return { ok: false, error: 'Your Tribe already has an active Tribe Totem.' };
    }

    const collapseZone = findActiveCollapseZoneForPlayer(ctx, player, now);
    if (!collapseZone && ctx.blueprintService.getSlot(myTribe.id)) {
      return {
        ok: false,
        error: 'Your Tribe already has a saved base in the Totem. Load Base instead.'
      };
    }

    const placeX = snapGridLine(rawX);
    const placeY = snapGridLine(rawY);
    const relocatedState = ctx.tribeManager.consumeRelocatedTotemState(myTribe.id);
    const restoreRelocatedIfFailed = () => {
      if (relocatedState) {
        ctx.tribeManager.setRelocatedTotemState(myTribe.id, relocatedState);
      }
    };
    const totemLevel = relocatedState ? relocatedState.level : 1;
    const sizeTiles = ctx.totemService.getSizeTilesForLevel(totemLevel);
    const halfPx = (sizeTiles * CONFIG.BUILD_GRID_SIZE) / 2;
    const claimX = collapseZone ? collapseZone.x : placeX;
    const claimY = collapseZone ? collapseZone.y : placeY;

    if (collapseZone) {
      const zHalf = (collapseZone.sizeTiles * CONFIG.BUILD_GRID_SIZE) / 2;
      if (
        Math.abs(placeX - collapseZone.x) > zHalf - 16 ||
        Math.abs(placeY - collapseZone.y) > zHalf - 16
      ) {
        restoreRelocatedIfFailed();
        return {
          ok: false,
          error: `Place your replacement Totem inside your original ${collapseZone.sizeTiles}x${collapseZone.sizeTiles} territory before the 3:00 timer expires!`
        };
      }
    }

    if (Math.hypot(placeX - player.x, placeY - player.y) > placeCfg.maxDistance + 48) {
      restoreRelocatedIfFailed();
      return { ok: false, error: 'Place Tribe Totem closer to your marble.' };
    }
    if (
      claimX - halfPx < 128 ||
      claimX + halfPx > ctx.world.size - 128 ||
      claimY - halfPx < 128 ||
      claimY + halfPx > ctx.world.size - 128
    ) {
      restoreRelocatedIfFailed();
      return {
        ok: false,
        error: `Too close to world edge for ${sizeTiles}x${sizeTiles} Tribe land claim.`
      };
    }
    const npcZone = ctx.npcTribeService.findNpcCampCoveringPoint(claimX, claimY, halfPx);
    if (npcZone) {
      restoreRelocatedIfFailed();
      return { ok: false, error: `[${npcZone.tribeTag}] NPC Tribe spawn zone is protected. Defeat their Totem first.` };
    }
    if (ctx.world.overlapsWaterOrMud(placeX, placeY, CONFIG.TOTEM_RADIUS + 14)) { restoreRelocatedIfFailed(); return { ok: false, error: 'Cannot place Tribe Totem in water or mud.' }; }
    if (ctx.world.isPointInTallgrass(placeX, placeY, CONFIG.TOTEM_RADIUS + 8)) { restoreRelocatedIfFailed(); return { ok: false, error: 'Cannot place Tribe Totem in tallgrass.' }; }
    if (ctx.farmingService.hasFarmlandInRect(placeX, placeY, CONFIG.TOTEM_RADIUS + 4, CONFIG.TOTEM_RADIUS + 4)) { restoreRelocatedIfFailed(); return { ok: false, error: 'Cannot place Tribe Totem on Farmland Soil.' }; }
    if (ctx.world.overlapsAnyNonResourceSolid(placeX, placeY, CONFIG.TOTEM_RADIUS + 10)) { restoreRelocatedIfFailed(); return { ok: false, error: 'Blocked by obstacle.' }; }
    for (const s of ctx.placedStructures.values()) {
      const shw = (s.tilesW * CONFIG.BUILD_GRID_SIZE) / 2;
      const shh = (s.tilesH * CONFIG.BUILD_GRID_SIZE) / 2;
      if (Math.abs(placeX - s.x) < CONFIG.TOTEM_RADIUS + 6 + shw && Math.abs(placeY - s.y) < CONFIG.TOTEM_RADIUS + 6 + shh) {
        restoreRelocatedIfFailed();
        return { ok: false, error: 'Blocked by existing structure.' };
      }
    }
    if (
      ctx.totemService.doesClaimOverlapOtherTotem(
        claimX,
        claimY,
        sizeTiles,
        ctx.placedTotems.values(),
        myTribe.id
      )
    ) {
      restoreRelocatedIfFailed();
      return { ok: false, error: 'Land overlaps another Tribe Totem territory.' };
    }

    const overrideTotemHp = onConsumeCost();
    clearCollidingResourcesAtCircle(ctx, placeX, placeY, CONFIG.TOTEM_RADIUS + 10, now);

    const totem: WorldPlacedTotem = {
      id: ctx.nextTotemId(),
      tribeId: myTribe.id,
      tribeTag: myTribe.tag,
      tribeName: myTribe.name,
      ownerId: myTribe.leaderId,
      x: placeX,
      y: placeY,
      claimX,
      claimY,
      radius: CONFIG.TOTEM_RADIUS,
      level: totemLevel,
      sizeTiles,
      hp: typeof overrideTotemHp === 'number' && overrideTotemHp > 0 ? Math.min(CONFIG.TOTEM_MAX_HP, Math.round(overrideTotemHp)) : CONFIG.TOTEM_MAX_HP,
      maxHp: CONFIG.TOTEM_MAX_HP,
      huntCounts: relocatedState
        ? { ...relocatedState.huntCounts }
        : ctx.totemService.createEmptyHuntCounts(),
      createdAt: now,
      lastDamagedAt: 0
    };
    ctx.placedTotems.set(totem.id, totem);
    ctx.world.addSolidCollider({ kind: 'totem', id: totem.id, x: totem.x, y: totem.y, radius: totem.radius });
    const totemHalfPx = (sizeTiles * CONFIG.BUILD_GRID_SIZE) / 2 + 16;
    const clearBushes = ctx.world.rainforestBushes.collectInRect(claimX, claimY, totemHalfPx, ctx.world.alteredBushIds, ctx.world.relocatedBushIds);
    for (let i = 0; i < clearBushes.length; i++) {
      const b = clearBushes[i];
      if (b.destroyedAt !== null) continue;
      b.hp = 0; b.destroyedAt = now; ctx.world.alteredBushIds.add(b.id); ctx.pendingBushRespawns.add(b);
      ctx.emitRosterEvent({ type: 'BUSH_HIT', id: b.id, hp: 0, maxHp: b.maxHp, hasFruit: false, destroyed: true });
    }
    player.structuresBuilt += 1;
    player.score += 50;

    if (collapseZone) {
      for (const [k, z] of Array.from(ctx.brokenTotemZones.entries())) {
        if (z.id === collapseZone.id) ctx.brokenTotemZones.delete(k);
      }
      ctx.emitRosterEvent({
        type: 'TOTEM_COLLAPSE_SYNC',
        zones: Array.from(ctx.brokenTotemZones.values())
      });
    }

    ctx.animalService.expelFromPlayerBases(ctx.placedTotems, ctx.placedStructures);
    ctx.syncStandingBaseAutosave(myTribe.id, now);
    ctx.emitRosterEvent({
      type: 'TOTEM_PLACED',
      totem: ctx.totemService.serializeTotem(totem)
    });
    return { ok: true, action: 'totem_placed', totem };
  }

  // Strict Tribe Totem OR Pole Banner Territory Gate + Chief/High Chief/Chieftain Permission Check
  const tribeClaims = ctx.totemService.findClaimsForTribe(player.tribeId, ctx.placedTotems.values());
  if (tribeClaims.length === 0) {
    return { ok: false, error: 'Must build inside your Tribe Totem or Pole Banner territory.' };
  }
  if (!ctx.tribeManager.hasBuildPermission(player)) {
    return { ok: false, error: 'Only the Chief, High Chief, or Chieftains can build.' };
  }
  const syncAfterPlace = (claim: WorldPlacedTotem) => {
    if (claim.kind !== 'banner') {
      ctx.syncStandingBaseAutosave(claim.tribeId || claim.ownerId, now);
      if (!claim.tribeId) ctx.syncPlayerInventory(player);
    } else ctx.markWorldStateDirty();
  };

  // 1B. Uncapped Connected Floor Tiles (Wooden Tile / Stone Tile — walkable, zero collider)
  if (placeCfg.kind === 'floor_tile') {
    const res = placeFloorTileCore(ctx, player, itemDef, rawX, rawY, onConsumeCost);
    return res.ok ? { ok: true, action: 'floor_tile_placed' } : { ok: false, error: res.error };
  }

  // 2. Placing a Chest or Storage Barrel (capped per survivor & world)
  if (placeCfg.kind === 'chest') {
    const chestCapErr = checkChestBuildLimits(ctx, player.id);
    if (chestCapErr) return { ok: false, error: chestCapErr };
    const placeX = snapTileCenter(rawX);
    const placeY = snapTileCenter(rawY);
    if (Math.hypot(placeX - player.x, placeY - player.y) > placeCfg.maxDistance + 48) {
      return { ok: false, error: 'Place chest closer to your marble.' };
    }
    const chestClaim = ctx.totemService.findCoveringTribeClaim(player.tribeId, placeX, placeY, 31, 31, tribeClaims);
    if (!chestClaim) {
      return { ok: false, error: 'Must build inside your Tribe Totem or Pole Banner territory.' };
    }

    const chestRadius = placeCfg.radius ?? 25;
    const chestSlotCount = placeCfg.chestSlots ?? CONFIG.CHEST_SLOTS;
    if (ctx.world.overlapsWaterOrMud(placeX, placeY, chestRadius)) {
      return { ok: false, error: 'Cannot place chest in water or mud.' };
    }
    if (ctx.farmingService.hasFarmlandInRect(placeX, placeY, chestRadius, chestRadius)) {
      return { ok: false, error: 'Break Farmland Soil with a Pickaxe before building here.' };
    }
    if (
      ctx.world.overlapsAnySolid(placeX, placeY, 21) ||
      doesChestOverlapAnyStructure(ctx.placedStructures, placeX, placeY) ||
      doesStructureOverlapAnyWall(ctx.placedWalls, placeX, placeY, 28, 28)
    ) {
      return { ok: false, error: 'Blocked by obstacle.' };
    }

    onConsumeCost();

    const chest: WorldPlacedChest = {
      id: ctx.nextChestId(),
      x: placeX,
      y: placeY,
      radius: chestRadius,
      ...(placeCfg.variant === 'barrel' ? { variant: 'barrel' as const } : {}),
      ownerId: player.id,
      ownerTribeId: player.tribeId,
      slots: Array(chestSlotCount).fill(null),
      createdAt: now
    };
    ctx.placedChests.set(chest.id, chest);
    ctx.world.addSolidCollider({
      kind: 'chest',
      id: chest.id,
      x: chest.x,
      y: chest.y,
      radius: chest.radius
    });
    player.structuresBuilt += 1;
    player.score += 15;

    syncAfterPlace(chestClaim);
    ctx.emitRosterEvent({
      type: 'CHEST_PLACED',
      chest: {
        id: chest.id,
        x: chest.x,
        y: chest.y,
        radius: chest.radius,
        ...(chest.variant ? { variant: chest.variant } : {}),
        ownerId: chest.ownerId,
        ownerTribeId: chest.ownerTribeId
      }
    });
    return { ok: true, action: 'chest_placed', chest };
  }

  // 3. Placing a Bird's-Eye Line-Placed Long Torch (snaps onto grid lines like a wall!)
  if (placeCfg.kind === 'torch') {
    const torchCapErr = checkTorchBuildLimits(ctx, player.id);
    if (torchCapErr) return { ok: false, error: torchCapErr };
    const torchOri: WallOrientation = orientation === 'v' ? 'v' : 'h';
    const placeX = snapGridLine(rawX);
    const placeY = snapGridLine(rawY);
    if (Math.hypot(placeX - player.x, placeY - player.y) > placeCfg.maxDistance + 48) {
      return { ok: false, error: 'Place Long Torch closer to your marble.' };
    }
    const torchClaim = ctx.totemService.findCoveringTribeClaimPoint(player.tribeId, placeX, placeY, 12, tribeClaims);
    if (!torchClaim) {
      return { ok: false, error: 'Must build inside your Tribe Totem or Pole Banner territory.' };
    }

    for (const t of ctx.placedTorches.values()) {
      if ((t.orientation || 'h') === torchOri && t.x === placeX && t.y === placeY) {
        return { ok: false, error: 'A Long Torch is already placed on this grid line.' };
      }
    }

    onConsumeCost();

    const torch: WorldPlacedTorch = {
      id: ctx.nextTorchId(),
      x: placeX,
      y: placeY,
      orientation: torchOri,
      ownerId: player.id,
      ownerTribeId: player.tribeId,
      createdAt: now
    };
    ctx.placedTorches.set(torch.id, torch);
    player.structuresBuilt += 1;
    player.score += 10;

    syncAfterPlace(torchClaim);
    ctx.emitRosterEvent({ type: 'TORCH_PLACED', torch });
    return { ok: true, action: 'torch_placed', torch };
  }

  // 4. Placing a Wall (2-tile Wooden Wall or 1x1 Wooden Wall)
  if (placeCfg.kind === 'wall') {
    const wallCapErr = checkWallBuildLimits(ctx, player.id);
    if (wallCapErr) return { ok: false, error: wallCapErr };
    const wallOri: WallOrientation = orientation === 'v' ? 'v' : 'h';
    const length = placeCfg.length ?? CONFIG.WALL_LENGTH;
    const is1x1Wall = length <= CONFIG.WALL_1X1_LENGTH + 4;
    const placeX = is1x1Wall && wallOri === 'h' ? snapTileCenter(rawX) : snapGridLine(rawX);
    const placeY = is1x1Wall && wallOri === 'v' ? snapTileCenter(rawY) : snapGridLine(rawY);
    const thickness = placeCfg.thickness ?? CONFIG.WALL_THICKNESS;
    const halfW = wallOri === 'h' ? length / 2 : thickness / 2;
    const halfH = wallOri === 'h' ? thickness / 2 : length / 2;

    if (Math.hypot(placeX - player.x, placeY - player.y) > placeCfg.maxDistance + 48) {
      return { ok: false, error: 'Place wall closer to your marble.' };
    }
    const wallClaim = ctx.totemService.findCoveringTribeClaim(
      player.tribeId,
      placeX,
      placeY,
      wallOri === 'h' ? length / 2 - 2 : 0,
      wallOri === 'v' ? length / 2 - 2 : 0,
      tribeClaims
    );
    if (!wallClaim) {
      return { ok: false, error: 'Walls must stay inside your Tribe Totem or Pole Banner territory.' };
    }

    for (const w of ctx.placedWalls.values()) {
      if (w.orientation === wallOri) {
        const minGap = (w.length + length) / 2 - 2;
        if (wallOri === 'h' && w.y === placeY && Math.abs(w.x - placeX) < minGap) {
          return { ok: false, error: 'A wall already spans this grid line.' };
        }
        if (wallOri === 'v' && w.x === placeX && Math.abs(w.y - placeY) < minGap) {
          return { ok: false, error: 'A wall already spans this grid line.' };
        }
      }
    }
    if (ctx.world.overlapsWaterOrMud(placeX, placeY, 16)) {
      return { ok: false, error: 'Cannot build wall over water or mud.' };
    }
    if (ctx.farmingService.hasFarmlandInRect(placeX, placeY, halfW, halfH)) {
      return { ok: false, error: 'Break Farmland Soil with a Pickaxe before building walls here.' };
    }
    if (ctx.world.overlapsAnySolid(placeX, placeY, 5)) {
      return { ok: false, error: 'Blocked by tree, rock, or structure.' };
    }
    if (doesWallOverlapAnyStructure(ctx.placedStructures, placeX, placeY, wallOri, length)) {
      return { ok: false, error: 'Cannot build walls inside a structure.' };
    }

    const overrideWallHp = onConsumeCost();
    const wallMaxHp = placeCfg.maxHp ?? CONFIG.WALL_MAX_HP;

    const wall: WorldPlacedWall = {
      id: ctx.nextWallId(),
      x: placeX,
      y: placeY,
      orientation: wallOri,
      ...(placeCfg.wallTier === 'stone' ? { wallTier: 'stone' as const } : {}),
      length,
      thickness,
      hp: typeof overrideWallHp === 'number' && overrideWallHp > 0 ? Math.min(wallMaxHp, Math.round(overrideWallHp)) : wallMaxHp,
      maxHp: wallMaxHp,
      ownerId: player.id,
      tribeId: player.tribeId,
      createdAt: now,
      lastDamagedAt: 0
    };
    ctx.placedWalls.set(wall.id, wall);
    ctx.world.addBoxCollider({
      kind: 'wall',
      id: wall.id,
      x: wall.x,
      y: wall.y,
      halfW,
      halfH
    });
    player.structuresBuilt += 1;
    player.score += 15;

    syncAfterPlace(wallClaim);
    ctx.emitRosterEvent({ type: 'WALL_PLACED', wall });
    return { ok: true, action: 'wall_placed', wall };
  }

  // 5. Multi-Tile Structures (Hut, Box Hut, Windmill, Composter, Watchtower, Campfire, Cooking Pot, Dock Hut)
  if (isMultiTileStructureKind(placeCfg.kind)) {
    const sKind: StructureKind = placeCfg.kind;
    const structCapErr = checkStructureBuildLimits(ctx, player.id, sKind);
    if (structCapErr) return { ok: false, error: structCapErr };
    const spec = getStructurePlacementSpec(sKind);
    const resolvedRot: RotationQuarter =
      spec.rotatable && typeof rotationQuarter === 'number'
        ? ((Math.floor(rotationQuarter) & 3) as RotationQuarter)
        : 0;
    const effTiles = getEffectiveStructureTiles(placeCfg.tilesW ?? spec.tilesW, placeCfg.tilesH ?? spec.tilesH, resolvedRot);
    const tilesW = effTiles.tilesW;
    const tilesH = effTiles.tilesH;
    const placeX = tilesW % 2 === 1 ? snapTileCenter(rawX) : snapGridLine(rawX);
    const placeY = tilesH % 2 === 1 ? snapTileCenter(rawY) : snapGridLine(rawY);
    const halfW = (tilesW * CONFIG.BUILD_GRID_SIZE) / 2;
    const halfH = (tilesH * CONFIG.BUILD_GRID_SIZE) / 2;

    if (Math.hypot(placeX - player.x, placeY - player.y) > placeCfg.maxDistance + 64) {
      return { ok: false, error: `Place ${itemDef.name} closer to your marble.` };
    }
    const structClaim = ctx.totemService.findCoveringTribeClaim(
      player.tribeId, placeX, placeY, halfW - 2, halfH - 2, tribeClaims
    );
    if (!structClaim) {
      return { ok: false, error: 'Must build inside your Tribe Totem or Pole Banner territory.' };
    }
    const isGateV = sKind === 'wall_gate' && (resolvedRot & 1) === 1;
    const fpHalfW = sKind === 'wall_gate' ? (isGateV ? 4 : 64) : halfW;
    const fpHalfH = sKind === 'wall_gate' ? (isGateV ? 64 : 4) : halfH;
    if (ctx.farmingService.hasFarmlandInRect(placeX, placeY, Math.max(4, fpHalfW - 4), Math.max(4, fpHalfH - 4))) {
      return { ok: false, error: 'Cannot build over Farmland Soil. Break soil with a Pickaxe first.' };
    }
    if (doesStructureOverlapAnyWall(ctx.placedWalls, placeX, placeY, Math.max(4, fpHalfW - 4), Math.max(4, fpHalfH - 4))) {
      return { ok: false, error: 'Blocked by existing wall.' };
    }
    for (const s of ctx.placedStructures.values()) {
      const sExt = getStructureFootprintHalfExtents(s);
      if (Math.abs(placeX - s.x) < fpHalfW + sExt.halfW - 4 && Math.abs(placeY - s.y) < fpHalfH + sExt.halfH - 4) {
        if (canStructureCoexistInsideBoxHut(sKind, placeX, placeY, fpHalfW, fpHalfH, s)) continue;
        return { ok: false, error: 'Overlaps another structure.' };
      }
    }

    if (sKind === 'dock_hut') {
      const rotAng = (resolvedRot * Math.PI) / 2;
      const landX = placeX - Math.cos(rotAng) * 90;
      const landY = placeY - Math.sin(rotAng) * 90;
      const pierX = placeX + Math.cos(rotAng) * 96;
      const pierY = placeY + Math.sin(rotAng) * 96;
      if (ctx.world.size >= 50000) {
        const landInfo = classifyArchipelagoPoint(landX, landY, ctx.world.size);
        const pierInfo = classifyArchipelagoPoint(pierX, pierY, ctx.world.size);
        if (landInfo.isSeawater) {
          return { ok: false, error: 'Anchor the Coastal Dock House cabin on beach sand or dry shore (rotate with R).' };
        }
        if (pierInfo.radialRatio > 1.16) {
          return { ok: false, error: 'Coastal Dock pier extends too far into deep ocean.' };
        }
      }
      if (ctx.world.overlapsAnySolid(landX, landY, 72) || ctx.world.overlapsAnySolid(pierX, pierY, 54)) {
        return { ok: false, error: 'Blocked by trees, rocks, or existing builds.' };
      }
    } else {
      const checkRadius = sKind === 'wall_gate' ? 14 : Math.max(18, Math.min(halfW, halfH) - 10);
      if (ctx.world.overlapsWaterOrMud(placeX, placeY, checkRadius)) {
        return { ok: false, error: `Cannot build ${itemDef.name} in water or mud.` };
      }
      if (ctx.world.overlapsAnySolid(placeX, placeY, checkRadius)) {
        return { ok: false, error: 'Blocked by trees, rocks, or existing builds.' };
      }
    }

    const overrideStructHp = onConsumeCost();
    const maxHp = placeCfg.maxHp ?? spec.maxHp;
    const structure: WorldPlacedStructure = {
      id: ctx.nextStructureId(),
      kind: sKind,
      x: placeX,
      y: placeY,
      tilesW,
      tilesH,
      rotationQuarter: resolvedRot,
      hp: typeof overrideStructHp === 'number' && overrideStructHp > 0 ? Math.min(maxHp, Math.round(overrideStructHp)) : maxHp,
      maxHp,
      ownerId: player.id,
      tribeId: player.tribeId,
      createdAt: now,
      lastDamagedAt: 0,
      ...(spec.isFuelBurner ? { litUntil: 0 } : {}),
      ...(sKind === 'furnace' ? { furnaceOreCount: 0, furnaceIngotCount: 0, furnaceNextBatchAt: 0 } : {}),
      ...(spec.isWindmill ? { millHopperWheat: 0, millOutputRice: 0, millOutputFlour: 0, millMode: 'rice' as const, millNextBatchAt: 0 } : {}),
      ...(sKind === 'wall_gate' ? { gateOpen: false } : {})
    };
    ctx.placedStructures.set(structure.id, structure);
    ctx.registerStructureColliders(structure);
    player.structuresBuilt += 1;
    player.score += spec.score;

    syncAfterPlace(structClaim);
    ctx.emitRosterEvent({ type: 'STRUCTURE_PLACED', structure });
    return { ok: true, action: 'structure_placed', structure };
  }

  return { ok: false };
}
