import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CONFIG } from '../src/config/index.js';
import type { PlayerProfileData } from '../src/models/types.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import { findTerritoryObstructionCore, packAndVanishTribeBaseCore, startBrokenTotemCollapseCore, stepDormantTotemsAndCollapseZonesCore } from '../src/world/handlers/building/TotemLifecycleHandler.js';
import { farmlandKey } from '../src/world/FarmingService.js';
import { snapGridLine, snapTileCenter } from '../src/world/handlers/roomContext.js';

const makeAcct = (id: string, username: string): PlayerProfileData => ({
  id,
  username,
  elo: 1500,
  earnedTitle: null,
  isAdmin: false,
  isBanned: false,
  banReason: null
});

function findClearBaseSpot(room: WorldRoom): { x: number; y: number } {
  const ctx = room.getRoomContext();
  const halfPx = (CONFIG.TOTEM_SIZE_TILES * CONFIG.BUILD_GRID_SIZE) / 2;
  for (let dy = -9600; dy <= 9600; dy += 256) {
    for (let dx = -9600; dx <= 9600; dx += 256) {
      const cx = snapGridLine(CONFIG.SPAWN_CENTER + dx);
      const cy = snapGridLine(CONFIG.SPAWN_CENTER + dy);
      if (
        !findTerritoryObstructionCore(ctx, cx, cy, halfPx) &&
        !ctx.world.overlapsWaterOrMud(cx, cy, 260) &&
        !ctx.world.isPointInTallgrass(cx, cy, 260) &&
        !ctx.world.overlapsAnyNonResourceSolid(cx, cy, 260)
      ) {
        return { x: cx, y: cy };
      }
    }
  }
  return { x: snapGridLine(CONFIG.SPAWN_CENTER - 2400), y: snapGridLine(CONFIG.SPAWN_CENTER) };
}

describe('Farmland Blueprint Pack, Load & Collapse Anti-Duplication', () => {
  it('removes Tribe farmland and crops on 15m offline pack so rejoining and loading never duplicates crops', () => {
    const room = new WorldRoom(20266001);
    const ctx = room.getRoomContext();
    const events: Array<Record<string, unknown>> = [];
    room.onBroadcastRosterEvent = (payload) => events.push(payload);

    const chief = room.joinPlayer(makeAcct('farm-dup-chief', 'FarmDupChief')).player!;
    chief.spawnProtectedUntil = 0;
    const tribeRes = room.handleCreateTribe(chief.id, 'GrainClan', 'GRIN', 'public');
    assert.equal(tribeRes.ok, true, tribeRes.error);

    // Place a Tribe Totem on clear flat grass near Spawn
    const spot = findClearBaseSpot(room);
    const cx = spot.x;
    const cy = spot.y;
    chief.x = cx;
    chief.y = cy + 96;
    chief.inventory[0] = { itemId: 'tribe_totem', count: 1 };
    chief.activeSlot = 0;
    const totRes = room.handleUseOrPlaceItem(chief.id, cx, cy);
    assert.equal(totRes.ok, true, totRes.error);
    const totem = totRes.totem!;

    // Seed two tilled crop tiles directly inside the Totem territory (simulating hoe + planted ripe wheat)
    const fx1 = snapTileCenter(totem.x + 128);
    const fy1 = snapTileCenter(totem.y + 64);
    const fx2 = snapTileCenter(totem.x + 192);
    const fy2 = snapTileCenter(totem.y + 64);
    const k1 = farmlandKey(fx1, fy1);
    const k2 = farmlandKey(fx2, fy2);
    const now = Date.now();
    ctx.farmingService.tiles.set(k1, {
      key: k1, gx: fx1, gy: fy1, ownerId: chief.id, tribeId: chief.tribeId!,
      cropType: 'wheat', stage: 3, stageProgressMs: 0, daysGrown: 1, wateredDay: 1, wateredUntil: now + 60_000, createdAt: now
    });
    ctx.farmingService.tiles.set(k2, {
      key: k2, gx: fx2, gy: fy2, ownerId: chief.id, tribeId: chief.tribeId!,
      cropType: 'corn', stage: 2, stageProgressMs: 0, daysGrown: 1, wateredDay: 1, wateredUntil: now + 60_000, createdAt: now
    });

    // Simulate offline 15m auto-pack
    events.length = 0;
    const packed = packAndVanishTribeBaseCore(ctx, chief.tribeId!, now);
    assert.equal(packed, true);
    assert.equal(room.placedTotems.size, 0);
    assert.equal(ctx.farmingService.tiles.size, 0, 'Farmland must be removed from the map when Tribe Base auto-packs');
    assert.equal(
      events.some((e) => e.type === 'FARMLAND_SYNC' && Array.isArray(e.farmland) && e.farmland.length === 0),
      true,
      'Server must broadcast FARMLAND_SYNC clearing packed farmland on clients'
    );

    // Inject a stale pre-fix orphaned duplicate tile belonging to the same Tribe before Load Base
    const staleX = snapTileCenter(CONFIG.SPAWN_CENTER - 2400);
    const staleY = snapTileCenter(CONFIG.SPAWN_CENTER - 2400);
    const staleKey = farmlandKey(staleX, staleY);
    ctx.farmingService.tiles.set(staleKey, {
      key: staleKey, gx: staleX, gy: staleY, ownerId: chief.id, tribeId: chief.tribeId!,
      cropType: 'wheat', stage: 3, stageProgressMs: 0, daysGrown: 1, wateredDay: 1, wateredUntil: now + 60_000, createdAt: now
    });

    // Load the saved base back onto clear land -> MUST purge stale duplicate and restore EXACTLY 2 tiles!
    room.world.clearTallgrassInSquare(cx, cy, 1150);
    const deployRes = room.handleLoadBlueprintBuild(chief.id, cx, cy);
    assert.equal(deployRes.ok, true, deployRes.error);
    assert.equal(ctx.farmingService.tiles.has(staleKey), false, 'Pre-existing orphaned duplicate farmland must be purged on Load Base');
    assert.equal(ctx.farmingService.tiles.size, 2, `Expected exactly 2 restored farmland tiles (no duplicates), got ${ctx.farmingService.tiles.size}`);
    assert.equal(ctx.farmingService.tiles.get(k1)?.cropType, 'wheat');
    assert.equal(ctx.farmingService.tiles.get(k1)?.stage, 3);
    assert.equal(ctx.farmingService.tiles.get(k2)?.cropType, 'corn');
    assert.equal(ctx.farmingService.tiles.get(k2)?.stage, 2);
  });

  it('destroys farmland inside a broken Tribe Totem zone when the 3-minute collapse timer expires', () => {
    const room = new WorldRoom(20266002);
    const ctx = room.getRoomContext();
    const events: Array<Record<string, unknown>> = [];
    room.onBroadcastRosterEvent = (payload) => events.push(payload);

    const chief = room.joinPlayer(makeAcct('farm-col-chief', 'FarmColChief')).player!;
    chief.spawnProtectedUntil = 0;
    const tribeRes = room.handleCreateTribe(chief.id, 'CropGuard', 'CROP', 'public');
    assert.equal(tribeRes.ok, true, tribeRes.error);

    const spot = findClearBaseSpot(room);
    const cx = spot.x;
    const cy = spot.y;
    chief.x = cx;
    chief.y = cy + 96;
    chief.inventory[0] = { itemId: 'tribe_totem', count: 1 };
    chief.activeSlot = 0;
    const totRes = room.handleUseOrPlaceItem(chief.id, cx, cy);
    assert.equal(totRes.ok, true, totRes.error);
    const totem = totRes.totem!;

    const fx = snapTileCenter(totem.x + 128);
    const fy = snapTileCenter(totem.y + 64);
    const fk = farmlandKey(fx, fy);
    const now = Date.now();
    ctx.farmingService.tiles.set(fk, {
      key: fk, gx: fx, gy: fy, ownerId: chief.id, tribeId: chief.tribeId!,
      cropType: 'potato', stage: 3, stageProgressMs: 0, daysGrown: 3, wateredDay: 1, wateredUntil: now + 60_000, createdAt: now
    });

    // Break Totem -> start 3-minute collapse timer -> expire it
    room.placedTotems.delete(totem.id);
    startBrokenTotemCollapseCore(ctx, totem, now);
    events.length = 0;
    stepDormantTotemsAndCollapseZonesCore(ctx, now + CONFIG.BROKEN_TOTEM_COLLAPSE_MS + 1000);

    assert.equal(ctx.farmingService.tiles.has(fk), false, 'Collapsed broken-totem farmland must be destroyed');
    assert.equal(
      events.some((e) => e.type === 'FARMLAND_SYNC' && Array.isArray(e.farmland) && e.farmland.length === 0),
      true,
      'Collapsed farmland must broadcast FARMLAND_SYNC to clear clients'
    );
  });
});
