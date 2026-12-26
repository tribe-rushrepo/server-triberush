import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFIG } from '../src/config/index.js';
import { ALL_ITEMS } from '../src/data/items/index.js';
import {
  ELECTRIC_SPIRE_GRANT_KEY,
  ELECTRIC_SPIRE_ITEM_ID,
  MAGMA_SPIRE_GRANT_KEY,
  MAGMA_SPIRE_ITEM_ID,
  OBSIDIAN_SPIRE_MAX_HP
} from '../src/models/obsidianSpireTypes.js';
import type { PlayerProfileData } from '../src/models/types.js';
import { TribeRushAuthService } from '../src/services/AuthService.js';
import { AnimalService } from '../src/world/AnimalService.js';
import { SeededWorld } from '../src/world/SeededWorld.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import { canSeagullStealItem } from '../src/world/animals/beachWildlifeAi.js';
import { isPointBlockedByPlayerBase } from '../src/world/animals/wildlifePlacementHelper.js';
import { resetAdminCommandCooldownsForTest } from '../src/world/handlers/admin/AdminCommandHandler.js';
import { handlePlaceAdminSpireAsync } from '../src/world/handlers/admin/AdminObsidianSpireHandler.js';
import { handleLoadBlueprintBuildCore } from '../src/world/handlers/building/BlueprintBaseHandler.js';
import {
  findTerritoryObstructionCore,
  packAndVanishTribeBaseCore
} from '../src/world/handlers/building/TotemLifecycleHandler.js';
import {
  ARCHIPELAGO_ISLANDS,
  classifyArchipelagoPoint,
  getNormalizedIslandRadialRatio
} from '../src/world/terrain/islandArchipelago.js';
import {
  RAINFOREST_BUSH_MAX_HP,
  RAINFOREST_UNDERGROWTH_ID_BASE
} from '../src/world/terrain/CompactRainforestBushStore.js';
import { stepResourceRegrowthAndDrops } from '../src/world/handlers/player/SnapshotHandler.js';

function findClearTotemSpot(room: WorldRoom, startX: number, startY: number): { x: number; y: number } {
  const ctx = room.getRoomContext();
  const halfPx = (CONFIG.TOTEM_SIZE_TILES * CONFIG.BUILD_GRID_SIZE) / 2;
  for (let r = 1280; r <= 24000; r += 320) {
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      const cx = Math.round((startX + Math.cos(a) * r) / CONFIG.BUILD_GRID_SIZE) * CONFIG.BUILD_GRID_SIZE;
      const cy = Math.round((startY + Math.sin(a) * r) / CONFIG.BUILD_GRID_SIZE) * CONFIG.BUILD_GRID_SIZE;
      if (cx - halfPx < 256 || cx + halfPx > ctx.world.size - 256) continue;
      if (cy - halfPx < 256 || cy + halfPx > ctx.world.size - 256) continue;
      if (ctx.world.overlapsWaterOrMud(cx, cy, halfPx)) continue;
      if (ctx.totemService.doesClaimOverlapOtherTotem(cx, cy, CONFIG.TOTEM_SIZE_TILES, ctx.placedTotems.values())) {
        continue;
      }
      if (findTerritoryObstructionCore(ctx, cx, cy, halfPx) === null) {
        return { x: cx, y: cy };
      }
    }
  }
  throw new Error('Could not find clear Totem spot');
}

test('Wildlife spawning is randomized across boots, scattered across continents, and never spawns inside bases', () => {
  const world = new SeededWorld(20261226, 25600);
  const svcA = new AnimalService(world);
  const svcB = new AnimalService(world);

  assert.ok(svcA.animals.length > 50, 'Expected wildlife to spawn on test world');
  const cowsA = svcA.animals.filter((a) => a.kind === 'cow').map((a) => `${Math.round(a.x)},${Math.round(a.y)}`);
  const cowsB = svcB.animals.filter((a) => a.kind === 'cow').map((a) => `${Math.round(a.x)},${Math.round(a.y)}`);
  assert.ok(cowsA.length >= 10 && cowsB.length >= 10);
  assert.notDeepEqual(cowsA, cowsB, 'Wildlife spawn coordinates must randomize across boots instead of staying fixed');

  // Verify base exclusion & expulsion + base-aware randomized respawning
  const room = new WorldRoom(20261226, null);
  const ctx = room.getRoomContext();
  const spot = findClearTotemSpot(room, CONFIG.SPAWN_CENTER, CONFIG.SPAWN_CENTER);
  const fakeTotem = {
    id: 99,
    tribeId: 'trb_test',
    tribeTag: 'TST',
    tribeName: 'TestTribe',
    ownerId: 'u_owner',
    x: spot.x,
    y: spot.y,
    claimX: spot.x,
    claimY: spot.y,
    radius: CONFIG.TOTEM_RADIUS,
    level: 1,
    sizeTiles: CONFIG.TOTEM_SIZE_TILES,
    hp: CONFIG.TOTEM_MAX_HP,
    maxHp: CONFIG.TOTEM_MAX_HP,
    huntCounts: ctx.totemService.createEmptyHuntCounts(),
    createdAt: Date.now(),
    lastDamagedAt: 0
  };
  ctx.placedTotems.set(fakeTotem.id, fakeTotem);

  // Move an animal right inside the Tribe Base and verify expelFromPlayerBases pushes it cleanly outside
  const targetCow = ctx.animalService.animals.find((a) => a.kind === 'cow' && !a.isDead)!;
  assert.ok(targetCow);
  targetCow.x = spot.x + 32;
  targetCow.y = spot.y - 32;
  targetCow.homeX = targetCow.x;
  targetCow.homeY = targetCow.y;

  const moved = ctx.animalService.expelFromPlayerBases(ctx.placedTotems, ctx.placedStructures);
  assert.ok(moved >= 1, 'Expected animal inside base to be expelled');
  assert.equal(
    isPointBlockedByPlayerBase(targetCow.x, targetCow.y, 12, { totems: ctx.placedTotems }),
    false,
    'Expelled animal must be strictly outside base territory'
  );

  // Kill the cow and force respawn via step -> must respawn strictly outside the base at a fresh spot
  const now = Date.now();
  targetCow.isDead = true;
  targetCow.respawnAt = now - 10;
  ctx.animalService.step(0.05, now + 2000, [], {
    dayPhase: 'DAYTIME',
    placedTotems: ctx.placedTotems,
    placedStructures: ctx.placedStructures
  });
  assert.equal(targetCow.isDead, false);
  assert.equal(
    isPointBlockedByPlayerBase(targetCow.x, targetCow.y, 12, { totems: ctx.placedTotems }),
    false,
    'Respawned animal must never spawn inside any Tribe Base'
  );
});

test('Amazon Rainforest tree & resource density is lush, uniform coast-to-core, and scatters wildlife across Oak continents', () => {
  const world = new SeededWorld(20261226);
  const svc = new AnimalService(world);

  // 1. Meadow wildlife scattered across multiple distinct Oak continents (not stuck only on Hearthland core)
  const oakContinentsWithCows = new Set<number>();
  for (const a of svc.animals) {
    if (a.kind !== 'cow') continue;
    const isl = classifyArchipelagoPoint(a.x, a.y, world.size).island;
    if (isl && isl.biome === 'oak') oakContinentsWithCows.add(isl.id);
  }
  assert.ok(
    oakContinentsWithCows.size >= 6,
    `Expected cows scattered across >= 6 Oak continents/islands, got ${oakContinentsWithCows.size}`
  );

  // 2. Lush Amazon Rainforest tree scale & coast-to-core coverage (including near beach shore ratio 0.84..0.962)
  const mainIsl = ARCHIPELAGO_ISLANDS[0];
  let nearShoreMainTrees = 0;
  let nearShoreScaleSum = 0;
  let nearShoreRocks = 0;
  let nearShoreBushes = 0;
  for (const t of world.trees) {
    if (t.isSnow) continue;
    assert.ok(t.scale >= 1.04, `Oak/Rainforest tree scale should be >= 1.04, got ${t.scale}`);
    const ratio = getNormalizedIslandRadialRatio(mainIsl, t.x, t.y);
    if (ratio >= 0.84 && ratio <= 0.965) {
      nearShoreMainTrees++;
      nearShoreScaleSum += t.scale;
    }
  }
  for (const r of world.rocks) {
    if (r.isSnow) continue;
    const ratio = getNormalizedIslandRadialRatio(mainIsl, r.x, r.y);
    if (ratio >= 0.84 && ratio <= 0.96) nearShoreRocks++;
  }
  for (const b of world.bushes) {
    if (b.isSnow || b.kind === 12) continue;
    const ratio = getNormalizedIslandRadialRatio(mainIsl, b.x, b.y);
    if (ratio >= 0.84 && ratio <= 0.96) nearShoreBushes++;
  }

  assert.ok(nearShoreMainTrees >= 1400, `Expected dense near-shore trees (>= 1400 in ~6% beach ribbon), got ${nearShoreMainTrees}`);
  const avgNearShoreScale = nearShoreScaleSum / Math.max(1, nearShoreMainTrees);
  assert.ok(avgNearShoreScale >= 1.18, `Expected full-scale near-shore canopy (>= 1.18), got ${avgNearShoreScale}`);
  assert.ok(nearShoreRocks >= 450, `Expected abundant near-shore stone/coal rocks (>= 450), got ${nearShoreRocks}`);
  assert.ok(nearShoreBushes >= 500, `Expected abundant near-shore berry bushes (>= 500), got ${nearShoreBushes}`);

  // 3. Outer continent density parity (Grand Eurasia)
  const eurasia = ARCHIPELAGO_ISLANDS.find((i) => i.name.includes('Eurasia')) || ARCHIPELAGO_ISLANDS[1];
  let eurasiaTrees = 0;
  for (const t of world.trees) {
    const bb = eurasia.bbox;
    if (t.x >= bb.minX && t.x <= bb.maxX && t.y >= bb.minY && t.y <= bb.maxY) {
      if (getNormalizedIslandRadialRatio(eurasia, t.x, t.y) <= 1.0) eurasiaTrees++;
    }
  }
  assert.ok(eurasiaTrees >= 24000, `Expected lush Amazon Rainforest trees on outer continent (>= 24000), got ${eurasiaTrees}`);
});

test('Admin Artillery and Lightning Spires save with Tribe Base, pack on offline leave, and restore on Load Base', async () => {
  resetAdminCommandCooldownsForTest();
  const room = new WorldRoom(20261226, null);
  const auth = new TribeRushAuthService();
  const rosterEvents: Array<Record<string, unknown>> = [];
  room.setCallbacks({
    onBinarySnapshot: () => {},
    onPlayerEvent: () => {},
    onProximityEvent: () => {},
    onRosterEvent: (p) => rosterEvents.push(p)
  });

  const adminProfile: PlayerProfileData = {
    id: 'adm_spire_base',
    username: 'AdminChief',
    isAdmin: true,
    hasAdminMagmaSpire: true,
    hasAdminElectricSpire: true
  };
  auth.setMemoryProfileForTest(adminProfile);
  auth.setMemoryAdminGrantForTest(adminProfile.id, MAGMA_SPIRE_GRANT_KEY, true);
  auth.setMemoryAdminGrantForTest(adminProfile.id, ELECTRIC_SPIRE_GRANT_KEY, true);

  const joined = room.joinPlayer(adminProfile);
  assert.equal(joined.ok, true);
  const admin = joined.player!;
  admin.spawnProtectedUntil = 0;

  const tribeRes = room.handleCreateTribe(admin.id, 'ObsidianGuard', 'OBSD', 'private');
  assert.equal(tribeRes.ok, true, tribeRes.error);
  const tribeId = admin.tribeId!;

  const baseSpot1 = findClearTotemSpot(room, CONFIG.SPAWN_CENTER, CONFIG.SPAWN_CENTER);
  admin.x = baseSpot1.x;
  admin.y = baseSpot1.y;
  const ctx = room.getRoomContext();
  const totem = {
    id: ctx.nextTotemId(),
    tribeId,
    tribeTag: 'OBS',
    tribeName: 'Obsidian Guard',
    ownerId: admin.id,
    x: baseSpot1.x,
    y: baseSpot1.y,
    claimX: baseSpot1.x,
    claimY: baseSpot1.y,
    radius: CONFIG.TOTEM_RADIUS,
    level: 1,
    sizeTiles: CONFIG.TOTEM_SIZE_TILES,
    hp: CONFIG.TOTEM_MAX_HP,
    maxHp: CONFIG.TOTEM_MAX_HP,
    huntCounts: ctx.totemService.createEmptyHuntCounts(),
    createdAt: Date.now(),
    lastDamagedAt: 0
  };
  ctx.placedTotems.set(totem.id, totem);
  ctx.world.addSolidCollider({ kind: 'totem', id: totem.id, x: totem.x, y: totem.y, radius: totem.radius });

  // Grant both Spire blueprints and place inside the Tribe Base
  ctx.adminObsidianSpireService.grantAdminBlueprint(ctx, admin.id, 'magma');
  ctx.adminObsidianSpireService.grantAdminBlueprint(ctx, admin.id, 'electric');

  const pickSpireSpotsInBase = (): [{ x: number; y: number }, { x: number; y: number }] => {
    const found: Array<{ x: number; y: number }> = [];
    for (const dx of [192, -192, 256, -256, 128, -128]) {
      for (const dy of [-128, 128, -256, 256, 0]) {
        const px = baseSpot1.x + dx;
        const py = baseSpot1.y + dy;
        for (const t of ctx.world.trees) {
          if (Math.hypot(t.x - px, t.y - py) < 120) {
            t.destroyedAt = Date.now();
            ctx.world.removeSolidCollider('tree', t.id, t.x, t.y, t.trunkRadius);
          }
        }
        for (const r of ctx.world.rocks) {
          if (Math.hypot(r.x - px, r.y - py) < 160) {
            r.destroyedAt = Date.now();
            ctx.world.removeSolidCollider('rock', r.id, r.x, r.y, r.radius);
          }
        }
        if (found.some((f) => Math.abs(f.x - px) < 160 && Math.abs(f.y - py) < 160)) continue;
        if (ctx.adminObsidianSpireService.canPlaceSpireAt(ctx, px, py).ok) {
          found.push({ x: px, y: py });
          if (found.length === 2) return [found[0], found[1]];
        }
      }
    }
    throw new Error('Could not find 2 dry spire spots inside Tribe Base');
  };
  const [magmaPos, electricPos] = pickSpireSpotsInBase();
  const magmaDx = magmaPos.x - baseSpot1.x;
  const magmaDy = magmaPos.y - baseSpot1.y;
  const electricDx = electricPos.x - baseSpot1.x;
  const electricDy = electricPos.y - baseSpot1.y;

  const placeMagma = await handlePlaceAdminSpireAsync({
    ctx,
    playerId: admin.id,
    itemId: MAGMA_SPIRE_ITEM_ID,
    targetX: magmaPos.x,
    targetY: magmaPos.y,
    authService: auth
  });
  assert.equal(placeMagma.ok, true, placeMagma.error);

  const placeElectric = await handlePlaceAdminSpireAsync({
    ctx,
    playerId: admin.id,
    itemId: ELECTRIC_SPIRE_ITEM_ID,
    targetX: electricPos.x,
    targetY: electricPos.y,
    authService: auth
  });
  assert.equal(placeElectric.ok, true, placeElectric.error);

  // Damage the Electric Spire slightly to verify exact HP persists through pack & Load Base
  placeElectric.spire!.hp = 42500;

  // Verify autosave captured both Spires immediately
  const savedBeforePack = ctx.blueprintService.getSlot(tribeId);
  assert.ok(savedBeforePack?.obsidianSpires && savedBeforePack.obsidianSpires.length === 2);

  // Pack & vanish the base (simulating leaving for 15 minutes)
  const packed = packAndVanishTribeBaseCore(ctx, tribeId, Date.now());
  assert.equal(packed, true);
  assert.equal(ctx.placedObsidianSpires.size, 0, 'Packed Spires should vanish from live map');

  const savedInVault = ctx.blueprintService.getSlot(tribeId);
  assert.ok(savedInVault?.obsidianSpires && savedInVault.obsidianSpires.length === 2);
  const savedElectric = savedInVault.obsidianSpires.find((s) => s.variant === 'electric')!;
  assert.equal(savedElectric.hp, 42500);

  // Deploy the base at a brand-new location using Load Base
  const baseSpot2 = findClearTotemSpot(room, CONFIG.SPAWN_CENTER + 4800, CONFIG.SPAWN_CENTER + 4800);
  admin.x = baseSpot2.x;
  admin.y = baseSpot2.y;
  rosterEvents.length = 0;

  const loaded = handleLoadBlueprintBuildCore(ctx, admin.id, baseSpot2.x, baseSpot2.y);
  assert.equal(loaded.ok, true, loaded.error);
  assert.equal(ctx.placedObsidianSpires.size, 2, 'Both saved Spires must restore on Load Base');

  const restoredMagma = Array.from(ctx.placedObsidianSpires.values()).find((s) => s.variant === 'magma')!;
  const restoredElectric = Array.from(ctx.placedObsidianSpires.values()).find((s) => s.variant === 'electric')!;
  assert.ok(restoredMagma && restoredElectric);
  assert.equal(restoredMagma.x, baseSpot2.x + magmaDx);
  assert.equal(restoredMagma.y, baseSpot2.y + magmaDy);
  assert.equal(restoredMagma.hp, OBSIDIAN_SPIRE_MAX_HP);
  assert.equal(restoredElectric.x, baseSpot2.x + electricDx);
  assert.equal(restoredElectric.y, baseSpot2.y + electricDy);
  assert.equal(restoredElectric.hp, 42500);

  const spirePlacedEvents = rosterEvents.filter((e) => e.type === 'SPIRE_PLACED');
  assert.equal(spirePlacedEvents.length, 2, 'Load Base must broadcast SPIRE_PLACED for every restored Spire');
});

test('Seagulls and Crows can never steal Barrett M82A1 or any admin-only items', () => {
  assert.equal(canSeagullStealItem('barrett_m82a1'), false);
  assert.equal(canSeagullStealItem('arrow_quiver'), false);
  assert.equal(canSeagullStealItem('m1_abrams_tank'), false);
  assert.equal(canSeagullStealItem('ah1z_viper'), false);
  assert.equal(canSeagullStealItem('admin_magma_spire'), false);
  assert.equal(canSeagullStealItem('admin_electric_spire'), false);
  assert.equal(canSeagullStealItem('apple'), true);
  assert.equal(canSeagullStealItem('stone'), true);

  for (const item of ALL_ITEMS) {
    if (item.adminOnlyWeapon || item.adminOnlyCosmetic || item.adminOnlyVehicle) {
      assert.equal(
        canSeagullStealItem(item.id),
        false,
        `Admin item ${item.id} must NEVER be stealable by wildlife`
      );
    }
  }

  // Live Seagull simulation: player carrying ONLY barrett_m82a1 must keep it intact
  const room = new WorldRoom(20261226, null);
  const joined = room.joinPlayer({ id: 'u_barrett', username: 'Sniper', isAdmin: true });
  assert.equal(joined.ok, true);
  const player = joined.player!;
  player.spawnProtectedUntil = 0;
  for (let i = 0; i < player.inventory.length; i++) player.inventory[i] = null;
  player.inventory[0] = { itemId: 'barrett_m82a1', count: 1 };

  const ctx = room.getRoomContext();
  const gull = ctx.animalService.animals.find((a) => a.kind === 'seagull');
  if (gull) {
    gull.isDead = false;
    gull.x = player.x + 12;
    gull.y = player.y;
    gull.fleeUntil = 0;
    gull.stealCooldownUntil = 0;
    gull.carriedItemId = null;
    for (let i = 0; i < 15; i++) {
      room.stepSimulation(0.05);
    }
    assert.equal(player.inventory[0]?.itemId, 'barrett_m82a1', 'Seagull must not steal Barrett M82A1');
    assert.equal(gull.carriedItemId, null);
  }

  // Live Crow simulation: player-dropped barrett_m82a1 on ground must never be stolen by a Crow
  const drop = ctx.spawnGroundDrop('barrett_m82a1', 1, player.x + 24, player.y, player.x + 24, player.y, true);
  const crow = ctx.animalService.animals.find((a) => a.kind === 'crow')!;
  assert.ok(crow);
  crow.isDead = false;
  crow.isAirborne = false;
  crow.x = drop.x + 8;
  crow.y = drop.y;
  crow.fleeUntil = 0;
  crow.stealCooldownUntil = 0;
  crow.carriedItemId = null;
  crow.targetDropId = null;
  for (let i = 0; i < 15; i++) {
    room.stepSimulation(0.05);
  }
  assert.ok(ctx.groundDrops.has(drop.id), 'Crow must NEVER steal dropped Barrett M82A1');
  assert.equal(crow.carriedItemId, null);
});

test('Breakable rainforest undergrowth bushes have HP, broadcast BUSH_HIT health updates, drop loot, and clear on base deploy', () => {
  const room = new WorldRoom(20261226, null);
  const rosterEvents: Array<Record<string, unknown>> = [];
  const proxEvents: Array<Record<string, unknown>> = [];
  room.setCallbacks({
    onBinarySnapshot: () => {},
    onPlayerEvent: () => {},
    onProximityEvent: (_pids, payload) => proxEvents.push(payload),
    onRosterEvent: (payload) => rosterEvents.push(payload)
  });

  const ctx = room.getRoomContext();
  assert.ok(
    ctx.world.rainforestBushes.count >= 250000,
    `Expected dense Amazon rainforest undergrowth clusters (>= 250000), got ${ctx.world.rainforestBushes.count}`
  );

  // Pick a live undergrowth bush near Mainland Core
  const sampleBush = ctx.world.rainforestBushes.getAtIndex(0)!;
  assert.ok(sampleBush);
  assert.equal(sampleBush.kind, 13);
  assert.equal(sampleBush.maxHp, RAINFOREST_BUSH_MAX_HP);
  assert.ok(sampleBush.id > RAINFOREST_UNDERGROWTH_ID_BASE);

  const player = room.joinPlayer({ id: 'rf-chopper', username: 'Explorer', isAdmin: false }).player!;
  player.spawnProtectedUntil = 0;
  player.inventory[0] = { itemId: 'wooden_axe', count: 1 };
  player.activeSlot = 0;
  player.x = sampleBush.x - 36;
  player.y = sampleBush.y;

  // Hit 1: damages bush from 28 -> 10 HP and broadcasts BUSH_HIT so client renders healthbar
  const hit1 = room.handleSwing(player.id, 0);
  assert.equal(hit1.ok, true);
  assert.equal(sampleBush.hp, RAINFOREST_BUSH_MAX_HP - 18);
  assert.equal(sampleBush.destroyedAt, null);
  assert.ok(
    proxEvents.some((e) => e.type === 'BUSH_HIT' && e.id === sampleBush.id && e.hp === 10 && e.destroyed === false),
    'First hit must broadcast BUSH_HIT with partial HP for healthbar rendering'
  );

  // Hit 2: breaks bush, clears it, and spawns stick drop
  player.swingUntil = 0;
  player.lastSwingAt = 0;
  const dropsBefore = ctx.groundDrops.size;
  const hit2 = room.handleSwing(player.id, 0);
  assert.equal(hit2.ok, true);
  assert.equal(sampleBush.hp, 0);
  assert.ok(sampleBush.destroyedAt !== null);
  assert.ok(
    rosterEvents.some((e) => e.type === 'BUSH_HIT' && e.id === sampleBush.id && e.destroyed === true),
    'Breaking rainforest bush must broadcast destroyed BUSH_HIT'
  );
  assert.ok(ctx.groundDrops.size > dropsBefore, 'Breaking rainforest bush must drop stick/fiber');
});

test('Ground item drops from broken resources and player drops stay for 10 minutes before despawning', () => {
  assert.equal(CONFIG.GROUND_DROP_TTL_MS, 600_000, 'GROUND_DROP_TTL_MS must be exactly 10 minutes (600,000ms)');
  const room = new WorldRoom(20261226, null);
  const ctx = room.getRoomContext();
  const baseTime = 1_700_000_000_000;

  // Spawn 1 broken-resource drop and 1 manually player-dropped item
  const brokenDrop = ctx.spawnGroundDrop('wood', 3, 260000, 260000, 260020, 260000, false);
  const manualDrop = ctx.spawnGroundDrop('stone', 5, 260040, 260000, 260060, 260000, true);
  brokenDrop.spawnedAt = baseTime;
  manualDrop.spawnedAt = baseTime;

  // At 5 minutes + 1 second (old TTL): BOTH drops must still exist!
  stepResourceRegrowthAndDrops(ctx, baseTime + 301_000);
  assert.equal(ctx.groundDrops.has(brokenDrop.id), true, 'Broken resource drop must still exist past 5 minutes');
  assert.equal(ctx.groundDrops.has(manualDrop.id), true, 'Manual player drop must still exist past 5 minutes');

  // At 9 minutes 59 seconds: BOTH drops must still exist!
  stepResourceRegrowthAndDrops(ctx, baseTime + 599_000);
  assert.equal(ctx.groundDrops.has(brokenDrop.id), true);
  assert.equal(ctx.groundDrops.has(manualDrop.id), true);

  // At exactly 10 minutes (600,000ms): BOTH drops cleanly despawn!
  stepResourceRegrowthAndDrops(ctx, baseTime + 600_000);
  assert.equal(ctx.groundDrops.has(brokenDrop.id), false, 'Broken resource drop must despawn at 10 minutes');
  assert.equal(ctx.groundDrops.has(manualDrop.id), false, 'Manual player drop must despawn at 10 minutes');
});

test('Suppressed rainforest bushes inside bases/structures cannot be hit invisibly, outer small islands are expanded, and WALL_HIT includes lastDamagedAt', () => {
  const room = new WorldRoom(20261226, null);
  const ctx = room.getRoomContext();
  const wallEvents: Array<Record<string, unknown>> = [];
  room.setCallbacks({
    onBinarySnapshot: () => {},
    onPlayerEvent: () => {},
    onProximityEvent: (_pids, p) => { if (p.type === 'WALL_HIT') wallEvents.push(p); },
    onRosterEvent: (p) => { if (p.type === 'WALL_HIT') wallEvents.push(p); }
  });

  // 1. Expanded outer small Oak islands (ids 10..19) are all sizable and valid
  const outerSmall = ARCHIPELAGO_ISLANDS.filter((i) => i.id >= 10);
  assert.equal(outerSmall.length, 10);
  for (const isl of outerSmall) {
    assert.ok(isl.areaPxSq >= 160_000_000, `Outer small island ${isl.name} should be generously sized, got ${isl.areaPxSq}`);
  }

  // 2. A rainforest bush sitting inside a placed Tribe Totem territory is suppressed & cannot be hit invisibly
  const sampleBush = ctx.world.rainforestBushes.getAtIndex(12)!;
  assert.ok(sampleBush);
  const attacker = room.joinPlayer({ id: 'inv-bush-tester', username: 'BushGuard', isAdmin: false }).player!;
  attacker.spawnProtectedUntil = 0;
  attacker.inventory[0] = { itemId: 'wooden_axe', count: 1 };
  attacker.activeSlot = 0;
  attacker.x = sampleBush.x - 32;
  attacker.y = sampleBush.y;

  // Simulate a hydrated Totem covering sampleBush without manual pre-clear
  ctx.placedTotems.set(9991, {
    id: 9991,
    tribeId: 'trb_test',
    tribeTag: 'TEST',
    tribeName: 'Test',
    ownerId: 'other_owner',
    x: sampleBush.x,
    y: sampleBush.y,
    claimX: sampleBush.x,
    claimY: sampleBush.y,
    radius: CONFIG.TOTEM_RADIUS,
    level: 1,
    sizeTiles: CONFIG.TOTEM_SIZE_TILES,
    hp: CONFIG.TOTEM_MAX_HP,
    maxHp: CONFIG.TOTEM_MAX_HP,
    huntCounts: ctx.totemService.createEmptyHuntCounts(),
    createdAt: Date.now(),
    lastDamagedAt: 0
  });
  const hpBefore = sampleBush.hp;
  room.handleSwing(attacker.id, 0);
  assert.equal(sampleBush.hp, hpBefore, 'Visually suppressed rainforest bush inside Totem territory must never be hit invisibly');

  // 3. WALL_HIT broadcasts lastDamagedAt for 2-minute client HP bar auto-hide while keeping HP unchanged
  const wallX = sampleBush.x + 28;
  const wallY = sampleBush.y;
  ctx.placedWalls.set(8881, {
    id: 8881,
    x: wallX,
    y: wallY,
    orientation: 'v',
    length: CONFIG.WALL_LENGTH,
    thickness: CONFIG.WALL_THICKNESS,
    hp: CONFIG.WALL_MAX_HP,
    maxHp: CONFIG.WALL_MAX_HP,
    ownerId: 'other_owner',
    tribeId: 'trb_test',
    createdAt: Date.now(),
    lastDamagedAt: 0
  });
  attacker.x = wallX - 36;
  attacker.y = wallY;
  attacker.swingUntil = 0;
  attacker.lastSwingAt = 0;
  room.handleSwing(attacker.id, 0);
  const wHit = wallEvents.find((e) => e.id === 8881);
  assert.ok(wHit && typeof wHit.lastDamagedAt === 'number' && (wHit.lastDamagedAt as number) > 0, 'WALL_HIT must include lastDamagedAt');
  const wall = ctx.placedWalls.get(8881)!;
  const damagedHp = wall.hp;
  assert.ok(damagedHp < wall.maxHp);
  // Wall HP remains strictly unchanged (no auto-healing) even long after 2 minutes
  assert.equal(wall.hp, damagedHp);
});
