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
    onBinarySnapshot: () => { },
    onPlayerEvent: (playerId, payload) => {
      playerEvents.push({ playerId, payload });
    },
    onProximityEvent: () => { },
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

test('Water Wheel marked In Development and deprecated Shovels/Huts/Townhall completely removed from catalog and crafting', () => {
  const { room, chief, clearX, clearY } = createHarness();
  const catalog = getClientCatalogPayload();
  const wwDef = getItemDef('water_wheel');
  assert.ok(wwDef?.inDevelopment, 'water_wheel must be marked inDevelopment: true');
  assert.equal(catalog.find((c) => c.id === 'water_wheel')?.inDevelopment, true);

  for (const id of ['wooden_shovel', 'stone_shovel', 'townhall', 'hut', 'hut_box']) {
    const def = getItemDef(id);
    assert.equal(def?.deprecated, true, `${id} must remain deprecated in-place for netId stability`);
    assert.equal(catalog.some((c) => c.id === id), false, `${id} must be excluded from client catalog`);
  }

  chief.inventory[0] = { itemId: 'wood', count: 64 };
  chief.inventory[1] = { itemId: 'stone', count: 64 };
  chief.inventory[2] = { itemId: 'clay', count: 64 };
  chief.inventory[3] = { itemId: 'rope', count: 64 };
  chief.inventory[4] = { itemId: 'blueprint', count: 1 };

  assert.equal(room.handleCraftItem(chief.id, 'wooden_shovel').ok, false);
  assert.equal(room.handleCraftItem(chief.id, 'stone_shovel').ok, false);
  assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'townhall', clearX, clearY).ok, false);
  assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'hut', clearX, clearY).ok, false);
  assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'hut_box', clearX, clearY).ok, false);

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
      onBroadcastProximityEvent: () => { },
      onBroadcastGlobalEvent: () => { }
    },
    Date.now(),
    undefined,
    0.55 // Would fail old 0.45 rate, MUST succeed on new 0.90 duck feather drop!
  );
  const featherDrop = drops.find((d) => d.itemId === 'feather');
  assert.ok(featherDrop && featherDrop.count >= 2 && featherDrop.count <= 4, `Duck must drop 2-4 feathers, got ${JSON.stringify(drops)}`);
});

test('Custom Enclosed Townhall Pillar building, indoor Storage Barrel (+30 slots & Sign) + Bench Chair 2-player sitting', () => {
  const { room, ctx, chief, clearX, clearY } = createHarness();

  chief.inventory[0] = { itemId: 'blueprint', count: 1 };
  chief.inventory[1] = { itemId: 'wood', count: 256 };
  chief.inventory[2] = { itemId: 'stone', count: 256 };
  chief.inventory[3] = { itemId: 'rope', count: 64 };
  chief.activeSlot = 0;

  // Build a 4x4 enclosed custom hall: flooring first, then Build Walls + 2x2 Wall Door -> auto-roof!
  const hx = snapGridLine(clearX);
  const hy = snapGridLine(clearY);
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      const fx = hx - 96 + col * 64;
      const fy = hy - 96 + row * 64;
      chief.x = fx;
      chief.y = fy;
      assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'wooden_tile', fx, fy).ok, true);
    }
  }
  chief.x = hx;
  chief.y = hy;
  // North & South walls (each 4 tiles = two 2x2 walls)
  assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'build_wall_2x2', hx - 64, hy - 128, 'h').ok, true);
  assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'build_wall_2x2', hx + 64, hy - 128, 'h').ok, true);
  assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'build_wall_2x2', hx - 64, hy + 128, 'h').ok, true);
  assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'build_wall_2x2', hx + 64, hy + 128, 'h').ok, true);
  // West wall (two 2x2 walls) & East wall (1x1 wall + 2x2 Wall Door + 1x1 wall)
  assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'build_wall_2x2', hx - 128, hy - 64, 'v').ok, true);
  assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'build_wall_2x2', hx - 128, hy + 64, 'v').ok, true);
  assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'build_wall_1x1', hx + 128, hy - 96, 'v').ok, true);
  assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'build_wall_1x1', hx + 128, hy + 96, 'v').ok, true);
  const doorRes = room.handleBlueprintPlaceBuild(chief.id, 'wall_door_2x2', hx + 128, hy, 'v');
  assert.equal(doorRes.ok, true, doorRes.error);
  const hall = room.structuralRoofEngine.getBuildingAtPoint(hx - 32, hy - 32);
  assert.ok(hall, '4x4 floored enclosed hall must auto-generate roof and building');
  assert.equal(hall.maxHp, 1500, '4x4 completed building must have 1,500 shared max HP');

  // Place 1x1 Townhall Pillar inside to designate it as Tribe Townhall
  chief.x = hx - 32;
  chief.y = hy - 32;
  const pillarRes = room.handleBlueprintPlaceBuild(chief.id, 'townhall_pillar', hx - 32, hy - 32);
  assert.equal(pillarRes.ok, true, pillarRes.error);
  assert.equal(room.structuralRoofEngine.buildingsById.get(hall.id)?.isTownhall, true);

  // Place Storage Barrel inside, verify 30 slots, Display Sign, and Blueprint Store -> 'storage_barrel'
  const barrelX = hx - 96;
  const barrelY = hy - 96;
  chief.x = barrelX + 32;
  chief.y = barrelY + 32;
  const barrelRes = room.handleBlueprintPlaceBuild(chief.id, 'storage_barrel', barrelX, barrelY);
  assert.equal(barrelRes.ok, true, `Storage Barrel inside custom hall failed: ${barrelRes.error}`);
  const barrel = barrelRes.chest!;
  assert.equal(barrel.variant, 'barrel');
  assert.equal(barrel.slots.length, CONFIG.CHEST_SLOTS);
  const signRes = room.handleSetChestSign(chief.id, barrel.id, 'wheat');
  assert.equal(signRes.ok, true, signRes.error);
  assert.equal(barrel.signItemId, 'wheat');

  // Place rotatable Bench Chair & test 2-player sitting + auto-stand on move
  chief.x = hx + 32;
  chief.y = hy;
  const benchRes = room.handleBlueprintPlaceBuild(chief.id, 'bench_chair', hx + 64, hy - 32, undefined, 0);
  assert.equal(benchRes.ok, true, `Bench inside custom hall failed: ${benchRes.error}`);
  const bench = benchRes.structure!;
  assert.equal(bench.tilesW, 2);
  assert.equal(bench.tilesH, 1);

  const rotBench = room.handleBlueprintRotateEntity(chief.id, 'structure', bench.id);
  assert.equal(rotBench.ok, true, rotBench.error);
  assert.equal(bench.tilesW, 1);
  assert.equal(bench.tilesH, 2);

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

  room.handleInputState(chief.id, 1, 0, 0, false, 1);
  room.stepSimulation(0.05);
  assert.equal(chief.seatedBenchId, null);

  chief.x = barrel.x + 32;
  chief.y = barrel.y + 32;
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

  // Verify separate Chest (60) & Storage Barrel (60) limits per survivor and updated Composter (10) cap
  assert.equal(CONFIG.MAX_CHESTS_PER_PLAYER, 60);
  assert.equal(CONFIG.MAX_BARRELS_PER_PLAYER, 60);
  for (let c = 0; c < 19; c++) {
    const cx = snapTileCenter(clearX - 256 + (c % 5) * 64);
    const cy = snapTileCenter(clearY + 64 + Math.floor(c / 5) * 64);
    chief.x = cx;
    chief.y = cy + 48;
    chief.inventory[1] = { itemId: 'wood', count: 32 };
    chief.inventory[2] = { itemId: 'stone', count: 32 };
    chief.inventory[3] = { itemId: 'rope', count: 32 };
    const r = room.handleBlueprintPlaceBuild(chief.id, c % 2 === 0 ? 'wooden_chest' : 'storage_barrel', cx, cy);
    assert.equal(r.ok, true, `Chest/barrel #${c + 2} (within 60 cap) failed: ${r.error}`);
  }
  assert.equal(ctx.placedChests.size, 20, 'Expected 20 chests/barrels placed');

  // 21st container is now allowed under the new 60 Wooden Chest + 60 Storage Barrel caps!
  const cx21 = snapTileCenter(clearX + 128);
  const cy21 = snapTileCenter(clearY + 64);
  chief.x = cx21;
  chief.y = cy21 + 48;
  chief.inventory[1] = { itemId: 'wood', count: 32 };
  chief.inventory[3] = { itemId: 'rope', count: 32 };
  const withinNewCap = room.handleBlueprintPlaceBuild(chief.id, 'storage_barrel', cx21, cy21);
  assert.equal(withinNewCap.ok, true, `21st container must succeed under 60 cap: ${withinNewCap.error}`);

  for (let k = 0; k < 5; k++) {
    const cx = snapTileCenter(clearX - 192 + k * 64);
    const cy = snapTileCenter(clearY + 384);
    chief.x = cx;
    chief.y = cy + 64;
    chief.inventory[1] = { itemId: 'wood', count: 32 };
    chief.inventory[2] = { itemId: 'stone', count: 32 };
    const r = room.handleBlueprintPlaceBuild(chief.id, 'composter', cx, cy);
    assert.equal(r.ok, true, `Composter #${k} (within 10 cap) failed: ${r.error}`);
  }
});

test('Flying birds soar over custom enclosed buildings but NEVER land inside them', () => {
  const { room, ctx, chief, clearX, clearY } = createHarness();
  chief.inventory[0] = { itemId: 'blueprint', count: 1 };
  chief.inventory[1] = { itemId: 'wood', count: 256 };
  chief.inventory[2] = { itemId: 'stone', count: 256 };
  chief.activeSlot = 0;

  const rx = snapGridLine(clearX);
  const ry = snapGridLine(clearY);
  chief.x = rx;
  chief.y = ry;
  for (const [dx, dy] of [[-32, -32], [32, -32], [-32, 32], [32, 32]]) {
    assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'wooden_tile', rx + dx, ry + dy).ok, true);
  }
  assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'build_wall_2x2', rx, ry - 64, 'h').ok, true);
  assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'build_wall_2x2', rx, ry + 64, 'h').ok, true);
  assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'build_wall_2x2', rx - 64, ry, 'v').ok, true);
  assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'build_wall_2x2', rx + 64, ry, 'v').ok, true);
  assert.equal(room.structuralRoofEngine.isPointRoofed(rx - 32, ry - 32), true);

  const sparrow = ctx.animalService.animals.find((a) => a.kind === 'sparrow' && !a.isDead)!;
  assert.ok(sparrow, 'Expected a sparrow in world');
  sparrow.x = rx - 32;
  sparrow.y = ry - 32;
  sparrow.isAirborne = true;
  sparrow.birdPhaseUntil = Date.now() - 1000;
  sparrow.wanderTargetX = rx + 420;
  sparrow.wanderTargetY = ry;
  chief.x = rx - 32;
  chief.y = ry - 32;

  room.stepSimulation(0.05);
  assert.equal(sparrow.isAirborne, true, 'Airborne bird over custom roofed building must NOT land inside');

  sparrow.x = rx - 32;
  sparrow.y = ry - 32;
  sparrow.isAirborne = false;
  sparrow.fleeUntil = 0;
  room.stepSimulation(0.05);
  assert.equal(sparrow.isAirborne, true, 'Grounded bird caught inside custom roofed building must take off immediately');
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
