import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFIG } from '../src/config/index.js';
import { getItemDef, RECIPE_BY_ID } from '../src/data/items/index.js';
import { TANK_ITEM_ID } from '../src/models/tankTypes.js';
import {
  VIPER_GRANT_KEY,
  VIPER_HELLFIRE_COOLDOWN_MS,
  VIPER_HELLFIRE_COUNT,
  VIPER_ITEM_ID,
  VIPER_M197_COOLDOWN_MS,
  VIPER_M197_DAMAGE,
  VIPER_MAX_SPEED,
  VIPER_SIDEWINDER_COOLDOWN_MS,
  VIPER_SIDEWINDER_COUNT
} from '../src/models/viperTypes.js';
import type { PlayerProfileData } from '../src/models/types.js';
import { TribeRushAuthService } from '../src/services/AuthService.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import { resetAdminCommandCooldownsForTest } from '../src/world/handlers/admin/AdminCommandHandler.js';
import {
  handlePlaceAdminViperAsync,
  handleViperFireAsync,
  handleViperInputCore,
  handleViperInteractAsync
} from '../src/world/handlers/admin/AdminViperHandler.js';
import { getSurfaceCaveEntrances } from '../src/world/underground/caveGeography.js';
import { getSurfaceMineshaftPortals } from '../src/world/underground/mineshaftGenerator.js';

function createViperHarness() {
  resetAdminCommandCooldownsForTest();
  const room = new WorldRoom(20261224, null);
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

  const findOpenDrySpot = (nearX = CONFIG.SPAWN_CENTER, nearY = CONFIG.SPAWN_CENTER) => {
    const ctx = room.getRoomContext();
    for (let r = 0; r <= 2800; r += 80) {
      for (let a = 0; a < 16; a++) {
        const ang = (a / 16) * Math.PI * 2;
        const x = Math.round(nearX + Math.cos(ang) * r);
        const y = Math.round(nearY + Math.sin(ang) * r);
        if (ctx.adminViperService.canPlaceViperAt(ctx, x, y).ok) {
          return { x, y };
        }
      }
    }
    return { x: nearX, y: nearY };
  };

  const addUser = (profile: PlayerProfileData, grantViper = false, pos?: { x: number; y: number }) => {
    const fullProfile: PlayerProfileData = { ...profile, hasAdminViper: grantViper && profile.isAdmin };
    auth.setMemoryProfileForTest(fullProfile);
    if (grantViper) {
      auth.setMemoryAdminGrantForTest(profile.id, VIPER_GRANT_KEY, true);
    }
    const res = room.joinPlayer(fullProfile);
    assert.equal(res.ok, true);
    const p = res.player!;
    p.spawnProtectedUntil = 0;
    const spot = pos ?? findOpenDrySpot();
    p.x = spot.x;
    p.y = spot.y;
    room.getRoomContext().spatialGrid.insert(p);
    return p;
  };

  return { room, auth, playerEvents, proximityEvents, rosterEvents, addUser, findOpenDrySpot };
}

test('Viper Catalog: ah1z_viper appends cleanly at tail after m1_abrams_tank without shifting netIds', () => {
  const viperDef = getItemDef(VIPER_ITEM_ID);
  const tankDef = getItemDef(TANK_ITEM_ID);
  const m82 = getItemDef('barrett_m82a1');
  assert.ok(viperDef, 'ah1z_viper must exist in catalog');
  assert.ok(tankDef, 'm1_abrams_tank must exist in catalog');
  assert.equal(m82?.netId, 99, 'barrett_m82a1 netId must remain 99');
  assert.equal(viperDef.netId, tankDef.netId + 1, 'ah1z_viper must append directly after m1_abrams_tank');
  assert.equal(viperDef.adminOnlyVehicle, true);
  assert.equal(viperDef.placeable?.kind, 'ah1z_viper');
  assert.equal(viperDef.placeable?.requiresTotem, false);
  assert.equal(viperDef.recipe, undefined);
  assert.equal(RECIPE_BY_ID.has(VIPER_ITEM_ID), false);
});

test('Viper Zero-Trust Security: non-admins and ungranted admins cannot summon, place, /give, or inherit via Tribe vault', async () => {
  const { room, auth, playerEvents, proximityEvents, addUser, findOpenDrySpot } = createViperHarness();
  const ctx = room.getRoomContext();
  const spot = findOpenDrySpot();

  const regular = addUser({ id: 'vp-reg', username: 'RegularPilot', elo: 1200, isAdmin: false, isBanned: false }, false, spot);
  const modNoGrant = addUser(
    { id: 'vp-mod', username: 'ModNoViper', elo: 1400, isAdmin: true, canUseAdminCmds: true, isBanned: false },
    false,
    spot
  );
  const grantedAdmin = addUser(
    { id: 'vp-owner', username: 'ViperAdmin', elo: 1900, isAdmin: true, canUseAdminCmds: true, isBanned: false },
    true,
    spot
  );

  for (const attacker of [regular, modNoGrant]) {
    assert.equal((await room.handleAdminSlashCommand(attacker.id, '/summon viper', auth, () => {})).ok, false);
    assert.equal(ctx.adminViperService.getAdminBlueprintCount(attacker.id), 0);
    const placeRes = await handlePlaceAdminViperAsync({
      ctx, playerId: attacker.id, targetX: spot.x + 60, targetY: spot.y, placementMode: 'stored', authService: auth
    });
    assert.equal(placeRes.ok, false);
    assert.equal(room.handleBlueprintPlaceBuild(attacker.id, VIPER_ITEM_ID, spot.x + 60, spot.y, undefined, undefined, 'stored').ok, false);
  }

  assert.equal((await room.handleAdminSlashCommand(grantedAdmin.id, `/give RegularPilot ${VIPER_ITEM_ID}`, auth, () => {})).ok, false);
  assert.equal(room.handleCraftItem(grantedAdmin.id, VIPER_ITEM_ID).ok, false);
  assert.equal(proximityEvents.some((e) => e.payload.type === 'CHAT_BUBBLE'), false);

  // Personal Blueprint isolation even inside shared Tribe
  assert.equal(room.handleCreateTribe(regular.id, 'SkyClan', 'SKYC', 'public').ok, true);
  assert.equal(room.handleJoinTribe(grantedAdmin.id, regular.tribeId!).ok, true);

  resetAdminCommandCooldownsForTest();
  assert.equal((await room.handleAdminSlashCommand(grantedAdmin.id, '/summon viper', auth, () => {})).ok, true);
  assert.equal(playerEvents.some((e) => e.playerId === grantedAdmin.id && e.payload.type === 'ADMIN_VIPER_SUMMONED'), true);
  assert.equal(ctx.getBlueprintSummaryForPlayer(grantedAdmin).storedBuilds?.[VIPER_ITEM_ID], 1);
  assert.equal(ctx.getBlueprintSummaryForPlayer(regular).storedBuilds?.[VIPER_ITEM_ID] ?? 0, 0);
});

test('Viper Engine 0-100% Gate, Airborne Invulnerability, Live M197 Seat Handover & Total Surface Destruction (Protecting Caves/Mineshafts)', async () => {
  const { room, auth, proximityEvents, rosterEvents, addUser, findOpenDrySpot } = createViperHarness();
  const ctx = room.getRoomContext();
  const spot = findOpenDrySpot();

  const pilot = addUser({ id: 'vp-pilot', username: 'ViperPilot', elo: 2000, isAdmin: true, isBanned: false }, true, spot);
  const gunner = addUser({ id: 'vp-cpg', username: 'TribeCPG', elo: 1300, isAdmin: false, isBanned: false }, false, spot);
  const enemy = addUser({ id: 'vp-enemy', username: 'GroundHostile', elo: 1200, isAdmin: false, isBanned: false }, false, {
    x: spot.x + 120,
    y: spot.y
  });

  assert.equal(room.handleCreateTribe(pilot.id, 'ViperWing', 'VIPR', 'public').ok, true);
  assert.equal(room.handleJoinTribe(gunner.id, pilot.tribeId!).ok, true);
  assert.equal((await room.handleAdminSlashCommand(pilot.id, '/summon viper', auth, () => {})).ok, true);

  let now = 3_000_000;
  const deployed = await handlePlaceAdminViperAsync({
    ctx, playerId: pilot.id, targetX: spot.x, targetY: spot.y, placementMode: 'stored', authService: auth, now
  });
  assert.equal(deployed.ok, true);
  const viper = deployed.viper!;
  viper.heading = 0;
  viper.turretAngle = 0;

  // Outsider cannot board Pilot or Front Gunner
  assert.equal((await handleViperInteractAsync({ ctx, playerId: enemy.id, viperId: viper.id, action: 'board_pilot', authService: auth, now })).ok, false);
  assert.equal((await handleViperInteractAsync({ ctx, playerId: enemy.id, viperId: viper.id, action: 'board_gunner', authService: auth, now })).ok, false);

  // Pilot boards Rear Seat
  assert.equal((await handleViperInteractAsync({ ctx, playerId: pilot.id, viperId: viper.id, action: 'board_pilot', authService: auth, now })).ok, true);
  assert.equal(viper.engineOn, false);
  assert.equal(viper.rpm, 0);

  // 1. Takeoff strictly blocked while engine is OFF or below 100% RPM!
  handleViperInputCore(ctx, pilot.id, { lift: 1 });
  for (let i = 0; i < 20; i++) { now += 50; ctx.adminViperService.step(ctx, 0.05, now); }
  assert.equal(viper.altitude, 0, 'Viper must stay grounded when engine is OFF');

  assert.equal((await handleViperInteractAsync({ ctx, playerId: pilot.id, viperId: viper.id, action: 'toggle_engine', authService: auth, now })).ok, true);
  for (let i = 0; i < 40; i++) { now += 50; ctx.adminViperService.step(ctx, 0.05, now); }
  assert.ok(viper.rpm > 0.3 && viper.rpm < 0.9, 'Engine spools smoothly over ~5.2s');
  assert.equal(viper.altitude, 0, 'Viper must not lift off before reaching 100% RPM');

  // Spool to 100% and climb into airborne flight!
  for (let i = 0; i < 110; i++) { now += 50; ctx.adminViperService.step(ctx, 0.05, now); }
  assert.ok(viper.rpm >= 0.999, 'Engine reaches 100% RPM');
  assert.ok(viper.altitude >= 0.5, 'Viper climbs cleanly after reaching 100% RPM');
  assert.equal(pilot.isAirborneInViper, true, 'Pilot gains server-authoritative Airborne Invulnerability flag');

  // Shift Turbo Sprint Boost: flies significantly faster than normal VIPER_MAX_SPEED!
  handleViperInputCore(ctx, pilot.id, { moveForward: 1, strafe: 0, yaw: 0, lift: 0, boost: true });
  for (let i = 0; i < 30; i++) { now += 50; ctx.adminViperService.step(ctx, 0.05, now); }
  const boostSpd = Math.hypot(viper.vx, viper.vy);
  assert.ok(boostSpd > VIPER_MAX_SPEED + 150, `Shift turbo boost (${Math.round(boostSpd)}) must exceed cruise speed (${VIPER_MAX_SPEED})`);
  handleViperInputCore(ctx, pilot.id, { moveForward: 0, strafe: 0, yaw: 0, lift: 0, boost: false });
  viper.x = spot.x;
  viper.y = spot.y;
  viper.vx = 0;
  viper.vy = 0;

  // Mid-air exit is blocked!
  assert.equal((await handleViperInteractAsync({ ctx, playerId: pilot.id, viperId: viper.id, action: 'exit', authService: auth, now })).ok, false);

  // 2. Airborne Invulnerability: Ground melee swing AND bow arrow CANNOT damage airborne Viper Pilot!
  enemy.inventory[0] = { itemId: 'stone_sword', count: 1 };
  enemy.activeSlot = 0;
  enemy.x = pilot.x - 24;
  enemy.y = pilot.y;
  enemy.angle = 0;
  ctx.spatialGrid.insert(enemy);
  const prevHp = pilot.hp;
  room.handleSwing(enemy.id, 0);
  assert.equal(pilot.hp, prevHp, 'Ground melee sword must NEVER damage airborne AH-1Z Viper Pilot');

  ctx.projectileService.spawnArrow(ctx, {
    ownerId: enemy.id, ownerShortId: enemy.shortId, ownerTribeId: null, ownerName: enemy.username,
    isNpc: false, x: pilot.x - 60, y: pilot.y, angle: 0, charge: 1
  }, now);
  for (let i = 0; i < 10; i++) { now += 30; ctx.projectileService.step(ctx, 0.03, now); }
  assert.equal(pilot.hp, prevHp, 'Ground arrows must NEVER hit airborne AH-1Z Viper Pilot');

  // Land Viper cleanly so Front CPG can board and we can test live M197 seat handover
  handleViperInputCore(ctx, pilot.id, { lift: -1 });
  for (let i = 0; i < 80; i++) { now += 50; ctx.adminViperService.step(ctx, 0.05, now); }
  assert.equal(viper.altitude, 0, 'Viper lands smoothly on dry ground');
  handleViperInputCore(ctx, pilot.id, { lift: 0 });

  // 3. M197 Crazy High Fire Rate (45ms, 60 DMG) hitting aimed ground spot -> Live Handover when Front Gunner boards!
  const aimGroundX = viper.x + 420;
  const aimGroundY = viper.y;
  enemy.x = aimGroundX;
  enemy.y = aimGroundY;
  enemy.hp = 100;
  enemy.isDead = false;
  ctx.spatialGrid.insert(enemy);

  assert.equal((await handleViperFireAsync({ ctx, playerId: pilot.id, action: 'm197_start', aimAngle: 0, targetX: aimGroundX, targetY: aimGroundY, authService: auth, now })).ok, true);
  for (let s = 0; s < 5; s++) {
    now += VIPER_M197_COOLDOWN_MS + 10;
    ctx.adminViperService.step(ctx, 0.05, now);
  }
  const m197FxCount = proximityEvents.filter((e) => e.payload.type === 'VIPER_FIRE_FX' && e.payload.kind === 'm197').length;
  assert.ok(m197FxCount >= 2, 'M197 must fire rapidly at crazy 45ms rotary cadence');
  const groundImpact = proximityEvents.find((e) => e.payload.type === 'VIPER_M197_IMPACT');
  assert.ok(groundImpact && Math.hypot(Number(groundImpact.payload.x) - aimGroundX, Number(groundImpact.payload.y) - aimGroundY) <= 120, 'M197 rounds must hit the ground at aimed cursor');
  assert.ok(enemy.hp <= 100 - VIPER_M197_DAMAGE || enemy.isDead, 'M197 round must deal 60 damage');
  await handleViperFireAsync({ ctx, playerId: pilot.id, action: 'm197_stop', authService: auth, now });

  // Front Tribe Gunner boards -> Rear Pilot is IMMEDIATELY locked out of M197!
  gunner.x = viper.x + 40;
  gunner.y = viper.y;
  assert.equal((await handleViperInteractAsync({ ctx, playerId: gunner.id, viperId: viper.id, action: 'board_gunner', authService: auth, now })).ok, true);
  assert.equal(viper.gunnerPlayerId, gunner.id);

  const pilotLockedM197 = await handleViperFireAsync({ ctx, playerId: pilot.id, action: 'm197_start', aimAngle: 0, authService: auth, now });
  assert.equal(pilotLockedM197.ok, false, 'Pilot must be locked out of M197 while Front Gunner is seated');

  const gunnerM197 = await handleViperFireAsync({ ctx, playerId: gunner.id, action: 'm197_start', aimAngle: 0, authService: auth, now });
  assert.equal(gunnerM197.ok, true, 'Front Gunner has exclusive control of M197');
  await handleViperFireAsync({ ctx, playerId: gunner.id, action: 'm197_stop', authService: auth, now });

  // 4. GTA V Dynamic Missile Switch, 0.18s Hellfire & 0.30s Sidewinder Salvo, and Total Surface Destruction (Caves/Mineshafts Protected!)
  assert.equal(viper.selectedMissile, 'hellfire');
  assert.equal(viper.hellfireAmmo, VIPER_HELLFIRE_COUNT);
  assert.equal(viper.sidewinderAmmo, VIPER_SIDEWINDER_COUNT);

  const blastX = viper.x + 420;
  const blastY = viper.y;
  const wallId = ctx.nextWallId();
  ctx.placedWalls.set(wallId, {
    id: wallId, x: blastX, y: blastY, orientation: 'v', length: 128, thickness: 16,
    ownerId: enemy.id, tribeId: null, hp: 2500, maxHp: 2500, lastDamagedAt: 0, createdAt: now
  });
  const farmKey = `${Math.floor(blastX / 64) * 64 + 32},${Math.floor(blastY / 64) * 64 + 32}`;
  ctx.farmingService.tiles.set(farmKey, {
    key: farmKey, gx: blastX, gy: blastY, ownerId: enemy.id, tribeId: null,
    cropType: 'wheat', stage: 2, stageProgressMs: 0, wateredUntil: 0, createdAt: now
  });

  // Fire Hellfire salvo at 0.18s cadence
  assert.equal((await handleViperFireAsync({ ctx, playerId: pilot.id, action: 'missile', targetX: blastX, targetY: blastY, authService: auth, now })).ok, true);
  assert.equal(viper.hellfireAmmo, VIPER_HELLFIRE_COUNT - 1);
  assert.equal((await handleViperFireAsync({ ctx, playerId: pilot.id, action: 'missile', targetX: blastX, targetY: blastY, authService: auth, now: now + 60 })).ok, false);
  now += VIPER_HELLFIRE_COOLDOWN_MS + 10;
  assert.equal((await handleViperFireAsync({ ctx, playerId: pilot.id, action: 'missile', targetX: blastX, targetY: blastY, authService: auth, now })).ok, true);
  assert.equal(viper.hellfireAmmo, VIPER_HELLFIRE_COUNT - 2);

  for (let i = 0; i < 20; i++) { now += 40; ctx.adminViperService.step(ctx, 0.04, now); }
  assert.equal(proximityEvents.some((e) => e.payload.type === 'VIPER_EXPLOSION' && e.payload.kind === 'hellfire'), true);
  assert.equal(ctx.placedWalls.has(wallId), false, 'AGM-114 Hellfire must obliterate surface walls');
  assert.equal(ctx.farmingService.tiles.has(farmKey), false, 'AGM-114 Hellfire must obliterate surface farmland');

  // Dynamic Switch -> AIM-9X Sidewinder (2x, 0.30s cadence, 1.72x MEGA BLAST, caves/mineshafts stay intact!)
  assert.equal((await handleViperFireAsync({ ctx, playerId: pilot.id, action: 'switch_missile', authService: auth, now })).ok, true);
  assert.equal(viper.selectedMissile, 'sidewinder');

  const cavesBefore = getSurfaceCaveEntrances(ctx.world.seed, ctx.world.size);
  const shaftsBefore = getSurfaceMineshaftPortals(ctx.world.seed, ctx.world.size);
  const targetCave = cavesBefore[0];
  assert.ok(targetCave);
  viper.x = targetCave.x - 360;
  viper.y = targetCave.y;
  assert.equal((await handleViperFireAsync({ ctx, playerId: pilot.id, action: 'missile', targetX: targetCave.x, targetY: targetCave.y, authService: auth, now })).ok, true);
  assert.equal(viper.sidewinderAmmo, VIPER_SIDEWINDER_COUNT - 1);
  now += VIPER_SIDEWINDER_COOLDOWN_MS + 10;
  assert.equal((await handleViperFireAsync({ ctx, playerId: pilot.id, action: 'missile', targetX: targetCave.x, targetY: targetCave.y, authService: auth, now })).ok, true);
  assert.equal(viper.sidewinderAmmo, 0);

  for (let i = 0; i < 20; i++) { now += 40; ctx.adminViperService.step(ctx, 0.04, now); }
  assert.equal(
    proximityEvents.some((e) => e.payload.type === 'VIPER_EXPLOSION' && e.payload.kind === 'sidewinder' && Number(e.payload.scale) >= 1.7),
    true,
    'AIM-9X Sidewinder must trigger massive 1.72x mega explosion'
  );
  assert.equal(getSurfaceCaveEntrances(ctx.world.seed, ctx.world.size).length, cavesBefore.length, 'Caves must remain 100% indestructible');
  assert.equal(getSurfaceMineshaftPortals(ctx.world.seed, ctx.world.size).length, shaftsBefore.length, 'Mineshafts must remain 100% indestructible');

  // 5. Live SQL Revocation immediately strips grant and despawns Viper!
  auth.setMemoryAdminGrantForTest(pilot.id, VIPER_GRANT_KEY, false);
  assert.equal((await handleViperFireAsync({ ctx, playerId: pilot.id, action: 'rearm', authService: auth, now })).ok, false);
  assert.equal(pilot.hasAdminViper, false);
  assert.equal(ctx.placedVipers.has(viper.id), false);
  assert.equal(rosterEvents.some((e) => e.type === 'VIPER_REMOVED' && e.viperId === viper.id), true);
});
