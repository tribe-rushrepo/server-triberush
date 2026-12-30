import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFIG } from '../src/config/index.js';
import { getItemDef } from '../src/data/items/index.js';
import { hydrateWorldRoomFromRow, serializeWorldRoom } from '../src/services/WorldPersistenceService.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import {
  checkChestBuildLimits,
  checkStructureBuildLimits,
  checkTorchBuildLimits
} from '../src/world/handlers/building/buildingLimitHelper.js';
import { snapGridLine, snapTileCenter } from '../src/world/handlers/roomContext.js';

function createHarness() {
  const room = new WorldRoom(20261230, null);
  room.setCallbacks({
    onBinarySnapshot: () => {},
    onPlayerEvent: () => {},
    onProximityEvent: () => {},
    onRosterEvent: () => {}
  });
  const ctx = room.getRoomContext();
  let clearX = snapGridLine(CONFIG.SPAWN_CENTER);
  let clearY = snapGridLine(CONFIG.SPAWN_CENTER);
  outer: for (let dy = -3200; dy <= 3200; dy += 128) {
    for (let dx = -3200; dx <= 3200; dx += 128) {
      const cx = snapGridLine(CONFIG.SPAWN_CENTER + dx);
      const cy = snapGridLine(CONFIG.SPAWN_CENTER + dy);
      if (!ctx.world.overlapsWaterOrMud(cx, cy, 620) && !ctx.world.overlapsAnySolid(cx, cy, 620)) {
        clearX = cx;
        clearY = cy;
        break outer;
      }
    }
  }
  const chief = room.joinPlayer({
    id: 'limits-chief',
    username: 'ForgeMaster',
    elo: 1400,
    isAdmin: false
  }).player!;
  chief.spawnProtectedUntil = 0;
  chief.unlockedSlots = 24;
  chief.inventory = Array(24).fill(null);
  chief.inventory[0] = { itemId: 'blueprint', count: 1 };
  chief.activeSlot = 0;
  chief.x = clearX;
  chief.y = clearY;
  assert.equal(room.handleCreateTribe(chief.id, 'ForgeClan', 'FORG', 'public').ok, true);
  ctx.addItemToSlots(chief.inventory, chief.unlockedSlots, 'wood', 64);
  ctx.addItemToSlots(chief.inventory, chief.unlockedSlots, 'stone', 64);
  const totRes = room.handleBlueprintPlaceBuild(chief.id, 'tribe_totem', clearX, clearY);
  assert.equal(totRes.ok, true, totRes.error);
  return { room, ctx, chief, clearX, clearY };
}

test('2x2 Stone Furnace: 4-way Blueprint Rotate, 44px collider, and legacy 1x1 save upgrade on hydration', () => {
  const { room, ctx, chief, clearX, clearY } = createHarness();
  const def = getItemDef('furnace');
  assert.equal(def?.placeable?.tilesW, 2);
  assert.equal(def?.placeable?.tilesH, 2);
  assert.equal(def?.placeable?.rotatable, true);

  ctx.addItemToSlots(chief.inventory, chief.unlockedSlots, 'stone', 64);
  const fx = snapGridLine(clearX + 192);
  const fy = snapGridLine(clearY);
  chief.x = fx - 96;
  chief.y = fy;

  const place = room.handleBlueprintPlaceBuild(chief.id, 'furnace', fx, fy, undefined, 2);
  assert.equal(place.ok, true, place.error);
  const furnace = [...ctx.placedStructures.values()].find((s) => s.kind === 'furnace')!;
  assert.equal(furnace.tilesW, 2);
  assert.equal(furnace.tilesH, 2);
  assert.equal(furnace.rotationQuarter, 2);
  assert.equal(ctx.world.overlapsAnySolid(fx + 32, fy, 10), true, 'Expected 44px solid furnace collider');

  // Blueprint Rotate cycles 2 -> 3 -> 0
  assert.equal(room.handleBlueprintRotateEntity(chief.id, 'structure', furnace.id).ok, true);
  assert.equal(furnace.rotationQuarter, 3);
  assert.equal(room.handleBlueprintRotateEntity(chief.id, 'structure', furnace.id).ok, true);
  assert.equal(furnace.rotationQuarter, 0);

  // Legacy 1x1 persisted furnace save upgrades cleanly to 2x2 grid-line snapped on hydration
  const row = serializeWorldRoom(room, 'asia', Date.now());
  const savedFurnace = row.state_json.structures.find((s) => s.kind === 'furnace')!;
  savedFurnace.tilesW = 1;
  savedFurnace.tilesH = 1;
  savedFurnace.x = snapTileCenter(fx);
  savedFurnace.y = snapTileCenter(fy);

  const hydrated = new WorldRoom(20261230, null);
  hydrateWorldRoomFromRow(hydrated, row, Date.now());
  const upgraded = [...hydrated.placedStructures.values()].find((s) => s.kind === 'furnace')!;
  assert.equal(upgraded.tilesW, 2);
  assert.equal(upgraded.tilesH, 2);
  assert.equal(upgraded.x % CONFIG.BUILD_GRID_SIZE, 0);
  assert.equal(upgraded.y % CONFIG.BUILD_GRID_SIZE, 0);
});

test('Storage Barrel: 4-way placement, Blueprint Move, Blueprint Rotate, persistence, while Wooden Chest stays non-rotatable', () => {
  const { room, ctx, chief, clearX, clearY } = createHarness();
  const barrelDef = getItemDef('storage_barrel');
  assert.equal(barrelDef?.placeable?.rotatable, true);

  ctx.addItemToSlots(chief.inventory, chief.unlockedSlots, 'wood', 64);
  ctx.addItemToSlots(chief.inventory, chief.unlockedSlots, 'rope', 16);

  const bx = snapTileCenter(clearX + 128);
  const by = snapTileCenter(clearY);
  chief.x = bx - 64;
  chief.y = by;
  const placeBarrel = room.handleBlueprintPlaceBuild(chief.id, 'storage_barrel', bx, by, undefined, 2);
  assert.equal(placeBarrel.ok, true, placeBarrel.error);
  const barrel = [...ctx.placedChests.values()].find((c) => c.variant === 'barrel')!;
  assert.equal(barrel.rotationQuarter, 2);

  // Blueprint Rotate cycles 2 -> 3 -> 0
  assert.equal(room.handleBlueprintRotateEntity(chief.id, 'chest', barrel.id).ok, true);
  assert.equal(barrel.rotationQuarter, 3);

  // Blueprint Move persists new rotationQuarter
  const moveRes = room.handleBlueprintMoveEntity(
    chief.id,
    'chest',
    barrel.id,
    snapTileCenter(clearX + 192),
    by,
    undefined,
    1
  );
  assert.equal(moveRes.ok, true, moveRes.error);
  assert.equal(barrel.rotationQuarter, 1);

  // Cold restart persistence preserves barrel rotationQuarter
  const saved = serializeWorldRoom(room, 'asia', Date.now());
  const room2 = new WorldRoom(20261230, null);
  hydrateWorldRoomFromRow(room2, saved, Date.now());
  const hydratedBarrel = [...room2.placedChests.values()].find((c) => c.variant === 'barrel')!;
  assert.equal(hydratedBarrel.rotationQuarter, 1);

  // Wooden Chest rejects Blueprint Rotate cleanly
  const cx = snapTileCenter(clearX - 128);
  chief.x = cx + 64;
  chief.y = by;
  const placeChest = room.handleBlueprintPlaceBuild(chief.id, 'wooden_chest', cx, by);
  assert.equal(placeChest.ok, true, placeChest.error);
  const chest = [...ctx.placedChests.values()].find((c) => c.variant !== 'barrel')!;
  const rotChest = room.handleBlueprintRotateEntity(chief.id, 'chest', chest.id);
  assert.equal(rotChest.ok, false);
});

test('Updated building caps (Torch 50, Composter 10, Furnace 10, Windmill 6, Cooking Pot 10, Chest 60 + Barrel 60) and Unlimited Farmland Soil', () => {
  const { room, ctx, chief, clearX, clearY } = createHarness();

  assert.equal(CONFIG.MAX_TORCHES_PER_PLAYER, 50);
  assert.equal(CONFIG.MAX_COMPOSTERS_PER_PLAYER, 10);
  assert.equal(CONFIG.MAX_FURNACES_PER_PLAYER, 10);
  assert.equal(CONFIG.MAX_WINDMILLS_PER_PLAYER, 6);
  assert.equal(CONFIG.MAX_COOKING_POTS_PER_PLAYER, 10);
  assert.equal(CONFIG.MAX_CHESTS_PER_PLAYER, 60);
  assert.equal(CONFIG.MAX_BARRELS_PER_PLAYER, 60);

  // Long Torch: 50 allowed, 51st blocked
  for (let i = 0; i < 50; i++) {
    ctx.placedTorches.set(1000 + i, {
      id: 1000 + i,
      x: clearX + i * 16,
      y: clearY,
      orientation: 'h',
      ownerId: chief.id,
      ownerTribeId: chief.tribeId,
      createdAt: Date.now()
    });
  }
  assert.match(checkTorchBuildLimits(ctx, chief.id) || '', /Maximum 50/);

  // Structures: Composter 10 (no legacy 16 override!), Furnace 10, Windmill 6, Cooking Pot 10
  const structCaps: ReadonlyArray<[Parameters<typeof checkStructureBuildLimits>[2], number]> = [
    ['composter', 10],
    ['furnace', 10],
    ['windmill', 6],
    ['cooking_pot', 10]
  ];
  let sid = 2000;
  for (const [kind, cap] of structCaps) {
    for (let i = 0; i < cap - 1; i++) {
      ctx.placedStructures.set(sid++, {
        id: sid,
        kind,
        x: clearX,
        y: clearY,
        tilesW: 1,
        tilesH: 1,
        rotationQuarter: 0,
        hp: 100,
        maxHp: 100,
        ownerId: chief.id,
        tribeId: chief.tribeId,
        createdAt: Date.now(),
        lastDamagedAt: 0
      });
    }
    assert.equal(checkStructureBuildLimits(ctx, chief.id, kind), null, `${kind} #${cap} must still be allowed`);
    ctx.placedStructures.set(sid++, {
      id: sid,
      kind,
      x: clearX,
      y: clearY,
      tilesW: 1,
      tilesH: 1,
      rotationQuarter: 0,
      hp: 100,
      maxHp: 100,
      ownerId: chief.id,
      tribeId: chief.tribeId,
      createdAt: Date.now(),
      lastDamagedAt: 0
    });
    assert.match(
      checkStructureBuildLimits(ctx, chief.id, kind) || '',
      new RegExp(`Maximum ${cap}`),
      `${kind} #${cap + 1} must be rejected`
    );
  }

  // Separate Wooden Chest (60) and Storage Barrel (60) caps
  let cid = 5000;
  for (let i = 0; i < 60; i++) {
    ctx.placedChests.set(cid++, {
      id: cid,
      x: clearX,
      y: clearY,
      radius: 25,
      ownerId: chief.id,
      ownerTribeId: chief.tribeId,
      slots: [],
      createdAt: Date.now()
    });
  }
  assert.match(checkChestBuildLimits(ctx, chief.id, 'chest') || '', /Maximum 60 Wooden Chests/);
  assert.equal(checkChestBuildLimits(ctx, chief.id, 'barrel'), null, 'Storage Barrels must have their own separate 60 cap');

  for (let i = 0; i < 60; i++) {
    ctx.placedChests.set(cid++, {
      id: cid,
      x: clearX,
      y: clearY,
      radius: 24,
      variant: 'barrel',
      rotationQuarter: 0,
      ownerId: chief.id,
      ownerTribeId: chief.tribeId,
      slots: [],
      createdAt: Date.now()
    });
  }
  assert.match(checkChestBuildLimits(ctx, chief.id, 'barrel') || '', /Maximum 60 Storage Barrels/);

  // Unlimited Farmland Soil: clear synthetic center cap mocks, then till > 64 tiles cleanly in one Tribe
  ctx.placedChests.clear();
  ctx.placedStructures.clear();
  ctx.placedTorches.clear();
  chief.inventory[0] = { itemId: 'wooden_hoe', count: 1 };
  chief.activeSlot = 0;
  let tilled = 0;
  for (let row = -12; row <= 12 && tilled < 70; row++) {
    for (let col = -12; col <= 12 && tilled < 70; col++) {
      const gx = snapTileCenter(clearX + col * 64);
      const gy = snapTileCenter(clearY + row * 64);
      if (Math.hypot(gx - clearX, gy - clearY) < 128) continue;
      chief.x = gx;
      chief.y = gy;
      chief.lastHoeAt = 0;
      if (!chief.inventory[0] || chief.inventory[0].itemId !== 'wooden_hoe') {
        chief.inventory[0] = { itemId: 'wooden_hoe', count: 1 };
      }
      const res = room.handleUseOrPlaceItem(chief.id, gx, gy);
      if (res.ok) tilled += 1;
    }
  }
  assert.ok(tilled >= 70, `Expected >= 70 unlimited Farmland Soil tiles tilled, got ${tilled}`);
});
