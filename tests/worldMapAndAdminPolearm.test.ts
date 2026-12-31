import { advanceStarshot, type Starshot } from '../src/world/handlers/admin/PolearmTargeting.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFIG } from '../src/config/index.js';
import { getItemDef } from '../src/data/items/index.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import { POLEARM_COMBO_SPECS, castPolearm, stepPolearmPowers } from '../src/world/handlers/admin/AdminPolearmHandler.js';

function createTestRoom() {
  const room = new WorldRoom(20261203, null);
  const playerEvents: Array<{ playerId: string; payload: Record<string, unknown> }> = [];
  const proximityEvents: Array<{ recipients: string[]; payload: Record<string, unknown> }> = [];
  const rosterEvents: Array<Record<string, unknown>> = [];

  room.setCallbacks({
    onBinarySnapshot: () => {},
    onPlayerEvent: (playerId, payload) => playerEvents.push({ playerId, payload }),
    onProximityEvent: (recipients, payload) => proximityEvents.push({ recipients, payload }),
    onRosterEvent: (payload) => rosterEvents.push(payload)
  });

  return { room, playerEvents, proximityEvents, rosterEvents };
}

test('Phase 17: Craftable World Map requires 10 paper + 15 feather and syncs ONLY same-Tribe online positions', () => {
  const { room, proximityEvents } = createTestRoom();
  const def = getItemDef('world_map');
  assert.ok(def, 'world_map catalog entry must exist');
  assert.equal(def.category, 'Gear');
  assert.equal(def.maxStack, 1);
  assert.deepEqual(def.recipe?.costs, [
    { itemId: 'paper', count: 10 },
    { itemId: 'feather', count: 15 }
  ]);

  const p1 = room.joinPlayer({
    id: 'u-map-1',
    username: 'Navigator',
    elo: 1200,
    isAdmin: false,
    isBanned: false
  }).player!;
  const p2 = room.joinPlayer({
    id: 'u-map-2',
    username: 'AllyScout',
    elo: 1200,
    isAdmin: false,
    isBanned: false
  }).player!;
  const outsider = room.joinPlayer({
    id: 'u-map-3',
    username: 'EnemyPirate',
    elo: 1200,
    isAdmin: false,
    isBanned: false
  }).player!;

  // Give exact crafting materials and craft world_map
  p1.inventory[0] = { itemId: 'paper', count: 10 };
  p1.inventory[1] = { itemId: 'feather', count: 15 };
  const craftRes = room.handleCraftItem(p1.id, 'world_map');
  assert.equal(craftRes.ok, true);
  assert.equal(p1.inventory[0]?.itemId, 'world_map');
  assert.equal(p1.inventory[0]?.count, 1);

  // Create Tribe with p1 & p2, leaving outsider outside
  const createRes = room.handleCreateTribe(p1.id, 'Navigators', 'NAVI', 'public');
  assert.equal(createRes.ok, true);
  const joinRes = room.handleJoinTribe(p2.id, createRes.tribe!.id);
  assert.equal(joinRes.ok, true);

  p1.x = CONFIG.SPAWN_CENTER + 40;
  p1.y = CONFIG.SPAWN_CENTER + 40;
  p2.x = CONFIG.SPAWN_CENTER + 45000;
  p2.y = CONFIG.SPAWN_CENTER - 32000;
  outsider.x = CONFIG.SPAWN_CENTER - 12000;
  outsider.y = CONFIG.SPAWN_CENTER + 22000;

  proximityEvents.length = 0;
  // Advance 20 ticks (1 Hz broadcast cycle)
  for (let i = 0; i < 20; i++) {
    room.stepSimulation(0.05);
  }

  const tribeSync = proximityEvents.find((e) => e.payload.type === 'TRIBE_POSITIONS_SYNC');
  assert.ok(tribeSync, 'Tribe members must receive TRIBE_POSITIONS_SYNC');
  assert.ok(tribeSync!.recipients.includes(p1.id));
  assert.ok(tribeSync!.recipients.includes(p2.id));
  assert.ok(!tribeSync!.recipients.includes(outsider.id), 'Outsider must NOT receive Tribe sync');
  const members = tribeSync!.payload.members as Array<{ shortId: number; username: string }>;
  assert.equal(members.length, 2, 'Sync must include only the 2 online Tribe members');
  assert.ok(members.some((m) => m.shortId === p1.shortId));
  assert.ok(members.some((m) => m.shortId === p2.shortId));
  assert.ok(!members.some((m) => m.shortId === outsider.shortId), 'Outsiders must NEVER appear');
});

test('Phase 17: Admin Cryo Polearm enforces per-admin SQL grant, strict animation lock, N1-N5 boosted damage, and zero death leak', () => {
  const { room, proximityEvents, rosterEvents } = createTestRoom();

  const regularUser = room.joinPlayer({
    id: 'u-normal',
    username: 'Regular',
    elo: 1200,
    isAdmin: false,
    hasFrostPolearm: false,
    isBanned: false
  }).player!;

  const ungrantedAdmin = room.joinPlayer({
    id: 'u-admin-nogrant',
    username: 'OtherAdmin',
    elo: 1200,
    isAdmin: true,
    hasFrostPolearm: false,
    isBanned: false
  }).player!;

  const grantedAdmin = room.joinPlayer({
    id: 'u-admin-tsaritsa',
    username: 'Sovereign',
    elo: 1200,
    isAdmin: true,
    hasFrostPolearm: true,
    isBanned: false
  }).player!;

  const dummyTarget = room.joinPlayer({
    id: 'u-dummy',
    username: 'TargetDummy',
    elo: 1200,
    isAdmin: false,
    isBanned: false
  }).player!;

  // 1. Strict Double-Gate: regular users AND ungranted admins are rejected
  assert.equal(room.handleToggleAdminPolearm(regularUser.id, true).ok, false);
  assert.equal(room.handleToggleAdminPolearm(ungrantedAdmin.id, true).ok, false);

  // 2. Granted Admin can toggle stance on
  const toggleOn = room.handleToggleAdminPolearm(grantedAdmin.id, true);
  assert.equal(toggleOn.ok, true);
  assert.equal(toggleOn.active, true);
  assert.ok(
    rosterEvents.some(
      (e) =>
        e.type === 'PLAYER_POLEARM_STANCE' &&
        e.shortId === grantedAdmin.shortId &&
        e.active === true
    )
  );

  // Place grantedAdmin right next to dummyTarget (clear spawn protection)
  grantedAdmin.x = CONFIG.SPAWN_CENTER;
  grantedAdmin.y = CONFIG.SPAWN_CENTER;
  dummyTarget.x = CONFIG.SPAWN_CENTER + 100;
  dummyTarget.y = CONFIG.SPAWN_CENTER;
  grantedAdmin.spawnProtectedUntil = 0;
  dummyTarget.spawnProtectedUntil = 0;

  // 3. Execute N1 and verify strict animation-completion lock blocks early re-attack
  const n1 = room.handleSwing(grantedAdmin.id, 0);
  assert.equal(n1.ok, true);
  assert.equal(n1.toolId, 'admin_frost_polearm');
  assert.equal(n1.durationMs, POLEARM_COMBO_SPECS[1].durationMs);
  assert.equal(dummyTarget.hp, 100, 'No damage before the thrust makes contact');
  stepPolearmPowers(room.getRoomContext(), grantedAdmin.lastSwingAt + 125);
  assert.equal(dummyTarget.hp, 100 - POLEARM_COMBO_SPECS[1].totalDmg);

  const earlySpam = room.handleSwing(grantedAdmin.id, 0);
  assert.equal(earlySpam.ok, false, 'Must block attack before N1 animation finishes');

  // Verify POLEARM_COMBO_FX event emitted for stage 1
  assert.ok(
    proximityEvents.some(
      (e) =>
        e.payload.type === 'POLEARM_COMBO_FX' &&
        e.payload.attackerShortId === grantedAdmin.shortId &&
        e.payload.stage === 1
    )
  );

  // 4. Advance past N1 lock & confirm N2 triggers boosted 60 DMG
  grantedAdmin.swingUntil = Date.now() - 5;
  dummyTarget.lastDamagedAt = 0;
  dummyTarget.hp = 100;
  const n2 = room.handleSwing(grantedAdmin.id, 0);
  assert.equal(n2.ok, true);
  assert.equal(n2.durationMs, POLEARM_COMBO_SPECS[2].durationMs);
  stepPolearmPowers(room.getRoomContext(), grantedAdmin.lastSwingAt + 110);
  assert.equal(dummyTarget.hp, 70);
  stepPolearmPowers(room.getRoomContext(), grantedAdmin.lastSwingAt + 360);
  assert.equal(dummyTarget.hp, 100 - POLEARM_COMBO_SPECS[2].totalDmg);

  // 5. Verify zero ground-drop leak when grantedAdmin dies
  room.groundDrops.clear();
  grantedAdmin.inventory.fill(null);
  room.combatService.handlePlayerDeath(grantedAdmin, dummyTarget, 'Test death', {
    onSpawnDrop: (itemId, count, ox, oy) => {
      room.groundDrops.set(room.groundDrops.size + 1, {
        id: room.groundDrops.size + 1,
        itemId,
        count,
        x: ox,
        y: oy,
        originX: ox,
        originY: oy,
        spawnedAt: Date.now()
      });
    },
    onBroadcastProximityEvent: () => {},
    onBroadcastGlobalEvent: () => {},
    onSendPlayerEvent: () => {},
    onSyncInventory: () => {}
  });
  assert.equal(grantedAdmin.polearmStanceActive, false);
  assert.equal(room.groundDrops.size, 0, 'Admin polearm must NEVER drop on ground on death');
});

test('Snowguard follows the player, pulses twice, then gains a third pulse and twenty extra seconds', () => {
  const { room, proximityEvents } = createTestRoom();
  const ctx = room.getRoomContext();
  const join = (name: string, admin: boolean) => room.joinPlayer({
    id: name, username: name, elo: 1200, isAdmin: admin, hasFrostPolearm: admin, isBanned: false
  }).player!;
  const p = join('Caster', true);
  const target = join('Sparring', false);
  const start = Date.now();
  p.x = p.y = target.y = CONFIG.SPAWN_CENTER;
  target.x = p.x + 460;
  target.spawnProtectedUntil = p.spawnProtectedUntil = 0;
  assert.equal(castPolearm(ctx, p.id, 'guard', 0, start), false);
  assert.ok(room.handleToggleAdminPolearm(p.id, true).ok);
  assert.equal(castPolearm(ctx, target.id, 'guard', 0, start), false);
  assert.ok(castPolearm(ctx, p.id, 'guard', 0, start));
  stepPolearmPowers(ctx, start + 125);
  assert.equal(target.hp, 100);
  p.x += 340;
  for (const t of [2000, 2230, 2460]) stepPolearmPowers(ctx, start + t);
  assert.equal(target.hp, 76);
  assert.ok(castPolearm(ctx, p.id, 'burst', 0, start + 2600));
  assert.equal(castPolearm(ctx, p.id, 'burst', 0, start + 2700), false);
  assert.equal(proximityEvents.find(e => e.payload.action === 'garden')?.payload.remaining, 37400);
  target.x += 500;
  stepPolearmPowers(ctx, start + 3340);
  target.x -= 500;
  for (const t of [4000, 4230, 4460]) stepPolearmPowers(ctx, start + t);
  assert.equal(target.hp, 40);
  p.hasFrostPolearm = false;
  stepPolearmPowers(ctx, start + 6000);
  assert.equal(target.hp, 40);
});

test('Winterfall unlocks three consecutive basic attacks without recasting the skill', t => {
  const { room, proximityEvents } = createTestRoom();
  const ctx = room.getRoomContext();
  const p = room.joinPlayer({ id: 'Lance', username: 'Lance', elo: 1200,
    isAdmin: true, hasFrostPolearm: true, isBanned: false }).player!;
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  assert.ok(room.handleToggleAdminPolearm(p.id, true).ok);
  assert.equal(castPolearm(ctx, p.id, 'burst', 0), false);
  assert.ok(castPolearm(ctx, p.id, 'lance', 0));
  now += 300;
  assert.ok(castPolearm(ctx, p.id, 'burst', 0));
  now += 1500;
  stepPolearmPowers(ctx, now);
  for (const ms of [380, 510, 420, 740, 830, 740, 445, 1020]) {
    const hit = room.handleSwing(p.id, 0);
    assert.equal(hit.durationMs, ms);
    assert.equal(room.handleSwing(p.id, 0).ok, false);
    now += ms;
    stepPolearmPowers(ctx, now);
  }
  assert.deepEqual(proximityEvents.filter(e => e.payload.type === 'POLEARM_POWER')
    .map(e => e.payload.action).slice(-4), ['ready', 'flurry', 'backcut', 'starshot']);
  assert.equal(room.handleSwing(p.id, 0).durationMs, 380);
});

test('All ten contacts clear damage immunity and retain the full polearm damage budget', t => {
  const { room, proximityEvents } = createTestRoom();
  const ctx = room.getRoomContext();
  const p = room.joinPlayer({ id: 'quick', username: 'Quick', elo: 1200,
    isAdmin: true, hasFrostPolearm: true, isBanned: false }).player!;
  const target = room.joinPlayer({ id: 'tough', username: 'Tough', elo: 1200, isAdmin: false, isBanned: false }).player!;
  p.x = p.y = target.y = CONFIG.SPAWN_CENTER;
  target.x = p.x + 100;
  p.spawnProtectedUntil = target.spawnProtectedUntil = 0;
  target.hp = target.maxHp = 1000;
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  assert.ok(room.handleToggleAdminPolearm(p.id, true).ok);
  for (const duration of [380, 510, 420, 740, 830]) {
    const attack = room.handleSwing(p.id, 0);
    assert.equal(attack.durationMs, duration);
    for (let elapsed = 0; elapsed < duration; elapsed += 25) stepPolearmPowers(ctx, now + elapsed);
    now += duration;
  }
  assert.deepEqual(proximityEvents.filter(e => e.payload.type === 'PLAYER_HIT').map(e => e.payload.damage),
    [36, 30, 30, 56, 28, 28, 28, 38, 38, 38]);
  assert.equal(target.hp, 650);
});

test('Snowguard locks the five closest players and animals together for the whole volley', t => {
  const { room, proximityEvents } = createTestRoom();
  const ctx = room.getRoomContext();
  const now = Date.now();
  const join = (id: string, admin = false) => room.joinPlayer({ id, username: id, elo: 1200,
    isAdmin: admin, hasFrostPolearm: admin, isBanned: false }).player!;
  const p = join('Crown', true);
  p.x = p.y = CONFIG.SPAWN_CENTER;
  assert.ok(room.handleToggleAdminPolearm(p.id, true).ok);
  const players = Array.from({length: 6}, (_, i) => {
    const target = join('Target' + i);
    target.x = p.x + 80 + i * 20;
    target.y = p.y;
    target.spawnProtectedUntil = 0;
    return target;
  });
  const animals = [0,1].map(i => ({ ...ctx.animalService.animals[i], id: 80000+i, kind: 'cow' as const,
    x: p.x - 50 - i * 10, y: p.y, radius: 20, isDead: false, isHiddenByCycle: false, hp: 300, maxHp: 300,
    lastDamagedAt: 0 }));
  t.mock.method(ctx.animalService, 'queryNearby', () => animals);
  assert.ok(castPolearm(ctx, p.id, 'guard', 0, now));
  stepPolearmPowers(ctx, now + 125);
  stepPolearmPowers(ctx, now + 1600);
  const marks = proximityEvents.filter(e => e.payload.type === 'FROST_TARGETS').at(-1)!.payload.marks as { key: string }[];
  assert.deepEqual(marks.map(m => m.key), ['a80000', 'a80001', ...players.slice(0,3).map(a => 'p'+a.shortId)]);
  players[5].x = p.x + 10;
  for (const ms of [2000,2230]) stepPolearmPowers(ctx, now + ms);
  assert.deepEqual(players.map(a => a.hp), [52,52,52,100,100,100]);
  assert.deepEqual(animals.map(a => a.hp), [252,252]);
});

test('Starshot uses release aim, travels independently and detonates at the first collision', t => {
  const { room } = createTestRoom();
  const ctx = room.getRoomContext();
  t.mock.method(ctx.animalService, 'queryNearby', () => []);
  const p = room.joinPlayer({ id: 'Archer', username: 'Archer', elo: 1200, isAdmin: true,
    hasFrostPolearm: true, isBanned: false }).player!;
  const enemy = room.joinPlayer({ id: 'Enemy', username: 'Enemy', elo: 1200 }).player!;
  p.x = p.y = enemy.x = CONFIG.SPAWN_CENTER;
  enemy.y = p.y + 600;
  p.spawnProtectedUntil = enemy.spawnProtectedUntil = 0;
  const fireAt = Date.now() + 745;
  const shot: Starshot = {fireAt, angle: 0, travelled: 0};
  const events: Record<string,unknown>[] = [];
  const tick = (ms: number) => advanceStarshot(ctx, p, shot, fireAt + ms, e => events.push(e));
  assert.equal(tick(-10), false);
  assert.equal(events.length, 0);
  p.angle = Math.PI / 2;
  assert.equal(tick(0), false);
  p.angle = -Math.PI / 2;
  p.x += 500;
  assert.equal(tick(200), false);
  assert.equal(enemy.hp, 100);
  assert.equal(tick(500), true);
  assert.equal(enemy.hp, 4);
  assert.deepEqual(events.map(e => e.type), ['STARSHOT_RELEASE','STARSHOT_IMPACT']);
  assert.equal(events[1].x, enemy.x);
  assert.ok(Math.abs(Number(events[1].y) - enemy.y) < 60);
});
