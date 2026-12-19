import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CONFIG } from '../src/config/index.js';
import type { PlayerProfileData } from '../src/models/types.js';
import { hydrateWorldRoomFromRow, serializeWorldRoom } from '../src/services/WorldPersistenceService.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import { findTerritoryObstructionCore, packAndVanishTribeBaseCore } from '../src/world/handlers/building/TotemLifecycleHandler.js';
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

function findClearMeadow(room: WorldRoom, requireWideOpen = true): { x: number; y: number } {
  const ctx = room.getRoomContext();
  const clearR = requireWideOpen ? 360 : 180;
  for (let dy = -6400; dy <= 6400; dy += 256) {
    for (let dx = -6400; dx <= 6400; dx += 256) {
      const cx = snapGridLine(CONFIG.SPAWN_CENTER + dx);
      const cy = snapGridLine(CONFIG.SPAWN_CENTER + dy);
      if (
        !findTerritoryObstructionCore(ctx, cx, cy, CONFIG.TOTEM_SIZE_TILES) &&
        !ctx.world.overlapsWaterOrMud(cx, cy, clearR) &&
        !ctx.world.isPointInTallgrass(cx, cy, clearR) &&
        !ctx.world.overlapsAnySolid(cx, cy, clearR)
      ) {
        return { x: cx, y: cy };
      }
    }
  }
  return { x: snapGridLine(CONFIG.SPAWN_CENTER - 2400), y: snapGridLine(CONFIG.SPAWN_CENTER - 1600) };
}

describe('Stored Structure & Blueprint HP Anti-Heal Persistence', () => {
  it('preserves damaged HP when storing and re-placing structures and walls, deploys most damaged copy first, blocks damaged haybale pickup, and survives restart', () => {
    const room = new WorldRoom(20267101);
    const chief = room.joinPlayer(makeAcct('hp-chief', 'HpChief')).player!;
    chief.spawnProtectedUntil = 0;
    const tribeRes = room.handleCreateTribe(chief.id, 'IronKeep', 'KEEP', 'public');
    assert.equal(tribeRes.ok, true, tribeRes.error);

    const clear = findClearMeadow(room);
    const totX = snapGridLine(clear.x - 192);
    const totY = snapGridLine(clear.y);
    chief.x = clear.x;
    chief.y = clear.y;
    chief.inventory[0] = { itemId: 'tribe_totem', count: 1 };
    chief.inventory[1] = { itemId: 'blueprint', count: 1 };
    chief.activeSlot = 0;
    const totRes = room.handleUseOrPlaceItem(chief.id, totX, totY);
    assert.equal(totRes.ok, true, totRes.error);

    // 1. Place a Hut Box, damage it down to 37 HP, store it, and place it back -> MUST still be 37 HP!
    const hutX = snapTileCenter(clear.x + 128);
    const hutY = snapTileCenter(clear.y);
    chief.inventory[2] = { itemId: 'hut_box', count: 1 };
    chief.activeSlot = 2;
    const placedHut = room.handleUseOrPlaceItem(chief.id, hutX, hutY);
    assert.equal(placedHut.ok, true, placedHut.error);
    const hut = placedHut.structure!;
    hut.hp = 37;

    const storeHut = room.handleBlueprintRemoveEntity(chief.id, 'structure', hut.id);
    assert.equal(storeHut.ok, true, storeHut.error);
    assert.equal(room.blueprintService.getStoredBuildCount(chief.tribeId!, 'hut_box'), 1);

    // Add a second full-HP stored hut_box -> damaged 37 HP copy MUST deploy first!
    room.blueprintService.addStoredBuild(chief.tribeId!, 'hut_box', 1);
    const rePlacedDamaged = room.handleBlueprintPlaceBuild(chief.id, 'hut_box', hutX, hutY);
    assert.equal(rePlacedDamaged.ok, true, rePlacedDamaged.error);
    assert.equal(rePlacedDamaged.usedStored, true);
    assert.equal(rePlacedDamaged.structure!.hp, 37, 'Re-placed stored structure must keep its damaged HP');

    // Second stored hut_box (the full-HP one) deploys at full maxHp
    const hut2Y = snapTileCenter(clear.y + 256);
    chief.y = hut2Y - 64;
    const rePlacedFresh = room.handleBlueprintPlaceBuild(chief.id, 'hut_box', hutX, hut2Y);
    assert.equal(rePlacedFresh.ok, true, rePlacedFresh.error);
    assert.equal(rePlacedFresh.structure!.hp, rePlacedFresh.structure!.maxHp);

    // 2. Place a Wooden Wall, damage to 45 HP, store it, serialize & hydrate across restart -> STILL 45 HP!
    const wallX = snapGridLine(clear.x);
    const wallY = snapGridLine(clear.y - 128);
    chief.x = wallX;
    chief.y = wallY + 64;
    chief.inventory[3] = { itemId: 'wooden_wall', count: 1 };
    chief.activeSlot = 3;
    const placedWall = room.handleUseOrPlaceItem(chief.id, wallX, wallY, 'h');
    assert.equal(placedWall.ok, true, placedWall.error);
    const wall = placedWall.wall!;
    wall.hp = 45;
    assert.equal(room.handleBlueprintRemoveEntity(chief.id, 'wall', wall.id).ok, true);

    const serialized = serializeWorldRoom(room, 'asia');
    const restoredRoom = new WorldRoom(20267101);
    hydrateWorldRoomFromRow(restoredRoom, serialized);
    const restoredChief = restoredRoom.joinPlayer(makeAcct('hp-chief', 'HpChief')).player!;
    restoredChief.spawnProtectedUntil = 0;
    restoredChief.x = wallX;
    restoredChief.y = wallY + 64;
    restoredChief.inventory[0] = { itemId: 'blueprint', count: 1 };

    const wallBack = restoredRoom.handleBlueprintPlaceBuild(restoredChief.id, 'wooden_wall', wallX, wallY, 'h');
    assert.equal(wallBack.ok, true, wallBack.error);
    assert.equal(wallBack.wall!.hp, 45, 'Damaged stored wall HP must survive server restart and re-placement');

    // 3. Damaged Haybale cannot be picked up to heal it
    const hbX = snapTileCenter(clear.x - 64);
    const hbY = snapTileCenter(clear.y + 128);
    restoredChief.x = hbX;
    restoredChief.y = hbY - 64;
    restoredChief.inventory[1] = { itemId: 'haybale', count: 1 };
    restoredChief.activeSlot = 1;
    const hbRes = restoredRoom.handleUseOrPlaceItem(restoredChief.id, hbX, hbY);
    assert.equal(hbRes.ok, true, hbRes.error);
    hbRes.structure!.hp = 12;
    const pickupDamagedHb = restoredRoom.handleBlueprintRemoveEntity(restoredChief.id, 'structure', hbRes.structure!.id);
    assert.equal(pickupDamagedHb.ok, false, 'Picking up a damaged Haybale must be blocked');
  });

  it('preserves damaged Totem, Wall, and Structure HP when packing and re-loading a saved Tribe base', () => {
    const room = new WorldRoom(20267102);
    const chief = room.joinPlayer(makeAcct('pack-hp-chief', 'PackHpChief')).player!;
    chief.spawnProtectedUntil = 0;
    const tribeRes = room.handleCreateTribe(chief.id, 'ScarWall', 'SCAR', 'public');
    assert.equal(tribeRes.ok, true, tribeRes.error);

    const clear = findClearMeadow(room, false);
    const totX = snapGridLine(clear.x);
    const totY = snapGridLine(clear.y);
    chief.x = totX;
    chief.y = totY + 96;
    chief.inventory[0] = { itemId: 'tribe_totem', count: 1 };
    chief.activeSlot = 0;
    const totRes = room.handleUseOrPlaceItem(chief.id, totX, totY);
    assert.equal(totRes.ok, true, totRes.error);
    const totem = totRes.totem!;

    const wallX = snapGridLine(totX + 128);
    const wallY = snapGridLine(totY);
    chief.x = wallX;
    chief.y = wallY + 64;
    chief.inventory[1] = { itemId: 'wooden_wall', count: 1 };
    chief.activeSlot = 1;
    const wallRes = room.handleUseOrPlaceItem(chief.id, wallX, wallY, 'h');
    assert.equal(wallRes.ok, true, wallRes.error);
    const wall = wallRes.wall!;

    const campX = snapTileCenter(totX - 128);
    const campY = snapTileCenter(totY);
    chief.x = campX;
    chief.y = campY + 64;
    chief.inventory[2] = { itemId: 'campfire', count: 1 };
    chief.activeSlot = 2;
    const campRes = room.handleUseOrPlaceItem(chief.id, campX, campY);
    assert.equal(campRes.ok, true, campRes.error);
    const camp = campRes.structure!;

    // Damage all three before offline pack
    totem.hp = 420;
    wall.hp = 63;
    camp.hp = 29;

    const now = Date.now();
    assert.equal(packAndVanishTribeBaseCore(room.getRoomContext(), chief.tribeId!, now), true);
    assert.equal(room.placedTotems.size, 0);

    // Load Base back -> exact damaged HP preserved on Totem, Wall, and Campfire!
    const deployRes = room.handleLoadBlueprintBuild(chief.id, totX, totY);
    assert.equal(deployRes.ok, true, deployRes.error);

    const loadedTotem = Array.from(room.placedTotems.values())[0];
    const loadedWall = Array.from(room.placedWalls.values())[0];
    const loadedCamp = Array.from(room.placedStructures.values())[0];
    assert.equal(loadedTotem.hp, 420, 'Loaded Totem must preserve damaged HP');
    assert.equal(loadedWall.hp, 63, 'Loaded Wall must preserve damaged HP');
    assert.equal(loadedCamp.hp, 29, 'Loaded Campfire must preserve damaged HP');
  });
});
