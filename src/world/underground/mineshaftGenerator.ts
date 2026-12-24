import { CONFIG } from '../../config/index.js';
import { getItemDef } from '../../data/items/index.js';
import type { InventorySlotItem, RockSizeTier, WorldRockNode } from '../../models/types.js';
import {
  ARCHIPELAGO_ISLANDS,
  BEACH_BAND_PX,
  getIslandSignedDistance
} from '../terrain/islandArchipelago.js';
import { isPointInMainlandRiver } from '../terrain/mainlandRiver.js';
import { createSeededRng } from '../terrain/terrainContours.js';
import {
  CAVE_BASE_DROP_BY_TIER,
  CAVE_COAL_HP_BY_TIER,
  CAVE_ROCK_RADIUS_BY_TIER,
  CAVE_STONE_HP_BY_TIER,
  IRON_ROCK_BONUS_STONE_BY_TIER,
  IRON_ROCK_DROP_RANGE_BY_TIER,
  IRON_ROCK_HP_BY_TIER,
  getSurfaceCaveEntrances
} from './caveGeography.js';

import {
  populateMineshaftDecorations,
  type MineshaftCrateProp, type MineshaftMinecartProp, type MineshaftMinecartVariant,
  type MineshaftPropKind, type MineshaftTorchSpot, type MineshaftWallSide
} from './mineshaftDecoration.js';

export type {
  MineshaftCrateProp, MineshaftMinecartProp, MineshaftMinecartVariant,
  MineshaftPropKind, MineshaftTorchSpot, MineshaftWallSide
};

export const MINESHAFT_TILE_SIZE = 180;
export const MINESHAFT_COLS = 17;
export const MINESHAFT_ROWS = 11;
export const MINESHAFT_PORTAL_INTERACT_RADIUS = 175;
export const MIN_CAVE_TO_MINESHAFT_SPACING_PX = 2400;
export const MIN_COMPACT_CAVE_TO_MINESHAFT_SPACING_PX = 900;
export const MINESHAFT_RESET_INTERVAL_DAYS = 2;

export interface SurfaceMineshaftPortal {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly islandId: number;
  readonly regionName: string;
  readonly isSnow: boolean;
}

export interface MineshaftRailSegment {
  readonly col: number;
  readonly row: number;
  readonly horiz: boolean;
  readonly broken: boolean;
}

export interface MineshaftBeamSegment {
  readonly col: number;
  readonly row: number;
  readonly horiz: boolean;
}

export interface MineshaftWebSpot {
  readonly col: number;
  readonly row: number;
  readonly corner: 0 | 1 | 2 | 3;
}

export interface MineshaftLootChest {
  readonly id: number;
  readonly shaftId: number;
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly slots: Array<InventorySlotItem | null>;
}

export interface MineshaftInstanceState {
  readonly shaftId: number;
  readonly layoutSeed: number;
  readonly generatedOnDay: number;
  readonly cols: number;
  readonly rows: number;
  readonly tileSize: number;
  /** Row-major 0=solid rock, 1=corridor, 2=chamber */
  readonly grid: number[];
  readonly depthMap: number[];
  readonly entryCol: number;
  readonly entryRow: number;
  readonly spawnX: number;
  readonly spawnY: number;
  readonly exitX: number;
  readonly exitY: number;
  readonly rails: MineshaftRailSegment[];
  readonly beams: MineshaftBeamSegment[];
  readonly torches: MineshaftTorchSpot[];
  readonly webs: MineshaftWebSpot[];
  readonly crates: MineshaftCrateProp[];
  readonly minecarts: MineshaftMinecartProp[];
  readonly rocksById: Map<number, WorldRockNode>;
  readonly chestsById: Map<number, MineshaftLootChest>;
}

export interface SerializedMineshaftLayout {
  shaftId: number;
  layoutSeed: number;
  generatedOnDay: number;
  cols: number;
  rows: number;
  tileSize: number;
  grid: number[];
  depthMap: number[];
  spawnX: number;
  spawnY: number;
  exitX: number;
  exitY: number;
  rails: MineshaftRailSegment[];
  beams: MineshaftBeamSegment[];
  torches: MineshaftTorchSpot[];
  webs: MineshaftWebSpot[];
  crates: MineshaftCrateProp[];
  minecarts: MineshaftMinecartProp[];
  rocks: Array<{
    id: number;
    kind: 0 | 1 | 2 | 3 | 4 | 5 | 6;
    sizeTier: RockSizeTier;
    x: number;
    y: number;
    radius: number;
    hasCoal: boolean;
    hasIron?: boolean;
    dropItemId: 'stone' | 'coal' | 'iron_ore';
    dropCount: number;
    hp: number;
    maxHp: number;
    destroyed: boolean;
  }>;
  chests: Array<{
    id: number;
    x: number;
    y: number;
    radius: number;
  }>;
}

const portalCacheByKey = new Map<string, SurfaceMineshaftPortal[]>();

export function getSurfaceMineshaftPortals(
  worldSeed: number,
  worldSize: number
): readonly SurfaceMineshaftPortal[] {
  const key = `${worldSeed}:${worldSize}`;
  const cached = portalCacheByKey.get(key);
  if (cached) return cached;

  const rng = createSeededRng((worldSeed ^ 0xbb67ae85) >>> 0);
  const caveEntrances = getSurfaceCaveEntrances(worldSeed, worldSize);
  const portals: SurfaceMineshaftPortal[] = [];
  let nextId = 1;

  const isClearOfCaves = (x: number, y: number, minCaveDist: number): boolean => {
    for (let i = 0; i < caveEntrances.length; i++) {
      if (Math.hypot(caveEntrances[i].x - x, caveEntrances[i].y - y) < minCaveDist) return false;
    }
    return true;
  };

  if (worldSize < 50000) {
    const cx = worldSize * 0.5;
    const cy = worldSize * 0.5;
    const span = Math.max(700, Math.min(2600, worldSize * 0.24));
    const maxOffset = Math.max(360, worldSize * 0.5 - 360);
    const axisDist = Math.round(Math.min(maxOffset, Math.max(1020, span * 1.15)));
    const names = ['Old Timber Shaft', 'Collapsed Rail Shaft'] as const;
    const candidates: ReadonlyArray<readonly [number, number]> = [
      [cx, cy - axisDist],
      [cx, cy + axisDist],
      [cx, worldSize - 360],
      [cx, 360],
      [cx + axisDist, cy],
      [cx - axisDist, cy],
      [cx + Math.round(axisDist * 0.72), cy - Math.round(axisDist * 0.72)],
      [cx - Math.round(axisDist * 0.72), cy + Math.round(axisDist * 0.72)],
      [cx + Math.round(axisDist * 0.72), cy + Math.round(axisDist * 0.72)],
      [cx - Math.round(axisDist * 0.72), cy - Math.round(axisDist * 0.72)]
    ];
    for (let i = 0; i < candidates.length && portals.length < 2; i++) {
      const px = Math.round(Math.max(360, Math.min(worldSize - 360, candidates[i][0])));
      const py = Math.round(Math.max(360, Math.min(worldSize - 360, candidates[i][1])));
      if (!isClearOfCaves(px, py, MIN_COMPACT_CAVE_TO_MINESHAFT_SPACING_PX)) continue;
      let tooCloseToShaft = false;
      for (let j = 0; j < portals.length; j++) {
        if (Math.hypot(portals[j].x - px, portals[j].y - py) < MIN_COMPACT_CAVE_TO_MINESHAFT_SPACING_PX) {
          tooCloseToShaft = true;
          break;
        }
      }
      if (tooCloseToShaft) continue;
      portals.push({
        id: nextId++,
        x: px,
        y: py,
        islandId: 0,
        regionName: names[portals.length],
        isSnow: false
      });
    }
  } else {
    const isClear = (x: number, y: number): boolean => {
      if (!isClearOfCaves(x, y, MIN_CAVE_TO_MINESHAFT_SPACING_PX)) return false;
      for (let i = 0; i < portals.length; i++) {
        if (Math.hypot(portals[i].x - x, portals[i].y - y) < 5200) return false;
      }
      return true;
    };

    const mainIsl = ARCHIPELAGO_ISLANDS[0];
    const starterSpots: ReadonlyArray<[number, number, string]> = [
      [261320, 259420, 'Heartland Ruined Mineshaft'],
      [258840, 260920, 'Old Timber Mineshaft']
    ];
    for (const [sx, sy, name] of starterSpots) {
      if (isPointInMainlandRiver(sx, sy, worldSize, 460)) continue;
      if (getIslandSignedDistance(mainIsl, sx, sy) > -(BEACH_BAND_PX + 750)) continue;
      if (!isClear(sx, sy)) continue;
      portals.push({ id: nextId++, x: sx, y: sy, islandId: mainIsl.id, regionName: name, isSnow: false });
    }

    for (let idx = 0; idx < ARCHIPELAGO_ISLANDS.length; idx++) {
      const isl = ARCHIPELAGO_ISLANDS[idx];
      const desired = isl.isMain ? 3 : isl.isContinent ? 2 : 1;
      const bb = isl.bbox;
      let placed = 0;
      for (let attempt = 0; attempt < desired * 24 && placed < desired; attempt++) {
        const px = bb.minX + rng() * (bb.maxX - bb.minX);
        const py = bb.minY + rng() * (bb.maxY - bb.minY);
        if (getIslandSignedDistance(isl, px, py) > -(BEACH_BAND_PX + 950)) continue;
        if (isl.biome === 'oak' && isPointInMainlandRiver(px, py, worldSize, 520)) continue;
        if (!isClear(px, py)) continue;
        portals.push({
          id: nextId++,
          x: Math.round(px),
          y: Math.round(py),
          islandId: isl.id,
          regionName: `${isl.name} Ruined Shaft`,
          isSnow: isl.biome === 'snow'
        });
        placed++;
      }
    }
  }

  portalCacheByKey.set(key, portals);
  return portals;
}

/**
 * Rolls randomized Ruined Mineshaft loot chest contents scattered across random empty slots:
 * - Arrows (`arrow`): chance to roll 16, 12, or 10 arrows
 * - Stone Pickaxe (`stone_pickaxe`): chance to roll up to 2x full-durability pickaxes
 * - Raw Iron Ore (`iron_ore`): chance to roll 16, 10, 4, or 2 iron ore
 */
export function rollMineshaftChestSlots(
  rng: () => number,
  depthFrac: number
): Array<InventorySlotItem | null> {
  const slots: Array<InventorySlotItem | null> = Array.from(
    { length: CONFIG.CHEST_SLOTS },
    () => null
  );

  const placeInRandomSlot = (item: InventorySlotItem): void => {
    const empties: number[] = [];
    for (let i = 0; i < slots.length; i++) {
      if (slots[i] === null) empties.push(i);
    }
    if (empties.length === 0) return;
    const chosen = empties[Math.floor(rng() * empties.length)];
    slots[chosen] = item;
  };

  // 1. Arrows (16 / 12 / 10)
  if (rng() < 0.86) {
    const ar = rng();
    const arrowQty = ar < 0.32 ? 16 : ar < 0.66 ? 12 : 10;
    placeInRandomSlot({ itemId: 'arrow', count: arrowQty });
  }

  // 2. Stone Pickaxe (2x)
  const stonePickDef = getItemDef('stone_pickaxe');
  const maxDur = stonePickDef?.maxDurability;
  if (rng() < 0.72) {
    const pickCount = rng() < 0.68 ? 2 : 1;
    for (let p = 0; p < pickCount; p++) {
      placeInRandomSlot({
        itemId: 'stone_pickaxe',
        count: 1,
        ...(typeof maxDur === 'number' ? { durability: maxDur } : {})
      });
    }
  }

  // 3. Raw Iron Ore (16 / 10 / 4 / 2)
  if (rng() < 0.88) {
    const ir = rng() + depthFrac * 0.14;
    const ironQty = ir >= 0.94 ? 16 : ir >= 0.72 ? 10 : ir >= 0.36 ? 4 : 2;
    placeInRandomSlot({ itemId: 'iron_ore', count: ironQty });
  }

  return slots;
}

export function generateMineshaftInstance(
  shaftId: number,
  layoutSeed: number,
  generatedOnDay: number
): MineshaftInstanceState {
  const rng = createSeededRng(layoutSeed >>> 0);
  const cols = MINESHAFT_COLS;
  const rows = MINESHAFT_ROWS;
  const tileSize = MINESHAFT_TILE_SIZE;
  const grid = new Array<number>(cols * rows).fill(0);
  const depthMap = new Array<number>(cols * rows).fill(0);
  const rawRails: MineshaftRailSegment[] = [];
  const rawBeams: MineshaftBeamSegment[] = [];
  const rocksById = new Map<number, WorldRockNode>();
  const chestsById = new Map<number, MineshaftLootChest>();

  const setCell = (c: number, r: number, kind: number, depth: number) => {
    if (c < 1 || c >= cols - 1 || r < 1 || r >= rows - 1) return;
    const idx = r * cols + c;
    if (grid[idx] < kind) grid[idx] = kind;
    if (depth > depthMap[idx]) depthMap[idx] = depth;
  };

  const entryCol = 1;
  const entryRow = Math.floor(rows / 2);

  const carveLine = (c0: number, r0: number, dc: number, dr: number, len: number, baseDepth: number) => {
    let c = c0;
    let r = r0;
    for (let s = 0; s < len; s++) {
      if (c < 1 || c >= cols - 1 || r < 1 || r >= rows - 1) break;
      setCell(c, r, 1, baseDepth + s);
      if (s % 2 === 1) rawBeams.push({ col: c, row: r, horiz: dc !== 0 });
      if (rng() < 0.72) rawRails.push({ col: c, row: r, horiz: dc !== 0, broken: rng() < 0.28 });
      c += dc;
      r += dr;
    }
    return {
      c: Math.max(1, Math.min(cols - 2, c - dc)),
      r: Math.max(1, Math.min(rows - 2, r - dr))
    };
  };

  // 1. Main entry shaft heading east into central ruined junction room
  const mainLen = 5 + Math.floor(rng() * 4);
  const mid = carveLine(entryCol, entryRow, 1, 0, mainLen, 0);
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = 0; dc <= 1; dc++) {
      setCell(mid.c + dc, mid.r + dr, 2, mainLen);
    }
  }

  // 2. North branching corridor -> Deep North-East Ore Chamber
  const nLen = 2 + Math.floor(rng() * 2);
  const nEnd = carveLine(mid.c, mid.r, 0, -1, nLen + 1, mainLen);
  const neEnd = carveLine(nEnd.c, nEnd.r, 1, 0, 4 + Math.floor(rng() * 5), mainLen + nLen);
  for (let dr = 0; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      setCell(neEnd.c + dc, neEnd.r + dr, 2, mainLen + nLen + 6);
    }
  }

  // 3. South branching corridor -> Deep South-East Iron Vein Chamber
  const sLen = 2 + Math.floor(rng() * 2);
  const sEnd = carveLine(mid.c + 1, mid.r, 0, 1, sLen + 1, mainLen);
  const seEnd = carveLine(sEnd.c, sEnd.r, 1, 0, 4 + Math.floor(rng() * 4), mainLen + sLen);
  for (let dr = -1; dr <= 0; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      setCell(seEnd.c + dc, seEnd.r + dr, 2, mainLen + sLen + 6);
    }
  }

  // 4. Optional randomized side spur
  if (rng() < 0.85) {
    carveLine(Math.max(2, mid.c - 2), entryRow, 0, rng() < 0.5 ? -1 : 1, 3 + Math.floor(rng() * 2), 3);
  }

  const exitX = Math.round((entryCol + 0.32) * tileSize);
  const exitY = Math.round((entryRow + 0.5) * tileSize);
  const spawnX = Math.round((entryCol + 0.92) * tileSize);
  const spawnY = Math.round((entryRow + 0.5) * tileSize);

  // 5. Collect carved cells for rocks & randomly placed Loot Chests
  const maxDepth = Math.max(10, mainLen + 9);
  const openCells: Array<{ c: number; r: number; depthFrac: number; isRoom: boolean }> = [];
  for (let r = 1; r < rows - 1; r++) {
    for (let c = 1; c < cols - 1; c++) {
      const cellVal = grid[r * cols + c];
      if (!cellVal) continue;
      if (c <= entryCol + 1 && Math.abs(r - entryRow) <= 1) continue;
      const depthFrac = Math.min(1, depthMap[r * cols + c] / maxDepth);
      openCells.push({ c, r, depthFrac, isRoom: cellVal === 2 });
    }
  }

  // 6. Place 3-4 Randomized Lootable Mineshaft Chests across the corridors/chambers!
  // Chest IDs sit in a dedicated namespace >= 900_000 so they NEVER collide with surface player chests!
  const chestCandidates = openCells.slice();
  const desiredChests = 3 + (rng() < 0.4 ? 1 : 0);
  const chestPositions: Array<{ x: number; y: number }> = [];
  for (let ch = 0; ch < desiredChests && chestCandidates.length > 0; ch++) {
    const pickIdx = Math.floor(rng() * chestCandidates.length);
    const chosen = chestCandidates.splice(pickIdx, 1)[0];
    const cx = Math.round((chosen.c + 0.32 + rng() * 0.36) * tileSize);
    const cy = Math.round((chosen.r + 0.32 + rng() * 0.36) * tileSize);
    const chestId = 900_000 + shaftId * 100 + ch + 1;
    chestPositions.push({ x: cx, y: cy });
    chestsById.set(chestId, {
      id: chestId,
      shaftId,
      x: cx,
      y: cy,
      radius: 30,
      slots: rollMineshaftChestSlots(rng, chosen.depthFrac)
    });
  }

  // 7. Depth-Scaled Rock & Iron Ore Spawns (dive deeper into shaft -> much richer Iron Ore!)
  let rockSeq = 1;
  for (let i = 0; i < openCells.length; i++) {
    const cell = openCells[i];
    const prob = cell.isRoom ? 0.65 : 0.34;
    if (rng() >= prob) continue;

    const rx = Math.round((cell.c + 0.24 + rng() * 0.52) * tileSize);
    const ry = Math.round((cell.r + 0.24 + rng() * 0.52) * tileSize);
    let overlapsChest = false;
    for (let k = 0; k < chestPositions.length; k++) {
      if (Math.hypot(chestPositions[k].x - rx, chestPositions[k].y - ry) < 88) {
        overlapsChest = true;
        break;
      }
    }
    if (overlapsChest) continue;

    // Stone + Coal remain dominant (~80%), with ~20% overall Iron Ore scaling slightly deeper in the shaft
    const ironChance = cell.depthFrac < 0.32 ? 0.08 : cell.depthFrac < 0.62 ? 0.20 : 0.30;
    const coalChance = 0.34;
    const oreRoll = rng();
    const isIron = oreRoll < ironChance;
    const isCoal = !isIron && oreRoll < ironChance + coalChance;

    const tierRoll = rng();
    const sizeTier: RockSizeTier = cell.isRoom
      ? tierRoll < 0.28 ? 'S' : tierRoll < 0.74 ? 'M' : 'L'
      : tierRoll < 0.58 ? 'S' : 'M';
    const radius = Math.min(sizeTier === 'L' ? 68 : CAVE_ROCK_RADIUS_BY_TIER[sizeTier], 68);
    const rockId = 50_000_000 + shaftId * 1000 + rockSeq++;
    const variant = (Math.floor(rng() * 4) & 3) as 0 | 1 | 2 | 3;

    let maxHp: number;
    let dropItemId: 'stone' | 'coal' | 'iron_ore';
    let dropCount: number;
    let bonusStoneDrops: number | undefined;
    if (isIron) {
      maxHp = IRON_ROCK_HP_BY_TIER[sizeTier];
      dropItemId = 'iron_ore';
      const [dMin, dMax] = IRON_ROCK_DROP_RANGE_BY_TIER[sizeTier];
      dropCount = dMin + Math.floor(rng() * (dMax - dMin + 1));
      bonusStoneDrops = IRON_ROCK_BONUS_STONE_BY_TIER[sizeTier];
    } else if (isCoal) {
      maxHp = CAVE_COAL_HP_BY_TIER[sizeTier];
      dropItemId = 'coal';
      dropCount = CAVE_BASE_DROP_BY_TIER[sizeTier];
    } else {
      maxHp = CAVE_STONE_HP_BY_TIER[sizeTier];
      dropItemId = 'stone';
      dropCount = CAVE_BASE_DROP_BY_TIER[sizeTier];
    }

    rocksById.set(rockId, {
      id: rockId,
      kind: variant,
      sizeTier,
      x: rx,
      y: ry,
      radius,
      rotation: 0,
      hasCoal: isCoal,
      hasIron: isIron,
      dropItemId,
      dropCount,
      ...(bonusStoneDrops ? { bonusStoneDrops } : {}),
      hp: maxHp,
      maxHp,
      destroyedAt: null,
      isSnow: false
    });
  }

  // 8. Finalize wall-anchored beams, connected rails, minecarts, wall torches, crates & corner webs
  const decorated = populateMineshaftDecorations({
    cols, rows, tileSize, grid, depthMap, entryCol, entryRow,
    spawnX, spawnY, exitX, exitY, rawRails, rawBeams,
    chestPositions, rockPositions: Array.from(rocksById.values()), rng
  });

  return {
    shaftId, layoutSeed, generatedOnDay, cols, rows, tileSize,
    grid, depthMap, entryCol, entryRow, spawnX, spawnY, exitX, exitY,
    rails: decorated.rails, beams: decorated.beams, torches: decorated.torches,
    webs: decorated.webs, crates: decorated.crates, minecarts: decorated.minecarts,
    rocksById, chestsById
  };
}

export function resolveMineshaftWallCollision(
  inst: Pick<MineshaftInstanceState, 'cols' | 'rows' | 'tileSize' | 'grid' | 'spawnX' | 'spawnY'>,
  x: number,
  y: number,
  radius: number
): { x: number; y: number } {
  const ts = inst.tileSize;
  let rx = Math.max(ts + radius, Math.min((inst.cols - 1) * ts - radius, x));
  let ry = Math.max(ts + radius, Math.min((inst.rows - 1) * ts - radius, y));

  const minC = Math.max(0, Math.floor((rx - radius - 4) / ts));
  const maxC = Math.min(inst.cols - 1, Math.floor((rx + radius + 4) / ts));
  const minR = Math.max(0, Math.floor((ry - radius - 4) / ts));
  const maxR = Math.min(inst.rows - 1, Math.floor((ry + radius + 4) / ts));

  for (let pass = 0; pass < 2; pass++) {
    for (let r = minR; r <= maxR; r++) {
      for (let c = minC; c <= maxC; c++) {
        if (inst.grid[r * inst.cols + c] !== 0) continue;
        const bx0 = c * ts;
        const by0 = r * ts;
        const bx1 = bx0 + ts;
        const by1 = by0 + ts;
        const cx = Math.max(bx0, Math.min(rx, bx1));
        const cy = Math.max(by0, Math.min(ry, by1));
        const dx = rx - cx;
        const dy = ry - cy;
        const distSq = dx * dx + dy * dy;
        if (distSq < radius * radius) {
          if (distSq > 0.0001) {
            const dist = Math.sqrt(distSq);
            const push = radius - dist;
            rx += (dx / dist) * push;
            ry += (dy / dist) * push;
          } else {
            // Inside solid cell -> push toward nearest open tile center
            rx = inst.spawnX;
            ry = inst.spawnY;
          }
        }
      }
    }
  }
  return { x: rx, y: ry };
}

export function serializeMineshaftLayout(inst: MineshaftInstanceState): SerializedMineshaftLayout {
  return {
    shaftId: inst.shaftId,
    layoutSeed: inst.layoutSeed,
    generatedOnDay: inst.generatedOnDay,
    cols: inst.cols,
    rows: inst.rows,
    tileSize: inst.tileSize,
    grid: inst.grid,
    depthMap: inst.depthMap,
    spawnX: inst.spawnX,
    spawnY: inst.spawnY,
    exitX: inst.exitX,
    exitY: inst.exitY,
    rails: inst.rails,
    beams: inst.beams,
    torches: inst.torches,
    webs: inst.webs,
    crates: inst.crates,
    minecarts: inst.minecarts,
    rocks: Array.from(inst.rocksById.values()).map((r) => ({
      id: r.id,
      kind: r.kind,
      sizeTier: r.sizeTier,
      x: r.x,
      y: r.y,
      radius: r.radius,
      hasCoal: r.hasCoal,
      ...(r.hasIron ? { hasIron: true } : {}),
      dropItemId: r.dropItemId,
      dropCount: r.dropCount,
      hp: r.hp,
      maxHp: r.maxHp,
      destroyed: r.destroyedAt !== null
    })),
    chests: Array.from(inst.chestsById.values()).map((c) => ({
      id: c.id,
      x: c.x,
      y: c.y,
      radius: c.radius
    }))
  };
}
