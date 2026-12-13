import type { ItemDefinition } from './types.js';

export const RESOURCE_ITEMS: readonly Omit<ItemDefinition, 'netId'>[] = [
  {
    id: 'wood',
    name: 'Wood Log',
    category: 'Resources',
    maxStack: 32,
    iconKey: 'wood',
    handStyle: 'held_item'
  },
  {
    id: 'stick',
    name: 'Stick',
    category: 'Resources',
    maxStack: 32,
    iconKey: 'stick',
    handStyle: 'held_item'
  },
  {
    id: 'stone',
    name: 'Stone',
    category: 'Resources',
    maxStack: 32,
    iconKey: 'stone',
    handStyle: 'held_item'
  },
  {
    id: 'coal',
    name: 'Coal',
    category: 'Resources',
    maxStack: 32,
    iconKey: 'coal',
    handStyle: 'held_item'
  },
  {
    id: 'leather',
    name: 'Leather',
    category: 'Resources',
    maxStack: 32,
    iconKey: 'leather',
    handStyle: 'held_item'
  },
  {
    id: 'wool',
    name: 'Wool',
    category: 'Resources',
    maxStack: 32,
    iconKey: 'wool',
    handStyle: 'held_item'
  },
  {
    id: 'fiber',
    name: 'Plant Fiber',
    category: 'Resources',
    maxStack: 32,
    iconKey: 'fiber',
    handStyle: 'held_item'
  },
  {
    id: 'rope',
    name: 'Rope',
    category: 'Resources',
    maxStack: 32,
    iconKey: 'rope',
    handStyle: 'held_item',
    recipe: {
      costs: [{ itemId: 'fiber', count: 3 }],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'feather',
    name: 'Feather',
    category: 'Resources',
    maxStack: 32,
    iconKey: 'feather',
    handStyle: 'held_item'
  },
  {
    id: 'paper',
    name: 'Paper',
    category: 'Resources',
    maxStack: 32,
    iconKey: 'paper',
    handStyle: 'held_item',
    recipe: {
      costs: [{ itemId: 'wood', count: 3 }],
      outputCount: 1,
      station: 'hand'
    }
  },
  {
    id: 'clay',
    name: 'Clay',
    category: 'Resources',
    maxStack: 32,
    iconKey: 'clay',
    handStyle: 'held_item'
  },
  {
    id: 'wheat_seeds',
    name: 'Wheat Seeds',
    category: 'Resources',
    maxStack: 32,
    iconKey: 'wheat_seeds',
    handStyle: 'held_item'
  },
  {
    id: 'random_seed',
    name: 'Random Seed',
    category: 'Resources',
    maxStack: 32,
    iconKey: 'random-seed',
    handStyle: 'held_item'
  },
  {
    id: 'corn_seed',
    name: 'Corn Seed',
    category: 'Resources',
    maxStack: 32,
    iconKey: 'corn-seed',
    handStyle: 'held_item'
  },
  {
    id: 'potato_seed',
    name: 'Potato Seed',
    category: 'Resources',
    maxStack: 32,
    iconKey: 'potato-seed',
    handStyle: 'held_item'
  },
  {
    id: 'wheat',
    name: 'Harvested Wheat',
    category: 'Resources',
    maxStack: 32,
    iconKey: 'wheat',
    handStyle: 'held_item',
    recipe: {
      costs: [{ itemId: 'haybale', count: 1 }],
      outputCount: 16,
      station: 'hand'
    }
  },
  {
    id: 'flour',
    name: 'Wheat Flour',
    category: 'Resources',
    maxStack: 32,
    iconKey: 'flour',
    handStyle: 'held_item'
  },
  // 5 Collectible Beach Artifact Seashells (Pickable via [F], pure keepsake artifacts)
  {
    id: 'shell_conch',
    name: 'Queen Conch',
    category: 'Resources',
    maxStack: 32,
    iconKey: 'shell_conch',
    handStyle: 'held_item'
  },
  {
    id: 'shell_scallop',
    name: 'Sunrise Scallop',
    category: 'Resources',
    maxStack: 32,
    iconKey: 'shell_scallop',
    handStyle: 'held_item'
  },
  {
    id: 'shell_nautilus',
    name: 'Chambered Nautilus',
    category: 'Resources',
    maxStack: 32,
    iconKey: 'shell_nautilus',
    handStyle: 'held_item'
  },
  {
    id: 'shell_cowrie',
    name: 'Tiger Cowrie',
    category: 'Resources',
    maxStack: 32,
    iconKey: 'shell_cowrie',
    handStyle: 'held_item'
  },
  {
    id: 'shell_auger',
    name: 'Spiral Auger Shell',
    category: 'Resources',
    maxStack: 32,
    iconKey: 'shell_auger',
    handStyle: 'held_item'
  }
];
