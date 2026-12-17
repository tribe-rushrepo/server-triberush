import type { ActiveWorldPlayer, AnimalKind, WorldAnimalEntity } from '../../models/types.js';
import type { AnimalCombatCallbacks, AnimalSpeciesSpec, AnimalStepCallbacks } from './animalConfig.js';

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
  // ---- SNOW BIOME SPECIES (drops intentionally disabled until custom drop table is assigned) ----
  polar_bear: {
    kind: 'polar_bear',
    maxHp: 210,
    radius: 34,
    roamSpeed: 88,
    fleeSpeed: 265,
    knockbackResist: 0.75,
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
    leatherChance: 0
  },
  polar_bear_cub: {
    kind: 'polar_bear_cub',
    maxHp: 75,
    radius: 20,
    roamSpeed: 96,
    fleeSpeed: 225,
    knockbackResist: 0.25,
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
    leatherChance: 0
  },
  snow_leopard: {
    kind: 'snow_leopard',
    maxHp: 145,
    radius: 26,
    roamSpeed: 108,
    fleeSpeed: 315,
    knockbackResist: 0.45,
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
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
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
    leatherChance: 0
  },
  penguin: {
    kind: 'penguin',
    maxHp: 50,
    radius: 16,
    roamSpeed: 64,
    fleeSpeed: 235,
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
    leatherChance: 0
  },
  arctic_rabbit: {
    kind: 'arctic_rabbit',
    maxHp: 35,
    radius: 14,
    roamSpeed: 90,
    fleeSpeed: 275,
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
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
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
    leatherChance: 0
  },
  reindeer: {
    kind: 'reindeer',
    maxHp: 135,
    radius: 27,
    roamSpeed: 86,
    fleeSpeed: 310,
    knockbackResist: 0.35,
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
    leatherChance: 0
  },
  walrus: {
    kind: 'walrus',
    maxHp: 220,
    radius: 33,
    roamSpeed: 48,
    fleeSpeed: 185,
    knockbackResist: 0.8,
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
    leatherChance: 0
  },

  // ---- OAK BIOME EXPANDED SPECIES (drops intentionally disabled until custom drop table is assigned) ----
  crocodile: {
    kind: 'crocodile',
    maxHp: 195,
    radius: 30,
    roamSpeed: 76,
    fleeSpeed: 245,
    knockbackResist: 0.72,
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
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
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
    leatherChance: 0
  },
  horse: {
    kind: 'horse',
    maxHp: 140,
    radius: 36,
    roamSpeed: 98,
    fleeSpeed: 325,
    knockbackResist: 0.35,
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
    leatherChance: 0
  },
  peacock: {
    kind: 'peacock',
    maxHp: 60,
    radius: 20,
    roamSpeed: 72,
    fleeSpeed: 195,
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
    leatherChance: 0
  },
  tiger: {
    kind: 'tiger',
    maxHp: 185,
    radius: 35,
    roamSpeed: 112,
    fleeSpeed: 375,
    knockbackResist: 0.58,
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
    leatherChance: 0
  },
  deer: {
    kind: 'deer',
    maxHp: 110,
    radius: 25,
    roamSpeed: 88,
    fleeSpeed: 395,
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
    leatherChance: 0
  },
  panther: {
    kind: 'panther',
    maxHp: 165,
    radius: 33,
    roamSpeed: 118,
    fleeSpeed: 410,
    knockbackResist: 0.52,
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
    leatherChance: 0
  },
  bear: {
    kind: 'bear',
    maxHp: 200,
    radius: 33,
    roamSpeed: 84,
    fleeSpeed: 265,
    knockbackResist: 0.72,
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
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
 * Bonus drops for expanded wildlife are currently disabled pending custom drop definitions.
 */
export function spawnBiomeWildlifeBonusDrops(
  animal: WorldAnimalEntity,
  _callbacks: AnimalCombatCallbacks,
  _rollOverride?: number
): void {
  if (animal.storedFoodItems && animal.storedFoodItems.length > 0) {
    animal.storedFoodItems.length = 0;
  }
}

export const HART_DEER_GREETING_TEXT = 'Hi!! :>';
export const HART_DEER_DETECT_RADIUS = 440;
export const HART_DEER_STOP_RADIUS = 76;
export const HART_DEER_APPROACH_SPEED = 54;
export const HART_DEER_SPEAK_COOLDOWN_MS = 12_000;

/**
 * Server-authoritative check identifying verified Developer Admin "Hart":
 * Requires BOTH verified `isAdmin === true` (so regular players cannot spoof the name)
 * AND either the `deer_friend_hart` SQL admin grant OR username === 'Hart' (case-insensitive).
 */
export function isVerifiedHartAdmin(player: ActiveWorldPlayer | null | undefined): boolean {
  if (!player || !player.isAdmin) return false;
  if (player.hasDeerFriendGrant) return true;
  return player.username.trim().toLowerCase() === 'hart';
}

export function isHartDeveloperAdmin(player: ActiveWorldPlayer): boolean {
  return !player.isDead && !player.aboardBoatId && isVerifiedHartAdmin(player);
}

export function isDeerProtectedFromAttacker(
  attacker: ActiveWorldPlayer | null | undefined,
  animalKind: AnimalKind
): boolean {
  return animalKind === 'deer' && isVerifiedHartAdmin(attacker);
}

export function findNearbyHartAdmin(
  players: ReadonlyArray<ActiveWorldPlayer>,
  x: number,
  y: number,
  maxDist: number = HART_DEER_DETECT_RADIUS
): { player: ActiveWorldPlayer; dist: number } | null {
  let best: ActiveWorldPlayer | null = null;
  let bestDist = maxDist;
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (!isHartDeveloperAdmin(p)) continue;
    const d = Math.hypot(p.x - x, p.y - y);
    if (d < bestDist) {
      bestDist = d;
      best = p;
    }
  }
  return best ? { player: best, dist: bestDist } : null;
}

export function stepDeerHartGreeting(
  animal: WorldAnimalEntity,
  activePlayers: ReadonlyArray<ActiveWorldPlayer>,
  now: number,
  callbacks: AnimalStepCallbacks | undefined,
  moveStep: (vx: number, vy: number) => boolean
): { handled: boolean; moved: boolean } {
  if (animal.kind !== 'deer' || now < animal.fleeUntil) return { handled: false, moved: false };
  const hart = findNearbyHartAdmin(activePlayers, animal.x, animal.y);
  if (!hart) return { handled: false, moved: false };
  const dx = hart.player.x - animal.x;
  const dy = hart.player.y - animal.y;
  animal.angle = Math.atan2(dy, dx);
  if (now >= (animal.nextSpeakAt || 0)) {
    animal.nextSpeakAt = now + HART_DEER_SPEAK_COOLDOWN_MS;
    callbacks?.onAnimalSpeak?.(animal, HART_DEER_GREETING_TEXT, 4200);
  }
  if (hart.dist > HART_DEER_STOP_RADIUS) {
    const moved = moveStep((dx / hart.dist) * HART_DEER_APPROACH_SPEED, (dy / hart.dist) * HART_DEER_APPROACH_SPEED);
    return { handled: true, moved };
  }
  animal.isMoving = false;
  return { handled: true, moved: false };
}
