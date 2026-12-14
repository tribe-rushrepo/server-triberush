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
  }
];
