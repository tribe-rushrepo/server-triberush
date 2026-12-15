import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFIG } from '../src/config/index.js';
import type { PlayerProfileData } from '../src/models/types.js';
import { TribeRushAuthService } from '../src/services/AuthService.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import {
  LIMITLESS_GRANT_KEY,
  applyLimitlessInfinityMovement,
  handleLimitlessBlueSteerCore,
  handleLimitlessCastAsync,
  handleLimitlessRedFlashAsync,
  handleToggleLimitlessAsync,
  stepAdminLimitlessWorldCore
} from '../src/world/handlers/admin/AdminLimitlessHandler.js';
import { resetAdminCommandCooldownsForTest } from '../src/world/handlers/admin/AdminCommandHandler.js';

function createLimitlessHarness() {
  resetAdminCommandCooldownsForTest();
  const room = new WorldRoom(20261205, null);
  const auth = new TribeRushAuthService();
  const playerEvents: Array<{ playerId: string; payload: Record<string, unknown> }> = [];
  const proximityEvents: Array<{ recipients: string[]; payload: Record<string, unknown> }> = [];
  const rosterEvents: Array<Record<string, unknown>> = [];

  room.setCallbacks({
    onBinarySnapshot: () => {},
    onPlayerEvent: (playerId, payload) => playerEvents.push({ playerId, payload }),
    onProximityEvent: (recipients, payload) => proximityEvents.push({ recipients, payload }),
    onRosterEvent: (payload) => rosterEvents.push(payload)
  });

  const addUser = (profile: PlayerProfileData, grantLimitless = false) => {
    auth.setMemoryProfileForTest(profile);
    if (grantLimitless) {
      auth.setMemoryAdminGrantForTest(profile.id, LIMITLESS_GRANT_KEY, true);
    }
    const res = room.joinPlayer(profile);
    assert.equal(res.ok, true);
    const p = res.player!;
    p.spawnProtectedUntil = 0;
    p.x = CONFIG.SPAWN_CENTER;
    p.y = CONFIG.SPAWN_CENTER;
    room.getRoomContext().spatialGrid.insert(p);
    if (grantLimitless) p.hasLimitless = true;
    return p;
  };

  const placeAt = (p: ReturnType<typeof addUser>, x: number, y: number) => {
    p.x = x;
    p.y = y;
    room.getRoomContext().spatialGrid.insert(p);
  };

  return { room, auth, playerEvents, proximityEvents, rosterEvents, addUser, placeAt };
}

test('Phase 19 Security: Unauthorized players and ungranted admins are silently denied with zero chat leak', async () => {
  const { room, auth, proximityEvents, playerEvents, addUser } = createLimitlessHarness();
  const ctx = room.getRoomContext();

  const regular = addUser({ id: 'lim-reg', username: 'RegularJoe', elo: 1200, isAdmin: false });
  const modNoGrant = addUser({ id: 'lim-mod', username: 'ModNoGrant', elo: 1300, isAdmin: true });

  for (const attacker of [regular, modNoGrant]) {
    const slash1 = await room.handleAdminSlashCommand(attacker.id, '/limitless', auth, () => {});
    const slash2 = await room.handleAdminSlashCommand(attacker.id, '/gojo', auth, () => {});
    const toggle = await handleToggleLimitlessAsync({ ctx, playerId: attacker.id, authService: auth, explicitActive: true });
    const cast = await handleLimitlessCastAsync({ ctx, playerId: attacker.id, authService: auth, ability: 'purple', angle: 0 });
    const rf = await handleLimitlessRedFlashAsync({ ctx, playerId: attacker.id, authService: auth, targetKind: 'player', targetId: regular.shortId });
    assert.equal(slash1.ok, false);
    assert.equal(slash2.ok, false);
    assert.equal(toggle.ok, false);
    assert.equal(cast.ok, false);
    assert.equal(rf.ok, false);
    assert.equal(Boolean(attacker.limitlessActive), false);
    assert.equal(Boolean(attacker.infinityActive), false);
  }

  assert.equal(proximityEvents.some((e) => e.payload.type === 'CHAT_BUBBLE'), false);
  assert.equal(playerEvents.some((e) => e.payload.type === 'LIMITLESS_STANCE'), false);
});

test('Phase 19 Security: Granted admin activates disguised Limitless, dismisses Polearm, and obeys live DB revocation', async () => {
  const { room, auth, playerEvents, rosterEvents, addUser } = createLimitlessHarness();
  const ctx = room.getRoomContext();

  const gojo = addUser({ id: 'lim-admin', username: 'DisguisedMarble', elo: 1800, isAdmin: true }, true);
  gojo.polearmStanceActive = true;

  const toggleOn = await handleToggleLimitlessAsync({ ctx, playerId: gojo.id, authService: auth, explicitActive: true });
  assert.equal(toggleOn.ok, true);
  assert.equal(gojo.limitlessActive, true);
  assert.equal(gojo.polearmStanceActive, false, 'Activating Limitless must dismiss Cryo Polearm mutually exclusively');

  // Disguise check: LIMITLESS_STANCE is emitted privately ONLY to self (not broadcast to roster!)
  assert.ok(playerEvents.some((e) => e.playerId === gojo.id && e.payload.type === 'LIMITLESS_STANCE' && e.payload.active === true));
  assert.equal(rosterEvents.some((e) => e.type === 'LIMITLESS_STANCE'), false);

  // Enable Infinity & Domain, then revoke grant mid-session -> immediate strip!
  await handleLimitlessCastAsync({ ctx, playerId: gojo.id, authService: auth, ability: 'infinity' });
  assert.equal(gojo.infinityActive, true);
  await handleLimitlessCastAsync({ ctx, playerId: gojo.id, authService: auth, ability: 'domain', angle: 0 });

  auth.setMemoryAdminGrantForTest(gojo.id, LIMITLESS_GRANT_KEY, false);
  const blockedAfterRevoke = await handleLimitlessCastAsync({ ctx, playerId: gojo.id, authService: auth, ability: 'red', angle: 0 });
  assert.equal(blockedAfterRevoke.ok, false, 'Revoked grant must immediately block cast');
  assert.equal(gojo.hasLimitless, false);
  assert.equal(gojo.limitlessActive, false);
  assert.equal(gojo.infinityActive, false);
});

test('Phase 19 Combat: Infinity blocks PvP damage/knockback and asymptotically decelerates approaching enemies', async () => {
  const { room, auth, proximityEvents, addUser, placeAt } = createLimitlessHarness();
  const ctx = room.getRoomContext();

  const gojo = addUser({ id: 'lim-inf', username: 'GojoInf', elo: 1800, isAdmin: true }, true);
  const attacker = addUser({ id: 'lim-atk', username: 'Rival', elo: 1200, isAdmin: false });
  placeAt(gojo, CONFIG.SPAWN_CENTER, CONFIG.SPAWN_CENTER);
  placeAt(attacker, CONFIG.SPAWN_CENTER - 70, CONFIG.SPAWN_CENTER);

  await handleToggleLimitlessAsync({ ctx, playerId: gojo.id, authService: auth, explicitActive: true });
  await handleLimitlessCastAsync({ ctx, playerId: gojo.id, authService: auth, ability: 'infinity' });
  assert.equal(gojo.infinityActive, true);

  // Asymptotic spatial deceleration test
  const slowed = applyLimitlessInfinityMovement(ctx, attacker, 250, 0);
  assert.ok(slowed.vx < 35, `Expected strong spatial deceleration near 70px, got vx=${slowed.vx}`);

  // PvP swing into Infinity deals 0 damage and triggers infinity_deflect
  placeAt(attacker, CONFIG.SPAWN_CENTER - 42, CONFIG.SPAWN_CENTER);
  const hpBefore = gojo.hp;
  room.handleSwing(attacker.id, 0);
  assert.equal(gojo.hp, hpBefore, 'Infinity must nullify melee damage completely');
  assert.ok(
    proximityEvents.some((e) => e.payload.type === 'LIMITLESS_FX' && e.payload.kind === 'infinity_deflect'),
    'Infinity deflection ripple event must be emitted'
  );
});

test('Phase 19 Techniques: Basic 3-hit air strike, Blue leash + Red->Blue Unlimited Hollow Purple, and own-Tribe build protection', async () => {
  const { room, auth, proximityEvents, addUser, placeAt } = createLimitlessHarness();
  const ctx = room.getRoomContext();

  const gojo = addUser({ id: 'lim-tech', username: 'GojoTech', elo: 1800, isAdmin: true }, true);
  const enemy = addUser({ id: 'lim-enemy', username: 'Dummy', elo: 1200, isAdmin: false });
  placeAt(gojo, CONFIG.SPAWN_CENTER, CONFIG.SPAWN_CENTER);
  placeAt(enemy, CONFIG.SPAWN_CENTER + 95, CONFIG.SPAWN_CENTER);

  await handleToggleLimitlessAsync({ ctx, playerId: gojo.id, authService: auth, explicitActive: true });

  // Basic Air-Impact Strike via normal SWING packet
  const hpStart = enemy.hp;
  const swingRes = room.handleSwing(gojo.id, 0);
  assert.equal(swingRes.ok, true);
  assert.ok(enemy.hp < hpStart, 'Limitless Basic Strike must damage enemy');
  assert.ok(proximityEvents.some((e) => e.payload.type === 'LIMITLESS_FX' && e.payload.kind === 'basic' && e.payload.combo === 1));

  // Place one OWN wall and one RIVAL wall at the Unlimited Purple detonation zone
  const nukeX = CONFIG.SPAWN_CENTER + 240;
  const nukeY = CONFIG.SPAWN_CENTER;
  room.placedWalls.set(901, {
    id: 901, x: nukeX, y: nukeY - 40, orientation: 'h', length: 64, thickness: 18,
    hp: 300, maxHp: 300, ownerId: gojo.id, tribeId: null, createdAt: Date.now()
  });
  room.placedWalls.set(902, {
    id: 902, x: nukeX, y: nukeY + 40, orientation: 'h', length: 64, thickness: 18,
    hp: 300, maxHp: 300, ownerId: enemy.id, tribeId: null, createdAt: Date.now()
  });

  // Cast [1] Blue, advance past ignition, steer wildly beyond leash (clamped <= 480px)
  const castBlue = await handleLimitlessCastAsync({
    ctx, playerId: gojo.id, authService: auth, ability: 'blue', angle: 0, targetX: nukeX, targetY: nukeY
  });
  assert.equal(castBlue.ok, true);
  handleLimitlessBlueSteerCore(ctx, gojo.id, CONFIG.SPAWN_CENTER + 2000, CONFIG.SPAWN_CENTER);
  handleLimitlessBlueSteerCore(ctx, gojo.id, nukeX, nukeY);

  let simNow = Date.now() + 750;
  for (let k = 0; k < 20; k++) {
    stepAdminLimitlessWorldCore(ctx, 0.05, simNow);
    simNow += 50;
  }

  // Clear cast lock and shoot [2] Red straight into active Blue -> UNLIMITED HOLLOW PURPLE!
  gojo.limitlessCastLockUntil = 0;
  const castRed = await handleLimitlessCastAsync({
    ctx, playerId: gojo.id, authService: auth, ability: 'red', angle: 0
  });
  assert.equal(castRed.ok, true);

  // Advance Red past 460ms charge -> flight into Blue -> 950ms collapse -> detonation!
  placeAt(enemy, nukeX + 60, nukeY);
  enemy.hp = 100;
  for (let k = 0; k < 55; k++) {
    stepAdminLimitlessWorldCore(ctx, 0.05, simNow);
    simNow += 50;
  }

  assert.ok(
    proximityEvents.some((e) => e.payload.type === 'LIMITLESS_FX' && e.payload.kind === 'unlimited_purple_start'),
    'Shooting Red into active Blue must trigger Unlimited Hollow Purple!'
  );
  assert.equal(room.placedWalls.has(901), true, 'Own/Tribe wall MUST be protected from Limitless destruction');
  assert.equal(room.placedWalls.has(902), false, 'Rival wall MUST be erased by Unlimited Hollow Purple');
  assert.equal(enemy.isDead, true, 'Enemy inside Unlimited Hollow Purple must be obliterated');
});

test('Phase 19 Cutscenes: Domain Expansion Unlimited Void paralysis & Red/Flash 1-hit kill on Player and Wild Animal', async () => {
  const { room, auth, proximityEvents, addUser, placeAt } = createLimitlessHarness();
  const ctx = room.getRoomContext();

  const gojo = addUser({ id: 'lim-dom', username: 'GojoCutscene', elo: 1900, isAdmin: true }, true);
  const rival = addUser({ id: 'lim-rival', username: 'SukunaDummy', elo: 1400, isAdmin: false });
  placeAt(gojo, CONFIG.SPAWN_CENTER, CONFIG.SPAWN_CENTER);
  placeAt(rival, CONFIG.SPAWN_CENTER + 220, CONFIG.SPAWN_CENTER);

  await handleToggleLimitlessAsync({ ctx, playerId: gojo.id, authService: auth, explicitActive: true });

  // 1. [5] Domain Expansion: Unlimited Void
  const domRes = await handleLimitlessCastAsync({ ctx, playerId: gojo.id, authService: auth, ability: 'domain', angle: 0 });
  assert.equal(domRes.ok, true);
  let simNow = Date.now() + 3800;
  stepAdminLimitlessWorldCore(ctx, 0.05, simNow);
  assert.ok((rival.domainParalyzedUntil || 0) > simNow, 'Enemy inside Unlimited Void must be paralyzed');
  assert.ok((rival.domainDamageAmpUntil || 0) > simNow, 'Enemy inside Unlimited Void must receive 1.5x damage amp');

  // End Domain cleanly
  simNow += 13000;
  stepAdminLimitlessWorldCore(ctx, 0.05, simNow);

  // 2. [6] RED/FLASH on Enemy Player -> guaranteed 1-hit kill
  gojo.limitlessCastLockUntil = 0;
  rival.hp = 100;
  rival.isDead = false;
  const rfPlayer = await handleLimitlessRedFlashAsync({
    ctx, playerId: gojo.id, authService: auth, targetKind: 'player', targetId: rival.shortId
  });
  assert.equal(rfPlayer.ok, true);
  assert.ok(proximityEvents.some((e) => e.payload.type === 'LIMITLESS_FX' && e.payload.kind === 'redflash_start' && e.payload.targetKind === 'player'));

  let rfClock = Date.now();
  for (let k = 0; k < 60; k++) {
    stepAdminLimitlessWorldCore(ctx, 0.05, rfClock);
    rfClock += 50;
  }
  assert.equal(rival.isDead, true, 'Red/Flash Black Flash must 1-hit kill targeted Enemy Player');

  // 3. [6] RED/FLASH on Wild Animal -> guaranteed 1-hit kill
  const animal = ctx.animalService.animals.find((a) => !a.isDead && !a.isHiddenByCycle);
  assert.ok(animal, 'Expected at least one alive wild animal in seeded world');
  animal.x = gojo.x + 210;
  animal.y = gojo.y;
  animal.hp = animal.maxHp;

  // Use fresh Gojo instance so Red/Flash 25s cooldown doesn't block second test case
  const gojo2 = addUser({ id: 'lim-dom-2', username: 'GojoBeast', elo: 1900, isAdmin: true }, true);
  gojo2.x = gojo.x;
  gojo2.y = gojo.y;
  await handleToggleLimitlessAsync({ ctx, playerId: gojo2.id, authService: auth, explicitActive: true });

  const rfAnimal = await handleLimitlessRedFlashAsync({
    ctx, playerId: gojo2.id, authService: auth, targetKind: 'animal', targetId: animal.id
  });
  assert.equal(rfAnimal.ok, true);

  let rfClock2 = Date.now();
  for (let k = 0; k < 60; k++) {
    stepAdminLimitlessWorldCore(ctx, 0.05, rfClock2);
    rfClock2 += 50;
  }
  assert.equal(animal.isDead, true, 'Red/Flash Black Flash must 1-hit kill targeted Wild Animal');
});

test('Phase 20 Hollow Purple: Glides to target distance, triggers 160ms vacuum implosion, and detonates cataclysmic purple_boom while protecting own walls', async () => {
  const { room, auth, proximityEvents, addUser, placeAt } = createLimitlessHarness();
  const ctx = room.getRoomContext();

  const gojo = addUser({ id: 'lim-p20', username: 'GojoPurple', elo: 1900, isAdmin: true }, true);
  const victim = addUser({ id: 'lim-p20-v', username: 'TargetDummy', elo: 1200, isAdmin: false });
  placeAt(gojo, CONFIG.SPAWN_CENTER, CONFIG.SPAWN_CENTER);
  const boomX = CONFIG.SPAWN_CENTER + 500;
  const boomY = CONFIG.SPAWN_CENTER;
  placeAt(victim, boomX + 240, boomY);

  room.placedWalls.set(951, {
    id: 951, x: boomX, y: boomY - 120, orientation: 'h', length: 64, thickness: 18,
    hp: 300, maxHp: 300, ownerId: gojo.id, tribeId: null, createdAt: Date.now()
  });
  room.placedWalls.set(952, {
    id: 952, x: boomX, y: boomY + 120, orientation: 'h', length: 64, thickness: 18,
    hp: 300, maxHp: 300, ownerId: victim.id, tribeId: null, createdAt: Date.now()
  });

  await handleToggleLimitlessAsync({ ctx, playerId: gojo.id, authService: auth, explicitActive: true });
  const castP = await handleLimitlessCastAsync({
    ctx,
    playerId: gojo.id,
    authService: auth,
    ability: 'purple',
    angle: 0,
    targetX: boomX,
    targetY: boomY
  });
  assert.equal(castP.ok, true);

  let clock = Date.now() + 3100;
  for (let k = 0; k < 45; k++) {
    stepAdminLimitlessWorldCore(ctx, 0.05, clock);
    clock += 50;
  }

  assert.ok(
    proximityEvents.some((e) => e.payload.type === 'LIMITLESS_FX' && e.payload.kind === 'purple_implode'),
    'Hollow Purple must emit purple_implode before terminal detonation'
  );
  assert.ok(
    proximityEvents.some((e) => e.payload.type === 'LIMITLESS_FX' && e.payload.kind === 'purple_boom'),
    'Hollow Purple must detonate with purple_boom cataclysm'
  );
  assert.equal(room.placedWalls.has(951), true, 'Own wall must survive Hollow Purple terminal explosion');
  assert.equal(room.placedWalls.has(952), false, 'Rival wall must be vaporized by Hollow Purple terminal explosion');
  assert.equal(victim.isDead, true, 'Enemy within 380px of Hollow Purple detonation must be obliterated');
});
