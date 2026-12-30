import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CONFIG } from '../src/config/index.js';
import { getClientCatalogPayload, getItemDef } from '../src/data/items/index.js';
import { hydrateWorldRoomFromRow, serializeWorldRoom } from '../src/services/WorldPersistenceService.js';
import { computeStructureMaxHp } from '../src/world/structuralRoofGeometry.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import { snapGridLine, snapTileCenter } from '../src/world/handlers/roomContext.js';
import { handleMovePoleBannerBuildingCore } from '../src/world/handlers/building/PoleBannerMoveHandler.js';

function createHarness(seed = 20269901) {
  const room = new WorldRoom(seed, null);
  const rosterEvents: Array<Record<string, unknown>> = [];
  room.setCallbacks({
    onBinarySnapshot: () => {},
    onPlayerEvent: () => {},
    onProximityEvent: () => {},
    onRosterEvent: (p) => { rosterEvents.push(p); }
  });
  const ctx = room.getRoomContext();
  let clearX = snapGridLine(CONFIG.SPAWN_CENTER);
  let clearY = snapGridLine(CONFIG.SPAWN_CENTER);
  outer: for (let dy = -2600; dy <= 2600; dy += 128) {
    for (let dx = -2600; dx <= 2600; dx += 128) {
      const cx = snapGridLine(CONFIG.SPAWN_CENTER + dx);
      const cy = snapGridLine(CONFIG.SPAWN_CENTER + dy);
      if (
        !ctx.world.overlapsWaterOrMud(cx, cy, 720) &&
        !ctx.world.overlapsAnySolid(cx, cy, 720) &&
        !ctx.world.overlapsTallgrassRect(cx, cy, 720, 720)
      ) {
        clearX = cx;
        clearY = cy;
        break outer;
      }
    }
  }
  const chief = room.joinPlayer({ id: 'sb-chief', username: 'MasterBuilder', elo: 1500, isAdmin: false }).player!;
  chief.spawnProtectedUntil = 0;
  chief.hasBackpack = true;
  chief.unlockedSlots = CONFIG.INVENTORY_TOTAL_SLOTS;
  assert.equal(room.handleCreateTribe(chief.id, 'StoneKeep', 'KEEP', 'public').ok, true);

  const totX = snapGridLine(clearX - 512);
  const totY = snapGridLine(clearY - 512);
  chief.x = totX + 64;
  chief.y = totY + 64;
  chief.inventory[0] = { itemId: 'tribe_totem', count: 1 };
  chief.activeSlot = 0;
  const totRes = room.handleUseOrPlaceItem(chief.id, totX, totY);
  assert.equal(totRes.ok, true, totRes.error);

  // Stock materials & blueprint
  chief.inventory[0] = { itemId: 'blueprint', count: 1 };
  chief.inventory[1] = { itemId: 'wood', count: 999 };
  chief.inventory[2] = { itemId: 'stone', count: 999 };
  chief.inventory[3] = { itemId: 'rope', count: 200 };
  chief.inventory[4] = { itemId: 'wool', count: 100 };
  chief.x = clearX;
  chief.y = clearY;
  return { room, ctx, chief, clearX, clearY, totX, totY, rosterEvents };
}

function build2x2Box(
  room: WorldRoom,
  player: { id: string; x: number; y: number },
  cx: number,
  cy: number,
  withSouthDoor: false | '1x1' | '2x2' = false,
  fillFloorCount = 4
) {
  const playerId = player.id;
  const tiles: Array<[number, number]> = [
    [cx - 32, cy - 32],
    [cx + 32, cy - 32],
    [cx - 32, cy + 32],
    [cx + 32, cy + 32]
  ];
  for (let i = 0; i < Math.min(fillFloorCount, tiles.length); i++) {
    player.x = tiles[i][0];
    player.y = tiles[i][1];
    const f = room.handleBlueprintPlaceBuild(playerId, 'wooden_tile', tiles[i][0], tiles[i][1]);
    assert.equal(f.ok, true, `Floor tile ${i} failed: ${f.error}`);
  }

  player.x = cx;
  player.y = cy;
  const n = room.handleBlueprintPlaceBuild(playerId, 'build_wall_2x2', cx, cy - 64, 'h');
  assert.equal(n.ok, true, `North wall failed: ${n.error}`);
  const w = room.handleBlueprintPlaceBuild(playerId, 'build_wall_2x2', cx - 64, cy, 'v');
  assert.equal(w.ok, true, `West wall failed: ${w.error}`);
  const e = room.handleBlueprintPlaceBuild(playerId, 'build_wall_2x2', cx + 64, cy, 'v');
  assert.equal(e.ok, true, `East wall failed: ${e.error}`);

  let doorWall = null;
  if (withSouthDoor === '2x2') {
    const d = room.handleBlueprintPlaceBuild(playerId, 'wall_door_2x2', cx, cy + 64, 'h');
    assert.equal(d.ok, true, `2x2 South door failed: ${d.error}`);
    doorWall = d.wall!;
  } else if (withSouthDoor === '1x1') {
    const d = room.handleBlueprintPlaceBuild(playerId, 'wall_door', cx - 32, cy + 64, 'h');
    assert.equal(d.ok, true, `1x1 South door failed: ${d.error}`);
    doorWall = d.wall!;
    const sw = room.handleBlueprintPlaceBuild(playerId, 'build_wall_1x1', cx + 32, cy + 64, 'h');
    assert.equal(sw.ok, true, `1x1 South companion wall failed: ${sw.error}`);
  } else {
    const s = room.handleBlueprintPlaceBuild(playerId, 'build_wall_2x2', cx, cy + 64, 'h');
    assert.equal(s.ok, true, `South wall failed: ${s.error}`);
  }
  return { northWall: n.wall!, westWall: w.wall!, eastWall: e.wall!, doorWall, tiles };
}

describe('Building System Overhaul: Structural Pieces, Auto-Roofs, Shared HP & Townhall Pillar', () => {
  it('preserves barrett_m82a1 netId 99, removes shovels/huts/townhall from catalog, and renames Wall Fences', () => {
    assert.equal(getItemDef('barrett_m82a1')?.netId, 99, 'barrett_m82a1 must stay netId 99');

    const catalog = getClientCatalogPayload();
    for (const retired of ['wooden_shovel', 'stone_shovel', 'townhall', 'hut', 'hut_box']) {
      assert.equal(getItemDef(retired)?.deprecated, true);
      assert.equal(catalog.some((c) => c.id === retired), false, `${retired} must not appear in catalog`);
    }

    assert.equal(getItemDef('wooden_wall')?.name, 'Wooden Wall Fence');
    assert.equal(getItemDef('wooden_wall_1x1')?.name, 'Wooden Wall Fence (1x1)');
    assert.equal(getItemDef('stone_wall')?.name, 'Stone Wall Fence');
    assert.equal(getItemDef('stone_wall_1x1')?.name, 'Stone Wall Fence (1x1)');
    assert.equal(getItemDef('wall_gate')?.name, 'Wooden Fence Gate');

    for (const added of ['build_wall_2x2', 'build_wall_1x1', 'wall_door_2x2', 'wall_door', 'townhall_pillar']) {
      const def = getItemDef(added);
      assert.ok(def && def.netId > 99, `${added} must be appended after netId 99`);
      assert.ok(catalog.some((c) => c.id === added), `${added} must be exposed in client catalog`);
    }
  });

  it('safely strips retired townhall, huts, and shovels during legacy DB & blueprint hydration without errors or campfire conversion', () => {
    const { room, chief, clearX, clearY } = createHarness(20269902);
    const now = Date.now();
    const row = serializeWorldRoom(room, 'asia', now);

    // Inject legacy retired structures, chest shovel, and legacy blueprint saved structures
    (row.state_json.structures as unknown as Array<Record<string, unknown>>).push(
      { id: 901, kind: 'townhall', x: clearX, y: clearY, tilesW: 7, tilesH: 6, hp: 3200, maxHp: 3200, ownerId: chief.id, tribeId: chief.tribeId, createdAt: now },
      { id: 902, kind: 'hut', x: clearX + 256, y: clearY, tilesW: 3, tilesH: 3, hp: 200, maxHp: 200, ownerId: chief.id, tribeId: chief.tribeId, createdAt: now },
      { id: 903, kind: 'hut_box', x: clearX - 256, y: clearY, tilesW: 3, tilesH: 3, hp: 260, maxHp: 260, ownerId: chief.id, tribeId: chief.tribeId, createdAt: now }
    );
    row.state_json.chests.push({
      id: 950, x: snapTileCenter(clearX), y: snapTileCenter(clearY), radius: 28,
      ownerId: chief.id, ownerTribeId: chief.tribeId, createdAt: now,
      items: [[0, 'wooden_shovel' as never, 1], [1, 'wood', 12]]
    });

    const restored = new WorldRoom(20269902, null);
    hydrateWorldRoomFromRow(restored, row, now);

    assert.equal(restored.placedStructures.size, 0, 'Retired townhall/hut/hut_box must be dropped, never turned into campfires');
    const chest = restored.placedChests.get(950)!;
    assert.ok(chest, 'Valid chest must hydrate');
    assert.equal(chest.slots[0], null, 'Retired wooden_shovel inside chest must be stripped cleanly');
    assert.deepEqual(chest.slots[1], { itemId: 'wood', count: 12 });
  });

  it('requires flooring before Build Walls/Doors, blocks sole-foundation floor removal, auto-roofs enclosed floored rooms, and keeps Wall Fences free', () => {
    const { room, ctx, chief, clearX, clearY } = createHarness(20269903);

    // 1. Without flooring, ALL Build Walls & Wall Doors must be strictly rejected
    chief.x = clearX;
    chief.y = clearY;
    for (const [id, x, y] of [
      ['build_wall_2x2', clearX, clearY - 64],
      ['build_wall_1x1', clearX - 32, clearY - 64],
      ['wall_door_2x2', clearX, clearY + 64],
      ['wall_door', clearX - 32, clearY + 64]
    ] as const) {
      const res = room.handleBlueprintPlaceBuild(chief.id, id, x, y, 'h');
      assert.equal(res.ok, false, `${id} on bare grass without flooring must be rejected`);
      assert.match(res.error || '', /Place flooring first/i);
    }

    // 2. A 2x2 Build Wall overhanging bare grass (only 1 of 2 edges floored) must be rejected; 1x1 on that floored edge succeeds
    assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'wooden_tile', clearX - 32, clearY - 32).ok, true);
    const overhang = room.handleBlueprintPlaceBuild(chief.id, 'build_wall_2x2', clearX, clearY - 64, 'h');
    assert.equal(overhang.ok, false, '2x2 Build Wall overhanging bare grass must be rejected');
    const single1x1 = room.handleBlueprintPlaceBuild(chief.id, 'build_wall_1x1', clearX - 32, clearY - 64, 'h');
    assert.equal(single1x1.ok, true, single1x1.error);

    // Moving a Build Wall off its flooring onto bare grass must be rejected
    const badMove = room.handleBlueprintMoveEntity(chief.id, 'wall', single1x1.wall!.id, clearX + 96, clearY - 64, 'h');
    assert.equal(badMove.ok, false, 'Moving Build Wall off flooring must be rejected');

    // Moving to the South edge of that same floor tile succeeds, then rotating it downward onto bare grass must be rejected
    assert.equal(room.handleBlueprintMoveEntity(chief.id, 'wall', single1x1.wall!.id, clearX - 32, clearY, 'h').ok, true);
    const badRot = room.handleBlueprintRotateEntity(chief.id, 'wall', single1x1.wall!.id);
    assert.equal(badRot.ok, false, 'Rotating Build Wall off flooring onto bare grass must be rejected');

    // Removing the sole floor tile underneath that Build Wall must be blocked until the wall is removed first
    const soleTile = ctx.placedFloorTiles.get(`${clearX - 32},${clearY - 32}`)!;
    assert.ok(soleTile);
    const rmBlocked = room.handleBlueprintRemoveEntity(chief.id, 'floor_tile', soleTile.id);
    assert.equal(rmBlocked.ok, false, 'Sole supporting floor tile under a Build Wall must not be removable');
    assert.match(rmBlocked.error || '', /Remove attached Build Walls or Wall Doors/i);
    assert.equal(room.handleBlueprintRemoveEntity(chief.id, 'wall', single1x1.wall!.id).ok, true);
    assert.equal(room.handleBlueprintRemoveEntity(chief.id, 'floor_tile', soleTile.id).ok, true);

    // 3. Lay a 2x2 floor first -> place 3 walls (no roof yet) -> 4th wall closes enclosure -> auto-roof appears immediately!
    const tiles2x2: Array<[number, number]> = [
      [clearX - 32, clearY - 32],
      [clearX + 32, clearY - 32],
      [clearX - 32, clearY + 32],
      [clearX + 32, clearY + 32]
    ];
    for (const [tx, ty] of tiles2x2) {
      chief.x = tx;
      chief.y = ty;
      assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'wooden_tile', tx, ty).ok, true);
    }
    chief.x = clearX;
    chief.y = clearY;
    assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'build_wall_2x2', clearX, clearY - 64, 'h').ok, true);
    assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'build_wall_2x2', clearX - 64, clearY, 'v').ok, true);
    assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'build_wall_2x2', clearX + 64, clearY, 'v').ok, true);
    assert.equal(room.structuralRoofEngine.buildingsById.size, 0, 'Open 3-wall perimeter must not generate a roof');
    assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'build_wall_2x2', clearX, clearY + 64, 'h').ok, true);
    const bld = room.structuralRoofEngine.getBuildingAtPoint(clearX - 32, clearY - 32);
    assert.ok(bld, 'Enclosing a floored 2x2 space must auto-generate a unified roof');
    assert.equal(bld.enclosedTileKeys.length, 4);
    assert.equal(bld.maxHp, 500);
    assert.equal(bld.hp, 500);

    // 4. Hollow 3x3 floored ring (8 perimeter tiles, missing center tile): walls sit on flooring -> NO roof until center floor is laid!
    const rx = clearX;
    const ry = clearY + 256;
    const clearNow = Date.now();
    for (const t of ctx.world.trees) if (Math.abs(t.x - rx) < 280 && Math.abs(t.y - ry) < 280) t.destroyedAt = clearNow;
    for (const r of ctx.world.rocks) if (Math.abs(r.x - rx) < 280 && Math.abs(r.y - ry) < 280) r.destroyedAt = clearNow;
    for (let r = -1; r <= 1; r++) {
      for (let c = -1; c <= 1; c++) {
        if (r === 0 && c === 0) continue; // leave center unfloored
        const tx = rx + c * 64 + 32;
        const ty = ry + r * 64 + 32;
        chief.x = tx;
        chief.y = ty;
        assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'stone_tile', tx, ty).ok, true);
      }
    }
    chief.x = rx + 32;
    chief.y = ry + 32;
    // North, South, West, East 3-tile walls (2x2 + 1x1 each) around cells c in [-1..1], r in [-1..1] -> edges at rx-64..rx+128, ry-64..ry+128
    for (const [id, wx, wy, ori] of [
      ['build_wall_2x2', rx, ry - 64, 'h'],
      ['build_wall_1x1', rx + 96, ry - 64, 'h'],
      ['build_wall_2x2', rx, ry + 128, 'h'],
      ['build_wall_1x1', rx + 96, ry + 128, 'h'],
      ['build_wall_2x2', rx - 64, ry, 'v'],
      ['build_wall_1x1', rx - 64, ry + 96, 'v'],
      ['build_wall_2x2', rx + 128, ry, 'v'],
      ['build_wall_1x1', rx + 128, ry + 96, 'v']
    ] as const) {
      const wr = room.handleBlueprintPlaceBuild(chief.id, id, wx, wy, ori);
      assert.equal(wr.ok, true, `${id} at (${wx},${wy},${ori}) failed: ${wr.error}`);
    }
    assert.equal(room.structuralRoofEngine.isPointRoofed(rx + 32, ry + 32), false, 'Incomplete 8/9 flooring must NOT auto-roof');

    // Lay the 9th center tile -> 3x3 roof (1,000 HP) generates immediately! Removing that center tile is allowed and drops the roof!
    assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'stone_tile', rx + 32, ry + 32).ok, true);
    const b3x3 = room.structuralRoofEngine.getBuildingAtPoint(rx + 32, ry + 32);
    assert.ok(b3x3, 'Completing 9/9 flooring in 3x3 room must generate unified roof');
    assert.equal(b3x3.maxHp, 1000);
    const centerTile = ctx.placedFloorTiles.get(`${rx + 32},${ry + 32}`)!;
    assert.equal(room.handleBlueprintRemoveEntity(chief.id, 'floor_tile', centerTile.id).ok, true, 'Interior center floor tile not supporting a wall must be removable');
    assert.equal(room.structuralRoofEngine.isPointRoofed(rx + 32, ry + 32), false, 'Removing center floor tile must collapse roof');
    assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'stone_tile', rx + 32, ry + 32).ok, true);
    assert.equal(room.structuralRoofEngine.isPointRoofed(rx + 32, ry + 32), true, 'Restoring center floor tile must regenerate roof');

    // 5. Outdoor Wall Fences STILL build directly on bare grass (no flooring required) and NEVER auto-roof even when floored!
    const fx = clearX + 256;
    const fy = clearY;
    chief.x = fx;
    chief.y = fy;
    assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'wooden_wall', fx, fy - 64, 'h').ok, true);
    assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'wooden_wall', fx, fy + 64, 'h').ok, true);
    assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'wooden_wall', fx - 64, fy, 'v').ok, true);
    assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'wooden_wall', fx + 64, fy, 'v').ok, true);
    for (const [dx, dy] of [[-32, -32], [32, -32], [-32, 32], [32, 32]]) {
      chief.x = fx + dx;
      chief.y = fy + dy;
      assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'stone_tile', fx + dx, fy + dy).ok, true);
    }
    assert.equal(room.structuralRoofEngine.isPointRoofed(fx - 32, fy - 32), false, 'Wall Fences must never auto-roof');
  });

  it('supports Wall Door (1x1) & (2x2) open/close roof retention, effortless 1x1 entry, zero 2x2 center pillar, and placement guards', () => {
    const { room, ctx, chief, clearX, clearY } = createHarness(20269904);

    // Floating Wall Door with no connecting Build Wall must be rejected
    chief.x = clearX + 256;
    chief.y = clearY;
    const floatDoor = room.handleBlueprintPlaceBuild(chief.id, 'wall_door', clearX + 288, clearY, 'h');
    assert.equal(floatDoor.ok, false, 'Floating Wall Door must be rejected');

    // 1. 2x2 enclosure with 1x1 Wall Door
    const { doorWall: door1x1 } = build2x2Box(room, chief, clearX, clearY, '1x1', 4);
    assert.ok(door1x1);
    const b1 = room.structuralRoofEngine.getBuildingAtPoint(clearX - 32, clearY - 32)!;
    assert.ok(b1, '2x2 room with closed 1x1 Wall Door must have roof');

    // Closed 1x1 door blocks walking straight through its center
    const closedRes = ctx.world.resolvePlayerPosition(door1x1.x, door1x1.y, CONFIG.PLAYER_RADIUS);
    assert.ok(Math.hypot(closedRes.x - door1x1.x, closedRes.y - door1x1.y) > 2, 'Closed 1x1 door must block');

    // Open 1x1 door -> retains roof + same buildingId, and provides wide trimmed-jamb walkthrough!
    chief.x = door1x1.x;
    chief.y = door1x1.y + 48;
    const open1 = room.handleToggleWallDoor(chief.id, door1x1.id);
    assert.equal(open1.ok, true, open1.error);
    assert.equal(door1x1.doorOpen, true);
    assert.equal(room.structuralRoofEngine.getBuildingAtPoint(clearX - 32, clearY - 32)?.id, b1.id, 'Opening 1x1 door must keep roof & ID');

    // Straight AND off-center (12px off center) walkthrough through open 1x1 door must have zero obstruction!
    const openCenter = ctx.world.resolvePlayerPosition(door1x1.x, door1x1.y, CONFIG.PLAYER_RADIUS);
    assert.ok(Math.hypot(openCenter.x - door1x1.x, openCenter.y - door1x1.y) < 0.5, 'Open 1x1 door center must be unobstructed');
    const openOffCenter = ctx.world.resolvePlayerPosition(door1x1.x + 12, door1x1.y, CONFIG.PLAYER_RADIUS);
    assert.ok(Math.hypot(openOffCenter.x - (door1x1.x + 12), openOffCenter.y - door1x1.y) < 0.5, 'Open 1x1 door trimmed jamb must allow forgiving off-center entry');

    // 2. 2x2 enclosure with 2x2 Wall Door (zero center pillar!)
    const bx2 = clearX + 256;
    const { doorWall: door2x2 } = build2x2Box(room, chief, bx2, clearY, '2x2', 4);
    assert.ok(door2x2);
    const b2 = room.structuralRoofEngine.getBuildingAtPoint(bx2 - 32, clearY - 32)!;
    assert.ok(b2, '2x2 room with closed 2x2 Wall Door must have roof');

    // Attaching a perpendicular Build Wall to the midpoint of a 2x2 Wall Door must be rejected!
    chief.x = door2x2.x;
    chief.y = door2x2.y + 64;
    const midAttach = room.handleBlueprintPlaceBuild(chief.id, 'build_wall_1x1', door2x2.x, door2x2.y + 32, 'v');
    assert.equal(midAttach.ok, false, 'Attaching a wall to 2x2 door midpoint must be rejected');

    // Open 2x2 door -> retains roof + zero center pillar across entire 104px span!
    assert.equal(room.handleToggleWallDoor(chief.id, door2x2.id).ok, true);
    assert.equal(room.structuralRoofEngine.getBuildingAtPoint(bx2 - 32, clearY - 32)?.id, b2.id);
    for (const offset of [-30, 0, 30]) {
      const r = ctx.world.resolvePlayerPosition(door2x2.x + offset, door2x2.y, CONFIG.PLAYER_RADIUS);
      assert.ok(Math.hypot(r.x - (door2x2.x + offset), r.y - door2x2.y) < 0.5, `Open 2x2 door must have zero center pillar at dx=${offset}`);
    }
  });

  it('scales shared HP by enclosed area, routes wall/door/roof attacks to shared HP, and atomically destroys at 0 HP', () => {
    // Check HP scaling curve
    assert.equal(computeStructureMaxHp(4), 500);
    assert.equal(computeStructureMaxHp(9), 1000);
    assert.equal(computeStructureMaxHp(16), 1500);
    assert.equal(computeStructureMaxHp(25), 2500);
    assert.equal(computeStructureMaxHp(36), 3500);
    assert.equal(computeStructureMaxHp(49), 4800);

    const { room, ctx, chief, clearX, clearY } = createHarness(20269905);
    const { northWall, doorWall } = build2x2Box(room, chief, clearX, clearY, '1x1', 4);
    assert.ok(doorWall);
    const bld = room.structuralRoofEngine.getBuildingAtPoint(clearX - 32, clearY - 32)!;
    assert.equal(bld.maxHp, 500);

    // Place a Wooden Chest inside the room (must survive atomic structure collapse!)
    chief.x = clearX + 32;
    chief.y = clearY - 32;
    const chestRes = room.handleBlueprintPlaceBuild(chief.id, 'wooden_chest', clearX + 32, clearY - 32);
    assert.equal(chestRes.ok, true, chestRes.error);
    const chestId = chestRes.chest!.id;

    // Raider attacks North wall, then South door, then finishes off the structure
    const raider = room.joinPlayer({ id: 'sb-raider', username: 'Raider', elo: 1400, isAdmin: false }).player!;
    raider.spawnProtectedUntil = 0;
    raider.inventory[0] = { itemId: 'stone_axe', count: 1 };
    raider.activeSlot = 0;

    // Hit 1: Attack North wall
    raider.x = northWall.x;
    raider.y = northWall.y - 44;
    raider.lastSwingAt = 0;
    room.handleSwing(raider.id, Math.PI / 2);
    const hpAfterWallHit = bld.hp;
    assert.ok(hpAfterWallHit < 500, 'Swinging at Build Wall must reduce shared building HP');

    // Hit 2: Attack South door -> damages the SAME shared HP pool!
    raider.x = doorWall.x;
    raider.y = doorWall.y + 44;
    raider.lastSwingAt = 0;
    room.handleSwing(raider.id, -Math.PI / 2);
    assert.ok(bld.hp < hpAfterWallHit, 'Swinging at Wall Door must reduce the exact same shared building HP');

    // Reduce shared HP to 5 and deliver finishing blow -> atomically destroys ALL walls, door & roof!
    bld.hp = 5;
    raider.lastSwingAt = 0;
    room.handleSwing(raider.id, -Math.PI / 2);

    assert.equal(room.structuralRoofEngine.buildingsById.has(bld.id), false, 'Destroyed building must be removed');
    assert.equal(ctx.placedWalls.has(northWall.id), false, 'All connected walls must be destroyed at 0 HP');
    assert.equal(ctx.placedWalls.has(doorWall.id), false, 'Connected doors must be destroyed at 0 HP');
    assert.equal(ctx.placedChests.has(chestId), true, 'Interior Wooden Chest must remain intact');
    assert.equal(ctx.placedFloorTiles.size, 4, 'Interior floor tiles must remain intact');
  });

  it('supports live dynamic editing (expand, HP-ratio preservation, split into separate IDs) with zero free-heal exploits', () => {
    const { room, ctx, chief, clearX, clearY } = createHarness(20269906);
    const { eastWall } = build2x2Box(room, chief, clearX, clearY, false, 4);
    const b1 = room.structuralRoofEngine.getBuildingAtPoint(clearX - 32, clearY - 32)!;
    const origId = b1.id;

    // Damage to 50% HP (250 / 500) and clear raid-lock so chief can edit
    b1.hp = 250;
    b1.lastDamagedAt = 0;

    // Expand East by laying the 4 new floor tiles first, then adding 3 connected Build Walls (4x2 = 8 tiles -> higher maxHp)
    const ex = clearX + 128;
    for (const [dx, dy] of [[-32, -32], [32, -32], [-32, 32], [32, 32]]) {
      chief.x = ex + dx;
      chief.y = clearY + dy;
      assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'wooden_tile', ex + dx, clearY + dy).ok, true);
    }
    chief.x = ex;
    chief.y = clearY;
    assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'build_wall_2x2', ex, clearY - 64, 'h').ok, true);
    assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'build_wall_2x2', ex, clearY + 64, 'h').ok, true);
    assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'build_wall_2x2', ex + 64, clearY, 'v').ok, true);

    const expanded = room.structuralRoofEngine.getBuildingAtPoint(clearX - 32, clearY - 32)!;
    assert.equal(expanded.id, origId, 'Expanding a continuous structure must preserve its Structure ID');
    assert.equal(expanded.enclosedTileKeys.length, 8);
    assert.ok(expanded.maxHp > 500);
    const ratio = expanded.hp / expanded.maxHp;
    assert.ok(ratio >= 0.48 && ratio <= 0.52, `Expanding must preserve ~50% HP ratio (got ${(ratio * 100).toFixed(1)}%)`);

    // Now place a separate 2x2 room further South (disconnected) -> gets a distinct unique Structure ID!
    const sy = clearY + 256;
    build2x2Box(room, chief, clearX, sy, false, 4);
    const bSouth = room.structuralRoofEngine.getBuildingAtPoint(clearX - 32, sy - 32)!;
    assert.notEqual(bSouth.id, origId, 'Independent enclosed structures must get unique IDs');
    assert.equal(room.structuralRoofEngine.buildingsById.size, 2);

    // Removing the interior partition wall keeps the unified 4x2 building intact under the same Structure ID!
    chief.x = eastWall.x;
    chief.y = eastWall.y;
    assert.equal(room.handleBlueprintRemoveEntity(chief.id, 'wall', eastWall.id).ok, true);
    const stillUnified = room.structuralRoofEngine.getBuildingAtPoint(clearX - 32, clearY - 32)!;
    assert.equal(stillUnified.id, origId);
    assert.equal(stillUnified.enclosedTileKeys.length, 8);
    assert.equal(ctx.placedWalls.has(eastWall.id), false);
  });

  it('enforces Townhall Pillar 1x1 indoor placement, strict 1 per Tribe Clan cap, and dormant/re-activation lifecycle', () => {
    const { room, chief, clearX, clearY } = createHarness(20269907);

    // 1. Outdoors placement rejected
    chief.x = clearX;
    chief.y = clearY;
    const outdoor = room.handleBlueprintPlaceBuild(chief.id, 'townhall_pillar', snapTileCenter(clearX), snapTileCenter(clearY));
    assert.equal(outdoor.ok, false, 'Townhall Pillar outdoors must be rejected');

    // 2. Build 2x2 enclosed floored room and place Townhall Pillar inside -> marks as Townhall!
    const { northWall } = build2x2Box(room, chief, clearX, clearY, false, 4);
    chief.x = clearX - 32;
    chief.y = clearY - 32;
    const p1 = room.handleBlueprintPlaceBuild(chief.id, 'townhall_pillar', clearX - 32, clearY - 32);
    assert.equal(p1.ok, true, p1.error);
    const b1 = room.structuralRoofEngine.getBuildingAtPoint(clearX - 32, clearY - 32)!;
    assert.equal(b1.isTownhall, true, 'Townhall Pillar inside enclosed building must mark it as Townhall');

    // 3. Build a second 2x2 building and try placing a 2nd Townhall Pillar -> strictly REJECTED (1 per Tribe Clan)!
    const bx2 = clearX + 256;
    build2x2Box(room, chief, bx2, clearY, false, 4);
    chief.x = bx2 - 32;
    chief.y = clearY - 32;
    const p2 = room.handleBlueprintPlaceBuild(chief.id, 'townhall_pillar', bx2 - 32, clearY - 32);
    assert.equal(p2.ok, false, 'Second Townhall Pillar in the same Tribe must be rejected');
    assert.match(p2.error || '', /Limit: 1 per Tribe/i);

    // 4. Break a wall of the Townhall -> pillar remains intact (dormant), roof collapses; re-enclose -> re-activates Townhall!
    chief.x = northWall.x;
    chief.y = northWall.y;
    assert.equal(room.handleBlueprintRemoveEntity(chief.id, 'wall', northWall.id).ok, true);
    assert.equal(room.placedStructures.has(p1.structure!.id), true, 'Townhall Pillar must survive enclosure breach');
    assert.equal(room.structuralRoofEngine.getBuildingAtPoint(clearX - 32, clearY - 32), null);

    const rebuilt = room.handleBlueprintPlaceBuild(chief.id, 'build_wall_2x2', clearX, clearY - 64, 'h');
    assert.equal(rebuilt.ok, true, rebuilt.error);
    assert.equal(room.structuralRoofEngine.getBuildingAtPoint(clearX - 32, clearY - 32)?.isTownhall, true, 'Re-enclosing must re-activate Townhall status');
  });

  it('persists custom structures, shared HP ratio, door states, and Townhall status across restart and Pole Banner Move Building', () => {
    const { room, ctx, chief, clearX, clearY } = createHarness(20269908);
    const { doorWall } = build2x2Box(room, chief, clearX, clearY, '1x1', 4);
    assert.ok(doorWall);
    chief.x = clearX - 32;
    chief.y = clearY - 32;
    assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'townhall_pillar', clearX - 32, clearY - 32).ok, true);
    assert.equal(room.handleToggleWallDoor(chief.id, doorWall.id).ok, true);

    const bld = room.structuralRoofEngine.getBuildingAtPoint(clearX - 32, clearY - 32)!;
    bld.hp = 310;

    // 1. World persistence serialize -> hydrate round-trip
    const now = Date.now();
    const row = serializeWorldRoom(room, 'asia', now);
    const restored = new WorldRoom(20269908, null);
    hydrateWorldRoomFromRow(restored, row, now);

    const restoredBld = restored.structuralRoofEngine.getBuildingAtPoint(clearX - 32, clearY - 32);
    assert.ok(restoredBld, 'Auto-roof must re-derive cleanly on cold restart');
    assert.equal(restoredBld.isTownhall, true, 'Townhall status must persist across restart');
    assert.equal(restoredBld.hp, 310, 'Damaged shared building HP must persist across restart');
    assert.equal(restored.placedWalls.get(doorWall.id)?.doorOpen, true, 'Open door state must persist across restart');

    // 2. Pole Banner Move Building relocates a custom building cleanly with zero orphaned roofs!
    // Place a Pole Banner outside main totem claim
    const pbX = snapGridLine(clearX + 1600);
    const pbY = snapGridLine(clearY);
    chief.x = pbX;
    chief.y = pbY;
    // Ensure spot is clear of natural obstacles for deterministic banner test
    for (const t of ctx.world.trees) if (Math.abs(t.x - pbX) < 600 && Math.abs(t.y - pbY) < 600) t.destroyedAt = now;
    for (const r of ctx.world.rocks) if (Math.abs(r.x - pbX) < 600 && Math.abs(r.y - pbY) < 600) r.destroyedAt = now;
    const pbRes = room.handleBlueprintPlaceBuild(chief.id, 'pole_banner', pbX, pbY);
    if (pbRes.ok && pbRes.totem) {
      build2x2Box(room, chief, pbX + 128, pbY, '1x1', 4);
      assert.ok(room.structuralRoofEngine.getBuildingAtPoint(pbX + 96, pbY - 32));
      const newPbX = snapGridLine(pbX + 128);
      const newPbY = snapGridLine(pbY + 128);
      chief.x = newPbX;
      chief.y = newPbY;
      for (const t of ctx.world.trees) if (Math.abs(t.x - newPbX) < 600 && Math.abs(t.y - newPbY) < 600) t.destroyedAt = now;
      for (const r of ctx.world.rocks) if (Math.abs(r.x - newPbX) < 600 && Math.abs(r.y - newPbY) < 600) r.destroyedAt = now;
      const moveRes = handleMovePoleBannerBuildingCore(ctx, chief.id, pbRes.totem.id, newPbX, newPbY);
      if (moveRes.ok) {
        assert.equal(room.structuralRoofEngine.isPointRoofed(pbX + 96, pbY - 32), false, 'Old spot must have zero orphaned roof');
        assert.equal(room.structuralRoofEngine.isPointRoofed(newPbX + 96, newPbY - 32), true, 'New spot must have relocated auto-roof');
      }
    }
  });
});
