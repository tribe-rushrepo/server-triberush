import { getItemNetId } from '../../data/items/index.js';
import { BIOME_WILDLIFE_SPECIES } from './biomeWildlifeCatalog.js';
import {
  ANIMAL_KIND_TO_CODE,
  type ActiveWorldPlayer,
  type AnimalKind,
  type ItemId,
  type WorldAnimalEntity,
  type WorldFarmlandTile,
  type WorldGroundDrop
} from '../../models/types.js';

/**
 * Compact 16-Byte Binary Wildlife Packet Layout (Little-Endian, 20Hz AOI):
 * - Header (4 bytes): [0]=packetType(2), [1]=count(<=120), [2..3]=serverTick & 0xffff
 * - Per-Animal Record (16 bytes * count)
 */
export const BINARY_PACKET_ANIMALS = 2;
export const ANIMAL_HEADER_BYTES = 4;
export const ANIMAL_RECORD_STRIDE = 16;

export const ANIMAL_FLEE_DURATION_MS = 4000;
export const ANIMAL_RESPAWN_MS = 50_000;
export const RETALIATORY_ANIMAL_KINDS: ReadonlySet<AnimalKind> = new Set([
  'wolf', 'lion', 'polar_bear', 'snow_leopard', 'wolverine',
  'walrus', 'crocodile', 'cobra', 'tiger', 'panther', 'bear', 'ant_swarm'
]);

export const PREDATOR_NPC_COMBAT_KINDS: ReadonlySet<AnimalKind> = new Set([
  'wolf', 'lion', 'polar_bear', 'snow_leopard', 'wolverine',
  'crocodile', 'cobra', 'tiger', 'panther', 'bear'
]);

export function applyAnimalHitReaction(
  animal: WorldAnimalEntity,
  attackerId: string,
  dirX: number,
  dirY: number,
  now: number,
  fleeDurationMs: number = ANIMAL_FLEE_DURATION_MS
): void {
  if (RETALIATORY_ANIMAL_KINDS.has(animal.kind)) {
    animal.fleeUntil = 0;
    animal.aggroTargetId = attackerId;
    animal.aggroNpcId = null;
    if (animal.kind === 'lion' || animal.kind === 'tiger' || animal.kind === 'panther') {
      animal.lionSneakReady = false;
      animal.lionSpotted = true;
    }
    if (animal.kind === 'wolverine' && animal.isTreeClimbing) {
      animal.isTreeClimbing = false;
      animal.isAirborne = false;
    }
    if (animal.kind === 'crocodile') {
      animal.grabTargetAnimalId = null;
    }
    animal.howlUntil = 0;
    animal.angle = Math.atan2(-dirY, -dirX);
    animal.isMoving = true;
  } else if (animal.kind !== 'ant_mound') {
    animal.fleeUntil = now + fleeDurationMs;
    animal.fleeDirX = dirX;
    animal.fleeDirY = dirY;
    animal.angle = Math.atan2(dirY, dirX);
    animal.isMoving = true;
  }
}

export function applyAnimalHitByNpcReaction(
  animal: WorldAnimalEntity,
  attackerNpcId: number,
  dirX: number,
  dirY: number,
  now: number,
  fleeDurationMs: number = ANIMAL_FLEE_DURATION_MS
): void {
  if (RETALIATORY_ANIMAL_KINDS.has(animal.kind)) {
    animal.fleeUntil = 0;
    if (!animal.aggroTargetId) animal.aggroNpcId = attackerNpcId;
    if (animal.kind === 'lion' || animal.kind === 'tiger' || animal.kind === 'panther') {
      animal.lionSneakReady = false;
      animal.lionSpotted = true;
    }
    if (animal.kind === 'wolverine' && animal.isTreeClimbing) {
      animal.isTreeClimbing = false;
      animal.isAirborne = false;
    }
    if (animal.kind === 'crocodile') {
      animal.grabTargetAnimalId = null;
    }
    animal.howlUntil = 0;
    animal.angle = Math.atan2(-dirY, -dirX);
    animal.isMoving = true;
  } else if (animal.kind !== 'ant_mound') {
    animal.fleeUntil = now + fleeDurationMs;
    animal.fleeDirX = dirX;
    animal.fleeDirY = dirY;
    animal.angle = Math.atan2(dirY, dirX);
    animal.isMoving = true;
  }
}
export const ANIMAL_AOI_RADIUS = 1650;
export const ANIMAL_WAKE_RADIUS = 2200;
export const ANIMAL_MAX_DUCKS = 6;
export const PIG_SPAWN_RATE = 0.65;
export const DUCK_SPAWN_RATE = 0.5;
export const COW_LEATHER_DROP_CHANCE = 0.6;

export const ANIMAL_GRID_CELL = 512;

export interface AnimalSpeciesSpec {
  kind: AnimalKind;
  maxHp: number;
  radius: number;
  roamSpeed: number;
  fleeSpeed: number;
  knockbackResist?: number;
  meatItem: ItemId;
  meatMin: number;
  meatMax: number;
  leatherChance: number;
}

export const ANIMAL_SPECIES: Record<AnimalKind, AnimalSpeciesSpec> = {
  pig: {
    kind: 'pig',
    maxHp: 65,
    radius: 22,
    roamSpeed: 72,
    fleeSpeed: 165,
    meatItem: 'raw_pork',
    meatMin: 2,
    meatMax: 3,
    leatherChance: 0
  },
  cow: {
    kind: 'cow',
    maxHp: 95,
    radius: 27,
    roamSpeed: 64,
    fleeSpeed: 160,
    meatItem: 'raw_beef',
    meatMin: 3,
    meatMax: 4,
    leatherChance: COW_LEATHER_DROP_CHANCE
  },
  chicken: {
    kind: 'chicken',
    maxHp: 35,
    radius: 16,
    roamSpeed: 82,
    fleeSpeed: 182,
    meatItem: 'raw_chicken',
    meatMin: 1,
    meatMax: 2,
    leatherChance: 0
  },
  duck: {
    kind: 'duck',
    maxHp: 40,
    radius: 17,
    roamSpeed: 78,
    fleeSpeed: 178,
    meatItem: 'raw_duck',
    meatMin: 1,
    meatMax: 2,
    leatherChance: 0
  },
  sheep: {
    kind: 'sheep',
    maxHp: 70,
    radius: 23,
    roamSpeed: 68,
    fleeSpeed: 168,
    meatItem: 'raw_mutton',
    meatMin: 2,
    meatMax: 3,
    leatherChance: 0
  },
  wolf: {
    kind: 'wolf',
    maxHp: 145,
    radius: 34,
    roamSpeed: 95,
    fleeSpeed: 242,
    knockbackResist: 0.58,
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
    leatherChance: 0.5
  },
  lion: {
    kind: 'lion',
    maxHp: 240,
    radius: 44,
    roamSpeed: 105,
    fleeSpeed: 242,
    knockbackResist: 0.72,
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
    leatherChance: 0
  },
  sparrow: {
    kind: 'sparrow',
    maxHp: 22,
    radius: 14,
    roamSpeed: 72,
    fleeSpeed: 195,
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
    leatherChance: 0
  },
  crow: {
    kind: 'crow',
    maxHp: 32,
    radius: 16,
    roamSpeed: 76,
    fleeSpeed: 202,
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
    leatherChance: 0
  },
  crab: {
    kind: 'crab',
    maxHp: 55,
    radius: 17,
    roamSpeed: 64,
    fleeSpeed: 148,
    meatItem: 'raw_crab',
    meatMin: 1,
    meatMax: 2,
    leatherChance: 0
  },
  starfish: {
    kind: 'starfish',
    maxHp: 25,
    radius: 16,
    roamSpeed: 14,
    fleeSpeed: 22,
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
    leatherChance: 0
  },
  turtle: {
    kind: 'turtle',
    maxHp: 160,
    radius: 26,
    roamSpeed: 34,
    fleeSpeed: 68,
    knockbackResist: 0.65,
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
    leatherChance: 0
  },
  urchin: {
    kind: 'urchin',
    maxHp: 20,
    radius: 14,
    roamSpeed: 0,
    fleeSpeed: 0,
    knockbackResist: 0.95,
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
    leatherChance: 0
  },
  seagull: {
    kind: 'seagull',
    maxHp: 36,
    radius: 17,
    roamSpeed: 76,
    fleeSpeed: 210,
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
    leatherChance: 0
  },
  sandpiper: {
    kind: 'sandpiper',
    maxHp: 24,
    radius: 13,
    roamSpeed: 96,
    fleeSpeed: 205,
    meatItem: '',
    meatMin: 0,
    meatMax: 0,
    leatherChance: 0
  },
  ...BIOME_WILDLIFE_SPECIES
};

export interface AnimalCombatCallbacks {
  onSpawnDrop: (itemId: ItemId, count: number, originX: number, originY: number) => void;
  onBroadcastProximityEvent: (x: number, y: number, payload: Record<string, unknown>) => void;
  onAnimalKilled?: (killer: ActiveWorldPlayer, kind: AnimalKind) => void;
}

export interface AnimalStepCallbacks {
  onPredatorAttackPlayer: (
    predator: WorldAnimalEntity,
    victim: ActiveWorldPlayer,
    damage: number,
    causeText: string,
    isSneakAttack: boolean
  ) => void;
  onCrowStealDrop: (crow: WorldAnimalEntity, drop: WorldGroundDrop) => boolean;
  onCrowStealCrop?: (crow: WorldAnimalEntity, tile: WorldFarmlandTile, stolenItemId: ItemId) => boolean;
  onCrowDropStolenItem: (
    crow: WorldAnimalEntity,
    itemId: ItemId,
    count: number,
    x: number,
    y: number
  ) => void;
  onSeagullStealFromPlayer?: (
    seagull: WorldAnimalEntity,
    victim: ActiveWorldPlayer
  ) => { itemId: ItemId; count: number } | null;
  onGrabBiteStart?: (
    predator: WorldAnimalEntity,
    victim: ActiveWorldPlayer,
    dps: number
  ) => void;
  onGrabBitePulse?: (
    predator: WorldAnimalEntity,
    victim: ActiveWorldPlayer,
    progress: number,
    dps: number
  ) => void;
  onApplyVenom?: (
    victim: ActiveWorldPlayer,
    durationMs: number,
    tickDamage: number,
    sourceName: string
  ) => void;
  onRemoveGroundDrop?: (dropId: number) => void;
  onAnimalSpeak?: (animal: WorldAnimalEntity, text: string, durationMs: number) => void;
  onAnimalHowl?: (animal: WorldAnimalEntity, variant: 0 | 1) => void;
  getNpcById?: (npcId: number) => { id: number; x: number; y: number; radius: number; isDead: boolean; spawnProtectedUntil: number } | undefined;
  queryNearbyNpcs?: (x: number, y: number, radius: number) => ReadonlyArray<{ id: number; x: number; y: number; radius: number; isDead: boolean; spawnProtectedUntil: number }>;
  onPredatorAttackNpc?: (
    predator: WorldAnimalEntity,
    npcId: number,
    damage: number,
    dirX: number,
    dirY: number,
    knockback: number
  ) => void;
}

export function encodeBinaryAnimalSnapshotBuffer(
  nearby: ReadonlyArray<WorldAnimalEntity>,
  serverTick: number,
  now: number
): Buffer {
  const count = Math.min(120, nearby.length);
  const buf = Buffer.allocUnsafe(ANIMAL_HEADER_BYTES + count * ANIMAL_RECORD_STRIDE);

  buf.writeUInt8(BINARY_PACKET_ANIMALS, 0);
  buf.writeUInt8(count, 1);
  buf.writeUInt16LE(serverTick & 0xffff, 2);

  for (let i = 0; i < count; i++) {
    const a = nearby[i];
    const offset = ANIMAL_HEADER_BYTES + i * ANIMAL_RECORD_STRIDE;

    let normAngle = a.angle % (Math.PI * 2);
    if (normAngle > Math.PI) normAngle -= Math.PI * 2;
    if (normAngle < -Math.PI) normAngle += Math.PI * 2;
    const angleQuantized = Math.max(
      -32767,
      Math.min(32767, Math.round((normAngle / Math.PI) * 32767))
    );

    const hpPct = a.isDead
      ? 0
      : Math.max(1, Math.min(100, Math.round((a.hp / a.maxHp) * 100)));
    const isFleeing = now < a.fleeUntil ? 1 : 0;
    const isMovingBit = a.isMoving ? 1 : 0;
    const isAirborneBit = a.isAirborne ? 1 : 0;
    const isAggroBit = a.aggroTargetId || a.aggroNpcId ? 1 : 0;
    const isBigCat = a.kind === 'lion' || a.kind === 'tiger' || a.kind === 'panther';
    const isSneakingBit =
      (a.lionSneakReady && !a.lionSpotted && (!isBigCat || Boolean(a.aggroTargetId))) ||
      (a.kind === 'wolf' && Boolean(a.howlUntil && now < a.howlUntil && !a.aggroTargetId)) ||
      (a.kind === 'crocodile' && Boolean(a.grabTargetPlayerId || a.grabTargetAnimalId))
        ? 1
        : 0;
    const isAttackingBit = a.attackAnimUntil && now < a.attackAnimUntil ? 1 : 0;
    const sizeBits = (a.sizeVariant ?? 0) & 0x03;
    const flags =
      isFleeing |
      (isMovingBit << 1) |
      (isAirborneBit << 2) |
      (isAggroBit << 3) |
      (isSneakingBit << 4) |
      (isAttackingBit << 5) |
      (sizeBits << 6);
    const carriedNetId = a.carriedItemId ? getItemNetId(a.carriedItemId) & 0xff : 0;

    buf.writeUInt16LE(a.id & 0xffff, offset);
    buf.writeUInt8(ANIMAL_KIND_TO_CODE[a.kind], offset + 2);
    buf.writeFloatLE(a.x, offset + 3);
    buf.writeFloatLE(a.y, offset + 7);
    buf.writeInt16LE(angleQuantized, offset + 11);
    buf.writeUInt8(hpPct, offset + 13);
    buf.writeUInt8(flags, offset + 14);
    buf.writeUInt8(carriedNetId, offset + 15);
  }

  return buf;
}

export function createMonomorphicAnimalEntity(
  id: number,
  kind: AnimalKind,
  x: number,
  y: number,
  homeX: number,
  homeY: number,
  homeRadius: number,
  rng: () => number,
  waterMeta?: { waterKind: 'pond' | 'lake' | 'sea_cove'; waterId: number }
): WorldAnimalEntity {
  const spec = ANIMAL_SPECIES[kind];
  const angle = Number(((rng() * 2 - 1) * Math.PI).toFixed(3));
  const rx = Math.round(x);
  const ry = Math.round(y);
  return {
    id, kind, x: rx, y: ry, isDead: false, isHiddenByCycle: false,
    homeX: Math.round(homeX), homeY: Math.round(homeY), homeRadius,
    homeWaterKind: waterMeta?.waterKind, homeWaterId: waterMeta?.waterId, islandId: undefined,
    radius: spec.radius, angle, hp: spec.maxHp, maxHp: spec.maxHp,
    roamSpeed: spec.roamSpeed, fleeSpeed: spec.fleeSpeed,
    wanderTargetX: rx, wanderTargetY: ry,
    wanderWaitUntil: Date.now() + Math.floor(rng() * 2500),
    fleeUntil: 0, fleeDirX: Math.cos(angle), fleeDirY: Math.sin(angle),
    kbVx: 0, kbVy: 0, isMoving: false, respawnAt: null, lastDamagedAt: 0,
    isAirborne: false, birdPhaseUntil: 0, aggroTargetId: null, aggroNpcId: null,
    lionSneakReady: false, lionSpotted: false, nextAttackAt: 0, attackAnimUntil: 0,
    targetDropId: null, targetFarmKey: null, cropPeckUntil: 0,
    carriedItemId: null, carriedItemCount: 0, dropOffX: 0, dropOffY: 0, stealCooldownUntil: 0,
    sizeVariant: 0, stealFlightEndAt: 0, domainParalyzedUntil: 0, domainDamageAmpUntil: 0,
    parentAnimalId: null, perchTreeId: null, isTreeClimbing: false, treeClimbUntil: 0,
    isBellySliding: false, hoodFlared: false, peacockState: undefined,
    peacockTargetPlayerId: null, peacockDisplayUntil: 0,
    grabTargetPlayerId: null, grabTargetAnimalId: null, grabCooldownUntil: 0,
    grabEscapeProgress: 0, grabNextDmgAt: 0, bearInsidePlayerIds: undefined,
    antColonyId: null, despawnAt: null, storedFoodItems: undefined, stealthCooldownUntil: 0,
    nextSpeakAt: 0, nextHowlAt: 0, howlUntil: 0
  };
}
