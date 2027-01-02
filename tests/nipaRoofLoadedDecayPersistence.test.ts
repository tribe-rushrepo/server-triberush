import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CONFIG } from '../src/config/index.js';
import { hydrateWorldRoomFromRow, serializeWorldRoom } from '../src/services/WorldPersistenceService.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import { computeRoofDecayStage, stepLoadedRoofAgingCore } from '../src/world/roofAgingHelper.js';
import { findTerritoryObstructionCore, packAndVanishTribeBaseCore } from '../src/world/handlers/building/TotemLifecycleHandler.js';
import { clearCollidingResourcesAtCircle } from '../src/world/handlers/building/StructurePlacementMeta.js';
import { snapGridLine } from '../src/world/handlers/roomContext.js';

function createNipaRoofHarness(seed = 20270415) {
  const room = new WorldRoom(seed, null);
  const rosterEvents: Array<Record<string, unknown>> = [];
  room.setCallbacks({
    onBinarySnapshot: () => {},
    onPlayerEvent: () => {},
    onProximityEvent: () => {},
    onRosterEvent: (payload) => {
      rosterEvents.push(payload);
    }
  });
  const ctx = room.getRoomContext();
  const halfPx = (CONFIG.TOTEM_SIZE_TILES * CONFIG.BUILD_GRID_SIZE) / 2;
  let clearX = snapGridLine(CONFIG.SPAWN_CENTER);
  let clearY = snapGridLine(CONFIG.SPAWN_CENTER);
  outer: for (let ring = 0; ring <= 18; ring++) {
    for (let dy = -ring; dy <= ring; dy++) {
      for (let dx = -ring; dx <= ring; dx++) {
        const cx = snapGridLine(CONFIG.SPAWN_CENTER + dx * 512);
        const cy = snapGridLine(CONFIG.SPAWN_CENTER + dy * 512);
        if (
          findTerritoryObstructionCore(ctx, cx, cy, halfPx) === null &&
          !ctx.world.overlapsWaterOrMud(cx, cy, 480) &&
          !ctx.world.isPointInTallgrass(cx, cy, 480) &&
          !ctx.world.overlapsUndergroundPortal(cx, cy, 480) &&
          !ctx.world.overlapsAnyNonResourceSolid(cx, cy, 480)
        ) {
          clearX = cx;
          clearY = cy;
          clearCollidingResourcesAtCircle(ctx, clearX, clearY, 480, Date.now());
          break outer;
        }
      }
    }
  }

  const chief = room.joinPlayer({
    id: 'nipa-chief',
    username: 'NipaBuilder',
    elo: 1500,
    isAdmin: false
  }).player!;
  chief.spawnProtectedUntil = 0;
  chief.hasBackpack = true;
  chief.unlockedSlots = CONFIG.INVENTORY_TOTAL_SLOTS;
  assert.equal(room.handleCreateTribe(chief.id, 'NipaClan', 'NIPA', 'public').ok, true);

  chief.x = clearX;
  chief.y = clearY + 128;
  chief.inventory[0] = { itemId: 'tribe_totem', count: 1 };
  chief.activeSlot = 0;
  const totRes = room.handleUseOrPlaceItem(chief.id, clearX, clearY);
  assert.equal(totRes.ok, true, totRes.error);

  chief.inventory[0] = { itemId: 'blueprint', count: 1 };
  chief.inventory[1] = { itemId: 'wood', count: 999 };
  chief.inventory[2] = { itemId: 'stone', count: 999 };
  chief.inventory[3] = { itemId: 'rope', count: 200 };
  chief.inventory[4] = { itemId: 'wool', count: 100 };

  return { room, ctx, chief, clearX, clearY, rosterEvents };
}

function build2x2NipaHouse(
  room: WorldRoom,
  player: { id: string; x: number; y: number },
  cx: number,
  cy: number
) {
  const tiles: Array<[number, number]> = [
    [cx - 32, cy - 32],
    [cx + 32, cy - 32],
    [cx - 32, cy + 32],
    [cx + 32, cy + 32]
  ];
  for (const [tx, ty] of tiles) {
    player.x = tx;
    player.y = ty;
    const f = room.handleBlueprintPlaceBuild(player.id, 'wooden_tile', tx, ty);
    assert.equal(f.ok, true, `Floor failed: ${f.error}`);
  }
  player.x = cx;
  player.y = cy;
  const n = room.handleBlueprintPlaceBuild(player.id, 'build_wall_2x2', cx, cy - 64, 'h');
  const w = room.handleBlueprintPlaceBuild(player.id, 'build_wall_2x2', cx - 64, cy, 'v');
  const e = room.handleBlueprintPlaceBuild(player.id, 'build_wall_2x2', cx + 64, cy, 'v');
  const s = room.handleBlueprintPlaceBuild(player.id, 'wall_door_2x2', cx, cy + 64, 'h');
  assert.equal(n.ok, true, n.error);
  assert.equal(w.ok, true, w.error);
  assert.equal(e.ok, true, e.error);
  assert.equal(s.ok, true, s.error);
  return { north: n.wall!, west: w.wall!, east: e.wall!, door: s.wall! };
}

describe('Bahay Kubo Nipa Roof: 14-Day Loaded-Only Decay, Edits, Blueprint Pause & Restart Persistence', () => {
  it('starts fresh at Day 0 green, decays monotonically to Day 14 brown while loaded, and only emits updates on integer day transitions', () => {
    const { room, ctx, chief, clearX, clearY, rosterEvents } = createNipaRoofHarness(20270416);
    build2x2NipaHouse(room, chief, clearX + 192, clearY - 128);

    const buildings = Array.from(ctx.structuralRoofEngine.buildingsById.values());
    assert.equal(buildings.length, 1);
    const b = buildings[0];
    assert.equal(b.roofAgeMs ?? 0, 0, 'Freshly enclosed nipa roof must start at Day 0 (roofAgeMs === 0)');
    assert.equal(computeRoofDecayStage(b.roofAgeMs), 0);

    rosterEvents.length = 0;
    const now = Date.now();

    // Small tick within Day 0 (< 0.5 day) must NOT spam STRUCTURAL_BUILDING_UPDATED
    const changesEarly = stepLoadedRoofAgingCore(ctx, 100_000, now);
    assert.equal(changesEarly, 0);
    assert.equal(b.roofAgeMs, 100_000);
    assert.equal(
      rosterEvents.filter((e) => e.type === 'STRUCTURAL_BUILDING_UPDATED').length,
      0
    );

    // Advance straight to 7 loaded in-game days (Golden Honey mid-aged stage)
    const sevenDaysMs = 7 * 1_200_000;
    const changesMid = stepLoadedRoofAgingCore(ctx, sevenDaysMs - 100_000, now + 10_000);
    assert.equal(changesMid, 1);
    assert.equal(b.roofAgeMs, sevenDaysMs);
    assert.equal(computeRoofDecayStage(b.roofAgeMs), 7);
    assert.equal(
      rosterEvents.filter((e) => e.type === 'STRUCTURAL_BUILDING_UPDATED').length,
      1
    );

    // Advance beyond 14 loaded in-game days -> clamps cleanly at CONFIG.ROOF_DECAY_FULL_MS (Day 14 Aged Brown)
    const changesFull = stepLoadedRoofAgingCore(ctx, 10 * 1_200_000, now + 20_000);
    assert.equal(changesFull, 1);
    assert.equal(b.roofAgeMs, CONFIG.ROOF_DECAY_FULL_MS);
    assert.equal(computeRoofDecayStage(b.roofAgeMs), CONFIG.ROOF_DECAY_FULL_DAYS);

    // Further loaded ticks after Day 14 produce zero updates and never overflow
    rosterEvents.length = 0;
    assert.equal(stepLoadedRoofAgingCore(ctx, 500_000, now + 30_000), 0);
    assert.equal(b.roofAgeMs, CONFIG.ROOF_DECAY_FULL_MS);
    assert.equal(rosterEvents.length, 0);
  });

  it('preserves roofAgeMs during dynamic wall expansion and resets to Day 0 if broken and rebuilt fresh', () => {
    const { room, ctx, chief, clearX, clearY } = createNipaRoofHarness(20270417);
    const houseX = clearX + 192;
    const houseY = clearY - 128;
    const { east } = build2x2NipaHouse(room, chief, houseX, houseY);

    const b0 = Array.from(ctx.structuralRoofEngine.buildingsById.values())[0];
    assert.ok(b0);
    stepLoadedRoofAgingCore(ctx, 6 * 1_200_000, Date.now());
    assert.equal(computeRoofDecayStage(b0.roofAgeMs), 6);

    // Expand east by adding 2 floored tiles and 3 outer walls BEFORE removing the old shared east wall
    const expTiles: Array<[number, number]> = [
      [houseX + 96, houseY - 32],
      [houseX + 96, houseY + 32]
    ];
    for (const [tx, ty] of expTiles) {
      chief.x = tx;
      chief.y = ty;
      assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'wooden_tile', tx, ty).ok, true);
    }
    chief.x = houseX + 96;
    chief.y = houseY;
    assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'build_wall_1x1', houseX + 96, houseY - 64, 'h').ok, true);
    assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'build_wall_1x1', houseX + 96, houseY + 64, 'h').ok, true);
    assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'build_wall_2x2', houseX + 128, houseY, 'v').ok, true);

    // Remove interior east wall to merge into one 3x2 room -> existing roof age MUST be preserved!
    assert.equal(room.handleBlueprintRemoveEntity(chief.id, 'wall', east.id).ok, true);
    const merged = Array.from(ctx.structuralRoofEngine.buildingsById.values());
    assert.equal(merged.length, 1);
    assert.equal(merged[0].enclosedTileKeys.length, 6);
    assert.equal(merged[0].roofAgeMs, 6 * 1_200_000, 'Expanding an enclosed building must preserve roofAgeMs');

    // Break an exterior wall so the roof collapses completely, then close it back -> brand-new roof resets to Day 0!
    const outerWallId = merged[0].wallIds[0];
    const outerWall = ctx.placedWalls.get(outerWallId)!;
    const savedX = outerWall.x;
    const savedY = outerWall.y;
    const savedOri = outerWall.orientation;
    const itemId = outerWall.length > 64 ? 'build_wall_2x2' : 'build_wall_1x1';
    assert.equal(room.handleBlueprintRemoveEntity(chief.id, 'wall', outerWallId).ok, true);
    assert.equal(ctx.structuralRoofEngine.buildingsById.size, 0, 'Unenclosed room must have no roof');

    chief.x = savedX;
    chief.y = savedY;
    const rebuilt = room.handleBlueprintPlaceBuild(chief.id, itemId, savedX, savedY, savedOri);
    assert.equal(rebuilt.ok, true, rebuilt.error);
    const freshList = Array.from(ctx.structuralRoofEngine.buildingsById.values());
    assert.equal(freshList.length, 1);
    assert.equal(freshList[0].roofAgeMs ?? 0, 0, 'Newly rebuilt roof after complete collapse must start fresh at Day 0');
  });

  it('pauses roof decay completely while packed in Base Blueprint and restores exact roofAgeMs on deploy and across server restarts', () => {
    const { room, ctx, chief, clearX, clearY } = createNipaRoofHarness(20270418);
    build2x2NipaHouse(room, chief, clearX + 192, clearY - 128);

    const b = Array.from(ctx.structuralRoofEngine.buildingsById.values())[0];
    assert.ok(b);
    const targetAgeMs = Math.round(9.5 * 1_200_000); // Day 9.5 weathered
    const t0 = Date.now();
    stepLoadedRoofAgingCore(ctx, targetAgeMs, t0);
    assert.equal(b.roofAgeMs, targetAgeMs);

    // 1. Server restart hydration: advance wall-clock by 30 real days offline -> roofAgeMs MUST stay identical!
    const serialized = serializeWorldRoom(room, 'asia', t0);
    const restarted = new WorldRoom(20270418, null);
    const thirtyDaysLater = t0 + 30 * 24 * 60 * 60 * 1000;
    hydrateWorldRoomFromRow(restarted, serialized, thirtyDaysLater);
    const restoredB = Array.from(restarted.getRoomContext().structuralRoofEngine.buildingsById.values())[0];
    assert.ok(restoredB, 'Roof must exist after restart');
    assert.equal(
      restoredB.roofAgeMs,
      targetAgeMs,
      'Offline elapsed server time must NEVER advance loaded-only roofAgeMs'
    );

    // 2. Pack Tribe Base into Base Blueprint -> roof disappears from live world, decay pauses completely!
    const tribeId = chief.tribeId!;
    const packed = packAndVanishTribeBaseCore(ctx, tribeId, t0 + 1000);
    assert.equal(packed, true);
    assert.equal(ctx.structuralRoofEngine.buildingsById.size, 0);

    const savedSlot = ctx.blueprintService.getSlot(tribeId);
    assert.ok(savedSlot && Array.isArray(savedSlot.roofAges) && savedSlot.roofAges.length === 1);
    assert.equal(savedSlot.roofAges[0].roofAgeMs, targetAgeMs);

    // Simulate ticks while stored in Blueprint -> zero buildings loaded, saved age stays frozen
    assert.equal(stepLoadedRoofAgingCore(ctx, 5 * 1_200_000, thirtyDaysLater), 0);
    assert.equal(ctx.blueprintService.getSlot(tribeId)!.roofAges![0].roofAgeMs, targetAgeMs);

    // Clear deploy cooldown for immediate test re-deploy
    ctx.blueprintService.recordDeployTimestamp(tribeId, 0, true);
    chief.x = clearX;
    chief.y = clearY + 128;
    const deployed = room.handleLoadBlueprintBuild(chief.id, clearX, clearY);
    assert.equal(deployed.ok, true, deployed.error);

    const deployedBuildings = Array.from(ctx.structuralRoofEngine.buildingsById.values());
    assert.equal(deployedBuildings.length, 1);
    assert.equal(
      deployedBuildings[0].roofAgeMs,
      targetAgeMs,
      'Re-deploying a stored Tribe Base must resume from its exact saved roofAgeMs'
    );
  });
});
