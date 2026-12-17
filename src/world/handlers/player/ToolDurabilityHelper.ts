import { getItemDef } from '../../../data/items/index.js';
import type { ActiveWorldPlayer, InventorySlotItem, ItemId } from '../../../models/types.js';
import type { WorldRoomContext } from '../roomContext.js';

export type EncodedSlotTuple = [number, ItemId, number] | [number, ItemId, number, number];

export function migrateLegacyItemId(itemId: ItemId): ItemId {
  return itemId === 'stone_hoe' ? 'wooden_hoe' : itemId;
}

export function getItemMaxDurability(itemId: ItemId): number | null {
  const def = getItemDef(itemId);
  return typeof def?.maxDurability === 'number' && def.maxDurability > 0
    ? def.maxDurability
    : null;
}

export function clampSlotDurability(itemId: ItemId, rawDurability: unknown): number | undefined {
  const maxDur = getItemMaxDurability(itemId);
  if (maxDur === null) return undefined;
  if (typeof rawDurability === 'number' && Number.isFinite(rawDurability)) {
    return Math.max(1, Math.min(maxDur, Math.floor(rawDurability)));
  }
  return maxDur;
}

export function normalizeSlotItem(slot: InventorySlotItem): InventorySlotItem {
  const itemId = migrateLegacyItemId(slot.itemId);
  const dur = clampSlotDurability(itemId, slot.durability);
  return dur !== undefined
    ? { itemId, count: slot.count, durability: dur }
    : { itemId, count: slot.count };
}

export function encodeSlotTuple(
  slotIdx: number,
  slot: InventorySlotItem,
  options?: { allowBlueprintOnly?: boolean; allowAdminCosmetic?: boolean }
): EncodedSlotTuple | null {
  if (!slot || slot.count <= 0 || slot.itemId === 'tribe_totem') return null;
  const migratedId = migrateLegacyItemId(slot.itemId);
  const def = getItemDef(migratedId);
  if (!def || def.deprecated) return null;
  if (!options?.allowAdminCosmetic && def.adminOnlyCosmetic) return null;
  if (!options?.allowBlueprintOnly && def.placeable && def.id !== 'haybale') return null;
  const clampedCount = Math.min(def.maxStack, Math.floor(slot.count));
  if (clampedCount <= 0) return null;
  const maxDur = def.maxDurability;
  if (typeof maxDur === 'number' && maxDur > 0 && typeof slot.durability === 'number' && Number.isFinite(slot.durability)) {
    const dur = Math.max(1, Math.min(maxDur, Math.floor(slot.durability)));
    if (dur < maxDur) return [slotIdx, def.id, clampedCount, dur];
  }
  return [slotIdx, def.id, clampedCount];
}

export function decodeSlotTuple(
  entry: unknown,
  maxSlots: number,
  options?: { allowAdminCosmetic?: boolean }
): { slotIdx: number; item: InventorySlotItem } | null {
  if (!Array.isArray(entry) || entry.length < 3) return null;
  const [slotIdx, rawItemId, count, rawDur] = entry;
  if (typeof slotIdx !== 'number' || !Number.isInteger(slotIdx) || slotIdx < 0 || slotIdx >= maxSlots) {
    return null;
  }
  if (typeof rawItemId !== 'string' || rawItemId === 'tribe_totem') return null;
  const migratedId = migrateLegacyItemId(rawItemId);
  const def = getItemDef(migratedId);
  if (!def || def.deprecated) return null;
  if (!options?.allowAdminCosmetic && def.adminOnlyCosmetic) return null;
  if (typeof count !== 'number' || !Number.isFinite(count) || count <= 0) return null;
  const dur = clampSlotDurability(def.id, rawDur);
  return {
    slotIdx,
    item: {
      itemId: def.id,
      count: Math.min(def.maxStack, Math.floor(count)),
      ...(dur !== undefined ? { durability: dur } : {})
    }
  };
}

/**
 * Decrements durability on the player's currently equipped tool/weapon by `amount` (default 1).
 * When durability hits 0, destroys the item, notifies the player, and syncs inventory immediately.
 */
export function consumeEquippedToolDurabilityCore(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer,
  amount = 1
): { damaged: boolean; broken: boolean; remaining: number | null } {
  const slot = player.inventory[player.activeSlot];
  if (!slot) return { damaged: false, broken: false, remaining: null };
  const def = getItemDef(slot.itemId);
  if (!def || typeof def.maxDurability !== 'number' || def.maxDurability <= 0) {
    return { damaged: false, broken: false, remaining: null };
  }

  const cur =
    typeof slot.durability === 'number' && Number.isFinite(slot.durability)
      ? Math.max(1, Math.min(def.maxDurability, Math.floor(slot.durability)))
      : def.maxDurability;
  const next = cur - Math.max(1, Math.floor(amount));

  if (next <= 0) {
    player.inventory[player.activeSlot] = null;
    player.urgentInventorySaveAt = Date.now() + 1500;
    ctx.syncPlayerInventory(player);
    ctx.emitPlayerEvent(player.id, {
      type: 'ACTION_NOTICE',
      message: `${def.name} broke!`,
      x: Math.round(player.x),
      y: Math.round(player.y)
    });
    return { damaged: true, broken: true, remaining: 0 };
  }

  slot.durability = next;
  player.inventoryDirty = true;
  ctx.syncPlayerInventory(player);
  return { damaged: true, broken: false, remaining: next };
}
