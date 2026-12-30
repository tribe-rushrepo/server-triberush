import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFIG } from '../src/config/index.js';
import {
  CRAFT_RECIPES,
  RECIPE_BY_ID,
  getClientCatalogPayload,
  getItemDef
} from '../src/data/items/index.js';
import type { PlayerProfileData } from '../src/models/types.js';
import { decodeCompactInventory, encodeCompactInventory } from '../src/services/PlayerSaveService.js';
import { hydrateWorldRoomFromRow, serializeWorldRoom } from '../src/services/WorldPersistenceService.js';
import { WorldRoom } from '../src/world/WorldRoom.js';

const makeAcct = (id: string, username: string): PlayerProfileData => ({
  id,
  username,
  elo: 1600,
  earnedTitle: null,
  isAdmin: false,
  isBanned: false,
  banReason: null
});

test('Tool Recipes & Stone Hoe Removal: exact stick/wood/stone costs, Minecraft 59/131 durability, and netId stability', () => {
  const expectedRecipes: Record<string, Array<{ itemId: string; count: number }>> = {
    wooden_spear: [
      { itemId: 'stick', count: 8 },
      { itemId: 'wood', count: 2 }
    ],
    stone_spear: [
      { itemId: 'stick', count: 8 },
      { itemId: 'stone', count: 2 }
    ],
    wooden_axe: [
      { itemId: 'stick', count: 8 },
      { itemId: 'wood', count: 3 }
    ],
    stone_axe: [
      { itemId: 'stick', count: 8 },
      { itemId: 'stone', count: 3 }
    ],
    wooden_pickaxe: [
      { itemId: 'stick', count: 8 },
      { itemId: 'wood', count: 3 }
    ],
    stone_pickaxe: [
      { itemId: 'stick', count: 8 },
      { itemId: 'stone', count: 3 }
    ],
    wooden_sword: [
      { itemId: 'stick', count: 5 },
      { itemId: 'wood', count: 3 }
    ],
    stone_sword: [
      { itemId: 'stick', count: 5 },
      { itemId: 'stone', count: 3 }
    ],
    wooden_hoe: [
      { itemId: 'stick', count: 8 },
      { itemId: 'wood', count: 1 }
    ]
  };

  for (const [id, expectedCosts] of Object.entries(expectedRecipes)) {
    const def = getItemDef(id);
    assert.ok(def, `${id} must exist`);
    assert.deepEqual(def.recipe?.costs, expectedCosts, `${id} recipe costs must match exactly`);
    const expectedDur = id.startsWith('stone_') ? 131 : 59;
    assert.equal(def.maxDurability, expectedDur, `${id} must match Minecraft durability (${expectedDur})`);
  }

  // Stone Hoe removed from craft recipes and client catalog without shifting netIds
  assert.equal(RECIPE_BY_ID.has('stone_hoe'), false, 'stone_hoe must not be craftable');
  assert.equal(CRAFT_RECIPES.some((r) => r.id === 'stone_hoe'), false);
  assert.equal(
    getClientCatalogPayload().some((item) => item.id === 'stone_hoe'),
    false,
    'stone_hoe must not appear in client catalog'
  );
  assert.equal(getItemDef('barrett_m82a1')?.netId, 99, 'Removing stone_hoe must not shift netIds');

  // Legacy saved stone_hoe decodes safely to wooden_hoe
  const decodedLegacy = decodeCompactInventory({ bp: false, s: [[0, 'stone_hoe', 1]] });
  assert.equal(decodedLegacy?.inventory[0]?.itemId, 'wooden_hoe');
  assert.equal(decodedLegacy?.inventory[0]?.durability, 59);
});

test('Tool Durability: decrements on real hits, ignores air swings, breaks at 0, and persists across saves, drops, and chests', () => {
  const room = new WorldRoom(20261217, null);
  const ctx = room.getRoomContext();
  const notices: string[] = [];
  room.setCallbacks({
    onBinarySnapshot: () => {},
    onPlayerEvent: (_pid, payload) => {
      if (payload.type === 'ACTION_NOTICE' && typeof payload.message === 'string') {
        notices.push(payload.message);
      }
    },
    onProximityEvent: () => {},
    onRosterEvent: () => {}
  });

  const player = room.joinPlayer(makeAcct('dur-u1', 'Miner')).player!;
  player.spawnProtectedUntil = 0;

  // Craft a fresh Wooden Axe (8 stick + 3 wood) -> starts at full 59 durability
  room.addItemToSlots(player.inventory, player.unlockedSlots, 'stick', 8);
  room.addItemToSlots(player.inventory, player.unlockedSlots, 'wood', 3);
  const crafted = room.handleCraftItem(player.id, 'wooden_axe');
  assert.equal(crafted.ok, true);
  const axeSlot = player.inventory.findIndex((s) => s?.itemId === 'wooden_axe');
  assert.ok(axeSlot >= 0);
  assert.equal(player.inventory[axeSlot]?.durability, 59);
  room.handleSelectSlot(player.id, axeSlot);

  // Air swing (away from any tree/bush/animal/NPC/structure) must NOT lose durability
  const clearX = 1200;
  const clearY = 1200;
  player.x = clearX;
  player.y = clearY;
  player.lastSwingAt = 0;
  assert.equal(room.handleSwing(player.id, 0).ok, true);
  assert.equal(player.inventory[axeSlot]?.durability, 59, 'Swinging at empty air must not reduce durability');

  // Hit an actual Tree -> durability drops from 59 to 58
  const tree = room.world.trees.find((t) => t.destroyedAt === null)!;
  player.x = tree.x - tree.trunkRadius - 32;
  player.y = tree.y;
  player.lastSwingAt = 0;
  assert.equal(room.handleSwing(player.id, 0).ok, true);
  assert.equal(player.inventory[axeSlot]?.durability, 58, 'Chopping a tree must reduce durability by 1');

  // Compact inventory save & reload preserves damaged durability (58/59)
  const compact = encodeCompactInventory(player.inventory, player.unlockedSlots, player.hasBackpack);
  const restored = decodeCompactInventory(compact);
  assert.equal(restored?.inventory[axeSlot]?.durability, 58, 'Compact save must preserve damaged durability');

  // Dropping and picking up the damaged tool preserves durability (prevents drop-repair exploit)
  const dropRes = room.handleDropHeldItem(player.id, false, 'inventory', axeSlot);
  assert.equal(dropRes.ok, true);
  assert.equal(dropRes.drop?.durability, 58);
  assert.equal(player.inventory[axeSlot], null);
  const pickRes = room.handlePickupOrHarvest(player.id);
  assert.equal(pickRes.ok, true);
  const pickedSlot = player.inventory.findIndex((s) => s?.itemId === 'wooden_axe');
  assert.ok(pickedSlot >= 0);
  assert.equal(player.inventory[pickedSlot]?.durability, 58, 'Picking up a dropped tool must preserve durability');

  // Chest persistence round-trip preserves damaged tool durability
  ctx.placedChests.set(5001, {
    id: 5001,
    x: player.x + 40,
    y: player.y,
    radius: 25,
    ownerId: player.id,
    ownerTribeId: null,
    slots: Array(CONFIG.CHEST_SLOTS).fill(null),
    createdAt: Date.now()
  });
  ctx.placedChests.get(5001)!.slots[0] = { itemId: 'stone_pickaxe', count: 1, durability: 42 };
  const serialized = serializeWorldRoom(room, 'asia', Date.now());
  const room2 = new WorldRoom(20261217, null);
  hydrateWorldRoomFromRow(room2, serialized, Date.now());
  assert.equal(room2.placedChests.get(5001)?.slots[0]?.durability, 42, 'Chest hydration must preserve tool durability');

  // Final hit at durability=1 breaks the Wooden Axe cleanly and notifies player
  room.handleSelectSlot(player.id, pickedSlot);
  player.inventory[pickedSlot]!.durability = 1;
  player.lastSwingAt = 0;
  assert.equal(room.handleSwing(player.id, 0).ok, true);
  assert.equal(player.inventory[pickedSlot], null, 'Tool must break and vanish when durability reaches 0');
  assert.ok(
    notices.some((msg) => msg.includes('Wooden Axe broke!')),
    'Breaking a tool must emit a break notice'
  );
});

test('Armored Croc Leather removal & atomic batch crafting (CRAFT_ITEM count)', () => {
  assert.equal(RECIPE_BY_ID.has('leather_from_croc'), false, 'leather_from_croc must not be craftable');
  assert.equal(CRAFT_RECIPES.some((r) => r.id === 'leather_from_croc'), false);
  assert.equal(
    getClientCatalogPayload().some((item) => item.id === 'leather_from_croc'),
    false,
    'leather_from_croc must not appear in client catalog'
  );
  assert.equal(getItemDef('barrett_m82a1')?.netId, 99, 'barrett_m82a1 netId must remain 99');

  const room = new WorldRoom(20261218, null);
  const player = room.joinPlayer(makeAcct('batch-crafter', 'BatchCrafter')).player!;
  player.inventory.fill(null);
  player.inventory[0] = { itemId: 'fiber', count: 14 };

  const tooMany = room.handleCraftItem(player.id, 'rope', 5);
  assert.equal(tooMany.ok, false, 'Batch crafting 5 ropes from 14 fiber (needs 15) must fail atomically');
  assert.equal(player.inventory[0]?.count, 14, 'Failed batch craft must not consume any materials');

  const okBatch = room.handleCraftItem(player.id, 'rope', 4);
  assert.equal(okBatch.ok, true, 'Batch crafting 4 ropes from 14 fiber must succeed');
  assert.equal(player.inventory[0]?.count, 2, '12 fiber should be consumed leaving 2');
  const ropeCount = player.inventory.reduce((sum, s) => sum + (s?.itemId === 'rope' ? s.count : 0), 0);
  assert.equal(ropeCount, 4, '4 ropes must be added to inventory');
});
