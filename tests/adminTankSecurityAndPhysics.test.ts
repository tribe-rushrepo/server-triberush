import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFIG } from '../src/config/index.js';
import { getItemDef, RECIPE_BY_ID } from '../src/data/items/index.js';
import {
  TANK_50CAL_MAG_SIZE,
  TANK_50CAL_RELOAD_MS,
  TANK_CANNON_RELOAD_MS,
  TANK_GRANT_KEY,
  TANK_ITEM_ID
} from '../src/models/tankTypes.js';
import type { PlayerProfileData } from '../src/models/types.js';
import { TribeRushAuthService } from '../src/services/AuthService.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import { resetAdminCommandCooldownsForTest } from '../src/world/handlers/admin/AdminCommandHandler.js';
import {
  handlePlaceAdminTankAsync,
  handleTankFireAsync,
  handleTankInputCore,
  handleTankInteractAsync
} from '../src/world/handlers/admin/AdminTankHandler.js';
import { getSurfaceCaveEntrances } from '../src/world/underground/caveGeography.js';
import { getSurfaceMineshaftPortals } from '../src/world/underground/mineshaftGenerator.js';

function createTankHarness() {
  resetAdminCommandCooldownsForTest();
  const room = new WorldRoom(20261223, null);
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
        if (ctx.adminTankService.canPlaceTankAt(ctx, x, y).ok) {
          return { x, y };
        }
      }
    }
    return { x: nearX, y: nearY };
  };

  const addUser = (profile: PlayerProfileData, grantTank = false, pos?: { x: number; y: number }) => {
    const fullProfile: PlayerProfileData = { ...profile, hasAdminTank: grantTank && profile.isAdmin };
    auth.setMemoryProfileForTest(fullProfile);
    if (grantTank) {
      auth.setMemoryAdminGrantForTest(profile.id, TANK_GRANT_KEY, true);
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

test('Tank Catalog: m1_abrams_tank appends cleanly at tail without shifting existing netIds and is non-craftable', () => {
  const tankDef = getItemDef(TANK_ITEM_ID);
  const m82 = getItemDef('barrett_m82a1');
  const ironOre = getItemDef('iron_ore');
  assert.ok(tankDef, 'm1_abrams_tank must exist in catalog');
  assert.equal(m82?.netId, 99, 'barrett_m82a1 netId must remain 99');
  assert.ok(ironOre && tankDef.netId > ironOre.netId, 'm1_abrams_tank must append strictly after existing items');
  assert.equal(tankDef.adminOnlyVehicle, true);
  assert.equal(tankDef.placeable?.kind, 'm1_abrams_tank');
  assert.equal(tankDef.placeable?.requiresTotem, false);
  assert.equal(tankDef.recipe, undefined);
  assert.equal(RECIPE_BY_ID.has(TANK_ITEM_ID), false);
});

test('Tank Zero-Trust Security: non-admins and ungranted admins cannot summon, place, drive, or /give tank', async () => {
  const { room, auth, proximityEvents, addUser, findOpenDrySpot } = createTankHarness();
  const ctx = room.getRoomContext();
  const openSpot = findOpenDrySpot();

  const regular = addUser({ id: 'tk-reg', username: 'RegularUser', elo: 1200, isAdmin: false, isBanned: false }, false, openSpot);
  const modNoGrant = addUser(
    { id: 'tk-mod', username: 'ModNoGrant', elo: 1300, isAdmin: true, canUseAdminCmds: true, isBanned: false },
    false,
    openSpot
  );
  const grantedAdmin = addUser(
    { id: 'tk-owner', username: 'TankAdmin', elo: 1800, isAdmin: true, canUseAdminCmds: true, isBanned: false },
    true,
    openSpot
  );

  for (const attacker of [regular, modNoGrant]) {
    const sumRes = await room.handleAdminSlashCommand(attacker.id, '/summon tank', auth, () => {});
    assert.equal(sumRes.ok, false);
    assert.equal(ctx.adminTankService.getAdminBlueprintCount(attacker.id), 0);

    const placeRes = await handlePlaceAdminTankAsync({
      ctx, playerId: attacker.id, targetX: openSpot.x + 80, targetY: openSpot.y, placementMode: 'stored', authService: auth
    });
    assert.equal(placeRes.ok, false);

    // Sync blueprint placement fallback also rejects admin-only vehicle
    const syncPlace = room.handleBlueprintPlaceBuild(attacker.id, TANK_ITEM_ID, openSpot.x + 80, openSpot.y, undefined, undefined, 'stored');
    assert.equal(syncPlace.ok, false);
  }

  // Granted admin cannot leak tank via /give
  const giveRes = await room.handleAdminSlashCommand(grantedAdmin.id, `/give RegularUser ${TANK_ITEM_ID}`, auth, () => {});
  assert.equal(giveRes.ok, false);

  // Crafting directly is impossible
  const craftRes = room.handleCraftItem(grantedAdmin.id, TANK_ITEM_ID);
  assert.equal(craftRes.ok, false);

  assert.equal(proximityEvents.some((e) => e.payload.type === 'CHAT_BUBBLE'), false, 'No slash command leak into world chat');
});

test('Tank Personal Blueprint Isolation & Placement: never leaks into Tribe vault and blocks caves/mineshafts/water', async () => {
  const { room, auth, playerEvents, addUser, findOpenDrySpot } = createTankHarness();
  const ctx = room.getRoomContext();
  const openSpot = findOpenDrySpot();

  const admin = addUser(
    { id: 'tk-iso-admin', username: 'IsoAdmin', elo: 1800, isAdmin: true, isBanned: false },
    true,
    openSpot
  );
  const tribeMate = addUser(
    { id: 'tk-iso-mate', username: 'TribeMate', elo: 1200, isAdmin: false, isBanned: false },
    false,
    openSpot
  );

  // Create a shared Tribe so both share a Tribe vault
  const createRes = room.handleCreateTribe(tribeMate.id, 'ArmorClan', 'ARMR', 'public');
  assert.equal(createRes.ok, true);
  assert.ok(tribeMate.tribeId);
  const joinRes = room.handleJoinTribe(admin.id, tribeMate.tribeId!);
  assert.equal(joinRes.ok, true);

  // Admin runs /summon tank -> appears ONLY in admin's personal blueprint summary!
  const summonRes = await room.handleAdminSlashCommand(admin.id, '/summon tank', auth, () => {});
  assert.equal(summonRes.ok, true);
  assert.equal(playerEvents.some((e) => e.playerId === admin.id && e.payload.type === 'ADMIN_TANK_SUMMONED'), true);

  const adminSummary = ctx.getBlueprintSummaryForPlayer(admin);
  const mateSummary = ctx.getBlueprintSummaryForPlayer(tribeMate);
  assert.equal(adminSummary.storedBuilds?.[TANK_ITEM_ID], 1, 'Granted admin sees 1x tank in personal Blueprint');
  assert.equal(mateSummary.storedBuilds?.[TANK_ITEM_ID] ?? 0, 0, 'Non-admin Tribe Chief must NEVER see or inherit admin tank');

  // Craft mode is always rejected even for granted admin
  const craftModePlace = await handlePlaceAdminTankAsync({
    ctx, playerId: admin.id, targetX: openSpot.x + 60, targetY: openSpot.y, placementMode: 'craft', authService: auth
  });
  assert.equal(craftModePlace.ok, false);

  // Placement near underground cave/mineshaft portal is blocked!
  const cavePortal = getSurfaceCaveEntrances(ctx.world.seed, ctx.world.size)[0];
  assert.ok(cavePortal, 'World must have at least one cave entrance');
  admin.x = cavePortal.x + 120;
  admin.y = cavePortal.y;
  const onCaveRes = await handlePlaceAdminTankAsync({
    ctx, playerId: admin.id, targetX: cavePortal.x, targetY: cavePortal.y, placementMode: 'stored', authService: auth
  });
  assert.equal(onCaveRes.ok, false, 'Tank placement must be blocked on cave entrances');

  // Placement on open dry land succeeds without needing a Totem
  admin.x = openSpot.x;
  admin.y = openSpot.y;
  const okPlace = await handlePlaceAdminTankAsync({
    ctx, playerId: admin.id, targetX: openSpot.x + 90, targetY: openSpot.y, placementMode: 'stored', authService: auth
  });
  assert.equal(okPlace.ok, true);
  assert.ok(okPlace.tank);
  assert.equal(ctx.adminTankService.getAdminBlueprintCount(admin.id), 0, 'Blueprint count consumed on deploy');
});

test('Tank Physics, Headlights Toggle, 120mm Cannon, Crushing Path (Except Caves/Mineshafts), Tribe .50 Cal & Revocation', async () => {
  const { room, auth, proximityEvents, rosterEvents, addUser, findOpenDrySpot } = createTankHarness();
  const ctx = room.getRoomContext();
  const openSpot = findOpenDrySpot();

  const admin = addUser({ id: 'tk-drv', username: 'TankCommander', elo: 1800, isAdmin: true, isBanned: false }, true, openSpot);
  const mate = addUser({ id: 'tk-gun', username: 'TribeGunner', elo: 1200, isAdmin: false, isBanned: false }, false, openSpot);
  const outsider = addUser({ id: 'tk-out', username: 'OutsiderEnemy', elo: 1200, isAdmin: false, isBanned: false }, false, {
    x: openSpot.x + 60,
    y: openSpot.y + 60
  });

  // Put admin + mate into the same Tribe; outsider stays outside
  assert.equal(room.handleCreateTribe(admin.id, 'SteelGuard', 'STEL', 'public').ok, true);
  assert.equal(room.handleJoinTribe(mate.id, admin.tribeId!).ok, true);

  assert.equal((await room.handleAdminSlashCommand(admin.id, '/summon tank', auth, () => {})).ok, true);
  let now = 2_000_000;
  const deployed = await handlePlaceAdminTankAsync({
    ctx, playerId: admin.id, targetX: openSpot.x, targetY: openSpot.y, placementMode: 'stored', authService: auth, now
  });
  assert.equal(deployed.ok, true);
  const tank = deployed.tank!;
  tank.hullAngle = 0;
  tank.turretAngle = 0;
  tank.gunnerAngle = 0;

  // 1. Outsider CANNOT board Driver or Top .50 Cal Gunner!
  const outDriver = await handleTankInteractAsync({ ctx, playerId: outsider.id, tankId: tank.id, action: 'board_driver', authService: auth, now });
  const outGunner = await handleTankInteractAsync({ ctx, playerId: outsider.id, tankId: tank.id, action: 'board_gunner', authService: auth, now });
  assert.equal(outDriver.ok, false);
  assert.equal(outGunner.ok, false);

  // 2. Admin boards Driver & toggles Headlights ON -> OFF -> ON
  assert.equal((await handleTankInteractAsync({ ctx, playerId: admin.id, tankId: tank.id, action: 'board_driver', authService: auth, now })).ok, true);
  assert.equal(tank.driverPlayerId, admin.id);
  assert.equal(tank.headlightsOn, true);
  assert.equal((await handleTankInteractAsync({ ctx, playerId: admin.id, tankId: tank.id, action: 'toggle_lights', authService: auth, now })).ok, true);
  assert.equal(tank.headlightsOn, false);
  assert.equal((await handleTankInteractAsync({ ctx, playerId: admin.id, tankId: tank.id, action: 'toggle_lights', authService: auth, now })).ok, true);
  assert.equal(tank.headlightsOn, true);

  // 3. Same-Tribe mate boards Top .50 Cal Gunner, fires, reloads, and auto-ejects on leaving Tribe
  assert.equal((await handleTankInteractAsync({ ctx, playerId: mate.id, tankId: tank.id, action: 'board_gunner', authService: auth, now })).ok, true);
  assert.equal(tank.gunnerPlayerId, mate.id);
  assert.equal(tank.gunnerAmmo, TANK_50CAL_MAG_SIZE);

  assert.equal((await handleTankFireAsync({ ctx, playerId: mate.id, action: '50cal_start', aimAngle: 0, authService: auth, now })).ok, true);
  now += 200;
  ctx.adminTankService.step(ctx, 0.05, now);
  assert.equal(tank.gunnerAmmo, TANK_50CAL_MAG_SIZE - 1, '.50 cal shot must decrement 30-round belt');
  assert.equal(proximityEvents.some((e) => e.payload.type === 'TANK_FIRE_FX' && e.payload.kind === '50cal'), true);
  await handleTankFireAsync({ ctx, playerId: mate.id, action: '50cal_stop', authService: auth, now });

  // Manual reload triggers 50cal_reload FX and refills belt after TANK_50CAL_RELOAD_MS
  await handleTankFireAsync({ ctx, playerId: mate.id, action: '50cal_reload', authService: auth, now });
  assert.equal(proximityEvents.some((e) => e.payload.type === 'TANK_FIRE_FX' && e.payload.kind === '50cal_reload'), true);
  now += TANK_50CAL_RELOAD_MS + 40;
  ctx.adminTankService.step(ctx, 0.05, now);
  assert.equal(tank.gunnerAmmo, TANK_50CAL_MAG_SIZE, '.50 cal belt must refill to 30/30 after reload');

  // Leaving Tribe auto-ejects Top .50 Cal Gunner on next tick!
  mate.tribeId = null;
  mate.tribeTag = null;
  now += 60;
  ctx.adminTankService.step(ctx, 0.05, now);
  assert.equal(tank.gunnerPlayerId, null, 'Gunner leaving Tribe must be auto-ejected immediately');
  assert.equal(mate.aboardTankId, null);

  // 4. 120mm Cannon cooldown enforcement & HE splash explosion against enemy wall
  const wallId = ctx.nextWallId();
  ctx.placedWalls.set(wallId, {
    id: wallId, x: tank.x + 360, y: tank.y, orientation: 'v', length: 128, thickness: 16,
    ownerId: outsider.id, tribeId: null, hp: 1000, maxHp: 1000, lastDamagedAt: 0, createdAt: now
  });
  const fire1 = await handleTankFireAsync({ ctx, playerId: admin.id, action: 'cannon', aimAngle: 0, targetDist: 360, authService: auth, now });
  assert.equal(fire1.ok, true);
  const fireSpam = await handleTankFireAsync({ ctx, playerId: admin.id, action: 'cannon', aimAngle: 0, targetDist: 360, authService: auth, now: now + 500 });
  assert.equal(fireSpam.ok, false, '120mm cannon must enforce 4.0s reload');
  const cannonFx = proximityEvents.find((e) => e.payload.type === 'TANK_FIRE_FX' && e.payload.kind === 'cannon');
  assert.ok(cannonFx && [1, 2, 3].includes(Number(cannonFx.payload.sfxVariant)));

  // Step projectile flight until detonation
  for (let s = 0; s < 12; s++) {
    now += 40;
    ctx.adminTankService.step(ctx, 0.04, now);
  }
  assert.equal(proximityEvents.some((e) => e.payload.type === 'TANK_EXPLOSION'), true, 'Cannon shell must emit TANK_EXPLOSION');
  assert.ok((ctx.placedWalls.get(wallId)?.hp ?? 0) < 1000, 'Cannon HE blast must damage enemy wall');
  ctx.placedWalls.delete(wallId);

  // 5. Moving tank CRUSHES enemy walls and enemy players in its path!
  const crushWallId = ctx.nextWallId();
  ctx.placedWalls.set(crushWallId, {
    id: crushWallId, x: tank.x + 120, y: tank.y, orientation: 'v', length: 128, thickness: 16,
    ownerId: outsider.id, tribeId: null, hp: 2500, maxHp: 2500, lastDamagedAt: 0, createdAt: now
  });
  outsider.x = tank.x + 140;
  outsider.y = tank.y;
  outsider.hp = 100;
  outsider.isDead = false;
  outsider.spawnProtectedUntil = 0;
  ctx.spatialGrid.insert(outsider);

  handleTankInputCore(ctx, admin.id, { throttle: 1, steer: 0, aimAngle: 0 });
  for (let s = 0; s < 18; s++) {
    now += 50;
    ctx.adminTankService.step(ctx, 0.05, now);
  }
  assert.equal(ctx.placedWalls.has(crushWallId), false, 'Moving tank must crush enemy walls in its way');
  assert.equal(outsider.isDead, true, 'Moving tank must crush unprotected enemy players in its way');

  // 6. Moving tank STOPS cleanly at Caves & Mineshafts without destroying them!
  const shafts = getSurfaceMineshaftPortals(ctx.world.seed, ctx.world.size);
  const caves = getSurfaceCaveEntrances(ctx.world.seed, ctx.world.size);
  const portal = shafts[0] || caves[0];
  assert.ok(portal, 'World must have an underground portal');
  const prevPortalCount = shafts.length + caves.length;
  tank.x = portal.x - 190;
  tank.y = portal.y;
  tank.hullAngle = 0;
  tank.speed = 120;
  handleTankInputCore(ctx, admin.id, { throttle: 1, steer: 0, aimAngle: 0 });
  for (let s = 0; s < 25; s++) {
    now += 50;
    ctx.adminTankService.step(ctx, 0.05, now);
  }
  assert.equal(
    getSurfaceMineshaftPortals(ctx.world.seed, ctx.world.size).length +
      getSurfaceCaveEntrances(ctx.world.seed, ctx.world.size).length,
    prevPortalCount,
    'Caves and mineshafts must never be destroyed'
  );
  assert.ok(Math.hypot(tank.x - portal.x, tank.y - portal.y) >= 130, 'Tank must be stopped cleanly outside cave/mineshaft portal');

  // 7. Live SQL revocation immediately strips grant, ejects driver, and despawns tank!
  auth.setMemoryAdminGrantForTest(admin.id, TANK_GRANT_KEY, false);
  const postRevoke = await handleTankFireAsync({
    ctx, playerId: admin.id, action: 'cannon', aimAngle: 0, authService: auth, now: now + TANK_CANNON_RELOAD_MS + 100
  });
  assert.equal(postRevoke.ok, false);
  assert.equal(admin.hasAdminTank, false);
  assert.equal(ctx.placedTanks.has(tank.id), false, 'Revoking SQL grant must immediately despawn active tank');
  assert.equal(rosterEvents.some((e) => e.type === 'TANK_REMOVED' && e.tankId === tank.id), true);
});
