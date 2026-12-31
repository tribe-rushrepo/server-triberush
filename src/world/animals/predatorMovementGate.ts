import type { ActiveWorldPlayer, WorldAnimalEntity } from '../../models/types.js';
import type { SeededWorld } from '../SeededWorld.js';
import { classifyArchipelagoPoint, isStrictLandGrassPoint } from '../terrain/islandArchipelago.js';
import { RETALIATORY_ANIMAL_KINDS } from './animalConfig.js';

export const PREDATOR_PROVOKE_RETALIATION_MS = 12_000;
export const PREDATOR_PROVOKE_CHASE_RADIUS = 760;

const biomeMovePosScratch = { x: 0, y: 0 };

export function moveBiomeAnimalWithBounds(
  world: SeededWorld,
  a: WorldAnimalEntity,
  vx: number,
  vy: number,
  dt: number,
  allowSand: boolean,
  allowFrozenOrLake: boolean
): boolean {
  const cx = a.x + (vx + a.kbVx) * dt;
  const cy = a.y + (vy + a.kbVy) * dt;
  const res = world.resolvePositionInto(cx, cy, a.radius, biomeMovePosScratch);
  if (!allowFrozenOrLake && !allowSand) {
    if (!isStrictLandGrassPoint(res.x, res.y, world.size, 0.015)) return false;
  } else {
    const info = classifyArchipelagoPoint(res.x, res.y, world.size);
    if (info.isSeawater && !allowFrozenOrLake) return false;
    if (!allowSand && info.isSandy) return false;
    if (!allowFrozenOrLake && !info.isSnowy && !isStrictLandGrassPoint(res.x, res.y, world.size, 0.015)) {
      return false;
    }
  }
  a.x = res.x;
  a.y = res.y;
  const speed = Math.hypot(vx, vy);
  a.isMoving = speed > 4;
  if (speed > 4) a.angle = Math.atan2(vy, vx);
  return true;
}

export function findNearestBiomePlayer(
  players: ReadonlyArray<ActiveWorldPlayer>,
  x: number,
  y: number,
  maxDist: number
): { player: ActiveWorldPlayer; dist: number } | null {
  let best: ActiveWorldPlayer | null = null;
  let bestDist = maxDist;
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (
      p.isDead ||
      p.aboardBoatId ||
      p.aboardTankId ||
      p.aboardViperId ||
      p.isAirborneInViper ||
      p.skyWalk ||
      (p.worldLayer && p.worldLayer !== 'surface')
    ) {
      continue;
    }
    const d = Math.hypot(p.x - x, p.y - y);
    if (d < bestDist) {
      bestDist = d;
      best = p;
    }
  }
  return best ? { player: best, dist: bestDist } : null;
}

export function stepBiomeGenericRoam(
  world: SeededWorld,
  a: WorldAnimalEntity,
  dt: number,
  now: number,
  allowSand: boolean,
  allowLake: boolean
): boolean {
  if (now < a.fleeUntil) {
    if (RETALIATORY_ANIMAL_KINDS.has(a.kind)) {
      a.fleeUntil = 0;
    } else {
      if (now - a.lastDamagedAt < 180) return false;
      const moved = moveBiomeAnimalWithBounds(world, a, a.fleeDirX * a.fleeSpeed, a.fleeDirY * a.fleeSpeed, dt, allowSand, allowLake);
      if (!moved) {
        const nextA = Math.atan2(a.fleeDirY, a.fleeDirX) + (a.id % 2 === 0 ? 1.1 : -1.1);
        a.fleeDirX = Math.cos(nextA);
        a.fleeDirY = Math.sin(nextA);
      }
      return moved;
    }
  }
  const dx = a.wanderTargetX - a.x;
  const dy = a.wanderTargetY - a.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 18 || now > a.wanderWaitUntil + 6000) {
    a.isMoving = false;
    if (now >= a.wanderWaitUntil) {
      const ang = Math.random() * Math.PI * 2;
      const step = 90 + Math.random() * Math.min(280, a.homeRadius * 0.45);
      const back = Math.hypot(a.x - a.homeX, a.y - a.homeY) > a.homeRadius * 0.85;
      const dir = back ? Math.atan2(a.homeY - a.y, a.homeX - a.x) + (Math.random() - 0.5) * 0.7 : ang;
      a.wanderTargetX = a.x + Math.cos(dir) * step;
      a.wanderTargetY = a.y + Math.sin(dir) * step;
      a.wanderWaitUntil = now + 1400 + Math.floor(Math.random() * 2400);
    }
    return false;
  }
  const moved = moveBiomeAnimalWithBounds(world, a, (dx / dist) * a.roamSpeed, (dy / dist) * a.roamSpeed, dt, allowSand, allowLake);
  if (!moved) {
    a.wanderTargetX = a.homeX;
    a.wanderTargetY = a.homeY;
    a.wanderWaitUntil = now + 900;
  }
  return moved;
}

export function isValidPredatorTarget(player: ActiveWorldPlayer, now: number): boolean {
  return (
    !player.isDead &&
    !player.aboardBoatId &&
    !player.aboardTankId &&
    !player.aboardViperId &&
    !player.isAirborneInViper &&
    !player.skyWalk &&
    (!player.worldLayer || player.worldLayer === 'surface') &&
    now >= player.spawnProtectedUntil
  );
}

export function isPredatorRecentlyProvoked(animal: WorldAnimalEntity, now: number): boolean {
  return animal.lastDamagedAt > 0 && now - animal.lastDamagedAt < PREDATOR_PROVOKE_RETALIATION_MS;
}

export function findPredatorTargetPlayer(params: {
  animal: WorldAnimalEntity;
  players: ReadonlyArray<ActiveWorldPlayer>;
  playersById?: ReadonlyMap<string, ActiveWorldPlayer>;
  aggroRadius: number;
  deaggroRadius: number;
  now: number;
  maxDistFromHome?: number;
  provokedMaxDistFromHome?: number;
}): { player: ActiveWorldPlayer; dist: number; isProvoked: boolean } | null {
  const {
    animal,
    players,
    playersById,
    aggroRadius,
    deaggroRadius,
    now,
    maxDistFromHome,
    provokedMaxDistFromHome
  } = params;

  if (animal.aggroTargetId) {
    let current = playersById?.get(animal.aggroTargetId);
    if (!current) {
      for (let i = 0; i < players.length; i++) {
        if (players[i].id === animal.aggroTargetId) {
          current = players[i];
          break;
        }
      }
    }
    if (current && isValidPredatorTarget(current, now)) {
      const provoked = isPredatorRecentlyProvoked(animal, now);
      const maxChase = provoked ? Math.max(deaggroRadius, PREDATOR_PROVOKE_CHASE_RADIUS) : deaggroRadius;
      const homeLimit = provoked && provokedMaxDistFromHome !== undefined ? provokedMaxDistFromHome : maxDistFromHome;
      const dist = Math.hypot(current.x - animal.x, current.y - animal.y);
      const withinHome = homeLimit === undefined || Math.hypot(current.x - animal.homeX, current.y - animal.homeY) <= homeLimit;
      if (dist <= maxChase && withinHome) {
        return { player: current, dist, isProvoked: provoked };
      }
    }
  }

  let best: ActiveWorldPlayer | null = null;
  let bestDist = aggroRadius;
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (!isValidPredatorTarget(p, now)) continue;
    if (maxDistFromHome !== undefined && Math.hypot(p.x - animal.homeX, p.y - animal.homeY) > maxDistFromHome) {
      continue;
    }
    const d = Math.hypot(p.x - animal.x, p.y - animal.y);
    if (d <= bestDist) {
      bestDist = d;
      best = p;
    }
  }
  return best ? { player: best, dist: bestDist, isProvoked: false } : null;
}

export function haltPredatorAtStrikeRange(
  animal: WorldAnimalEntity,
  dx: number,
  dy: number
): void {
  animal.isMoving = false;
  if (dx * dx + dy * dy > 0.001) {
    animal.angle = Math.atan2(dy, dx);
  }
}

export function disengagePredatorToStillIdle(
  animal: WorldAnimalEntity,
  now: number
): boolean {
  animal.aggroTargetId = null;
  animal.isMoving = false;
  animal.attackAnimUntil = 0;
  animal.wanderTargetX = animal.x;
  animal.wanderTargetY = animal.y;
  animal.wanderWaitUntil = Math.max(animal.wanderWaitUntil, now + 1800);
  return false;
}
