import { CONFIG } from '../../../config/index.js';
import type { ActiveWorldPlayer, ItemId, WorldAnimalEntity } from '../../../models/types.js';
import { ANIMAL_FLEE_DURATION_MS, ANIMAL_RESPAWN_MS, ANIMAL_SPECIES, applyAnimalHitReaction } from '../../animals/animalConfig.js';
import { isDeerProtectedFromAttacker } from '../../animals/biomeWildlifeCatalog.js';
import { isSameWorldLayer } from '../../underground/UndergroundService.js';
import { isPlayerOnSurfaceLayer } from '../player/playerStateGuards.js';
import { BUSH_FRUIT_ITEMS, type WorldRoomContext } from '../roomContext.js';

export function isOwnProtectedBuild(
  actor: ActiveWorldPlayer,
  ownerId: string,
  tribeId: string | null | undefined
): boolean {
  if (ownerId === actor.id) return true;
  if (actor.tribeId && tribeId && actor.tribeId === tribeId) return true;
  return false;
}

export function isPlayerProtectedByInfinity(player: ActiveWorldPlayer): boolean {
  return Boolean(player.isAdmin && player.hasLimitless && player.limitlessActive && player.infinityActive && !player.isDead);
}

export function emitInfinityDeflectFx(
  ctx: WorldRoomContext,
  defender: ActiveWorldPlayer,
  fromX: number,
  fromY: number
): void {
  const angle = Math.atan2(fromY - defender.y, fromX - defender.x);
  ctx.broadcastProximityEvent(defender.x, defender.y, {
    type: 'LIMITLESS_FX',
    kind: 'infinity_deflect',
    casterShortId: defender.shortId,
    x: Math.round(defender.x * 10) / 10,
    y: Math.round(defender.y * 10) / 10,
    angle: Number(angle.toFixed(4))
  });
}

export function buildLimitlessCombatCallbacks(ctx: WorldRoomContext, victimRef?: Pick<ActiveWorldPlayer, 'worldLayer' | 'worldLayerInstanceId'>) {
  const layer = victimRef?.worldLayer || 'surface';
  const inst = layer === 'mineshaft' ? (victimRef?.worldLayerInstanceId || 0) : 0;
  return {
    onSpawnDrop: (itemId: ItemId, count: number, ox: number, oy: number, dur?: number) =>
      ctx.spawnGroundDrop(itemId, count, ox, oy, undefined, undefined, false, dur, layer, inst),
    onBroadcastProximityEvent: (x: number, y: number, payload: Record<string, unknown>) =>
      layer === 'surface'
        ? ctx.broadcastProximityEvent(x, y, payload)
        : ctx.undergroundService.broadcastToLayer(ctx, layer, inst, payload, { x, y, maxDist: CONFIG.EVENT_AOI_RADIUS }),
    onBroadcastGlobalEvent: (payload: Record<string, unknown>) => ctx.emitRosterEvent(payload),
    onSendPlayerEvent: (pid: string, payload: Record<string, unknown>) =>
      ctx.emitPlayerEvent(pid, payload),
    onSyncInventory: (victim: ActiveWorldPlayer) => ctx.syncPlayerInventory(victim),
    onPlayerDied: (victim: ActiveWorldPlayer) => {
      ctx.clearPlayerInventoryPersistence(victim.id);
      ctx.clearSessionResume(victim.id);
    }
  };
}

/**
 * Server-authoritative player damage helper for all Gojo Limitless techniques.
 * Respects allies, Infinity deflection, Unlimited Void 1.5x damage amp, and optional 1-hit kill.
 */
export function applyLimitlessDamageToPlayer(params: {
  ctx: WorldRoomContext;
  actor: ActiveWorldPlayer;
  target: ActiveWorldPlayer;
  damage: number;
  kbVx: number;
  kbVy: number;
  weaponId: string;
  weaponLabel: string;
  now: number;
  ignoreIframes?: boolean;
  oneHitKill?: boolean;
}): boolean {
  const { ctx, actor, target, kbVx, kbVy, weaponId, weaponLabel, now, ignoreIframes, oneHitKill } = params;
  if (actor.skyWalk || target.skyWalk || target.id === actor.id || target.isDead) return false;
  if (!isSameWorldLayer(actor, target)) return false;
  if (target.isAirborneInViper && weaponId !== 'ah1z_viper') return false;
  if (ctx.tribeManager.areAllies(actor, target)) return false;

  if (isPlayerProtectedByInfinity(target)) {
    emitInfinityDeflectFx(ctx, target, actor.x, actor.y);
    return false;
  }
  if (now < target.spawnProtectedUntil) {
    return false;
  }
  if (!ignoreIframes && !oneHitKill && now - target.lastDamagedAt < CONFIG.HIT_IFRAME_MS) {
    return false;
  }

  if (now < actor.spawnProtectedUntil) {
    actor.spawnProtectedUntil = 0;
  }

  const domainAmp = now < (target.domainDamageAmpUntil || 0) ? 1.5 : 1;
  const finalDmg = oneHitKill ? Math.max(target.maxHp, 9999) : Math.round(params.damage * domainAmp);

  actor.combatUntil = now + CONFIG.COMBAT_MODE_MS;
  target.combatUntil = now + CONFIG.COMBAT_MODE_MS;
  target.lastDamagedAt = now;
  target.hp = oneHitKill ? 0 : Math.max(0, target.hp - finalDmg);
  target.kbVx = kbVx;
  target.kbVy = kbVy;

  const kbLen = Math.hypot(kbVx, kbVy) || 1;
  ctx.broadcastProximityEvent(target.x, target.y, {
    type: 'PLAYER_HIT',
    targetShortId: target.shortId,
    attackerShortId: actor.shortId,
    damage: finalDmg,
    hp: target.hp,
    maxHp: target.maxHp,
    dirX: Number((kbVx / kbLen).toFixed(3)),
    dirY: Number((kbVy / kbLen).toFixed(3)),
    weaponId,
    attackerCombatRemainingMs: Math.max(0, actor.combatUntil - now),
    targetCombatRemainingMs: Math.max(0, target.combatUntil - now)
  });

  ctx.syncPlayerInventory(actor);
  if (target.hp <= 0) {
    actor.pvpKills += 1;
    actor.score += 150;
    const attackerLabel = actor.tribeTag ? `[${actor.tribeTag}] ${actor.username}` : actor.username;
    const cause = `Eliminated by ${attackerLabel} with ${weaponLabel}`;
    ctx.combatService.handlePlayerDeath(target, actor, cause, buildLimitlessCombatCallbacks(ctx, target), weaponLabel);
    ctx.emitRosterEvent({
      type: 'LEADERBOARD_SYNC',
      entries: ctx.getLeaderboardEntries()
    });
  } else {
    ctx.syncPlayerInventory(target);
  }
  return true;
}

/**
 * Server-authoritative wildlife damage/kill helper for Gojo Limitless techniques.
 * Applies Unlimited Void 1.5x amp, drops proper wildlife loot on kill, and credits Tribe Totem.
 */
export function applyLimitlessDamageToAnimal(params: {
  ctx: WorldRoomContext;
  actor: ActiveWorldPlayer;
  animal: WorldAnimalEntity;
  damage: number;
  kbVx: number;
  kbVy: number;
  weaponId: string;
  now: number;
  oneHitKill?: boolean;
}): boolean {
  const { ctx, actor, animal, kbVx, kbVy, weaponId, now, oneHitKill } = params;
  if (animal.isDead || animal.isHiddenByCycle || !isPlayerOnSurfaceLayer(actor)) return false;
  if (isDeerProtectedFromAttacker(actor, animal.kind)) return false;
  if (!oneHitKill && now - animal.lastDamagedAt < CONFIG.HIT_IFRAME_MS) return false;

  const domainAmp = now < (animal.domainDamageAmpUntil || 0) ? 1.5 : 1;
  const finalDmg = oneHitKill ? Math.max(animal.maxHp, 9999) : Math.round(params.damage * domainAmp);

  animal.lastDamagedAt = now;
  animal.hp = oneHitKill ? 0 : Math.max(0, animal.hp - finalDmg);
  animal.kbVx = kbVx;
  animal.kbVy = kbVy;

  const kbLen = Math.hypot(kbVx, kbVy) || 1;
  const nx = kbVx / kbLen;
  const ny = kbVy / kbLen;
  const killed = animal.hp <= 0;

  ctx.broadcastProximityEvent(animal.x, animal.y, {
    type: 'ANIMAL_HIT',
    id: animal.id,
    kind: animal.kind,
    attackerShortId: actor.shortId,
    damage: finalDmg,
    hp: animal.hp,
    maxHp: animal.maxHp,
    x: Math.round(animal.x),
    y: Math.round(animal.y),
    dirX: Number(nx.toFixed(3)),
    dirY: Number(ny.toFixed(3)),
    weaponId,
    killed
  });

  if (killed) {
    animal.isDead = true;
    animal.respawnAt = now + ANIMAL_RESPAWN_MS;
    animal.fleeUntil = 0;
    animal.isMoving = false;
    animal.isAirborne = false;
    animal.aggroTargetId = null;
    animal.grabTargetPlayerId = null;
    animal.grabTargetAnimalId = null;
    animal.kbVx = 0;
    animal.kbVy = 0;

    if (animal.carriedItemId && (animal.carriedItemCount || 0) > 0) {
      ctx.spawnGroundDrop(animal.carriedItemId, animal.carriedItemCount || 1, animal.x, animal.y);
      animal.carriedItemId = null;
      animal.carriedItemCount = 0;
    }
    animal.targetDropId = null;

    const spec = ANIMAL_SPECIES[animal.kind];
    if (spec.meatMax > 0 && spec.meatItem) {
      const meatCount = spec.meatMin + Math.floor(Math.random() * (spec.meatMax - spec.meatMin + 1));
      ctx.spawnGroundDrop(spec.meatItem, meatCount, animal.x, animal.y);
    }
    if (animal.kind === 'sheep') {
      ctx.spawnGroundDrop('wool', Math.random() < 0.5 ? 1 : 2, animal.x, animal.y);
    }
    if (spec.leatherChance > 0 && Math.random() < spec.leatherChance) {
      ctx.spawnGroundDrop('leather', Math.random() < 0.5 ? 1 : 2, animal.x, animal.y);
    }

    actor.animalKills += 1;
    actor.score += 35;
    const updatedTotem = ctx.totemService.recordAnimalKillForTribe(
      actor.tribeId,
      animal.kind,
      ctx.placedTotems.values()
    );
    if (updatedTotem) {
      ctx.emitRosterEvent({
        type: 'TOTEM_UPDATED',
        totem: ctx.totemService.serializeTotem(updatedTotem)
      });
    }
  } else {
    applyAnimalHitReaction(animal, actor.id, nx, ny, now, ANIMAL_FLEE_DURATION_MS);
    ctx.animalService.markAnimalActive(animal);
  }
  return true;
}

/**
 * Progressive, capped server-authoritative world destruction for Blue, Red, Purple, Unlimited Purple & Red/Flash.
 * Protects the admin's own builds & same-Tribe base structures from accidental destruction.
 */
export function destroyEnvironmentInLimitlessRadius(params: {
  ctx: WorldRoomContext;
  actor: ActiveWorldPlayer;
  cx: number;
  cy: number;
  radius: number;
  dmg: number;
  now: number;
  maxOps?: number;
}): number {
  const { ctx, actor, cx, cy, radius, dmg, now } = params;
  if (!isPlayerOnSurfaceLayer(actor)) return 0;
  const maxOps = params.maxOps ?? 36;
  let ops = 0;
  let dirtyWorld = false;

  // 1. Trees
  const trees = ctx.world.queryNearbyTrees(cx, cy);
  for (let i = 0; i < trees.length && ops < maxOps; i++) {
    const t = trees[i];
    if (t.destroyedAt !== null) continue;
    if (Math.hypot(t.x - cx, t.y - cy) > radius + t.trunkRadius + 16) continue;
    ops++;
    t.hp = Math.max(0, t.hp - dmg);
    ctx.world.alteredTreeIds.add(t.id);
    const destroyed = t.hp <= 0;
    if (destroyed) {
      t.destroyedAt = now;
      ctx.pendingTreeRespawns.add(t);
      ctx.world.removeSolidCollider('tree', t.id, t.x, t.y, t.trunkRadius);
      for (let d = 0; d < Math.min(2, t.logDrops); d++) {
        ctx.spawnGroundDrop('wood', 1, t.x, t.y);
      }
      ctx.emitRosterEvent({ type: 'TREE_HIT', id: t.id, hp: 0, maxHp: t.maxHp, destroyed: true });
    } else {
      ctx.broadcastProximityEvent(t.x, t.y, { type: 'TREE_HIT', id: t.id, hp: t.hp, maxHp: t.maxHp, destroyed: false });
    }
  }

  // 2. Rocks & Coal Boulders
  const rocks = ctx.world.queryNearbyRocks(cx, cy);
  for (let i = 0; i < rocks.length && ops < maxOps; i++) {
    const r = rocks[i];
    if (r.destroyedAt !== null) continue;
    if (Math.hypot(r.x - cx, r.y - cy) > radius + r.radius + 14) continue;
    ops++;
    r.hp = Math.max(0, r.hp - dmg);
    ctx.world.alteredRockIds.add(r.id);
    const destroyed = r.hp <= 0;
    if (destroyed) {
      r.destroyedAt = now;
      ctx.pendingRockRespawns.add(r);
      ctx.world.removeSolidCollider('rock', r.id, r.x, r.y, r.radius);
      const dropItem: ItemId = r.dropItemId || (r.hasCoal ? 'coal' : 'stone');
      ctx.spawnGroundDrop(dropItem, 2, r.x, r.y);
      ctx.emitRosterEvent({ type: 'ROCK_HIT', id: r.id, hp: 0, maxHp: r.maxHp, destroyed: true });
    } else {
      ctx.broadcastProximityEvent(r.x, r.y, { type: 'ROCK_HIT', id: r.id, hp: r.hp, maxHp: r.maxHp, destroyed: false });
    }
  }

  // 3. Bushes
  const bushes = ctx.world.queryNearbyBushes(cx, cy);
  for (let i = 0; i < bushes.length && ops < maxOps; i++) {
    const b = bushes[i];
    if (b.destroyedAt !== null) continue;
    if (Math.hypot(b.x - cx, b.y - cy) > radius + b.radius + 10) continue;
    ops++;
    b.hp = Math.max(0, b.hp - dmg);
    ctx.world.alteredBushIds.add(b.id);
    const destroyed = b.hp <= 0;
    if (destroyed) {
      b.destroyedAt = now;
      ctx.pendingBushRespawns.add(b);
      const fruitId = BUSH_FRUIT_ITEMS[b.kind];
      if (b.hasFruit && fruitId) {
        b.hasFruit = false;
        ctx.spawnGroundDrop(fruitId, 1, b.x, b.y);
      }
      ctx.emitRosterEvent({ type: 'BUSH_HIT', id: b.id, hp: 0, maxHp: b.maxHp, hasFruit: false, destroyed: true });
    } else {
      ctx.broadcastProximityEvent(b.x, b.y, { type: 'BUSH_HIT', id: b.id, hp: b.hp, maxHp: b.maxHp, hasFruit: b.hasFruit, destroyed: false });
    }
  }

  // 4. Rival Wooden Walls (Protect own/Tribe builds!)
  for (const wall of Array.from(ctx.placedWalls.values())) {
    if (ops >= maxOps) break;
    if (isOwnProtectedBuild(actor, wall.ownerId, wall.tribeId)) continue;
    if (Math.hypot(wall.x - cx, wall.y - cy) > radius + 36) continue;
    ops++;
    wall.hp = Math.max(0, wall.hp - dmg);
    wall.lastDamagedAt = now;
    const destroyed = wall.hp <= 0;
    if (destroyed) {
      const halfW = wall.orientation === 'h' ? wall.length / 2 : wall.thickness / 2;
      const halfH = wall.orientation === 'h' ? wall.thickness / 2 : wall.length / 2;
      ctx.placedWalls.delete(wall.id);
      ctx.world.removeBoxCollider('wall', wall.id, wall.x, wall.y, halfW, halfH);
      ctx.spawnGroundDrop('wood', 2, wall.x, wall.y);
      dirtyWorld = true;
      ctx.emitRosterEvent({ type: 'WALL_HIT', id: wall.id, hp: 0, maxHp: wall.maxHp, destroyed: true });
    } else {
      ctx.broadcastProximityEvent(wall.x, wall.y, { type: 'WALL_HIT', id: wall.id, hp: wall.hp, maxHp: wall.maxHp, destroyed: false });
    }
  }

  // 5. Rival Structures (Huts, Watchtowers, Campfires, Cooking Pots — protect own/Tribe builds!)
  for (const s of Array.from(ctx.placedStructures.values())) {
    if (ops >= maxOps) break;
    if (isOwnProtectedBuild(actor, s.ownerId, s.tribeId)) continue;
    const halfSpan = (Math.max(s.tilesW, s.tilesH) * CONFIG.BUILD_GRID_SIZE) / 2;
    if (Math.hypot(s.x - cx, s.y - cy) > radius + halfSpan) continue;
    ops++;
    s.hp = Math.max(0, s.hp - dmg);
    s.lastDamagedAt = now;
    const destroyed = s.hp <= 0;
    if (destroyed) {
      ctx.removeStructureEntity(s);
      ctx.spawnGroundDrop('wood', 4, s.x, s.y);
      dirtyWorld = true;
      ctx.emitRosterEvent({ type: 'STRUCTURE_HIT', id: s.id, hp: 0, maxHp: s.maxHp, destroyed: true });
    } else {
      ctx.broadcastProximityEvent(s.x, s.y, { type: 'STRUCTURE_HIT', id: s.id, hp: s.hp, maxHp: s.maxHp, destroyed: false });
    }
  }

  // 6. Rival Pirate Boats (Protect own/Tribe boats!)
  for (const boat of Array.from(ctx.placedBoats.values())) {
    if (ops >= maxOps) break;
    if (isOwnProtectedBuild(actor, boat.ownerId, boat.tribeId)) continue;
    if (Math.hypot(boat.x - cx, boat.y - cy) > radius + 165) continue;
    ops++;
    boat.hp = Math.max(0, boat.hp - dmg);
    boat.lastDamagedAt = now;
    if (boat.hp <= 0) {
      ctx.placedBoats.delete(boat.id);
      ctx.pirateBoatService.ejectAllPassengersFromDestroyedBoat(boat, ctx.world, ctx.playersById);
      ctx.spawnGroundDrop('wood', 18, boat.x, boat.y);
      dirtyWorld = true;
      ctx.emitRosterEvent({ type: 'BOAT_REMOVED', id: boat.id });
    } else {
      ctx.broadcastProximityEvent(boat.x, boat.y, {
        type: 'BOAT_UPDATED',
        boat: ctx.pirateBoatService.serializeBoat(boat, ctx.playersById)
      });
    }
  }

  if (dirtyWorld) ctx.markWorldStateDirty();
  return ops;
}

/**
 * Massive cataclysmic terminal explosion for [3] Hollow Technique: PURPLE.
 * Erases terrain & rival builds within 360px (strictly protecting own & Tribe structures)
 * and obliterates non-allied enemies/animals inside 380px.
 */
export function detonateHollowPurpleCataclysm(params: {
  ctx: WorldRoomContext;
  actor: ActiveWorldPlayer;
  castId: number;
  cx: number;
  cy: number;
  now: number;
}): void {
  const { ctx, actor, castId, cx, cy, now } = params;
  ctx.broadcastProximityEvent(cx, cy, {
    type: 'LIMITLESS_FX',
    kind: 'purple_boom',
    id: castId,
    casterShortId: actor.shortId,
    x: Math.round(cx),
    y: Math.round(cy),
    radius: 380
  });
  destroyEnvironmentInLimitlessRadius({
    ctx,
    actor,
    cx,
    cy,
    radius: 360,
    dmg: 9999,
    now,
    maxOps: 56
  });
  for (const t of ctx.spatialGrid.queryNearby(cx, cy, 380)) {
    const d = Math.hypot(t.x - cx, t.y - cy) || 1;
    if (d <= 380) {
      applyLimitlessDamageToPlayer({
        ctx,
        actor,
        target: t,
        damage: 220,
        kbVx: ((t.x - cx) / d) * 1250,
        kbVy: ((t.y - cy) / d) * 1250,
        weaponId: 'limitless_purple',
        weaponLabel: 'Hollow Technique: Purple',
        now,
        ignoreIframes: true
      });
    }
  }
  for (const a of ctx.animalService.queryNearby(cx, cy, 380)) {
    const d = Math.hypot(a.x - cx, a.y - cy) || 1;
    if (d <= 380) {
      applyLimitlessDamageToAnimal({
        ctx,
        actor,
        animal: a,
        damage: 999,
        kbVx: ((a.x - cx) / d) * 1120,
        kbVy: ((a.y - cy) / d) * 1120,
        weaponId: 'limitless_purple',
        now,
        oneHitKill: true
      });
    }
  }
}
