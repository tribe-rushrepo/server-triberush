import { generateCaveFormations, findCaveFormation } from '../src/world/underground/caveDetailMining.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CONFIG } from '../src/config/index.js';
import { getItemDef } from '../src/data/items/index.js';
import type { PlayerProfileData } from '../src/models/types.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import { buildSavedPlayerWorldState } from '../src/world/handlers/player/SnapshotHandler.js';
import {
  CAVE_CHUNK_SIZE,
  generateCaveChunkRocks,
  getCaveMovementSpeedMultiplier,
  getCaveUndergroundExits,
  getSurfaceCaveEntrances,
  isPointInCaveWater,
  sampleCaveFieldAt
} from '../src/world/underground/caveGeography.js';
import {
  generateMineshaftInstance,
  getSurfaceMineshaftPortals
} from '../src/world/underground/mineshaftGenerator.js';
import { UndergroundService } from '../src/world/underground/UndergroundService.js';
import { springTrail, shelfAngle } from '../src/world/underground/caveSpring.js';

describe('Mossy spring terrain and mining', () => {
  const seed = 20261122;
  const size = 520000;
  const rockAt = (x: number, y: number) =>
    generateCaveChunkRocks(seed, Math.floor(x / CAVE_CHUNK_SIZE), Math.floor(y / CAVE_CHUNK_SIZE), size)
      .find(r => r.x === x && r.y === y);

  it('mines loose spring stones once per formation and respawns without changing collision or ore IDs', () => {
    const e = getSurfaceCaveEntrances(seed, size)[0];
    const sx = Math.floor(e.waterCaveX/CAVE_CHUNK_SIZE), sy = Math.floor(e.waterCaveY/CAVE_CHUNK_SIZE);
    const ids = new Set<number>(), kinds = new Set<string>();
    const service = new UndergroundService(seed, size);
    const drops: string[] = [];
    const ctx = { getDayCycleSnapshot: () => ({ dayNumber: 1 }), playersById: new Map(),
      spawnGroundDrop: (item: string) => drops.push(item) } as never;
    let mined = false;
    for (let cx = sx-1; cx <= sx+1; cx++) for (let cy = sy-1; cy <= sy+1; cy++) {
      const ores = generateCaveChunkRocks(seed, cx, cy, size);
      const nodes = generateCaveFormations(seed, size, cx, cy, ores);
      for (const n of nodes) {
        assert.ok(!ids.has(n.id));
        ids.add(n.id);
        kinds.add(n.formation);
        assert.equal(n.dropItemId, 'stone');
        if (mined || n.formation !== 'slab') continue;
        const player = { x: n.x-12, y: n.y, angle: 0, worldLayer: 'cave', score: 0 } as never;
        if (!sampleCaveFieldAt(n.x-12,n.y,seed,size).walkable) continue;
        const nearby = service.queryNearbyUndergroundRocks(player, 1, 1);
        if (nearby.some(r => Math.hypot(r.x-n.x,r.y-n.y) < 160)) continue;
        assert.ok(!nearby.some(r => r.id === n.id));
        const swing = (amt: number) => service.handleUndergroundRockSwing(ctx, player, 32, amt, 1000);
        assert.equal(swing(0).hitRock, false);
        if (!swing(1).hitRock) continue;
        const first = service.getAlteredCaveRocksNear(n.x,n.y)[0];
        assert.equal(first.hp, first.maxHp-1);
        assert.equal(swing(100).hitRock, true);
        const dead = service.getAlteredCaveRocksNear(n.x,n.y)[0];
        assert.ok(dead.destroyed && dead.id === first.id);
        assert.ok(drops.length > 0 && drops.every(d => d === 'stone'));
        assert.equal(findCaveFormation(seed,size,player,32,[n],new Map([[n.id,{...n,destroyedAt:1000}]])), undefined);
        service.stepRockRespawns(ctx, 96000);
        assert.deepEqual(service.getAlteredCaveRocksNear(n.x,n.y), []);
        assert.equal(swing(1).hitRock, true);
        mined = true;
      }
    }
    assert.ok(mined);
    assert.deepEqual([...kinds].sort(), ['basalt','gravel','islet','ledge','roots','shore','slab']);
  });

  it('keeps the mining keys of distant normal and island rocks independent across reloads', () => {
    const stone = rockAt(265895, 206013)!;
    const iron = rockAt(18696, 17807)!;
    assert.equal(stone.dropItemId, 'stone');
    assert.equal(iron.dropItemId, 'iron_ore');
    assert.notEqual(stone.id, iron.id);
    assert.equal(rockAt(iron.x, iron.y)?.id, iron.id);
    assert.equal(rockAt(stone.x, stone.y)?.id, stone.id);
  });

  it('keeps a dry rim, shallow crossing and dry ore apron where two basins join', () => {
    const e = getSurfaceCaveEntrances(seed, size)[0];
    const path = springTrail(e);
    for (let i = 1; i < path.length; i++) {
      const [x, y] = path[i - 1];
      const [u, v] = path[i];
      for (let j = 0; j <= 16; j++) {
        const sample = sampleCaveFieldAt(x + (u - x) * j / 16, y + (v - y) * j / 16, seed, size);
        assert.ok(sample.walkable && sample.waterDepth === 0);
      }
    }
    const angle = shelfAngle(e.id, e.linkedExitAngle);
    for (let d = -400; d <= 400; d += 10) {
      const speed = getCaveMovementSpeedMultiplier(
        e.waterCaveX - 18 + Math.cos(angle) * d, e.waterCaveY + 12 + Math.sin(angle) * d, seed, size
      );
      assert.equal(speed, Math.abs(d) <= 190 ? 1 : 0.65);
    }
    assert.equal(getCaveMovementSpeedMultiplier(259937, 260098, seed, size), 1);
    assert.equal(getCaveMovementSpeedMultiplier(259940, 259850, seed, size), 0.5);
  });
});

const makeAcct = (id: string, username: string): PlayerProfileData => ({
  id,
  username,
  elo: 1500,
  earnedTitle: null,
  isAdmin: false,
  isBanned: false,
  banReason: null
});

function countPlayersInBinaryFrame(buf: Buffer): number[] {
  const count = buf.readUInt8(1);
  const ids: number[] = [];
  for (let i = 0; i < count; i++) {
    ids.push(buf.readUInt16LE(8 + i * 18));
  }
  return ids;
}

describe('Iron Ore Rocks, Ruined Mineshafts & Massive 520k World Cave System', () => {
  it('registers iron_ore at the tail of the catalog without shifting barrett_m82a1 netId 99', () => {
    const iron = getItemDef('iron_ore');
    assert.ok(iron, 'iron_ore item must exist');
    assert.equal(iron.name, 'Raw Iron Ore');
    assert.equal(iron.category, 'Resources');
    assert.equal(iron.maxStack, 32);
    assert.equal(getItemDef('barrett_m82a1')?.netId, 99, 'barrett_m82a1 netId must remain 99');
  });

  it('spawns 4 distinct non-repeating cave entrance looks with 1:1 bidirectional linked exits across Massive Water Caves', () => {
    const room = new WorldRoom(20264101);
    const entrances = getSurfaceCaveEntrances(room.world.seed, room.world.size);
    const exits = getCaveUndergroundExits(room.world.seed, room.world.size);

    assert.ok(entrances.length >= 16, `Expected >= 16 surface cave entrances across continents, got ${entrances.length}`);
    const looksSeen = new Set(entrances.map((e) => e.look));
    assert.equal(looksSeen.size, 4, 'All 4 distinct surface cave entrance looks (0,1,2,3) must be used');

    const entranceById = new Map(entrances.map((e) => [e.id, e]));
    assert.equal(exits.length, entrances.length * 2, 'Each entrance must have both a direct return exit and a linked alternate exit');

    let sawLinkedToDifferentEntrance = false;
    for (const ex of exits) {
      const targetEntrance = entranceById.get(ex.targetEntranceId);
      assert.ok(targetEntrance, `Underground exit must map 1:1 to real Surface Cave Entrance #${ex.targetEntranceId}`);
      assert.equal(ex.targetRegionName, targetEntrance.regionName);
      if (ex.kind === 'linked' && ex.targetEntranceId !== ex.sourceEntranceId) {
        sawLinkedToDifferentEntrance = true;
      }
      // Underground exit mouth must be carved open (walkable)
      assert.equal(sampleCaveFieldAt(ex.mouthX, ex.mouthY, room.world.seed, room.world.size).walkable, true);
    }
    assert.equal(sawLinkedToDifferentEntrance, true, 'Linked cave exits must route to a DIFFERENT Surface Cave Entrance');

    // End-to-end: Enter Cave Entrance A, traverse to its linked exit across the Water Cave, emerge at Cave Entrance B!
    const player = room.joinPlayer(makeAcct('cave-explorer', 'CaveExplorer')).player!;
    const entryA = entrances[0];
    player.x = entryA.x;
    player.y = entryA.y + 40;

    const enterRes = room.handleUndergroundPortal(player.id, 'enter_cave', entryA.id);
    assert.equal(enterRes.ok, true, enterRes.error);
    assert.equal(player.worldLayer, 'cave');
    assert.equal(player.worldLayerInstanceId, 0);

    // Move to linked exit belonging to entryA -> emerge at targetEntrance != entryA
    const linkedExit = exits.find((e) => e.sourceEntranceId === entryA.id && e.kind === 'linked')!;
    assert.ok(linkedExit);
    assert.notEqual(linkedExit.targetEntranceId, entryA.id);
    player.x = linkedExit.mouthX;
    player.y = linkedExit.mouthY;
    player.undergroundPortalCooldownUntil = 0;

    const exitRes = room.handleUndergroundPortal(player.id, 'exit_cave');
    assert.equal(exitRes.ok, true, exitRes.error);
    assert.equal(player.worldLayer, 'surface');
    const emergedTarget = entranceById.get(linkedExit.targetEntranceId)!;
    assert.ok(
      Math.hypot(player.x - emergedTarget.x, player.y - (emergedTarget.y + 135)) < 240,
      `Expected player to emerge at linked Surface Cave Entrance '${emergedTarget.regionName}'`
    );
  });

  it('slows movement in Massive Water Caves, supports manual wooden_bucket refilling, caps chunk LRU memory, and keeps Stone+Coal dominant with rich Iron Ore', () => {
    const room = new WorldRoom(20264102);
    const entrances = getSurfaceCaveEntrances(room.world.seed, room.world.size);
    const e0 = entrances[0];

    // Water Cave central rocky islet is dry while surrounding Massive Water Cave basin slows movement (0.50-0.65x)
    const waterTestX = e0.waterCaveX + Math.round(e0.waterCaveRadius * 0.5);
    const waterTestY = e0.waterCaveY;
    assert.equal(isPointInCaveWater(waterTestX, waterTestY, room.world.seed, room.world.size), true);
    const waterSpeed = getCaveMovementSpeedMultiplier(waterTestX, waterTestY, room.world.seed, room.world.size);
    assert.ok(waterSpeed <= 0.66 && waterSpeed >= 0.49, `Expected cave water speed 0.50-0.65x, got ${waterSpeed}`);

    // Manual bucket refill inside Massive Water Cave
    const player = room.joinPlayer(makeAcct('cave-water', 'CaveWater')).player!;
    player.x = e0.x;
    player.y = e0.y + 30;
    assert.equal(room.handleUndergroundPortal(player.id, 'enter_cave', e0.id).ok, true);
    player.x = waterTestX;
    player.y = waterTestY;
    player.inventory[0] = { itemId: 'wooden_bucket', count: 1 };
    player.activeSlot = 0;
    const bucketRes = room.handleUseOrPlaceItem(player.id, waterTestX, waterTestY);
    assert.equal(bucketRes.ok, true, 'Empty wooden_bucket should scoop cave water inside Massive Water Cave');
    assert.equal(player.inventory[0]?.itemId, 'water_bucket');

    // Structures must NOT be buildable underground
    player.inventory[1] = { itemId: 'wooden_chest', count: 1 };
    player.activeSlot = 1;
    const buildRes = room.handleUseOrPlaceItem(player.id, player.x + 64, player.y);
    assert.equal(buildRes.ok, false, 'Surface structures must be blocked underground');

    // Ore distribution & Iron Ore HP/drop scaling across sampled cave chunks
    const expectedIronHp: Record<string, number> = { S: 95, M: 240, L: 540, XL: 980 };
    let stoneCount = 0;
    let coalCount = 0;
    let ironCount = 0;
    const ironTiersSeen = new Set<string>();
    const baseCx = Math.floor(e0.spawnX / CAVE_CHUNK_SIZE);
    const baseCy = Math.floor(e0.spawnY / CAVE_CHUNK_SIZE);
    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        const rocks = generateCaveChunkRocks(room.world.seed, baseCx + dx, baseCy + dy, room.world.size);
        for (const r of rocks) {
          if (r.hasIron) {
            ironCount++;
            ironTiersSeen.add(r.sizeTier);
            assert.equal(r.maxHp, expectedIronHp[r.sizeTier], `Iron Ore ${r.sizeTier} maxHp mismatch`);
            assert.equal(r.dropItemId, 'iron_ore');
            assert.ok((r.bonusStoneDrops || 0) >= 1);
          } else if (r.hasCoal) {
            coalCount++;
          } else {
            stoneCount++;
          }
        }
      }
    }
    const total = stoneCount + coalCount + ironCount;
    assert.ok(total >= 100, `Expected abundant cave rocks across 7x7 chunks, got ${total}`);
    assert.ok(
      stoneCount + coalCount > ironCount * 2.5,
      `Stone+Coal (${stoneCount + coalCount}) must strongly dominate over Iron (${ironCount})`
    );
    const ironRatio = ironCount / total;
    assert.ok(
      ironRatio >= 0.12 && ironRatio <= 0.28,
      `Iron Ore share should stay around ~20%, got ${(ironRatio * 100).toFixed(1)}%`
    );
    assert.equal(ironTiersSeen.size, 4, 'All 4 Iron Ore sizes (S, M, L, XL) must spawn');

    // LRU Chunk Cache bound (query 90 distant chunks -> cache stays strictly <= 64!)
    for (let i = 0; i < 90; i++) {
      room.undergroundService.queryNearbyUndergroundRocks(
        { worldLayer: 'cave', worldLayerInstanceId: 0, x: 40000 + i * CAVE_CHUNK_SIZE * 2, y: 260000 },
        1000 + i * 10
      );
    }
    assert.ok(
      room.undergroundService.getCachedCaveChunkCount() <= 64,
      `Cave chunk cache must stay bounded <= 64, got ${room.undergroundService.getCachedCaveChunkCount()}`
    );
  });

  it('requires a pickaxe to mine underground Iron Ore rocks and drops iron_ore + bonus stone strictly on that layer', () => {
    const room = new WorldRoom(20264103);
    const e0 = getSurfaceCaveEntrances(room.world.seed, room.world.size)[0];
    const miner = room.joinPlayer(makeAcct('iron-miner', 'IronMiner')).player!;
    miner.x = e0.x;
    miner.y = e0.y + 30;
    assert.equal(room.handleUndergroundPortal(miner.id, 'enter_cave', e0.id).ok, true);

    // Find a nearby Iron Ore rock in cave chunks
    const baseCx = Math.floor(e0.spawnX / CAVE_CHUNK_SIZE);
    const baseCy = Math.floor(e0.spawnY / CAVE_CHUNK_SIZE);
    let targetIron = null as ReturnType<typeof generateCaveChunkRocks>[number] | null;
    for (let dy = -2; dy <= 2 && !targetIron; dy++) {
      for (let dx = -2; dx <= 2 && !targetIron; dx++) {
        const rocks = generateCaveChunkRocks(room.world.seed, baseCx + dx, baseCy + dy, room.world.size);
        targetIron = rocks.find((r) => r.hasIron && r.sizeTier === 'S') || null;
      }
    }
    assert.ok(targetIron, 'Must find a Small Iron Ore boulder near cave entrance');

    miner.x = targetIron.x - targetIron.radius - 26;
    miner.y = targetIron.y;
    miner.angle = 0;

    // Bare hands cannot damage Iron Ore
    miner.inventory[0] = null;
    miner.activeSlot = 0;
    const bareRes = room.handleSwing(miner.id, 0);
    assert.equal(bareRes.ok, true);
    assert.ok(bareRes.blockedReason && /pickaxe/i.test(bareRes.blockedReason));

    // Stone Pickaxe mines and breaks it -> spawns iron_ore + stone on 'cave' layer!
    miner.inventory[0] = { itemId: 'stone_pickaxe', count: 1, durability: 131 };
    miner.activeSlot = 0;
    for (let i = 0; i < 12; i++) {
      miner.lastSwingAt = 0;
      room.handleSwing(miner.id, 0);
    }

    const caveDrops = Array.from(room.groundDrops.values()).filter((d) => d.worldLayer === 'cave');
    const ironDropTotal = caveDrops.filter((d) => d.itemId === 'iron_ore').reduce((s, d) => s + d.count, 0);
    const stoneDropTotal = caveDrops.filter((d) => d.itemId === 'stone').reduce((s, d) => s + d.count, 0);
    assert.ok(ironDropTotal >= 2 && ironDropTotal <= 3, `Small Iron Ore should drop 2-3 iron_ore, got ${ironDropTotal}`);
    assert.equal(stoneDropTotal, 1, 'Small Iron Ore should drop 1 bonus stone');
  });

  it('randomizes Ruined Mineshaft corridors per boot/reset, spawns loot chests with exact item chances in random slots, and resets every 2 days', () => {
    const portals = getSurfaceMineshaftPortals(20264104, CONFIG.WORLD_SIZE);
    assert.ok(portals.length >= 10, `Expected >= 10 Ruined Mineshaft portals, got ${portals.length}`);

    // Different server boot entropy -> different randomized mineshaft layout!
    const svcBoot1 = new UndergroundService(20264104, CONFIG.WORLD_SIZE, 11111);
    const svcBoot2 = new UndergroundService(20264104, CONFIG.WORLD_SIZE, 99999);
    const msA = svcBoot1.getOrCreateMineshaftInstance(portals[0].id, 1);
    const msB = svcBoot2.getOrCreateMineshaftInstance(portals[0].id, 1);
    assert.notEqual(msA.layoutSeed, msB.layoutSeed, 'Server restarts must generate fresh mineshaft layout seeds');

    // Verify loot chest contents & randomized slot placement across 20 generated mineshafts
    let sawArrows = false;
    let sawPickaxes = false;
    let sawIron = false;
    let sawNonZeroSlot = false;
    const validArrowCounts = new Set([10, 12, 16]);
    const validIronCounts = new Set([2, 4, 10, 16]);

    for (let s = 1; s <= 20; s++) {
      const inst = generateMineshaftInstance(s, (s * 7919 + 424242) >>> 0, 1);
      const chests = Array.from(inst.chestsById.values());
      assert.ok(chests.length >= 3 && chests.length <= 4, `Expected 3-4 loot chests per mineshaft, got ${chests.length}`);
      for (const ch of chests) {
        let pickaxeCount = 0;
        let nonEmpty = 0;
        for (let idx = 0; idx < ch.slots.length; idx++) {
          const item = ch.slots[idx];
          if (!item) continue;
          nonEmpty++;
          if (idx > 0) sawNonZeroSlot = true;
          if (item.itemId === 'arrow') {
            sawArrows = true;
            assert.equal(validArrowCounts.has(item.count), true, `Arrow stack must be 10, 12, or 16, got ${item.count}`);
          } else if (item.itemId === 'stone_pickaxe') {
            sawPickaxes = true;
            pickaxeCount += item.count;
            assert.equal(item.count, 1);
            assert.equal(item.durability, getItemDef('stone_pickaxe')!.maxDurability);
          } else if (item.itemId === 'iron_ore') {
            sawIron = true;
            assert.equal(validIronCounts.has(item.count), true, `Iron ore stack must be 2, 4, 10, or 16, got ${item.count}`);
          } else {
            assert.fail(`Unexpected mineshaft chest item: ${item.itemId}`);
          }
        }
        assert.ok(nonEmpty >= 1, 'Every mineshaft chest must have at least 1 loot stack');
        assert.ok(pickaxeCount <= 2, `At most 2 stone_pickaxes per mineshaft chest, got ${pickaxeCount}`);
      }
    }
    assert.equal(sawArrows, true, 'Mineshaft chests must roll arrows (10/12/16)');
    assert.equal(sawPickaxes, true, 'Mineshaft chests must roll stone_pickaxe (up to 2x)');
    assert.equal(sawIron, true, 'Mineshaft chests must roll iron_ore (2/4/10/16)');
    assert.equal(sawNonZeroSlot, true, 'Mineshaft chest items must be placed randomly across slots');

    // End-to-end: Enter Ruined Mineshaft, open & loot chest, verify 2-day reset returns player safely to surface!
    const room = new WorldRoom(20264104);
    const eventsByPlayer = new Map<string, Array<Record<string, unknown>>>();
    room.onSendPlayerEvent = (pid, payload) => {
      const list = eventsByPlayer.get(pid) || [];
      list.push(payload);
      eventsByPlayer.set(pid, list);
    };
    const delver = room.joinPlayer(makeAcct('shaft-delver', 'ShaftDelver')).player!;
    const p0 = room.undergroundService.getSurfaceMineshaftPortals()[0];
    delver.x = p0.x;
    delver.y = p0.y + 30;
    assert.equal(room.handleUndergroundPortal(delver.id, 'enter_mineshaft', p0.id).ok, true);
    assert.equal(delver.worldLayer, 'mineshaft');
    assert.equal(delver.worldLayerInstanceId, p0.id);

    const instDay1 = room.undergroundService.getOrCreateMineshaftInstance(p0.id, 1);
    const seedDay1 = instDay1.layoutSeed;
    const chest0 = Array.from(instDay1.chestsById.values())[0];
    delver.x = chest0.x;
    delver.y = chest0.y + 42;
    assert.equal(room.handleOpenChest(delver.id, chest0.id).ok, true);

    const lootSlotIdx = chest0.slots.findIndex((sl) => sl !== null);
    assert.ok(lootSlotIdx >= 0);
    const expectedLootId = chest0.slots[lootSlotIdx]!.itemId;
    const moveRes = room.handleMoveSlot(delver.id, 'chest', lootSlotIdx, 'inventory', 2, chest0.id);
    assert.equal(moveRes.ok, true, 'Player inside mineshaft must be able to loot mineshaft chest');
    assert.equal(delver.inventory[2]?.itemId, expectedLootId);

    // Day 2 dawn does NOT reset yet (2-day cycle: Day 1 -> Day 3)
    assert.equal(room.undergroundService.onNewDayDawn(room.getRoomContext(), 2), false);
    assert.equal(delver.worldLayer, 'mineshaft');

    // Day 3 dawn triggers 2-day reset -> regenerates fresh layout seed & safely surfaces player!
    assert.equal(room.undergroundService.onNewDayDawn(room.getRoomContext(), 3), true);
    assert.equal(delver.worldLayer, 'surface');
    assert.equal(delver.worldLayerInstanceId, 0);
    const instDay3 = room.undergroundService.getOrCreateMineshaftInstance(p0.id, 3);
    assert.notEqual(instDay3.layoutSeed, seedDay1, '2-day mineshaft reset must generate a brand-new layout seed');
  });

  it('strictly isolates surface, cave, and mineshaft players in snapshots, PvP, drops, and animal/NPC frames', () => {
    const room = new WorldRoom(20264105);
    const caveEntry = getSurfaceCaveEntrances(room.world.seed, room.world.size)[0];
    const shaftPortal = getSurfaceMineshaftPortals(room.world.seed, room.world.size)[0];

    const pSurface = room.joinPlayer(makeAcct('iso-surface', 'IsoSurface')).player!;
    const pCave = room.joinPlayer(makeAcct('iso-cave', 'IsoCave')).player!;
    const pShaft = room.joinPlayer(makeAcct('iso-shaft', 'IsoShaft')).player!;
    pSurface.spawnProtectedUntil = 0;
    pCave.spawnProtectedUntil = 0;
    pShaft.spawnProtectedUntil = 0;

    pCave.x = caveEntry.x; pCave.y = caveEntry.y + 30;
    assert.equal(room.handleUndergroundPortal(pCave.id, 'enter_cave', caveEntry.id).ok, true);

    pShaft.x = shaftPortal.x; pShaft.y = shaftPortal.y + 30;
    assert.equal(room.handleUndergroundPortal(pShaft.id, 'enter_mineshaft', shaftPortal.id).ok, true);

    // Place all 3 at IDENTICAL (x, y) coordinates on their different layers!
    pSurface.x = pCave.x; pSurface.y = pCave.y;
    pShaft.x = pCave.x; pShaft.y = pCave.y;
    room.getRoomContext().spatialGrid.insert(pSurface);
    room.getRoomContext().spatialGrid.insert(pCave);
    room.getRoomContext().spatialGrid.insert(pShaft);

    // 1. Binary player snapshots + animal/NPC frames MUST strictly isolate layers!
    const framesByPid = new Map<string, Map<number, Buffer>>();
    room.onBroadcastBinarySnapshot = (pid, buf) => {
      const pktType = buf.readUInt8(0);
      const m = framesByPid.get(pid) || new Map<number, Buffer>();
      m.set(pktType, Buffer.from(buf));
      framesByPid.set(pid, m);
    };
    const allPlayers = [pSurface, pCave, pShaft];
    assert.deepEqual(countPlayersInBinaryFrame(room.encodeBinarySnapshot(pSurface, allPlayers)), [pSurface.shortId]);
    assert.deepEqual(countPlayersInBinaryFrame(room.encodeBinarySnapshot(pCave, allPlayers)), [pCave.shortId]);
    assert.deepEqual(countPlayersInBinaryFrame(room.encodeBinarySnapshot(pShaft, allPlayers)), [pShaft.shortId]);

    // 2. PvP swings MUST NOT hit players on different layers even at identical (x, y)
    pSurface.inventory[0] = { itemId: 'stone_sword', count: 1, durability: 131 };
    pSurface.activeSlot = 0;
    const hpBefore = pCave.hp;
    const swing = room.handleSwing(pSurface.id, 0);
    assert.equal(swing.pvpHits, 0);
    assert.equal(pCave.hp, hpBefore);

    // 3. Ground drops MUST NOT be picked up across layers
    const caveDrop = room.getRoomContext().spawnGroundDrop('iron_ore', 4, pCave.x, pCave.y, pCave.x, pCave.y, false, undefined, 'cave', 0);
    const surfPick = room.handlePickupOrHarvest(pSurface.id);
    assert.equal(surfPick.pickedCount, 0);
    assert.equal(room.groundDrops.has(caveDrop.id), true);

    const cavePick = room.handlePickupOrHarvest(pCave.id);
    assert.equal(cavePick.pickedCount, 4);
    assert.equal(room.groundDrops.has(caveDrop.id), false);

    // 4. Underground players receive 0 surface animals (packet 2) and 0 surface NPCs (packet 4) on simulation ticks
    room.stepSimulation(0.05);
    assert.equal(framesByPid.get(pCave.id)?.get(2)?.readUInt8(1), 0);
    assert.equal(framesByPid.get(pCave.id)?.get(4)?.readUInt8(1), 0);
    assert.equal(framesByPid.get(pShaft.id)?.get(2)?.readUInt8(1), 0);
    assert.equal(framesByPid.get(pShaft.id)?.get(4)?.readUInt8(1), 0);
  });

  it('syncs undergroundService.worldSeed on hydrated seed reset, blocks walking through portals, and keeps trees clear of caves and mineshafts', () => {
    const room = new WorldRoom(20264106);
    const hydratedSeed = 20269977;
    room.resetWorldToDayOne(hydratedSeed);

    assert.equal(room.world.seed, hydratedSeed);
    assert.equal(room.undergroundService.worldSeed, hydratedSeed);

    const caves = getSurfaceCaveEntrances(hydratedSeed, room.world.size);
    const shafts = getSurfaceMineshaftPortals(hydratedSeed, room.world.size);
    const player = room.joinPlayer(makeAcct('portal-sync', 'PortalSync')).player!;

    // 1. Player standing at hydrated-seed Ruined Mineshaft MUST enter without "Walk closer" drift error
    const s0 = shafts[0];
    player.x = s0.x;
    player.y = s0.y + 40;
    const enterShaft = room.handleUndergroundPortal(player.id, 'enter_mineshaft', s0.id);
    assert.equal(enterShaft.ok, true, enterShaft.error);
    assert.equal(player.worldLayer, 'mineshaft');

    // Return to surface for collision check
    player.worldLayer = 'surface';
    player.worldLayerInstanceId = 0;

    // 2. Solid U-shaped mountain colliders block walking through mineshaft back wall & side bays while leaving south track open
    const out = { x: 0, y: 0 };
    room.world.resolvePositionInto(s0.x, s0.y - 60, CONFIG.PLAYER_RADIUS, out);
    assert.ok(out.y >= s0.y + 9 || out.y <= s0.y - 170, `Player must not clip inside mineshaft mountain wall, got dy=${out.y - s0.y}`);
    room.world.resolvePositionInto(s0.x - 114, s0.y + 8, CONFIG.PLAYER_RADIUS, out);
    assert.ok(Math.abs(out.x - (s0.x - 114)) >= 40 || Math.abs(out.y - (s0.y + 8)) >= 40, 'Player must not clip inside mineshaft left supply bay');
    room.world.resolvePositionInto(s0.x, s0.y + 135, CONFIG.PLAYER_RADIUS, out);
    assert.ok(Math.hypot(out.x - s0.x, out.y - (s0.y + 135)) < 1, 'Mineshaft south rail approach must stay open');

    // Same U-shaped collider check on a Surface Cave Entrance
    const c0 = caves[0];
    room.world.resolvePositionInto(c0.x, c0.y - 50, CONFIG.PLAYER_RADIUS, out);
    assert.ok(out.y >= c0.y + 9 || out.y <= c0.y - 140, `Player must not clip inside cave arch wall, got dy=${out.y - c0.y}`);
    room.world.resolvePositionInto(c0.x, c0.y + 135, CONFIG.PLAYER_RADIUS, out);
    assert.ok(Math.hypot(out.x - c0.x, out.y - (c0.y + 135)) < 1, 'Cave south approach must stay open');

    // 3. Zero trees, rocks, bushes, or mushrooms inside ANY mineshaft or cave clearing across the 520k world
    for (const s of shafts) {
      const nearbyTrees = room.world.queryNearbyTrees(s.x, s.y);
      for (const t of nearbyTrees) {
        const inside =
          t.x >= s.x - 340 - t.trunkRadius &&
          t.x <= s.x + 340 + t.trunkRadius &&
          t.y >= s.y - 280 - t.trunkRadius &&
          t.y <= s.y + 360 + t.trunkRadius;
        assert.equal(inside, false, `Tree ${t.id} spawned inside mineshaft ${s.regionName} clearing`);
      }
    }
    for (const c of caves) {
      const nearbyTrees = room.world.queryNearbyTrees(c.x, c.y);
      for (const t of nearbyTrees) {
        const inside =
          t.x >= c.x - 320 - t.trunkRadius &&
          t.x <= c.x + 320 + t.trunkRadius &&
          t.y >= c.y - 270 - t.trunkRadius &&
          t.y <= c.y + 330 + t.trunkRadius;
        assert.equal(inside, false, `Tree ${t.id} spawned inside cave ${c.regionName} clearing`);
      }
    }
  });

  it('populates abundant caves across Oak continents (~15% landmass density) with zero Snow biome caves or connections', () => {
    const room = new WorldRoom(20264107);
    const entrances = getSurfaceCaveEntrances(room.world.seed, room.world.size);
    const exits = getCaveUndergroundExits(room.world.seed, room.world.size);

    assert.ok(entrances.length >= 60, `Expected high Oak continent cave coverage (>= 60), got ${entrances.length}`);
    for (const e of entrances) {
      assert.equal(e.isSnow, false, `Cave #${e.id} (${e.regionName}) must not spawn on a Snow biome`);
    }
    for (const ex of exits) {
      assert.equal(ex.targetIsSnow, false, `Cave exit targeting ${ex.targetRegionName} must not connect to a Snow biome`);
    }
    // Mainland (island 0) alone should have rich cave density (>= 16 entrances)
    const mainlandCaves = entrances.filter((e) => e.islandId === 0);
    assert.ok(mainlandCaves.length >= 16, `Expected >= 16 Mainland Oak caves, got ${mainlandCaves.length}`);
  });

  it('enforces 1:1 symmetric bidirectional linked exits, guaranteed Water Cave Iron-Ore islets, handcrafted mineshaft torches/beams/minecarts, cave arrow isolation, and cave disconnect surfaceReturn', () => {
    const room = new WorldRoom(20264108);
    const entrances = getSurfaceCaveEntrances(room.world.seed, room.world.size);
    const byId = new Map(entrances.map((e) => [e.id, e]));

    // 1. True symmetric 1:1 pairing for pairs 0 <-> 1, 2 <-> 3
    const e0 = entrances[0];
    const partner0 = byId.get(e0.linkedTargetEntranceId)!;
    assert.notEqual(partner0.id, e0.id);
    assert.equal(partner0.linkedTargetEntranceId, e0.id, 'Linked exit pairs must be symmetric 1:1 bidirectional');

    // 2. Guaranteed L/XL Iron Ore motherlode on e0 Water Cave central islet
    const ix = e0.waterCaveX - 18;
    const iy = e0.waterCaveY + 12;
    const icx = Math.floor(ix / CAVE_CHUNK_SIZE);
    const icy = Math.floor(iy / CAVE_CHUNK_SIZE);
    const isletChunkRocks = generateCaveChunkRocks(room.world.seed, icx, icy, room.world.size);
    const isletIron = isletChunkRocks.find(
      (r) => r.hasIron && (r.sizeTier === 'L' || r.sizeTier === 'XL') && Math.hypot(r.x - ix, r.y - iy) < 4
    );
    assert.ok(isletIron, 'Every Water Cave central dry islet must guarantee a rich L or XL Iron Ore boulder');

    // 3. Handcrafted Ruined Mineshaft wall-anchored torches, wall-anchored beams, and clear minecarts (while natural caves stay torch-free)
    const isSolidCell = (grid: readonly number[], cols: number, rows: number, c: number, r: number): boolean =>
      c < 0 || c >= cols || r < 0 || r >= rows || grid[r * cols + c] === 0;
    const testSeeds = [551199, 102938, 774411, 882266, 314159, 909101];
    for (let si = 0; si < testSeeds.length; si++) {
      const msInst = generateMineshaftInstance(si + 1, testSeeds[si], 1);
      const ts = msInst.tileSize;

      assert.ok(
        msInst.torches.length >= 4 && msInst.torches.length <= 14,
        `Seed ${testSeeds[si]}: expected 4-14 wall-anchored mineshaft torches, got ${msInst.torches.length}`
      );
      for (let i = 0; i < msInst.torches.length; i++) {
        const t = msInst.torches[i];
        const tc = Math.floor(t.x / ts);
        const tr = Math.floor(t.y / ts);
        assert.ok(msInst.grid[tr * msInst.cols + tc] > 0, `Torch ${i} must sit inside an open cell`);
        const adjC = t.wallSide === 'w' ? tc - 1 : t.wallSide === 'e' ? tc + 1 : tc;
        const adjR = t.wallSide === 'n' ? tr - 1 : t.wallSide === 's' ? tr + 1 : tr;
        assert.equal(
          isSolidCell(msInst.grid, msInst.cols, msInst.rows, adjC, adjR),
          true,
          `Torch ${i} wallSide '${t.wallSide}' must border solid rock`
        );
        for (let j = i + 1; j < msInst.torches.length; j++) {
          const d = Math.hypot(t.x - msInst.torches[j].x, t.y - msInst.torches[j].y);
          assert.ok(d >= ts * 2.5, `Torches ${i} and ${j} too close (${d.toFixed(1)}px < ${ts * 2.5}px)`);
        }
      }

      assert.ok(msInst.beams.length >= 1, `Seed ${testSeeds[si]}: expected wall-anchored beams`);
      for (const bm of msInst.beams) {
        if (bm.horiz) {
          assert.equal(isSolidCell(msInst.grid, msInst.cols, msInst.rows, bm.col, bm.row - 1), true);
          assert.equal(isSolidCell(msInst.grid, msInst.cols, msInst.rows, bm.col, bm.row + 1), true);
        } else {
          assert.equal(isSolidCell(msInst.grid, msInst.cols, msInst.rows, bm.col - 1, bm.row), true);
          assert.equal(isSolidCell(msInst.grid, msInst.cols, msInst.rows, bm.col + 1, bm.row), true);
        }
      }

      assert.ok(
        msInst.minecarts.length >= 1 && msInst.minecarts.length <= 3,
        `Seed ${testSeeds[si]}: expected 1-3 minecarts, got ${msInst.minecarts.length}`
      );
      for (const mc of msInst.minecarts) {
        assert.ok(Math.hypot(mc.x - msInst.spawnX, mc.y - msInst.spawnY) >= 86, 'Minecart must be clear of spawn');
        assert.ok(Math.hypot(mc.x - msInst.exitX, mc.y - msInst.exitY) >= 86, 'Minecart must be clear of exit');
        for (const ch of msInst.chestsById.values()) {
          assert.ok(Math.hypot(mc.x - ch.x, mc.y - ch.y) >= 86, 'Minecart must be clear of chests');
        }
        for (const rk of msInst.rocksById.values()) {
          assert.ok(Math.hypot(mc.x - rk.x, mc.y - rk.y) >= 86, 'Minecart must be clear of rocks');
        }
      }
    }

    // 4. Arrows fired inside caves NEVER hit surface players at identical (x, y)
    const pSurface = room.joinPlayer(makeAcct('arr-surf', 'ArrSurf')).player!;
    const pCave = room.joinPlayer(makeAcct('arr-cave', 'ArrCave')).player!;
    pSurface.spawnProtectedUntil = 0;
    pCave.spawnProtectedUntil = 0;
    pCave.x = e0.x;
    pCave.y = e0.y + 30;
    assert.equal(room.handleUndergroundPortal(pCave.id, 'enter_cave', e0.id).ok, true);
    pSurface.x = pCave.x + 80;
    pSurface.y = pCave.y;
    room.getRoomContext().spatialGrid.insert(pSurface);
    room.getRoomContext().spatialGrid.insert(pCave);

    pCave.inventory[0] = { itemId: 'wooden_bow', count: 1, durability: 60 };
    pCave.inventory[1] = { itemId: 'arrow', count: 5 };
    pCave.activeSlot = 0;
    const hpBefore = pSurface.hp;
    assert.equal(room.handleBowAction(pCave.id, 'start', 0).ok, true);
    pCave.bowChargeStartedAt = Date.now() - 800;
    assert.equal(room.handleBowAction(pCave.id, 'release', 0).ok, true);
    for (let step = 0; step < 10; step++) {
      room.projectileService.step(room.getRoomContext(), 0.05, Date.now());
    }
    assert.equal(pSurface.hp, hpBefore, 'Arrow fired underground must NEVER injure a surface player');

    // 5. Disconnecting inside a cave saves safe surfaceReturnX/Y instead of raw underground coordinates
    pCave.x = e0.waterCaveX + 40;
    pCave.y = e0.waterCaveY + 40;
    const saved = buildSavedPlayerWorldState(room.getRoomContext(), pCave, Date.now());
    assert.ok(
      Math.hypot(saved.x - e0.x, saved.y - (e0.y + 135)) < 10,
      'Cave disconnect snapshot must store surfaceReturnX/Y'
    );

    // 6. Cave field continuity along Entrance -> Water Cave -> Linked Far-Exit corridors (zero straight-line cutoff walls)
    for (let i = 0; i < Math.min(entrances.length, 8); i++) {
      const ent = entrances[i];
      const legs: ReadonlyArray<readonly [number, number, number, number]> = [
        [ent.x, ent.y, ent.waterCaveX, ent.waterCaveY],
        [ent.waterCaveX, ent.waterCaveY, ent.linkedExitEntryX, ent.linkedExitEntryY],
        [ent.linkedExitEntryX, ent.linkedExitEntryY, ent.linkedExitMouthX, ent.linkedExitMouthY]
      ];
      for (const [ax, ay, bx, by] of legs) {
        const legSteps = 16;
        let prevOpen = sampleCaveFieldAt(ax, ay, room.world.seed, room.world.size).openness;
        for (let s = 1; s <= legSteps; s++) {
          const t = s / legSteps;
          const sx = ax + (bx - ax) * t;
          const sy = ay + (by - ay) * t;
          const sample = sampleCaveFieldAt(sx, sy, room.world.seed, room.world.size);
          assert.ok(
            Number.isFinite(sample.openness) && sample.openness > 0.02,
            `Entrance ${ent.id} corridor blocked at t=${t.toFixed(2)} (openness=${sample.openness})`
          );
          assert.ok(
            Math.abs(sample.openness - prevOpen) < 0.45,
            `Discontinuity jump along entrance ${ent.id} corridor at t=${t.toFixed(2)}`
          );
          prevOpen = sample.openness;
        }
      }
      // Verify zero step discontinuity across the 2048px chunk boundary nearest to this cave's Water Cave
      const chunkBorderX = Math.round(ent.waterCaveX / CAVE_CHUNK_SIZE) * CAVE_CHUNK_SIZE;
      const leftS = sampleCaveFieldAt(chunkBorderX - 2, ent.waterCaveY, room.world.seed, room.world.size);
      const rightS = sampleCaveFieldAt(chunkBorderX + 2, ent.waterCaveY, room.world.seed, room.world.size);
      assert.ok(
        Math.abs(leftS.openness - rightS.openness) < 0.05,
        `Chunk boundary X=${chunkBorderX} discontinuity for entrance ${ent.id}`
      );

      // Verify solid pitch-dark rock seals tightly behind and flanking BOTH direct return & linked far-exit tunnels
      const tunnelChecks: ReadonlyArray<readonly [number, number, number, string]> = [
        [ent.x, ent.y, ent.exitAngle, 'direct'],
        [ent.linkedExitEntryX, ent.linkedExitEntryY, ent.linkedExitAngle, 'linked']
      ];
      for (const [exX, exY, ang, label] of tunnelChecks) {
        const cos = Math.cos(ang);
        const sin = Math.sin(ang);
        const backSample = sampleCaveFieldAt(exX + cos * 365, exY + sin * 365, room.world.seed, room.world.size);
        assert.equal(
          backSample.walkable,
          false,
          `Entrance ${ent.id} ${label} exit must have sealed solid rock behind mouth`
        );
        assert.ok(
          backSample.openness < -0.15,
          `Entrance ${ent.id} ${label} exit back rock too shallow (${backSample.openness.toFixed(3)})`
        );
        for (const side of [-1, 1] as const) {
          const sx = exX + cos * 140 - sin * side * 150;
          const sy = exY + sin * 140 + cos * side * 150;
          const sideSample = sampleCaveFieldAt(sx, sy, room.world.seed, room.world.size);
          assert.equal(
            sideSample.walkable,
            false,
            `Entrance ${ent.id} ${label} exit must have sealed rock flanking side=${side}`
          );
        }
      }
    }
  });
});
