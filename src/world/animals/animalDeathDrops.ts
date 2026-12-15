import { CONFIG } from '../../config/index.js';
import type { ActiveWorldPlayer, WorldAnimalEntity } from '../../models/types.js';
import { ANIMAL_SPECIES, type AnimalCombatCallbacks } from './animalConfig.js';
import { isBiomeWildlifeSpecies, spawnBiomeWildlifeBonusDrops } from './biomeWildlifeCatalog.js';

export function handleAnimalKillDrops(params: {
  animal: WorldAnimalEntity;
  attacker: ActiveWorldPlayer;
  callbacks: AnimalCombatCallbacks;
  now: number;
  leatherRollOverride?: number;
  featherRollOverride?: number;
  onSpawnAntSwarm?: (mound: WorldAnimalEntity, attacker: ActiveWorldPlayer, now: number) => void;
}): void {
  const { animal, attacker, callbacks, now, leatherRollOverride, featherRollOverride, onSpawnAntSwarm } = params;

  if (animal.carriedItemId && (animal.carriedItemCount || 0) > 0) {
    callbacks.onSpawnDrop(animal.carriedItemId, animal.carriedItemCount || 1, animal.x, animal.y);
    animal.carriedItemId = null;
    animal.carriedItemCount = 0;
  }
  animal.targetDropId = null;

  const spec = ANIMAL_SPECIES[animal.kind];
  if (spec.meatMax > 0 && spec.meatItem) {
    const meatCount = spec.meatMin + Math.floor(Math.random() * (spec.meatMax - spec.meatMin + 1));
    callbacks.onSpawnDrop(spec.meatItem, meatCount, animal.x, animal.y);
  }

  if (animal.kind === 'sheep') {
    callbacks.onSpawnDrop('wool', Math.random() < 0.5 ? 1 : 2, animal.x, animal.y);
  }

  if (spec.leatherChance > 0) {
    const roll = typeof leatherRollOverride === 'number' ? leatherRollOverride : Math.random();
    if (roll < spec.leatherChance) {
      callbacks.onSpawnDrop('leather', Math.random() < 0.5 ? 1 : 2, animal.x, animal.y);
    }
  }

  const fRoll = typeof featherRollOverride === 'number' ? featherRollOverride : Math.random();
  if (animal.kind === 'chicken' && fRoll < CONFIG.CHICKEN_FEATHER_DROP_CHANCE) {
    callbacks.onSpawnDrop('feather', 2 + Math.floor(Math.random() * 3), animal.x, animal.y);
  } else if (animal.kind === 'duck' && fRoll < CONFIG.DUCK_FEATHER_DROP_CHANCE) {
    callbacks.onSpawnDrop('feather', 2 + Math.floor(Math.random() * 3), animal.x, animal.y);
  } else if (animal.kind === 'sparrow' && fRoll < CONFIG.SPARROW_FEATHER_DROP_CHANCE) {
    callbacks.onSpawnDrop('feather', 2 + Math.floor(Math.random() * 2), animal.x, animal.y);
  } else if (animal.kind === 'crow' && fRoll < CONFIG.CROW_FEATHER_DROP_CHANCE) {
    callbacks.onSpawnDrop('feather', 4 + Math.floor(Math.random() * 3), animal.x, animal.y);
  } else if (animal.kind === 'seagull' && fRoll < CONFIG.SEAGULL_FEATHER_DROP_CHANCE) {
    callbacks.onSpawnDrop('feather', 3 + Math.floor(Math.random() * 4), animal.x, animal.y);
  } else if (animal.kind === 'sandpiper' && fRoll < CONFIG.SANDPIPER_FEATHER_DROP_CHANCE) {
    callbacks.onSpawnDrop('feather', 2 + Math.floor(Math.random() * 3), animal.x, animal.y);
  }

  if (isBiomeWildlifeSpecies(animal.kind)) {
    spawnBiomeWildlifeBonusDrops(animal, callbacks, leatherRollOverride);
    if (animal.kind === 'ant_mound') {
      onSpawnAntSwarm?.(animal, attacker, now);
    }
  }
}
