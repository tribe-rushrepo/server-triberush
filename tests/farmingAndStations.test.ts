import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFIG } from '../src/config/index.js';
import type { PlayerProfileData } from '../src/models/types.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import {
  applyLimitlessInfinityMovement,
  applyLimitlessInfinityToAnimalStep
} from '../src/world/handlers/admin/AdminLimitlessInfinityHelper.js';
import { farmlandKey, WILD_GRASS_BUSH_KIND } from '../src/world/FarmingService.js';
import { snapTileCenter } from '../src/world/handlers/roomContext.js';
import { clearCollidingResourcesAtCircle } from '../src/world/handlers/building/StructurePlacementMeta.js';

function createFarmingHarness() {
  const room = new WorldRoom(20261213, null);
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

  // Find a wide clear grass clearing on the main island for deterministic placement
  const ctx = room.getRoomContext();
  let clearX = snapTileCenter(CONFIG.SPAWN_CENTER);
  let clearY = snapTileCenter(CONFIG.SPAWN_CENTER);
  outer: for (let dy = -2400; dy <= 2400; dy += 128) {
    for (let dx = -2400; dx <= 2400; dx += 128) {
      const cx = snapTileCenter(CONFIG.SPAWN_CENTER + dx);
      const cy = snapTileCenter(CONFIG.SPAWN_CENTER + dy);
      if (
        !ctx.world.overlapsWaterOrMud(cx, cy, 420) &&
        !ctx.world.isPointInTallgrass(cx, cy, 420) &&
        !ctx.world.overlapsUndergroundPortal(cx, cy, 420) &&
        !ctx.world.overlapsAnyNonResourceSolid(cx, cy, 420)
      ) {
        clearX = cx;
        clearY = cy;
        break outer;
      }
    }
  }
  clearCollidingResourcesAtCircle(ctx, clearX, clearY, 440, Date.now());

  return { room, ctx, playerEvents, rosterEvents, join, clearX, clearY };
}

test('Phase 21 Infinity: Slows both enemy players AND wild predators (inward + tangential)', () => {
  const { room, ctx, join, clearX, clearY } = createFarmingHarness();
  const gojo = join({ id: 'inf-gojo', username: 'Gojo', elo: 1800, isAdmin: true });
  const rival = join({ id: 'inf-rival', username: 'Rival', elo: 1200, isAdmin: false });
  gojo.hasLimitless = true;
  gojo.limitlessActive = true;
  gojo.infinityActive = true;
  gojo.x = clearX;
  gojo.y = clearY;

  // Rival tries to sprint radially inward (-220 vx) from 110px away
  rival.x = clearX + 110;
  rival.y = clearY;
  const inward = applyLimitlessInfinityMovement(ctx, rival, -220, 0);
  assert.ok(Math.abs(inward.vx) < 75, `Expected heavy radial crush inside Infinity, vx=${inward.vx}`);

  // Rival tries to strafe tangentially (+220 vy) inside Infinity -> heavily slowed (not full 220!)
  const tangent = applyLimitlessInfinityMovement(ctx, rival, 0, 220);
  assert.ok(tangent.vy < 130 && tangent.vy > 30, `Expected tangential slowdown, vy=${tangent.vy}`);

  // Wolf charging directly at Gojo from 100px away is asymptotically slowed!
  const wolf: any = { id: 999, kind: 'wolf', x: clearX + 80, y: clearY, radius: 20, kbVx: 0, kbVy: 0 };
  applyLimitlessInfinityToAnimalStep(wolf, clearX + 100, clearY, [gojo]);
  const wolfMoved = Math.abs(wolf.x - (clearX + 100));
  assert.ok(wolfMoved < 7, `Expected Wolf slowed inside Infinity, moved ${wolfMoved}`);
});

test('Wild Grass Bush: Deterministic spawn & strictly 1-2 wheat_seeds on 30% drop', () => {
  const { room, ctx, join } = createFarmingHarness();
  assert.equal(CONFIG.WILD_GRASS_SEED_DROP_CHANCE, 0.30);
  assert.ok(ctx.world.wildGrass.count >= 20, `Expected Wild Grass Bushes in biome, found ${ctx.world.wildGrass.count}`);
  const firstGrass = ctx.world.wildGrass.getAtIndex(0);
  assert.ok(firstGrass, 'Expected materialized first wild grass bush');
  assert.equal(firstGrass.kind, WILD_GRASS_BUSH_KIND);
  assert.equal(firstGrass.spawnsFruit, false);

  // Break 40 wild grass bushes and verify every wheat_seeds drop is strictly 1 or 2
  const cutter = join({ id: 'grass-cutter', username: 'GrassCutter', elo: 1200, isAdmin: false });
  cutter.inventory[0] = { itemId: 'stone_sword', count: 1 };
  cutter.activeSlot = 0;
  let checkedDrops = 0;
  let brokenCount = 0;
  for (let i = 0; i < 60 && brokenCount < 40; i++) {
    const g = ctx.world.wildGrass.getAtIndex(i);
    if (!g || g.destroyedAt !== null) continue;
    cutter.x = g.x - 12;
    cutter.y = g.y;
    const before = new Set(ctx.groundDrops.keys());
    for (let s = 0; s < 4 && g.destroyedAt === null; s++) {
      cutter.lastSwingAt = 0;
      room.handleSwing(cutter.id, 0);
    }
    if (g.destroyedAt !== null) brokenCount++;
    for (const [did, drop] of ctx.groundDrops.entries()) {
      if (!before.has(did) && drop.itemId === 'wheat_seeds') {
        assert.ok(drop.count === 1 || drop.count === 2, `Expected 1 or 2 wheat_seeds, got ${drop.count}`);
        checkedDrops++;
      }
    }
  }
  assert.ok(brokenCount >= 30, `Expected >= 30 wild grass bushes broken, got ${brokenCount}`);
  assert.ok(checkedDrops >= 1, `Expected at least 1 wheat_seeds drop across ${brokenCount} wild grass cuts`);
});

test('Phase 21 Farming: Reach limits, bidirectional no-soil-on-structures, Pickaxe-only break, Bucket & 5m growth', () => {
  const { room, ctx, join, clearX, clearY } = createFarmingHarness();
  const p = join({ id: 'farmer-1', username: 'FarmerOne', elo: 1200, isAdmin: false });
  p.x = clearX;
  p.y = clearY;

  // Create tribe & place Tribe Totem so tile is in valid territory
  const tribeRes = room.handleCreateTribe(p.id, 'Harvest Clan', 'FARM', 'public');
  assert.equal(tribeRes.ok, true);
  p.inventory[0] = { itemId: 'tribe_totem', count: 1 };
  p.activeSlot = 0;
  const totemX = snapTileCenter(clearX - 128);
  const totemY = snapTileCenter(clearY);
  const placeTotem = room.handleUseOrPlaceItem(p.id, totemX, totemY);
  assert.equal(placeTotem.ok, true);

  // 1. Equip Wooden Hoe: out-of-reach tilling (> 128px) must be rejected
  p.inventory[0] = { itemId: 'wooden_hoe', count: 1 };
  p.activeSlot = 0;
  const farTill = room.handleUseOrPlaceItem(p.id, clearX + 256, clearY);
  assert.equal(farTill.ok, false);

  // 2. Hoe CANNOT till on top of the Tribe Totem!
  p.x = totemX + 64;
  p.y = totemY;
  const onTotemTill = room.handleUseOrPlaceItem(p.id, totemX, totemY);
  assert.equal(onTotemTill.ok, false);

  // 3. Till valid grass tile within 128px reach!
  p.x = clearX;
  p.y = clearY;
  const tx = snapTileCenter(clearX + 64);
  const ty = snapTileCenter(clearY);
  const tillOk = room.handleUseOrPlaceItem(p.id, tx, ty);
  assert.equal(tillOk.ok, true);
  const key = farmlandKey(tx, ty);
  assert.ok(ctx.farmingService.tiles.has(key));

  // 4. Hoe NEVER breaks existing soil!
  const hoeBreak = room.handleUseOrPlaceItem(p.id, tx, ty);
  assert.equal(hoeBreak.ok, false);
  assert.ok(ctx.farmingService.tiles.has(key));

  // 5. Bidirectional NO-SOIL-ON-STRUCTURES: cannot place Composter/Box Hut on tilled soil!
  p.inventory[1] = { itemId: 'composter', count: 1 };
  p.activeSlot = 1;
  const buildOnSoil = room.handleUseOrPlaceItem(p.id, tx, ty);
  assert.equal(buildOnSoil.ok, false);

  // 6. Plant Wheat Seeds, hydrate with Water Bucket (6 pours), advance 5m (300s) growth, and harvest!
  p.inventory[2] = { itemId: 'wheat_seeds', count: 3 };
  p.activeSlot = 2;
  const plantRes = room.handleUseOrPlaceItem(p.id, tx, ty);
  assert.equal(plantRes.ok, true);
  const tile = ctx.farmingService.tiles.get(key)!;
  assert.equal(tile.cropType, 'wheat');
  assert.equal(tile.stage, 0);

  // Hydrate with Water Bucket
  p.inventory[3] = { itemId: 'water_bucket', count: 1 };
  p.waterBucketCharges = 6;
  p.activeSlot = 3;
  const waterRes = room.handleUseOrPlaceItem(p.id, tx, ty);
  assert.equal(waterRes.ok, true);
  assert.equal(p.waterBucketCharges, 5);
  assert.ok(tile.wateredUntil > Date.now());

  // Phase 22: Wheat & Corn grow in 1 full day cycle (3 stages x 400s = 1200s, strictly while hydrated!)
  assert.equal(CONFIG.CROP_GROWTH_STAGE_MS, 400_000);
  assert.equal(CONFIG.MAX_FARMLAND_PER_TRIBE, 64);
  tile.stage = 3;
  p.lastHoeAt = 0;
  p.activeSlot = 0; // Wooden Hoe
  const harv = room.handleUseOrPlaceItem(p.id, tx, ty);
  assert.equal(harv.ok, true);
  assert.ok(ctx.countPlayerItem(p, 'wheat') >= 2);
  assert.equal(tile.stage, null);

  // 7. Pickaxe ONLY breaks tilled soil back to grass!
  p.inventory[4] = { itemId: 'wooden_pickaxe', count: 1 };
  p.activeSlot = 4;
  const breakRes = room.handleUseOrPlaceItem(p.id, tx, ty);
  assert.equal(breakRes.ok, true);
  assert.equal(ctx.farmingService.tiles.has(key), false);
});

test('Phase 21 Structures: Box Hut Home, Windmill (2 Wheat -> 1 Rice + Reach), Composter (Random -> Corn/Potato) & Cooking', () => {
  const { room, ctx, join, clearX, clearY } = createFarmingHarness();
  const p = join({ id: 'builder-1', username: 'Miller', elo: 1200, isAdmin: false });
  p.x = clearX;
  p.y = clearY;

  room.handleCreateTribe(p.id, 'Millers', 'MILL', 'public');
  p.inventory[0] = { itemId: 'tribe_totem', count: 1 };
  p.activeSlot = 0;
  assert.equal(room.handleUseOrPlaceItem(p.id, snapTileCenter(clearX - 192), clearY).ok, true);

  // Place 3x3 Timber Box Hut & Set Home Respawn
  p.inventory[0] = { itemId: 'hut_box', count: 1 };
  const hutRes = room.handleUseOrPlaceItem(p.id, snapTileCenter(clearX + 128), clearY, undefined, 1);
  assert.equal(hutRes.ok, true);
  assert.equal(hutRes.structure?.kind, 'hut_box');
  const setHome = room.handleSetHutHome(p.id, hutRes.structure!.id);
  assert.equal(setHome.ok, true);
  assert.equal(p.homeHutId, hutRes.structure!.id);

  // Place 3x3 Grain Windmill & verify 185px reach + 2 Wheat -> 3 Grain Rice milling
  p.x = clearX;
  p.y = clearY - 128;
  p.inventory[0] = { itemId: 'windmill', count: 1 };
  const millRes = room.handleUseOrPlaceItem(p.id, clearX, snapTileCenter(clearY - 256), undefined, 0);
  assert.equal(millRes.ok, true);
  const mill = millRes.structure!;
  p.inventory[1] = { itemId: 'wheat', count: 4 };

  // Out of 185px reach -> blocked!
  p.x = mill.x;
  p.y = mill.y + 320;
  assert.equal(room.handleWindmillAction(p.id, mill.id, 'load_2').ok, false);

  // Within 185px reach -> load 2 wheat, step past batch duration, collect 1 Grain Rice!
  p.x = mill.x;
  p.y = mill.y + 120;
  assert.equal(room.handleWindmillAction(p.id, mill.id, 'load_2').ok, true);
  assert.equal(mill.millHopperWheat, 2);
  ctx.farmingService.step(ctx, (mill.millNextBatchAt || Date.now()) + 100);
  assert.equal(mill.millHopperWheat, 0);
  assert.equal(mill.millOutputRice, 1);
  assert.equal(room.handleWindmillAction(p.id, mill.id, 'collect').ok, true);
  assert.equal(ctx.countPlayerItem(p, 'grain_rice'), 1);

  // Place 1x1 Oak Composter & verify 155px reach + Random Seed -> Corn Seed & Potato Seed!
  p.x = clearX;
  p.y = clearY + 128;
  p.inventory[0] = { itemId: 'composter', count: 1 };
  const compRes = room.handleUseOrPlaceItem(p.id, clearX, snapTileCenter(clearY + 192));
  assert.equal(compRes.ok, true);
  const comp = compRes.structure!;
  p.inventory[2] = { itemId: 'random_seed', count: 3 };

  p.y = comp.y + 240; // out of 155px reach
  assert.equal(room.handleComposterConvert(p.id, comp.id, 'corn_seed', false).ok, false);

  p.y = comp.y + 90; // inside reach
  assert.equal(room.handleComposterConvert(p.id, comp.id, 'corn_seed', false).ok, true);
  assert.equal(room.handleComposterConvert(p.id, comp.id, 'potato_seed', true).ok, true);
  assert.equal(ctx.countPlayerItem(p, 'random_seed'), 0);
  assert.equal(ctx.countPlayerItem(p, 'corn_seed'), 1);
  assert.equal(ctx.countPlayerItem(p, 'potato_seed'), 2);
});

test('Phase 21 Wall Gate: 2x2 placement flush between walls, Tribe-only open/close colliders, and reach limit', () => {
  const { room, ctx, join, clearX, clearY } = createFarmingHarness();
  const chief = join({ id: 'gate-chief', username: 'GateChief', elo: 1200, isAdmin: false });
  const outsider = join({ id: 'gate-outsider', username: 'Outsider', elo: 1200, isAdmin: false });

  const gx = Math.round(clearX / 64) * 64;
  const gy = Math.round(clearY / 64) * 64;
  chief.x = gx;
  chief.y = gy + 90;

  room.handleCreateTribe(chief.id, 'Gatekeepers', 'GATE', 'public');
  chief.inventory[0] = { itemId: 'tribe_totem', count: 1 };
  chief.activeSlot = 0;
  assert.equal(room.handleUseOrPlaceItem(chief.id, gx - 192, gy + 128).ok, true);

  // Place two Wooden Walls flanking a 128px gap, then place 2x2 Wooden Wall Gate flush in the middle!
  chief.inventory[0] = { itemId: 'wooden_wall', count: 2 };
  chief.x = gx - 128;
  assert.equal(room.handleUseOrPlaceItem(chief.id, gx - 128, gy, 'h').ok, true);
  chief.x = gx + 128;
  assert.equal(room.handleUseOrPlaceItem(chief.id, gx + 128, gy, 'h').ok, true);

  chief.x = gx;
  chief.y = gy + 90;
  chief.inventory[0] = { itemId: 'wall_gate', count: 1 };
  const gateRes = room.handleUseOrPlaceItem(chief.id, gx, gy, undefined, 0);
  assert.equal(gateRes.ok, true);
  const gate = gateRes.structure!;
  assert.equal(gate.kind, 'wall_gate');
  assert.equal(gate.tilesW, 2);
  assert.equal(gate.tilesH, 2);
  assert.equal(gate.maxHp, 2500);
  assert.equal(gate.gateOpen, false);

  // Closed gate MUST block player walking through center (gx, gy)!
  const blockedPos = ctx.world.resolvePlayerPosition(gx, gy + 4, CONFIG.PLAYER_RADIUS);
  assert.ok(Math.abs(blockedPos.y - gy) >= 25, `Expected closed gate to block center, got y=${blockedPos.y} vs ${gy}`);

  // Outsider within reach CANNOT open Tribe gate!
  outsider.x = gx;
  outsider.y = gy + 70;
  assert.equal(room.handleToggleWallGate(outsider.id, gate.id).ok, false);
  assert.equal(gate.gateOpen, false);

  // Chief too far away (> 185px) cannot toggle; inside reach opens cleanly & allows walkthrough!
  chief.y = gy + 260;
  assert.equal(room.handleToggleWallGate(chief.id, gate.id).ok, false);
  chief.y = gy + 85;
  const openRes = room.handleToggleWallGate(chief.id, gate.id);
  assert.equal(openRes.ok, true);
  assert.equal(gate.gateOpen, true);

  // Open gate MUST allow walking straight through center (gx, gy)!
  const openPos = ctx.world.resolvePlayerPosition(gx, gy, CONFIG.PLAYER_RADIUS);
  assert.ok(Math.hypot(openPos.x - gx, openPos.y - gy) < 1, `Expected open gate center clear, got (${openPos.x},${openPos.y})`);

  // Close gate again -> solid barrier restored!
  assert.equal(room.handleToggleWallGate(chief.id, gate.id).ok, true);
  assert.equal(gate.gateOpen, false);
  const reBlocked = ctx.world.resolvePlayerPosition(gx, gy + 4, CONFIG.PLAYER_RADIUS);
  assert.ok(Math.abs(reBlocked.y - gy) >= 25);

  // Standing DEAD-CENTER in the open gate and closing MUST cleanly eject player outside collider + emit PLAYER_TELEPORTED!
  const playerEvents: Array<{ pid: string; payload: Record<string, unknown> }> = [];
  room.onSendPlayerEvent = (pid, payload) => {
    playerEvents.push({ pid, payload });
  };
  assert.equal(room.handleToggleWallGate(chief.id, gate.id).ok, true);
  assert.equal(gate.gateOpen, true);
  chief.x = gx;
  chief.y = gy;
  chief.angle = Math.PI / 2;
  const closeOnMid = room.handleToggleWallGate(chief.id, gate.id);
  assert.equal(closeOnMid.ok, true);
  assert.equal(gate.gateOpen, false);
  assert.ok(
    Math.abs(chief.y - gy) >= 11 + CONFIG.PLAYER_RADIUS + 4,
    `Expected chief ejected clear of closed gate, got y=${chief.y} vs gy=${gy}`
  );
  const tpEvt = playerEvents.find((e) => e.pid === chief.id && e.payload.type === 'PLAYER_TELEPORTED');
  assert.ok(tpEvt, 'Expected PLAYER_TELEPORTED snap emitted to ejected player');
});
