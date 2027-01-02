import { CONFIG } from '../../../config/index.js';
import { getItemDef } from '../../../data/items/index.js';
import {
  getStructurePlacementSpec,
  isMultiTileStructureKind
} from './StructurePlacementMeta.js';
import {
  clearTerritoryResourcesBatchCore,
  type ClearFootprintBox,
  type ClearFootprintCircle
} from './TerritoryResourceBatchHelper.js';
import { deployFloorTilesFromBlueprintCore, getEffectiveStructureTiles } from './BenchAndFloorHandler.js';
import { getWallDefaultMaxHp, getWallDefaultThickness, registerWallCollidersBatchCore } from './StructuralWallHelper.js';
import { recomputeAndSyncStructuralBuildingsCore } from './StructuralBuildingDamageHandler.js';
import { collectRoofAgesForTotem, restoreRoofAgesAfterDeploy } from '../../roofAgingHelper.js';
import type {
  InventorySlotItem,
  RotationQuarter,
  WorldFarmlandTile,
  WorldPlacedChest,
  WorldPlacedObsidianSpire,
  WorldPlacedStructure,
  WorldPlacedTorch,
  WorldPlacedTotem,
  WorldPlacedWall
} from '../../../models/types.js';
import {
  OBSIDIAN_SPIRE_HALF_EXTENT,
  OBSIDIAN_SPIRE_MAX_HP,
  OBSIDIAN_SPIRE_MAX_PER_ADMIN
} from '../../../models/obsidianSpireTypes.js';
import {
  findActiveCollapseZoneForPlayer,
  findTerritoryObstructionCore,
  syncTribeBlueprintToOnlineMembers
} from './TotemLifecycleHandler.js';
import { farmlandKey } from '../../FarmingService.js';
import { clampSlotDurability } from '../player/ToolDurabilityHelper.js';
import { snapGridLine, snapTileCenter, type WorldRoomContext } from '../roomContext.js';

export function handleSaveBlueprintBuildCore(
  _ctx: WorldRoomContext,
  _playerId: string
): { ok: boolean; error?: string } {
  return {
    ok: false,
    error:
      'Save & Pack is automatic: your Tribe Base autosaves into the Tribe Totem when all members go offline for 15 minutes.'
  };
}

export function handleLoadBlueprintBuildCore(
  ctx: WorldRoomContext,
  playerId: string,
  targetX: number,
  targetY: number,
  opts?: { verifiedSpireOwners?: ReadonlySet<string> }
): { ok: boolean; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return { ok: false, error: 'Player not available.' };
  if (!Number.isFinite(targetX) || !Number.isFinite(targetY)) {
    return { ok: false, error: 'Invalid deployment coordinates.' };
  }
  if ((player.worldLayer || 'surface') !== 'surface') {
    return { ok: false, error: 'Return to the surface before loading a Tribe Base.' };
  }

  if (!player.tribeId) {
    return { ok: false, error: 'Join or create a Tribe first to deploy a Tribe Base.' };
  }
  const tribe = ctx.getTribeSummaries().find((t) => t.id === player.tribeId);
  if (!tribe || !ctx.tribeManager.hasBuildPermission(player)) {
    return {
      ok: false,
      error: 'Only the Chief, High Chief, or Chieftains can load the Tribe Base.'
    };
  }

  const now = Date.now();
  if (
    ctx.totemService.findTotemForTribe(player.tribeId, ctx.placedTotems.values()) ||
    ctx.totemService.findTotemForOwner(player.id, ctx.placedTotems.values())
  ) {
    return { ok: false, error: 'Your Tribe Base is already placed on this server.' };
  }
  if (findActiveCollapseZoneForPlayer(ctx, player, now)) {
    return {
      ok: false,
      error: `Your Tribe Totem was broken! Place a replacement Totem inside your ${CONFIG.TOTEM_SIZE_TILES}x${CONFIG.TOTEM_SIZE_TILES} territory first.`
    };
  }

  if (ctx.tribeManager.isPrimaryChief(player.id, player.tribeId)) {
    ctx.blueprintService.migrateLegacyOwnerToTribe(player.id, player.tribeId);
  }
  const slot = ctx.blueprintService.getSlot(player.tribeId);
  if (!slot) {
    return { ok: false, error: 'No saved Tribe Base available in your Tribe Totem.' };
  }
  if (now < player.combatUntil) {
    return { ok: false, error: 'Cannot deploy a saved base during Combat Mode.' };
  }
  const cooldownRem = ctx.blueprintService.getDeployCooldownRemainingMs(player.tribeId, now);
  if (cooldownRem > 0) {
    const totalSec = Math.ceil(cooldownRem / 1000);
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return {
      ok: false,
      error: `Load Base cooldown active (${mins}m ${secs}s remaining).`
    };
  }

  const cx = snapGridLine(targetX);
  const cy = snapGridLine(targetY);
  const deploySizeTiles = CONFIG.TOTEM_SIZE_TILES;
  const halfPx = (deploySizeTiles * CONFIG.BUILD_GRID_SIZE) / 2;

  if (
    cx - halfPx < 128 ||
    cx + halfPx > ctx.world.size - 128 ||
    cy - halfPx < 128 ||
    cy + halfPx > ctx.world.size - 128
  ) {
    return { ok: false, error: 'Target land is too close to the world border.' };
  }

  if (
    ctx.totemService.doesClaimOverlapOtherTotem(
      cx,
      cy,
      deploySizeTiles,
      ctx.placedTotems.values()
    )
  ) {
    return { ok: false, error: 'Target land overlaps another Tribe Totem territory.' };
  }

  const safeR = CONFIG.BLUEPRINT_ENEMY_SAFE_RADIUS;
  for (const other of ctx.playersById.values()) {
    if (other.isDead || other.skyWalk || other.id === player.id) continue;
    if ((other.worldLayer || 'surface') !== 'surface') continue;
    if (player.tribeId && other.tribeId === player.tribeId) continue;
    const nx = Math.max(cx - halfPx, Math.min(other.x, cx + halfPx));
    const ny = Math.max(cy - halfPx, Math.min(other.y, cy + halfPx));
    if (Math.hypot(other.x - nx, other.y - ny) < safeR) {
      return { ok: false, error: 'Cannot deploy saved base near enemy players.' };
    }
  }

  const obstruction = findTerritoryObstructionCore(ctx, cx, cy, halfPx);
  if (obstruction) {
    if (obstruction === 'tallgrass') {
      return { ok: false, error: 'Cannot load build on tallgrass fields.' };
    }
    if (obstruction === 'a Cave Entrance' || obstruction === 'a Ruined Mineshaft') {
      return { ok: false, error: `Cannot load build over ${obstruction}.` };
    }
    return {
      ok: false,
      error: `Cannot load build: clear all ${obstruction} inside the ${deploySizeTiles}x${deploySizeTiles} territory first.`
    };
  }
  if (Math.hypot(cx - player.x, cy - player.y) > halfPx + 260) {
    return { ok: false, error: 'Walk closer to the target area to deploy your Tribe Base.' };
  }

  const consumed = ctx.blueprintService.consumeSlot(player.tribeId, true);
  if (!consumed) return { ok: false, error: 'Blueprint slot unavailable.' };

  player.lastBlueprintDeployAt = now;
  player.hasLoadedBaseThisSession = true;
  ctx.blueprintService.recordDeployTimestamp(player.tribeId, now, true);

  const clearBoxes: ClearFootprintBox[] = [];
  const clearCircles: ClearFootprintCircle[] = [];

  const totemX = cx + (typeof consumed.totemDx === 'number' ? consumed.totemDx : 0);
  const totemY = cy + (typeof consumed.totemDy === 'number' ? consumed.totemDy : 0);
  clearCircles.push({ cx: totemX, cy: totemY, radius: CONFIG.TOTEM_RADIUS + 8 });
  const totem: WorldPlacedTotem = {
    id: ctx.nextTotemId(),
    tribeId: tribe.id,
    tribeTag: tribe.tag,
    tribeName: tribe.name,
    ownerId: tribe.leaderId,
    x: totemX,
    y: totemY,
    claimX: cx,
    claimY: cy,
    radius: CONFIG.TOTEM_RADIUS,
    level: 1,
    sizeTiles: CONFIG.TOTEM_SIZE_TILES,
    hp: typeof consumed.totemHp === 'number' && consumed.totemHp > 0 ? Math.min(CONFIG.TOTEM_MAX_HP, Math.round(consumed.totemHp)) : CONFIG.TOTEM_MAX_HP,
    maxHp: CONFIG.TOTEM_MAX_HP,
    huntCounts: { ...consumed.huntCounts },
    createdAt: now,
    lastDamagedAt: 0
  };
  ctx.placedTotems.set(totem.id, totem);
  ctx.world.addSolidCollider({
    kind: 'totem',
    id: totem.id,
    x: totem.x,
    y: totem.y,
    radius: totem.radius
  });
  const serializedTotem = ctx.totemService.serializeTotem(totem);
  const deployedWalls: WorldPlacedWall[] = [];
  const deployedStructures: WorldPlacedStructure[] = [];
  const deployedChestEntities: WorldPlacedChest[] = [];
  const deployedChests: Array<{
    id: number;
    x: number;
    y: number;
    radius: number;
    variant?: 'chest' | 'barrel';
    rotationQuarter?: RotationQuarter;
    ownerId: string;
    ownerTribeId: string | null;
    signItemId: string | null;
  }> = [];
  const deployedTorches: WorldPlacedTorch[] = [];
  const deployedFarmland: WorldFarmlandTile[] = [];
  const deployedSpires: WorldPlacedObsidianSpire[] = [];

  for (const w of consumed.walls) {
    const wLen = typeof w.length === 'number' && w.length > 0 ? w.length : CONFIG.WALL_LENGTH;
    const tier =
      w.wallTier === 'stone' || w.wallTier === 'build' || w.wallTier === 'build_door'
        ? w.wallTier
        : undefined;
    const wMaxHp = getWallDefaultMaxHp(tier, wLen);
    const wThick = getWallDefaultThickness(tier);
    const halfW = w.orientation === 'h' ? wLen / 2 : wThick / 2;
    const halfH = w.orientation === 'h' ? wThick / 2 : wLen / 2;
    const initHp = typeof w.hp === 'number' && w.hp > 0 ? Math.min(wMaxHp, Math.round(w.hp)) : wMaxHp;
    const wall: WorldPlacedWall = {
      id: ctx.nextWallId(),
      x: cx + w.dx,
      y: cy + w.dy,
      orientation: w.orientation,
      ...(tier ? { wallTier: tier } : {}),
      ...(tier === 'build_door' ? { doorOpen: Boolean(w.doorOpen) } : {}),
      length: wLen,
      thickness: wThick,
      hp: initHp,
      maxHp: wMaxHp,
      ...(typeof w.hpRatio === 'number' && Number.isFinite(w.hpRatio)
        ? { hpRatio: Math.max(0.01, Math.min(1, w.hpRatio)) }
        : { hpRatio: wMaxHp > 0 ? initHp / wMaxHp : 1 }),
      ownerId: tribe.leaderId,
      tribeId: tribe.id,
      createdAt: now,
      lastDamagedAt: 0
    };
    clearBoxes.push({ cx: wall.x, cy: wall.y, halfW: halfW + 4, halfH: halfH + 4 });
    ctx.placedWalls.set(wall.id, wall);
    deployedWalls.push(wall);
  }
  registerWallCollidersBatchCore(ctx, deployedWalls);

  for (const s of consumed.structures) {
    if (!isMultiTileStructureKind(String(s.kind))) continue;
    const spec = getStructurePlacementSpec(s.kind);
    const rot = spec.rotatable ? s.rotationQuarter : 0;
    const eff = getEffectiveStructureTiles(spec.tilesW, spec.tilesH, rot);
    const structure: WorldPlacedStructure = {
      id: ctx.nextStructureId(),
      kind: s.kind,
      x: cx + s.dx,
      y: cy + s.dy,
      tilesW: eff.tilesW,
      tilesH: eff.tilesH,
      rotationQuarter: rot,
      hp: typeof s.hp === 'number' && s.hp > 0 ? Math.min(spec.maxHp, Math.round(s.hp)) : spec.maxHp,
      maxHp: spec.maxHp,
      ownerId: tribe.leaderId,
      tribeId: tribe.id,
      createdAt: now,
      lastDamagedAt: 0,
      ...(spec.isFuelBurner ? { litUntil: 0 } : {}),
      ...(s.kind === 'furnace' ? { furnaceOreCount: 0, furnaceIngotCount: 0, furnaceNextBatchAt: 0 } : {}),
      ...(spec.isWindmill ? { millHopperWheat: 0, millOutputRice: 0, millOutputFlour: 0, millMode: 'rice', millNextBatchAt: 0 } : {})
    };
    clearBoxes.push({
      cx: structure.x,
      cy: structure.y,
      halfW: (eff.tilesW * CONFIG.BUILD_GRID_SIZE) / 2,
      halfH: (eff.tilesH * CONFIG.BUILD_GRID_SIZE) / 2
    });
    ctx.placedStructures.set(structure.id, structure);
    ctx.registerStructureColliders(structure);
    deployedStructures.push(structure);
  }

  for (const c of consumed.chests) {
    const restoredSlots: Array<InventorySlotItem | null> = Array(CONFIG.CHEST_SLOTS).fill(null);
    if (Array.isArray(c.items)) {
      for (const entry of c.items) {
        if (!Array.isArray(entry) || entry.length < 3) continue;
        const [slotIdx, itemId, count, rawDur] = entry;
        if (
          typeof slotIdx !== 'number' ||
          !Number.isInteger(slotIdx) ||
          slotIdx < 0 ||
          slotIdx >= CONFIG.CHEST_SLOTS
        ) {
          continue;
        }
        if (typeof itemId !== 'string' || itemId === 'tribe_totem') continue;
        const def = getItemDef(itemId);
        if (!def || def.deprecated) continue;
        if (typeof count !== 'number' || !Number.isFinite(count) || count <= 0) continue;
        const restoredDur = typeof rawDur === 'number' ? clampSlotDurability(def.id, rawDur) : undefined;
        restoredSlots[slotIdx] = {
          itemId: def.id,
          count: Math.min(def.maxStack, Math.floor(count)),
          ...(restoredDur !== undefined ? { durability: restoredDur } : {})
        };
      }
    }
    const chest: WorldPlacedChest = {
      id: ctx.nextChestId(),
      x: cx + c.dx,
      y: cy + c.dy,
      radius: 25,
      ...(c.variant === 'barrel'
        ? {
            variant: 'barrel' as const,
            rotationQuarter: ((Number(c.rotationQuarter) || 0) & 3) as RotationQuarter
          }
        : {}),
      ownerId: tribe.leaderId,
      ownerTribeId: tribe.id,
      signItemId: (() => {
        const sDef = typeof c.signItemId === 'string' ? getItemDef(c.signItemId) : undefined;
        return sDef && !sDef.deprecated ? sDef.id : null;
      })(),
      slots: restoredSlots,
      createdAt: now
    };
    clearCircles.push({ cx: chest.x, cy: chest.y, radius: chest.radius + 6 });
    ctx.placedChests.set(chest.id, chest);
    ctx.world.addSolidCollider({
      kind: 'chest',
      id: chest.id,
      x: chest.x,
      y: chest.y,
      radius: chest.radius
    });
    deployedChestEntities.push(chest);
    deployedChests.push({
      id: chest.id,
      x: chest.x,
      y: chest.y,
      radius: chest.radius,
      ...(chest.variant ? { variant: chest.variant } : {}),
      ...(typeof chest.rotationQuarter === 'number' ? { rotationQuarter: chest.rotationQuarter } : {}),
      ownerId: chest.ownerId,
      ownerTribeId: chest.ownerTribeId,
      signItemId: chest.signItemId ?? null
    });
  }

  for (const t of consumed.torches) {
    const torch: WorldPlacedTorch = {
      id: ctx.nextTorchId(),
      x: cx + t.dx,
      y: cy + t.dy,
      orientation: t.orientation === 'v' ? 'v' : 'h',
      ownerId: tribe.leaderId,
      ownerTribeId: tribe.id,
      createdAt: now
    };
    clearCircles.push({ cx: torch.x, cy: torch.y, radius: 18 });
    ctx.placedTorches.set(torch.id, torch);
    deployedTorches.push(torch);
  }

  const activeBanners = Array.from(ctx.placedTotems.values()).filter(
    (tm) => tm.kind === 'banner' && tm.tribeId === tribe.id
  );
  const removedFarmlandKeys = ctx.farmingService.purgeOrphanedKeysByTribe(tribe.id, (gx, gy) =>
    activeBanners.some((b) => ctx.totemService.isPointInsideTotem(b, gx, gy, -4))
  );
  const hasSavedFarmland = Array.isArray(consumed.farmland) && consumed.farmland.length > 0;
  if (hasSavedFarmland) {
    const dayNum = ctx.getDayCycleSnapshot().dayNumber;
    const tileHalf = CONFIG.BUILD_GRID_SIZE / 2;
    for (const f of consumed.farmland!) {
      const gx = snapTileCenter(cx + f.dx);
      const gy = snapTileCenter(cy + f.dy);
      clearBoxes.push({ cx: gx, cy: gy, halfW: tileHalf, halfH: tileHalf });
      const key = farmlandKey(gx, gy);
      const cropType = f.cropType === 'wheat' || f.cropType === 'corn' || f.cropType === 'potato' ? f.cropType : null;
      const stage = cropType && typeof f.stage === 'number' && f.stage >= 0 && f.stage <= 3 ? (Math.floor(f.stage) as 0 | 1 | 2 | 3) : null;
      const wateredRem = typeof f.wateredRemainingMs === 'number' && f.wateredRemainingMs > 0 ? f.wateredRemainingMs : 0;
      const farmTile: WorldFarmlandTile = {
        key,
        gx,
        gy,
        ownerId: tribe.leaderId,
        tribeId: tribe.id,
        cropType: stage !== null ? cropType : null,
        stage,
        stageProgressMs: typeof f.stageProgressMs === 'number' && f.stageProgressMs > 0 ? f.stageProgressMs : 0,
        daysGrown: typeof f.daysGrown === 'number' && f.daysGrown > 0 ? Math.floor(f.daysGrown) : 0,
        wateredDay: wateredRem > 0 ? dayNum : 0,
        wateredUntil: wateredRem > 0 ? now + wateredRem : 0,
        createdAt: now
      };
      ctx.farmingService.tiles.set(key, farmTile);
      deployedFarmland.push(farmTile);
    }
  }
  const deployedFloorTiles = deployFloorTilesFromBlueprintCore(ctx, tribe, cx, cy, consumed.floorTiles, now, {
    skipSync: true
  });
  if (deployedFloorTiles.length > 0) {
    const tileHalf = CONFIG.BUILD_GRID_SIZE / 2;
    for (let i = 0; i < deployedFloorTiles.length; i++) {
      clearBoxes.push({ cx: deployedFloorTiles[i].gx, cy: deployedFloorTiles[i].gy, halfW: tileHalf, halfH: tileHalf });
    }
  }

  if (Array.isArray(consumed.obsidianSpires) && consumed.obsidianSpires.length > 0) {
    for (const sp of consumed.obsidianSpires) {
      const variant = sp.variant === 'electric' ? 'electric' : 'magma';
      const ownerId = typeof sp.ownerId === 'string' && sp.ownerId ? sp.ownerId : tribe.leaderId;
      if (opts?.verifiedSpireOwners && !opts.verifiedSpireOwners.has(`${ownerId}:${variant}`)) {
        continue;
      }
      if (ctx.adminObsidianSpireService.countPlacedForOwner(ctx, ownerId, variant) >= OBSIDIAN_SPIRE_MAX_PER_ADMIN) {
        continue;
      }
      const sx = snapGridLine(cx + sp.dx);
      const sy = snapGridLine(cy + sp.dy);
      if (!ctx.adminObsidianSpireService.canPlaceSpireAt(ctx, sx, sy, { ignoreObstacles: true }).ok) {
        continue;
      }
      clearBoxes.push({ cx: sx, cy: sy, halfW: OBSIDIAN_SPIRE_HALF_EXTENT, halfH: OBSIDIAN_SPIRE_HALF_EXTENT });
      const spire: WorldPlacedObsidianSpire = {
        id: ctx.adminObsidianSpireService.nextSpireId(),
        variant,
        x: sx,
        y: sy,
        hp:
          typeof sp.hp === 'number' && sp.hp > 0
            ? Math.min(OBSIDIAN_SPIRE_MAX_HP, Math.round(sp.hp))
            : OBSIDIAN_SPIRE_MAX_HP,
        maxHp: OBSIDIAN_SPIRE_MAX_HP,
        ownerId,
        ownerUsername: typeof sp.ownerUsername === 'string' && sp.ownerUsername ? sp.ownerUsername : tribe.leaderName,
        tribeId: tribe.id,
        tribeTag: tribe.tag,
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
      deployedSpires.push(spire);
      if (ctx.adminObsidianSpireService.getAdminBlueprintCount(ownerId, variant) > 0) {
        ctx.adminObsidianSpireService.grantAdminBlueprint(ctx, ownerId, variant);
      }
      ctx.emitRosterEvent({
        type: 'SPIRE_PLACED',
        spire: ctx.adminObsidianSpireService.serializeSpire(spire, now)
      });
    }
  }

  // Single-pass natural resource clear + ONE batched WORLD_RESOURCES_CLEARED broadcast
  clearTerritoryResourcesBatchCore(ctx, {
    claimCx: cx,
    claimCy: cy,
    claimHalfPx: halfPx,
    clearWildGrass: true,
    clearRainforestBushes: true,
    boxes: clearBoxes,
    circles: clearCircles,
    now
  });

  ctx.animalService.expelFromPlayerBaseRect(cx, cy, halfPx, ctx.placedTotems, ctx.placedStructures);
  ctx.markWorldStateDirty();

  ctx.emitRosterEvent({
    type: 'BLUEPRINT_BASE_DEPLOYED',
    totem: serializedTotem,
    walls: deployedWalls,
    structures: deployedStructures,
    chests: deployedChests,
    torches: deployedTorches,
    ...(deployedFloorTiles.length > 0 ? { floorTiles: deployedFloorTiles } : {}),
    ...(deployedFarmland.length > 0 ? { farmland: deployedFarmland } : {}),
    ...(removedFarmlandKeys.length > 0 ? { removedFarmlandKeys } : {})
  });
  recomputeAndSyncStructuralBuildingsCore(ctx, { suppressCollapseVfx: true });
  restoreRoofAgesAfterDeploy(ctx, cx, cy, consumed.roofAges);

  // Directly save standing base from already-constructed arrays (zero full-world rescan, 1 vault flush!)
  ctx.blueprintService.saveSlot({
    ownerId: tribe.id,
    totem,
    walls: deployedWalls,
    structures: deployedStructures,
    chests: deployedChestEntities,
    torches: deployedTorches,
    farmland: deployedFarmland,
    floorTiles: deployedFloorTiles,
    obsidianSpires: deployedSpires,
    roofAges: collectRoofAgesForTotem(ctx, totem),
    now
  });
  syncTribeBlueprintToOnlineMembers(ctx, tribe.id);
  ctx.emitPlayerEvent(player.id, {
    type: 'ACTION_NOTICE',
    message: `Deployed Tribe Base (${CONFIG.TOTEM_SIZE_TILES}x${CONFIG.TOTEM_SIZE_TILES}) with Chest loot restored!`,
    x: cx,
    y: cy
  });
  return { ok: true };
}
