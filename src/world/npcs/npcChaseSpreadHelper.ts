import type { WorldAnimalEntity } from '../../models/types.js';
import {
  ANIMAL_SPECIES,
  PREDATOR_NPC_COMBAT_KINDS,
  applyAnimalHitByNpcReaction
} from '../animals/animalConfig.js';
import type { WorldRoomContext } from '../handlers/roomContext.js';
import type { WorldNpcEntity } from './npcTribeTypes.js';

export interface SpreadMoveVec {
  mx: number;
  my: number;
}

const spreadScratch: SpreadMoveVec = { mx: 0, my: 0 };

/**
 * Computes a spread-out flanking chase vector so multiple NPCs chasing a player or predator
 * fan out into distinct attack/cutoff sectors instead of collapsing into a single conga line!
 */
export function computeFlankChaseVector(
  npc: WorldNpcEntity,
  targetX: number,
  targetY: number,
  desiredRange: number,
  targetVx = 0,
  targetVy = 0,
  out: SpreadMoveVec = spreadScratch
): SpreadMoveVec {
  const dx = targetX - npc.x;
  const dy = targetY - npc.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 1) {
    out.mx = 0;
    out.my = 0;
    return out;
  }

  // Determine deterministic slot sector for this warrior within its squad/camp/raid
  const slotCount = Math.max(2, npc.flankSlotCount ?? 6);
  const slotIdx = ((npc.flankSlotIndex ?? (npc.id % slotCount)) % slotCount + slotCount) % slotCount;
  const centeredSlot = slotIdx - (slotCount - 1) * 0.5;

  // Base approach angle from target back toward the squad's general side (or target heading if fleeing)
  const targetSpeed = Math.hypot(targetVx, targetVy);
  const targetRunAngle = targetSpeed > 25 ? Math.atan2(targetVy, targetVx) : Math.atan2(dy, dx);

  // Assign distinct radial encirclement sector around target:
  // - Leader (slot 0) presses center-front/rear slightly offset
  // - Spearmen fan wide (+-48 deg to +-108 deg) and lead ahead of a sprinting player to cut off escapes!
  // - Archers spread out on wide flanking arcs (+-40 deg to +-135 deg) at kiting range
  let sectorAngle: number;
  let ringRadius: number;
  let leadSec = 0;

  if (npc.role === 'bow') {
    const side = slotIdx % 2 === 0 ? 1 : -1;
    const tier = Math.floor(slotIdx / 2);
    sectorAngle = targetRunAngle + Math.PI + side * (0.72 + tier * 0.42);
    ringRadius = Math.max(245, desiredRange);
  } else if (npc.isLeader) {
    sectorAngle = targetRunAngle + Math.PI + (slotIdx % 2 === 0 ? 0.16 : -0.16);
    ringRadius = Math.max(54, desiredRange - 8);
    leadSec = 0.22;
  } else if (npc.role === 'spear') {
    const side = slotIdx % 2 === 0 ? 1 : -1;
    const spreadRad = 0.85 + Math.min(2, Math.floor(slotIdx / 2)) * 0.48;
    // Curve ahead of fleeing targets so spearmen pinch from left/right instead of trailing in one line
    sectorAngle = targetSpeed > 35 ? targetRunAngle + side * (1.28 - Math.min(0.45, spreadRad * 0.2)) : targetRunAngle + Math.PI + side * spreadRad;
    ringRadius = Math.max(76, desiredRange - 6);
    leadSec = targetSpeed > 35 ? 0.55 : 0.15;
  } else {
    const spreadRad = centeredSlot * ((Math.PI * 1.45) / slotCount);
    sectorAngle = targetRunAngle + Math.PI + spreadRad;
    ringRadius = Math.max(58, desiredRange - 6);
    leadSec = targetSpeed > 35 ? 0.32 : 0.1;
  }

  // Lead target slightly when chasing a fleeing runner (capped at 130px so NPCs never overshoot wildly)
  const leadDx = Math.max(-130, Math.min(130, targetVx * leadSec));
  const leadDy = Math.max(-130, Math.min(130, targetVy * leadSec));
  const aimX = targetX + leadDx + Math.cos(sectorAngle) * ringRadius;
  const aimY = targetY + leadDy + Math.sin(sectorAngle) * ringRadius;

  // Bow kiting back-off if target gets dangerously close
  if (npc.role === 'bow' && dist < 210) {
    const awayX = -dx / dist;
    const awayY = -dy / dist;
    const strafeSide = slotIdx % 2 === 0 ? 1 : -1;
    const sx = -awayY * strafeSide;
    const sy = awayX * strafeSide;
    const bx = awayX * 0.78 + sx * 0.62;
    const by = awayY * 0.78 + sy * 0.62;
    const bl = Math.hypot(bx, by) || 1;
    out.mx = bx / bl;
    out.my = by / bl;
    return out;
  }

  const toAimX = aimX - npc.x;
  const toAimY = aimY - npc.y;
  const toAimDist = Math.hypot(toAimX, toAimY);

  // Stop jittering once positioned on our sector within strike/bow band
  if (npc.role === 'bow' && dist >= 220 && dist <= 385 && toAimDist < 55) {
    out.mx = 0;
    out.my = 0;
    return out;
  }
  if (npc.role !== 'bow' && dist <= desiredRange - 4 && toAimDist < 24) {
    out.mx = 0;
    out.my = 0;
    return out;
  }

  // When already close to melee strike range, blend smoothly toward the sector point so they circle around!
  if (toAimDist > 4) {
    out.mx = toAimX / toAimDist;
    out.my = toAimY / toAimDist;
  } else {
    out.mx = dx / dist;
    out.my = dy / dist;
  }
  return out;
}

/**
 * Real-time boids separation force between allied NPCs (camp guards, raiders, warbands).
 * Guarantees chasing warriors NEVER stack on top of each other or walk in a single line.
 */
export function applyAllySeparationForce(
  npc: WorldNpcEntity,
  allNpcs: ReadonlyMap<number, WorldNpcEntity>,
  moveX: number,
  moveY: number,
  out: SpreadMoveVec = spreadScratch,
  minSep = 62
): SpreadMoveVec {
  const minSepSq = minSep * minSep;
  let sepX = 0;
  let sepY = 0;
  let neighbors = 0;

  for (const other of allNpcs.values()) {
    if (other.id === npc.id || other.isDead) continue;
    if (other.clanId !== npc.clanId) continue;
    const dx = npc.x - other.x;
    const dy = npc.y - other.y;
    const dSq = dx * dx + dy * dy;
    if (dSq >= minSepSq) continue;
    const d = Math.sqrt(dSq);
    const weight = (minSep - d) / minSep;
    if (d < 0.5) {
      // Deterministic tie-breaker angle if two NPCs start on exact same coordinates
      const tieAng = ((npc.id * 1.6180339) % 1) * Math.PI * 2;
      sepX += Math.cos(tieAng) * 1.4;
      sepY += Math.sin(tieAng) * 1.4;
    } else {
      sepX += (dx / d) * weight * 1.45;
      sepY += (dy / d) * weight * 1.45;
    }
    neighbors++;
    if (neighbors >= 6) break;
  }

  if (neighbors === 0) {
    out.mx = moveX;
    out.my = moveY;
    return out;
  }

  const combX = moveX + sepX;
  const combY = moveY + sepY;
  const len = Math.hypot(combX, combY);
  if (len > 1) {
    out.mx = combX / len;
    out.my = combY / len;
  } else {
    out.mx = combX;
    out.my = combY;
  }
  return out;
}

/**
 * Finds the nearest live, visible hostile predator within `radius` for an NPC warrior or squad.
 */
export function findNearestHostilePredatorForNpc(
  ctx: WorldRoomContext,
  x: number,
  y: number,
  radius: number
): WorldAnimalEntity | null {
  const nearby = ctx.animalService.queryNearby(x, y, radius);
  let best: WorldAnimalEntity | null = null;
  let bestDSq = radius * radius;
  for (let i = 0; i < nearby.length; i++) {
    const a = nearby[i];
    if (a.isDead || a.isHiddenByCycle || a.isAirborne) continue;
    if (!PREDATOR_NPC_COMBAT_KINDS.has(a.kind)) continue;
    const dx = a.x - x;
    const dy = a.y - y;
    const dSq = dx * dx + dy * dy;
    if (dSq < bestDSq) {
      bestDSq = dSq;
      best = a;
    }
  }
  return best;
}

/**
 * Shared damage helper when an NPC Tribe warrior strikes a wildlife animal (melee or arrow).
 * Provokes retaliatory predators (`aggroNpcId`) to immediately fight back against the NPC!
 */
export function damageAnimalByNpcCore(
  ctx: WorldRoomContext,
  animal: WorldAnimalEntity,
  attackerNpcId: number,
  damage: number,
  dirX: number,
  dirY: number,
  knockback: number,
  weaponId: string,
  now: number
): { hit: boolean; killed: boolean } {
  if (animal.isDead || animal.isHiddenByCycle) return { hit: false, killed: false };
  animal.hp = Math.max(0, animal.hp - damage);
  animal.lastDamagedAt = now;
  const spec = ANIMAL_SPECIES[animal.kind];
  const kbResist = Math.max(0, Math.min(0.95, spec?.knockbackResist ?? 0));
  animal.kbVx = dirX * knockback * (1 - kbResist);
  animal.kbVy = dirY * knockback * (1 - kbResist);

  const killed = animal.hp <= 0;
  if (killed) {
    animal.isDead = true;
    animal.respawnAt = now + 45_000;
    animal.fleeUntil = 0;
    animal.isMoving = false;
    animal.isAirborne = false;
    animal.aggroTargetId = null;
    animal.aggroNpcId = null;
    animal.grabTargetPlayerId = null;
    animal.grabTargetAnimalId = null;
    animal.kbVx = 0;
    animal.kbVy = 0;
    if (spec && spec.meatMax > 0 && spec.meatItem) {
      const mc = spec.meatMin + Math.floor(Math.random() * (spec.meatMax - spec.meatMin + 1));
      ctx.spawnGroundDrop(spec.meatItem, mc, animal.x, animal.y);
    }
    if (animal.kind === 'sheep') ctx.spawnGroundDrop('wool', 1, animal.x, animal.y);
    if (spec && spec.leatherChance > 0 && Math.random() < spec.leatherChance) {
      ctx.spawnGroundDrop('leather', 1 + (Math.random() < 0.5 ? 1 : 0), animal.x, animal.y);
    }
    if (animal.kind === 'chicken' || animal.kind === 'duck' || animal.kind === 'sparrow' || animal.kind === 'crow') {
      ctx.spawnGroundDrop('feather', 2 + Math.floor(Math.random() * 2), animal.x, animal.y);
    }
  } else {
    applyAnimalHitByNpcReaction(animal, attackerNpcId, dirX, dirY, now, 4500);
    ctx.animalService.markAnimalActive(animal);
  }

  ctx.broadcastProximityEvent(animal.x, animal.y, {
    type: 'ANIMAL_HIT',
    id: animal.id,
    kind: animal.kind,
    attackerShortId: 0,
    damage,
    hp: animal.hp,
    maxHp: animal.maxHp,
    x: Math.round(animal.x),
    y: Math.round(animal.y),
    dirX: Number(dirX.toFixed(3)),
    dirY: Number(dirY.toFixed(3)),
    weaponId,
    killed
  });
  return { hit: true, killed };
}
