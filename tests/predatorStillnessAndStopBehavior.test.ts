import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFIG } from '../src/config/index.js';
import type { PlayerProfileData } from '../src/models/types.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import {
  ANIMAL_HEADER_BYTES,
  ANIMAL_RECORD_STRIDE,
  encodeBinaryAnimalSnapshotBuffer
} from '../src/world/animals/animalConfig.js';
import { isPlayerActivelyMoving } from '../src/world/animals/predatorMovementGate.js';

const makeAcct = (id: string, username: string): PlayerProfileData => ({
  id,
  username,
  elo: 1500,
  earnedTitle: null,
  isAdmin: false,
  isBanned: false,
  banReason: null
});

test('Tiger chases and claws moving players, then stops running and attacking immediately when the player stops moving (ignoring knockback)', () => {
  const room = new WorldRoom(20269951);
  const ctx = room.getRoomContext();
  const p = room.joinPlayer(makeAcct('tiger-stop-p1', 'Runner')).player!;
  p.spawnProtectedUntil = 0;

  // Move other predators far away so only our test Tiger interacts
  for (const a of room.animalService.animals) {
    a.x = 2000;
    a.y = 2000;
    a.homeX = 2000;
    a.homeY = 2000;
  }

  const tiger = room.animalService.animals.find((a) => a.kind === 'tiger')!;
  assert.ok(tiger, 'World must have a Tiger');

  const cx = CONFIG.SPAWN_CENTER;
  const cy = CONFIG.SPAWN_CENTER;
  p.x = cx;
  p.y = cy;
  p.hp = 100;
  p.moveX = 1;
  p.moveY = 0;
  p.vx = 215;
  p.vy = 0;

  tiger.x = cx - 180;
  tiger.y = cy;
  tiger.homeX = cx;
  tiger.homeY = cy;
  tiger.isDead = false;
  tiger.isHiddenByCycle = false;
  tiger.aggroTargetId = null;
  tiger.lionSneakReady = true;
  tiger.lionSpotted = false;
  tiger.nextAttackAt = 0;
  tiger.lastDamagedAt = 0;

  const t0 = Date.now();
  // 1. Player is moving -> Tiger chases actively
  room.animalService.step(0.1, t0, [p], {
    dayPhase: 'DAYTIME',
    playersById: ctx.playersById,
    callbacks: { onPredatorAttackPlayer: (_a, victim, dmg) => { victim.hp -= dmg; } }
  });
  assert.equal(tiger.aggroTargetId, p.id, 'Tiger must aggro onto moving player');
  assert.equal(tiger.isMoving, true, 'Tiger must run toward moving player');

  // 2. Put Tiger inside melee strike range while player is still moving -> strikes & clears isMoving (no running in place!)
  tiger.x = p.x - (tiger.radius + 12);
  tiger.y = p.y;
  tiger.nextAttackAt = 0;
  let strikesWhileMoving = 0;
  room.animalService.step(0.05, t0 + 100, [p], {
    dayPhase: 'DAYTIME',
    playersById: ctx.playersById,
    callbacks: {
      onPredatorAttackPlayer: (_a, victim, dmg) => {
        strikesWhileMoving += 1;
        victim.hp -= dmg;
      }
    }
  });
  assert.equal(strikesWhileMoving, 1, 'Tiger must attack moving player in melee range');
  assert.equal(tiger.isMoving, false, 'Tiger must NOT keep running in place at melee range');

  // 3. Player STOPS moving — even with active residual knockback velocity (kbVx = 240)!
  p.moveX = 0;
  p.moveY = 0;
  p.vx = 0;
  p.vy = 0;
  p.lastActiveTimedMoveAt = 0;
  p.kbVx = 240;
  p.kbVy = 0;
  assert.equal(isPlayerActivelyMoving(p, t0 + 200), false, 'Knockback alone must NOT count as player moving');

  const hpAfterStop = p.hp;
  tiger.nextAttackAt = 0;
  let strikesWhileStopped = 0;
  room.animalService.step(0.1, t0 + 200, [p], {
    dayPhase: 'DAYTIME',
    playersById: ctx.playersById,
    callbacks: {
      onPredatorAttackPlayer: (_a, victim, dmg) => {
        strikesWhileStopped += 1;
        victim.hp -= dmg;
      }
    }
  });

  assert.equal(strikesWhileStopped, 0, 'Tiger must NOT attack after player stops moving');
  assert.equal(p.hp, hpAfterStop, 'Stopped player must take 0 damage from unprovoked Tiger');
  assert.equal(tiger.aggroTargetId, null, 'Tiger must clear aggro when player stops');
  assert.equal(tiger.isMoving, false, 'Tiger must stop running when player stops');
  assert.equal(tiger.attackAnimUntil, 0, 'Tiger must clear attack animation when player stops');

  // 4. Verify binary snapshot clears isSneakingBit when disengaged so client settles into calm sitting idle
  tiger.lionSneakReady = true;
  tiger.lionSpotted = false;
  const frame = encodeBinaryAnimalSnapshotBuffer([tiger], 1, t0 + 200);
  const flags = frame.readUInt8(ANIMAL_HEADER_BYTES + 14);
  assert.equal((flags >> 1) & 1, 0, 'isMovingBit must be 0 when disengaged');
  assert.equal((flags >> 3) & 1, 0, 'isAggroBit must be 0 when disengaged');
  assert.equal((flags >> 4) & 1, 0, 'isSneakingBit must be 0 for idle big cat with no aggro target');
  assert.equal((flags >> 5) & 1, 0, 'isAttackingBit must be 0 when disengaged');
  assert.ok(ANIMAL_RECORD_STRIDE === 16);

  // 5. Provoked retaliation: if stationary player hits the Tiger, Tiger fights back during provoke memory window!
  tiger.aggroTargetId = p.id;
  tiger.lastDamagedAt = t0 + 250;
  tiger.nextAttackAt = 0;
  let provokedStrikes = 0;
  room.animalService.step(0.05, t0 + 300, [p], {
    dayPhase: 'DAYTIME',
    playersById: ctx.playersById,
    callbacks: {
      onPredatorAttackPlayer: (_a, victim, dmg) => {
        provokedStrikes += 1;
        victim.hp -= dmg;
      }
    }
  });
  assert.equal(provokedStrikes, 1, 'Provoked Tiger must still retaliate when attacked by stationary player');
});

test('Wolf, Lion, Night Panther, and Polar Bear also disengage cleanly when an unprovoked player stops moving', () => {
  const room = new WorldRoom(20269952);
  const ctx = room.getRoomContext();
  const p = room.joinPlayer(makeAcct('pred-stop-p2', 'StillWatcher')).player!;
  p.spawnProtectedUntil = 0;
  p.x = CONFIG.SPAWN_CENTER;
  p.y = CONFIG.SPAWN_CENTER;
  p.moveX = 0;
  p.moveY = 0;
  p.vx = 0;
  p.vy = 0;
  p.lastActiveTimedMoveAt = 0;

  const t0 = Date.now();
  const cases: ReadonlyArray<{ kind: 'wolf' | 'lion' | 'panther' | 'polar_bear'; phase: 'NIGHTTIME' | 'DAYTIME' }> = [
    { kind: 'wolf', phase: 'NIGHTTIME' },
    { kind: 'lion', phase: 'DAYTIME' },
    { kind: 'panther', phase: 'NIGHTTIME' },
    { kind: 'polar_bear', phase: 'DAYTIME' }
  ];

  for (const tc of cases) {
    const a = room.animalService.animals.find((ent) => ent.kind === tc.kind)!;
    assert.ok(a, `Expected species ${tc.kind}`);
    a.isDead = false;
    a.isHiddenByCycle = false;
    a.x = p.x - (a.radius + 16);
    a.y = p.y;
    a.homeX = p.x;
    a.homeY = p.y;
    a.aggroTargetId = p.id;
    a.isMoving = true;
    a.lastDamagedAt = 0;
    a.nextAttackAt = 0;

    let hitCount = 0;
    room.animalService.step(0.05, t0, [p], {
      dayPhase: tc.phase,
      playersById: ctx.playersById,
      callbacks: { onPredatorAttackPlayer: () => { hitCount += 1; } }
    });
    assert.equal(hitCount, 0, `${tc.kind} must not attack a stationary unprovoked player`);
    assert.equal(a.aggroTargetId, null, `${tc.kind} must clear aggro when player is stopped`);
    assert.equal(a.isMoving, false, `${tc.kind} must stop running when player is stopped`);
  }
});
