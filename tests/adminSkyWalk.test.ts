import assert from 'node:assert/strict';
import test from 'node:test';
import { tribeRushAuthService as auth } from '../src/services/AuthService.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import { stepActivePlayerMovementCore } from '../src/world/handlers/player/PlayerMovementStepHelper.js';
import { buildSavedPlayerWorldState } from '../src/world/handlers/player/SnapshotHandler.js';
import { SKY_WALK_GRANT, toggleSkyWalk, stepSkyWalk, skyWalkRoster } from '../src/world/handlers/admin/AdminSkyWalkHandler.js';
import { SkyWalkToggleSchema } from '../src/websocket/schemas.js';
import { dispatchClientMessage, type MessageRouterContext } from '../src/websocket/messageRouter.js';

test('Sky Walk requires a fresh admin grant and explicit boolean intent', async t => {
  const room = new WorldRoom(20261205, null);
  const ctx = room.getRoomContext();
  const profile = { id: 'sky-tester', isAdmin: true, canUseAdminCmds: true, hasFrostPolearm: true, username: 'SkyTester', elo: 1200 };
  auth.setMemoryProfileForTest(profile);
  const p = room.joinPlayer(profile).player!;
  const toggle = (active = true) => toggleSkyWalk(ctx, p.id, active, () => true);
  const fly = async () => {
    const result = await toggle();
    assert.equal(result.ok, true, result.error);
    const start = p.skyWalk!.since;
    stepSkyWalk(ctx, p, start + 1850);
    assert.equal(p.skyWalk?.mode, 'flying');
  };
  await t.test('rejects malformed, ungranted, non-admin, stale session and seated activation', async () => {
    assert.equal(SkyWalkToggleSchema.safeParse({ type: 'SKY_WALK_TOGGLE', active: 'true' }).success, false);
    assert.equal((await toggle()).ok, false);
    auth.setMemoryAdminGrantForTest(p.id, SKY_WALK_GRANT, true);
    auth.setMemoryProfileForTest({ ...profile, isAdmin: false });
    assert.equal((await toggle()).ok, false);
    auth.setMemoryProfileForTest(profile);
    let live = true;
    const old = toggleSkyWalk(ctx, p.id, true, () => live);
    live = false;
    assert.equal((await old).ok, false);
    p.seatedBenchId = 2;
    assert.equal((await toggle()).ok, false);
    p.seatedBenchId = null;
    assert.equal(p.skyWalk, undefined);
  });
  await t.test('normalizes diagonals, doubles sprint, ignores obstacles, blocks damage and permits hotbar actions', async () => {
    p.kbVx = 300;
    const [first, duplicate] = await Promise.all([toggle(), toggle()]);
    assert.ok(first.ok && duplicate.ok);
    assert.equal(p.kbVx, 0);
    const start = p.skyWalk!.since;
    const roster = skyWalkRoster(ctx);
    assert.equal(roster.length, 1);
    assert.equal('hasSkyWalk' in roster[0], false);
    const { x, y, hp, stamina } = p;
    const move = (sprint: boolean) => {
      const before = { x: p.x, y: p.y };
      room.handleInputState(p.id, 1, 1, 0, sprint);
      stepActivePlayerMovementCore(ctx, p, .1, start + 1900, () => ({ nearCampfire: false, insideHut: false }));
      return Math.hypot(before.x - p.x, before.y - p.y);
    };
    assert.equal(move(false), 0);
    stepSkyWalk(ctx, p, start + 1850);
    const wall = t.mock.method(ctx.world, 'overlapsAnySolid', () => true);
    assert.ok(Math.abs(move(false) - 43) < .001);
    assert.ok(Math.abs(move(true) - 86) < .001);
    assert.equal(stamina, p.stamina);
    ctx.combatService.applyEnvironmentalDamage(p, 999, 'test', {} as never);
    assert.equal(p.hp, hp);
    const swing = t.mock.method(room, 'handleSwing');
    await dispatchClientMessage({ worldRoom: room, playerId: p.id, hasJoinedWorld: () => true } as MessageRouterContext,
      { type: 'SWING', angle: 0 });
    assert.equal(swing.mock.callCount(), 1);
    await dispatchClientMessage({ worldRoom: room, playerId: p.id, hasJoinedWorld: () => true } as MessageRouterContext,
      { type: 'SELECT_SLOT', slot: 2 });
    assert.equal(p.activeSlot, 2);
    const socket = { worldRoom: room, playerId: p.id, hasJoinedWorld: () => true,
      sendJsonToPlayer: (_id: string, data: { message: string }) => assert.fail(data.message) } as unknown as MessageRouterContext;
    p.inventory[1] = { itemId: 'berry_red', count: 3 };
    p.inventory[2] = { itemId: 'fiber', count: 7 };
    const drag = (fromSlot: number, toSlot: number) => dispatchClientMessage(socket, {
      type: 'MOVE_SLOT', fromSource: 'inventory', toSource: 'inventory', fromSlot, toSlot
    });
    await drag(1, 2);
    assert.equal(p.inventory[1]?.itemId, 'fiber');
    assert.equal(p.inventory[2]?.itemId, 'berry_red');
    p.hunger = 25;
    await dispatchClientMessage(socket, { type: 'USE_ITEM' });
    assert.equal(p.inventory[2]?.count, 2);
    assert.ok(p.hunger > 25);
    // The same player must wait 60ms between MOVE_SLOT packets.
    const afterDrag = Date.now() + 100;
    const clock = t.mock.method(Date, 'now', () => afterDrag);
    await drag(2, 3);
    clock.mock.restore();
    assert.equal(p.inventory[3]?.count, 2);
    assert.equal(p.skyWalk?.mode, 'flying');
    const saved = buildSavedPlayerWorldState(ctx, p, start + 2000);
    assert.ok(Math.hypot(saved.x - x, saved.y - y) < .1);
    wall.mock.restore();
    await toggle(false);
    assert.equal(p.skyWalk?.mode, 'landing');
    const landing = p.skyWalk!.since;
    const tx = p.x, ty = p.y;
    // Keep real obstacles in the landing search so the next takeoff is on legal terrain.
    const overlaps = ctx.world.overlapsAnySolid.bind(ctx.world);
    const obstacle = t.mock.method(ctx.world, 'overlapsAnySolid', (a: number, b: number, r: number) =>
      Math.hypot(a-tx, b-ty) < 30 || overlaps(a, b, r));
    assert.equal(stepSkyWalk(ctx, p, landing + 1599), true);
    assert.equal(stepSkyWalk(ctx, p, landing + 1600), false);
    assert.ok(Math.hypot(p.x-tx, p.y-ty) >= 30);
    obstacle.mock.restore();
  });
  await t.test('flies with a granted polearm, attacks and teleports without landing', async () => {
    const target = room.joinPlayer({ id: 'sky-target', username: 'Waypoint', elo: 1200 }).player!;
    const cmd = (text: string, ms: number) => room.handleAdminSlashCommand(p.id, text, auth, undefined, Date.now() + ms);
    assert.ok((await cmd('/polearm', 0)).ok);
    const swingEnd = Date.now() + 250;
    p.swingUntil = swingEnd;
    await fly();
    assert.equal(p.swingUntil, swingEnd, 'Taking off cannot skip the active swing recovery');
    p.swingUntil = 0;
    assert.ok(p.polearmStanceActive);
    assert.ok((await cmd('/tp #' + target.shortId, 2500)).ok);
    assert.equal(p.skyWalk?.mode, 'flying');
    assert.ok(Math.hypot(p.x - target.x, p.y - target.y) <= 65);
    p.lastSwingAt = 0;
    assert.ok(room.handleSwing(p.id, Math.PI).ok);
    assert.ok((await cmd('/polearm', 5000)).ok);
    assert.equal(p.polearmStanceActive, false);
    assert.ok((await cmd('/polearm', 7000)).ok);
    await toggle(false);
    stepSkyWalk(ctx, p, p.skyWalk!.since + 1700);
  });
  await t.test('crocodiles and other predators cannot grab-bite, chase, or damage a Sky Walking admin even with pre-existing or provoked aggro', async () => {
    await fly();
    p.spawnProtectedUntil = 0;
    const watcher = room.joinPlayer({ id: 'sky-croc-watcher', username: 'Watcher', elo: 1200 }).player!;
    watcher.spawnProtectedUntil = Date.now() + 120_000;
    const croc = room.animalService.animals.find(a => a.kind === 'crocodile')!;
    assert.ok(croc, 'Expected a crocodile in the world');
    croc.isDead = false;
    croc.isHiddenByCycle = false;
    croc.grabTargetPlayerId = null;
    croc.grabCooldownUntil = 0;
    croc.aggroTargetId = p.id;
    croc.lastDamagedAt = Date.now();
    // Place ground watcher nearby so spatial grid wakes crocodile every tick, and hover Sky Walker over jaws
    watcher.x = croc.x + 260;
    watcher.y = croc.y;
    p.x = croc.x + 12;
    p.y = croc.y;
    const hpBefore = p.hp;
    let simNow = Date.now();
    for (let i = 0; i < 10; i++) {
      simNow += 50;
      room.stepSimulation(0.05, simNow);
    }
    assert.equal(p.grabbedByAnimalId ?? null, null, 'Crocodile must never grab-bite a Sky Walking admin');
    assert.equal(croc.grabTargetPlayerId, null, 'Crocodile must not hold grabTargetPlayerId on a Sky Walker');
    assert.equal(croc.aggroTargetId, null, 'Crocodile must immediately disengage aggro from a Sky Walker');
    assert.equal(p.hp, hpBefore, 'Sky Walking admin must take zero crocodile bite damage');

    // Also test Night Panther grab-bite immunity while Sky Walking
    const panther = room.animalService.animals.find(a => a.kind === 'panther')!;
    assert.ok(panther, 'Expected a panther in the world');
    panther.isDead = false;
    panther.isHiddenByCycle = false;
    panther.grabTargetPlayerId = null;
    panther.grabCooldownUntil = 0;
    panther.aggroTargetId = p.id;
    panther.lastDamagedAt = simNow;
    watcher.x = panther.x + 260;
    watcher.y = panther.y;
    p.x = panther.x + 10;
    p.y = panther.y;
    for (let i = 0; i < 6; i++) {
      simNow += 50;
      room.stepSimulation(0.05, simNow);
    }
    assert.equal(p.grabbedByAnimalId ?? null, null, 'Panther must never grab-bite a Sky Walking admin');
    assert.equal(panther.grabTargetPlayerId, null);
    assert.equal(panther.aggroTargetId, null, 'Panther must immediately disengage aggro from a Sky Walker');
    assert.equal(p.hp, hpBefore);

    room.removePlayer(watcher.id);
    await toggle(false);
    stepSkyWalk(ctx, p, p.skyWalk!.since + 1700);
  });
  await t.test('expiry, revoked renewal and removal end protection', async () => {
    await fly();
    p.skyWalk!.expiresAt = 1;
    assert.equal(stepSkyWalk(ctx, p, Date.now()), false);
    assert.equal(p.hasSkyWalk, false);
    await fly();
    auth.setMemoryAdminGrantForTest(p.id, SKY_WALK_GRANT, false);
    stepSkyWalk(ctx, p, p.skyWalk!.reviewAt);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(p.skyWalk, undefined);
    auth.setMemoryAdminGrantForTest(p.id, SKY_WALK_GRANT, true);
    await fly();
    room.removePlayer(p.id);
    assert.equal(p.skyWalk, undefined);
    assert.deepEqual(skyWalkRoster(ctx), []);
  });
});
