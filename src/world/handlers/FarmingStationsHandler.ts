import { CONFIG } from '../../config/index.js';
import type { InventorySlotItem, WorldPlacedStructure } from '../../models/types.js';
import type { WorldRoomContext } from './roomContext.js';

export function handleWindmillActionCore(
  ctx: WorldRoomContext,
  playerId: string,
  structureId: number,
  action: 'load_2' | 'load_all' | 'collect'
): { ok: boolean; structure?: WorldPlacedStructure; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };
  const s = ctx.placedStructures.get(structureId);
  if (!s || s.kind !== 'windmill') return { ok: false, error: 'Windmill not found.' };

  if (Math.hypot(s.x - player.x, s.y - player.y) > CONFIG.WINDMILL_INTERACT_RADIUS + 14) {
    return { ok: false, error: 'Walk closer to use the Windmill.' };
  }
  if (s.tribeId) {
    if (player.tribeId !== s.tribeId) {
      return { ok: false, error: 'Only Tribe members can use this Windmill.' };
    }
  } else if (s.ownerId !== player.id) {
    return { ok: false, error: 'This Windmill belongs to another survivor.' };
  }

  const now = Date.now();
  if (action === 'collect') {
    const avail = s.millOutputRice || 0;
    if (avail <= 0) return { ok: false, error: 'No Grain Rice ready to collect.' };
    const leftover = ctx.addItemToSlots(player.inventory, player.unlockedSlots, 'grain_rice', avail);
    const taken = avail - leftover;
    if (taken <= 0) {
      return { ok: false, error: 'Inventory is full. Free a slot to collect Grain Rice.' };
    }
    s.millOutputRice = avail - taken;
    ctx.syncPlayerInventory(player);
    ctx.markWorldStateDirty();
    ctx.emitRosterEvent({ type: 'STRUCTURE_UPDATED', structure: s });
    ctx.emitPlayerEvent(player.id, {
      type: 'ACTION_NOTICE',
      message: `Collected +${taken} Grain Rice`,
      x: s.x,
      y: s.y
    });
    return { ok: true, structure: s };
  }

  const ownedWheat = ctx.countPlayerItem(player, 'wheat');
  if (ownedWheat < 2) {
    return { ok: false, error: 'Need at least 2 Harvested Wheat to mill Grain Rice.' };
  }
  const curHopper = s.millHopperWheat || 0;
  const room = Math.max(0, CONFIG.WINDMILL_MAX_HOPPER - curHopper);
  const maxPairs = Math.floor(Math.min(ownedWheat, room) / 2);
  if (maxPairs <= 0) return { ok: false, error: 'Windmill hopper is full.' };

  const take = action === 'load_all' ? maxPairs * 2 : 2;
  ctx.deductPlayerItem(player, 'wheat', take);
  s.millHopperWheat = curHopper + take;
  if (!s.millNextBatchAt || s.millNextBatchAt <= now) {
    s.millNextBatchAt = now + CONFIG.WINDMILL_BATCH_MS;
  }

  ctx.syncPlayerInventory(player);
  ctx.markWorldStateDirty();
  ctx.emitRosterEvent({ type: 'STRUCTURE_UPDATED', structure: s });
  return { ok: true, structure: s };
}

export function handleComposterConvertCore(
  ctx: WorldRoomContext,
  playerId: string,
  structureId: number,
  targetSeed: 'corn_seed' | 'potato_seed',
  convertAll: boolean
): { ok: boolean; converted?: number; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };
  const s = ctx.placedStructures.get(structureId);
  if (!s || s.kind !== 'composter') return { ok: false, error: 'Composter not found.' };

  if (Math.hypot(s.x - player.x, s.y - player.y) > CONFIG.COMPOSTER_INTERACT_RADIUS + 14) {
    return { ok: false, error: 'Walk closer to use the Composter.' };
  }
  if (s.tribeId) {
    if (player.tribeId !== s.tribeId) {
      return { ok: false, error: 'Only Tribe members can use this Composter.' };
    }
  } else if (s.ownerId !== player.id) {
    return { ok: false, error: 'This Composter belongs to another survivor.' };
  }

  const avail = ctx.countPlayerItem(player, 'random_seed');
  if (avail < 1) {
    return {
      ok: false,
      error: 'Need at least 1 Random Seed (40% drop when tilling soil with a Hoe).'
    };
  }
  const want = convertAll ? avail : 1;

  // Simulate slot swap before mutating so full bags never lose items
  const sim: Array<InventorySlotItem | null> = player.inventory
    .slice(0, player.unlockedSlots)
    .map((sl) => (sl ? { ...sl } : null));
  let rem = want;
  for (let i = sim.length - 1; i >= 0 && rem > 0; i--) {
    const sl = sim[i];
    if (sl && sl.itemId === 'random_seed') {
      const take = Math.min(sl.count, rem);
      sl.count -= take;
      rem -= take;
      if (sl.count <= 0) sim[i] = null;
    }
  }
  const leftover = ctx.addItemToSlots(sim, player.unlockedSlots, targetSeed, want);
  if (leftover > 0) {
    return { ok: false, error: 'Not enough free inventory space for converted seeds.' };
  }

  ctx.deductPlayerItem(player, 'random_seed', want);
  ctx.addItemToSlots(player.inventory, player.unlockedSlots, targetSeed, want);
  ctx.syncPlayerInventory(player);
  ctx.emitPlayerEvent(player.id, {
    type: 'ACTION_NOTICE',
    message: `Composted ${want} Random Seed -> +${want} ${targetSeed === 'corn_seed' ? 'Corn Seed' : 'Potato Seed'}`,
    x: s.x,
    y: s.y
  });
  return { ok: true, converted: want };
}

export function handleToggleWallGateCore(
  ctx: WorldRoomContext,
  playerId: string,
  structureId: number
): { ok: boolean; gateOpen?: boolean; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };
  const s = ctx.placedStructures.get(structureId);
  if (!s || s.kind !== 'wall_gate') return { ok: false, error: 'Wall Gate not found.' };

  if (Math.hypot(s.x - player.x, s.y - player.y) > CONFIG.WALL_GATE_INTERACT_RADIUS + 18) {
    return { ok: false, error: 'Walk closer to open or close this Wall Gate.' };
  }
  if (s.tribeId) {
    if (player.tribeId !== s.tribeId) {
      return { ok: false, error: 'Locked — Tribe members only.' };
    }
  } else if (s.ownerId !== player.id) {
    return { ok: false, error: 'This Wall Gate belongs to another survivor.' };
  }

  s.gateOpen = !s.gateOpen;
  ctx.registerStructureColliders(s);
  ctx.markWorldStateDirty();
  ctx.emitRosterEvent({ type: 'STRUCTURE_UPDATED', structure: s });
  return { ok: true, gateOpen: s.gateOpen };
}
