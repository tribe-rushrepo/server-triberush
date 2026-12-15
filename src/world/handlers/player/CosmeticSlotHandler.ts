import { getItemDef } from '../../../data/items/index.js';
import type { ActiveWorldPlayer, ItemId } from '../../../models/types.js';
import type { WorldRoomContext } from '../roomContext.js';

export const KITSUNE_MASK_GRANT_KEY = 'cosmetic_kitsune_mask';

export const ADMIN_COSMETIC_GRANT_KEYS: Readonly<Record<string, string>> = {
  mask_kitsune: KITSUNE_MASK_GRANT_KEY
};

export function isHeadCosmeticItem(itemId: string | null | undefined): boolean {
  if (!itemId) return false;
  return getItemDef(itemId)?.cosmeticSlot === 'head';
}

export function isAdminOnlyCosmeticItem(itemId: string | null | undefined): boolean {
  if (!itemId) return false;
  return Boolean(getItemDef(itemId)?.adminOnlyCosmetic);
}

export function hasAdminCosmeticAccess(player: ActiveWorldPlayer, itemId: string): boolean {
  if (!player.isAdmin) return false;
  if (itemId === 'mask_kitsune') return Boolean(player.hasAdminKitsuneMask);
  return false;
}

export function getUnlockedAdminCosmetics(player: ActiveWorldPlayer): string[] {
  const out: string[] = [];
  if (player.isAdmin && player.hasAdminKitsuneMask) out.push('mask_kitsune');
  return out;
}

export function sanitizeRestoredMaskForPlayer(
  maskId: string | null | undefined,
  isAdmin: boolean,
  hasAdminKitsuneMask: boolean
): string | null {
  if (!maskId || typeof maskId !== 'string') return null;
  const def = getItemDef(maskId);
  if (!def || def.cosmeticSlot !== 'head') return null;
  if (def.adminOnlyCosmetic) {
    if (def.id === 'mask_kitsune' && isAdmin && hasAdminKitsuneMask) return def.id;
    return null;
  }
  return def.id;
}

function findFirstEmptySlot(player: ActiveWorldPlayer): number {
  for (let i = 0; i < player.unlockedSlots; i++) {
    if (!player.inventory[i]) return i;
  }
  return -1;
}

function broadcastPlayerCosmeticSync(ctx: WorldRoomContext, player: ActiveWorldPlayer): void {
  ctx.emitRosterEvent({
    type: 'PLAYER_COSMETIC_SYNC',
    shortId: player.shortId,
    maskId: player.equippedMaskId ?? null
  });
}

export function handleEquipCosmeticCore(
  ctx: WorldRoomContext,
  playerId: string,
  params: { slotIndex?: number; itemId?: ItemId }
): { ok: boolean; maskId?: string | null; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };

  const currentMask = player.equippedMaskId ?? null;
  const currentIsAdmin = isAdminOnlyCosmeticItem(currentMask);

  // Path 1: Equip an Admin SQL-granted bound cosmetic directly from Wardrobe
  if (params.itemId && isAdminOnlyCosmeticItem(params.itemId)) {
    const def = getItemDef(params.itemId);
    if (!def || def.cosmeticSlot !== 'head') return { ok: false, error: 'Unknown cosmetic mask.' };
    if (!hasAdminCosmeticAccess(player, def.id)) {
      return { ok: false, error: 'Unauthorized: Kitsune Mask requires an Admin SQL grant.' };
    }
    if (currentMask === def.id) return { ok: true, maskId: def.id };

    if (currentMask && !currentIsAdmin) {
      const freeSlot = findFirstEmptySlot(player);
      if (freeSlot < 0) return { ok: false, error: 'Inventory is full. Free a slot to swap masks.' };
      player.inventory[freeSlot] = { itemId: currentMask, count: 1 };
    }

    player.equippedMaskId = def.id;
    player.urgentInventorySaveAt = Date.now() + 1500;
    broadcastPlayerCosmeticSync(ctx, player);
    ctx.syncPlayerInventory(player);
    ctx.emitPlayerEvent(player.id, {
      type: 'ACTION_NOTICE',
      message: `${def.name} Equipped`,
      x: Math.round(player.x),
      y: Math.round(player.y)
    });
    return { ok: true, maskId: def.id };
  }

  // Path 2: Equip a regular craftable/looted mask from Inventory slot (or by itemId lookup)
  let sourceIdx = -1;
  if (
    typeof params.slotIndex === 'number' &&
    Number.isInteger(params.slotIndex) &&
    params.slotIndex >= 0 &&
    params.slotIndex < player.unlockedSlots
  ) {
    sourceIdx = params.slotIndex;
  } else if (params.itemId) {
    for (let i = 0; i < player.unlockedSlots; i++) {
      if (player.inventory[i]?.itemId === params.itemId) {
        sourceIdx = i;
        break;
      }
    }
  }

  if (sourceIdx < 0) return { ok: false, error: 'Mask not found in inventory.' };
  const slotItem = player.inventory[sourceIdx];
  if (!slotItem || slotItem.count <= 0) return { ok: false, error: 'Empty inventory slot.' };

  const def = getItemDef(slotItem.itemId);
  if (!def || def.cosmeticSlot !== 'head') {
    return { ok: false, error: 'Only head cosmetic masks can be worn in the Mask slot.' };
  }
  if (def.adminOnlyCosmetic && !hasAdminCosmeticAccess(player, def.id)) {
    return { ok: false, error: 'Unauthorized cosmetic item.' };
  }

  // Consume 1 from source slot and return previous craftable mask cleanly to same slot
  if (slotItem.count > 1) {
    if (currentMask && !currentIsAdmin) {
      const freeSlot = findFirstEmptySlot(player);
      if (freeSlot < 0) return { ok: false, error: 'Inventory is full.' };
      slotItem.count -= 1;
      player.inventory[freeSlot] = { itemId: currentMask, count: 1 };
    } else {
      slotItem.count -= 1;
    }
  } else {
    player.inventory[sourceIdx] =
      currentMask && !currentIsAdmin ? { itemId: currentMask, count: 1 } : null;
  }

  player.equippedMaskId = def.id;
  player.urgentInventorySaveAt = Date.now() + 1500;
  broadcastPlayerCosmeticSync(ctx, player);
  ctx.syncPlayerInventory(player);
  ctx.emitPlayerEvent(player.id, {
    type: 'ACTION_NOTICE',
    message: `${def.name} Equipped`,
    x: Math.round(player.x),
    y: Math.round(player.y)
  });
  return { ok: true, maskId: def.id };
}

export function handleUnequipCosmeticCore(
  ctx: WorldRoomContext,
  playerId: string,
  slot: 'head' = 'head'
): { ok: boolean; maskId?: string | null; error?: string } {
  if (slot !== 'head') return { ok: false, error: 'Unknown cosmetic slot.' };
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };

  const currentMask = player.equippedMaskId ?? null;
  if (!currentMask) return { ok: false, error: 'No mask equipped.' };

  const def = getItemDef(currentMask);
  if (!isAdminOnlyCosmeticItem(currentMask)) {
    const freeSlot = findFirstEmptySlot(player);
    if (freeSlot < 0) return { ok: false, error: 'Inventory is full. Free a slot to unequip mask.' };
    player.inventory[freeSlot] = { itemId: currentMask, count: 1 };
  }

  player.equippedMaskId = null;
  player.urgentInventorySaveAt = Date.now() + 1500;
  broadcastPlayerCosmeticSync(ctx, player);
  ctx.syncPlayerInventory(player);
  ctx.emitPlayerEvent(player.id, {
    type: 'ACTION_NOTICE',
    message: `${def?.name || 'Mask'} Unequipped`,
    x: Math.round(player.x),
    y: Math.round(player.y)
  });
  return { ok: true, maskId: null };
}

export function handleMoveCosmeticSlotCore(
  ctx: WorldRoomContext,
  playerId: string,
  fromSource: 'inventory' | 'chest' | 'quiver' | 'cosmetic_head',
  fromSlot: number,
  toSource: 'inventory' | 'chest' | 'quiver' | 'cosmetic_head',
  toSlot: number
): { ok: boolean; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };

  if (toSource === 'cosmetic_head') {
    if (fromSource !== 'inventory') {
      return { ok: false, error: 'Move masks from your Inventory into the Mask slot.' };
    }
    const res = handleEquipCosmeticCore(ctx, playerId, { slotIndex: fromSlot });
    return { ok: res.ok, error: res.error };
  }

  if (fromSource === 'cosmetic_head') {
    if (toSource !== 'inventory') {
      return { ok: false, error: 'Unequip masks into your Inventory.' };
    }
    const currentMask = player.equippedMaskId ?? null;
    if (!currentMask) return { ok: false, error: 'No mask equipped.' };
    if (isAdminOnlyCosmeticItem(currentMask)) {
      const res = handleUnequipCosmeticCore(ctx, playerId, 'head');
      return { ok: res.ok, error: res.error };
    }
    if (!Number.isInteger(toSlot) || toSlot < 0 || toSlot >= player.unlockedSlots) {
      return { ok: false, error: 'Invalid target inventory slot.' };
    }
    const targetItem = player.inventory[toSlot];
    if (!targetItem) {
      player.inventory[toSlot] = { itemId: currentMask, count: 1 };
      player.equippedMaskId = null;
      player.urgentInventorySaveAt = Date.now() + 1500;
      broadcastPlayerCosmeticSync(ctx, player);
      ctx.syncPlayerInventory(player);
      return { ok: true };
    }
    const targetDef = getItemDef(targetItem.itemId);
    if (targetDef?.cosmeticSlot === 'head' && !targetDef.adminOnlyCosmetic && targetItem.count === 1) {
      player.inventory[toSlot] = { itemId: currentMask, count: 1 };
      player.equippedMaskId = targetDef.id;
      player.urgentInventorySaveAt = Date.now() + 1500;
      broadcastPlayerCosmeticSync(ctx, player);
      ctx.syncPlayerInventory(player);
      return { ok: true };
    }
    const res = handleUnequipCosmeticCore(ctx, playerId, 'head');
    return { ok: res.ok, error: res.error };
  }

  return { ok: false, error: 'Invalid cosmetic move.' };
}
