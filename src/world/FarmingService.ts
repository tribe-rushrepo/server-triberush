import { CONFIG } from '../config/index.js';
import type {
  ActiveWorldPlayer,
  CropKind,
  ItemId,
  WorldFarmlandTile,
  WorldPlacedStructure
} from '../models/types.js';
import {
  handleComposterConvertCore,
  handleToggleWallGateCore,
  handleWindmillActionCore
} from './handlers/FarmingStationsHandler.js';
import { snapTileCenter, type WorldRoomContext } from './handlers/roomContext.js';
import { isStrictLandGrassPoint } from './terrain/islandArchipelago.js';

export const WILD_GRASS_BUSH_KIND = 12 as const;

const SEED_TO_CROP: Readonly<Record<string, CropKind>> = {
  wheat_seeds: 'wheat',
  corn_seed: 'corn',
  potato_seed: 'potato'
};

const CROP_TO_HARVEST: Readonly<Record<CropKind, { cropItem: ItemId; seedItem: ItemId; label: string }>> = {
  wheat: { cropItem: 'wheat', seedItem: 'wheat_seeds', label: 'Wheat' },
  corn: { cropItem: 'corn', seedItem: 'corn_seed', label: 'Sweet Corn' },
  potato: { cropItem: 'potato', seedItem: 'potato_seed', label: 'Golden Potato' }
};

export function farmlandKey(gx: number, gy: number): string {
  return `${gx},${gy}`;
}

export function isPickaxeItem(itemId: string | null | undefined): boolean {
  return Boolean(itemId && itemId.includes('pickaxe'));
}

export function isHoeItem(itemId: string | null | undefined): boolean {
  return itemId === 'wooden_hoe' || itemId === 'stone_hoe';
}

export function isBucketItem(itemId: string | null | undefined): boolean {
  return itemId === 'wooden_bucket' || itemId === 'water_bucket';
}

export function isShovelItem(itemId: string | null | undefined): boolean {
  return itemId === 'wooden_shovel' || itemId === 'stone_shovel';
}

export function getCropStageDurationMs(cropType: CropKind): number {
  if (cropType === 'potato') return Math.round(CONFIG.POTATO_GROWTH_MS / 3);
  if (cropType === 'corn') return Math.round(CONFIG.CORN_GROWTH_MS / 3);
  return Math.round(CONFIG.WHEAT_GROWTH_MS / 3);
}

export function isNearIrrigationBuilding(ctx: WorldRoomContext, x: number, y: number): boolean {
  for (const s of ctx.placedStructures.values()) {
    if (s.kind === 'water_wheel' && Math.hypot(x - s.x, y - s.y) <= CONFIG.WATER_WHEEL_IRRIGATE_RADIUS) return true;
    if (s.kind === 'well_water' && Math.hypot(x - s.x, y - s.y) <= CONFIG.WELL_IRRIGATE_RADIUS) return true;
  }
  return false;
}

export function isWaterSourceAtPoint(ctx: WorldRoomContext, x: number, y: number, pad = 28): boolean {
  if (!isStrictLandGrassPoint(x, y, ctx.world.size, -0.02)) return true;
  for (let i = 0; i < ctx.world.ponds.length; i++) {
    const p = ctx.world.ponds[i];
    if (Math.hypot(x - p.x, y - p.y) <= p.radius + pad) return true;
  }
  for (let i = 0; i < ctx.world.lakes.length; i++) {
    const l = ctx.world.lakes[i];
    if (Math.hypot(x - l.x, y - l.y) <= l.outerRadius + pad) return true;
  }
  for (const s of ctx.placedStructures.values()) {
    if (s.kind === 'well_water' && Math.hypot(x - s.x, y - s.y) <= 64 + pad) return true;
    if (s.kind === 'water_wheel' && Math.hypot(x - s.x, y - s.y) <= 86 + pad) return true;
  }
  return false;
}

export function isNearNaturalWater(ctx: WorldRoomContext, x: number, y: number): boolean {
  return isWaterSourceAtPoint(ctx, x, y, CONFIG.SOIL_PASSIVE_WATER_RADIUS);
}

export class FarmingService {
  public readonly tiles: Map<string, WorldFarmlandTile> = new Map();
  private readonly randomSeedCooldownByKey: Map<string, number> = new Map();
  private lastGrowthTickAt = 0;

  public clear(): void {
    this.tiles.clear();
    this.randomSeedCooldownByKey.clear();
    this.lastGrowthTickAt = 0;
  }

  public serializeAll(): WorldFarmlandTile[] {
    return Array.from(this.tiles.values()).map((t) => ({ ...t }));
  }

  public hydrateFromSaved(rawTiles: unknown, bootNow = Date.now()): void {
    this.clear();
    if (!Array.isArray(rawTiles)) return;
    for (const raw of rawTiles) {
      if (!raw || typeof raw !== 'object') continue;
      const r = raw as Partial<WorldFarmlandTile>;
      if (typeof r.gx !== 'number' || typeof r.gy !== 'number') continue;
      const gx = snapTileCenter(r.gx);
      const gy = snapTileCenter(r.gy);
      const key = farmlandKey(gx, gy);
      const cropType: CropKind | null =
        r.cropType === 'wheat' || r.cropType === 'corn' || r.cropType === 'potato'
          ? r.cropType
          : null;
      const stage: 0 | 1 | 2 | 3 | null =
        cropType && typeof r.stage === 'number' && r.stage >= 0 && r.stage <= 3
          ? (Math.floor(r.stage) as 0 | 1 | 2 | 3)
          : null;
      this.tiles.set(key, {
        key,
        gx,
        gy,
        ownerId: String(r.ownerId || ''),
        tribeId: typeof r.tribeId === 'string' && r.tribeId ? r.tribeId : null,
        cropType: stage !== null ? cropType : null,
        stage,
        stageProgressMs: typeof r.stageProgressMs === 'number' && Number.isFinite(r.stageProgressMs)
          ? Math.max(0, r.stageProgressMs)
          : 0,
        wateredUntil: typeof r.wateredUntil === 'number' && Number.isFinite(r.wateredUntil)
          ? r.wateredUntil
          : 0,
        createdAt: typeof r.createdAt === 'number' ? r.createdAt : bootNow
      });
    }
  }

  public purgeByTribe(tribeId: string): boolean {
    let changed = false;
    for (const [k, t] of Array.from(this.tiles.entries())) {
      if (t.tribeId === tribeId) {
        this.tiles.delete(k);
        changed = true;
      }
    }
    return changed;
  }

  public purgeBySoloOwner(ownerId: string): boolean {
    let changed = false;
    for (const [k, t] of Array.from(this.tiles.entries())) {
      if (!t.tribeId && t.ownerId === ownerId) {
        this.tiles.delete(k);
        changed = true;
      }
    }
    return changed;
  }

  /**
   * Reverse protection: blocks placing or moving any structure/chest/wall/totem over existing Farmland Soil.
   */
  public hasFarmlandInRect(cx: number, cy: number, halfW: number, halfH: number): boolean {
    const pad = CONFIG.BUILD_GRID_SIZE * 0.45;
    for (const t of this.tiles.values()) {
      if (Math.abs(t.gx - cx) < halfW + pad && Math.abs(t.gy - cy) < halfH + pad) {
        return true;
      }
    }
    return false;
  }

  /**
   * Strict NO-SOIL-ON-STRUCTURES check: blocks Hoe tilling whenever ANY structure, wall,
   * totem, banner, chest, torch, water, mud, tree, or rock occupies the target 1x1 square.
   */
  public getBlockingObstacleAtTile(ctx: WorldRoomContext, gx: number, gy: number): string | null {
    const tileHalf = CONFIG.BUILD_GRID_SIZE * 0.5;
    if (!isStrictLandGrassPoint(gx, gy, ctx.world.size, 0.015)) return 'water or beach sand';
    if (ctx.world.overlapsWaterOrMud(gx, gy, tileHalf - 6)) return 'water or mud';
    if (ctx.world.overlapsAnySolid(gx, gy, tileHalf - 8)) return 'an obstacle or structure';

    for (const s of ctx.placedStructures.values()) {
      const shw = (s.tilesW * CONFIG.BUILD_GRID_SIZE) * 0.5;
      const shh = (s.tilesH * CONFIG.BUILD_GRID_SIZE) * 0.5;
      if (Math.abs(gx - s.x) < shw + tileHalf - 4 && Math.abs(gy - s.y) < shh + tileHalf - 4) {
        return 'a structure';
      }
    }
    for (const w of ctx.placedWalls.values()) {
      const hw = w.orientation === 'h' ? w.length * 0.5 : w.thickness * 0.5;
      const hh = w.orientation === 'h' ? w.thickness * 0.5 : w.length * 0.5;
      if (Math.abs(gx - w.x) < hw + tileHalf - 4 && Math.abs(gy - w.y) < hh + tileHalf - 4) {
        return 'a wall';
      }
    }
    for (const tot of ctx.placedTotems.values()) {
      if (Math.hypot(gx - tot.x, gy - tot.y) < tot.radius + tileHalf - 2) return 'a Tribe Totem';
    }
    for (const ch of ctx.placedChests.values()) {
      if (Math.hypot(gx - ch.x, gy - ch.y) < ch.radius + tileHalf - 4) return 'a Chest';
    }
    return null;
  }

  private assertTerritoryAndPermission(
    ctx: WorldRoomContext,
    player: ActiveWorldPlayer,
    gx: number,
    gy: number
  ): { ok: true; tribeId: string | null } | { ok: false; error: string } {
    const claims = ctx.totemService.findClaimsForTribe(player.tribeId, ctx.placedTotems.values());
    if (claims.length === 0) {
      return { ok: false, error: 'Farming requires your own Tribe Totem or Pole Banner territory.' };
    }
    if (!ctx.tribeManager.hasBuildPermission(player)) {
      return { ok: false, error: 'Only Tribe builders (Chief, High Chief, or Chieftains) can farm here.' };
    }
    const covering = ctx.totemService.findCoveringTribeClaim(
      player.tribeId,
      gx,
      gy,
      CONFIG.BUILD_GRID_SIZE * 0.45,
      CONFIG.BUILD_GRID_SIZE * 0.45,
      claims
    );
    if (!covering) {
      return { ok: false, error: 'Must farm strictly inside your Tribe Totem or Pole Banner land.' };
    }
    return { ok: true, tribeId: covering.tribeId };
  }

  private grantItemOrDrop(
    ctx: WorldRoomContext,
    player: ActiveWorldPlayer,
    itemId: ItemId,
    count: number,
    gx: number,
    gy: number
  ): void {
    if (count <= 0) return;
    const leftover = ctx.addItemToSlots(player.inventory, player.unlockedSlots, itemId, count);
    if (leftover > 0) {
      ctx.spawnGroundDrop(itemId, leftover, gx, gy, player.x, player.y, false);
    }
  }

  public handleTillWithHoe(
    ctx: WorldRoomContext,
    player: ActiveWorldPlayer,
    rawX: number,
    rawY: number,
    randomRollOverride?: number
  ): { ok: boolean; action?: string; tile?: WorldFarmlandTile; randomSeedDropped?: boolean; error?: string } {
    const held = player.inventory[player.activeSlot];
    if (!held || !isHoeItem(held.itemId)) {
      return { ok: false, error: 'Equip a Wooden Hoe or Stone Hoe to till Farmland Soil.' };
    }
    const now = Date.now();
    const cooldown = held.itemId === 'stone_hoe' ? 340 : 480;
    if (now - (player.lastHoeAt || 0) < cooldown) {
      return { ok: false };
    }

    const gx = snapTileCenter(rawX);
    const gy = snapTileCenter(rawY);
    const maxReach =
      held.itemId === 'stone_hoe' ? CONFIG.STONE_HOE_REACH_RADIUS : CONFIG.WOODEN_HOE_REACH_RADIUS;
    if (Math.hypot(gx - player.x, gy - player.y) > maxReach + 10) {
      return { ok: false, error: `Too far to till (${maxReach}px Hoe reach). Walk closer.` };
    }

    const key = farmlandKey(gx, gy);
    const existing = this.tiles.get(key);
    if (existing) {
      if (existing.stage === 3) {
        return this.handleHarvestTile(ctx, player, gx, gy);
      }
      return { ok: false, error: 'Only a Pickaxe can break existing Farmland Soil.' };
    }

    const perm = this.assertTerritoryAndPermission(ctx, player, gx, gy);
    if (!perm.ok) return perm;

    const blockedBy = this.getBlockingObstacleAtTile(ctx, gx, gy);
    if (blockedBy) {
      return { ok: false, error: `Cannot make Farmland Soil on ${blockedBy}.` };
    }

    if (this.tiles.size >= CONFIG.MAX_WORLD_FARMLAND) {
      return { ok: false, error: 'World farmland limit reached.' };
    }
    let tribeCount = 0;
    for (const t of this.tiles.values()) {
      if ((perm.tribeId && t.tribeId === perm.tribeId) || (!perm.tribeId && t.ownerId === player.id)) {
        tribeCount += 1;
      }
    }
    if (tribeCount >= CONFIG.MAX_FARMLAND_PER_TRIBE) {
      return { ok: false, error: `Maximum ${CONFIG.MAX_FARMLAND_PER_TRIBE} farmland tiles per Tribe.` };
    }

    player.lastHoeAt = now;
    const tile: WorldFarmlandTile = {
      key,
      gx,
      gy,
      ownerId: player.id,
      tribeId: perm.tribeId,
      cropType: null,
      stage: null,
      stageProgressMs: 0,
      wateredUntil: 0,
      createdAt: now
    };
    this.tiles.set(key, tile);

    // 40% chance drop of 1 Random Seed (ONLY Random Seed) with per-tile anti-spam cooldown!
    let randomSeedDropped = false;
    const cdUntil = this.randomSeedCooldownByKey.get(key) || 0;
    if (now >= cdUntil) {
      this.randomSeedCooldownByKey.set(key, now + CONFIG.HOE_RANDOM_SEED_TILE_COOLDOWN_MS);
      const roll = typeof randomRollOverride === 'number' ? randomRollOverride : Math.random();
      if (roll < CONFIG.HOE_RANDOM_SEED_CHANCE) {
        randomSeedDropped = true;
        this.grantItemOrDrop(ctx, player, 'random_seed', 1, gx, gy);
        ctx.syncPlayerInventory(player);
      }
    }

    ctx.syncStandingBaseAutosave(perm.tribeId || player.id, now);
    ctx.markWorldStateDirty();
    ctx.emitRosterEvent({ type: 'FARMLAND_UPDATED', tile });
    if (randomSeedDropped) {
      ctx.emitPlayerEvent(player.id, {
        type: 'ACTION_NOTICE',
        message: 'Tilled Soil! Found +1 Random Seed (40%)',
        x: gx,
        y: gy
      });
    }
    return { ok: true, action: 'soil_tilled', tile, randomSeedDropped };
  }

  public handleBreakSoilWithPickaxe(
    ctx: WorldRoomContext,
    player: ActiveWorldPlayer,
    rawX: number,
    rawY: number
  ): { ok: boolean; action?: string; error?: string } {
    const held = player.inventory[player.activeSlot];
    if (!held || !isPickaxeItem(held.itemId)) {
      return { ok: false, error: 'Only a Pickaxe can break tilled Farmland Soil.' };
    }
    const gx = snapTileCenter(rawX);
    const gy = snapTileCenter(rawY);
    if (Math.hypot(gx - player.x, gy - player.y) > CONFIG.PICKAXE_SOIL_BREAK_RADIUS + 10) {
      return { ok: false, error: 'Walk closer to break Farmland Soil with your Pickaxe.' };
    }
    const key = farmlandKey(gx, gy);
    const existing = this.tiles.get(key);
    if (!existing) {
      return { ok: false, error: 'No tilled Farmland Soil on this square.' };
    }
    const perm = this.assertTerritoryAndPermission(ctx, player, gx, gy);
    if (!perm.ok) return perm;

    // Refund planted Stage 0 seed or ripe Stage 3 harvest so players never lose items unfairly
    let invChanged = false;
    if (existing.cropType && existing.stage === 0) {
      const info = CROP_TO_HARVEST[existing.cropType];
      this.grantItemOrDrop(ctx, player, info.seedItem, 1, gx, gy);
      invChanged = true;
    } else if (existing.cropType && existing.stage === 3) {
      const info = CROP_TO_HARVEST[existing.cropType];
      this.grantItemOrDrop(ctx, player, info.cropItem, 2, gx, gy);
      this.grantItemOrDrop(ctx, player, info.seedItem, 1, gx, gy);
      invChanged = true;
    }

    this.tiles.delete(key);
    if (invChanged) ctx.syncPlayerInventory(player);
    ctx.syncStandingBaseAutosave(perm.tribeId || player.id, Date.now());
    ctx.markWorldStateDirty();
    ctx.emitRosterEvent({ type: 'FARMLAND_REMOVED', key, gx, gy });
    ctx.emitPlayerEvent(player.id, {
      type: 'ACTION_NOTICE',
      message: 'Broke Farmland Soil -> Meadow Grass',
      x: gx,
      y: gy
    });
    return { ok: true, action: 'soil_broken' };
  }

  public handleUseBucket(
    ctx: WorldRoomContext,
    player: ActiveWorldPlayer,
    rawX: number,
    rawY: number
  ): { ok: boolean; action?: string; charges?: number; error?: string } {
    const held = player.inventory[player.activeSlot];
    if (!held || !isBucketItem(held.itemId)) {
      return { ok: false, error: 'Equip a Wooden Bucket or Water Bucket.' };
    }

    // 1. Check scooping water from any water source (Pond, Lake, Ocean shoreline) within BUCKET_REACH_RADIUS
    const clickDist = Math.hypot(rawX - player.x, rawY - player.y);
    if (isWaterSourceAtPoint(ctx, rawX, rawY, 34)) {
      const playerNearWater = isWaterSourceAtPoint(ctx, player.x, player.y, CONFIG.BUCKET_REACH_RADIUS);
      if (!playerNearWater && clickDist > CONFIG.BUCKET_REACH_RADIUS + 20) {
        return { ok: false, error: 'Walk closer to the water edge to fill your Wooden Bucket.' };
      }
      held.itemId = 'water_bucket';
      player.waterBucketCharges = CONFIG.WATER_BUCKET_MAX_CHARGES;
      ctx.syncPlayerInventory(player);
      ctx.emitPlayerEvent(player.id, {
        type: 'ACTION_NOTICE',
        message: `Filled Water Bucket (${CONFIG.WATER_BUCKET_MAX_CHARGES}/${CONFIG.WATER_BUCKET_MAX_CHARGES} pours)`,
        x: Math.round(rawX),
        y: Math.round(rawY)
      });
      return { ok: true, action: 'bucket_filled', charges: player.waterBucketCharges };
    }

    // 2. Pouring water onto tilled Farmland Soil
    const gx = snapTileCenter(rawX);
    const gy = snapTileCenter(rawY);
    if (Math.hypot(gx - player.x, gy - player.y) > CONFIG.BUCKET_REACH_RADIUS + 10) {
      return { ok: false, error: 'Walk closer to pour water onto this soil.' };
    }
    const tile = this.tiles.get(farmlandKey(gx, gy));
    if (!tile) {
      return {
        ok: false,
        error: held.itemId === 'wooden_bucket'
          ? 'Bucket is empty. Click a water source to fill it.'
          : 'Click tilled Farmland Soil or a water source.'
      };
    }
    if (held.itemId !== 'water_bucket') {
      return { ok: false, error: 'Wooden Bucket is empty. Scoop water at a pond, lake, or shoreline.' };
    }
    const now = Date.now();
    if (now < tile.wateredUntil || isNearNaturalWater(ctx, gx, gy) || isNearIrrigationBuilding(ctx, gx, gy)) {
      return { ok: false, error: 'This Farmland Soil is already hydrated.' };
    }

    const currentCharges = Math.max(
      1,
      Math.min(CONFIG.WATER_BUCKET_MAX_CHARGES, player.waterBucketCharges ?? CONFIG.WATER_BUCKET_MAX_CHARGES)
    );
    const remaining = currentCharges - 1;
    player.waterBucketCharges = remaining;
    if (remaining <= 0) {
      held.itemId = 'wooden_bucket';
    }
    tile.wateredUntil = now + CONFIG.SOIL_HYDRATION_DURATION_MS;

    ctx.syncPlayerInventory(player);
    ctx.syncStandingBaseAutosave(tile.tribeId || player.id, now);
    ctx.markWorldStateDirty();
    ctx.emitRosterEvent({ type: 'FARMLAND_UPDATED', tile });
    ctx.emitPlayerEvent(player.id, {
      type: 'ACTION_NOTICE',
      message: remaining > 0
        ? `Hydrated Soil (${remaining}/${CONFIG.WATER_BUCKET_MAX_CHARGES} pours left)`
        : 'Hydrated Soil! Bucket is now empty.',
      x: gx,
      y: gy
    });
    return { ok: true, action: 'soil_watered', charges: remaining };
  }

  public handlePlantSeed(
    ctx: WorldRoomContext,
    player: ActiveWorldPlayer,
    rawX: number,
    rawY: number
  ): { ok: boolean; action?: string; tile?: WorldFarmlandTile; error?: string } {
    const held = player.inventory[player.activeSlot];
    const cropKind = held ? SEED_TO_CROP[held.itemId] : undefined;
    if (!held || !cropKind) {
      return { ok: false, error: 'Equip Wheat Seeds, Corn Seed, or Potato Seed to plant.' };
    }
    const gx = snapTileCenter(rawX);
    const gy = snapTileCenter(rawY);
    if (Math.hypot(gx - player.x, gy - player.y) > CONFIG.FARM_INTERACT_RADIUS + 10) {
      return { ok: false, error: 'Walk closer to plant seeds here.' };
    }
    const tile = this.tiles.get(farmlandKey(gx, gy));
    if (!tile) {
      return { ok: false, error: 'Till the ground with a Hoe first before planting.' };
    }
    if (tile.stage !== null) {
      return { ok: false, error: 'A crop is already growing on this soil.' };
    }
    const perm = this.assertTerritoryAndPermission(ctx, player, gx, gy);
    if (!perm.ok) return perm;

    held.count -= 1;
    if (held.count <= 0) player.inventory[player.activeSlot] = null;

    tile.cropType = cropKind;
    tile.stage = 0;
    tile.stageProgressMs = 0;

    ctx.syncPlayerInventory(player);
    ctx.syncStandingBaseAutosave(perm.tribeId || player.id, Date.now());
    ctx.markWorldStateDirty();
    ctx.emitRosterEvent({ type: 'FARMLAND_UPDATED', tile });
    return { ok: true, action: 'seed_planted', tile };
  }

  public handleDigWithShovel(
    ctx: WorldRoomContext,
    player: ActiveWorldPlayer,
    rawX: number,
    rawY: number
  ): { ok: boolean; action?: string; error?: string } {
    const held = player.inventory[player.activeSlot];
    if (!held || !isShovelItem(held.itemId)) return { ok: false };
    const now = Date.now();
    if (now - (player.lastShovelDigAt || 0) < CONFIG.SHOVEL_CLAY_DIG_COOLDOWN_MS) return { ok: false };
    if (Math.hypot(rawX - player.x, rawY - player.y) > 140) {
      return { ok: false, error: 'Walk closer to dig Clay with your Shovel.' };
    }
    const nearMud = ctx.world.mudPatches.some((m) => Math.hypot(rawX - m.x, rawY - m.y) <= m.radius + 36);
    const nearShore = !isStrictLandGrassPoint(rawX, rawY, ctx.world.size, 0.02);
    if (!nearMud && !nearShore) {
      return { ok: false, error: 'Dig near a Mud Patch or beach shoreline to gather Clay.' };
    }
    player.lastShovelDigAt = now;
    const gain = held.itemId === 'stone_shovel' ? 3 : 2;
    this.grantItemOrDrop(ctx, player, 'clay', gain, Math.round(rawX), Math.round(rawY));
    ctx.syncPlayerInventory(player);
    ctx.emitPlayerEvent(player.id, { type: 'ACTION_NOTICE', message: `Dug +${gain} Clay`, x: Math.round(rawX), y: Math.round(rawY) });
    return { ok: true, action: 'clay_dug' };
  }

  public handleHarvestTile(
    ctx: WorldRoomContext,
    player: ActiveWorldPlayer,
    rawX: number,
    rawY: number
  ): { ok: boolean; action?: string; error?: string } {
    const gx = snapTileCenter(rawX);
    const gy = snapTileCenter(rawY);
    const held = player.inventory[player.activeSlot];
    const maxReach =
      held?.itemId === 'stone_hoe' ? CONFIG.STONE_HOE_REACH_RADIUS : CONFIG.FARM_INTERACT_RADIUS;
    if (Math.hypot(gx - player.x, gy - player.y) > maxReach + 12) {
      return { ok: false, error: 'Walk closer to harvest this crop.' };
    }
    const tile = this.tiles.get(farmlandKey(gx, gy));
    if (!tile || tile.stage !== 3 || !tile.cropType) {
      return { ok: false, error: 'Crop is not ripe yet.' };
    }

    const info = CROP_TO_HARVEST[tile.cropType];
    const stoneBonus = held?.itemId === 'stone_hoe' && Math.random() < 0.35 ? 1 : 0;
    const cropGain = (Math.random() < 0.5 ? 2 : 3) + stoneBonus;
    const seedGain = Math.random() < 0.5 ? 1 : 2;

    tile.cropType = null;
    tile.stage = null;
    tile.stageProgressMs = 0;

    this.grantItemOrDrop(ctx, player, info.cropItem, cropGain, gx, gy);
    this.grantItemOrDrop(ctx, player, info.seedItem, seedGain, gx, gy);
    player.score += 10;

    ctx.syncPlayerInventory(player);
    ctx.syncStandingBaseAutosave(tile.tribeId || player.id, Date.now());
    ctx.markWorldStateDirty();
    ctx.emitRosterEvent({ type: 'FARMLAND_UPDATED', tile });
    ctx.emitPlayerEvent(player.id, {
      type: 'ACTION_NOTICE',
      message: `Harvested +${cropGain} ${info.label} (+${seedGain} Seeds)`,
      x: gx,
      y: gy
    });
    return { ok: true, action: 'crop_harvested' };
  }

  public handleWindmillAction(
    ctx: WorldRoomContext,
    playerId: string,
    structureId: number,
    action: 'load_2' | 'load_3' | 'load_all' | 'collect' | 'collect_flour' | 'set_mode_rice' | 'set_mode_flour'
  ): { ok: boolean; structure?: WorldPlacedStructure; error?: string } {
    return handleWindmillActionCore(ctx, playerId, structureId, action);
  }

  public handleComposterConvert(
    ctx: WorldRoomContext,
    playerId: string,
    structureId: number,
    targetSeed: 'corn_seed' | 'potato_seed',
    convertAll: boolean
  ): { ok: boolean; converted?: number; error?: string } {
    return handleComposterConvertCore(ctx, playerId, structureId, targetSeed, convertAll);
  }

  public handleToggleWallGate(
    ctx: WorldRoomContext,
    playerId: string,
    structureId: number
  ): { ok: boolean; gateOpen?: boolean; error?: string } {
    return handleToggleWallGateCore(ctx, playerId, structureId);
  }

  public step(ctx: WorldRoomContext, now: number): void {
    const windmills: WorldPlacedStructure[] = [];
    const waterWheels: WorldPlacedStructure[] = [];
    const wells: WorldPlacedStructure[] = [];
    for (const s of ctx.placedStructures.values()) {
      if (s.kind === 'water_wheel') { waterWheels.push(s); continue; }
      if (s.kind === 'well_water') { wells.push(s); continue; }
      if (s.kind !== 'windmill') continue;
      windmills.push(s);
      const hopper = s.millHopperWheat || 0;
      const mode = s.millMode === 'flour' ? 'flour' : 'rice';
      const costWheat = mode === 'flour' ? 3 : 2;
      const curOut = mode === 'flour' ? (s.millOutputFlour || 0) : (s.millOutputRice || 0);
      const gainOut = mode === 'flour' ? 1 : 3;
      if (hopper >= costWheat && curOut + gainOut <= CONFIG.WINDMILL_MAX_OUTPUT) {
        if (!s.millNextBatchAt) {
          s.millNextBatchAt = now + CONFIG.WINDMILL_BATCH_MS;
        } else if (now >= s.millNextBatchAt) {
          s.millHopperWheat = hopper - costWheat;
          if (mode === 'flour') s.millOutputFlour = curOut + gainOut;
          else s.millOutputRice = curOut + gainOut;
          const nextOut = mode === 'flour' ? (s.millOutputFlour || 0) : (s.millOutputRice || 0);
          s.millNextBatchAt =
            s.millHopperWheat >= costWheat && nextOut + gainOut <= CONFIG.WINDMILL_MAX_OUTPUT
              ? now + CONFIG.WINDMILL_BATCH_MS
              : 0;
          ctx.markWorldStateDirty();
          ctx.emitRosterEvent({ type: 'STRUCTURE_UPDATED', structure: s });
        }
      } else if (s.millNextBatchAt) {
        s.millNextBatchAt = 0;
      }
    }

    if (this.lastGrowthTickAt === 0) { this.lastGrowthTickAt = now; return; }
    const elapsedMs = now - this.lastGrowthTickAt;
    if (elapsedMs < 1000) return;
    this.lastGrowthTickAt = now;

    const dirtyKeys = new Set<string>();
    for (const tile of this.tiles.values()) {
      if (tile.stage === null || tile.stage >= 3 || !tile.cropType) continue;
      let hydrated = now < tile.wateredUntil || isNearNaturalWater(ctx, tile.gx, tile.gy);
      if (!hydrated) {
        for (let i = 0; i < waterWheels.length; i++) {
          if (Math.hypot(tile.gx - waterWheels[i].x, tile.gy - waterWheels[i].y) <= CONFIG.WATER_WHEEL_IRRIGATE_RADIUS) {
            hydrated = true; break;
          }
        }
      }
      if (!hydrated) {
        for (let i = 0; i < wells.length; i++) {
          if (Math.hypot(tile.gx - wells[i].x, tile.gy - wells[i].y) <= CONFIG.WELL_IRRIGATE_RADIUS) {
            hydrated = true; break;
          }
        }
      }
      if (!hydrated) continue; // Strict water requirement: dry soil NEVER grows!

      let millMul = 1.0;
      for (let i = 0; i < windmills.length; i++) {
        if (Math.hypot(tile.gx - windmills[i].x, tile.gy - windmills[i].y) <= CONFIG.WINDMILL_AURA_RADIUS) {
          millMul = 1.25; break;
        }
      }
      tile.stageProgressMs += elapsedMs * millMul;
      if (tile.stageProgressMs >= getCropStageDurationMs(tile.cropType)) {
        tile.stageProgressMs = 0;
        tile.stage = Math.min(3, tile.stage + 1) as 0 | 1 | 2 | 3;
        dirtyKeys.add(tile.tribeId || tile.ownerId);
        ctx.emitRosterEvent({ type: 'FARMLAND_UPDATED', tile });
      }
    }
    if (dirtyKeys.size > 0) {
      for (const k of dirtyKeys) ctx.syncStandingBaseAutosave(k, now);
      ctx.markWorldStateDirty();
    }
  }
}
