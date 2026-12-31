import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ADMIN_WHITE_MARBLE_INDEX,
  MARBLE_PALETTE_ORDER,
  PUBLIC_MARBLE_PALETTE_COUNT,
  type PlayerProfileData
} from '../src/models/types.js';
import { JoinWorldSchema } from '../src/websocket/schemas.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import {
  decodeBinarySnapshotToJson,
  encodePlayerBinarySnapshot
} from '../src/world/handlers/player/SnapshotHandler.js';
import { hydrateMembersFromPersistedRecord } from '../src/world/tribes/tribeTypesAndHelpers.js';

const makeAcct = (id: string, username: string, isAdmin: boolean): PlayerProfileData => ({
  id,
  username,
  elo: 1500,
  earnedTitle: null,
  isAdmin,
  isBanned: false,
  banReason: null
});

test('Admin White Marble: all admins auto-default to index 8 (white), can select 0..8, and JoinWorldSchema accepts index 8', () => {
  const room = new WorldRoom(20270101, null);

  assert.equal(MARBLE_PALETTE_ORDER[ADMIN_WHITE_MARBLE_INDEX], 'white');
  assert.equal(PUBLIC_MARBLE_PALETTE_COUNT, 8);
  assert.equal(JoinWorldSchema.safeParse({ type: 'JOIN_WORLD', colorIndex: 8 }).success, true);
  assert.equal(JoinWorldSchema.safeParse({ type: 'JOIN_WORLD', colorIndex: 9 }).success, false);

  // Admin joining without preferredColorIndex auto-defaults to White Marble (8)
  const adminDefault = room.joinPlayer(makeAcct('adm-white-1', 'SovereignDev', true)).player!;
  assert.equal(adminDefault.colorIndex, ADMIN_WHITE_MARBLE_INDEX);
  assert.equal(adminDefault.color, 'white');
  assert.equal(adminDefault.title, 'dev');

  // Admin explicitly requesting White Marble (8) receives White Marble (8)
  const adminExplicit = room.joinPlayer(makeAcct('adm-white-2', 'NicoleDev', true), 8).player!;
  assert.equal(adminExplicit.colorIndex, 8);
  assert.equal(adminExplicit.color, 'white');

  // Option A: Admin explicitly choosing a standard palette (e.g. Crimson = 1) is allowed
  const adminAlt = room.joinPlayer(makeAcct('adm-white-3', 'UndercoverDev', true), 1).player!;
  assert.equal(adminAlt.colorIndex, 1);
  assert.equal(adminAlt.color, 'crimson');
});

test('Admin White Marble Zero-Trust: non-admins cannot spoof colorIndex 8 and auto-roll strictly stays within 0..7', () => {
  const room = new WorldRoom(20270102, null);

  // Non-admin attempting to spoof colorIndex 8 over WebSocket is clamped into 0..7
  const spoofAttempt = room.joinPlayer(makeAcct('plr-spoof-1', 'Spoofer', false), 8).player!;
  assert.ok(
    spoofAttempt.colorIndex >= 0 && spoofAttempt.colorIndex < PUBLIC_MARBLE_PALETTE_COUNT,
    `Expected non-admin spoof attempt to clamp into 0..7, got ${spoofAttempt.colorIndex}`
  );
  assert.notEqual(spoofAttempt.color, 'white');

  // Non-admin sequential auto-assignment across 20 joins never wraps onto index 8
  for (let i = 0; i < 20; i++) {
    const p = room.joinPlayer(makeAcct(`plr-seq-${i}`, `Survivor${i}`, false)).player!;
    assert.ok(
      p.colorIndex >= 0 && p.colorIndex < PUBLIC_MARBLE_PALETTE_COUNT,
      `Expected auto-assigned non-admin colorIndex in 0..7, got ${p.colorIndex} at i=${i}`
    );
    assert.notEqual(p.color, 'white');
  }
});

test('Admin White Marble Binary Snapshot & Tribe Persistence: 18-byte 0x01 frame round-trips colorIndex 8 without bowReloading collision', () => {
  const room = new WorldRoom(20270103, null);
  const now = Date.now();

  const admin = room.joinPlayer(makeAcct('adm-snap-1', 'WhiteMarbleAdmin', true), 8).player!;
  const regular = room.joinPlayer(makeAcct('plr-snap-1', 'CitrineSurvivor', false), 7).player!;
  regular.x = admin.x + 80;
  regular.y = admin.y;

  // Case 1: bowReloading = false
  admin.bowReloadUntil = 0;
  const frameIdle = encodePlayerBinarySnapshot(101, regular, [regular, admin], now);
  assert.equal(frameIdle.byteLength, 8 + 2 * 18 + 2, '18-byte player stride must remain unchanged');
  const decodedIdle = decodeBinarySnapshotToJson(frameIdle) as {
    players: Array<{ shortId: number; colorIndex: number; isBowReloading: boolean }>;
  };
  const admRecIdle = decodedIdle.players.find((p) => p.shortId === admin.shortId)!;
  const regRecIdle = decodedIdle.players.find((p) => p.shortId === regular.shortId)!;
  assert.equal(admRecIdle.colorIndex, 8);
  assert.equal(admRecIdle.isBowReloading, false);
  assert.equal(regRecIdle.colorIndex, 7);

  // Case 2: bowReloading = true simultaneously with colorIndex = 8
  admin.inventory[0] = { itemId: 'wooden_bow', count: 1 };
  admin.activeSlot = 0;
  admin.bowReloadUntil = now + 450;
  const frameReload = encodePlayerBinarySnapshot(102, regular, [regular, admin], now);
  const decodedReload = decodeBinarySnapshotToJson(frameReload) as {
    players: Array<{ shortId: number; colorIndex: number; isBowReloading: boolean }>;
  };
  const admRecReload = decodedReload.players.find((p) => p.shortId === admin.shortId)!;
  assert.equal(admRecReload.colorIndex, 8);
  assert.equal(admRecReload.isBowReloading, true);

  // Persisted Tribe member hydration preserves colorIndex = 8
  const hydrated = hydrateMembersFromPersistedRecord(
    {
      members: [
        {
          playerId: admin.id,
          username: admin.username,
          role: 'chief',
          colorIndex: 8,
          joinedAt: now,
          lastSeenAt: now
        }
      ]
    },
    admin.id,
    admin.username,
    now
  );
  assert.equal(hydrated.get(admin.id)?.colorIndex, 8);
});
