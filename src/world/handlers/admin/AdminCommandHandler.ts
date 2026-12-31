import { endSkyWalk } from './AdminSkyWalkHandler.js';
import { CONFIG } from '../../../config/index.js';
import { getItemDef, isBlueprintOnlyPlaceable } from '../../../data/items/index.js';
import type { ActiveWorldPlayer } from '../../../models/types.js';
import type { TribeRushAuthService } from '../../../services/AuthService.js';
import {
  BOAT_DECK_MAX_X,
  BOAT_DECK_MIN_X,
  boatLocalToWorld,
  getBoatDeckHalfWidthAtLocalX,
  resolvePlayerOutOfBoats
} from '../../pirateBoatCollision.js';
import { canPlayerUseFrostPolearm, resetPolearmPower, handleToggleAdminPolearmCore } from './AdminPolearmHandler.js';
import { handleToggleLimitlessAsync } from './AdminLimitlessHandler.js';
import { handleAdminGiveBarrettAsync, isBarrettAlias } from './AdminBarrettHandler.js';
import { handleAdminSummonTankAsync, isTankSummonAlias } from './AdminTankHandler.js';
import { handleAdminSummonViperAsync, isViperSummonAlias } from './AdminViperHandler.js';
import { handleAdminSummonSpireAsync, resolveObsidianSpireSummonVariant } from './AdminObsidianSpireHandler.js';
import { clearSeatedBenchForPlayer } from '../building/BenchAndFloorHandler.js';
import { releasePlayerFromGrabBiteCore } from '../combat/WildlifeStatusHandler.js';
import { emitUndergroundLayerStateToPlayer } from '../underground/UndergroundPortalHandler.js';
import type { WorldRoomContext } from '../roomContext.js';

export type ForceDisconnectPlayerFn = (
  playerId: string,
  code: number,
  reason: string,
  errorMessage?: string
) => void;

export interface ParsedSlashCommand {
  command: string;
  targetToken: string;
  restArgs: string;
}

export interface AdminCommandResult {
  handled: boolean;
  ok: boolean;
  command?: string;
  error?: string;
}

const adminCmdCooldownByPlayer = new Map<string, number>();

export function canPlayerUseAdminCmds(player: ActiveWorldPlayer): boolean {
  return Boolean(player.isAdmin && player.canUseAdminCmds);
}

export function isSlashCommandText(rawText: string): boolean {
  return rawText.trim().startsWith('/');
}

/**
 * Parses slash commands cleanly, supporting quoted usernames with spaces:
 *   /tp PlayerName
 *   /tp #12
 *   /ban "Bad Player" Speed hacking
 */
export function parseSlashCommand(rawText: string): ParsedSlashCommand | null {
  const cleaned = rawText.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 120);
  if (!cleaned.startsWith('/')) return null;

  const firstSpace = cleaned.indexOf(' ');
  if (firstSpace === -1) {
    return { command: cleaned.slice(1).toLowerCase(), targetToken: '', restArgs: '' };
  }

  const command = cleaned.slice(1, firstSpace).toLowerCase();
  const remainder = cleaned.slice(firstSpace + 1).trim();
  if (!remainder) {
    return { command, targetToken: '', restArgs: '' };
  }

  if (remainder.startsWith('"')) {
    const endQuote = remainder.indexOf('"', 1);
    if (endQuote > 1) {
      return {
        command,
        targetToken: remainder.slice(1, endQuote).trim(),
        restArgs: remainder.slice(endQuote + 1).trim()
      };
    }
  }

  const nextSpace = remainder.indexOf(' ');
  if (nextSpace === -1) {
    return { command, targetToken: remainder, restArgs: '' };
  }
  return {
    command,
    targetToken: remainder.slice(0, nextSpace).trim(),
    restArgs: remainder.slice(nextSpace + 1).trim()
  };
}

function resolveOnlineTargetStrict(
  ctx: WorldRoomContext,
  token: string
): { target?: ActiveWorldPlayer; error?: string } {
  const trimmed = token.trim();
  if (!trimmed) return { error: 'Specify a player username or #shortId.' };

  if (trimmed.startsWith('#')) {
    const idNum = Number(trimmed.slice(1));
    if (!Number.isInteger(idNum) || idNum <= 0) {
      return { error: `Invalid player ID "${trimmed}".` };
    }
    const byId = ctx.playersByShortId.get(idNum);
    if (!byId) return { error: `No online player with ID ${trimmed}.` };
    return { target: byId };
  }

  const lower = trimmed.toLowerCase();
  const matches: ActiveWorldPlayer[] = [];
  for (const p of ctx.playersById.values()) {
    if (p.username.toLowerCase() === lower) {
      matches.push(p);
    }
  }
  if (matches.length === 0) {
    return { error: `No online player named "${trimmed}".` };
  }
  if (matches.length > 1) {
    const ids = matches.map((m) => `#${m.shortId}`).join(', ');
    return { error: `Multiple players share "${trimmed}" (${ids}). Use #shortId instead.` };
  }
  return { target: matches[0] };
}

function teleportPlayerSafelyNear(
  ctx: WorldRoomContext,
  mover: ActiveWorldPlayer,
  destX: number,
  destY: number,
  destBoatId?: number | null,
  destBoatLocalX?: number,
  destBoatLocalY?: number,
  destLayer: 'surface' | 'cave' | 'mineshaft' = 'surface',
  destLayerInstanceId: number = 0
): { x: number; y: number } {
  const emitBoatUpdate = (b: NonNullable<ReturnType<typeof ctx.placedBoats.get>>) =>
    ctx.emitRosterEvent({
      type: 'BOAT_UPDATED',
      boat: ctx.pirateBoatService.serializeBoat(b, ctx.playersById)
    });

  if (mover.aboardBoatId) {
    ctx.pirateBoatService.releasePlayerFromBoats(mover, ctx.placedBoats, emitBoatUpdate);
  }
  if (mover.aboardTankId) ctx.adminTankService.dismountPlayerFromTank(ctx, mover, true);
  if (mover.aboardViperId) ctx.adminViperService.dismountPlayerFromViper(ctx, mover, true, true);
  if (mover.seatedBenchId) clearSeatedBenchForPlayer(ctx, mover, false);
  if (typeof mover.grabbedByAnimalId === 'number') releasePlayerFromGrabBiteCore(ctx, mover, false);

  resetPolearmPower(mover);
  if (mover.skyWalk && destLayer !== 'surface') endSkyWalk(ctx, mover);
  const prevLayer = mover.worldLayer || 'surface';
  const prevInst = prevLayer === 'mineshaft' ? (mover.worldLayerInstanceId || 0) : 0;
  const nextInst = destLayer === 'mineshaft' ? destLayerInstanceId : 0;
  const layerChanged = prevLayer !== destLayer || prevInst !== nextInst;
  mover.worldLayer = destLayer;
  mover.worldLayerInstanceId = nextInst;

  // If destination player is sailing aboard a Pirate Ship (even mid-ocean), board mover safely onto that deck!
  const targetBoat = !mover.skyWalk && destLayer === 'surface' && destBoatId ? ctx.placedBoats.get(destBoatId) : undefined;
  if (targetBoat) {
    const baseLx = Number.isFinite(destBoatLocalX) ? (destBoatLocalX as number) : 0;
    const baseLy = Number.isFinite(destBoatLocalY) ? (destBoatLocalY as number) : 0;
    const clampedLx = Math.max(BOAT_DECK_MIN_X + 36, Math.min(BOAT_DECK_MAX_X - 36, baseLx + 48));
    const maxHalfY = Math.max(20, getBoatDeckHalfWidthAtLocalX(clampedLx) - 24);
    const offsetLy = baseLy >= 0 ? Math.max(-maxHalfY, baseLy - 52) : Math.min(maxHalfY, baseLy + 52);
    const deckPos = boatLocalToWorld(targetBoat, clampedLx, offsetLy);

    mover.aboardBoatId = targetBoat.id;
    mover.boatLocalX = clampedLx;
    mover.boatLocalY = offsetLy;
    mover.x = deckPos.x;
    mover.y = deckPos.y;
    mover.vx = 0;
    mover.vy = 0;
    mover.kbVx = 0;
    mover.kbVy = 0;
    ctx.spatialGrid.insert(mover);
    emitBoatUpdate(targetBoat);
    ctx.emitPlayerEvent(mover.id, {
      type: 'PLAYER_TELEPORTED',
      x: Math.round(mover.x * 10) / 10,
      y: Math.round(mover.y * 10) / 10
    });
    return { x: mover.x, y: mover.y };
  }

  const offsets: Array<[number, number]> = [
    [72, 0],
    [-72, 0],
    [0, 72],
    [0, -72],
    [54, 54],
    [-54, -54]
  ];
  let safeX = destX;
  let safeY = destY;
  if (mover.skyWalk?.mode === 'flying') {
    const margin = CONFIG.PLAYER_RADIUS + 14;
    const clamp = (v: number) => Math.max(margin, Math.min(CONFIG.WORLD_SIZE - margin, v));
    safeX = clamp(destX + (destX > CONFIG.WORLD_SIZE / 2 ? -64 : 64));
    safeY = clamp(destY);
    mover.moveX = mover.moveY = 0;
  } else if (destLayer === 'surface') {
    for (const [ox, oy] of offsets) {
      const cand = ctx.world.resolvePlayerPosition(destX + ox, destY + oy, CONFIG.PLAYER_RADIUS);
      const boatSafe = resolvePlayerOutOfBoats(
        ctx.placedBoats.values(),
        cand.x,
        cand.y,
        null,
        ctx.world,
        CONFIG.PLAYER_RADIUS
      );
      safeX = boatSafe.x;
      safeY = boatSafe.y;
      if (Math.hypot(safeX - destX, safeY - destY) >= 42) break;
    }
  } else {
    const uSafe = ctx.undergroundService.resolvePlayerPosition(mover, destX, destY, CONFIG.PLAYER_RADIUS);
    safeX = uSafe.x;
    safeY = uSafe.y;
  }

  mover.x = safeX;
  mover.y = safeY;
  mover.vx = 0;
  mover.vy = 0;
  mover.kbVx = 0;
  mover.kbVy = 0;
  if (mover.inputQueue) mover.inputQueue.length = 0;
  mover.inputTimeCredit = 0;
  ctx.spatialGrid.insert(mover);

  if (layerChanged) {
    emitUndergroundLayerStateToPlayer(ctx, mover, destLayer === 'surface' ? 'Surface' : destLayer === 'cave' ? 'Underground Cave' : 'Ruined Mineshaft');
  }
  ctx.emitPlayerEvent(mover.id, {
    type: 'PLAYER_TELEPORTED',
    x: Math.round(mover.x * 10) / 10,
    y: Math.round(mover.y * 10) / 10
  });
  return { x: mover.x, y: mover.y };
}

/**
 * Server-authoritative handler for ALL slash commands.
 * - Zero overhead CHAT_BUBBLE leak for any /command (authorized or unauthorized).
 * - Unauthorized non-admins / ungranted admins are silently dropped (zero enumeration).
 * - Live DB re-verification against Supabase service_role for /tp, /tphere, /kick, /ban, /unban.
 * - Blocks self-ban, admin-on-admin ban/kick, and loose substring spoofing.
 */
export async function handleAdminSlashCommandCore(params: {
  ctx: WorldRoomContext;
  playerId: string;
  rawText: string;
  authService: TribeRushAuthService;
  forceDisconnectPlayer?: ForceDisconnectPlayerFn;
  removePlayerFromWorld?: (targetId: string) => void;
  now?: number;
}): Promise<AdminCommandResult> {
  const { ctx, playerId, rawText, authService, forceDisconnectPlayer, removePlayerFromWorld } = params;
  const parsed = parseSlashCommand(rawText);
  if (!parsed) return { handled: false, ok: false };

  const actor = ctx.playersById.get(playerId);
  if (!actor) return { handled: true, ok: false };

  const now = params.now ?? Date.now();
  const cmd = parsed.command;

  if (actor.skyWalk && !['tp', 'polearm', 'ban', 'kick', 'unban', 'mute', 'unmute'].includes(cmd)) return { handled: true, ok: false };
  if (cmd === 'polearm') {
    if (!canPlayerUseFrostPolearm(actor)) return { handled: true, ok: false };
    const lastPolearmAt = adminCmdCooldownByPlayer.get(actor.id) || 0;
    if (now - lastPolearmAt < 500) return { handled: true, ok: false, command: cmd, error: 'Rate limited.' };
    adminCmdCooldownByPlayer.set(actor.id, now);
    const livePolearm = await authService.getPlayerByIdAsync(actor.id, undefined, true);
    if (!livePolearm || livePolearm.isBanned || !livePolearm.isAdmin || !livePolearm.hasFrostPolearm) {
      actor.hasFrostPolearm = false;
      actor.polearmStanceActive = false;
      return { handled: true, ok: false, command: cmd, error: 'Unauthorized.' };
    }
    actor.lastChatAt = now;
    const res = handleToggleAdminPolearmCore(ctx, playerId);
    return { handled: true, ok: res.ok, command: cmd, error: res.error };
  }

  if (cmd === 'limitless' || cmd === 'gojo') {
    if (!actor.isAdmin) return { handled: true, ok: false };
    const lastLimAt = adminCmdCooldownByPlayer.get(actor.id) || 0;
    if (now - lastLimAt < 1000) return { handled: true, ok: false, command: cmd, error: 'Rate limited.' };
    adminCmdCooldownByPlayer.set(actor.id, now);
    actor.lastChatAt = now;
    const res = await handleToggleLimitlessAsync({ ctx, playerId, authService });
    return { handled: true, ok: res.ok, command: cmd };
  }

  if (cmd === 'summon' && isTankSummonAlias(parsed.targetToken)) {
    if (!actor.isAdmin || actor.isDead) return { handled: true, ok: false };
    const lastCmdAtTank = adminCmdCooldownByPlayer.get(actor.id) || 0;
    if (now - lastCmdAtTank < 1000) {
      ctx.emitPlayerEvent(actor.id, { type: 'ACTION_NOTICE', message: 'Wait a moment before running another admin command.' });
      return { handled: true, ok: false, command: cmd, error: 'Rate limited.' };
    }
    adminCmdCooldownByPlayer.set(actor.id, now);
    const res = await handleAdminSummonTankAsync({ ctx, actor, subArg: parsed.restArgs, authService, now });
    return { handled: true, ok: res.ok, command: cmd, error: res.error };
  }

  if (cmd === 'summon' && isViperSummonAlias(parsed.targetToken)) {
    if (!actor.isAdmin || actor.isDead) return { handled: true, ok: false };
    const lastCmdAtViper = adminCmdCooldownByPlayer.get(actor.id) || 0;
    if (now - lastCmdAtViper < 1000) {
      ctx.emitPlayerEvent(actor.id, { type: 'ACTION_NOTICE', message: 'Wait a moment before running another admin command.' });
      return { handled: true, ok: false, command: cmd, error: 'Rate limited.' };
    }
    adminCmdCooldownByPlayer.set(actor.id, now);
    const res = await handleAdminSummonViperAsync({ ctx, actor, subArg: parsed.restArgs, authService, now });
    return { handled: true, ok: res.ok, command: cmd, error: res.error };
  }

  const spireVariant = cmd === 'summon' ? resolveObsidianSpireSummonVariant(parsed.targetToken) : null;
  if (spireVariant) {
    if (!actor.isAdmin || actor.isDead) return { handled: true, ok: false };
    const lastCmdAtSpire = adminCmdCooldownByPlayer.get(actor.id) || 0;
    if (now - lastCmdAtSpire < 1000) {
      ctx.emitPlayerEvent(actor.id, { type: 'ACTION_NOTICE', message: 'Wait a moment before running another admin command.' });
      return { handled: true, ok: false, command: cmd, error: 'Rate limited.' };
    }
    adminCmdCooldownByPlayer.set(actor.id, now);
    const res = await handleAdminSummonSpireAsync({ ctx, actor, variant: spireVariant, subArg: parsed.restArgs, authService, now });
    return { handled: true, ok: res.ok, command: cmd, error: res.error };
  }

  // Phase 27: /give m82 (or /give barrett_m82a1) — Zero-Trust live SQL grant check (weapon_barrett_m82a1)
  if (cmd === 'give') {
    const restPartsM82 = parsed.restArgs ? parsed.restArgs.split(/\s+/).filter(Boolean) : [];
    const selfM82 = isBarrettAlias(parsed.targetToken) && restPartsM82.length === 0;
    const targetM82 = !selfM82 && restPartsM82.length >= 1 && isBarrettAlias(restPartsM82[0]);
    if (selfM82 || targetM82) {
      if (!actor.isAdmin || actor.isDead) return { handled: true, ok: false };
      const lastCmdAtM82 = adminCmdCooldownByPlayer.get(actor.id) || 0;
      if (now - lastCmdAtM82 < 1000) {
        ctx.emitPlayerEvent(actor.id, { type: 'ACTION_NOTICE', message: 'Wait a moment before running another admin command.' });
        return { handled: true, ok: false, command: cmd, error: 'Rate limited.' };
      }
      adminCmdCooldownByPlayer.set(actor.id, now);
      let m82Target: ActiveWorldPlayer = actor;
      if (targetM82) {
        const resolvedM82 = resolveOnlineTargetStrict(ctx, parsed.targetToken);
        if (!resolvedM82.target) {
          ctx.emitPlayerEvent(actor.id, { type: 'ACTION_NOTICE', message: resolvedM82.error || 'Target player not found.' });
          return { handled: true, ok: false, command: cmd, error: resolvedM82.error };
        }
        m82Target = resolvedM82.target;
      }
      const res = await handleAdminGiveBarrettAsync({ ctx, actor, target: m82Target, authService, now });
      return { handled: true, ok: res.ok, command: cmd, error: res.error };
    }
  }

  if (cmd === 'mapkit') {
    if (CONFIG.NODE_ENV !== 'development' || !actor.isAdmin) {
      return { handled: true, ok: false };
    }
    actor.lastChatAt = now;
    ctx.addItemToSlots(actor.inventory, actor.unlockedSlots, 'paper', 10);
    ctx.addItemToSlots(actor.inventory, actor.unlockedSlots, 'feather', 15);
    ctx.syncPlayerInventory(actor);
    ctx.emitPlayerEvent(actor.id, {
      type: 'ACTION_NOTICE',
      message: 'Local Dev: Added 10 Paper + 15 Feathers for World Map crafting',
      x: Math.round(actor.x),
      y: Math.round(actor.y)
    });
    return { handled: true, ok: true, command: cmd };
  }

  const isPrivilegedCmd =
    cmd === 'tp' || cmd === 'tphere' || cmd === 'kick' || cmd === 'ban' || cmd === 'unban' || cmd === 'give';
  if (!isPrivilegedCmd) {
    // Silently drop unknown /commands so slash syntax never leaks as chat bubbles
    return { handled: true, ok: false };
  }

  // Gate 1: Fast session check (silently drop unauthorized users — zero enumeration!)
  if (!canPlayerUseAdminCmds(actor)) {
    return { handled: true, ok: false };
  }

  // Gate 2: Dedicated command cooldown
  const cooldownMs = cmd === 'ban' || cmd === 'unban' ? 2000 : 1000;
  const lastCmdAt = adminCmdCooldownByPlayer.get(actor.id) || 0;
  if (now - lastCmdAt < cooldownMs) {
    ctx.emitPlayerEvent(actor.id, {
      type: 'ACTION_NOTICE',
      message: 'Wait a moment before running another admin command.'
    });
    return { handled: true, ok: false, command: cmd, error: 'Rate limited.' };
  }
  adminCmdCooldownByPlayer.set(actor.id, now);

  // Gate 3: Live authoritative DB re-verification (prevents stale cache / revoked admin abuse!)
  const liveAuth = await authService.verifyAdminCommandAccessAsync(actor.id);
  if (!liveAuth.allowed) {
    actor.isAdmin = Boolean(liveAuth.profile?.isAdmin);
    actor.canUseAdminCmds = Boolean(liveAuth.profile?.canUseAdminCmds);
    console.warn(`[TRIBERUSH-ADMIN-AUDIT] DENIED /${cmd} actor=${actor.id} (${actor.username})`);
    return { handled: true, ok: false, command: cmd, error: 'Admin command access revoked.' };
  }

  const notifyActor = (message: string) => {
    ctx.emitPlayerEvent(actor.id, {
      type: 'ACTION_NOTICE',
      message,
      x: Math.round(actor.x),
      y: Math.round(actor.y)
    });
  };

  if (cmd === 'give') {
    const restParts = parsed.restArgs ? parsed.restArgs.split(/\s+/).filter(Boolean) : [];
    const selfItemCandidate = parsed.targetToken ? getItemDef(parsed.targetToken.toLowerCase()) : undefined;
    let target: ActiveWorldPlayer | undefined;
    let itemToken = '';
    let countToken = '';

    if (selfItemCandidate && restParts.length <= 1) {
      target = actor;
      itemToken = parsed.targetToken.toLowerCase();
      countToken = restParts[0] || '1';
    } else {
      const resolved = resolveOnlineTargetStrict(ctx, parsed.targetToken);
      if (!resolved.target) {
        notifyActor(resolved.error || 'Usage: /give <username | #shortId> <itemId> [count]');
        return { handled: true, ok: false, command: cmd, error: resolved.error };
      }
      target = resolved.target;
      itemToken = (restParts[0] || '').toLowerCase();
      countToken = restParts[1] || '1';
    }

    if (target.isDead || target.skyWalk) {
      notifyActor(`Cannot /give items while ${target.username} is dead.`);
      return { handled: true, ok: false, command: cmd, error: 'Target is dead.' };
    }
    const itemDef = itemToken ? getItemDef(itemToken) : undefined;
    if (!itemDef || itemDef.deprecated || itemDef.id === 'bare_hands' || itemDef.adminOnlyCosmetic || itemDef.adminOnlyWeapon || itemDef.adminOnlyVehicle || isBlueprintOnlyPlaceable(itemDef)) {
      notifyActor('Unknown or restricted itemId. Usage: /give <player> <itemId> [count]');
      return { handled: true, ok: false, command: cmd, error: 'Invalid itemId.' };
    }
    const parsedCount = Number(countToken);
    if (!Number.isInteger(parsedCount) || parsedCount < 1) {
      notifyActor('Invalid count. Usage: /give <player> <itemId> <1-32>');
      return { handled: true, ok: false, command: cmd, error: 'Invalid count.' };
    }
    const maxGive = Math.max(1, Math.min(32, itemDef.maxStack));
    const giveCount = Math.min(maxGive, parsedCount);
    const leftover = ctx.addItemToSlots(target.inventory, target.unlockedSlots, itemDef.id, giveCount);
    const added = giveCount - leftover;
    if (added <= 0) {
      notifyActor(`${target.username}'s inventory is full.`);
      return { handled: true, ok: false, command: cmd, error: 'Inventory full.' };
    }
    target.urgentInventorySaveAt = now + 1500;
    ctx.syncPlayerInventory(target);
    console.log(
      `[TRIBERUSH-ADMIN-AUDIT] GIVE actor=${actor.id}(${actor.username}) -> target=${target.id}(${target.username}) item=${itemDef.id} count=${added}`
    );
    notifyActor(`Gave ${added}x ${itemDef.name} to ${target.username}.`);
    if (target.id !== actor.id) {
      ctx.emitPlayerEvent(target.id, {
        type: 'ACTION_NOTICE',
        message: `Received ${added}x ${itemDef.name}`,
        x: Math.round(target.x),
        y: Math.round(target.y)
      });
    }
    return { handled: true, ok: true, command: cmd };
  }

  if (cmd === 'tp') {
    if (actor.isDead) {
      notifyActor('Cannot /tp while dead.');
      return { handled: true, ok: false, command: cmd, error: 'Actor is dead.' };
    }
    const resolved = resolveOnlineTargetStrict(ctx, parsed.targetToken);
    if (!resolved.target) {
      notifyActor(resolved.error || 'Usage: /tp <username | #shortId>');
      return { handled: true, ok: false, command: cmd, error: resolved.error };
    }
    if (resolved.target.id === actor.id) {
      notifyActor('You are already at your own position.');
      return { handled: true, ok: false, command: cmd, error: 'Self teleport.' };
    }
    if (resolved.target.isDead) {
      notifyActor(`Cannot /tp to dead player ${resolved.target.username}.`);
      return { handled: true, ok: false, command: cmd, error: 'Target is dead.' };
    }
    const dest = teleportPlayerSafelyNear(
      ctx,
      actor,
      resolved.target.x,
      resolved.target.y,
      resolved.target.aboardBoatId,
      resolved.target.boatLocalX,
      resolved.target.boatLocalY,
      resolved.target.worldLayer || 'surface',
      resolved.target.worldLayerInstanceId || 0
    );
    console.log(
      `[TRIBERUSH-ADMIN-AUDIT] TP actor=${actor.id}(${actor.username}) -> target=${resolved.target.id}(${resolved.target.username}) at (${Math.round(dest.x)},${Math.round(dest.y)})`
    );
    notifyActor(`Teleported to ${resolved.target.username} (#${resolved.target.shortId}).`);
    return { handled: true, ok: true, command: cmd };
  }

  if (cmd === 'tphere') {
    if (actor.isDead || actor.skyWalk) {
      notifyActor('Cannot /tphere while dead.');
      return { handled: true, ok: false, command: cmd, error: 'Actor is dead.' };
    }
    const resolved = resolveOnlineTargetStrict(ctx, parsed.targetToken);
    if (!resolved.target) {
      notifyActor(resolved.error || 'Usage: /tphere <username | #shortId>');
      return { handled: true, ok: false, command: cmd, error: resolved.error };
    }
    if (resolved.target.id === actor.id) {
      notifyActor('Cannot /tphere yourself.');
      return { handled: true, ok: false, command: cmd, error: 'Self tphere.' };
    }
    if (resolved.target.isAdmin) {
      notifyActor('Cannot forcibly move another Admin.');
      return { handled: true, ok: false, command: cmd, error: 'Admin immunity.' };
    }
    if (resolved.target.isDead || resolved.target.skyWalk) {
      notifyActor(`Cannot /tphere dead player ${resolved.target.username}.`);
      return { handled: true, ok: false, command: cmd, error: 'Target is dead.' };
    }
    teleportPlayerSafelyNear(
      ctx,
      resolved.target,
      actor.x,
      actor.y,
      actor.aboardBoatId,
      actor.boatLocalX,
      actor.boatLocalY,
      actor.worldLayer || 'surface',
      actor.worldLayerInstanceId || 0
    );
    console.log(
      `[TRIBERUSH-ADMIN-AUDIT] TPHERE actor=${actor.id}(${actor.username}) pulled target=${resolved.target.id}(${resolved.target.username})`
    );
    notifyActor(`Summoned ${resolved.target.username} (#${resolved.target.shortId}) to your location.`);
    return { handled: true, ok: true, command: cmd };
  }

  if (cmd === 'kick') {
    const resolved = resolveOnlineTargetStrict(ctx, parsed.targetToken);
    if (!resolved.target) {
      notifyActor(resolved.error || 'Usage: /kick <username | #shortId> [reason]');
      return { handled: true, ok: false, command: cmd, error: resolved.error };
    }
    const target = resolved.target;
    if (target.id === actor.id || target.isAdmin) {
      notifyActor('Cannot kick yourself or another Admin.');
      return { handled: true, ok: false, command: cmd, error: 'Admin immunity.' };
    }
    const reason = parsed.restArgs || 'Kicked by Admin';
    ctx.clearSessionResume(target.id);
    if (forceDisconnectPlayer) {
      forceDisconnectPlayer(target.id, 4003, 'Kicked by Admin', `You were kicked. Reason: ${reason}`);
    } else {
      removePlayerFromWorld?.(target.id);
    }
    console.log(
      `[TRIBERUSH-ADMIN-AUDIT] KICK actor=${actor.id}(${actor.username}) target=${target.id}(${target.username}) reason="${reason}"`
    );
    notifyActor(`Kicked ${target.username} (#${target.shortId}).`);
    return { handled: true, ok: true, command: cmd };
  }

  if (cmd === 'ban') {
    const resolved = resolveOnlineTargetStrict(ctx, parsed.targetToken);
    if (!resolved.target) {
      notifyActor(resolved.error || 'Usage: /ban <username | #shortId> [reason]');
      return { handled: true, ok: false, command: cmd, error: resolved.error };
    }
    const target = resolved.target;
    if (target.id === actor.id) {
      notifyActor('You cannot ban yourself.');
      return { handled: true, ok: false, command: cmd, error: 'Self ban blocked.' };
    }
    if (target.isAdmin) {
      notifyActor('Cannot ban another Admin. Revoke admin in Supabase SQL first.');
      return { handled: true, ok: false, command: cmd, error: 'Admin immunity.' };
    }
    const reason = parsed.restArgs || 'Banned by Admin';
    const persistRes = await authService.banPlayerAccountAsync(target.id, reason, target.username);
    if (!persistRes.ok) {
      notifyActor(persistRes.error || 'Could not persist ban.');
      return { handled: true, ok: false, command: cmd, error: persistRes.error };
    }

    ctx.clearSessionResume(target.id);
    if (forceDisconnectPlayer) {
      forceDisconnectPlayer(
        target.id,
        4003,
        'Banned',
        `Your account has been banned. Reason: ${reason}`
      );
    } else {
      removePlayerFromWorld?.(target.id);
    }
    console.log(
      `[TRIBERUSH-ADMIN-AUDIT] BAN actor=${actor.id}(${actor.username}) target=${target.id}(${target.username}) reason="${reason}"`
    );
    notifyActor(`Banned ${target.username} (#${target.shortId}): ${reason}`);
    return { handled: true, ok: true, command: cmd };
  }

  // /unban <username>
  const targetUser = parsed.targetToken.trim();
  if (!targetUser) {
    notifyActor('Usage: /unban <username>');
    return { handled: true, ok: false, command: cmd, error: 'Missing username.' };
  }
  const unbanRes = await authService.unbanPlayerByUsernameAsync(targetUser);
  if (!unbanRes.ok) {
    notifyActor(unbanRes.error || 'Could not unban account.');
    return { handled: true, ok: false, command: cmd, error: unbanRes.error };
  }
  console.log(
    `[TRIBERUSH-ADMIN-AUDIT] UNBAN actor=${actor.id}(${actor.username}) targetUsername=${unbanRes.username}`
  );
  notifyActor(`Unbanned ${unbanRes.username}.`);
  return { handled: true, ok: true, command: cmd };
}

export function resetAdminCommandCooldownsForTest(): void {
  adminCmdCooldownByPlayer.clear();
}
