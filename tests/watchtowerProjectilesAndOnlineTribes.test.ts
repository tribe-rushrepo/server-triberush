import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFIG } from '../src/config/index.js';
import type { PlayerProfileData } from '../src/models/types.js';
import { TribeRushAuthService } from '../src/services/AuthService.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import {
  BARRETT_ITEM_ID,
  BARRETT_M82_GRANT_KEY,
  handleBarrettFireAsync
} from '../src/world/handlers/admin/AdminBarrettHandler.js';

const makeAcct = (id: string, username: string, isAdmin = false): PlayerProfileData => ({
  id,
  username,
  elo: 1600,
  earnedTitle: null,
  isAdmin,
  canUseAdminCmds: isAdmin,
  hasAdminBarrettM82: isAdmin,
  isBanned: false,
  banReason: null
});

test('Tribe Visibility: only Tribes with at least one online member appear in getTribeSummaries and accept joins', () => {
  const room = new WorldRoom(20261217, null);
  const chief = room.joinPlayer(makeAcct('tr-chief-1', 'Nicole')).player!;
  const member = room.joinPlayer(makeAcct('tr-mem-1', 'Hart')).player!;
  const outsider = room.joinPlayer(makeAcct('tr-out-1', 'Scout')).player!;

  const created = room.handleCreateTribe(chief.id, 'Hexe Vanguard', 'HEXE', 'public');
  assert.equal(created.ok, true);
  const tribeId = created.tribe!.id;
  assert.equal(room.handleJoinTribe(member.id, tribeId).ok, true);

  assert.ok(
    room.getTribeSummaries().some((t) => t.id === tribeId),
    'Tribe with online members must be visible'
  );

  // One member logs out -> still 1 online member, so Tribe stays visible
  room.removePlayer(member.id);
  assert.ok(
    room.getTribeSummaries().some((t) => t.id === tribeId),
    'Tribe must stay visible while at least one member is online'
  );

  // Last online member logs out -> Tribe disappears from public summaries & rejects join attempts
  room.removePlayer(chief.id);
  assert.equal(
    room.getTribeSummaries().some((t) => t.id === tribeId),
    false,
    'Tribe with zero online members must not be shown'
  );
  const joinOffline = room.handleJoinTribe(outsider.id, tribeId);
  assert.equal(joinOffline.ok, false, 'Outsider cannot join a Tribe while all members are offline');

  // Member reconnects -> permanent membership restores and Tribe immediately reappears
  const rejoined = room.joinPlayer(makeAcct('tr-mem-1', 'Hart')).player!;
  assert.equal(rejoined.tribeId, tribeId);
  assert.ok(
    room.getTribeSummaries().some((t) => t.id === tribeId),
    'Tribe must immediately reappear when a member logs back in'
  );
});

test('Watchtower Elevation: Bow arrows clear own Watchtower, Wooden Walls, and Closed Wall Gates while ground shots stay blocked', () => {
  const room = new WorldRoom(20261217, null);
  const ctx = room.getRoomContext();
  const baseX = CONFIG.SPAWN_CENTER;
  const baseY = CONFIG.SPAWN_CENTER;

  // Clear trees/rocks along the test corridor so only placed walls/structures are tested
  for (const t of room.world.trees) {
    if (Math.hypot(t.x - baseX, t.y - baseY) < 700) t.destroyedAt = 1;
  }
  for (const r of room.world.rocks) {
    if (Math.hypot(r.x - baseX, r.y - baseY) < 700) r.destroyedAt = 1;
  }

  const archer = room.joinPlayer(makeAcct('wt-bow-1', 'TowerArcher')).player!;
  const target = room.joinPlayer(makeAcct('wt-bow-2', 'RaiderTarget')).player!;
  archer.spawnProtectedUntil = 0;
  target.spawnProtectedUntil = 0;
  archer.inventory[0] = { itemId: 'wooden_bow', count: 1 };
  archer.inventory[1] = { itemId: 'arrow', count: 10 };
  archer.activeSlot = 0;
  archer.angle = 0;

  // Place a Watchtower at (baseX, baseY), a vertical Wooden Wall at baseX + 110, and a closed Wall Gate at baseX + 170
  ctx.placedStructures.set(9001, {
    id: 9001,
    kind: 'watchtower',
    x: baseX,
    y: baseY,
    tilesW: 2,
    tilesH: 2,
    rotationQuarter: 0,
    hp: 320,
    maxHp: 320,
    ownerId: archer.id,
    tribeId: null,
    createdAt: Date.now(),
    lastDamagedAt: 0
  });
  ctx.placedWalls.set(9002, {
    id: 9002,
    x: baseX + 110,
    y: baseY,
    orientation: 'v',
    length: 128,
    thickness: 24,
    hp: 150,
    maxHp: 150,
    ownerId: archer.id,
    tribeId: null,
    createdAt: Date.now(),
    lastDamagedAt: 0
  });
  ctx.placedStructures.set(9003, {
    id: 9003,
    kind: 'wall_gate',
    x: baseX + 170,
    y: baseY,
    tilesW: 2,
    tilesH: 1,
    rotationQuarter: 1,
    gateOpen: false,
    hp: 180,
    maxHp: 180,
    ownerId: archer.id,
    tribeId: null,
    createdAt: Date.now(),
    lastDamagedAt: 0
  });

  // 1. Standing on top of Watchtower -> arrow clears Watchtower, Wall, and Closed Gate to hit Target at baseX + 260
  archer.x = baseX;
  archer.y = baseY;
  target.x = baseX + 260;
  target.y = baseY;
  ctx.spatialGrid.clear();
  ctx.spatialGrid.insert(archer);
  ctx.spatialGrid.insert(target);

  const hpBeforeTowerShot = target.hp;
  const t0 = Date.now();
  assert.equal(room.handleBowAction(archer.id, 'start', 0).ok, true);
  archer.bowChargeStartedAt = t0 - CONFIG.BOW_FULL_CHARGE_MS;
  const firedTower = room.handleBowAction(archer.id, 'release', 0);
  assert.equal(firedTower.ok, true);

  for (let step = 0; step < 30 && room.projectileService.arrows.size > 0; step++) {
    room.projectileService.step(ctx, 0.05, t0 + (step + 1) * 50);
  }
  assert.ok(
    target.hp < hpBeforeTowerShot,
    'Arrow fired from atop a Watchtower must clear own Watchtower, Wooden Wall, and Closed Wall Gate'
  );

  // 2. Standing at ground level behind the exact same wall -> arrow must be blocked by the wall
  target.hp = target.maxHp;
  archer.x = baseX + 68; // Outside Watchtower parapet, still behind wall at baseX + 110
  archer.y = baseY;
  archer.bowReloadUntil = 0;
  ctx.spatialGrid.clear();
  ctx.spatialGrid.insert(archer);
  ctx.spatialGrid.insert(target);

  const t1 = t0 + 2000;
  assert.equal(room.handleBowAction(archer.id, 'start', 0).ok, true);
  archer.bowChargeStartedAt = t1 - CONFIG.BOW_FULL_CHARGE_MS;
  const firedGround = room.handleBowAction(archer.id, 'release', 0);
  assert.equal(firedGround.ok, true);

  for (let step = 0; step < 30 && room.projectileService.arrows.size > 0; step++) {
    room.projectileService.step(ctx, 0.05, t1 + (step + 1) * 50);
  }
  assert.equal(
    target.hp,
    target.maxHp,
    'Ground-level arrow behind a Wooden Wall must remain blocked by the wall'
  );
});

test('Watchtower Elevation: Barrett M82A1 clears own Watchtower, Wooden Walls, and Closed Wall Gates while ground shots stay blocked', async () => {
  const room = new WorldRoom(20261217, null);
  const auth = new TribeRushAuthService();
  const ctx = room.getRoomContext();
  const baseX = CONFIG.SPAWN_CENTER;
  const baseY = CONFIG.SPAWN_CENTER;

  for (const t of room.world.trees) {
    if (Math.hypot(t.x - baseX, t.y - baseY) < 900) t.destroyedAt = 1;
  }
  for (const r of room.world.rocks) {
    if (Math.hypot(r.x - baseX, r.y - baseY) < 900) r.destroyedAt = 1;
  }

  const sniperProfile = makeAcct('wt-m82-1', 'NicoleAdmin', true);
  auth.setMemoryProfileForTest(sniperProfile);
  auth.setMemoryAdminGrantForTest(sniperProfile.id, BARRETT_M82_GRANT_KEY, true);
  const sniper = room.joinPlayer(sniperProfile).player!;
  const target = room.joinPlayer(makeAcct('wt-m82-2', 'TargetDummy')).player!;
  sniper.spawnProtectedUntil = 0;
  target.spawnProtectedUntil = 0;
  sniper.inventory[0] = { itemId: BARRETT_ITEM_ID, count: 1 };
  sniper.activeSlot = 0;
  sniper.m82Ammo = 10;

  ctx.placedStructures.set(9101, {
    id: 9101,
    kind: 'watchtower',
    x: baseX,
    y: baseY,
    tilesW: 2,
    tilesH: 2,
    rotationQuarter: 0,
    hp: 320,
    maxHp: 320,
    ownerId: sniper.id,
    tribeId: null,
    createdAt: Date.now(),
    lastDamagedAt: 0
  });
  ctx.placedWalls.set(9102, {
    id: 9102,
    x: baseX + 120,
    y: baseY,
    orientation: 'v',
    length: 128,
    thickness: 24,
    hp: 150,
    maxHp: 150,
    ownerId: sniper.id,
    tribeId: null,
    createdAt: Date.now(),
    lastDamagedAt: 0
  });

  // 1. Elevated on Watchtower -> clears Watchtower & Wall and hits Target
  sniper.x = baseX;
  sniper.y = baseY;
  target.x = baseX + 340;
  target.y = baseY;
  const now = Date.now();
  const resTower = await handleBarrettFireAsync({
    ctx,
    playerId: sniper.id,
    authService: auth,
    angle: 0,
    isAds: true,
    now
  });
  assert.equal(resTower.ok, true);
  assert.equal(resTower.hitKind, 'player', 'Barrett shot from atop Watchtower must hit target over Wooden Wall');

  // 2. Ground level behind the same wall -> blocked by wall
  target.isDead = false;
  target.hp = target.maxHp;
  sniper.x = baseX + 75;
  sniper.y = baseY;
  const resGround = await handleBarrettFireAsync({
    ctx,
    playerId: sniper.id,
    authService: auth,
    angle: 0,
    isAds: true,
    now: now + 2000
  });
  assert.equal(resGround.ok, true);
  assert.equal(resGround.hitKind, 'wall', 'Ground-level Barrett shot behind a wall must still be blocked');
});
