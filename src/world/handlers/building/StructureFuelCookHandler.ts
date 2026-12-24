import { CONFIG } from '../../../config/index.js';
import { COOK_INPUT_COST_MAP, RAW_TO_COOKED_MEAT } from '../../../data/items/food.js';
import { getItemDef } from '../../../data/items/index.js';
import type { ItemId, WorldPlacedStructure } from '../../../models/types.js';
import type { WorldRoomContext } from '../roomContext.js';

export function isStructureLit(s: Pick<WorldPlacedStructure, 'litUntil'>, now = Date.now()): boolean {
  return typeof s.litUntil === 'number' && now < s.litUntil;
}

function pickNextCookableRawId(s: WorldPlacedStructure): ItemId | null {
  const queue = s.cookQueue;
  if (!queue) return null;
  const output = s.cookOutput;
  const canCookRaw = (rawId: ItemId): boolean => {
    const cookedId = RAW_TO_COOKED_MEAT[rawId];
    if (!cookedId) return false;
    const cost = COOK_INPUT_COST_MAP[rawId] ?? 1;
    const queued = queue[rawId] || 0;
    const outCount = output?.[cookedId] || 0;
    return queued >= cost && outCount < CONFIG.COOKING_POT_MAX_OUTPUT;
  };
  if (s.cookActiveRawId && canCookRaw(s.cookActiveRawId)) return s.cookActiveRawId;
  for (const key of Object.keys(queue)) {
    if (canCookRaw(key)) return key;
  }
  return null;
}

export function handleFeedStructureCore(
  ctx: WorldRoomContext,
  playerId: string,
  structureId: number,
  preferredFuel?: 'wood' | 'stick'
): { ok: boolean; litUntil?: number; fuelUsed?: 'wood' | 'stick'; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };

  const s = ctx.placedStructures.get(structureId);
  if (!s || (s.kind !== 'campfire' && s.kind !== 'cooking_pot')) {
    return { ok: false, error: 'Campfire or Cooking Pot not found.' };
  }

  if (Math.hypot(s.x - player.x, s.y - player.y) > 205) {
    return {
      ok: false,
      error: `Walk closer to the ${s.kind === 'campfire' ? 'Campfire' : 'Cooking Pot'}.`
    };
  }

  if (s.tribeId) {
    if (player.tribeId !== s.tribeId) {
      return { ok: false, error: 'Only Tribe members can fuel this structure.' };
    }
  } else if (s.ownerId !== player.id) {
    return { ok: false, error: 'This structure belongs to another survivor.' };
  }

  const now = Date.now();

  if (s.kind === 'campfire') {
    const woodCost = CONFIG.CAMPFIRE_FUEL_WOOD_COST;
    const stickCost = CONFIG.CAMPFIRE_FUEL_STICK_COST;
    const woodOwned = ctx.countPlayerItem(player, 'wood');
    const stickOwned = ctx.countPlayerItem(player, 'stick');
    const heldId = player.inventory[player.activeSlot]?.itemId;

    const useSticks =
      preferredFuel === 'stick'
        ? true
        : preferredFuel === 'wood'
          ? false
          : (heldId === 'stick' && stickOwned >= stickCost) ||
            (woodOwned < woodCost && stickOwned >= stickCost);

    if (useSticks) {
      if (stickOwned < stickCost) {
        return { ok: false, error: `Need ${stickCost} Sticks to light Campfire for 20 minutes.` };
      }
      ctx.deductPlayerItem(player, 'stick', stickCost);
      s.litUntil = now + CONFIG.CAMPFIRE_BURN_DURATION_MS;
      ctx.syncPlayerInventory(player);
      ctx.markWorldStateDirty();
      ctx.emitRosterEvent({ type: 'STRUCTURE_UPDATED', structure: s });
      ctx.emitPlayerEvent(player.id, {
        type: 'ACTION_NOTICE',
        message: `Campfire lit for 20:00 (-${stickCost} Sticks)`,
        x: s.x,
        y: s.y
      });
      return { ok: true, litUntil: s.litUntil, fuelUsed: 'stick' };
    }

    if (woodOwned < woodCost) {
      return {
        ok: false,
        error: `Need ${woodCost} Wood Logs or ${stickCost} Sticks to light Campfire for 20 minutes.`
      };
    }
    ctx.deductPlayerItem(player, 'wood', woodCost);
    s.litUntil = now + CONFIG.CAMPFIRE_BURN_DURATION_MS;
    ctx.syncPlayerInventory(player);
    ctx.markWorldStateDirty();
    ctx.emitRosterEvent({ type: 'STRUCTURE_UPDATED', structure: s });
    ctx.emitPlayerEvent(player.id, {
      type: 'ACTION_NOTICE',
      message: `Campfire lit for 20:00 (-${woodCost} Wood Logs)`,
      x: s.x,
      y: s.y
    });
    return { ok: true, litUntil: s.litUntil, fuelUsed: 'wood' };
  }

  // Cooking Pot: requires 3 Wood Logs + 3 Coal for 10 minutes
  const woodCost = CONFIG.COOKING_POT_FUEL_WOOD_COST;
  const coalCost = CONFIG.COOKING_POT_FUEL_COAL_COST;
  if (
    ctx.countPlayerItem(player, 'wood') < woodCost ||
    ctx.countPlayerItem(player, 'coal') < coalCost
  ) {
    return {
      ok: false,
      error: `Need ${woodCost} Wood Logs and ${coalCost} Coal to light the Cooking Pot for 10 minutes.`
    };
  }

  ctx.deductPlayerItem(player, 'wood', woodCost);
  ctx.deductPlayerItem(player, 'coal', coalCost);
  s.litUntil = now + CONFIG.COOKING_POT_BURN_DURATION_MS;

  // Automatically resume queued dishes if the fire was previously cold
  const resumeRaw = pickNextCookableRawId(s);
  if (resumeRaw && !s.cookNextBatchAt) {
    s.cookActiveRawId = resumeRaw;
    s.cookNextBatchAt = now + CONFIG.COOKING_POT_BATCH_MS;
  }

  ctx.syncPlayerInventory(player);
  ctx.markWorldStateDirty();
  ctx.emitRosterEvent({ type: 'STRUCTURE_UPDATED', structure: s });
  ctx.emitPlayerEvent(player.id, {
    type: 'ACTION_NOTICE',
    message: `Cooking Pot lit for 10:00 (-${woodCost} Wood, -${coalCost} Coal)`,
    x: s.x,
    y: s.y
  });
  return { ok: true, litUntil: s.litUntil, fuelUsed: 'wood' };
}

/**
 * Loads raw meat/crops/flour into the Cooking Pot's timed simmering queue (identical to Windmill hopper).
 * Finished dishes accumulate in `s.cookOutput` as `stepCookingPotsCore` completes each batch timer.
 */
export function handleCookMeatCore(
  ctx: WorldRoomContext,
  playerId: string,
  structureId: number,
  rawItemId: ItemId,
  cookAll = false
): { ok: boolean; cookedItemId?: ItemId; cookedCount?: number; queuedCount?: number; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };

  const s = ctx.placedStructures.get(structureId);
  if (!s || s.kind !== 'cooking_pot') {
    return { ok: false, error: 'Cooking Pot not found.' };
  }

  if (Math.hypot(s.x - player.x, s.y - player.y) > CONFIG.COOKING_POT_INTERACT_RADIUS + 25) {
    return { ok: false, error: 'Walk closer to the Cooking Pot to cook.' };
  }

  if (s.tribeId) {
    if (player.tribeId !== s.tribeId) {
      return { ok: false, error: 'Only Tribe members can use this Cooking Pot.' };
    }
  } else if (s.ownerId !== player.id) {
    return { ok: false, error: 'This Cooking Pot belongs to another survivor.' };
  }

  const now = Date.now();
  if (!isStructureLit(s, now)) {
    return {
      ok: false,
      error: 'Light the Cooking Pot first (requires 3 Wood Logs and 3 Coal for 10 minutes).'
    };
  }

  const cookedItemId = RAW_TO_COOKED_MEAT[rawItemId];
  if (!cookedItemId) {
    return { ok: false, error: 'This item cannot be cooked in the Cooking Pot.' };
  }
  const cookedDef = getItemDef(cookedItemId);
  if (!cookedDef) {
    return { ok: false, error: 'Cooked dish definition missing.' };
  }

  const costPerCraft = COOK_INPUT_COST_MAP[rawItemId] ?? 1;
  const availableRaw = ctx.countPlayerItem(player, rawItemId);
  const maxByBag = Math.floor(availableRaw / costPerCraft);
  if (maxByBag < 1) {
    const rawDef = getItemDef(rawItemId);
    return {
      ok: false,
      error: `Need at least ${costPerCraft} ${rawDef ? rawDef.name : rawItemId} to cook ${cookedDef.name}.`
    };
  }

  const curQueued = s.cookQueue?.[rawItemId] || 0;
  const queueRoom = Math.max(0, CONFIG.COOKING_POT_MAX_QUEUE - curQueued);
  const maxByRoom = Math.floor(queueRoom / costPerCraft);
  const maxBatches = Math.min(maxByBag, maxByRoom);
  if (maxBatches < 1) {
    return { ok: false, error: 'Cooking Pot queue is full for this dish.' };
  }

  const batchCount = cookAll ? maxBatches : 1;
  const totalInputCost = batchCount * costPerCraft;

  ctx.deductPlayerItem(player, rawItemId, totalInputCost);
  if (!s.cookQueue) s.cookQueue = {};
  s.cookQueue[rawItemId] = curQueued + totalInputCost;

  if (!s.cookActiveRawId || !s.cookNextBatchAt || s.cookNextBatchAt <= now) {
    const nextRaw = pickNextCookableRawId(s);
    if (nextRaw) {
      s.cookActiveRawId = nextRaw;
      s.cookNextBatchAt = now + CONFIG.COOKING_POT_BATCH_MS;
    }
  }

  ctx.syncPlayerInventory(player);
  ctx.markWorldStateDirty();
  ctx.emitRosterEvent({ type: 'STRUCTURE_UPDATED', structure: s });
  return { ok: true, cookedItemId, cookedCount: batchCount, queuedCount: batchCount };
}

/**
 * Collects finished cooked food from a Cooking Pot's output tray into the player's inventory.
 * Passing `cookedItemId` collects that specific dish (e.g. clicking/tapping its output slot);
 * omitting it collects all finished dishes currently ready in the pot.
 */
export function handleCollectCookedCore(
  ctx: WorldRoomContext,
  playerId: string,
  structureId: number,
  cookedItemId?: ItemId
): { ok: boolean; collected?: Partial<Record<ItemId, number>>; totalTaken?: number; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };

  const s = ctx.placedStructures.get(structureId);
  if (!s || s.kind !== 'cooking_pot') {
    return { ok: false, error: 'Cooking Pot not found.' };
  }

  if (Math.hypot(s.x - player.x, s.y - player.y) > CONFIG.COOKING_POT_INTERACT_RADIUS + 25) {
    return { ok: false, error: 'Walk closer to collect cooked food.' };
  }

  if (s.tribeId) {
    if (player.tribeId !== s.tribeId) {
      return { ok: false, error: 'Only Tribe members can collect from this Cooking Pot.' };
    }
  } else if (s.ownerId !== player.id) {
    return { ok: false, error: 'This Cooking Pot belongs to another survivor.' };
  }

  const out = s.cookOutput;
  if (!out) return { ok: false, error: 'No cooked food ready to collect.' };

  const targets: ItemId[] = cookedItemId
    ? (out[cookedItemId] || 0) > 0
      ? [cookedItemId]
      : []
    : Object.keys(out).filter((k) => (out[k] || 0) > 0);

  if (targets.length === 0) {
    return { ok: false, error: 'No cooked food ready to collect.' };
  }

  const collected: Partial<Record<ItemId, number>> = {};
  const noticeParts: string[] = [];
  let totalTaken = 0;

  for (let i = 0; i < targets.length; i++) {
    const id = targets[i];
    const avail = out[id] || 0;
    if (avail <= 0) continue;
    const leftover = ctx.addItemToSlots(player.inventory, player.unlockedSlots, id, avail);
    const taken = avail - leftover;
    if (taken <= 0) continue;
    const rem = avail - taken;
    if (rem > 0) out[id] = rem;
    else delete out[id];
    collected[id] = taken;
    totalTaken += taken;
    const def = getItemDef(id);
    noticeParts.push(`+${taken} ${def ? def.name : id}`);
  }

  if (totalTaken <= 0) {
    return { ok: false, error: 'Inventory is full. Free a slot to collect cooked food.' };
  }

  const now = Date.now();
  if (isStructureLit(s, now) && !s.cookNextBatchAt) {
    const nextRaw = pickNextCookableRawId(s);
    if (nextRaw) {
      s.cookActiveRawId = nextRaw;
      s.cookNextBatchAt = now + CONFIG.COOKING_POT_BATCH_MS;
    }
  }

  ctx.syncPlayerInventory(player);
  ctx.markWorldStateDirty();
  ctx.emitRosterEvent({ type: 'STRUCTURE_UPDATED', structure: s });
  ctx.emitPlayerEvent(player.id, {
    type: 'ACTION_NOTICE',
    message: `Collected ${noticeParts.slice(0, 3).join(' & ')}`,
    x: s.x,
    y: s.y
  });
  return { ok: true, collected, totalTaken };
}

/**
 * Authoritative background cooking tick (mirrors Windmill batch processing inside FarmingService.step).
 */
export function stepCookingPotsCore(ctx: WorldRoomContext, now: number): void {
  for (const s of ctx.placedStructures.values()) {
    if (s.kind !== 'cooking_pot') continue;
    const lit = isStructureLit(s, now);
    if (!lit) {
      if (s.cookNextBatchAt) {
        s.cookNextBatchAt = 0;
        ctx.emitRosterEvent({ type: 'STRUCTURE_UPDATED', structure: s });
      }
      continue;
    }

    const activeRaw = pickNextCookableRawId(s);
    if (!activeRaw) {
      if (s.cookNextBatchAt || s.cookActiveRawId) {
        s.cookNextBatchAt = 0;
        s.cookActiveRawId = null;
        ctx.emitRosterEvent({ type: 'STRUCTURE_UPDATED', structure: s });
      }
      continue;
    }

    if (s.cookActiveRawId !== activeRaw || !s.cookNextBatchAt) {
      s.cookActiveRawId = activeRaw;
      s.cookNextBatchAt = now + CONFIG.COOKING_POT_BATCH_MS;
      ctx.emitRosterEvent({ type: 'STRUCTURE_UPDATED', structure: s });
      continue;
    }

    if (now >= s.cookNextBatchAt) {
      const cost = COOK_INPUT_COST_MAP[activeRaw] ?? 1;
      const cookedId = RAW_TO_COOKED_MEAT[activeRaw];
      if (!cookedId) {
        s.cookNextBatchAt = 0;
        s.cookActiveRawId = null;
        continue;
      }
      const nextQueued = (s.cookQueue?.[activeRaw] || 0) - cost;
      if (s.cookQueue) {
        if (nextQueued > 0) s.cookQueue[activeRaw] = nextQueued;
        else delete s.cookQueue[activeRaw];
      }
      if (!s.cookOutput) s.cookOutput = {};
      s.cookOutput[cookedId] = (s.cookOutput[cookedId] || 0) + 1;
      s.lastCookAt = now;

      const nextRaw = pickNextCookableRawId(s);
      s.cookActiveRawId = nextRaw;
      s.cookNextBatchAt = nextRaw ? now + CONFIG.COOKING_POT_BATCH_MS : 0;

      ctx.markWorldStateDirty();
      ctx.emitRosterEvent({ type: 'STRUCTURE_UPDATED', structure: s });
    }
  }
}
