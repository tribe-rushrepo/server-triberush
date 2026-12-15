import type { ItemDefinition } from './types.js';

/**
 * Phase 28 Wildlife Drops, Cookable Meats & Crafting Utility Items.
 * Registered directly into ALL_ITEMS & RAW_TO_COOKED_MEAT so Campfires, Cooking Pots,
 * Inventories, Ground Drops, Chests, and Crafting work seamlessly.
 */
export const PHASE28_RESOURCE_ITEMS: readonly Omit<ItemDefinition, 'netId'>[] = [
  {
    id: 'arctic_fur',
    name: 'Arctic Fur',
    category: 'Resources',
    maxStack: 32,
    iconKey: 'arctic_fur',
    handStyle: 'held_item'
  },
  {
    id: 'crocodile_hide',
    name: 'Crocodile Hide',
    category: 'Resources',
    maxStack: 32,
    iconKey: 'crocodile_hide',
    handStyle: 'held_item'
  },
  {
    id: 'antler',
    name: 'Branching Antler',
    category: 'Resources',
    maxStack: 16,
    iconKey: 'antler',
    handStyle: 'held_item'
  },
  {
    id: 'walrus_tusk',
    name: 'Walrus Tusk',
    category: 'Resources',
    maxStack: 16,
    iconKey: 'walrus_tusk',
    handStyle: 'held_item'
  },
  {
    id: 'blubber',
    name: 'Arctic Blubber',
    category: 'Resources',
    maxStack: 32,
    iconKey: 'blubber',
    handStyle: 'held_item'
  },
  {
    id: 'venom_sac',
    name: 'Cobra Venom Sac',
    category: 'Resources',
    maxStack: 16,
    iconKey: 'venom_sac',
    handStyle: 'held_item'
  },
  {
    id: 'peacock_plume',
    name: 'Peacock Plume',
    category: 'Resources',
    maxStack: 32,
    iconKey: 'peacock_plume',
    handStyle: 'held_item'
  },
  {
    id: 'panther_fang',
    name: 'Panther Fang',
    category: 'Resources',
    maxStack: 16,
    iconKey: 'panther_fang',
    handStyle: 'held_item'
  },
  // Utility conversion recipes turning exotic hides/fur/plumes into survival supplies
  {
    id: 'leather_from_fur',
    name: 'Cured Pelt Leather',
    category: 'Resources',
    maxStack: 32,
    iconKey: 'leather',
    handStyle: 'held_item',
    recipe: {
      costs: [{ itemId: 'arctic_fur', count: 1 }],
      outputCount: 2,
      station: 'hand'
    }
  },
  {
    id: 'leather_from_croc',
    name: 'Armored Croc Leather',
    category: 'Resources',
    maxStack: 32,
    iconKey: 'crocodile_hide',
    handStyle: 'held_item',
    recipe: {
      costs: [{ itemId: 'crocodile_hide', count: 1 }],
      outputCount: 4,
      station: 'hand'
    }
  }
];

export const PHASE28_FOOD_ITEMS: readonly Omit<ItemDefinition, 'netId'>[] = [
  {
    id: 'raw_rabbit',
    name: 'Raw Rabbit',
    category: 'Food',
    maxStack: 32,
    iconKey: 'raw_rabbit',
    handStyle: 'held_item',
    food: { healAmount: 3, hungerAmount: 6 }
  },
  {
    id: 'cooked_rabbit',
    name: 'Roasted Rabbit',
    category: 'Food',
    maxStack: 32,
    iconKey: 'cooked_rabbit',
    handStyle: 'held_item',
    food: { healAmount: 14, hungerAmount: 28 }
  },
  {
    id: 'raw_venison',
    name: 'Raw Venison',
    category: 'Food',
    maxStack: 32,
    iconKey: 'raw_venison',
    handStyle: 'held_item',
    food: { healAmount: 4, hungerAmount: 9 }
  },
  {
    id: 'cooked_venison',
    name: 'Seared Venison',
    category: 'Food',
    maxStack: 32,
    iconKey: 'cooked_venison',
    handStyle: 'held_item',
    food: { healAmount: 18, hungerAmount: 38 }
  },
  {
    id: 'ant_nectar',
    name: 'Ant Nectar',
    category: 'Food',
    maxStack: 32,
    iconKey: 'ant_nectar',
    handStyle: 'held_item',
    food: { healAmount: 6, hungerAmount: 12 }
  }
];

export const PHASE28_WEAPON_ITEMS: readonly Omit<ItemDefinition, 'netId'>[] = [
  {
    id: 'ivory_spear',
    name: 'Ivory Hunter Spear',
    category: 'Weapons',
    maxStack: 1,
    iconKey: 'ivory_spear',
    handStyle: 'spear_thrust',
    trailTheme: 'spear',
    toolTier: 3,
    combat: {
      cooldownMs: 600,
      durationMs: 360,
      reach: 122,
      treeDmg: 10,
      bushDmg: 12,
      rockDmg: 0,
      combatDmg: 26,
      knockback: 265
    },
    recipe: {
      costs: [
        { itemId: 'walrus_tusk', count: 2 },
        { itemId: 'stick', count: 4 },
        { itemId: 'rope', count: 1 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'antler_spear',
    name: 'Antler Stag Spear',
    category: 'Weapons',
    maxStack: 1,
    iconKey: 'antler_spear',
    handStyle: 'spear_thrust',
    trailTheme: 'spear',
    toolTier: 2,
    combat: {
      cooldownMs: 580,
      durationMs: 350,
      reach: 118,
      treeDmg: 10,
      bushDmg: 12,
      rockDmg: 0,
      combatDmg: 23,
      knockback: 245
    },
    recipe: {
      costs: [
        { itemId: 'antler', count: 2 },
        { itemId: 'stick', count: 3 },
        { itemId: 'rope', count: 1 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  }
];

export const PHASE28_RAW_TO_COOKED: Record<string, string> = {
  raw_rabbit: 'cooked_rabbit',
  raw_venison: 'cooked_venison'
};
