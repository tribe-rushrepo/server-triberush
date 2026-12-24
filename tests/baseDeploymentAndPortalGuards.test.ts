import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CONFIG } from '../src/config/index.js';
import type { PlayerProfileData } from '../src/models/types.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import {
  findTerritoryObstructionCore,
  packAndVanishTribeBaseCore
} from '../src/world/handlers/building/TotemLifecycleHandler.js';
import { snapGridLine } from '../src/world/handlers/roomContext.js';
import { getSurfaceCaveEntrances } from '../src/world/underground/caveGeography.js';
import {
  MIN_CAVE_TO_MINESHAFT_SPACING_PX,
  MIN_COMPACT_CAVE_TO_MINESHAFT_SPACING_PX,
  getSurfaceMineshaftPortals
} from '../src/world/underground/mineshaftGenerator.js';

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

describe('Base Loading Guards & Cave/Mineshaft Portal Separation', () => {
  it('blocks Load Base over Tallgrass, Caves, Mineshafts, and surface enemy players while allowing underground enemies and allies', () => {
    const room = new WorldRoom(20269911);
    const ctx = room.getRoomContext();
    const halfPx = (CONFIG.TOTEM_SIZE_TILES * CONFIG.BUILD_GRID_SIZE) / 2;

    const chief = room.joinPlayer(makeAcct('bp-guard-chief', 'GuardChief')).player!;
    chief.spawnProtectedUntil = 0;
    assert.equal(room.handleCreateTribe(chief.id, 'IronHold', 'IRON', 'public').ok, true);

    const ally = room.joinPlayer(makeAcct('bp-guard-ally', 'GuardAlly')).player!;
    ally.spawnProtectedUntil = 0;
    assert.equal(room.handleJoinTribe(ally.id, chief.tribeId!).ok, true);

    const enemy = room.joinPlayer(makeAcct('bp-guard-enemy', 'GuardEnemy')).player!;
    enemy.spawnProtectedUntil = 0;

    // Place a Totem on clear ground and auto-pack it into the Tribe Blueprint Vault
    const clearSpot = findClearDeployCenter(room, CONFIG.SPAWN_CENTER, CONFIG.SPAWN_CENTER);
    chief.x = clearSpot.x;
    chief.y = clearSpot.y + 96;
    ally.x = clearSpot.x + 128;
    ally.y = clearSpot.y + 128;
    enemy.x = clearSpot.x + 12000;
    enemy.y = clearSpot.y + 12000;

    chief.inventory[0] = { itemId: 'tribe_totem', count: 1 };
    chief.activeSlot = 0;
    const placed = room.handleUseOrPlaceItem(chief.id, clearSpot.x, clearSpot.y);
    assert.equal(placed.ok, true, placed.error);
    assert.equal(packAndVanishTribeBaseCore(ctx, chief.tribeId!, Date.now()), true);
    assert.equal(room.placedTotems.size, 0);

    // 1. Tallgrass Field MUST block Load Base (clear water/mud/logs so Tallgrass is the exact trigger!)
    room.world.lakes.splice(0, room.world.lakes.length);
    room.world.ponds.splice(0, room.world.ponds.length);
    room.world.mudPatches.splice(0, room.world.mudPatches.length);
    room.world.fallenLogs.splice(0, room.world.fallenLogs.length);
    const tg = room.world.tallgrassFields[0];
    assert.ok(tg, 'Expected at least one Tallgrass field on the world');
    const tgX = snapGridLine(tg.lobes[0].cx);
    const tgY = snapGridLine(tg.lobes[0].cy);
    assert.equal(room.world.overlapsTallgrassRect(tgX, tgY, halfPx, halfPx, 12), true);
    const tgRes = room.handleLoadBlueprintBuild(chief.id, tgX, tgY);
    assert.equal(tgRes.ok, false);
    assert.match(tgRes.error || '', /tallgrass/i);

    // 2. Surface Cave Entrance MUST block Load Base
    const cave = getSurfaceCaveEntrances(room.world.seed, room.world.size)[0];
    assert.ok(cave, 'Expected surface cave entrance');
    const caveX = snapGridLine(cave.x);
    const caveY = snapGridLine(cave.y);
    room.world.clearTallgrassInSquare(caveX, caveY, halfPx + 200);
    const caveRes = room.handleLoadBlueprintBuild(chief.id, caveX, caveY);
    assert.equal(caveRes.ok, false);
    assert.match(caveRes.error || '', /Cave Entrance/i);

    // 3. Surface Ruined Mineshaft MUST block Load Base
    const shaft = getSurfaceMineshaftPortals(room.world.seed, room.world.size)[0];
    assert.ok(shaft, 'Expected surface ruined mineshaft');
    const shaftX = snapGridLine(shaft.x);
    const shaftY = snapGridLine(shaft.y);
    room.world.clearTallgrassInSquare(shaftX, shaftY, halfPx + 200);
    const shaftRes = room.handleLoadBlueprintBuild(chief.id, shaftX, shaftY);
    assert.equal(shaftRes.ok, false);
    assert.match(shaftRes.error || '', /Ruined Mineshaft/i);

    // 4. Surface enemy player inside / near plot MUST block Load Base
    enemy.worldLayer = 'surface';
    enemy.x = clearSpot.x + 200;
    enemy.y = clearSpot.y + 150;
    const enemyRes = room.handleLoadBlueprintBuild(chief.id, clearSpot.x, clearSpot.y);
    assert.equal(enemyRes.ok, false);
    assert.match(enemyRes.error || '', /enemy players/i);

    // 5. Deployer standing underground MUST be blocked from loading a surface base
    enemy.x = clearSpot.x + 12000;
    enemy.y = clearSpot.y + 12000;
    chief.worldLayer = 'cave';
    const undergroundDeployRes = room.handleLoadBlueprintBuild(chief.id, clearSpot.x, clearSpot.y);
    assert.equal(undergroundDeployRes.ok, false);
    assert.match(undergroundDeployRes.error || '', /surface/i);
    chief.worldLayer = 'surface';

    // 6. Enemy player underground at matching (x, y) + same-tribe ally on surface MUST NOT block deployment
    enemy.worldLayer = 'cave';
    enemy.x = clearSpot.x;
    enemy.y = clearSpot.y;
    ally.worldLayer = 'surface';
    ally.x = clearSpot.x + 64;
    ally.y = clearSpot.y + 64;
    const okRes = room.handleLoadBlueprintBuild(chief.id, clearSpot.x, clearSpot.y);
    assert.equal(okRes.ok, true, okRes.error);
  });

  it('guarantees zero overlap between Surface Cave Entrances and Ruined Mineshafts on both 520k and compact worlds', () => {
    const seeds = [20261122, 133742, 77777777, 99112233, 55512345];
    for (const seed of seeds) {
      const caves = getSurfaceCaveEntrances(seed, 520000);
      const shafts = getSurfaceMineshaftPortals(seed, 520000);
      assert.ok(caves.length >= 20, `Expected abundant caves on 520k world (seed=${seed})`);
      assert.ok(shafts.length >= 10, `Expected multiple mineshafts on 520k world (seed=${seed})`);
      for (const s of shafts) {
        for (const c of caves) {
          const dist = Math.hypot(s.x - c.x, s.y - c.y);
          assert.ok(
            dist >= MIN_CAVE_TO_MINESHAFT_SPACING_PX,
            `Mineshaft (${s.x},${s.y}) overlapped Cave (${c.x},${c.y}) at dist=${Math.round(dist)}px on seed=${seed}`
          );
        }
      }
    }

    const compactSizes = [3000, 4000, 5000, 12000, 25600];
    for (const worldSize of compactSizes) {
      const caves = getSurfaceCaveEntrances(20261122, worldSize);
      const shafts = getSurfaceMineshaftPortals(20261122, worldSize);
      assert.equal(shafts.length, 2, `Expected 2 mineshafts on compact worldSize=${worldSize}`);
      for (const s of shafts) {
        for (const c of caves) {
          const dist = Math.hypot(s.x - c.x, s.y - c.y);
          assert.ok(
            dist >= MIN_COMPACT_CAVE_TO_MINESHAFT_SPACING_PX,
            `Compact worldSize=${worldSize}: Mineshaft (${s.x},${s.y}) too close to Cave (${c.x},${c.y}) at ${Math.round(dist)}px`
          );
        }
      }
    }
  });
});
