import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { describe, it } from 'node:test';
import { CONFIG } from '../src/config/index.js';
import type { PlayerProfileData, SavedBaseBlueprintSlot } from '../src/models/types.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import { findTerritoryObstructionCore } from '../src/world/handlers/building/TotemLifecycleHandler.js';
import { movePoleBannerBuildingCore } from '../src/world/handlers/building/PoleBannerMoveHandler.js';
import { snapGridLine } from '../src/world/handlers/roomContext.js';

const makeAcct = (id: string, username: string): PlayerProfileData => ({
  id,
  username,
  elo: 1500,
  earnedTitle: null,
  isAdmin: false,
  isBanned: false,
  banReason: null
});

function findClearDeployCenter(room: WorldRoom, originX: number, originY: number): { x: number; y: number } {
  const ctx = room.getRoomContext();
  const halfPx = (CONFIG.TOTEM_SIZE_TILES * CONFIG.BUILD_GRID_SIZE) / 2;
  for (let ring = 0; ring <= 14; ring++) {
    for (let dy = -ring; dy <= ring; dy++) {
      for (let dx = -ring; dx <= ring; dx++) {
        const cx = snapGridLine(originX + dx * 640);
        const cy = snapGridLine(originY + dy * 640);
        if (findTerritoryObstructionCore(ctx, cx, cy, halfPx) === null) {
          return { x: cx, y: cy };
        }
      }
    }
  }
  room.world.clearTallgrassInSquare(originX, originY, halfPx + 200);
  return { x: snapGridLine(originX), y: snapGridLine(originY) };
}

describe('Blueprint Base Deployment & Pole Banner Move Batching Performance', () => {
  it('deploys a dense 30x30 base with batched resource clear, delta floor/farmland sync, and zero per-node packet storm', () => {
    const room = new WorldRoom(20269922);
    const ctx = room.getRoomContext();

    const emittedRoster: Array<Record<string, unknown>> = [];
    room.setCallbacks({
      onBinarySnapshot: () => {},
      onRosterEvent: (payload) => emittedRoster.push(payload),
      onPlayerEvent: () => {}
    });

    const chief = room.joinPlayer(makeAcct('bp-perf-chief', 'PerfChief')).player!;
    chief.spawnProtectedUntil = 0;
    assert.equal(room.handleCreateTribe(chief.id, 'SpeedFort', 'FAST', 'public').ok, true);

    const spot = findClearDeployCenter(room, CONFIG.SPAWN_CENTER, CONFIG.SPAWN_CENTER);
    chief.x = spot.x;
    chief.y = spot.y + 96;

    // Build a dense 30x30 saved base: 120 walls (incl. open 1x1 door + 4x4 room), 220 floors, 48 chests, 48 farmland, 8 structures, 16 torches
    const tile = CONFIG.BUILD_GRID_SIZE;
    const walls: SavedBaseBlueprintSlot['walls'] = [];
    // Enclosed 4x4 custom building room centered near (-128, -128)
    for (let i = 0; i < 4; i++) {
      walls.push({ dx: -256 + i * tile + tile / 2, dy: -256, orientation: 'h', wallTier: 'build', length: tile });
      walls.push({ dx: -256 + i * tile + tile / 2, dy: 0, orientation: 'h', wallTier: i === 1 ? 'build_door' : 'build', length: tile, ...(i === 1 ? { doorOpen: true } : {}) });
      walls.push({ dx: -256, dy: -256 + i * tile + tile / 2, orientation: 'v', wallTier: 'build', length: tile });
      walls.push({ dx: 0, dy: -256 + i * tile + tile / 2, orientation: 'v', wallTier: 'build', length: tile });
    }
    // Add 104 perimeter fence walls to stress wall collider registration
    for (let i = 0; i < 104; i++) {
      const col = (i % 26) - 13;
      const row = Math.floor(i / 26) === 0 ? -14 : Math.floor(i / 26) === 1 ? 14 : Math.floor(i / 26) === 2 ? -13 : 13;
      walls.push({ dx: col * tile + tile / 2, dy: row * tile, orientation: 'h', wallTier: 'stone', length: tile });
    }

    const floorTiles: NonNullable<SavedBaseBlueprintSlot['floorTiles']> = [];
    for (let r = 0; r < 15; r++) {
      for (let c = 0; c < 15; c++) {
        floorTiles.push({ dx: -480 + c * tile + tile / 2, dy: -480 + r * tile + tile / 2, kind: (r + c) % 2 === 0 ? 'wooden_tile' : 'stone_tile' });
      }
    }

    const chests: SavedBaseBlueprintSlot['chests'] = [];
    for (let i = 0; i < 48; i++) {
      chests.push({
        dx: 64 + (i % 8) * tile,
        dy: -256 + Math.floor(i / 8) * tile,
        variant: i % 2 === 0 ? 'chest' : 'barrel',
        rotationQuarter: (i % 4) as 0 | 1 | 2 | 3,
        items: [[0, 'wood', 32], [1, 'coal', 16]]
      });
    }

    const farmland: NonNullable<SavedBaseBlueprintSlot['farmland']> = [];
    for (let i = 0; i < 48; i++) {
      farmland.push({
        dx: -448 + (i % 8) * tile + tile / 2,
        dy: 128 + Math.floor(i / 8) * tile + tile / 2,
        cropType: 'wheat',
        stage: 2,
        stageProgressMs: 500,
        wateredRemainingMs: 120_000
      });
    }

    const structures: SavedBaseBlueprintSlot['structures'] = [
      { kind: 'furnace', dx: 128, dy: 256, rotationQuarter: 1 },
      { kind: 'campfire', dx: 256, dy: 256, rotationQuarter: 0 },
      { kind: 'cooking_pot', dx: 384, dy: 256, rotationQuarter: 0 },
      { kind: 'windmill', dx: 576, dy: 256, rotationQuarter: 0 },
      { kind: 'composter', dx: 64, dy: 384, rotationQuarter: 0 },
      { kind: 'townhall_pillar', dx: -160, dy: -160, rotationQuarter: 0 }
    ];

    const torches: SavedBaseBlueprintSlot['torches'] = [];
    for (let i = 0; i < 16; i++) {
      torches.push({ dx: -384 + i * tile, dy: 576, orientation: 'h' });
    }

    room.blueprintService.hydrateOwnerState(
      chief.tribeId!,
      {
        ownerId: chief.tribeId!,
        tribeId: chief.tribeId!,
        totemLevel: 1,
        sizeTiles: CONFIG.TOTEM_SIZE_TILES,
        totemDx: 0,
        totemDy: 0,
        huntCounts: room.totemService.createEmptyHuntCounts(),
        walls,
        structures,
        chests,
        torches,
        farmland,
        floorTiles,
        savedAt: Date.now()
      },
      0
    );

    emittedRoster.length = 0;
    const t0 = performance.now();
    const res = room.handleLoadBlueprintBuild(chief.id, spot.x, spot.y);
    const elapsedMs = performance.now() - t0;

    assert.equal(res.ok, true, res.error);
    assert.ok(elapsedMs < 250, `Expected fast batched deploy (< 250ms), took ${elapsedMs.toFixed(1)}ms`);

    // Verify ZERO individual BUSH_HIT / TREE_HIT / ROCK_HIT packet storm and ZERO full-world FLOOR_TILES_SYNC / FARMLAND_SYNC dumps!
    const perNodeHits = emittedRoster.filter(
      (e) => e.type === 'BUSH_HIT' || e.type === 'TREE_HIT' || e.type === 'ROCK_HIT'
    );
    assert.equal(perNodeHits.length, 0, `Expected 0 individual hit packets during Load Base, got ${perNodeHits.length}`);

    const fullDumps = emittedRoster.filter(
      (e) => e.type === 'FLOOR_TILES_SYNC' || e.type === 'FARMLAND_SYNC'
    );
    assert.equal(fullDumps.length, 0, 'Expected floor & farmland deltas bundled in BLUEPRINT_BASE_DEPLOYED instead of full-world dumps');

    const batchedClearEvents = emittedRoster.filter((e) => e.type === 'WORLD_RESOURCES_CLEARED');
    assert.ok(batchedClearEvents.length <= 1, `Expected at most 1 WORLD_RESOURCES_CLEARED packet, got ${batchedClearEvents.length}`);

    const deployedEv = emittedRoster.find((e) => e.type === 'BLUEPRINT_BASE_DEPLOYED');
    assert.ok(deployedEv, 'Expected BLUEPRINT_BASE_DEPLOYED event');
    assert.equal((deployedEv.walls as unknown[]).length, walls.length);
    assert.equal((deployedEv.chests as unknown[]).length, chests.length);
    assert.equal((deployedEv.floorTiles as unknown[]).length, floorTiles.length);
    assert.equal((deployedEv.farmland as unknown[]).length, farmland.length);

    // Verify auto-roof + Townhall Pillar recognized and standing base saved directly without world rescan
    assert.ok(ctx.structuralRoofEngine.buildingsById.size >= 1, 'Expected 4x4 room roof to generate on deploy');
    const savedBack = room.blueprintService.getSlot(chief.tribeId!);
    assert.ok(savedBack, 'Expected standing base autosave slot populated');
    assert.equal(savedBack.floorTiles?.length, floorTiles.length);
    assert.equal(savedBack.farmland?.length, farmland.length);
    assert.equal(savedBack.chests.length, chests.length);

    // Subsequent bush queries must stay fast even with altered bushes > 384
    const q0 = performance.now();
    for (let i = 0; i < 200; i++) {
      room.world.queryNearbyBushes(spot.x + (i % 10) * 64, spot.y + Math.floor(i / 10) * 64);
    }
    const queryMs = performance.now() - q0;
    assert.ok(queryMs < 100, `Expected fast post-deploy bush queries (< 100ms for 200x), took ${queryMs.toFixed(1)}ms`);
  });

  it('batches Pole Banner Move Building into one POLE_BANNER_BUILDING_MOVED event instead of per-entity packet spam', () => {
    const room = new WorldRoom(20269923);
    const ctx = room.getRoomContext();
    const emittedRoster: Array<Record<string, unknown>> = [];
    room.setCallbacks({
      onBinarySnapshot: () => {},
      onRosterEvent: (payload) => emittedRoster.push(payload),
      onPlayerEvent: () => {}
    });

    const chief = room.joinPlayer(makeAcct('pb-perf-chief', 'BannerChief')).player!;
    chief.spawnProtectedUntil = 0;
    assert.equal(room.handleCreateTribe(chief.id, 'BannerCo', 'BNRC', 'public').ok, true);

    // Clear natural obstacles around spawn center so both origin and destination are dry and clear
    const spot = findClearDeployCenter(room, CONFIG.SPAWN_CENTER, CONFIG.SPAWN_CENTER);
    chief.x = spot.x;
    chief.y = spot.y + 192;
    chief.inventory[0] = { itemId: 'blueprint', count: 1 };
    chief.inventory[1] = { itemId: 'pole_banner', count: 1 };
    chief.activeSlot = 1;

    const placed = room.handleUseOrPlaceItem(chief.id, spot.x, spot.y);
    assert.equal(placed.ok, true, placed.error);
    const banner = Array.from(room.placedTotems.values()).find((t) => t.kind === 'banner');
    assert.ok(banner, 'Expected Pole Banner placed');

    // Place a few walls & floor tiles inside the 10x10 banner claim
    const now = Date.now();
    for (let i = 0; i < 4; i++) {
      const wid = ctx.nextWallId();
      ctx.placedWalls.set(wid, {
        id: wid,
        x: spot.x - 96 + i * 64,
        y: spot.y - 64,
        orientation: 'h',
        wallTier: 'wood',
        length: 64,
        thickness: CONFIG.WALL_THICKNESS,
        hp: CONFIG.WALL_1X1_MAX_HP,
        maxHp: CONFIG.WALL_1X1_MAX_HP,
        ownerId: chief.id,
        tribeId: chief.tribeId!,
        createdAt: now,
        lastDamagedAt: 0
      });
    }

    // Clear colliding natural nodes at shifted destination (spot.x + 128, spot.y)
    const dstX = spot.x + 128;
    const dstY = spot.y;
    for (const t of room.world.collectTreesInRect(dstX, dstY, 420)) {
      t.destroyedAt = now;
      room.world.removeSolidCollider('tree', t.id, t.x, t.y, t.trunkRadius);
    }
    for (const r of room.world.collectRocksInRect(dstX, dstY, 420)) {
      r.destroyedAt = now;
      room.world.removeSolidCollider('rock', r.id, r.x, r.y, r.radius);
    }

    emittedRoster.length = 0;
    const mv = movePoleBannerBuildingCore(ctx, chief.id, banner.id, dstX, dstY);
    assert.equal(mv.ok, true, mv.error);

    assert.equal(emittedRoster.filter((e) => e.type === 'WALL_PLACED').length, 0);
    assert.equal(emittedRoster.filter((e) => e.type === 'BUSH_HIT').length, 0);
    const batchMove = emittedRoster.find((e) => e.type === 'POLE_BANNER_BUILDING_MOVED');
    assert.ok(batchMove, 'Expected single batched POLE_BANNER_BUILDING_MOVED event');
    assert.equal((batchMove.walls as unknown[]).length, 4);
  });
});
