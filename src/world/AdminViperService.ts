import { CONFIG } from '../config/index.js';
import type {
  ActiveViperProjectile,
  ActiveWorldPlayer,
  SerializedWorldViper,
  WorldPlacedViper
} from '../models/types.js';
import {
  VIPER_ACCEL,
  VIPER_AIRBORNE_IMMUNE_ALT,
  VIPER_ALT_CLIMB_RATE,
  VIPER_ALT_DESCEND_RATE,
  VIPER_BOOST_ACCEL,
  VIPER_BOOST_MAX_SPEED,
  VIPER_DRAG,
  VIPER_ENGINE_SPOOL_DOWN_RATE,
  VIPER_ENGINE_SPOOL_UP_RATE,
  VIPER_HELLFIRE_ACCEL,
  VIPER_HELLFIRE_COOLDOWN_MS,
  VIPER_HELLFIRE_COUNT,
  VIPER_HELLFIRE_INIT_SPEED,
  VIPER_HELLFIRE_MAX_RANGE,
  VIPER_HELLFIRE_MAX_SPEED,
  VIPER_HELLFIRE_RAIL_MS,
  VIPER_HELLFIRE_REARM_MS,
  VIPER_M197_COOL_RATE_IDLE,
  VIPER_M197_COOL_RATE_OVERHEAT,
  VIPER_M197_COOLDOWN_MS,
  VIPER_M197_HEAT_PER_SHOT,
  VIPER_M197_MAX_RANGE,
  VIPER_M197_SPEED,
  VIPER_MAX_SPEED,
  VIPER_SIDEWINDER_ACCEL,
  VIPER_SIDEWINDER_COOLDOWN_MS,
  VIPER_SIDEWINDER_COUNT,
  VIPER_SIDEWINDER_INIT_SPEED,
  VIPER_SIDEWINDER_MAX_RANGE,
  VIPER_SIDEWINDER_MAX_SPEED,
  VIPER_SIDEWINDER_RAIL_MS,
  VIPER_SIDEWINDER_REARM_MS,
  VIPER_TURRET_MAX_OFFSET,
  VIPER_WORLD_SCALE,
  VIPER_YAW_RATE
} from '../models/viperTypes.js';
import {
  emitViperProximityEvent,
  getViperLocalToWorld,
  stepViperProjectilesCore
} from './adminViperCombatHelper.js';
import { clearSeatedBenchForPlayer, getEffectiveStructureTiles } from './handlers/building/BenchAndFloorHandler.js';
import { findOccludingWallOrClosedGate } from './handlers/building/StructureWallOcclusionHelper.js';
import type { WorldRoomContext } from './handlers/roomContext.js';

function normalizeAngle(a: number): number {
  let out = a % (Math.PI * 2);
  if (out > Math.PI) out -= Math.PI * 2;
  if (out < -Math.PI) out += Math.PI * 2;
  return out;
}

function angleDiff(target: number, current: number): number {
  return normalizeAngle(target - current);
}

function clampTurretToGimbal(heading: number, desired: number): number {
  const rel = Math.max(-VIPER_TURRET_MAX_OFFSET, Math.min(VIPER_TURRET_MAX_OFFSET, angleDiff(desired, heading)));
  return normalizeAngle(heading + rel);
}

export class AdminViperService {
  private readonly personalBlueprintCounts = new Map<string, number>();
  private readonly projectiles: ActiveViperProjectile[] = [];
  private nextViperSeq = 1;
  private nextProjSeq = 1;

  public nextViperId(): number { return this.nextViperSeq++; }
  public getAdminBlueprintCount(playerId: string): number { return this.personalBlueprintCounts.get(playerId) || 0; }
  public grantAdminBlueprint(playerId: string): number { this.personalBlueprintCounts.set(playerId, 1); return 1; }
  public clearAdminBlueprint(playerId: string): void { this.personalBlueprintCounts.delete(playerId); }

  public consumeAdminBlueprint(playerId: string): boolean {
    const cur = this.personalBlueprintCounts.get(playerId) || 0;
    if (cur <= 0) return false;
    if (cur <= 1) this.personalBlueprintCounts.delete(playerId);
    else this.personalBlueprintCounts.set(playerId, cur - 1);
    return true;
  }

  public canPlaceViperAt(ctx: WorldRoomContext, x: number, y: number): { ok: boolean; error?: string } {
    const pad = 420;
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < pad || x > ctx.world.size - pad || y < pad || y > ctx.world.size - pad) {
      return { ok: false, error: 'Too close to the world edge to place the AH-1Z Viper.' };
    }
    if (ctx.world.overlapsWaterOrMud(x, y, 115)) {
      return { ok: false, error: 'Blocked by water, river, or mud. Place the AH-1Z Viper on dry land.' };
    }
    if (ctx.world.overlapsUndergroundPortal(x, y, 145)) {
      return { ok: false, error: 'Blocked by a Cave or Mineshaft entrance.' };
    }
    if (ctx.world.overlapsAnySolid(x, y, 108)) {
      return { ok: false, error: 'Blocked by nearby trees, boulders, or obstacles.' };
    }
    for (const w of ctx.placedWalls.values()) {
      const halfW = (w.orientation === 'h' ? w.length / 2 : w.thickness / 2) + 108;
      const halfH = (w.orientation === 'h' ? w.thickness / 2 : w.length / 2) + 108;
      if (Math.abs(x - w.x) < halfW && Math.abs(y - w.y) < halfH) return { ok: false, error: 'Blocked by an existing Wall.' };
    }
    for (const s of ctx.placedStructures.values()) {
      const eff = getEffectiveStructureTiles(s.tilesW, s.tilesH, s.rotationQuarter);
      const halfW = (eff.tilesW * CONFIG.BUILD_GRID_SIZE) / 2 + 104;
      const halfH = (eff.tilesH * CONFIG.BUILD_GRID_SIZE) / 2 + 104;
      if (Math.abs(x - s.x) < halfW && Math.abs(y - s.y) < halfH) return { ok: false, error: 'Blocked by an existing Structure.' };
    }
    for (const c of ctx.placedChests.values()) {
      if (Math.hypot(x - c.x, y - c.y) < c.radius + 112) return { ok: false, error: 'Blocked by an existing Chest.' };
    }
    for (const tm of ctx.placedTotems.values()) {
      if (Math.hypot(x - tm.x, y - tm.y) < tm.radius + 112) return { ok: false, error: 'Blocked by a Tribe Totem.' };
    }
    for (const other of ctx.placedVipers.values()) {
      if (Math.hypot(x - other.x, y - other.y) < 320) return { ok: false, error: 'Too close to another AH-1Z Viper.' };
    }
    return { ok: true };
  }

  public canLandViperAt(ctx: WorldRoomContext, viperId: number, x: number, y: number): boolean {
    if (ctx.world.overlapsWaterOrMud(x, y, 68)) return false;
    if (ctx.world.overlapsUndergroundPortal(x, y, 105)) return false;
    for (const other of ctx.placedVipers.values()) {
      if (other.id !== viperId && Math.hypot(x - other.x, y - other.y) < 220) return false;
    }
    return true;
  }

  public serializeViper(
    viper: WorldPlacedViper,
    playersById: ReadonlyMap<string, ActiveWorldPlayer>,
    now: number = Date.now()
  ): SerializedWorldViper {
    const pilot = viper.pilotPlayerId ? playersById.get(viper.pilotPlayerId) : undefined;
    const gunner = viper.gunnerPlayerId ? playersById.get(viper.gunnerPlayerId) : undefined;
    const m197Controller = viper.gunnerPlayerId ? gunner : pilot;
    const m197Firing = Boolean(m197Controller && !m197Controller.isDead && viper.m197Held && !viper.m197Overheated);
    return {
      id: viper.id,
      x: Math.round(viper.x * 10) / 10,
      y: Math.round(viper.y * 10) / 10,
      vx: Math.round(viper.vx * 10) / 10,
      vy: Math.round(viper.vy * 10) / 10,
      heading: Number(viper.heading.toFixed(4)),
      turretAngle: Number(viper.turretAngle.toFixed(4)),
      engineOn: viper.engineOn,
      rpm: Number(viper.rpm.toFixed(3)),
      altitude: Number(viper.altitude.toFixed(3)),
      boosting: Boolean(viper.boostHeld && viper.altitude > 0.08 && viper.pilotPlayerId),
      hp: Math.round(viper.hp),
      maxHp: viper.maxHp,
      ownerId: viper.ownerId,
      tribeId: viper.tribeId,
      tribeTag: viper.tribeTag,
      pilotShortId: viper.pilotShortId,
      ...(pilot && !pilot.isDead
        ? { pilotUsername: pilot.username, pilotColorIndex: pilot.colorIndex, pilotMaskId: pilot.equippedMaskId || null }
        : {}),
      gunnerShortId: viper.gunnerShortId,
      ...(gunner && !gunner.isDead
        ? { gunnerUsername: gunner.username, gunnerColorIndex: gunner.colorIndex, gunnerMaskId: gunner.equippedMaskId || null }
        : {}),
      m197Heat: Math.round(viper.m197Heat),
      m197Overheated: viper.m197Overheated,
      m197Firing,
      selectedMissile: viper.selectedMissile,
      hellfireAmmo: viper.hellfireAmmo,
      hellfireRearmRemainingMs: Math.max(0, viper.hellfireRearmUntil - now),
      sidewinderAmmo: viper.sidewinderAmmo,
      sidewinderRearmRemainingMs: Math.max(0, viper.sidewinderRearmUntil - now)
    };
  }

  public dismountPlayerFromViper(
    ctx: WorldRoomContext,
    player: ActiveWorldPlayer,
    emitUpdate = true,
    forceEvenAirborne = false
  ): { ok: boolean; error?: string } {
    if (!player.aboardViperId) return { ok: false };
    const viper = ctx.placedVipers.get(player.aboardViperId);
    if (viper && !forceEvenAirborne && viper.altitude > 0.14) {
      return { ok: false, error: 'Land the AH-1Z Viper on dry ground before exiting.' };
    }
    const prevSeat = player.aboardViperSeat;
    player.aboardViperId = null;
    player.aboardViperSeat = null;
    player.isAirborneInViper = false;

    if (!viper) return { ok: true };
    if (viper.pilotPlayerId === player.id) {
      viper.pilotPlayerId = null;
      viper.pilotShortId = 0;
      viper.moveForward = 0;
      viper.strafe = 0;
      viper.yawInput = 0;
      viper.liftInput = 0;
      viper.boostHeld = false;
      if (!viper.gunnerPlayerId) viper.m197Held = false;
    }
    if (viper.gunnerPlayerId === player.id) {
      viper.gunnerPlayerId = null;
      viper.gunnerShortId = 0;
      viper.m197Held = false;
    }

    const sideSign = prevSeat === 'gunner' ? 1 : -1;
    const perp = viper.heading + (Math.PI / 2) * sideSign;
    const candAngles = [perp, perp + Math.PI, viper.heading + Math.PI, viper.heading];
    let resolved = ctx.world.resolvePlayerPosition(viper.x, viper.y, CONFIG.PLAYER_RADIUS);
    for (let i = 0; i < candAngles.length; i++) {
      const candX = viper.x + Math.cos(candAngles[i]) * 146;
      const candY = viper.y + Math.sin(candAngles[i]) * 146;
      if (ctx.world.overlapsWaterOrMud(candX, candY, 24) || ctx.world.overlapsUndergroundPortal(candX, candY, 28)) continue;
      const r = ctx.world.resolvePlayerPosition(candX, candY, CONFIG.PLAYER_RADIUS);
      if (!findOccludingWallOrClosedGate(viper.x, viper.y, r.x, r.y, ctx.placedWalls.values(), ctx.placedStructures.values())) {
        resolved = r;
        break;
      }
    }
    player.x = resolved.x;
    player.y = resolved.y;
    player.vx = 0;
    player.vy = 0;
    player.kbVx = 0;
    player.kbVy = 0;
    ctx.spatialGrid.insert(player);

    ctx.emitPlayerEvent(player.id, {
      type: 'PLAYER_TELEPORTED',
      x: Math.round(player.x * 10) / 10,
      y: Math.round(player.y * 10) / 10
    });
    if (emitUpdate) {
      ctx.emitRosterEvent({ type: 'VIPER_UPDATED', viper: this.serializeViper(viper, ctx.playersById) });
    }
    return { ok: true };
  }

  public removeViperEntity(ctx: WorldRoomContext, viper: WorldPlacedViper): void {
    const pilot = viper.pilotPlayerId ? ctx.playersById.get(viper.pilotPlayerId) : undefined;
    const gunner = viper.gunnerPlayerId ? ctx.playersById.get(viper.gunnerPlayerId) : undefined;
    if (pilot) this.dismountPlayerFromViper(ctx, pilot, false, true);
    if (gunner) this.dismountPlayerFromViper(ctx, gunner, false, true);
    ctx.placedVipers.delete(viper.id);
    ctx.emitRosterEvent({ type: 'VIPER_REMOVED', viperId: viper.id });
  }

  public triggerMissileRearm(ctx: WorldRoomContext, viper: WorldPlacedViper, now: number): void {
    let changed = false;
    if (viper.hellfireAmmo < VIPER_HELLFIRE_COUNT && now >= viper.hellfireRearmUntil) {
      viper.hellfireRearmUntil = now + VIPER_HELLFIRE_REARM_MS;
      changed = true;
    }
    if (viper.sidewinderAmmo < VIPER_SIDEWINDER_COUNT && now >= viper.sidewinderRearmUntil) {
      viper.sidewinderRearmUntil = now + VIPER_SIDEWINDER_REARM_MS;
      changed = true;
    }
    if (changed) {
      ctx.emitRosterEvent({ type: 'VIPER_UPDATED', viper: this.serializeViper(viper, ctx.playersById, now) });
    }
  }

  public fireSelectedMissile(
    ctx: WorldRoomContext,
    viper: WorldPlacedViper,
    pilot: ActiveWorldPlayer,
    targetX: number | undefined,
    targetY: number | undefined,
    aimAngle: number | undefined,
    now: number
  ): { ok: boolean; error?: string } {
    const isSidewinder = viper.selectedMissile === 'sidewinder';
    const maxRange = isSidewinder ? VIPER_SIDEWINDER_MAX_RANGE : VIPER_HELLFIRE_MAX_RANGE;

    if (isSidewinder) {
      if (now < viper.sidewinderRearmUntil) return { ok: false, error: 'AIM-9X Sidewinders are rearming.' };
      if (viper.sidewinderAmmo <= 0) {
        viper.sidewinderRearmUntil = now + VIPER_SIDEWINDER_REARM_MS;
        return { ok: false, error: 'Rearming AIM-9X Sidewinders...' };
      }
      if (now < viper.sidewinderNextShotAt) return { ok: false, error: 'AIM-9X rail cycling.' };
    } else {
      if (now < viper.hellfireRearmUntil) return { ok: false, error: 'AGM-114 Hellfires are rearming.' };
      if (viper.hellfireAmmo <= 0) {
        viper.hellfireRearmUntil = now + VIPER_HELLFIRE_REARM_MS;
        return { ok: false, error: 'Rearming AGM-114 Hellfire racks...' };
      }
      if (now < viper.hellfireNextShotAt) return { ok: false, error: 'AGM-114 rack cycling.' };
    }

    // Compute pylon rail mount origin (outermost wingtip LAU-7 for Sidewinder; inboard M299 quad racks for Hellfire)
    const shotIdx = isSidewinder
      ? VIPER_SIDEWINDER_COUNT - viper.sidewinderAmmo
      : VIPER_HELLFIRE_COUNT - viper.hellfireAmmo;
    const sideSign = shotIdx % 2 === 0 ? -1 : 1;
    const railLocalX = isSidewinder ? 12 : 16;
    const railLocalY = isSidewinder ? sideSign * 62.5 : sideSign * (32 + ((shotIdx >> 1) % 2) * 14);
    const launchPos = getViperLocalToWorld(viper, railLocalX, railLocalY);

    let destX: number;
    let destY: number;
    if (typeof targetX === 'number' && Number.isFinite(targetX) && typeof targetY === 'number' && Number.isFinite(targetY)) {
      const dx = targetX - launchPos.x;
      const dy = targetY - launchPos.y;
      const dist = Math.hypot(dx, dy);
      if (dist > maxRange) {
        destX = launchPos.x + (dx / dist) * maxRange;
        destY = launchPos.y + (dy / dist) * maxRange;
      } else if (dist < 140) {
        const ang = Number.isFinite(aimAngle) ? (aimAngle as number) : viper.heading;
        destX = launchPos.x + Math.cos(ang) * 260;
        destY = launchPos.y + Math.sin(ang) * 260;
      } else {
        destX = targetX;
        destY = targetY;
      }
    } else {
      const ang = Number.isFinite(aimAngle) ? (aimAngle as number) : viper.heading;
      destX = launchPos.x + Math.cos(ang) * Math.min(maxRange, 950);
      destY = launchPos.y + Math.sin(ang) * Math.min(maxRange, 950);
    }

    const initSpeed = isSidewinder ? VIPER_SIDEWINDER_INIT_SPEED : VIPER_HELLFIRE_INIT_SPEED;
    const maxSpeed = isSidewinder ? VIPER_SIDEWINDER_MAX_SPEED : VIPER_HELLFIRE_MAX_SPEED;
    const accel = isSidewinder ? VIPER_SIDEWINDER_ACCEL : VIPER_HELLFIRE_ACCEL;
    const railMs = isSidewinder ? VIPER_SIDEWINDER_RAIL_MS : VIPER_HELLFIRE_RAIL_MS;

    // Starts aligned along the pylon rail heading, then clears rail & pitches aggressively onto cursor!
    const launchAngle = viper.heading;
    this.projectiles.push({
      id: this.nextProjSeq++,
      viperId: viper.id,
      shooterId: pilot.id,
      shooterTribeId: pilot.tribeId,
      kind: isSidewinder ? 'sidewinder' : 'hellfire',
      x: launchPos.x,
      y: launchPos.y,
      vx: Math.cos(launchAngle) * initSpeed,
      vy: Math.sin(launchAngle) * initSpeed,
      angle: launchAngle,
      speed: initSpeed,
      maxSpeed,
      accel,
      railAgeMs: 0,
      railMs,
      targetX: destX,
      targetY: destY,
      distLeft: maxRange
    });

    if (isSidewinder) {
      viper.sidewinderAmmo -= 1;
      viper.sidewinderNextShotAt = now + VIPER_SIDEWINDER_COOLDOWN_MS;
      if (viper.sidewinderAmmo <= 0) viper.sidewinderRearmUntil = now + VIPER_SIDEWINDER_REARM_MS;
    } else {
      viper.hellfireAmmo -= 1;
      viper.hellfireNextShotAt = now + VIPER_HELLFIRE_COOLDOWN_MS;
      if (viper.hellfireAmmo <= 0) viper.hellfireRearmUntil = now + VIPER_HELLFIRE_REARM_MS;
    }

    emitViperProximityEvent(ctx, launchPos.x, launchPos.y, 2800, {
      type: 'VIPER_FIRE_FX',
      viperId: viper.id,
      kind: isSidewinder ? 'sidewinder' : 'hellfire',
      x: Math.round(launchPos.x),
      y: Math.round(launchPos.y),
      angle: Number(launchAngle.toFixed(4)),
      targetX: Math.round(destX),
      targetY: Math.round(destY)
    });
    ctx.emitRosterEvent({ type: 'VIPER_UPDATED', viper: this.serializeViper(viper, ctx.playersById, now) });
    return { ok: true };
  }

  public step(ctx: WorldRoomContext, dt: number, now: number): void {
    if (ctx.placedVipers.size === 0 && this.projectiles.length === 0) return;
    const syncedVipers: SerializedWorldViper[] = [];

    for (const viper of Array.from(ctx.placedVipers.values())) {
      const ownerOnline = ctx.playersById.get(viper.ownerId);
      if (ownerOnline) {
        viper.tribeId = ownerOnline.tribeId;
        viper.tribeTag = ownerOnline.tribeTag;
      }

      const pilot = viper.pilotPlayerId ? ctx.playersById.get(viper.pilotPlayerId) : undefined;
      if (viper.pilotPlayerId && (!pilot || pilot.isDead || !pilot.isAdmin || !pilot.hasAdminViper)) {
        if (pilot) this.dismountPlayerFromViper(ctx, pilot, false, true);
        else { viper.pilotPlayerId = null; viper.pilotShortId = 0; viper.moveForward = 0; viper.strafe = 0; viper.yawInput = 0; viper.liftInput = 0; }
      }

      const gunner = viper.gunnerPlayerId ? ctx.playersById.get(viper.gunnerPlayerId) : undefined;
      const gunnerValid = Boolean(
        gunner && !gunner.isDead && (gunner.isAdmin || (viper.tribeId && gunner.tribeId === viper.tribeId))
      );
      if (viper.gunnerPlayerId && !gunnerValid) {
        if (gunner) {
          this.dismountPlayerFromViper(ctx, gunner, false, true);
          ctx.emitPlayerEvent(gunner.id, { type: 'ACTION_NOTICE', message: 'Ejected from AH-1Z Viper Front Gunner seat.' });
        } else {
          viper.gunnerPlayerId = null;
          viper.gunnerShortId = 0;
          viper.m197Held = false;
        }
      }

      const activePilot = viper.pilotPlayerId ? ctx.playersById.get(viper.pilotPlayerId) || null : null;
      const activeGunner = viper.gunnerPlayerId ? ctx.playersById.get(viper.gunnerPlayerId) || null : null;

      // Engine spool up/down (0 -> 1 in ~5.2s; cannot turn engine off while airborne!)
      if (viper.engineOn || viper.altitude > 0.04) {
        if (viper.altitude > 0.04) viper.engineOn = true;
        viper.rpm = Math.min(1, viper.rpm + VIPER_ENGINE_SPOOL_UP_RATE * dt);
      } else {
        viper.rpm = Math.max(0, viper.rpm - VIPER_ENGINE_SPOOL_DOWN_RATE * dt);
      }

      // Altitude lift strictly gated until engine RPM reaches 100% (>= 0.995)!
      const lift = activePilot ? Math.max(-1, Math.min(1, viper.liftInput)) : (viper.altitude > 0 ? -0.35 : 0);
      if (lift > 0.1 && viper.engineOn && viper.rpm >= 0.995) {
        viper.altitude = Math.min(1, viper.altitude + VIPER_ALT_CLIMB_RATE * lift * dt);
      } else if (lift < -0.1 && viper.altitude > 0) {
        const nextAlt = Math.max(0, viper.altitude + VIPER_ALT_DESCEND_RATE * lift * dt);
        if (nextAlt <= 0.12 && !this.canLandViperAt(ctx, viper.id, viper.x, viper.y)) {
          viper.altitude = Math.max(0.14, nextAlt);
        } else {
          viper.altitude = nextAlt;
        }
      }

      // Flight controls active when airborne (altitude > 0.08); Shift boost nearly doubles top speed!
      if (activePilot && viper.altitude > 0.08) {
        const yaw = Math.max(-1, Math.min(1, viper.yawInput));
        const targetAngVel = yaw * VIPER_YAW_RATE;
        viper.angularVel += (targetAngVel - viper.angularVel) * Math.min(1, 7.5 * dt);
        viper.heading = normalizeAngle(viper.heading + viper.angularVel * dt);

        const fwd = Math.max(-1, Math.min(1, viper.moveForward));
        const str = Math.max(-1, Math.min(1, viper.strafe));
        const cosH = Math.cos(viper.heading);
        const sinH = Math.sin(viper.heading);
        const activeAccel = viper.boostHeld ? VIPER_BOOST_ACCEL : VIPER_ACCEL;
        const activeMaxSpd = viper.boostHeld ? VIPER_BOOST_MAX_SPEED : VIPER_MAX_SPEED;
        const ax = (cosH * fwd - sinH * str) * activeAccel;
        const ay = (sinH * fwd + cosH * str) * activeAccel;
        viper.vx += ax * dt;
        viper.vy += ay * dt;
        const dragFactor = Math.exp(-(viper.boostHeld ? 1.85 : VIPER_DRAG) * dt);
        viper.vx *= dragFactor;
        viper.vy *= dragFactor;
        const spd = Math.hypot(viper.vx, viper.vy);
        if (spd > activeMaxSpd) {
          viper.vx = (viper.vx / spd) * activeMaxSpd;
          viper.vy = (viper.vy / spd) * activeMaxSpd;
        }
        viper.x = Math.max(260, Math.min(ctx.world.size - 260, viper.x + viper.vx * dt));
        viper.y = Math.max(260, Math.min(ctx.world.size - 260, viper.y + viper.vy * dt));
      } else {
        viper.boostHeld = false;
        viper.vx *= Math.exp(-6 * dt);
        viper.vy *= Math.exp(-6 * dt);
        viper.angularVel *= Math.exp(-8 * dt);
      }

      // M197 Chin Turret Aiming: exclusive to Front Gunner when seated; Rear Pilot only when Front Gunner seat is empty!
      const m197Operator = activeGunner || activePilot;
      const clampedDesired = clampTurretToGimbal(viper.heading, viper.desiredTurretAngle);
      const tDiff = angleDiff(clampedDesired, viper.turretAngle);
      viper.turretAngle = normalizeAngle(viper.turretAngle + Math.sign(tDiff) * Math.min(Math.abs(tDiff), 7.4 * dt));

      // Sync seated crew world positions & server-authoritative Airborne Invulnerability flag!
      const isAirborneImmune = viper.altitude >= VIPER_AIRBORNE_IMMUNE_ALT;
      if (activePilot) {
        if (activePilot.seatedBenchId) clearSeatedBenchForPlayer(ctx, activePilot, false);
        const seat = getViperLocalToWorld(viper, 42, 0);
        activePilot.x = seat.x; activePilot.y = seat.y;
        activePilot.vx = viper.vx; activePilot.vy = viper.vy;
        activePilot.angle = viper.heading;
        activePilot.isAirborneInViper = isAirborneImmune;
        ctx.spatialGrid.insert(activePilot);
      }
      if (activeGunner) {
        if (activeGunner.seatedBenchId) clearSeatedBenchForPlayer(ctx, activeGunner, false);
        const seat = getViperLocalToWorld(viper, 74, 0);
        activeGunner.x = seat.x; activeGunner.y = seat.y;
        activeGunner.vx = viper.vx; activeGunner.vy = viper.vy;
        activeGunner.angle = viper.turretAngle;
        activeGunner.isAirborneInViper = isAirborneImmune;
        ctx.spatialGrid.insert(activeGunner);
      }

      // Rearm timers for Hellfires & Sidewinders
      if (viper.hellfireRearmUntil > 0 && now >= viper.hellfireRearmUntil) {
        viper.hellfireRearmUntil = 0;
        viper.hellfireAmmo = VIPER_HELLFIRE_COUNT;
      }
      if (viper.sidewinderRearmUntil > 0 && now >= viper.sidewinderRearmUntil) {
        viper.sidewinderRearmUntil = 0;
        viper.sidewinderAmmo = VIPER_SIDEWINDER_COUNT;
      }

      // Crazy high-RPM 20mm M197 Gatling Cannon (45ms = ~1,333 RPM, 60 dmg, slow ~10s overheat)
      const isFiringM197 = Boolean(m197Operator && viper.m197Held && !viper.m197Overheated);
      if (isFiringM197) {
        viper.m197BarrelSpin = Math.min(1, viper.m197BarrelSpin + 12 * dt);
        let shotsThisTick = 0;
        while (now >= viper.m197NextShotAt && !viper.m197Overheated && shotsThisTick < 3) {
          shotsThisTick += 1;
          viper.m197NextShotAt = Math.max(now, viper.m197NextShotAt) + VIPER_M197_COOLDOWN_MS;
          viper.m197Heat = Math.min(100, viper.m197Heat + VIPER_M197_HEAT_PER_SHOT);
          if (viper.m197Heat >= 100) viper.m197Overheated = true;

          const sc = VIPER_WORLD_SCALE * (1 + viper.altitude * 0.16);
          const turretBase = getViperLocalToWorld(viper, 106, 0);
          const spread = (Math.random() - 0.5) * (0.042 + (viper.m197Heat / 100) * 0.035);
          const ang = normalizeAngle(viper.turretAngle + spread);
          const mx = turretBase.x + Math.cos(ang) * 44 * sc;
          const my = turretBase.y + Math.sin(ang) * 44 * sc;

          // Ground-impact distance tracks the operator's live cursor so 20mm rounds chew up the ground right at aim!
          let groundDist = VIPER_M197_MAX_RANGE;
          if (typeof viper.desiredTargetX === 'number' && typeof viper.desiredTargetY === 'number') {
            const rawDist = Math.hypot(viper.desiredTargetX - mx, viper.desiredTargetY - my);
            const scatter = (Math.random() - 0.5) * 42;
            groundDist = Math.max(95, Math.min(VIPER_M197_MAX_RANGE, rawDist + scatter));
          }

          this.projectiles.push({
            id: this.nextProjSeq++,
            viperId: viper.id,
            shooterId: m197Operator!.id,
            shooterTribeId: m197Operator!.tribeId,
            kind: 'm197',
            x: mx,
            y: my,
            vx: Math.cos(ang) * VIPER_M197_SPEED,
            vy: Math.sin(ang) * VIPER_M197_SPEED,
            angle: ang,
            speed: VIPER_M197_SPEED,
            maxSpeed: VIPER_M197_SPEED,
            accel: 0,
            railAgeMs: 0,
            railMs: 0,
            targetX: mx + Math.cos(ang) * groundDist,
            targetY: my + Math.sin(ang) * groundDist,
            distLeft: groundDist
          });

          emitViperProximityEvent(ctx, mx, my, 1950, {
            type: 'VIPER_FIRE_FX',
            viperId: viper.id,
            kind: 'm197',
            x: Math.round(mx),
            y: Math.round(my),
            angle: Number(ang.toFixed(4)),
            targetX: Math.round(mx + Math.cos(ang) * groundDist),
            targetY: Math.round(my + Math.sin(ang) * groundDist)
          });
        }
      } else {
        viper.m197BarrelSpin = Math.max(0, viper.m197BarrelSpin - 4 * dt);
        const coolRate = viper.m197Overheated ? VIPER_M197_COOL_RATE_OVERHEAT : VIPER_M197_COOL_RATE_IDLE;
        viper.m197Heat = Math.max(0, viper.m197Heat - coolRate * dt);
        if (viper.m197Overheated && viper.m197Heat <= 16) viper.m197Overheated = false;
      }

      const activeMotion =
        Boolean(activePilot || activeGunner) ||
        viper.engineOn ||
        viper.rpm > 0.002 ||
        viper.altitude > 0.002 ||
        viper.m197Heat > 0 ||
        viper.hellfireRearmUntil > 0 ||
        viper.sidewinderRearmUntil > 0;
      if (activeMotion) syncedVipers.push(this.serializeViper(viper, ctx.playersById, now));
    }

    if (syncedVipers.length > 0) ctx.emitRosterEvent({ type: 'VIPERS_SYNC', vipers: syncedVipers });
    stepViperProjectilesCore(ctx, this.projectiles, dt, now);
  }
}
