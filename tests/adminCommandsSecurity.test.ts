import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFIG } from '../src/config/index.js';
import type { PlayerProfileData } from '../src/models/types.js';
import { TribeRushAuthService } from '../src/services/AuthService.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import {
  parseSlashCommand,
  resetAdminCommandCooldownsForTest
} from '../src/world/handlers/admin/AdminCommandHandler.js';
import { ARCHIPELAGO_ISLANDS } from '../src/world/terrain/islandArchipelago.js';

function createSecurityHarness() {
  resetAdminCommandCooldownsForTest();
  const room = new WorldRoom(20261205, null);
  const auth = new TribeRushAuthService();
  const playerEvents: Array<{ playerId: string; payload: Record<string, unknown> }> = [];
  const proximityEvents: Array<{ recipients: string[]; payload: Record<string, unknown> }> = [];
  const forcedDisconnects: Array<{
    playerId: string;
    code: number;
    reason: string;
    errorMessage?: string;
  }> = [];

  room.setCallbacks({
    onBinarySnapshot: () => {},
    onPlayerEvent: (playerId, payload) => playerEvents.push({ playerId, payload }),
    onProximityEvent: (recipients, payload) => proximityEvents.push({ recipients, payload }),
    onRosterEvent: () => {}
  });

  const addUser = (profile: PlayerProfileData) => {
    auth.setMemoryProfileForTest(profile);
    const res = room.joinPlayer(profile);
    assert.equal(res.ok, true);
    return res.player!;
  };

  const forceDisconnect = (
    playerId: string,
    code: number,
    reason: string,
    errorMessage?: string
  ) => {
    forcedDisconnects.push({ playerId, code, reason, errorMessage });
    room.removePlayer(playerId);
  };

  return { room, auth, playerEvents, proximityEvents, forcedDisconnects, addUser, forceDisconnect };
}

test('Phase 18 Security: Non-admins and ungranted admins cannot execute /tp, /ban, /kick, /unban and zero chat bubbles leak', async () => {
  const { room, auth, proximityEvents, forcedDisconnects, addUser, forceDisconnect } =
    createSecurityHarness();

  const regular = addUser({
    id: 'sec-regular',
    username: 'RegularPlayer',
    elo: 1200,
    isAdmin: false,
    canUseAdminCmds: false,
    isBanned: false
  });
  const ungrantedAdmin = addUser({
    id: 'sec-admin-nogrant',
    username: 'ModNoGrant',
    elo: 1200,
    isAdmin: true,
    canUseAdminCmds: false,
    isBanned: false
  });
  const victim = addUser({
    id: 'sec-victim',
    username: 'InnocentTarget',
    elo: 1200,
    isAdmin: false,
    canUseAdminCmds: false,
    isBanned: false
  });

  regular.x = CONFIG.SPAWN_CENTER;
  regular.y = CONFIG.SPAWN_CENTER;
  victim.x = CONFIG.SPAWN_CENTER + 45000;
  victim.y = CONFIG.SPAWN_CENTER - 25000;

  // Attempt casing, spacing, and direct chat bypasses by non-admin & ungranted admin
  const attacks = [
    '/tp InnocentTarget',
    '  /TP InnocentTarget  ',
    '/ban InnocentTarget hacked',
    '/BAN InnocentTarget',
    '/kick InnocentTarget',
    '/unban InnocentTarget'
  ];

  for (const cmd of attacks) {
    const r1 = await room.handleAdminSlashCommand(regular.id, cmd, auth, forceDisconnect);
    assert.equal(r1.ok, false, `Regular player must be denied: ${cmd}`);
    const r2 = await room.handleAdminSlashCommand(ungrantedAdmin.id, cmd, auth, forceDisconnect);
    assert.equal(r2.ok, false, `Admin without can_use_admin_cmds must be denied: ${cmd}`);

    // Defense-in-depth: direct handleChatMessage MUST NEVER emit CHAT_BUBBLE for any /command
    const chatRes = room.handleChatMessage(regular.id, cmd);
    assert.equal(chatRes.ok, false);
  }

  // Zero chat bubbles leaked, zero disconnects, regular player did not teleport, victim not banned
  assert.equal(
    proximityEvents.some((e) => e.payload.type === 'CHAT_BUBBLE'),
    false,
    'Slash commands must NEVER broadcast as overhead CHAT_BUBBLE'
  );
  assert.equal(forcedDisconnects.length, 0);
  assert.equal(regular.x, CONFIG.SPAWN_CENTER);
  assert.equal((await auth.getPlayerByIdAsync(victim.id))?.isBanned, false);
});

test('Phase 18 Security: Granted admin /tp lands safely, rejects substring spoofing, enforces live DB revocation & sticky ban against SSO bypass', async () => {
  const { room, auth, playerEvents, forcedDisconnects, addUser, forceDisconnect } =
    createSecurityHarness();

  const superAdmin = addUser({
    id: 'sec-super-admin',
    username: 'Sovereign',
    elo: 1500,
    isAdmin: true,
    canUseAdminCmds: true,
    isBanned: false
  });
  const otherAdmin = addUser({
    id: 'sec-other-admin',
    username: 'CoAdmin',
    elo: 1400,
    isAdmin: true,
    canUseAdminCmds: false,
    isBanned: false
  });
  const hacker = addUser({
    id: 'sec-hacker',
    username: 'SpeedHacker99',
    elo: 1200,
    isAdmin: false,
    canUseAdminCmds: false,
    isBanned: false
  });

  const outerIsland = ARCHIPELAGO_ISLANDS[1];
  superAdmin.x = CONFIG.SPAWN_CENTER;
  superAdmin.y = CONFIG.SPAWN_CENTER;
  hacker.x = outerIsland.cx;
  hacker.y = outerIsland.cy;

  let clock = Date.now() + 10_000;

  // 1. Substring / prefix spoofing must be rejected (exact username or #shortId only)
  const prefixRes = await room.handleAdminSlashCommand(
    superAdmin.id,
    '/tp SpeedHacker',
    auth,
    forceDisconnect,
    clock
  );
  assert.equal(prefixRes.ok, false, 'Prefix substring match must NOT match SpeedHacker99');

  // 2. Exact username /tp succeeds & emits PLAYER_TELEPORTED near target
  clock += 2500;
  const tpRes = await room.handleAdminSlashCommand(
    superAdmin.id,
    '/tp speedhacker99',
    auth,
    forceDisconnect,
    clock
  );
  assert.equal(tpRes.ok, true);
  assert.ok(Math.hypot(superAdmin.x - hacker.x, superAdmin.y - hacker.y) <= 180);
  assert.ok(
    playerEvents.some(
      (e) => e.playerId === superAdmin.id && e.payload.type === 'PLAYER_TELEPORTED'
    )
  );

  // 3. Self-ban and Admin-on-Admin ban MUST be blocked
  clock += 2500;
  const selfBan = await room.handleAdminSlashCommand(
    superAdmin.id,
    '/ban Sovereign testing',
    auth,
    forceDisconnect,
    clock
  );
  assert.equal(selfBan.ok, false);

  clock += 2500;
  const adminOnAdminBan = await room.handleAdminSlashCommand(
    superAdmin.id,
    '/ban CoAdmin coup',
    auth,
    forceDisconnect,
    clock
  );
  assert.equal(adminOnAdminBan.ok, false);
  assert.equal((await auth.getPlayerByIdAsync(otherAdmin.id))?.isBanned, false);

  // 4. Legitimate /ban persists ban, kicks socket with 4003, and removes from world
  clock += 2500;
  const banRes = await room.handleAdminSlashCommand(
    superAdmin.id,
    `/ban #${hacker.shortId} Speed exploit`,
    auth,
    forceDisconnect,
    clock
  );
  assert.equal(banRes.ok, true);
  assert.equal(room.getPlayer(hacker.id), undefined, 'Banned player must be removed from room');
  assert.equal(forcedDisconnects.length, 1);
  assert.equal(forcedDisconnects[0].playerId, hacker.id);
  assert.equal(forcedDisconnects[0].code, 4003);

  const bannedProf = await auth.getPlayerByIdAsync(hacker.id);
  assert.equal(bannedProf?.isBanned, true);
  assert.equal(bannedProf?.banReason, 'Speed exploit');

  // 5. Sticky Ban: Hub SSO re-login with isBanned=false MUST NOT unban the player!
  const afterSsoSync = await auth.upsertFederatedProfile({
    id: hacker.id,
    username: hacker.username,
    isAdmin: false,
    isBanned: false,
    banReason: null
  });
  assert.equal(afterSsoSync.isBanned, true, 'Hub SSO login must NEVER overwrite a Tribe Rush ban');
  assert.equal(afterSsoSync.banReason, 'Speed exploit');

  // 6. /unban restores account cleanly
  clock += 2500;
  const unbanRes = await room.handleAdminSlashCommand(
    superAdmin.id,
    '/unban SpeedHacker99',
    auth,
    forceDisconnect,
    clock
  );
  assert.equal(unbanRes.ok, true);
  assert.equal((await auth.getPlayerByIdAsync(hacker.id))?.isBanned, false);

  // 7. Live Revocation Check: revoking can_use_admin_cmds in DB blocks commands even while online!
  auth.setMemoryProfileForTest({
    id: superAdmin.id,
    username: superAdmin.username,
    elo: 1500,
    isAdmin: true,
    canUseAdminCmds: false,
    isBanned: false
  });
  clock += 2500;
  const revokedRes = await room.handleAdminSlashCommand(
    superAdmin.id,
    '/tp CoAdmin',
    auth,
    forceDisconnect,
    clock
  );
  assert.equal(revokedRes.ok, false, 'Revoked admin grant must be blocked immediately');
  assert.equal(superAdmin.canUseAdminCmds, false, 'Live ActiveWorldPlayer flag must be stripped');
});

test('Phase 18 Security: Quoted username parser handles spaces cleanly', () => {
  const parsed = parseSlashCommand('/ban "Bad Player" Teleport cheat');
  assert.deepEqual(parsed, {
    command: 'ban',
    targetToken: 'Bad Player',
    restArgs: 'Teleport cheat'
  });
});

test('Phase 18 Security: Cooldown, duplicate-name disambiguation, and mid-ocean Pirate Ship /tp deck boarding', async () => {
  const { room, auth, addUser, forceDisconnect } = createSecurityHarness();

  const superAdmin = addUser({
    id: 'sec-super-2',
    username: 'Sovereign',
    elo: 1500,
    isAdmin: true,
    canUseAdminCmds: true,
    isBanned: false
  });
  const twinA = addUser({
    id: 'sec-twin-a',
    username: 'Shadow',
    elo: 1200,
    isAdmin: false,
    canUseAdminCmds: false,
    isBanned: false
  });
  const twinB = addUser({
    id: 'sec-twin-b',
    username: 'shadow',
    elo: 1200,
    isAdmin: false,
    canUseAdminCmds: false,
    isBanned: false
  });

  // Place twinB sailing a Pirate Ship in deep open ocean
  const oceanX = CONFIG.SPAWN_CENTER + 36000;
  const oceanY = CONFIG.SPAWN_CENTER + 18000;
  room.placedBoats.set(77, {
    id: 77,
    ownerId: twinB.id,
    tribeId: null,
    x: oceanX,
    y: oceanY,
    angle: 0.4,
    angularVel: 0,
    wheelAngle: 0,
    speed: 0,
    hp: 3000,
    maxHp: 3000,
    helmPlayerId: twinB.id,
    helmShortId: twinB.shortId,
    createdAt: Date.now()
  });
  twinB.aboardBoatId = 77;
  twinB.boatLocalX = -100;
  twinB.boatLocalY = 0;
  twinB.x = oceanX - 92;
  twinB.y = oceanY - 39;

  let clock = Date.now() + 50_000;

  // 1. Ambiguous duplicate username must be rejected (requires #shortId)
  const ambigRes = await room.handleAdminSlashCommand(
    superAdmin.id,
    '/tp Shadow',
    auth,
    forceDisconnect,
    clock
  );
  assert.equal(ambigRes.ok, false, 'Ambiguous duplicate usernames must require #shortId');

  // 2. Rapid spam within 1000ms cooldown must be rate-limited
  const rapidRes = await room.handleAdminSlashCommand(
    superAdmin.id,
    `/tp #${twinA.shortId}`,
    auth,
    forceDisconnect,
    clock + 200
  );
  assert.equal(rapidRes.ok, false, 'Rapid admin commands within 1000ms must be rate-limited');

  // 3. Mid-ocean /tp via #shortId boards admin cleanly onto target Pirate Ship deck
  clock += 1500;
  const boatTpRes = await room.handleAdminSlashCommand(
    superAdmin.id,
    `/tp #${twinB.shortId}`,
    auth,
    forceDisconnect,
    clock
  );
  assert.equal(boatTpRes.ok, true);
  assert.equal(superAdmin.aboardBoatId, 77, 'Admin must board target Pirate Ship deck mid-ocean');
  assert.ok(
    Math.hypot(superAdmin.x - twinB.x, superAdmin.y - twinB.y) <= 180,
    'Admin must land right next to sailing target on deck'
  );
});
