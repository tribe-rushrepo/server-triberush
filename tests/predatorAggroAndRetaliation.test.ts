import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFIG } from '../src/config/index.js';
import type { AnimalKind, PlayerProfileData } from '../src/models/types.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import { ANIMAL_FLEE_DURATION_MS } from '../src/world/animals/animalConfig.js';
import { applyLimitlessDamageToAnimal } from '../src/world/handlers/admin/LimitlessDestructionHelper.js';
import { handleBowActionCore } from '../src/world/handlers/combat/BowAndQuiverHandler.js';

const makeAcct = (id: string, username: string): PlayerProfileData => ({
  id,
  username,
  elo: 1500,
  earnedTitle: null,
  isAdmin: false,
  isBanned: false,
  banReason: null
});

function isolateAnimalsAwayFrom(room: WorldRoom, keepId: number): void {
  for (const a of room.animalService.animals) {
    if (a.id === keepId) continue;
    a.x = 2000;
    a.y = 2000;
    a.homeX = 2000;
    a.homeY = 2000;
  }
}

test('Predators chase and attack completely stationary players, halt running-in-place at strike range, respect spawn protection, and disengage outside deaggro range', () => {
  const room = new WorldRoom(20269961, null);
  const ctx = room.getRoomContext();
  const p = room.joinPlayer(makeAcct('pred-aggro-p1', 'StandingTarget')).player!;
  const cx = CONFIG.SPAWN_CENTER;
  const cy = CONFIG.SPAWN_CENTER;
  p.x = cx;
  p.y = cy;
  p.moveX = 0;
  p.moveY = 0;
  p.vx = 0;
  p.vy = 0;
  p.lastActiveTimedMoveAt = 0;
  p.spawnProtectedUntil = 0;

  const cases: ReadonlyArray<{
    kind: AnimalKind;
    phase: 'NIGHTTIME' | 'DAYTIME';
    startDist: number;
    preAggro?: boolean;
  }> = [
    { kind: 'wolf', phase: 'NIGHTTIME', startDist: 180 },
    { kind: 'lion', phase: 'DAYTIME', startDist: 180 },
    { kind: 'tiger', phase: 'DAYTIME', startDist: 180 },
    { kind: 'panther', phase: 'NIGHTTIME', startDist: 180 },
    { kind: 'crocodile', phase: 'DAYTIME', startDist: 160 },
    { kind: 'cobra', phase: 'DAYTIME', startDist: 150 },
    { kind: 'polar_bear', phase: 'DAYTIME', startDist: 180 },
    { kind: 'wolverine', phase: 'DAYTIME', startDist: 160 },
    { kind: 'bear', phase: 'DAYTIME', startDist: 160, preAggro: true }
  ];

  const t0 = Date.now();
  for (const tc of cases) {
    const a = room.animalService.animals.find((ent) => ent.kind === tc.kind)!;
    assert.ok(a, `Expected species ${tc.kind}`);
    isolateAnimalsAwayFrom(room, a.id);

    a.isDead = false;
    a.isHiddenByCycle = false;
    a.fleeUntil = 0;
    a.hp = a.maxHp;
    a.kbVx = 0;
    a.kbVy = 0;
    a.x = cx - tc.startDist;
    a.y = cy;
    a.homeX = cx;
    a.homeY = cy;
    a.homeRadius = 350;
    a.aggroTargetId = tc.preAggro ? p.id : null;
    a.grabTargetPlayerId = null;
    a.grabTargetAnimalId = null;
    a.grabCooldownUntil = t0 + 60_000;
    a.lionSneakReady = false;
    a.lionSpotted = true;
    a.isTreeClimbing = false;
    a.isAirborne = false;
    a.isMoving = false;
    a.lastDamagedAt = 0;
    a.nextAttackAt = 0;
    p.grabbedByAnimalId = null;
    p.spawnProtectedUntil = 0;
    p.hp = 100;

    // 1. Spawn-protected stationary player must not be targeted
    p.spawnProtectedUntil = t0 + 10_000;
    a.aggroTargetId = null;
    room.animalService.step(0.05, t0, [p], {
      dayPhase: tc.phase,
      playersById: ctx.playersById,
      callbacks: { onPredatorAttackPlayer: (_pred, victim, dmg) => { victim.hp -= dmg; } }
    });
    assert.equal(a.aggroTargetId, null, `${tc.kind} must ignore spawn-protected player`);

    // 2. Unprotected stationary player MUST be chased actively
    p.spawnProtectedUntil = 0;
    if (tc.preAggro) a.aggroTargetId = p.id;
    const distBefore = Math.hypot(p.x - a.x, p.y - a.y);
    room.animalService.step(0.1, t0 + 100, [p], {
      dayPhase: tc.phase,
      playersById: ctx.playersById,
      callbacks: { onPredatorAttackPlayer: (_pred, victim, dmg) => { victim.hp -= dmg; } }
    });
    const distAfter = Math.hypot(p.x - a.x, p.y - a.y);
    assert.equal(a.aggroTargetId, p.id, `${tc.kind} must aggro onto stationary player`);
    assert.equal(a.isMoving, true, `${tc.kind} must run toward stationary player`);
    assert.ok(distAfter < distBefore, `${tc.kind} must move closer to stationary player (${distAfter} < ${distBefore})`);

    // 3. Inside melee strike range: strikes stationary player & stops running in place
    a.x = p.x - (a.radius + 14);
    a.y = p.y;
    a.nextAttackAt = 0;
    let strikes = 0;
    room.animalService.step(0.05, t0 + 200, [p], {
      dayPhase: tc.phase,
      playersById: ctx.playersById,
      callbacks: {
        onPredatorAttackPlayer: (_pred, victim, dmg) => {
          strikes += 1;
          victim.hp -= dmg;
        }
      }
    });
    assert.equal(strikes, 1, `${tc.kind} must attack stationary player in strike range`);
    assert.equal(a.isMoving, false, `${tc.kind} must halt running in place at strike range`);

    // 4. Beyond deaggro range: disengages cleanly
    a.x = cx - 950;
    a.y = cy;
    a.homeX = a.x;
    a.homeY = a.y;
    a.aggroTargetId = p.id;
    a.lastDamagedAt = 0;
    room.animalService.step(0.05, t0 + 300, [p], {
      dayPhase: tc.phase,
      playersById: ctx.playersById,
      callbacks: { onPredatorAttackPlayer: () => {} }
    });
    assert.equal(a.aggroTargetId, null, `${tc.kind} must disengage when target leaves deaggro range`);
    assert.equal(a.isMoving, false, `${tc.kind} must stop chasing after disengage`);
  }
});

test('Bow shots provoke Crocodile and all predators to retaliate instead of fleeing, while passive prey still flees', () => {
  const room = new WorldRoom(20269962, null);
  const ctx = room.getRoomContext();
  const shooter = room.joinPlayer(makeAcct('bow-retal-p1', 'Archer')).player!;
  const cx = CONFIG.SPAWN_CENTER;
  const cy = CONFIG.SPAWN_CENTER;
  shooter.x = cx;
  shooter.y = cy;
  shooter.moveX = 0;
  shooter.moveY = 0;
  shooter.vx = 0;
  shooter.vy = 0;
  shooter.spawnProtectedUntil = 0;
  shooter.inventory[0] = { itemId: 'wooden_bow', count: 1 };
  shooter.inventory[1] = { itemId: 'arrow', count: 32 };
  shooter.activeSlot = 0;

  // Helper that fires a real wooden_bow arrow straight at `animal` and steps ProjectileService until impact
  const fireBowArrowAt = (targetId: number, tx: number, ty: number, ts: number) => {
    const target = ctx.animalService.animalsById.get(targetId)!;
    // Sync spatial grid after test-side coordinate teleports without advancing AI
    ctx.animalService.step(0, ts, [], {
      dayPhase: target.kind === 'wolf' || target.kind === 'panther' ? 'NIGHTTIME' : 'DAYTIME'
    });
    shooter.angle = Math.atan2(ty - shooter.y, tx - shooter.x);
    shooter.bowReloadUntil = 0;
    shooter.bowChargeStartedAt = 0;
    ctx.projectileService.arrows.clear();
    assert.equal(handleBowActionCore(ctx, shooter.id, 'start', shooter.angle, ts).ok, true);
    assert.equal(handleBowActionCore(ctx, shooter.id, 'release', shooter.angle, ts + 250).ok, true);
    const arrow = Array.from(ctx.projectileService.arrows.values())[0];
    assert.ok(arrow, 'Expected arrow projectile');
    // Position arrow right before target for deterministic impact without stray obstacle hits
    arrow.x = target.x - Math.cos(arrow.angle) * (target.radius + 8);
    arrow.y = target.y - Math.sin(arrow.angle) * (target.radius + 8);
    ctx.projectileService.step(ctx, 0.05, ts + 300);
  };

  let now = Date.now();

  // 1. Crocodile shot from 340px away (outside ambient 260px and outside homeRadius + 110) must NOT flee and MUST charge shooter
  const croc = room.animalService.animals.find((a) => a.kind === 'crocodile')!;
  assert.ok(croc, 'Expected Crocodile');
  isolateAnimalsAwayFrom(room, croc.id);
  croc.isDead = false;
  croc.isHiddenByCycle = false;
  croc.hp = croc.maxHp;
  croc.fleeUntil = 0;
  croc.kbVx = 0;
  croc.kbVy = 0;
  croc.homeX = cx + 340;
  croc.homeY = cy;
  croc.homeRadius = 120;
  croc.x = cx + 340;
  croc.y = cy;
  croc.aggroTargetId = null;
  croc.grabTargetPlayerId = null;
  croc.grabTargetAnimalId = null;
  croc.grabCooldownUntil = now + 60_000;

  fireBowArrowAt(croc.id, croc.x, croc.y, now);
  now += 350;
  assert.equal(croc.fleeUntil, 0, 'Crocodile hit by arrow must NOT enter flee state');
  assert.equal(croc.aggroTargetId, shooter.id, 'Crocodile hit by arrow must aggro onto shooter');
  assert.ok(croc.hp < croc.maxHp, 'Arrow must deal damage to Crocodile');

  const crocDistBefore = Math.hypot(croc.x - shooter.x, croc.y - shooter.y);
  croc.kbVx = 0;
  croc.kbVy = 0;
  room.animalService.step(0.15, now, [shooter], {
    dayPhase: 'DAYTIME',
    playersById: ctx.playersById,
    callbacks: { onPredatorAttackPlayer: () => {} }
  });
  const crocDistAfter = Math.hypot(croc.x - shooter.x, croc.y - shooter.y);
  assert.ok(crocDistAfter < crocDistBefore, `Provoked Crocodile must charge shooter (${crocDistAfter} < ${crocDistBefore})`);

  // 2. Crocodile sniped from 850px away must NOT flee away either
  croc.hp = croc.maxHp;
  croc.fleeUntil = 0;
  croc.x = cx + 850;
  croc.y = cy;
  croc.homeX = cx + 850;
  croc.homeY = cy;
  croc.homeRadius = 120;
  croc.aggroTargetId = null;
  fireBowArrowAt(croc.id, croc.x, croc.y, now);
  now += 350;
  assert.equal(croc.fleeUntil, 0, 'Far-sniped Crocodile must never flee scared');
  assert.equal(croc.aggroTargetId, shooter.id, 'Far-sniped Crocodile must target shooter');
  croc.kbVx = 0;
  croc.kbVy = 0;
  const farDistBefore = Math.hypot(croc.x - shooter.x, croc.y - shooter.y);
  room.animalService.step(0.15, now, [shooter], {
    dayPhase: 'DAYTIME',
    playersById: ctx.playersById,
    callbacks: { onPredatorAttackPlayer: () => {} }
  });
  const farDistAfter = Math.hypot(croc.x - shooter.x, croc.y - shooter.y);
  assert.ok(farDistAfter <= farDistBefore, 'Far-sniped Crocodile must close in or hold ground, never retreat');

  // 3. All retaliatory predator kinds retaliate on arrow hit without fleeing (and break stealth on big cats)
  const retaliatoryKinds: readonly AnimalKind[] = [
    'wolf', 'lion', 'tiger', 'panther', 'cobra', 'bear', 'polar_bear', 'snow_leopard', 'wolverine', 'walrus'
  ];
  for (const kind of retaliatoryKinds) {
    const a = room.animalService.animals.find((ent) => ent.kind === kind)!;
    assert.ok(a, `Expected species ${kind}`);
    isolateAnimalsAwayFrom(room, a.id);
    a.isDead = false;
    a.isHiddenByCycle = false;
    a.hp = a.maxHp;
    a.fleeUntil = 0;
    a.aggroTargetId = null;
    a.lionSneakReady = true;
    a.lionSpotted = false;
    a.x = cx + 220;
    a.y = cy;
    a.homeX = a.x;
    a.homeY = a.y;
    a.kbVx = 0;
    a.kbVy = 0;

    fireBowArrowAt(a.id, a.x, a.y, now);
    now += 350;
    assert.equal(a.fleeUntil, 0, `${kind} must NOT flee when hit by bow arrow`);
    assert.equal(a.aggroTargetId, shooter.id, `${kind} must aggro onto bow shooter`);
    if (kind === 'lion' || kind === 'tiger' || kind === 'panther') {
      assert.equal(a.lionSneakReady, false, `${kind} stealth must break when hit by bow arrow`);
      assert.equal(a.lionSpotted, true, `${kind} must be marked spotted when hit by bow arrow`);
    }
  }

  // 4. Passive Cow still flees when hit by bow arrow
  const cow = room.animalService.animals.find((a) => a.kind === 'cow')!;
  assert.ok(cow, 'Expected passive Cow');
  isolateAnimalsAwayFrom(room, cow.id);
  cow.isDead = false;
  cow.hp = cow.maxHp;
  cow.fleeUntil = 0;
  cow.x = cx + 200;
  cow.y = cy;
  cow.homeX = cow.x;
  cow.homeY = cow.y;
  fireBowArrowAt(cow.id, cow.x, cow.y, now);
  now += 350;
  assert.ok(cow.fleeUntil > now, 'Passive Cow must still flee when hit by an arrow');

  // 5. Non-lethal Barrett/Tank/Viper/Limitless damage helper also provokes Crocodile without fleeing
  croc.isDead = false;
  croc.hp = croc.maxHp;
  croc.fleeUntil = 0;
  croc.aggroTargetId = null;
  croc.lastDamagedAt = 0;
  const hitApplied = applyLimitlessDamageToAnimal({
    ctx,
    actor: shooter,
    animal: croc,
    damage: 25,
    kbVx: 200,
    kbVy: 0,
    weaponId: 'barrett_m82a1',
    now: now + 500
  });
  assert.equal(hitApplied, true);
  assert.equal(croc.fleeUntil, 0, 'Crocodile hit via applyLimitlessDamageToAnimal must NOT flee');
  assert.equal(croc.aggroTargetId, shooter.id, 'Crocodile hit via applyLimitlessDamageToAnimal must aggro shooter');
  assert.ok(ANIMAL_FLEE_DURATION_MS === 4000);
});
