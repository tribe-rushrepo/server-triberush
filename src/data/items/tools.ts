import type { ItemDefinition } from './types.js';

export const TOOL_ITEMS: readonly Omit<ItemDefinition, 'netId'>[] = [
  {
    id: 'wooden_axe',
    name: 'Wooden Axe',
    category: 'Tools',
    maxStack: 1,
    iconKey: 'wooden-axe',
    handStyle: 'heavy_swing',
    trailTheme: 'wood',
    toolTier: 1,
    maxDurability: 59,
    combat: {
      cooldownMs: 540, // Balanced Tier-1 wood-chopping swing
      durationMs: 380,
      reach: 104, // Matches full tall drawn Wooden Axe shaft & head
      treeDmg: 22,
      bushDmg: 18,
      rockDmg: 0, // Axe is for wood only
      combatDmg: 10,
      knockback: 340
    },
    recipe: {
      costs: [
        { itemId: 'stick', count: 8 },
        { itemId: 'wood', count: 3 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'wooden_pickaxe',
    name: 'Wooden Pickaxe',
    category: 'Tools',
    maxStack: 1,
    iconKey: 'wooden-pickaxe',
    handStyle: 'heavy_swing',
    trailTheme: 'stone',
    toolTier: 1,
    maxDurability: 59,
    combat: {
      cooldownMs: 560, // Balanced Tier-1 mining swing
      durationMs: 390,
      reach: 104, // Matches full tall drawn Wooden Pickaxe shaft & head
      treeDmg: 0, // Pickaxe is for stone & coal only
      bushDmg: 0,
      rockDmg: 19,
      combatDmg: 9,
      knockback: 260
    },
    recipe: {
      costs: [
        { itemId: 'stick', count: 8 },
        { itemId: 'wood', count: 3 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'stone_axe',
    name: 'Stone Axe',
    category: 'Tools',
    maxStack: 1,
    iconKey: 'stone-axe',
    handStyle: 'heavy_swing',
    trailTheme: 'stone',
    toolTier: 2,
    maxDurability: 131,
    combat: {
      cooldownMs: 510,
      durationMs: 360,
      reach: 104,
      treeDmg: 32,
      bushDmg: 24,
      rockDmg: 0,
      combatDmg: 14,
      knockback: 360
    },
    recipe: {
      costs: [
        { itemId: 'stick', count: 8 },
        { itemId: 'stone', count: 3 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'stone_pickaxe',
    name: 'Stone Pickaxe',
    category: 'Tools',
    maxStack: 1,
    iconKey: 'stone-pickaxe',
    handStyle: 'heavy_swing',
    trailTheme: 'stone',
    toolTier: 2,
    maxDurability: 131,
    combat: {
      cooldownMs: 530,
      durationMs: 370,
      reach: 104,
      treeDmg: 0,
      bushDmg: 0,
      rockDmg: 28,
      combatDmg: 12,
      knockback: 280
    },
    recipe: {
      costs: [
        { itemId: 'stick', count: 8 },
        { itemId: 'stone', count: 3 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'wooden_hoe',
    name: 'Wooden Hoe',
    category: 'Tools',
    maxStack: 1,
    iconKey: 'wooden-hoe',
    handStyle: 'heavy_swing',
    trailTheme: 'wood',
    toolTier: 1,
    maxDurability: 59,
    combat: {
      cooldownMs: 480,
      durationMs: 340,
      reach: 128,
      treeDmg: 0,
      bushDmg: 22,
      rockDmg: 0,
      combatDmg: 6,
      knockback: 220
    },
    recipe: {
      costs: [
        { itemId: 'stick', count: 8 },
        { itemId: 'wood', count: 1 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    // Retained solely as a deprecated netId placeholder so subsequent item netIds never shift.
    id: 'stone_hoe',
    name: 'Stone Hoe',
    category: 'Tools',
    maxStack: 1,
    iconKey: 'stone-hoe',
    handStyle: 'heavy_swing',
    trailTheme: 'stone',
    toolTier: 2,
    deprecated: true
  },
  {
    id: 'wooden_bucket',
    name: 'Wooden Bucket',
    category: 'Tools',
    maxStack: 1,
    iconKey: 'wooden-bucket',
    handStyle: 'held_item',
    toolTier: 1,
    recipe: {
      costs: [{ itemId: 'wood', count: 12 }],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'water_bucket',
    name: 'Water Bucket',
    category: 'Tools',
    maxStack: 1,
    iconKey: 'water-bucket',
    handStyle: 'held_item',
    toolTier: 1
  },
  {
    id: 'wooden_shovel',
    name: 'Wooden Shovel',
    category: 'Tools',
    maxStack: 1,
    iconKey: 'wooden-shovel',
    handStyle: 'heavy_swing',
    trailTheme: 'wood',
    toolTier: 1,
    maxDurability: 59,
    inDevelopment: true,
    combat: {
      cooldownMs: 480,
      durationMs: 340,
      reach: 108,
      treeDmg: 0,
      bushDmg: 20,
      rockDmg: 0,
      combatDmg: 8,
      knockback: 260
    },
    recipe: {
      costs: [{ itemId: 'wood', count: 10 }],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'stone_shovel',
    name: 'Stone Shovel',
    category: 'Tools',
    maxStack: 1,
    iconKey: 'stone-shovel',
    handStyle: 'heavy_swing',
    trailTheme: 'stone',
    toolTier: 2,
    maxDurability: 131,
    inDevelopment: true,
    combat: {
      cooldownMs: 420,
      durationMs: 310,
      reach: 112,
      treeDmg: 0,
      bushDmg: 28,
      rockDmg: 0,
      combatDmg: 11,
      knockback: 290
    },
    recipe: {
      costs: [
        { itemId: 'wood', count: 10 },
        { itemId: 'stone', count: 7 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  }
];

export const IRON_TOOL_ITEMS: readonly Omit<ItemDefinition, 'netId'>[] = [
  {
    id: 'iron_hammer',
    name: 'Iron Hammer',
    category: 'Tools',
    maxStack: 1,
    iconKey: 'iron-hammer',
    handStyle: 'heavy_swing',
    trailTheme: 'stone',
    toolTier: 3,
    maxDurability: 260,
    combat: {
      cooldownMs: 520,
      durationMs: 360,
      reach: 108,
      treeDmg: 0,
      bushDmg: 0,
      rockDmg: 0,
      combatDmg: 15,
      knockback: 310
    },
    recipe: {
      costs: [
        { itemId: 'iron_ingot', count: 15 },
        { itemId: 'stick', count: 12 },
        { itemId: 'wood', count: 1 },
        { itemId: 'rope', count: 2 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  }
];
