import type {
  ActiveWorldPlayer,
  ViperFireAction,
  ViperInteractAction,
  ViperMissileKind,
  WorldPlacedViper
} from '../../../models/types.js';
import {
  VIPER_GRANT_KEY,
  VIPER_HELLFIRE_COUNT,
  VIPER_ITEM_ID,
  VIPER_MAX_HP,
  VIPER_SIDEWINDER_COUNT
} from '../../../models/viperTypes.js';
import type { TribeRushAuthService } from '../../../services/AuthService.js';
import { clearBowStateForPlayer } from '../combat/BowAndQuiverHandler.js';
import { isPlayerGrabbedOrParalyzed, isPlayerOnSurfaceLayer } from '../player/playerStateGuards.js';
import type { WorldRoomContext } from '../roomContext.js';

export function isViperSummonAlias(token: string): boolean {
  const clean = token.trim().toLowerCase();
  return clean === 'viper' || clean === 'ah1z' || clean === 'ah1z_viper' || clean === 'heli' || clean === 'helicopter';
}

export function revokeAdminViperState(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer,
  reason: string
): void {
  player.hasAdminViper = false;
  ctx.adminViperService.clearAdminBlueprint(player.id);
  for (const viper of Array.from(ctx.placedVipers.values())) {
    if (viper.ownerId === player.id) {
      ctx.adminViperService.removeViperEntity(ctx, viper);
    } else if (viper.pilotPlayerId === player.id) {
      ctx.adminViperService.dismountPlayerFromViper(ctx, player, true, true);
    }
  }
  ctx.syncPlayerInventory(player);
  console.warn(
    `[TRIBERUSH-SECURITY-ALERT] AH-1Z Viper denied/revoked player=${player.id}(${player.username}) reason=${reason}`
  );
}

/**
 * Zero-Trust handler for `/summon viper` (and `/summon viper recall`).
 * Requires BOTH `is_admin = TRUE` AND active `vehicle_ah1z_viper` row in `public.triberush_admin_grants`.
 * Credits strictly into the admin's personal player-scoped blueprint slot.
 */
export async function handleAdminSummonViperAsync(params: {
  ctx: WorldRoomContext;
  actor: ActiveWorldPlayer;
  subArg: string;
  authService: TribeRushAuthService;
  now?: number;
}): Promise<{ ok: boolean; error?: string }> {
  const { ctx, actor, subArg, authService } = params;
  if (!actor.isAdmin) return { ok: false, error: 'Unauthorized.' };

  const grant = await authService.verifyAdminGrantAsync(actor.id, VIPER_GRANT_KEY, { forceFresh: true });
  if (actor.skyWalk) return { ok: false };
  if (!grant.allowed) {
    revokeAdminViperState(ctx, actor, grant.reason || 'no_grant_row');
    ctx.emitPlayerEvent(actor.id, {
      type: 'ACTION_NOTICE',
      message: 'AH-1Z Viper requires an active Admin SQL grant (vehicle_ah1z_viper).'
    });
    return { ok: false, error: 'Missing AH-1Z Viper SQL grant.' };
  }
  actor.hasAdminViper = true;

  const isRecall = subArg.trim().toLowerCase() === 'recall' || subArg.trim().toLowerCase() === 'despawn';
  if (isRecall) {
    let recalled = 0;
    for (const viper of Array.from(ctx.placedVipers.values())) {
      if (viper.ownerId === actor.id) {
        ctx.adminViperService.removeViperEntity(ctx, viper);
        recalled += 1;
      }
    }
    ctx.adminViperService.grantAdminBlueprint(actor.id);
    ctx.syncPlayerInventory(actor);
    ctx.emitPlayerEvent(actor.id, {
      type: 'ACTION_NOTICE',
      message: recalled > 0
        ? 'Recalled AH-1Z Viper back to your Blueprint.'
        : 'AH-1Z Viper is ready in your Blueprint.',
      x: Math.round(actor.x),
      y: Math.round(actor.y)
    });
    return { ok: true };
  }

  ctx.adminViperService.grantAdminBlueprint(actor.id);
  ctx.syncPlayerInventory(actor);
  ctx.emitPlayerEvent(actor.id, {
    type: 'ADMIN_VIPER_SUMMONED',
    itemId: VIPER_ITEM_ID
  });
  ctx.emitPlayerEvent(actor.id, {
    type: 'ACTION_NOTICE',
    message: 'AH-1Z Viper granted to your Blueprint. Open Blueprint or place on clear land.',
    x: Math.round(actor.x),
    y: Math.round(actor.y)
  });
  console.log(`[TRIBERUSH-ADMIN-AUDIT] SUMMON_VIPER actor=${actor.id}(${actor.username})`);
  return { ok: true };
}

/**
 * Zero-Trust handler for placing `ah1z_viper` via `BLUEPRINT_PLACE_BUILD`.
 * Never craftable, never usable by non-admins or ungranted admins, placeable on any unblocked dry land.
 */
export async function handlePlaceAdminViperAsync(params: {
  ctx: WorldRoomContext;
  playerId: string;
  targetX: number;
  targetY: number;
  placementMode?: 'stored' | 'craft';
  authService: TribeRushAuthService;
  now?: number;
}): Promise<{ ok: boolean; viper?: WorldPlacedViper; error?: string }> {
  const { ctx, playerId, targetX, targetY, placementMode, authService } = params;
  const now = params.now ?? Date.now();
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };
  if (player.worldLayer && player.worldLayer !== 'surface') {
    return { ok: false, error: 'AH-1Z Viper can only be placed on the surface.' };
  }
  if (!player.isAdmin) {
    console.warn(`[TRIBERUSH-SECURITY-ALERT] Non-admin viper place attempt player=${player.id}(${player.username})`);
    return { ok: false, error: 'Unauthorized.' };
  }
  if (placementMode === 'craft') {
    return { ok: false, error: 'AH-1Z Viper cannot be crafted.' };
  }

  const grant = await authService.verifyAdminGrantAsync(player.id, VIPER_GRANT_KEY, { forceFresh: true });
  if (player.skyWalk) return { ok: false };
  if (ctx.playersById.get(playerId) !== player || player.isDead || !isPlayerOnSurfaceLayer(player)) {
    return { ok: false, error: 'Player not available.' };
  }
  if (!grant.allowed) {
    revokeAdminViperState(ctx, player, grant.reason || 'no_grant_row');
    return { ok: false, error: 'Missing active AH-1Z Viper SQL grant.' };
  }
  player.hasAdminViper = true;

  if (ctx.adminViperService.getAdminBlueprintCount(player.id) <= 0) {
    return { ok: false, error: 'Run /summon viper first to add AH-1Z Viper to your Blueprint.' };
  }
  if (Math.hypot(targetX - player.x, targetY - player.y) > 560) {
    return { ok: false, error: 'Move closer to place the AH-1Z Viper.' };
  }

  for (const existing of ctx.placedVipers.values()) {
    if (existing.ownerId === player.id) {
      return { ok: false, error: 'You already have an active AH-1Z Viper deployed. Recall it first.' };
    }
  }

  const check = ctx.adminViperService.canPlaceViperAt(ctx, targetX, targetY);
  if (!check.ok) return { ok: false, error: check.error || 'Blocked.' };

  if (!ctx.adminViperService.consumeAdminBlueprint(player.id)) {
    return { ok: false, error: 'No AH-1Z Viper remaining in your Blueprint.' };
  }

  const initHeading = Number.isFinite(player.angle) ? player.angle : 0;
  const viper: WorldPlacedViper = {
    id: ctx.adminViperService.nextViperId(),
    x: targetX,
    y: targetY,
    vx: 0,
    vy: 0,
    heading: initHeading,
    angularVel: 0,
    turretAngle: initHeading,
    desiredTurretAngle: initHeading,
    engineOn: false,
    rpm: 0,
    altitude: 0,
    rotorAngle: Math.PI / 4,
    tailRotorAngle: 0,
    hp: VIPER_MAX_HP,
    maxHp: VIPER_MAX_HP,
    ownerId: player.id,
    ownerUsername: player.username,
    tribeId: player.tribeId,
    tribeTag: player.tribeTag,
    pilotPlayerId: null,
    pilotShortId: 0,
    gunnerPlayerId: null,
    gunnerShortId: 0,
    moveForward: 0,
    strafe: 0,
    yawInput: 0,
    liftInput: 0,
    boostHeld: false,
    desiredTargetX: null,
    desiredTargetY: null,
    m197Held: false,
    m197Heat: 0,
    m197Overheated: false,
    m197NextShotAt: 0,
    m197BarrelSpin: 0,
    selectedMissile: 'hellfire',
    hellfireAmmo: VIPER_HELLFIRE_COUNT,
    hellfireNextShotAt: 0,
    hellfireRearmUntil: 0,
    sidewinderAmmo: VIPER_SIDEWINDER_COUNT,
    sidewinderNextShotAt: 0,
    sidewinderRearmUntil: 0,
    lastDamagedAt: 0,
    createdAt: now
  };

  ctx.placedVipers.set(viper.id, viper);
  ctx.syncPlayerInventory(player);
  ctx.emitRosterEvent({
    type: 'VIPER_PLACED',
    viper: ctx.adminViperService.serializeViper(viper, ctx.playersById, now)
  });
  return { ok: true, viper };
}

/**
 * Zero-Trust handler for boarding Rear Pilot (SQL-granted Admin only), boarding Front Gunner/CPG
 * (same-Tribe members or Admins), exiting (landed only), toggling Engine OFF/ON, ejecting gunner, or recalling.
 */
export async function handleViperInteractAsync(params: {
  ctx: WorldRoomContext;
  playerId: string;
  viperId: number;
  action: ViperInteractAction;
  authService: TribeRushAuthService;
  now?: number;
}): Promise<{ ok: boolean; error?: string }> {
  const { ctx, playerId, viperId, action, authService } = params;
  const now = params.now ?? Date.now();
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };

  if (action === 'exit') {
    if (!player.aboardViperId) return { ok: false };
    return ctx.adminViperService.dismountPlayerFromViper(ctx, player, true, false);
  }

  const viper = ctx.placedVipers.get(viperId);
  if (!viper) return { ok: false, error: 'AH-1Z Viper not found.' };

  if (action === 'toggle_engine') {
    if (viper.pilotPlayerId !== player.id) return { ok: false, error: 'Only the Rear Pilot can toggle the engine.' };
    const grant = await authService.verifyAdminGrantAsync(player.id, VIPER_GRANT_KEY);
    if (player.skyWalk) return { ok: false };
    if (!grant.allowed) {
      revokeAdminViperState(ctx, player, grant.reason || 'revoked_on_engine');
      return { ok: false, error: 'Admin Viper grant revoked.' };
    }
    if (viper.engineOn && viper.altitude > 0.08) {
      return { ok: false, error: 'Land the AH-1Z Viper before shutting down the twin turbines.' };
    }
    viper.engineOn = !viper.engineOn;
    ctx.emitRosterEvent({
      type: 'VIPER_UPDATED',
      viper: ctx.adminViperService.serializeViper(viper, ctx.playersById, now)
    });
    return { ok: true };
  }

  if (action === 'eject_gunner') {
    if (viper.ownerId !== player.id && viper.pilotPlayerId !== player.id) {
      return { ok: false, error: 'Only the Viper pilot can eject the Front Gunner.' };
    }
    if (viper.altitude > 0.14) {
      return { ok: false, error: 'Land the AH-1Z Viper before ejecting crew.' };
    }
    if (viper.gunnerPlayerId) {
      const g = ctx.playersById.get(viper.gunnerPlayerId);
      if (g) ctx.adminViperService.dismountPlayerFromViper(ctx, g, true, false);
    }
    return { ok: true };
  }

  if (action === 'recall') {
    if (!player.isAdmin || viper.ownerId !== player.id) return { ok: false, error: 'Unauthorized.' };
    if (viper.altitude > 0.14) {
      return { ok: false, error: 'Land the AH-1Z Viper before recalling it.' };
    }
    const grant = await authService.verifyAdminGrantAsync(player.id, VIPER_GRANT_KEY, { forceFresh: true });
    if (player.skyWalk) return { ok: false };
    if (ctx.playersById.get(playerId) !== player || player.isDead || ctx.placedVipers.get(viperId) !== viper) {
      return { ok: false, error: 'AH-1Z Viper unavailable.' };
    }
    if (!grant.allowed) {
      revokeAdminViperState(ctx, player, grant.reason || 'revoked_on_recall');
      return { ok: false, error: 'Admin Viper grant revoked.' };
    }
    ctx.adminViperService.removeViperEntity(ctx, viper);
    ctx.adminViperService.grantAdminBlueprint(player.id);
    ctx.syncPlayerInventory(player);
    return { ok: true };
  }

  if (player.aboardViperId) {
    return ctx.adminViperService.dismountPlayerFromViper(ctx, player, true, false);
  }
  if (player.aboardBoatId || player.aboardTankId) {
    return { ok: false, error: 'Exit your current vehicle before boarding the AH-1Z Viper.' };
  }
  if (!isPlayerOnSurfaceLayer(player)) return { ok: false, error: 'Must be on the surface.' };
  if (isPlayerGrabbedOrParalyzed(player, now)) return { ok: false, error: 'Cannot board while immobilized.' };
  if (viper.altitude > 0.22) {
    return { ok: false, error: 'The AH-1Z Viper must land before crew can board.' };
  }
  if (Math.hypot(player.x - viper.x, player.y - viper.y) > 335) {
    return { ok: false, error: 'Walk closer to board the AH-1Z Viper.' };
  }

  let resolvedSeat: 'pilot' | 'gunner' = action === 'board_gunner' ? 'gunner' : 'pilot';
  if (action === 'board_auto') {
    resolvedSeat = player.isAdmin && player.hasAdminViper && !viper.pilotPlayerId ? 'pilot' : 'gunner';
  }

  if (resolvedSeat === 'pilot') {
    if (!player.isAdmin) {
      console.warn(`[TRIBERUSH-SECURITY-ALERT] Non-admin viper pilot attempt player=${player.id}(${player.username})`);
      return { ok: false, error: 'Only authorized Admins can pilot the AH-1Z Viper.' };
    }
    const grant = await authService.verifyAdminGrantAsync(player.id, VIPER_GRANT_KEY, { forceFresh: true });
    if (player.skyWalk) return { ok: false };
    if (
      ctx.playersById.get(playerId) !== player ||
      player.isDead ||
      !isPlayerOnSurfaceLayer(player) ||
      player.aboardBoatId ||
      player.aboardTankId ||
      isPlayerGrabbedOrParalyzed(player) ||
      ctx.placedVipers.get(viperId) !== viper ||
      viper.altitude > 0.22 ||
      Math.hypot(player.x - viper.x, player.y - viper.y) > 335
    ) {
      return { ok: false, error: 'Unable to board AH-1Z Viper.' };
    }
    if (!grant.allowed) {
      revokeAdminViperState(ctx, player, grant.reason || 'no_grant_row');
      return { ok: false, error: 'Missing active AH-1Z Viper SQL grant.' };
    }
    player.hasAdminViper = true;
    if (viper.pilotPlayerId && viper.pilotPlayerId !== player.id) {
      return { ok: false, error: 'Pilot seat is already occupied.' };
    }
    clearBowStateForPlayer(player);
    viper.pilotPlayerId = player.id;
    viper.pilotShortId = player.shortId;
    player.aboardViperId = viper.id;
    player.aboardViperSeat = 'pilot';
    ctx.emitRosterEvent({
      type: 'VIPER_UPDATED',
      viper: ctx.adminViperService.serializeViper(viper, ctx.playersById, now)
    });
    return { ok: true };
  }

  // Front CPG / Gunner Seat (near M197 chin gatling): Same-Tribe members or Viper-granted Admins
  const canBoardGunner =
    (player.isAdmin && Boolean(player.hasAdminViper)) ||
    Boolean(viper.tribeId && player.tribeId && player.tribeId === viper.tribeId);
  if (!canBoardGunner) {
    return { ok: false, error: 'Only Tribe members can board the Front M197 Gunner seat.' };
  }
  if (viper.gunnerPlayerId && viper.gunnerPlayerId !== player.id) {
    return { ok: false, error: 'Front M197 Gunner seat is already occupied.' };
  }
  clearBowStateForPlayer(player);
  viper.gunnerPlayerId = player.id;
  viper.gunnerShortId = player.shortId;
  // Hand over M197 cleanly: clear any held trigger from rear pilot!
  viper.m197Held = false;
  player.aboardViperId = viper.id;
  player.aboardViperSeat = 'gunner';
  ctx.emitRosterEvent({
    type: 'VIPER_UPDATED',
    viper: ctx.adminViperService.serializeViper(viper, ctx.playersById, now)
  });
  return { ok: true };
}

export function handleViperInputCore(
  ctx: WorldRoomContext,
  playerId: string,
  input: {
    moveForward?: number;
    strafe?: number;
    yaw?: number;
    lift?: number;
    boost?: boolean;
    aimAngle?: number;
    targetX?: number;
    targetY?: number;
    m197Held?: boolean;
  }
): boolean {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead || !player.aboardViperId) return false;
  const viper = ctx.placedVipers.get(player.aboardViperId);
  if (!viper) return false;

  if (player.aboardViperSeat === 'pilot' && viper.pilotPlayerId === player.id) {
    if (!player.isAdmin || !player.hasAdminViper) return false;
    if (typeof input.moveForward === 'number' && Number.isFinite(input.moveForward)) {
      viper.moveForward = Math.max(-1, Math.min(1, input.moveForward));
    }
    if (typeof input.strafe === 'number' && Number.isFinite(input.strafe)) {
      viper.strafe = Math.max(-1, Math.min(1, input.strafe));
    }
    if (typeof input.yaw === 'number' && Number.isFinite(input.yaw)) {
      viper.yawInput = Math.max(-1, Math.min(1, input.yaw));
    }
    if (typeof input.lift === 'number' && Number.isFinite(input.lift)) {
      viper.liftInput = Math.max(-1, Math.min(1, input.lift));
    }
    if (typeof input.boost === 'boolean') {
      viper.boostHeld = input.boost;
    }
    // Live M197 Handover: Pilot controls M197 aim, ground target & fire ONLY when Front Gunner seat is EMPTY!
    if (!viper.gunnerPlayerId) {
      if (typeof input.aimAngle === 'number' && Number.isFinite(input.aimAngle)) {
        viper.desiredTurretAngle = input.aimAngle;
      }
      if (typeof input.targetX === 'number' && Number.isFinite(input.targetX) && typeof input.targetY === 'number' && Number.isFinite(input.targetY)) {
        viper.desiredTargetX = input.targetX;
        viper.desiredTargetY = input.targetY;
      }
      if (typeof input.m197Held === 'boolean') {
        viper.m197Held = input.m197Held;
      }
    }
    return true;
  }

  if (player.aboardViperSeat === 'gunner' && viper.gunnerPlayerId === player.id) {
    const canOperate = player.isAdmin || Boolean(viper.tribeId && player.tribeId === viper.tribeId);
    if (!canOperate) return false;
    if (typeof input.aimAngle === 'number' && Number.isFinite(input.aimAngle)) {
      viper.desiredTurretAngle = input.aimAngle;
    }
    if (typeof input.targetX === 'number' && Number.isFinite(input.targetX) && typeof input.targetY === 'number' && Number.isFinite(input.targetY)) {
      viper.desiredTargetX = input.targetX;
      viper.desiredTargetY = input.targetY;
    }
    if (typeof input.m197Held === 'boolean') {
      viper.m197Held = input.m197Held;
    }
    return true;
  }
  return false;
}

export async function handleViperFireAsync(params: {
  ctx: WorldRoomContext;
  playerId: string;
  action: ViperFireAction;
  missileKind?: ViperMissileKind;
  aimAngle?: number;
  targetX?: number;
  targetY?: number;
  authService: TribeRushAuthService;
  now?: number;
}): Promise<{ ok: boolean; error?: string }> {
  const { ctx, playerId, action, missileKind, aimAngle, targetX, targetY, authService } = params;
  const now = params.now ?? Date.now();
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead || !player.aboardViperId) return { ok: false };
  const viper = ctx.placedVipers.get(player.aboardViperId);
  if (!viper) return { ok: false };

  // M197 Chin Gatling actions: exclusive to Front Gunner if seated, otherwise Rear Pilot
  if (action === 'm197_start' || action === 'm197_stop') {
    const isFrontGunner = viper.gunnerPlayerId === player.id;
    const isSoloPilot = viper.pilotPlayerId === player.id && !viper.gunnerPlayerId;
    if (!isFrontGunner && !isSoloPilot) {
      return { ok: false, error: 'Front Gunner currently has exclusive control of the M197 Gatling.' };
    }
    if (isSoloPilot) {
      const grant = await authService.verifyAdminGrantAsync(player.id, VIPER_GRANT_KEY);
      if (player.skyWalk) return { ok: false };
      if (!grant.allowed) {
        revokeAdminViperState(ctx, player, grant.reason || 'revoked_on_m197');
        return { ok: false, error: 'Admin Viper grant revoked.' };
      }
    }
    if (typeof aimAngle === 'number' && Number.isFinite(aimAngle)) viper.desiredTurretAngle = aimAngle;
    if (typeof targetX === 'number' && Number.isFinite(targetX) && typeof targetY === 'number' && Number.isFinite(targetY)) {
      viper.desiredTargetX = targetX;
      viper.desiredTargetY = targetY;
    }
    viper.m197Held = action === 'm197_start';
    return { ok: true };
  }

  // Missile switching, firing, and rearming are strictly Pilot-only (Admin SQL-granted)
  if (viper.pilotPlayerId !== player.id || !player.isAdmin) {
    console.warn(`[TRIBERUSH-SECURITY-ALERT] Unauthorized viper ordnance action player=${player.id}(${player.username}) action=${action}`);
    return { ok: false, error: 'Only the Pilot can operate missiles.' };
  }
  const grant = await authService.verifyAdminGrantAsync(player.id, VIPER_GRANT_KEY);
  if (player.skyWalk) return { ok: false };
  if (!grant.allowed) {
    revokeAdminViperState(ctx, player, grant.reason || 'revoked_on_missile');
    return { ok: false, error: 'Admin Viper grant revoked.' };
  }

  if (action === 'switch_missile') {
    viper.selectedMissile =
      missileKind === 'hellfire' || missileKind === 'sidewinder'
        ? missileKind
        : viper.selectedMissile === 'hellfire'
          ? 'sidewinder'
          : 'hellfire';
    ctx.emitRosterEvent({
      type: 'VIPER_UPDATED',
      viper: ctx.adminViperService.serializeViper(viper, ctx.playersById, now)
    });
    return { ok: true };
  }

  if (action === 'rearm') {
    ctx.adminViperService.triggerMissileRearm(ctx, viper, now);
    return { ok: true };
  }

  if (action === 'missile') {
    return ctx.adminViperService.fireSelectedMissile(ctx, viper, player, targetX, targetY, aimAngle, now);
  }
  return { ok: false };
}
