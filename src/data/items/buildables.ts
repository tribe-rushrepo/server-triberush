import type { ItemDefinition } from './types.js';

export const BUILDABLE_ITEMS: readonly Omit<ItemDefinition, 'netId'>[] = [
  {
    id: 'wooden_chest',
    name: 'Wooden Chest',
    category: 'Build',
    maxStack: 1,
    iconKey: 'wooden_chest',
    handStyle: 'held_item',
    placeable: {
      kind: 'chest',
      maxDistance: 145,
      radius: 25,
      tilesW: 1,
      tilesH: 1,
      chestSlots: 30,
      requiresTotem: true
    },
    recipe: {
      costs: [{ itemId: 'wood', count: 16 }],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'torch',
    name: 'Long Torch',
    category: 'Build',
    maxStack: 32,
    iconKey: 'torch',
    handStyle: 'held_item',
    lightRadius: 420,
    placeable: {
      kind: 'torch',
      maxDistance: 165,
      length: 64,
      thickness: 14,
      rotatable: true,
      requiresTotem: true,
      lightRadius: 410
    },
    recipe: {
      costs: [
        { itemId: 'stick', count: 3 },
        { itemId: 'coal', count: 1 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'wooden_wall',
    name: 'Wooden Wall Fence',
    category: 'Build',
    maxStack: 32,
    iconKey: 'wooden_wall',
    handStyle: 'held_item',
    placeable: {
      kind: 'wall',
      maxDistance: 175,
      length: 128,
      thickness: 16,
      rotatable: true,
      maxHp: 2500,
      requiresTotem: true
    },
    recipe: {
      costs: [{ itemId: 'wood', count: 10 }],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'wooden_wall_1x1',
    name: 'Wooden Wall Fence (1x1)',
    category: 'Build',
    maxStack: 32,
    iconKey: 'wooden_wall_1x1',
    handStyle: 'held_item',
    placeable: {
      kind: 'wall',
      maxDistance: 175,
      length: 64,
      thickness: 16,
      rotatable: true,
      maxHp: 1400,
      requiresTotem: true
    },
    recipe: {
      costs: [{ itemId: 'wood', count: 5 }],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'wall_gate',
    name: 'Wooden Fence Gate',
    category: 'Build',
    maxStack: 8,
    iconKey: 'wall_gate',
    handStyle: 'held_item',
    placeable: {
      kind: 'wall_gate',
      maxDistance: 190,
      tilesW: 2,
      tilesH: 2,
      rotatable: true,
      maxHp: 2500,
      requiresTotem: true
    },
    recipe: {
      costs: [
        { itemId: 'wood', count: 16 },
        { itemId: 'stone', count: 4 },
        { itemId: 'rope', count: 2 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'tribe_totem',
    name: 'Tribe Totem',
    category: 'Build',
    maxStack: 1,
    iconKey: 'tribe_totem',
    handStyle: 'held_item',
    placeable: {
      kind: 'totem',
      maxDistance: 155,
      radius: 24,
      tilesW: 1,
      tilesH: 1,
      maxHp: 600,
      requiresTotem: false
    },
    recipe: {
      costs: [
        { itemId: 'wood', count: 20 },
        { itemId: 'stone', count: 10 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'pole_banner',
    name: 'Pole Banner',
    category: 'Build',
    maxStack: 1,
    iconKey: 'pole_banner',
    handStyle: 'held_item',
    placeable: {
      kind: 'pole_banner',
      maxDistance: 260,
      radius: 20,
      maxHp: 600,
      requiresTotem: false
    },
    recipe: {
      costs: [
        { itemId: 'rope', count: 3 },
        { itemId: 'wool', count: 10 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    // Retained solely as a deprecated netId placeholder so subsequent item netIds never shift.
    id: 'hut',
    name: 'Circular Hut',
    category: 'Build',
    maxStack: 1,
    iconKey: 'hut',
    handStyle: 'held_item',
    deprecated: true
  },
  {
    // Retained solely as a deprecated netId placeholder so subsequent item netIds never shift.
    id: 'hut_box',
    name: 'Timber Box Hut',
    category: 'Build',
    maxStack: 1,
    iconKey: 'hut_box',
    handStyle: 'held_item',
    deprecated: true
  },
  {
    id: 'windmill',
    name: 'Grain Windmill',
    category: 'Build',
    maxStack: 1,
    iconKey: 'windmill',
    handStyle: 'held_item',
    placeable: {
      kind: 'windmill',
      maxDistance: 220,
      tilesW: 3,
      tilesH: 3,
      rotatable: true,
      maxHp: 650,
      requiresTotem: true
    },
    recipe: {
      costs: [
        { itemId: 'wood', count: 65 },
        { itemId: 'stone', count: 35 },
        { itemId: 'rope', count: 12 },
        { itemId: 'wool', count: 12 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'composter',
    name: 'Oak Composter',
    category: 'Build',
    maxStack: 4,
    iconKey: 'composter',
    handStyle: 'held_item',
    placeable: {
      kind: 'composter',
      maxDistance: 165,
      tilesW: 1,
      tilesH: 1,
      rotatable: false,
      maxHp: 320,
      requiresTotem: true
    },
    recipe: {
      costs: [
        { itemId: 'wood', count: 20 },
        { itemId: 'stone', count: 8 },
        { itemId: 'rope', count: 4 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'water_wheel',
    name: 'Water Wheel',
    category: 'Build',
    maxStack: 1,
    iconKey: 'water_wheel',
    handStyle: 'held_item',
    inDevelopment: true,
    placeable: {
      kind: 'water_wheel',
      maxDistance: 220,
      tilesW: 3,
      tilesH: 3,
      rotatable: true,
      maxHp: 650,
      requiresTotem: true
    },
    recipe: {
      costs: [
        { itemId: 'clay', count: 100 },
        { itemId: 'stone', count: 100 },
        { itemId: 'wood', count: 50 },
        { itemId: 'rope', count: 20 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'well_water',
    name: 'Well Water',
    category: 'Build',
    maxStack: 2,
    iconKey: 'well_water',
    handStyle: 'held_item',
    placeable: {
      kind: 'well_water',
      maxDistance: 190,
      tilesW: 2,
      tilesH: 2,
      rotatable: true,
      maxHp: 480,
      requiresTotem: true
    },
    recipe: {
      costs: [
        { itemId: 'stone', count: 50 },
        { itemId: 'water_bucket', count: 3 },
        { itemId: 'wood', count: 20 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'haybale',
    name: 'Haybale',
    category: 'Resources',
    maxStack: 16,
    iconKey: 'haybale',
    handStyle: 'held_item',
    placeable: {
      kind: 'haybale',
      maxDistance: 165,
      tilesW: 1,
      tilesH: 1,
      rotatable: true,
      maxHp: 120,
      requiresTotem: true
    },
    recipe: {
      costs: [{ itemId: 'wheat', count: 16 }],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'watchtower',
    name: 'Wooden Watchtower',
    category: 'Build',
    maxStack: 1,
    iconKey: 'watchtower',
    handStyle: 'held_item',
    placeable: {
      kind: 'watchtower',
      maxDistance: 185,
      tilesW: 2,
      tilesH: 2,
      rotatable: true,
      maxHp: 320,
      requiresTotem: true,
      lightRadius: 260
    },
    recipe: {
      costs: [
        { itemId: 'wood', count: 20 },
        { itemId: 'stone', count: 10 },
        { itemId: 'rope', count: 5 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'campfire',
    name: 'Campfire',
    category: 'Build',
    maxStack: 4,
    iconKey: 'campfire',
    handStyle: 'held_item',
    placeable: {
      kind: 'campfire',
      maxDistance: 180,
      tilesW: 2,
      tilesH: 2,
      rotatable: false,
      maxHp: 220,
      requiresTotem: true,
      lightRadius: 540
    },
    recipe: {
      costs: [
        { itemId: 'stick', count: 5 },
        { itemId: 'coal', count: 10 },
        { itemId: 'wood', count: 3 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'cooking_pot',
    name: 'Cooking Pot',
    category: 'Build',
    maxStack: 4,
    iconKey: 'cooking_pot',
    handStyle: 'held_item',
    placeable: {
      kind: 'cooking_pot',
      maxDistance: 180,
      tilesW: 2,
      tilesH: 2,
      rotatable: false,
      maxHp: 300,
      requiresTotem: true,
      lightRadius: 420
    },
    recipe: {
      costs: [
        { itemId: 'clay', count: 15 },
        { itemId: 'stone', count: 5 },
        { itemId: 'coal', count: 7 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'dock_hut',
    name: 'Coastal Dock & Hut',
    category: 'Build',
    maxStack: 1,
    iconKey: 'dock_hut',
    handStyle: 'held_item',
    placeable: {
      kind: 'dock_hut',
      maxDistance: 280,
      tilesW: 5,
      tilesH: 5,
      rotatable: true,
      maxHp: 50000,
      requiresTotem: true,
      shorelineStraddle: true,
      lightRadius: 380
    },
    recipe: {
      costs: [
        { itemId: 'wood', count: 80 },
        { itemId: 'stone', count: 30 },
        { itemId: 'rope', count: 12 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'pirate_boat',
    name: 'Boat',
    category: 'Build',
    maxStack: 1,
    iconKey: 'pirate_boat',
    handStyle: 'held_item',
    placeable: {
      kind: 'pirate_boat',
      maxDistance: 760,
      radius: 172,
      maxHp: 25000,
      requiresTotem: false,
      waterOnly: true,
      lightRadius: 560
    },
    recipe: {
      costs: [
        { itemId: 'stone', count: 100 },
        { itemId: 'wood', count: 200 },
        { itemId: 'coal', count: 30 },
        { itemId: 'rope', count: 30 },
        { itemId: 'leather', count: 20 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    // Retained solely as a deprecated netId placeholder so subsequent item netIds never shift.
    id: 'townhall',
    name: 'Townhall',
    category: 'Build',
    maxStack: 1,
    iconKey: 'townhall',
    handStyle: 'held_item',
    deprecated: true
  },
  {
    id: 'bench_chair',
    name: 'Bench Chair',
    category: 'Build',
    maxStack: 8,
    iconKey: 'bench_chair',
    handStyle: 'held_item',
    placeable: {
      kind: 'bench_chair',
      maxDistance: 175,
      tilesW: 2,
      tilesH: 1,
      rotatable: true,
      maxHp: 450,
      requiresTotem: true
    },
    recipe: {
      costs: [
        { itemId: 'wood', count: 12 },
        { itemId: 'stone', count: 4 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'storage_barrel',
    name: 'Storage Barrel',
    category: 'Build',
    maxStack: 4,
    iconKey: 'storage_barrel',
    handStyle: 'held_item',
    placeable: {
      kind: 'chest',
      variant: 'barrel',
      maxDistance: 145,
      radius: 24,
      tilesW: 1,
      tilesH: 1,
      rotatable: true,
      chestSlots: 30,
      requiresTotem: true
    },
    recipe: {
      costs: [
        { itemId: 'wood', count: 14 },
        { itemId: 'rope', count: 2 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'wooden_tile',
    name: 'Wooden Floor Tile',
    category: 'Build',
    maxStack: 64,
    iconKey: 'wooden_tile',
    handStyle: 'held_item',
    placeable: {
      kind: 'floor_tile',
      floorVariant: 'wooden_tile',
      maxDistance: 210,
      tilesW: 1,
      tilesH: 1,
      requiresTotem: true
    },
    recipe: {
      costs: [{ itemId: 'wood', count: 2 }],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'stone_tile',
    name: 'Stone Floor Tile',
    category: 'Build',
    maxStack: 64,
    iconKey: 'stone_tile',
    handStyle: 'held_item',
    placeable: {
      kind: 'floor_tile',
      floorVariant: 'stone_tile',
      maxDistance: 210,
      tilesW: 1,
      tilesH: 1,
      requiresTotem: true
    },
    recipe: {
      costs: [{ itemId: 'stone', count: 2 }],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'blueprint',
    name: 'Base Blueprint',
    category: 'Build',
    maxStack: 4,
    iconKey: 'blueprint',
    handStyle: 'held_item',
    recipe: {
      costs: [
        { itemId: 'paper', count: 15 },
        { itemId: 'feather', count: 5 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  }
];

/**
 * Admin-only vehicles appended strictly at the tail of RAW_ALL_ITEMS in items/index.ts
 * so no existing item netId ever shifts. Never craftable, never droppable, SQL-grant gated.
 */
export const ADMIN_VEHICLE_ITEMS: readonly Omit<ItemDefinition, 'netId'>[] = [
  {
    id: 'm1_abrams_tank', name: 'M1A2 Abrams Tank', category: 'Build', maxStack: 1,
    iconKey: 'm1_abrams_tank', handStyle: 'held_item', adminOnlyVehicle: true,
    placeable: { kind: 'm1_abrams_tank', maxDistance: 380, tilesW: 5, tilesH: 3, maxHp: 25000, requiresTotem: false }
  },
  {
    id: 'ah1z_viper', name: 'AH-1Z Viper', category: 'Build', maxStack: 1,
    iconKey: 'ah1z_viper', handStyle: 'held_item', adminOnlyVehicle: true,
    placeable: { kind: 'ah1z_viper', maxDistance: 420, tilesW: 5, tilesH: 4, maxHp: 18000, requiresTotem: false }
  }
];

export const MASONRY_BUILDABLE_ITEMS: readonly Omit<ItemDefinition, 'netId'>[] = [
  {
    id: 'furnace', name: 'Stone Furnace', category: 'Build', maxStack: 4,
    iconKey: 'furnace', handStyle: 'held_item',
    placeable: { kind: 'furnace', maxDistance: 175, tilesW: 2, tilesH: 2, rotatable: true, maxHp: 480, requiresTotem: true, lightRadius: 360 },
    recipe: { costs: [{ itemId: 'stone', count: 45 }], outputCount: 1, station: 'hand' }
  },
  {
    id: 'stone_wall', name: 'Stone Wall Fence', category: 'Build', maxStack: 32,
    iconKey: 'stone_wall', handStyle: 'held_item',
    placeable: { kind: 'wall', wallTier: 'stone', maxDistance: 175, length: 128, thickness: 16, rotatable: true, maxHp: 5500, requiresTotem: true },
    recipe: { costs: [{ itemId: 'wood', count: 5 }, { itemId: 'stone', count: 15 }], outputCount: 1, station: 'hand' }
  },
  {
    id: 'stone_wall_1x1', name: 'Stone Wall Fence (1x1)', category: 'Build', maxStack: 32,
    iconKey: 'stone_wall_1x1', handStyle: 'held_item',
    placeable: { kind: 'wall', wallTier: 'stone', maxDistance: 175, length: 64, thickness: 16, rotatable: true, maxHp: 3000, requiresTotem: true },
    recipe: { costs: [{ itemId: 'wood', count: 3 }, { itemId: 'stone', count: 8 }], outputCount: 1, station: 'hand' }
  }
];

/** Admin-only 2x2 Obsidian Crucible Spires appended strictly at tail of RAW_ALL_ITEMS. */
export const ADMIN_SPIRE_ITEMS: readonly Omit<ItemDefinition, 'netId'>[] = [
  {
    id: 'admin_magma_spire', name: 'Obsidian Crucible Spire (Magma)', category: 'Build', maxStack: 4,
    iconKey: 'admin_magma_spire', handStyle: 'held_item', adminOnlyVehicle: true,
    placeable: { kind: 'admin_magma_spire', maxDistance: 460, tilesW: 2, tilesH: 2, maxHp: 50000, requiresTotem: false }
  },
  {
    id: 'admin_electric_spire', name: 'Obsidian Crucible Spire (Electric)', category: 'Build', maxStack: 4,
    iconKey: 'admin_electric_spire', handStyle: 'held_item', adminOnlyVehicle: true,
    placeable: { kind: 'admin_electric_spire', maxDistance: 460, tilesW: 2, tilesH: 2, maxHp: 50000, requiresTotem: false }
  }
];

/** Structural custom-base pieces appended strictly at the tail of RAW_ALL_ITEMS to preserve existing netIds. */
export const STRUCTURAL_BUILDABLE_ITEMS: readonly Omit<ItemDefinition, 'netId'>[] = [
  {
    id: 'build_wall_2x2', name: 'Build Wall (2x2)', category: 'Build', maxStack: 32,
    iconKey: 'build_wall_2x2', handStyle: 'held_item',
    placeable: { kind: 'wall', wallTier: 'build', maxDistance: 195, length: 128, thickness: 24, rotatable: true, maxHp: 350, requiresTotem: true },
    recipe: { costs: [{ itemId: 'wood', count: 12 }, { itemId: 'stone', count: 8 }], outputCount: 1, station: 'hand' }
  },
  {
    id: 'build_wall_1x1', name: 'Build Wall (1x1)', category: 'Build', maxStack: 32,
    iconKey: 'build_wall_1x1', handStyle: 'held_item',
    placeable: { kind: 'wall', wallTier: 'build', maxDistance: 195, length: 64, thickness: 24, rotatable: true, maxHp: 200, requiresTotem: true },
    recipe: { costs: [{ itemId: 'wood', count: 6 }, { itemId: 'stone', count: 4 }], outputCount: 1, station: 'hand' }
  },
  {
    id: 'wall_door_2x2', name: 'Wall Door (2x2)', category: 'Build', maxStack: 8,
    iconKey: 'wall_door_2x2', handStyle: 'held_item',
    placeable: { kind: 'wall', wallTier: 'build_door', maxDistance: 195, length: 128, thickness: 24, rotatable: true, maxHp: 400, requiresTotem: true },
    recipe: { costs: [{ itemId: 'wood', count: 18 }, { itemId: 'stone', count: 8 }, { itemId: 'rope', count: 4 }], outputCount: 1, station: 'hand' }
  },
  {
    id: 'wall_door', name: 'Wall Door (1x1)', category: 'Build', maxStack: 8,
    iconKey: 'wall_door', handStyle: 'held_item',
    placeable: { kind: 'wall', wallTier: 'build_door', maxDistance: 195, length: 64, thickness: 24, rotatable: true, maxHp: 250, requiresTotem: true },
    recipe: { costs: [{ itemId: 'wood', count: 10 }, { itemId: 'stone', count: 4 }, { itemId: 'rope', count: 2 }], outputCount: 1, station: 'hand' }
  },
  {
    id: 'townhall_pillar', name: 'Townhall Pillar', category: 'Build', maxStack: 1,
    iconKey: 'townhall_pillar', handStyle: 'held_item',
    placeable: { kind: 'townhall_pillar', maxDistance: 195, tilesW: 1, tilesH: 1, radius: 22, rotatable: false, maxHp: 600, requiresTotem: true },
    recipe: { costs: [{ itemId: 'wood', count: 40 }, { itemId: 'stone', count: 40 }, { itemId: 'rope', count: 10 }], outputCount: 1, station: 'hand' }
  }
];

/** Tropical bushcraft survival shelter appended at the tail of RAW_ALL_ITEMS to preserve existing netIds. */
export const TROPICAL_BUILDABLE_ITEMS: readonly Omit<ItemDefinition, 'netId'>[] = [
  {
    id: 'survival_tent', name: 'Survival Tent', category: 'Build', maxStack: 1,
    iconKey: 'survival_tent', handStyle: 'held_item',
    placeable: { kind: 'survival_tent', maxDistance: 210, tilesW: 2, tilesH: 2, rotatable: true, maxHp: 380, requiresTotem: false },
    recipe: {
      costs: [
        { itemId: 'coconut_leaf', count: 20 },
        { itemId: 'rope', count: 9 },
        { itemId: 'wool', count: 3 },
        { itemId: 'haybale', count: 3 },
        { itemId: 'stick', count: 10 },
        { itemId: 'wood', count: 3 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  }
];
