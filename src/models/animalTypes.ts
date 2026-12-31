export type ItemId = string;

export type AnimalKind =
  | 'pig'
  | 'cow'
  | 'chicken'
  | 'duck'
  | 'sheep'
  | 'wolf'
  | 'lion'
  | 'sparrow'
  | 'crow'
  | 'crab'
  | 'starfish'
  | 'turtle'
  | 'urchin'
  | 'seagull'
  | 'sandpiper'
  // Phase 28: 10 Snow Biome Species (+ Small Polar Bear Cub)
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
  // Phase 28: Oak Biome New Species (3 Butterflies run 100% client-side)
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
  | 'bear';

export const ANIMAL_KIND_TO_CODE: Record<AnimalKind, number> = {
  pig: 0,
  cow: 1,
  chicken: 2,
  duck: 3,
  sheep: 4,
  wolf: 5,
  lion: 6,
  sparrow: 7,
  crow: 8,
  crab: 9,
  starfish: 10,
  turtle: 11,
  urchin: 12,
  seagull: 13,
  sandpiper: 14,
  polar_bear: 15,
  polar_bear_cub: 16,
  snow_leopard: 17,
  arctic_owl: 18,
  arctic_fox: 19,
  penguin: 20,
  arctic_rabbit: 21,
  arctic_tern: 22,
  wolverine: 23,
  reindeer: 24,
  walrus: 25,
  crocodile: 26,
  ant_mound: 27,
  ant_swarm: 28,
  cobra: 29,
  rabbit: 30,
  horse: 31,
  peacock: 32,
  tiger: 33,
  deer: 34,
  panther: 35,
  bear: 36
};

export const ANIMAL_CODE_TO_KIND: readonly AnimalKind[] = (() => {
  const table: AnimalKind[] = [];
  for (const [kind, code] of Object.entries(ANIMAL_KIND_TO_CODE)) {
    table[code] = kind as AnimalKind;
  }
  return table;
})();

export interface WorldAnimalEntity {
  id: number;
  kind: AnimalKind;
  x: number;
  y: number;
  homeX: number;
  homeY: number;
  homeRadius: number;
  homeWaterKind?: 'pond' | 'lake' | 'sea_cove';
  homeWaterId?: number;
  islandId?: number;
  radius: number;
  angle: number;
  hp: number;
  maxHp: number;
  roamSpeed: number;
  fleeSpeed: number;
  wanderTargetX: number;
  wanderTargetY: number;
  wanderWaitUntil: number;
  fleeUntil: number;
  fleeDirX: number;
  fleeDirY: number;
  kbVx: number;
  kbVy: number;
  isMoving: boolean;
  isDead: boolean;
  respawnAt: number | null;
  lastDamagedAt: number;
  // Phase 13 Predator & Bird state
  isHiddenByCycle?: boolean;
  isAirborne?: boolean;
  birdPhaseUntil?: number;
  aggroTargetId?: string | null;
  aggroNpcId?: number | null;
  lionSneakReady?: boolean;
  lionSpotted?: boolean;
  nextAttackAt?: number;
  attackAnimUntil?: number;
  targetDropId?: number | null;
  targetFarmKey?: string | null;
  cropPeckUntil?: number;
  carriedItemId?: ItemId | null;
  carriedItemCount?: number;
  dropOffX?: number;
  dropOffY?: number;
  stealCooldownUntil?: number;
  // Phase 15 Beach Wildlife extensions
  sizeVariant?: 0 | 1 | 2;
  stealFlightEndAt?: number;
  // Phase 19 Limitless Unlimited Void paralysis & amp
  domainParalyzedUntil?: number;
  domainDamageAmpUntil?: number;
  // Phase 28 Snow & Oak Wildlife Mechanics
  parentAnimalId?: number | null;
  perchTreeId?: number | null;
  isTreeClimbing?: boolean;
  treeClimbUntil?: number;
  isBellySliding?: boolean;
  hoodFlared?: boolean;
  peacockState?: 'idle' | 'approach' | 'fan';
  peacockTargetPlayerId?: string | null;
  peacockDisplayUntil?: number;
  grabTargetPlayerId?: string | null;
  grabTargetAnimalId?: number | null;
  grabCooldownUntil?: number;
  grabEscapeProgress?: number;
  grabNextDmgAt?: number;
  bearInsidePlayerIds?: Set<string>;
  antColonyId?: number | null;
  despawnAt?: number | null;
  storedFoodItems?: Array<{ itemId: ItemId; count: number }>;
  stealthCooldownUntil?: number;
  nextSpeakAt?: number;
  nextHowlAt?: number;
  howlUntil?: number;
}
