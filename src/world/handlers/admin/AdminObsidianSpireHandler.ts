import type {
  ActiveWorldPlayer,
  ObsidianSpireVariant,
  WorldPlacedObsidianSpire
} from '../../../models/types.js';
import {
  ELECTRIC_SPIRE_GRANT_KEY,
  ELECTRIC_SPIRE_ITEM_ID,
  MAGMA_SPIRE_GRANT_KEY,
  MAGMA_SPIRE_ITEM_ID,
  OBSIDIAN_SPIRE_MAX_HP,
  OBSIDIAN_SPIRE_MAX_PER_ADMIN
} from '../../../models/obsidianSpireTypes.js';
import type { TribeRushAuthService } from '../../../services/AuthService.js';
import { snapGridLine, type WorldRoomContext } from '../roomContext.js';

export function resolveObsidianSpireSummonVariant(token: string): ObsidianSpireVariant | null {
  const clean = token.trim().toLowerCase();
  if (
    clean === 'artillery' ||
    clean === 'magma' ||
    clean === 'fireartillery' ||
    clean === 'spire' ||
    clean === 'magma_spire' ||
    clean === 'admin_magma_spire'
  ) {
    return 'magma';
  }
  if (
    clean === 'lightning' ||
    clean === 'electric' ||
    clean === 'storm' ||
    clean === 'tesla' ||
    clean === 'electric_spire' ||
    clean === 'admin_electric_spire'
  ) {
    return 'electric';
  }
  return null;
}

export function getSpireGrantKey(variant: ObsidianSpireVariant): string {
  return variant === 'electric' ? ELECTRIC_SPIRE_GRANT_KEY : MAGMA_SPIRE_GRANT_KEY;
}

export function getSpireItemId(variant: ObsidianSpireVariant): string {
  return variant === 'electric' ? ELECTRIC_SPIRE_ITEM_ID : MAGMA_SPIRE_ITEM_ID;
}

export function getSpireDisplayName(variant: ObsidianSpireVariant): string {
  return variant === 'electric'
    ? 'Obsidian Crucible Spire (Electric)'
    : 'Obsidian Crucible Spire (Magma)';
}

export function revokeAdminSpireState(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer,
  variant: ObsidianSpireVariant,
  reason: string
): void {
  if (variant === 'electric') player.hasAdminElectricSpire = false;
  else player.hasAdminMagmaSpire = false;
  ctx.adminObsidianSpireService.clearAdminBlueprint(player.id, variant);
  for (const sp of Array.from(ctx.placedObsidianSpires.values())) {
    if (sp.ownerId === player.id && sp.variant === variant) {
      ctx.adminObsidianSpireService.removeSpireEntity(ctx, sp);
    }
  }
  ctx.syncStandingBaseAutosave(player.tribeId || player.id);
  ctx.syncPlayerInventory(player);
  console.warn(
    `[TRIBERUSH-SECURITY-ALERT] ${getSpireDisplayName(variant)} denied/revoked player=${player.id}(${player.username}) reason=${reason}`
  );
}

export async function handleAdminSummonSpireAsync(params: {
  ctx: WorldRoomContext;
  actor: ActiveWorldPlayer;
  variant: ObsidianSpireVariant;
  subArg: string;
  authService: TribeRushAuthService;
  now?: number;
}): Promise<{ ok: boolean; error?: string }> {
  const { ctx, actor, variant, subArg, authService } = params;
  if (!actor.isAdmin) return { ok: false, error: 'Unauthorized.' };

  const grantKey = getSpireGrantKey(variant);
  const label = getSpireDisplayName(variant);
  const itemId = getSpireItemId(variant);

  const grant = await authService.verifyAdminGrantAsync(actor.id, grantKey, { forceFresh: true });
  if (actor.skyWalk) return { ok: false };
  if (!grant.allowed) {
    revokeAdminSpireState(ctx, actor, variant, grant.reason || 'no_grant_row');
    ctx.emitPlayerEvent(actor.id, {
      type: 'ACTION_NOTICE',
      message: `${label} requires an active Admin SQL grant (${grantKey}).`
    });
    return { ok: false, error: `Missing ${grantKey} SQL grant.` };
  }
  if (variant === 'electric') actor.hasAdminElectricSpire = true;
  else actor.hasAdminMagmaSpire = true;

  const cleanSub = subArg.trim().toLowerCase();
  if (cleanSub === 'recall' || cleanSub === 'despawn' || cleanSub === 'clear') {
    let recalled = 0;
    for (const sp of Array.from(ctx.placedObsidianSpires.values())) {
      if (sp.ownerId === actor.id && sp.variant === variant) {
        ctx.adminObsidianSpireService.removeSpireEntity(ctx, sp);
        recalled += 1;
      }
    }
    if (recalled > 0) {
      ctx.syncStandingBaseAutosave(actor.tribeId || actor.id);
    }
    const avail = ctx.adminObsidianSpireService.grantAdminBlueprint(ctx, actor.id, variant);
    ctx.syncPlayerInventory(actor);
    ctx.emitPlayerEvent(actor.id, {
      type: 'ACTION_NOTICE',
      message: recalled > 0
        ? `Recalled ${recalled} ${label} (${avail}/${OBSIDIAN_SPIRE_MAX_PER_ADMIN} ready in Blueprint).`
        : `${label} ready in Blueprint (${avail}/${OBSIDIAN_SPIRE_MAX_PER_ADMIN}).`,
      x: Math.round(actor.x),
      y: Math.round(actor.y)
    });
    return { ok: true };
  }

  const deployed = ctx.adminObsidianSpireService.countPlacedForOwner(ctx, actor.id, variant);
  const avail = ctx.adminObsidianSpireService.grantAdminBlueprint(ctx, actor.id, variant);
  ctx.syncPlayerInventory(actor);
  if (avail <= 0) {
    ctx.emitPlayerEvent(actor.id, {
      type: 'ACTION_NOTICE',
      message: `${label} limit reached (${deployed}/${OBSIDIAN_SPIRE_MAX_PER_ADMIN}). Run /summon ${variant === 'electric' ? 'lightning' : 'artillery'} recall to relocate.`,
      x: Math.round(actor.x),
      y: Math.round(actor.y)
    });
    return { ok: false, error: 'Spire limit reached (4/4).' };
  }

  ctx.emitPlayerEvent(actor.id, { type: 'ADMIN_SPIRE_SUMMONED', itemId });
  ctx.emitPlayerEvent(actor.id, {
    type: 'ACTION_NOTICE',
    message: `${label} ready (${avail}/${OBSIDIAN_SPIRE_MAX_PER_ADMIN} remaining). Place on dry land.`,
    x: Math.round(actor.x),
    y: Math.round(actor.y)
  });
  console.log(`[TRIBERUSH-ADMIN-AUDIT] SUMMON_SPIRE variant=${variant} actor=${actor.id}(${actor.username}) avail=${avail}`);
  return { ok: true };
}

export async function handlePlaceAdminSpireAsync(params: {
  ctx: WorldRoomContext;
  playerId: string;
  itemId: string;
  targetX: number;
  targetY: number;
  placementMode?: 'stored' | 'craft';
  authService: TribeRushAuthService;
  now?: number;
}): Promise<{ ok: boolean; spire?: WorldPlacedObsidianSpire; error?: string }> {
  const { ctx, playerId, itemId, targetX, targetY, placementMode, authService } = params;
  const now = params.now ?? Date.now();
  const variant: ObsidianSpireVariant = itemId === ELECTRIC_SPIRE_ITEM_ID ? 'electric' : 'magma';
  const label = getSpireDisplayName(variant);
  const grantKey = getSpireGrantKey(variant);

  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };
  if (player.worldLayer && player.worldLayer !== 'surface') {
    return { ok: false, error: `${label} can only be placed on the surface.` };
  }
  if (!player.isAdmin) {
    console.warn(`[TRIBERUSH-SECURITY-ALERT] Non-admin spire place attempt player=${player.id}(${player.username})`);
    return { ok: false, error: 'Unauthorized.' };
  }
  if (placementMode === 'craft') {
    return { ok: false, error: `${label} cannot be crafted.` };
  }

  const grant = await authService.verifyAdminGrantAsync(player.id, grantKey, { forceFresh: true });
  if (player.skyWalk) return { ok: false };
  if (ctx.playersById.get(playerId) !== player || player.isDead || (player.worldLayer && player.worldLayer !== 'surface')) {
    return { ok: false, error: 'Player not available.' };
  }
  if (!grant.allowed) {
    revokeAdminSpireState(ctx, player, variant, grant.reason || 'no_grant_row');
    return { ok: false, error: `Missing active ${grantKey} SQL grant.` };
  }
  if (variant === 'electric') player.hasAdminElectricSpire = true;
  else player.hasAdminMagmaSpire = true;

  const deployed = ctx.adminObsidianSpireService.countPlacedForOwner(ctx, player.id, variant);
  if (deployed >= OBSIDIAN_SPIRE_MAX_PER_ADMIN) {
    return {
      ok: false,
      error: `${label} limit reached (${OBSIDIAN_SPIRE_MAX_PER_ADMIN}/${OBSIDIAN_SPIRE_MAX_PER_ADMIN}). Recall one first.`
    };
  }
  if (ctx.adminObsidianSpireService.getAdminBlueprintCount(player.id, variant) <= 0) {
    return {
      ok: false,
      error: `Run /summon ${variant === 'electric' ? 'lightning' : 'artillery'} first.`
    };
  }

  const sx = snapGridLine(targetX);
  const sy = snapGridLine(targetY);
  if (Math.hypot(sx - player.x, sy - player.y) > 520) {
    return { ok: false, error: `Move closer to place ${label}.` };
  }

  const check = ctx.adminObsidianSpireService.canPlaceSpireAt(ctx, sx, sy);
  if (!check.ok) return { ok: false, error: check.error || 'Blocked.' };
  if (!ctx.adminObsidianSpireService.consumeAdminBlueprint(player.id, variant)) {
    return { ok: false, error: `No ${label} remaining in Blueprint.` };
  }

  const spire: WorldPlacedObsidianSpire = {
    id: ctx.adminObsidianSpireService.nextSpireId(),
    variant,
    x: sx,
    y: sy,
    hp: OBSIDIAN_SPIRE_MAX_HP,
    maxHp: OBSIDIAN_SPIRE_MAX_HP,
    ownerId: player.id,
    ownerUsername: player.username,
    tribeId: player.tribeId,
    tribeTag: player.tribeTag,
    stage: 'standby',
    stageStartedAt: now,
    stageEndsAt: now,
    targets: [],
    salvoFired: 0,
    nextShotAt: 0,
    lastPatternIdx: -1,
    lastSyncAt: now,
    lastDamagedAt: 0,
    createdAt: now
  };

  ctx.placedObsidianSpires.set(spire.id, spire);
  ctx.adminObsidianSpireService.registerSpireCollider(ctx, spire);
  ctx.syncStandingBaseAutosave(player.tribeId || player.id, now);
  ctx.markWorldStateDirty();
  ctx.syncPlayerInventory(player);
  ctx.emitRosterEvent({
    type: 'SPIRE_PLACED',
    spire: ctx.adminObsidianSpireService.serializeSpire(spire, now)
  });
  return { ok: true, spire };
}
