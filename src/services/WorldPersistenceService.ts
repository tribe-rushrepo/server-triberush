import type { SupabaseClient } from '@supabase/supabase-js';
import { CONFIG } from '../config/index.js';
import { getItemDef } from '../data/items/index.js';
import type {
  BrokenTotemCollapseZone, InventorySlotItem, ItemId, RotationQuarter, StructureKind,
  WallOrientation, WorldFloorTile, WorldGroundDrop, WorldPirateBoat, WorldPlacedChest, WorldPlacedStructure,
  WorldPlacedTorch, WorldPlacedTotem, WorldPlacedWall
} from '../models/types.js';
import { hydrateFloorTilesCore } from '../world/handlers/building/BenchAndFloorHandler.js';
import { clampSlotDurability, decodeSlotTuple, encodeSlotTuple, migrateLegacyItemId, type EncodedSlotTuple } from '../world/handlers/player/ToolDurabilityHelper.js';
import { playerSaveService } from './PlayerSaveService.js';
import { migrateLegacyArchipelagoPoint } from '../world/terrain/islandArchipelago.js';
import type { PersistedTribeRecord } from '../world/TribeManager.js';
import type { WorldRoom } from '../world/WorldRoom.js';

export interface PersistedChestRecord {
  id: number; x: number; y: number; radius: number; variant?: 'chest' | 'barrel';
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
  storedBuildHps?: Record<string, Record<string, number[]>>;
}

export interface PersistedWorldRow {
  region_id: string;
  world_seed: number;
  day_number: number;
  tick_accumulator: number;
  state_json: PersistedWorldStateJson;
  updated_at?: string;
}

function encodeChestSlots(slots: ReadonlyArray<InventorySlotItem | null>): EncodedSlotTuple[] {
  const items: EncodedSlotTuple[] = [];
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    if (!s) continue;
    const encoded = encodeSlotTuple(i, s, { allowBlueprintOnly: true, allowAdminCosmetic: true });
    if (encoded) items.push(encoded);
  }
  return items;
}

function decodeChestSlots(raw: unknown): Array<InventorySlotItem | null> {
  const slots: Array<InventorySlotItem | null> = Array(CONFIG.CHEST_SLOTS).fill(null);
  if (!Array.isArray(raw)) return slots;
  for (const entry of raw) {
    const decoded = decodeSlotTuple(entry, CONFIG.CHEST_SLOTS, { allowAdminCosmetic: true });
    if (decoded) slots[decoded.slotIdx] = decoded.item;
  }
  return slots;
}

function clearOverlappingNaturalNodesForHydratedBase(room: WorldRoom): void {
  const isBlockedByTerritory = (rx: number, ry: number): boolean =>
    Boolean(room.totemService.findClaimCoveringPoint(rx, ry, room.placedTotems.values()));

  const overlapsPlacedBuild = (nx: number, ny: number, pad: number): boolean => {
    for (const t of room.placedTotems.values()) {
      if (Math.hypot(nx - t.x, ny - t.y) < t.radius + pad + 14) return true;
    }
    for (const c of room.placedChests.values()) {
      if (Math.hypot(nx - c.x, ny - c.y) < c.radius + pad + 10) return true;
    }
    for (const s of room.placedStructures.values()) {
      const halfW = (s.tilesW * CONFIG.BUILD_GRID_SIZE) / 2 + pad;
      const halfH = (s.tilesH * CONFIG.BUILD_GRID_SIZE) / 2 + pad;
      if (Math.abs(nx - s.x) < halfW && Math.abs(ny - s.y) < halfH) return true;
    }
    for (const w of room.placedWalls.values()) {
      const halfW = (w.orientation === 'h' ? w.length / 2 : w.thickness / 2) + pad;
      const halfH = (w.orientation === 'h' ? w.thickness / 2 : w.length / 2) + pad;
      if (Math.abs(nx - w.x) < halfW && Math.abs(ny - w.y) < halfH) return true;
    }
    return false;
  };

  if (
    room.placedTotems.size === 0 &&
    room.placedWalls.size === 0 &&
    room.placedStructures.size === 0 &&
    room.placedChests.size === 0
  ) {
    return;
  }

  for (const tree of room.world.trees) {
    if (tree.destroyedAt !== null) continue;
    if (overlapsPlacedBuild(tree.x, tree.y, tree.trunkRadius + 8)) {
      const oldX = tree.x;
      const oldY = tree.y;
      room.world.removeSolidCollider('tree', tree.id, oldX, oldY, tree.trunkRadius);
      if (room.world.relocateTree(tree, isBlockedByTerritory)) {
        room.world.addSolidCollider({
          kind: 'tree',
          id: tree.id,
          x: tree.x,
          y: tree.y,
          radius: tree.trunkRadius
        });
      }
    }
  }

  for (const rock of room.world.rocks) {
    if (rock.destroyedAt !== null) continue;
    if (overlapsPlacedBuild(rock.x, rock.y, rock.radius + 8)) {
      const oldX = rock.x;
      const oldY = rock.y;
      room.world.removeSolidCollider('rock', rock.id, oldX, oldY, rock.radius);
      if (room.world.relocateRock(rock, isBlockedByTerritory)) {
        room.world.addSolidCollider({
          kind: 'rock',
          id: rock.id,
          x: rock.x,
          y: rock.y,
          radius: rock.radius
        });
      }
    }
  }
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
      storedBuildHps: room.blueprintService.exportAllStoredBuildHps(),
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
  room.resetWorldToDayOne(validSeed);

  const state = (row.state_json || {}) as Partial<PersistedWorldStateJson>;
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
        dormantExpiresAt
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
      const wall: WorldPlacedWall = {
        id: Math.floor(raw.id),
        x: wPos.x,
        y: wPos.y,
        orientation: ori,
        length: Number(raw.length) || CONFIG.WALL_LENGTH,
        thickness: Number(raw.thickness) || CONFIG.WALL_THICKNESS,
        hp: Math.max(1, Number(raw.hp) || CONFIG.WALL_MAX_HP),
        maxHp: Number(raw.maxHp) || CONFIG.WALL_MAX_HP,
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
      const kind: StructureKind = isMultiTileStructureKind(String(raw.kind)) ? (raw.kind as StructureKind) : 'campfire';
      const spec = getStructurePlacementSpec(kind);
      const rot = ((Number(raw.rotationQuarter) || 0) & 3) as RotationQuarter;
      const sPos = shiftPt(Number(raw.x) || 0, Number(raw.y) || 0);
      const structure: WorldPlacedStructure = {
        id: Math.floor(raw.id), kind, x: sPos.x, y: sPos.y,
        tilesW: Number(raw.tilesW) || spec.tilesW, tilesH: Number(raw.tilesH) || spec.tilesH,
        rotationQuarter: rot, hp: Math.max(1, Number(raw.hp) || spec.maxHp), maxHp: Number(raw.maxHp) || spec.maxHp,
        ownerId: String(raw.ownerId || ''), tribeId: raw.tribeId ? String(raw.tribeId) : null,
        createdAt: Number(raw.createdAt) || bootNow, lastDamagedAt: 0,
        litUntil: typeof raw.litUntil === 'number' ? raw.litUntil : 0,
        ...(kind === 'windmill' ? {
          millHopperWheat: Math.max(0, Math.floor(Number(raw.millHopperWheat) || 0)),
          millOutputRice: Math.max(0, Math.floor(Number(raw.millOutputRice) || 0)),
          millOutputFlour: Math.max(0, Math.floor(Number(raw.millOutputFlour) || 0)),
          millMode: raw.millMode === 'flour' ? 'flour' as const : 'rice' as const,
          millNextBatchAt: typeof raw.millNextBatchAt === 'number' ? raw.millNextBatchAt : 0
        } : {}),
        ...(kind === 'cooking_pot' ? {
          cookQueue: raw.cookQueue && typeof raw.cookQueue === 'object' ? { ...raw.cookQueue } : {},
          cookOutput: raw.cookOutput && typeof raw.cookOutput === 'object' ? { ...raw.cookOutput } : {},
          cookActiveRawId: typeof raw.cookActiveRawId === 'string' ? raw.cookActiveRawId : null,
          cookNextBatchAt: typeof raw.cookNextBatchAt === 'number' ? raw.cookNextBatchAt : 0
        } : {}),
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
        ...(raw.variant === 'barrel' ? { variant: 'barrel' as const } : {}),
        ownerId: String(raw.ownerId || ''), ownerTribeId: raw.ownerTribeId ? String(raw.ownerTribeId) : null,
        signItemId: typeof raw.signItemId === 'string' && getItemDef(raw.signItemId) ? raw.signItemId : null,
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
        id: Math.floor(raw.id),
        x: tPos.x,
        y: tPos.y,
        orientation: raw.orientation === 'v' ? 'v' : 'h',
        ownerId: String(raw.ownerId || ''),
        ownerTribeId: raw.ownerTribeId ? String(raw.ownerTribeId) : null,
        createdAt: Number(raw.createdAt) || bootNow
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
  // Relocate any procedural trees/rocks that had been cleared where structures now stand
  clearOverlappingNaturalNodesForHydratedBase(room);

  // Register all solid & box colliders for hydrated entities
  for (const totem of room.placedTotems.values()) {
    room.world.addSolidCollider({
      kind: 'totem',
      id: totem.id,
      x: totem.x,
      y: totem.y,
      radius: totem.radius
    });
  }
  for (const wall of room.placedWalls.values()) {
    const halfW = wall.orientation === 'h' ? wall.length / 2 : wall.thickness / 2;
    const halfH = wall.orientation === 'h' ? wall.thickness / 2 : wall.length / 2;
    room.world.addBoxCollider({
      kind: 'wall',
      id: wall.id,
      x: wall.x,
      y: wall.y,
      halfW,
      halfH
    });
  }
  for (const s of room.placedStructures.values()) {
    room.registerHydratedStructureColliders(s);
  }
  for (const chest of room.placedChests.values()) {
    room.world.addSolidCollider({
      kind: 'chest',
      id: chest.id,
      x: chest.x,
      y: chest.y,
      radius: chest.radius
    });
  }

  const soloMap = new Map<string, number>();
  if (Array.isArray(state.offlineSoloOwners)) {
    for (const pair of state.offlineSoloOwners) {
      if (Array.isArray(pair) && typeof pair[0] === 'string' && pair[0]) {
        soloMap.set(pair[0], bootNow);
      }
    }
  }

  const c = state.counters;
  room.setPersistenceMeta({
    dayNumber: Math.max(1, Math.floor(Number(row.day_number) || 1)),
    tickAccumulator: Math.max(0, Number(row.tick_accumulator) || 0),
    emptySince: room.getPlayerCount() === 0 ? bootNow : null,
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
  private writeChain: Promise<void> = Promise.resolve();
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private periodicTimer: ReturnType<typeof setInterval> | null = null;
  private tableMissingLogged = false;
  private hydratedOk = false;
  private hydrationPromise: Promise<boolean> | null = null;
  private lastHydratedAt = 0;
  private lastSavedAt = 0;
  private lastWorldError: string | null = null;

  constructor(supabaseClient: SupabaseClient | null = playerSaveService.getSupabaseClient()) {
    this.supabase = supabaseClient;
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
      void this.saveWorldRoomNow(room, regionId);
    }, 60_000);
    this.periodicTimer.unref?.();
  }

  public stopTimers(): void {
    if (this.debounceTimer) { clearTimeout(this.debounceTimer); this.debounceTimer = null; }
    if (this.periodicTimer) { clearInterval(this.periodicTimer); this.periodicTimer = null; }
  }
  public scheduleSave(room: WorldRoom, regionId: string = CONFIG.REGION_ID, delayMs = 12_000): void {
    if (this.debounceTimer) return;
    this.debounceTimer = setTimeout(() => { this.debounceTimer = null; void this.saveWorldRoomNow(room, regionId); }, delayMs);
    this.debounceTimer.unref?.();
  }
  public saveWorldRoomNow(room: WorldRoom, regionId: string = CONFIG.REGION_ID, refreshGraceOnShutdown = false): Promise<void> {
    if (this.debounceTimer) { clearTimeout(this.debounceTimer); this.debounceTimer = null; }
    const now = Date.now();
    if (refreshGraceOnShutdown) room.refreshOfflineGraceForShutdown(now);
    const row = serializeWorldRoom(room, regionId, now);
    this.memoryRowByRegion.set(regionId, row);

    if (this.supabase && !this.hydratedOk) {
      console.warn('[TRIBERUSH-WORLD] Skipping Supabase write until initial world hydration succeeds.');
      return Promise.resolve();
    }

    const next = this.writeChain
      .catch(() => {})
      .then(async () => {
        if (!this.supabase) return;
        try {
          const { error } = await this.supabase.from('triberush_world_state').upsert(
            {
              region_id: row.region_id,
              world_seed: row.world_seed,
              day_number: row.day_number,
              tick_accumulator: row.tick_accumulator,
              state_json: row.state_json,
              updated_at: new Date(now).toISOString()
            },
            { onConflict: 'region_id' }
          );
          if (error) {
            this.lastWorldError = `${error.code || 'ERR'}: ${error.message}`;
            if (!this.tableMissingLogged && (error.code === '42P01' || error.code === 'PGRST205')) {
              this.tableMissingLogged = true;
              console.error('[TRIBERUSH-WORLD] Table triberush_world_state missing — run supabase/01_triberush_profiles.sql!');
            } else if (!this.tableMissingLogged) {
              console.error('[TRIBERUSH-WORLD] upsert failed:', error.code, error.message);
            }
          } else {
            this.lastWorldError = null;
            this.lastSavedAt = Date.now();
          }
        } catch (err) {
          this.lastWorldError = err instanceof Error ? err.message : String(err);
          console.error('[TRIBERUSH-WORLD] upsert threw:', err);
        }
      });

    this.writeChain = next;
    return next;
  }

  public async flushPendingWrites(timeoutMs = 4500): Promise<void> {
    await Promise.race([this.writeChain.catch(() => {}), new Promise<void>((resolve) => setTimeout(resolve, timeoutMs))]);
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
