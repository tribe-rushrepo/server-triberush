import type {
  WorldBushNode,
  WorldFallenLogNode,
  WorldRockNode,
  WorldTreeNode
} from '../../models/types.js';
import {
  ARCHIPELAGO_ISLANDS,
  BEACH_BAND_PX,
  MAINLAND_LEGACY_OFFSET,
  getIslandSignedDistance,
  getNormalizedIslandRadialRatio
} from './islandArchipelago.js';
import { isPointInMainlandRiver } from './mainlandRiver.js';
import { createSeededRng } from './terrainContours.js';
import { getSurfaceCaveEntrances } from '../underground/caveGeography.js';
import { getSurfaceMineshaftPortals } from '../underground/mineshaftGenerator.js';

export const RAINFOREST_UNDERGROWTH_ID_BASE = 2_000_000;
export const RAINFOREST_BUSH_MAX_HP = 28;
export const RAINFOREST_BUSH_RADIUS = 64;

const UNDERGROWTH_CELL_SIZE = 512;
const PORTAL_CLEARANCE_PX = 250;
const SPAWN_PLAZA_CLEAR_PX = 460;

export interface RainforestBushPopulateParams {
  readonly seed: number;
  readonly size: number;
  readonly trees: ReadonlyArray<WorldTreeNode>;
  readonly rocks: ReadonlyArray<WorldRockNode>;
  readonly fallenLogs: ReadonlyArray<WorldFallenLogNode>;
  isPointInTallgrass(x: number, y: number, pad?: number): boolean;
  overlapsWaterOrMud(x: number, y: number, padding?: number): boolean;
  overlapsAnySolid(x: number, y: number, minGapRadius: number): boolean;
}

/**
 * Compact TypedArray backing store + intrusive 512px spatial index for breakable
 * Style-A Rainforest Undergrowth Bushes (`kind === 13`, `maxHp = 28`).
 * Keeps ~200,000+ dense Amazon forest-floor bush clusters in flat off-heap arrays
 * (< 6 MB RAM, zero V8 GC scan pressure) with 1:1 deterministic IDs & coordinates
 * matching the frontend `RainforestUndergrowthIndex`.
 */
export class CompactRainforestBushStore {
  private readonly cellSize: number;
  private readonly gridCols: number;
  private readonly cellHead: Map<number, number> = new Map();
  private readonly materializedById: Map<number, WorldBushNode> = new Map();
  private materializedSincePrune = 0;

  private capacity: number;
  private _count = 0;

  private xs: Int32Array;
  private ys: Int32Array;
  private radii: Uint16Array;
  private nextIdx: Int32Array;
  private cellKeyOf: Int32Array;

  constructor(worldSize: number, cellSize = UNDERGROWTH_CELL_SIZE, initialCapacity = worldSize >= 50000 ? 520000 : 1024) {
    this.cellSize = cellSize;
    this.gridCols = Math.ceil(worldSize / cellSize);
    this.capacity = initialCapacity;
    this.xs = new Int32Array(initialCapacity);
    this.ys = new Int32Array(initialCapacity);
    this.radii = new Uint16Array(initialCapacity);
    this.nextIdx = new Int32Array(initialCapacity).fill(-1);
    this.cellKeyOf = new Int32Array(initialCapacity).fill(-1);
  }

  public get count(): number {
    return this._count;
  }

  private bucketKey(cx: number, cy: number): number {
    return cy * this.gridCols + cx;
  }

  private cellFor(x: number, y: number): number {
    const cx = Math.max(0, Math.min(this.gridCols - 1, Math.floor(x / this.cellSize)));
    const cy = Math.max(0, Math.min(this.gridCols - 1, Math.floor(y / this.cellSize)));
    return this.bucketKey(cx, cy);
  }

  private ensureCapacity(minCap: number): void {
    if (minCap <= this.capacity) return;
    let nextCap = this.capacity;
    while (nextCap < minCap) nextCap *= 2;
    const growI32 = (src: Int32Array, fill = 0): Int32Array => {
      const dst = new Int32Array(nextCap);
      if (fill !== 0) dst.fill(fill);
      dst.set(src);
      return dst;
    };
    const growU16 = (src: Uint16Array): Uint16Array => {
      const dst = new Uint16Array(nextCap);
      dst.set(src);
      return dst;
    };
    this.xs = growI32(this.xs);
    this.ys = growI32(this.ys);
    this.radii = growU16(this.radii);
    this.nextIdx = growI32(this.nextIdx, -1);
    this.cellKeyOf = growI32(this.cellKeyOf, -1);
    this.capacity = nextCap;
  }

  public clear(): void {
    this.cellHead.clear();
    this.materializedById.clear();
    this.materializedSincePrune = 0;
    this._count = 0;
  }

  public resetAll(): void {
    this.materializedById.clear();
    this.materializedSincePrune = 0;
  }

  private addAt(x: number, y: number, radius: number = RAINFOREST_BUSH_RADIUS): number {
    const idx = this._count++;
    if (idx >= this.capacity) this.ensureCapacity(idx + 1);
    this.xs[idx] = x;
    this.ys[idx] = y;
    this.radii[idx] = radius;
    const key = this.cellFor(x, y);
    this.cellKeyOf[idx] = key;
    const head = this.cellHead.get(key);
    this.nextIdx[idx] = head !== undefined ? head : -1;
    this.cellHead.set(key, idx);
    return RAINFOREST_UNDERGROWTH_ID_BASE + idx + 1;
  }

  public hasNearby(x: number, y: number, minDist: number): boolean {
    const gx = Math.floor(x / this.cellSize);
    const gy = Math.floor(y / this.cellSize);
    const minSq = minDist * minDist;
    for (let dy = -1; dy <= 1; dy++) {
      const cy = gy + dy;
      if (cy < 0 || cy >= this.gridCols) continue;
      const row = cy * this.gridCols;
      for (let dx = -1; dx <= 1; dx++) {
        const cx = gx + dx;
        if (cx < 0 || cx >= this.gridCols) continue;
        let cur = this.cellHead.get(row + cx);
        while (cur !== undefined && cur !== -1) {
          const ddx = this.xs[cur] - x;
          const ddy = this.ys[cur] - y;
          if (ddx * ddx + ddy * ddy < minSq) return true;
          cur = this.nextIdx[cur];
        }
      }
    }
    return false;
  }

  private indexOfId(id: number): number {
    const idx = id - RAINFOREST_UNDERGROWTH_ID_BASE - 1;
    return idx >= 0 && idx < this._count ? idx : -1;
  }

  private getOrMaterialize(idx: number): WorldBushNode {
    const id = RAINFOREST_UNDERGROWTH_ID_BASE + idx + 1;
    let node = this.materializedById.get(id);
    if (node) return node;
    node = {
      id,
      kind: 13,
      x: this.xs[idx],
      y: this.ys[idx],
      radius: this.radii[idx],
      rotation: 0,
      spawnsFruit: false,
      hasFruit: false,
      fruitRegrowAt: null,
      stickDrops: 2,
      hp: RAINFOREST_BUSH_MAX_HP,
      maxHp: RAINFOREST_BUSH_MAX_HP,
      destroyedAt: null
    };
    this.materializedById.set(id, node);
    this.materializedSincePrune += 1;
    return node;
  }

  private pruneMaterializedCache(
    alteredIds: ReadonlySet<number>,
    relocatedIds: ReadonlySet<number>
  ): void {
    if (this.materializedById.size <= 384 || this.materializedSincePrune < 192) return;
    this.materializedSincePrune = 0;
    for (const [id, node] of this.materializedById) {
      if (
        node.destroyedAt === null &&
        node.hp >= node.maxHp &&
        !alteredIds.has(id) &&
        !relocatedIds.has(id)
      ) {
        this.materializedById.delete(id);
      }
    }
  }

  public getById(id: number): WorldBushNode | undefined {
    if (id <= RAINFOREST_UNDERGROWTH_ID_BASE) return undefined;
    const existing = this.materializedById.get(id);
    if (existing) return existing;
    const idx = this.indexOfId(id);
    if (idx === -1) return undefined;
    return this.getOrMaterialize(idx);
  }

  public getAtIndex(idx: number): WorldBushNode | undefined {
    if (idx < 0 || idx >= this._count) return undefined;
    return this.getOrMaterialize(idx);
  }

  public relocate(node: WorldBushNode): void {
    const idx = this.indexOfId(node.id);
    if (idx === -1) return;
    this.materializedById.set(node.id, node);
    this.xs[idx] = node.x;
    this.ys[idx] = node.y;

    const oldKey = this.cellKeyOf[idx];
    const newKey = this.cellFor(node.x, node.y);
    if (oldKey === newKey) return;

    if (oldKey !== -1) {
      let cur = this.cellHead.get(oldKey);
      let prev = -1;
      while (cur !== undefined && cur !== -1) {
        if (cur === idx) {
          const next = this.nextIdx[cur];
          if (prev === -1) {
            if (next === -1) this.cellHead.delete(oldKey);
            else this.cellHead.set(oldKey, next);
          } else {
            this.nextIdx[prev] = next;
          }
          break;
        }
        prev = cur;
        cur = this.nextIdx[cur];
      }
    }

    this.cellKeyOf[idx] = newKey;
    const head = this.cellHead.get(newKey);
    this.nextIdx[idx] = head !== undefined ? head : -1;
    this.cellHead.set(newKey, idx);
  }

  public query3x3Into(
    x: number,
    y: number,
    out: WorldBushNode[],
    alteredIds: ReadonlySet<number>,
    relocatedIds: ReadonlySet<number>
  ): void {
    if (this._count === 0) return;
    this.pruneMaterializedCache(alteredIds, relocatedIds);
    const cx0 = Math.max(0, Math.min(this.gridCols - 1, Math.floor(x / this.cellSize)));
    const cy0 = Math.max(0, Math.min(this.gridCols - 1, Math.floor(y / this.cellSize)));
    const minCx = Math.max(0, cx0 - 1);
    const maxCx = Math.min(this.gridCols - 1, cx0 + 1);
    const minCy = Math.max(0, cy0 - 1);
    const maxCy = Math.min(this.gridCols - 1, cy0 + 1);

    for (let cy = minCy; cy <= maxCy; cy++) {
      const row = cy * this.gridCols;
      for (let cx = minCx; cx <= maxCx; cx++) {
        let cur = this.cellHead.get(row + cx);
        while (cur !== undefined && cur !== -1) {
          out.push(this.getOrMaterialize(cur));
          cur = this.nextIdx[cur];
        }
      }
    }
  }

  public collectInRect(
    cx: number,
    cy: number,
    halfPx: number,
    alteredIds: ReadonlySet<number>,
    relocatedIds: ReadonlySet<number>
  ): WorldBushNode[] {
    const out: WorldBushNode[] = [];
    if (this._count === 0) return out;
    this.pruneMaterializedCache(alteredIds, relocatedIds);
    const pad = halfPx + 56;
    const minCx = Math.max(0, Math.floor((cx - pad) / this.cellSize));
    const maxCx = Math.min(this.gridCols - 1, Math.floor((cx + pad) / this.cellSize));
    const minCy = Math.max(0, Math.floor((cy - pad) / this.cellSize));
    const maxCy = Math.min(this.gridCols - 1, Math.floor((cy + pad) / this.cellSize));

    for (let gy = minCy; gy <= maxCy; gy++) {
      const row = gy * this.gridCols;
      for (let gx = minCx; gx <= maxCx; gx++) {
        let cur = this.cellHead.get(row + gx);
        while (cur !== undefined && cur !== -1) {
          const r = this.radii[cur];
          if (Math.abs(this.xs[cur] - cx) <= halfPx + r && Math.abs(this.ys[cur] - cy) <= halfPx + r) {
            out.push(this.getOrMaterialize(cur));
          }
          cur = this.nextIdx[cur];
        }
      }
    }
    return out;
  }

  /**
   * 1:1 Deterministic Amazon Rainforest Undergrowth Generator (matches frontend bit-for-bit).
   */
  public populate(params: RainforestBushPopulateParams): void {
    this.clear();
    const rng = createSeededRng((params.seed ^ 0x5f3759df) >>> 0);
    const isArch = params.size >= 50000;
    const spawnCenter = isArch ? 260000 : params.size * 0.5;
    const spawnClearSq = SPAWN_PLAZA_CLEAR_PX * SPAWN_PLAZA_CLEAR_PX;

    const portals: Array<{ x: number; y: number }> = [];
    if (isArch) {
      const caves = getSurfaceCaveEntrances(params.seed, params.size);
      for (let i = 0; i < caves.length; i++) portals.push({ x: caves[i].x, y: caves[i].y });
      const shafts = getSurfaceMineshaftPortals(params.seed, params.size);
      for (let i = 0; i < shafts.length; i++) portals.push({ x: shafts[i].x, y: shafts[i].y });
    }
    const portalSq = PORTAL_CLEARANCE_PX * PORTAL_CLEARANCE_PX;
    const nearPortal = (x: number, y: number): boolean => {
      for (let i = 0; i < portals.length; i++) {
        const dx = portals[i].x - x;
        const dy = portals[i].y - y;
        if (dx * dx + dy * dy < portalSq) return true;
      }
      return false;
    };

    const isDryOakLand = (x: number, y: number): boolean => {
      if (x < 160 || y < 160 || x > params.size - 160 || y > params.size - 160) return false;
      const dSpawnX = x - spawnCenter;
      const dSpawnY = y - spawnCenter;
      if (dSpawnX * dSpawnX + dSpawnY * dSpawnY < spawnClearSq) return false;
      if (isArch && isPointInMainlandRiver(x, y, params.size, 92)) return false;
      if (params.overlapsWaterOrMud(x, y, 78)) return false;
      if (params.isPointInTallgrass(x, y, 74)) return false;
      if (nearPortal(x, y)) return false;
      return true;
    };

    const oakIslands = isArch ? ARCHIPELAGO_ISLANDS.filter((i) => i.biome === 'oak') : [];
    const isInlandPastBeach = (x: number, y: number): boolean => {
      if (!isArch) return true;
      for (let i = 0; i < oakIslands.length; i++) {
        const isl = oakIslands[i];
        const bb = isl.bbox;
        if (x < bb.minX || x > bb.maxX || y < bb.minY || y > bb.maxY) continue;
        return getIslandSignedDistance(isl, x, y) <= -(BEACH_BAND_PX + 65);
      }
      return false;
    };

    const emitCluster = (cx: number, cy: number): void => {
      // Consume 1 RNG value matching frontend clusterSeed draw for exact 1:1 parity
      void rng();
      this.addAt(Math.round(cx), Math.round(cy), RAINFOREST_BUSH_RADIUS);
    };

    // 1. Tree-Skirt Clusters: Hug shaded edges of 88% of inland Oak & Rainforest trees
    for (let i = 0; i < params.trees.length; i++) {
      const t = params.trees[i];
      if (t.isSnow || t.kind === 5 || t.kind === 6) continue;
      if (rng() > 0.88) continue;
      const skirtGroups = rng() < 0.48 ? 2 : 1;
      for (let s = 0; s < skirtGroups; s++) {
        const ang = rng() * Math.PI * 2;
        const dist = Math.max(66, t.trunkRadius + 46 + rng() * 78);
        const gx = Math.round(t.x + Math.cos(ang) * dist);
        const gy = Math.round(t.y + Math.sin(ang) * dist);
        if (!isDryOakLand(gx, gy) || !isInlandPastBeach(gx, gy)) continue;
        if (this.hasNearby(gx, gy, 108)) continue;
        emitCluster(gx, gy);
      }
    }

    // 2. Boulder & Fallen-Log Edge Clusters
    for (let i = 0; i < params.rocks.length; i++) {
      const r = params.rocks[i];
      if (r.isSnow) continue;
      if (rng() > 0.65) continue;
      const ang = rng() * Math.PI * 2;
      const dist = r.radius + 36 + rng() * 38;
      const gx = Math.round(r.x + Math.cos(ang) * dist);
      const gy = Math.round(r.y + Math.sin(ang) * dist);
      if (!isDryOakLand(gx, gy) || !isInlandPastBeach(gx, gy)) continue;
      if (this.hasNearby(gx, gy, 108)) continue;
      emitCluster(gx, gy);
    }
    for (let i = 0; i < params.fallenLogs.length; i++) {
      const lg = params.fallenLogs[i];
      if (rng() > 0.85) continue;
      const ang = rng() * Math.PI * 2;
      const dist = 44 + rng() * 40;
      const gx = Math.round(lg.x + Math.cos(ang) * dist);
      const gy = Math.round(lg.y + Math.sin(ang) * dist);
      if (!isDryOakLand(gx, gy) || !isInlandPastBeach(gx, gy)) continue;
      if (this.hasNearby(gx, gy, 104)) continue;
      emitCluster(gx, gy);
    }

    // 3. Dense Amazon Rainforest Forest-Floor Carpet across Mainland Core & all Oak continents
    if (isArch) {
      const coreMin = MAINLAND_LEGACY_OFFSET + 280;
      const coreSpan = 25600 - 560;
      const mainIsl = ARCHIPELAGO_ISLANDS[0];
      const coreMaxRatio = Math.max(0.25, mainIsl.greenRatio - 0.012);
      const targetCoreFloor = 4200;
      let placedCore = 0;
      for (let attempt = 0; attempt < targetCoreFloor * 2 && placedCore < targetCoreFloor; attempt++) {
        const gx = Math.round(coreMin + rng() * coreSpan);
        const gy = Math.round(coreMin + rng() * coreSpan);
        if (getNormalizedIslandRadialRatio(mainIsl, gx, gy) > coreMaxRatio) continue;
        if (!isDryOakLand(gx, gy)) continue;
        if (params.overlapsAnySolid(gx, gy, 32)) continue;
        if (this.hasNearby(gx, gy, 108)) continue;
        emitCluster(gx, gy);
        placedCore++;
      }

      for (let idx = 0; idx < oakIslands.length; idx++) {
        const isl = oakIslands[idx];
        const areaM = isl.areaPxSq / 1_000_000;
        const targetFloor = Math.max(900, Math.min(96000, Math.round(areaM * 7.2)));
        const bb = isl.bbox;
        const bbW = bb.maxX - bb.minX;
        const bbH = bb.maxY - bb.minY;
        const maxRatio = Math.max(0.25, isl.greenRatio - 0.012);
        let placed = 0;
        for (let attempt = 0; attempt < targetFloor * 2.5 && placed < targetFloor; attempt++) {
          const gx = Math.round(bb.minX + rng() * bbW);
          const gy = Math.round(bb.minY + rng() * bbH);
          if (getNormalizedIslandRadialRatio(isl, gx, gy) > maxRatio) continue;
          if (!isDryOakLand(gx, gy)) continue;
          if (params.overlapsAnySolid(gx, gy, 32)) continue;
          if (this.hasNearby(gx, gy, 102)) continue;
          emitCluster(gx, gy);
          placed++;
        }
      }
    } else {
      const targetSmall = 420;
      let placed = 0;
      for (let attempt = 0; attempt < targetSmall * 5 && placed < targetSmall; attempt++) {
        const gx = Math.round(240 + rng() * (params.size - 480));
        const gy = Math.round(240 + rng() * (params.size - 480));
        if (!isDryOakLand(gx, gy)) continue;
        if (params.overlapsAnySolid(gx, gy, 36)) continue;
        if (this.hasNearby(gx, gy, 88)) continue;
        emitCluster(gx, gy);
        placed++;
      }
    }
  }
}
