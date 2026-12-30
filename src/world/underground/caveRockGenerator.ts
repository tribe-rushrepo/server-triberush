import { ISLET_ROCK_BASE, distanceToTrail } from './caveSpring.js';
import type { RockSizeTier, WorldRockNode } from '../../models/types.js';
import {
  CAVE_BASE_DROP_BY_TIER,
  CAVE_CHUNK_SIZE,
  CAVE_COAL_HP_BY_TIER,
  CAVE_ROCK_CELL_SIZE,
  CAVE_ROCK_RADIUS_BY_TIER,
  CAVE_STONE_HP_BY_TIER,
  IRON_ROCK_BONUS_STONE_BY_TIER,
  IRON_ROCK_DROP_RANGE_BY_TIER,
  IRON_ROCK_HP_BY_TIER,
  getCaveUndergroundExits,
  getSurfaceCaveEntrances,
  hashCave2D,
  pointToSegmentDist,
  sampleCaveFieldAt
} from './caveGeography.js';

/**
 * Deterministic 2048x2048 Cave Chunk Rock Generator (Lazy-loaded on Server, mirrored on Client).
 * - Guarantees a rich L/XL Iron Ore motherlode on every Water Cave central dry islet.
 * - Keeps Stone & Coal dominant overall while gently boosting Iron Ore share in deeper passages.
 */
export function generateCaveChunkRocks(
  worldSeed: number,
  chunkX: number,
  chunkY: number,
  worldSize: number
): WorldRockNode[] {
  const rocks: WorldRockNode[] = [];
  const startCellX = chunkX * (CAVE_CHUNK_SIZE / CAVE_ROCK_CELL_SIZE);
  const startCellY = chunkY * (CAVE_CHUNK_SIZE / CAVE_ROCK_CELL_SIZE);
  const cellsPerAxis = CAVE_CHUNK_SIZE / CAVE_ROCK_CELL_SIZE;
  const exits = getCaveUndergroundExits(worldSeed, worldSize);
  const entrances = getSurfaceCaveEntrances(worldSeed, worldSize);
  const minWx = chunkX * CAVE_CHUNK_SIZE;
  const maxWx = minWx + CAVE_CHUNK_SIZE;
  const minWy = chunkY * CAVE_CHUNK_SIZE;
  const maxWy = minWy + CAVE_CHUNK_SIZE;

  const pushGuaranteedIsletIron = (ix: number, iy: number, idSeed: number) => {
    if (ix < minWx || ix >= maxWx || iy < minWy || iy >= maxWy) return;
    const isXL = hashCave2D(Math.round(ix), Math.round(iy), worldSeed ^ 0x6b21a3c9) > 0.52;
    const sizeTier: RockSizeTier = isXL ? 'XL' : 'L';
    const maxHp = IRON_ROCK_HP_BY_TIER[sizeTier];
    const [dMin, dMax] = IRON_ROCK_DROP_RANGE_BY_TIER[sizeTier];
    const dropCount =
      dMin + Math.floor(hashCave2D(Math.round(ix), Math.round(iy), worldSeed ^ 0x4129b7e1) * (dMax - dMin + 1));
    rocks.push({
      id: ISLET_ROCK_BASE + (idSeed & 0x00ffffff),
      kind: (idSeed & 3) as 0 | 1 | 2 | 3,
      sizeTier,
      x: Math.round(ix),
      y: Math.round(iy),
      radius: CAVE_ROCK_RADIUS_BY_TIER[sizeTier],
      rotation: 0,
      hasCoal: false,
      hasIron: true,
      dropItemId: 'iron_ore',
      dropCount,
      bonusStoneDrops: IRON_ROCK_BONUS_STONE_BY_TIER[sizeTier],
      hp: maxHp,
      maxHp,
      destroyedAt: null,
      isSnow: false
    });
  };

  // Guarantee a rich L/XL Iron Ore motherlode on every Water Cave central islet in this chunk
  for (let i = 0; i < entrances.length; i++) {
    const e = entrances[i];
    pushGuaranteedIsletIron(e.waterCaveX - 18, e.waterCaveY + 12, e.id * 17 + 3);
  }
  const macroCell = 4096;
  const mcx = Math.floor((minWx + CAVE_CHUNK_SIZE * 0.5) / macroCell);
  const mcy = Math.floor((minWy + CAVE_CHUNK_SIZE * 0.5) / macroCell);
  if (hashCave2D(mcx, mcy, worldSeed ^ 0x3c6ef372) <= 0.38) {
    const lx = (mcx + 0.28 + hashCave2D(mcx, mcy, worldSeed ^ 0x510e527f) * 0.44) * macroCell;
    const ly = (mcy + 0.28 + hashCave2D(mcx, mcy, worldSeed ^ 0x9b05688c) * 0.44) * macroCell;
    pushGuaranteedIsletIron(lx - 24, ly + 14, 500_000 + (((mcx & 0x3ff) << 10) | (mcy & 0x3ff)));
  }

  for (let ly = 0; ly < cellsPerAxis; ly++) {
    for (let lx = 0; lx < cellsPerAxis; lx++) {
      const gx = startCellX + lx;
      const gy = startCellY + ly;
      const spawnRoll = hashCave2D(gx, gy, worldSeed ^ 0x243f6a88);
      if (spawnRoll > 0.34) continue;

      const rx = Math.round((gx + 0.18 + hashCave2D(gx, gy, worldSeed ^ 0x85a308d3) * 0.64) * CAVE_ROCK_CELL_SIZE);
      const ry = Math.round((gy + 0.18 + hashCave2D(gx, gy, worldSeed ^ 0x13198a2e) * 0.64) * CAVE_ROCK_CELL_SIZE);

      const field = sampleCaveFieldAt(rx, ry, worldSeed, worldSize);
      if (field.openness < 0.18 || field.waterDepth > 0.04) continue;

      // Reserve the dry trail and a mining apron, including across chunk seams.
      if (entrances.some(e => Math.abs(rx - e.waterCaveX) < 2100 && Math.abs(ry - e.waterCaveY) < 2100 &&
        (distanceToTrail(e, rx, ry) < 202 || Math.hypot(rx - e.waterCaveX + 18, ry - e.waterCaveY - 12) < 310))) continue;

      let overlapsIslet = false;
      for (let i = 0; i < rocks.length; i++) {
        if (rocks[i].id >= ISLET_ROCK_BASE && Math.hypot(rx - rocks[i].x, ry - rocks[i].y) < rocks[i].radius + 115) {
          overlapsIslet = true;
          break;
        }
      }
      if (overlapsIslet) continue;

      // Never block daylight exit tunnels or entry spawns
      let nearExit = false;
      for (let i = 0; i < exits.length; i++) {
        const ex = exits[i];
        if (pointToSegmentDist(rx, ry, ex.entryX, ex.entryY, ex.mouthX, ex.mouthY) < 235) {
          nearExit = true;
          break;
        }
      }
      if (nearExit) continue;

      const tierRoll = hashCave2D(gx, gy, worldSeed ^ 0x03707344);
      const sizeTier: RockSizeTier =
        tierRoll < 0.26 ? 'S' : tierRoll < 0.66 ? 'M' : tierRoll < 0.90 ? 'L' : 'XL';
      const radius = CAVE_ROCK_RADIUS_BY_TIER[sizeTier];
      if (sizeTier === 'XL' && field.openness < 0.38) continue;

      // Ore composition: Stone (48%) + Coal (32%) strongly dominant (80%), Iron Ore at 20%
      const oreRoll = hashCave2D(gx, gy, worldSeed ^ 0xa4093822);
      const isIron = oreRoll >= 0.80;
      const isCoal = !isIron && oreRoll >= 0.48;

      const rockId = 10_000_000 + ((((gx & 0x1fff) << 13) | (gy & 0x1fff)) >>> 0);
      const variant = (Math.floor(hashCave2D(gx, gy, worldSeed ^ 0x299f31d0) * 4) & 3) as 0 | 1 | 2 | 3;

      let maxHp: number;
      let dropItemId: 'stone' | 'coal' | 'iron_ore';
      let dropCount: number;
      let bonusStoneDrops: number | undefined;
      if (isIron) {
        maxHp = IRON_ROCK_HP_BY_TIER[sizeTier];
        dropItemId = 'iron_ore';
        const [dMin, dMax] = IRON_ROCK_DROP_RANGE_BY_TIER[sizeTier];
        dropCount = dMin + Math.floor(hashCave2D(gx, gy, worldSeed ^ 0x082efa98) * (dMax - dMin + 1));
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

      rocks.push({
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
  }

  return rocks;
}
