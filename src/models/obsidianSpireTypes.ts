export const MAGMA_SPIRE_GRANT_KEY = 'defense_magma_spire';
export const ELECTRIC_SPIRE_GRANT_KEY = 'defense_electric_spire';

export const MAGMA_SPIRE_ITEM_ID = 'admin_magma_spire';
export const ELECTRIC_SPIRE_ITEM_ID = 'admin_electric_spire';

export const OBSIDIAN_SPIRE_MAX_HP = 50000;
export const OBSIDIAN_SPIRE_MAX_PER_ADMIN = 4;
export const OBSIDIAN_SPIRE_HALF_EXTENT = 64; // 2x2 tiles = 128x128px

// 32x32 tiles circular detection (2048px diameter = 1024px radius, larger than 30x30 Tribe square)
export const OBSIDIAN_SPIRE_DETECT_RADIUS = 1024;
export const OBSIDIAN_SPIRE_CHASE_LOCK_RADIUS = 1320;
export const OBSIDIAN_SPIRE_MIN_RANGE = 42;

export const MAGMA_SPIRE_MAX_TARGETS = 3;
export const MAGMA_SPIRE_BLAST_RADIUS = 310;
export const MAGMA_SPIRE_CENTER_DAMAGE = 165;
export const MAGMA_SPIRE_EDGE_DAMAGE = 85;
export const MAGMA_SPIRE_OPEN_MS = 950;
export const MAGMA_SPIRE_CHARGE_MS = 780;
export const MAGMA_SPIRE_SHOT_STAGGER_MS = 310;
export const MAGMA_SPIRE_SHELL_UP_MS = 480;
export const MAGMA_SPIRE_SHELL_DOWN_MS = 520;
export const MAGMA_SPIRE_CLOSE_MS = 900;
export const MAGMA_SPIRE_RELOAD_MS = 4200;

export const ELECTRIC_SPIRE_MAX_TARGETS = 5;
export const ELECTRIC_SPIRE_STRIKE_RADIUS = 160;
export const ELECTRIC_SPIRE_STRIKE_DAMAGE = 55;
export const ELECTRIC_SPIRE_OPEN_MS = 680;
export const ELECTRIC_SPIRE_CHARGE_MS = 420;
export const ELECTRIC_SPIRE_SHOT_STAGGER_MS = 95;
export const ELECTRIC_SPIRE_CLOSE_MS = 850;
export const ELECTRIC_SPIRE_RELOAD_MS = 3500;
export const ELECTRIC_LIGHTNING_PATTERN_COUNT = 6;

export const ELECTRIFIED_DURATION_MS = 120_000; // 2 minutes
export const ELECTRIFIED_TICK_MS = 1000;
export const ELECTRIFIED_TICK_DAMAGE = 10;

/**
 * Only hostile predator animals capable of hurting players are valid targets/victims.
 * All peaceful wildlife (pig, cow, sheep, deer, rabbit, arctic_fox, horse, birds, etc.) are strictly untouched.
 */
export const HOSTILE_PREDATOR_ANIMAL_KINDS: ReadonlySet<string> = new Set([
  'wolf',
  'lion',
  'bear',
  'tiger',
  'panther',
  'crocodile',
  'cobra',
  'polar_bear',
  'snow_leopard',
  'wolverine',
  'ant_swarm',
  'shark',
  'urchin'
]);

export type ObsidianSpireVariant = 'magma' | 'electric';
export type ObsidianSpireStage =
  | 'standby'
  | 'opening'
  | 'charging'
  | 'firing'
  | 'closing'
  | 'reloading';

export interface SpireTargetLock {
  entityKind: 'player' | 'npc' | 'animal';
  entityId: string | number;
  x: number;
  y: number;
  hit: boolean;
}

export interface ActiveMagmaShell {
  id: number;
  spireId: number;
  targetIdx: number;
  entityKind: 'player' | 'npc' | 'animal';
  entityId: string | number;
  phase: 'up' | 'down';
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  phaseStartedAt: number;
  phaseDurationMs: number;
}

export interface WorldPlacedObsidianSpire {
  id: number;
  variant: ObsidianSpireVariant;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  ownerId: string;
  ownerUsername: string;
  tribeId: string | null;
  tribeTag: string | null;
  stage: ObsidianSpireStage;
  stageStartedAt: number;
  stageEndsAt: number;
  targets: SpireTargetLock[];
  salvoFired: number;
  nextShotAt: number;
  lastPatternIdx: number;
  lastSyncAt: number;
  lastDamagedAt: number;
  createdAt: number;
}

export interface SavedBlueprintObsidianSpireItem {
  variant: ObsidianSpireVariant;
  dx: number;
  dy: number;
  hp?: number;
  ownerId: string;
  ownerUsername?: string;
}

export interface SerializedWorldObsidianSpire {
  id: number;
  variant: ObsidianSpireVariant;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  ownerId: string;
  tribeId: string | null;
  tribeTag: string | null;
  stage: ObsidianSpireStage;
  stageElapsedMs: number;
  stageDurationMs: number;
  targets: Array<{ x: number; y: number; hit: boolean }>;
  salvoFired: number;
}
