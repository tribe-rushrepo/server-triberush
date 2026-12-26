import { CONFIG } from '../config/index.js';
import type {
  ActiveTankProjectile,
  ActiveWorldPlayer,
  SerializedWorldTank,
  WorldPlacedTank
} from '../models/types.js';
import {
  TANK_50CAL_COOLDOWN_MS,
  TANK_50CAL_MAG_SIZE,
  TANK_50CAL_MAX_RANGE,
  TANK_50CAL_RELOAD_MS,
  TANK_50CAL_SPEED,
  TANK_CANNON_MAX_RANGE,
  TANK_CANNON_RELOAD_MS,
  TANK_CANNON_SPEED,
  TANK_COAX_COOLDOWN_MS,
  TANK_COAX_MAX_RANGE,
  TANK_COAX_SPEED
} from '../models/tankTypes.js';
import {
  crushObstaclesAndEnemiesInTankPath,
  emitTankProximityEvent,
  stepTankProjectilesCore
} from './adminTankCombatHelper.js';
import { clearSeatedBenchForPlayer, getEffectiveStructureTiles } from './handlers/building/BenchAndFloorHandler.js';
import { findOccludingWallOrClosedGate } from './handlers/building/StructureWallOcclusionHelper.js';
import type { WorldRoomContext } from './handlers/roomContext.js';

const TANK_MAX_FWD_SPEED = 152;
const TANK_MAX_REV_SPEED = -76;
const TANK_FWD_ACCEL = 112;
const TANK_REV_ACCEL = 92;
const TANK_MAX_TURN_RATE = 0.98;
const TANK_TURRET_SLEW_RATE = 2.02;
const TANK_GUNNER_SLEW_RATE = 3.7;
const TANK_SCALE = 1.32;
const TANK_PORTAL_CLEAR_RADIUS = 112;

function normalizeAngle(a: number): number {
  let out = a % (Math.PI * 2);
  if (out > Math.PI) out -= Math.PI * 2;
  if (out < -Math.PI) out += Math.PI * 2;
  return out;
}

function angleDiff(target: number, current: number): number {
  return normalizeAngle(target - current);
}

export function getTankCupolaWorldPos(tank: Pick<WorldPlacedTank, 'x' | 'y' | 'hullAngle' | 'turretAngle'>): { x: number; y: number } {
  const pivX = tank.x + Math.cos(tank.hullAngle) * 2 * TANK_SCALE;
  const pivY = tank.y + Math.sin(tank.hullAngle) * 2 * TANK_SCALE;
  const c = Math.cos(tank.turretAngle);
  const s = Math.sin(tank.turretAngle);
  const lx = -12 * TANK_SCALE;
  const ly = 23 * TANK_SCALE;
  return { x: pivX + lx * c - ly * s, y: pivY + lx * s + ly * c };
}

export function getTankTurretLocalWorldPos(
  tank: Pick<WorldPlacedTank, 'x' | 'y' | 'hullAngle' | 'turretAngle'>,
  lx: number,
  ly: number
): { x: number; y: number } {
  const pivX = tank.x + Math.cos(tank.hullAngle) * 2 * TANK_SCALE;
  const pivY = tank.y + Math.sin(tank.hullAngle) * 2 * TANK_SCALE;
  const c = Math.cos(tank.turretAngle);
  const s = Math.sin(tank.turretAngle);
  const sx = lx * TANK_SCALE;
  const sy = ly * TANK_SCALE;
  return { x: pivX + sx * c - sy * s, y: pivY + sx * s + sy * c };
}

export class AdminTankService {
  private readonly personalBlueprintCounts = new Map<string, number>();
  private readonly projectiles: ActiveTankProjectile[] = [];
  private nextTankSeq = 1;
  private nextProjSeq = 1;

  public nextTankId(): number { return this.nextTankSeq++; }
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

  public canPlaceTankAt(ctx: WorldRoomContext, x: number, y: number): { ok: boolean; error?: string } {
    const pad = 380;
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < pad || x > ctx.world.size - pad || y < pad || y > ctx.world.size - pad) {
      return { ok: false, error: 'Too close to the world edge to place the M1A2 Abrams.' };
    }
    if (ctx.world.overlapsWaterOrMud(x, y, 128)) {
      return { ok: false, error: 'Blocked by water, river, or mud. Place the tank on dry land.' };
    }
    if (ctx.world.overlapsUndergroundPortal(x, y, 145)) {
      return { ok: false, error: 'Blocked by a Cave or Mineshaft entrance.' };
    }
    if (ctx.world.overlapsAnySolid(x, y, 122)) {
      return { ok: false, error: 'Blocked by nearby trees, boulders, or obstacles.' };
    }
    for (const w of ctx.placedWalls.values()) {
      const halfW = (w.orientation === 'h' ? w.length / 2 : w.thickness / 2) + 120;
      const halfH = (w.orientation === 'h' ? w.thickness / 2 : w.length / 2) + 120;
      if (Math.abs(x - w.x) < halfW && Math.abs(y - w.y) < halfH) return { ok: false, error: 'Blocked by an existing Wall.' };
    }
    for (const s of ctx.placedStructures.values()) {
      const eff = getEffectiveStructureTiles(s.tilesW, s.tilesH, s.rotationQuarter);
      const halfW = (eff.tilesW * CONFIG.BUILD_GRID_SIZE) / 2 + 115;
      const halfH = (eff.tilesH * CONFIG.BUILD_GRID_SIZE) / 2 + 115;
      if (Math.abs(x - s.x) < halfW && Math.abs(y - s.y) < halfH) return { ok: false, error: 'Blocked by an existing Structure.' };
    }
    for (const c of ctx.placedChests.values()) {
      if (Math.hypot(x - c.x, y - c.y) < c.radius + 124) return { ok: false, error: 'Blocked by an existing Chest.' };
    }
    for (const tm of ctx.placedTotems.values()) {
      if (Math.hypot(x - tm.x, y - tm.y) < tm.radius + 126) return { ok: false, error: 'Blocked by a Tribe Totem.' };
    }
    for (const other of ctx.placedTanks.values()) {
      if (Math.hypot(x - other.x, y - other.y) < 320) return { ok: false, error: 'Too close to another M1A2 Abrams Tank.' };
    }
    return { ok: true };
  }

  public serializeTank(
    tank: WorldPlacedTank,
    playersById: ReadonlyMap<string, ActiveWorldPlayer>,
    now: number = Date.now()
  ): SerializedWorldTank {
    const gunner = tank.gunnerPlayerId ? playersById.get(tank.gunnerPlayerId) : undefined;
    return {
      id: tank.id,
      x: Math.round(tank.x * 10) / 10,
      y: Math.round(tank.y * 10) / 10,
      hullAngle: Number(tank.hullAngle.toFixed(4)),
      turretAngle: Number(tank.turretAngle.toFixed(4)),
      gunnerAngle: Number(tank.gunnerAngle.toFixed(4)),
      speed: Math.round(tank.speed * 10) / 10,
      angularVel: Number(tank.angularVel.toFixed(4)),
      leftTrackDist: Math.round(tank.leftTrackDist * 10) / 10,
      rightTrackDist: Math.round(tank.rightTrackDist * 10) / 10,
      hp: Math.round(tank.hp),
      maxHp: tank.maxHp,
      headlightsOn: tank.headlightsOn,
      ownerId: tank.ownerId,
      tribeId: tank.tribeId,
      tribeTag: tank.tribeTag,
      driverShortId: tank.driverShortId,
      gunnerShortId: tank.gunnerShortId,
      ...(gunner && !gunner.isDead
        ? { gunnerUsername: gunner.username, gunnerColorIndex: gunner.colorIndex, gunnerMaskId: gunner.equippedMaskId || null }
        : {}),
      cannonReloadRemainingMs: Math.max(0, tank.cannonReloadUntil - now),
      coaxHeat: Math.round(tank.coaxHeat),
      coaxOverheated: tank.coaxOverheated,
      gunnerAmmo: tank.gunnerAmmo,
      gunnerReloadRemainingMs: Math.max(0, tank.gunnerReloadUntil - now)
    };
  }

  public dismountPlayerFromTank(ctx: WorldRoomContext, player: ActiveWorldPlayer, emitUpdate = true): boolean {
    if (!player.aboardTankId) return false;
    const tank = ctx.placedTanks.get(player.aboardTankId);
    const prevSeat = player.aboardTankSeat;
    player.aboardTankId = null;
    player.aboardTankSeat = null;

    if (!tank) return true;
    if (tank.driverPlayerId === player.id) {
      tank.driverPlayerId = null;
      tank.driverShortId = 0;
      tank.throttle = 0;
      tank.steer = 0;
      tank.coaxHeld = false;
    }
    if (tank.gunnerPlayerId === player.id) {
      tank.gunnerPlayerId = null;
      tank.gunnerShortId = 0;
      tank.gunnerFireHeld = false;
    }

    const sideSign = prevSeat === 'gunner' ? 1 : -1;
    const perp = tank.hullAngle + (Math.PI / 2) * sideSign;
    const candAngles = [perp, perp + Math.PI, tank.hullAngle + Math.PI, tank.hullAngle];
    let resolved = ctx.world.resolvePlayerPosition(tank.x, tank.y, CONFIG.PLAYER_RADIUS);
    for (let i = 0; i < candAngles.length; i++) {
      const candX = tank.x + Math.cos(candAngles[i]) * 124;
      const candY = tank.y + Math.sin(candAngles[i]) * 124;
      if (ctx.world.overlapsWaterOrMud(candX, candY, 24) || ctx.world.overlapsUndergroundPortal(candX, candY, 28)) continue;
      const r = ctx.world.resolvePlayerPosition(candX, candY, CONFIG.PLAYER_RADIUS);
      if (!findOccludingWallOrClosedGate(tank.x, tank.y, r.x, r.y, ctx.placedWalls.values(), ctx.placedStructures.values())) {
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
      ctx.emitRosterEvent({ type: 'TANK_UPDATED', tank: this.serializeTank(tank, ctx.playersById) });
    }
    return true;
  }

  public removeTankEntity(ctx: WorldRoomContext, tank: WorldPlacedTank): void {
    const driver = tank.driverPlayerId ? ctx.playersById.get(tank.driverPlayerId) : undefined;
    const gunner = tank.gunnerPlayerId ? ctx.playersById.get(tank.gunnerPlayerId) : undefined;
    if (driver) this.dismountPlayerFromTank(ctx, driver, false);
    if (gunner) this.dismountPlayerFromTank(ctx, gunner, false);
    ctx.placedTanks.delete(tank.id);
    ctx.emitRosterEvent({ type: 'TANK_REMOVED', tankId: tank.id });
  }

  public fireMainCannon(
    ctx: WorldRoomContext,
    tank: WorldPlacedTank,
    driver: ActiveWorldPlayer,
    aimAngle: number,
    targetDist: number | undefined,
    now: number
  ): { ok: boolean; error?: string } {
    if (now < tank.cannonReloadUntil) return { ok: false, error: 'Main 120mm cannon is still reloading.' };
    if (Number.isFinite(aimAngle)) tank.desiredTurretAngle = normalizeAngle(aimAngle);
    tank.cannonReloadUntil = now + TANK_CANNON_RELOAD_MS;

    let pick = 1 + Math.floor(Math.random() * 3);
    if (pick === tank.lastCannonVariant) pick = (pick % 3) + 1;
    tank.lastCannonVariant = pick;

    const muzzle = getTankTurretLocalWorldPos(tank, 182, 0);
    const dirX = Math.cos(tank.turretAngle);
    const dirY = Math.sin(tank.turretAngle);
    const clampedDist =
      typeof targetDist === 'number' && Number.isFinite(targetDist)
        ? Math.max(150, Math.min(TANK_CANNON_MAX_RANGE, targetDist))
        : TANK_CANNON_MAX_RANGE;

    this.projectiles.push({
      id: this.nextProjSeq++,
      tankId: tank.id,
      shooterId: driver.id,
      shooterTribeId: driver.tribeId,
      kind: 'cannon',
      x: muzzle.x,
      y: muzzle.y,
      vx: dirX * TANK_CANNON_SPEED,
      vy: dirY * TANK_CANNON_SPEED,
      distLeft: clampedDist
    });

    emitTankProximityEvent(ctx, muzzle.x, muzzle.y, 2600, {
      type: 'TANK_FIRE_FX',
      tankId: tank.id,
      kind: 'cannon',
      x: Math.round(muzzle.x),
      y: Math.round(muzzle.y),
      angle: Number(tank.turretAngle.toFixed(4)),
      sfxVariant: pick,
      targetDist: Math.round(clampedDist)
    });
    ctx.emitRosterEvent({ type: 'TANK_UPDATED', tank: this.serializeTank(tank, ctx.playersById, now) });
    return { ok: true };
  }

  public triggerGunnerReload(ctx: WorldRoomContext, tank: WorldPlacedTank, now: number): void {
    if (now < tank.gunnerReloadUntil || tank.gunnerAmmo >= TANK_50CAL_MAG_SIZE) return;
    tank.gunnerReloadUntil = now + TANK_50CAL_RELOAD_MS;
    const cup = getTankCupolaWorldPos(tank);
    emitTankProximityEvent(ctx, cup.x, cup.y, 650, {
      type: 'TANK_FIRE_FX',
      tankId: tank.id,
      kind: '50cal_reload',
      x: Math.round(cup.x),
      y: Math.round(cup.y),
      angle: Number(tank.gunnerAngle.toFixed(4))
    });
  }

  public step(ctx: WorldRoomContext, dt: number, now: number): void {
    if (ctx.placedTanks.size === 0 && this.projectiles.length === 0) return;
    const syncedTanks: SerializedWorldTank[] = [];

    for (const tank of Array.from(ctx.placedTanks.values())) {
      const ownerOnline = ctx.playersById.get(tank.ownerId);
      if (ownerOnline) {
        tank.tribeId = ownerOnline.tribeId;
        tank.tribeTag = ownerOnline.tribeTag;
      }

      const driver = tank.driverPlayerId ? ctx.playersById.get(tank.driverPlayerId) : undefined;
      if (tank.driverPlayerId && (!driver || driver.isDead || !driver.isAdmin || !driver.hasAdminTank)) {
        if (driver) this.dismountPlayerFromTank(ctx, driver, false);
        else { tank.driverPlayerId = null; tank.driverShortId = 0; tank.throttle = 0; tank.steer = 0; tank.coaxHeld = false; }
      }

      const gunner = tank.gunnerPlayerId ? ctx.playersById.get(tank.gunnerPlayerId) : undefined;
      if (tank.gunnerPlayerId && (!gunner || gunner.isDead || !tank.tribeId || gunner.tribeId !== tank.tribeId)) {
        if (gunner) {
          this.dismountPlayerFromTank(ctx, gunner, false);
          ctx.emitPlayerEvent(gunner.id, { type: 'ACTION_NOTICE', message: 'Ejected from Tank .50 Cal seat.' });
        } else { tank.gunnerPlayerId = null; tank.gunnerShortId = 0; tank.gunnerFireHeld = false; }
      }

      const activeDriver = tank.driverPlayerId ? ctx.playersById.get(tank.driverPlayerId) || null : null;
      const activeGunner = tank.gunnerPlayerId ? ctx.playersById.get(tank.gunnerPlayerId) || null : null;

      const throttle = activeDriver ? Math.max(-1, Math.min(1, tank.throttle)) : 0;
      const steer = activeDriver ? Math.max(-1, Math.min(1, tank.steer)) : 0;

      if (throttle > 0.05) tank.speed = Math.min(TANK_MAX_FWD_SPEED, tank.speed + TANK_FWD_ACCEL * throttle * dt);
      else if (throttle < -0.05) tank.speed = Math.max(TANK_MAX_REV_SPEED, tank.speed + TANK_REV_ACCEL * throttle * dt);
      else {
        const decel = Math.min(Math.abs(tank.speed), (155 + Math.abs(tank.speed) * 2.5) * dt);
        tank.speed -= Math.sign(tank.speed) * decel;
      }

      const targetAngVel = steer * TANK_MAX_TURN_RATE;
      const dAng = targetAngVel - tank.angularVel;
      tank.angularVel += Math.sign(dAng) * Math.min(Math.abs(dAng), (steer !== 0 ? 2.6 : 4.0) * dt);
      tank.hullAngle = normalizeAngle(tank.hullAngle + tank.angularVel * dt);

      const nx = Math.max(320, Math.min(ctx.world.size - 320, tank.x + Math.cos(tank.hullAngle) * tank.speed * dt));
      const ny = Math.max(320, Math.min(ctx.world.size - 320, tank.y + Math.sin(tank.hullAngle) * tank.speed * dt));

      let blockedMove =
        ctx.world.overlapsWaterOrMud(nx, ny, 86) ||
        ctx.world.overlapsUndergroundPortal(nx, ny, TANK_PORTAL_CLEAR_RADIUS);
      if (!blockedMove) {
        for (const other of ctx.placedTanks.values()) {
          if (other.id !== tank.id && Math.hypot(nx - other.x, ny - other.y) < 230) { blockedMove = true; break; }
        }
      }
      if (!blockedMove) { tank.x = nx; tank.y = ny; } else { tank.speed *= 0.15; }

      const trackGauge = 52 * TANK_SCALE;
      tank.leftTrackDist += (tank.speed + tank.angularVel * trackGauge) * dt;
      tank.rightTrackDist += (tank.speed - tank.angularVel * trackGauge) * dt;

      if (activeDriver) {
        const tErr = angleDiff(tank.desiredTurretAngle, tank.turretAngle);
        const desiredVel = Math.max(-TANK_TURRET_SLEW_RATE, Math.min(TANK_TURRET_SLEW_RATE, tErr * 4.8));
        tank.turretAngularVel += Math.max(-7.0 * dt, Math.min(7.0 * dt, desiredVel - tank.turretAngularVel));
        tank.turretAngle = normalizeAngle(tank.turretAngle + tank.turretAngularVel * dt);
      } else {
        tank.turretAngularVel *= Math.exp(-8 * dt);
      }

      if (activeGunner) {
        const gErr = angleDiff(tank.desiredGunnerAngle, tank.gunnerAngle);
        tank.gunnerAngle = normalizeAngle(tank.gunnerAngle + Math.sign(gErr) * Math.min(Math.abs(gErr), TANK_GUNNER_SLEW_RATE * dt));
      } else {
        tank.gunnerAngle = normalizeAngle(tank.gunnerAngle + angleDiff(tank.turretAngle, tank.gunnerAngle) * Math.min(1, 5 * dt));
      }

      if (activeDriver) {
        if (activeDriver.seatedBenchId) clearSeatedBenchForPlayer(ctx, activeDriver, false);
        activeDriver.x = tank.x; activeDriver.y = tank.y; activeDriver.angle = tank.turretAngle;
        activeDriver.vx = Math.cos(tank.hullAngle) * tank.speed; activeDriver.vy = Math.sin(tank.hullAngle) * tank.speed;
        ctx.spatialGrid.insert(activeDriver);
      }
      if (activeGunner) {
        if (activeGunner.seatedBenchId) clearSeatedBenchForPlayer(ctx, activeGunner, false);
        const cup = getTankCupolaWorldPos(tank);
        activeGunner.x = cup.x; activeGunner.y = cup.y; activeGunner.angle = tank.gunnerAngle;
        activeGunner.vx = Math.cos(tank.hullAngle) * tank.speed; activeGunner.vy = Math.sin(tank.hullAngle) * tank.speed;
        ctx.spatialGrid.insert(activeGunner);
      }

      if (Math.abs(tank.speed) > 16 || Math.abs(tank.angularVel) > 0.22) {
        crushObstaclesAndEnemiesInTankPath(ctx, tank, activeDriver, now);
      }

      // Coax M240 auto-fire & heat
      const coolRate = tank.coaxOverheated ? 34 : (tank.coaxHeld && activeDriver ? 4 : 28);
      tank.coaxHeat = Math.max(0, tank.coaxHeat - coolRate * dt);
      if (tank.coaxOverheated && tank.coaxHeat <= 18) tank.coaxOverheated = false;
      if (activeDriver && tank.coaxHeld && !tank.coaxOverheated && now >= tank.coaxNextShotAt) {
        tank.coaxNextShotAt = now + TANK_COAX_COOLDOWN_MS;
        tank.coaxHeat = Math.min(100, tank.coaxHeat + 4.4);
        if (tank.coaxHeat >= 100) tank.coaxOverheated = true;
        const m = getTankTurretLocalWorldPos(tank, 82, 13.5);
        const ang = normalizeAngle(tank.turretAngle + (Math.random() - 0.5) * 0.036);
        this.projectiles.push({ id: this.nextProjSeq++, tankId: tank.id, shooterId: activeDriver.id, shooterTribeId: activeDriver.tribeId, kind: 'coax', x: m.x, y: m.y, vx: Math.cos(ang) * TANK_COAX_SPEED, vy: Math.sin(ang) * TANK_COAX_SPEED, distLeft: TANK_COAX_MAX_RANGE });
        emitTankProximityEvent(ctx, m.x, m.y, 1500, { type: 'TANK_FIRE_FX', tankId: tank.id, kind: 'coax', x: Math.round(m.x), y: Math.round(m.y), angle: Number(ang.toFixed(4)) });
      }

      // Top .50 Cal Gunner auto-fire & 30-round belt reload
      if (tank.gunnerReloadUntil > 0 && now >= tank.gunnerReloadUntil) {
        tank.gunnerReloadUntil = 0;
        tank.gunnerAmmo = TANK_50CAL_MAG_SIZE;
      }
      if (activeGunner && tank.gunnerFireHeld && now >= tank.gunnerReloadUntil && now >= tank.gunnerNextShotAt) {
        if (tank.gunnerAmmo <= 0) {
          this.triggerGunnerReload(ctx, tank, now);
        } else {
          tank.gunnerAmmo -= 1;
          tank.gunnerNextShotAt = now + TANK_50CAL_COOLDOWN_MS;
          const cup = getTankCupolaWorldPos(tank);
          const ang = normalizeAngle(tank.gunnerAngle + (Math.random() - 0.5) * 0.042);
          const mx = cup.x + Math.cos(ang) * 58 * TANK_SCALE;
          const my = cup.y + Math.sin(ang) * 58 * TANK_SCALE;
          this.projectiles.push({ id: this.nextProjSeq++, tankId: tank.id, shooterId: activeGunner.id, shooterTribeId: activeGunner.tribeId, kind: '50cal', x: mx, y: my, vx: Math.cos(ang) * TANK_50CAL_SPEED, vy: Math.sin(ang) * TANK_50CAL_SPEED, distLeft: TANK_50CAL_MAX_RANGE });
          emitTankProximityEvent(ctx, mx, my, 1650, { type: 'TANK_FIRE_FX', tankId: tank.id, kind: '50cal', x: Math.round(mx), y: Math.round(my), angle: Number(ang.toFixed(4)) });
          if (tank.gunnerAmmo <= 0) this.triggerGunnerReload(ctx, tank, now);
        }
      }

      const activeMotion = Boolean(activeDriver || activeGunner) || Math.abs(tank.speed) > 0.5 || Math.abs(tank.angularVel) > 0.005 || now < tank.cannonReloadUntil || tank.coaxHeat > 0 || tank.gunnerReloadUntil > 0;
      if (activeMotion) syncedTanks.push(this.serializeTank(tank, ctx.playersById, now));
    }

    if (syncedTanks.length > 0) ctx.emitRosterEvent({ type: 'TANKS_SYNC', tanks: syncedTanks });
    stepTankProjectilesCore(ctx, this.projectiles, dt, now);
  }
}
