import { CONFIG } from '../../../config/index.js';
import { getItemDef, getMaxStack } from '../../../data/items/index.js';
import type { ActiveWorldPlayer, InventorySlotItem, WorldPlacedChest } from '../../../models/types.js';
import { findElevatedWatchtowerForPoint } from '../building/StructureWallOcclusionHelper.js';
import { getPlayerWorldLayer } from '../../underground/UndergroundService.js';
import { isPlayerGrabbedOrParalyzed } from '../player/playerStateGuards.js';
import type { WorldRoomContext } from '../roomContext.js';

export function ensureQuiverSlots(
  player: ActiveWorldPlayer
): [InventorySlotItem | null, InventorySlotItem | null] {
  if (!player.quiverSlots || player.quiverSlots.length !== CONFIG.QUIVER_SLOTS) {
    player.quiverSlots = [null, null];
  }
  return player.quiverSlots;
}

export function getPlayerQuiverArrowCount(player: ActiveWorldPlayer): number {
  if (!player.hasQuiver || !player.quiverSlots) return 0;
  let total = 0;
  for (let i = 0; i < player.quiverSlots.length; i++) {
    const sl = player.quiverSlots[i];
    if (sl && sl.itemId === 'arrow' && sl.count > 0) total += sl.count;
  }
  return total;
}

export function getPlayerQuiverFillLevel(player: ActiveWorldPlayer): 0 | 1 | 2 {
  if (!player.hasQuiver) return 0;
  const total = getPlayerQuiverArrowCount(player);
  if (total <= 0) return 0;
  return total <= CONFIG.MAX_STACK_SIZE ? 1 : 2;
}

export function countPlayerTotalArrows(player: ActiveWorldPlayer): number {
  let total = getPlayerQuiverArrowCount(player);
  for (let i = 0; i < player.unlockedSlots; i++) {
    const sl = player.inventory[i];
    if (sl && sl.itemId === 'arrow' && sl.count > 0) total += sl.count;
  }
  return total;
}

export function addArrowsToQuiverFirst(player: ActiveWorldPlayer, count: number): number {
  let remaining = Math.floor(count);
  if (remaining <= 0 || !player.hasQuiver) return remaining;
  const qSlots = ensureQuiverSlots(player);
  const maxStack = getMaxStack('arrow');

  for (let i = 0; i < qSlots.length && remaining > 0; i++) {
    const sl = qSlots[i];
    if (sl && sl.itemId === 'arrow' && sl.count < maxStack) {
      const add = Math.min(maxStack - sl.count, remaining);
      sl.count += add;
      remaining -= add;
    }
  }
  for (let i = 0; i < qSlots.length && remaining > 0; i++) {
    if (!qSlots[i]) {
      const add = Math.min(maxStack, remaining);
      qSlots[i] = { itemId: 'arrow', count: add };
      remaining -= add;
    }
  }
  return remaining;
}

export function consumeOneArrowFromPlayer(player: ActiveWorldPlayer): boolean {
  if (player.hasQuiver && player.quiverSlots) {
    for (let i = player.quiverSlots.length - 1; i >= 0; i--) {
      const sl = player.quiverSlots[i];
      if (sl && sl.itemId === 'arrow' && sl.count > 0) {
        sl.count -= 1;
        if (sl.count <= 0) player.quiverSlots[i] = null;
        return true;
      }
    }
  }
  for (let i = player.unlockedSlots - 1; i >= 0; i--) {
    const sl = player.inventory[i];
    if (sl && sl.itemId === 'arrow' && sl.count > 0) {
      sl.count -= 1;
      if (sl.count <= 0) player.inventory[i] = null;
      return true;
    }
  }
  return false;
}

export function isHoldingHuntingBow(player: ActiveWorldPlayer): boolean {
  const held = player.inventory[player.activeSlot];
  return Boolean(held && held.itemId === 'wooden_bow' && held.count > 0);
}

export function computeBowCharge(player: ActiveWorldPlayer, now: number): number {
  if (!player.bowChargeStartedAt || player.bowChargeStartedAt <= 0 || !isHoldingHuntingBow(player)) {
    return 0;
  }
  return Math.max(0, Math.min(1, (now - player.bowChargeStartedAt) / CONFIG.BOW_FULL_CHARGE_MS));
}

export function isBowDrawing(player: ActiveWorldPlayer, now: number): boolean {
  return Boolean(
    player.bowChargeStartedAt &&
      player.bowChargeStartedAt > 0 &&
      isHoldingHuntingBow(player) &&
      now >= (player.bowReloadUntil || 0)
  );
}

export function isBowReloading(player: ActiveWorldPlayer, now: number): boolean {
  return Boolean(player.bowReloadUntil && now < player.bowReloadUntil && isHoldingHuntingBow(player));
}

/**
 * Progressive charge movement slowdown:
 * - Drawing bow (0% -> 100%): smoothly slows 0.86x -> 0.48x (sprint suppressed)
 * - Reloading after shot (580ms): 0.92x
 * - Normal walking/sprinting: 1.0x
 */
const NORMAL_BOW_MOVE = Object.freeze({ speedMult: 1.0, allowSprint: true });
const RELOAD_BOW_MOVE = Object.freeze({ speedMult: 0.92, allowSprint: false });

export function computeBowMovementMultiplier(player: ActiveWorldPlayer, now: number): {
  speedMult: number;
  allowSprint: boolean;
} {
  if (player.bowChargeStartedAt && player.bowChargeStartedAt > 0 && !isHoldingHuntingBow(player)) {
    player.bowChargeStartedAt = 0;
  }
  if (isBowDrawing(player, now)) {
    const charge = computeBowCharge(player, now);
    const mult = Math.max(0.48, Math.min(0.86, 0.86 - 0.38 * Math.pow(charge, 1.15)));
    return { speedMult: mult, allowSprint: false };
  }
  if (isBowReloading(player, now)) {
    return RELOAD_BOW_MOVE;
  }
  return NORMAL_BOW_MOVE;
}

export function clearBowStateForPlayer(player: ActiveWorldPlayer): void {
  player.bowChargeStartedAt = 0;
}

export function handleEquipQuiverCore(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer,
  targetSlot: number
): { ok: boolean; equippedKind?: 'quiver'; error?: string } {
  if (player.hasQuiver) {
    return { ok: false, error: 'Leather Back Quiver is already equipped.' };
  }
  const slotItem = player.inventory[targetSlot];
  if (!slotItem || slotItem.itemId !== 'arrow_quiver') return { ok: false };

  slotItem.count -= 1;
  if (slotItem.count <= 0) player.inventory[targetSlot] = null;

  player.hasQuiver = true;
  player.quiverSlots = [null, null];

  // Auto-load any existing arrows from regular inventory into the 2 quiver slots
  for (let i = 0; i < player.unlockedSlots; i++) {
    const sl = player.inventory[i];
    if (!sl || sl.itemId !== 'arrow' || sl.count <= 0) continue;
    const leftover = addArrowsToQuiverFirst(player, sl.count);
    if (leftover <= 0) player.inventory[i] = null;
    else sl.count = leftover;
  }

  player.urgentInventorySaveAt = Date.now() + 1500;
  ctx.syncPlayerInventory(player);
  ctx.emitPlayerEvent(player.id, {
    type: 'ACTION_NOTICE',
    message: 'Leather Back Quiver Equipped (2 Arrow Stacks)',
    x: Math.round(player.x),
    y: Math.round(player.y)
  });
  return { ok: true, equippedKind: 'quiver' };
}

export function handleMoveQuiverSlotCore(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer,
  fromSource: 'inventory' | 'chest' | 'quiver',
  fromSlot: number,
  toSource: 'inventory' | 'chest' | 'quiver',
  toSlot: number,
  chest?: WorldPlacedChest
): { ok: boolean; error?: string } {
  if (!player.hasQuiver) return { ok: false, error: 'Equip a Leather Back Quiver first.' };
  const qSlots = ensureQuiverSlots(player);
  if (fromSource === 'quiver' && (fromSlot < 0 || fromSlot >= CONFIG.QUIVER_SLOTS)) {
    return { ok: false, error: 'Invalid quiver slot.' };
  }
  if (toSource === 'quiver' && (toSlot < 0 || toSlot >= CONFIG.QUIVER_SLOTS)) {
    return { ok: false, error: 'Invalid quiver slot.' };
  }
  if (fromSource === 'inventory' && (fromSlot < 0 || fromSlot >= player.unlockedSlots)) {
    return { ok: false, error: 'Cannot move locked Backpack slots.' };
  }
  if (toSource === 'inventory' && (toSlot < 0 || toSlot >= player.unlockedSlots)) {
    return { ok: false, error: 'Cannot drop into locked Backpack slots.' };
  }
  if (fromSource === 'chest' && (!chest || fromSlot < 0 || fromSlot >= CONFIG.CHEST_SLOTS)) {
    return { ok: false, error: 'Invalid chest slot.' };
  }
  if (toSource === 'chest' && (!chest || toSlot < 0 || toSlot >= CONFIG.CHEST_SLOTS)) {
    return { ok: false, error: 'Invalid chest slot.' };
  }
  if (fromSource === toSource && fromSlot === toSlot) return { ok: true };

  const srcArr = fromSource === 'quiver' ? qSlots : fromSource === 'inventory' ? player.inventory : chest!.slots;
  const dstArr = toSource === 'quiver' ? qSlots : toSource === 'inventory' ? player.inventory : chest!.slots;
  const srcItem = srcArr[fromSlot];
  if (!srcItem) return { ok: false, error: 'Source slot is empty.' };
  const dstItem = dstArr[toSlot];

  if (toSource === 'quiver' && srcItem.itemId !== 'arrow') {
    return { ok: false, error: 'Back Quiver only stores Arrows.' };
  }
  if (fromSource === 'quiver' && dstItem && dstItem.itemId !== 'arrow') {
    return { ok: false, error: 'Back Quiver only stores Arrows.' };
  }

  if (dstItem && dstItem.itemId === srcItem.itemId) {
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

  player.urgentInventorySaveAt = Date.now() + 1500;
  ctx.syncPlayerInventory(player);
  if (chest) {
    const chestTotem =
      ctx.totemService.findTotemForTribe(chest.ownerTribeId, ctx.placedTotems.values()) ||
      ctx.totemService.findTotemForOwner(chest.ownerId, ctx.placedTotems.values());
    ctx.syncStandingBaseAutosave(chestTotem?.tribeId || chestTotem?.ownerId || chest.ownerTribeId || chest.ownerId);
    ctx.emitPlayerEvent(player.id, { type: 'CHEST_STATE', chestId: chest.id, slots: chest.slots });
  }
  return { ok: true };
}

export function handleDropQuiverSlotCore(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer,
  slotIdx: number,
  dropAll: boolean,
  explicitCount?: number
): { ok: boolean; error?: string } {
  if (!player.hasQuiver) return { ok: false, error: 'No Back Quiver equipped.' };
  const qSlots = ensureQuiverSlots(player);
  if (!Number.isInteger(slotIdx) || slotIdx < 0 || slotIdx >= CONFIG.QUIVER_SLOTS) {
    return { ok: false, error: 'Invalid quiver slot.' };
  }
  const slotItem = qSlots[slotIdx];
  if (!slotItem || slotItem.count <= 0) return { ok: false, error: 'Quiver slot is empty.' };

  const dropCount =
    typeof explicitCount === 'number' && Number.isInteger(explicitCount) && explicitCount > 0
      ? Math.min(slotItem.count, explicitCount)
      : dropAll
        ? slotItem.count
        : 1;
  slotItem.count -= dropCount;
  if (slotItem.count <= 0) qSlots[slotIdx] = null;

  const { layer: dropLayer, instanceId: dropInst } = getPlayerWorldLayer(player);
  const targetX = player.x + Math.cos(player.angle) * 52;
  const targetY = player.y + Math.sin(player.angle) * 52;
  ctx.spawnGroundDrop('arrow', dropCount, player.x, player.y, targetX, targetY, true, undefined, dropLayer, dropInst);
  player.urgentInventorySaveAt = Date.now() + 1500;
  ctx.syncPlayerInventory(player);
  return { ok: true };
}

export function handleBowActionCore(
  ctx: WorldRoomContext,
  playerId: string,
  action: 'start' | 'release' | 'cancel',
  angle?: number,
  now: number = Date.now()
): { ok: boolean; fired?: boolean; charge?: number; damage?: number; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };
  if (
    player.seatedBenchId ||
    player.aboardBoatId ||
    player.aboardTankId ||
    player.aboardViperId ||
    isPlayerGrabbedOrParalyzed(player, now)
  ) {
    clearBowStateForPlayer(player);
    return { ok: false };
  }
  if (typeof angle === 'number' && Number.isFinite(angle)) {
    let a = angle % (Math.PI * 2);
    if (a > Math.PI) a -= Math.PI * 2;
    if (a < -Math.PI) a += Math.PI * 2;
    player.angle = a;
  }

  if (action === 'cancel') {
    clearBowStateForPlayer(player);
    return { ok: true };
  }

  if (!isHoldingHuntingBow(player)) {
    clearBowStateForPlayer(player);
    return { ok: false, error: 'Equip your Hunting Bow to draw.' };
  }

  if (action === 'start') {
    if (now < (player.bowReloadUntil || 0)) {
      return { ok: false, error: 'Reloading arrow...' };
    }
    if (countPlayerTotalArrows(player) <= 0) {
      clearBowStateForPlayer(player);
      ctx.emitPlayerEvent(player.id, {
        type: 'ACTION_NOTICE',
        message: 'Need Arrows (craft 2 Stick + 1 Feather + 1 Coal)',
        x: Math.round(player.x),
        y: Math.round(player.y)
      });
      return { ok: false, error: 'Need Arrows.' };
    }
    if (!player.bowChargeStartedAt || player.bowChargeStartedAt <= 0) {
      player.bowChargeStartedAt = now;
    }
    return { ok: true };
  }

  // action === 'release'
  if (now < (player.bowReloadUntil || 0)) {
    clearBowStateForPlayer(player);
    return { ok: false, error: 'Reloading arrow...' };
  }
  if (!player.bowChargeStartedAt || player.bowChargeStartedAt <= 0) {
    return { ok: false, error: 'Bow is not drawn.' };
  }
  if (!consumeOneArrowFromPlayer(player)) {
    clearBowStateForPlayer(player);
    return { ok: false, error: 'Need Arrows.' };
  }

  const charge = computeBowCharge(player, now);
  player.bowChargeStartedAt = 0;
  player.bowReloadUntil = now + CONFIG.BOW_RELOAD_MS;
  player.bowLastFiredAt = now;

  const muzzleX = player.x + Math.cos(player.angle) * (CONFIG.PLAYER_RADIUS + 18);
  const muzzleY = player.y + Math.sin(player.angle) * (CONFIG.PLAYER_RADIUS + 18);
  const ownerName = player.tribeTag ? `[${player.tribeTag}] ${player.username}` : player.username;
  const { layer: arrowLayer, instanceId: arrowInst } = getPlayerWorldLayer(player);
  const shooterWatchtower =
    arrowLayer === 'surface'
      ? findElevatedWatchtowerForPoint(ctx.placedStructures.values(), player.x, player.y)
      : null;

  const arrow = ctx.projectileService.spawnArrow(
    ctx,
    {
      ownerId: player.id,
      ownerShortId: player.shortId,
      ownerTribeId: player.tribeId,
      ownerName,
      isNpc: false,
      x: muzzleX,
      y: muzzleY,
      originX: player.x,
      originY: player.y,
      angle: player.angle,
      charge,
      elevatedWatchtowerId: shooterWatchtower ? shooterWatchtower.id : null,
      worldLayer: arrowLayer,
      worldLayerInstanceId: arrowInst
    },
    now
  );

  player.urgentInventorySaveAt = now + 2000;
  ctx.syncPlayerInventory(player);
  const def = getItemDef('wooden_bow');
  if (def) {
    const reloadPayload = {
      type: 'PLAYER_BOW_RELOAD',
      shortId: player.shortId,
      reloadMs: CONFIG.BOW_RELOAD_MS
    };
    if (arrowLayer === 'surface') {
      ctx.broadcastProximityEvent(player.x, player.y, reloadPayload);
    } else {
      ctx.undergroundService.broadcastToLayer(ctx, arrowLayer, arrowInst, reloadPayload, { x: player.x, y: player.y, maxDist: CONFIG.EVENT_AOI_RADIUS });
    }
  }
  return { ok: true, fired: true, charge, damage: arrow.damage };
}
