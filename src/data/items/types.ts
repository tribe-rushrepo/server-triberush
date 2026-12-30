export type ItemCategory =
  | 'Resources'
  | 'Tools'
  | 'Weapons'
  | 'Food'
  | 'Build'
  | 'Gear';

export type HandAnimationStyle =
  | 'bare_hands'
  | 'heavy_swing'
  | 'slash'
  | 'spear_thrust'
  | 'bow_draw'
  | 'barrett_m82'
  | 'held_item';

export type ToolTrailTheme = 'wood' | 'stone' | 'blade' | 'spear' | 'default';

export interface ItemCombatConfig {
  cooldownMs: number;
  durationMs: number;
  reach: number;
  treeDmg: number;
  bushDmg: number;
  rockDmg: number;
  combatDmg: number;
  knockback: number;
}

export interface ItemRecipeConfig {
  costs: Array<{ itemId: string; count: number }>;
  outputCount: number;
  station?: 'hand' | 'workbench';
}

export interface ItemPlaceableConfig {
  kind:
    | 'chest'
    | 'torch'
    | 'wall'
    | 'wall_gate'
    | 'totem'
    | 'pole_banner'
    | 'townhall_pillar'
    | 'bench_chair'
    | 'survival_tent'
    | 'floor_tile'
    | 'windmill'
    | 'composter'
    | 'water_wheel'
    | 'well_water'
    | 'haybale'
    | 'watchtower'
    | 'campfire'
    | 'cooking_pot'
    | 'furnace'
    | 'dock_hut'
    | 'pirate_boat'
    | 'm1_abrams_tank'
    | 'ah1z_viper'
    | 'admin_magma_spire'
    | 'admin_electric_spire';
  variant?: 'chest' | 'barrel';
  floorVariant?: 'wooden_tile' | 'stone_tile';
  wallTier?: 'wood' | 'stone' | 'build' | 'build_door';
  maxDistance: number;
  radius?: number;
  chestSlots?: number;
  tilesW?: number;
  tilesH?: number;
  length?: number;
  thickness?: number;
  rotatable?: boolean;
  maxHp?: number;
  requiresTotem?: boolean;
  waterOnly?: boolean;
  shorelineStraddle?: boolean;
  lightRadius?: number;
  warmthRadius?: number;
}

export interface ItemEquippableConfig {
  kind: 'backpack' | 'quiver';
  extraSlots: number;
}

export interface ItemDefinition {
  id: string;
  netId: number;
  name: string;
  category: ItemCategory;
  maxStack: number;
  iconKey: string;
  handStyle: HandAnimationStyle;
  trailTheme?: ToolTrailTheme;
  toolTier?: number;
  maxDurability?: number;
  deprecated?: boolean;
  combat?: ItemCombatConfig;
  food?: {
    healAmount: number;
    hungerAmount: number;
  };
  placeable?: ItemPlaceableConfig;
  equippable?: ItemEquippableConfig;
  cosmeticSlot?: 'head';
  adminOnlyCosmetic?: boolean;
  adminOnlyWeapon?: boolean;
  adminOnlyVehicle?: boolean;
  lightRadius?: number;
  providesWarmth?: boolean;
  inDevelopment?: boolean;
  recipe?: ItemRecipeConfig;
}

export interface ClientCatalogItem {
  id: string;
  netId: number;
  name: string;
  category: ItemCategory;
  maxStack: number;
  iconKey: string;
  handStyle: HandAnimationStyle;
  trailTheme?: ToolTrailTheme;
  toolTier?: number;
  maxDurability?: number;
  combat?: ItemCombatConfig;
  food?: { healAmount: number; hungerAmount: number };
  placeable?: ItemPlaceableConfig;
  equippable?: ItemEquippableConfig;
  cosmeticSlot?: 'head';
  adminOnlyCosmetic?: boolean;
  adminOnlyWeapon?: boolean;
  adminOnlyVehicle?: boolean;
  lightRadius?: number;
  providesWarmth?: boolean;
  inDevelopment?: boolean;
  recipe?: {
    costs: Array<{ itemId: string; label: string; count: number }>;
    outputCount: number;
    station?: 'hand' | 'workbench';
  };
}
