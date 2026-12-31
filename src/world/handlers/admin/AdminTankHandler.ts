import type {
  ActiveWorldPlayer,
  TankFireAction,
  TankInteractAction,
  WorldPlacedTank
} from '../../../models/types.js';
import {
  TANK_50CAL_MAG_SIZE,
  TANK_GRANT_KEY,
  TANK_ITEM_ID
} from '../../../models/tankTypes.js';
import type { TribeRushAuthService } from '../../../services/AuthService.js';
import { clearBowStateForPlayer } from '../combat/BowAndQuiverHandler.js';
import { isPlayerGrabbedOrParalyzed, isPlayerOnSurfaceLayer } from '../player/playerStateGuards.js';
import type { WorldRoomContext } from '../roomContext.js';

export function isTankSummonAlias(token: string): boolean {
  const clean = token.trim().toLowerCase();
  return clean === 'tank' || clean === 'abrams' || clean === 'm1a2' || clean === 'm1_abrams_tank';
}

export function revokeAdminTankState(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer,
  reason: string
): void {
  player.hasAdminTank = false;
  ctx.adminTankService.clearAdminBlueprint(player.id);
  for (const tank of Array.from(ctx.placedTanks.values())) {
    if (tank.ownerId === player.id) {
      ctx.adminTankService.removeTankEntity(ctx, tank);
    } else if (tank.driverPlayerId === player.id) {
      ctx.adminTankService.dismountPlayerFromTank(ctx, player, true);
    }
  }
  ctx.syncPlayerInventory(player);
  console.warn(
    `[TRIBERUSH-SECURITY-ALERT] M1A2 Abrams denied/revoked player=${player.id}(${player.username}) reason=${reason}`
  );
}

/**
 * Zero-Trust handler for `/summon tank` (and `/summon tank recall`).
 * - Requires BOTH `is_admin = TRUE` AND active `vehicle_m1_abrams` row in `public.triberush_admin_grants`.
 * - Credits strictly into the admin's personal player-scoped blueprint slot (NEVER shared Tribe vault).
 */
export async function handleAdminSummonTankAsync(params: {
  ctx: WorldRoomContext;
  actor: ActiveWorldPlayer;
  subArg: string;
  authService: TribeRushAuthService;
  now?: number;
}): Promise<{ ok: boolean; error?: string }> {
  const { ctx, actor, subArg, authService } = params;
  if (!actor.isAdmin) return { ok: false, error: 'Unauthorized.' };

  const grant = await authService.verifyAdminGrantAsync(actor.id, TANK_GRANT_KEY, { forceFresh: true });
  if (actor.skyWalk) return { ok: false };
  if (!grant.allowed) {
    revokeAdminTankState(ctx, actor, grant.reason || 'no_grant_row');
    ctx.emitPlayerEvent(actor.id, {
      type: 'ACTION_NOTICE',
      message: 'M1A2 Abrams requires an active Admin SQL grant (vehicle_m1_abrams).'
    });
    return { ok: false, error: 'Missing M1A2 Abrams SQL grant.' };
  }
  actor.hasAdminTank = true;

  const isRecall = subArg.trim().toLowerCase() === 'recall' || subArg.trim().toLowerCase() === 'despawn';
  if (isRecall) {
    let recalled = 0;
    for (const tank of Array.from(ctx.placedTanks.values())) {
      if (tank.ownerId === actor.id) {
        ctx.adminTankService.removeTankEntity(ctx, tank);
        recalled += 1;
      }
    }
    ctx.adminTankService.grantAdminBlueprint(actor.id);
    ctx.syncPlayerInventory(actor);
    ctx.emitPlayerEvent(actor.id, {
      type: 'ACTION_NOTICE',
      message: recalled > 0
        ? 'Recalled M1A2 Abrams back to your Blueprint.'
        : 'M1A2 Abrams is ready in your Blueprint.',
      x: Math.round(actor.x),
      y: Math.round(actor.y)
    });
    return { ok: true };
  }

  // Ensure the admin has a Blueprint item or grant directly into personal Blueprint slot
  ctx.adminTankService.grantAdminBlueprint(actor.id);
  ctx.syncPlayerInventory(actor);
  ctx.emitPlayerEvent(actor.id, {
    type: 'ADMIN_TANK_SUMMONED',
    itemId: TANK_ITEM_ID
  });
  ctx.emitPlayerEvent(actor.id, {
    type: 'ACTION_NOTICE',
    message: 'M1A2 Abrams granted to your Blueprint. Open Blueprint or place on clear land.',
    x: Math.round(actor.x),
    y: Math.round(actor.y)
  });
  console.log(`[TRIBERUSH-ADMIN-AUDIT] SUMMON_TANK actor=${actor.id}(${actor.username})`);
  return { ok: true };
}

/**
 * Zero-Trust handler for placing `m1_abrams_tank` via `BLUEPRINT_PLACE_BUILD`.
 * Never craftable, never usable by non-admins or ungranted admins, placeable on any unblocked dry land.
 */
export async function handlePlaceAdminTankAsync(params: {
  ctx: WorldRoomContext;
  playerId: string;
  targetX: number;
  targetY: number;
  placementMode?: 'stored' | 'craft';
  authService: TribeRushAuthService;
  now?: number;
}): Promise<{ ok: boolean; tank?: WorldPlacedTank; error?: string }> {
  const { ctx, playerId, targetX, targetY, placementMode, authService } = params;
  const now = params.now ?? Date.now();
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };
  if (player.worldLayer && player.worldLayer !== 'surface') {
    return { ok: false, error: 'M1A2 Abrams can only be placed on the surface.' };
  }
  if (!player.isAdmin) {
    console.warn(`[TRIBERUSH-SECURITY-ALERT] Non-admin tank place attempt player=${player.id}(${player.username})`);
    return { ok: false, error: 'Unauthorized.' };
  }
  if (placementMode === 'craft') {
    return { ok: false, error: 'M1A2 Abrams cannot be crafted.' };
  }

  const grant = await authService.verifyAdminGrantAsync(player.id, TANK_GRANT_KEY, { forceFresh: true });
  if (player.skyWalk) return { ok: false };
  if (ctx.playersById.get(playerId) !== player || player.isDead || !isPlayerOnSurfaceLayer(player)) {
    return { ok: false, error: 'Player not available.' };
  }
  if (!grant.allowed) {
    revokeAdminTankState(ctx, player, grant.reason || 'no_grant_row');
    return { ok: false, error: 'Missing active M1A2 Abrams SQL grant.' };
  }
  player.hasAdminTank = true;

  if (ctx.adminTankService.getAdminBlueprintCount(player.id) <= 0) {
    return { ok: false, error: 'Run /summon tank first to add M1A2 Abrams to your Blueprint.' };
  }
  if (Math.hypot(targetX - player.x, targetY - player.y) > 460) {
    return { ok: false, error: 'Move closer to place the M1A2 Abrams.' };
  }

  // Enforce 1 active tank per admin (replace/require recall first to prevent spam)
  for (const existing of ctx.placedTanks.values()) {
    if (existing.ownerId === player.id) {
      return { ok: false, error: 'You already have an active M1A2 Abrams deployed. Recall it first.' };
    }
  }

  const check = ctx.adminTankService.canPlaceTankAt(ctx, targetX, targetY);
  if (!check.ok) return { ok: false, error: check.error || 'Blocked.' };

  if (!ctx.adminTankService.consumeAdminBlueprint(player.id)) {
    return { ok: false, error: 'No M1A2 Abrams remaining in your Blueprint.' };
  }

  const tank: WorldPlacedTank = {
    id: ctx.adminTankService.nextTankId(),
    x: targetX,
    y: targetY,
    hullAngle: Number.isFinite(player.angle) ? player.angle : 0,
    turretAngle: Number.isFinite(player.angle) ? player.angle : 0,
    turretAngularVel: 0,
    gunnerAngle: Number.isFinite(player.angle) ? player.angle : 0,
    speed: 0,
    angularVel: 0,
    leftTrackDist: 0,
    rightTrackDist: 0,
    hp: 25000,
    maxHp: 25000,
    headlightsOn: true,
    ownerId: player.id,
    ownerUsername: player.username,
    tribeId: player.tribeId,
    tribeTag: player.tribeTag,
    driverPlayerId: null,
    driverShortId: 0,
    gunnerPlayerId: null,
    gunnerShortId: 0,
    throttle: 0,
    steer: 0,
    desiredTurretAngle: Number.isFinite(player.angle) ? player.angle : 0,
    coaxHeld: false,
    desiredGunnerAngle: Number.isFinite(player.angle) ? player.angle : 0,
    gunnerFireHeld: false,
    cannonReloadUntil: 0,
    coaxNextShotAt: 0,
    coaxHeat: 0,
    coaxOverheated: false,
    gunnerAmmo: TANK_50CAL_MAG_SIZE,
    gunnerReloadUntil: 0,
    gunnerNextShotAt: 0,
    lastCannonVariant: 0,
    lastDamagedAt: 0,
    createdAt: now
  };

  ctx.placedTanks.set(tank.id, tank);
  ctx.syncPlayerInventory(player);
  ctx.emitRosterEvent({
    type: 'TANK_PLACED',
    tank: ctx.adminTankService.serializeTank(tank, ctx.playersById, now)
  });
  return { ok: true, tank };
}

/**
 * Zero-Trust handler for boarding Driver (admin SQL-granted only), boarding Top .50 Cal Gunner
 * (online same-Tribe members only), exiting, toggling Headlights [L], ejecting gunner, or recalling.
 */
export async function handleTankInteractAsync(params: {
  ctx: WorldRoomContext;
  playerId: string;
  tankId: number;
  action: TankInteractAction;
  authService: TribeRushAuthService;
  now?: number;
}): Promise<{ ok: boolean; error?: string }> {
  const { ctx, playerId, tankId, action, authService } = params;
  const now = params.now ?? Date.now();
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };

  if (action === 'exit') {
    if (!player.aboardTankId) return { ok: false };
    ctx.adminTankService.dismountPlayerFromTank(ctx, player, true);
    return { ok: true };
  }

  const tank = ctx.placedTanks.get(tankId);
  if (!tank) return { ok: false, error: 'Tank not found.' };

  if (action === 'toggle_lights') {
    if (tank.driverPlayerId !== player.id) return { ok: false, error: 'Only the Tank driver can toggle headlights.' };
    const grant = await authService.verifyAdminGrantAsync(player.id, TANK_GRANT_KEY);
    if (player.skyWalk) return { ok: false };
    if (!grant.allowed) {
      revokeAdminTankState(ctx, player, grant.reason || 'revoked_on_lights');
      return { ok: false, error: 'Admin tank grant revoked.' };
    }
    tank.headlightsOn = !tank.headlightsOn;
    ctx.emitRosterEvent({
      type: 'TANK_UPDATED',
      tank: ctx.adminTankService.serializeTank(tank, ctx.playersById, now)
    });
    return { ok: true };
  }

  if (action === 'eject_gunner') {
    if (tank.ownerId !== player.id && tank.driverPlayerId !== player.id) {
      return { ok: false, error: 'Only the Tank commander can eject the gunner.' };
    }
    if (tank.gunnerPlayerId) {
      const g = ctx.playersById.get(tank.gunnerPlayerId);
      if (g) ctx.adminTankService.dismountPlayerFromTank(ctx, g, true);
    }
    return { ok: true };
  }

  if (action === 'recall') {
    if (!player.isAdmin || tank.ownerId !== player.id) return { ok: false, error: 'Unauthorized.' };
    const grant = await authService.verifyAdminGrantAsync(player.id, TANK_GRANT_KEY, { forceFresh: true });
    if (player.skyWalk) return { ok: false };
    if (!grant.allowed) {
      revokeAdminTankState(ctx, player, grant.reason || 'revoked_on_recall');
      return { ok: false, error: 'Admin tank grant revoked.' };
    }
    ctx.adminTankService.removeTankEntity(ctx, tank);
    ctx.adminTankService.grantAdminBlueprint(player.id);
    ctx.syncPlayerInventory(player);
    return { ok: true };
  }

  // Boarding reach & state checks
  if (player.aboardTankId) {
    ctx.adminTankService.dismountPlayerFromTank(ctx, player, true);
    return { ok: true };
  }
  if (player.aboardBoatId || player.aboardViperId) return { ok: false, error: 'Exit your current vehicle before boarding a Tank.' };
  if (!isPlayerOnSurfaceLayer(player)) return { ok: false, error: 'Must be on the surface.' };
  if (isPlayerGrabbedOrParalyzed(player, now)) return { ok: false, error: 'Cannot board while immobilized.' };
  if (Math.hypot(player.x - tank.x, player.y - tank.y) > 250) {
    return { ok: false, error: 'Walk closer to board the M1A2 Abrams.' };
  }

  let resolvedSeat: 'driver' | 'gunner' = action === 'board_gunner' ? 'gunner' : 'driver';
  if (action === 'board_auto') {
    resolvedSeat = player.isAdmin && player.hasAdminTank && !tank.driverPlayerId ? 'driver' : 'gunner';
  }

  if (resolvedSeat === 'driver') {
    if (!player.isAdmin) {
      console.warn(`[TRIBERUSH-SECURITY-ALERT] Non-admin driver board attempt player=${player.id}(${player.username})`);
      return { ok: false, error: 'Only authorized Admins can drive the M1A2 Abrams.' };
    }
    const grant = await authService.verifyAdminGrantAsync(player.id, TANK_GRANT_KEY, { forceFresh: true });
    if (player.skyWalk) return { ok: false };
    if (
      ctx.playersById.get(playerId) !== player ||
      player.isDead ||
      !isPlayerOnSurfaceLayer(player) ||
      player.aboardBoatId ||
      player.aboardViperId ||
      isPlayerGrabbedOrParalyzed(player) ||
      ctx.placedTanks.get(tankId) !== tank ||
      Math.hypot(player.x - tank.x, player.y - tank.y) > 250
    ) {
      return { ok: false, error: 'Unable to board Tank.' };
    }
    if (!grant.allowed) {
      revokeAdminTankState(ctx, player, grant.reason || 'no_grant_row');
      return { ok: false, error: 'Missing active M1A2 Abrams SQL grant.' };
    }
    player.hasAdminTank = true;
    if (tank.driverPlayerId && tank.driverPlayerId !== player.id) {
      return { ok: false, error: 'Driver seat is already occupied.' };
    }
    clearBowStateForPlayer(player);
    tank.driverPlayerId = player.id;
    tank.driverShortId = player.shortId;
    tank.desiredTurretAngle = tank.turretAngle;
    player.aboardTankId = tank.id;
    player.aboardTankSeat = 'driver';
    ctx.emitRosterEvent({
      type: 'TANK_UPDATED',
      tank: ctx.adminTankService.serializeTank(tank, ctx.playersById, now)
    });
    return { ok: true };
  }

  // Top .50 Cal Machine Gunner Seat: strictly online same-Tribe members ONLY!
  if (!tank.tribeId || !player.tribeId || player.tribeId !== tank.tribeId) {
    return { ok: false, error: 'Only Tribe members can man the top .50 cal Machine Gunner seat.' };
  }
  if (tank.gunnerPlayerId && tank.gunnerPlayerId !== player.id) {
    return { ok: false, error: 'Top .50 cal Machine Gunner seat is already occupied.' };
  }
  clearBowStateForPlayer(player);
  tank.gunnerPlayerId = player.id;
  tank.gunnerShortId = player.shortId;
  tank.desiredGunnerAngle = tank.gunnerAngle;
  player.aboardTankId = tank.id;
  player.aboardTankSeat = 'gunner';
  ctx.emitRosterEvent({
    type: 'TANK_UPDATED',
    tank: ctx.adminTankService.serializeTank(tank, ctx.playersById, now)
  });
  return { ok: true };
}

export function handleTankInputCore(
  ctx: WorldRoomContext,
  playerId: string,
  input: { throttle?: number; steer?: number; aimAngle?: number; coaxHeld?: boolean; gunnerFireHeld?: boolean }
): boolean {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead || !player.aboardTankId) return false;
  const tank = ctx.placedTanks.get(player.aboardTankId);
  if (!tank) return false;

  if (player.aboardTankSeat === 'driver' && tank.driverPlayerId === player.id) {
    if (!player.isAdmin || !player.hasAdminTank) return false;
    if (typeof input.throttle === 'number' && Number.isFinite(input.throttle)) {
      tank.throttle = Math.max(-1, Math.min(1, input.throttle));
    }
    if (typeof input.steer === 'number' && Number.isFinite(input.steer)) {
      tank.steer = Math.max(-1, Math.min(1, input.steer));
    }
    if (typeof input.aimAngle === 'number' && Number.isFinite(input.aimAngle)) {
      tank.desiredTurretAngle = input.aimAngle;
    }
    if (typeof input.coaxHeld === 'boolean') {
      tank.coaxHeld = input.coaxHeld;
    }
    return true;
  }

  if (player.aboardTankSeat === 'gunner' && tank.gunnerPlayerId === player.id) {
    if (!tank.tribeId || player.tribeId !== tank.tribeId) return false;
    if (typeof input.aimAngle === 'number' && Number.isFinite(input.aimAngle)) {
      tank.desiredGunnerAngle = input.aimAngle;
    }
    if (typeof input.gunnerFireHeld === 'boolean') {
      tank.gunnerFireHeld = input.gunnerFireHeld;
    }
    return true;
  }
  return false;
}

export async function handleTankFireAsync(params: {
  ctx: WorldRoomContext;
  playerId: string;
  action: TankFireAction;
  aimAngle?: number;
  targetDist?: number;
  authService: TribeRushAuthService;
  now?: number;
}): Promise<{ ok: boolean; error?: string }> {
  const { ctx, playerId, action, aimAngle, targetDist, authService } = params;
  const now = params.now ?? Date.now();
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead || !player.aboardTankId) return { ok: false };
  const tank = ctx.placedTanks.get(player.aboardTankId);
  if (!tank) return { ok: false };

  if (action === 'cannon' || action === 'coax_start' || action === 'coax_stop') {
    if (tank.driverPlayerId !== player.id || !player.isAdmin) {
      console.warn(`[TRIBERUSH-SECURITY-ALERT] Unauthorized tank weapon fire player=${player.id}(${player.username}) action=${action}`);
      return { ok: false, error: 'Unauthorized.' };
    }
    const grant = await authService.verifyAdminGrantAsync(player.id, TANK_GRANT_KEY);
    if (player.skyWalk) return { ok: false };
    if (!grant.allowed) {
      revokeAdminTankState(ctx, player, grant.reason || 'revoked_on_fire');
      return { ok: false, error: 'Admin tank grant revoked.' };
    }
    if (action === 'coax_start') { tank.coaxHeld = true; return { ok: true }; }
    if (action === 'coax_stop') { tank.coaxHeld = false; return { ok: true }; }
    return ctx.adminTankService.fireMainCannon(ctx, tank, player, aimAngle ?? tank.turretAngle, targetDist, now);
  }

  if (tank.gunnerPlayerId !== player.id || !tank.tribeId || player.tribeId !== tank.tribeId) {
    return { ok: false, error: 'Only the seated Tribe gunner can operate the .50 cal.' };
  }
  if (typeof aimAngle === 'number' && Number.isFinite(aimAngle)) tank.desiredGunnerAngle = aimAngle;
  if (action === '50cal_start') { tank.gunnerFireHeld = true; return { ok: true }; }
  if (action === '50cal_stop') { tank.gunnerFireHeld = false; return { ok: true }; }
  if (action === '50cal_reload') {
    ctx.adminTankService.triggerGunnerReload(ctx, tank, now);
    return { ok: true };
  }
  return { ok: false };
}
