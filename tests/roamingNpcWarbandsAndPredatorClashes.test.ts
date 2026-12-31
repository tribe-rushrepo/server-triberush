import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFIG } from '../src/config/index.js';
import type { PlayerProfileData } from '../src/models/types.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import { encodeNpcBinaryFrame } from '../src/world/npcs/npcCombatAi.js';
import { NPC_SNAPSHOT_HEADER_BYTES, NPC_SNAPSHOT_STRIDE } from '../src/world/npcs/npcTribeTypes.js';
import { ARCHIPELAGO_ISLANDS, isStrictLandGrassPoint } from '../src/world/terrain/islandArchipelago.js';

const makeAcct = (id: string, username: string): PlayerProfileData => ({
  id,
  username,
  elo: 1500,
  earnedTitle: null,
  isAdmin: false,
  isBanned: false,
  banReason: null
});

function findOpenMainlandSpot(room: WorldRoom): { x: number; y: number } {
  const ctx = room.getRoomContext();
  for (let d = 3100; d <= 9000; d += 260) {
    for (let a = 0; a < Math.PI * 2; a += 0.45) {
      const x = Math.round(CONFIG.SPAWN_CENTER + Math.cos(a) * d);
      const y = Math.round(CONFIG.SPAWN_CENTER + Math.sin(a) * d);
      if (!isStrictLandGrassPoint(x, y, ctx.world.size, 0.04)) continue;
      if (ctx.world.overlapsWaterOrMud(x, y, 220)) continue;
      if (ctx.world.overlapsAnySolid(x, y, 160)) continue;
      return { x, y };
    }
  }
  return { x: CONFIG.SPAWN_CENTER + 3400, y: CONFIG.SPAWN_CENTER };
}

test('75% continent NPC bases and 70% Roaming NPC Warbands spawn cleanly across Oak and Snow continents with faceless Leader + Spear + Bow roster and 18-byte binary encoding', () => {
  const room = new WorldRoom(20269971, null);
  const ctx = room.getRoomContext();
  const now = Date.now();

  assert.equal(CONFIG.NPC_TRIBE_SPAWN_CHANCE, 0.75);
  assert.equal(CONFIG.NPC_ROAMING_WARBAND_SPAWN_CHANCE, 0.70);
  assert.equal(CONFIG.NPC_TRIBE_MAX_SNOW_CONTINENT_BASES, 3);
  assert.equal(CONFIG.NPC_TRIBE_MAX_WORLD_BASES, 54);

  const camps = room.npcTribeService.rollDailyNpcTribeSpawns(ctx, 1, now);
  assert.ok(camps.length >= 15, `Expected >=15 camps at 75% spawn rate, got ${camps.length}`);

  // Verify Snow Continents also receive camps at 75%
  const snowCamps = camps.filter((c) => ARCHIPELAGO_ISLANDS[c.islandIndex]?.biome === 'snow');
  assert.ok(snowCamps.length >= 1, 'Expected Snow Continents to receive NPC Tribe bases at 75%');

  // Verify 0% override spawns 0 warbands and 100% override spawns across all 9 continents
  room.npcTribeService.clear(ctx);
  assert.equal(room.npcTribeService.rollRoamingWarbands(ctx, 1, now, 0).length, 0);
  const warbands = room.npcTribeService.rollRoamingWarbands(ctx, 1, now, 1.0);
  const continentCount = ARCHIPELAGO_ISLANDS.filter((i) => i.isContinent).length;
  assert.equal(warbands.length, continentCount, `Expected 1 warband per continent at 100% override (${continentCount})`);

  const wb = warbands[0];
  const members = wb.memberIds.map((id) => room.npcTribeService.npcsById.get(id)!).filter(Boolean);
  assert.ok(members.length >= 5, `Expected 5+ warband members, got ${members.length}`);
  const leader = members.find((m) => m.isLeader);
  assert.ok(leader, 'Expected a Roaming Tribe Leader');
  assert.equal(leader.role, 'sword', 'Tribe Leader must hold stone_sword (role sword)');
  assert.equal(leader.wearsTribalMask, false, 'Tribe Leader must remain faceless (no face mask)');
  assert.ok(members.every((m) => !m.wearsTribalMask), 'Roaming Warband warriors must remain faceless');
  assert.ok(members.some((m) => m.role === 'spear'), 'Warband must include Spearmen');
  assert.ok(members.some((m) => m.role === 'bow'), 'Warband must include Bow Archers');

  // Verify 18-byte binary snapshot packs isRoamingWarband (flags bit 7) and isLeader (byte 15 bit 0)
  const buf = encodeNpcBinaryFrame(members, 42, now);
  assert.equal(buf.byteLength, NPC_SNAPSHOT_HEADER_BYTES + members.length * NPC_SNAPSHOT_STRIDE);
  const leaderIdx = members.indexOf(leader);
  const off = NPC_SNAPSHOT_HEADER_BYTES + leaderIdx * NPC_SNAPSHOT_STRIDE;
  assert.equal((buf.readUInt8(off + 14) & 128) !== 0, true, 'isRoamingWarband bit 7 must be set');
  assert.equal((buf.readUInt8(off + 15) & 1) !== 0, true, 'isLeader bit 0 in byte 15 must be set');

  // Verify continuous off-screen 1 Hz continent migration moves the warband without players nearby
  const x0 = wb.anchorX;
  const y0 = wb.anchorY;
  wb.lastOffscreenStepAt = now - 1500;
  room.npcTribeService.step(ctx, 0.05, now + 500, 'DAYTIME');
  const movedOffscreen = Math.hypot(wb.anchorX - x0, wb.anchorY - y0);
  assert.ok(movedOffscreen > 40, `Expected off-screen warband to migrate across continent, moved ${movedOffscreen}px`);
});

test('Roaming Warband spreads out (never conga-lining in one line) when sneaking around and chasing a player, and drops Chief loot + morale shock on leader death', () => {
  const room = new WorldRoom(20269972, null);
  const ctx = room.getRoomContext();
  const now = Date.now();
  const spot = findOpenMainlandSpot(room);

  // Move animals far away so predator combat does not interfere with player pursuit test
  for (const a of room.animalService.animals) { a.x = 2000; a.y = 2000; a.homeX = 2000; a.homeY = 2000; }

  const p = room.joinPlayer(makeAcct('wb-prey-1', 'ScoutRunner')).player!;
  p.x = spot.x + 390;
  p.y = spot.y;
  p.vx = 180;
  p.vy = 0;
  p.spawnProtectedUntil = 0;

  const wb = room.npcTribeService.spawnRoamingWarband(ctx, 'fang', spot.x, spot.y, 0, 1, now);
  const members = wb.memberIds.map((id) => room.npcTribeService.npcsById.get(id)!);
  // Deliberately stack all 5 members on one exact line to prove spread + separation breaks the line!
  for (let i = 0; i < members.length; i++) {
    members[i].x = spot.x - i * 10;
    members[i].y = spot.y;
  }

  let ts = now;
  // First step detects player at viewport edge (390px) -> enters stalk_surround!
  room.npcTribeService.step(ctx, 0.05, ts, 'DAYTIME');
  assert.equal(wb.state, 'stalk_surround', 'Warband spotting player at viewport edge must enter stalk_surround');

  // Step 40 ticks (~2s) of flanking & chasing while player runs east
  for (let step = 0; step < 40; step++) {
    ts += 50;
    p.x += 5;
    room.npcTribeService.step(ctx, 0.05, ts, 'DAYTIME');
  }

  // Verify NPCs spread laterally (high Y spread & angular dispersion, never overlapping on one line!)
  const ys = members.map((m) => m.y);
  const ySpread = Math.max(...ys) - Math.min(...ys);
  assert.ok(ySpread >= 85, `Expected chasing warband to spread laterally instead of staying in one line (ySpread=${ySpread.toFixed(1)}px)`);

  // Verify no two chasing warriors are stacked on top of each other
  let minPairDist = Infinity;
  for (let i = 0; i < members.length; i++) {
    for (let j = i + 1; j < members.length; j++) {
      const d = Math.hypot(members[i].x - members[j].x, members[i].y - members[j].y);
      if (d < minPairDist) minPairDist = d;
    }
  }
  assert.ok(minPairDist >= 30, `Expected ally separation to prevent NPC stacking (minPairDist=${minPairDist.toFixed(1)}px)`);

  // Kill Tribe Leader -> triggers morale_break & spawns stone_sword bonus loot
  const leader = members.find((m) => m.isLeader)!;
  const res = room.npcTribeService.damageNpcWarrior(ctx, leader.id, 999, 1, 0, 200, p, ts + 100);
  assert.equal(res.killed, true);
  assert.equal(wb.state, 'morale_break', 'Killing Tribe Leader must trigger morale_break on survivors');
  const swordDrop = Array.from(ctx.groundDrops.values()).find((d) => d.itemId === 'stone_sword');
  assert.ok(swordDrop, 'Defeating Tribe Leader must drop stone_sword loot');
});

test('Bidirectional NPC Tribe vs Predator combat: Warband attacks Tiger with melee and arrows, and Tiger fights back damaging and knocking back NPCs', () => {
  const room = new WorldRoom(20269973, null);
  const ctx = room.getRoomContext();
  const now = Date.now();
  const spot = findOpenMainlandSpot(room);

  // Place a spawn-protected spectator player nearby so animal wake grid & warband stay awake without aggroing the player
  const viewer = room.joinPlayer(makeAcct('clash-spectator', 'Spectator')).player!;
  viewer.x = spot.x + 650;
  viewer.y = spot.y;
  viewer.spawnProtectedUntil = now + 120_000;

  // Isolate one Tiger right beside the warband
  const tiger = room.animalService.animals.find((a) => a.kind === 'tiger')!;
  assert.ok(tiger, 'Expected Tiger');
  for (const a of room.animalService.animals) {
    if (a.id === tiger.id) continue;
    a.x = 2000; a.y = 2000; a.homeX = 2000; a.homeY = 2000;
  }
  tiger.isDead = false;
  tiger.isHiddenByCycle = false;
  tiger.hp = tiger.maxHp;
  tiger.aggroTargetId = null;
  tiger.aggroNpcId = null;
  tiger.x = spot.x + 120;
  tiger.y = spot.y;
  tiger.homeX = tiger.x;
  tiger.homeY = tiger.y;

  const wb = room.npcTribeService.spawnRoamingWarband(ctx, 'sun', spot.x, spot.y, 0, 1, now);
  const members = wb.memberIds.map((id) => room.npcTribeService.npcsById.get(id)!);
  const initialNpcHpSum = members.reduce((acc, m) => acc + m.hp, 0);
  const initialTigerHp = tiger.hp;

  let ts = now;
  for (let tick = 0; tick < 60; tick++) {
    ts += 50;
    room.stepSimulation(0.05, ts);
  }

  const finalNpcHpSum = members.reduce((acc, m) => acc + Math.max(0, m.hp), 0);
  assert.ok(tiger.hp < initialTigerHp, `Expected Warband to damage Tiger (hp ${tiger.hp} < ${initialTigerHp})`);
  assert.ok(finalNpcHpSum < initialNpcHpSum, `Expected Tiger to fight back and damage NPCs (hpSum ${finalNpcHpSum} < ${initialNpcHpSum})`);
  assert.ok(
    tiger.isDead || typeof tiger.aggroNpcId === 'number',
    'Tiger must lock aggroNpcId onto attacking NPCs while alive'
  );
});
