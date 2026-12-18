import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFIG } from '../src/config/index.js';
import { getClientCatalogPayload, getItemDef } from '../src/data/items/index.js';
import { hydrateWorldRoomFromRow, serializeWorldRoom } from '../src/services/WorldPersistenceService.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import { ARCHIPELAGO_ISLANDS, classifyArchipelagoPoint } from '../src/world/terrain/islandArchipelago.js';
import { floorTileKey } from '../src/world/handlers/building/BenchAndFloorHandler.js';
import { snapGridLine, snapTileCenter } from '../src/world/handlers/roomContext.js';

function createHarness() {
  const room = new WorldRoom(20261215, null);
  const rosterEvents: Array<Record<string, unknown>> = [];
  const playerEvents: Array<{ playerId: string; payload: Record<string, unknown> }> = [];
  room.setCallbacks({
    onBinarySnapshot: () => {},
    onPlayerEvent: (playerId, payload) => {
      playerEvents.push({ playerId, payload });
    },
    onProximityEvent: () => {},
    onRosterEvent: (payload) => {
      rosterEvents.push(payload);
    }
  });
  const ctx = room.getRoomContext();
  let clearX = snapTileCenter(CONFIG.SPAWN_CENTER);
  let clearY = snapTileCenter(CONFIG.SPAWN_CENTER);
  outer: for (let dy = -2400; dy <= 2400; dy += 128) {
    for (let dx = -2400; dx <= 2400; dx += 128) {
      const cx = snapTileCenter(CONFIG.SPAWN_CENTER + dx);
      const cy = snapTileCenter(CONFIG.SPAWN_CENTER + dy);
      if (!ctx.world.overlapsWaterOrMud(cx, cy, 520) && !ctx.world.overlapsAnySolid(cx, cy, 520)) {
        clearX = cx;
        clearY = cy;
        break outer;
      }
    }
  }
  const chief = room.joinPlayer({ id: 'p23-chief', username: 'ArchitectChief', elo: 1600, isAdmin: false }).player!;
  chief.spawnProtectedUntil = 0;
  const totX = snapGridLine(clearX - 384);
  const totY = snapGridLine(clearY - 384);
  chief.x = totX + 64;
  chief.y = totY + 64;
  room.handleCreateTribe(chief.id, 'GrandGuild', 'GGLD', 'public');
  chief.inventory[0] = { itemId: 'tribe_totem', count: 1 };
  chief.activeSlot = 0;
  const totRes = room.handleUseOrPlaceItem(chief.id, totX, totY);
  assert.equal(totRes.ok, true, totRes.error);
  chief.x = clearX;
  chief.y = clearY;
  return { room, ctx, chief, clearX, clearY, rosterEvents, playerEvents };
}

test('Phase 23: Water Wheel & Shovels marked In Development and strictly blocked from crafting & building', () => {
  const { room, chief, clearX, clearY } = createHarness();
  const catalog = getClientCatalogPayload();
  for (const id of ['water_wheel', 'wooden_shovel', 'stone_shovel']) {
    const def = getItemDef(id);
    assert.ok(def?.inDevelopment, `${id} must be marked inDevelopment: true`);
    const catEntry = catalog.find((c) => c.id === id);
    assert.equal(catEntry?.inDevelopment, true, `${id} must expose inDevelopment in client catalog`);
  }

  chief.inventory[0] = { itemId: 'wood', count: 64 };
  chief.inventory[1] = { itemId: 'stone', count: 64 };
  chief.inventory[2] = { itemId: 'clay', count: 64 };
  chief.inventory[3] = { itemId: 'rope', count: 64 };
  chief.inventory[4] = { itemId: 'blueprint', count: 1 };

  const craftWoodShovel = room.handleCraftItem(chief.id, 'wooden_shovel');
  assert.equal(craftWoodShovel.ok, false);
  assert.match(craftWoodShovel.error || '', /In Development/i);

  const craftStoneShovel = room.handleCraftItem(chief.id, 'stone_shovel');
  assert.equal(craftStoneShovel.ok, false);
  assert.match(craftStoneShovel.error || '', /In Development/i);

  const buildWaterWheel = room.handleBlueprintPlaceBuild(chief.id, 'water_wheel', clearX, clearY);
  assert.equal(buildWaterWheel.ok, false);
  assert.match(buildWaterWheel.error || '', /In Development/i);
});

test('Phase 23: Boosted bird feather drop rates & Mallard Duck now drops feathers', () => {
  const { ctx, chief } = createHarness();
  assert.ok(CONFIG.DUCK_FEATHER_DROP_CHANCE >= 0.85, 'Duck feather drop rate must be high');
  assert.ok(CONFIG.CHICKEN_FEATHER_DROP_CHANCE >= 0.85, 'Chicken feather drop rate must be boosted');
  assert.ok(CONFIG.SPARROW_FEATHER_DROP_CHANCE >= 0.90, 'Sparrow feather drop rate must be boosted');
  assert.ok(CONFIG.SEAGULL_FEATHER_DROP_CHANCE >= 0.85, 'Seagull feather drop rate must be boosted');

  const duck = ctx.animalService.animals.find((a) => a.kind === 'duck' && !a.isDead);
  assert.ok(duck, 'Expected at least one Mallard Duck in world');
  duck.hp = 10;
  chief.x = duck.x - 28;
  chief.y = duck.y;
  chief.angle = 0;

  const drops: Array<{ itemId: string; count: number }> = [];
  ctx.animalService.resolveMeleeAnimalHits(
    chief,
    'stone_sword',
    { cooldownMs: 400, durationMs: 300, reach: 100, treeDmg: 0, bushDmg: 0, rockDmg: 0, combatDmg: 50, knockback: 100 },
    {
      onSpawnDrop: (itemId, count) => {
        drops.push({ itemId, count });
      },
      onBroadcastProximityEvent: () => {},
      onBroadcastGlobalEvent: () => {}
    },
    Date.now(),
    undefined,
    0.55 // Would fail old 0.45 rate, MUST succeed on new 0.90 duck feather drop!
  );
  const featherDrop = drops.find((d) => d.itemId === 'feather');
  assert.ok(featherDrop && featherDrop.count >= 2 && featherDrop.count <= 4, `Duck must drop 2-4 feathers, got ${JSON.stringify(drops)}`);
});

test('Phase 23: 7x6 Townhall recipe, hollow walkable interior with 3&4 doorway, rotation 7x6<->6x7, indoor Storage Barrel (+30 slots & Sign) + Bench Chair sitting', () => {
  const { room, ctx, chief, clearX, clearY } = createHarness();

  // 1. Verify exact Townhall recipe (150 wood, 100 stone, 50 rope) & 7x6 footprint
  const thDef = getItemDef('townhall')!;
  assert.equal(thDef.name, 'Townhall');
  assert.equal(thDef.placeable?.tilesW, 7);
  assert.equal(thDef.placeable?.tilesH, 6);
  assert.deepEqual(thDef.recipe?.costs, [
    { itemId: 'wood', count: 150 },
    { itemId: 'stone', count: 100 },
    { itemId: 'rope', count: 50 }
  ]);

  // 2. Place 7x6 Townhall via Blueprint (7 odd -> tile center X, 6 even -> grid line Y)
  chief.inventory[0] = { itemId: 'blueprint', count: 1 };
  chief.inventory[1] = { itemId: 'wood', count: 64 };
  chief.inventory[2] = { itemId: 'wood', count: 64 };
  chief.inventory[3] = { itemId: 'wood', count: 32 };
  chief.inventory[4] = { itemId: 'stone', count: 64 };
  chief.inventory[5] = { itemId: 'stone', count: 64 };
  chief.inventory[6] = { itemId: 'rope', count: 50 };
  chief.activeSlot = 0;

  const thX = snapTileCenter(clearX);
  const thY = snapGridLine(clearY);
  const thRes = room.handleBlueprintPlaceBuild(chief.id, 'townhall', thX, thY, undefined, 0);
  assert.equal(thRes.ok, true, thRes.error);
  const townhall = thRes.structure!;
  assert.equal(townhall.kind, 'townhall');
  assert.equal(townhall.tilesW, 7);
  assert.equal(townhall.tilesH, 6);

  // Verify +X (East) entrance spans rows 3 & 4 (y = -60..+60) cleanly while outer East wings + West/North/South walls block
  const isBlocked = (px: number, py: number) => {
    const r = ctx.world.resolvePlayerPosition(px, py, 18);
    return Math.hypot(r.x - px, r.y - py) > 1;
  };
  assert.equal(isBlocked(townhall.x + 212, townhall.y), false, 'East doorway center (rows 3 & 4) must be walkable');
  assert.equal(isBlocked(townhall.x + 212, townhall.y - 32), false, 'East doorway row 3 must be walkable');
  assert.equal(isBlocked(townhall.x + 212, townhall.y + 32), false, 'East doorway row 4 must be walkable');
  assert.equal(isBlocked(townhall.x + 212, townhall.y - 120), true, 'East upper wall (rows 1 & 2) must block');
  assert.equal(isBlocked(townhall.x + 212, townhall.y + 120), true, 'East lower wall (rows 5 & 6) must block');
  assert.equal(isBlocked(townhall.x - 212, townhall.y), true, 'West rear wall must block');
  assert.equal(isBlocked(townhall.x, townhall.y - 180), true, 'North wall must block');
  assert.equal(isBlocked(townhall.x, townhall.y + 180), true, 'South wall must block');

  // Verify Blueprint rotation flips 7x6 -> 6x7 (entrance now on South +Y across cols 3 & 4) and rotates back cleanly
  chief.x = townhall.x;
  chief.y = townhall.y;
  const rotTh1 = room.handleBlueprintRotateEntity(chief.id, 'structure', townhall.id);
  assert.equal(rotTh1.ok, true, rotTh1.error);
  assert.equal(townhall.tilesW, 6);
  assert.equal(townhall.tilesH, 7);
  assert.equal(isBlocked(townhall.x, townhall.y + 212), false, 'Rotated South doorway (cols 3 & 4) must be walkable');
  assert.equal(isBlocked(townhall.x + 180, townhall.y), true, 'Rotated East side wall must block');
  const rotThBack = room.handleBlueprintRotateEntity(chief.id, 'structure', townhall.id);
  assert.equal(rotThBack.ok, true, rotThBack.error);
  assert.equal(townhall.tilesW, 7);
  assert.equal(townhall.tilesH, 6);

  // Set Respawn Home inside Townhall
  const homeRes = room.handleSetHutHome(chief.id, townhall.id);
  assert.equal(homeRes.ok, true, homeRes.error);
  assert.equal(chief.homeHutId, townhall.id);

  // 3. Place Storage Barrel INSIDE the 6x6 Townhall, verify 30 slots, Display Sign, and Blueprint Store -> 'storage_barrel'!
  chief.x = townhall.x;
  chief.y = townhall.y + 40;
  chief.inventory[1] = { itemId: 'wood', count: 32 };
  chief.inventory[2] = { itemId: 'rope', count: 10 };
  const barrelX = snapTileCenter(townhall.x - 96);
  const barrelY = snapTileCenter(townhall.y - 96);
  const barrelRes = room.handleBlueprintPlaceBuild(chief.id, 'storage_barrel', barrelX, barrelY);
  assert.equal(barrelRes.ok, true, `Storage Barrel inside Townhall failed: ${barrelRes.error}`);
  const barrel = barrelRes.chest!;
  assert.equal(barrel.variant, 'barrel');
  assert.equal(barrel.slots.length, CONFIG.CHEST_SLOTS);

  // Set Display Sign on Storage Barrel
  chief.x = barrel.x;
  chief.y = barrel.y + 48;
  const signRes = room.handleSetChestSign(chief.id, barrel.id, 'wheat');
  assert.equal(signRes.ok, true, signRes.error);
  assert.equal(barrel.signItemId, 'wheat');

  // 4. Place 2-tile Bench Chair in the OUTER CORNER of the 7x6 Townhall (-160, -160) & verify walls CANNOT be placed inside hallway!
  chief.x = townhall.x - 128;
  chief.y = townhall.y - 128;
  chief.inventory[1] = { itemId: 'wood', count: 64 };
  chief.inventory[3] = { itemId: 'stone', count: 20 };
  const cornerBenchRes = room.handleBlueprintPlaceBuild(chief.id, 'bench_chair', snapGridLine(townhall.x - 160), snapTileCenter(townhall.y - 160), undefined, 0);
  assert.equal(cornerBenchRes.ok, true, `Corner Bench inside Townhall failed: ${cornerBenchRes.error}`);
  const wallInsideHall = room.handleBlueprintPlaceBuild(chief.id, 'wooden_wall', snapGridLine(townhall.x), snapGridLine(townhall.y), 'h', 0);
  assert.equal(wallInsideHall.ok, false, 'Wall inside Townhall hallway must be blocked');
  assert.match(wallInsideHall.error || '', /inside a structure/i);
  const wall1x1InsideHall = room.handleBlueprintPlaceBuild(chief.id, 'wooden_wall_1x1', snapTileCenter(townhall.x - 64), snapGridLine(townhall.y), 'h', 0);
  assert.equal(wall1x1InsideHall.ok, false, '1x1 Wall inside Townhall hallway must be blocked');
  chief.x = townhall.x + 256;
  chief.y = townhall.y;
  const wallFlushOutside = room.handleBlueprintPlaceBuild(chief.id, 'wooden_wall', snapGridLine(townhall.x + 224), snapGridLine(townhall.y), 'v', 0);
  assert.equal(wallFlushOutside.ok, true, `Exterior flush wall beside Townhall should remain allowed: ${wallFlushOutside.error}`);

  // Also test rotatable Bench Chair & 2-player sitting inside Townhall
  chief.x = townhall.x + 64;
  chief.y = townhall.y;
  const benchRes = room.handleBlueprintPlaceBuild(chief.id, 'bench_chair', snapGridLine(townhall.x + 64), snapTileCenter(townhall.y - 64), undefined, 0);
  assert.equal(benchRes.ok, true, `Bench inside Townhall failed: ${benchRes.error}`);
  const bench = benchRes.structure!;
  assert.equal(bench.tilesW, 2);
  assert.equal(bench.tilesH, 1);

  const rotBench = room.handleBlueprintRotateEntity(chief.id, 'structure', bench.id);
  assert.equal(rotBench.ok, true, rotBench.error);
  assert.equal(bench.tilesW, 1);
  assert.equal(bench.tilesH, 2);

  // Two players sit on the bench simultaneously; third player sees bench full; moving auto-stands!
  chief.x = bench.x + 48;
  chief.y = bench.y;
  const sit1 = room.handleSitBench(chief.id, bench.id);
  assert.equal(sit1.ok, true, sit1.error);
  assert.equal(sit1.seated, true);
  assert.equal(sit1.seatIdx, 0);

  const guest2 = room.joinPlayer({ id: 'p23-g2', username: 'SitterTwo', elo: 1200, isAdmin: false }).player!;
  guest2.x = bench.x + 48;
  guest2.y = bench.y;
  const sit2 = room.handleSitBench(guest2.id, bench.id);
  assert.equal(sit2.ok, true, sit2.error);
  assert.equal(sit2.seatIdx, 1);

  const guest3 = room.joinPlayer({ id: 'p23-g3', username: 'SitterThree', elo: 1200, isAdmin: false }).player!;
  guest3.x = bench.x + 48;
  guest3.y = bench.y;
  const sit3 = room.handleSitBench(guest3.id, bench.id);
  assert.equal(sit3.ok, false);
  assert.match(sit3.error || '', /full/i);

  // Chief moves -> automatically stands up on simulation tick!
  room.handleInputState(chief.id, 1, 0, 0, false, 1);
  room.stepSimulation(0.05);
  assert.equal(chief.seatedBenchId, null);

  // Blueprint remove on Storage Barrel stores 'storage_barrel' (NOT 'wooden_chest')
  const rmBarrel = room.handleBlueprintRemoveEntity(chief.id, 'chest', barrel.id);
  assert.equal(rmBarrel.ok, true, rmBarrel.error);
  assert.equal(rmBarrel.storedItemId, 'storage_barrel');
  assert.equal(ctx.blueprintService.getStoredBuildCount(chief.tribeId!, 'storage_barrel'), 1);
});

test('Phase 23: Connected Wooden Tile (2 wood) & Stone Tile (2 stone) uncapped placement, walkable, coexist under builds & persist', () => {
  const { room, ctx, chief, clearX, clearY } = createHarness();
  const wtDef = getItemDef('wooden_tile')!;
  const stDef = getItemDef('stone_tile')!;
  assert.deepEqual(wtDef.recipe?.costs, [{ itemId: 'wood', count: 2 }]);
  assert.deepEqual(stDef.recipe?.costs, [{ itemId: 'stone', count: 2 }]);

  chief.inventory[0] = { itemId: 'blueprint', count: 1 };
  chief.inventory[1] = { itemId: 'wood', count: 64 };
  chief.inventory[2] = { itemId: 'wood', count: 64 };
  chief.inventory[3] = { itemId: 'stone', count: 64 };
  chief.inventory[4] = { itemId: 'stone', count: 64 };
  chief.activeSlot = 0;

  // Place 40 floor tiles (well beyond typical structure caps) — must remain strictly uncapped!
  for (let i = 0; i < 20; i++) {
    const gx = snapTileCenter(clearX - 256 + (i % 5) * 64);
    const gy = snapTileCenter(clearY - 256 + Math.floor(i / 5) * 64);
    chief.x = gx;
    chief.y = gy;
    const r = room.handleBlueprintPlaceBuild(chief.id, 'wooden_tile', gx, gy);
    assert.equal(r.ok, true, `Wooden tile #${i} failed: ${r.error}`);
  }
  for (let i = 0; i < 20; i++) {
    const gx = snapTileCenter(clearX + 128 + (i % 5) * 64);
    const gy = snapTileCenter(clearY - 256 + Math.floor(i / 5) * 64);
    chief.x = gx;
    chief.y = gy;
    const r = room.handleBlueprintPlaceBuild(chief.id, 'stone_tile', gx, gy);
    assert.equal(r.ok, true, `Stone tile #${i} failed: ${r.error}`);
  }
  assert.equal(ctx.placedFloorTiles.size, 40);

  // Chest can be placed directly ON TOP of a floor tile!
  const sampleWoodTile = ctx.placedFloorTiles.get(floorTileKey(snapTileCenter(clearX - 256), snapTileCenter(clearY - 256)))!;
  chief.x = sampleWoodTile.gx;
  chief.y = sampleWoodTile.gy + 48;
  const chestOnFloor = room.handleBlueprintPlaceBuild(chief.id, 'wooden_chest', sampleWoodTile.gx, sampleWoodTile.gy);
  assert.equal(chestOnFloor.ok, true, `Chest on floor tile failed: ${chestOnFloor.error}`);

  // Hoe tilling over an existing floor tile is cleanly blocked
  const sampleStoneTile = ctx.placedFloorTiles.get(floorTileKey(snapTileCenter(clearX + 128), snapTileCenter(clearY - 256)))!;
  chief.x = sampleStoneTile.gx;
  chief.y = sampleStoneTile.gy;
  chief.inventory[5] = { itemId: 'wooden_hoe', count: 1 };
  chief.activeSlot = 5;
  const tillOnStone = room.handleUseOrPlaceItem(chief.id, sampleStoneTile.gx, sampleStoneTile.gy);
  assert.equal(tillOnStone.ok, false);

  // Cold restart persistence round-trip preserves all 40 floor tiles!
  const row = serializeWorldRoom(room, 'asia', Date.now());
  const room2 = new WorldRoom(20261215, null);
  hydrateWorldRoomFromRow(room2, row, Date.now());
  assert.equal(room2.placedFloorTiles.size, 40);
  assert.equal(room2.placedFloorTiles.get(sampleStoneTile.key)?.kind, 'stone_tile');

  // Blueprint removal stores the floor tile back into Blueprint vault!
  chief.activeSlot = 0;
  const rmFloor = room.handleBlueprintRemoveEntity(chief.id, 'floor_tile', sampleStoneTile.id);
  assert.equal(rmFloor.ok, true, rmFloor.error);
  assert.equal(rmFloor.storedItemId, 'stone_tile');
  assert.equal(ctx.placedFloorTiles.size, 39);

  // Verify Chest & Storage Barrel combined limit is 20 per survivor (1 already placed on floor + 19 more = 20 allowed; 21st rejected)
  assert.equal(CONFIG.MAX_CHESTS_PER_PLAYER, 20);
  for (let c = 0; c < 19; c++) {
    const cx = snapTileCenter(clearX - 256 + (c % 5) * 64);
    const cy = snapTileCenter(clearY + 64 + Math.floor(c / 5) * 64);
    chief.x = cx;
    chief.y = cy + 48;
    chief.inventory[1] = { itemId: 'wood', count: 32 };
    chief.inventory[2] = { itemId: 'stone', count: 32 };
    chief.inventory[3] = { itemId: 'rope', count: 32 };
    const r = room.handleBlueprintPlaceBuild(chief.id, c % 2 === 0 ? 'wooden_chest' : 'storage_barrel', cx, cy);
    assert.equal(r.ok, true, `Chest/barrel #${c + 2} (within 20 cap) failed: ${r.error}`);
  }
  assert.equal(ctx.placedChests.size, 20, 'Expected 20 chests/barrels placed');

  // 21st chest/barrel must be cleanly rejected with Maximum 20 error
  const cx21 = snapTileCenter(clearX + 128);
  const cy21 = snapTileCenter(clearY + 64);
  chief.x = cx21;
  chief.y = cy21 + 48;
  chief.inventory[1] = { itemId: 'wood', count: 32 };
  chief.inventory[3] = { itemId: 'rope', count: 32 };
  const overCap = room.handleBlueprintPlaceBuild(chief.id, 'storage_barrel', cx21, cy21);
  assert.equal(overCap.ok, false, '21st chest/barrel must be rejected');
  assert.match(overCap.error || '', /Maximum 20/i);

  for (let k = 0; k < 5; k++) {
    const cx = snapTileCenter(clearX - 192 + k * 64);
    const cy = snapTileCenter(clearY + 384);
    chief.x = cx;
    chief.y = cy + 64;
    chief.inventory[1] = { itemId: 'wood', count: 32 };
    chief.inventory[2] = { itemId: 'stone', count: 32 };
    const r = room.handleBlueprintPlaceBuild(chief.id, 'composter', cx, cy);
    assert.equal(r.ok, true, `Uncapped composter #${k} failed: ${r.error}`);
  }
});

test('Phase 23: Flying birds can soar over Townhall/Huts but NEVER land inside or enter enclosed structures', () => {
  const { room, ctx, chief, clearX, clearY } = createHarness();
  chief.inventory[0] = { itemId: 'blueprint', count: 1 };
  chief.inventory[1] = { itemId: 'wood', count: 64 };
  chief.inventory[2] = { itemId: 'wood', count: 64 };
  chief.inventory[3] = { itemId: 'wood', count: 32 };
  chief.inventory[4] = { itemId: 'stone', count: 64 };
  chief.inventory[5] = { itemId: 'stone', count: 64 };
  chief.inventory[6] = { itemId: 'rope', count: 50 };
  chief.activeSlot = 0;

  const thRes = room.handleBlueprintPlaceBuild(chief.id, 'townhall', snapTileCenter(clearX), snapGridLine(clearY), undefined, 0);
  assert.equal(thRes.ok, true, thRes.error);
  const townhall = thRes.structure!;

  const sparrow = ctx.animalService.animals.find((a) => a.kind === 'sparrow' && !a.isDead)!;
  assert.ok(sparrow, 'Expected a sparrow in world');
  sparrow.x = townhall.x;
  sparrow.y = townhall.y;
  sparrow.isAirborne = true;
  sparrow.birdPhaseUntil = Date.now() - 1000;
  sparrow.wanderTargetX = townhall.x + 420;
  sparrow.wanderTargetY = townhall.y;
  chief.x = townhall.x;
  chief.y = townhall.y;

  // Stepping simulation while sparrow is directly over Townhall must keep it airborne (flying OVER roof, never landing inside!)
  room.stepSimulation(0.05);
  assert.equal(sparrow.isAirborne, true, 'Airborne bird over Townhall must NOT land inside the structure');

  // If a grounded bird somehow ends up inside a structure, it immediately lifts off instead of staying trapped indoors
  sparrow.x = townhall.x;
  sparrow.y = townhall.y;
  sparrow.isAirborne = false;
  sparrow.fleeUntil = 0;
  room.stepSimulation(0.05);
  assert.equal(sparrow.isAirborne, true, 'Grounded bird caught inside Townhall must take off immediately');
});

test('Phase 23: Floor tiles allowed on dry beach sand, strictly blocked on ocean/water/mud', () => {
  const { room, ctx, chief } = createHarness();
  const main = ARCHIPELAGO_ISLANDS[0];
  let sandX = 0;
  let sandY = 0;
  let seaX = 0;
  let seaY = 0;
  for (let dx = Math.round(main.rx * 0.72); dx <= Math.round(main.rx * 1.35); dx += 64) {
    const px = snapTileCenter(main.cx + dx);
    const py = snapTileCenter(main.cy);
    const info = classifyArchipelagoPoint(px, py, ctx.world.size);
    const isWaterOrMud = ctx.world.overlapsWaterOrMud(px, py, 24);
    if (!sandX && info.zone === 'beach_sand' && !isWaterOrMud && !ctx.world.overlapsAnySolid(px, py, 48)) {
      sandX = px;
      sandY = py;
    }
    if (sandX && !seaX && info.isSeawater) {
      seaX = px;
      seaY = py;
      break;
    }
  }
  assert.ok(sandX > 0 && seaX > 0, `Expected dry beach sand and seawater coordinates, got sand=${sandX} sea=${seaX}`);

  // Place Pole Banners near sand & near shoreline so both spots are inside claimed territory
  chief.inventory[0] = { itemId: 'blueprint', count: 1 };
  chief.inventory[1] = { itemId: 'wood', count: 64 };
  chief.inventory[2] = { itemId: 'rope', count: 32 };
  chief.inventory[3] = { itemId: 'stone', count: 64 };
  chief.inventory[4] = { itemId: 'wool', count: 32 };
  chief.activeSlot = 0;
  chief.x = sandX - 64;
  chief.y = sandY;
  const banRes = room.handleBlueprintPlaceBuild(chief.id, 'pole_banner', snapGridLine(sandX - 64), snapGridLine(sandY));
  assert.equal(banRes.ok, true, `Beach Pole Banner failed: ${banRes.error}`);

  // Laying Wooden Tile on dry beach sand MUST succeed!
  chief.x = sandX;
  chief.y = sandY;
  const sandTileRes = room.handleBlueprintPlaceBuild(chief.id, 'wooden_tile', sandX, sandY);
  assert.equal(sandTileRes.ok, true, `Floor tile on dry beach sand failed: ${sandTileRes.error}`);

  // Laying Stone Tile on seawater/ocean (using banner just inland of shoreline) MUST be blocked!
  const shoreBannerX = snapGridLine(seaX - 256);
  chief.x = shoreBannerX;
  chief.y = seaY;
  const banShore = room.handleBlueprintPlaceBuild(chief.id, 'pole_banner', shoreBannerX, snapGridLine(seaY));
  if (banShore.ok) {
    chief.x = seaX - 64;
    chief.y = seaY;
    const seaTileRes = room.handleBlueprintPlaceBuild(chief.id, 'stone_tile', seaX, seaY);
    assert.equal(seaTileRes.ok, false, 'Floor tile on ocean/water must be blocked');
    assert.match(seaTileRes.error || '', /water, mud, or ocean/i);
  }

  // Laying Stone Tile on mud patch MUST be blocked!
  const mud = ctx.world.mudPatches.find(
    (m) =>
      !ctx.world.overlapsWaterOrMud(snapGridLine(m.x - 256), snapGridLine(m.y), 48) &&
      !ctx.world.overlapsAnySolid(snapGridLine(m.x - 256), snapGridLine(m.y), 48)
  );
  assert.ok(mud, 'Expected at least one mud patch with clear ground nearby');
  const mx = snapTileCenter(mud.x);
  const my = snapTileCenter(mud.y);
  const bmx = snapGridLine(mud.x - 256);
  const bmy = snapGridLine(mud.y);
  chief.x = bmx;
  chief.y = bmy;
  const banMud = room.handleBlueprintPlaceBuild(chief.id, 'pole_banner', bmx, bmy);
  assert.equal(banMud.ok, true, `Mud Pole Banner failed: ${banMud.error}`);
  chief.x = mx;
  chief.y = my;
  const mudTileRes = room.handleBlueprintPlaceBuild(chief.id, 'stone_tile', mx, my);
  assert.equal(mudTileRes.ok, false, 'Floor tile on mud must be blocked');
  assert.match(mudTileRes.error || '', /water, mud, or ocean/i);
});

test('Moving rotatable structures persists updated rotationQuarter and orientation', () => {
  const { room, chief, clearX, clearY } = createHarness();
  chief.inventory[0] = { itemId: 'blueprint', count: 1 };
  chief.inventory[1] = { itemId: 'wood', count: 64 };
  chief.inventory[2] = { itemId: 'stone', count: 64 };
  chief.inventory[3] = { itemId: 'water_bucket', count: 6 };
  chief.inventory[4] = { itemId: 'wheat', count: 32 };
  chief.inventory[5] = { itemId: 'stick', count: 16 };
  chief.inventory[6] = { itemId: 'coal', count: 16 };
  chief.activeSlot = 0;

  // 1. Well Water rotated during blueprint move
  chief.x = clearX - 192;
  chief.y = clearY - 128;
  const wellRes = room.handleBlueprintPlaceBuild(
    chief.id,
    'well_water',
    snapGridLine(clearX - 192),
    snapGridLine(clearY - 192),
    undefined,
    0
  );
  assert.equal(wellRes.ok, true, `Well Water place failed: ${wellRes.error}`);
  const well = wellRes.structure!;
  assert.equal(well.rotationQuarter, 0);

  const wellMove = room.handleBlueprintMoveEntity(
    chief.id,
    'structure',
    well.id,
    snapGridLine(clearX - 128),
    snapGridLine(clearY - 192),
    undefined,
    2
  );
  assert.equal(wellMove.ok, true, `Well Water move+rotate failed: ${wellMove.error}`);
  assert.equal(well.rotationQuarter, 2);

  // 2. Haybale placed from hotbar and rotated during blueprint move
  chief.inventory[4] = { itemId: 'haybale', count: 2 };
  chief.activeSlot = 4;
  chief.x = clearX + 64;
  chief.y = clearY - 128;
  const hayPlace = room.handleUseOrPlaceItem(
    chief.id,
    snapTileCenter(clearX + 64),
    snapTileCenter(clearY - 192),
    undefined,
    0
  );
  assert.equal(hayPlace.ok, true, `Haybale hotbar place failed: ${hayPlace.error}`);
  const hay = Array.from(room.placedStructures.values()).find((s) => s.kind === 'haybale');
  assert.ok(hay, 'Expected placed haybale structure');
  chief.activeSlot = 0;
  chief.x = clearX + 128;
  chief.y = clearY - 192;
  const hayMove = room.handleBlueprintMoveEntity(
    chief.id,
    'structure',
    hay.id,
    snapTileCenter(clearX + 128),
    snapTileCenter(clearY - 192),
    undefined,
    3
  );
  assert.equal(hayMove.ok, true, `Haybale move+rotate failed: ${hayMove.error}`);
  assert.equal(hay.rotationQuarter, 3);

  // 3. Wooden Wall rotated during blueprint move
  chief.x = clearX + 192;
  chief.y = clearY + 64;
  const wallRes = room.handleBlueprintPlaceBuild(
    chief.id,
    'wooden_wall',
    snapGridLine(clearX + 192),
    snapGridLine(clearY + 128),
    'h',
    0
  );
  assert.equal(wallRes.ok, true, `Wall place failed: ${wallRes.error}`);
  const wall = wallRes.wall!;
  assert.equal(wall.orientation, 'h');
  const wallMove = room.handleBlueprintMoveEntity(
    chief.id,
    'wall',
    wall.id,
    snapGridLine(clearX + 256),
    snapGridLine(clearY + 128),
    'v',
    0
  );
  assert.equal(wallMove.ok, true, `Wall move+rotate failed: ${wallMove.error}`);
  assert.equal(wall.orientation, 'v');
});

test('Accurate flush placement beside walls, gates, and chests without false blocking', () => {
  const { room, chief, clearX, clearY } = createHarness();
  chief.inventory[0] = { itemId: 'blueprint', count: 1 };
  chief.inventory[1] = { itemId: 'wood', count: 200 };
  chief.inventory[2] = { itemId: 'stone', count: 200 };
  chief.inventory[3] = { itemId: 'rope', count: 64 };
  chief.inventory[4] = { itemId: 'wool', count: 64 };
  chief.activeSlot = 0;

  // Horizontal wall along top boundary of a 3x3 windmill spot
  const wmX = snapTileCenter(clearX - 192);
  const wmY = snapTileCenter(clearY - 128);
  const topWallY = wmY - 96; // exact flush top grid line of the 3x3 windmill
  chief.x = wmX;
  chief.y = wmY;
  const topWall = room.handleBlueprintPlaceBuild(chief.id, 'wooden_wall', snapGridLine(wmX), topWallY, 'h', 0);
  assert.equal(topWall.ok, true, `Top flush wall failed: ${topWall.error}`);

  // Two chests flush along the right edge of the 3x3 windmill
  const rightChestX = wmX + 128;
  chief.x = rightChestX;
  chief.y = wmY;
  const c1 = room.handleBlueprintPlaceBuild(chief.id, 'wooden_chest', rightChestX, wmY - 64);
  const c2 = room.handleBlueprintPlaceBuild(chief.id, 'wooden_chest', rightChestX, wmY);
  assert.equal(c1.ok, true, `Flush right chest #1 failed: ${c1.error}`);
  assert.equal(c2.ok, true, `Flush right chest #2 failed: ${c2.error}`);

  // Place Windmill flush below the wall & left of both chests
  chief.x = wmX;
  chief.y = wmY + 96;
  const wmRes = room.handleBlueprintPlaceBuild(chief.id, 'windmill', wmX, wmY, undefined, 0);
  assert.equal(wmRes.ok, true, `Windmill flush beside wall & chests failed: ${wmRes.error}`);
  const wm = wmRes.structure!;

  // Moving the Windmill in-place with rotation MUST succeed (never falsely blocked!)
  const wmMove = room.handleBlueprintMoveEntity(chief.id, 'structure', wm.id, wmX, wmY, undefined, 1);
  assert.equal(wmMove.ok, true, `Windmill move+rotate on flush spot failed: ${wmMove.error}`);
  assert.equal(wm.rotationQuarter, 1);

  // Moving the Windmill ON TOP of the horizontal wall (cutting through interior) MUST be blocked!
  const wmIntoWall = room.handleBlueprintMoveEntity(chief.id, 'structure', wm.id, wmX, wmY - 64, undefined, 1);
  assert.equal(wmIntoWall.ok, false, 'Windmill overlapping wall interior must be blocked');

  // Vertical Wall Gate + flush adjacent Storage Barrel & 1x1 Wall beside barrel
  const gateX = snapGridLine(clearX + 192);
  const gateY = snapGridLine(clearY + 64);
  chief.x = gateX + 64;
  chief.y = gateY;
  const gateRes = room.handleBlueprintPlaceBuild(chief.id, 'wall_gate', gateX, gateY, undefined, 1);
  assert.equal(gateRes.ok, true, `Vertical wall_gate failed: ${gateRes.error}`);

  const barrelX = gateX + 32;
  const barrelY = gateY - 32;
  const barrelRes = room.handleBlueprintPlaceBuild(chief.id, 'storage_barrel', barrelX, barrelY);
  assert.equal(barrelRes.ok, true, `Storage barrel flush beside vertical gate failed: ${barrelRes.error}`);

  const w1x1Res = room.handleBlueprintPlaceBuild(chief.id, 'wooden_wall_1x1', barrelX, barrelY - 32, 'h', 0);
  assert.equal(w1x1Res.ok, true, `1x1 wall flush beside storage barrel failed: ${w1x1Res.error}`);
});
