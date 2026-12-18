import { describe, it } from 'node:test';
import assert from 'node:assert';
import { BARE_HANDS_DEF, getItemDef } from '../src/data/items/index.js';
import type { PlayerProfileData } from '../src/models/types.js';
import { BINARY_PACKET_ANIMALS, COW_LEATHER_DROP_CHANCE } from '../src/world/AnimalService.js';
import { WorldRoom } from '../src/world/WorldRoom.js';

const makeProfile = (id: string, username: string): PlayerProfileData => ({
  id,
  username,
  elo: 1200,
  earnedTitle: null,
  isAdmin: false,
  isBanned: false
});

describe('Phase 10: Harvesting Forgiveness, Jitter-Safe Swings, 20Hz Responsive Wildlife & 60% Cow Leather', () => {
  it('should allow up to 45ms network jitter on server swing cooldown while still blocking speed-hack swings', () => {
    const room = new WorldRoom(20261122);
    const p = room.joinPlayer(makeProfile('p10-jitter', 'JitterTester')).player!;
    const swordDef = getItemDef('wooden_sword')!;
    const cd = swordDef.combat!.cooldownMs; // 380ms
    p.inventory[0] = { itemId: 'wooden_sword', count: 1 };
    p.activeSlot = 0;

    // Initial swing succeeds
    p.lastSwingAt = 0;
    assert.strictEqual(room.handleSwing('p10-jitter', 0).ok, true);

    // Swing arriving 30ms early (network jitter) must be accepted
    p.lastSwingAt = Date.now() - (cd - 30);
    assert.strictEqual(room.handleSwing('p10-jitter', 0).ok, true);

    // Rapid speed-hack swing arriving 120ms early must be rejected
    p.lastSwingAt = Date.now() - (cd - 120);
    assert.strictEqual(room.handleSwing('p10-jitter', 0).ok, false);
  });

  it('should harvest trees and bushes reliably with Bare Hands (reach 82) and across 512px spatial cell edges', () => {
    assert.strictEqual(BARE_HANDS_DEF.combat?.reach, 82);
    const room = new WorldRoom(20261122);
    const p = room.joinPlayer(makeProfile('p10-harvest', 'FirstJoiner')).player!;

    // Test Bare Hands tree hit at comfortable edge distance (trunkRadius + 82)
    const tree = room.world.trees[0];
    p.x = tree.x - (tree.trunkRadius + 82);
    p.y = tree.y;
    p.lastSwingAt = 0;
    const hpBeforeTree = tree.hp;
    assert.strictEqual(room.handleSwing('p10-harvest', 0).ok, true);
    assert.strictEqual(tree.hp, hpBeforeTree - BARE_HANDS_DEF.combat!.treeDmg);

    // Test Wooden Spear hit on a bush positioned near a 512px cell boundary
    const spearDef = getItemDef('wooden_spear')!;
    p.inventory[0] = { itemId: 'wooden_spear', count: 1 };
    p.activeSlot = 0;
    const borderBush =
      room.world.bushes.find((b) => {
        if (b.kind === 12 || !(b.x % 512 < 140 || b.x % 512 > 372)) return false;
        const ds = b.x % 512 < 256 ? -1 : 1;
        const sx = b.x + ds * (spearDef.combat!.reach + b.radius - 6);
        const sy = b.y;
        const distTarget = Math.hypot(b.x - sx, b.y - sy);
        return !room.world.bushes.some(
          (other) => other.id !== b.id && Math.hypot(other.x - sx, other.y - sy) < distTarget
        );
      }) || room.world.bushes[0];
    const dirSign = borderBush.x % 512 < 256 ? -1 : 1;
    p.x = borderBush.x + dirSign * (spearDef.combat!.reach + borderBush.radius - 6);
    p.y = borderBush.y;
    const aimAngle = Math.atan2(borderBush.y - p.y, borderBush.x - p.x);
    p.lastSwingAt = 0;
    const hpBeforeBush = borderBush.hp;
    assert.strictEqual(room.handleSwing('p10-harvest', aimAngle).ok, true);
    assert.strictEqual(borderBush.hp, hpBeforeBush - spearDef.combat!.bushDmg);
  });

  it('should apply 220ms animal hit-stagger pause, point-blank overlap hits, and 20Hz animal snapshots', () => {
    const room = new WorldRoom(20261122);
    const hunter = room.joinPlayer(makeProfile('p10-hunter', 'Hunter')).player!;
    const swordStats = getItemDef('wooden_sword')!.combat!;
    hunter.inventory[0] = { itemId: 'wooden_sword', count: 1 };
    hunter.activeSlot = 0;

    const chicken = room.animalService.animals.find((a) => a.kind === 'chicken')!;
    for (const other of room.animalService.animals) {
      if (other.id !== chicken.id && Math.hypot(other.x - hunter.x, other.y - hunter.y) < 180) {
        other.x += 600;
        other.y += 600;
      }
    }
    // Position chicken slightly to the side at point-blank overlap distance (dot ~ 0)
    chicken.x = hunter.x + 8;
    chicken.y = hunter.y + 34;
    chicken.wanderTargetX = chicken.x;
    chicken.wanderTargetY = chicken.y;
    const t0 = Date.now();
    chicken.wanderWaitUntil = t0 + 10000;
    room.animalService.step(0.05, t0 - 50, [hunter]);

    hunter.angle = 0; // Facing +X while chicken is overlapping slightly below
    const hits = room.animalService.resolveMeleeAnimalHits(
      hunter,
      'wooden_sword',
      swordStats,
      {
        onSpawnDrop: () => {},
        onBroadcastProximityEvent: () => {}
      },
      t0
    );
    assert.strictEqual(hits, 1, 'Point-blank overlapping chicken should be hit reliably');

    // During first 100ms after hit (<220ms stagger), animal should move only from modest knockback (<25px), NOT 50px+
    const xAfterHit = chicken.x;
    const yAfterHit = chicken.y;
    room.animalService.step(0.1, t0 + 100, [hunter]);
    const staggerDist = Math.hypot(chicken.x - xAfterHit, chicken.y - yAfterHit);
    assert.ok(
      staggerDist < 24,
      `Hit-stagger distance over 100ms should stay restrained (got ${staggerDist.toFixed(1)}px)`
    );

    // Verify 20Hz animal snapshots stream on EVERY simulation tick (both odd and even ticks)
    let animalPackets = 0;
    room.setCallbacks({
      onBinarySnapshot: (pid, frame) => {
        if (pid === 'p10-hunter' && frame.readUInt8(0) === BINARY_PACKET_ANIMALS) {
          animalPackets += 1;
        }
      },
      onRosterEvent: () => {}
    });
    room.stepSimulation(0.05);
    room.stepSimulation(0.05);
    assert.strictEqual(animalPackets, 2, 'Animal snapshots must broadcast every tick at 20Hz');
  });

  it('should drop Cow Leather at 60% probability (0.55 drops leather, 0.65 does not)', () => {
    assert.strictEqual(COW_LEATHER_DROP_CHANCE, 0.6);
    const room = new WorldRoom(20261122);
    const hunter = room.joinPlayer(makeProfile('p10-cow', 'CowHunter')).player!;
    const swordStats = getItemDef('wooden_sword')!.combat!;
    const cows = room.animalService.animals.filter((a) => a.kind === 'cow');
    assert.ok(cows.length >= 2);

    const testKillWithRoll = (cowIdx: number, roll: number): boolean => {
      const cow = cows[cowIdx];
      cow.hp = 10;
      cow.isDead = false;
      cow.lastDamagedAt = 0;
      cow.x = hunter.x + 48;
      cow.y = hunter.y;
      cow.wanderTargetX = cow.x;
      cow.wanderTargetY = cow.y;
      const now = Date.now() + cowIdx * 1000;
      cow.wanderWaitUntil = now + 10000;
      hunter.angle = 0;
      room.animalService.step(0.01, now - 10, [hunter]);

      const drops: string[] = [];
      room.animalService.resolveMeleeAnimalHits(
        hunter,
        'wooden_sword',
        swordStats,
        {
          onSpawnDrop: (itemId) => drops.push(itemId),
          onBroadcastProximityEvent: () => {}
        },
        now,
        roll
      );
      return drops.includes('leather');
    };

    assert.strictEqual(testKillWithRoll(0, 0.55), true, 'Roll 0.55 (< 0.60) must drop Cow Leather');
    assert.strictEqual(testKillWithRoll(1, 0.65), false, 'Roll 0.65 (>= 0.60) must not drop Cow Leather');
  });

  it('should not hit chasing predators from far away or sideways outside real melee reach', () => {
    const room = new WorldRoom(20261122);
    const runner = room.joinPlayer(makeProfile('wolf-kite-runner', 'Runner')).player!;
    const bareStats = BARE_HANDS_DEF.combat!;
    const swordStats = getItemDef('wooden_sword')!.combat!;
    const wolf = room.animalService.animals.find((a) => a.kind === 'wolf')!;
    assert.ok(wolf, 'Expected a wolf in world');

    // Clear any bystander animals around runner
    for (const other of room.animalService.animals) {
      if (other.id !== wolf.id && Math.hypot(other.x - runner.x, other.y - runner.y) < 260) {
        other.x += 900;
        other.y += 900;
      }
    }

    const now = Date.now();
    wolf.isDead = false;
    wolf.isHiddenByCycle = false;
    wolf.isMoving = true;
    wolf.aggroTargetId = runner.id;
    wolf.lastDamagedAt = 0;

    // 1. Wolf chasing 112px away: bare hands (effectiveReach 52 + 29 = 81px) MUST NOT hit!
    wolf.x = runner.x + 112;
    wolf.y = runner.y;
    runner.angle = 0;
    room.animalService.syncAnimalCell(wolf);
    const farBareHits = room.animalService.resolveMeleeAnimalHits(
      runner,
      'bare_hands',
      bareStats,
      { onSpawnDrop: () => {}, onBroadcastProximityEvent: () => {} },
      now
    );
    assert.strictEqual(farBareHits, 0, 'Bare hands must not hit a chasing wolf 112px away');

    // 2. Wolf chasing 130px away: sword (effectiveReach 86 + 29 = 115px) MUST NOT hit!
    wolf.x = runner.x + 130;
    room.animalService.syncAnimalCell(wolf);
    const farSwordHits = room.animalService.resolveMeleeAnimalHits(
      runner,
      'wooden_sword',
      swordStats,
      { onSpawnDrop: () => {}, onBroadcastProximityEvent: () => {} },
      now + 500
    );
    assert.strictEqual(farSwordHits, 0, 'Sword must not hit a chasing wolf 130px away');

    // 3. Wolf 70px directly to the side (dot = 0): MUST NOT hit outside forward cone!
    wolf.x = runner.x;
    wolf.y = runner.y + 70;
    runner.angle = 0;
    room.animalService.syncAnimalCell(wolf);
    const sideHits = room.animalService.resolveMeleeAnimalHits(
      runner,
      'bare_hands',
      bareStats,
      { onSpawnDrop: () => {}, onBroadcastProximityEvent: () => {} },
      now + 1000
    );
    assert.strictEqual(sideHits, 0, 'Bare hands must not hit a wolf 70px to the side');

    // 4. Wolf 72px straight ahead: bare hands (<= 81px) MUST hit cleanly!
    wolf.x = runner.x + 72;
    wolf.y = runner.y;
    runner.angle = 0;
    room.animalService.syncAnimalCell(wolf);
    const closeHits = room.animalService.resolveMeleeAnimalHits(
      runner,
      'bare_hands',
      bareStats,
      { onSpawnDrop: () => {}, onBroadcastProximityEvent: () => {} },
      now + 1500
    );
    assert.strictEqual(closeHits, 1, 'Bare hands should connect cleanly when wolf is 72px ahead');
  });
});
