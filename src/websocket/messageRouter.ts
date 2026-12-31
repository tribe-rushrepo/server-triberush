import { castPolearm } from '../world/handlers/admin/AdminPolearmHandler.js';
import type { WebSocket } from 'ws';
import { toggleSkyWalk, skyWalkRoster, SKY_WALK_GRANT } from '../world/handlers/admin/AdminSkyWalkHandler.js';
import { CONFIG } from '../config/index.js';
import { getClientCatalogPayload } from '../data/items/index.js';
import { tribeRushAuthService } from '../services/AuthService.js';
import { decodeCompactInventory, playerSaveService } from '../services/PlayerSaveService.js';
import { worldPersistenceService } from '../services/WorldPersistenceService.js';
import type { WorldRoom } from '../world/WorldRoom.js';
import { isSlashCommandText, type ForceDisconnectPlayerFn } from '../world/handlers/admin/AdminCommandHandler.js';
import {
  LIMITLESS_GRANT_KEY,
  handleLimitlessBlueSteerCore,
  handleLimitlessCastAsync,
  handleLimitlessRedFlashAsync,
  handleToggleLimitlessAsync
} from '../world/handlers/admin/AdminLimitlessHandler.js';
import {
  KITSUNE_MASK_GRANT_KEY,
  getUnlockedAdminCosmetics,
  isAdminOnlyCosmeticItem
} from '../world/handlers/player/CosmeticSlotHandler.js';
import {
  BARRETT_M82_GRANT_KEY,
  handleBarrettFireAsync,
  handleBarrettReloadAsync
} from '../world/handlers/admin/AdminBarrettHandler.js';
import { handlePlaceAdminTankAsync, handleTankFireAsync, handleTankInputCore, handleTankInteractAsync } from '../world/handlers/admin/AdminTankHandler.js';
import { TANK_GRANT_KEY, TANK_ITEM_ID } from '../models/tankTypes.js';
import { handlePlaceAdminViperAsync, handleViperFireAsync, handleViperInputCore, handleViperInteractAsync } from '../world/handlers/admin/AdminViperHandler.js';
import { VIPER_GRANT_KEY, VIPER_ITEM_ID } from '../models/viperTypes.js';
import { handlePlaceAdminSpireAsync } from '../world/handlers/admin/AdminObsidianSpireHandler.js';
import { ELECTRIC_SPIRE_GRANT_KEY, ELECTRIC_SPIRE_ITEM_ID, MAGMA_SPIRE_GRANT_KEY, MAGMA_SPIRE_ITEM_ID } from '../models/obsidianSpireTypes.js';
import { handleGrabStruggleCore } from '../world/handlers/combat/WildlifeStatusHandler.js';
import { handleFurnaceActionCore } from '../world/handlers/building/FurnaceSmeltHandler.js';
import { handleWallHammerActionCore } from '../world/handlers/building/WallHammerHandler.js';
import { movePoleBannerBuildingCore, movePoleBannerPostCore, togglePoleBannerVisibilityCore } from '../world/handlers/building/PoleBannerMoveHandler.js';
import { packetRateGuard } from './packetRateGuard.js';
import {
  isAllowedBeforeWorldJoin,
  verifyLivePolearmToggleAsync,
  verifySavedSpireOwnersForLoadAsync
} from './routerSecurityHelper.js';
import type { ClientMessage } from './schemas.js';

export interface MessageRouterContext {
  worldRoom: WorldRoom;
  playerId: string;
  username: string;
  socket: WebSocket;
  hasJoinedWorld: () => boolean;
  markJoinedWorld: () => void;
  isJoiningInFlight?: () => boolean;
  setJoiningInFlight?: (joining: boolean) => void;
  isConnectionActive: () => boolean;
  getOnlinePlayerCount: () => number;
  sendJsonToPlayer: (playerId: string, payload: Record<string, unknown>) => void;
  forceDisconnectPlayer?: ForceDisconnectPlayerFn;
  setUseJsonSnapshots?: (enabled: boolean) => void;
}

function sendNoticeIfError(
  ctx: MessageRouterContext,
  res: { ok: boolean; error?: string }
): void {
  if (!res.ok && res.error) {
    ctx.sendJsonToPlayer(ctx.playerId, {
      type: 'ACTION_NOTICE',
      message: res.error
    });
  }
}

export async function dispatchClientMessage(
  ctx: MessageRouterContext,
  msg: ClientMessage
): Promise<void> {
  const { worldRoom, playerId, username } = ctx;

  if (!packetRateGuard.allowAction(playerId, msg.type)) {
    return;
  }
  if (!ctx.hasJoinedWorld() && !isAllowedBeforeWorldJoin(msg.type)) {
    return;
  }

  if (ctx.hasJoinedWorld() && worldRoom.getPlayer(playerId)?.skyWalk &&
      ['INTERACT_BOAT', 'SIT_BENCH', 'UNDERGROUND_PORTAL', 'TANK_INTERACT', 'VIPER_INTERACT',
       'TANK_INPUT', 'VIPER_INPUT', 'LIMITLESS_TOGGLE', 'GRAB_STRUGGLE'].includes(msg.type)) return;
  switch (msg.type) {
    case 'SKY_WALK_TOGGLE': {
      sendNoticeIfError(ctx, await toggleSkyWalk(worldRoom.getRoomContext(), playerId, msg.active, ctx.isConnectionActive));
      return;
    }
    case 'PING': {
      const p = worldRoom.getPlayer(playerId);
      ctx.sendJsonToPlayer(playerId, {
        type: 'PONG',
        serverNow: Date.now(),
        onlinePlayers: ctx.getOnlinePlayerCount(),
        ...(p && !p.isDead
          ? {
              selfX: Math.round(p.x * 10) / 10,
              selfY: Math.round(p.y * 10) / 10,
              selfShortId: p.shortId,
              ackSeq: (p.lastProcessedInputSeq ?? 0) & 0xffff
            }
          : {})
      });
      return;
    }
    case 'USE_JSON_SNAPSHOTS': {
      ctx.setUseJsonSnapshots?.(msg.enabled !== false);
      return;
    }
    case 'JOIN_WORLD': {
      if ((ctx.hasJoinedWorld() && worldRoom.getPlayer(playerId)) || ctx.isJoiningInFlight?.()) {
        return;
      }
      ctx.setJoiningInFlight?.(true);
      try {
        const profile = await tribeRushAuthService.getPlayerByIdAsync(playerId, username, true);
        if (!profile || profile.isBanned) {
          ctx.sendJsonToPlayer(playerId, {
            type: 'ERROR',
            message: profile?.isBanned
              ? `Your account is banned. Reason: ${profile.banReason || 'Banned by Admin'}`
              : 'Account not found or suspended.'
          });
          return;
        }
        if (profile.isAdmin) {
          const [skyGrant, limitlessGrant, kitsuneGrant, barrettGrant, deerFriendGrant, tankGrant, viperGrant, magmaSpireGrant, electricSpireGrant] = await Promise.all([
            tribeRushAuthService.verifyAdminGrantAsync(playerId, SKY_WALK_GRANT, { forceFresh: true }),
            tribeRushAuthService.verifyAdminGrantAsync(playerId, LIMITLESS_GRANT_KEY, { forceFresh: true }),
            tribeRushAuthService.verifyAdminGrantAsync(playerId, KITSUNE_MASK_GRANT_KEY, { forceFresh: true }),
            tribeRushAuthService.verifyAdminGrantAsync(playerId, BARRETT_M82_GRANT_KEY, { forceFresh: true }),
            tribeRushAuthService.verifyAdminGrantAsync(playerId, 'deer_friend_hart', { forceFresh: true }),
            tribeRushAuthService.verifyAdminGrantAsync(playerId, TANK_GRANT_KEY, { forceFresh: true }),
            tribeRushAuthService.verifyAdminGrantAsync(playerId, VIPER_GRANT_KEY, { forceFresh: true }),
            tribeRushAuthService.verifyAdminGrantAsync(playerId, MAGMA_SPIRE_GRANT_KEY, { forceFresh: true }),
            tribeRushAuthService.verifyAdminGrantAsync(playerId, ELECTRIC_SPIRE_GRANT_KEY, { forceFresh: true })
          ]);
          profile.hasSkyWalk = skyGrant.allowed;
          profile.hasLimitless = limitlessGrant.allowed; profile.hasAdminKitsuneMask = kitsuneGrant.allowed;
          profile.hasAdminBarrettM82 = barrettGrant.allowed; profile.hasDeerFriendGrant = deerFriendGrant.allowed;
          profile.hasAdminTank = tankGrant.allowed; profile.hasAdminViper = viperGrant.allowed;
          profile.hasAdminMagmaSpire = magmaSpireGrant.allowed; profile.hasAdminElectricSpire = electricSpireGrant.allowed;
        } else {
          profile.hasSkyWalk = false;
          profile.hasLimitless = false; profile.hasAdminKitsuneMask = false;
          profile.hasAdminBarrettM82 = false; profile.hasDeerFriendGrant = false;
          profile.hasAdminTank = false; profile.hasAdminViper = false;
          profile.hasAdminMagmaSpire = false; profile.hasAdminElectricSpire = false;
        }
        const alreadyInWorld = Boolean(worldRoom.getPlayer(playerId));
        if (
          !alreadyInWorld &&
          worldPersistenceService.isSupabaseConfigured() &&
          !worldPersistenceService.isHydrated() &&
          worldRoom.getPlayerCount() === 0
        ) {
          await worldPersistenceService.hydrateWorldRoom(worldRoom, CONFIG.REGION_ID, 2, 500);
        }

        const saveLoad = !alreadyInWorld
          ? await playerSaveService.loadPlayerSaveStrict(playerId)
          : { ok: true, save: null, attempts: 0 };

        if (!ctx.isConnectionActive()) return;

        if (!saveLoad.ok) {
          ctx.sendJsonToPlayer(playerId, {
            type: 'ERROR',
            message:
              saveLoad.code === '42501'
                ? 'Database permission error loading your saved items (check SUPABASE_SERVICE_ROLE_KEY on server). Your save was NOT overwritten.'
                : 'Could not reach the save database right now (waking up after pause). Please retry in a few seconds — your saved items were NOT overwritten.'
          });
          return;
        }
        const saved = saveLoad.save;
        if (saved) {
          worldRoom.blueprintService.hydrateOwnerState(playerId, saved.blueprint, saved.lastBlueprintDeployAt, saved.storedBuilds);
        }
        const restoredInventory = saved?.inventory ? decodeCompactInventory(saved.inventory) : null;
        const res = worldRoom.joinPlayer(profile, msg.colorIndex, restoredInventory, saved?.playerState ?? null);
        if (!res.ok || !res.player) {
          ctx.sendJsonToPlayer(playerId, { type: 'ERROR', message: res.error || 'Could not enter world.' });
          return;
        }

        // Keep `inventory_save` intact on join; anti-dupe is enforced via urgent checkpoints & clear-on-death/combat-log.
        ctx.markJoinedWorld();
        const dynamicState = worldRoom.getDynamicWorldStateSnapshot();
        const nowMsJoin = Date.now();
        ctx.sendJsonToPlayer(playerId, {
          type: 'WORLD_JOINED',
          region: CONFIG.REGION_NAME,
          regionId: CONFIG.REGION_ID,
          maxPlayers: CONFIG.MAX_PLAYERS,
          onlinePlayers: ctx.getOnlinePlayerCount(),
          worldSeed: worldRoom.world.seed,
          worldSize: CONFIG.WORLD_SIZE,
          tickRateHz: CONFIG.TICK_RATE_HZ,
          selfShortId: res.player.shortId,
          x: res.player.x,
          y: res.player.y,
          colorIndex: res.player.colorIndex,
          color: res.player.color,
          activeSlot: res.player.activeSlot,
          skyWalkers: skyWalkRoster(worldRoom.getRoomContext()),
          self: {
            id: res.player.id,
            shortId: res.player.shortId,
            username: res.player.username,
            elo: res.player.elo,
            title: res.player.title,
            isAdmin: res.player.isAdmin,
            hasFrostPolearm: Boolean(res.player.hasFrostPolearm),
            hasSkyWalk: Boolean(res.player.hasSkyWalk),
            hasLimitless: Boolean(res.player.hasLimitless),
            limitlessActive: Boolean(res.player.limitlessActive),
            infinityActive: Boolean(res.player.infinityActive),
            polearmActive: Boolean(res.player.polearmStanceActive),
            colorIndex: res.player.colorIndex,
            color: res.player.color,
            x: res.player.x,
            y: res.player.y,
            activeSlot: res.player.activeSlot,
            unlockedSlots: res.player.unlockedSlots,
            hasBackpack: res.player.hasBackpack,
            hasQuiver: Boolean(res.player.hasQuiver),
            quiverSlots: res.player.quiverSlots ?? [null, null],
            equippedMaskId: res.player.equippedMaskId ?? null,
            unlockedAdminCosmetics: getUnlockedAdminCosmetics(res.player),
            inventory: res.player.inventory.slice(0, res.player.unlockedSlots),
            hp: Math.round(res.player.hp),
            maxHp: res.player.maxHp,
            stamina: Math.round(res.player.stamina),
            maxStamina: res.player.maxStamina,
            hunger: Math.round(res.player.hunger),
            maxHunger: res.player.maxHunger,
            tribeId: res.player.tribeId,
            tribeTag: res.player.tribeTag,
            spawnProtectionRemainingMs: Math.max(0, res.player.spawnProtectedUntil - nowMsJoin),
            combatRemainingMs: Math.max(0, res.player.combatUntil - nowMsJoin),
            blueprintSlot: worldRoom.getBlueprintSummaryForPlayer(res.player, nowMsJoin)
          },
          roster: worldRoom.getAllPlayersMeta(),
          tribes: worldRoom.getTribeSummaries(),
          catalog: getClientCatalogPayload(),
          worldState: dynamicState
        });
      } finally {
        ctx.setJoiningInFlight?.(false);
      }
      return;
    }
    case 'LEAVE_WORLD': {
      worldRoom.removePlayer(playerId, { explicitLeave: true });
      ctx.sendJsonToPlayer(playerId, { type: 'WORLD_LEFT' });
      if (msg.closeSocket) {
        setImmediate(() => {
          try {
            ctx.socket.close(1000, 'Left world');
          } catch {
            // Ignore socket close error
          }
        });
      }
      return;
    }
    case 'INPUT_STATE': {
      worldRoom.handleInputState(
        playerId,
        msg.moveX,
        msg.moveY,
        msg.angle,
        msg.sprint,
        msg.seq,
        msg.dt
      );
      return;
    }
    case 'POLEARM_CAST': {
      castPolearm(worldRoom.getRoomContext(), playerId, msg.kind, msg.angle);
      return;
    }
    case 'SWING': {
      worldRoom.handleSwing(playerId, msg.angle);
      return;
    }
    case 'BOW_ACTION': {
      sendNoticeIfError(ctx, worldRoom.handleBowAction(playerId, msg.action, msg.angle));
      return;
    }
    case 'SELECT_SLOT': {
      worldRoom.handleSelectSlot(playerId, msg.slot);
      return;
    }
    case 'PICKUP_OR_HARVEST': {
      worldRoom.handlePickupOrHarvest(playerId);
      return;
    }
    case 'DROP_ITEM': {
      sendNoticeIfError(
        ctx,
        worldRoom.handleDropHeldItem(
          playerId,
          Boolean(msg.dropAll),
          msg.source || 'inventory',
          msg.slot,
          msg.chestId,
          msg.count
        )
      );
      return;
    }
    case 'MOVE_SLOT': {
      sendNoticeIfError(
        ctx,
        worldRoom.handleMoveSlot(
          playerId,
          msg.fromSource,
          msg.fromSlot,
          msg.toSource,
          msg.toSlot,
          msg.chestId
        )
      );
      return;
    }
    case 'EQUIP_COSMETIC': {
      if (msg.itemId && isAdminOnlyCosmeticItem(msg.itemId)) {
        const p = worldRoom.getPlayer(playerId);
        if (p?.isAdmin) {
          const check = await tribeRushAuthService.verifyAdminGrantAsync(playerId, KITSUNE_MASK_GRANT_KEY, { forceFresh: true });
          const cur = worldRoom.getPlayer(playerId);
          if (cur) cur.hasAdminKitsuneMask = Boolean(check.allowed);
        }
      }
      sendNoticeIfError(ctx, worldRoom.handleEquipCosmetic(playerId, { slotIndex: msg.slotIndex, itemId: msg.itemId }));
      return;
    }
    case 'UNEQUIP_COSMETIC': {
      sendNoticeIfError(ctx, worldRoom.handleUnequipCosmetic(playerId, msg.slot));
      return;
    }
    case 'CRAFT_ITEM': {
      sendNoticeIfError(ctx, worldRoom.handleCraftItem(playerId, msg.itemId, msg.count));
      return;
    }
    case 'USE_ITEM': {
      sendNoticeIfError(
        ctx,
        worldRoom.handleUseOrPlaceItem(
          playerId,
          msg.targetX,
          msg.targetY,
          msg.orientation,
          msg.rotationQuarter as 0 | 1 | 2 | 3 | undefined
        )
      );
      return;
    }
    case 'UPGRADE_TOTEM': {
      sendNoticeIfError(ctx, worldRoom.handleUpgradeTotem(playerId, msg.totemId));
      return;
    }
    case 'REMOVE_TOTEM': {
      sendNoticeIfError(ctx, worldRoom.handleRemoveTotem(playerId, msg.totemId));
      return;
    }
    case 'SAVE_BLUEPRINT_BUILD': {
      sendNoticeIfError(ctx, worldRoom.handleSaveBlueprintBuild(playerId));
      return;
    }
    case 'LOAD_BLUEPRINT_BUILD': {
      const verifiedSpireOwners = await verifySavedSpireOwnersForLoadAsync(worldRoom, playerId);
      if (!ctx.isConnectionActive()) return;
      sendNoticeIfError(ctx, worldRoom.handleLoadBlueprintBuild(playerId, msg.targetX, msg.targetY, { verifiedSpireOwners }));
      return;
    }
    case 'BLUEPRINT_PLACE_BUILD': {
      if (msg.itemId === TANK_ITEM_ID) {
        sendNoticeIfError(ctx, await handlePlaceAdminTankAsync({ ctx: worldRoom.getRoomContext(), playerId, targetX: msg.targetX, targetY: msg.targetY, placementMode: msg.placementMode, authService: tribeRushAuthService }));
        return;
      }
      if (msg.itemId === VIPER_ITEM_ID) {
        sendNoticeIfError(ctx, await handlePlaceAdminViperAsync({ ctx: worldRoom.getRoomContext(), playerId, targetX: msg.targetX, targetY: msg.targetY, placementMode: msg.placementMode, authService: tribeRushAuthService }));
        return;
      }
      if (msg.itemId === MAGMA_SPIRE_ITEM_ID || msg.itemId === ELECTRIC_SPIRE_ITEM_ID) {
        sendNoticeIfError(ctx, await handlePlaceAdminSpireAsync({ ctx: worldRoom.getRoomContext(), playerId, itemId: msg.itemId, targetX: msg.targetX, targetY: msg.targetY, placementMode: msg.placementMode, authService: tribeRushAuthService }));
        return;
      }
      sendNoticeIfError(ctx, worldRoom.handleBlueprintPlaceBuild(playerId, msg.itemId, msg.targetX, msg.targetY, msg.orientation, msg.rotationQuarter as 0 | 1 | 2 | 3 | undefined, msg.placementMode));
      return;
    }
    case 'INTERACT_BOAT': {
      sendNoticeIfError(ctx, worldRoom.handleInteractBoat(playerId, msg.boatId, msg.action));
      return;
    }
    case 'FEED_STRUCTURE': {
      sendNoticeIfError(ctx, worldRoom.handleFeedStructure(playerId, msg.structureId, msg.fuelType, msg.count));
      return;
    }
    case 'COOK_MEAT': {
      sendNoticeIfError(
        ctx,
        worldRoom.handleCookMeat(
          playerId,
          msg.structureId,
          msg.rawItemId,
          Boolean(msg.cookAll),
          msg.count
        )
      );
      return;
    }
    case 'COLLECT_COOKED': {
      sendNoticeIfError(
        ctx,
        worldRoom.handleCollectCooked(playerId, msg.structureId, msg.cookedItemId)
      );
      return;
    }
    case 'FURNACE_ACTION': {
      sendNoticeIfError(
        ctx,
        handleFurnaceActionCore(
          worldRoom.getRoomContext(),
          playerId,
          msg.structureId,
          msg.action,
          msg.fuelType,
          msg.count
        )
      );
      return;
    }
    case 'WALL_HAMMER_ACTION': {
      sendNoticeIfError(
        ctx,
        handleWallHammerActionCore(worldRoom.getRoomContext(), playerId, msg.wallId)
      );
      return;
    }
    case 'FARM_HARVEST': {
      sendNoticeIfError(
        ctx,
        worldRoom.handleFarmHarvest(playerId, msg.targetX, msg.targetY)
      );
      return;
    }
    case 'WINDMILL_ACTION': {
      sendNoticeIfError(
        ctx,
        worldRoom.handleWindmillAction(playerId, msg.structureId, msg.action, msg.count)
      );
      return;
    }
    case 'COMPOSTER_CONVERT': {
      sendNoticeIfError(
        ctx,
        worldRoom.handleComposterConvert(
          playerId,
          msg.structureId,
          msg.targetSeed,
          Boolean(msg.convertAll),
          msg.count,
          msg.action
        )
      );
      return;
    }
    case 'TOGGLE_WALL_GATE': {
      sendNoticeIfError(ctx, worldRoom.handleToggleWallGate(playerId, msg.structureId));
      return;
    }
    case 'TOGGLE_WALL_DOOR': {
      sendNoticeIfError(ctx, worldRoom.handleToggleWallDoor(playerId, msg.wallId));
      return;
    }
    case 'SIT_BENCH': {
      sendNoticeIfError(ctx, worldRoom.handleSitBench(playerId, msg.structureId));
      return;
    }
    case 'SET_RESPAWN_TENT': {
      sendNoticeIfError(ctx, worldRoom.handleSetRespawnTent(playerId, msg.structureId));
      return;
    }
    case 'BLUEPRINT_REMOVE_ENTITY': sendNoticeIfError(ctx, worldRoom.handleBlueprintRemoveEntity(playerId, msg.targetKind, msg.targetId)); return;
    case 'BLUEPRINT_RETRIEVE_BOAT': sendNoticeIfError(ctx, worldRoom.handleBlueprintRetrieveBoat(playerId)); return;
    case 'BLUEPRINT_ROTATE_ENTITY': sendNoticeIfError(ctx, worldRoom.handleBlueprintRotateEntity(playerId, msg.targetKind, msg.targetId)); return;
    case 'BLUEPRINT_MOVE_ENTITY': sendNoticeIfError(ctx, worldRoom.handleBlueprintMoveEntity(playerId, msg.targetKind, msg.targetId, msg.targetX, msg.targetY, msg.orientation, msg.rotationQuarter as 0 | 1 | 2 | 3 | undefined)); return;
    case 'POLE_BANNER_MOVE_POST': sendNoticeIfError(ctx, movePoleBannerPostCore(worldRoom.getRoomContext(), playerId, msg.totemId, msg.targetX, msg.targetY)); return;
    case 'POLE_BANNER_MOVE_BUILDING': sendNoticeIfError(ctx, movePoleBannerBuildingCore(worldRoom.getRoomContext(), playerId, msg.totemId, msg.targetX, msg.targetY)); return;
    case 'POLE_BANNER_TOGGLE_VISIBILITY': sendNoticeIfError(ctx, togglePoleBannerVisibilityCore(worldRoom.getRoomContext(), playerId, msg.totemId, msg.hidden)); return;
    case 'EQUIP_ITEM': {
      sendNoticeIfError(ctx, worldRoom.handleEquipHeldItem(playerId, msg.slot));
      return;
    }
    case 'OPEN_CHEST': {
      sendNoticeIfError(ctx, worldRoom.handleOpenChest(playerId, msg.chestId));
      return;
    }
    case 'SET_CHEST_SIGN': {
      sendNoticeIfError(ctx, worldRoom.handleSetChestSign(playerId, msg.chestId, msg.itemId));
      return;
    }
    case 'RESPAWN': {
      sendNoticeIfError(ctx, worldRoom.handleRespawn(playerId));
      return;
    }
    case 'TRIBE_CREATE': {
      sendNoticeIfError(
        ctx,
        worldRoom.handleCreateTribe(playerId, msg.name, msg.tag, msg.visibility)
      );
      return;
    }
    case 'TRIBE_RENAME': {
      sendNoticeIfError(ctx, worldRoom.handleRenameTribe(playerId, msg.name, msg.tag));
      return;
    }
    case 'TRIBE_SET_VISIBILITY': {
      sendNoticeIfError(ctx, worldRoom.handleSetTribeVisibility(playerId, msg.visibility));
      return;
    }
    case 'TRIBE_RESPOND_REQUEST': {
      sendNoticeIfError(
        ctx,
        worldRoom.handleRespondTribeRequest(playerId, msg.targetPlayerId, msg.accept)
      );
      return;
    }
    case 'TRIBE_RESPOND_LEAVE': {
      sendNoticeIfError(
        ctx,
        worldRoom.handleRespondTribeLeave(playerId, msg.targetPlayerId, msg.accept)
      );
      return;
    }
    case 'TRIBE_JOIN': {
      sendNoticeIfError(ctx, worldRoom.handleJoinTribe(playerId, msg.tribeId));
      return;
    }
    case 'TRIBE_LEAVE': {
      sendNoticeIfError(ctx, worldRoom.handleLeaveTribe(playerId));
      return;
    }
    case 'TRIBE_DISBAND': {
      sendNoticeIfError(ctx, worldRoom.handleDisbandTribe(playerId));
      return;
    }
    case 'TRIBE_KICK': {
      sendNoticeIfError(ctx, worldRoom.handleKickTribeMember(playerId, msg.targetPlayerId));
      return;
    }
    case 'TRIBE_SET_BUILD_PERMISSION': {
      sendNoticeIfError(
        ctx,
        worldRoom.handleSetTribeBuildPermission(playerId, msg.targetPlayerId, msg.allowed)
      );
      return;
    }
    case 'TRIBE_SET_ROLES': {
      sendNoticeIfError(ctx, worldRoom.handleSetTribeMemberRoles(playerId, msg.updates));
      return;
    }
    case 'CHAT_MESSAGE': {
      if (isSlashCommandText(msg.text)) {
        await worldRoom.handleAdminSlashCommand(
          playerId,
          msg.text,
          tribeRushAuthService,
          ctx.forceDisconnectPlayer
        );
        return;
      }
      worldRoom.handleChatMessage(playerId, msg.text);
      return;
    }
    case 'ADMIN_TOGGLE_POLEARM': {
      const gate = await verifyLivePolearmToggleAsync(worldRoom, playerId, username);
      if (!ctx.isConnectionActive()) return;
      if (!gate.ok) { sendNoticeIfError(ctx, gate); return; }
      sendNoticeIfError(ctx, worldRoom.handleToggleAdminPolearm(playerId, msg.active));
      return;
    }
    case 'LIMITLESS_TOGGLE': {
      await handleToggleLimitlessAsync({
        ctx: worldRoom.getRoomContext(),
        playerId,
        authService: tribeRushAuthService,
        explicitActive: msg.active
      });
      return;
    }
    case 'LIMITLESS_CAST': {
      await handleLimitlessCastAsync({
        ctx: worldRoom.getRoomContext(),
        playerId,
        authService: tribeRushAuthService,
        ability: msg.ability,
        angle: msg.angle,
        targetX: msg.targetX,
        targetY: msg.targetY
      });
      return;
    }
    case 'LIMITLESS_BLUE_STEER': {
      handleLimitlessBlueSteerCore(worldRoom.getRoomContext(), playerId, msg.targetX, msg.targetY);
      return;
    }
    case 'LIMITLESS_RED_FLASH': {
      const rfRes = await handleLimitlessRedFlashAsync({
        ctx: worldRoom.getRoomContext(),
        playerId,
        authService: tribeRushAuthService,
        targetKind: msg.targetKind,
        targetId: msg.targetId
      });
      sendNoticeIfError(ctx, rfRes);
      return;
    }
    case 'M82_FIRE': {
      const fireRes = await handleBarrettFireAsync({
        ctx: worldRoom.getRoomContext(),
        playerId,
        authService: tribeRushAuthService,
        angle: msg.angle,
        isAds: Boolean(msg.isAds)
      });
      if (!fireRes.ok && fireRes.error && fireRes.error !== 'Reloading.') {
        sendNoticeIfError(ctx, fireRes);
      }
      return;
    }
    case 'M82_RELOAD': {
      const relRes = await handleBarrettReloadAsync({
        ctx: worldRoom.getRoomContext(),
        playerId,
        authService: tribeRushAuthService
      });
      sendNoticeIfError(ctx, relRes);
      return;
    }
    case 'GRAB_STRUGGLE': {
      const p = worldRoom.getPlayer(playerId);
      if (p) handleGrabStruggleCore(worldRoom.getRoomContext(), p);
      return;
    }
    case 'UNDERGROUND_PORTAL': {
      sendNoticeIfError(ctx, worldRoom.handleUndergroundPortal(playerId, msg.action, msg.portalId));
      return;
    }
    case 'TANK_INTERACT': {
      sendNoticeIfError(ctx, await handleTankInteractAsync({ ctx: worldRoom.getRoomContext(), playerId, tankId: msg.tankId, action: msg.action, authService: tribeRushAuthService }));
      return;
    }
    case 'TANK_INPUT': {
      handleTankInputCore(worldRoom.getRoomContext(), playerId, msg);
      return;
    }
    case 'TANK_FIRE': {
      const tfRes = await handleTankFireAsync({ ctx: worldRoom.getRoomContext(), playerId, action: msg.action, aimAngle: msg.aimAngle, targetDist: msg.targetDist, authService: tribeRushAuthService });
      if (!tfRes.ok && tfRes.error && tfRes.error !== 'Main 120mm cannon is still reloading.') sendNoticeIfError(ctx, tfRes);
      return;
    }
    case 'VIPER_INTERACT': {
      sendNoticeIfError(ctx, await handleViperInteractAsync({ ctx: worldRoom.getRoomContext(), playerId, viperId: msg.viperId, action: msg.action, authService: tribeRushAuthService }));
      return;
    }
    case 'VIPER_INPUT': {
      handleViperInputCore(worldRoom.getRoomContext(), playerId, msg);
      return;
    }
    case 'VIPER_FIRE': {
      const vfRes = await handleViperFireAsync({ ctx: worldRoom.getRoomContext(), playerId, action: msg.action, missileKind: msg.missileKind, aimAngle: msg.aimAngle, targetX: msg.targetX, targetY: msg.targetY, authService: tribeRushAuthService });
      if (!vfRes.ok && vfRes.error && !vfRes.error.includes('cycling') && !vfRes.error.includes('rearming')) sendNoticeIfError(ctx, vfRes);
      return;
    }
  }
}
