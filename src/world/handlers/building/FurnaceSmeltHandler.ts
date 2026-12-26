import { CONFIG } from '../../../config/index.js';
import type { StationFuelKind, WorldPlacedStructure } from '../../../models/types.js';
import type { WorldRoomContext } from '../roomContext.js';
import { isPlayerOnSurfaceLayer } from '../player/playerStateGuards.js';

export type FurnaceActionKind = 'load_ore' | 'add_fuel' | 'collect';

export function getFuelBurnDurationMs(fuelType: StationFuelKind): number {
  if (fuelType === 'coal') return CONFIG.FUEL_BURN_COAL_MS;
  if (fuelType === 'wood') return CONFIG.FUEL_BURN_WOOD_MS;
  return CONFIG.FUEL_BURN_STICK_MS;
}

export function formatFuelDurationMmSs(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function applyScaledStationFuel(
  s: WorldPlacedStructure,
  fuelType: StationFuelKind,
  qty: number,
  now: number
): { addedMs: number; totalRemainingMs: number } {
  const safeQty = Math.max(1, Math.min(CONFIG.FUEL_MAX_STACK_PER_LOAD, Math.floor(qty)));
  const addedMs = safeQty * getFuelBurnDurationMs(fuelType);
  const baseUntil = typeof s.litUntil === 'number' && s.litUntil > now ? s.litUntil : now;
  const maxUntil = now + CONFIG.FUEL_MAX_TOTAL_BURN_MS;
  const nextUntil = Math.min(maxUntil, baseUntil + addedMs);
  const totalRemainingMs = Math.max(0, nextUntil - now);
  s.litUntil = nextUntil;
  s.fuelItemId = fuelType;
  s.fuelBurnCapMs = Math.max(totalRemainingMs, addedMs, s.fuelBurnCapMs || 0);
  return { addedMs, totalRemainingMs };
}

export function handleFurnaceActionCore(
  ctx: WorldRoomContext,
  playerId: string,
  structureId: number,
  action: FurnaceActionKind,
  fuelType?: StationFuelKind,
  count?: number
): {
  ok: boolean;
  structure?: WorldPlacedStructure;
  loaded?: number;
  collected?: number;
  litUntil?: number;
  error?: string;
} {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead || !isPlayerOnSurfaceLayer(player)) return { ok: false, error: 'Player not available.' };

  const s = ctx.placedStructures.get(structureId);
  if (!s || s.kind !== 'furnace') return { ok: false, error: 'Stone Furnace not found.' };

  if (Math.hypot(s.x - player.x, s.y - player.y) > CONFIG.FURNACE_INTERACT_RADIUS + 25) {
    return { ok: false, error: 'Walk closer to the Stone Furnace.' };
  }
  if (s.tribeId) {
    if (player.tribeId !== s.tribeId) {
      return { ok: false, error: 'Only Tribe members can use this Stone Furnace.' };
    }
  } else if (s.ownerId !== player.id) {
    return { ok: false, error: 'This Stone Furnace belongs to another survivor.' };
  }

  const now = Date.now();

  if (action === 'add_fuel') {
    const resolvedFuel: StationFuelKind =
      fuelType === 'coal' || fuelType === 'wood' || fuelType === 'stick' ? fuelType : 'coal';
    const owned = ctx.countPlayerItem(player, resolvedFuel);
    const req = Math.max(
      1,
      Math.min(CONFIG.FUEL_MAX_STACK_PER_LOAD, Math.floor(typeof count === 'number' ? count : 1))
    );
    if (owned < 1) {
      return { ok: false, error: `No ${resolvedFuel} in inventory.` };
    }
    const take = Math.min(owned, req);
    ctx.deductPlayerItem(player, resolvedFuel, take);
    const { totalRemainingMs } = applyScaledStationFuel(s, resolvedFuel, take, now);

    if ((s.furnaceOreCount || 0) > 0 && (s.furnaceIngotCount || 0) < CONFIG.FURNACE_MAX_INGOT && !s.furnaceNextBatchAt) {
      s.furnaceNextBatchAt = now + CONFIG.FURNACE_BATCH_MS;
    }

    ctx.syncPlayerInventory(player);
    ctx.markWorldStateDirty();
    ctx.emitRosterEvent({ type: 'STRUCTURE_UPDATED', structure: s });
    ctx.emitPlayerEvent(player.id, {
      type: 'ACTION_NOTICE',
      message: `Furnace lit (${formatFuelDurationMmSs(totalRemainingMs)})`,
      x: s.x,
      y: s.y
    });
    return { ok: true, structure: s, loaded: take, litUntil: s.litUntil };
  }

  if (action === 'load_ore') {
    const owned = ctx.countPlayerItem(player, 'iron_ore');
    if (owned < 1) return { ok: false, error: 'No Raw Iron Ore in inventory.' };
    const curOre = s.furnaceOreCount || 0;
    const room = Math.max(0, CONFIG.FURNACE_MAX_ORE - curOre);
    if (room <= 0) return { ok: false, error: 'Furnace ore slot is full.' };
    const req = Math.max(
      1,
      Math.min(CONFIG.FUEL_MAX_STACK_PER_LOAD, Math.floor(typeof count === 'number' ? count : 1))
    );
    const take = Math.min(owned, room, req);
    ctx.deductPlayerItem(player, 'iron_ore', take);
    s.furnaceOreCount = curOre + take;

    const isLit = typeof s.litUntil === 'number' && now < s.litUntil;
    if (isLit && (s.furnaceIngotCount || 0) < CONFIG.FURNACE_MAX_INGOT && (!s.furnaceNextBatchAt || s.furnaceNextBatchAt <= now)) {
      s.furnaceNextBatchAt = now + CONFIG.FURNACE_BATCH_MS;
    }

    ctx.syncPlayerInventory(player);
    ctx.markWorldStateDirty();
    ctx.emitRosterEvent({ type: 'STRUCTURE_UPDATED', structure: s });
    return { ok: true, structure: s, loaded: take };
  }

  // action === 'collect'
  const avail = s.furnaceIngotCount || 0;
  if (avail <= 0) return { ok: false, error: 'No Iron Ingots ready to collect.' };
  const leftover = ctx.addItemToSlots(player.inventory, player.unlockedSlots, 'iron_ingot', avail);
  const taken = avail - leftover;
  if (taken <= 0) {
    return { ok: false, error: 'Inventory is full. Free a slot to collect Iron Ingots.' };
  }
  s.furnaceIngotCount = avail - taken;
  const isLit = typeof s.litUntil === 'number' && now < s.litUntil;
  if (isLit && (s.furnaceOreCount || 0) > 0 && s.furnaceIngotCount < CONFIG.FURNACE_MAX_INGOT && !s.furnaceNextBatchAt) {
    s.furnaceNextBatchAt = now + CONFIG.FURNACE_BATCH_MS;
  }

  ctx.syncPlayerInventory(player);
  ctx.markWorldStateDirty();
  ctx.emitRosterEvent({ type: 'STRUCTURE_UPDATED', structure: s });
  ctx.emitPlayerEvent(player.id, {
    type: 'ACTION_NOTICE',
    message: `+${taken} Iron Ingot`,
    x: s.x,
    y: s.y
  });
  return { ok: true, structure: s, collected: taken };
}

export function stepFurnacesCore(ctx: WorldRoomContext, now: number): void {
  for (const s of ctx.placedStructures.values()) {
    if (s.kind !== 'furnace') continue;
    const isLit = typeof s.litUntil === 'number' && now < s.litUntil;
    if (!isLit) {
      if (s.furnaceNextBatchAt || s.fuelItemId) {
        s.furnaceNextBatchAt = 0;
        s.fuelItemId = null;
        s.fuelBurnCapMs = 0;
        ctx.emitRosterEvent({ type: 'STRUCTURE_UPDATED', structure: s });
      }
      continue;
    }

    const ore = s.furnaceOreCount || 0;
    const ingots = s.furnaceIngotCount || 0;
    if (ore <= 0 || ingots >= CONFIG.FURNACE_MAX_INGOT) {
      if (s.furnaceNextBatchAt) {
        s.furnaceNextBatchAt = 0;
        ctx.emitRosterEvent({ type: 'STRUCTURE_UPDATED', structure: s });
      }
      continue;
    }

    if (!s.furnaceNextBatchAt) {
      s.furnaceNextBatchAt = now + CONFIG.FURNACE_BATCH_MS;
      ctx.emitRosterEvent({ type: 'STRUCTURE_UPDATED', structure: s });
      continue;
    }

    if (now >= s.furnaceNextBatchAt) {
      s.furnaceOreCount = ore - 1;
      s.furnaceIngotCount = ingots + 1;
      s.furnaceNextBatchAt =
        s.furnaceOreCount > 0 && s.furnaceIngotCount < CONFIG.FURNACE_MAX_INGOT
          ? now + CONFIG.FURNACE_BATCH_MS
          : 0;
      ctx.markWorldStateDirty();
      ctx.emitRosterEvent({ type: 'STRUCTURE_UPDATED', structure: s });
    }
  }
}

export function stepCompostersCore(ctx: WorldRoomContext, now: number): void {
  for (const s of ctx.placedStructures.values()) {
    if (s.kind !== 'composter') continue;
    const queued = s.composterQueue || 0;
    const target: 'corn_seed' | 'potato_seed' = s.composterTarget === 'potato_seed' ? 'potato_seed' : 'corn_seed';
    const curOut = s.composterOutput?.[target] || 0;
    if (queued <= 0 || curOut >= CONFIG.COMPOSTER_MAX_OUTPUT) {
      if (s.composterNextBatchAt) {
        s.composterNextBatchAt = 0;
        ctx.emitRosterEvent({ type: 'STRUCTURE_UPDATED', structure: s });
      }
      continue;
    }
    if (!s.composterNextBatchAt) {
      s.composterNextBatchAt = now + CONFIG.COMPOSTER_BATCH_MS;
      ctx.emitRosterEvent({ type: 'STRUCTURE_UPDATED', structure: s });
      continue;
    }
    if (now >= s.composterNextBatchAt) {
      s.composterQueue = queued - 1;
      if (!s.composterOutput) s.composterOutput = {};
      s.composterOutput[target] = curOut + 1;
      s.composterNextBatchAt =
        s.composterQueue > 0 && (s.composterOutput[target] || 0) < CONFIG.COMPOSTER_MAX_OUTPUT
          ? now + CONFIG.COMPOSTER_BATCH_MS
          : 0;
      ctx.markWorldStateDirty();
      ctx.emitRosterEvent({ type: 'STRUCTURE_UPDATED', structure: s });
    }
  }
}
