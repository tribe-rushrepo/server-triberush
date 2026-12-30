import type { WorldBushNode } from '../../models/types.js';

/**
 * Compact TypedArray backing store + intrusive spatial index for deterministic Wild / Long Grass
 * (`kind === 12`). Keeps exact 1:1 IDs, coordinates, radii, rotations, and snow flags with the
 * frontend while keeping ~40,000 unmodified grass tufts completely invisible to V8's GC scanner.
 * Individual `WorldBushNode` objects are lazily materialized only when queried or mutated.
 */
export class CompactWildGrassStore {
  private readonly cellSize: number;
  private readonly gridCols: number;
  private readonly cellHead: Map<number, number> = new Map();
  private readonly materializedById: Map<number, WorldBushNode> = new Map();
  private materializedSincePrune = 0;
  private readonly idFallbackIndex: Map<number, number> = new Map();

  private capacity: number;
  private _count = 0;
  private firstId = -1;
  private contiguousIds = true;

  private ids: Int32Array;
  private xs: Int32Array;
  private ys: Int32Array;
  private radii: Uint16Array;
  private rotations: Float32Array;
  private snowFlags: Uint8Array;
  private nextIdx: Int32Array;
  private cellKeyOf: Int32Array;

  constructor(worldSize: number, cellSize = 512, initialCapacity = worldSize >= 50000 ? 155000 : 4096) {
    this.cellSize = cellSize;
    this.gridCols = Math.ceil(worldSize / cellSize);
    this.capacity = initialCapacity;
    this.ids = new Int32Array(initialCapacity);
    this.xs = new Int32Array(initialCapacity);
    this.ys = new Int32Array(initialCapacity);
    this.radii = new Uint16Array(initialCapacity);
    this.rotations = new Float32Array(initialCapacity);
    this.snowFlags = new Uint8Array(initialCapacity);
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
    const growF32 = (src: Float32Array): Float32Array => {
      const dst = new Float32Array(nextCap);
      dst.set(src);
      return dst;
    };
    const growU8 = (src: Uint8Array): Uint8Array => {
      const dst = new Uint8Array(nextCap);
      dst.set(src);
      return dst;
    };
    this.ids = growI32(this.ids);
    this.xs = growI32(this.xs);
    this.ys = growI32(this.ys);
    this.radii = growU16(this.radii);
    this.rotations = growF32(this.rotations);
    this.snowFlags = growU8(this.snowFlags);
    this.nextIdx = growI32(this.nextIdx, -1);
    this.cellKeyOf = growI32(this.cellKeyOf, -1);
    this.capacity = nextCap;
  }

  public clear(): void {
    this.cellHead.clear();
    this.materializedById.clear();
    this.materializedSincePrune = 0;
    this.idFallbackIndex.clear();
    this._count = 0;
    this.firstId = -1;
    this.contiguousIds = true;
  }

  public resetAll(): void {
    this.materializedById.clear();
    this.materializedSincePrune = 0;
  }

  public add(
    id: number,
    x: number,
    y: number,
    radius: number,
    rotation: number,
    isSnow: boolean
  ): void {
    const idx = this._count++;
    if (idx >= this.capacity) this.ensureCapacity(idx + 1);
    if (idx === 0) {
      this.firstId = id;
    } else if (this.contiguousIds && id !== this.firstId + idx) {
      this.contiguousIds = false;
      for (let i = 0; i < idx; i++) this.idFallbackIndex.set(this.ids[i], i);
    }
    if (!this.contiguousIds) this.idFallbackIndex.set(id, idx);

    this.ids[idx] = id;
    this.xs[idx] = x;
    this.ys[idx] = y;
    this.radii[idx] = radius;
    this.rotations[idx] = rotation;
    this.snowFlags[idx] = isSnow ? 1 : 0;

    const key = this.cellFor(x, y);
    this.cellKeyOf[idx] = key;
    const head = this.cellHead.get(key);
    this.nextIdx[idx] = head !== undefined ? head : -1;
    this.cellHead.set(key, idx);
  }

  private indexOfId(id: number): number {
    if (this._count === 0) return -1;
    if (this.contiguousIds) {
      const idx = id - this.firstId;
      return idx >= 0 && idx < this._count ? idx : -1;
    }
    const idx = this.idFallbackIndex.get(id);
    return idx !== undefined ? idx : -1;
  }

  private getOrMaterialize(idx: number): WorldBushNode {
    const id = this.ids[idx];
    let node = this.materializedById.get(id);
    if (node) return node;
    node = {
      id,
      kind: 12,
      x: this.xs[idx],
      y: this.ys[idx],
      radius: this.radii[idx],
      rotation: this.rotations[idx],
      spawnsFruit: false,
      hasFruit: false,
      fruitRegrowAt: null,
      stickDrops: 1,
      hp: 20,
      maxHp: 20,
      destroyedAt: null,
      ...(this.snowFlags[idx] === 1 ? { isSnow: true } : {})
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
    this.pruneMaterializedCache(alteredIds, relocatedIds);
    const cx0 = Math.max(0, Math.min(this.gridCols - 1, Math.floor(x / this.cellSize)));
    const cy0 = Math.max(0, Math.min(this.gridCols - 1, Math.floor(y / this.cellSize)));
    const minCx = Math.max(0, cx0 - 1);
    const maxCx = Math.min(this.gridCols - 1, cx0 + 1);
    const minCy = Math.max(0, cy0 - 1);
    const maxCy = Math.min(this.gridCols - 1, cy0 + 1);

    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        let cur = this.cellHead.get(this.bucketKey(cx, cy));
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
    this.pruneMaterializedCache(alteredIds, relocatedIds);
    const out: WorldBushNode[] = [];
    const pad = halfPx + 40;
    const minCx = Math.max(0, Math.floor((cx - pad) / this.cellSize));
    const maxCx = Math.min(this.gridCols - 1, Math.floor((cx + pad) / this.cellSize));
    const minCy = Math.max(0, Math.floor((cy - pad) / this.cellSize));
    const maxCy = Math.min(this.gridCols - 1, Math.floor((cy + pad) / this.cellSize));

    for (let gy = minCy; gy <= maxCy; gy++) {
      for (let gx = minCx; gx <= maxCx; gx++) {
        let cur = this.cellHead.get(this.bucketKey(gx, gy));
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

  public forEachMeta(
    fn: (id: number, x: number, y: number, radius: number, isSnow: boolean) => void
  ): void {
    for (let i = 0; i < this._count; i++) {
      fn(this.ids[i], this.xs[i], this.ys[i], this.radii[i], this.snowFlags[i] === 1);
    }
  }
}
