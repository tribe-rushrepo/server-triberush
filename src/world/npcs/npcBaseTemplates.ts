import { CONFIG } from '../../config/index.js';
import type {
  FloorTileKind,
  RotationQuarter,
  StructureKind,
  WallOrientation,
  WorldFloorTile,
  WorldPlacedChest,
  WorldPlacedStructure,
  WorldPlacedTorch,
  WorldPlacedTotem,
  WorldPlacedWall
} from '../../models/types.js';
import { floorTileKey } from '../handlers/building/BenchAndFloorHandler.js';
import { getStructurePlacementSpec } from '../handlers/building/StructurePlacementMeta.js';
import { getWallHalfExtents } from '../handlers/building/StructureWallOcclusionHelper.js';
import { snapGridLine, snapTileCenter, type WorldRoomContext } from '../handlers/roomContext.js';
import { NPC_CLAN_SPECS, type NpcClanId, type NpcTribeCamp } from './npcTribeTypes.js';

interface WallSpec { dx: number; dy: number; orientation: WallOrientation; length?: number; }
interface StructSpec { kind: StructureKind; dx: number; dy: number; rot?: RotationQuarter; }
interface ChestSpec { dx: number; dy: number; variant?: 'chest' | 'barrel'; }
interface TorchSpec { dx: number; dy: number; orientation?: WallOrientation; }
interface FloorRectSpec { minTileX: number; maxTileX: number; minTileY: number; maxTileY: number; kind: FloorTileKind; }

interface NpcBaseTemplate {
  totemOffset: { dx: number; dy: number };
  walls: WallSpec[];
  structures: StructSpec[];
  chests: ChestSpec[];
  torches: TorchSpec[];
  floors: FloorRectSpec[];
}

const G = CONFIG.BUILD_GRID_SIZE; // 64px

const TEMPLATES: Record<NpcClanId, NpcBaseTemplate> = {
  // 1. Timber Fang Palisade: Square wall perimeter + front gate, 3x3 Box Hut, corner Watchtower, Campfire, Chests
  fang: {
    totemOffset: { dx: 0, dy: 0 },
    walls: [
      { dx: -2 * G, dy: -4 * G, orientation: 'h' },
      { dx: 0, dy: -4 * G, orientation: 'h' },
      { dx: 2 * G, dy: -4 * G, orientation: 'h' },
      { dx: -4 * G, dy: -2 * G, orientation: 'v' },
      { dx: -4 * G, dy: 0, orientation: 'v' },
      { dx: -4 * G, dy: 2 * G, orientation: 'v' },
      { dx: 4 * G, dy: -2 * G, orientation: 'v' },
      { dx: 4 * G, dy: 0, orientation: 'v' },
      { dx: 4 * G, dy: 2 * G, orientation: 'v' },
      { dx: -3 * G, dy: 4 * G, orientation: 'h' },
      { dx: 3 * G, dy: 4 * G, orientation: 'h' }
    ],
    structures: [
      { kind: 'wall_gate', dx: 0, dy: 4 * G, rot: 0 },
      { kind: 'hut_box', dx: -2 * G, dy: -1.5 * G, rot: 0 },
      { kind: 'watchtower', dx: 2.5 * G, dy: -2.5 * G, rot: 0 },
      { kind: 'campfire', dx: 2 * G, dy: 1.5 * G, rot: 0 }
    ],
    chests: [
      { dx: -2.5 * G, dy: 2 * G, variant: 'chest' },
      { dx: -1.5 * G, dy: 2 * G, variant: 'chest' }
    ],
    torches: [
      { dx: -1.5 * G, dy: 4 * G, orientation: 'h' },
      { dx: 1.5 * G, dy: 4 * G, orientation: 'h' }
    ],
    floors: []
  },
  // 2. Stonehearth Courtyard Bastion: Connected Stone Floor plaza, staggered bastions, twin Watchtowers, Round Hut, Well
  ward: {
    totemOffset: { dx: 0, dy: 0 },
    walls: [
      { dx: -1.5 * G, dy: -4 * G, orientation: 'h' },
      { dx: 1.5 * G, dy: -4 * G, orientation: 'h' },
      { dx: -4 * G, dy: -1.5 * G, orientation: 'v' },
      { dx: 4 * G, dy: 1.5 * G, orientation: 'v' },
      { dx: -1.5 * G, dy: 4 * G, orientation: 'h' },
      { dx: 1.5 * G, dy: 4 * G, orientation: 'h' }
    ],
    structures: [
      { kind: 'hut', dx: -2 * G, dy: -1.5 * G, rot: 0 },
      { kind: 'watchtower', dx: -3 * G, dy: 2.5 * G, rot: 0 },
      { kind: 'watchtower', dx: 3 * G, dy: -2.5 * G, rot: 0 },
      { kind: 'well_water', dx: 2 * G, dy: 1.5 * G, rot: 0 },
      { kind: 'cooking_pot', dx: 2 * G, dy: -0.5 * G, rot: 0 }
    ],
    chests: [{ dx: -1.5 * G, dy: 2 * G, variant: 'chest' }],
    torches: [
      { dx: 0, dy: -4 * G, orientation: 'h' },
      { dx: 0, dy: 4 * G, orientation: 'h' }
    ],
    floors: [{ minTileX: -3, maxTileX: 2, minTileY: -3, maxTileY: 2, kind: 'stone_tile' }]
  },
  // 3. Sunstalker Timber-Deck Outpost: Wooden Floor war-court, twin 3x3 Box Huts, flanking palisades, Barrels & Benches
  sun: {
    totemOffset: { dx: 0, dy: -0.5 * G },
    walls: [
      { dx: -2.5 * G, dy: -4 * G, orientation: 'h' },
      { dx: 2.5 * G, dy: -4 * G, orientation: 'h' },
      { dx: -4.5 * G, dy: -1 * G, orientation: 'v' },
      { dx: -4.5 * G, dy: 1 * G, orientation: 'v' },
      { dx: 4.5 * G, dy: -1 * G, orientation: 'v' },
      { dx: 4.5 * G, dy: 1 * G, orientation: 'v' },
      { dx: -2.5 * G, dy: 4 * G, orientation: 'h' },
      { dx: 2.5 * G, dy: 4 * G, orientation: 'h' }
    ],
    structures: [
      { kind: 'hut_box', dx: -2.5 * G, dy: -1 * G, rot: 0 },
      { kind: 'hut_box', dx: 2.5 * G, dy: -1 * G, rot: 0 },
      { kind: 'campfire', dx: 0, dy: 2 * G, rot: 0 },
      { kind: 'bench_chair', dx: 0, dy: 3 * G, rot: 0 }
    ],
    chests: [
      { dx: -2.5 * G, dy: 2 * G, variant: 'barrel' },
      { dx: -1.5 * G, dy: 2 * G, variant: 'barrel' },
      { dx: 2.5 * G, dy: 2 * G, variant: 'barrel' }
    ],
    torches: [
      { dx: -4.5 * G, dy: 0, orientation: 'v' },
      { dx: 4.5 * G, dy: 0, orientation: 'v' }
    ],
    floors: [{ minTileX: -3, maxTileX: 3, minTileY: -2, maxTileY: 2, kind: 'wooden_tile' }]
  },
  // 4. Ironbough War-Hall Citadel: Grand 7x6 Townhall + fortified palisade + Gate + Watchtower + Haybales + Composter
  iron: {
    totemOffset: { dx: 3 * G, dy: 0 },
    walls: [
      { dx: -4 * G, dy: -5 * G, orientation: 'h' },
      { dx: -2 * G, dy: -5 * G, orientation: 'h' },
      { dx: 0, dy: -5 * G, orientation: 'h' },
      { dx: 2 * G, dy: -5 * G, orientation: 'h' },
      { dx: 4 * G, dy: -5 * G, orientation: 'h' },
      { dx: -5 * G, dy: -3 * G, orientation: 'v' },
      { dx: -5 * G, dy: -1 * G, orientation: 'v' },
      { dx: -5 * G, dy: 1 * G, orientation: 'v' },
      { dx: -5 * G, dy: 3 * G, orientation: 'v' },
      { dx: 5 * G, dy: -3 * G, orientation: 'v' },
      { dx: 5 * G, dy: -1 * G, orientation: 'v' },
      { dx: 5 * G, dy: 1 * G, orientation: 'v' },
      { dx: 5 * G, dy: 3 * G, orientation: 'v' },
      { dx: -3.5 * G, dy: 5 * G, orientation: 'h' },
      { dx: 3.5 * G, dy: 5 * G, orientation: 'h' }
    ],
    structures: [
      { kind: 'wall_gate', dx: 0, dy: 5 * G, rot: 0 },
      { kind: 'townhall', dx: -1 * G, dy: -1 * G, rot: 0 },
      { kind: 'watchtower', dx: 3.5 * G, dy: -3 * G, rot: 0 },
      { kind: 'campfire', dx: 3 * G, dy: 2.5 * G, rot: 0 },
      { kind: 'composter', dx: -3.5 * G, dy: 3.5 * G, rot: 0 },
      { kind: 'haybale', dx: -2.5 * G, dy: 3.5 * G, rot: 0 }
    ],
    chests: [
      { dx: 2 * G, dy: 3.5 * G, variant: 'chest' },
      { dx: 3 * G, dy: 3.5 * G, variant: 'barrel' }
    ],
    torches: [
      { dx: -1.5 * G, dy: 5 * G, orientation: 'h' },
      { dx: 1.5 * G, dy: 5 * G, orientation: 'h' }
    ],
    floors: []
  }
};

export function materializeNpcBase(
  ctx: WorldRoomContext,
  campId: number,
  clanId: NpcClanId,
  rawCenterX: number,
  rawCenterY: number,
  islandIndex: number,
  dayNumber: number,
  now: number
): NpcTribeCamp {
  const spec = NPC_CLAN_SPECS[clanId];
  const tpl = TEMPLATES[clanId];
  const centerX = snapGridLine(rawCenterX);
  const centerY = snapGridLine(rawCenterY);
  const tribeId = `npc_tribe_${campId}`;
  const ownerId = `npc_owner_${campId}`;
  const spawnProtectedUntil = now + CONFIG.NPC_TRIBE_SPAWN_PROTECTION_MS;

  const camp: NpcTribeCamp = {
    id: campId,
    clanId,
    tribeId,
    tribeTag: spec.tag,
    islandIndex,
    centerX,
    centerY,
    totemId: 0,
    wallIds: [],
    structureIds: [],
    chestIds: [],
    torchIds: [],
    floorTileKeys: [],
    npcIds: [],
    spawnedAt: now,
    spawnedDay: dayNumber,
    expiresAt: now + CONFIG.DAY_CYCLE_MS,
    spawnProtectedUntil,
    isAwake: false,
    lastCombatAt: 0
  };

  // 1. Floor Tiles (Stone / Wooden plazas)
  for (const fr of tpl.floors) {
    for (let tx = fr.minTileX; tx <= fr.maxTileX; tx++) {
      for (let ty = fr.minTileY; ty <= fr.maxTileY; ty++) {
        const fx = snapTileCenter(centerX + tx * G);
        const fy = snapTileCenter(centerY + ty * G);
        const key = floorTileKey(fx, fy);
        if (ctx.placedFloorTiles.has(key)) continue;
        const tile: WorldFloorTile = {
          id: ctx.nextFloorTileId(),
          key,
          gx: fx,
          gy: fy,
          kind: fr.kind,
          ownerId,
          tribeId,
          createdAt: now
        };
        ctx.placedFloorTiles.set(key, tile);
        camp.floorTileKeys.push(key);
        ctx.emitRosterEvent({ type: 'FLOOR_TILE_PLACED', tile });
      }
    }
  }

  // 2. NPC Tribe Totem (centerpiece with 30s spawn protection & NPC tribe flag!)
  const totemX = snapGridLine(centerX + tpl.totemOffset.dx);
  const totemY = snapGridLine(centerY + tpl.totemOffset.dy);
  const totem: WorldPlacedTotem = {
    id: ctx.nextTotemId(),
    tribeId,
    tribeTag: spec.tag,
    tribeName: spec.name,
    ownerId,
    x: totemX,
    y: totemY,
    claimX: centerX,
    claimY: centerY,
    radius: CONFIG.TOTEM_RADIUS,
    level: 1,
    sizeTiles: CONFIG.NPC_TRIBE_CLAIM_TILES,
    hp: CONFIG.NPC_TRIBE_TOTEM_MAX_HP,
    maxHp: CONFIG.NPC_TRIBE_TOTEM_MAX_HP,
    huntCounts: ctx.totemService.createEmptyHuntCounts(),
    createdAt: now,
    lastDamagedAt: 0,
    isNpcTribe: true,
    npcClanId: clanId,
    spawnProtectedUntil
  };
  ctx.placedTotems.set(totem.id, totem);
  ctx.world.addSolidCollider({ kind: 'totem', id: totem.id, x: totem.x, y: totem.y, radius: totem.radius });
  camp.totemId = totem.id;
  ctx.emitRosterEvent({ type: 'TOTEM_PLACED', totem: ctx.totemService.serializeTotem(totem) });

  // 3. Palisade Walls
  for (const w of tpl.walls) {
    const wx = snapGridLine(centerX + w.dx);
    const wy = snapGridLine(centerY + w.dy);
    const length = w.length ?? CONFIG.WALL_LENGTH;
    const thickness = CONFIG.WALL_THICKNESS;
    const wall: WorldPlacedWall = {
      id: ctx.nextWallId(),
      x: wx,
      y: wy,
      orientation: w.orientation,
      length,
      thickness,
      hp: 420,
      maxHp: 420,
      ownerId,
      tribeId,
      createdAt: now,
      lastDamagedAt: 0
    };
    ctx.placedWalls.set(wall.id, wall);
    const { halfW, halfH } = getWallHalfExtents(wall);
    ctx.world.addBoxCollider({ kind: 'wall', id: wall.id, x: wall.x, y: wall.y, halfW, halfH });
    camp.wallIds.push(wall.id);
    ctx.emitRosterEvent({ type: 'WALL_PLACED', wall });
  }

  // 4. Multi-Tile Structures (Huts, Townhall, Watchtowers, Campfires, Gates, Wells, etc.)
  for (const st of tpl.structures) {
    const stSpec = getStructurePlacementSpec(st.kind);
    const sx = st.kind === 'wall_gate' ? snapGridLine(centerX + st.dx) : snapTileCenter(centerX + st.dx);
    const sy = st.kind === 'wall_gate' ? snapGridLine(centerY + st.dy) : snapTileCenter(centerY + st.dy);
    const s: WorldPlacedStructure = {
      id: ctx.nextStructureId(),
      kind: st.kind,
      x: sx,
      y: sy,
      tilesW: stSpec.tilesW,
      tilesH: stSpec.tilesH,
      rotationQuarter: st.rot ?? 0,
      hp: Math.min(stSpec.maxHp, st.kind === 'townhall' ? 1400 : 520),
      maxHp: Math.min(stSpec.maxHp, st.kind === 'townhall' ? 1400 : 520),
      ownerId,
      tribeId,
      createdAt: now,
      lastDamagedAt: 0,
      ...(st.kind === 'campfire' ? { litUntil: now + CONFIG.DAY_CYCLE_MS } : {}),
      ...(st.kind === 'cooking_pot' ? { litUntil: now + CONFIG.DAY_CYCLE_MS } : {}),
      ...(st.kind === 'wall_gate' ? { gateOpen: false } : {})
    };
    ctx.placedStructures.set(s.id, s);
    ctx.registerStructureColliders(s);
    camp.structureIds.push(s.id);
    ctx.emitRosterEvent({ type: 'STRUCTURE_PLACED', structure: s });
  }

  // 5. Loot Chests / Storage Barrels
  for (const ch of tpl.chests) {
    const cx = snapTileCenter(centerX + ch.dx);
    const cy = snapTileCenter(centerY + ch.dy);
    const slots = Array(CONFIG.CHEST_SLOTS).fill(null);
    slots[0] = { itemId: 'arrow', count: 12 };
    slots[1] = { itemId: 'wood', count: 16 };
    slots[2] = { itemId: 'stone', count: 12 };
    const chest: WorldPlacedChest = {
      id: ctx.nextChestId(),
      x: cx,
      y: cy,
      radius: 26,
      variant: ch.variant || 'chest',
      ownerId,
      ownerTribeId: tribeId,
      signItemId: 'arrow',
      slots,
      createdAt: now
    };
    ctx.placedChests.set(chest.id, chest);
    ctx.world.addSolidCollider({ kind: 'chest', id: chest.id, x: chest.x, y: chest.y, radius: chest.radius });
    camp.chestIds.push(chest.id);
    ctx.emitRosterEvent({
      type: 'CHEST_PLACED',
      chest: {
        id: chest.id, x: chest.x, y: chest.y, radius: chest.radius,
        variant: chest.variant, ownerId: chest.ownerId, ownerTribeId: chest.ownerTribeId, signItemId: chest.signItemId
      }
    });
  }

  // 6. Torches
  for (const t of tpl.torches) {
    const torch: WorldPlacedTorch = {
      id: ctx.nextTorchId(),
      x: snapGridLine(centerX + t.dx),
      y: snapGridLine(centerY + t.dy),
      orientation: t.orientation || 'h',
      ownerId,
      ownerTribeId: tribeId,
      createdAt: now
    };
    ctx.placedTorches.set(torch.id, torch);
    camp.torchIds.push(torch.id);
    ctx.emitRosterEvent({ type: 'TORCH_PLACED', torch });
  }

  return camp;
}

export function dematerializeNpcBase(
  ctx: WorldRoomContext,
  camp: NpcTribeCamp,
  dropTreasuryLoot: boolean
): void {
  const totem = ctx.placedTotems.get(camp.totemId);
  if (totem) {
    ctx.placedTotems.delete(totem.id);
    ctx.world.removeSolidCollider('totem', totem.id, totem.x, totem.y, totem.radius);
    ctx.emitRosterEvent({ type: 'TOTEM_HIT', id: totem.id, hp: 0, maxHp: totem.maxHp, destroyed: true });
  }
  for (const wid of camp.wallIds) {
    const w = ctx.placedWalls.get(wid);
    if (!w) continue;
    const { halfW, halfH } = getWallHalfExtents(w);
    ctx.placedWalls.delete(wid);
    ctx.world.removeBoxCollider('wall', w.id, w.x, w.y, halfW, halfH);
    ctx.emitRosterEvent({ type: 'WALL_HIT', id: w.id, hp: 0, maxHp: w.maxHp, destroyed: true });
  }
  for (const sid of camp.structureIds) {
    const s = ctx.placedStructures.get(sid);
    if (!s) continue;
    ctx.removeStructureEntity(s);
    ctx.emitRosterEvent({ type: 'STRUCTURE_HIT', id: s.id, hp: 0, maxHp: s.maxHp, destroyed: true });
  }
  for (const cid of camp.chestIds) {
    const c = ctx.placedChests.get(cid);
    if (!c) continue;
    ctx.placedChests.delete(cid);
    ctx.world.removeSolidCollider('chest', c.id, c.x, c.y, c.radius);
    ctx.emitRosterEvent({ type: 'CHEST_REMOVED', id: c.id });
  }
  for (const tid of camp.torchIds) {
    if (ctx.placedTorches.delete(tid)) {
      ctx.emitRosterEvent({ type: 'TORCH_REMOVED', id: tid });
    }
  }
  for (const key of camp.floorTileKeys) {
    const ft = ctx.placedFloorTiles.get(key);
    if (!ft) continue;
    ctx.placedFloorTiles.delete(key);
    ctx.emitRosterEvent({ type: 'FLOOR_TILE_REMOVED', id: ft.id, key });
  }

  if (dropTreasuryLoot) {
    const spec = NPC_CLAN_SPECS[camp.clanId];
    for (const d of spec.treasuryDrops) {
      ctx.spawnGroundDrop(d.itemId, d.count, camp.centerX, camp.centerY);
    }
  }
}
