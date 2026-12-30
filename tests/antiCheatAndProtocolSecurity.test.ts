import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFIG } from '../src/config/index.js';
import { TribeRushAuthService } from '../src/services/AuthService.js';
import { buildAllowedOriginSet, isOriginAllowed } from '../src/websocket/originAndIpHelper.js';
import { ClientMessageSchema } from '../src/websocket/schemas.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import {
  handleLimitlessCastAsync,
  handleToggleLimitlessAsync
} from '../src/world/handlers/admin/AdminLimitlessHandler.js';
import { handleBowActionCore } from '../src/world/handlers/combat/BowAndQuiverHandler.js';
import { handleGrabStruggleCore } from '../src/world/handlers/combat/WildlifeStatusHandler.js';
import { snapGridLine, snapTileCenter } from '../src/world/handlers/roomContext.js';
import { clearCollidingResourcesAtCircle } from '../src/world/handlers/building/StructurePlacementMeta.js';
import { findTerritoryObstructionCore } from '../src/world/handlers/building/TotemLifecycleHandler.js';

function createSecurityRoom(seed = 20269001) {
  const room = new WorldRoom(seed, null);
  const rosterEvents: Array<Record<string, unknown>> = [];
  const playerEvents: Array<{ playerId: string; payload: Record<string, unknown> }> = [];
  room.setCallbacks({
    onBinarySnapshot: () => {},
    onPlayerEvent: (playerId, payload) => playerEvents.push({ playerId, payload }),
    onProximityEvent: (pids, payload) => {
      for (const pid of pids) playerEvents.push({ playerId: pid, payload });
    },
    onRosterEvent: (payload) => rosterEvents.push(payload)
  });

  const ctx = room.getRoomContext();
  const halfPx = (CONFIG.TOTEM_SIZE_TILES * CONFIG.BUILD_GRID_SIZE) / 2;
  let clearX = snapTileCenter(CONFIG.SPAWN_CENTER + 3200);
  let clearY = snapTileCenter(CONFIG.SPAWN_CENTER + 3200);
  outer: for (let dy = -9600; dy <= 9600; dy += 256) {
    for (let dx = -9600; dx <= 9600; dx += 256) {
      const cx = snapGridLine(CONFIG.SPAWN_CENTER + dx);
      const cy = snapGridLine(CONFIG.SPAWN_CENTER + dy);
      if (
        !findTerritoryObstructionCore(ctx, cx, cy, halfPx) &&
        !ctx.world.overlapsWaterOrMud(cx, cy, 440) &&
        !ctx.world.isPointInTallgrass(cx, cy, 440) &&
        !ctx.world.overlapsUndergroundPortal(cx, cy, 440) &&
        !ctx.world.overlapsAnyNonResourceSolid(cx, cy, 440)
      ) {
        clearX = cx;
        clearY = cy;
        break outer;
      }
    }
  }
  clearCollidingResourcesAtCircle(ctx, clearX, clearY, 440, Date.now());
  return { room, ctx, clearX, clearY, rosterEvents, playerEvents };
}

test('Combat & Protocol Guards: Bow SWING rejected, alive RESPAWN blocked without layer flip, MOVE_SLOT clears bow charge, GRAB_STRUGGLE rate-limited', () => {
  const { room, ctx, clearX, clearY, playerEvents } = createSecurityRoom();
  const attacker = room.joinPlayer({ id: 'sec-a', username: 'ArcherSec', elo: 1200, isAdmin: false }).player!;
  const victim = room.joinPlayer({ id: 'sec-v', username: 'TargetSec', elo: 1200, isAdmin: false }).player!;
  attacker.spawnProtectedUntil = 0;
  victim.spawnProtectedUntil = 0;
  attacker.x = clearX;
  attacker.y = clearY;
  victim.x = clearX + 42;
  victim.y = clearY;

  // Equip bow and send SWING directly (simulated DevTools packet)
  attacker.inventory[0] = { itemId: 'wooden_bow', count: 1 };
  attacker.inventory[1] = { itemId: 'arrow', count: 10 };
  attacker.activeSlot = 0;
  const bowSwing = room.handleSwing(attacker.id, 0);
  assert.equal(bowSwing.ok, false, 'SWING while holding wooden_bow must be rejected');
  assert.equal(victim.hp, victim.maxHp, 'Bow SWING must deal zero melee damage');
  assert.equal(
    playerEvents.some((e) => e.payload.type === 'PLAYER_SWING' && e.payload.shortId === attacker.shortId),
    false,
    'Bow SWING must not emit PLAYER_SWING'
  );

  // Start bow draw, then MOVE_SLOT moves bow away -> bow charge must clear
  const drawRes = handleBowActionCore(ctx, attacker.id, 'start', 0);
  assert.equal(drawRes.ok, true);
  assert.ok((attacker.bowChargeStartedAt || 0) > 0);
  const moveRes = room.handleMoveSlot(attacker.id, 'inventory', 0, 'inventory', 2);
  assert.equal(moveRes.ok, true);
  assert.equal(attacker.bowChargeStartedAt, 0, 'Moving bow out of slot must clear bowChargeStartedAt');

  // Alive RESPAWN while underground must reject WITHOUT resetting worldLayer to surface
  attacker.worldLayer = 'cave';
  attacker.x = 4000;
  attacker.y = 4000;
  const respawnRes = room.handleRespawn(attacker.id);
  assert.equal(respawnRes.ok, false);
  assert.equal(attacker.worldLayer, 'cave', 'Rejected alive RESPAWN must never mutate worldLayer');
  assert.equal(attacker.x, 4000);

  // GRAB_STRUGGLE cooldown (>= 65ms) prevents single-tick macro breakout
  attacker.worldLayer = 'surface';
  const croc = ctx.animalService.animals.find((a) => a.kind === 'crocodile')!;
  assert.ok(croc);
  croc.grabTargetPlayerId = attacker.id;
  croc.grabEscapeProgress = 0;
  attacker.grabbedByAnimalId = croc.id;
  attacker.lastGrabStruggleAt = 0;
  const nowStruggle = Date.now();
  assert.equal(handleGrabStruggleCore(ctx, attacker, nowStruggle), true);
  assert.ok(croc.grabEscapeProgress > 0);
  const progressAfterFirst = croc.grabEscapeProgress;
  // Immediate burst in same millisecond must be ignored
  assert.equal(handleGrabStruggleCore(ctx, attacker, nowStruggle + 10), false);
  assert.equal(handleGrabStruggleCore(ctx, attacker, nowStruggle + 20), false);
  assert.equal(croc.grabEscapeProgress, progressAfterFirst, 'Immediate GRAB_STRUGGLE spam must be rate-limited');
});

test('Occlusion & Layer Guards: PvP melee, SIT_BENCH, Watchtower climb, and flush closed Wall Gate arrows are blocked through walls', () => {
  const { room, ctx, clearX, clearY } = createSecurityRoom(20269002);
  const chief = room.joinPlayer({ id: 'occ-chief', username: 'ChiefOcc', elo: 1200, isAdmin: false }).player!;
  const intruder = room.joinPlayer({ id: 'occ-intruder', username: 'IntruderOcc', elo: 1200, isAdmin: false }).player!;
  chief.spawnProtectedUntil = 0;
  intruder.spawnProtectedUntil = 0;
  chief.x = clearX - 180;
  chief.y = clearY;
  chief.inventory[0] = { itemId: 'blueprint', count: 1 };
  chief.inventory[1] = { itemId: 'wood', count: 500 };
  chief.inventory[2] = { itemId: 'stone', count: 500 };
  chief.inventory[3] = { itemId: 'rope', count: 500 };
  assert.equal(room.handleCreateTribe(chief.id, 'WallGuard', 'WGD1', 'public').ok, true);

  const totemX = snapGridLine(clearX);
  const totemY = snapGridLine(clearY);
  chief.x = totemX;
  chief.y = totemY + 80;
  const totemPlace = room.handleBlueprintPlaceBuild(chief.id, 'tribe_totem', totemX, totemY);
  assert.equal(totemPlace.ok, true, totemPlace.error);

  // Place vertical wall along X = totemX + 192 (clear of Totem at totemX)
  const wallX = snapGridLine(totemX + 192);
  const wallY = snapGridLine(totemY);
  chief.x = wallX - 64;
  chief.y = wallY;
  const wallPlace = room.handleBlueprintPlaceBuild(chief.id, 'wooden_wall', wallX, wallY, 'v');
  assert.equal(wallPlace.ok, true, wallPlace.error);

  // PvP melee across wall must deal zero damage
  chief.inventory[4] = { itemId: 'stone_spear', count: 1 };
  chief.activeSlot = 4;
  chief.x = wallX - 28;
  chief.y = wallY;
  intruder.x = wallX + 28;
  intruder.y = wallY;
  const swingRes = room.handleSwing(chief.id, 0);
  assert.equal(swingRes.ok, true);
  assert.equal(intruder.hp, intruder.maxHp, 'Solid wall must occlude PvP melee hits');

  // Bench on one side of the wall cannot be sat on from the opposite side
  const benchX = snapTileCenter(wallX - 96);
  const benchY = snapTileCenter(wallY);
  chief.x = benchX;
  chief.y = benchY + 64;
  const benchPlace = room.handleBlueprintPlaceBuild(chief.id, 'bench_chair', benchX, benchY);
  assert.equal(benchPlace.ok, true, benchPlace.error);
  intruder.x = wallX + 30;
  intruder.y = benchY;
  const sitWallRes = room.handleSitBench(intruder.id, benchPlace.structure!.id);
  assert.equal(sitWallRes.ok, false, 'SIT_BENCH through a solid wall must be blocked');

  // Underground player cannot sit on surface bench
  intruder.x = benchX;
  intruder.y = benchY;
  intruder.worldLayer = 'cave';
  const sitUnderRes = room.handleSitBench(intruder.id, benchPlace.structure!.id);
  assert.equal(sitUnderRes.ok, false, 'Underground player cannot sit on surface bench');
  intruder.worldLayer = 'surface';

  // Flush arrow against a closed Wall Gate must be stopped on muzzle sweep
  const gateX = snapGridLine(totemX - 128);
  const gateY = snapGridLine(totemY + 128);
  chief.x = gateX - 80;
  chief.y = gateY;
  const gatePlace = room.handleBlueprintPlaceBuild(chief.id, 'wall_gate', gateX, gateY, 'v', 1);
  assert.equal(gatePlace.ok, true, gatePlace.error);
  const gate = gatePlace.structure!;
  gate.gateOpen = false;
  intruder.x = gate.x - 18;
  intruder.y = gate.y;
  intruder.inventory[0] = { itemId: 'wooden_bow', count: 1 };
  intruder.inventory[1] = { itemId: 'arrow', count: 10 };
  intruder.activeSlot = 0;
  assert.equal(handleBowActionCore(ctx, intruder.id, 'start', 0).ok, true);
  intruder.bowChargeStartedAt = Date.now() - 800;
  const relRes = handleBowActionCore(ctx, intruder.id, 'release', 0);
  assert.equal(relRes.ok, true);
  // Closed gate muzzle sweep immediately blocks the flush arrow so zero active arrows pass through
  assert.equal(ctx.projectileService.arrows.size, 0, 'Flush shot into closed Wall Gate must not clip through');
});

test('Blueprint Anti-Tamper: proximity, 60s raid-lock, durability preservation, zero rotate collider leak, and Option A Spire grant verification', () => {
  const { room, ctx, clearX, clearY } = createSecurityRoom(20269003);
  const chief = room.joinPlayer({ id: 'bp-chief', username: 'ChiefBP', elo: 1200, isAdmin: false }).player!;
  chief.spawnProtectedUntil = 0;
  chief.inventory[0] = { itemId: 'blueprint', count: 1 };
  chief.inventory[1] = { itemId: 'wood', count: 500 };
  chief.inventory[2] = { itemId: 'stone', count: 500 };
  chief.inventory[3] = { itemId: 'rope', count: 500 };
  assert.equal(room.handleCreateTribe(chief.id, 'Fortress', 'FRT1', 'public').ok, true);

  const totemX = snapGridLine(clearX);
  const totemY = snapGridLine(clearY);
  chief.x = totemX;
  chief.y = totemY + 96;
  assert.equal(room.handleBlueprintPlaceBuild(chief.id, 'tribe_totem', totemX, totemY).ok, true);

  // Place a rotatable Wooden Fence Gate (uses boxColliderBuckets) and a chest
  const hutX = snapGridLine(totemX + 192);
  const hutY = snapGridLine(totemY);
  chief.x = hutX - 140;
  chief.y = hutY;
  const hutRes = room.handleBlueprintPlaceBuild(chief.id, 'wall_gate', hutX, hutY);
  assert.equal(hutRes.ok, true, hutRes.error);
  const hut = hutRes.structure!;

  const chestX = snapTileCenter(totemX - 128);
  const chestY = snapTileCenter(totemY);
  chief.x = chestX;
  chief.y = chestY + 64;
  const chestRes = room.handleBlueprintPlaceBuild(chief.id, 'wooden_chest', chestX, chestY);
  assert.equal(chestRes.ok, true, chestRes.error);
  const chest = chestRes.chest!;
  chest.slots[0] = { itemId: 'stone_pickaxe', count: 1, durability: 27 };

  // Remote Blueprint remove/move/rotate (>360px away) must be rejected
  chief.x = hut.x + 900;
  chief.y = hut.y;
  assert.equal(room.handleBlueprintRotateEntity(chief.id, 'structure', hut.id).ok, false);
  assert.equal(room.handleBlueprintRemoveEntity(chief.id, 'structure', hut.id).ok, false);
  assert.equal(room.handleBlueprintMoveEntity(chief.id, 'structure', hut.id, hut.x + 64, hut.y).ok, false);

  // Walk close and verify 60s raid-lock blocks remove/move/rotate
  chief.x = hut.x + 80;
  chief.y = hut.y;
  hut.lastDamagedAt = Date.now();
  assert.equal(room.handleBlueprintRemoveEntity(chief.id, 'structure', hut.id).ok, false);
  assert.equal(room.handleBlueprintRotateEntity(chief.id, 'structure', hut.id).ok, false);
  assert.equal(room.handleBlueprintMoveEntity(chief.id, 'structure', hut.id, hut.x + 64, hut.y).ok, false);

  // After raid-lock clears, repeated rotations must NOT leak box colliders
  hut.lastDamagedAt = 0;
  const countHutColliders = () => {
    const buckets: Map<number, Array<{ kind: string; id: number }>> = (ctx.world as any).boxColliderBuckets;
    let total = 0;
    for (const list of buckets.values()) {
      for (const b of list) {
        if (b.kind === 'structure' && b.id === hut.id) total += 1;
      }
    }
    return total;
  };
  const collidersBefore = countHutColliders();
  assert.ok(collidersBefore > 0);
  for (let i = 0; i < 6; i++) {
    assert.equal(room.handleBlueprintRotateEntity(chief.id, 'structure', hut.id).ok, true);
  }
  assert.equal(countHutColliders(), collidersBefore, 'Repeated rotations must not leak colliders');

  // Removing a chest preserves damaged tool durability in BOTH inventory transfer & ground overflow drops
  chest.slots[1] = { itemId: 'stone_axe', count: 1, durability: 19 };
  // Fill all unlocked slots except slot 7 so pickaxe enters inventory and axe overflows to ground
  for (let i = 4; i < chief.unlockedSlots - 1; i++) {
    chief.inventory[i] = { itemId: 'stone', count: 32 };
  }
  chief.inventory[chief.unlockedSlots - 1] = null;
  chief.x = chest.x + 40;
  chief.y = chest.y;
  assert.equal(room.handleBlueprintRemoveEntity(chief.id, 'chest', chest.id).ok, true);
  const invPickaxe = chief.inventory.find((s) => s?.itemId === 'stone_pickaxe');
  assert.ok(invPickaxe, 'Damaged pickaxe must transfer to inventory');
  assert.equal(invPickaxe!.durability, 27, 'Transferred chest tool must preserve damaged durability');
  const axeDrop = Array.from(ctx.groundDrops.values()).find((d) => d.itemId === 'stone_axe');
  assert.ok(axeDrop, 'Overflow damaged axe must spill to ground');
  assert.equal(axeDrop!.durability, 19, 'Spilled chest tool must preserve damaged durability');

  // Option A saved Obsidian Spire grant check on LOAD_BLUEPRINT_BUILD
  const savedSlot = ctx.blueprintService.getSlot(chief.tribeId!);
  assert.ok(savedSlot);
  savedSlot!.obsidianSpires = [
    { variant: 'magma', dx: 128, dy: 128, hp: 50000, ownerId: 'revoked-admin-1', ownerUsername: 'OldAdmin' }
  ];
  // Remove standing totem & hut so we can deploy saved base
  for (const t of Array.from(ctx.placedTotems.values())) ctx.placedTotems.delete(t.id);
  ctx.placedStructures.delete(hut.id);
  // Out-of-range Load Base rejected
  chief.x = totemX + 3500;
  chief.y = totemY;
  assert.equal(
    room.handleLoadBlueprintBuild(chief.id, totemX, totemY, { verifiedSpireOwners: new Set() }).ok,
    false,
    'Remote LOAD_BLUEPRINT_BUILD must be rejected'
  );
  // In-range Load Base with empty verifiedSpireOwners skips revoked admin Spire
  chief.x = totemX;
  chief.y = totemY;
  const loadRes = room.handleLoadBlueprintBuild(chief.id, totemX, totemY, {
    verifiedSpireOwners: new Set()
  });
  assert.equal(loadRes.ok, true);
  assert.equal(ctx.placedObsidianSpires.size, 0, 'Revoked admin Spire must NOT spawn when loading saved base');
});

test('Tribe Membership, Admin DB Flood, Fail-Closed Auth, Origin Allowlist & NaN Schema Guards', async () => {
  const { room, ctx } = createSecurityRoom(20269004);
  const chief = room.joinPlayer({ id: 'tr-chief', username: 'ChiefTr', elo: 1200, isAdmin: false }).player!;
  const member = room.joinPlayer({ id: 'tr-member', username: 'MemberTr', elo: 1200, isAdmin: false }).player!;
  assert.equal(room.handleCreateTribe(chief.id, 'SafeTribe', 'SFT1', 'public').ok, true);
  assert.equal(room.handleJoinTribe(member.id, chief.tribeId!).ok, true);

  // TRIBE_RESPOND_LEAVE must reject when target never requested to leave
  assert.equal(room.handleRespondTribeLeave(chief.id, member.id, true).ok, false);
  // Chief cannot remove self via TRIBE_RESPOND_LEAVE
  assert.equal(room.handleRespondTribeLeave(chief.id, chief.id, true).ok, false);

  // Non-admin Limitless calls must reject BEFORE invoking verifyAdminGrantAsync (zero DB flood)
  let verifyCalls = 0;
  const spyAuth = {
    verifyAdminGrantAsync: async () => {
      verifyCalls += 1;
      return { allowed: false, profile: null };
    }
  } as unknown as TribeRushAuthService;
  const toggleRes = await handleToggleLimitlessAsync({ ctx, playerId: member.id, authService: spyAuth });
  const castRes = await handleLimitlessCastAsync({
    ctx,
    playerId: member.id,
    authService: spyAuth,
    ability: 'blue',
    angle: 0
  });
  assert.equal(toggleRes.ok, false);
  assert.equal(castRes.ok, false);
  assert.equal(verifyCalls, 0, 'Non-admin Limitless requests must never hit verifyAdminGrantAsync');

  // exchangeHubToken must fail closed on Hub HTTP 401/403 even with valid local JWT signature
  const authService = new TribeRushAuthService();
  const validSignedToken = authService.generateToken('banned-user-1', 'BannedUser');
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ message: 'Account suspended' }), {
      status: 403,
      headers: { 'content-type': 'application/json' }
    })) as unknown as typeof fetch;
  try {
    await assert.rejects(
      () => authService.exchangeHubToken(validSignedToken),
      /suspended|denied|invalid/i,
      'Hub HTTP 403 must fail closed instead of falling back to local HMAC'
    );
  } finally {
    globalThis.fetch = origFetch;
  }

  // Origin allowlist blocks spoofed subdomains and production localhost
  const allowed = buildAllowedOriginSet('https://triberush.vercel.app');
  assert.equal(isOriginAllowed('https://triberush.vercel.app', allowed, true), true);
  assert.equal(isOriginAllowed('https://triberush.vercel.app.evil.com', allowed, true), false);
  assert.equal(isOriginAllowed('http://localhost:5173', allowed, true), false);
  assert.equal(isOriginAllowed('http://localhost:5173', allowed, false), true);
  assert.equal(isOriginAllowed('http://localhost.evil.com', allowed, false), false);

  // Zod schema rejects non-finite coordinates & extreme angles
  assert.equal(
    ClientMessageSchema.safeParse({ type: 'INPUT_STATE', moveX: Number.NaN, moveY: 0, angle: 0 }).success,
    false
  );
  assert.equal(
    ClientMessageSchema.safeParse({ type: 'SWING', angle: 9999 }).success,
    false
  );
  assert.equal(
    ClientMessageSchema.safeParse({ type: 'LOAD_BLUEPRINT_BUILD', targetX: Number.POSITIVE_INFINITY, targetY: 100 }).success,
    false
  );
});
