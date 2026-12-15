import assert from 'node:assert/strict';
import test from 'node:test';
import { getItemDef, RECIPE_BY_ID } from '../src/data/items/index.js';
import type { PlayerProfileData } from '../src/models/types.js';
import { TribeRushAuthService } from '../src/services/AuthService.js';
import { decodeCompactInventory, encodeCompactInventory } from '../src/services/PlayerSaveService.js';
import { KITSUNE_MASK_GRANT_KEY, sanitizeRestoredMaskForPlayer } from '../src/world/handlers/player/CosmeticSlotHandler.js';
import { handleAdminSlashCommandCore, resetAdminCommandCooldownsForTest } from '../src/world/handlers/admin/AdminCommandHandler.js';
import { encodeNpcBinaryFrame } from '../src/world/npcs/npcCombatAi.js';
import { NPC_SNAPSHOT_HEADER_BYTES, NPC_SNAPSHOT_STRIDE } from '../src/world/npcs/npcTribeTypes.js';
import { WorldRoom } from '../src/world/WorldRoom.js';

function makeProfile(id: string, username: string, isAdmin = false, hasAdminKitsuneMask = false): PlayerProfileData {
  return {
    id,
    username,
    elo: 1400,
    isAdmin,
    hasAdminKitsuneMask,
    isBanned: false
  };
}

test('Phase 25: Craftable masks equip, swap, unequip, and block non-cosmetic items', () => {
  const room = new WorldRoom(52001);
  const rosterEvents: Record<string, unknown>[] = [];
  room.setCallbacks({
    onBinarySnapshot: () => {},
    onRosterEvent: (ev) => rosterEvents.push(ev)
  });

  const joined = room.joinPlayer(makeProfile('p25-1', 'MaskCrafter'));
  assert.equal(joined.ok, true);
  const p = joined.player!;

  // Kitsune Mask must NEVER have a craft recipe
  assert.equal(RECIPE_BY_ID.has('mask_kitsune'), false);
  assert.equal(getItemDef('mask_kitsune')?.adminOnlyCosmetic, true);
  assert.equal(room.handleCraftItem(p.id, 'mask_kitsune').ok, false);

  // Craft Tribal Wood Mask (8 wood + 2 rope + 2 feather + 2 coal)
  room.addItemToSlots(p.inventory, p.unlockedSlots, 'wood', 8);
  room.addItemToSlots(p.inventory, p.unlockedSlots, 'rope', 2);
  room.addItemToSlots(p.inventory, p.unlockedSlots, 'feather', 2);
  room.addItemToSlots(p.inventory, p.unlockedSlots, 'coal', 2);
  assert.equal(room.handleCraftItem(p.id, 'mask_tribal_wood').ok, true);

  // Reject dragging non-cosmetic item into cosmetic_head
  p.inventory[7] = { itemId: 'wood', count: 3 };
  const badMove = room.handleMoveSlot(p.id, 'inventory', 7, 'cosmetic_head', 0);
  assert.equal(badMove.ok, false);
  assert.equal(p.equippedMaskId ?? null, null);

  // Equip Tribal Wood Mask via handleEquipCosmetic
  const tribalSlot = p.inventory.findIndex((s) => s?.itemId === 'mask_tribal_wood');
  assert.ok(tribalSlot >= 0);
  const eq1 = room.handleEquipCosmetic(p.id, { slotIndex: tribalSlot });
  assert.equal(eq1.ok, true);
  assert.equal(p.equippedMaskId, 'mask_tribal_wood');
  assert.equal(p.inventory[tribalSlot], null);
  assert.ok(
    rosterEvents.some((e) => e.type === 'PLAYER_COSMETIC_SYNC' && e.shortId === p.shortId && e.maskId === 'mask_tribal_wood')
  );

  // Swap atomically with Bone War Mask in slot 2
  p.inventory[2] = { itemId: 'mask_bone_war', count: 1 };
  const eq2 = room.handleMoveSlot(p.id, 'inventory', 2, 'cosmetic_head', 0);
  assert.equal(eq2.ok, true);
  assert.equal(p.equippedMaskId, 'mask_bone_war');
  assert.equal(p.inventory[2]?.itemId, 'mask_tribal_wood');

  // Block unequipping into full inventory without losing worn mask
  for (let i = 0; i < p.unlockedSlots; i++) {
    if (!p.inventory[i]) p.inventory[i] = { itemId: 'stick', count: 1 };
  }
  const blockedUnequip = room.handleUnequipCosmetic(p.id, 'head');
  assert.equal(blockedUnequip.ok, false);
  assert.equal(p.equippedMaskId, 'mask_bone_war');

  // Free one slot and unequip cleanly
  p.inventory[0] = null;
  const unEq = room.handleUnequipCosmetic(p.id, 'head');
  assert.equal(unEq.ok, true);
  assert.equal(p.equippedMaskId, null);
  assert.equal(p.inventory[0]?.itemId, 'mask_bone_war');
});

test('Phase 25: Admin SQL Kitsune Mask enforces zero-trust grants and stays bound', async () => {
  const auth = new TribeRushAuthService();
  const room = new WorldRoom(52002);

  // Non-admin rejected
  const regJoin = room.joinPlayer(makeProfile('p25-reg', 'RegularPlayer', false, false));
  assert.equal(regJoin.ok, true);
  assert.equal(room.handleEquipCosmetic('p25-reg', { itemId: 'mask_kitsune' }).ok, false);

  // Admin without SQL grant rejected
  const adminNoGrant = room.joinPlayer(makeProfile('p25-adm0', 'AdminNoGrant', true, false));
  assert.equal(adminNoGrant.ok, true);
  assert.equal(room.handleEquipCosmetic('p25-adm0', { itemId: 'mask_kitsune' }).ok, false);

  // Verify AuthService grant workflow with memory grant table
  auth.setMemoryAdminGrantForTest('p25-adm1', KITSUNE_MASK_GRANT_KEY, true);
  const adminJoin = room.joinPlayer(makeProfile('p25-adm1', 'AdminKitsune', true, true));
  assert.equal(adminJoin.ok, true);
  const admin = adminJoin.player!;

  // Equip craftable mask first, then switch to Kitsune Mask -> craftable mask returns to bag
  admin.inventory[0] = { itemId: 'mask_tribal_wood', count: 1 };
  assert.equal(room.handleEquipCosmetic(admin.id, { slotIndex: 0 }).ok, true);
  assert.equal(admin.equippedMaskId, 'mask_tribal_wood');

  const eqKitsune = room.handleEquipCosmetic(admin.id, { itemId: 'mask_kitsune' });
  assert.equal(eqKitsune.ok, true);
  assert.equal(admin.equippedMaskId, 'mask_kitsune');
  assert.equal(admin.inventory[0]?.itemId, 'mask_tribal_wood');

  // Unequip Kitsune works even when inventory is completely full (remains bound in Admin Wardrobe)
  for (let i = 0; i < admin.unlockedSlots; i++) {
    if (!admin.inventory[i]) admin.inventory[i] = { itemId: 'wood', count: 1 };
  }
  const unEqKitsune = room.handleUnequipCosmetic(admin.id, 'head');
  assert.equal(unEqKitsune.ok, true);
  assert.equal(admin.equippedMaskId, null);
  assert.equal(admin.inventory.some((s) => s?.itemId === 'mask_kitsune'), false);

  // Revocation strips mask_kitsune on restore
  assert.equal(sanitizeRestoredMaskForPlayer('mask_kitsune', true, true), 'mask_kitsune');
  assert.equal(sanitizeRestoredMaskForPlayer('mask_kitsune', true, false), null);
  assert.equal(sanitizeRestoredMaskForPlayer('mask_kitsune', false, true), null);
});

test('Phase 25: Equipped mask persists in compact PlayerSaveService JSONB', () => {
  const slots = Array(32).fill(null);
  slots[0] = { itemId: 'wooden_bow', count: 1 };
  const encoded = encodeCompactInventory(slots, 32, true, true, [{ itemId: 'arrow', count: 20 }, null], 'mask_tribal_wood');
  assert.ok(encoded);
  assert.equal(encoded?.cm?.h, 'mask_tribal_wood');

  const decoded = decodeCompactInventory(encoded);
  assert.ok(decoded);
  assert.equal(decoded?.hasBackpack, true);
  assert.equal(decoded?.hasQuiver, true);
  assert.equal(decoded?.quiverSlots[0]?.count, 20);
  assert.equal(decoded?.equippedMaskId, 'mask_tribal_wood');
});

test('Phase 25: NPC Tribe warriors roll ~25% Tribal Wood Mask and pack into bit 6 of 0x04 snapshot', () => {
  const room = new WorldRoom(52003);
  const now = Date.now();
  let totalNpcs = 0;
  let maskedNpcs = 0;

  // Spawn 20 temporary camps across sample loop to verify ~25% distribution cleanly
  for (let run = 0; run < 18; run++) {
    room.npcTribeService.clear();
    const camps = room.spawnDailyNpcTribes(1);
    assert.ok(camps.length >= 1);
    for (const n of room.npcTribeService.npcsById.values()) {
      totalNpcs++;
      if (n.wearsTribalMask) maskedNpcs++;
    }
  }

  assert.ok(totalNpcs >= 60, `Expected >= 60 sampled NPCs, got ${totalNpcs}`);
  const ratio = maskedNpcs / totalNpcs;
  assert.ok(ratio > 0.08 && ratio < 0.45, `Expected ~25% masked NPCs, got ${(ratio * 100).toFixed(1)}% (${maskedNpcs}/${totalNpcs})`);

  // Verify binary packet bit 6 (64) encoding with exact 18-byte stride
  const sample = Array.from(room.npcTribeService.npcsById.values()).slice(0, 2);
  assert.equal(sample.length, 2);
  sample[0].wearsTribalMask = true;
  sample[1].wearsTribalMask = false;
  const frame = encodeNpcBinaryFrame(sample, 10, now);
  assert.equal(frame.byteLength, NPC_SNAPSHOT_HEADER_BYTES + 2 * NPC_SNAPSHOT_STRIDE);
  const flags0 = frame.readUInt8(NPC_SNAPSHOT_HEADER_BYTES + 14);
  const flags1 = frame.readUInt8(NPC_SNAPSHOT_HEADER_BYTES + NPC_SNAPSHOT_STRIDE + 14);
  assert.equal((flags0 & 64) !== 0, true);
  assert.equal((flags1 & 64) !== 0, false);
});

test('Phase 25: Admin title is dev and /give grants items strictly to authorized admins', async () => {
  resetAdminCommandCooldownsForTest();
  const auth = new TribeRushAuthService();
  const room = new WorldRoom(52004);
  const admProfile = await auth.upsertFederatedProfile({
    id: 'p25-dev-1',
    username: 'nicole',
    isAdmin: true,
    canUseAdminCmds: true
  });
  const plrProfile = await auth.upsertFederatedProfile({
    id: 'p25-plr-1',
    username: 'Hart',
    isAdmin: false,
    canUseAdminCmds: false
  });
  const adm = room.joinPlayer(admProfile).player!;
  const plr = room.joinPlayer(plrProfile).player!;
  assert.equal(adm.title, 'dev');

  // Non-admin /give silently denied
  const deny = await handleAdminSlashCommandCore({
    ctx: (room as any).ctx,
    playerId: plr.id,
    rawText: '/give Hart leather 9',
    authService: auth
  });
  assert.equal(deny.ok, false);

  // Admin /give Hart leather 9 succeeds
  const okGive = await handleAdminSlashCommandCore({
    ctx: (room as any).ctx,
    playerId: adm.id,
    rawText: '/give Hart leather 9',
    authService: auth,
    now: Date.now() + 2000
  });
  assert.equal(okGive.ok, true);
  assert.equal(plr.inventory.find((s) => s?.itemId === 'leather')?.count, 9);

  // Admin cannot /give adminOnlyCosmetic (mask_kitsune)
  const blockKitsune = await handleAdminSlashCommandCore({
    ctx: (room as any).ctx,
    playerId: adm.id,
    rawText: '/give Hart mask_kitsune 1',
    authService: auth,
    now: Date.now() + 5000
  });
  assert.equal(blockKitsune.ok, false);
});
