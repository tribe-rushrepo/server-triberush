import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFIG } from '../src/config/index.js';
import { getItemDef, RECIPE_BY_ID } from '../src/data/items/index.js';
import type { PlayerProfileData } from '../src/models/types.js';
import { TribeRushAuthService } from '../src/services/AuthService.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import {
  BARRETT_FIRE_COOLDOWN_MS,
  BARRETT_ITEM_ID,
  BARRETT_M82_GRANT_KEY,
  BARRETT_MAG_SIZE,
  BARRETT_RELOAD_MS,
  handleBarrettFireAsync,
  handleBarrettReloadAsync
} from '../src/world/handlers/admin/AdminBarrettHandler.js';
import { resetAdminCommandCooldownsForTest } from '../src/world/handlers/admin/AdminCommandHandler.js';
import { LIMITLESS_GRANT_KEY } from '../src/world/handlers/admin/AdminLimitlessHandler.js';

function createBarrettHarness() {
  resetAdminCommandCooldownsForTest();
  const room = new WorldRoom(20261215, null);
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

  const addUser = (profile: PlayerProfileData, grantBarrett = false) => {
    const fullProfile: PlayerProfileData = { ...profile, hasAdminBarrettM82: grantBarrett && profile.isAdmin };
    auth.setMemoryProfileForTest(fullProfile);
    if (grantBarrett) {
      auth.setMemoryAdminGrantForTest(profile.id, BARRETT_M82_GRANT_KEY, true);
    }
    const res = room.joinPlayer(fullProfile);
    assert.equal(res.ok, true);
    const p = res.player!;
    p.spawnProtectedUntil = 0;
    p.x = CONFIG.SPAWN_CENTER;
    p.y = CONFIG.SPAWN_CENTER;
    room.getRoomContext().spatialGrid.insert(p);
    return p;
  };

  return { room, auth, playerEvents, proximityEvents, rosterEvents, addUser };
}

test('Phase 27 Catalog: barrett_m82a1 appends cleanly at netId 99, non-craftable, preserving prior netIds', () => {
  const m82 = getItemDef(BARRETT_ITEM_ID);
  const kitsune = getItemDef('mask_kitsune');
  assert.ok(m82, 'barrett_m82a1 must exist in catalog');
  assert.equal(kitsune?.netId, 98, 'Existing item netIds must not shift');
  assert.equal(m82.netId, 99, 'barrett_m82a1 must append at netId 99');
  assert.equal(m82.handStyle, 'barrett_m82');
  assert.equal(m82.maxStack, 1);
  assert.equal(m82.adminOnlyWeapon, true);
  assert.equal(m82.recipe, undefined);
  assert.equal(RECIPE_BY_ID.has(BARRETT_ITEM_ID), false);
});

test('Phase 27 Security: Non-admins and ungranted admins are denied /give m82, firing, and giving to ungranted players', async () => {
  const { room, auth, proximityEvents, addUser } = createBarrettHarness();
  const ctx = room.getRoomContext();

  const regular = addUser({ id: 'm82-reg', username: 'RegularPlayer', elo: 1200, isAdmin: false, isBanned: false });
  const modNoGrant = addUser({
    id: 'm82-mod',
    username: 'ModNoGrant',
    elo: 1300,
    isAdmin: true,
    canUseAdminCmds: true,
    isBanned: false
  });
  const grantedAdmin = addUser(
    { id: 'm82-owner', username: 'OwnerAdmin', elo: 1800, isAdmin: true, canUseAdminCmds: true, isBanned: false },
    true
  );

  for (const attacker of [regular, modNoGrant]) {
    const r1 = await room.handleAdminSlashCommand(attacker.id, '/give m82', auth, () => {});
    const r2 = await room.handleAdminSlashCommand(attacker.id, '/give barrett_m82a1', auth, () => {});
    assert.equal(r1.ok, false);
    assert.equal(r2.ok, false);
    assert.equal(attacker.inventory.some((s) => s?.itemId === BARRETT_ITEM_ID), false);

    // Even if somehow injected into slot 0, firing must reject & strip!
    attacker.inventory[0] = { itemId: BARRETT_ITEM_ID, count: 1 };
    attacker.activeSlot = 0;
    const fire = await handleBarrettFireAsync({ ctx, playerId: attacker.id, authService: auth, angle: 0, isAds: true });
    assert.equal(fire.ok, false);
    assert.equal(attacker.inventory[0], null, 'Unauthorized player holding M82 must be stripped immediately');
  }

  // Granted admin cannot leak M82 to a regular player or ungranted admin!
  const leakToReg = await room.handleAdminSlashCommand(grantedAdmin.id, '/give RegularPlayer m82', auth, () => {});
  assert.equal(leakToReg.ok, false);
  assert.equal(regular.inventory.some((s) => s?.itemId === BARRETT_ITEM_ID), false);

  resetAdminCommandCooldownsForTest();
  const leakToMod = await room.handleAdminSlashCommand(grantedAdmin.id, '/give ModNoGrant m82', auth, () => {});
  assert.equal(leakToMod.ok, false);
  assert.equal(modNoGrant.inventory.some((s) => s?.itemId === BARRETT_ITEM_ID), false);

  assert.equal(proximityEvents.some((e) => e.payload.type === 'CHAT_BUBBLE'), false, 'No slash leak in chat');
});

test('Phase 27 Anti-Leak: /give m82 uses first open slot, blocks drop/chest/sign, and vanishes on death without spilling', async () => {
  const { room, auth, addUser } = createBarrettHarness();
  const ctx = room.getRoomContext();

  const admin = addUser(
    { id: 'm82-admin-leak', username: 'NicoleDev', elo: 1800, isAdmin: true, canUseAdminCmds: true, isBanned: false },
    true
  );
  admin.inventory[0] = { itemId: 'wood', count: 10 };

  const giveRes = await room.handleAdminSlashCommand(admin.id, '/give m82', auth, () => {});
  assert.equal(giveRes.ok, true);
  assert.equal(admin.inventory[0]?.itemId, 'wood');
  assert.equal(admin.inventory[1]?.itemId, BARRETT_ITEM_ID, 'Should spawn into first open slot (Slot 2)');
  assert.equal(admin.m82Ammo, BARRETT_MAG_SIZE);

  // Duplicate prevention: running /give m82 again keeps only 1 rifle
  resetAdminCommandCooldownsForTest();
  admin.m82Ammo = 3;
  const dupRes = await room.handleAdminSlashCommand(admin.id, '/give m82', auth, () => {});
  assert.equal(dupRes.ok, true);
  assert.equal(admin.inventory.filter((s) => s?.itemId === BARRETT_ITEM_ID).length, 1);
  assert.equal(admin.m82Ammo, BARRETT_MAG_SIZE);

  // Drop blocked
  admin.activeSlot = 1;
  const dropRes = room.handleDropHeldItem(admin.id, false, 'inventory', 1);
  assert.equal(dropRes.ok, false);
  assert.equal(admin.inventory[1]?.itemId, BARRETT_ITEM_ID);

  // Chest storage & chest sign blocked
  const chestId = ctx.nextChestId();
  ctx.placedChests.set(chestId, {
    id: chestId,
    x: admin.x + 40,
    y: admin.y,
    radius: 24,
    ownerId: admin.id,
    ownerTribeId: null,
    slots: Array(CONFIG.CHEST_SLOTS).fill(null),
    createdAt: Date.now()
  });
  const moveRes = room.handleMoveSlot(admin.id, 'inventory', 1, 'chest', 0, chestId);
  assert.equal(moveRes.ok, false);
  assert.equal(ctx.placedChests.get(chestId)?.slots[0], null);
  const signRes = room.handleSetChestSign(admin.id, chestId, BARRETT_ITEM_ID);
  assert.equal(signRes.ok, false);

  // Death vanishes M82 without spawning any ground drop, while regular wood still drops!
  const spawnedDrops: string[] = [];
  ctx.combatService.spillAllInventoryLoot(admin, {
    onSpawnDrop: (itemId) => spawnedDrops.push(itemId)
  });
  assert.equal(spawnedDrops.includes('wood'), true);
  assert.equal(spawnedDrops.includes(BARRETT_ITEM_ID), false, 'Barrett M82A1 must NEVER spill on death');
  assert.equal(admin.inventory[1], null);
});

test('Phase 27 Ballistics, Gore, Cooldown, Reload, Occlusion, Spawn Shield, Infinity & Live Revocation', async () => {
  const { room, auth, proximityEvents, addUser } = createBarrettHarness();
  const ctx = room.getRoomContext();

  const sniper = addUser(
    { id: 'm82-sniper', username: 'SniperDev', elo: 1800, isAdmin: true, isBanned: false },
    true
  );
  const rival = addUser({ id: 'm82-rival', username: 'RivalTarget', elo: 1200, isAdmin: false, isBanned: false });
  const listener = addUser({ id: 'm82-listener', username: 'NearbyListener', elo: 1200, isAdmin: false, isBanned: false });

  sniper.x = CONFIG.SPAWN_CENTER;
  sniper.y = CONFIG.SPAWN_CENTER;
  rival.x = CONFIG.SPAWN_CENTER + 420;
  rival.y = CONFIG.SPAWN_CENTER;
  listener.x = CONFIG.SPAWN_CENTER + 900;
  listener.y = CONFIG.SPAWN_CENTER + 200;
  ctx.spatialGrid.insert(sniper);
  ctx.spatialGrid.insert(rival);
  ctx.spatialGrid.insert(listener);

  await room.handleAdminSlashCommand(sniper.id, '/give m82', auth, () => {});
  sniper.activeSlot = 0;

  let t = 1_000_000;

  // 1. Spawn Protection blocks damage & gore
  rival.spawnProtectedUntil = t + 10_000;
  const shieldShot = await handleBarrettFireAsync({ ctx, playerId: sniper.id, authService: auth, angle: 0, isAds: true, now: t });
  assert.equal(shieldShot.ok, true);
  assert.equal(shieldShot.ammo, 9);
  assert.equal(rival.hp, rival.maxHp);
  assert.equal(proximityEvents.some((e) => e.payload.type === 'M82_GORE_FX'), false);
  assert.equal(
    proximityEvents.some((e) => e.payload.type === 'M82_SHOT_FX' && e.recipients.includes(listener.id)),
    true,
    'Nearby listener must receive M82_SHOT_FX for lowered spatial sound'
  );

  // 2. Cooldown enforced (< 560ms rejected)
  const spamShot = await handleBarrettFireAsync({ ctx, playerId: sniper.id, authService: auth, angle: 0, isAds: true, now: t + 150 });
  assert.equal(spamShot.ok, false);

  // 3. Gojo Infinity deflects .50 BMG cleanly
  t += BARRETT_FIRE_COOLDOWN_MS + 50;
  rival.spawnProtectedUntil = 0;
  rival.isAdmin = true;
  rival.hasLimitless = true;
  rival.limitlessActive = true;
  rival.infinityActive = true;
  auth.setMemoryAdminGrantForTest(rival.id, LIMITLESS_GRANT_KEY, true);
  const infShot = await handleBarrettFireAsync({ ctx, playerId: sniper.id, authService: auth, angle: 0, isAds: true, now: t });
  assert.equal(infShot.ok, true);
  assert.equal(rival.hp, rival.maxHp);
  assert.equal(proximityEvents.some((e) => e.payload.type === 'M82_GORE_FX'), false);
  rival.isAdmin = false;
  rival.hasLimitless = false;
  rival.limitlessActive = false;
  rival.infinityActive = false;

  // 4. Wooden Wall physically blocks bullet & takes anti-materiel damage (does NOT hit player behind it)
  t += BARRETT_FIRE_COOLDOWN_MS + 50;
  const wallId = ctx.nextWallId();
  ctx.placedWalls.set(wallId, {
    id: wallId,
    x: CONFIG.SPAWN_CENTER + 220,
    y: CONFIG.SPAWN_CENTER,
    orientation: 'v',
    length: CONFIG.WALL_LENGTH,
    thickness: CONFIG.WALL_THICKNESS,
    ownerId: rival.id,
    tribeId: null,
    hp: 2500,
    maxHp: 2500,
    lastDamagedAt: 0,
    createdAt: t
  });
  const wallShot = await handleBarrettFireAsync({ ctx, playerId: sniper.id, authService: auth, angle: 0, isAds: true, now: t });
  assert.equal(wallShot.ok, true);
  assert.equal(wallShot.hitKind, 'wall');
  assert.equal(ctx.placedWalls.get(wallId)?.hp, 2500 - 420);
  assert.equal(rival.hp, rival.maxHp);
  ctx.placedWalls.delete(wallId);

  // 5. Lethal ADS shot on unprotected rival emits Barrett-ONLY M82_GORE_FX (lethal: true)
  t += BARRETT_FIRE_COOLDOWN_MS + 50;
  const lethalShot = await handleBarrettFireAsync({ ctx, playerId: sniper.id, authService: auth, angle: 0, isAds: true, now: t });
  assert.equal(lethalShot.ok, true);
  assert.equal(lethalShot.hitKind, 'player');
  assert.equal(rival.isDead, true);
  const goreFx = proximityEvents.find((e) => e.payload.type === 'M82_GORE_FX');
  assert.ok(goreFx, 'Barrett hit on player must emit M82_GORE_FX');
  assert.equal(goreFx.payload.lethal, true);

  // 6. Tactical 4-stage reload (3350ms): blocks mid-reload fire, refills to 10/10 after completion
  t += 100;
  const relRes = await handleBarrettReloadAsync({ ctx, playerId: sniper.id, authService: auth, now: t });
  assert.equal(relRes.ok, true);
  assert.equal(relRes.durationMs, BARRETT_RELOAD_MS);
  assert.ok(proximityEvents.some((e) => e.payload.type === 'M82_RELOAD_FX'));
  const midReloadFire = await handleBarrettFireAsync({ ctx, playerId: sniper.id, authService: auth, angle: 0, isAds: false, now: t + 1200 });
  assert.equal(midReloadFire.ok, false);
  const postReloadFire = await handleBarrettFireAsync({ ctx, playerId: sniper.id, authService: auth, angle: 0, isAds: false, now: t + BARRETT_RELOAD_MS + 20 });
  assert.equal(postReloadFire.ok, true);
  assert.equal(postReloadFire.ammo, BARRETT_MAG_SIZE - 1);

  // 7. Live SQL grant revocation immediately strips rifle on next fire attempt
  auth.setMemoryAdminGrantForTest(sniper.id, BARRETT_M82_GRANT_KEY, false);
  const revokedFire = await handleBarrettFireAsync({
    ctx,
    playerId: sniper.id,
    authService: auth,
    angle: 0,
    isAds: true,
    now: t + BARRETT_RELOAD_MS + BARRETT_FIRE_COOLDOWN_MS + 100
  });
  assert.equal(revokedFire.ok, false);
  assert.equal(sniper.hasAdminBarrettM82, false);
  assert.equal(sniper.inventory.some((s) => s?.itemId === BARRETT_ITEM_ID), false);

  // 8. Reconnect with restored inventory strips Barrett if SQL grant is missing
  const rejoinRes = room.joinPlayer(
    { id: 'm82-revoked-join', username: 'RevokedJoin', elo: 1200, isAdmin: true, hasAdminBarrettM82: false, isBanned: false },
    0,
    {
      hasBackpack: false,
      unlockedSlots: 8,
      inventory: [{ itemId: BARRETT_ITEM_ID, count: 1 }, { itemId: 'wood', count: 5 }, null, null, null, null, null, null]
    }
  );
  assert.equal(rejoinRes.ok, true);
  assert.equal(rejoinRes.player?.inventory[0], null, 'Revoked Barrett must be stripped on join/reconnect');
  assert.equal(rejoinRes.player?.inventory[1]?.itemId, 'wood');
});
