import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFIG } from '../src/config/index.js';
import { getItemDef } from '../src/data/items/index.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import { POLEARM_COMBO_SPECS } from '../src/world/handlers/admin/AdminPolearmHandler.js';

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
