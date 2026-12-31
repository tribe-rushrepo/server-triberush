export * from './tankTypes.js';
export * from './viperTypes.js';
export * from './obsidianSpireTypes.js';
import type { TankSeatRole } from './tankTypes.js';
import type { ViperSeatRole } from './viperTypes.js';
import type { SavedBlueprintObsidianSpireItem } from './obsidianSpireTypes.js';

export type MarblePaletteId =
  | 'crimson'
  | 'sapphire'
  | 'emerald'
  | 'amber'
  | 'amethyst'
  | 'topaz'
  | 'obsidian'
  | 'citrine';

export const MARBLE_PALETTE_ORDER: readonly MarblePaletteId[] = [
  'emerald',
  'crimson',
  'sapphire',
  'amber',
  'amethyst',
  'topaz',
  'obsidian',
  'citrine'
];

export type RockSizeTier = 'S' | 'M' | 'L' | 'XL';
export type TreeKind = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
export type BushKind = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13;
export type MushroomKind = 0 | 1 | 2 | 3; // 0: red, 1: brown, 2: shiitake, 3: lions_mane
export type CropKind = 'wheat' | 'corn' | 'potato';

export interface WorldMushroomNode {
  id: number;
  kind: MushroomKind;
  x: number;
  y: number;
  scale: number;
  rotation: number;
  pickedAt: number | null;
}

export interface WorldFarmlandTile {
  key: string;
  gx: number;
  gy: number;
  ownerId: string;
  tribeId: string | null;
  cropType: CropKind | null;
  stage: 0 | 1 | 2 | 3 | null;
  stageProgressMs: number;
  daysGrown?: number;
  wateredDay?: number;
  wateredUntil: number;
  createdAt: number;
}
import type { AnimalKind, ItemId, WorldAnimalEntity } from './animalTypes.js';
export {
  ANIMAL_CODE_TO_KIND,
  ANIMAL_KIND_TO_CODE,
  type AnimalKind,
  type ItemId,
  type WorldAnimalEntity
} from './animalTypes.js';

export interface InventorySlotItem {
  itemId: ItemId;
  count: number;
  durability?: number;
}

/**
 * 5 Detailed Randomized Forest Environment Features (with Server-Authoritative Speed Multipliers):
 * 1. Forest Ponds (0.62x)
 * 2. Small Woodland Lakes (0.65x shallows / 0.50x deep center)
 * 3. Muddy Bog Patches (0.52x)
 * 4. Mossy Fallen Logs & Stumps (0.78x in mossy leaf bed, solid core)
 * 5. Dense Fern & Clover Thickets (0.82x)
 */
export interface WorldPondNode {
  id: number;
  x: number;
  y: number;
  radius: number;
  rotation: number;
  variant: 0 | 1 | 2;
}

export interface WorldLakeNode {
  id: number;
  x: number;
  y: number;
  outerRadius: number; // Shallows (0.65x speed) or Frozen Ice (1.08x)
  innerRadius: number; // Deep center (0.50x speed)
  rotation: number;
  variant: 0 | 1 | 2;
  lakeType?: 'duck' | 'crocodile' | 'frozen';
}

export interface WorldMudNode {
  id: number;
  x: number;
  y: number;
  radius: number;
  rotation: number;
  variant: 0 | 1 | 2;
}

export interface WorldFallenLogNode {
  id: number;
  x: number;
  y: number;
  coreRadius: number; // Solid core collision radius
  mossRadius: number; // Outer mossy leaf bed (0.78x speed)
  rotation: number;
  variant: 0 | 1;
}

export interface WorldFernPatchNode {
  id: number;
  x: number;
  y: number;
  radius: number; // 0.82x speed
  rotation: number;
  variant: 0 | 1 | 2;
}

export interface WorldTreeNode {
  id: number;
  kind: TreeKind;
  x: number;
  y: number;
  scale: number;
  rotation: number;
  trunkRadius: number;
  canopyRadius: number;
  hp: number;
  maxHp: number;
  logDrops: 3 | 4 | 6;
  destroyedAt: number | null;
  isSnow?: boolean;
}

export type WorldLayerKind = 'surface' | 'cave' | 'mineshaft';

export interface WorldRockNode {
  id: number;
  kind: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  sizeTier: RockSizeTier;
  x: number;
  y: number;
  radius: number;
  rotation: number;
  hasCoal: boolean;
  hasIron?: boolean;
  dropItemId: 'coal' | 'stone' | 'iron_ore';
  dropCount: number;
  bonusStoneDrops?: number;
  hp: number;
  maxHp: number;
  destroyedAt: number | null;
  isSnow?: boolean;
}

export interface WorldBushNode {
  id: number;
  kind: BushKind;
  x: number;
  y: number;
  radius: number;
  rotation: number;
  spawnsFruit: boolean;
  hasFruit: boolean;
  fruitRegrowAt: number | null;
  stickDrops: 1 | 2 | 3 | 4;
  hp: number;
  maxHp: number;
  destroyedAt: number | null;
  isSnow?: boolean;
}

export interface WorldFlowerNode {
  id: number;
  kind: 0 | 1 | 2 | 3 | 4;
  x: number;
  y: number;
  scale: number;
  rotation: number;
}

export interface WorldTallgrassLobe {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
}

export interface WorldTallgrassFieldNode {
  id: number;
  x: number;
  y: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  maxRadius: number;
  sizeClass: 'S' | 'M' | 'L';
  islandId: number;
  isSnow: boolean;
  lobes: WorldTallgrassLobe[];
}

export interface WorldGroundDrop {
  id: number;
  itemId: ItemId;
  count: number;
  x: number;
  y: number;
  originX: number;
  originY: number;
  spawnedAt: number;
  droppedByPlayer?: boolean;
  durability?: number;
  worldLayer?: WorldLayerKind;
  worldLayerInstanceId?: number;
}

export interface WorldPlacedChest {
  id: number;
  x: number;
  y: number;
  radius: number;
  variant?: 'chest' | 'barrel';
  rotationQuarter?: RotationQuarter;
  ownerId: string;
  ownerTribeId: string | null;
  signItemId?: ItemId | null;
  slots: Array<InventorySlotItem | null>;
  createdAt: number;
}

export type FloorTileKind = 'wooden_tile' | 'stone_tile';

export interface WorldFloorTile {
  id: number;
  key: string;
  gx: number;
  gy: number;
  kind: FloorTileKind;
  ownerId: string;
  tribeId: string | null;
  createdAt: number;
}

export interface WorldPlacedTorch {
  id: number;
  x: number;
  y: number;
  orientation?: WallOrientation;
  ownerId: string;
  ownerTribeId?: string | null;
  createdAt: number;
}

export * from './structuralTypes.js';
export type WallOrientation = 'h' | 'v';
export type StructureKind =
  | 'townhall_pillar'
  | 'bench_chair'
  | 'survival_tent'
  | 'windmill'
  | 'composter'
  | 'wall_gate'
  | 'water_wheel'
  | 'well_water'
  | 'haybale'
  | 'watchtower'
  | 'campfire'
  | 'cooking_pot'
  | 'furnace'
  | 'dock_hut';
export type RotationQuarter = 0 | 1 | 2 | 3;
export type WallTier = 'wood' | 'stone' | 'build' | 'build_door';
export type StationFuelKind = 'stick' | 'wood' | 'coal';

export interface WorldPirateBoat {
  id: number;
  x: number;
  y: number;
  angle: number;
  speed: number;
  angularVel: number;
  wheelAngle: number;
  hp: number;
  maxHp: number;
  ownerId: string;
  tribeId: string | null;
  helmPlayerId: string | null;
  helmShortId: number;
  createdAt: number;
  lastDamagedAt: number;
}

export interface WorldPlacedWall {
  id: number;
  x: number;
  y: number;
  orientation: WallOrientation;
  wallTier?: WallTier;
  length: number;
  thickness: number;
  hp: number;
  maxHp: number;
  ownerId: string;
  tribeId: string | null;
  createdAt: number;
  lastDamagedAt: number;
  litUntil?: number;
  lastCookAt?: number;
  cookQueue?: Partial<Record<ItemId, number>>;
  cookOutput?: Partial<Record<ItemId, number>>;
  cookActiveRawId?: ItemId | null;
  cookNextBatchAt?: number;
  millHopperWheat?: number;
  millOutputRice?: number;
  millOutputFlour?: number;
  millMode?: 'rice' | 'flour';
  millNextBatchAt?: number;
  gateOpen?: boolean;
  doorOpen?: boolean;
  buildingId?: number | null;
  hpRatio?: number;
}

export interface WorldPlacedStructure {
  id: number;
  kind: StructureKind;
  x: number;
  y: number;
  tilesW: number;
  tilesH: number;
  rotationQuarter: RotationQuarter;
  hp: number;
  maxHp: number;
  ownerId: string;
  tribeId: string | null;
  createdAt: number;
  lastDamagedAt: number;
  litUntil?: number;
  fuelItemId?: StationFuelKind | null;
  fuelBurnCapMs?: number;
  lastCookAt?: number;
  cookQueue?: Partial<Record<ItemId, number>>;
  cookOutput?: Partial<Record<ItemId, number>>;
  cookActiveRawId?: ItemId | null;
  cookNextBatchAt?: number;
  furnaceOreCount?: number;
  furnaceIngotCount?: number;
  furnaceNextBatchAt?: number;
  composterQueue?: number;
  composterTarget?: 'corn_seed' | 'potato_seed';
  composterOutput?: Partial<Record<'corn_seed' | 'potato_seed', number>>;
  composterNextBatchAt?: number;
  millHopperWheat?: number;
  millOutputRice?: number;
  millOutputFlour?: number;
  millMode?: 'rice' | 'flour';
  millNextBatchAt?: number;
  gateOpen?: boolean;
  doorOpen?: boolean;
  buildingId?: number | null;
  hpRatio?: number;
}

export type TotemHuntCounts = Partial<Record<AnimalKind, number>>;

export interface WorldPlacedTotem {
  id: number;
  kind?: 'totem' | 'banner';
  tribeId: string | null;
  tribeTag: string;
  tribeName: string;
  ownerId: string;
  x: number;
  y: number;
  claimX?: number;
  claimY?: number;
  radius: number;
  level: number;
  sizeTiles: number;
  hp: number;
  maxHp: number;
  huntCounts: Record<AnimalKind, number>;
  createdAt: number;
  lastDamagedAt: number;
  dormantOwnerId?: string | null;
  dormantExpiresAt?: number | null;
  isNpcTribe?: boolean;
  npcClanId?: 'fang' | 'ward' | 'sun' | 'iron';
  spawnProtectedUntil?: number;
  isHidden?: boolean;
}

export interface BrokenTotemCollapseZone {
  id: number;
  tribeId: string;
  tribeTag: string;
  ownerId: string;
  x: number;
  y: number;
  sizeTiles: number;
  expiresAt: number;
}

export interface LeaderboardEntry {
  rank: number;
  shortId: number;
  username: string;
  tribeTag: string | null;
  kills: number;
}

export interface WatchtowerRadarBlip {
  shortId: number; x: number; y: number; tribeTag: string | null;
}

export interface TribeMemberPositionBlip {
  shortId: number; username: string; x: number; y: number; colorIndex: number;
}

export interface SavedBlueprintWallItem {
  dx: number;
  dy: number;
  orientation: WallOrientation;
  wallTier?: WallTier;
  length?: number;
  doorOpen?: boolean;
  hpRatio?: number;
  hp?: number;
}

export interface SavedBlueprintStructureItem {
  kind: StructureKind;
  dx: number;
  dy: number;
  rotationQuarter: RotationQuarter;
  hp?: number;
}

export interface SavedBlueprintPointItem {
  dx: number;
  dy: number;
  orientation?: WallOrientation;
}

export interface SavedBlueprintChestItem {
  dx: number;
  dy: number;
  variant?: 'chest' | 'barrel';
  rotationQuarter?: RotationQuarter;
  signItemId?: ItemId | null;
  items?: Array<[number, ItemId, number] | [number, ItemId, number, number]>; // Sparse [slotIndex, itemId, count, optionalDurability]
}

export interface SavedBlueprintFloorTileItem {
  dx: number;
  dy: number;
  kind: FloorTileKind;
}

export type BlueprintStoredBuilds = Record<string, number>;
export type BlueprintPlacementMode = 'stored' | 'craft';
export type BlueprintTargetKind = 'wall' | 'structure' | 'chest' | 'torch' | 'totem' | 'boat' | 'floor_tile';

export interface SavedBlueprintFarmlandItem {
  dx: number;
  dy: number;
  cropType?: CropKind | null;
  stage?: 0 | 1 | 2 | 3 | null;
  stageProgressMs?: number;
  daysGrown?: number;
  wateredRemainingMs?: number;
}

export interface SavedBaseBlueprintSlot {
  ownerId: string;
  tribeId?: string;
  totemLevel: number;
  sizeTiles: number;
  totemDx?: number;
  totemDy?: number;
  totemHp?: number;
  huntCounts: Record<AnimalKind, number>;
  walls: SavedBlueprintWallItem[];
  structures: SavedBlueprintStructureItem[];
  chests: SavedBlueprintChestItem[];
  torches: SavedBlueprintPointItem[];
  farmland?: SavedBlueprintFarmlandItem[];
  floorTiles?: SavedBlueprintFloorTileItem[];
  obsidianSpires?: SavedBlueprintObsidianSpireItem[];
  savedAt: number;
}

export type TribeVisibility = 'public' | 'private';

export type TribeRole =
  | 'high_chief'
  | 'chief'
  | 'chieftain'
  | 'council'
  | 'elder'
  | 'member';

export interface TribeMemberRecord {
  playerId: string;
  username: string;
  role: TribeRole;
  colorIndex: number;
  joinedAt: number;
  lastSeenAt: number;
  online?: boolean;
  shortId?: number;
  leaveRequestedAt?: number | null;
}

export interface TribeJoinRequest {
  playerId: string;
  username: string;
  requestedAt: number;
}

export interface TribeLeaveRequest {
  playerId: string;
  username: string;
  requestedAt: number;
}

export interface TribeSummary {
  id: string;
  name: string;
  tag: string;
  visibility: TribeVisibility;
  leaderId: string;
  leaderName: string;
  memberCount: number;
  maxMembers: number;
  memberIds: string[];
  memberShortIds: number[];
  builderIds: string[];
  members: TribeMemberRecord[];
  pendingRequests?: TribeJoinRequest[];
  pendingLeaveRequests?: TribeLeaveRequest[];
  renameCooldownUntil?: number;
  visibilityCooldownUntil?: number;
}

export type DayPhaseName = 'DAYTIME' | 'SUNSET' | 'NIGHTTIME' | 'SUNRISE';

export interface DayCycleSnapshot {
  dayNumber: number;
  tickInDay: number;
  phase: DayPhaseName;
  moonPhaseIndex: number;
}

export interface PlayerProfileData {
  id: string;
  username: string;
  elo: number;
  earnedTitle?: string | null;
  isAdmin: boolean;
  hasFrostPolearm?: boolean;
  canUseAdminCmds?: boolean;
  hasLimitless?: boolean; hasSkyWalk?: boolean;
  hasAdminKitsuneMask?: boolean;
  hasAdminBarrettM82?: boolean;
  hasDeerFriendGrant?: boolean;
  hasAdminTank?: boolean; hasAdminViper?: boolean;
  hasAdminMagmaSpire?: boolean; hasAdminElectricSpire?: boolean;
  isBanned: boolean;
  banReason?: string | null;
}

export interface QueuedPlayerInput {
  moveX: number;
  moveY: number;
  isSprinting: boolean;
  dt: number;
  seq: number;
}

export interface ActiveWorldPlayer {
  id: string;
  shortId: number;
  username: string;
  elo: number;
  title: string | null;
  isAdmin: boolean;
  hasFrostPolearm?: boolean;
  canUseAdminCmds?: boolean;
  hasLimitless?: boolean; hasSkyWalk?: boolean;
  hasAdminKitsuneMask?: boolean;
  hasAdminBarrettM82?: boolean;
  hasDeerFriendGrant?: boolean;
  hasAdminTank?: boolean; hasAdminViper?: boolean;
  hasAdminMagmaSpire?: boolean; hasAdminElectricSpire?: boolean;
  equippedMaskId?: string | null;
  skyWalk?: import('../world/handlers/admin/AdminSkyWalkHandler.js').SkyWalkState;
  limitlessActive?: boolean;
  infinityActive?: boolean;
  limitlessCastLockUntil?: number;
  limitlessBasicCombo?: number;
  limitlessLastBasicAt?: number;
  domainParalyzedUntil?: number;
  domainDamageAmpUntil?: number;
  polearmStanceActive?: boolean;
  polearmComboStage?: number;
  polearmLastAttackEndAt?: number;
  colorIndex: number;
  color: MarblePaletteId;
  tribeId: string | null;
  tribeTag: string | null;
  x: number;
  y: number;
  vx: number;
  vy: number;
  iceVx?: number; // Slippery ice glide momentum X
  iceVy?: number; // Slippery ice glide momentum Y
  kbVx: number; // Knockback velocity X
  kbVy: number; // Knockback velocity Y
  moveX: number;
  moveY: number;
  pendingInputSeq?: number;
  lastProcessedInputSeq?: number;
  inputQueue?: QueuedPlayerInput[];
  inputTimeCredit?: number;
  moveDtWindowStart?: number;
  moveDtConsumedInWindow?: number;
  usesTimedInputs?: boolean;
  lastActiveTimedMoveAt?: number;
  isSprinting: boolean;
  isExhausted: boolean;
  lastSprintAt: number;
  angle: number;
  activeSlot: number;
  unlockedSlots: number;
  hasBackpack: boolean;
  hasQuiver?: boolean;
  quiverSlots?: [InventorySlotItem | null, InventorySlotItem | null];
  bowChargeStartedAt?: number;
  bowReloadUntil?: number;
  bowLastFiredAt?: number;
  m82Ammo?: number;
  m82LastShotAt?: number;
  grabbedByAnimalId?: number | null; lastGrabStruggleAt?: number;
  grabImmunityUntil?: number;
  venomUntil?: number; venomNextTickAt?: number; venomSourceName?: string | null; venomTickDamage?: number; venomTickIntervalMs?: number;
  electrifiedUntil?: number; electrifiedNextTickAt?: number;
  m82ReloadingUntil?: number;
  inventory: Array<InventorySlotItem | null>;
  hp: number;
  maxHp: number;
  stamina: number;
  maxStamina: number;
  hunger: number;
  maxHunger: number;
  lastStarveTickAt: number;
  lastHearthHealAt: number;
  lastDamagedAt: number;
  spawnProtectedUntil: number;
  combatUntil: number;
  homeHutId: number | null;
  score: number;
  animalKills: number;
  pvpKills: number;
  structuresBuilt: number;
  lastBlueprintDeployAt: number;
  hasLoadedBaseThisSession?: boolean;
  isDead: boolean;
  diedAt: number;
  killedByText: string | null;
  swingHand: 0 | 1;
  swingUntil: number;
  lastSwingAt: number;
  lastEatAt?: number;
  lastChatAt: number;
  joinedAt: number;
  inventoryDirty?: boolean;
  lastInventorySavedAt?: number;
  urgentInventorySaveAt?: number;
  aboardBoatId?: number | null; boatLocalX?: number; boatLocalY?: number;
  aboardTankId?: number | null; aboardTankSeat?: TankSeatRole | null;
  aboardViperId?: number | null; aboardViperSeat?: ViperSeatRole | null; isAirborneInViper?: boolean;
  lastUrchinPrickAt?: number; waterBucketCharges?: number; lastHoeAt?: number;
  seatedBenchId?: number | null; seatedSeatIdx?: 0 | 1;
  worldLayer?: WorldLayerKind; worldLayerInstanceId?: number;
  surfaceReturnX?: number; surfaceReturnY?: number; undergroundPortalCooldownUntil?: number;
}
