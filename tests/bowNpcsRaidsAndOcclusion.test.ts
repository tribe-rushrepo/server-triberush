import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFIG } from '../src/config/index.js';
import { getItemDef } from '../src/data/items/index.js';
import { decodeCompactInventory, encodeCompactInventory } from '../src/services/PlayerSaveService.js';
import { serializeWorldRoom } from '../src/services/WorldPersistenceService.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import {
  computeBowMovementMultiplier,
  countPlayerTotalArrows,
  getPlayerQuiverArrowCount,
  handleBowActionCore
} from '../src/world/handlers/combat/BowAndQuiverHandler.js';
import { decodeBinarySnapshotToJson } from '../src/world/handlers/player/SnapshotHandler.js';
import { snapGridLine, snapTileCenter } from '../src/world/handlers/roomContext.js';
import { clearCollidingResourcesAtCircle } from '../src/world/handlers/building/StructurePlacementMeta.js';
import { BINARY_PACKET_NPC_SNAPSHOT, NPC_SNAPSHOT_HEADER_BYTES, NPC_SNAPSHOT_STRIDE } from '../src/world/npcs/npcTribeTypes.js';

function createCleanRoom(seed = 20262401) {
  const room = new WorldRoom(seed, null);
  const rosterEvents: Array<Record<string, unknown>> = [];
  const playerEvents: Array<{ playerId: string; payload: Record<string, unknown> }> = [];
  room.setCallbacks({
    onBinarySnapshot: () => {},
    onPlayerEvent: (playerId, payload) => playerEvents.push({ playerId, payload }),
    onProximityEvent: (pids, payload) => {
      for (const pid of pids) playerEvents.push({ playerId: pid, payload });
    },
    onRosterEvent: (payload) => rosterEvents.push(payload)
  });
  const ctx = room.getRoomContext();
  let clearX = snapTileCenter(CONFIG.SPAWN_CENTER + 3200);
  let clearY = snapTileCenter(CONFIG.SPAWN_CENTER + 3200);
  outer: for (let dy = -4800; dy <= 4800; dy += 128) {
    for (let dx = -4800; dx <= 4800; dx += 128) {
      const cx = snapTileCenter(CONFIG.SPAWN_CENTER + 3200 + dx);
      const cy = snapTileCenter(CONFIG.SPAWN_CENTER + 3200 + dy);
      if (
        !ctx.world.overlapsWaterOrMud(cx, cy, 420) &&
        !ctx.world.isPointInTallgrass(cx, cy, 420) &&
        !ctx.world.overlapsUndergroundPortal(cx, cy, 420) &&
        !ctx.world.overlapsAnyNonResourceSolid(cx, cy, 420)
      ) {
        clearX = cx;
        clearY = cy;
        break outer;
      }
    }
  }
  clearCollidingResourcesAtCircle(ctx, clearX, clearY, 440, Date.now());
  return { room, ctx, clearX, clearY, rosterEvents, playerEvents };
}

test('Phase 24: Exact Bow, Arrow & Back Quiver recipes, 2-stack Arrow-only Quiver + Backpack coexistence, persistence & death drop', () => {
  const { room, ctx } = createCleanRoom();
  const bowDef = getItemDef('wooden_bow');
  const arrowDef = getItemDef('arrow');
  const quiverDef = getItemDef('arrow_quiver');
  assert.ok(bowDef && arrowDef && quiverDef);

  const p = room.joinPlayer({ id: 'p24-archer', username: 'ArcherOne', elo: 1500, isAdmin: false }).player!;
  p.spawnProtectedUntil = 0;

  // Give exact materials for Bow (6 stick, 1 rope, 5 wood, 5 fiber, 1 stone) + Arrow (2 stick, 1 feather, 1 coal) + Quiver (10 leather, 1 rope) + Backpack (12 leather, 10 coal)
  p.inventory[0] = { itemId: 'stick', count: 8 };
  p.inventory[1] = { itemId: 'rope', count: 2 };
  p.inventory[2] = { itemId: 'wood', count: 5 };
  p.inventory[3] = { itemId: 'fiber', count: 5 };
  p.inventory[4] = { itemId: 'stone', count: 1 };
  p.inventory[5] = { itemId: 'feather', count: 1 };
  p.inventory[6] = { itemId: 'coal', count: 11 };
  p.inventory[7] = { itemId: 'leather', count: 22 };

  assert.equal(room.handleCraftItem(p.id, 'wooden_bow').ok, true);
  assert.equal(room.handleCraftItem(p.id, 'arrow').ok, true);
  assert.equal(room.handleCraftItem(p.id, 'arrow_quiver').ok, true);
  assert.equal(room.handleCraftItem(p.id, 'backpack').ok, true);

  // Equip BOTH Leather Backpack AND Leather Back Quiver!
  const bpSlot = p.inventory.findIndex((s) => s?.itemId === 'backpack');
  const qvSlot = p.inventory.findIndex((s) => s?.itemId === 'arrow_quiver');
  assert.equal(room.handleEquipHeldItem(p.id, bpSlot).ok, true);
  assert.equal(room.handleEquipHeldItem(p.id, qvSlot).ok, true);
  assert.equal(p.hasBackpack, true);
  assert.equal(p.hasQuiver, true);
  // Existing 4 crafted arrows should auto-load into the Back Quiver!
  assert.equal(getPlayerQuiverArrowCount(p), 4);

  // Fill both quiver stacks to full 2 x 32 = 64 Arrows
  p.inventory[4] = { itemId: 'arrow', count: 32 };
  p.inventory[5] = { itemId: 'arrow', count: 28 };
  assert.equal(room.handleMoveSlot(p.id, 'inventory', 4, 'quiver', 0).ok, true);
  assert.equal(room.handleMoveSlot(p.id, 'inventory', 5, 'quiver', 1).ok, true);
  assert.equal(room.handleMoveSlot(p.id, 'inventory', 4, 'quiver', 1).ok, true);
  assert.equal(getPlayerQuiverArrowCount(p), 64);

  // Non-arrow item MUST be rejected from Back Quiver slots
  p.inventory[6] = { itemId: 'wood', count: 5 };
  const badMove = room.handleMoveSlot(p.id, 'inventory', 6, 'quiver', 0);
  assert.equal(badMove.ok, false);

  // Verify binary player snapshot packs BOTH hasBackpack AND hasQuiver + quiverFill = 2
  const binFrame = room.encodeBinarySnapshot(p, [p], Date.now());
  const decoded = decodeBinarySnapshotToJson(binFrame) as { players: Array<Record<string, unknown>> };
  assert.equal(decoded.players[0].hasBackpack, true);
  assert.equal(decoded.players[0].hasQuiver, true);
  assert.equal(decoded.players[0].quiverFill, 2);

  // Verify persistence round-trip preserves hasQuiver + 64 arrows
  const compact = encodeCompactInventory(p.inventory, p.unlockedSlots, p.hasBackpack, Boolean(p.hasQuiver), p.quiverSlots);
  assert.ok(compact?.qv);
  const restored = decodeCompactInventory(compact);
  assert.equal(restored?.hasQuiver, true);
  assert.equal((restored?.quiverSlots[0]?.count || 0) + (restored?.quiverSlots[1]?.count || 0), 64);

  // Verify death spills arrow_quiver + stored arrows
  ctx.combatService.spillAllInventoryLoot(p, {
    onSpawnDrop: (itemId, count, ox, oy) => ctx.spawnGroundDrop(itemId, count, ox, oy)
  });
  assert.equal(p.hasQuiver, false);
  const droppedIds = Array.from(ctx.groundDrops.values()).map((d) => d.itemId);
  assert.equal(droppedIds.includes('arrow_quiver'), true);
  assert.equal(droppedIds.includes('arrow'), true);
});

test('Phase 24: Bow anti-spam 580ms reload lock, progressive charge slowdown (100% -> 48%), charge damage & wall blocking', () => {
  const { room, ctx, clearX, clearY } = createCleanRoom(20262402);
  const shooter = room.joinPlayer({ id: 'p24-s', username: 'Ranger', elo: 1500, isAdmin: false }).player!;
  const target = room.joinPlayer({ id: 'p24-t', username: 'Target', elo: 1500, isAdmin: false }).player!;
  shooter.spawnProtectedUntil = 0;
  target.spawnProtectedUntil = 0;
  shooter.x = clearX;
  shooter.y = clearY;
  target.x = clearX + 260;
  target.y = clearY;

  shooter.inventory[0] = { itemId: 'wooden_bow', count: 1 };
  shooter.activeSlot = 0;
  shooter.hasQuiver = true;
  shooter.quiverSlots = [{ itemId: 'arrow', count: 10 }, null];

  const t0 = 100_000;
  // Normal move speed = 1.0x
  assert.equal(computeBowMovementMultiplier(shooter, t0).speedMult, 1.0);
  assert.equal(computeBowMovementMultiplier(shooter, t0).allowSprint, true);

  // Start draw -> progressive slowdown curve verified from 0% -> 50% -> 100%
  assert.equal(handleBowActionCore(ctx, shooter.id, 'start', 0, t0).ok, true);
  const slow0 = computeBowMovementMultiplier(shooter, t0);
  const slow50 = computeBowMovementMultiplier(shooter, t0 + CONFIG.BOW_FULL_CHARGE_MS * 0.5);
  const slow100 = computeBowMovementMultiplier(shooter, t0 + CONFIG.BOW_FULL_CHARGE_MS);
  assert.equal(slow0.allowSprint, false);
  assert.ok(slow0.speedMult > slow50.speedMult && slow50.speedMult > slow100.speedMult);
  assert.ok(Math.abs(slow100.speedMult - 0.48) < 0.02);

  // Release at 100% charge -> 42 DMG, consumes 1 arrow from Quiver, triggers 580ms reload lock!
  const rel = handleBowActionCore(ctx, shooter.id, 'release', 0, t0 + CONFIG.BOW_FULL_CHARGE_MS);
  assert.equal(rel.ok, true);
  assert.equal(rel.damage, 42);
  assert.equal(countPlayerTotalArrows(shooter), 9);

  // Anti-spam check: trying to start next shot during 580ms reload MUST be blocked!
  const spamTry = handleBowActionCore(ctx, shooter.id, 'start', 0, t0 + CONFIG.BOW_FULL_CHARGE_MS + 200);
  assert.equal(spamTry.ok, false);
  assert.equal(computeBowMovementMultiplier(shooter, t0 + CONFIG.BOW_FULL_CHARGE_MS + 200).speedMult, 0.92);

  // Step projectile simulation -> arrow hits target for full 42 DMG
  for (let i = 0; i < 15; i++) {
    ctx.spatialGrid.clear();
    ctx.spatialGrid.insert(shooter);
    ctx.spatialGrid.insert(target);
    ctx.projectileService.step(ctx, 0.05, t0 + CONFIG.BOW_FULL_CHARGE_MS + i * 50);
  }
  assert.equal(target.hp, 58);

  // After 580ms reload completes, quick shot works & deals ~16 DMG
  const tAfterReload = t0 + CONFIG.BOW_FULL_CHARGE_MS + CONFIG.BOW_RELOAD_MS + 10;
  assert.equal(handleBowActionCore(ctx, shooter.id, 'start', 0, tAfterReload).ok, true);
  const quickRel = handleBowActionCore(ctx, shooter.id, 'release', 0, tAfterReload + 20);
  assert.equal(quickRel.ok, true);
  assert.ok((quickRel.damage || 0) >= 16 && (quickRel.damage || 0) <= 18);
});

test('Phase 24: Structure Wall-Occlusion Fix prevents melee swings from hitting Huts behind Walls or closed Wall Gates', () => {
  const { room, ctx, clearX, clearY } = createCleanRoom(20262403);
  const defender = room.joinPlayer({ id: 'p24-def', username: 'Builder', elo: 1500, isAdmin: false }).player!;
  const attacker = room.joinPlayer({ id: 'p24-atk', username: 'Raider', elo: 1500, isAdmin: false }).player!;
  defender.spawnProtectedUntil = 0;
  attacker.spawnProtectedUntil = 0;

  room.handleCreateTribe(defender.id, 'FortClan', 'FORT', 'public');
  const totX = snapGridLine(clearX);
  const totY = snapGridLine(clearY);
  defender.x = totX;
  defender.y = totY;
  defender.inventory[0] = { itemId: 'tribe_totem', count: 1 };
  assert.equal(room.handleUseOrPlaceItem(defender.id, totX, totY).ok, true);

  // Place a 3x3 Windmill at (clearX + 192, clearY) and a vertical Wooden Wall Fence directly in front of it!
  const hutX = snapTileCenter(totX + 192);
  const hutY = snapTileCenter(totY);
  const wallX = snapGridLine(hutX - 96);
  const wallY = snapGridLine(hutY);
  defender.inventory[1] = { itemId: 'windmill', count: 1 };
  defender.activeSlot = 1;
  defender.x = hutX - 64;
  defender.y = hutY;
  const hutRes = room.handleUseOrPlaceItem(defender.id, hutX, hutY);
  assert.equal(hutRes.ok, true, hutRes.error);
  const hut = hutRes.structure!;

  defender.inventory[2] = { itemId: 'wooden_wall', count: 1 };
  defender.activeSlot = 2;
  defender.x = wallX - 48;
  defender.y = wallY;
  const wallRes = room.handleUseOrPlaceItem(defender.id, wallX, wallY, 'v');
  assert.equal(wallRes.ok, true, wallRes.error);
  const wall = wallRes.wall!;

  // Attacker stands in front of the Wall and swings a Stone Axe directly toward Wall + Hut!
  attacker.inventory[0] = { itemId: 'stone_axe', count: 1 };
  attacker.activeSlot = 0;
  attacker.x = wall.x - 42;
  attacker.y = wall.y;
  attacker.angle = 0;

  const initialWallHp = wall.hp;
  const initialHutHp = hut.hp;
  room.handleSwing(attacker.id, 0);
  assert.ok(wall.hp < initialWallHp, 'Wall directly in front must take damage');
  assert.equal(hut.hp, initialHutHp, 'Hut behind Wall must take 0 DMG while Wall stands');

  // Even if the blocking Wall is friendly to attacker (so wall itself is skipped), the Hut behind MUST STILL take 0 DMG!
  wall.ownerId = attacker.id;
  wall.tribeId = null;
  attacker.lastSwingAt = 0;
  room.handleSwing(attacker.id, 0);
  assert.equal(hut.hp, initialHutHp, 'Hut behind even a friendly blocking Wall must take 0 DMG');

  // Destroy the Wall -> next swing directly strikes the Hut!
  ctx.placedWalls.delete(wall.id);
  attacker.x = hut.x - 125;
  attacker.y = hut.y;
  attacker.lastSwingAt = 0;
  room.handleSwing(attacker.id, 0);
  assert.ok(hut.hp < initialHutHp, 'Once blocking Wall is gone, Hut takes damage cleanly');
});

test('Phase 24: NPC Tribes spawn all 4 styles, honor <=7 cap, 1-day lifespan, Spawn-Zone Protection, and 0x04 binary snapshots', () => {
  const { room, ctx, clearX, clearY } = createCleanRoom(20262404);
  const now = Date.now();

  // Roll daily spawns with high chance to verify hard global cap (<= 7) & inter-camp spacing (>= 4,500px) & Safe Spawn buffer (>= 2,400px)!
  const spawned = room.npcTribeService.rollDailyNpcTribeSpawns(ctx, 1, now, 1.0);
  assert.ok(spawned.length >= 2 && spawned.length <= CONFIG.NPC_TRIBE_MAX_WORLD_BASES);
  const mainlandCount = spawned.filter((c) => c.islandIndex === 0).length;
  assert.ok(mainlandCount <= CONFIG.NPC_TRIBE_MAX_MAINLAND_BASES);
  for (const camp of spawned) {
    assert.ok(
      Math.hypot(camp.centerX - CONFIG.SPAWN_CENTER, camp.centerY - CONFIG.SPAWN_CENTER) >=
        CONFIG.NPC_TRIBE_PLAYER_SPAWN_BUFFER
    );
    assert.equal(camp.expiresAt - camp.spawnedAt, CONFIG.DAY_CYCLE_MS);
    assert.ok(camp.npcIds.length >= 6);
  }
  for (let i = 0; i < spawned.length; i++) {
    for (let j = i + 1; j < spawned.length; j++) {
      assert.ok(
        Math.hypot(spawned[i].centerX - spawned[j].centerX, spawned[i].centerY - spawned[j].centerY) >=
          CONFIG.NPC_TRIBE_MIN_CAMP_SPACING - 128
      );
    }
  }

  // Spawn-Zone Protection check: player cannot place a Tribe Totem inside an active NPC camp zone!
  const firstCamp = spawned[0];
  const explorer = room.joinPlayer({ id: 'p24-exp', username: 'Explorer', elo: 1500, isAdmin: false }).player!;
  explorer.spawnProtectedUntil = 0;
  room.handleCreateTribe(explorer.id, 'ExploreGuild', 'EXPL', 'public');
  explorer.x = firstCamp.centerX + 80;
  explorer.y = firstCamp.centerY + 80;
  explorer.inventory[0] = { itemId: 'tribe_totem', count: 1 };
  const blockedBuild = room.handleUseOrPlaceItem(explorer.id, firstCamp.centerX + 96, firstCamp.centerY + 96);
  assert.equal(blockedBuild.ok, false);
  assert.match(blockedBuild.error || '', /spawn zone is protected|overlaps another Tribe Totem/i);

  // Fresh-spawn protection shield (30s) protects newly spawned NPC warriors & NPC Totem!
  const firstNpcId = firstCamp.npcIds[0];
  const shieldHit = room.npcTribeService.damageNpcWarrior(ctx, firstNpcId, 30, 1, 0, 200, explorer, now + 1000);
  assert.equal(shieldHit.blockedBySpawnShield, true);

  // Binary 0x04 NPC snapshot encodes nearby NPCs cleanly (18 bytes/NPC)
  const npcBuf = room.npcTribeService.encodeBinaryNpcSnapshot(firstCamp.centerX, firstCamp.centerY, 42, now + 1000);
  assert.equal(npcBuf.readUInt8(0), BINARY_PACKET_NPC_SNAPSHOT);
  const streamedCount = npcBuf.readUInt8(1);
  assert.ok(streamedCount >= 6);
  assert.equal(npcBuf.length, NPC_SNAPSHOT_HEADER_BYTES + streamedCount * NPC_SNAPSHOT_STRIDE);

  // Ephemeral NPC Tribe builds must NEVER bloat permanent player world saves!
  const persisted = serializeWorldRoom(room);
  assert.equal(persisted.state_json.totems.length, 0);
  assert.equal(persisted.state_json.walls.length, 0);

  // 1-Day Lifespan Rotation: after 1 full day (with no active combat), expired camps despawn cleanly!
  room.npcTribeService.step(ctx, 0.05, now + CONFIG.DAY_CYCLE_MS + 60_000);
  assert.equal(room.npcTribeService.campsById.size, 0);

  // Verify all 4 distinct clan base architectures materialize & drop treasury loot when Totem is destroyed!
  const clans = ['fang', 'ward', 'sun', 'iron'] as const;
  for (let i = 0; i < clans.length; i++) {
    const camp = room.npcTribeService.spawnCampAt(ctx, clans[i], clearX + i * 2000, clearY, 0, 2, now);
    assert.ok(ctx.placedTotems.get(camp.totemId)?.isNpcTribe);
    assert.ok(camp.wallIds.length >= 10);
    assert.ok(camp.structureIds.length >= 2);
    assert.ok(
      Array.from(room.structuralRoofEngine.buildingsById.values()).some((b) => b.tribeId === camp.tribeId),
      `${clans[i]} camp must include at least 1 custom enclosed structural cabin`
    );
    const dropsBefore = ctx.groundDrops.size;
    assert.equal(room.npcTribeService.onNpcTotemDestroyed(ctx, camp.totemId), true);
    assert.ok(ctx.groundDrops.size > dropsBefore, `${clans[i]} camp must drop treasury loot`);
  }
});

test('Phase 24: 10% Randomized Player Base Raid spawns 15-20 encircling raiders targeting Totem & pivoting to nearby defenders', () => {
  const { room, ctx, clearX, clearY, playerEvents } = createCleanRoom(20262405);
  const chief = room.joinPlayer({ id: 'p24-rc', username: 'RaidChief', elo: 1500, isAdmin: false }).player!;
  chief.spawnProtectedUntil = 0;
  chief.x = clearX;
  chief.y = clearY;
  room.handleCreateTribe(chief.id, 'Defenders', 'DEFN', 'public');
  chief.inventory[0] = { itemId: 'tribe_totem', count: 1 };
  assert.equal(room.handleUseOrPlaceItem(chief.id, snapGridLine(clearX), snapGridLine(clearY)).ok, true);

  const now = Date.now();
  // Trigger deterministic roll (chanceOverride=1.0) to verify encircling formation of 15-20 raiders
  const raids = room.npcTribeService.raidController.evaluateDailyRaidRolls(
    ctx,
    room.npcTribeService.npcsById,
    () => Math.floor(Math.random() * 50000) + 1000,
    2,
    now,
    1.0
  );
  assert.equal(raids.length, 1);
  const raid = raids[0];
  assert.ok(raid.totalRaiders >= CONFIG.NPC_RAID_MIN_RAIDERS && raid.totalRaiders <= CONFIG.NPC_RAID_MAX_RAIDERS);
  assert.equal(raid.raiderIds.length, raid.totalRaiders);

  // Verify RAID_ALERT event delivered to online Tribe member and minimalist notice hides raider count
  const alert = playerEvents.find((e) => e.playerId === chief.id && e.payload.type === 'RAID_ALERT');
  assert.ok(alert, 'Online Tribe member must receive RAID_ALERT');
  const raidNotice = playerEvents.find(
    (e) => e.playerId === chief.id && e.payload.type === 'ACTION_NOTICE' && typeof e.payload.message === 'string' && e.payload.message.includes('raiding your base')
  );
  assert.ok(raidNotice, 'Minimalist raid ACTION_NOTICE must be delivered');
  assert.equal(
    String(raidNotice!.payload.message).includes(String(raid.totalRaiders)),
    false,
    'Raid notice must not reveal raider count'
  );

  // Verify stepping simulation moves raiders inward & lets nearby raiders spot/aggro the defending player
  const firstRaider = room.npcTribeService.npcsById.get(raid.raiderIds[0])!;
  firstRaider.x = chief.x + 180;
  firstRaider.y = chief.y;
  room.npcTribeService.step(ctx, 0.05, now + 5000);
  assert.equal(firstRaider.aggroPlayerId, chief.id, 'Raider spotting a nearby defender must pivot aggro to player');
});

test('NPC Tribe totem spawn destroys all trees and stones inside camp perimeter and syncs hit events', () => {
  const room = new WorldRoom(20262499);
  const rosterEvents: Array<Record<string, unknown>> = [];
  room.setCallbacks({
    onBinarySnapshot: () => {},
    onRosterEvent: (ev) => rosterEvents.push(ev)
  });
  const ctx = room.getRoomContext();

  // Pick a live tree on the Mainland that has at least one nearby stone/rock within the camp clearing zone
  const clearHalf = (CONFIG.NPC_TRIBE_CLAIM_TILES * CONFIG.BUILD_GRID_SIZE) / 2 + 48;
  let targetX = CONFIG.SPAWN_CENTER + 3200;
  let targetY = CONFIG.SPAWN_CENTER;
  let foundPair = false;
  for (const t of room.world.trees) {
    if (t.destroyedAt !== null) continue;
    const nearbyRock = room.world.rocks.find(
      (r) => r.destroyedAt === null && Math.abs(r.x - t.x) <= clearHalf && Math.abs(r.y - t.y) <= clearHalf
    );
    if (nearbyRock) {
      targetX = Math.round((t.x + nearbyRock.x) / 2);
      targetY = Math.round((t.y + nearbyRock.y) / 2);
      foundPair = true;
      break;
    }
  }
  assert.equal(foundPair, true, 'World must have a natural tree+rock cluster to test camp clearing');

  const now = Date.now();
  const camp = room.npcTribeService.spawnCampAt(ctx, 'iron', targetX, targetY, 0, 1, now);

  // Every tree and stone within the NPC Totem clearing square MUST be destroyed!
  let destroyedTreesInCamp = 0;
  let destroyedRocksInCamp = 0;
  for (const t of room.world.trees) {
    if (Math.abs(t.x - camp.centerX) <= clearHalf && Math.abs(t.y - camp.centerY) <= clearHalf) {
      assert.ok(t.destroyedAt !== null, `Tree ${t.id} inside NPC camp must be destroyed`);
      assert.equal(t.hp, 0);
      assert.equal(room.world.alteredTreeIds.has(t.id), true);
      destroyedTreesInCamp++;
    }
  }
  for (const r of room.world.rocks) {
    if (Math.abs(r.x - camp.centerX) <= clearHalf && Math.abs(r.y - camp.centerY) <= clearHalf) {
      assert.ok(r.destroyedAt !== null, `Rock ${r.id} inside NPC camp must be destroyed`);
      assert.equal(r.hp, 0);
      assert.equal(room.world.alteredRockIds.has(r.id), true);
      destroyedRocksInCamp++;
    }
  }
  assert.ok(destroyedTreesInCamp >= 1, 'Expected at least 1 tree cleared inside NPC camp');
  assert.ok(destroyedRocksInCamp >= 1, 'Expected at least 1 stone rock cleared inside NPC camp');
  assert.ok(
    rosterEvents.some((e) => e.type === 'TREE_HIT' && e.destroyed === true),
    'Must emit TREE_HIT destroyed event for cleared trees'
  );
  assert.ok(
    rosterEvents.some((e) => e.type === 'ROCK_HIT' && e.destroyed === true),
    'Must emit ROCK_HIT destroyed event for cleared stones'
  );
});

test('Continental NPC tribe spawn rate (75%, up to 5/Oak continent, 3/Snow continent), natural roaming, stone weapons, campfire fuel selection & beach wildlife density', () => {
  const { room, ctx, clearX, clearY } = createCleanRoom(20262510);
  assert.equal(CONFIG.NPC_TRIBE_SPAWN_CHANCE, 0.75);
  assert.equal(CONFIG.NPC_TRIBE_MAX_MAINLAND_BASES, 5);
  assert.equal(CONFIG.NPC_TRIBE_MAX_CONTINENT_BASES, 5);
  assert.equal(CONFIG.NPC_TRIBE_MAX_SNOW_CONTINENT_BASES, 3);

  const now = Date.now();
  const spawned = room.npcTribeService.rollDailyNpcTribeSpawns(ctx, 1, now, CONFIG.NPC_TRIBE_SPAWN_CHANCE);
  assert.ok(spawned.length >= 15, `Expected >=15 tribes across continents on 75% daily roll, got ${spawned.length}`);
  const perIsland = new Map<number, number>();
  for (const camp of spawned) {
    perIsland.set(camp.islandIndex, (perIsland.get(camp.islandIndex) || 0) + 1);
  }
  for (const [islIdx, count] of perIsland.entries()) {
    assert.ok(count <= CONFIG.NPC_TRIBE_MAX_CONTINENT_BASES, `Island ${islIdx} exceeded 5 NPC tribes (${count})`);
  }

  // Verify natural player-like roaming (pauses & resumes smoothly) and real spear/sword warrior roles
  const testCamp = spawned[0];
  const campNpcs = testCamp.npcIds.map((id) => room.npcTribeService.npcsById.get(id)!).filter(Boolean);
  assert.ok(campNpcs.some((n) => n.role === 'spear' && n.roleCode === 0));
  assert.ok(campNpcs.some((n) => n.role === 'sword' && n.roleCode === 1));
  // Place a spawn-protected observer within camp sleep radius so camp AI wakes up cleanly without aggroing
  const observer = room.joinPlayer({ id: 'camp-roam-observer', username: 'Observer', elo: 1500, isAdmin: false }).player!;
  observer.x = testCamp.centerX + 950;
  observer.y = testCamp.centerY;
  observer.spawnProtectedUntil = now + 60_000;

  const roamer = campNpcs[0];
  roamer.roamWaitUntil = now + 1500;
  const rx0 = roamer.x;
  const ry0 = roamer.y;
  room.npcTribeService.step(ctx, 0.05, now + 500);
  assert.equal(roamer.isMoving, false, 'Roaming NPC should stand still naturally during idle pause');
  assert.equal(Math.hypot(roamer.x - rx0, roamer.y - ry0) < 0.01, true);
  room.npcTribeService.step(ctx, 0.1, now + 2200);
  assert.equal(roamer.isMoving, true, 'Roaming NPC should smoothly resume walking after idle pause');

  // Verify explicit Campfire modal fuel selection ('stick' = 18 sticks vs 'wood' = 3 wood logs for 20 min burn)
  const camper = room.joinPlayer({ id: 'camp-fuel-tester', username: 'Camper', elo: 1500, isAdmin: false }).player!;
  camper.spawnProtectedUntil = 0;
  room.handleCreateTribe(camper.id, 'CampClan', 'CAMP', 'public');
  const totX = snapGridLine(clearX);
  const totY = snapGridLine(clearY);
  camper.x = totX;
  camper.y = totY;
  camper.inventory[0] = { itemId: 'tribe_totem', count: 1 };
  camper.activeSlot = 0;
  assert.equal(room.handleUseOrPlaceItem(camper.id, totX, totY).ok, true);

  camper.inventory[0] = { itemId: 'campfire', count: 1 };
  camper.inventory[1] = { itemId: 'wood', count: 10 };
  camper.inventory[2] = { itemId: 'stick', count: 24 };
  camper.activeSlot = 0;
  const cfRes = room.handleUseOrPlaceItem(camper.id, snapTileCenter(totX + 128), snapTileCenter(totY));
  assert.equal(cfRes.ok, true, cfRes.error);
  const campfire = cfRes.structure!;
  assert.equal(campfire.litUntil, 0, 'Newly placed campfire must start unlit');

  // Explicitly choose sticks even though player also carries wood logs
  const stickFeed = room.handleFeedStructure(camper.id, campfire.id, 'stick');
  assert.equal(stickFeed.ok, true, stickFeed.error);
  assert.equal(camper.inventory[1]?.count, 10, 'Wood logs must stay untouched when feeding sticks');
  assert.equal(camper.inventory[2]?.count, 6, '18 sticks must be consumed for 20-minute campfire burn');
  assert.ok((campfire.litUntil || 0) >= Date.now() + 19 * 60_000);

  // Explicitly choose wood logs to refuel
  const woodFeed = room.handleFeedStructure(camper.id, campfire.id, 'wood');
  assert.equal(woodFeed.ok, true, woodFeed.error);
  assert.equal(camper.inventory[1]?.count, 7, '3 wood logs must be consumed when feeding wood');

  // Verify boosted beach wildlife populations across continents
  const beachKinds = new Set(['crab', 'starfish', 'urchin', 'turtle', 'seagull', 'sandpiper']);
  let beachCount = 0;
  for (const a of room.animalService.animalsById.values()) {
    if (beachKinds.has(a.kind)) beachCount++;
  }
  assert.ok(beachCount >= 220, `Expected high continental beach wildlife density (>= 220), got ${beachCount}`);
});
