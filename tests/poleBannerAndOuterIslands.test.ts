import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CONFIG } from '../src/config/index.js';
import { getItemDef } from '../src/data/items/index.js';
import type { AnimalKind, PlayerProfileData } from '../src/models/types.js';
import { hydrateWorldRoomFromRow, serializeWorldRoom } from '../src/services/WorldPersistenceService.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import {
  ARCHIPELAGO_ISLANDS,
  classifyArchipelagoPoint,
  getIslandPointAt
} from '../src/world/terrain/islandArchipelago.js';

const makeAcct = (id: string, username: string): PlayerProfileData => ({
  id,
  username,
  elo: 1500,
  earnedTitle: null,
  isAdmin: false,
  isBanned: false,
  banReason: null
});

describe('Phase 16: Pole Banner Outposts, Dense Island Flora, Unified Bushes & All-Island Wildlife', () => {
  it('drops 1-2 Wool from Sheep and requires 3x Rope + 10x Wool to place a 10x10 Pole Banner via Blueprint', () => {
    const woolDef = getItemDef('wool');
    assert.ok(woolDef, 'wool resource must exist');
    assert.equal(woolDef.maxStack, 32);

    const bannerDef = getItemDef('pole_banner');
    assert.ok(bannerDef && bannerDef.placeable && bannerDef.recipe, 'pole_banner buildable must exist');
    assert.deepEqual(bannerDef.recipe.costs, [
      { itemId: 'rope', count: 3 },
      { itemId: 'wool', count: 10 }
    ]);

    const room = new WorldRoom(88816);
    const p = room.joinPlayer(makeAcct('p16-shepherd', 'Shepherd')).player!;
    p.spawnProtectedUntil = 0;

    // Kill a Sheep -> must drop 1-2 Wool alongside Raw Mutton
    const sheep = room.animalService.animals.find((a) => a.kind === 'sheep' && !a.isDead);
    assert.ok(sheep, 'World must have Sheep');
    p.x = sheep.x - 40;
    p.y = sheep.y;
    p.inventory[0] = { itemId: 'stone_sword', count: 1 };
    p.activeSlot = 0;
    sheep.hp = 10;
    p.lastSwingAt = 0;
    room.handleSwing(p.id, 0);
    assert.equal(sheep.isDead, true, 'Sheep should be killed');
    const woolDrops = Array.from(room.groundDrops.values()).filter((d) => d.itemId === 'wool');
    assert.ok(woolDrops.length >= 1, 'Sheep kill must drop Wool');
    assert.ok(woolDrops[0].count >= 1 && woolDrops[0].count <= 2, 'Sheep must drop 1-2 Wool');

    // Crafting pole_banner into inventory is strictly forbidden (Blueprint-only build)
    p.inventory[1] = { itemId: 'rope', count: 3 };
    p.inventory[2] = { itemId: 'wool', count: 10 };
    const craftRes = room.handleCraftItem(p.id, 'pole_banner');
    assert.equal(craftRes.ok, false, 'Pole Banner must not be craftable into Inventory/Backpack');
  });

  it('claims a 10x10 outpost with 4-char Tribe tag fitting a 5x5 Coastal Dock, enforces removal & cap rules, and persists across restarts', () => {
    const room = new WorldRoom(88817);
    const chief = room.joinPlayer(makeAcct('p16-chief', 'Admiral')).player!;
    chief.spawnProtectedUntil = 0;
    assert.equal(room.handleCreateTribe(chief.id, 'Hexenzirkel', 'HEXE').ok, true);

    // Find a clear beach spot near shoreline on Mainland (so a 5x5 Dock Hut fits inside the 10x10 Pole Banner!)
    const mainIsl = ARCHIPELAGO_ISLANDS[0];
    let beachPt: { x: number; y: number } | null = null;
    for (let deg = 0; deg < 360; deg += 4) {
      const ang = (deg * Math.PI) / 180;
      const pt = getIslandPointAt(mainIsl, ang, 0.96);
      const sx = Math.round(pt.x / 64) * 64;
      const sy = Math.round(pt.y / 64) * 64;
      if (room.world.overlapsWaterOrMud(sx, sy, 40) || room.world.overlapsAnySolid(sx, sy, 90)) {
        continue;
      }
      beachPt = { x: sx, y: sy };
      break;
    }
    assert.ok(beachPt, 'Should locate a clear coastal beach spot for Pole Banner');

    chief.x = beachPt.x - 40;
    chief.y = beachPt.y;
    chief.inventory[0] = { itemId: 'blueprint', count: 1 };
    chief.inventory[1] = { itemId: 'rope', count: 30 };
    chief.inventory[2] = { itemId: 'wool', count: 32 };
    chief.inventory[3] = { itemId: 'wool', count: 20 };
    chief.inventory[4] = { itemId: 'wood', count: 32 };
    chief.inventory[5] = { itemId: 'wood', count: 32 };
    chief.inventory[6] = { itemId: 'wood', count: 32 };
    chief.inventory[7] = { itemId: 'stone', count: 32 };

    // Place Pole Banner with NO main 30x30 Tribe Totem placed yet!
    const bannerRes = room.handleBlueprintPlaceBuild(chief.id, 'pole_banner', beachPt.x, beachPt.y);
    assert.equal(bannerRes.ok, true, `Expected Pole Banner placement to succeed: ${bannerRes.error}`);
    assert.ok(bannerRes.totem);
    assert.equal(bannerRes.totem.kind, 'banner');
    assert.equal(bannerRes.totem.tribeTag, 'HEXE');
    assert.equal(bannerRes.totem.sizeTiles, CONFIG.POLE_BANNER_SIZE_TILES);
    const bannerId = bannerRes.totem.id;

    // Main Tribe Totem is STILL unclaimed (findTotemForTribe ignores Pole Banners!)
    assert.equal(
      room.totemService.findTotemForTribe(chief.tribeId, room.placedTotems.values()),
      null,
      'Pole Banner must NOT replace or count as the main 30x30 Tribe Totem'
    );

    // Build a Wooden Wall + Chest inside the 10x10 Pole Banner outpost
    const wallRes = room.handleBlueprintPlaceBuild(
      chief.id,
      'wooden_wall',
      beachPt.x - 128,
      beachPt.y,
      'h'
    );
    assert.equal(wallRes.ok, true, `Wall inside Pole Banner 10x10 must succeed: ${wallRes.error}`);

    // Building OUTSIDE the 10x10 Pole Banner must fail
    chief.x = beachPt.x - 600;
    chief.y = beachPt.y;
    const outsideRes = room.handleBlueprintPlaceBuild(
      chief.id,
      'wooden_wall',
      beachPt.x - 576,
      beachPt.y,
      'h'
    );
    assert.equal(outsideRes.ok, false, 'Building outside the 10x10 Pole Banner zone must fail');

    // Removing the Pole Banner while outpost wall is still inside MUST be blocked
    chief.x = beachPt.x - 40;
    chief.y = beachPt.y;
    const blockedRemove = room.handleBlueprintRemoveEntity(chief.id, 'totem', bannerId);
    assert.equal(blockedRemove.ok, false, 'Cannot remove Pole Banner while builds remain inside it');

    // Also test placing a 5x5 Coastal Dock & Hut inside the 10x10 Pole Banner on the shore!
    let dockPlacedId: number | null = null;
    for (let rot = 0 as 0 | 1 | 2 | 3; rot < 4; rot = (rot + 1) as 0 | 1 | 2 | 3) {
      const dockRes = room.handleBlueprintPlaceBuild(
        chief.id,
        'dock_hut',
        beachPt.x + 64,
        beachPt.y + 64,
        undefined,
        rot
      );
      if (dockRes.ok && dockRes.structure) {
        dockPlacedId = dockRes.structure.id;
        break;
      }
    }
    assert.ok(dockPlacedId !== null, '5x5 Coastal Dock & Hut must be buildable inside a 10x10 Pole Banner');

    // Rename Tribe -> Pole Banner tag updates to new 4-char tag
    const renameRes = room.handleRenameTribe(chief.id, 'Starlight', 'STAR');
    assert.equal(renameRes.ok, true);
    assert.equal(room.placedTotems.get(bannerId)?.tribeTag, 'STAR');

    // Persist & hydrate across server restart -> kind='banner', sizeTiles=10, tribeTag='STAR' preserved!
    const snapshotRow = serializeWorldRoom(room, 'asia');
    const restoredRoom = new WorldRoom(88817);
    hydrateWorldRoomFromRow(restoredRoom, snapshotRow);
    const hydratedBanner = restoredRoom.placedTotems.get(bannerId);
    assert.ok(hydratedBanner, 'Pole Banner must persist across restart');
    assert.equal(hydratedBanner.kind, 'banner');
    assert.equal(hydratedBanner.sizeTiles, 10);
    assert.equal(hydratedBanner.tribeTag, 'STAR');

    // Remove outpost builds -> then removing Pole Banner stores it back in Blueprint vault
    assert.equal(room.handleBlueprintRemoveEntity(chief.id, 'wall', wallRes.wall!.id).ok, true);
    assert.equal(room.handleBlueprintRemoveEntity(chief.id, 'structure', dockPlacedId).ok, true);
    const okRemove = room.handleBlueprintRemoveEntity(chief.id, 'totem', bannerId);
    assert.equal(okRemove.ok, true, `Removing empty Pole Banner should succeed: ${okRemove.error}`);
    assert.equal(room.placedTotems.has(bannerId), false);
    assert.equal(room.blueprintService.getStoredBuildCount(chief.tribeId!, 'pole_banner'), 1);
  });

  it('populates EVERY outer island evenly with all 5 island trees, all 3 rock kinds, unified bushes (0..4), and ALL animal species', () => {
    const room = new WorldRoom(88818);

    const treesByIsl = new Map<number, Set<number>>();
    const treeCountByIsl = new Map<number, number>();
    const rocksByIsl = new Map<number, Set<number>>();
    const rockCountByIsl = new Map<number, number>();
    const bushesByIsl = new Map<number, Set<number>>();
    const animalsByIsl = new Map<number, Set<AnimalKind>>();

    for (let id = 1; id < ARCHIPELAGO_ISLANDS.length; id++) {
      treesByIsl.set(id, new Set());
      treeCountByIsl.set(id, 0);
      rocksByIsl.set(id, new Set());
      rockCountByIsl.set(id, 0);
      bushesByIsl.set(id, new Set());
      animalsByIsl.set(id, new Set());
    }

    for (const t of room.world.trees) {
      const info = classifyArchipelagoPoint(t.x, t.y, room.world.size);
      if (info.island && !info.island.isMain) {
        treesByIsl.get(info.island.id)!.add(t.kind);
        treeCountByIsl.set(info.island.id, (treeCountByIsl.get(info.island.id) || 0) + 1);
      }
    }
    for (const r of room.world.rocks) {
      const info = classifyArchipelagoPoint(r.x, r.y, room.world.size);
      if (info.island && !info.island.isMain) {
        rocksByIsl.get(info.island.id)!.add(r.kind);
        rockCountByIsl.set(info.island.id, (rockCountByIsl.get(info.island.id) || 0) + 1);
      }
    }
    for (const b of room.world.bushes) {
      if (b.kind === 12) continue; // Phase 21 Wild Grass Bush
      assert.ok(b.kind >= 0 && b.kind <= 4, `Bush kind must be unified 0..4, got ${b.kind}`);
      const info = classifyArchipelagoPoint(b.x, b.y, room.world.size);
      if (info.island && !info.island.isMain) {
        bushesByIsl.get(info.island.id)!.add(b.kind);
      }
    }
    for (const a of room.animalService.animals) {
      const info = classifyArchipelagoPoint(a.x, a.y, room.world.size);
      if (info.island && !info.island.isMain) {
        animalsByIsl.get(info.island.id)!.add(a.kind);
      }
    }

    const expectedLandAndSeaAnimals: readonly AnimalKind[] = [
      'pig', 'cow', 'chicken', 'duck', 'sheep', 'wolf', 'lion', 'sparrow', 'crow',
      'crab', 'starfish', 'turtle', 'urchin', 'seagull', 'sandpiper'
    ];

    for (let id = 1; id < ARCHIPELAGO_ISLANDS.length; id++) {
      const isl = ARCHIPELAGO_ISLANDS[id];
      assert.ok(
        (treeCountByIsl.get(id) || 0) >= 160,
        `Outer island ${id} should be densely populated with trees, got ${treeCountByIsl.get(id)}`
      );
      if (isl.biome === 'snow') {
        assert.equal(
          treesByIsl.get(id)!.size,
          5,
          `Snow island ${id} must contain all 5 snowy Oak tree species (0..4)`
        );
      } else {
        assert.equal(
          treesByIsl.get(id)!.size,
          10,
          `Oak continent/island ${id} must contain all 10 tree species (Oak 0..4 + Coastal 5..9), got ${treesByIsl.get(id)!.size}`
        );
      }
      assert.ok(
        (rockCountByIsl.get(id) || 0) >= 55,
        `Outer island ${id} should be densely populated with rocks, got ${rockCountByIsl.get(id)}`
      );
      if (isl.biome === 'snow') {
        assert.equal(
          rocksByIsl.get(id)!.size,
          3,
          `Snow island ${id} must contain all 3 sculpted snowy rock types (4..6)`
        );
      } else {
        assert.equal(
          rocksByIsl.get(id)!.size,
          7,
          `Oak continent/island ${id} must contain all 7 rock types (Oak 0..3 + Coastal 4..6), got ${rocksByIsl.get(id)!.size}`
        );
      }
      const presentAnimals = animalsByIsl.get(id)!;
      if (isl.biome === 'snow') {
        assert.ok(
          bushesByIsl.get(id)!.has(3),
          `Snow island ${id} must spawn snowy blueberry/bare bushes (kind 3)`
        );
        for (const snowKind of ['polar_bear', 'snow_leopard', 'arctic_fox', 'penguin', 'arctic_rabbit', 'arctic_tern', 'wolverine', 'reindeer', 'walrus'] as const) {
          assert.ok(
            presentAnimals.has(snowKind),
            `Snow island ${id} (${isl.name}) must spawn Snow Biome species '${snowKind}'`
          );
        }
      } else {
        assert.equal(
          bushesByIsl.get(id)!.size,
          5,
          `Oak outer island ${id} must contain all 5 unified bushes (0..4)`
        );
        for (const kind of expectedLandAndSeaAnimals) {
          assert.ok(
            presentAnimals.has(kind),
            `Oak outer island ${id} (${isl.name}) must spawn animal species '${kind}'`
          );
        }
      }
    }
  });
});
