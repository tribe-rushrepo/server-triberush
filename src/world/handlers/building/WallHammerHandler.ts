import { CONFIG } from '../../../config/index.js';
import type { WorldPlacedWall } from '../../../models/types.js';
import { isStructuralWallTier } from '../../structuralRoofEngine.js';
import { consumeEquippedToolDurabilityCore } from '../player/ToolDurabilityHelper.js';
import type { WorldRoomContext } from '../roomContext.js';
import { getWallHalfExtents } from './StructureWallOcclusionHelper.js';

export type WallHammerPlan =
  | {
      mode: 'fix';
      woodCost: number;
      stoneCost: number;
      healAmount: number;
    }
  | {
      mode: 'upgrade';
      woodCost: number;
      stoneCost: number;
      targetMaxHp: number;
    }
  | {
      mode: 'max';
    };

export function computeWallHammerPlan(
  wall: Pick<WorldPlacedWall, 'hp' | 'maxHp' | 'length' | 'wallTier'>
): WallHammerPlan {
  const is1x1 = wall.length <= CONFIG.WALL_1X1_LENGTH + 4;
  if (isStructuralWallTier(wall.wallTier)) {
    if (wall.hp < wall.maxHp) {
      const missRatio = Math.max(0, (wall.maxHp - wall.hp) / Math.max(1, wall.maxHp));
      const cost = Math.max(1, Math.min(3, Math.ceil(missRatio * 4)));
      return { mode: 'fix', woodCost: cost, stoneCost: cost, healAmount: 350 };
    }
    return { mode: 'max' };
  }
  const isStone = wall.wallTier === 'stone';
  if (wall.hp < wall.maxHp) {
    const missRatio = Math.max(0, (wall.maxHp - wall.hp) / Math.max(1, wall.maxHp));
    const cost = Math.max(1, Math.min(3, Math.ceil(missRatio * 4)));
    if (isStone) {
      return {
        mode: 'fix',
        woodCost: 0,
        stoneCost: cost,
        healAmount: is1x1 ? 1100 : 2000
      };
    }
    return {
      mode: 'fix',
      woodCost: cost,
      stoneCost: 0,
      healAmount: is1x1 ? 700 : 1250
    };
  }
  if (!isStone) {
    return {
      mode: 'upgrade',
      woodCost: is1x1 ? 3 : 5,
      stoneCost: is1x1 ? 8 : 15,
      targetMaxHp: is1x1 ? CONFIG.STONE_WALL_1X1_MAX_HP : CONFIG.STONE_WALL_MAX_HP
    };
  }
  return { mode: 'max' };
}

export function handleWallHammerActionCore(
  ctx: WorldRoomContext,
  playerId: string,
  wallId: number
): {
  ok: boolean;
  action?: 'fix' | 'upgrade';
  wall?: WorldPlacedWall;
  error?: string;
} {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };
  if ((player.worldLayer || 'surface') !== 'surface') {
    return { ok: false, error: 'Cannot hammer walls underground.' };
  }

  const held = player.inventory[player.activeSlot];
  if (!held || held.itemId !== 'iron_hammer') {
    return { ok: false, error: 'Equip an Iron Hammer to fix or upgrade walls.' };
  }

  const now = Date.now();
  if (now - player.lastSwingAt < CONFIG.WALL_HAMMER_COOLDOWN_MS) {
    return { ok: false };
  }

  const wall = ctx.placedWalls.get(wallId);
  if (!wall) return { ok: false, error: 'Wall not found.' };

  const isFriendly = Boolean(
    (player.tribeId && wall.tribeId === player.tribeId) ||
      (!wall.tribeId && wall.ownerId === player.id)
  );
  if (!isFriendly) {
    return { ok: false, error: 'Can only fix or upgrade friendly walls.' };
  }

  const { halfW, halfH } = getWallHalfExtents(wall);
  const nearestX = Math.max(wall.x - halfW, Math.min(player.x, wall.x + halfW));
  const nearestY = Math.max(wall.y - halfH, Math.min(player.y, wall.y + halfH));
  if (Math.hypot(player.x - nearestX, player.y - nearestY) > CONFIG.WALL_HAMMER_INTERACT_RADIUS) {
    return { ok: false, error: 'Walk closer to the wall.' };
  }

  const sharedBuilding = ctx.structuralRoofEngine.getBuildingByWallId(wall.id);
  const plan = sharedBuilding
    ? sharedBuilding.hp < sharedBuilding.maxHp
      ? {
          mode: 'fix' as const,
          woodCost: 2,
          stoneCost: 2,
          healAmount: Math.max(300, Math.round(sharedBuilding.maxHp * 0.25))
        }
      : { mode: 'max' as const }
    : computeWallHammerPlan(wall);
  if (plan.mode === 'max') {
    return {
      ok: false,
      error: sharedBuilding
        ? 'Building is already at full HP.'
        : isStructuralWallTier(wall.wallTier)
          ? 'Build Wall is already at full HP.'
          : 'Stone Wall Fence is already at full HP.'
    };
  }

  const woodOwned = ctx.countPlayerItem(player, 'wood');
  const stoneOwned = ctx.countPlayerItem(player, 'stone');
  if (woodOwned < plan.woodCost || stoneOwned < plan.stoneCost) {
    const missing: string[] = [];
    if (woodOwned < plan.woodCost) missing.push(`${plan.woodCost} Log`);
    if (stoneOwned < plan.stoneCost) missing.push(`${plan.stoneCost} Stone`);
    return { ok: false, error: `Need ${missing.join(' & ')}.` };
  }

  if (plan.woodCost > 0) ctx.deductPlayerItem(player, 'wood', plan.woodCost);
  if (plan.stoneCost > 0) ctx.deductPlayerItem(player, 'stone', plan.stoneCost);

  player.lastSwingAt = now;
  player.swingUntil = now + 360;
  player.swingHand = player.swingHand === 0 ? 1 : 0;
  player.angle = Math.atan2(wall.y - player.y, wall.x - player.x);

  if (sharedBuilding && plan.mode === 'fix') {
    sharedBuilding.hp = Math.min(sharedBuilding.maxHp, sharedBuilding.hp + plan.healAmount);
    const ratio = sharedBuilding.maxHp > 0 ? sharedBuilding.hp / sharedBuilding.maxHp : 1;
    for (const pid of [...sharedBuilding.wallIds, ...sharedBuilding.doorIds]) {
      const pw = ctx.placedWalls.get(pid);
      if (pw) pw.hpRatio = ratio;
    }
    consumeEquippedToolDurabilityCore(ctx, player, 1);
    ctx.syncPlayerInventory(player);
    ctx.markWorldStateDirty();
    ctx.syncStandingBaseAutosave(wall.tribeId || wall.ownerId, now);
    ctx.broadcastProximityEvent(player.x, player.y, {
      type: 'PLAYER_SWING', shortId: player.shortId, hand: player.swingHand,
      angle: player.angle, itemId: 'iron_hammer', durationMs: 360
    });
    ctx.broadcastProximityEvent(sharedBuilding.cx, sharedBuilding.cy, {
      type: 'STRUCTURAL_BUILDING_UPDATED',
      building: {
        ...sharedBuilding,
        enclosedTileKeys: [...sharedBuilding.enclosedTileKeys],
        wallIds: [...sharedBuilding.wallIds],
        doorIds: [...sharedBuilding.doorIds]
      }
    });
    ctx.emitPlayerEvent(player.id, {
      type: 'ACTION_NOTICE',
      message: `Fixed Structure (${sharedBuilding.hp}/${sharedBuilding.maxHp})`,
      x: wall.x,
      y: wall.y
    });
    return { ok: true, action: 'fix', wall };
  }

  if (plan.mode === 'fix') {
    wall.hp = Math.min(wall.maxHp, wall.hp + plan.healAmount);
    wall.hpRatio = wall.maxHp > 0 ? wall.hp / wall.maxHp : 1;
  } else {
    wall.wallTier = 'stone';
    wall.maxHp = plan.targetMaxHp;
    wall.hp = plan.targetMaxHp;
    wall.hpRatio = 1;
    player.score += 20;
  }

  consumeEquippedToolDurabilityCore(ctx, player, 1);
  ctx.syncPlayerInventory(player);
  ctx.markWorldStateDirty();
  ctx.syncStandingBaseAutosave(wall.tribeId || wall.ownerId, now);

  ctx.broadcastProximityEvent(player.x, player.y, {
    type: 'PLAYER_SWING',
    shortId: player.shortId,
    hand: player.swingHand,
    angle: player.angle,
    itemId: 'iron_hammer',
    durationMs: 360
  });
  ctx.emitRosterEvent({ type: 'WALL_UPDATED', wall });
  ctx.emitPlayerEvent(player.id, {
    type: 'ACTION_NOTICE',
    message: plan.mode === 'upgrade' ? 'Upgraded to Stone Wall Fence' : `Fixed (${wall.hp}/${wall.maxHp})`,
    x: wall.x,
    y: wall.y
  });

  return { ok: true, action: plan.mode, wall };
}
