import { CONFIG } from '../../../config/index.js';
import { BARE_HANDS_DEF, getItemDef } from '../../../data/items/index.js';
import type { ItemId } from '../../../models/types.js';
import {
  boatLocalToWorld,
  closestLocalPointOnBoatHull,
  worldToBoatLocal
} from '../../pirateBoatCollision.js';
import { BUSH_FRUIT_ITEMS, type WorldRoomContext } from '../roomContext.js';
import { handleLimitlessBasicCore } from '../admin/AdminLimitlessHandler.js';
import { handleAdminPolearmSwingCore } from '../admin/AdminPolearmHandler.js';
import { clearSeatedBenchForPlayer } from '../building/BenchAndFloorHandler.js';
import { clearBowStateForPlayer } from './BowAndQuiverHandler.js';
import { isPlayerGrabbedOrParalyzed } from '../player/playerStateGuards.js';
import {
  findOccludingWallOrClosedGate,
  getStructureNearestPoint
} from '../building/StructureWallOcclusionHelper.js';
import { startBrokenTotemCollapseCore } from '../building/TotemLifecycleHandler.js';
import { consumeEquippedToolDurabilityCore } from '../player/ToolDurabilityHelper.js';
import { getPlayerWorldLayer, isSameWorldLayer } from '../../underground/UndergroundService.js';
import { emitUndergroundLayerStateToPlayer } from '../underground/UndergroundPortalHandler.js';
import { isRainforestBushSuppressedByBuilds } from '../building/rainforestBushSuppressionHelper.js';

export function handleSwingCore(
  ctx: WorldRoomContext,
  playerId: string,
  angle?: number,
  clayRollOverride?: number
): {
  ok: boolean;
  swingHand?: 0 | 1;
  toolId?: ItemId;
  durationMs?: number;
  blockedReason?: string;
  pvpHits?: number;
  animalHits?: number;
} {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, blockedReason: 'Cannot swing while dead' };
  const nowCheck = Date.now();
  if (player.aboardTankId || player.aboardViperId || isPlayerGrabbedOrParalyzed(player, nowCheck)) return { ok: false };
  clearBowStateForPlayer(player);
  if (player.seatedBenchId) clearSeatedBenchForPlayer(ctx, player, true);

  const limitlessBasicRes = handleLimitlessBasicCore(ctx, playerId, angle);
  if (limitlessBasicRes) return limitlessBasicRes;

  const adminPolearmRes = handleAdminPolearmSwingCore(ctx, playerId, angle);
  if (adminPolearmRes) return adminPolearmRes;

  if (typeof angle === 'number' && Number.isFinite(angle)) {
    let a = angle % (Math.PI * 2);
    if (a > Math.PI) a -= Math.PI * 2;
    if (a < -Math.PI) a += Math.PI * 2;
    player.angle = a;
  }

  const activeItem = player.inventory[player.activeSlot];
  const itemDef = activeItem ? getItemDef(activeItem.itemId) : BARE_HANDS_DEF;
  if (!itemDef || !itemDef.combat || itemDef.id === 'wooden_bow' || itemDef.handStyle === 'bow_draw') return { ok: false };

  const stats = itemDef.combat;
  const now = Date.now();
  // Absorb up to 45ms of network arrival jitter while staying strictly server-authoritative
  const minSwingIntervalMs = Math.max(200, stats.cooldownMs - 45);
  if (now - player.lastSwingAt < minSwingIntervalMs) return { ok: false };

  player.lastSwingAt = now;
  player.swingHand = player.swingHand === 0 ? 1 : 0;
  player.swingUntil = now + stats.durationMs;

  const dirX = Math.cos(player.angle);
  const dirY = Math.sin(player.angle);
  const resourceReachPad = 12;
  let blockedReason: string | undefined;
  let hitHarvestable = false;
  let blockedTree: { x: number; y: number } | null = null;
  let blockedRock: { x: number; y: number } | null = null;

  const isUnderground = player.worldLayer === 'cave' || player.worldLayer === 'mineshaft';
  if (isUnderground) {
    const uRes = ctx.undergroundService.handleUndergroundRockSwing(ctx, player, stats.reach, stats.rockDmg, now);
    if (uRes.hitRock) hitHarvestable = true;
    else if (uRes.blockedRock) {
      blockedReason = 'Requires Wooden Pickaxe';
      ctx.emitPlayerEvent(player.id, { type: 'ACTION_NOTICE', message: 'Requires a Pickaxe to break Rocks', x: uRes.blockedRock.x, y: uRes.blockedRock.y });
    }
    const { layer: uLayer, instanceId: uInst } = getPlayerWorldLayer(player);
    const sameLayerPeers = Array.from(ctx.playersById.values()).filter((cand) => isSameWorldLayer(player, cand));
    const uPvp = ctx.combatService.resolveMeleePvpHits(player, itemDef.id, itemDef.name, stats, sameLayerPeers, ctx.tribeManager, {
      onSpawnDrop: (itemId, count, ox, oy, dur) => ctx.spawnGroundDrop(itemId, count, ox, oy, undefined, undefined, false, dur, uLayer, uInst),
      onBroadcastProximityEvent: (x, y, payload) => ctx.undergroundService.broadcastToLayer(ctx, uLayer, uInst, payload, { x, y, maxDist: CONFIG.EVENT_AOI_RADIUS }),
      onBroadcastGlobalEvent: (payload) => ctx.emitRosterEvent(payload),
      onSendPlayerEvent: (pid, payload) => ctx.emitPlayerEvent(pid, payload),
      onSyncInventory: (victim) => ctx.syncPlayerInventory(victim),
      onPlayerDied: (victim) => { ctx.clearPlayerInventoryPersistence(victim.id); ctx.clearSessionResume(victim.id); }
    });
    if (hitHarvestable || uPvp > 0) consumeEquippedToolDurabilityCore(ctx, player, 1);
    return { ok: true, swingHand: player.swingHand, toolId: itemDef.id, durationMs: stats.durationMs, blockedReason, pvpHits: uPvp, animalHits: 0 };
  }

  // 1. Check closest valid Tree inside forward cone
  const nearbyTrees = ctx.world.queryNearbyTrees(player.x, player.y);
  let bestTree = null as (typeof nearbyTrees)[number] | null;
  let bestTreeDist = Infinity;
  for (let i = 0; i < nearbyTrees.length; i++) {
    const tree = nearbyTrees[i];
    if (tree.destroyedAt !== null) continue;
    const dx = tree.x - player.x;
    const dy = tree.y - player.y;
    const dist = Math.hypot(dx, dy);
    if (dist > stats.reach + tree.trunkRadius + resourceReachPad) continue;

    const dot = dist > 0.001 ? (dx / dist) * dirX + (dy / dist) * dirY : 1;
    const isPointBlank = dist <= CONFIG.PLAYER_RADIUS + tree.trunkRadius + 18;
    if (!isPointBlank && dot < 0.15) continue;

    if (dist < bestTreeDist) {
      bestTreeDist = dist;
      bestTree = tree;
    }
  }

  if (bestTree) {
    if (stats.treeDmg <= 0) {
      blockedTree = { x: bestTree.x, y: bestTree.y };
    } else {
      hitHarvestable = true;
      bestTree.hp = Math.max(0, bestTree.hp - stats.treeDmg);
      ctx.world.alteredTreeIds.add(bestTree.id);
      const isDestroyed = bestTree.hp <= 0;
      if (isDestroyed) {
        bestTree.destroyedAt = now;
        ctx.pendingTreeRespawns.add(bestTree);
        ctx.world.removeSolidCollider('tree', bestTree.id, bestTree.x, bestTree.y, bestTree.trunkRadius);
        for (let d = 0; d < bestTree.logDrops; d++) {
          ctx.spawnGroundDrop('wood', 1, bestTree.x, bestTree.y);
        }
        if (bestTree.kind === 5) {
          const cocoCount = 1 + Math.floor(Math.random() * 2); // Fruiting Coconut Palm drops 1-2 Coconuts!
          for (let c = 0; c < cocoCount; c++) {
            ctx.spawnGroundDrop('coconut', 1, bestTree.x, bestTree.y);
          }
        }
        if (Math.random() < CONFIG.TREE_FIBER_DROP_CHANCE) {
          const fiberCount = 1 + Math.floor(Math.random() * 4);
          ctx.spawnGroundDrop('fiber', fiberCount, bestTree.x, bestTree.y);
        }
        player.score += 10;
      }

      const hitPayload = {
        type: 'TREE_HIT',
        id: bestTree.id,
        hp: bestTree.hp,
        maxHp: bestTree.maxHp,
        destroyed: isDestroyed
      };
      if (isDestroyed) {
        ctx.emitRosterEvent(hitPayload);
      } else {
        ctx.broadcastProximityEvent(bestTree.x, bestTree.y, hitPayload);
      }
    }
  }

  // 2. Check closest valid Stone / Coal Rock inside forward cone
  const nearbyRocks = ctx.world.queryNearbyRocks(player.x, player.y);
  let bestRock = null as (typeof nearbyRocks)[number] | null;
  let bestRockDist = Infinity;
  let bestRockDot = -1;
  for (let i = 0; i < nearbyRocks.length; i++) {
    const rock = nearbyRocks[i];
    if (rock.destroyedAt !== null) continue;
    const dx = rock.x - player.x;
    const dy = rock.y - player.y;
    const dist = Math.hypot(dx, dy);
    if (dist > stats.reach + rock.radius + resourceReachPad) continue;

    const dot = dist > 0.001 ? (dx / dist) * dirX + (dy / dist) * dirY : 1;
    const isPointBlank = dist <= CONFIG.PLAYER_RADIUS + rock.radius + 18;
    if (!isPointBlank && dot < 0.15) continue;

    if (dist < bestRockDist) {
      bestRockDist = dist;
      bestRockDot = dot;
      bestRock = rock;
    }
  }

  if (bestRock) {
    if (stats.rockDmg <= 0) {
      // Only warn about needing a Pickaxe when genuinely facing & close to the rock
      if (bestRockDot >= 0.45 && bestRockDist <= stats.reach + bestRock.radius + 6) {
        blockedRock = { x: bestRock.x, y: bestRock.y };
      }
    } else {
      hitHarvestable = true;
      bestRock.hp = Math.max(0, bestRock.hp - stats.rockDmg);
      ctx.world.alteredRockIds.add(bestRock.id);
      const isDestroyed = bestRock.hp <= 0;
      if (isDestroyed) {
        bestRock.destroyedAt = now;
        ctx.pendingRockRespawns.add(bestRock);
        ctx.world.removeSolidCollider('rock', bestRock.id, bestRock.x, bestRock.y, bestRock.radius);
        const dropItem: ItemId = bestRock.dropItemId || (bestRock.hasCoal ? 'coal' : 'stone');
        const dropTotal = bestRock.dropCount || 3;
        for (let d = 0; d < dropTotal; d++) {
          ctx.spawnGroundDrop(dropItem, 1, bestRock.x, bestRock.y);
        }
        const clayRoll =
          typeof clayRollOverride === 'number' ? clayRollOverride : Math.random();
        if (clayRoll < CONFIG.ROCK_CLAY_DROP_CHANCE) {
          const clayCount = 3 + Math.floor(Math.random() * 2); // 3-4 Clay drops (~50%)
          ctx.spawnGroundDrop('clay', clayCount, bestRock.x, bestRock.y);
        }
      }

      const hitPayload = {
        type: 'ROCK_HIT',
        id: bestRock.id,
        hp: bestRock.hp,
        maxHp: bestRock.maxHp,
        destroyed: isDestroyed
      };
      if (isDestroyed) {
        ctx.emitRosterEvent(hitPayload);
      } else {
        ctx.broadcastProximityEvent(bestRock.x, bestRock.y, hitPayload);
      }
    }
  }

  // 3. Check closest valid Bush inside forward cone (prioritize primary bushes over undergrowth)
  if (stats.bushDmg > 0) {
    const nearbyBushes = ctx.world.queryNearbyBushes(player.x, player.y);
    let bestPrimaryBush: (typeof nearbyBushes)[number] | null = null;
    let bestUndergrowthBush: (typeof nearbyBushes)[number] | null = null;
    let bestPrimaryDist = Infinity;
    let bestUndergrowthDist = Infinity;
    for (let i = 0; i < nearbyBushes.length; i++) {
      const bush = nearbyBushes[i];
      if (bush.destroyedAt !== null) continue;
      const dx = bush.x - player.x;
      const dy = bush.y - player.y;
      const dist = Math.hypot(dx, dy);
      if (dist > stats.reach + bush.radius + resourceReachPad) continue;
      const dot = dist > 0.001 ? (dx / dist) * dirX + (dy / dist) * dirY : 1;
      if (dist > CONFIG.PLAYER_RADIUS + bush.radius + 18 && dot < 0.15) continue;
      if (bush.kind === 13) {
        if ((blockedRock && dist >= bestRockDist) || isRainforestBushSuppressedByBuilds(ctx, bush.x, bush.y)) continue;
        if (dist < bestUndergrowthDist) { bestUndergrowthDist = dist; bestUndergrowthBush = bush; }
      } else if (dist < bestPrimaryDist) {
        bestPrimaryDist = dist; bestPrimaryBush = bush;
      }
    }
    const bestBush = bestPrimaryBush ?? bestUndergrowthBush;

    if (bestBush) {
      hitHarvestable = true;
      bestBush.hp = Math.max(0, bestBush.hp - stats.bushDmg);
      ctx.world.alteredBushIds.add(bestBush.id);
      const isDestroyed = bestBush.hp <= 0;
      if (isDestroyed) {
        bestBush.destroyedAt = now;
        ctx.pendingBushRespawns.add(bestBush);
        if (bestBush.kind === 12) {
          // Wild Grass Bush: 30% chance to drop strictly 1 or 2 Wheat Seeds!
          if (Math.random() < CONFIG.WILD_GRASS_SEED_DROP_CHANCE) {
            const seedQty = Math.random() < 0.5 ? 1 : 2;
            ctx.spawnGroundDrop('wheat_seeds', seedQty, bestBush.x, bestBush.y);
          }
        } else if (bestBush.kind === 13) {
          // Breakable Rainforest Undergrowth Bush Cluster: drops Stick + optional Fiber
          ctx.spawnGroundDrop('stick', 1, bestBush.x, bestBush.y);
          if (Math.random() < 0.55) {
            ctx.spawnGroundDrop('fiber', 1, bestBush.x, bestBush.y);
          }
        } else {
          for (let d = 0; d < bestBush.stickDrops; d++) {
            ctx.spawnGroundDrop('stick', 1, bestBush.x, bestBush.y);
          }
          const fruitId = BUSH_FRUIT_ITEMS[bestBush.kind];
          if (bestBush.hasFruit && fruitId) {
            bestBush.hasFruit = false;
            ctx.spawnGroundDrop(fruitId, 1, bestBush.x, bestBush.y);
          }
        }
      }

      const hitPayload = {
        type: 'BUSH_HIT',
        id: bestBush.id,
        hp: bestBush.hp,
        maxHp: bestBush.maxHp,
        hasFruit: bestBush.hasFruit,
        destroyed: isDestroyed
      };
      if (isDestroyed) {
        ctx.emitRosterEvent(hitPayload);
      } else {
        ctx.broadcastProximityEvent(bestBush.x, bestBush.y, hitPayload);
      }
    }
  }

  // Only emit wrong-tool notices when the swing did not legitimately hit any resource
  if (!hitHarvestable) {
    if (blockedRock) {
      blockedReason = 'Requires Wooden Pickaxe';
      ctx.emitPlayerEvent(player.id, {
        type: 'ACTION_NOTICE',
        message: 'Requires a Pickaxe to break Rocks',
        x: blockedRock.x,
        y: blockedRock.y
      });
    } else if (blockedTree) {
      blockedReason = 'Requires Wooden Axe or Empty Hand for Trees';
      ctx.emitPlayerEvent(player.id, {
        type: 'ACTION_NOTICE',
        message: 'Use Empty Hand or an Axe to chop Trees',
        x: blockedTree.x,
        y: blockedTree.y
      });
    }
  }

  // 4. Authoritative PvP Player Hit Detection (strictly same world layer)
  let nearbyPlayers = ctx.spatialGrid.queryNearby(
    player.x,
    player.y,
    stats.reach + CONFIG.PLAYER_RADIUS * 3
  ).filter((cand) => isSameWorldLayer(player, cand));
  if (nearbyPlayers.length <= 1 && ctx.playersById.size > 1) {
    nearbyPlayers = Array.from(ctx.playersById.values()).filter((cand) => isSameWorldLayer(player, cand));
  }

  const prevKills = player.pvpKills;
  const pvpHits = ctx.combatService.resolveMeleePvpHits(
    player,
    itemDef.id,
    itemDef.name,
    stats,
    nearbyPlayers,
    ctx.tribeManager,
    {
      onSpawnDrop: (itemId, count, ox, oy, dur) => ctx.spawnGroundDrop(itemId, count, ox, oy, undefined, undefined, false, dur),
      onBroadcastProximityEvent: (x, y, payload) => ctx.broadcastProximityEvent(x, y, payload),
      onBroadcastGlobalEvent: (payload) => ctx.emitRosterEvent(payload),
      onSendPlayerEvent: (pid, payload) => ctx.emitPlayerEvent(pid, payload),
      onSyncInventory: (victim) => ctx.syncPlayerInventory(victim),
      onPlayerDied: (victim) => {
        ctx.clearPlayerInventoryPersistence(victim.id);
        ctx.clearSessionResume(victim.id);
      }
    },
    ctx.placedWalls.values(),
    ctx.placedStructures.values()
  );
  if (player.pvpKills > prevKills) {
    ctx.emitRosterEvent({
      type: 'LEADERBOARD_SYNC',
      entries: ctx.getLeaderboardEntries()
    });
  }

  const animalHits = ctx.animalService.resolveMeleeAnimalHits(
    player,
    itemDef.id,
    stats,
    {
      onSpawnDrop: (itemId, count, ox, oy) => ctx.spawnGroundDrop(itemId, count, ox, oy),
      onBroadcastProximityEvent: (x, y, payload) => ctx.broadcastProximityEvent(x, y, payload),
      onAnimalKilled: (killer, kind) => {
        killer.animalKills += 1;
        killer.score += 35;
        const updatedTotem = ctx.totemService.recordAnimalKillForTribe(
          killer.tribeId,
          kind,
          ctx.placedTotems.values()
        );
        if (updatedTotem) {
          ctx.emitRosterEvent({
            type: 'TOTEM_UPDATED',
            totem: ctx.totemService.serializeTotem(updatedTotem)
          });
        }
      }
    },
    now,
    undefined,
    undefined,
    ctx.placedWalls.values(),
    ctx.placedStructures.values()
  );

  // 4B. Authoritative Melee Hits against NPC Tribe Warriors & Raiders
  let npcHits = 0;
  const nearNpcs = ctx.npcTribeService.queryNearbyNpcs(player.x, player.y, stats.reach + 44);
  for (let i = 0; i < nearNpcs.length; i++) {
    const npc = nearNpcs[i];
    const dx = npc.x - player.x;
    const dy = npc.y - player.y;
    const dist = Math.hypot(dx, dy);
    if (dist > stats.reach + npc.radius) continue;
    const dot = dist > 0.001 ? (dx / dist) * dirX + (dy / dist) * dirY : 1;
    if (dot < 0.28) continue;
    if (findOccludingWallOrClosedGate(player.x, player.y, npc.x, npc.y, ctx.placedWalls.values(), ctx.placedStructures.values())) continue;
    ctx.npcTribeService.damageNpcWarrior(
      ctx,
      npc.id,
      stats.combatDmg,
      dist > 0.001 ? dx / dist : dirX,
      dist > 0.001 ? dy / dist : dirY,
      stats.knockback || 240,
      player,
      now
    );
    npcHits += 1;
  }

  // 5. Siege Damage against Walls, Multi-Tile Structures & Tribe Totems (Outsiders ONLY + Wall-Occlusion Fix!)
  const siegeDmg =
    itemDef.id === 'stone_axe'
      ? 30
      : itemDef.id === 'wooden_axe'
        ? 22
        : itemDef.id === 'stone_pickaxe'
          ? 22
          : itemDef.id === 'wooden_pickaxe'
            ? 16
            : itemDef.id === 'stone_sword'
              ? 16
              : itemDef.id === 'wooden_sword'
                ? 12
                : itemDef.id === 'stone_spear'
                  ? 11
                  : itemDef.id === 'wooden_spear'
                    ? 8
                    : 10;

  let hitStructureEntity = false;
  const wallMaxReach = stats.reach + 16;
  let bestWall: { wall: typeof ctx.placedWalls extends Map<number, infer W> ? W : never; halfW: number; halfH: number; dist: number } | null = null;
  for (const wall of ctx.placedWalls.values()) {
    if (wall.ownerId === player.id || (player.tribeId && wall.tribeId === player.tribeId)) continue;
    const halfW = wall.orientation === 'h' ? wall.length / 2 : wall.thickness / 2;
    const halfH = wall.orientation === 'h' ? wall.thickness / 2 : wall.length / 2;
    if (Math.abs(wall.x - player.x) > halfW + wallMaxReach || Math.abs(wall.y - player.y) > halfH + wallMaxReach) continue;
    const clampedX = Math.max(wall.x - halfW, Math.min(player.x, wall.x + halfW));
    const clampedY = Math.max(wall.y - halfH, Math.min(player.y, wall.y + halfH));
    const dx = clampedX - player.x;
    const dy = clampedY - player.y;
    const dist = Math.hypot(dx, dy);
    if (dist > wallMaxReach) continue;
    const dot = dist > 0.001 ? (dx / dist) * dirX + (dy / dist) * dirY : 1;
    if (dot < 0.28) continue;
    if (findOccludingWallOrClosedGate(player.x, player.y, clampedX, clampedY, ctx.placedWalls.values(), ctx.placedStructures.values(), wall.id)) continue;
    if (!bestWall || dist < bestWall.dist) bestWall = { wall, halfW, halfH, dist };
  }
  if (bestWall) {
    const { wall, halfW, halfH } = bestWall;
    wall.hp = Math.max(0, wall.hp - siegeDmg);
    wall.lastDamagedAt = now;
    const destroyed = wall.hp <= 0;
    if (destroyed) {
      ctx.placedWalls.delete(wall.id);
      ctx.world.removeBoxCollider('wall', wall.id, wall.x, wall.y, halfW, halfH);
      ctx.spawnGroundDrop('wood', 3, wall.x, wall.y);
      ctx.syncStandingBaseAutosave(wall.tribeId || wall.ownerId, now);
      ctx.markWorldStateDirty();
    }
    const wallPayload = { type: 'WALL_HIT', id: wall.id, hp: wall.hp, maxHp: wall.maxHp, lastDamagedAt: wall.lastDamagedAt, destroyed };
    if (destroyed) ctx.emitRosterEvent(wallPayload);
    else ctx.broadcastProximityEvent(wall.x, wall.y, wallPayload);
    hitStructureEntity = true;
  }

  if (!hitStructureEntity) {
    const isAxeHeld = itemDef.id === 'wooden_axe' || itemDef.id === 'stone_axe';
    let bestStruct: { s: typeof ctx.placedStructures extends Map<number, infer S> ? S : never; dist: number } | null = null;
    for (const s of ctx.placedStructures.values()) {
      const isFriendlyStruct = s.ownerId === player.id || Boolean(player.tribeId && s.tribeId === player.tribeId);
      const isFriendlyHaybaleChop = s.kind === 'haybale' && isAxeHeld && isFriendlyStruct;
      if (isFriendlyStruct && !isFriendlyHaybaleChop) continue;
      const np = getStructureNearestPoint(s, player.x, player.y);
      if (np.dist > stats.reach + 16) continue;
      const dx = np.cx - player.x;
      const dy = np.cy - player.y;
      const dot = np.dist > 0.001 ? (dx / np.dist) * dirX + (dy / np.dist) * dirY : 1;
      if (dot < 0.25) continue;
      // Structure Wall-Occlusion Fix: skip any structure behind a Wooden Wall or closed Wall Gate!
      if (findOccludingWallOrClosedGate(player.x, player.y, np.cx, np.cy, ctx.placedWalls.values(), ctx.placedStructures.values(), undefined, s.id)) continue;
      if (!bestStruct || np.dist < bestStruct.dist) bestStruct = { s, dist: np.dist };
    }
    if (bestStruct) {
      const s = bestStruct.s;
      const appliedDmg = s.kind === 'haybale' && isAxeHeld ? 60 : siegeDmg;
      s.hp = Math.max(0, s.hp - appliedDmg);
      s.lastDamagedAt = now;
      const destroyed = s.hp <= 0;
      if (destroyed) {
        ctx.removeStructureEntity(s);
        if (s.kind === 'haybale') {
          if (isAxeHeld) {
            const rem = ctx.addItemToSlots(player.inventory, player.unlockedSlots, 'wheat', CONFIG.HAYBALE_WHEAT_COST);
            if (rem > 0) ctx.spawnGroundDrop('wheat', rem, s.x, s.y);
            ctx.syncPlayerInventory(player);
            ctx.emitPlayerEvent(player.id, { type: 'ACTION_NOTICE', message: `Chopped Haybale -> +${CONFIG.HAYBALE_WHEAT_COST} Harvested Wheat`, x: s.x, y: s.y });
          } else { ctx.spawnGroundDrop('wheat', 8, s.x, s.y); }
        } else if (s.kind === 'water_wheel') { ctx.spawnGroundDrop('clay', 30, s.x, s.y); ctx.spawnGroundDrop('stone', 30, s.x, s.y); ctx.spawnGroundDrop('wood', 15, s.x, s.y); }
        else if (s.kind === 'well_water') { ctx.spawnGroundDrop('stone', 18, s.x, s.y); ctx.spawnGroundDrop('wood', 8, s.x, s.y); }
        else if (s.kind === 'dock_hut') { ctx.spawnGroundDrop('wood', 20, s.x, s.y); ctx.spawnGroundDrop('stone', 10, s.x, s.y); }
        else if (s.kind === 'hut' || s.kind === 'hut_box') { ctx.spawnGroundDrop('wood', 12, s.x, s.y); ctx.spawnGroundDrop('stone', 6, s.x, s.y); }
        else if (s.kind === 'windmill') { ctx.spawnGroundDrop('wood', 18, s.x, s.y); ctx.spawnGroundDrop('stone', 10, s.x, s.y); ctx.spawnGroundDrop('rope', 4, s.x, s.y); }
        else if (s.kind === 'composter' || s.kind === 'wall_gate') { ctx.spawnGroundDrop('wood', 6, s.x, s.y); ctx.spawnGroundDrop('stone', 2, s.x, s.y); }
        else if (s.kind === 'watchtower') { ctx.spawnGroundDrop('wood', 8, s.x, s.y); ctx.spawnGroundDrop('stone', 4, s.x, s.y); }
        else if (s.kind === 'cooking_pot') { ctx.spawnGroundDrop('clay', 5, s.x, s.y); ctx.spawnGroundDrop('stone', 2, s.x, s.y); ctx.spawnGroundDrop('coal', 2, s.x, s.y); }
        else { ctx.spawnGroundDrop('coal', 4, s.x, s.y); ctx.spawnGroundDrop('wood', 2, s.x, s.y); }
        ctx.syncStandingBaseAutosave(s.tribeId || s.ownerId, now);
        ctx.markWorldStateDirty();
      }
      const structPayload = { type: 'STRUCTURE_HIT', id: s.id, hp: s.hp, maxHp: s.maxHp, destroyed };
      if (destroyed) ctx.emitRosterEvent(structPayload);
      else ctx.broadcastProximityEvent(s.x, s.y, structPayload);
      hitStructureEntity = true;
    }
  }

  if (!hitStructureEntity) {
    for (const totem of ctx.placedTotems.values()) {
      if (totem.ownerId === player.id || (player.tribeId && totem.tribeId === player.tribeId)) continue;
      const maxT = stats.reach + totem.radius + 10;
      const dx = totem.x - player.x;
      const dy = totem.y - player.y;
      if (Math.abs(dx) > maxT || Math.abs(dy) > maxT) continue;
      const dist = Math.hypot(dx, dy);
      if (dist > maxT) continue;
      const dot = dist > 0.001 ? (dx / dist) * dirX + (dy / dist) * dirY : 1;
      if (dot < 0.3) continue;
      if (findOccludingWallOrClosedGate(player.x, player.y, totem.x, totem.y, ctx.placedWalls.values(), ctx.placedStructures.values())) continue;

      if (totem.isNpcTribe && totem.spawnProtectedUntil && now < totem.spawnProtectedUntil) {
        blockedReason = `[${totem.tribeTag}] NPC Tribe Base has Spawn Protection.`;
        ctx.emitPlayerEvent(player.id, { type: 'ACTION_NOTICE', message: blockedReason, x: totem.x, y: totem.y });
        break;
      }
      if (totem.dormantExpiresAt && now < totem.dormantExpiresAt) {
        blockedReason = 'This Tribe Totem is unbreakable while all Tribe members are offline.';
        ctx.emitPlayerEvent(player.id, { type: 'ACTION_NOTICE', message: blockedReason, x: totem.x, y: totem.y });
        break;
      }

      totem.hp = Math.max(0, totem.hp - siegeDmg);
      totem.lastDamagedAt = now;
      const destroyed = totem.hp <= 0;
      if (destroyed) {
        if (totem.isNpcTribe) {
          ctx.npcTribeService.onNpcTotemDestroyed(ctx, totem.id);
        } else {
          ctx.placedTotems.delete(totem.id);
          ctx.world.removeSolidCollider('totem', totem.id, totem.x, totem.y, totem.radius);
          if (totem.kind === 'banner') { ctx.spawnGroundDrop('rope', 2, totem.x, totem.y); ctx.spawnGroundDrop('wool', 4, totem.x, totem.y); }
          else { ctx.spawnGroundDrop('wood', 8, totem.x, totem.y); ctx.spawnGroundDrop('stone', 4, totem.x, totem.y); startBrokenTotemCollapseCore(ctx, totem, now); }
        }
        ctx.markWorldStateDirty();
      }
      const totemPayload = { type: 'TOTEM_HIT', id: totem.id, hp: totem.hp, maxHp: totem.maxHp, destroyed };
      if (destroyed) ctx.emitRosterEvent(totemPayload);
      else ctx.broadcastProximityEvent(totem.x, totem.y, totemPayload);
      hitStructureEntity = true;
      break;
    }
  }

  if (!hitStructureEntity) {
    for (const boat of ctx.placedBoats.values()) {
      if (boat.ownerId === player.id || (player.tribeId && boat.tribeId === player.tribeId)) {
        continue;
      }
      if (Math.hypot(boat.x - player.x, boat.y - player.y) > stats.reach + 540) continue;
      const localP = worldToBoatLocal(boat, player.x, player.y);
      const cl = closestLocalPointOnBoatHull(localP.lx, localP.ly);
      const hullWorldPt = boatLocalToWorld(boat, cl.cx, cl.cy);
      const dx = hullWorldPt.x - player.x;
      const dy = hullWorldPt.y - player.y;
      const dist = Math.hypot(dx, dy);
      if (dist > stats.reach + CONFIG.PLAYER_RADIUS + 26) continue;
      const dot = dist > 0.001 ? (dx / dist) * dirX + (dy / dist) * dirY : 1;
      if (dist > CONFIG.PLAYER_RADIUS + 20 && dot < 0.18) continue;

      boat.hp = Math.max(0, boat.hp - siegeDmg);
      boat.lastDamagedAt = now;
      const destroyed = boat.hp <= 0;
      if (destroyed) {
        ctx.placedBoats.delete(boat.id);
        ctx.pirateBoatService.ejectAllPassengersFromDestroyedBoat(boat, ctx.world, ctx.playersById);
        ctx.spawnGroundDrop('wood', 24, boat.x, boat.y);
        ctx.spawnGroundDrop('stone', 12, boat.x, boat.y);
        ctx.markWorldStateDirty();
        ctx.emitRosterEvent({ type: 'BOAT_REMOVED', id: boat.id });
        for (const p of ctx.playersById.values()) {
          if ((boat.tribeId && p.tribeId === boat.tribeId) || p.id === boat.ownerId) {
            ctx.syncPlayerInventory(p);
          }
        }
      } else {
        ctx.broadcastProximityEvent(boat.x, boat.y, {
          type: 'BOAT_UPDATED',
          boat: ctx.pirateBoatService.serializeBoat(boat, ctx.playersById)
        });
      }
      hitStructureEntity = true;
      break;
    }
  }

  if (!hitStructureEntity && ctx.placedObsidianSpires.size > 0) {
    for (const sp of ctx.placedObsidianSpires.values()) {
      if (sp.ownerId === player.id || (player.tribeId && sp.tribeId === player.tribeId)) continue;
      const cx = Math.max(sp.x - 64, Math.min(player.x, sp.x + 64));
      const cy = Math.max(sp.y - 64, Math.min(player.y, sp.y + 64));
      const dx = cx - player.x;
      const dy = cy - player.y;
      const dist = Math.hypot(dx, dy);
      if (dist > stats.reach + CONFIG.PLAYER_RADIUS + 14) continue;
      const dot = dist > 0.001 ? (dx / dist) * dirX + (dy / dist) * dirY : 1;
      if (dist > CONFIG.PLAYER_RADIUS + 16 && dot < 0.2) continue;
      if (findOccludingWallOrClosedGate(player.x, player.y, cx, cy, ctx.placedWalls.values(), ctx.placedStructures.values())) continue;
      if (ctx.adminObsidianSpireService.damageSpire(ctx, sp.id, siegeDmg, player, now)) {
        hitStructureEntity = true;
        break;
      }
    }
  }

  if (hitHarvestable || pvpHits > 0 || animalHits > 0 || npcHits > 0 || hitStructureEntity) {
    consumeEquippedToolDurabilityCore(ctx, player, 1);
  }

  return {
    ok: true,
    swingHand: player.swingHand,
    toolId: itemDef.id,
    durationMs: stats.durationMs,
    blockedReason,
    pvpHits,
    animalHits
  };
}

export function handleRespawnCore(
  ctx: WorldRoomContext,
  playerId: string
): { ok: boolean; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player) return { ok: false, error: 'Player not found.' };
  if (!player.isDead) return { ok: false, error: 'Player is already alive.' };
  if (Date.now() - player.diedAt < CONFIG.RESPAWN_COOLDOWN_MS) {
    return { ok: false, error: 'Respawning shortly...' };
  }

  let spawnPos: { x: number; y: number } | null = null;
  if (player.homeHutId !== null) {
    const homeHut = ctx.placedStructures.get(player.homeHutId);
    if (
      homeHut &&
      (homeHut.kind === 'hut' || homeHut.kind === 'hut_box') &&
      (homeHut.ownerId === player.id || (player.tribeId && homeHut.tribeId === player.tribeId))
    ) {
      spawnPos = { x: homeHut.x, y: homeHut.y + 18 };
    } else {
      player.homeHutId = null;
    }
  }
  if (!spawnPos) {
    spawnPos = ctx.world.getRandomSafeSpawnPosition(
      Array.from(ctx.playersById.values()),
      player.tribeId
    );
  }

  const wasUnderground = player.worldLayer === 'cave' || player.worldLayer === 'mineshaft';
  player.worldLayer = 'surface';
  player.worldLayerInstanceId = 0;

  const res = ctx.combatService.respawnPlayer(player, spawnPos, {
    onSpawnDrop: (itemId, count, ox, oy) => ctx.spawnGroundDrop(itemId, count, ox, oy),
    onBroadcastProximityEvent: (x, y, payload) => ctx.broadcastProximityEvent(x, y, payload),
    onBroadcastGlobalEvent: (payload) => ctx.emitRosterEvent(payload),
    onSendPlayerEvent: (pid, payload) => ctx.emitPlayerEvent(pid, payload),
    onSyncInventory: (p) => ctx.syncPlayerInventory(p)
  });
  if (res.ok && wasUnderground) emitUndergroundLayerStateToPlayer(ctx, player, 'Surface');
  return { ok: res.ok, error: res.error };
}
