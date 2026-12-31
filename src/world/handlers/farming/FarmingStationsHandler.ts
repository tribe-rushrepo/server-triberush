import { CONFIG } from '../../../config/index.js';
import type { InventorySlotItem, WorldPlacedStructure } from '../../../models/types.js';
import type { WorldRoomContext } from '../roomContext.js';
import { isPlayerOnSurfaceLayer } from '../player/playerStateGuards.js';

export type WindmillActionType =
  | 'load_2'
  | 'load_3'
  | 'load_all'
  | 'load_qty'
  | 'collect'
  | 'collect_flour'
  | 'set_mode_rice'
  | 'set_mode_flour';

export function handleWindmillActionCore(
  ctx: WorldRoomContext,
  playerId: string,
  structureId: number,
  action: WindmillActionType,
  count?: number
): { ok: boolean; structure?: WorldPlacedStructure; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead || !isPlayerOnSurfaceLayer(player)) return { ok: false, error: 'Player not available.' };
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
  if (action === 'set_mode_rice' || action === 'set_mode_flour') {
    s.millMode = action === 'set_mode_flour' ? 'flour' : 'rice';
    const minReq = s.millMode === 'flour' ? 3 : 2;
    s.millNextBatchAt = (s.millHopperWheat || 0) >= minReq ? now + CONFIG.WINDMILL_BATCH_MS : 0;
    ctx.markWorldStateDirty();
    ctx.emitRosterEvent({ type: 'STRUCTURE_UPDATED', structure: s });
    return { ok: true, structure: s };
  }

  if (action === 'collect_flour') {
    const avail = s.millOutputFlour || 0;
    if (avail <= 0) return { ok: false, error: 'No Wheat Flour ready to collect.' };
    const leftover = ctx.addItemToSlots(player.inventory, player.unlockedSlots, 'flour', avail);
    const taken = avail - leftover;
    if (taken <= 0) {
      return { ok: false, error: 'Inventory is full. Free a slot to collect Wheat Flour.' };
    }
    s.millOutputFlour = avail - taken;
    ctx.syncPlayerInventory(player);
    ctx.markWorldStateDirty();
    ctx.emitRosterEvent({ type: 'STRUCTURE_UPDATED', structure: s });
    ctx.emitPlayerEvent(player.id, {
      type: 'ACTION_NOTICE',
      message: `Collected +${taken} Wheat Flour`,
      x: s.x,
      y: s.y
    });
    return { ok: true, structure: s };
  }

  if (action === 'collect') {
    const availRice = s.millOutputRice || 0;
    const availFlour = s.millOutputFlour || 0;
    if (availRice <= 0 && availFlour <= 0) {
      return { ok: false, error: 'No milled Grain Rice or Flour ready to collect.' };
    }
    let takenRice = 0;
    let takenFlour = 0;
    if (availRice > 0) {
      const remR = ctx.addItemToSlots(player.inventory, player.unlockedSlots, 'grain_rice', availRice);
      takenRice = availRice - remR;
      s.millOutputRice = availRice - takenRice;
    }
    if (availFlour > 0) {
      const remF = ctx.addItemToSlots(player.inventory, player.unlockedSlots, 'flour', availFlour);
      takenFlour = availFlour - remF;
      s.millOutputFlour = availFlour - takenFlour;
    }
    if (takenRice <= 0 && takenFlour <= 0) {
      return { ok: false, error: 'Inventory is full. Free a slot to collect milled goods.' };
    }
    ctx.syncPlayerInventory(player);
    ctx.markWorldStateDirty();
    ctx.emitRosterEvent({ type: 'STRUCTURE_UPDATED', structure: s });
    const parts: string[] = [];
    if (takenRice > 0) parts.push(`+${takenRice} Grain Rice`);
    if (takenFlour > 0) parts.push(`+${takenFlour} Wheat Flour`);
    ctx.emitPlayerEvent(player.id, {
      type: 'ACTION_NOTICE',
      message: `Collected ${parts.join(' & ')}`,
      x: s.x,
      y: s.y
    });
    return { ok: true, structure: s };
  }

  const mode = s.millMode === 'flour' || action === 'load_3' ? 'flour' : 'rice';
  if (action === 'load_3') s.millMode = 'flour';
  const batchUnit = mode === 'flour' ? 3 : 2;
  const ownedWheat = ctx.countPlayerItem(player, 'wheat');
  const curHopper = s.millHopperWheat || 0;
  const room = Math.max(0, CONFIG.WINDMILL_MAX_HOPPER - curHopper);

  let take = 0;
  if (action === 'load_qty') {
    const req = Math.max(1, Math.min(32, Math.floor(typeof count === 'number' ? count : 1)));
    take = Math.min(ownedWheat, room, req);
    if (take < 1) return { ok: false, error: room <= 0 ? 'Windmill hopper is full.' : 'No Harvested Wheat in inventory.' };
  } else {
    if (ownedWheat < batchUnit) {
      return {
        ok: false,
        error: mode === 'flour'
          ? 'Need at least 3 Harvested Wheat to mill 1 Wheat Flour.'
          : 'Need at least 2 Harvested Wheat to mill Grain Rice.'
      };
    }
    const maxBatches = Math.floor(Math.min(ownedWheat, room) / batchUnit);
    if (maxBatches <= 0) return { ok: false, error: 'Windmill hopper is full.' };
    take = action === 'load_all' ? maxBatches * batchUnit : batchUnit;
  }

  ctx.deductPlayerItem(player, 'wheat', take);
  s.millHopperWheat = curHopper + take;
  if (s.millHopperWheat >= batchUnit && (!s.millNextBatchAt || s.millNextBatchAt <= now)) {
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
  convertAll: boolean,
  count?: number,
  action: 'convert' | 'load' | 'collect' = 'convert'
): { ok: boolean; converted?: number; collected?: number; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead || !isPlayerOnSurfaceLayer(player)) return { ok: false, error: 'Player not available.' };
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

  const now = Date.now();
  if (action === 'load') {
    const avail = ctx.countPlayerItem(player, 'random_seed');
    if (avail < 1) return { ok: false, error: 'No Random Seeds in inventory.' };
    const curQ = s.composterQueue || 0;
    const room = Math.max(0, CONFIG.COMPOSTER_MAX_QUEUE - curQ);
    if (room <= 0) return { ok: false, error: 'Composter input slot is full.' };
    const req = Math.max(1, Math.min(32, Math.floor(typeof count === 'number' ? count : convertAll ? avail : 1)));
    const take = Math.min(avail, room, req);
    ctx.deductPlayerItem(player, 'random_seed', take);
    s.composterQueue = curQ + take;
    s.composterTarget = targetSeed;
    if (!s.composterNextBatchAt || s.composterNextBatchAt <= now) {
      s.composterNextBatchAt = now + CONFIG.COMPOSTER_BATCH_MS;
    }
    ctx.syncPlayerInventory(player);
    ctx.markWorldStateDirty();
    ctx.emitRosterEvent({ type: 'STRUCTURE_UPDATED', structure: s });
    return { ok: true, converted: take };
  }

  if (action === 'collect') {
    const out = s.composterOutput;
    if (!out) return { ok: false, error: 'No converted seeds ready.' };
    const keys: Array<'corn_seed' | 'potato_seed'> =
      (out[targetSeed] || 0) > 0
        ? [targetSeed]
        : (['corn_seed', 'potato_seed'] as const).filter((k) => (out[k] || 0) > 0);
    if (keys.length === 0) return { ok: false, error: 'No converted seeds ready.' };
    let totalTaken = 0;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const avail = out[k] || 0;
      if (avail <= 0) continue;
      const rem = ctx.addItemToSlots(player.inventory, player.unlockedSlots, k, avail);
      const taken = avail - rem;
      if (taken <= 0) continue;
      if (avail - taken > 0) out[k] = avail - taken;
      else delete out[k];
      totalTaken += taken;
    }
    if (totalTaken <= 0) return { ok: false, error: 'Inventory is full.' };
    ctx.syncPlayerInventory(player);
    ctx.markWorldStateDirty();
    ctx.emitRosterEvent({ type: 'STRUCTURE_UPDATED', structure: s });
    return { ok: true, collected: totalTaken };
  }

  const avail = ctx.countPlayerItem(player, 'random_seed');
  if (avail < 1) {
    return {
      ok: false,
      error: 'Need at least 1 Random Seed (40% drop when tilling soil with a Hoe).'
    };
  }
  const want = convertAll ? avail : Math.min(avail, Math.max(1, Math.floor(count || 1)));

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

function isCircleOverlappingClosedGate(
  x: number,
  y: number,
  radius: number,
  gx: number,
  gy: number,
  halfW: number,
  halfH: number
): boolean {
  const cx = Math.max(gx - halfW, Math.min(x, gx + halfW));
  const cy = Math.max(gy - halfH, Math.min(y, gy + halfH));
  const dx = x - cx;
  const dy = y - cy;
  const minR = radius + 1.5;
  return dx * dx + dy * dy < minR * minR;
}

function findGateCloseEjectionPos(
  ctx: WorldRoomContext,
  s: WorldPlacedStructure,
  px: number,
  py: number,
  facingAngle: number,
  radius: number,
  isV: boolean,
  halfW: number,
  halfH: number
): { x: number; y: number } | null {
  const perpDelta = isV ? px - s.x : py - s.y;
  const facingComp = isV ? Math.cos(facingAngle) : Math.sin(facingAngle);
  const firstSign =
    Math.abs(perpDelta) > 2
      ? perpDelta >= 0
        ? 1
        : -1
      : Math.abs(facingComp) > 0.1
        ? facingComp >= 0
          ? 1
          : -1
        : 1;
  const safeDist = 11 + radius + 8;
  const lateralOffsets = [0, 18, -18, 36, -36];
  for (const sign of [firstSign, -firstSign]) {
    for (let i = 0; i < lateralOffsets.length; i++) {
      const lat = lateralOffsets[i];
      const candX = isV ? s.x + sign * safeDist : px + lat;
      const candY = isV ? py + lat : s.y + sign * safeDist;
      const res = ctx.world.resolvePlayerPosition(candX, candY, radius);
      if (
        !isCircleOverlappingClosedGate(res.x, res.y, radius, s.x, s.y, halfW, halfH) &&
        Math.hypot(res.x - candX, res.y - candY) < 28
      ) {
        return res;
      }
    }
  }
  return null;
}

export function handleToggleWallGateCore(
  ctx: WorldRoomContext,
  playerId: string,
  structureId: number
): { ok: boolean; gateOpen?: boolean; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead || !isPlayerOnSurfaceLayer(player)) return { ok: false, error: 'Player not available.' };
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

  const nextOpen = !s.gateOpen;
  s.gateOpen = nextOpen;
  ctx.registerStructureColliders(s);

  const ejectedPlayers: Array<{ id: string; x: number; y: number }> = [];
  if (!nextOpen) {
    const isV = ((s.rotationQuarter ?? 0) & 1) === 1;
    const halfW = isV ? 11 : 64;
    const halfH = isV ? 64 : 11;
    const planned: Array<{ p: (typeof player); nx: number; ny: number }> = [];

    for (const p of ctx.playersById.values()) {
      if (p.isDead || p.skyWalk || p.aboardBoatId) continue;
      if (!isCircleOverlappingClosedGate(p.x, p.y, CONFIG.PLAYER_RADIUS, s.x, s.y, halfW, halfH)) {
        continue;
      }
      const exitPos = findGateCloseEjectionPos(
        ctx, s, p.x, p.y, p.angle, CONFIG.PLAYER_RADIUS, isV, halfW, halfH
      );
      if (!exitPos) {
        s.gateOpen = true;
        ctx.registerStructureColliders(s);
        return { ok: false, error: 'Step clear of the doorway to close this Wall Gate.' };
      }
      planned.push({ p, nx: exitPos.x, ny: exitPos.y });
    }

    for (let i = 0; i < planned.length; i++) {
      const { p, nx, ny } = planned[i];
      p.x = nx;
      p.y = ny;
      p.vx = 0;
      p.vy = 0;
      p.kbVx = 0;
      p.kbVy = 0;
      ejectedPlayers.push({ id: p.id, x: Math.round(nx), y: Math.round(ny) });
    }

    for (const npc of ctx.npcTribeService.npcsById.values()) {
      if (npc.isDead) continue;
      if (!isCircleOverlappingClosedGate(npc.x, npc.y, npc.radius, s.x, s.y, halfW, halfH)) continue;
      const exitPos = findGateCloseEjectionPos(
        ctx, s, npc.x, npc.y, npc.angle, npc.radius, isV, halfW, halfH
      );
      if (exitPos) {
        npc.x = exitPos.x;
        npc.y = exitPos.y;
      }
    }
  }

  ctx.markWorldStateDirty();
  ctx.emitRosterEvent({ type: 'STRUCTURE_UPDATED', structure: s });
  for (let i = 0; i < ejectedPlayers.length; i++) {
    const ej = ejectedPlayers[i];
    ctx.emitPlayerEvent(ej.id, { type: 'PLAYER_TELEPORTED', x: ej.x, y: ej.y });
  }
  return { ok: true, gateOpen: s.gateOpen };
}
