import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  PlayerSaveService,
  sanitizeGameSettings,
  sanitizeTouchHudLayout,
  type SavedPlayerWorldState
} from '../src/services/PlayerSaveService.js';
import { WorldRoom } from '../src/world/WorldRoom.js';

function createFakeSupabase(initialRows: Record<string, Record<string, unknown>> = {}) {
  const rows = new Map<string, Record<string, unknown>>(Object.entries(initialRows));
  const client = {
    from: (_table: string) => ({
      select: () => ({
        eq: (_col: string, id: string) => ({
          maybeSingle: async () => ({ data: rows.get(id) ?? null, error: null })
        })
      }),
      upsert: async (row: Record<string, unknown>) => {
        rows.set(String(row.owner_id), { ...row });
        return { error: null };
      },
      update: (patch: Record<string, unknown>) => ({
        eq: async (_col: string, id: string) => {
          const cur = rows.get(id);
          if (cur) rows.set(id, { ...cur, ...patch });
          return { error: null };
        }
      }),
      delete: () => ({
        eq: async (_col: string, id: string) => {
          rows.delete(id);
          return { error: null };
        }
      })
    })
  };
  return { client: client as any, rows };
}

describe('Account-Synced Mobile Touch Controls & Entry Lobby Clan Tag Persistence', () => {
  it('sanitizes, clamps, and rejects invalid mobile HUD layout payloads cleanly', () => {
    const clean = sanitizeTouchHudLayout({
      atk: { x: 1.4, y: -0.2, scale: 3.5, opacity: 0.1 },
      sprint: [0.01, 0.99, 0.2, 2.0],
      joystick: { x: 0.1456, y: 0.7612, scale: 1.254, opacity: 0.854 },
      pickup: { x: 0.87, y: 0.56, scale: 1.1, opacity: 0.94 },
      evilExtraProp: 'should-be-stripped'
    });
    assert.ok(clean);
    assert.equal(clean.v, 1);
    assert.deepEqual(clean.atk, { x: 0.95, y: 0.1, scale: 1.6, opacity: 0.45 });
    assert.deepEqual(clean.sprint, { x: 0.05, y: 0.92, scale: 0.7, opacity: 1 });
    assert.deepEqual(clean.joystick, { x: 0.146, y: 0.761, scale: 1.25, opacity: 0.85 });
    assert.equal('evilExtraProp' in (clean as unknown as Record<string, unknown>), false);
    assert.ok(JSON.stringify(clean).length < 260, 'Compact touchLayout JSON must stay under 260 bytes');

    assert.equal(sanitizeTouchHudLayout(null), null);
    assert.equal(sanitizeTouchHudLayout({ atk: { x: Number.NaN, y: 0.5, scale: 1 } }), null);
    assert.equal(sanitizeTouchHudLayout({ atk: { x: 0.8, y: 0.8, scale: 1 } }), null);
  });

  it('persists custom mobile controls per account across Supabase cold reload AND preserves them across death/join inventory clears', async () => {
    const ownerId = 'account-nicole-uuid';
    const fake = createFakeSupabase();
    const saveSvc = new PlayerSaveService(true, fake.client);

    const customLayout = sanitizeTouchHudLayout({
      atk: { x: 0.84, y: 0.72, scale: 1.35, opacity: 0.95 },
      sprint: { x: 0.72, y: 0.80, scale: 1.15, opacity: 0.85 },
      joystick: { x: 0.16, y: 0.78, scale: 1.10, opacity: 0.82 },
      pickup: { x: 0.85, y: 0.50, scale: 1.05, opacity: 0.90 }
    })!;

    // 1. Save controls before player ever enters world (player_state has touchLayout only)
    const saved = await saveSvc.saveTouchHudLayout(ownerId, customLayout);
    assert.deepEqual(saved, customLayout);
    assert.ok(fake.rows.has(ownerId), 'Row must not be pruned while touchLayout is saved');

    // 2. Cold-load from fresh PlayerSaveService instance -> touchLayout restores, playerState remains null
    const freshSvc1 = new PlayerSaveService(true, fake.client);
    const loaded1 = await freshSvc1.loadPlayerSaveStrict(ownerId, 1, 0);
    assert.equal(loaded1.ok, true);
    assert.equal(loaded1.save?.playerState, null);
    assert.deepEqual(loaded1.save?.touchLayout, customLayout);

    // 3. Save world inventory + coordinates -> both world state AND touchLayout coexist in player_state JSONB
    const worldState: SavedPlayerWorldState = {
      x: 260400,
      y: 260200,
      hp: 94,
      stamina: 88,
      hunger: 77,
      activeSlot: 2,
      homeHutId: null,
      tribeId: null,
      hadBuildPermission: false,
      worldSeed: 20265511,
      savedAt: Date.now()
    };
    await freshSvc1.savePlayerInventory(ownerId, { bp: false, s: [[0, 'wood', 12]] }, worldState);

    const freshSvc2 = new PlayerSaveService(true, fake.client);
    const loaded2 = await freshSvc2.loadPlayerSaveStrict(ownerId, 1, 0);
    assert.equal(loaded2.save?.playerState?.x, 260400);
    assert.deepEqual(loaded2.save?.touchLayout, customLayout);

    // 4. Simulate player death / join-consume clearPlayerInventory(ownerId, true)
    //    World inventory & coordinates MUST clear (anti-dupe), while touchLayout MUST survive!
    await freshSvc2.clearPlayerInventory(ownerId, true);
    const freshSvc3 = new PlayerSaveService(true, fake.client);
    const loaded3 = await freshSvc3.loadPlayerSaveStrict(ownerId, 1, 0);
    assert.equal(loaded3.ok, true);
    assert.equal(loaded3.save?.inventory, null);
    assert.equal(loaded3.save?.playerState, null);
    assert.deepEqual(loaded3.save?.touchLayout, customLayout);

    // 5. Explicit reset to default (null) prunes the empty save row cleanly
    await freshSvc3.saveTouchHudLayout(ownerId, null);
    assert.equal(fake.rows.has(ownerId), false, 'Empty row should prune once controls reset to default');
  });

  it('resolves live Tribe Clan tag for lobby display only when the player belongs to a Tribe', () => {
    const room = new WorldRoom(20265512);
    const solo = room.joinPlayer({ id: 'lobby-solo', username: 'SoloPlayer', elo: 1500, isAdmin: false }).player!;
    const chief = room.joinPlayer({ id: 'lobby-chief', username: 'nicole', elo: 1500, isAdmin: false }).player!;

    assert.equal(room.tribeManager.findTribeIdForMember(solo.id), null);
    assert.equal(room.tribeManager.findTribeIdForMember(chief.id), null);

    const created = room.handleCreateTribe(chief.id, 'Iron Vanguard', 'IRON', 'public');
    assert.equal(created.ok, true);

    const chiefTribeId = room.tribeManager.findTribeIdForMember(chief.id);
    assert.ok(chiefTribeId);
    assert.equal(room.tribeManager.getTribeMeta(chiefTribeId)?.tag, 'IRON');
    assert.equal(room.tribeManager.findTribeIdForMember(solo.id), null);
  });

  it('sanitizes movable mobile hotbar and account-synced audio + keybind settings across death clears', async () => {
    const cleanLayout = sanitizeTouchHudLayout({
      atk: { x: 0.89, y: 0.78, scale: 1.0, opacity: 0.92 },
      sprint: { x: 0.79, y: 0.84, scale: 1.0, opacity: 0.88 },
      joystick: { x: 0.14, y: 0.76, scale: 1.0, opacity: 0.85 },
      pickup: { x: 0.87, y: 0.56, scale: 1.0, opacity: 0.94 },
      hotbar: { x: 0.02, y: 0.88, scale: 2.1, opacity: 0.96 }
    });
    assert.ok(cleanLayout?.hotbar);
    assert.deepEqual(cleanLayout.hotbar, { x: 0.1, y: 0.88, scale: 1.25, opacity: 0.96 });

    assert.equal(sanitizeGameSettings({ shaderQuality: 'high' })?.graphicsConfig?.fireShadows, true);
    assert.equal(sanitizeGameSettings({ shaderQuality: 'vanilla' })?.graphicsConfig?.fireShadows, false);
    assert.equal(sanitizeGameSettings({
      shaderQuality: 'custom', graphicsConfig: { fireShadows: false }
    })?.graphicsConfig?.fireShadows, false);

    const cleanSettings = sanitizeGameSettings({
      mainVolume: 145,
      ambienceVolume: -10,
      shaderQuality: 'custom',
      targetFps: 120,
      graphicsConfig: {
        shadows: true,
        shadowDarkness: 999,
        shadowLength: 20,
        contactAo: false,
        cloudShadows: true,
        sunWarmth: 120,
        moonGlow: -40,
        airHaze: 75,
        acesGrading: true,
        waterCaustics: true,
        waterRefl: 135,
        leafSss: true,
        fireGi: 110,
        fireShadows: true,
        embers: false,
        webglPbr: true,
        resScale: 50
      },
      keybinds: {
        moveUp: 'KeyI',
        moveLeft: 'MetaLeft', // Blocked OS key must fall back cleanly to default KeyA
        pickup: 'KeyH',
        evilAction: 'KeyZ'
      }
    });
    assert.ok(cleanSettings);
    assert.equal(cleanSettings.mainVolume, 100);
    assert.equal(cleanSettings.ambienceVolume, 0);
    assert.equal(cleanSettings.shaderQuality, 'custom');
    assert.equal(cleanSettings.graphicsConfig?.shadowDarkness, 100);
    assert.equal(cleanSettings.graphicsConfig?.shadowLength, 50);
    assert.equal(cleanSettings.graphicsConfig?.moonGlow, 0);
    assert.equal(cleanSettings.graphicsConfig?.nightDarkness, 85);
    for (const [input, expected] of [[-10, 0], [0, 0], [37, 37], [110, 100]]) {
      const saved = sanitizeGameSettings({
        ...cleanSettings, shaderQuality: 'custom', graphicsConfig: { nightDarkness: input }
      });
      assert.equal(saved?.graphicsConfig?.nightDarkness, expected);
      assert.equal(sanitizeGameSettings(saved)?.graphicsConfig?.nightDarkness, expected);
    }
    for (const preset of ['vanilla', 'high', 'ultra']) {
      const saved = sanitizeGameSettings({ ...cleanSettings, shaderQuality: preset });
      assert.equal(saved?.graphicsConfig?.nightDarkness, preset === 'vanilla' ? 55 : 85);
    }
    assert.equal(cleanSettings.graphicsConfig?.resScale, 50);
    assert.equal(cleanSettings.graphicsConfig?.embers, false);
    assert.equal(cleanSettings.targetFps, 120);
    assert.equal(sanitizeGameSettings({ mainVolume: 80, ambienceVolume: 50, targetFps: 30 })?.targetFps, 30);
    assert.equal(sanitizeGameSettings({ mainVolume: 80, ambienceVolume: 50, targetFps: 60 })?.targetFps, 60);
    assert.equal(sanitizeGameSettings({ mainVolume: 80, ambienceVolume: 50, targetFps: 999 })?.targetFps, 60);
    assert.equal(sanitizeGameSettings({ mainVolume: 80, ambienceVolume: 50 })?.targetFps, 60);
    assert.equal(sanitizeGameSettings({ mainVolume: 80, ambienceVolume: 50, shaderQuality: 'vanilla' })?.shaderQuality, 'vanilla');
    assert.equal(sanitizeGameSettings({ mainVolume: 80, ambienceVolume: 50, shaderQuality: 'ultra' })?.shaderQuality, 'ultra');
    assert.equal(sanitizeGameSettings({ mainVolume: 80, ambienceVolume: 50, shaderQuality: 'hacked' })?.shaderQuality, 'high');
    assert.equal(sanitizeGameSettings({ mainVolume: 80, ambienceVolume: 50 })?.shaderQuality, 'high');
    assert.equal(cleanSettings.keybinds.moveUp, 'KeyI');
    assert.equal(cleanSettings.keybinds.moveLeft, 'KeyA');
    assert.equal(cleanSettings.keybinds.pickup, 'KeyH');

    const ownerId = 'account-settings-uuid';
    const fake = createFakeSupabase();
    const saveSvc = new PlayerSaveService(true, fake.client);
    await saveSvc.saveTouchHudLayout(ownerId, cleanLayout);
    await saveSvc.saveGameSettings(ownerId, cleanSettings);

    // Simulate death inventory clear -> both touchLayout (with hotbar) and gameSettings survive
    await saveSvc.clearPlayerInventory(ownerId, true);
    const fresh = new PlayerSaveService(true, fake.client);
    const loaded = await fresh.loadPlayerSaveStrict(ownerId, 1, 0);
    assert.equal(loaded.ok, true);
    assert.deepEqual(loaded.save?.touchLayout?.hotbar, cleanLayout.hotbar);
    assert.deepEqual(loaded.save?.gameSettings, cleanSettings);
  });
});
