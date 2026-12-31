import { z } from 'zod';

export const JoinWorldSchema = z.object({
  type: z.literal('JOIN_WORLD'),
  colorIndex: z.number().int().min(0).max(7).optional()
});

export const LeaveWorldSchema = z.object({
  type: z.literal('LEAVE_WORLD'),
  closeSocket: z.boolean().optional()
});

export const InputStateSchema = z.object({
  type: z.literal('INPUT_STATE'),
  moveX: z.number().min(-1).max(1),
  moveY: z.number().min(-1).max(1),
  angle: z.number().min(-Math.PI * 2).max(Math.PI * 2),
  sprint: z.boolean().optional(),
  seq: z.number().int().min(0).max(65535).optional(),
  dt: z.number().min(0).max(0.15).optional()
});

export const SwingSchema = z.object({
  type: z.literal('SWING'),
  angle: z.number().min(-Math.PI * 2).max(Math.PI * 2).optional()
});

export const SelectSlotSchema = z.object({
  type: z.literal('SELECT_SLOT'),
  slot: z.number().int().min(0).max(7)
});

export const PickupOrHarvestSchema = z.object({
  type: z.literal('PICKUP_OR_HARVEST')
});

export const DropHeldItemSchema = z.object({
  type: z.literal('DROP_ITEM'),
  dropAll: z.boolean().optional(),
  count: z.number().int().min(1).max(32).optional(),
  source: z.enum(['inventory', 'chest', 'quiver']).optional(),
  slot: z.number().int().min(0).max(31).optional(),
  chestId: z.number().int().positive().optional()
});

export const MoveSlotSchema = z.object({
  type: z.literal('MOVE_SLOT'),
  fromSource: z.enum(['inventory', 'chest', 'quiver', 'cosmetic_head']),
  fromSlot: z.number().int().min(0).max(31),
  toSource: z.enum(['inventory', 'chest', 'quiver', 'cosmetic_head']),
  toSlot: z.number().int().min(0).max(31),
  chestId: z.number().int().positive().optional()
});

export const EquipCosmeticSchema = z.object({
  type: z.literal('EQUIP_COSMETIC'),
  slotIndex: z.number().int().min(0).max(31).optional(),
  itemId: z.string().trim().min(1).max(64).regex(/^[a-z0-9_]+$/).optional()
});

export const UnequipCosmeticSchema = z.object({
  type: z.literal('UNEQUIP_COSMETIC'),
  slot: z.literal('head')
});

export const BowActionSchema = z.object({
  type: z.literal('BOW_ACTION'),
  action: z.enum(['start', 'release', 'cancel']),
  angle: z.number().min(-Math.PI * 2).max(Math.PI * 2).optional()
});

/**
 * Data-driven crafting packet validation: accepts any valid item slug (1..64 chars)
 * and delegates authoritative O(1) verification to RECIPE_BY_ID in WorldRoom.
 * Scales seamlessly to 100-500+ items without maintaining a hardcoded enum list.
 */
export const CraftItemSchema = z.object({
  type: z.literal('CRAFT_ITEM'),
  itemId: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9_]+$/, 'Invalid item identifier format.'),
  count: z.number().int().min(1).max(64).optional()
});

export const UseOrPlaceItemSchema = z.object({
  type: z.literal('USE_ITEM'),
  targetX: z.number().finite().optional(),
  targetY: z.number().finite().optional(),
  orientation: z.enum(['h', 'v']).optional(),
  rotationQuarter: z.number().int().min(0).max(3).optional()
});

export const UpgradeTotemSchema = z.object({
  type: z.literal('UPGRADE_TOTEM'),
  totemId: z.number().int().positive()
});

export const RemoveTotemSchema = z.object({
  type: z.literal('REMOVE_TOTEM'),
  totemId: z.number().int().positive()
});

export const SaveBlueprintBuildSchema = z.object({
  type: z.literal('SAVE_BLUEPRINT_BUILD')
});

export const LoadBlueprintBuildSchema = z.object({
  type: z.literal('LOAD_BLUEPRINT_BUILD'),
  targetX: z.number().finite(),
  targetY: z.number().finite()
});

export const BlueprintPlaceBuildSchema = z.object({
  type: z.literal('BLUEPRINT_PLACE_BUILD'),
  itemId: z.enum([
    'tribe_totem',
    'pole_banner',
    'wooden_wall',
    'wooden_wall_1x1',
    'stone_wall',
    'stone_wall_1x1',
    'build_wall_2x2',
    'build_wall_1x1',
    'wall_door_2x2',
    'wall_door',
    'townhall_pillar',
    'wall_gate',
    'campfire',
    'cooking_pot',
    'furnace',
    'wooden_chest',
    'storage_barrel',
    'torch',
    'bench_chair',
    'survival_tent',
    'wooden_tile',
    'stone_tile',
    'windmill',
    'composter',
    'water_wheel',
    'well_water',
    'watchtower',
    'dock_hut',
    'pirate_boat',
    'm1_abrams_tank',
    'ah1z_viper',
    'admin_magma_spire',
    'admin_electric_spire'
  ]),
  targetX: z.number().finite(),
  targetY: z.number().finite(),
  orientation: z.enum(['h', 'v']).optional(),
  rotationQuarter: z.number().int().min(0).max(3).optional(),
  placementMode: z.enum(['stored', 'craft']).optional()
});

export const InteractBoatSchema = z.object({
  type: z.literal('INTERACT_BOAT'),
  boatId: z.number().int().positive(),
  action: z.enum(['ladder', 'wheel'])
});

export const FeedStructureSchema = z.object({
  type: z.literal('FEED_STRUCTURE'),
  structureId: z.number().int().positive(),
  fuelType: z.enum(['wood', 'stick', 'coal']).optional(),
  count: z.number().int().min(1).max(32).optional()
});

export const CookMeatSchema = z.object({
  type: z.literal('COOK_MEAT'),
  structureId: z.number().int().positive(),
  rawItemId: z.enum([
    'raw_pork',
    'raw_beef',
    'raw_chicken',
    'raw_duck',
    'raw_mutton',
    'raw_crab',
    'grain_rice',
    'corn',
    'potato',
    'flour'
  ]),
  cookAll: z.boolean().optional(),
  count: z.number().int().min(1).max(32).optional()
});

export const CollectCookedSchema = z.object({
  type: z.literal('COLLECT_COOKED'),
  structureId: z.number().int().positive(),
  cookedItemId: z.string().min(1).max(40).optional()
});

export const FurnaceActionSchema = z.object({
  type: z.literal('FURNACE_ACTION'),
  structureId: z.number().int().positive(),
  action: z.enum(['load_ore', 'add_fuel', 'collect']),
  fuelType: z.enum(['stick', 'wood', 'coal']).optional(),
  count: z.number().int().min(1).max(32).optional()
});

export const WallHammerActionSchema = z.object({
  type: z.literal('WALL_HAMMER_ACTION'),
  wallId: z.number().int().positive()
});

export const BlueprintRemoveEntitySchema = z.object({
  type: z.literal('BLUEPRINT_REMOVE_ENTITY'),
  targetKind: z.enum(['wall', 'structure', 'chest', 'torch', 'totem', 'boat', 'floor_tile']),
  targetId: z.number().int().positive()
});

export const BlueprintRetrieveBoatSchema = z.object({
  type: z.literal('BLUEPRINT_RETRIEVE_BOAT')
});

export const BlueprintRotateEntitySchema = z.object({
  type: z.literal('BLUEPRINT_ROTATE_ENTITY'),
  targetKind: z.enum(['wall', 'structure', 'chest', 'torch']),
  targetId: z.number().int().positive()
});

export const BlueprintMoveEntitySchema = z.object({
  type: z.literal('BLUEPRINT_MOVE_ENTITY'),
  targetKind: z.enum(['wall', 'structure', 'chest', 'torch', 'totem']),
  targetId: z.number().int().positive(),
  targetX: z.number().finite(),
  targetY: z.number().finite(),
  orientation: z.enum(['h', 'v']).optional(),
  rotationQuarter: z.number().int().min(0).max(3).optional()
});

export const PoleBannerMovePostSchema = z.object({
  type: z.literal('POLE_BANNER_MOVE_POST'),
  totemId: z.number().int().positive(),
  targetX: z.number().finite(),
  targetY: z.number().finite()
});

export const PoleBannerMoveBuildingSchema = z.object({
  type: z.literal('POLE_BANNER_MOVE_BUILDING'),
  totemId: z.number().int().positive(),
  targetX: z.number().finite(),
  targetY: z.number().finite()
});

export const PoleBannerToggleVisibilitySchema = z.object({
  type: z.literal('POLE_BANNER_TOGGLE_VISIBILITY'),
  totemId: z.number().int().positive(),
  hidden: z.boolean().optional()
});

export const EquipItemSchema = z.object({
  type: z.literal('EQUIP_ITEM'),
  slot: z.number().int().min(0).max(7).optional()
});

export const OpenChestSchema = z.object({
  type: z.literal('OPEN_CHEST'),
  chestId: z.number().int().positive()
});

export const SetChestSignSchema = z.object({
  type: z.literal('SET_CHEST_SIGN'),
  chestId: z.number().int().positive(),
  itemId: z.string().trim().min(1).max(64).nullable()
});

export const RespawnSchema = z.object({
  type: z.literal('RESPAWN')
});

export const SetRespawnTentSchema = z.object({
  type: z.literal('SET_RESPAWN_TENT'),
  structureId: z.number().int().positive()
});

export const CreateTribeSchema = z.object({
  type: z.literal('TRIBE_CREATE'),
  name: z.string().trim().min(2).max(20),
  tag: z.string().trim().length(4),
  visibility: z.enum(['public', 'private']).optional()
});

export const RenameTribeSchema = z.object({
  type: z.literal('TRIBE_RENAME'),
  name: z.string().trim().min(2).max(20),
  tag: z.string().trim().length(4)
});

export const SetTribeVisibilitySchema = z.object({
  type: z.literal('TRIBE_SET_VISIBILITY'),
  visibility: z.enum(['public', 'private'])
});

export const RespondTribeRequestSchema = z.object({
  type: z.literal('TRIBE_RESPOND_REQUEST'),
  targetPlayerId: z.string().trim().min(1).max(128),
  accept: z.boolean()
});

export const RespondTribeLeaveSchema = z.object({
  type: z.literal('TRIBE_RESPOND_LEAVE'),
  targetPlayerId: z.string().trim().min(1).max(128),
  accept: z.boolean()
});

export const JoinTribeSchema = z.object({
  type: z.literal('TRIBE_JOIN'),
  tribeId: z.string().trim().min(1).max(64)
});

export const LeaveTribeSchema = z.object({
  type: z.literal('TRIBE_LEAVE')
});

export const DisbandTribeSchema = z.object({
  type: z.literal('TRIBE_DISBAND')
});

export const KickTribeMemberSchema = z.object({
  type: z.literal('TRIBE_KICK'),
  targetPlayerId: z.string().trim().min(1).max(128)
});

export const SetTribeBuildPermissionSchema = z.object({
  type: z.literal('TRIBE_SET_BUILD_PERMISSION'),
  targetPlayerId: z.string().trim().min(1).max(128),
  allowed: z.boolean()
});

export const SetTribeMemberRolesSchema = z.object({
  type: z.literal('TRIBE_SET_ROLES'),
  updates: z
    .array(
      z.object({
        targetPlayerId: z.string().trim().min(1).max(128),
        role: z.enum(['high_chief', 'chieftain', 'council', 'elder', 'member'])
      })
    )
    .min(1)
    .max(15)
});

export const ChatMessageSchema = z.object({
  type: z.literal('CHAT_MESSAGE'),
  text: z.string().trim().min(1).max(80)
});

export const PingSchema = z.object({
  type: z.literal('PING')
});

export const UseJsonSnapshotsSchema = z.object({
  type: z.literal('USE_JSON_SNAPSHOTS'),
  enabled: z.boolean().optional()
});

export const AdminTogglePolearmSchema = z.object({
  type: z.literal('ADMIN_TOGGLE_POLEARM'),
  active: z.boolean().optional()
});

export const SkyWalkToggleSchema = z.object({
  type: z.literal('SKY_WALK_TOGGLE'),
  active: z.boolean()
}).strict();

export const LimitlessToggleSchema = z.object({
  type: z.literal('LIMITLESS_TOGGLE'),
  active: z.boolean().optional()
});

export const LimitlessCastSchema = z.object({
  type: z.literal('LIMITLESS_CAST'),
  ability: z.enum(['blue', 'red', 'purple', 'infinity', 'domain']),
  angle: z.number().min(-Math.PI * 2).max(Math.PI * 2).optional(),
  targetX: z.number().finite().optional(),
  targetY: z.number().finite().optional()
});

export const LimitlessBlueSteerSchema = z.object({
  type: z.literal('LIMITLESS_BLUE_STEER'),
  targetX: z.number().finite(),
  targetY: z.number().finite()
});

export const LimitlessRedFlashSchema = z.object({
  type: z.literal('LIMITLESS_RED_FLASH'),
  targetKind: z.enum(['player', 'animal']),
  targetId: z.number().int().positive()
});

export const M82FireSchema = z.object({
  type: z.literal('M82_FIRE'),
  angle: z.number().min(-Math.PI * 2).max(Math.PI * 2).optional(),
  isAds: z.boolean().optional()
});

export const M82ReloadSchema = z.object({
  type: z.literal('M82_RELOAD')
});

export const GrabStruggleSchema = z.object({
  type: z.literal('GRAB_STRUGGLE')
});

export const FarmHarvestSchema = z.object({
  type: z.literal('FARM_HARVEST'),
  targetX: z.number().finite(),
  targetY: z.number().finite()
});

export const WindmillActionSchema = z.object({
  type: z.literal('WINDMILL_ACTION'),
  structureId: z.number().int().positive(),
  action: z.enum(['load_2', 'load_3', 'load_all', 'load_qty', 'collect', 'collect_flour', 'set_mode_rice', 'set_mode_flour']),
  count: z.number().int().min(1).max(32).optional()
});

export const ComposterConvertSchema = z.object({
  type: z.literal('COMPOSTER_CONVERT'),
  structureId: z.number().int().positive(),
  targetSeed: z.enum(['corn_seed', 'potato_seed']),
  convertAll: z.boolean().optional(),
  count: z.number().int().min(1).max(32).optional(),
  action: z.enum(['convert', 'load', 'collect']).optional()
});

export const ToggleWallGateSchema = z.object({
  type: z.literal('TOGGLE_WALL_GATE'),
  structureId: z.number().int().positive()
});

export const ToggleWallDoorSchema = z.object({
  type: z.literal('TOGGLE_WALL_DOOR'),
  wallId: z.number().int().positive()
});

export const SitBenchSchema = z.object({
  type: z.literal('SIT_BENCH'),
  structureId: z.number().int().positive()
});

export const UndergroundPortalSchema = z.object({
  type: z.literal('UNDERGROUND_PORTAL'),
  action: z.enum(['enter_cave', 'exit_cave', 'enter_mineshaft', 'exit_mineshaft']),
  portalId: z.number().int().nonnegative().optional()
});

export const TankInteractSchema = z.object({
  type: z.literal('TANK_INTERACT'),
  tankId: z.number().int().min(0),
  action: z.enum(['board_driver', 'board_gunner', 'board_auto', 'exit', 'toggle_lights', 'eject_gunner', 'recall'])
});

export const TankInputSchema = z.object({
  type: z.literal('TANK_INPUT'),
  throttle: z.number().finite().min(-1).max(1).optional(),
  steer: z.number().finite().min(-1).max(1).optional(),
  aimAngle: z.number().finite().min(-Math.PI * 2).max(Math.PI * 2).optional(),
  coaxHeld: z.boolean().optional(),
  gunnerFireHeld: z.boolean().optional()
});

export const TankFireSchema = z.object({
  type: z.literal('TANK_FIRE'),
  action: z.enum(['cannon', 'coax_start', 'coax_stop', '50cal_start', '50cal_stop', '50cal_reload']),
  aimAngle: z.number().finite().min(-Math.PI * 2).max(Math.PI * 2).optional(),
  targetDist: z.number().finite().min(0).max(2000).optional()
});

export const ViperInteractSchema = z.object({
  type: z.literal('VIPER_INTERACT'),
  viperId: z.number().int().min(0),
  action: z.enum(['board_pilot', 'board_gunner', 'board_auto', 'exit', 'toggle_engine', 'eject_gunner', 'recall'])
});

export const ViperInputSchema = z.object({
  type: z.literal('VIPER_INPUT'),
  moveForward: z.number().finite().min(-1).max(1).optional(),
  strafe: z.number().finite().min(-1).max(1).optional(),
  yaw: z.number().finite().min(-1).max(1).optional(),
  lift: z.number().finite().min(-1).max(1).optional(),
  boost: z.boolean().optional(),
  aimAngle: z.number().finite().min(-Math.PI * 2).max(Math.PI * 2).optional(),
  targetX: z.number().finite().optional(),
  targetY: z.number().finite().optional(),
  m197Held: z.boolean().optional()
});

export const ViperFireSchema = z.object({
  type: z.literal('VIPER_FIRE'),
  action: z.enum(['m197_start', 'm197_stop', 'missile', 'rearm', 'switch_missile']),
  missileKind: z.enum(['hellfire', 'sidewinder']).optional(),
  aimAngle: z.number().finite().min(-Math.PI * 2).max(Math.PI * 2).optional(),
  targetX: z.number().finite().optional(),
  targetY: z.number().finite().optional()
});

export const ClientMessageSchema = z.discriminatedUnion('type', [
  JoinWorldSchema,
  LeaveWorldSchema,
  InputStateSchema,
  SwingSchema,
  z.object({ type: z.literal('POLEARM_CAST'), kind: z.enum(['guard', 'lance', 'burst']), angle: z.number().finite() }),
  SelectSlotSchema,
  PickupOrHarvestSchema,
  DropHeldItemSchema,
  MoveSlotSchema,
  CraftItemSchema,
  UseOrPlaceItemSchema,
  UpgradeTotemSchema,
  RemoveTotemSchema,
  SaveBlueprintBuildSchema,
  LoadBlueprintBuildSchema,
  BlueprintPlaceBuildSchema,
  InteractBoatSchema,
  FeedStructureSchema,
  CookMeatSchema,
  CollectCookedSchema,
  FurnaceActionSchema,
  WallHammerActionSchema,
  BlueprintRemoveEntitySchema,
  BlueprintRetrieveBoatSchema,
  BlueprintRotateEntitySchema,
  BlueprintMoveEntitySchema,
  PoleBannerMovePostSchema,
  PoleBannerMoveBuildingSchema,
  PoleBannerToggleVisibilitySchema,
  EquipItemSchema,
  OpenChestSchema,
  SetChestSignSchema,
  RespawnSchema,
  SetRespawnTentSchema,
  CreateTribeSchema,
  RenameTribeSchema,
  SetTribeVisibilitySchema,
  RespondTribeRequestSchema,
  RespondTribeLeaveSchema,
  JoinTribeSchema,
  LeaveTribeSchema,
  DisbandTribeSchema,
  KickTribeMemberSchema,
  SetTribeBuildPermissionSchema,
  SetTribeMemberRolesSchema,
  ChatMessageSchema,
  PingSchema,
  UseJsonSnapshotsSchema,
  AdminTogglePolearmSchema,
  SkyWalkToggleSchema,
  LimitlessToggleSchema,
  LimitlessCastSchema,
  LimitlessBlueSteerSchema,
  LimitlessRedFlashSchema,
  FarmHarvestSchema,
  WindmillActionSchema,
  ComposterConvertSchema,
  ToggleWallGateSchema,
  ToggleWallDoorSchema,
  SitBenchSchema,
  BowActionSchema,
  EquipCosmeticSchema,
  UnequipCosmeticSchema,
  M82FireSchema,
  M82ReloadSchema,
  GrabStruggleSchema,
  UndergroundPortalSchema,
  TankInteractSchema,
  TankInputSchema,
  TankFireSchema,
  ViperInteractSchema,
  ViperInputSchema,
  ViperFireSchema
]);

export type ClientMessage = z.infer<typeof ClientMessageSchema>;

export const SsoExchangeSchema = z
  .object({
    code: z.string().trim().min(16).max(256).optional(),
    hubToken: z.string().trim().min(20).max(2048).optional()
  })
  .refine((v) => Boolean(v.code || v.hubToken), {
    message: 'Either SSO code or Hub token is required.'
  });
