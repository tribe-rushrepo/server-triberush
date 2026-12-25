import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFIG } from '../src/config/index.js';
import { getItemDef, RECIPE_BY_ID } from '../src/data/items/index.js';
import {
  ELECTRIC_LIGHTNING_PATTERN_COUNT,
  ELECTRIC_SPIRE_CHARGE_MS,
  ELECTRIC_SPIRE_GRANT_KEY,
  ELECTRIC_SPIRE_ITEM_ID,
  ELECTRIC_SPIRE_MAX_TARGETS,
  ELECTRIC_SPIRE_OPEN_MS,
  ELECTRIC_SPIRE_SHOT_STAGGER_MS,
  ELECTRIFIED_DURATION_MS,
  ELECTRIFIED_TICK_DAMAGE,
  ELECTRIFIED_TICK_MS,
  MAGMA_SPIRE_CHARGE_MS,
  MAGMA_SPIRE_GRANT_KEY,
  MAGMA_SPIRE_ITEM_ID,
  MAGMA_SPIRE_MAX_TARGETS,
  MAGMA_SPIRE_OPEN_MS,
  MAGMA_SPIRE_SHELL_DOWN_MS,
  MAGMA_SPIRE_SHELL_UP_MS,
  MAGMA_SPIRE_SHOT_STAGGER_MS,
  OBSIDIAN_SPIRE_DETECT_RADIUS,
  OBSIDIAN_SPIRE_MAX_HP,
  OBSIDIAN_SPIRE_MAX_PER_ADMIN
} from '../src/models/obsidianSpireTypes.js';
import type { PlayerProfileData, WorldAnimalEntity } from '../src/models/types.js';
import { TribeRushAuthService } from '../src/services/AuthService.js';
import { hydrateWorldRoomFromRow, serializeWorldRoom } from '../src/services/WorldPersistenceService.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import { resetAdminCommandCooldownsForTest } from '../src/world/handlers/admin/AdminCommandHandler.js';
import { handlePlaceAdminSpireAsync } from '../src/world/handlers/admin/AdminObsidianSpireHandler.js';

function createSpireHarness() {
  resetAdminCommandCooldownsForTest();
  const room = new WorldRoom(20261225, null);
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

  const findOpenDrySpots = (count: number, nearX = CONFIG.SPAWN_CENTER, nearY = CONFIG.SPAWN_CENTER) => {
    const ctx = room.getRoomContext();
    const spots: Array<{ x: number; y: number }> = [];
    for (let r = 0; r <= 3200 && spots.length < count; r += 64) {
      for (let a = 0; a < 24 && spots.length < count; a++) {
        const ang = (a / 24) * Math.PI * 2;
        const x = Math.round((nearX + Math.cos(ang) * r) / 64) * 64;
        const y = Math.round((nearY + Math.sin(ang) * r) / 64) * 64;
        if (!ctx.adminObsidianSpireService.canPlaceSpireAt(ctx, x, y).ok) continue;
        if (spots.some((s) => Math.abs(s.x - x) < 160 && Math.abs(s.y - y) < 160)) continue;
        spots.push({ x, y });
      }
    }
    return spots;
  };

  const addUser = (
    profile: PlayerProfileData,
    grants: { magma?: boolean; electric?: boolean } = {},
    pos?: { x: number; y: number }
  ) => {
    const fullProfile: PlayerProfileData = {
      ...profile,
      hasAdminMagmaSpire: Boolean(grants.magma && profile.isAdmin),
      hasAdminElectricSpire: Boolean(grants.electric && profile.isAdmin)
    };
    auth.setMemoryProfileForTest(fullProfile);
    if (grants.magma) auth.setMemoryAdminGrantForTest(profile.id, MAGMA_SPIRE_GRANT_KEY, true);
    if (grants.electric) auth.setMemoryAdminGrantForTest(profile.id, ELECTRIC_SPIRE_GRANT_KEY, true);
    const res = room.joinPlayer(fullProfile);
    assert.equal(res.ok, true);
    const p = res.player!;
    p.spawnProtectedUntil = 0;
    const spot = pos ?? findOpenDrySpots(1)[0];
    p.x = spot.x;
    p.y = spot.y;
    room.getRoomContext().spatialGrid.insert(p);
    return p;
  };

  const spawnTestAnimal = (id: number, kind: WorldAnimalEntity['kind'], x: number, y: number): WorldAnimalEntity => {
    const animal: WorldAnimalEntity = {
      id,
      kind,
      x,
      y,
      homeX: x,
      homeY: y,
      homeRadius: 240,
      angle: 0,
      hp: 100,
      maxHp: 100,
      radius: 18,
      walkSpeed: 70,
      fleeSpeed: 130,
      isDead: false,
      isHiddenByCycle: false,
      respawnAt: 0,
      state: 'idle',
      stateUntil: Date.now() + 5000,
      fleeUntil: 0,
      isMoving: false,
      lastDamagedAt: 0,
      knockbackVx: 0,
      knockbackVy: 0
    };
    const asvc = room.getRoomContext().animalService as any;
    asvc.animals.push(animal);
    asvc.animalsById.set(id, animal);
    asvc.rebuildSpatialGrid();
    return animal;
  };

  return { room, auth, playerEvents, proximityEvents, rosterEvents, addUser, findOpenDrySpots, spawnTestAnimal };
}

test('Obsidian Spire Catalog: appends at tail without shifting existing netIds and enforces 50k HP 2x2 admin metadata', () => {
  const m82 = getItemDef('barrett_m82a1');
  const magma = getItemDef(MAGMA_SPIRE_ITEM_ID);
  const elec = getItemDef(ELECTRIC_SPIRE_ITEM_ID);
  assert.equal(m82?.netId, 99, 'barrett_m82a1 netId must remain 99');
  assert.ok(magma && elec, 'Both Obsidian Crucible Spires must exist in catalog');
  assert.equal(elec.netId, magma.netId + 1);
  for (const def of [magma, elec]) {
    assert.equal(def.adminOnlyVehicle, true);
    assert.equal(def.placeable?.tilesW, 2);
    assert.equal(def.placeable?.tilesH, 2);
    assert.equal(def.placeable?.maxHp, OBSIDIAN_SPIRE_MAX_HP);
    assert.equal(def.placeable?.requiresTotem, false);
    assert.equal(def.recipe, undefined);
    assert.equal(RECIPE_BY_ID.has(def.id), false);
  }
});

test('Obsidian Spire Security & Cap: zero-trust SQL grants, strict 4-tower limit per variant, and recall restore', async () => {
  const { room, auth, addUser, findOpenDrySpots } = createSpireHarness();
  const ctx = room.getRoomContext();
  const spots = findOpenDrySpots(5);
  assert.ok(spots.length >= 5, 'Need at least 5 dry spots for limit verification');

  const regular = addUser({ id: 'sp-reg', username: 'Regular', elo: 1200, isAdmin: false, isBanned: false }, {}, spots[0]);
  const ungrantedAdmin = addUser({ id: 'sp-mod', username: 'ModNoGrant', elo: 1400, isAdmin: true, canUseAdminCmds: true, isBanned: false }, {}, spots[0]);
  const owner = addUser({ id: 'sp-admin', username: 'SpireOwner', elo: 2000, isAdmin: true, canUseAdminCmds: true, isBanned: false }, { magma: true, electric: true }, spots[0]);

  for (const bad of [regular, ungrantedAdmin]) {
    assert.equal((await room.handleAdminSlashCommand(bad.id, '/summon artillery', auth, () => {})).ok, false);
    assert.equal((await room.handleAdminSlashCommand(bad.id, '/summon lightning', auth, () => {})).ok, false);
    assert.equal((await handlePlaceAdminSpireAsync({ ctx, playerId: bad.id, itemId: MAGMA_SPIRE_ITEM_ID, targetX: spots[0].x, targetY: spots[0].y, authService: auth })).ok, false);
  }

  // Summon Magma Spires -> 4/4 available, place 4, reject 5th, then recall all 4
  assert.equal((await room.handleAdminSlashCommand(owner.id, '/summon artillery', auth, () => {})).ok, true);
  assert.equal(ctx.adminObsidianSpireService.getAdminBlueprintCount(owner.id, 'magma'), OBSIDIAN_SPIRE_MAX_PER_ADMIN);

  for (let i = 0; i < OBSIDIAN_SPIRE_MAX_PER_ADMIN; i++) {
    owner.x = spots[i].x;
    owner.y = spots[i].y;
    const placed = await handlePlaceAdminSpireAsync({
      ctx, playerId: owner.id, itemId: MAGMA_SPIRE_ITEM_ID, targetX: spots[i].x, targetY: spots[i].y, authService: auth
    });
    assert.equal(placed.ok, true, `Placement #${i + 1} should succeed: ${placed.error}`);
    assert.equal(placed.spire?.hp, OBSIDIAN_SPIRE_MAX_HP);
  }
  assert.equal(ctx.adminObsidianSpireService.countPlacedForOwner(ctx, owner.id, 'magma'), 4);

  owner.x = spots[4].x;
  owner.y = spots[4].y;
  const fifth = await handlePlaceAdminSpireAsync({
    ctx, playerId: owner.id, itemId: MAGMA_SPIRE_ITEM_ID, targetX: spots[4].x, targetY: spots[4].y, authService: auth
  });
  assert.equal(fifth.ok, false, '5th Magma Spire must be blocked by 4-tower cap');

  resetAdminCommandCooldownsForTest();
  assert.equal((await room.handleAdminSlashCommand(owner.id, '/summon artillery recall', auth, () => {})).ok, true);
  assert.equal(ctx.adminObsidianSpireService.countPlacedForOwner(ctx, owner.id, 'magma'), 0);
  assert.equal(ctx.adminObsidianSpireService.getAdminBlueprintCount(owner.id, 'magma'), 4);
});

test('Obsidian Spire 32x32 Detection & Wildlife/Ally IFF: locks hostiles beyond 30x30 while sparing allies and passive animals', async () => {
  const { room, auth, addUser, findOpenDrySpots, spawnTestAnimal } = createSpireHarness();
  const ctx = room.getRoomContext();
  const baseSpot = findOpenDrySpots(1)[0];

  const owner = addUser({ id: 'iff-owner', username: 'ChiefAdmin', elo: 1800, isAdmin: true, canUseAdminCmds: true, isBanned: false }, { magma: true }, baseSpot);
  const ally = addUser({ id: 'iff-ally', username: 'TribeMate', elo: 1300, isAdmin: false, isBanned: false }, {}, { x: baseSpot.x + 120, y: baseSpot.y });
  const tribeRes = room.handleCreateTribe(owner.id, 'Obsidian Guard', 'OBSD', 'public');
  assert.equal(tribeRes.ok, true);
  assert.equal(room.handleJoinTribe(ally.id, owner.tribeId!).ok, true);

  assert.equal((await room.handleAdminSlashCommand(owner.id, '/summon artillery', auth, () => {})).ok, true);
  const placed = await handlePlaceAdminSpireAsync({
    ctx, playerId: owner.id, itemId: MAGMA_SPIRE_ITEM_ID, targetX: baseSpot.x, targetY: baseSpot.y, authService: auth
  });
  assert.equal(placed.ok, true);
  const spire = placed.spire!;

  // Clear pre-existing procedural predators/NPCs around this test site so IFF checks are 100% deterministic
  for (const a of ctx.animalService.animals) a.isDead = true;
  for (const n of ctx.npcTribeService.npcsById.values()) n.isDead = true;

  // Passive animals inside 32x32 must NOT wake up or be harmed by the spire
  const pig = spawnTestAnimal(99001, 'pig', spire.x + 160, spire.y);
  const deer = spawnTestAnimal(99002, 'deer', spire.x - 180, spire.y);
  const fox = spawnTestAnimal(99003, 'arctic_fox', spire.x, spire.y + 180);

  let now = Date.now() + 500;
  ctx.adminObsidianSpireService.step(ctx, 0.05, now);
  assert.equal(spire.stage, 'standby', 'Ally and passive animals must never trigger the Spire');

  // Hostile enemy player at 1,000px (> 960px half-width of 30x30 square, inside 1,024px 32x32 circle!)
  const enemy = addUser({ id: 'iff-enemy', username: 'Raider', elo: 1200, isAdmin: false, isBanned: false }, {}, { x: spire.x + 1000, y: spire.y });
  assert.ok(1000 > 960 && 1000 <= OBSIDIAN_SPIRE_DETECT_RADIUS);
  const wolf = spawnTestAnimal(99004, 'wolf', spire.x + 220, spire.y);
  // Place passive pig right next to wolf to verify splash damage spares passive wildlife too!
  pig.x = wolf.x + 20;
  pig.y = wolf.y;
  (ctx.animalService as any).rebuildSpatialGrid();

  now += 250;
  ctx.adminObsidianSpireService.step(ctx, 0.05, now);
  assert.equal(spire.stage, 'opening', '32x32 detection must acquire hostiles at 1000px');
  assert.equal(spire.targets.length, 2, 'Should lock both enemy player and hostile wolf (ignoring ally & passive animals)');

  // Advance through opening -> charging -> firing -> launch up -> dive down -> detonation!
  now += MAGMA_SPIRE_OPEN_MS + 20;
  ctx.adminObsidianSpireService.step(ctx, 0.05, now);
  assert.equal(spire.stage, 'charging');

  now += MAGMA_SPIRE_CHARGE_MS + 20;
  ctx.adminObsidianSpireService.step(ctx, 0.05, now);
  assert.equal(spire.stage, 'firing');

  // Step smoothly through firing & predictive flight until both Magma shells detonate
  for (let s = 0; s < 25; s++) {
    ctx.adminObsidianSpireService.step(ctx, 0.1, now);
    now += 100;
  }

  assert.ok(enemy.hp < enemy.maxHp || enemy.isDead, 'Enemy player must be hit by Magma Artillery blast');
  assert.equal(wolf.isDead, true, 'Hostile predator wolf must be killed by Magma Artillery blast');
  assert.equal(ally.hp, ally.maxHp, 'Tribe ally must take 0 damage');
  assert.equal(pig.hp, pig.maxHp, 'Passive pig right next to blast must remain 100% unharmed');
  assert.equal(deer.hp, deer.maxHp, 'Passive deer must remain 100% unharmed');
  assert.equal(fox.hp, fox.maxHp, 'Passive arctic_fox must remain 100% unharmed');
});

test('Electric Forge Spire: fires 5 non-repeating lightning patterns and silent persistent Electrified survives death & respawn', async () => {
  const { room, auth, playerEvents, proximityEvents, rosterEvents, addUser, findOpenDrySpots } = createSpireHarness();
  const ctx = room.getRoomContext();
  const baseSpot = findOpenDrySpots(1)[0];

  const owner = addUser({ id: 'el-owner', username: 'StormAdmin', elo: 2000, isAdmin: true, canUseAdminCmds: true, isBanned: false }, { electric: true }, baseSpot);
  assert.equal((await room.handleAdminSlashCommand(owner.id, '/summon lightning', auth, () => {})).ok, true);
  const placed = await handlePlaceAdminSpireAsync({
    ctx, playerId: owner.id, itemId: ELECTRIC_SPIRE_ITEM_ID, targetX: baseSpot.x, targetY: baseSpot.y, authService: auth
  });
  assert.equal(placed.ok, true);
  const spire = placed.spire!;

  // Spawn 5 hostile raiders around the Electric Spire (spread apart so each bolt strikes cleanly)
  const raiders = [];
  for (let i = 0; i < ELECTRIC_SPIRE_MAX_TARGETS; i++) {
    const ang = (i * Math.PI * 2) / ELECTRIC_SPIRE_MAX_TARGETS;
    raiders.push(
      addUser(
        { id: `el-raider-${i}`, username: `Raider${i}`, elo: 1200, isAdmin: false, isBanned: false },
        {},
        { x: spire.x + Math.cos(ang) * 420, y: spire.y + Math.sin(ang) * 420 }
      )
    );
  }

  let now = Date.now() + 500;
  ctx.adminObsidianSpireService.step(ctx, 0.05, now);
  assert.equal(spire.stage, 'opening');
  assert.equal(spire.targets.length, ELECTRIC_SPIRE_MAX_TARGETS);

  now += ELECTRIC_SPIRE_OPEN_MS + 20;
  ctx.adminObsidianSpireService.step(ctx, 0.05, now);
  assert.equal(spire.stage, 'charging');

  now += ELECTRIC_SPIRE_CHARGE_MS + 20;
  ctx.adminObsidianSpireService.step(ctx, 0.05, now);
  assert.equal(spire.stage, 'firing');

  for (let i = 0; i < ELECTRIC_SPIRE_MAX_TARGETS; i++) {
    ctx.adminObsidianSpireService.step(ctx, 0.05, now);
    now += ELECTRIC_SPIRE_SHOT_STAGGER_MS + 5;
  }

  const strikes = proximityEvents
    .map((e) => e.payload)
    .filter((p) => p.type === 'SPIRE_LIGHTNING_STRIKE');
  assert.equal(strikes.length, ELECTRIC_SPIRE_MAX_TARGETS, 'Electric Spire must emit 5 direct lightning strikes');

  // Verify 6-pattern non-repeating randomness (no back-to-back identical patternIndex)
  for (let i = 0; i < strikes.length; i++) {
    const pat = Number(strikes[i].patternIndex);
    assert.ok(pat >= 0 && pat < ELECTRIC_LIGHTNING_PATTERN_COUNT);
    if (i > 0) assert.notEqual(pat, Number(strikes[i - 1].patternIndex), 'Lightning patterns must never repeat back-to-back');
  }

  // Verify silent persistent Electrified effect (-10 HP/s for 2 minutes) survives death & respawn!
  const victim = raiders[0];
  assert.ok((victim.electrifiedUntil || 0) > now + ELECTRIFIED_DURATION_MS - 10_000, 'Electrified must last ~2 minutes');
  assert.equal(
    playerEvents.some((e) => e.playerId === victim.id && e.payload.type === 'ACTION_NOTICE' && /electrified/i.test(String(e.payload.message || ''))),
    false,
    'Must NOT emit spammy Electrified notices'
  );

  // Tick -10 HP/s until victim dies
  let ticks = 0;
  while (!victim.isDead && ticks < 10) {
    now += ELECTRIFIED_TICK_MS + 10;
    ctx.adminObsidianSpireService.stepElectrifiedPlayers(ctx, now);
    ticks += 1;
  }
  assert.equal(victim.isDead, true, 'Electrified -10 HP/s ticks must kill victim');
  assert.ok((victim.electrifiedUntil || 0) > now, 'Electrified timer must NOT be cleared on death');

  // Respawn victim (override diedAt cooldown) -> Electrified MUST persist and immediately tick -10 HP on respawn!
  victim.diedAt = Date.now() - CONFIG.RESPAWN_COOLDOWN_MS - 1000;
  const respRes = room.handleRespawn(victim.id);
  assert.equal(respRes.ok, true);
  assert.equal(victim.isDead, false);
  assert.equal(victim.hp, victim.maxHp);
  assert.ok((victim.electrifiedUntil || 0) > now, 'Electrified timer must persist through respawn');

  now += ELECTRIFIED_TICK_MS + 10;
  ctx.adminObsidianSpireService.stepElectrifiedPlayers(ctx, now);
  assert.equal(victim.hp, victim.maxHp - ELECTRIFIED_TICK_DAMAGE, 'Electrified must resume ticking -10 HP/s immediately after respawn');

  // Advance past 2-minute expiry -> clears cleanly and emits PLAYER_ELECTRIFIED_SYNC active=false
  now = (victim.electrifiedUntil || now) + 50;
  ctx.adminObsidianSpireService.stepElectrifiedPlayers(ctx, now);
  assert.equal(victim.electrifiedUntil, 0);
  assert.ok(
    rosterEvents.some((e) => e.type === 'PLAYER_ELECTRIFIED_SYNC' && e.shortId === victim.shortId && e.active === false),
    'Expiry must sync PLAYER_ELECTRIFIED_SYNC active=false'
  );
});

test('Obsidian Spire Persistence & Damage: survives world save/hydrate and ignores friendly hits', async () => {
  const { room, auth, addUser, findOpenDrySpots } = createSpireHarness();
  const ctx = room.getRoomContext();
  const spot = findOpenDrySpots(1)[0];

  const owner = addUser({ id: 'ps-owner', username: 'PersistAdmin', elo: 2000, isAdmin: true, canUseAdminCmds: true, isBanned: false }, { magma: true }, spot);
  const attacker = addUser({ id: 'ps-enemy', username: 'SiegeEnemy', elo: 1200, isAdmin: false, isBanned: false }, {}, { x: spot.x + 80, y: spot.y });

  assert.equal((await room.handleAdminSlashCommand(owner.id, '/summon artillery', auth, () => {})).ok, true);
  const placed = await handlePlaceAdminSpireAsync({
    ctx, playerId: owner.id, itemId: MAGMA_SPIRE_ITEM_ID, targetX: spot.x, targetY: spot.y, authService: auth
  });
  assert.equal(placed.ok, true);
  const spire = placed.spire!;

  // Owner hit ignored; enemy hit deals damage
  assert.equal(ctx.adminObsidianSpireService.damageSpire(ctx, spire.id, 500, owner), false);
  assert.equal(spire.hp, OBSIDIAN_SPIRE_MAX_HP);
  assert.equal(ctx.adminObsidianSpireService.damageSpire(ctx, spire.id, 1250, attacker), true);
  assert.equal(spire.hp, OBSIDIAN_SPIRE_MAX_HP - 1250);

  // Round-trip save & hydrate into a fresh WorldRoom
  const saved = serializeWorldRoom(room, 'asia');
  assert.equal(saved.state_json.obsidianSpires?.length, 1);

  const restored = new WorldRoom(20261225, null);
  hydrateWorldRoomFromRow(restored, saved);
  const hydratedSpire = restored.placedObsidianSpires.get(spire.id);
  assert.ok(hydratedSpire, 'Spire must be restored after hydration');
  assert.equal(hydratedSpire.variant, 'magma');
  assert.equal(hydratedSpire.hp, OBSIDIAN_SPIRE_MAX_HP - 1250);
  assert.equal(hydratedSpire.maxHp, OBSIDIAN_SPIRE_MAX_HP);
});
