import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFIG } from '../src/config/index.js';
import { ANIMAL_SPECIES } from '../src/world/animals/animalConfig.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import {
  BLOWGUN_AIM_MS,
  BLOWGUN_CONTINENT_SPAWN_CHANCE,
  BLOWGUN_DART_DAMAGE,
  BLOWGUN_POISON_TICK_DAMAGE,
  BLOWGUN_POISON_TICK_INTERVAL_MS,
  createBlowgunScoutEntity,
  isBlowgunScoutSpottedByPlayer,
  stepBlowgunScoutAi
} from '../src/world/npcs/blowgunScoutAi.js';
import { stepPlayerVenomAndGrabCore } from '../src/world/handlers/combat/WildlifeStatusHandler.js';
import { NPC_SNAPSHOT_HEADER_BYTES, NPC_SNAPSHOT_STRIDE } from '../src/world/npcs/npcTribeTypes.js';

function createTestRoom(seed = 20269901) {
  const room = new WorldRoom(seed, null);
  const events: Array<{ playerId: string; payload: Record<string, unknown> }> = [];
  room.setCallbacks({
    onBinarySnapshot: () => {},
    onPlayerEvent: (playerId, payload) => events.push({ playerId, payload }),
    onProximityEvent: (pids, payload) => {
      for (const pid of pids) events.push({ playerId: pid, payload });
    },
    onRosterEvent: () => {}
  });
  return { room, ctx: room.getRoomContext(), events };
}

test('Apex predator sizing: Bear, Tiger, Panther, and Lion use upgraded larger radii', () => {
  assert.equal(ANIMAL_SPECIES.bear.radius, 44);
  assert.equal(ANIMAL_SPECIES.tiger.radius, 42);
  assert.equal(ANIMAL_SPECIES.panther.radius, 38);
  assert.equal(ANIMAL_SPECIES.lion.radius, 44);
});

test('Blowgun Tribe spawning: 40% continent spawn chance and binary roleCode=3 encoding', () => {
  assert.equal(BLOWGUN_CONTINENT_SPAWN_CHANCE, 0.4);
  const { room, ctx } = createTestRoom(20269902);
  const now = Date.now();

  const none = room.npcTribeService.rollRoamingBlowgunScouts(ctx, now, 0);
  assert.equal(none.length, 0);

  const spawned = room.npcTribeService.rollRoamingBlowgunScouts(ctx, now, 1.0);
  assert.ok(spawned.length >= 1, 'Expected at least 1 roaming Blowgun Scout at 100% override');
  for (const s of spawned) {
    assert.equal(s.role, 'blowgun');
    assert.equal(s.roleCode, 3);
    assert.equal(s.campId, null);
    assert.ok(Math.hypot(s.x - CONFIG.SPAWN_CENTER, s.y - CONFIG.SPAWN_CENTER) >= CONFIG.SPAWN_CLEARING_RADIUS + 300);
  }

  const first = spawned[0];
  const frame = room.npcTribeService.encodeBinaryNpcSnapshot(first.x, first.y, 1, now);
  const count = frame.readUInt8(1);
  assert.ok(count >= 1);
  let decodedBlowgun = false;
  for (let i = 0; i < count; i++) {
    const off = NPC_SNAPSHOT_HEADER_BYTES + i * NPC_SNAPSHOT_STRIDE;
    const meta = frame.readUInt8(off + 2);
    const roleCode = (meta >> 2) & 3;
    if (frame.readUInt16LE(off) === first.id) {
      assert.equal(roleCode, 3);
      decodedBlowgun = true;
    }
  }
  assert.equal(decodedBlowgun, true);
});

test('Blowgun Scout AI: spots player gaze, hides in bush, fires poison dart, inflicts Blowgun Poison, and evades rush', () => {
  const { room, ctx, events } = createTestRoom(20269903);
  const now0 = Date.now();
  const joined = room.joinPlayer({ id: 'scout-target', username: 'Explorer', elo: 1500, isAdmin: false, isBanned: false });
  const player = joined.player!;
  player.spawnProtectedUntil = 0;

  // Locate a valid bush well outside safe spawn so the scout can hide inside it cleanly
  const targetBush = ctx.world.bushes.find(
    (b) =>
      b.destroyedAt === null &&
      b.kind !== 12 &&
      Math.hypot(b.x - CONFIG.SPAWN_CENTER, b.y - CONFIG.SPAWN_CENTER) > CONFIG.SPAWN_CLEARING_RADIUS + 600 &&
      !ctx.world.overlapsAnySolid(b.x, b.y, 24)
  );
  assert.ok(targetBush, 'Expected a valid wild bush outside spawn plaza');

  const scout = createBlowgunScoutEntity(9001, targetBush.x + 65, targetBush.y, 0, now0);
  room.npcTribeService.npcsById.set(scout.id, scout);

  // Place player 270px away looking AWAY first -> not spotted!
  player.x = targetBush.x - 210;
  player.y = targetBush.y;
  ctx.spatialGrid.clear();
  ctx.spatialGrid.insert(player);
  player.angle = Math.PI; // looking left, away from scout
  assert.equal(isBlowgunScoutSpottedByPlayer(scout, player), false);

  // Now player turns to look directly at the scout -> spotted!
  player.angle = 0;
  assert.equal(isBlowgunScoutSpottedByPlayer(scout, player), true);

  stepBlowgunScoutAi(ctx, scout, 0.05, now0 + 50, 0.8);
  assert.equal(scout.blowgunState, 'hide_run');
  assert.ok(typeof scout.coverBushId === 'number');

  // Move scout into its chosen bush and step until it settles into bush_ambush and fires a poison dart
  scout.x = scout.coverBushX!;
  scout.y = scout.coverBushY!;
  stepBlowgunScoutAi(ctx, scout, 0.05, now0 + 100, 0.8);
  assert.equal(scout.blowgunState, 'bush_ambush');
  assert.equal(scout.isMoving, false);

  // Aim and fire dart
  const fireStart = now0 + 200;
  stepBlowgunScoutAi(ctx, scout, 0.05, fireStart, 0.8);
  assert.ok(scout.bowChargeStartedAt > 0);
  stepBlowgunScoutAi(ctx, scout, 0.05, fireStart + BLOWGUN_AIM_MS + 40, 0.8);

  const firedEv = events.find((e) => e.payload.type === 'ARROW_FIRED' && e.payload.isPoisonDart === true);
  assert.ok(firedEv, 'Expected Blowgun Scout to fire an ARROW_FIRED event with isPoisonDart=true');

  // Advance projectile directly into player to verify 10 impact DMG + Blowgun Poison DoT
  const dart = Array.from(ctx.projectileService.arrows.values()).find((a) => a.isPoisonDart);
  assert.ok(dart, 'Expected active poison dart projectile');
  const startHp = player.hp;
  // Aim dart directly into player center in a clean single step
  dart.x = player.x - Math.cos(dart.angle) * 20;
  dart.y = player.y - Math.sin(dart.angle) * 20;
  const hitAt = fireStart + BLOWGUN_AIM_MS + 100;
  ctx.projectileService.step(ctx, 0.06, hitAt);

  assert.equal(player.hp, startHp - BLOWGUN_DART_DAMAGE);
  assert.equal(player.venomSourceName, 'Blowgun Poison');
  assert.equal(player.venomTickDamage, BLOWGUN_POISON_TICK_DAMAGE);
  const venomEv = events.find((e) => e.payload.type === 'VENOM_STATE' && e.payload.source === 'blowgun');
  assert.ok(venomEv, 'Expected VENOM_STATE with source=blowgun');

  // Advance one poison tick -> loses BLOWGUN_POISON_TICK_DAMAGE HP
  stepPlayerVenomAndGrabCore(ctx, player, hitAt + BLOWGUN_POISON_TICK_INTERVAL_MS + 50);
  assert.equal(player.hp, startHp - BLOWGUN_DART_DAMAGE - BLOWGUN_POISON_TICK_DAMAGE);

  // Rush the hiding bush (< 135 px) -> Scout must bolt out to relocate or evade!
  player.x = scout.x - 80;
  player.y = scout.y;
  stepBlowgunScoutAi(ctx, scout, 0.05, hitAt + 2000, 0.8);
  assert.ok(
    scout.blowgunState === 'hide_run' || scout.blowgunState === 'evade',
    `Expected scout to evade/relocate when rushed, got ${scout.blowgunState}`
  );
});
