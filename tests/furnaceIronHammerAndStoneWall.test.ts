import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFIG } from '../src/config/index.js';
import { getItemDef, getItemNetId } from '../src/data/items/index.js';
import type { PlayerProfileData } from '../src/models/types.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import { handleFurnaceActionCore, stepCompostersCore, stepFurnacesCore } from '../src/world/handlers/building/FurnaceSmeltHandler.js';
import { handleWallHammerActionCore } from '../src/world/handlers/building/WallHammerHandler.js';
import { snapGridLine, snapTileCenter } from '../src/world/handlers/roomContext.js';

function createMasonryHarness() {
  const room = new WorldRoom(20261225, null);
  const playerEvents: Array<{ playerId: string; payload: Record<string, unknown> }> = [];
  const rosterEvents: Array<Record<string, unknown>> = [];
  room.setCallbacks({
    onBinarySnapshot: () => {},
    onPlayerEvent: (pid, payload) => playerEvents.push({ playerId: pid, payload }),
    onProximityEvent: () => {},
    onRosterEvent: (payload) => rosterEvents.push(payload)
  });

  const join = (profile: PlayerProfileData) => {
    const res = room.joinPlayer(profile);
    assert.equal(res.ok, true);
    const p = res.player!;
    p.spawnProtectedUntil = 0;
    return p;
  };

  const ctx = room.getRoomContext();
  let clearX = snapGridLine(CONFIG.SPAWN_CENTER);
  let clearY = snapGridLine(CONFIG.SPAWN_CENTER);
  outer: for (let dy = -3200; dy <= 3200; dy += 128) {
    for (let dx = -3200; dx <= 3200; dx += 128) {
      const cx = snapGridLine(CONFIG.SPAWN_CENTER + dx);
      const cy = snapGridLine(CONFIG.SPAWN_CENTER + dy);
      if (
        !ctx.world.overlapsWaterOrMud(cx, cy, 520) &&
        !ctx.world.overlapsAnySolid(cx, cy, 520)
      ) {
        clearX = cx;
        clearY = cy;
        break outer;
      }
    }
  }

  return { room, ctx, playerEvents, rosterEvents, join, clearX, clearY };
}

function giveItem(room: WorldRoom, playerId: string, itemId: string, count: number): void {
  const ctx = room.getRoomContext();
  const p = ctx.playersById.get(playerId)!;
  ctx.addItemToSlots(p.inventory, p.unlockedSlots, itemId, count);
}

test('Catalog wire compatibility: barrett_m82a1 remains netId 99 and new masonry items append cleanly', () => {
  assert.equal(getItemNetId('barrett_m82a1'), 99);

  const ingot = getItemDef('iron_ingot');
  const hammer = getItemDef('iron_hammer');
  const furnace = getItemDef('furnace');
  const stoneWall = getItemDef('stone_wall');
  const stoneWall1x1 = getItemDef('stone_wall_1x1');

  assert.ok(ingot && ingot.netId > 100);
  assert.ok(hammer && hammer.netId > ingot.netId);
  assert.ok(furnace && furnace.netId > hammer.netId);
  assert.ok(stoneWall && stoneWall.netId > furnace.netId);
  assert.ok(stoneWall1x1 && stoneWall1x1.netId > stoneWall.netId);

  // Verify exact user-requested recipes
  assert.deepEqual(hammer.recipe?.costs, [
    { itemId: 'iron_ingot', count: 15 },
    { itemId: 'stick', count: 12 },
    { itemId: 'wood', count: 1 },
    { itemId: 'rope', count: 2 }
  ]);
  assert.deepEqual(furnace.recipe?.costs, [{ itemId: 'stone', count: 45 }]);
  assert.equal(furnace.placeable?.tilesW, 2);
  assert.equal(furnace.placeable?.tilesH, 2);
  assert.equal(furnace.placeable?.rotatable, true);
  assert.deepEqual(stoneWall.recipe?.costs, [
    { itemId: 'wood', count: 5 },
    { itemId: 'stone', count: 15 }
  ]);
  assert.equal(stoneWall.placeable?.maxHp, 5500);
  assert.equal(stoneWall.placeable?.wallTier, 'stone');
});

test('Stone Furnace: 2x2 rotatable placement outdoors & indoors, scaling fuel, smelting ore to Iron Ingots, and direct collect', () => {
  const { room, ctx, join, clearX, clearY } = createMasonryHarness();
  const smith = join({ id: 'smith-1', username: 'Smith', elo: 1200, isAdmin: false });
  smith.unlockedSlots = 24;
  smith.inventory = Array(24).fill(null);
  smith.inventory[0] = { itemId: 'blueprint', count: 1 };
  smith.activeSlot = 0;
  smith.x = clearX;
  smith.y = clearY;

  const tribeRes = room.handleCreateTribe(smith.id, 'Ironworks', 'IRON', 'public');
  assert.equal(tribeRes.ok, true);

  // Place Tribe Totem
  giveItem(room, smith.id, 'wood', 64);
  giveItem(room, smith.id, 'stone', 64);
  giveItem(room, smith.id, 'rope', 16);
  const totemPlace = room.handleBlueprintPlaceBuild(smith.id, 'tribe_totem', clearX, clearY);
  assert.equal(totemPlace.ok, true, totemPlace.error);

  // Place 2x2 rotatable Stone Furnace outdoors for 45 stone
  giveItem(room, smith.id, 'stone', 64);
  const furnaceX = snapGridLine(clearX + 128);
  const furnaceY = snapGridLine(clearY);
  const stoneBefore = ctx.countPlayerItem(smith, 'stone');
  const fRes = room.handleBlueprintPlaceBuild(smith.id, 'furnace', furnaceX, furnaceY, undefined, 1);
  assert.equal(fRes.ok, true, fRes.error);
  assert.equal(stoneBefore - ctx.countPlayerItem(smith, 'stone'), 45);
  const furnace = [...ctx.placedStructures.values()].find((s) => s.kind === 'furnace')!;
  assert.ok(furnace);
  assert.equal(furnace.tilesW, 2);
  assert.equal(furnace.tilesH, 2);
  assert.equal(furnace.rotationQuarter, 1);

  // Load 4 Raw Iron Ore & add 2 Coal (10:00 burn time)
  giveItem(room, smith.id, 'iron_ore', 8);
  giveItem(room, smith.id, 'coal', 4);
  const loadOre = handleFurnaceActionCore(ctx, smith.id, furnace.id, 'load_ore', undefined, 4);
  assert.equal(loadOre.ok, true, loadOre.error);
  assert.equal(furnace.furnaceOreCount, 4);
  assert.equal(ctx.countPlayerItem(smith, 'iron_ore'), 4);

  const beforeFuel = Date.now();
  const addFuel = handleFurnaceActionCore(ctx, smith.id, furnace.id, 'add_fuel', 'coal', 2);
  assert.equal(addFuel.ok, true, addFuel.error);
  const burnRemaining = (furnace.litUntil || 0) - beforeFuel;
  assert.ok(burnRemaining >= 9.9 * 60_000 && burnRemaining <= 10.1 * 60_000, `Expected 10m burn, got ${burnRemaining}ms`);
  assert.equal(furnace.fuelItemId, 'coal');

  // Step furnace through 2 smelt batches (3.5s each)
  const t1 = (furnace.furnaceNextBatchAt || Date.now()) + 10;
  stepFurnacesCore(ctx, t1);
  assert.equal(furnace.furnaceOreCount, 3);
  assert.equal(furnace.furnaceIngotCount, 1);

  const t2 = (furnace.furnaceNextBatchAt || t1) + 10;
  stepFurnacesCore(ctx, t2);
  assert.equal(furnace.furnaceOreCount, 2);
  assert.equal(furnace.furnaceIngotCount, 2);

  // Click output slot -> collects Iron Ingots directly into player inventory
  const col = handleFurnaceActionCore(ctx, smith.id, furnace.id, 'collect');
  assert.equal(col.ok, true, col.error);
  assert.equal(col.collected, 2);
  assert.equal(furnace.furnaceIngotCount, 0);
  assert.equal(ctx.countPlayerItem(smith, 'iron_ingot'), 2);

  // Verify 2x2 Stone Furnace can also be placed INDOORS inside an enclosed 4x4 custom structural building
  giveItem(room, smith.id, 'wood', 192);
  giveItem(room, smith.id, 'stone', 128);
  giveItem(room, smith.id, 'rope', 16);
  const bx = snapGridLine(clearX - 320);
  const by = snapGridLine(clearY);
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      const fx = bx - 96 + col * 64;
      const fy = by - 96 + row * 64;
      smith.x = fx;
      smith.y = fy;
      assert.equal(room.handleBlueprintPlaceBuild(smith.id, 'wooden_tile', fx, fy).ok, true);
    }
  }
  smith.x = bx;
  smith.y = by;
  assert.equal(room.handleBlueprintPlaceBuild(smith.id, 'build_wall_2x2', bx - 64, by - 128, 'h').ok, true);
  assert.equal(room.handleBlueprintPlaceBuild(smith.id, 'build_wall_2x2', bx + 64, by - 128, 'h').ok, true);
  assert.equal(room.handleBlueprintPlaceBuild(smith.id, 'build_wall_2x2', bx - 64, by + 128, 'h').ok, true);
  assert.equal(room.handleBlueprintPlaceBuild(smith.id, 'build_wall_2x2', bx + 64, by + 128, 'h').ok, true);
  assert.equal(room.handleBlueprintPlaceBuild(smith.id, 'build_wall_2x2', bx - 128, by - 64, 'v').ok, true);
  assert.equal(room.handleBlueprintPlaceBuild(smith.id, 'build_wall_2x2', bx - 128, by + 64, 'v').ok, true);
  assert.equal(room.handleBlueprintPlaceBuild(smith.id, 'build_wall_2x2', bx + 128, by - 64, 'v').ok, true);
  assert.equal(room.handleBlueprintPlaceBuild(smith.id, 'build_wall_2x2', bx + 128, by + 64, 'v').ok, true);
  smith.x = bx;
  smith.y = by;
  assert.equal(room.structuralRoofEngine.isPointRoofed(bx - 32, by - 32), true);
  const indoorFurnace = room.handleBlueprintPlaceBuild(smith.id, 'furnace', bx, by);
  assert.equal(indoorFurnace.ok, true, indoorFurnace.error);
});

test('Iron Hammer: hand-craft, click-to-fix damaged walls, click-to-upgrade Wood Wall to Stone Wall, and enemy/full rejection', () => {
  const { room, ctx, rosterEvents, join, clearX, clearY } = createMasonryHarness();
  const builder = join({ id: 'builder-1', username: 'Mason', elo: 1200, isAdmin: false });
  const intruder = join({ id: 'intruder-1', username: 'Raider', elo: 1200, isAdmin: false });
  builder.unlockedSlots = 24;
  builder.inventory = Array(24).fill(null);
  builder.inventory[0] = { itemId: 'blueprint', count: 1 };
  builder.activeSlot = 0;
  builder.x = clearX;
  builder.y = clearY;
  intruder.x = clearX + 128;
  intruder.y = clearY;

  assert.equal(room.handleCreateTribe(builder.id, 'Masons', 'MASN', 'public').ok, true);
  giveItem(room, builder.id, 'wood', 64);
  giveItem(room, builder.id, 'stone', 64);
  giveItem(room, builder.id, 'rope', 16);
  assert.equal(room.handleBlueprintPlaceBuild(builder.id, 'tribe_totem', clearX, clearY).ok, true);

  // Craft Iron Hammer with exact recipe (15 iron_ingot, 12 stick, 1 wood, 2 rope)
  giveItem(room, builder.id, 'iron_ingot', 15);
  giveItem(room, builder.id, 'stick', 12);
  giveItem(room, builder.id, 'wood', 1);
  giveItem(room, builder.id, 'rope', 2);
  const craftRes = room.handleCraftItem(builder.id, 'iron_hammer');
  assert.equal(craftRes.ok, true, craftRes.error);
  const hammerSlotIdx = builder.inventory.findIndex((s) => s?.itemId === 'iron_hammer');
  assert.ok(hammerSlotIdx >= 0 && hammerSlotIdx < 8, 'Expected Iron Hammer in hotbar');
  builder.activeSlot = hammerSlotIdx;
  const startDur = builder.inventory[hammerSlotIdx]!.durability!;
  assert.equal(startDur, 260);

  // Place a 2x1 Wooden Wall nearby (while holding Blueprint in slot 0)
  builder.activeSlot = 0;
  giveItem(room, builder.id, 'wood', 32);
  giveItem(room, builder.id, 'stone', 64);
  const wx = snapGridLine(clearX + 128);
  const wy = snapGridLine(clearY);
  assert.equal(room.handleBlueprintPlaceBuild(builder.id, 'wooden_wall', wx, wy, 'h').ok, true);
  builder.activeSlot = hammerSlotIdx;
  const wall = [...ctx.placedWalls.values()][0];
  assert.ok(wall);
  assert.notEqual(wall.wallTier, 'stone');

  // Intruder cannot hammer someone else's wall
  intruder.inventory[0] = { itemId: 'iron_hammer', count: 1, durability: 260 };
  intruder.activeSlot = 0;
  const enemyTry = handleWallHammerActionCore(ctx, intruder.id, wall.id);
  assert.equal(enemyTry.ok, false);

  // Damage Wooden Wall -> Iron Hammer fixes it back to full HP
  wall.hp = wall.maxHp - 800;
  builder.lastSwingAt = 0;
  const woodBeforeFix = ctx.countPlayerItem(builder, 'wood');
  const fixRes = handleWallHammerActionCore(ctx, builder.id, wall.id);
  assert.equal(fixRes.ok, true, fixRes.error);
  assert.equal(fixRes.action, 'fix');
  assert.equal(wall.hp, wall.maxHp);
  assert.ok(ctx.countPlayerItem(builder, 'wood') < woodBeforeFix);
  assert.equal(builder.inventory[hammerSlotIdx]!.durability, startDur - 1);

  // Full-HP Wooden Wall -> Iron Hammer upgrades in-place to Stone Wall (5 wood + 15 stone -> 5500 HP)
  rosterEvents.length = 0;
  builder.lastSwingAt = 0;
  const woodBeforeUpg = ctx.countPlayerItem(builder, 'wood');
  const stoneBeforeUpg = ctx.countPlayerItem(builder, 'stone');
  const upgRes = handleWallHammerActionCore(ctx, builder.id, wall.id);
  assert.equal(upgRes.ok, true, upgRes.error);
  assert.equal(upgRes.action, 'upgrade');
  assert.equal(wall.wallTier, 'stone');
  assert.equal(wall.maxHp, CONFIG.STONE_WALL_MAX_HP);
  assert.equal(wall.hp, CONFIG.STONE_WALL_MAX_HP);
  assert.equal(woodBeforeUpg - ctx.countPlayerItem(builder, 'wood'), 5);
  assert.equal(stoneBeforeUpg - ctx.countPlayerItem(builder, 'stone'), 15);
  assert.ok(rosterEvents.some((e) => e.type === 'WALL_UPDATED'), 'Expected WALL_UPDATED event');

  // Full-HP Stone Wall -> rejected cleanly (no further upgrade needed)
  builder.lastSwingAt = 0;
  const fullStoneTry = handleWallHammerActionCore(ctx, builder.id, wall.id);
  assert.equal(fullStoneTry.ok, false);

  // Damage Stone Wall -> Iron Hammer fixes it using Stone (+2000 HP per swing)
  wall.hp = 4200;
  builder.lastSwingAt = 0;
  const stoneBeforeFix = ctx.countPlayerItem(builder, 'stone');
  const fixStone = handleWallHammerActionCore(ctx, builder.id, wall.id);
  assert.equal(fixStone.ok, true, fixStone.error);
  assert.equal(fixStone.action, 'fix');
  assert.equal(wall.hp, CONFIG.STONE_WALL_MAX_HP);
  assert.ok(ctx.countPlayerItem(builder, 'stone') < stoneBeforeFix);

  // Verify automatic base autosave persists wallTier === 'stone' and Blueprint Vault stores/re-places stone_wall
  const savedSlot = room.blueprintService.getSlot(builder.tribeId!);
  assert.equal(savedSlot?.walls[0]?.wallTier, 'stone');
  builder.activeSlot = 0;
  const remRes = room.handleBlueprintRemoveEntity(builder.id, 'wall', wall.id);
  assert.equal(remRes.ok, true, remRes.error);
  const rePlace = room.handleBlueprintPlaceBuild(builder.id, 'stone_wall', wx, wy, 'h');
  assert.equal(rePlace.ok, true, rePlace.error);
  const reloadedWall = [...ctx.placedWalls.values()][0];
  assert.equal(reloadedWall.wallTier, 'stone');
  assert.equal(reloadedWall.maxHp, CONFIG.STONE_WALL_MAX_HP);
});

test('Unified scaling fuel (1m stick, 2m log, 5m coal up to 32) and interactive drag-station actions', () => {
  const { room, ctx, join, clearX, clearY } = createMasonryHarness();
  const chef = join({ id: 'chef-1', username: 'Chef', elo: 1200, isAdmin: false });
  chef.unlockedSlots = 24;
  chef.inventory = Array(24).fill(null);
  chef.inventory[0] = { itemId: 'blueprint', count: 1 };
  chef.activeSlot = 0;
  chef.x = clearX;
  chef.y = clearY;

  assert.equal(room.handleCreateTribe(chef.id, 'Hearth', 'HRTH', 'public').ok, true);
  giveItem(room, chef.id, 'wood', 160);
  giveItem(room, chef.id, 'stone', 128);
  giveItem(room, chef.id, 'stick', 16);
  giveItem(room, chef.id, 'coal', 32);
  giveItem(room, chef.id, 'clay', 20);
  giveItem(room, chef.id, 'rope', 32);
  giveItem(room, chef.id, 'wool', 16);
  assert.equal(room.handleBlueprintPlaceBuild(chef.id, 'tribe_totem', clearX, clearY).ok, true);

  // Place Campfire, Cooking Pot, Composter, Windmill
  const cfRes = room.handleBlueprintPlaceBuild(chef.id, 'campfire', snapTileCenter(clearX + 128), snapTileCenter(clearY));
  assert.equal(cfRes.ok, true, cfRes.error);
  const cpRes = room.handleBlueprintPlaceBuild(chef.id, 'cooking_pot', snapTileCenter(clearX - 128), snapTileCenter(clearY));
  assert.equal(cpRes.ok, true, cpRes.error);
  const coRes = room.handleBlueprintPlaceBuild(chef.id, 'composter', snapTileCenter(clearX), snapTileCenter(clearY + 128));
  assert.equal(coRes.ok, true, coRes.error);
  const wmRes = room.handleBlueprintPlaceBuild(chef.id, 'windmill', snapTileCenter(clearX), snapTileCenter(clearY - 192));
  assert.equal(wmRes.ok, true, wmRes.error);

  const campfire = [...ctx.placedStructures.values()].find((s) => s.kind === 'campfire')!;
  const pot = [...ctx.placedStructures.values()].find((s) => s.kind === 'cooking_pot')!;
  const composter = [...ctx.placedStructures.values()].find((s) => s.kind === 'composter')!;
  const windmill = [...ctx.placedStructures.values()].find((s) => s.kind === 'windmill')!;

  // Campfire: 32 sticks -> exactly 32 minutes
  giveItem(room, chef.id, 'stick', 32);
  const tStick = Date.now();
  const fStick = room.handleFeedStructure(chef.id, campfire.id, 'stick', 32);
  assert.equal(fStick.ok, true, fStick.error);
  const stickDur = (campfire.litUntil || 0) - tStick;
  assert.ok(stickDur >= 31.9 * 60_000 && stickDur <= 32.1 * 60_000, `Expected 32m, got ${stickDur}ms`);

  // Cooking Pot: drag raw food BEFORE lighting, then add 3 wood logs -> 6 minutes
  giveItem(room, chef.id, 'raw_pork', 10);
  giveItem(room, chef.id, 'wood', 10);
  const dragRaw = room.handleCookMeat(chef.id, pot.id, 'raw_pork', false, 6);
  assert.equal(dragRaw.ok, true, dragRaw.error);
  assert.equal(pot.cookQueue?.raw_pork, 6);

  const tWood = Date.now();
  const fPot = room.handleFeedStructure(chef.id, pot.id, 'wood', 3);
  assert.equal(fPot.ok, true, fPot.error);
  const woodDur = (pot.litUntil || 0) - tWood;
  assert.ok(woodDur >= 5.9 * 60_000 && woodDur <= 6.1 * 60_000, `Expected 6m, got ${woodDur}ms`);
  assert.ok((pot.cookNextBatchAt || 0) > 0, 'Cooking Pot should auto-start simmering queued raw food once lit');

  // Windmill: load_qty 7 wheat directly
  giveItem(room, chef.id, 'wheat', 12);
  const wRes = room.handleWindmillAction(chef.id, windmill.id, 'load_qty', 7);
  assert.equal(wRes.ok, true, wRes.error);
  assert.equal(windmill.millHopperWheat, 7);

  // Composter: load 3 random seeds -> tick 2 batches -> collect into inventory
  giveItem(room, chef.id, 'random_seed', 5);
  const cLoad = room.handleComposterConvert(chef.id, composter.id, 'potato_seed', false, 3, 'load');
  assert.equal(cLoad.ok, true, cLoad.error);
  assert.equal(composter.composterQueue, 3);
  const ct1 = (composter.composterNextBatchAt || Date.now()) + 10;
  stepCompostersCore(ctx, ct1);
  const ct2 = (composter.composterNextBatchAt || ct1) + 10;
  stepCompostersCore(ctx, ct2);
  assert.equal(composter.composterOutput?.potato_seed, 2);
  const cCol = room.handleComposterConvert(chef.id, composter.id, 'potato_seed', false, undefined, 'collect');
  assert.equal(cCol.ok, true, cCol.error);
  assert.equal(ctx.countPlayerItem(chef, 'potato_seed'), 2);
});
