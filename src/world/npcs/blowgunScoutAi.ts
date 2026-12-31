import { CONFIG } from '../../config/index.js';
import type { ActiveWorldPlayer, WorldBushNode } from '../../models/types.js';
import { isPointInsideEnclosedStructure } from '../handlers/building/BoxHutInteriorHelper.js';
import { findOccludingWallOrClosedGate } from '../handlers/building/StructureWallOcclusionHelper.js';
import type { WorldRoomContext } from '../handlers/roomContext.js';
import {
  ARCHIPELAGO_ISLANDS,
  classifyArchipelagoPoint,
  isStrictLandGrassPoint
} from '../terrain/islandArchipelago.js';
import { isInsidePlayerSafeSpawn } from './npcCombatAi.js';
import { NPC_WEAPON_CODE, type WorldNpcEntity } from './npcTribeTypes.js';

export const BLOWGUN_CONTINENT_SPAWN_CHANCE = 0.4;
export const BLOWGUN_DART_DAMAGE = 10;
export const BLOWGUN_POISON_DURATION_MS = 8_000;
export const BLOWGUN_POISON_TICK_DAMAGE = 4;
export const BLOWGUN_POISON_TICK_INTERVAL_MS = 1_500;
export const BLOWGUN_AIM_MS = 850;
export const BLOWGUN_RELOAD_MS = 2_400;
export const BLOWGUN_SPOT_DIST = 360;
export const BLOWGUN_CLOSE_SPOOK_DIST = 195;
export const BLOWGUN_RUSH_EVADE_DIST = 135;
export const BLOWGUN_FIRE_RANGE = 460;

function turnAngleSmooth(cur: number, target: number, maxStep: number): number {
  let diff = target - cur;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  if (Math.abs(diff) <= maxStep) return target;
  return cur + Math.sign(diff) * maxStep;
}

export function isBlowgunScoutSpottedByPlayer(
  scout: Pick<WorldNpcEntity, 'x' | 'y'>,
  player: Pick<ActiveWorldPlayer, 'x' | 'y' | 'angle'>
): boolean {
  const dx = scout.x - player.x;
  const dy = scout.y - player.y;
  const dist = Math.hypot(dx, dy);
  if (dist <= BLOWGUN_CLOSE_SPOOK_DIST) return true;
  if (dist > BLOWGUN_SPOT_DIST) return false;
  const dot = (dx / dist) * Math.cos(player.angle) + (dy / dist) * Math.sin(player.angle);
  return dot >= 0.72; // Player looking within ~44 degrees toward the Scout
}

function isPointBlockedByPlayerTotem(ctx: WorldRoomContext, x: number, y: number, pad = 220): boolean {
  for (const t of ctx.placedTotems.values()) {
    if (t.isNpcTribe) continue;
    const half = (t.sizeTiles * CONFIG.BUILD_GRID_SIZE) * 0.5 + pad;
    const ax = typeof t.claimX === 'number' ? t.claimX : t.x;
    const ay = typeof t.claimY === 'number' ? t.claimY : t.y;
    if (Math.abs(x - ax) <= half && Math.abs(y - ay) <= half) return true;
  }
  return false;
}

function findValidBlowgunSpawnSpot(ctx: WorldRoomContext, islandIndex: number): { x: number; y: number } | null {
  const isl = ARCHIPELAGO_ISLANDS[islandIndex];
  if (!isl) return null;
  const bb = isl.bbox;
  const bbW = bb.maxX - bb.minX;
  const bbH = bb.maxY - bb.minY;

  for (let attempt = 0; attempt < 64; attempt++) {
    const x = Math.round(bb.minX + Math.random() * bbW);
    const y = Math.round(bb.minY + Math.random() * bbH);
    const arch = classifyArchipelagoPoint(x, y, ctx.world.size);
    if (arch.island?.id !== isl.id) continue;
    if (!isStrictLandGrassPoint(x, y, ctx.world.size, 0.04)) continue;
    if (isInsidePlayerSafeSpawn(x, y, 360)) continue;
    if (ctx.world.overlapsWaterOrMud(x, y, 120)) continue;
    if (ctx.world.overlapsAnySolid(x, y, 36)) continue;
    if (isPointInsideEnclosedStructure(ctx.placedStructures, x, y, 40)) continue;
    if (isPointBlockedByPlayerTotem(ctx, x, y, 320)) continue;
    return { x, y };
  }
  return null;
}

export function createBlowgunScoutEntity(
  id: number,
  x: number,
  y: number,
  islandIndex: number,
  now: number
): WorldNpcEntity {
  const ang = Math.random() * Math.PI * 2;
  return {
    id,
    campId: null,
    raidId: null,
    islandIndex,
    clanId: 'iron',
    clanCode: 3,
    clanTag: 'DART',
    role: 'blowgun',
    roleCode: NPC_WEAPON_CODE.blowgun,
    x,
    y,
    vx: 0,
    vy: 0,
    kbVx: 0,
    kbVy: 0,
    angle: ang,
    radius: 21,
    homeX: x,
    homeY: y,
    patrolAngle: ang,
    patrolRadius: 680,
    patrolSpeed: 0.25,
    roamTargetX: x,
    roamTargetY: y,
    roamWaitUntil: now + 900 + Math.floor(Math.random() * 1400),
    roamGlanceUntil: now + 700,
    roamLookAngle: ang,
    roamStuckSec: 0,
    hp: 90,
    maxHp: 90,
    isDead: false,
    isMoving: false,
    isRaider: false,
    wearsTribalMask: false,
    spawnProtectedUntil: 0,
    aggroPlayerId: null,
    targetTotemId: null,
    bowChargeStartedAt: 0,
    bowReloadUntil: 0,
    swingUntil: 0,
    lastAttackAt: 0,
    lastDamagedAt: 0,
    blowgunState: 'roam',
    coverBushId: null,
    coverBushX: 0,
    coverBushY: 0,
    avoidBushId: null,
    evadeUntil: 0
  };
}

/**
 * Rolls roaming Blowgun Scout bands across every Oak continent using a strict 40% spawn rate
 * per continent (1-2 roaming scouts per rolled continent, outside Spawn Plaza & Tribe Totem claims).
 */
export function rollRoamingBlowgunScoutsForContinents(
  ctx: WorldRoomContext,
  npcsById: Map<number, WorldNpcEntity>,
  allocNpcId: () => number,
  now: number = Date.now(),
  chanceOverride?: number
): WorldNpcEntity[] {
  const chance = typeof chanceOverride === 'number' ? chanceOverride : BLOWGUN_CONTINENT_SPAWN_CHANCE;
  const spawned: WorldNpcEntity[] = [];
  if (chance <= 0) return spawned;

  const countScoutsOnContinent = (islIdx: number): number => {
    let c = 0;
    for (const n of npcsById.values()) {
      if (!n.isDead && n.role === 'blowgun' && n.islandIndex === islIdx) c++;
    }
    return c;
  };

  for (let i = 0; i < ARCHIPELAGO_ISLANDS.length; i++) {
    const isl = ARCHIPELAGO_ISLANDS[i];
    if (!isl.isContinent || isl.biome !== 'oak') continue;
    if (countScoutsOnContinent(i) > 0) continue;
    if (Math.random() >= chance) continue;

    const spot = findValidBlowgunSpawnSpot(ctx, i);
    if (!spot) continue;
    const bandCount = Math.random() < 0.45 ? 2 : 1;
    for (let k = 0; k < bandCount; k++) {
      const ox = k === 0 ? 0 : (Math.random() - 0.5) * 140;
      const oy = k === 0 ? 0 : (Math.random() - 0.5) * 140;
      const res = ctx.world.resolvePlayerPosition(spot.x + ox, spot.y + oy, 21);
      const id = allocNpcId();
      const scout = createBlowgunScoutEntity(id, res.x, res.y, i, now);
      npcsById.set(id, scout);
      spawned.push(scout);
    }
  }
  return spawned;
}

function findBestCoverBushForScout(
  ctx: WorldRoomContext,
  scout: WorldNpcEntity,
  threatX: number,
  threatY: number,
  avoidBushId: number | null
): WorldBushNode | null {
  const nearby = ctx.world.queryNearbyBushes(scout.x, scout.y);
  let best: WorldBushNode | null = null;
  let bestScore = -1e9;

  for (let i = 0; i < nearby.length; i++) {
    const b = nearby[i];
    if (b.destroyedAt !== null || b.kind === 12) continue;
    if (avoidBushId !== null && b.id === avoidBushId) continue;
    if (isInsidePlayerSafeSpawn(b.x, b.y, 180)) continue;
    if (isPointInsideEnclosedStructure(ctx.placedStructures, b.x, b.y, 20)) continue;
    const distSelf = Math.hypot(b.x - scout.x, b.y - scout.y);
    if (distSelf > 480) continue;
    const distThreat = Math.hypot(b.x - threatX, b.y - threatY);
    if (distThreat < 155 || distThreat > 445) continue;
    if (ctx.world.overlapsAnySolid(b.x, b.y, 18)) continue;
    // Prefer rainforest bushes (kind 13) and bushes that keep safe ambush range (~240-360px) while being fast to reach
    const bushBonus = b.kind === 13 ? 35 : 0;
    const score = Math.min(340, distThreat) - distSelf * 0.78 + bushBonus;
    if (score > bestScore) {
      bestScore = score;
      best = b;
    }
  }
  return best;
}

function pickSlowJungleRoamTarget(ctx: WorldRoomContext, scout: WorldNpcEntity): { x: number; y: number } {
  for (let tries = 0; tries < 10; tries++) {
    const ang = Math.random() * Math.PI * 2;
    const step = 110 + Math.random() * 250;
    const farFromHome = Math.hypot(scout.x - scout.homeX, scout.y - scout.homeY) > scout.patrolRadius;
    const dir = farFromHome
      ? Math.atan2(scout.homeY - scout.y, scout.homeX - scout.x) + (Math.random() - 0.5) * 0.9
      : ang;
    const cx = scout.x + Math.cos(dir) * step;
    const cy = scout.y + Math.sin(dir) * step;
    if (!isStrictLandGrassPoint(cx, cy, ctx.world.size, 0.03)) continue;
    if (isInsidePlayerSafeSpawn(cx, cy, 220)) continue;
    if (ctx.world.overlapsWaterOrMud(cx, cy, 48)) continue;
    if (ctx.world.overlapsAnySolid(cx, cy, 28)) continue;
    if (isPointInsideEnclosedStructure(ctx.placedStructures, cx, cy, 28)) continue;
    if (isPointBlockedByPlayerTotem(ctx, cx, cy, 140)) continue;
    return { x: cx, y: cy };
  }
  return { x: scout.homeX, y: scout.homeY };
}

function hasClearDartLineOfSight(
  ctx: WorldRoomContext,
  sx: number,
  sy: number,
  tx: number,
  ty: number
): boolean {
  const occ = findOccludingWallOrClosedGate(sx, sy, tx, ty, ctx.placedWalls.values(), ctx.placedStructures.values());
  if (occ) return false;
  return true;
}

export function stepBlowgunScoutAi(
  ctx: WorldRoomContext,
  scout: WorldNpcEntity,
  dt: number,
  now: number,
  kbDecay: number
): void {
  scout.kbVx *= kbDecay;
  scout.kbVy *= kbDecay;
  if (Math.hypot(scout.kbVx, scout.kbVy) < 4) {
    scout.kbVx = 0;
    scout.kbVy = 0;
  }

  // Locate nearest eligible surface player
  let threat: ActiveWorldPlayer | null = null;
  let threatDist = 520;
  for (const p of ctx.playersById.values()) {
    if (p.isDead || p.isAirborneInViper || p.skyWalk || (p.worldLayer && p.worldLayer !== 'surface')) continue;
    if (now < p.spawnProtectedUntil || isInsidePlayerSafeSpawn(p.x, p.y, 150)) continue;
    const d = Math.hypot(p.x - scout.x, p.y - scout.y);
    if (d < threatDist) {
      threatDist = d;
      threat = p;
    }
  }

  let state = scout.blowgunState || 'roam';
  let moveX = 0;
  let moveY = 0;
  let speed = 58;
  const recentlyHit = scout.lastDamagedAt > 0 && now - scout.lastDamagedAt < 700;

  if (state === 'roam') {
    scout.bowChargeStartedAt = 0;
    if (threat && (recentlyHit || isBlowgunScoutSpottedByPlayer(scout, threat))) {
      const cover = findBestCoverBushForScout(ctx, scout, threat.x, threat.y, null);
      scout.aggroPlayerId = threat.id;
      if (cover) {
        scout.coverBushId = cover.id;
        scout.coverBushX = cover.x;
        scout.coverBushY = cover.y;
        state = 'hide_run';
      } else {
        scout.evadeUntil = now + 2600;
        state = 'evade';
      }
    } else {
      scout.aggroPlayerId = null;
      const waitUntil = scout.roamWaitUntil ?? 0;
      if (now < waitUntil) {
        if (now >= (scout.roamGlanceUntil ?? 0)) {
          scout.roamGlanceUntil = now + 1200 + Math.floor(Math.random() * 1700);
          scout.roamLookAngle = scout.angle + (Math.random() - 0.5) * 2.1;
        }
        scout.angle = turnAngleSmooth(scout.angle, scout.roamLookAngle ?? scout.angle, dt * 3.0);
      } else {
        const tx = scout.roamTargetX ?? scout.homeX;
        const ty = scout.roamTargetY ?? scout.homeY;
        const dx = tx - scout.x;
        const dy = ty - scout.y;
        const d = Math.hypot(dx, dy);
        if (d <= 22 || (scout.roamStuckSec ?? 0) >= 0.9) {
          scout.roamWaitUntil = now + 1800 + Math.floor(Math.random() * 2800);
          scout.roamGlanceUntil = now + 700;
          scout.roamLookAngle = scout.angle + (Math.random() - 0.5) * 1.6;
          scout.roamStuckSec = 0;
          const nextPt = pickSlowJungleRoamTarget(ctx, scout);
          scout.roamTargetX = nextPt.x;
          scout.roamTargetY = nextPt.y;
        } else {
          moveX = dx / d;
          moveY = dy / d;
          speed = 58;
          scout.angle = turnAngleSmooth(scout.angle, Math.atan2(dy, dx), dt * 5.2);
        }
      }
    }
  } else if (state === 'hide_run') {
    scout.bowChargeStartedAt = 0;
    const bx = scout.coverBushX ?? scout.x;
    const by = scout.coverBushY ?? scout.y;
    const coverAlive = typeof scout.coverBushId === 'number'
      ? ctx.world.getBushById(scout.coverBushId)?.destroyedAt === null
      : false;
    if (!coverAlive) {
      scout.coverBushId = null;
      scout.evadeUntil = now + 2200;
      state = threat ? 'evade' : 'roam';
    } else {
      const dx = bx - scout.x;
      const dy = by - scout.y;
      const d = Math.hypot(dx, dy);
      if (d <= 14) {
        scout.x = bx;
        scout.y = by;
        state = 'bush_ambush';
        scout.bowChargeStartedAt = 0;
      } else {
        moveX = dx / d;
        moveY = dy / d;
        speed = 196;
        scout.angle = turnAngleSmooth(scout.angle, Math.atan2(dy, dx), dt * 9.5);
      }
    }
  } else if (state === 'bush_ambush') {
    const coverAlive = typeof scout.coverBushId === 'number'
      ? ctx.world.getBushById(scout.coverBushId)?.destroyedAt === null
      : false;
    if (!threat || threatDist > 500 || !coverAlive) {
      scout.bowChargeStartedAt = 0;
      scout.coverBushId = null;
      scout.aggroPlayerId = null;
      state = 'roam';
    } else if (threatDist < BLOWGUN_RUSH_EVADE_DIST || recentlyHit) {
      // Player rushed the hiding bush or hit the Scout -> relocate to a distant bush or bolt!
      scout.bowChargeStartedAt = 0;
      const prevId = scout.coverBushId ?? null;
      const nextBush = findBestCoverBushForScout(ctx, scout, threat.x, threat.y, prevId);
      scout.avoidBushId = prevId;
      if (nextBush) {
        scout.coverBushId = nextBush.id;
        scout.coverBushX = nextBush.x;
        scout.coverBushY = nextBush.y;
        state = 'hide_run';
      } else {
        scout.coverBushId = null;
        scout.evadeUntil = now + 2400;
        state = 'evade';
      }
    } else {
      // Stay completely stationary under the overhanging canopy and sneakily aim & blow curare darts!
      scout.aggroPlayerId = threat.id;
      const aimAngle = Math.atan2(threat.y - scout.y, threat.x - scout.x);
      scout.angle = turnAngleSmooth(scout.angle, aimAngle, dt * 8.5);
      if (
        threatDist <= BLOWGUN_FIRE_RANGE &&
        now >= scout.bowReloadUntil &&
        hasClearDartLineOfSight(ctx, scout.x, scout.y, threat.x, threat.y)
      ) {
        if (scout.bowChargeStartedAt <= 0) scout.bowChargeStartedAt = now;
        if (now - scout.bowChargeStartedAt >= BLOWGUN_AIM_MS) {
          scout.bowChargeStartedAt = 0;
          scout.bowReloadUntil = now + BLOWGUN_RELOAD_MS;
          const spread = (Math.random() - 0.5) * 0.045;
          const fireAng = aimAngle + spread;
          ctx.projectileService.spawnArrow(
            ctx,
            {
              ownerId: `npc_${scout.id}`,
              ownerShortId: 0,
              ownerTribeId: 'npc_blowgun_roam',
              ownerName: 'Jungle Blowgun Scout',
              isNpc: true,
              npcClanId: scout.clanId,
              x: scout.x + Math.cos(fireAng) * 34,
              y: scout.y + Math.sin(fireAng) * 34,
              originX: scout.x,
              originY: scout.y,
              angle: fireAng,
              charge: 0.9,
              isPoisonDart: true,
              poisonDurationMs: BLOWGUN_POISON_DURATION_MS,
              poisonTickDamage: BLOWGUN_POISON_TICK_DAMAGE,
              poisonTickIntervalMs: BLOWGUN_POISON_TICK_INTERVAL_MS
            },
            now
          );
        }
      } else {
        scout.bowChargeStartedAt = 0;
      }
    }
  } else if (state === 'evade') {
    scout.bowChargeStartedAt = 0;
    if (!threat || threatDist > 340 || now >= (scout.evadeUntil || 0)) {
      const cover = threat ? findBestCoverBushForScout(ctx, scout, threat.x, threat.y, scout.avoidBushId ?? null) : null;
      if (cover && threat && threatDist < 420) {
        scout.coverBushId = cover.id;
        scout.coverBushX = cover.x;
        scout.coverBushY = cover.y;
        state = 'hide_run';
      } else {
        state = 'roam';
      }
    } else {
      const away = Math.atan2(scout.y - threat.y, scout.x - threat.x);
      moveX = Math.cos(away);
      moveY = Math.sin(away);
      speed = 202;
      scout.angle = turnAngleSmooth(scout.angle, away, dt * 10);
    }
  }

  scout.blowgunState = state;
  const totalVx = moveX * speed + scout.kbVx;
  const totalVy = moveY * speed + scout.kbVy;
  scout.isMoving = Math.hypot(moveX, moveY) > 0.08;
  if (totalVx !== 0 || totalVy !== 0) {
    const prevX = scout.x;
    const prevY = scout.y;
    const nextX = scout.x + totalVx * dt;
    const nextY = scout.y + totalVy * dt;
    if (!isInsidePlayerSafeSpawn(nextX, nextY, 160) && isStrictLandGrassPoint(nextX, nextY, ctx.world.size, 0.02)) {
      const res = ctx.world.resolvePlayerPosition(nextX, nextY, scout.radius);
      scout.x = res.x;
      scout.y = res.y;
    }
    if (state === 'roam' && scout.isMoving) {
      if (Math.hypot(scout.x - prevX, scout.y - prevY) < speed * dt * 0.25) {
        scout.roamStuckSec = (scout.roamStuckSec ?? 0) + dt;
      } else {
        scout.roamStuckSec = 0;
      }
    }
  }
}
