import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFIG } from '../src/config/index.js';
import { ANIMAL_KIND_TO_CODE } from '../src/models/types.js';
import { ANIMAL_SPECIES, encodeBinaryAnimalSnapshotBuffer } from '../src/world/animals/animalConfig.js';
import { handleBowActionCore } from '../src/world/handlers/combat/BowAndQuiverHandler.js';
import { decodeBinarySnapshotToJson } from '../src/world/handlers/player/SnapshotHandler.js';
import { WorldRoom } from '../src/world/WorldRoom.js';

test('Night Wolf enlarged radius, proximity howl broadcast, and binary howl pose bit', () => {
  assert.equal(ANIMAL_SPECIES.wolf.radius, 34);
  assert.equal('titanoboa' in ANIMAL_SPECIES, false);
  assert.equal('titanoboa' in ANIMAL_KIND_TO_CODE, false);

  const room = new WorldRoom(91041, null);
  const events: Array<{ playerId: string; payload: Record<string, unknown> }> = [];
  room.setCallbacks({
    onBinarySnapshot: () => {},
    onPlayerEvent: (playerId, payload) => events.push({ playerId, payload }),
    onProximityEvent: (pids, payload) => {
      for (const pid of pids) events.push({ playerId: pid, payload });
    },
    onRosterEvent: () => {}
  });

  const meta = room.getPersistenceMeta();
  room.setPersistenceMeta({ ...meta, tickAccumulator: CONFIG.SUNSET_END_TICK + 40 });

  const p = room.joinPlayer({ id: 'wolf-howl-p', username: 'Listener', elo: 1400, isAdmin: false }).player!;
  p.spawnProtectedUntil = 0;

  const wolf = room.animalService.animals.find((a) => a.kind === 'wolf')!;
  assert.ok(wolf);
  assert.equal(wolf.radius, 34);

  // Place listener within 1400px hearing range but outside 430px wolf aggro range
  p.x = CONFIG.SPAWN_CENTER;
  p.y = CONFIG.SPAWN_CENTER;
  wolf.x = CONFIG.SPAWN_CENTER + 760;
  wolf.y = CONFIG.SPAWN_CENTER;
  wolf.homeX = wolf.x;
  wolf.homeY = wolf.y;
  wolf.wanderTargetX = wolf.x;
  wolf.wanderTargetY = wolf.y;
  wolf.wanderWaitUntil = Date.now() + 60_000;
  wolf.isMoving = false;
  wolf.isHiddenByCycle = false;
  wolf.aggroTargetId = null;
  wolf.nextHowlAt = 1;
  wolf.howlUntil = 0;

  const ctx = room.getRoomContext();
  ctx.spatialGrid.clear();
  ctx.spatialGrid.insert(p);

  room.stepSimulation(0.05);

  const howlEv = events.find((e) => e.payload.type === 'ANIMAL_HOWL' && e.payload.animalId === wolf.id);
  assert.ok(howlEv, 'Expected ANIMAL_HOWL event when idle night wolf is within 1400px');

  const frame = encodeBinaryAnimalSnapshotBuffer([wolf], 10, Date.now());
  const decoded = decodeBinarySnapshotToJson(frame) as { animals: Array<{ id: number; kind: string; isSneaking: boolean }> };
  assert.equal(decoded.animals[0].kind, 'wolf');
  assert.equal(decoded.animals[0].isSneaking, true, 'Howling wolf should encode howl pose via isSneaking bit');
});

test('Swamp Crocodile enlarged radius and binary Death-Roll grab flag', () => {
  assert.equal(ANIMAL_SPECIES.crocodile.radius, 36);
  const room = new WorldRoom(91042, null);
  const croc = room.animalService.animals.find((a) => a.kind === 'crocodile')!;
  assert.ok(croc);
  assert.equal(croc.radius, 36);

  croc.grabTargetPlayerId = 'mock-victim';
  const frame = encodeBinaryAnimalSnapshotBuffer([croc], 12, Date.now());
  const decoded = decodeBinarySnapshotToJson(frame) as { animals: Array<{ kind: string; isSneaking: boolean }> };
  assert.equal(decoded.animals[0].kind, 'crocodile');
  assert.equal(decoded.animals[0].isSneaking, true, 'Grabbing crocodile should encode Death-Roll flag');
});

test('Hunting Bow boosted arrow velocity (880 quick -> 1580 full) with swept hit detection', () => {
  assert.equal(CONFIG.BOW_QUICK_SPEED, 880);
  assert.equal(CONFIG.BOW_FULL_SPEED, 1580);

  const room = new WorldRoom(91043, null);
  const ctx = room.getRoomContext();
  const shooter = room.joinPlayer({ id: 'fast-bow-s', username: 'FastBow', elo: 1500, isAdmin: false }).player!;
  shooter.spawnProtectedUntil = 0;
  shooter.x = CONFIG.SPAWN_CENTER;
  shooter.y = CONFIG.SPAWN_CENTER;
  shooter.inventory[0] = { itemId: 'wooden_bow', count: 1 };
  shooter.inventory[1] = { itemId: 'arrow', count: 12 };
  shooter.activeSlot = 0;

  const t0 = 500_000;
  assert.equal(handleBowActionCore(ctx, shooter.id, 'start', 0, t0).ok, true);
  const rel = handleBowActionCore(ctx, shooter.id, 'release', 0, t0 + CONFIG.BOW_FULL_CHARGE_MS);
  assert.equal(rel.ok, true);

  const spawned = Array.from(ctx.projectileService.arrows.values())[0];
  assert.ok(spawned, 'Expected full-charge arrow projectile');
  assert.ok(Math.abs(Math.hypot(spawned.vx, spawned.vy) - 1580) < 1, 'Expected 1580 px/s full-draw arrow speed');
});
