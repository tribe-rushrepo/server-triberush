import { CONFIG } from '../../../config/index.js';
import {
  RECIPE_BY_ID,
  getItemDef,
  getMaxStack,
  isBlueprintOnlyPlaceable,
  isNonStackableItem
} from '../../../data/items/index.js';
import type {
  ActiveWorldPlayer,
  InventorySlotItem,
  ItemId,
  WorldBushNode,
  WorldGroundDrop,
  WorldLayerKind,
  WorldPlacedChest
} from '../../../models/types.js';
import { getPlayerWorldLayer, isDropOnPlayerLayer } from '../../underground/UndergroundService.js';
import { handleUndergroundPortalCore } from '../underground/UndergroundPortalHandler.js';
import { getWatchtowerLadderPoints } from '../../terrain/islandArchipelago.js';
import { MUSHROOM_KIND_TO_ITEM } from '../../terrain/mushroomWorldGen.js';
import { BUSH_FRUIT_ITEMS, type WorldRoomContext } from '../roomContext.js';
import { addArrowsToQuiverFirst, clearBowStateForPlayer, handleDropQuiverSlotCore, handleEquipQuiverCore, handleMoveQuiverSlotCore } from '../combat/BowAndQuiverHandler.js';
import { findOccludingWallOrClosedGate } from '../building/StructureWallOcclusionHelper.js';
import { isPlayerGrabbedOrParalyzed, isPlayerOnSurfaceLayer } from './playerStateGuards.js';
import { handleEquipCosmeticCore, handleMoveCosmeticSlotCore } from './CosmeticSlotHandler.js';
import { clampSlotDurability } from './ToolDurabilityHelper.js';

export function addItemToSlotsCore(
  slots: Array<InventorySlotItem | null>,
  maxSlotIndex: number,
  itemId: ItemId,
  count: number,
  durability?: number
): number {
  let remaining = Math.floor(count);
  if (remaining <= 0) return 0;

  const maxPerSlot = getMaxStack(itemId);
  const nonStackable = maxPerSlot <= 1;

  if (!nonStackable) {
    for (let i = 0; i < maxSlotIndex && remaining > 0; i++) {
      const slot = slots[i];
      if (slot && slot.itemId === itemId && slot.count < maxPerSlot) {
        const space = maxPerSlot - slot.count;
        const add = Math.min(space, remaining);
        slot.count += add;
        remaining -= add;
      }
    }
  }

  const resolvedDur = clampSlotDurability(itemId, durability);
  for (let i = 0; i < maxSlotIndex && remaining > 0; i++) {
    if (slots[i] === null) {
      const add = Math.min(maxPerSlot, remaining);
      slots[i] = resolvedDur !== undefined ? { itemId, count: add, durability: resolvedDur } : { itemId, count: add };
      remaining -= add;
    }
  }

  return remaining;
}

export function countPlayerItemCore(player: ActiveWorldPlayer, itemId: ItemId): number {
  let total = 0;
  for (let i = 0; i < player.unlockedSlots; i++) {
    const slot = player.inventory[i];
    if (slot && slot.itemId === itemId) {
      total += slot.count;
    }
  }
  return total;
}

export function deductPlayerItemCore(
  player: ActiveWorldPlayer,
  itemId: ItemId,
  count: number
): void {
  let remaining = count;
  for (let i = player.unlockedSlots - 1; i >= 0 && remaining > 0; i--) {
    const slot = player.inventory[i];
    if (slot && slot.itemId === itemId) {
      const take = Math.min(slot.count, remaining);
      slot.count -= take;
      remaining -= take;
      if (slot.count <= 0) {
        player.inventory[i] = null;
      }
    }
  }
}

export function spawnGroundDropCore(
  ctx: WorldRoomContext, itemId: ItemId, count: number, originX: number, originY: number,
  targetX?: number, targetY?: number, droppedByPlayer = false, durability?: number,
  worldLayer: WorldLayerKind = 'surface', worldLayerInstanceId: number = 0
): WorldGroundDrop {
  const angle = Math.random() * Math.PI * 2;
  const dist = 28 + Math.random() * 44;
  const pad = 42;
  const x = Math.max(
    pad,
    Math.min(ctx.world.size - pad, Math.round(targetX ?? originX + Math.cos(angle) * dist))
  );
  const y = Math.max(
    pad,
    Math.min(ctx.world.size - pad, Math.round(targetY ?? originY + Math.sin(angle) * dist))
  );

  const instId = worldLayer === 'mineshaft' ? worldLayerInstanceId : 0;
  const emitDropEv = (payload: Record<string, unknown>) =>
    worldLayer === 'surface'
      ? ctx.emitRosterEvent(payload)
      : ctx.undergroundService.broadcastToLayer(ctx, worldLayer, instId, payload);

  const maxStack = getMaxStack(itemId);
  if (maxStack > 1) {
    const mergeR = CONFIG.GROUND_DROP_MERGE_RADIUS;
    for (const existing of ctx.groundDrops.values()) {
      const el = existing.worldLayer || 'surface';
      const ei = el === 'mineshaft' ? (existing.worldLayerInstanceId || 0) : 0;
      if (el !== worldLayer || ei !== instId) continue;
      if (existing.itemId !== itemId || existing.count >= maxStack) continue;
      const dx = existing.x - x;
      const dy = existing.y - y;
      if (dx * dx + dy * dy <= mergeR * mergeR && existing.count + count <= maxStack) {
        existing.count += count;
        existing.spawnedAt = Date.now();
        if (droppedByPlayer) existing.droppedByPlayer = true;
        emitDropEv({ type: 'DROP_UPDATED', drop: existing });
        return existing;
      }
    }
  }

  if (ctx.groundDrops.size >= CONFIG.MAX_GROUND_DROPS) {
    const oldestKey = ctx.groundDrops.keys().next().value;
    if (typeof oldestKey === 'number') {
      ctx.groundDrops.delete(oldestKey);
      ctx.emitRosterEvent({
        type: 'DROP_COLLECTED',
        dropId: oldestKey,
        collectorShortId: 0
      });
    }
  }

  const dropDur = clampSlotDurability(itemId, durability);
  const drop: WorldGroundDrop = {
    id: ctx.nextDropId(), itemId, count, x, y, originX: Math.round(originX), originY: Math.round(originY),
    spawnedAt: Date.now(), ...(droppedByPlayer ? { droppedByPlayer: true } : {}),
    ...(dropDur !== undefined ? { durability: dropDur } : {}),
    ...(worldLayer !== 'surface' ? { worldLayer, worldLayerInstanceId: instId } : {})
  };
  ctx.groundDrops.set(drop.id, drop);
  emitDropEv({ type: 'DROP_SPAWNED', drop });
  return drop;
}

export function handlePickupOrHarvestCore(
  ctx: WorldRoomContext,
  playerId: string
): { ok: boolean; pickedCount: number; harvestedBushId?: number; boatInteracted?: boolean } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead || player.aboardTankId || player.aboardViperId) return { ok: false, pickedCount: 0 };

  if (player.aboardBoatId) {
    const boatAct = ctx.pirateBoatService.tryNearestFKeyBoatInteraction({
      player, boats: ctx.placedBoats, world: ctx.world, playersById: ctx.playersById,
      placedWalls: ctx.placedWalls.values(), placedStructures: ctx.placedStructures.values(),
      onBoatUpdated: (b) => ctx.emitRosterEvent({ type: 'BOAT_UPDATED', boat: ctx.pirateBoatService.serializeBoat(b, ctx.playersById) }),
      onPlayerNotice: (message) => ctx.emitPlayerEvent(player.id, { type: 'ACTION_NOTICE', message })
    });
    if (boatAct.handled) {
      if (!boatAct.ok && boatAct.error) ctx.emitPlayerEvent(player.id, { type: 'ACTION_NOTICE', message: boatAct.error });
      return { ok: boatAct.ok, pickedCount: 0, boatInteracted: boatAct.ok };
    }
  }

  const now = Date.now();
  const isUnderground = player.worldLayer === 'cave' || player.worldLayer === 'mineshaft';
  let pickedCount = 0;
  let harvestedBushId: number | undefined;

  let nearestBush: WorldBushNode | null = null;
  let bestBushDist = CONFIG.BUSH_HARVEST_RADIUS;
  const localBushes = isUnderground ? [] : ctx.world.queryNearbyBushes(player.x, player.y);
  for (let i = 0; i < localBushes.length; i++) {
    const b = localBushes[i];
    if (b.destroyedAt !== null || !b.hasFruit) continue;
    const d = Math.hypot(b.x - player.x, b.y - player.y);
    if (d <= bestBushDist) {
      bestBushDist = d;
      nearestBush = b;
    }
  }

  const fruitItem = nearestBush ? BUSH_FRUIT_ITEMS[nearestBush.kind] : undefined;
  if (nearestBush && fruitItem) {
    const leftover = ctx.addItemToSlots(player.inventory, player.unlockedSlots, fruitItem, 1);
    nearestBush.hasFruit = false;
    nearestBush.fruitRegrowAt = now + CONFIG.BUSH_FRUIT_REGROW_MS;
    ctx.pendingBushRespawns.add(nearestBush);
    ctx.world.alteredBushIds.add(nearestBush.id);
    harvestedBushId = nearestBush.id;

    if (leftover > 0) {
      ctx.spawnGroundDrop(fruitItem, leftover, nearestBush.x, nearestBush.y);
    } else {
      pickedCount += 1;
    }

    ctx.emitRosterEvent({
      type: 'BUSH_HIT',
      id: nearestBush.id,
      hp: nearestBush.hp,
      maxHp: nearestBush.maxHp,
      hasFruit: false,
      destroyed: false
    });
  }

  // Forage nearest wild Mushroom (surface only)
  const localMushrooms = isUnderground ? [] : ctx.world.queryNearbyMushrooms(player.x, player.y);
  let nearestMushroom = null as (typeof localMushrooms)[number] | null;
  let bestMushDist = CONFIG.MUSHROOM_PICKUP_RADIUS;
  for (let i = 0; i < localMushrooms.length; i++) {
    const m = localMushrooms[i];
    if (m.pickedAt !== null) continue;
    const d = Math.hypot(m.x - player.x, m.y - player.y);
    if (d <= bestMushDist) {
      bestMushDist = d;
      nearestMushroom = m;
    }
  }
  if (nearestMushroom) {
    const mushItemId = MUSHROOM_KIND_TO_ITEM[nearestMushroom.kind] || 'mushroom_red';
    const remM = ctx.addItemToSlots(player.inventory, player.unlockedSlots, mushItemId, 1);
    nearestMushroom.pickedAt = now;
    ctx.pendingMushroomRespawns.add(nearestMushroom);
    ctx.world.alteredMushroomIds.add(nearestMushroom.id);
    if (remM > 0) ctx.spawnGroundDrop(mushItemId, remM, nearestMushroom.x, nearestMushroom.y);
    else pickedCount += 1;
    const mDef = getItemDef(mushItemId);
    ctx.emitRosterEvent({ type: 'MUSHROOM_PICKED', id: nearestMushroom.id, picked: true });
    ctx.emitPlayerEvent(player.id, {
      type: 'ACTION_NOTICE',
      message: `Foraged +1 ${mDef ? mDef.name : mushItemId}`,
      x: nearestMushroom.x,
      y: nearestMushroom.y
    });
  }

  const emitPickedDropEv = (drop: WorldGroundDrop, payload: Record<string, unknown>) => {
    const dl = drop.worldLayer || 'surface';
    if (dl === 'surface') ctx.emitRosterEvent(payload);
    else ctx.undergroundService.broadcastToLayer(ctx, dl, dl === 'mineshaft' ? (drop.worldLayerInstanceId || 0) : 0, payload);
  };

  for (const drop of ctx.groundDrops.values()) {
    if (!isDropOnPlayerLayer(drop, player)) continue;
    const dist = Math.hypot(drop.x - player.x, drop.y - player.y);
    if (dist > CONFIG.PICKUP_RADIUS) continue;

    const dropDef = getItemDef(drop.itemId);
    if (dropDef?.adminOnlyWeapon) { ctx.groundDrops.delete(drop.id); emitPickedDropEv(drop, { type: 'DROP_COLLECTED', dropId: drop.id, collectorShortId: 0 }); continue; }
    if (isBlueprintOnlyPlaceable(dropDef)) {
      ctx.groundDrops.delete(drop.id);
      if (dropDef.id !== 'tribe_totem') {
        ctx.blueprintService.addStoredBuild(player.tribeId || player.id, dropDef.id, drop.count);
      }
      pickedCount += drop.count;
      emitPickedDropEv(drop, {
        type: 'DROP_COLLECTED',
        dropId: drop.id,
        collectorShortId: player.shortId
      });
      continue;
    }

    const toInvCount = drop.itemId === 'arrow' && player.hasQuiver ? addArrowsToQuiverFirst(player, drop.count) : drop.count;
    const leftover = toInvCount > 0 ? ctx.addItemToSlots(player.inventory, player.unlockedSlots, drop.itemId, toInvCount, drop.durability) : 0;

    if (leftover === 0) {
      ctx.groundDrops.delete(drop.id); pickedCount += drop.count;
      emitPickedDropEv(drop, { type: 'DROP_COLLECTED', dropId: drop.id, collectorShortId: player.shortId });
    } else if (leftover < drop.count) {
      pickedCount += drop.count - leftover; drop.count = leftover;
      emitPickedDropEv(drop, { type: 'DROP_UPDATED', drop });
    }
  }

  if (pickedCount > 0 || harvestedBushId !== undefined) {
    ctx.syncPlayerInventory(player);
    return { ok: true, pickedCount, harvestedBushId };
  }
  if (isUnderground) {
    const act = player.worldLayer === 'cave' ? 'exit_cave' : 'exit_mineshaft';
    const exRes = handleUndergroundPortalCore(ctx, playerId, act, undefined, now);
    return { ok: exRes.ok, pickedCount: 0 };
  }

  const boatBoard = ctx.pirateBoatService.tryNearestFKeyBoatInteraction({
    player,
    boats: ctx.placedBoats,
    world: ctx.world,
    playersById: ctx.playersById,
    placedWalls: ctx.placedWalls.values(),
    placedStructures: ctx.placedStructures.values(),
    onBoatUpdated: (b) =>
      ctx.emitRosterEvent({
        type: 'BOAT_UPDATED',
        boat: ctx.pirateBoatService.serializeBoat(b, ctx.playersById)
      }),
    onPlayerNotice: (message) => ctx.emitPlayerEvent(player.id, { type: 'ACTION_NOTICE', message })
  });
  if (boatBoard.handled) {
    if (!boatBoard.ok && boatBoard.error) {
      ctx.emitPlayerEvent(player.id, { type: 'ACTION_NOTICE', message: boatBoard.error });
    }
    return { ok: boatBoard.ok, pickedCount: 0, boatInteracted: boatBoard.ok };
  }

  for (const s of ctx.placedStructures.values()) {
    if (s.kind !== 'watchtower') continue;
    const pts = getWatchtowerLadderPoints(s.x, s.y, s.rotationQuarter);
    if (Math.hypot(player.x - s.x, player.y - s.y) <= 44) {
      const next = ctx.world.resolvePlayerPosition(pts.dismountX, pts.dismountY);
      player.x = next.x;
      player.y = next.y;
      ctx.emitPlayerEvent(player.id, {
        type: 'ACTION_NOTICE',
        message: 'Climbed down from Watchtower'
      });
      return { ok: true, pickedCount: 0 };
    }
    if (Math.hypot(player.x - pts.ladderX, player.y - pts.ladderY) <= 98) {
      if (isPlayerGrabbedOrParalyzed(player, now) || findOccludingWallOrClosedGate(player.x, player.y, s.x, s.y, ctx.placedWalls.values(), ctx.placedStructures.values())) continue;
      clearBowStateForPlayer(player);
      player.x = s.x; player.y = s.y;
      ctx.emitPlayerEvent(player.id, { type: 'ACTION_NOTICE', message: 'Climbed onto Watchtower' });
      return { ok: true, pickedCount: 0 };
    }
  }

  if (handleUndergroundPortalCore(ctx, playerId, 'enter_cave', undefined, now).ok) return { ok: true, pickedCount: 0 };
  if (handleUndergroundPortalCore(ctx, playerId, 'enter_mineshaft', undefined, now).ok) return { ok: true, pickedCount: 0 };
  return { ok: false, pickedCount: 0 };
}

function resolveAccessibleChestForPlayer(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer,
  chestId: number
): { ok: true; chest?: WorldPlacedChest; slots: Array<InventorySlotItem | null> } | { ok: false; error: string } {
  const chest = isPlayerOnSurfaceLayer(player) ? ctx.placedChests.get(chestId) : undefined;
  if (chest) {
    if (Math.hypot(chest.x - player.x, chest.y - player.y) > CONFIG.CHEST_INTERACT_RADIUS) {
      return { ok: false, error: 'Too far from chest.' };
    }
    const access = ctx.tribeManager.canAccessChest(player, chest, ctx.playersById);
    if (!access.allowed) return { ok: false, error: access.reason || `Locked by [${access.lockedTag || 'TRIBE'}] Tribe.` };
    return { ok: true, chest, slots: chest.slots };
  }
  const mChest = ctx.undergroundService.findAccessibleMineshaftChest(player, chestId, ctx.getDayCycleSnapshot().dayNumber);
  if (!mChest) return { ok: false, error: 'Chest no longer exists.' };
  return { ok: true, slots: mChest.slots };
}

export function handleDropHeldItemCore(
  ctx: WorldRoomContext,
  playerId: string,
  dropAll: boolean = false,
  source: 'inventory' | 'chest' | 'quiver' = 'inventory',
  explicitSlot?: number,
  chestId?: number,
  explicitCount?: number
): { ok: boolean; drop?: WorldGroundDrop; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false };
  if (source === 'quiver') return handleDropQuiverSlotCore(ctx, player, explicitSlot ?? 0, dropAll, explicitCount);

  let slotArr: Array<InventorySlotItem | null>;
  let targetSlot: number;
  let chest: WorldPlacedChest | undefined;
  let mineshaftChestSlots: Array<InventorySlotItem | null> | null = null;

  if (source === 'chest') {
    if (typeof chestId !== 'number' || typeof explicitSlot !== 'number') return { ok: false };
    const resolved = resolveAccessibleChestForPlayer(ctx, player, chestId);
    if (!resolved.ok) return { ok: false, error: resolved.error };
    chest = resolved.chest;
    mineshaftChestSlots = resolved.chest ? null : resolved.slots;
    slotArr = resolved.slots;
    if (explicitSlot < 0 || explicitSlot >= CONFIG.CHEST_SLOTS) return { ok: false };
    targetSlot = explicitSlot;
  } else {
    targetSlot = typeof explicitSlot === 'number' ? explicitSlot : player.activeSlot;
    if (targetSlot < 0 || targetSlot >= player.unlockedSlots) {
      return { ok: false };
    }
    slotArr = player.inventory;
  }

  const slotItem = slotArr[targetSlot];
  if (!slotItem) return { ok: false };
  const slotDefDrop = getItemDef(slotItem.itemId);
  if (slotDefDrop?.adminOnlyCosmetic || slotDefDrop?.adminOnlyWeapon) return { ok: false, error: 'Admin items cannot be dropped.' };
  if (isBlueprintOnlyPlaceable(getItemDef(slotItem.itemId))) {
    slotArr[targetSlot] = null;
    if (slotItem.itemId !== 'tribe_totem') {
      ctx.blueprintService.addStoredBuild(player.tribeId || player.id, slotItem.itemId, slotItem.count);
    }
    ctx.syncPlayerInventory(player);
    return { ok: false, error: 'Builds belong only inside the Base Blueprint.' };
  }

  let dropCount: number;
  if (isNonStackableItem(slotItem.itemId)) {
    dropCount = 1;
  } else if (typeof explicitCount === 'number' && Number.isFinite(explicitCount)) {
    dropCount = Math.max(1, Math.min(slotItem.count, Math.floor(explicitCount)));
  } else {
    dropCount = dropAll ? slotItem.count : 1;
  }
  const itemId = slotItem.itemId;
  const droppedDurability = slotItem.durability;
  slotItem.count -= dropCount;
  if (slotItem.count <= 0) {
    slotArr[targetSlot] = null;
  }

  if (source === 'inventory' && targetSlot === player.activeSlot) clearBowStateForPlayer(player);
  const { layer: dropLayer, instanceId: dropInst } = getPlayerWorldLayer(player);
  const targetX = player.x + Math.cos(player.angle) * 56;
  const targetY = player.y + Math.sin(player.angle) * 56;
  const drop = ctx.spawnGroundDrop(itemId, dropCount, player.x, player.y, targetX, targetY, true, droppedDurability, dropLayer, dropInst);

  if (chest) {
    const chestTotem = ctx.totemService.findTotemForTribe(chest.ownerTribeId, ctx.placedTotems.values()) || ctx.totemService.findTotemForOwner(chest.ownerId, ctx.placedTotems.values());
    ctx.syncStandingBaseAutosave(chestTotem?.tribeId || chestTotem?.ownerId || chest.ownerTribeId || chest.ownerId);
    ctx.emitPlayerEvent(player.id, { type: 'CHEST_STATE', chestId: chest.id, slots: chest.slots });
  } else if (mineshaftChestSlots && typeof chestId === 'number') {
    ctx.emitPlayerEvent(player.id, { type: 'CHEST_STATE', chestId, slots: mineshaftChestSlots });
  } else {
    player.urgentInventorySaveAt = Date.now() + 1500;
    ctx.syncPlayerInventory(player);
  }
  return { ok: true, drop };
}

export function handleMoveSlotCore(
  ctx: WorldRoomContext,
  playerId: string,
  fromSource: 'inventory' | 'chest' | 'quiver' | 'cosmetic_head',
  fromSlot: number,
  toSource: 'inventory' | 'chest' | 'quiver' | 'cosmetic_head',
  toSlot: number,
  chestId?: number
): { ok: boolean; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };
  if (fromSource === 'cosmetic_head' || toSource === 'cosmetic_head') return handleMoveCosmeticSlotCore(ctx, playerId, fromSource, fromSlot, toSource, toSlot);
  if (fromSource === 'quiver' || toSource === 'quiver') {
    let chestForQ: WorldPlacedChest | undefined;
    if (fromSource === 'chest' || toSource === 'chest') {
      if (typeof chestId !== 'number' || !isPlayerOnSurfaceLayer(player)) return { ok: false, error: 'Chest not reachable.' };
      chestForQ = ctx.placedChests.get(chestId);
      if (!chestForQ || Math.hypot(chestForQ.x - player.x, chestForQ.y - player.y) > CONFIG.CHEST_INTERACT_RADIUS) return { ok: false, error: 'Chest not reachable.' };
      if (!ctx.tribeManager.canAccessChest(player, chestForQ, ctx.playersById).allowed) return { ok: false, error: 'Chest locked.' };
    }
    return handleMoveQuiverSlotCore(ctx, player, fromSource, fromSlot, toSource, toSlot, chestForQ);
  }

  if (fromSource === 'inventory' && (fromSlot < 0 || fromSlot >= player.unlockedSlots)) {
    return { ok: false, error: 'Cannot move locked Backpack slots.' };
  }
  if (toSource === 'inventory' && (toSlot < 0 || toSlot >= player.unlockedSlots)) {
    return { ok: false, error: 'Cannot drop into locked Backpack slots.' };
  }

  let chest: WorldPlacedChest | undefined;
  let chestSlotsRef: Array<InventorySlotItem | null> | null = null;
  if (fromSource === 'chest' || toSource === 'chest') {
    if (typeof chestId !== 'number') return { ok: false, error: 'Missing chestId.' };
    const resolved = resolveAccessibleChestForPlayer(ctx, player, chestId);
    if (!resolved.ok) return { ok: false, error: resolved.error };
    chest = resolved.chest;
    chestSlotsRef = resolved.slots;
    if ((fromSource === 'chest' && (fromSlot < 0 || fromSlot >= CONFIG.CHEST_SLOTS)) || (toSource === 'chest' && (toSlot < 0 || toSlot >= CONFIG.CHEST_SLOTS))) {
      return { ok: false, error: 'Invalid chest slot.' };
    }
  }

  if (fromSource === toSource && fromSlot === toSlot) return { ok: true };

  const srcArr = fromSource === 'inventory' ? player.inventory : chestSlotsRef!;
  const dstArr = toSource === 'inventory' ? player.inventory : chestSlotsRef!;
  const srcItem = srcArr[fromSlot];
  if (!srcItem) return { ok: false, error: 'Source slot is empty.' };
  if (isBlueprintOnlyPlaceable(getItemDef(srcItem.itemId))) {
    srcArr[fromSlot] = null;
    if (srcItem.itemId !== 'tribe_totem') {
      ctx.blueprintService.addStoredBuild(player.tribeId || player.id, srcItem.itemId, srcItem.count);
    }
    ctx.syncPlayerInventory(player);
    return { ok: false, error: 'Builds belong only inside the Base Blueprint, not Inventory or Backpack.' };
  }
  const dstItem = dstArr[toSlot];
  if ((fromSource === 'chest' || toSource === 'chest') && (getItemDef(srcItem.itemId)?.adminOnlyWeapon || (dstItem && getItemDef(dstItem.itemId)?.adminOnlyWeapon))) {
    return { ok: false, error: 'Admin weapons cannot be stored in chests.' };
  }

  if (
    dstItem &&
    dstItem.itemId === srcItem.itemId &&
    !isNonStackableItem(srcItem.itemId)
  ) {
    const space = getMaxStack(srcItem.itemId) - dstItem.count;
    if (space > 0) {
      const moveCount = Math.min(space, srcItem.count);
      dstItem.count += moveCount;
      srcItem.count -= moveCount;
      if (srcItem.count <= 0) srcArr[fromSlot] = null;
    }
  } else {
    dstArr[toSlot] = srcItem;
    srcArr[fromSlot] = dstItem || null;
  }

  if (chest) {
    player.urgentInventorySaveAt = Date.now() + 1500;
    const chestTotem =
      ctx.totemService.findTotemForTribe(chest.ownerTribeId, ctx.placedTotems.values()) ||
      ctx.totemService.findTotemForOwner(chest.ownerId, ctx.placedTotems.values());
    ctx.syncStandingBaseAutosave(
      chestTotem?.tribeId || chestTotem?.ownerId || chest.ownerTribeId || chest.ownerId
    );
  }
  if ((fromSource === 'inventory' && fromSlot === player.activeSlot) || (toSource === 'inventory' && toSlot === player.activeSlot)) {
    clearBowStateForPlayer(player);
  }
  ctx.syncPlayerInventory(player);
  if (chestSlotsRef && typeof chestId === 'number') {
    ctx.emitPlayerEvent(player.id, { type: 'CHEST_STATE', chestId, slots: chestSlotsRef });
  }
  return { ok: true };
}

export function handleCraftItemCore(
  ctx: WorldRoomContext,
  playerId: string,
  recipeItemId: ItemId,
  rawCount: number = 1
): { ok: boolean; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };
  const itemDef = RECIPE_BY_ID.get(recipeItemId);
  if (!itemDef || !itemDef.recipe) return { ok: false, error: 'Unknown crafting recipe.' };
  if (itemDef.inDevelopment) return { ok: false, error: `${itemDef.name} is currently In Development.` };
  if (isBlueprintOnlyPlaceable(itemDef)) return { ok: false, error: 'Craft a Base Blueprint and hold it to build structures.' };
  const recipe = itemDef.recipe;
  const craftCount = Math.max(1, Math.min(64, Math.floor(Number.isFinite(rawCount) ? rawCount : 1)));

  for (const cost of recipe.costs) {
    const needed = cost.count * craftCount;
    if (ctx.countPlayerItem(player, cost.itemId) < needed) {
      const costDef = getItemDef(cost.itemId);
      return { ok: false, error: `Need ${needed} ${costDef ? costDef.name : cost.itemId}.` };
    }
  }

  const simSlots: Array<InventorySlotItem | null> = player.inventory
    .slice(0, player.unlockedSlots)
    .map((s) => (s ? { ...s } : null));
  for (const cost of recipe.costs) {
    let rem = cost.count * craftCount;
    for (let i = simSlots.length - 1; i >= 0 && rem > 0; i--) {
      const s = simSlots[i];
      if (s && s.itemId === cost.itemId) {
        const take = Math.min(s.count, rem);
        s.count -= take;
        rem -= take;
        if (s.count <= 0) simSlots[i] = null;
      }
    }
  }

  const totalOutput = recipe.outputCount * craftCount;
  const quiverFree = itemDef.id === 'arrow' && player.hasQuiver
    ? (32 - (player.quiverSlots?.[0]?.itemId === 'arrow' ? player.quiverSlots[0].count : 0)) +
      (32 - (player.quiverSlots?.[1]?.itemId === 'arrow' ? player.quiverSlots[1].count : 0))
    : 0;
  const simInventoryOut = Math.max(0, totalOutput - quiverFree);
  if (simInventoryOut > 0 && ctx.addItemToSlots(simSlots, player.unlockedSlots, itemDef.id, simInventoryOut) > 0) {
    return { ok: false, error: 'Inventory is full.' };
  }

  for (const cost of recipe.costs) ctx.deductPlayerItem(player, cost.itemId, cost.count * craftCount);
  const overflowCraft = itemDef.id === 'arrow' && player.hasQuiver ? addArrowsToQuiverFirst(player, totalOutput) : totalOutput;
  if (overflowCraft > 0) ctx.addItemToSlots(player.inventory, player.unlockedSlots, itemDef.id, overflowCraft);
  player.urgentInventorySaveAt = Date.now() + 1500;
  ctx.syncPlayerInventory(player);
  return { ok: true };
}

export function handleEquipHeldItemCore(
  ctx: WorldRoomContext,
  playerId: string,
  explicitSlot?: number
): { ok: boolean; equippedKind?: 'backpack' | 'quiver'; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };

  const targetSlot = typeof explicitSlot === 'number' && Number.isInteger(explicitSlot) && explicitSlot >= 0 && explicitSlot < player.unlockedSlots ? explicitSlot : player.activeSlot;
  const slotItem = player.inventory[targetSlot];
  if (!slotItem) return { ok: false };
  const itemDef = getItemDef(slotItem.itemId);
  if (!itemDef) return { ok: false };
  if (itemDef.cosmeticSlot === 'head') { const r = handleEquipCosmeticCore(ctx, playerId, { slotIndex: targetSlot }); return { ok: r.ok, error: r.error }; }
  if (!itemDef.equippable) return { ok: false };

  if (itemDef.equippable.kind === 'backpack') {
    if (player.hasBackpack) {
      return { ok: false, error: 'Leather Backpack is already equipped.' };
    }
    slotItem.count -= 1;
    if (slotItem.count <= 0) player.inventory[targetSlot] = null;

    player.hasBackpack = true;
    player.unlockedSlots = Math.min(
      CONFIG.INVENTORY_TOTAL_SLOTS,
      CONFIG.INVENTORY_UNLOCKED_SLOTS + itemDef.equippable.extraSlots
    );

    player.urgentInventorySaveAt = Date.now() + 1500;
    ctx.syncPlayerInventory(player);
    ctx.emitPlayerEvent(player.id, {
      type: 'ACTION_NOTICE',
      message: 'Leather Backpack Equipped (+24 Slots)',
      x: Math.round(player.x),
      y: Math.round(player.y)
    });
    return { ok: true, equippedKind: 'backpack' };
  }
  if (itemDef.equippable.kind === 'quiver') return handleEquipQuiverCore(ctx, player, targetSlot);
  return { ok: false };
}

export function handleOpenChestCore(
  ctx: WorldRoomContext,
  playerId: string,
  chestId: number
): { ok: boolean; chest?: WorldPlacedChest; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };
  const resolved = resolveAccessibleChestForPlayer(ctx, player, chestId);
  if (!resolved.ok) return { ok: false, error: resolved.error };
  ctx.emitPlayerEvent(player.id, { type: 'CHEST_STATE', chestId, slots: resolved.slots });
  return { ok: true, chest: resolved.chest };
}

export function handleSetChestSignCore(
  ctx: WorldRoomContext,
  playerId: string,
  chestId: number,
  itemId: string | null
): { ok: boolean; chest?: WorldPlacedChest; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };
  const chest = isPlayerOnSurfaceLayer(player) ? ctx.placedChests.get(chestId) : undefined;
  if (!chest) {
    const mChest = ctx.undergroundService.findAccessibleMineshaftChest(player, chestId, ctx.getDayCycleSnapshot().dayNumber);
    if (!mChest) return { ok: false, error: 'Chest not found.' };
    ctx.emitPlayerEvent(player.id, { type: 'CHEST_STATE', chestId: mChest.id, slots: mChest.slots });
    return { ok: true };
  }
  if (Math.hypot(chest.x - player.x, chest.y - player.y) > CONFIG.CHEST_INTERACT_RADIUS) {
    return { ok: false, error: 'Walk closer to label this chest.' };
  }
  const access = ctx.tribeManager.canAccessChest(player, chest, ctx.playersById);
  if (!access.allowed) return { ok: false, error: access.reason || 'Only Tribe members can label this chest.' };
  let cleanSign: ItemId | null = null;
  if (typeof itemId === 'string' && itemId.trim().length > 0) {
    const def = getItemDef(itemId.trim());
    if (!def || def.id === 'bare_hands' || def.adminOnlyWeapon || def.adminOnlyCosmetic) return { ok: false, error: 'Invalid chest sign item.' };
    cleanSign = def.id;
  }
  chest.signItemId = cleanSign;
  ctx.markWorldStateDirty();
  if (chest.ownerTribeId || chest.ownerId) ctx.syncStandingBaseAutosave(chest.ownerTribeId || chest.ownerId, Date.now());
  ctx.emitRosterEvent({
    type: 'CHEST_PLACED',
    chest: { id: chest.id, x: chest.x, y: chest.y, radius: chest.radius, ...(chest.variant ? { variant: chest.variant } : {}), ...(typeof chest.rotationQuarter === 'number' ? { rotationQuarter: chest.rotationQuarter } : {}), ownerId: chest.ownerId, ownerTribeId: chest.ownerTribeId, signItemId: chest.signItemId ?? null }
  });
  return { ok: true, chest };
}
