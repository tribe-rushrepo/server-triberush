import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CONFIG } from '../src/config/index.js';
import { getItemDef } from '../src/data/items/index.js';
import type { AnimalKind, PlayerProfileData } from '../src/models/types.js';
import { hydrateWorldRoomFromRow, serializeWorldRoom } from '../src/services/WorldPersistenceService.js';
import {
  movePoleBannerBuildingCore,
  movePoleBannerPostCore,
  togglePoleBannerVisibilityCore
} from '../src/world/handlers/building/PoleBannerMoveHandler.js';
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

  it('supports Move Pole (locked 10x10 plot), Move Building (atomic outpost shift + chest preservation), and persisted Visibility Hide/Show', () => {
    const room = new WorldRoom(88819);
    const ctx = room.getRoomContext();
    const chief = room.joinPlayer(makeAcct('p16-mover', 'BannerArchitect')).player!;
    chief.spawnProtectedUntil = 0;
    assert.equal(room.handleCreateTribe(chief.id, 'Architects', 'ARCH').ok, true);

    // Find a clear coastal beach strip on Mainland with room to shift by +256 px
    const mainIsl = ARCHIPELAGO_ISLANDS[0];
    let originX = 0;
    let originY = 0;
    let shiftDx = 256;
    let shiftDy = 0;
    for (let deg = 0; deg < 360 && originX === 0; deg += 3) {
      const ang = (deg * Math.PI) / 180;
      const pt = getIslandPointAt(mainIsl, ang, 0.945);
      const sx = Math.round(pt.x / 64) * 64;
      const sy = Math.round(pt.y / 64) * 64;
      for (const [dx, dy] of [[256, 0], [-256, 0], [0, 256], [0, -256]] as const) {
        const checkPts: ReadonlyArray<[number, number]> = [
          [sx, sy],
          [sx - 128, sy],
          [sx - 96, sy + 96],
          [sx + 128, sy],
          [sx + 64, sy - 64],
          [sx + dx, sy + dy],
          [sx + 64 + dx, sy - 64 + dy],
          [sx - 128 + dx, sy + dy],
          [sx - 96 + dx, sy + 96 + dy],
          [sx + 128 + dx, sy + dy]
        ];
        const allClear = checkPts.every(([px, py]) => {
          const info = classifyArchipelagoPoint(px, py, room.world.size);
          return !info.isSeawater && info.radialRatio <= 0.98 && !room.world.overlapsWaterOrMud(px, py, 36) && !room.world.overlapsAnySolid(px, py, 36);
        });
        if (allClear) {
          originX = sx;
          originY = sy;
          shiftDx = dx;
          shiftDy = dy;
          break;
        }
      }
    }
    assert.ok(originX > 0, 'Expected a clear Mainland test meadow for Pole Banner relocation');

    chief.x = originX - 32;
    chief.y = originY;
    chief.inventory[0] = { itemId: 'blueprint', count: 1 };
    chief.inventory[1] = { itemId: 'rope', count: 20 };
    chief.inventory[2] = { itemId: 'wool', count: 20 };
    chief.inventory[3] = { itemId: 'wood', count: 32 };
    chief.inventory[4] = { itemId: 'wood', count: 32 };
    chief.inventory[5] = { itemId: 'stick', count: 20 };
    chief.inventory[6] = { itemId: 'coal', count: 10 };

    const placeRes = room.handleBlueprintPlaceBuild(chief.id, 'pole_banner', originX, originY);
    assert.equal(placeRes.ok, true, `Place Pole Banner failed: ${placeRes.error}`);
    const banner = placeRes.totem!;
    const origClaimX = banner.claimX!;
    const origClaimY = banner.claimY!;

    // Place a wall, chest with items, and torch inside the 10x10 plot
    const wallRes = room.handleBlueprintPlaceBuild(chief.id, 'wooden_wall', originX - 128, originY, 'h');
    assert.equal(wallRes.ok, true, `Wall placement failed: ${wallRes.error}`);
    const chestRes = room.handleBlueprintPlaceBuild(chief.id, 'wooden_chest', originX - 96, originY + 96);
    assert.equal(chestRes.ok, true, `Chest placement failed: ${chestRes.error}`);
    const chest = chestRes.chest!;
    chest.slots[0] = { itemId: 'stone', count: 17 };
    const torchRes = room.handleBlueprintPlaceBuild(chief.id, 'torch', originX + 128, originY, 'h');
    assert.equal(torchRes.ok, true, `Torch placement failed: ${torchRes.error}`);

    // 1. Move Pole: shifts ONLY banner.x / banner.y while claimX, claimY, sizeTiles remain locked!
    const badPostMove = movePoleBannerPostCore(ctx, chief.id, banner.id, origClaimX + 640, origClaimY);
    assert.equal(badPostMove.ok, false, 'Move Pole must reject coordinates outside its locked 10x10 plot');

    const okPostMove = movePoleBannerPostCore(ctx, chief.id, banner.id, origClaimX + 64, origClaimY - 64);
    assert.equal(okPostMove.ok, true, `Move Pole inside plot should succeed: ${okPostMove.error}`);
    assert.equal(banner.x, origClaimX + 64);
    assert.equal(banner.y, origClaimY - 64);
    assert.equal(banner.claimX, origClaimX, 'Move Pole must NOT shift claimX');
    assert.equal(banner.claimY, origClaimY, 'Move Pole must NOT shift claimY');
    assert.equal(banner.sizeTiles, 10, 'Move Pole must NOT resize 10x10 plot');

    // 2. Move Building: atomically relocates the entire 10x10 plot + pole offset + wall + chest (with items) + torch
    const wallX0 = wallRes.wall!.x;
    const wallY0 = wallRes.wall!.y;
    const chestX0 = chest.x;
    const chestY0 = chest.y;
    const torchX0 = torchRes.torch!.x;
    const torchY0 = torchRes.torch!.y;
    chief.x = origClaimX + shiftDx / 2;
    chief.y = origClaimY + shiftDy / 2;
    const okBldgMove = movePoleBannerBuildingCore(ctx, chief.id, banner.id, origClaimX + shiftDx, origClaimY + shiftDy);
    assert.equal(okBldgMove.ok, true, `Move Building should succeed: ${okBldgMove.error}`);
    assert.equal(banner.claimX, origClaimX + shiftDx);
    assert.equal(banner.claimY, origClaimY + shiftDy);
    assert.equal(banner.x, origClaimX + 64 + shiftDx, 'Pole must preserve exact relative offset inside shifted plot');
    assert.equal(banner.y, origClaimY - 64 + shiftDy, 'Pole must preserve exact Y offset inside shifted plot');
    assert.equal(wallRes.wall!.x, wallX0 + shiftDx, 'Wall inside outpost must shift with plot');
    assert.equal(wallRes.wall!.y, wallY0 + shiftDy, 'Wall Y inside outpost must shift with plot');
    assert.equal(chest.x, chestX0 + shiftDx, 'Chest inside outpost must shift with plot');
    assert.equal(chest.y, chestY0 + shiftDy, 'Chest Y inside outpost must shift with plot');
    assert.deepEqual(chest.slots[0], { itemId: 'stone', count: 17 }, 'Chest items must stay intact after Move Building');
    assert.equal(torchRes.torch!.x, torchX0 + shiftDx, 'Torch inside outpost must shift with plot');
    assert.equal(torchRes.torch!.y, torchY0 + shiftDy, 'Torch Y inside outpost must shift with plot');

    // 3. Visibility Toggle: Hide disables walk collider & persists across restart; Show restores collider!
    const hideRes = togglePoleBannerVisibilityCore(ctx, chief.id, banner.id, true);
    assert.equal(hideRes.ok, true);
    assert.equal(banner.isHidden, true);
    assert.equal(room.world.overlapsAnySolid(banner.x, banner.y, 4), false, 'Hidden Pole Banner must disable walk collider');

    const persisted = serializeWorldRoom(room, 'asia');
    const restored = new WorldRoom(88819);
    hydrateWorldRoomFromRow(restored, persisted);
    const hydrated = restored.placedTotems.get(banner.id);
    assert.ok(hydrated);
    assert.equal(hydrated.isHidden, true, 'Hidden visibility flag must persist across restarts');
    assert.equal(restored.world.overlapsAnySolid(hydrated.x, hydrated.y, 4), false, 'Hydrated hidden banner must stay passable');

    const showRes = togglePoleBannerVisibilityCore(ctx, chief.id, banner.id, false);
    assert.equal(showRes.ok, true);
    assert.equal(banner.isHidden, false);
    assert.equal(room.world.overlapsAnySolid(banner.x, banner.y, 4), true, 'Showing Pole Banner must restore walk collider');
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
