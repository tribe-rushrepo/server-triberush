import { CONFIG } from '../../../config/index.js';
import type { ActiveWorldPlayer, WorldPlacedTotem } from '../../../models/types.js';
import { classifyArchipelagoPoint } from '../../terrain/islandArchipelago.js';
import { snapGridLine, type WorldRoomContext } from '../roomContext.js';
import type { PlaceBuildableResult } from './BuildingHandler.js';

export function placePoleBannerCore(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer,
  rawX: number,
  rawY: number,
  maxDistance: number,
  onConsumeCost: () => number | void
): PlaceBuildableResult {
  if (!player.tribeId) {
    return { ok: false, error: 'Create or join a Tribe before placing a Pole Banner.' };
  }
  const myTribe = ctx.getTribeSummaries().find((t) => t.id === player.tribeId);
  if (!myTribe) return { ok: false, error: 'Tribe not found.' };
  if (!ctx.tribeManager.hasBuildPermission(player)) {
    return {
      ok: false,
      error: 'Only the Chief, High Chief, or Chieftains can place a Pole Banner.'
    };
  }

  const existingBanners = ctx.totemService.countBannersForTribe(
    myTribe.id,
    ctx.placedTotems.values()
  );
  if (existingBanners >= CONFIG.MAX_POLE_BANNERS_PER_TRIBE) {
    return {
      ok: false,
      error: `Maximum ${CONFIG.MAX_POLE_BANNERS_PER_TRIBE} Pole Banners per Tribe.`
    };
  }

  const placeX = snapGridLine(rawX);
  const placeY = snapGridLine(rawY);
  const sizeTiles = CONFIG.POLE_BANNER_SIZE_TILES;
  const halfPx = (sizeTiles * CONFIG.BUILD_GRID_SIZE) / 2;

  if (Math.hypot(placeX - player.x, placeY - player.y) > maxDistance + 48) {
    return { ok: false, error: 'Place Pole Banner closer to your marble.' };
  }
  if (
    placeX - halfPx < 128 ||
    placeX + halfPx > ctx.world.size - 128 ||
    placeY - halfPx < 128 ||
    placeY + halfPx > ctx.world.size - 128
  ) {
    return {
      ok: false,
      error: `Too close to world edge for ${sizeTiles}x${sizeTiles} Pole Banner outpost.`
    };
  }

  // Allow dry grass AND dry beach sand (so Coastal Docks fit along any shoreline), reject seawater & inland water/mud
  if (ctx.world.size >= 50000) {
    const info = classifyArchipelagoPoint(placeX, placeY, ctx.world.size);
    if (info.isSeawater || info.radialRatio > 0.985) {
      return { ok: false, error: 'Place Pole Banner on dry land or beach sand.' };
    }
  }
  if (ctx.world.overlapsWaterOrMud(placeX, placeY, CONFIG.POLE_BANNER_RADIUS + 10)) {
    return { ok: false, error: 'Cannot place Pole Banner in water or mud.' };
  }
  if (ctx.world.overlapsAnySolid(placeX, placeY, CONFIG.POLE_BANNER_RADIUS + 8)) {
    return { ok: false, error: 'Blocked by obstacle.' };
  }
  if (
    ctx.totemService.doesBannerOverlapOtherClaims(
      placeX,
      placeY,
      sizeTiles,
      ctx.placedTotems.values(),
      myTribe.id
    )
  ) {
    return {
      ok: false,
      error: 'Outpost area overlaps another Tribe claim or an existing Pole Banner.'
    };
  }

  const overrideBannerHp = onConsumeCost();

  const now = Date.now();
  const banner: WorldPlacedTotem = {
    id: ctx.nextTotemId(),
    kind: 'banner',
    tribeId: myTribe.id,
    tribeTag: myTribe.tag,
    tribeName: myTribe.name,
    ownerId: player.id,
    x: placeX,
    y: placeY,
    claimX: placeX,
    claimY: placeY,
    radius: CONFIG.POLE_BANNER_RADIUS,
    level: 1,
    sizeTiles,
    hp: typeof overrideBannerHp === 'number' && overrideBannerHp > 0 ? Math.min(CONFIG.POLE_BANNER_MAX_HP, Math.round(overrideBannerHp)) : CONFIG.POLE_BANNER_MAX_HP,
    maxHp: CONFIG.POLE_BANNER_MAX_HP,
    huntCounts: ctx.totemService.createEmptyHuntCounts(),
    createdAt: now,
    lastDamagedAt: 0
  };

  ctx.placedTotems.set(banner.id, banner);
  ctx.world.addSolidCollider({
    kind: 'totem',
    id: banner.id,
    x: banner.x,
    y: banner.y,
    radius: banner.radius
  });
  const bannerHalfPx = (sizeTiles * CONFIG.BUILD_GRID_SIZE) / 2 + 16;
  const clearBushes = ctx.world.rainforestBushes.collectInRect(placeX, placeY, bannerHalfPx, ctx.world.alteredBushIds, ctx.world.relocatedBushIds);
  for (let i = 0; i < clearBushes.length; i++) {
    const b = clearBushes[i];
    if (b.destroyedAt !== null) continue;
    b.hp = 0; b.destroyedAt = now; ctx.world.alteredBushIds.add(b.id); ctx.pendingBushRespawns.add(b);
    ctx.emitRosterEvent({ type: 'BUSH_HIT', id: b.id, hp: 0, maxHp: b.maxHp, hasFruit: false, destroyed: true });
  }
  player.structuresBuilt += 1;
  player.score += 35;

  ctx.animalService.expelFromPlayerBases(ctx.placedTotems, ctx.placedStructures);
  ctx.markWorldStateDirty();
  ctx.emitRosterEvent({
    type: 'TOTEM_PLACED',
    totem: ctx.totemService.serializeTotem(banner)
  });
  return { ok: true, action: 'totem_placed', totem: banner };
}

export function hasDependentBuildsInsideBanner(
  ctx: WorldRoomContext,
  banner: WorldPlacedTotem
): boolean {
  const otherClaims: WorldPlacedTotem[] = [];
  for (const t of ctx.placedTotems.values()) {
    if (t.id !== banner.id && banner.tribeId && t.tribeId === banner.tribeId) {
      otherClaims.push(t);
    }
  }
  const coveredByOther = (x: number, y: number): boolean =>
    otherClaims.some((c) => ctx.totemService.isPointInsideTotem(c, x, y, 0));

  for (const w of ctx.placedWalls.values()) {
    if (banner.tribeId && w.tribeId !== banner.tribeId) continue;
    if (ctx.totemService.isPointInsideTotem(banner, w.x, w.y, 0) && !coveredByOther(w.x, w.y)) {
      return true;
    }
  }
  for (const s of ctx.placedStructures.values()) {
    if (banner.tribeId && s.tribeId !== banner.tribeId) continue;
    if (ctx.totemService.isPointInsideTotem(banner, s.x, s.y, 0) && !coveredByOther(s.x, s.y)) {
      return true;
    }
  }
  for (const c of ctx.placedChests.values()) {
    if (banner.tribeId && c.ownerTribeId !== banner.tribeId) continue;
    if (ctx.totemService.isPointInsideTotem(banner, c.x, c.y, 0) && !coveredByOther(c.x, c.y)) {
      return true;
    }
  }
  for (const t of ctx.placedTorches.values()) {
    if (banner.tribeId && t.ownerTribeId !== banner.tribeId) continue;
    if (ctx.totemService.isPointInsideTotem(banner, t.x, t.y, 0) && !coveredByOther(t.x, t.y)) {
      return true;
    }
  }
  return false;
}

export function removePoleBannerCore(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer,
  targetId: number
): { ok: boolean; x?: number; y?: number; hp?: number; maxHp?: number; error?: string } {
  const totem = ctx.placedTotems.get(targetId);
  if (!totem) return { ok: false, error: 'Totem or Pole Banner not found.' };
  if (totem.kind !== 'banner') {
    return { ok: false, error: 'Tribe Totem cannot be removed once placed.' };
  }
  if (!ctx.canTribeManageEntity(player, totem.ownerId, totem.tribeId)) {
    return {
      ok: false,
      error: 'Only the Chief, High Chief, or Chieftains can remove this Pole Banner.'
    };
  }
  if (hasDependentBuildsInsideBanner(ctx, totem)) {
    return {
      ok: false,
      error: 'Remove all outpost structures, walls, chests, and torches inside this Pole Banner first.'
    };
  }
  ctx.removeTotemFromWorld(totem);
  ctx.animalService.expelFromPlayerBases(ctx.placedTotems, ctx.placedStructures);
  ctx.markWorldStateDirty();
  return { ok: true, x: totem.x, y: totem.y, hp: totem.hp, maxHp: totem.maxHp };
}
