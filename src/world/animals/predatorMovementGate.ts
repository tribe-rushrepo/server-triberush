import type { ActiveWorldPlayer, WorldAnimalEntity } from '../../models/types.js';
import type { SeededWorld } from '../SeededWorld.js';
import { classifyArchipelagoPoint, isStrictLandGrassPoint } from '../terrain/islandArchipelago.js';

export const PREDATOR_MOVE_JITTER_GRACE_MS = 180;
export const PREDATOR_PROVOKE_MEMORY_MS = 6500;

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
    if (p.isDead || p.aboardBoatId) continue;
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
    if (now - a.lastDamagedAt < 180) return false;
    const moved = moveBiomeAnimalWithBounds(world, a, a.fleeDirX * a.fleeSpeed, a.fleeDirY * a.fleeSpeed, dt, allowSand, allowLake);
    if (!moved) {
      const nextA = Math.atan2(a.fleeDirY, a.fleeDirX) + (a.id % 2 === 0 ? 1.1 : -1.1);
      a.fleeDirX = Math.cos(nextA);
      a.fleeDirY = Math.sin(nextA);
    }
    return moved;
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

/**
 * Returns true when a player is intentionally moving or running.
 * Deliberately checks intentional input/surface velocity (moveX/moveY and vx/vy)
 * and ignores knockback (kbVx/kbVy) so predator hit knockback never tricks a predator
 * into thinking a stopped player is still running.
 */
export function isPlayerActivelyMoving(player: ActiveWorldPlayer, now: number): boolean {
  if (Math.hypot(player.moveX, player.moveY) > 0.05) return true;
  if (Math.hypot(player.vx, player.vy) > 12) return true;
  if (
    player.usesTimedInputs &&
    typeof player.lastActiveTimedMoveAt === 'number' &&
    player.lastActiveTimedMoveAt > 0 &&
    now - player.lastActiveTimedMoveAt < PREDATOR_MOVE_JITTER_GRACE_MS
  ) {
    return true;
  }
  return false;
}

export function isPredatorProvokedByPlayer(
  animal: WorldAnimalEntity,
  playerId: string,
  now: number
): boolean {
  return (
    animal.aggroTargetId === playerId &&
    animal.lastDamagedAt > 0 &&
    now - animal.lastDamagedAt < PREDATOR_PROVOKE_MEMORY_MS
  );
}

/**
 * Predators pursue and attack players who are moving/running, OR players who actively
 * attacked/provoked that predator recently. The moment an unprovoked player stops moving,
 * predators stop chasing and stop attacking.
 */
export function canPredatorPursuePlayer(
  animal: WorldAnimalEntity,
  player: ActiveWorldPlayer,
  now: number
): boolean {
  return isPlayerActivelyMoving(player, now) || isPredatorProvokedByPlayer(animal, player.id, now);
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

export function findNearestPursuablePlayer(
  animal: WorldAnimalEntity,
  players: ReadonlyArray<ActiveWorldPlayer>,
  maxDist: number,
  now: number
): { player: ActiveWorldPlayer; dist: number } | null {
  let best: ActiveWorldPlayer | null = null;
  let bestDist = maxDist;
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (p.isDead || p.aboardBoatId || now < p.spawnProtectedUntil) continue;
    const d = Math.hypot(p.x - animal.x, p.y - animal.y);
    if (d >= bestDist) continue;
    if (!canPredatorPursuePlayer(animal, p, now)) continue;
    bestDist = d;
    best = p;
  }
  return best ? { player: best, dist: bestDist } : null;
}
