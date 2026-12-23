import type { WorldAnimalEntity } from '../../models/types.js';
import { ANIMAL_SPECIES } from './animalConfig.js';

/**
 * Resets all permanent wildlife entities back to their fresh Day-1 state in-place
 * (< 4ms, 0 MB extra heap) instead of discarding and respawning 13,600+ entities
 * when the world seed has not changed.
 */
export function resetWildlifeEntitiesInPlace(
  animals: WorldAnimalEntity[],
  animalsById: Map<number, WorldAnimalEntity>,
  cycleSpeciesAnimals: WorldAnimalEntity[],
  now: number
): void {
  let w = 0;
  for (let i = 0; i < animals.length; i++) {
    const a = animals[i];
    if (a.despawnAt !== null) {
      animalsById.delete(a.id);
      continue;
    }
    animals[w++] = a;
    const spec = ANIMAL_SPECIES[a.kind];
    const scale = a.kind === 'turtle' ? (a.sizeVariant === 1 ? 0.72 : a.sizeVariant === 2 ? 1.28 : 1.0) : 1.0;
    a.maxHp = Math.round(spec.maxHp * scale);
    a.hp = a.maxHp;
    a.isDead = false;
    a.respawnAt = null;
    a.lastDamagedAt = 0;
    a.x = a.homeX;
    a.y = a.homeY;
    a.wanderTargetX = a.homeX;
    a.wanderTargetY = a.homeY;
    a.wanderWaitUntil = now + 1500;
    a.fleeUntil = 0;
    a.kbVx = 0;
    a.kbVy = 0;
    a.isMoving = false;
    a.aggroTargetId = null;
    a.lionSneakReady = a.kind === 'tiger' || a.kind === 'panther';
    a.lionSpotted = false;
    a.nextAttackAt = 0;
    a.attackAnimUntil = 0;
    a.targetDropId = null;
    a.targetFarmKey = null;
    a.cropPeckUntil = 0;
    a.carriedItemId = null;
    a.carriedItemCount = 0;
    a.stealCooldownUntil = 0;
    a.stealFlightEndAt = 0;
    a.domainParalyzedUntil = 0;
    a.domainDamageAmpUntil = 0;
    a.grabTargetPlayerId = null;
    a.grabTargetAnimalId = null;
    a.grabCooldownUntil = 0;
    a.grabEscapeProgress = 0;
    a.grabNextDmgAt = 0;
    a.stealthCooldownUntil = 0;
    a.nextSpeakAt = 0;
    if (a.kind === 'wolf' || a.kind === 'panther') {
      a.isHiddenByCycle = true;
    } else if (a.kind === 'lion') {
      a.isHiddenByCycle = false;
    } else if (a.kind === 'arctic_owl' || a.kind === 'arctic_tern') {
      a.isAirborne = true;
      a.birdPhaseUntil = now + 5000;
    } else if (a.kind === 'sparrow' || a.kind === 'crow' || a.kind === 'seagull' || a.kind === 'sandpiper') {
      a.isAirborne = false;
      a.birdPhaseUntil = now + 4500;
    }
    if (a.kind === 'ant_mound') a.storedFoodItems = [];
    if (a.bearInsidePlayerIds) a.bearInsidePlayerIds.clear();
  }
  animals.length = w;

  // Keep cycleSpeciesAnimals strictly synced with permanent entities
  let cw = 0;
  for (let i = 0; i < cycleSpeciesAnimals.length; i++) {
    if (animalsById.has(cycleSpeciesAnimals[i].id)) cycleSpeciesAnimals[cw++] = cycleSpeciesAnimals[i];
  }
  cycleSpeciesAnimals.length = cw;
}
