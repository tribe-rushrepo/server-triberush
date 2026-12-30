import type { SupabaseClient } from '@supabase/supabase-js';
import { CONFIG } from '../config/index.js';
import { getItemDef } from '../data/items/index.js';
import type {
  BrokenTotemCollapseZone, CompletedBuildingStructure, InventorySlotItem, ItemId, RotationQuarter, StructureKind,
  WallOrientation, WorldFloorTile, WorldGroundDrop, WorldPirateBoat, WorldPlacedChest, WorldPlacedStructure,
  WorldPlacedTorch, WorldPlacedTotem, WorldPlacedWall
} from '../models/types.js';
import { getWallDefaultMaxHp, getWallDefaultThickness } from '../world/handlers/building/StructuralWallHelper.js';
import { hydrateFloorTilesCore } from '../world/handlers/building/BenchAndFloorHandler.js';
import { clampSlotDurability, migrateLegacyItemId, type EncodedSlotTuple } from '../world/handlers/player/ToolDurabilityHelper.js';
import {
  clearOverlappingNaturalNodesForHydratedBase,
  decodeChestSlots,
  encodeChestSlots,
  registerHydratedWorldColliders
} from './worldHydrationCleanupHelper.js';
import {
  computeBackoffDelayMs,
  createDefaultWorldSupabaseClient,
  DEFAULT_DIRTY_DEBOUNCE_MS,
  executeWorldStateUpsert,
  IDLE_CHECKPOINT_MS,
  PERIODIC_CHECK_MS,
  SLOW_WRITE_WARN_MS
} from './worldPersistenceSyncHelper.js';
import { migrateLegacyArchipelagoPoint } from '../world/terrain/islandArchipelago.js';
import { hydrateObsidianSpiresFromPersistence, serializeObsidianSpiresForPersistence, type PersistedObsidianSpireRecord } from '../world/obsidianSpireCombatHelper.js';
import type { PersistedTribeRecord } from '../world/TribeManager.js';
import type { WorldRoom } from '../world/WorldRoom.js';

export interface PersistedChestRecord {
  id: number; x: number; y: number; radius: number; variant?: 'chest' | 'barrel';
  rotationQuarter?: RotationQuarter;
  ownerId: string; ownerTribeId: string | null; signItemId?: ItemId | null;
  items: EncodedSlotTuple[]; createdAt: number;
}

import { getStructurePlacementSpec, isMultiTileStructureKind } from '../world/handlers/building/StructurePlacementMeta.js';
import type { WorldFarmlandTile } from '../models/types.js';

export interface PersistedWorldStateJson {
  __v: 1;
  savedAt: number;
  worldSize?: number;
  counters: {
    dropIdSeq: number; chestIdSeq: number; torchIdSeq: number;
    wallIdSeq: number; totemIdSeq: number; structureIdSeq: number; floorTileIdSeq?: number; boatIdSeq?: number;
  };
  tribesState: { nextTribeNum: number; tribes: PersistedTribeRecord[]; };
  offlineSoloOwners: Array<[string, number]>;
  totems: WorldPlacedTotem[];
  brokenTotemZones?: BrokenTotemCollapseZone[];
  walls: WorldPlacedWall[];
  structures: WorldPlacedStructure[];
  chests: PersistedChestRecord[];
  torches: WorldPlacedTorch[];
  drops: WorldGroundDrop[];
  boats?: WorldPirateBoat[];
  farmland?: WorldFarmlandTile[];
  floorTiles?: WorldFloorTile[];
  structuralBuildings?: CompletedBuildingStructure[];
  storedBuildHps?: Record<string, Record<string, number[]>>;
  obsidianSpires?: PersistedObsidianSpireRecord[];
}

export interface PersistedWorldRow {
  region_id: string;
  world_seed: number;
  day_number: number;
  tick_accumulator: number;
  state_json: PersistedWorldStateJson;
  updated_at?: string;
}

export function serializeWorldRoom(
  room: WorldRoom,
  regionId: string = CONFIG.REGION_ID,
  now: number = Date.now()
): PersistedWorldRow {
  const meta = room.getPersistenceMeta();
  const isNpcTag = (tid: string | null | undefined): boolean => Boolean(tid && tid.startsWith('npc_tribe_'));
  const chests: PersistedChestRecord[] = [];
  for (const c of room.placedChests.values()) {
    if (isNpcTag(c.ownerTribeId)) continue;
    chests.push({
      id: c.id, x: c.x, y: c.y, radius: c.radius,
      ...(c.variant ? { variant: c.variant } : {}),
      ...(typeof c.rotationQuarter === 'number' ? { rotationQuarter: c.rotationQuarter } : {}),
      ownerId: c.ownerId, ownerTribeId: c.ownerTribeId,
      ...(c.signItemId ? { signItemId: c.signItemId } : {}),
      items: encodeChestSlots(c.slots), createdAt: c.createdAt
    });
  }

  const drops: WorldGroundDrop[] = [];
  for (const d of room.groundDrops.values()) {
    if (now - d.spawnedAt < CONFIG.GROUND_DROP_TTL_MS) {
      drops.push({ ...d });
    }
  }

  return {
    region_id: regionId,
    world_seed: room.world.seed,
    day_number: meta.dayNumber,
    tick_accumulator: Math.round(meta.tickAccumulator * 100) / 100,
    state_json: {
      __v: 1,
      savedAt: now,
      worldSize: room.world.size,
      counters: { ...meta.counters },
      tribesState: room.tribeManager.exportPersistedState((tribeId) => ({
        vaultSlot: room.blueprintService.getSlot(tribeId),
        storedBuilds: room.blueprintService.getStoredBuilds(tribeId),
        lastDeployAt: room.blueprintService.getLastDeployTimestamp(tribeId)
      })),
      offlineSoloOwners: Array.from(meta.offlineSoloOwners.entries()),
      totems: Array.from(room.placedTotems.values()).filter((t) => !t.isNpcTribe).map((t) => ({
        ...t,
        huntCounts: { ...t.huntCounts }
      })),
      brokenTotemZones: Array.from(room.brokenTotemZones.values()).map((z) => ({ ...z })),
      walls: Array.from(room.placedWalls.values()).filter((w) => !isNpcTag(w.tribeId)).map((w) => ({ ...w })),
      structures: Array.from(room.placedStructures.values()).filter((s) => !isNpcTag(s.tribeId)).map((s) => ({ ...s })),
      chests,
      torches: Array.from(room.placedTorches.values()).filter((t) => !isNpcTag(t.ownerTribeId)).map((t) => ({ ...t })),
      drops,
      farmland: room.farmingService.serializeAll(),
      floorTiles: Array.from(room.placedFloorTiles.values()).filter((ft) => !isNpcTag(ft.tribeId)).map((ft) => ({ ...ft })),
      structuralBuildings: room.structuralRoofEngine.serializeAll().filter((b) => !isNpcTag(b.tribeId)),
      storedBuildHps: room.blueprintService.exportAllStoredBuildHps(),
      obsidianSpires: serializeObsidianSpiresForPersistence(room),
      boats: Array.from(room.placedBoats.values()).map((b) => ({
        ...b,
        helmPlayerId: null,
        helmShortId: 0,
        speed: 0,
        angularVel: 0
      }))
    }
  };
}

export function hydrateWorldRoomFromRow(
  room: WorldRoom,
  row: PersistedWorldRow,
  bootNow: number = Date.now()
): void {
  const seed = Number(row.world_seed);
  const validSeed = Number.isFinite(seed) && seed > 0 ? Math.floor(seed) : room.world.seed;
  const state = (row.state_json || {}) as Partial<PersistedWorldStateJson>;
  const hasPersistedDrops = Array.isArray(state.drops) && state.drops.length > 0;
  room.resetWorldToDayOne(validSeed, { skipMarkDirty: true, skipSeashells: hasPersistedDrops });
  const shiftPt = (px: number, py: number) =>
    migrateLegacyArchipelagoPoint(state.worldSize, room.world.size, px, py);
  room.tribeManager.importPersistedState(
    state.tribesState,
    bootNow,
    (tribeId, slot, lastDeployAt, storedBuilds) => {
      room.blueprintService.hydrateOwnerState(tribeId, slot, lastDeployAt, storedBuilds);
    }
  );
  room.blueprintService.hydrateAllStoredBuildHps(state.storedBuildHps);

  let maxTotemId = 0;
  if (Array.isArray(state.totems)) {
    for (const raw of state.totems) {
      if (!raw || typeof raw.id !== 'number') continue;
      const tribeId = typeof raw.tribeId === 'string' && raw.tribeId ? raw.tribeId : null;
      const dormantOwnerId =
        typeof raw.dormantOwnerId === 'string' && raw.dormantOwnerId ? raw.dormantOwnerId : null;
      const dormantExpiresAt =
        typeof raw.dormantExpiresAt === 'number' && Number.isFinite(raw.dormantExpiresAt)
          ? raw.dormantExpiresAt
          : null;
      if (tribeId && !room.tribeManager.hasTribe(tribeId)) continue;
      if (!tribeId && (!dormantOwnerId || !dormantExpiresAt || dormantExpiresAt <= bootNow)) {
        continue;
      }
      const pos = shiftPt(Number(raw.x) || 0, Number(raw.y) || 0);
      const claimPos =
        typeof raw.claimX === 'number' && typeof raw.claimY === 'number'
          ? shiftPt(raw.claimX, raw.claimY)
          : pos;
      const isBanner = raw.kind === 'banner';
      const defaultSize = isBanner ? CONFIG.POLE_BANNER_SIZE_TILES : CONFIG.TOTEM_SIZE_TILES;
      const defaultMaxHp = isBanner ? CONFIG.POLE_BANNER_MAX_HP : CONFIG.TOTEM_MAX_HP;
      const totem: WorldPlacedTotem = {
        id: Math.floor(raw.id),
        kind: isBanner ? 'banner' : 'totem',
        tribeId,
        tribeTag: String(raw.tribeTag || 'TRB'),
        tribeName: String(raw.tribeName || 'Tribe'),
        ownerId: String(raw.ownerId || dormantOwnerId || ''),
        x: pos.x,
        y: pos.y,
        claimX: claimPos.x,
        claimY: claimPos.y,
        radius: Number(raw.radius) || (isBanner ? CONFIG.POLE_BANNER_RADIUS : CONFIG.TOTEM_RADIUS),
        level: Number(raw.level) || 1,
        sizeTiles: isBanner
          ? Math.max(CONFIG.POLE_BANNER_SIZE_TILES, Number(raw.sizeTiles) || defaultSize)
          : Math.max(CONFIG.TOTEM_SIZE_TILES, Number(raw.sizeTiles) || defaultSize),
        hp: Math.max(1, Math.min(defaultMaxHp, Number(raw.hp) || defaultMaxHp)),
        maxHp: Number(raw.maxHp) || defaultMaxHp,
        huntCounts: {
          ...room.totemService.createEmptyHuntCounts(),
          ...(raw.huntCounts || {})
        },
        createdAt: Number(raw.createdAt) || bootNow,
        lastDamagedAt: 0,
        dormantOwnerId,
        dormantExpiresAt,
        ...(isBanner && raw.isHidden ? { isHidden: true } : {})
      };
      room.placedTotems.set(totem.id, totem);
      if (totem.id > maxTotemId) maxTotemId = totem.id;
    }
  }

  if (Array.isArray(state.brokenTotemZones)) {
    for (const raw of state.brokenTotemZones) {
      if (!raw || typeof raw.ownerId !== 'string' || typeof raw.expiresAt !== 'number') continue;
      if (raw.expiresAt <= bootNow) continue;
      const key = raw.tribeId || `owner:${raw.ownerId}`;
      const zPos = shiftPt(Number(raw.x) || 0, Number(raw.y) || 0);
      room.brokenTotemZones.set(key, {
        id: Math.floor(Number(raw.id) || 1),
        tribeId: String(raw.tribeId || ''),
        tribeTag: String(raw.tribeTag || 'TRB'),
        ownerId: raw.ownerId,
        x: zPos.x,
        y: zPos.y,
        sizeTiles: Math.max(CONFIG.TOTEM_SIZE_TILES, Number(raw.sizeTiles) || CONFIG.TOTEM_SIZE_TILES),
        expiresAt: raw.expiresAt
      });
    }
  }

  let maxWallId = 0;
  if (Array.isArray(state.walls)) {
    for (const raw of state.walls) {
      if (!raw || typeof raw.id !== 'number') continue;
      if (raw.tribeId && !room.tribeManager.hasTribe(raw.tribeId)) continue;
      const ori: WallOrientation = raw.orientation === 'v' ? 'v' : 'h';
      const wPos = shiftPt(Number(raw.x) || 0, Number(raw.y) || 0);
      const tier =
        raw.wallTier === 'stone' || raw.wallTier === 'build' || raw.wallTier === 'build_door'
          ? raw.wallTier
          : undefined;
      const wLen = Number(raw.length) || CONFIG.WALL_LENGTH;
      const defMax = getWallDefaultMaxHp(tier, wLen);
      const wall: WorldPlacedWall = {
        id: Math.floor(raw.id),
        x: wPos.x,
        y: wPos.y,
        orientation: ori,
        ...(tier ? { wallTier: tier } : {}),
        ...(tier === 'build_door' ? { doorOpen: Boolean(raw.doorOpen) } : {}),
        length: wLen,
        thickness: Number(raw.thickness) || getWallDefaultThickness(tier),
        hp: Math.max(1, Number(raw.hp) || defMax),
        maxHp: Number(raw.maxHp) || defMax,
        ...(typeof raw.hpRatio === 'number' && Number.isFinite(raw.hpRatio)
          ? { hpRatio: Math.max(0.01, Math.min(1, raw.hpRatio)) }
          : {}),
        ownerId: String(raw.ownerId || ''),
        tribeId: raw.tribeId ? String(raw.tribeId) : null,
        createdAt: Number(raw.createdAt) || bootNow,
        lastDamagedAt: 0
      };
      room.placedWalls.set(wall.id, wall);
      if (wall.id > maxWallId) maxWallId = wall.id;
    }
  }

  let maxStructureId = 0;
  if (Array.isArray(state.structures)) {
    for (const raw of state.structures) {
      if (!raw || typeof raw.id !== 'number') continue;
      if (raw.tribeId && !room.tribeManager.hasTribe(raw.tribeId)) continue;
      if (!isMultiTileStructureKind(String(raw.kind))) continue;
      const kind: StructureKind = raw.kind as StructureKind;
      const spec = getStructurePlacementSpec(kind);
      const rot = ((Number(raw.rotationQuarter) || 0) & 3) as RotationQuarter;
      const sPos = shiftPt(Number(raw.x) || 0, Number(raw.y) || 0);
      const isLegacySmallFurnace = kind === 'furnace' && ((Number(raw.tilesW) || 1) < 2 || (Number(raw.tilesH) || 1) < 2);
      const hydratedX = isLegacySmallFurnace ? Math.round(sPos.x / CONFIG.BUILD_GRID_SIZE) * CONFIG.BUILD_GRID_SIZE : sPos.x;
      const hydratedY = isLegacySmallFurnace ? Math.round(sPos.y / CONFIG.BUILD_GRID_SIZE) * CONFIG.BUILD_GRID_SIZE : sPos.y;
      const hydratedTilesW = kind === 'furnace' ? spec.tilesW : (Number(raw.tilesW) || spec.tilesW);
      const hydratedTilesH = kind === 'furnace' ? spec.tilesH : (Number(raw.tilesH) || spec.tilesH);
      const structure: WorldPlacedStructure = {
        id: Math.floor(raw.id), kind, x: hydratedX, y: hydratedY,
        tilesW: hydratedTilesW, tilesH: hydratedTilesH,
        rotationQuarter: rot, hp: Math.max(1, Number(raw.hp) || spec.maxHp), maxHp: Number(raw.maxHp) || spec.maxHp,
        ownerId: String(raw.ownerId || ''), tribeId: raw.tribeId ? String(raw.tribeId) : null,
        createdAt: Number(raw.createdAt) || bootNow, lastDamagedAt: 0,
        litUntil: typeof raw.litUntil === 'number' ? raw.litUntil : 0,
        ...(raw.fuelItemId === 'stick' || raw.fuelItemId === 'wood' || raw.fuelItemId === 'coal'
          ? { fuelItemId: raw.fuelItemId }
          : {}),
        ...(typeof raw.fuelBurnCapMs === 'number' && raw.fuelBurnCapMs > 0
          ? { fuelBurnCapMs: Math.floor(raw.fuelBurnCapMs) }
          : {}),
        ...(kind === 'furnace' ? { furnaceOreCount: Math.max(0, Math.floor(Number(raw.furnaceOreCount) || 0)), furnaceIngotCount: Math.max(0, Math.floor(Number(raw.furnaceIngotCount) || 0)), furnaceNextBatchAt: typeof raw.furnaceNextBatchAt === 'number' ? raw.furnaceNextBatchAt : 0 } : {}),
        ...(kind === 'composter' ? { composterQueue: Math.max(0, Math.floor(Number(raw.composterQueue) || 0)), composterTarget: raw.composterTarget === 'potato_seed' ? 'potato_seed' as const : 'corn_seed' as const, composterOutput: raw.composterOutput && typeof raw.composterOutput === 'object' ? { ...raw.composterOutput } : {}, composterNextBatchAt: typeof raw.composterNextBatchAt === 'number' ? raw.composterNextBatchAt : 0 } : {}),
        ...(kind === 'windmill' ? { millHopperWheat: Math.max(0, Math.floor(Number(raw.millHopperWheat) || 0)), millOutputRice: Math.max(0, Math.floor(Number(raw.millOutputRice) || 0)), millOutputFlour: Math.max(0, Math.floor(Number(raw.millOutputFlour) || 0)), millMode: raw.millMode === 'flour' ? 'flour' as const : 'rice' as const, millNextBatchAt: typeof raw.millNextBatchAt === 'number' ? raw.millNextBatchAt : 0 } : {}),
        ...(kind === 'cooking_pot' ? { cookQueue: raw.cookQueue && typeof raw.cookQueue === 'object' ? { ...raw.cookQueue } : {}, cookOutput: raw.cookOutput && typeof raw.cookOutput === 'object' ? { ...raw.cookOutput } : {}, cookActiveRawId: typeof raw.cookActiveRawId === 'string' ? raw.cookActiveRawId : null, cookNextBatchAt: typeof raw.cookNextBatchAt === 'number' ? raw.cookNextBatchAt : 0 } : {}),
        ...(kind === 'wall_gate' ? { gateOpen: Boolean(raw.gateOpen) } : {})
      };
      room.placedStructures.set(structure.id, structure);
      if (structure.id > maxStructureId) maxStructureId = structure.id;
    }
  }

  let maxChestId = 0;
  if (Array.isArray(state.chests)) {
    for (const raw of state.chests) {
      if (!raw || typeof raw.id !== 'number') continue;
      if (raw.ownerTribeId && !room.tribeManager.hasTribe(raw.ownerTribeId)) continue;
      const cPos = shiftPt(Number(raw.x) || 0, Number(raw.y) || 0);
      const chest: WorldPlacedChest = {
        id: Math.floor(raw.id), x: cPos.x, y: cPos.y, radius: Number(raw.radius) || 25,
        ...(raw.variant === 'barrel'
          ? {
              variant: 'barrel' as const,
              rotationQuarter: ((Number(raw.rotationQuarter) || 0) & 3) as RotationQuarter
            }
          : {}),
        ownerId: String(raw.ownerId || ''), ownerTribeId: raw.ownerTribeId ? String(raw.ownerTribeId) : null,
        signItemId: (() => {
          const sDef = typeof raw.signItemId === 'string' ? getItemDef(raw.signItemId) : undefined;
          return sDef && !sDef.deprecated ? sDef.id : null;
        })(),
        slots: decodeChestSlots(raw.items), createdAt: Number(raw.createdAt) || bootNow
      };
      room.placedChests.set(chest.id, chest);
      if (chest.id > maxChestId) maxChestId = chest.id;
    }
  }

  let maxTorchId = 0;
  if (Array.isArray(state.torches)) {
    for (const raw of state.torches) {
      if (!raw || typeof raw.id !== 'number') continue;
      if (raw.ownerTribeId && !room.tribeManager.hasTribe(raw.ownerTribeId)) continue;
      const tPos = shiftPt(Number(raw.x) || 0, Number(raw.y) || 0);
      const torch: WorldPlacedTorch = {
        id: Math.floor(raw.id), x: tPos.x, y: tPos.y, orientation: raw.orientation === 'v' ? 'v' : 'h',
        ownerId: String(raw.ownerId || ''), ownerTribeId: raw.ownerTribeId ? String(raw.ownerTribeId) : null, createdAt: Number(raw.createdAt) || bootNow
      };
      room.placedTorches.set(torch.id, torch);
      if (torch.id > maxTorchId) maxTorchId = torch.id;
    }
  }

  let maxDropId = 0;
  if (Array.isArray(state.drops)) {
    for (const raw of state.drops) {
      if (!raw || typeof raw.id !== 'number' || typeof raw.itemId !== 'string') continue;
      const def = getItemDef(migrateLegacyItemId(raw.itemId));
      if (!def || def.deprecated) continue;
      const spawnedAt = Math.min(bootNow, Number(raw.spawnedAt) || bootNow);
      if (bootNow - spawnedAt >= CONFIG.GROUND_DROP_TTL_MS) continue;
      const dPos = shiftPt(Number(raw.x) || 0, Number(raw.y) || 0);
      const dOrig = shiftPt(Number(raw.originX) || Number(raw.x) || 0, Number(raw.originY) || Number(raw.y) || 0);
      const dDur = clampSlotDurability(def.id, raw.durability);
      const drop: WorldGroundDrop = {
        id: Math.floor(raw.id), itemId: def.id, count: Math.max(1, Math.min(def.maxStack, Math.floor(Number(raw.count) || 1))),
        x: dPos.x, y: dPos.y, originX: dOrig.x, originY: dOrig.y, spawnedAt,
        ...(dDur !== undefined ? { durability: dDur } : {})
      };
      room.groundDrops.set(drop.id, drop);
      if (drop.id > maxDropId) maxDropId = drop.id;
    }
  }

  let maxBoatId = 0;
  if (Array.isArray(state.boats)) {
    for (const raw of state.boats) {
      if (!raw || typeof raw.id !== 'number') continue;
      const bPos = shiftPt(Number(raw.x) || 0, Number(raw.y) || 0);
      const boat: WorldPirateBoat = {
        id: Math.floor(raw.id),
        x: bPos.x,
        y: bPos.y,
        angle: Number(raw.angle) || 0,
        wheelAngle: 0,
        speed: 0,
        angularVel: 0,
        hp: Math.max(1, Number(raw.hp) || CONFIG.PIRATE_BOAT_MAX_HP),
        maxHp: Number(raw.maxHp) || CONFIG.PIRATE_BOAT_MAX_HP,
        ownerId: String(raw.ownerId || ''),
        tribeId: raw.tribeId ? String(raw.tribeId) : null,
        helmPlayerId: null,
        helmShortId: 0,
        createdAt: Number(raw.createdAt) || bootNow,
        lastDamagedAt: 0
      };
      room.placedBoats.set(boat.id, boat);
      if (boat.id > maxBoatId) maxBoatId = boat.id;
    }
  }

  if (Array.isArray(state.farmland)) {
    room.farmingService.hydrateFromSaved(
      state.farmland.map((f) => { const p = shiftPt(Number(f.gx) || 0, Number(f.gy) || 0); return { ...f, gx: p.x, gy: p.y }; }),
      bootNow
    );
  }
  const maxFloorTileId = hydrateFloorTilesCore(room.placedFloorTiles, state.floorTiles, shiftPt, (tid) => room.tribeManager.hasTribe(tid), bootNow);
  hydrateObsidianSpiresFromPersistence(room, state.obsidianSpires, shiftPt, bootNow);
  // Relocate any procedural trees/rocks that had been cleared where structures now stand
  clearOverlappingNaturalNodesForHydratedBase(room);
  room.animalService.expelFromPlayerBases(room.placedTotems, room.placedStructures);

  registerHydratedWorldColliders(room, state.structuralBuildings);

  const soloMap = new Map<string, number>();
  if (Array.isArray(state.offlineSoloOwners)) {
    for (const pair of state.offlineSoloOwners) {
      if (Array.isArray(pair) && typeof pair[0] === 'string' && pair[0]) {
        soloMap.set(pair[0], bootNow);
      }
    }
  }

  const c = state.counters;
  const hydratedDay = Math.max(1, Math.floor(Number(row.day_number) || 1));
  const hydratedTickAcc = Math.max(0, Number(row.tick_accumulator) || 0);
  const hasResettableState =
    hydratedDay > 1 ||
    hydratedTickAcc > 0 ||
    room.placedTotems.size > 0 ||
    room.brokenTotemZones.size > 0 ||
    room.placedWalls.size > 0 ||
    room.placedStructures.size > 0 ||
    room.placedChests.size > 0 ||
    room.placedTorches.size > 0 ||
    room.placedBoats.size > 0 ||
    room.placedObsidianSpires.size > 0 ||
    room.farmingService.tiles.size > 0 ||
    room.placedFloorTiles.size > 0 ||
    room.hasNonSeashellGroundDrops();
  room.setPersistenceMeta({
    dayNumber: hydratedDay,
    tickAccumulator: hydratedTickAcc,
    emptySince: room.getPlayerCount() === 0 && hasResettableState ? bootNow : null,
    offlineSoloOwners: soloMap,
    counters: {
      dropIdSeq: Math.max(maxDropId + 1, Math.floor(Number(c?.dropIdSeq) || 1)),
      chestIdSeq: Math.max(maxChestId + 1, Math.floor(Number(c?.chestIdSeq) || 1)),
      torchIdSeq: Math.max(maxTorchId + 1, Math.floor(Number(c?.torchIdSeq) || 1)),
      wallIdSeq: Math.max(maxWallId + 1, Math.floor(Number(c?.wallIdSeq) || 1)),
      totemIdSeq: Math.max(maxTotemId + 1, Math.floor(Number(c?.totemIdSeq) || 1)),
      structureIdSeq: Math.max(maxStructureId + 1, Math.floor(Number(c?.structureIdSeq) || 1)),
      floorTileIdSeq: Math.max(maxFloorTileId + 1, Math.floor(Number(c?.floorTileIdSeq) || 1)),
      boatIdSeq: Math.max(maxBoatId + 1, Math.floor(Number(c?.boatIdSeq) || 1))
    }
  });
}

export class WorldPersistenceService {
  private readonly supabase: SupabaseClient | null;
  private readonly memoryRowByRegion = new Map<string, PersistedWorldRow>();
  private inFlightSave: Promise<void> | null = null;
  private pendingSave: { room: WorldRoom; regionId: string; refreshGrace: boolean; force: boolean } | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private periodicTimer: ReturnType<typeof setInterval> | null = null;
  private tableMissingLogged = false;
  private hydratedOk = false;
  private hydrationPromise: Promise<boolean> | null = null;
  private lastHydratedAt = 0;
  private lastSavedAt = 0;
  private lastWorldError: string | null = null;
  private dirtySinceLastSave = false;
  private nextIdleCheckpointAt = Date.now() + IDLE_CHECKPOINT_MS;
  private consecutiveFailures = 0;
  private nextRetryAllowedAt = 0;

  constructor(supabaseClient?: SupabaseClient | null) {
    this.supabase = supabaseClient !== undefined ? supabaseClient : createDefaultWorldSupabaseClient();
  }

  public isSupabaseConfigured(): boolean { return this.supabase !== null; }
  public isHydrated(): boolean { return !this.supabase || this.hydratedOk; }
  public isHydrating(): boolean { return this.hydrationPromise !== null; }
  public getHealthStatus() {
    return {
      worldHydrated: this.isHydrated(),
      worldHydrating: this.isHydrating(),
      lastWorldHydratedAt: this.lastHydratedAt,
      lastWorldSavedAt: this.lastSavedAt,
      worldError: this.lastWorldError
    };
  }

  public startPeriodicSync(room: WorldRoom, regionId: string = CONFIG.REGION_ID): void {
    if (this.periodicTimer) return;
    this.periodicTimer = setInterval(() => {
      if (this.supabase && !this.hydratedOk && room.getPlayerCount() === 0) {
        void this.hydrateWorldRoom(room, regionId, 1, 0);
        return;
      }
      const now = Date.now();
      if (!this.dirtySinceLastSave && now < this.nextIdleCheckpointAt) return;
      if (now < this.nextRetryAllowedAt) return;
      void this.enqueueSave(room, regionId, false, false);
    }, PERIODIC_CHECK_MS);
    this.periodicTimer.unref?.();
  }

  public stopTimers(): void {
    if (this.debounceTimer) { clearTimeout(this.debounceTimer); this.debounceTimer = null; }
    if (this.periodicTimer) { clearInterval(this.periodicTimer); this.periodicTimer = null; }
  }

  public scheduleSave(room: WorldRoom, regionId: string = CONFIG.REGION_ID, delayMs = DEFAULT_DIRTY_DEBOUNCE_MS): void {
    this.dirtySinceLastSave = true;
    if (this.debounceTimer) return;
    const backoffRemaining = Math.max(0, this.nextRetryAllowedAt - Date.now());
    const waitMs = Math.max(delayMs, backoffRemaining);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.enqueueSave(room, regionId, false, false);
    }, waitMs);
    this.debounceTimer.unref?.();
  }

  public saveWorldRoomNow(room: WorldRoom, regionId: string = CONFIG.REGION_ID, refreshGraceOnShutdown = false): Promise<void> {
    this.dirtySinceLastSave = true;
    return this.enqueueSave(room, regionId, refreshGraceOnShutdown, true);
  }

  private enqueueSave(room: WorldRoom, regionId: string, refreshGrace: boolean, force: boolean): Promise<void> {
    if (this.debounceTimer) { clearTimeout(this.debounceTimer); this.debounceTimer = null; }
    if (!room.world.isGenerated) return Promise.resolve();
    const now = Date.now();
    if (!force && now < this.nextRetryAllowedAt) return Promise.resolve();
    if (refreshGrace) room.refreshOfflineGraceForShutdown(now);
    const snapshot = serializeWorldRoom(room, regionId, now);
    this.memoryRowByRegion.set(regionId, snapshot);

    if (this.supabase && !this.hydratedOk) {
      console.warn('[TRIBERUSH-WORLD] Skipping Supabase write until initial world hydration succeeds.');
      return Promise.resolve();
    }
    if (!this.supabase) {
      this.dirtySinceLastSave = false;
      this.lastSavedAt = now;
      this.nextIdleCheckpointAt = now + IDLE_CHECKPOINT_MS;
      return Promise.resolve();
    }

    if (this.inFlightSave) {
      this.pendingSave = {
        room,
        regionId,
        refreshGrace: Boolean(this.pendingSave?.refreshGrace || refreshGrace),
        force: Boolean(this.pendingSave?.force || force)
      };
      return this.inFlightSave;
    }

    const task = this.drainUpsertLoop({ room, regionId, refreshGrace, force, initialRow: snapshot, initialNow: now });
    this.inFlightSave = task;
    return task;
  }

  private async drainUpsertLoop(first: {
    room: WorldRoom; regionId: string; refreshGrace: boolean; force: boolean;
    initialRow: PersistedWorldRow; initialNow: number;
  }): Promise<void> {
    let next: { room: WorldRoom; regionId: string; refreshGrace: boolean; force: boolean; row?: PersistedWorldRow; savedAt?: number } | null = {
      room: first.room, regionId: first.regionId, refreshGrace: first.refreshGrace, force: first.force,
      row: first.initialRow, savedAt: first.initialNow
    };
    try {
      while (next && this.supabase) {
        if (!next.force && Date.now() < this.nextRetryAllowedAt) break;
        const savedAt = next.savedAt ?? Date.now();
        if (!next.row && next.refreshGrace) next.room.refreshOfflineGraceForShutdown(savedAt);
        const row = next.row ?? serializeWorldRoom(next.room, next.regionId, savedAt);
        this.memoryRowByRegion.set(next.regionId, row);
        this.dirtySinceLastSave = false;
        const res = await executeWorldStateUpsert(this.supabase, row, savedAt);
        if (res.ok) {
          const recovered = this.consecutiveFailures;
          this.consecutiveFailures = 0;
          this.nextRetryAllowedAt = 0;
          this.lastWorldError = null;
          this.lastSavedAt = Date.now();
          this.nextIdleCheckpointAt = this.lastSavedAt + IDLE_CHECKPOINT_MS;
          if (recovered > 0) {
            console.log(`[TRIBERUSH-WORLD] upsert recovered region=${next.regionId} elapsedMs=${res.elapsedMs} rssMB=${res.rssMB} after=${recovered}_failures`);
          } else if (res.elapsedMs >= SLOW_WRITE_WARN_MS) {
            console.warn(`[TRIBERUSH-WORLD] slow upsert region=${next.regionId} elapsedMs=${res.elapsedMs} rawKB=${res.rawKB} rssMB=${res.rssMB} lagMs=${res.lagMs}`);
          }
        } else {
          this.dirtySinceLastSave = true;
          this.consecutiveFailures += 1;
          const backoffMs = computeBackoffDelayMs(this.consecutiveFailures);
          this.nextRetryAllowedAt = Date.now() + backoffMs;
          this.lastWorldError = res.errorText || 'upsert_failed';
          if (!this.tableMissingLogged && res.tableMissing) {
            this.tableMissingLogged = true;
            console.error('[TRIBERUSH-WORLD] Table triberush_world_state missing — run supabase/01_triberush_profiles.sql!');
          } else if (!this.tableMissingLogged) {
            console.error(
              `[TRIBERUSH-WORLD] upsert failed region=${next.regionId} elapsedMs=${res.elapsedMs} rawKB=${res.rawKB} rssMB=${res.rssMB} lagMs=${res.lagMs} failures=${this.consecutiveFailures} nextRetrySec=${Math.round(backoffMs / 1000)} ${res.errorText}`
            );
          }
        }
        next = this.pendingSave;
        this.pendingSave = null;
      }
    } finally {
      this.inFlightSave = null;
    }
  }

  public async flushPendingWrites(timeoutMs = 4500): Promise<void> {
    if (!this.inFlightSave) return;
    await Promise.race([this.inFlightSave.catch(() => {}), new Promise<void>((resolve) => setTimeout(resolve, timeoutMs))]);
  }
  public hydrateWorldRoom(room: WorldRoom, regionId: string = CONFIG.REGION_ID, maxAttempts = 4, retryDelayMs = 900): Promise<boolean> {
    if (this.hydrationPromise) return this.hydrationPromise;
    const task = this.runHydrateWorldRoom(room, regionId, maxAttempts, retryDelayMs).finally(() => {
      if (this.hydrationPromise === task) this.hydrationPromise = null;
    });
    this.hydrationPromise = task;
    return task;
  }

  private async runHydrateWorldRoom(room: WorldRoom, regionId: string, maxAttempts: number, retryDelayMs: number): Promise<boolean> {
    const bootNow = Date.now();
    if (this.supabase) {
      for (let attempt = 1; attempt <= Math.max(1, maxAttempts); attempt++) {
        try {
          const { data, error } = await this.supabase
            .from('triberush_world_state')
            .select('region_id, world_seed, day_number, tick_accumulator, state_json')
            .eq('region_id', regionId)
            .maybeSingle();

          if (!error) {
            this.hydratedOk = true;
            this.lastWorldError = null;
            this.lastHydratedAt = Date.now();
            if (data) {
              const row = data as unknown as PersistedWorldRow;
              this.memoryRowByRegion.set(regionId, row);
              hydrateWorldRoomFromRow(room, row, bootNow);
              console.log(
                `[TRIBERUSH-WORLD] Hydrated region=${regionId} seed=${room.world.seed} day=${row.day_number} tribes=${room.tribeManager.getTribeCount()} totems=${room.placedTotems.size} walls=${room.placedWalls.size} structures=${room.placedStructures.size} chests=${room.placedChests.size}`
              );
              return true;
            }
            room.ensureWorldInitialized();
            await this.saveWorldRoomNow(room, regionId, false);
            console.log(`[TRIBERUSH-WORLD] Initialized new world state row for region=${regionId} seed=${room.world.seed}`);
            return true;
          }

          this.lastWorldError = `${error.code || 'ERR'}: ${error.message}`;
          if (error.code === '42P01' || error.code === 'PGRST205' || error.code === '42501') {
            this.tableMissingLogged = true;
            console.error('[TRIBERUSH-WORLD] hydrate permission/table error:', error.code, error.message);
            return false;
          }
          console.error(`[TRIBERUSH-WORLD] hydrate failed (attempt ${attempt}/${maxAttempts}):`, error.code, error.message);
        } catch (err) {
          this.lastWorldError = err instanceof Error ? err.message : String(err);
          console.error(`[TRIBERUSH-WORLD] hydrate threw (attempt ${attempt}/${maxAttempts}):`, err);
        }
        if (attempt < maxAttempts && retryDelayMs > 0) {
          await new Promise<void>((resolve) => setTimeout(resolve, retryDelayMs * attempt));
        }
      }
      return false;
    }

    const mem = this.memoryRowByRegion.get(regionId);
    if (mem) {
      hydrateWorldRoomFromRow(room, mem, bootNow);
      return true;
    }
    return false;
  }
}

export const worldPersistenceService = new WorldPersistenceService();
