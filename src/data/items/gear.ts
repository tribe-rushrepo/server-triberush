import type { ItemDefinition } from './types.js';

export const GEAR_ITEMS: readonly Omit<ItemDefinition, 'netId'>[] = [
  {
    id: 'backpack',
    name: 'Leather Backpack',
    category: 'Gear',
    maxStack: 1,
    iconKey: 'backpack',
    handStyle: 'held_item',
    equippable: {
      kind: 'backpack',
      extraSlots: 24
    },
    recipe: {
      costs: [
        { itemId: 'leather', count: 12 },
        { itemId: 'coal', count: 10 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'arrow_quiver',
    name: 'Leather Back Quiver',
    category: 'Gear',
    maxStack: 1,
    iconKey: 'arrow-quiver',
    handStyle: 'held_item',
    equippable: {
      kind: 'quiver',
      extraSlots: 2
    },
    recipe: {
      costs: [
        { itemId: 'leather', count: 10 },
        { itemId: 'rope', count: 1 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'world_map',
    name: 'World Map',
    category: 'Gear',
    maxStack: 1,
    iconKey: 'world_map',
    handStyle: 'held_item',
    recipe: {
      costs: [
        { itemId: 'paper', count: 10 },
        { itemId: 'feather', count: 15 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'mask_tribal_wood',
    name: 'Tribal Wood Mask',
    category: 'Gear',
    maxStack: 1,
    iconKey: 'mask-tribal-wood',
    handStyle: 'held_item',
    cosmeticSlot: 'head',
    recipe: {
      costs: [
        { itemId: 'wood', count: 8 },
        { itemId: 'rope', count: 2 },
        { itemId: 'feather', count: 2 },
        { itemId: 'coal', count: 2 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'mask_bone_war',
    name: 'Bone War Mask',
    category: 'Gear',
    maxStack: 1,
    iconKey: 'mask-bone-war',
    handStyle: 'held_item',
    cosmeticSlot: 'head',
    recipe: {
      costs: [
        { itemId: 'stone', count: 6 },
        { itemId: 'leather', count: 4 },
        { itemId: 'rope', count: 2 },
        { itemId: 'coal', count: 2 }
      ],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'mask_kitsune',
    name: 'Kitsune Mask',
    category: 'Gear',
    maxStack: 1,
    iconKey: 'mask-kitsune',
    handStyle: 'held_item',
    cosmeticSlot: 'head',
    adminOnlyCosmetic: true
  }
];
