import type { ItemDefinition } from './types.js';

export const WEAPON_ITEMS: readonly Omit<ItemDefinition, 'netId'>[] = [
  {
    id: 'wooden_spear',
    name: 'Wooden Spear',
    category: 'Weapons',
    maxStack: 1,
    iconKey: 'wooden-spear',
    handStyle: 'spear_thrust',
    trailTheme: 'spear',
    toolTier: 1,
    combat: {
      cooldownMs: 420,
      durationMs: 310,
      reach: 154, // Matches full extended spear thrust tip
      treeDmg: 0,
      bushDmg: 12,
      rockDmg: 0,
      combatDmg: 13,
      knockback: 390
    },
    recipe: {
      costs: [{ itemId: 'wood', count: 12 }],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'wooden_sword',
    name: 'Wooden Sword',
    category: 'Weapons',
    maxStack: 1,
    iconKey: 'wooden-sword',
    handStyle: 'slash',
    trailTheme: 'blade',
    toolTier: 1,
    combat: {
      cooldownMs: 380,
      durationMs: 280,
      reach: 100, // Matches full extended wooden sword blade reach
      treeDmg: 0,
      bushDmg: 15,
      rockDmg: 0,
      combatDmg: 17,
      knockback: 310
    },
    recipe: {
      costs: [{ itemId: 'wood', count: 12 }],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'stone_spear',
    name: 'Stone Spear',
    category: 'Weapons',
    maxStack: 1,
    iconKey: 'stone-spear',
    handStyle: 'spear_thrust',
    trailTheme: 'spear',
    toolTier: 2,
    combat: {
      cooldownMs: 400,
      durationMs: 300,
      reach: 154,
      treeDmg: 0,
      bushDmg: 15,
      rockDmg: 0,
      combatDmg: 18,
      knockback: 410
    },
    recipe: {
      costs: [
        { itemId: 'wood', count: 12 },
        { itemId: 'stone', count: 6 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'stone_sword',
    name: 'Stone Sword',
    category: 'Weapons',
    maxStack: 1,
    iconKey: 'stone-sword',
    handStyle: 'slash',
    trailTheme: 'blade',
    toolTier: 2,
    combat: {
      cooldownMs: 365,
      durationMs: 270,
      reach: 100,
      treeDmg: 0,
      bushDmg: 18,
      rockDmg: 0,
      combatDmg: 23,
      knockback: 330
    },
    recipe: {
      costs: [
        { itemId: 'wood', count: 12 },
        { itemId: 'stone', count: 9 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'wooden_bow',
    name: 'Hunting Bow',
    category: 'Weapons',
    maxStack: 1,
    iconKey: 'wooden-bow',
    handStyle: 'bow_draw',
    trailTheme: 'wood',
    toolTier: 2,
    combat: {
      cooldownMs: 580,
      durationMs: 300,
      reach: 860,
      treeDmg: 0,
      bushDmg: 0,
      rockDmg: 0,
      combatDmg: 32,
      knockback: 340
    },
    recipe: {
      costs: [
        { itemId: 'stick', count: 6 },
        { itemId: 'rope', count: 1 },
        { itemId: 'wood', count: 5 },
        { itemId: 'fiber', count: 5 },
        { itemId: 'stone', count: 1 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'arrow',
    name: 'Arrow',
    category: 'Weapons',
    maxStack: 32,
    iconKey: 'arrow',
    handStyle: 'held_item',
    recipe: {
      costs: [
        { itemId: 'stick', count: 2 },
        { itemId: 'feather', count: 1 },
        { itemId: 'coal', count: 1 }
      ],
      outputCount: 4,
      station: 'hand'
    }
  }
];

export const ADMIN_WEAPON_ITEMS: readonly Omit<ItemDefinition, 'netId'>[] = [
  {
    id: 'barrett_m82a1',
    name: 'Barrett M82A1',
    category: 'Weapons',
    maxStack: 1,
    iconKey: 'barrett-m82a1',
    handStyle: 'barrett_m82',
    adminOnlyWeapon: true
  }
];

export const WILDLIFE_WEAPON_ITEMS: readonly Omit<ItemDefinition, 'netId'>[] = [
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
