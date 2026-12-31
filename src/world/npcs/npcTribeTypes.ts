export type NpcClanId = 'fang' | 'ward' | 'sun' | 'iron';
export type NpcWeaponRole = 'spear' | 'sword' | 'bow' | 'blowgun';
export type BlowgunScoutState = 'roam' | 'hide_run' | 'bush_ambush' | 'evade';
export type RoamingWarbandState =
  | 'march'
  | 'probe_bush'
  | 'scout'
  | 'stalk_surround'
  | 'ambush_collapse'
  | 'night_watch'
  | 'morale_break';

export const ROAMING_WARBAND_STATE_CODE: Record<RoamingWarbandState, number> = {
  march: 0,
  probe_bush: 1,
  scout: 2,
  stalk_surround: 3,
  ambush_collapse: 4,
  night_watch: 5,
  morale_break: 6
};

export const BINARY_PACKET_NPC_SNAPSHOT = 4;
export const NPC_SNAPSHOT_HEADER_BYTES = 4;
export const NPC_SNAPSHOT_STRIDE = 18;

export const NPC_CLAN_ORDER: readonly NpcClanId[] = ['fang', 'ward', 'sun', 'iron'];

export interface NpcClanSpec {
  id: NpcClanId;
  code: 0 | 1 | 2 | 3;
  tag: 'FANG' | 'WARD' | 'SUN' | 'IRON';
  name: string;
  garrisonRoles: readonly NpcWeaponRole[];
  treasuryDrops: ReadonlyArray<{ itemId: string; count: number }>;
}

export const NPC_CLAN_SPECS: Record<NpcClanId, NpcClanSpec> = {
  fang: {
    id: 'fang',
    code: 0,
    tag: 'FANG',
    name: 'Timber Fang Clan',
    garrisonRoles: ['spear', 'spear', 'sword', 'sword', 'bow', 'bow'],
    treasuryDrops: [
      { itemId: 'wood', count: 24 },
      { itemId: 'stone', count: 14 },
      { itemId: 'rope', count: 4 },
      { itemId: 'arrow', count: 16 },
      { itemId: 'cooked_pork', count: 4 }
    ]
  },
  ward: {
    id: 'ward',
    code: 1,
    tag: 'WARD',
    name: 'Stonehearth Wardens',
    garrisonRoles: ['spear', 'spear', 'sword', 'sword', 'bow', 'bow', 'bow'],
    treasuryDrops: [
      { itemId: 'stone', count: 28 },
      { itemId: 'coal', count: 12 },
      { itemId: 'arrow', count: 20 },
      { itemId: 'flour', count: 6 },
      { itemId: 'wood', count: 16 }
    ]
  },
  sun: {
    id: 'sun',
    code: 2,
    tag: 'SUN',
    name: 'Sunstalker Nomads',
    garrisonRoles: ['spear', 'sword', 'sword', 'bow', 'bow', 'bow'],
    treasuryDrops: [
      { itemId: 'feather', count: 16 },
      { itemId: 'stick', count: 20 },
      { itemId: 'arrow', count: 24 },
      { itemId: 'leather', count: 8 },
      { itemId: 'rope', count: 3 }
    ]
  },
  iron: {
    id: 'iron',
    code: 3,
    tag: 'IRON',
    name: 'Ironbough Warband',
    garrisonRoles: ['spear', 'spear', 'spear', 'sword', 'sword', 'bow', 'bow', 'bow'],
    treasuryDrops: [
      { itemId: 'wood', count: 32 },
      { itemId: 'stone', count: 24 },
      { itemId: 'rope', count: 6 },
      { itemId: 'arrow', count: 24 },
      { itemId: 'coal', count: 12 },
      { itemId: 'bread', count: 4 }
    ]
  }
};

export const NPC_WEAPON_CODE: Record<NpcWeaponRole, 0 | 1 | 2 | 3> = {
  spear: 0,
  sword: 1,
  bow: 2,
  blowgun: 3
};

export interface WorldNpcEntity {
  id: number;
  campId: number | null;
  raidId: number | null;
  warbandId?: number | null;
  islandIndex?: number;
  clanId: NpcClanId;
  clanCode: 0 | 1 | 2 | 3;
  clanTag: string;
  role: NpcWeaponRole;
  roleCode: 0 | 1 | 2 | 3;
  isLeader?: boolean;
  isRoamingWarband?: boolean;
  aiActivityCode?: number;
  flankSlotIndex?: number;
  flankSlotCount?: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  kbVx: number;
  kbVy: number;
  angle: number;
  radius: number;
  homeX: number;
  homeY: number;
  patrolAngle: number;
  patrolRadius: number;
  patrolSpeed: number;
  roamTargetX?: number;
  roamTargetY?: number;
  roamWaitUntil?: number;
  roamGlanceUntil?: number;
  roamLookAngle?: number;
  roamStuckSec?: number;
  hp: number;
  maxHp: number;
  isDead: boolean;
  isMoving: boolean;
  isRaider: boolean;
  wearsTribalMask: boolean;
  spawnProtectedUntil: number;
  aggroPlayerId: string | null;
  aggroAnimalId?: number | null;
  targetTotemId: number | null;
  bowChargeStartedAt: number;
  bowReloadUntil: number;
  swingUntil: number;
  lastAttackAt: number;
  lastDamagedAt: number;
  blowgunState?: BlowgunScoutState;
  coverBushId?: number | null;
  coverBushX?: number;
  coverBushY?: number;
  avoidBushId?: number | null;
  evadeUntil?: number;
}

export interface RoamingNpcWarband {
  id: number;
  clanId: NpcClanId;
  clanCode: 0 | 1 | 2 | 3;
  clanTag: string;
  islandIndex: number;
  leaderNpcId: number;
  memberIds: number[];
  anchorX: number;
  anchorY: number;
  destX: number;
  destY: number;
  heading: number;
  state: RoamingWarbandState;
  stateUntil: number;
  targetPlayerId: string | null;
  targetAnimalId: number | null;
  probeBushId: number | null;
  probeBushX: number;
  probeBushY: number;
  nextProbeAt: number;
  lastScanAt: number;
  lastOffscreenStepAt: number;
  spawnedAt: number;
  spawnedDay: number;
  moraleBrokenUntil: number;
  isAwake: boolean;
}

export interface NpcTribeCamp {
  id: number;
  clanId: NpcClanId;
  tribeId: string;
  tribeTag: string;
  islandIndex: number;
  centerX: number;
  centerY: number;
  totemId: number;
  wallIds: number[];
  structureIds: number[];
  chestIds: number[];
  torchIds: number[];
  floorTileKeys: string[];
  npcIds: number[];
  spawnedAt: number;
  spawnedDay: number;
  expiresAt: number;
  spawnProtectedUntil: number;
  isAwake: boolean;
  lastCombatAt: number;
}

export interface ActivePlayerBaseRaid {
  id: number;
  clanId: NpcClanId;
  clanTag: string;
  clanName: string;
  targetTribeId: string;
  targetTotemId: number;
  targetX: number;
  targetY: number;
  raiderIds: number[];
  totalRaiders: number;
  startedAt: number;
  expiresAt: number;
}
