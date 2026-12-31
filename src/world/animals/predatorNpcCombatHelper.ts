import type { AnimalKind, WorldAnimalEntity } from '../../models/types.js';
import type { SeededWorld } from '../SeededWorld.js';
import { PREDATOR_NPC_COMBAT_KINDS, type AnimalStepCallbacks } from './animalConfig.js';
import {
  haltPredatorAtStrikeRange,
  moveBiomeAnimalWithBounds
} from './predatorMovementGate.js';

const PREDATOR_NPC_DAMAGE: Partial<Record<AnimalKind, number>> = {
  wolf: 12,
  lion: 18,
  tiger: 22,
  panther: 18,
  bear: 24,
  polar_bear: 22,
  snow_leopard: 16,
  wolverine: 14,
  crocodile: 20,
  cobra: 12
};

const PREDATOR_NPC_ATTACK_CD_MS: Partial<Record<AnimalKind, number>> = {
  wolf: 950,
  lion: 1050,
  tiger: 1000,
  panther: 980,
  bear: 1200,
  polar_bear: 1200,
  snow_leopard: 1000,
  wolverine: 850,
  crocodile: 1100,
  cobra: 1050
};

const PREDATOR_NPC_DETECT_RADIUS = 290;
const PREDATOR_NPC_LEASH_RADIUS = 640;

/**
 * Bidirectional Predator-vs-NPC combat retaliation.
 * Runs cleanly whenever a retaliatory predator is not busy fighting a player:
 * 1) Keeps chasing and biting/clawing its provoked `aggroNpcId` back (from NPC arrows or melee).
 * 2) Actively defends its territory if an NPC Tribe warrior intrudes within `290px`.
 * 3) Respects crocodile water bounds and dry-land predators' shoreline constraints.
 */
export function tryStepPredatorVsNpcCombat(
  world: SeededWorld,
  a: WorldAnimalEntity,
  dt: number,
  now: number,
  callbacks?: AnimalStepCallbacks
): boolean {
  if (!callbacks?.onPredatorAttackNpc || !callbacks.getNpcById) return false;
  if (!PREDATOR_NPC_COMBAT_KINDS.has(a.kind)) return false;
  if (a.isDead || a.isHiddenByCycle || a.aggroTargetId || a.grabTargetPlayerId) return false;

  let targetNpc = typeof a.aggroNpcId === 'number' ? callbacks.getNpcById(a.aggroNpcId) : undefined;
  if (
    !targetNpc ||
    targetNpc.isDead ||
    now < targetNpc.spawnProtectedUntil ||
    Math.hypot(targetNpc.x - a.x, targetNpc.y - a.y) > PREDATOR_NPC_LEASH_RADIUS
  ) {
    a.aggroNpcId = null;
    targetNpc = undefined;
  }

  // Territorial retaliation / opportunistic predator ambush on nearby roaming/camp NPCs (staggered 4 Hz)
  if (!targetNpc && callbacks.queryNearbyNpcs && ((Math.floor(now / 250) + a.id) % 2 === 0 || now - a.lastDamagedAt < 2500)) {
    const nearNpcs = callbacks.queryNearbyNpcs(a.x, a.y, PREDATOR_NPC_DETECT_RADIUS);
    let bestD = PREDATOR_NPC_DETECT_RADIUS;
    for (let i = 0; i < nearNpcs.length; i++) {
      const cand = nearNpcs[i];
      if (cand.isDead || now < cand.spawnProtectedUntil) continue;
      const d = Math.hypot(cand.x - a.x, cand.y - a.y);
      if (d <= bestD) {
        bestD = d;
        targetNpc = cand;
      }
    }
    if (targetNpc) a.aggroNpcId = targetNpc.id;
  }

  if (!targetNpc) return false;

  // Crocodile keeps close to its lake/shoreline territory unless provoked right at water edge
  const allowWater = a.kind === 'crocodile';
  const allowSnow = a.kind === 'polar_bear' || a.kind === 'snow_leopard' || a.kind === 'wolverine';
  const dx = targetNpc.x - a.x;
  const dy = targetNpc.y - a.y;
  const dist = Math.hypot(dx, dy);

  a.howlUntil = 0;
  a.fleeUntil = 0;
  if (a.kind === 'cobra') a.hoodFlared = true;

  const strikeRange = a.radius + targetNpc.radius + 18;
  if (dist <= strikeRange) {
    haltPredatorAtStrikeRange(a, dx, dy);
    if (now >= (a.nextAttackAt || 0)) {
      const cd = PREDATOR_NPC_ATTACK_CD_MS[a.kind] ?? 1050;
      const dmg = PREDATOR_NPC_DAMAGE[a.kind] ?? 16;
      a.nextAttackAt = now + cd;
      a.attackAnimUntil = now + 340;
      const nx = dist > 0.01 ? dx / dist : Math.cos(a.angle);
      const ny = dist > 0.01 ? dy / dist : Math.sin(a.angle);
      callbacks.onPredatorAttackNpc(a, targetNpc.id, dmg, nx, ny, 210);
    }
    return true;
  }

  const chaseSpeed = Math.max(150, a.fleeSpeed || 225);
  const nx = dist > 0.01 ? dx / dist : Math.cos(a.angle);
  const ny = dist > 0.01 ? dy / dist : Math.sin(a.angle);
  a.angle = Math.atan2(ny, nx);
  const stagger = now - a.lastDamagedAt < 110 ? 0.58 : 1;
  moveBiomeAnimalWithBounds(world, a, nx * chaseSpeed * stagger, ny * chaseSpeed * stagger, dt, allowWater, allowSnow);
  return true;
}
