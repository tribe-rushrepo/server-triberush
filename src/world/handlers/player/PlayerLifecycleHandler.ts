import { endSkyWalk, stepSkyWalk } from '../admin/AdminSkyWalkHandler.js';
import { MARBLE_PALETTE_ORDER, resolveAuthorizedMarbleColorIndex } from '../../../models/types.js';
import { CONFIG } from '../../../config/index.js';
import { stepLoadedRoofAgingCore } from '../../roofAgingHelper.js';
import { getItemDef, isBlueprintOnlyPlaceable } from '../../../data/items/index.js';
import { restoreRespawnTentOnJoinCore } from '../building/SurvivalTentHandler.js';
import type {
  ActiveWorldPlayer,
  DayPhaseName,
  InventorySlotItem,
  PlayerProfileData,
  WorldAnimalEntity
} from '../../../models/types.js';
import type { AnimalStepCallbacks } from '../../animals/animalConfig.js';
import type { ShelterCheck } from '../../SurvivalService.js';
import {
  encodeCompactInventory,
  type CompactInventorySave,
  type SavedPlayerWorldState
} from '../../../services/PlayerSaveService.js';
import { canSeagullStealItem } from '../../animals/beachWildlifeAi.js';
import { resolvePlayerOutOfBoats } from '../../pirateBoatCollision.js';
import { migrateLegacyArchipelagoPoint } from '../../terrain/islandArchipelago.js';
import {
  clearLimitlessStateForPlayer,
  stepAdminLimitlessWorldCore
} from '../admin/AdminLimitlessHandler.js';
import {
  clearPlayerInputQueue,
  stepActivePlayerMovementCore
} from './PlayerMovementStepHelper.js';
import { isPlayerProtectedByInfinity } from '../admin/LimitlessDestructionHelper.js';
import { clearSeatedBenchForPlayer, stepSeatedBenchPlayer } from '../building/BenchAndFloorHandler.js';
import { buildWildlifeStatusCallbacks, stepPlayerVenomAndGrabCore } from '../combat/WildlifeStatusHandler.js';
import { stripUnauthorizedBarrettFromInventory } from '../admin/AdminBarrettHandler.js';
import { sanitizeRestoredMaskForPlayer } from './CosmeticSlotHandler.js';
import { normalizeSlotItem } from './ToolDurabilityHelper.js';
import {
  broadcastTribePositionsSync,
  broadcastWatchtowerRadars,
  buildSavedPlayerWorldState,
  stepResourceRegrowthAndDrops
} from './SnapshotHandler.js';
import { checkPlayerShelterCore, hasUnpackedSoloBuildsCore } from '../building/TotemHutHandler.js';
import {
  stepDormantTotemsAndCollapseZonesCore,
  syncStandingBaseAutosaveCore
} from '../building/TotemLifecycleHandler.js';
import type { WorldRoomContext } from '../roomContext.js';
import type { SessionResumeCache } from '../sessionResumeCache.js';
export interface LifecycleHooks {
  allocateShortId: () => number;
  getEmptySince: () => number | null;
  setEmptySince: (ts: number | null) => void;
  resetWorldToDayOne: () => void;
  persistPlayerInventory: (
    ownerId: string,
    compact: CompactInventorySave | null,
    playerState?: SavedPlayerWorldState | null
  ) => void;
  markSoloOwnerDisconnected: (ownerId: string, now: number) => void;
  clearSoloOwnerDisconnected: (ownerId: string) => void;
  hasGraceProtectedSoloBuilds: (now: number) => boolean;
  sessionResumeCache: SessionResumeCache;
}
const activePlayersScratch: ActiveWorldPlayer[] = [];
interface CachedTickHelpers {
  now: number;
  shelterFn: (px: number, py: number) => ShelterCheck;
  envDamageCallbacks: {
    onSpawnDrop: (itemId: any, count: number, ox: number, oy: number, dur?: number) => any;
    onBroadcastProximityEvent: (x: number, y: number, payload: Record<string, unknown>) => void;
    onBroadcastGlobalEvent: (payload: Record<string, unknown>) => void;
    onSendPlayerEvent: (pid: string, payload: Record<string, unknown>) => void;
    onSyncInventory: (v: ActiveWorldPlayer) => void;
    onPlayerDied: (victim: ActiveWorldPlayer) => void;
  };
  animalStepCtx: {
    dayPhase: DayPhaseName;
    playersById: WorldRoomContext['playersById'];
    groundDrops: WorldRoomContext['groundDrops'];
    farmlandTiles: WorldRoomContext['farmingService']['tiles'];
    placedStructures: WorldRoomContext['placedStructures'];
    placedTotems: WorldRoomContext['placedTotems'];
    callbacks: AnimalStepCallbacks;
  };
  boatStepArg: {
    dt: number;
    world: WorldRoomContext['world'];
    boats: WorldRoomContext['placedBoats'];
    playersById: WorldRoomContext['playersById'];
  };
  urchinNearbyScratch: WorldAnimalEntity[];
}

const tickHelpersByCtx = new WeakMap<WorldRoomContext, CachedTickHelpers>();

function getOrCreateTickHelpers(ctx: WorldRoomContext): CachedTickHelpers {
  let cached = tickHelpersByCtx.get(ctx);
  if (cached) return cached;

  const envDamageCallbacks = {
    onSpawnDrop: (itemId: any, count: number, ox: number, oy: number, dur?: number) => ctx.spawnGroundDrop(itemId, count, ox, oy, undefined, undefined, false, dur),
    onBroadcastProximityEvent: (x: number, y: number, payload: Record<string, unknown>) => ctx.broadcastProximityEvent(x, y, payload),
    onBroadcastGlobalEvent: (payload: Record<string, unknown>) => ctx.emitRosterEvent(payload),
    onSendPlayerEvent: (pid: string, payload: Record<string, unknown>) => ctx.emitPlayerEvent(pid, payload),
    onSyncInventory: (v: ActiveWorldPlayer) => ctx.syncPlayerInventory(v),
    onPlayerDied: (victim: ActiveWorldPlayer) => {
      ctx.clearPlayerInventoryPersistence(victim.id);
      ctx.clearSessionResume(victim.id);
    }
  };

  const helper: CachedTickHelpers = {
    now: 0,
    shelterFn: (px: number, py: number) => checkPlayerShelterCore(ctx, px, py),
    envDamageCallbacks,
    animalStepCtx: {
      dayPhase: 'DAYTIME',
      playersById: ctx.playersById,
      groundDrops: ctx.groundDrops,
      farmlandTiles: ctx.farmingService.tiles,
      placedStructures: ctx.placedStructures, placedTotems: ctx.placedTotems,
      callbacks: {
        onPredatorAttackPlayer: (predator, victim, damage, causeText) => {
          if (victim.isDead || victim.skyWalk || victim.isAirborneInViper) return;
          if (victim.limitlessActive && victim.infinityActive && !victim.isDead) {
            ctx.broadcastProximityEvent(victim.x, victim.y, {
              type: 'LIMITLESS_FX',
              kind: 'infinity_deflect',
              x: Math.round(victim.x),
              y: Math.round(victim.y),
              angle: Number(Math.atan2(predator.y - victim.y, predator.x - victim.x).toFixed(3))
            });
            return;
          }
          ctx.combatService.applyWildlifeAttackDamage(predator, victim, damage, causeText, envDamageCallbacks);
        },
        onCrowStealDrop: (_crow, drop) => {
          if (!canSeagullStealItem(drop.itemId)) return false;
          if (ctx.groundDrops.delete(drop.id)) {
            ctx.emitRosterEvent({ type: 'DROP_COLLECTED', dropId: drop.id, collectorShortId: 0 });
            return true;
          }
          return false;
        },
        onCrowStealCrop: (_crow, tile, stolenItemId) => {
          if (!tile.cropType || tile.stage === null) return false;
          tile.cropType = null;
          tile.stage = null;
          tile.stageProgressMs = 0;
          ctx.syncStandingBaseAutosave(tile.tribeId || tile.ownerId, helper.now);
          ctx.markWorldStateDirty();
          ctx.emitRosterEvent({ type: 'FARMLAND_UPDATED', tile });
          const stolenDef = getItemDef(stolenItemId);
          ctx.broadcastProximityEvent(tile.gx, tile.gy, {
            type: 'ACTION_NOTICE',
            message: `A Crow snatched ${stolenDef ? stolenDef.name : stolenItemId} from your farm!`,
            x: tile.gx,
            y: tile.gy
          });
          return true;
        },
        onCrowDropStolenItem: (_bird, itemId, count, x, y) => {
          ctx.spawnGroundDrop(itemId, count, x, y, x, y, false);
        },
        onSeagullStealFromPlayer: (_gull, victim) => {
          if (victim.skyWalk || (victim.limitlessActive && victim.infinityActive && !victim.isDead)) return null;
          const eligibleSlots: number[] = [];
          for (let s = 0; s < victim.unlockedSlots; s++) {
            const sl = victim.inventory[s];
            if (sl && sl.count > 0 && canSeagullStealItem(sl.itemId)) eligibleSlots.push(s);
          }
          if (eligibleSlots.length === 0) return null;
          const chosenIdx = eligibleSlots[Math.floor(Math.random() * eligibleSlots.length)];
          const sl = victim.inventory[chosenIdx];
          if (!sl) return null;
          const stolenItemId = sl.itemId;
          sl.count -= 1;
          if (sl.count <= 0) victim.inventory[chosenIdx] = null;
          ctx.syncPlayerInventory(victim);
          const def = getItemDef(stolenItemId);
          ctx.emitPlayerEvent(victim.id, {
            type: 'ACTION_NOTICE',
            message: `A Seagull snatched 1x ${def ? def.name : stolenItemId}! Chase it for 5 seconds!`,
            x: Math.round(victim.x),
            y: Math.round(victim.y)
          });
          return { itemId: stolenItemId, count: 1 };
        },
        ...buildWildlifeStatusCallbacks(ctx, () => helper.now)
      }
    },
    boatStepArg: { dt: 0, world: ctx.world, boats: ctx.placedBoats, playersById: ctx.playersById },
    urchinNearbyScratch: []
  };
  tickHelpersByCtx.set(ctx, helper);
  return helper;
}

export function joinPlayerCore(
  ctx: WorldRoomContext,
  hooks: LifecycleHooks,
  profile: PlayerProfileData,
  preferredColorIndex?: number,
  restoredInventory?: {
    hasBackpack: boolean;
    unlockedSlots: number;
    inventory: Array<InventorySlotItem | null>;
    hasQuiver?: boolean;
    quiverSlots?: [InventorySlotItem | null, InventorySlotItem | null];
    equippedMaskId?: string | null;
  } | null,
  restoredPlayerState?: SavedPlayerWorldState | null
): { ok: boolean; player?: ActiveWorldPlayer; error?: string } {
  const existing = ctx.playersById.get(profile.id);
  if (existing) {
    endSkyWalk(ctx, existing);
    existing.hasSkyWalk = Boolean(profile.isAdmin && profile.hasSkyWalk);
    existing.isAdmin = Boolean(profile.isAdmin);
    existing.canUseAdminCmds = Boolean(profile.canUseAdminCmds);
    existing.hasFrostPolearm = Boolean(profile.hasFrostPolearm);
    existing.hasLimitless = Boolean(profile.isAdmin && profile.hasLimitless);
    existing.hasAdminKitsuneMask = Boolean(profile.isAdmin && profile.hasAdminKitsuneMask);
    existing.hasAdminBarrettM82 = Boolean(profile.isAdmin && profile.hasAdminBarrettM82);
    existing.hasDeerFriendGrant = Boolean(profile.isAdmin && profile.hasDeerFriendGrant);
    existing.hasAdminTank = Boolean(profile.isAdmin && profile.hasAdminTank); existing.hasAdminViper = Boolean(profile.isAdmin && profile.hasAdminViper); existing.hasAdminMagmaSpire = Boolean(profile.isAdmin && profile.hasAdminMagmaSpire); existing.hasAdminElectricSpire = Boolean(profile.isAdmin && profile.hasAdminElectricSpire);
    existing.equippedMaskId = sanitizeRestoredMaskForPlayer(existing.equippedMaskId, existing.isAdmin, Boolean(existing.hasAdminKitsuneMask));
    stripUnauthorizedBarrettFromInventory(existing);
    hooks.setEmptySince(null);
    hooks.clearSoloOwnerDisconnected(profile.id);
    return { ok: true, player: existing };
  }
  if (ctx.playersById.size >= CONFIG.MAX_PLAYERS) {
    return {
      ok: false,
      error: `${CONFIG.REGION_NAME} region is full (${CONFIG.MAX_PLAYERS}/${CONFIG.MAX_PLAYERS}). Please select another region.`
    };
  }

  const now = Date.now();
  const emptySince = hooks.getEmptySince();
  let hasActiveDormantTotem = false;
  for (const t of ctx.placedTotems.values()) {
    if (t.dormantExpiresAt && now < t.dormantExpiresAt) {
      hasActiveDormantTotem = true;
      break;
    }
  }
  if (
    ctx.playersById.size === 0 &&
    emptySince !== null &&
    now - emptySince >= CONFIG.EMPTY_RESET_GRACE_MS &&
    !hasActiveDormantTotem &&
    !ctx.tribeManager.hasGraceProtectedOfflineTribes(now, CONFIG.DORMANT_TOTEM_DURATION_MS) &&
    !hooks.hasGraceProtectedSoloBuilds(now)
  ) {
    hooks.resetWorldToDayOne();
  }
  hooks.setEmptySince(null);
  hooks.clearSoloOwnerDisconnected(profile.id);

  const resumed = hooks.sessionResumeCache.consume(profile.id, now);
  const persisted =
    !resumed && restoredPlayerState && restoredPlayerState.worldSeed === ctx.world.seed
      ? restoredPlayerState
      : null;
  if (persisted && ctx.world.size >= 50000) {
    const inferredSize =
      persisted.worldSize ?? (persisted.archipelagoMigrated ? 85600 : 25600);
    if (inferredSize !== ctx.world.size) {
      const migrated = migrateLegacyArchipelagoPoint(
        inferredSize,
        ctx.world.size,
        persisted.x,
        persisted.y
      );
      persisted.x = migrated.x;
      persisted.y = migrated.y;
      persisted.worldSize = ctx.world.size;
      persisted.archipelagoMigrated = true;
    }
  }
  const stateSource = resumed || persisted;

  const shortId = hooks.allocateShortId();
  const colorIndex = resolveAuthorizedMarbleColorIndex(Boolean(profile.isAdmin), preferredColorIndex, shortId);
  const color = MARBLE_PALETTE_ORDER[colorIndex];

  const spawn = stateSource
    ? ctx.world.resolvePlayerPosition(stateSource.x, stateSource.y, CONFIG.PLAYER_RADIUS)
    : ctx.world.getRandomSafeSpawnPosition(Array.from(ctx.playersById.values()), null);

  const title =
    profile.earnedTitle?.toUpperCase() === 'AEON'
      ? 'AEON'
      : profile.isAdmin
        ? 'dev'
        : null;

  const restoredHomeHutId: number | null = null;

  const player: ActiveWorldPlayer = {
    id: profile.id,
    shortId,
    username: profile.username,
    elo: profile.elo,
    title,
    isAdmin: profile.isAdmin,
    hasFrostPolearm: Boolean(profile.hasFrostPolearm),
    canUseAdminCmds: Boolean(profile.canUseAdminCmds),
    hasSkyWalk: Boolean(profile.isAdmin && profile.hasSkyWalk),
    hasLimitless: Boolean(profile.hasLimitless),
    hasAdminKitsuneMask: Boolean(profile.isAdmin && profile.hasAdminKitsuneMask),
    hasAdminBarrettM82: Boolean(profile.isAdmin && profile.hasAdminBarrettM82),
    hasDeerFriendGrant: Boolean(profile.isAdmin && profile.hasDeerFriendGrant),
    hasAdminTank: Boolean(profile.isAdmin && profile.hasAdminTank), hasAdminViper: Boolean(profile.isAdmin && profile.hasAdminViper), hasAdminMagmaSpire: Boolean(profile.isAdmin && profile.hasAdminMagmaSpire), hasAdminElectricSpire: Boolean(profile.isAdmin && profile.hasAdminElectricSpire),
    equippedMaskId: sanitizeRestoredMaskForPlayer(restoredInventory?.equippedMaskId, Boolean(profile.isAdmin), Boolean(profile.isAdmin && profile.hasAdminKitsuneMask)),
    limitlessActive: false,
    infinityActive: false,
    polearmStanceActive: false,
    polearmComboStage: 0,
    polearmLastAttackEndAt: 0,
    colorIndex,
    color,
    x: spawn.x,
    y: spawn.y,
    vx: 0,
    vy: 0,
    kbVx: 0,
    kbVy: 0,
    moveX: 0,
    moveY: 0,
    isSprinting: false,
    isExhausted: false,
    lastSprintAt: 0,
    angle: 0,
    activeSlot: stateSource ? Math.max(0, Math.min(7, stateSource.activeSlot)) : 0,
    unlockedSlots: restoredInventory
      ? restoredInventory.unlockedSlots
      : CONFIG.INVENTORY_UNLOCKED_SLOTS,
    hasBackpack: restoredInventory ? restoredInventory.hasBackpack : false,
    hasQuiver: Boolean(restoredInventory?.hasQuiver),
    quiverSlots: restoredInventory?.quiverSlots ? [restoredInventory.quiverSlots[0] ? { ...restoredInventory.quiverSlots[0] } : null, restoredInventory.quiverSlots[1] ? { ...restoredInventory.quiverSlots[1] } : null] : [null, null],
    inventory: restoredInventory
      ? Array.from({ length: CONFIG.INVENTORY_TOTAL_SLOTS }, (_, idx) => {
          const slot = restoredInventory.inventory[idx];
          return slot ? normalizeSlotItem(slot) : null;
        })
      : Array(CONFIG.INVENTORY_TOTAL_SLOTS).fill(null),
    hp: stateSource
      ? Math.max(1, Math.min(CONFIG.PLAYER_MAX_HP, stateSource.hp))
      : CONFIG.PLAYER_MAX_HP,
    maxHp: CONFIG.PLAYER_MAX_HP,
    stamina: stateSource
      ? Math.max(0, Math.min(CONFIG.PLAYER_MAX_STAMINA, stateSource.stamina))
      : CONFIG.PLAYER_MAX_STAMINA,
    maxStamina: CONFIG.PLAYER_MAX_STAMINA,
    hunger: stateSource
      ? Math.max(0, Math.min(CONFIG.PLAYER_MAX_HUNGER, stateSource.hunger))
      : CONFIG.PLAYER_MAX_HUNGER,
    maxHunger: CONFIG.PLAYER_MAX_HUNGER,
    lastStarveTickAt: now,
    lastHearthHealAt: now,
    lastDamagedAt: 0,
    spawnProtectedUntil: resumed
      ? resumed.spawnProtectedUntil
      : persisted
        ? now + 4000
        : now + CONFIG.SPAWN_PROTECTION_MS,
    combatUntil: 0,
    homeHutId: restoredHomeHutId,
    score: 0,
    animalKills: 0,
    pvpKills: 0,
    structuresBuilt: 0,
    lastBlueprintDeployAt: 0,
    hasLoadedBaseThisSession: false,
    isDead: false,
    diedAt: 0,
    killedByText: null,
    swingHand: 0,
    swingUntil: 0,
    lastSwingAt: 0,
    tribeId: null,
    tribeTag: null,
    lastChatAt: 0,
    joinedAt: now
  };

  ctx.playersById.set(player.id, player);
  ctx.playersByShortId.set(player.shortId, player);

  const { restored: tribeRestored } = ctx.tribeManager.rejoinTribeOnLogin(
    player,
    stateSource?.tribeId,
    now
  );

  // Builds are strictly forbidden in Inventory & Backpack — migrate any legacy saved builds to Blueprint!
  const vaultKeyOnJoin = player.tribeId || player.id;
  for (let idx = 0; idx < player.inventory.length; idx++) {
    const sl = player.inventory[idx];
    if (!sl) continue;
    const def = getItemDef(sl.itemId);
    if (isBlueprintOnlyPlaceable(def)) {
      if (def.id !== 'tribe_totem' && sl.count > 0) {
        ctx.blueprintService.addStoredBuild(vaultKeyOnJoin, def.id, sl.count);
      }
      player.inventory[idx] = null;
      player.inventoryDirty = true;
    }
  }
  stripUnauthorizedBarrettFromInventory(player);

  // Ensure joining player is never standing inside a parked Pirate Ship hull
  const boatSafeJoin = resolvePlayerOutOfBoats(
    ctx.placedBoats.values(),
    player.x,
    player.y,
    null,
    ctx.world,
    CONFIG.PLAYER_RADIUS
  );
  player.x = boatSafeJoin.x;
  player.y = boatSafeJoin.y;
  if (player.tribeId) {
    if (ctx.tribeManager.isPrimaryChief(player.id, player.tribeId)) {
      ctx.blueprintService.migrateLegacyOwnerToTribe(player.id, player.tribeId);
    }
    for (const claim of ctx.totemService.findClaimsForTribe(player.tribeId, ctx.placedTotems.values())) {
      if (claim.dormantExpiresAt) {
        claim.dormantExpiresAt = null;
        claim.dormantOwnerId = null;
        ctx.emitRosterEvent({
          type: 'TOTEM_UPDATED',
          totem: ctx.totemService.serializeTotem(claim)
        });
      }
    }
  }

  ctx.emitRosterEvent({
    type: 'PLAYER_JOINED',
    player: {
      id: player.id,
      shortId: player.shortId,
      username: player.username,
      elo: player.elo,
      title: player.title,
      isAdmin: player.isAdmin,
      polearmActive: Boolean(player.polearmStanceActive),
      colorIndex: player.colorIndex,
      color: player.color,
      tribeId: player.tribeId,
      tribeTag: player.tribeTag,
      ...(player.equippedMaskId ? { equippedMaskId: player.equippedMaskId } : {})
    },
    onlinePlayers: ctx.playersById.size
  });
  if (tribeRestored) {
    ctx.broadcastTribeSync();
  }
  restoreRespawnTentOnJoinCore(ctx, player, stateSource?.homeHutId);
  return { ok: true, player };
}

export function removePlayerCore(
  ctx: WorldRoomContext,
  hooks: LifecycleHooks,
  playerId: string,
  options?: { explicitLeave?: boolean }
): void {
  const existing = ctx.playersById.get(playerId);
  if (!existing) return;
  endSkyWalk(ctx, existing);
  const now = Date.now();
  const explicitLeave = Boolean(options?.explicitLeave);
  existing.inventoryDirty = false;
  existing.urgentInventorySaveAt = 0;

  const wasInCombat = !existing.isDead && now < existing.combatUntil;
  const prevTribeId = existing.tribeId;
  const hadBuildPermission = prevTribeId ? ctx.tribeManager.hasBuildPermission(existing) : false;

  ctx.pirateBoatService.releasePlayerFromBoats(existing, ctx.placedBoats, (b) =>
    ctx.emitRosterEvent({ type: 'BOAT_UPDATED', boat: ctx.pirateBoatService.serializeBoat(b) })
  );
  ctx.adminTankService.dismountPlayerFromTank(ctx, existing, true); ctx.adminViperService.dismountPlayerFromViper(ctx, existing, true, true);
  clearSeatedBenchForPlayer(ctx, existing, false);
  clearLimitlessStateForPlayer(ctx, existing, false);
  ctx.playersById.delete(playerId);
  ctx.playersByShortId.delete(existing.shortId);
  const clearedPending = ctx.tribeManager.clearPendingRequestsForPlayer(existing.id);

  const applyTribeAndSoloLeavePolicy = () => {
    if (prevTribeId) {
      const { allOfflineNow } = ctx.tribeManager.handleMemberDisconnected(
        existing.id,
        prevTribeId,
        ctx.playersById,
        now
      );
      if (allOfflineNow) {
        for (const claim of ctx.totemService.findClaimsForTribe(prevTribeId, ctx.placedTotems.values())) {
          claim.dormantExpiresAt = now + CONFIG.DORMANT_TOTEM_DURATION_MS;
          if (claim.kind !== 'banner') {
            syncStandingBaseAutosaveCore(ctx, prevTribeId, now);
          }
          ctx.emitRosterEvent({
            type: 'TOTEM_UPDATED',
            totem: ctx.totemService.serializeTotem(claim)
          });
        }
      }
      ctx.broadcastTribeSync();
      hooks.clearSoloOwnerDisconnected(existing.id);
      return;
    }

    if (explicitLeave) {
      ctx.purgeSoloOwnerBuilds(existing.id);
      hooks.clearSoloOwnerDisconnected(existing.id);
    } else if (hasUnpackedSoloBuildsCore(ctx, existing.id)) {
      hooks.markSoloOwnerDisconnected(existing.id, now);
    }
  };

  if (wasInCombat) {
    const leaveLayer = existing.worldLayer || 'surface';
    const leaveInst = leaveLayer === 'mineshaft' ? (existing.worldLayerInstanceId || 0) : 0;
    ctx.combatService.spillAllInventoryLoot(existing, {
      onSpawnDrop: (itemId, count, ox, oy, dur) => ctx.spawnGroundDrop(itemId, count, ox, oy, undefined, undefined, false, dur, leaveLayer, leaveInst)
    });
    ctx.clearPlayerInventoryPersistence(existing.id);
    hooks.sessionResumeCache.delete(existing.id);
    applyTribeAndSoloLeavePolicy();
  } else if (existing.isDead) {
    ctx.clearPlayerInventoryPersistence(existing.id);
    hooks.sessionResumeCache.delete(existing.id);
    applyTribeAndSoloLeavePolicy();
  } else {
    applyTribeAndSoloLeavePolicy();
    if (existing.homeHutId && !ctx.placedStructures.has(existing.homeHutId)) {
      existing.homeHutId = null;
    }
    const compact = encodeCompactInventory(existing.inventory, existing.unlockedSlots, existing.hasBackpack, Boolean(existing.hasQuiver), existing.quiverSlots, existing.equippedMaskId);
    const savedTribeId = prevTribeId;
    const savedBuildPerm = hadBuildPermission;
    const savedLeader = Boolean(
      prevTribeId && ctx.tribeManager.isPrimaryChief(existing.id, prevTribeId)
    );
    const playerState: SavedPlayerWorldState = {
      ...buildSavedPlayerWorldState(ctx, existing, now),
      tribeId: savedTribeId,
      hadBuildPermission: savedBuildPerm
    };
    hooks.persistPlayerInventory(existing.id, compact, playerState);
    hooks.sessionResumeCache.save(existing, savedTribeId, savedLeader, savedBuildPerm, now);
  }

  if (clearedPending && !prevTribeId) {
    ctx.broadcastTribeSync();
  }
  ctx.markWorldStateDirty();

  if (ctx.playersById.size === 0) hooks.setEmptySince(now);

  ctx.emitRosterEvent({
    type: 'PLAYER_LEFT',
    shortId: existing.shortId,
    playerId: existing.id,
    onlinePlayers: ctx.playersById.size
  });
}

export function stepPlayersAndWorldCore(
  ctx: WorldRoomContext,
  dt: number,
  now: number,
  serverTick: number,
  hasPlayerEventCb: boolean,
  dayPhase?: DayPhaseName
): void {
  if (serverTick % 20 === 0) {
    stepResourceRegrowthAndDrops(ctx, now);
    stepDormantTotemsAndCollapseZonesCore(ctx, now);
    ctx.undergroundService.stepRockRespawns(ctx, now);
    stepLoadedRoofAgingCore(ctx, 1000, now);
  }

  ctx.spatialGrid.clear();
  activePlayersScratch.length = 0;
  const helpers = getOrCreateTickHelpers(ctx);
  helpers.now = now;
  const shelterFn = helpers.shelterFn;
  const envCb = helpers.envDamageCallbacks;

  for (const p of ctx.playersById.values()) {
    const isSurface = !p.worldLayer || p.worldLayer === 'surface';
    if (p.skyWalk && stepSkyWalk(ctx, p, now)) {
      stepActivePlayerMovementCore(ctx, p, dt, now, shelterFn);
      ctx.spatialGrid.insert(p);
      continue;
    }
    if (isSurface && !p.isAirborneInViper) activePlayersScratch.push(p);

    if (p.isDead) {
      const surv = ctx.survivalService.stepPlayerSurvival(p, dt, now, shelterFn);
      if (surv.vitalsChanged && serverTick % 8 === 0) ctx.syncPlayerVitals(p);
      if (p.seatedBenchId) clearSeatedBenchForPlayer(ctx, p, false);
      if (p.aboardBoatId) ctx.pirateBoatService.releasePlayerFromBoats(p, ctx.placedBoats, (b) => ctx.emitRosterEvent({ type: 'BOAT_UPDATED', boat: ctx.pirateBoatService.serializeBoat(b) }));
      if (p.aboardTankId) ctx.adminTankService.dismountPlayerFromTank(ctx, p, true); if (p.aboardViperId) ctx.adminViperService.dismountPlayerFromViper(ctx, p, true, true);
      p.vx = 0; p.vy = 0; p.kbVx = 0; p.kbVy = 0;
      clearPlayerInputQueue(p);
      if (p.pendingInputSeq !== undefined) p.lastProcessedInputSeq = p.pendingInputSeq;
      ctx.spatialGrid.insert(p);
      continue;
    }
    if (p.aboardBoatId || p.aboardTankId || p.aboardViperId) {
      const surv = ctx.survivalService.stepPlayerSurvival(p, dt, now, shelterFn);
      if (surv.damageEvent) ctx.combatService.applyEnvironmentalDamage(surv.damageEvent.player, surv.damageEvent.damage, surv.damageEvent.cause, envCb);
      else if (surv.exhaustedChanged || (surv.vitalsChanged && serverTick % 8 === 0)) ctx.syncPlayerVitals(p);
      stepPlayerVenomAndGrabCore(ctx, p, now);
      clearPlayerInputQueue(p);
      if (p.pendingInputSeq !== undefined) p.lastProcessedInputSeq = p.pendingInputSeq;
      continue;
    }
    if (stepSeatedBenchPlayer(ctx, p)) {
      const surv = ctx.survivalService.stepPlayerSurvival(p, dt, now, shelterFn);
      if (surv.damageEvent) {
        ctx.combatService.applyEnvironmentalDamage(surv.damageEvent.player, surv.damageEvent.damage, surv.damageEvent.cause, envCb);
      } else if (surv.exhaustedChanged || (surv.vitalsChanged && serverTick % 8 === 0)) { ctx.syncPlayerVitals(p); }
      stepPlayerVenomAndGrabCore(ctx, p, now);
      clearPlayerInputQueue(p);
      if (p.pendingInputSeq !== undefined) p.lastProcessedInputSeq = p.pendingInputSeq;
      ctx.spatialGrid.insert(p);
      continue;
    }

    const stepRes = stepActivePlayerMovementCore(ctx, p, dt, now, isSurface ? shelterFn : () => ({ nearCampfire: false, insideHut: false }));
    if (stepRes.damageEvent) {
      ctx.combatService.applyEnvironmentalDamage(stepRes.damageEvent.player, stepRes.damageEvent.damage, stepRes.damageEvent.cause, envCb);
    } else if (stepRes.exhaustedChanged || (stepRes.vitalsChanged && serverTick % 8 === 0)) { ctx.syncPlayerVitals(p); }

    // Spiny Sea Urchin beach contact hazard (surface only, blocked cleanly by Infinity!)
    if (isSurface && !isPlayerProtectedByInfinity(p) && now >= p.spawnProtectedUntil && now - (p.lastUrchinPrickAt || 0) >= CONFIG.URCHIN_PRICK_COOLDOWN_MS) {
      const localAnimals = ctx.animalService.queryNearbyInto(p.x, p.y, CONFIG.PLAYER_RADIUS + 20, helpers.urchinNearbyScratch);
      for (let ui = 0; ui < localAnimals.length; ui++) {
        const ur = localAnimals[ui];
        if (ur.kind !== 'urchin' || ur.isDead) continue;
        const dxU = p.x - ur.x;
        const dyU = p.y - ur.y;
        const distU = Math.hypot(dxU, dyU);
        if (distU <= CONFIG.PLAYER_RADIUS + ur.radius + 4) {
          p.lastUrchinPrickAt = now;
          const invD = distU > 0.01 ? 1 / distU : 0;
          p.kbVx = (distU > 0.01 ? dxU * invD : 1) * 165;
          p.kbVy = (distU > 0.01 ? dyU * invD : 0) * 165;
          ctx.combatService.applyEnvironmentalDamage(p, CONFIG.URCHIN_PRICK_DAMAGE, 'Pricked by a Spiny Sea Urchin', envCb);
          break;
        }
      }
    }

    stepPlayerVenomAndGrabCore(ctx, p, now);
    ctx.spatialGrid.insert(p);
  }

  if (ctx.placedBoats.size > 0) {
    helpers.boatStepArg.dt = dt;
    const activeBoats = ctx.pirateBoatService.stepBoatsAndDeckPassengers(helpers.boatStepArg);
    for (const p of ctx.playersById.values()) {
      if (p.aboardBoatId && !p.isDead) ctx.spatialGrid.insert(p);
    }
    if (activeBoats.length > 0) {
      ctx.emitRosterEvent({
        type: 'BOATS_SYNC',
        boats: activeBoats.map((b) => ctx.pirateBoatService.serializeBoat(b, ctx.playersById))
      });
    }
  }

  ctx.farmingService.step(ctx, now);
  helpers.animalStepCtx.dayPhase = dayPhase ?? ctx.getDayCycleSnapshot().phase;
  ctx.animalService.step(dt, now, activePlayersScratch, helpers.animalStepCtx);

  ctx.projectileService.step(ctx, dt, now);
  ctx.npcTribeService.step(ctx, dt, now, helpers.animalStepCtx.dayPhase);
  ctx.adminTankService.step(ctx, dt, now); ctx.adminViperService.step(ctx, dt, now); ctx.adminObsidianSpireService.step(ctx, dt, now);
  stepAdminLimitlessWorldCore(ctx, dt, now);

  if (serverTick % 20 === 0 && hasPlayerEventCb) {
    broadcastWatchtowerRadars(ctx);
    broadcastTribePositionsSync(ctx);
  }
}
