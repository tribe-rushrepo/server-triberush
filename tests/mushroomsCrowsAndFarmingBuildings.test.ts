import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFIG } from '../src/config/index.js';
import { getItemDef } from '../src/data/items/index.js';
import { encodeCompactInventory } from '../src/services/PlayerSaveService.js';
import { hydrateWorldRoomFromRow, serializeWorldRoom } from '../src/services/WorldPersistenceService.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import { farmlandKey } from '../src/world/FarmingService.js';
import { snapGridLine, snapTileCenter } from '../src/world/handlers/roomContext.js';
import { tryStepCrowCropRaiding } from '../src/world/animals/crowCropTheftAi.js';

function createHarness() {
  const room = new WorldRoom(20261214, null);
  room.setCallbacks({
    onBinarySnapshot: () => { },
    onPlayerEvent: () => { },
    onProximityEvent: () => { },
    onRosterEvent: () => { }
  });
  const ctx = room.getRoomContext();
  let clearX = snapTileCenter(CONFIG.SPAWN_CENTER);
  let clearY = snapTileCenter(CONFIG.SPAWN_CENTER);
  outer: for (let dy = -2000; dy <= 2000; dy += 128) {
    for (let dx = -2000; dx <= 2000; dx += 128) {
      const cx = snapTileCenter(CONFIG.SPAWN_CENTER + dx);
      const cy = snapTileCenter(CONFIG.SPAWN_CENTER + dy);
      if (!ctx.world.overlapsWaterOrMud(cx, cy, 420) && !ctx.world.overlapsAnySolid(cx, cy, 420)) {
        clearX = cx;
        clearY = cy;
        break outer;
      }
    }
  }
  const chief = room.joinPlayer({ id: 'p22-chief', username: 'ChiefFarm', elo: 1400, isAdmin: false }).player!;
  chief.spawnProtectedUntil = 0;
  const totX = snapGridLine(clearX - 256);
  const totY = snapGridLine(clearY - 256);
  chief.x = totX + 64;
  chief.y = totY + 64;
  room.handleCreateTribe(chief.id, 'HarvestClan', 'P22X', 'public');
  chief.inventory[0] = { itemId: 'tribe_totem', count: 1 };
  chief.activeSlot = 0;
  const totRes = room.handleUseOrPlaceItem(chief.id, totX, totY);
  assert.equal(totRes.ok, true, totRes.error);
  chief.x = clearX;
  chief.y = clearY;
  return { room, ctx, chief, clearX, clearY };
}

test('Phase 22 Farming: 64-tile cap, strict water-only 1d/3d growth, Water Wheel & Well Water irrigation + persistence', () => {
  const { room, ctx, chief, clearX, clearY } = createHarness();
  assert.equal(CONFIG.MAX_FARMLAND_PER_TRIBE, 64);
  assert.equal(CONFIG.SOIL_HYDRATION_DURATION_MS, CONFIG.DAY_CYCLE_MS);
  assert.equal(CONFIG.WHEAT_GROWTH_MS, CONFIG.DAY_CYCLE_MS);
  assert.equal(CONFIG.CORN_GROWTH_MS, CONFIG.DAY_CYCLE_MS);
  assert.equal(CONFIG.POTATO_GROWTH_MS, CONFIG.DAY_CYCLE_MS * 3);

  // Till 2 adjacent tiles far from water, plant Wheat and Potato
  const t1x = snapTileCenter(clearX + 64);
  const t1y = snapTileCenter(clearY);
  const t2x = snapTileCenter(clearX + 128);
  const t2y = snapTileCenter(clearY);

  chief.inventory[0] = { itemId: 'wooden_hoe', count: 1 };
  chief.activeSlot = 0;
  assert.equal(room.handleUseOrPlaceItem(chief.id, t1x, t1y).ok, true);
  chief.lastHoeAt = 0;
  chief.x = t1x;
  assert.equal(room.handleUseOrPlaceItem(chief.id, t2x, t2y).ok, true);

  chief.inventory[1] = { itemId: 'wheat_seeds', count: 2 };
  chief.activeSlot = 1;
  assert.equal(room.handleUseOrPlaceItem(chief.id, t1x, t1y).ok, true);
  chief.inventory[2] = { itemId: 'potato_seed', count: 2 };
  chief.activeSlot = 2;
  assert.equal(room.handleUseOrPlaceItem(chief.id, t2x, t2y).ok, true);

  const wTile = ctx.farmingService.tiles.get(farmlandKey(t1x, t1y))!;
  const pTile = ctx.farmingService.tiles.get(farmlandKey(t2x, t2y))!;

  // DRY tiles MUST NOT grow at all — neither during step ticks nor across a Dawn rollover!
  const baseNow = Date.now();
  ctx.farmingService.step(ctx, baseNow);
  ctx.farmingService.step(ctx, baseNow + 600_000);
  ctx.farmingService.onNewDayDawn(ctx, 1, 2, baseNow + 1_200_000);
  assert.equal(wTile.stage, 0);
  assert.equal(wTile.daysGrown || 0, 0);
  assert.equal(pTile.stage, 0);
  assert.equal(pTile.daysGrown || 0, 0);

  // Water Wheel recipe check (100 clay, 100 stone, 50 wood, 20 rope) + Well Water (50 stone, 3 water_bucket, 20 wood)
  const wwDef = getItemDef('water_wheel')!;
  assert.deepEqual(wwDef.recipe?.costs, [
    { itemId: 'clay', count: 100 },
    { itemId: 'stone', count: 100 },
    { itemId: 'wood', count: 50 },
    { itemId: 'rope', count: 20 }
  ]);
  const wellDef = getItemDef('well_water')!;
  assert.deepEqual(wellDef.recipe?.costs, [
    { itemId: 'stone', count: 50 },
    { itemId: 'water_bucket', count: 3 },
    { itemId: 'wood', count: 20 }
  ]);

  // Place Well Water nearby -> does NOT passively hydrate soil, refills empty Wooden Bucket, AND supports 4-way rotation!
  chief.x = clearX;
  chief.y = clearY - 128;
  chief.inventory[3] = { itemId: 'well_water', count: 1 };
  chief.activeSlot = 3;
  const wellRes = room.handleUseOrPlaceItem(chief.id, snapGridLine(clearX + 64), snapGridLine(clearY - 192), undefined, 1);
  assert.equal(wellRes.ok, true, wellRes.error);
  assert.equal(wellRes.structure?.rotationQuarter, 1);
  chief.inventory[5] = { itemId: 'blueprint', count: 1 };
  assert.equal(room.handleBlueprintRotateEntity(chief.id, 'structure', wellRes.structure!.id).ok, true);
  assert.equal(wellRes.structure?.rotationQuarter, 2);

  // Well Water MUST NOT passively hydrate surrounding crops at dawn (manual bucketing only!)
  ctx.farmingService.onNewDayDawn(ctx, 1, 2, baseNow + 1_800_000);
  assert.equal(wTile.stage, 0);
  assert.equal(pTile.stage, 0);

  // Refilling an empty Wooden Bucket at Well Water works and enables manual watering!
  chief.inventory[4] = { itemId: 'wooden_bucket', count: 1 };
  chief.activeSlot = 4;
  const refillRes = room.handleUseOrPlaceItem(chief.id, wellRes.structure!.x, wellRes.structure!.y);
  assert.equal(refillRes.ok, true);
  assert.equal(chief.inventory[4]?.itemId, 'water_bucket');

  // Manually pour water on Day 2 (both tiles) -> Dawn Day 2->3: Wheat (n=1d) reaches Stage 3; Potato (n=3d) reaches Stage 1!
  chief.x = t1x;
  chief.y = t1y + 48;
  assert.equal(room.handleUseOrPlaceItem(chief.id, t1x, t1y).ok, true);
  chief.x = t2x;
  chief.y = t2y + 48;
  assert.equal(room.handleUseOrPlaceItem(chief.id, t2x, t2y).ok, true);
  wTile.wateredDay = 2;
  pTile.wateredDay = 2;
  ctx.farmingService.onNewDayDawn(ctx, 2, 3, baseNow + 2_400_000);
  assert.equal(wTile.stage, 3);
  assert.equal(wTile.daysGrown, 1);
  assert.equal(pTile.stage, 1);
  assert.equal(pTile.daysGrown, 1);

  // Day 3 -> Day 4 (2nd manually watered day): Potato Stage 2; Day 4 -> Day 5 (3rd manually watered day): Potato Stage 3 Ripe!
  assert.equal(room.handleUseOrPlaceItem(chief.id, t2x, t2y).ok, true);
  pTile.wateredDay = 3;
  ctx.farmingService.onNewDayDawn(ctx, 3, 4, baseNow + 3_600_000);
  assert.equal(pTile.stage, 2);
  assert.equal(pTile.daysGrown, 2);
  assert.equal(room.handleUseOrPlaceItem(chief.id, t2x, t2y).ok, true);
  pTile.wateredDay = 4;
  ctx.farmingService.onNewDayDawn(ctx, 4, 5, baseNow + 4_800_000);
  assert.equal(pTile.stage, 3);
  assert.equal(pTile.daysGrown, 3);

  // Blueprint autosave MUST store farmland + crops!
  const savedSlot = room.blueprintService.getSlot(chief.tribeId!);
  assert.ok(savedSlot && Array.isArray(savedSlot.farmland) && savedSlot.farmland.length === 2);

  // Full cold-restart persistence round-trip MUST preserve hoed soil + planted crops + daysGrown!
  const row = serializeWorldRoom(room, 'asia', Date.now());
  const room2 = new WorldRoom(20261214, null);
  hydrateWorldRoomFromRow(room2, row, Date.now());
  assert.equal(room2.farmingService.tiles.size, 2);
  assert.equal(room2.farmingService.tiles.get(farmlandKey(t1x, t1y))?.cropType, 'wheat');
  assert.equal(room2.farmingService.tiles.get(farmlandKey(t1x, t1y))?.stage, 3);
  assert.equal(room2.farmingService.tiles.get(farmlandKey(t2x, t2y))?.cropType, 'potato');
  assert.equal(room2.farmingService.tiles.get(farmlandKey(t2x, t2y))?.daysGrown, 3);
});

test('Custom Building Interiors: Chest/Composter/Haybale inside 2x2 Room, Haybale Axe -> 16 Wheat, 1x1 Wall & Line Long Torch', () => {
  const { room, ctx, chief, clearX, clearY } = createHarness();

  // 1. Build a 2x2 enclosed structural room (4 Build Walls + 4 Wooden Floor Tiles -> Auto-Roof!)
  const rx = snapGridLine(clearX);
  const ry = snapGridLine(clearY);
  chief.x = rx;
  chief.y = ry;
  chief.inventory[1] = { itemId: 'blueprint', count: 1 };
  chief.inventory[2] = { itemId: 'wood', count: 64 };
  chief.inventory[3] = { itemId: 'stone', count: 64 };
  for (const [dx, dy] of [[-32, -32], [32, -32], [-32, 32], [32, 32]]) {
    assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'wooden_tile', rx + dx, ry + dy).ok, true);
  }
  assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'build_wall_2x2', rx, ry - 64, 'h').ok, true);
  assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'build_wall_2x2', rx, ry + 64, 'h').ok, true);
  assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'build_wall_2x2', rx - 64, ry, 'v').ok, true);
  assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'build_wall_2x2', rx + 64, ry, 'v').ok, true);
  assert.equal(room.structuralRoofEngine.isPointRoofed(rx - 32, ry - 32), true);

  // 2. Place Chest, Composter, AND Haybale INSIDE the custom enclosed building!
  chief.inventory[0] = { itemId: 'wooden_chest', count: 1 };
  chief.activeSlot = 0;
  const chestInRoom = room.handleUseOrPlaceItem(chief.id, rx - 32, ry - 32);
  assert.equal(chestInRoom.ok, true, `Chest inside custom room failed: ${chestInRoom.error}`);

  chief.inventory[0] = { itemId: 'composter', count: 1 };
  const compInRoom = room.handleUseOrPlaceItem(chief.id, rx + 32, ry - 32);
  assert.equal(compInRoom.ok, true, `Composter inside custom room failed: ${compInRoom.error}`);

  chief.inventory[0] = { itemId: 'haybale', count: 1 };
  const hayInHut = room.handleUseOrPlaceItem(chief.id, rx - 32, ry + 32, undefined, 1);
  assert.equal(hayInHut.ok, true, `Haybale inside custom room failed: ${hayInHut.error}`);
  assert.equal(hayInHut.structure?.rotationQuarter, 1);
  assert.equal(room.handleBlueprintRotateEntity(chief.id, 'structure', hayInHut.structure!.id).ok, true);
  assert.equal(hayInHut.structure?.rotationQuarter, 2);

  // 3. Large 3x3 Windmill MUST remain blocked by the 2x2 enclosing walls!
  chief.inventory[0] = { itemId: 'windmill', count: 1 };
  const millInHut = room.handleUseOrPlaceItem(chief.id, rx + 32, ry + 32);
  assert.equal(millInHut.ok, false);

  // 4. Chopping OWN Haybale with Wooden Axe from INSIDE the room destroys it and returns all 16 Wheat!
  chief.inventory[0] = { itemId: 'wooden_axe', count: 1 };
  chief.activeSlot = 0;
  chief.x = hayInHut.structure!.x + 42;
  chief.y = hayInHut.structure!.y;
  chief.lastSwingAt = 0;
  room.handleSwing(chief.id, Math.PI);
  chief.lastSwingAt = 0;
  room.handleSwing(chief.id, Math.PI);
  assert.equal(ctx.placedStructures.has(hayInHut.structure!.id), false);
  assert.equal(ctx.countPlayerItem(chief, 'wheat'), 16);

  // 5. Place 1x1 Wooden Wall and Line-Placed Long Torch (rotatable via Blueprint!)
  chief.inventory[1] = { itemId: 'blueprint', count: 1 };
  chief.x = clearX + 256;
  chief.y = clearY;
  chief.inventory[0] = { itemId: 'wooden_wall_1x1', count: 1 };
  chief.activeSlot = 0;
  const w1 = room.handleUseOrPlaceItem(chief.id, clearX + 256, clearY - 64, 'h');
  assert.equal(w1.ok, true, w1.error);
  assert.equal(w1.wall?.length, 64);

  chief.inventory[0] = { itemId: 'torch', count: 1 };
  const lt = room.handleUseOrPlaceItem(chief.id, snapGridLine(clearX + 256), snapGridLine(clearY + 64), 'v');
  assert.equal(lt.ok, true, lt.error);
  assert.equal(lt.torch?.orientation, 'v');
  const rotTorch = room.handleBlueprintRotateEntity(chief.id, 'torch', lt.torch!.id);
  assert.equal(rotTorch.ok, true);
  assert.equal(lt.torch?.orientation, 'h');
});

test('Phase 22 Windmill Flour (3 Wheat -> 1 Flour), Cooking Pot Bread (2 Flour -> 1 Bread), Crow Crop Theft & 4 Mushrooms', () => {
  const { room, ctx, chief, clearX, clearY } = createHarness();

  // 1. Windmill Flour mode: 3 Wheat -> 1 Flour
  chief.inventory[0] = { itemId: 'windmill', count: 1 };
  chief.activeSlot = 0;
  const millRes = room.handleUseOrPlaceItem(chief.id, clearX, clearY);
  assert.equal(millRes.ok, true, millRes.error);
  const mill = millRes.structure!;
  chief.inventory[1] = { itemId: 'wheat', count: 6 };
  assert.equal(room.handleWindmillAction(chief.id, mill.id, 'set_mode_flour').ok, true);
  assert.equal(room.handleWindmillAction(chief.id, mill.id, 'load_all').ok, true);
  assert.equal(mill.millHopperWheat, 6);
  const t0 = (mill.millNextBatchAt || Date.now()) + 10;
  ctx.farmingService.step(ctx, t0);
  ctx.farmingService.step(ctx, t0 + CONFIG.WINDMILL_BATCH_MS + 10);
  assert.equal(mill.millOutputFlour, 2);
  assert.equal(room.handleWindmillAction(chief.id, mill.id, 'collect_flour').ok, true);
  assert.equal(ctx.countPlayerItem(chief, 'flour'), 2);

  // 2. Cooking Pot Bread: 2 Flour -> 1 Bread (with real Windmill-style cooking timer + tap-to-collect!)
  chief.x = clearX + 192;
  chief.y = clearY;
  chief.inventory[2] = { itemId: 'cooking_pot', count: 1 };
  chief.activeSlot = 2;
  const potRes = room.handleUseOrPlaceItem(chief.id, snapGridLine(clearX + 192), snapGridLine(clearY));
  assert.equal(potRes.ok, true, potRes.error);
  const pot = potRes.structure!;
  pot.litUntil = Date.now() + 600_000;
  const bake = room.handleCookMeat(chief.id, pot.id, 'flour', true);
  assert.equal(bake.ok, true, bake.error);
  assert.equal(bake.cookedItemId, 'bread');
  assert.equal(bake.cookedCount, 1);
  assert.equal(ctx.countPlayerItem(chief, 'flour'), 0);
  assert.equal(ctx.countPlayerItem(chief, 'bread'), 0, 'Bread must cook over timer before collection');
  assert.equal(pot.cookQueue?.flour, 2);
  ctx.farmingService.step(ctx, (pot.cookNextBatchAt || Date.now()) + 10);
  assert.equal(pot.cookOutput?.bread, 1, 'Bread must finish into Cooking Pot output tray after timer');
  assert.equal(room.handleCollectCooked(chief.id, pot.id, 'bread').ok, true);
  assert.equal(ctx.countPlayerItem(chief, 'bread'), 1);

  // 3. Crow swoops onto planted farmland tile, pecks & steals wheat into beak!
  const fx = snapTileCenter(clearX - 192);
  const fy = snapTileCenter(clearY);
  ctx.farmingService.tiles.set(farmlandKey(fx, fy), {
    key: farmlandKey(fx, fy), gx: fx, gy: fy, ownerId: chief.id, tribeId: chief.tribeId,
    cropType: 'wheat', stage: 3, stageProgressMs: 0, wateredUntil: Date.now() + 60_000, createdAt: Date.now()
  });
  const fakeCrow: any = {
    id: 9999, kind: 'crow', x: fx, y: fy, homeX: fx, homeY: fy, homeRadius: 400,
    radius: 16, angle: 0, hp: 32, maxHp: 32, roamSpeed: 76, fleeSpeed: 202,
    wanderTargetX: fx, wanderTargetY: fy, wanderWaitUntil: 0, fleeUntil: 0,
    fleeDirX: 1, fleeDirY: 0, kbVx: 0, kbVy: 0, isMoving: false, isDead: false,
    respawnAt: null, lastDamagedAt: 0
  };
  let stolenFromTile = '';
  const nowC = Date.now();
  tryStepCrowCropRaiding({
    world: ctx.world, animal: fakeCrow, dt: 0.05, now: nowC,
    farmlandTiles: ctx.farmingService.tiles,
    callbacks: {
      onPredatorAttackPlayer: () => { },
      onCrowStealDrop: () => false,
      onCrowDropStolenItem: () => { },
      onCrowStealCrop: (_c, t, item) => { t.cropType = null; t.stage = null; stolenFromTile = item; return true; }
    }
  });
  tryStepCrowCropRaiding({
    world: ctx.world, animal: fakeCrow, dt: 0.05, now: nowC + 1500,
    farmlandTiles: ctx.farmingService.tiles,
    callbacks: {
      onPredatorAttackPlayer: () => { },
      onCrowStealDrop: () => false,
      onCrowDropStolenItem: () => { },
      onCrowStealCrop: (_c, t, item) => { t.cropType = null; t.stage = null; stolenFromTile = item; return true; }
    }
  });
  assert.equal(stolenFromTile, 'wheat');
  assert.equal(fakeCrow.carriedItemId, 'wheat');
  assert.equal(fakeCrow.isAirborne, true);

  // 4. All 4 Mushroom species spawn across Mainland/Islands, regrow every 3 in-game days & very rare (~0.6%) Lion's Mane under trees!
  assert.equal(CONFIG.MUSHROOM_REGROW_MS, CONFIG.DAY_CYCLE_MS * 3);
  const counts = [0, 0, 0, 0];
  for (const m of ctx.world.mushrooms) counts[m.kind]++;
  assert.ok(counts[0] > 100 && counts[1] > 100 && counts[2] > 100, `Expected Red/Brown/Shiitake everywhere: ${counts}`);
  const lionsRatio = counts[3] / Math.max(1, ctx.world.trees.length);
  assert.ok(counts[3] >= 1 && lionsRatio > 0.001 && lionsRatio < 0.015, `Expected very rare (~0.6%) Lion's Mane under trees, got ${counts[3]} (${(lionsRatio * 100).toFixed(2)}%)`);

  // Foraging a mushroom via [F] adds it to inventory!
  const sampleMush = ctx.world.mushrooms[0];
  chief.x = sampleMush.x;
  chief.y = sampleMush.y;
  const pickRes = room.handlePickupOrHarvest(chief.id);
  assert.equal(pickRes.ok, true);
  assert.ok(sampleMush.pickedAt !== null);
});

test('Chest display sign: tribe member sets/clears sign, outsider blocked, persists across restart', () => {
  const { room, ctx, chief, clearX, clearY } = createHarness();
  const broadcastEvents: Array<Record<string, unknown>> = [];
  room.setCallbacks({
    onBinarySnapshot: () => { },
    onPlayerEvent: () => { },
    onProximityEvent: (_x, _y, _r, p) => { broadcastEvents.push(p); },
    onRosterEvent: (p) => { broadcastEvents.push(p); }
  });

  // Place a wooden chest inside the claimed base
  const chestX = snapTileCenter(clearX - 64);
  const chestY = snapTileCenter(clearY - 64);
  chief.x = chestX;
  chief.y = chestY + 48;
  chief.inventory[0] = { itemId: 'wooden_chest', count: 1 };
  chief.activeSlot = 0;
  const placeRes = room.handleUseOrPlaceItem(chief.id, chestX, chestY);
  assert.equal(placeRes.ok, true, placeRes.error);
  const chest = Array.from(ctx.placedChests.values())[0];
  assert.ok(chest);

  // Set sign item to 'wheat'
  const setRes = room.handleSetChestSign(chief.id, chest.id, 'wheat');
  assert.equal(setRes.ok, true, setRes.error);
  assert.equal(chest.signItemId, 'wheat');
  const signBroadcast = broadcastEvents.find(
    (e) => e.type === 'CHEST_PLACED' && (e.chest as { id?: number; signItemId?: string | null })?.id === chest.id && (e.chest as { signItemId?: string | null })?.signItemId === 'wheat'
  );
  assert.ok(signBroadcast, 'Expected CHEST_PLACED broadcast with signItemId: wheat');

  // Invalid / bare_hands item is rejected
  assert.equal(room.handleSetChestSign(chief.id, chest.id, 'bare_hands').ok, false);
  assert.equal(room.handleSetChestSign(chief.id, chest.id, 'not_a_real_item').ok, false);
  assert.equal(chest.signItemId, 'wheat');

  // Outsider cannot modify tribe chest sign
  const outsider = room.joinPlayer({ id: 'p22-outsider', username: 'StrayGuest', elo: 1200, isAdmin: false }).player!;
  outsider.x = chestX;
  outsider.y = chestY + 48;
  const outRes = room.handleSetChestSign(outsider.id, chest.id, 'wood_log');
  assert.equal(outRes.ok, false);
  assert.equal(chest.signItemId, 'wheat');

  // Persists across world serialization & hydration
  const serialized = serializeWorldRoom(room);
  const room2 = new WorldRoom(20261214, null);
  hydrateWorldRoomFromRow(room2, serialized);
  const hydratedChest = room2.getRoomContext().placedChests.get(chest.id);
  assert.equal(hydratedChest?.signItemId, 'wheat');

  // Tribe member clears sign back to null
  const clearRes = room.handleSetChestSign(chief.id, chest.id, null);
  assert.equal(clearRes.ok, true, clearRes.error);
  assert.equal(chest.signItemId, null);
});

test('Haybale removed from Blueprint, craftable in Inventory (16 Wheat <-> 1 Haybale) & persisted in player saves', () => {
  const { room, ctx, chief, clearX, clearY } = createHarness();
  chief.inventory = Array(32).fill(null);
  chief.inventory[0] = { itemId: 'wheat', count: 16 };
  chief.inventory[1] = { itemId: 'blueprint', count: 1 };

  // Blueprint placement of haybale is blocked now that Haybale lives in Inventory
  const bpTry = room.handleBlueprintPlaceBuild(chief.id, 'haybale', clearX, clearY);
  assert.equal(bpTry.ok, false);

  // Craft 16 Wheat -> 1 Haybale in Inventory
  const craftBale = room.handleCraftItem(chief.id, 'haybale');
  assert.equal(craftBale.ok, true, craftBale.error);
  assert.equal(ctx.countPlayerItem(chief, 'wheat'), 0);
  assert.equal(ctx.countPlayerItem(chief, 'haybale'), 1);

  // Compact player inventory save preserves Haybale
  const savedInv = encodeCompactInventory(chief.inventory, chief.unlockedSlots, chief.hasBackpack);
  assert.ok(savedInv?.s.some(([, id, cnt]) => id === 'haybale' && cnt === 1));

  // Uncraft 1 Haybale -> 16 Wheat back in Inventory
  const uncraftWheat = room.handleCraftItem(chief.id, 'wheat');
  assert.equal(uncraftWheat.ok, true, uncraftWheat.error);
  assert.equal(ctx.countPlayerItem(chief, 'haybale'), 0);
  assert.equal(ctx.countPlayerItem(chief, 'wheat'), 16);
});

test('Stardew-style manual bucket watering: synchronized dawn growth, drying together, and dry-day pause', () => {
  const { room, ctx, chief, clearX, clearY } = createHarness();
  const aX = snapTileCenter(clearX + 64);
  const aY = snapTileCenter(clearY);
  const bX = snapTileCenter(clearX + 128);
  const bY = snapTileCenter(clearY);

  chief.inventory[0] = { itemId: 'wooden_hoe', count: 1 };
  chief.activeSlot = 0;
  chief.x = aX;
  chief.y = aY;
  assert.equal(room.handleUseOrPlaceItem(chief.id, aX, aY).ok, true);
  chief.lastHoeAt = 0;
  assert.equal(room.handleUseOrPlaceItem(chief.id, bX, bY).ok, true);

  chief.inventory[1] = { itemId: 'wheat_seeds', count: 1 };
  chief.activeSlot = 1;
  assert.equal(room.handleUseOrPlaceItem(chief.id, aX, aY).ok, true);
  chief.inventory[2] = { itemId: 'potato_seed', count: 1 };
  chief.activeSlot = 2;
  assert.equal(room.handleUseOrPlaceItem(chief.id, bX, bY).ok, true);

  // Manually water BOTH tiles on Day 1 with Water Bucket
  chief.inventory[3] = { itemId: 'water_bucket', count: 1 };
  chief.waterBucketCharges = 6;
  chief.activeSlot = 3;
  assert.equal(room.handleUseOrPlaceItem(chief.id, aX, aY).ok, true);
  assert.equal(room.handleUseOrPlaceItem(chief.id, bX, bY).ok, true);

  const tA = ctx.farmingService.tiles.get(farmlandKey(aX, aY))!;
  const tB = ctx.farmingService.tiles.get(farmlandKey(bX, bY))!;
  assert.equal(tA.wateredDay, 1);
  assert.equal(tB.wateredDay, 1);

  // Day 1 -> Day 2 Dawn: BOTH grow together (Wheat n=1d -> Stage 3 Ripe; Potato n=3d -> Stage 1) AND both dry together!
  ctx.farmingService.onNewDayDawn(ctx, 1, 2);
  assert.equal(tA.stage, 3);
  assert.equal(tB.stage, 1);
  assert.equal(tB.daysGrown, 1);
  assert.equal(tA.wateredDay, 0);
  assert.equal(tB.wateredDay, 0);
  assert.equal(tB.wateredUntil, 0);

  // Day 2 -> Day 3 Dawn WITHOUT watering Potato: Potato stays paused at Stage 1 (daysGrown = 1)
  ctx.farmingService.onNewDayDawn(ctx, 2, 3);
  assert.equal(tB.stage, 1);
  assert.equal(tB.daysGrown, 1);

  // Water Potato on Day 3 & Day 4 -> guaranteed Stage 2 then Stage 3 Ripe!
  tB.wateredDay = 3;
  ctx.farmingService.onNewDayDawn(ctx, 3, 4);
  assert.equal(tB.stage, 2);
  assert.equal(tB.daysGrown, 2);
  tB.wateredDay = 4;
  ctx.farmingService.onNewDayDawn(ctx, 4, 5);
  assert.equal(tB.stage, 3);
  assert.equal(tB.daysGrown, 3);
});
