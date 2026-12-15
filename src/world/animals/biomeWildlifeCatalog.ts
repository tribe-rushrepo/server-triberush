import type { AnimalKind, WorldAnimalEntity } from '../../models/types.js';
import type { AnimalCombatCallbacks, AnimalSpeciesSpec } from './animalConfig.js';

export const BIOME_WILDLIFE_SPECIES: Record<
  | 'polar_bear'
  | 'polar_bear_cub'
  | 'snow_leopard'
  | 'arctic_owl'
  | 'arctic_fox'
  | 'penguin'
  | 'arctic_rabbit'
  | 'arctic_tern'
  | 'wolverine'
  | 'reindeer'
  | 'walrus'
  | 'crocodile'
  | 'ant_mound'
  | 'ant_swarm'
  | 'cobra'
  | 'rabbit'
  | 'horse'
  | 'peacock'
  | 'tiger'
  | 'deer'
  | 'panther'
  | 'bear',
  AnimalSpeciesSpec
> = {
  // ---- 10 SNOW BIOME SPECIES (+ CUB) ----
  polar_bear: {
    kind: 'polar_bear',
    maxHp: 210,
    radius: 34,
    roamSpeed: 88,
    fleeSpeed: 265,
    knockbackResist: 0.75,
    meatItem: 'raw_beef',
    meatMin: 3,
    meatMax: 4,
    leatherChance: 0
  },
  polar_bear_cub: {
    kind: 'polar_bear_cub',
    maxHp: 75,
    radius: 20,
    roamSpeed: 96,
    fleeSpeed: 225,
    knockbackResist: 0.25,
    meatItem: 'raw_beef',
    meatMin: 1,
    meatMax: 2,
    leatherChance: 0
  },
  snow_leopard: {
    kind: 'snow_leopard',
    maxHp: 145,
    radius: 26,
    roamSpeed: 108,
    fleeSpeed: 315,
    knockbackResist: 0.45,
    meatItem: 'raw_beef',
    meatMin: 2,
    meatMax: 3,
    leatherChance: 0
  },
  arctic_owl: {
    kind: 'arctic_owl',
    maxHp: 45,
    radius: 17,
    roamSpeed: 74,
    fleeSpeed: 280,
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
    leatherChance: 0
  },
  arctic_fox: {
    kind: 'arctic_fox',
    maxHp: 65,
    radius: 19,
    roamSpeed: 102,
    fleeSpeed: 295,
    meatItem: 'raw_rabbit',
    meatMin: 1,
    meatMax: 1,
    leatherChance: 0
  },
  penguin: {
    kind: 'penguin',
    maxHp: 50,
    radius: 16,
    roamSpeed: 64,
    fleeSpeed: 235,
    meatItem: 'raw_duck',
    meatMin: 1,
    meatMax: 2,
    leatherChance: 0
  },
  arctic_rabbit: {
    kind: 'arctic_rabbit',
    maxHp: 35,
    radius: 14,
    roamSpeed: 90,
    fleeSpeed: 275,
    meatItem: 'raw_rabbit',
    meatMin: 1,
    meatMax: 2,
    leatherChance: 0
  },
  arctic_tern: {
    kind: 'arctic_tern',
    maxHp: 30,
    radius: 14,
    roamSpeed: 88,
    fleeSpeed: 280,
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
    leatherChance: 0
  },
  wolverine: {
    kind: 'wolverine',
    maxHp: 130,
    radius: 23,
    roamSpeed: 98,
    fleeSpeed: 285,
    knockbackResist: 0.5,
    meatItem: 'raw_beef',
    meatMin: 2,
    meatMax: 2,
    leatherChance: 0
  },
  reindeer: {
    kind: 'reindeer',
    maxHp: 135,
    radius: 27,
    roamSpeed: 86,
    fleeSpeed: 310,
    knockbackResist: 0.35,
    meatItem: 'raw_venison',
    meatMin: 2,
    meatMax: 3,
    leatherChance: 0
  },
  walrus: {
    kind: 'walrus',
    maxHp: 220,
    radius: 33,
    roamSpeed: 48,
    fleeSpeed: 185,
    knockbackResist: 0.8,
    meatItem: 'raw_beef',
    meatMin: 3,
    meatMax: 4,
    leatherChance: 0
  },

  // ---- OAK BIOME NEW SPECIES (3 Butterflies run 100% client-side) ----
  crocodile: {
    kind: 'crocodile',
    maxHp: 195,
    radius: 30,
    roamSpeed: 76,
    fleeSpeed: 245,
    knockbackResist: 0.72,
    meatItem: 'raw_beef',
    meatMin: 2,
    meatMax: 3,
    leatherChance: 0
  },
  ant_mound: {
    kind: 'ant_mound',
    maxHp: 80,
    radius: 24,
    roamSpeed: 0,
    fleeSpeed: 0,
    knockbackResist: 0.99,
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
    leatherChance: 0
  },
  ant_swarm: {
    kind: 'ant_swarm',
    maxHp: 16,
    radius: 11,
    roamSpeed: 96,
    fleeSpeed: 225,
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
    leatherChance: 0
  },
  cobra: {
    kind: 'cobra',
    maxHp: 70,
    radius: 18,
    roamSpeed: 86,
    fleeSpeed: 230,
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
    leatherChance: 0
  },
  rabbit: {
    kind: 'rabbit',
    maxHp: 32,
    radius: 14,
    roamSpeed: 88,
    fleeSpeed: 270,
    meatItem: 'raw_rabbit',
    meatMin: 1,
    meatMax: 2,
    leatherChance: 0
  },
  horse: {
    kind: 'horse',
    maxHp: 140,
    radius: 29,
    roamSpeed: 98,
    fleeSpeed: 325,
    knockbackResist: 0.35,
    meatItem: 'raw_beef',
    meatMin: 2,
    meatMax: 3,
    leatherChance: 0 // Custom 3x / 5x drop handled below
  },
  peacock: {
    kind: 'peacock',
    maxHp: 60,
    radius: 20,
    roamSpeed: 72,
    fleeSpeed: 195,
    meatItem: 'raw_chicken',
    meatMin: 1,
    meatMax: 2,
    leatherChance: 0
  },
  tiger: {
    kind: 'tiger',
    maxHp: 185,
    radius: 29,
    roamSpeed: 112,
    fleeSpeed: 375, // Faster than sprinting player (335 px/s)!
    knockbackResist: 0.58,
    meatItem: 'raw_beef',
    meatMin: 3,
    meatMax: 3,
    leatherChance: 0
  },
  deer: {
    kind: 'deer',
    maxHp: 110,
    radius: 25,
    roamSpeed: 88,
    fleeSpeed: 395, // Faster than sprinting player (335 px/s) when hit!
    meatItem: 'raw_venison',
    meatMin: 2,
    meatMax: 3,
    leatherChance: 0
  },
  panther: {
    kind: 'panther',
    maxHp: 165,
    radius: 27,
    roamSpeed: 118,
    fleeSpeed: 410, // Much faster than humans at night!
    knockbackResist: 0.52,
    meatItem: 'raw_beef',
    meatMin: 2,
    meatMax: 2,
    leatherChance: 0
  },
  bear: {
    kind: 'bear',
    maxHp: 200,
    radius: 33,
    roamSpeed: 84,
    fleeSpeed: 265,
    knockbackResist: 0.72,
    meatItem: 'raw_beef',
    meatMin: 3,
    meatMax: 4,
    leatherChance: 0
  }
};

export function isBiomeWildlifeSpecies(kind: AnimalKind): boolean {
  return kind in BIOME_WILDLIFE_SPECIES;
}

export function isSnowSpecies(kind: AnimalKind): boolean {
  return (
    kind === 'polar_bear' ||
    kind === 'polar_bear_cub' ||
    kind === 'snow_leopard' ||
    kind === 'arctic_owl' ||
    kind === 'arctic_fox' ||
    kind === 'penguin' ||
    kind === 'arctic_rabbit' ||
    kind === 'arctic_tern' ||
    kind === 'wolverine' ||
    kind === 'reindeer' ||
    kind === 'walrus'
  );
}

/**
 * Spawns species-specific Phase 28 bonus drops on death (Horse 3x/5x leather,
 * Antlers, Arctic Fur, Walrus Tusks, Blubber, Cobra Venom Sac, Peacock Plumes, etc.).
 */
export function spawnBiomeWildlifeBonusDrops(
  animal: WorldAnimalEntity,
  callbacks: AnimalCombatCallbacks,
  rollOverride?: number
): void {
  const roll = typeof rollOverride === 'number' ? rollOverride : Math.random();
  const { x, y, kind } = animal;
  switch (kind) {
    case 'polar_bear':
      callbacks.onSpawnDrop('arctic_fur', roll < 0.5 ? 2 : 3, x, y);
      callbacks.onSpawnDrop('blubber', 1, x, y);
      break;
    case 'polar_bear_cub':
      callbacks.onSpawnDrop('arctic_fur', 1, x, y);
      break;
    case 'snow_leopard':
      callbacks.onSpawnDrop('arctic_fur', 2, x, y);
      break;
    case 'arctic_owl':
      callbacks.onSpawnDrop('feather', roll < 0.5 ? 3 : 5, x, y);
      break;
    case 'arctic_fox':
      callbacks.onSpawnDrop('arctic_fur', roll < 0.5 ? 1 : 2, x, y);
      break;
    case 'penguin':
      callbacks.onSpawnDrop('feather', 2, x, y);
      callbacks.onSpawnDrop('blubber', 1, x, y);
      break;
    case 'arctic_rabbit':
      callbacks.onSpawnDrop('arctic_fur', 1, x, y);
      break;
    case 'arctic_tern':
      callbacks.onSpawnDrop('feather', roll < 0.5 ? 2 : 3, x, y);
      break;
    case 'wolverine':
      callbacks.onSpawnDrop('arctic_fur', 2, x, y);
      break;
    case 'reindeer':
      callbacks.onSpawnDrop('antler', roll < 0.4 ? 2 : 1, x, y);
      callbacks.onSpawnDrop('arctic_fur', 1, x, y);
      break;
    case 'walrus':
      callbacks.onSpawnDrop('walrus_tusk', 2, x, y);
      callbacks.onSpawnDrop('blubber', roll < 0.5 ? 2 : 3, x, y);
      break;
    case 'crocodile':
      callbacks.onSpawnDrop('crocodile_hide', roll < 0.45 ? 2 : 1, x, y);
      break;
    case 'ant_mound':
      callbacks.onSpawnDrop('ant_nectar', roll < 0.5 ? 2 : 3, x, y);
      if (animal.storedFoodItems && animal.storedFoodItems.length > 0) {
        for (const st of animal.storedFoodItems) {
          callbacks.onSpawnDrop(st.itemId, st.count, x, y);
        }
        animal.storedFoodItems.length = 0;
      }
      break;
    case 'cobra':
      callbacks.onSpawnDrop('venom_sac', 1, x, y);
      break;
    case 'horse':
      // Horse drops 5x Leather (35% chance) OR 3x Leather (65% chance)
      callbacks.onSpawnDrop('leather', roll < 0.35 ? 5 : 3, x, y);
      break;
    case 'peacock':
      callbacks.onSpawnDrop('peacock_plume', roll < 0.5 ? 2 : 3, x, y);
      callbacks.onSpawnDrop('feather', 2, x, y);
      break;
    case 'tiger':
      callbacks.onSpawnDrop('leather', 3, x, y);
      break;
    case 'deer':
      callbacks.onSpawnDrop('antler', 1, x, y);
      callbacks.onSpawnDrop('leather', 1, x, y);
      break;
    case 'panther':
      callbacks.onSpawnDrop('panther_fang', 1, x, y);
      callbacks.onSpawnDrop('leather', 3, x, y);
      break;
    case 'bear':
      callbacks.onSpawnDrop('leather', 3, x, y);
      callbacks.onSpawnDrop('blubber', 1, x, y);
      break;
    default:
      break;
  }
}
