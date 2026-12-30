import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CONFIG } from '../src/config/index.js';
import { getItemDef, getItemNetId } from '../src/data/items/index.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import { snapGridLine } from '../src/world/handlers/roomContext.js';
import { isPointInsideSurvivalTent } from '../src/world/handlers/building/SurvivalTentHandler.js';

function createOpenHarness(seed = 20269977) {
  const room = new WorldRoom(seed, null);
  const playerEvents: Array<{ pid: string; payload: Record<string, unknown> }> = [];
  room.setCallbacks({
    onBinarySnapshot: () => {},
    onPlayerEvent: (pid, payload) => {
      playerEvents.push({ pid, payload });
    },
    onProximityEvent: () => {},
    onRosterEvent: () => {}
  });
  const ctx = room.getRoomContext();
  let clearX = snapGridLine(CONFIG.SPAWN_CENTER);
  let clearY = snapGridLine(CONFIG.SPAWN_CENTER);
  outer: for (let dy = -2600; dy <= 2600; dy += 128) {
    for (let dx = -2600; dx <= 2600; dx += 128) {
      const cx = snapGridLine(CONFIG.SPAWN_CENTER + dx);
      const cy = snapGridLine(CONFIG.SPAWN_CENTER + dy);
      if (
        !ctx.world.overlapsWaterOrMud(cx, cy, 420) &&
        !ctx.world.overlapsAnySolid(cx, cy, 420)
      ) {
        clearX = cx;
        clearY = cy;
        break outer;
      }
    }
  }
  const solo = room.joinPlayer({ id: 'tent-solo', username: 'Castaway', elo: 1400, isAdmin: false }).player!;
  solo.spawnProtectedUntil = 0;
  solo.hasBackpack = true;
  solo.unlockedSlots = CONFIG.INVENTORY_TOTAL_SLOTS;
  return { room, ctx, solo, clearX, clearY, playerEvents };
}

describe('Survival Tent & Coconut Leaf Item', () => {
  it('appends coconut_leaf and survival_tent without shifting existing netIds and enforces exact recipe', () => {
    assert.equal(getItemNetId('barrett_m82a1'), 99, 'barrett_m82a1 netId must remain 99');

    const leaf = getItemDef('coconut_leaf');
    assert.ok(leaf, 'coconut_leaf item must exist');
    assert.equal(leaf.category, 'Resources');
    assert.equal(leaf.maxStack, 32);

    const tent = getItemDef('survival_tent');
    assert.ok(tent && tent.placeable && tent.recipe, 'survival_tent buildable must exist');
    assert.equal(tent.placeable.kind, 'survival_tent');
    assert.equal(tent.placeable.tilesW, 2);
    assert.equal(tent.placeable.tilesH, 2);
    assert.equal(tent.placeable.rotatable, true);
    assert.equal(tent.placeable.requiresTotem, false);
    assert.equal(tent.lightRadius, undefined, 'survival tent must emit zero light');
    assert.equal(tent.placeable.lightRadius, undefined, 'survival tent placeable must emit zero light');

    const costsById = new Map(tent.recipe.costs.map((c) => [c.itemId, c.count]));
    assert.equal(costsById.get('coconut_leaf'), 20);
    assert.equal(costsById.get('rope'), 9);
    assert.equal(costsById.get('wool'), 3);
    assert.equal(costsById.get('haybale'), 3);
    assert.equal(costsById.get('stick'), 10);
    assert.equal(costsById.get('wood'), 3);
    assert.equal(costsById.size, 6);
  });

  it('drops 2 to 3 coconut_leaf items 70% of the time when felling coconut trees (kind 5 & 6)', () => {
    const { room, ctx, solo } = createOpenHarness(20269978);
    const palm = ctx.world.trees.find((t) => (t.kind === 5 || t.kind === 6) && t.destroyedAt === null);
    assert.ok(palm, 'world must generate coconut palm trees (kind 5/6)');

    solo.inventory[0] = { itemId: 'stone_axe', count: 1 };
    solo.activeSlot = 0;

    // 1. Roll below 0.70 -> drops 2 or 3 coconut_leaf
    const origRand = Math.random;
    try {
      Math.random = () => 0.35;
      palm.hp = 1;
      solo.x = palm.x - 36;
      solo.y = palm.y;
      solo.angle = 0;
      ctx.groundDrops.clear();
      const hitRes = room.handleSwing(solo.id, 0);
      assert.equal(hitRes.ok, true);
      const leafDrops = Array.from(ctx.groundDrops.values()).filter((d) => d.itemId === 'coconut_leaf');
      const leafTotal = leafDrops.reduce((s, d) => s + d.count, 0);
      assert.ok(leafTotal >= 2 && leafTotal <= 3, `Expected 2..3 coconut_leaf drops, got ${leafTotal}`);

      // 2. Roll >= 0.70 -> drops 0 coconut_leaf
      const palm2 = ctx.world.trees.find(
        (t) => (t.kind === 5 || t.kind === 6) && t.id !== palm.id && t.destroyedAt === null
      );
      assert.ok(palm2, 'second coconut palm must exist');
      Math.random = () => 0.85;
      palm2.hp = 1;
      solo.x = palm2.x - 36;
      solo.y = palm2.y;
      solo.lastSwingAt = 0;
      ctx.groundDrops.clear();
      room.handleSwing(solo.id, 0);
      const zeroLeafDrops = Array.from(ctx.groundDrops.values()).filter((d) => d.itemId === 'coconut_leaf');
      assert.equal(zeroLeafDrops.length, 0, 'Roll >= 0.70 should drop 0 coconut_leaf');
    } finally {
      Math.random = origRand;
    }
  });

  it('allows wilderness placement, 2-hole walk-through collision at all rotations, and respawn inside tent', () => {
    const { room, ctx, solo, clearX, clearY, playerEvents } = createOpenHarness(20269979);
    solo.x = clearX;
    solo.y = clearY + 96;
    solo.inventory[0] = { itemId: 'blueprint', count: 1 };
    solo.inventory[1] = { itemId: 'coconut_leaf', count: 20 };
    solo.inventory[2] = { itemId: 'rope', count: 9 };
    solo.inventory[3] = { itemId: 'wool', count: 3 };
    solo.inventory[4] = { itemId: 'haybale', count: 3 };
    solo.inventory[5] = { itemId: 'stick', count: 10 };
    solo.inventory[6] = { itemId: 'wood', count: 3 };

    const placeRes = room.handleBlueprintPlaceBuild(solo.id, 'survival_tent', clearX, clearY, undefined, 0, 'craft');
    assert.equal(placeRes.ok, true, placeRes.error);
    assert.ok(placeRes.structure && placeRes.structure.kind === 'survival_tent');
    const tent = placeRes.structure;

    // Rotation 0 (North-South open tunnel): center + North/South doorways walkable, East/West flanks push player out!
    const centerPos = ctx.world.resolvePlayerPosition(tent.x, tent.y, 20);
    assert.equal(Math.hypot(centerPos.x - tent.x, centerPos.y - tent.y) < 0.5, true, 'center tunnel must be walkable');
    const northHole = ctx.world.resolvePlayerPosition(tent.x, tent.y - 54, 20);
    assert.equal(Math.hypot(northHole.x - tent.x, northHole.y - (tent.y - 54)) < 0.5, true, 'North hole must be open');
    const southHole = ctx.world.resolvePlayerPosition(tent.x, tent.y + 54, 20);
    assert.equal(Math.hypot(southHole.x - tent.x, southHole.y - (tent.y + 54)) < 0.5, true, 'South hole must be open');
    const westWallPush = ctx.world.resolvePlayerPosition(tent.x - 52, tent.y, 20);
    assert.equal(Math.abs(westWallPush.x - (tent.x - 52)) > 5, true, 'West wall flank must block player');
    const eastWallPush = ctx.world.resolvePlayerPosition(tent.x + 52, tent.y, 20);
    assert.equal(Math.abs(eastWallPush.x - (tent.x + 52)) > 5, true, 'East wall flank must block player');
    assert.equal(isPointInsideSurvivalTent(tent, tent.x, tent.y), true);

    // Rotate 90 deg -> East-West open tunnel, North/South flanks solid!
    const rotRes = room.handleBlueprintRotateEntity(solo.id, 'structure', tent.id);
    assert.equal(rotRes.ok, true, rotRes.error);
    assert.equal(tent.rotationQuarter, 1);
    const westHole = ctx.world.resolvePlayerPosition(tent.x - 54, tent.y, 20);
    assert.equal(Math.hypot(westHole.x - (tent.x - 54), westHole.y - tent.y) < 0.5, true, 'West hole must be open after 90 deg rotation');
    const eastHole = ctx.world.resolvePlayerPosition(tent.x + 54, tent.y, 20);
    assert.equal(Math.hypot(eastHole.x - (tent.x + 54), eastHole.y - tent.y) < 0.5, true, 'East hole must be open after 90 deg rotation');
    const northWallPush = ctx.world.resolvePlayerPosition(tent.x, tent.y - 52, 20);
    assert.equal(Math.abs(northWallPush.y - (tent.y - 52)) > 5, true, 'North wall flank must block after 90 deg rotation');
    const southWallPush = ctx.world.resolvePlayerPosition(tent.x, tent.y + 52, 20);
    assert.equal(Math.abs(southWallPush.y - (tent.y + 52)) > 5, true, 'South wall flank must block after 90 deg rotation');

    // Outsider cannot bind respawn to another player's tent
    const stranger = room.joinPlayer({ id: 'tent-stranger', username: 'Raider', elo: 1400, isAdmin: false }).player!;
    stranger.x = tent.x;
    stranger.y = tent.y;
    const denyBind = room.handleSetRespawnTent(stranger.id, tent.id);
    assert.equal(denyBind.ok, false);

    // Owner binds respawn point -> dies -> respawns right inside the Survival Tent!
    solo.x = tent.x;
    solo.y = tent.y;
    const bindRes = room.handleSetRespawnTent(solo.id, tent.id);
    assert.equal(bindRes.ok, true, bindRes.error);
    assert.equal(solo.homeHutId, tent.id);
    assert.ok(playerEvents.some((e) => e.pid === solo.id && e.payload.type === 'RESPAWN_TENT_SYNC' && e.payload.tentId === tent.id));

    solo.isDead = true;
    solo.hp = 0;
    solo.diedAt = Date.now() - CONFIG.RESPAWN_COOLDOWN_MS - 500;
    solo.x = clearX + 1800;
    solo.y = clearY + 1800;
    const respawnRes = room.handleRespawn(solo.id);
    assert.equal(respawnRes.ok, true, respawnRes.error);
    assert.equal(solo.isDead, false);
    assert.equal(solo.x, tent.x, 'player must respawn inside Survival Tent X');
    assert.equal(solo.y, tent.y, 'player must respawn inside Survival Tent Y');
    assert.equal(solo.homeHutId, tent.id, 'respawn binding persists while tent stands');

    // Removing the tent clears respawn binding cleanly
    const rmRes = room.handleBlueprintRemoveEntity(solo.id, 'structure', tent.id);
    assert.equal(rmRes.ok, true, rmRes.error);
    assert.equal(solo.homeHutId, null, 'removing tent must clear respawn binding');
  });
});
