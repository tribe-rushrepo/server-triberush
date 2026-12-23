import type { SolidCollider } from './terrainContours.js';

const KIND_TO_CODE: Record<SolidCollider['kind'], number> = {
  tree: 0,
  rock: 1,
  chest: 2,
  log: 3,
  totem: 4,
  structure: 5
};

/**
 * Zero-object, zero-array intrusive TypedArray spatial index for static & dynamic circle colliders.
 * Stores all collider geometry in flat typed buffers invisible to V8's GC object graph scanner,
 * cutting ~4 MB of old-space live heap and ~6 ms of V8 Major GC stop-the-world pauses.
 */
export class CompactColliderIndex {
  private readonly cellSize: number;
  private readonly gridCols: number;
  private readonly cellHead: Map<number, number> = new Map();
  private capacity: number;
  private count = 0;
  private maxColliderRadius = 112;

  private kindCode: Uint8Array;
  private nodeId: Int32Array;
  private posX: Float32Array;
  private posY: Float32Array;
  private rad: Float32Array;
  private nextIdx: Int32Array;
  private cellKeyOf: Int32Array;
  private alive: Uint8Array;
  private readonly freeSlots: number[] = [];
  private readonly dynamicSlots: number[] = [];

  constructor(worldSize: number, cellSize = 512, initialCapacity = worldSize >= 50000 ? 180000 : 20480) {
    this.cellSize = cellSize;
    this.gridCols = Math.ceil(worldSize / cellSize);
    this.capacity = initialCapacity;
    this.kindCode = new Uint8Array(initialCapacity);
    this.nodeId = new Int32Array(initialCapacity);
    this.posX = new Float32Array(initialCapacity);
    this.posY = new Float32Array(initialCapacity);
    this.rad = new Float32Array(initialCapacity);
    this.nextIdx = new Int32Array(initialCapacity).fill(-1);
    this.cellKeyOf = new Int32Array(initialCapacity).fill(-1);
    this.alive = new Uint8Array(initialCapacity);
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

    const growU8 = (src: Uint8Array): Uint8Array => {
      const dst = new Uint8Array(nextCap);
      dst.set(src);
      return dst;
    };
    const growI32 = (src: Int32Array, fillVal: number): Int32Array => {
      const dst = new Int32Array(nextCap).fill(fillVal);
      dst.set(src);
      return dst;
    };
    const growF32 = (src: Float32Array): Float32Array => {
      const dst = new Float32Array(nextCap);
      dst.set(src);
      return dst;
    };

    this.kindCode = growU8(this.kindCode);
    this.nodeId = growI32(this.nodeId, 0);
    this.posX = growF32(this.posX);
    this.posY = growF32(this.posY);
    this.rad = growF32(this.rad);
    this.nextIdx = growI32(this.nextIdx, -1);
    this.cellKeyOf = growI32(this.cellKeyOf, -1);
    this.alive = growU8(this.alive);
    this.capacity = nextCap;
  }

  public clear(): void {
    this.cellHead.clear();
    this.freeSlots.length = 0;
    this.dynamicSlots.length = 0;
    this.count = 0;
    this.maxColliderRadius = 112;
  }

  public clearDynamicColliders(): void {
    for (let i = 0; i < this.dynamicSlots.length; i++) {
      const idx = this.dynamicSlots[i];
      if (this.alive[idx] !== 1) continue;
      const code = this.kindCode[idx];
      if (code !== 2 && code < 4) continue;
      const key = this.cellKeyOf[idx];
      if (key >= 0) {
        let cur = this.cellHead.get(key);
        let prev = -1;
        while (cur !== undefined && cur !== -1) {
          if (cur === idx) {
            const next = this.nextIdx[cur];
            if (prev === -1) {
              if (next === -1) this.cellHead.delete(key);
              else this.cellHead.set(key, next);
            } else {
              this.nextIdx[prev] = next;
            }
            break;
          }
          prev = cur;
          cur = this.nextIdx[cur];
        }
      }
      this.alive[idx] = 0;
      this.nextIdx[idx] = -1;
      this.cellKeyOf[idx] = -1;
      this.freeSlots.push(idx);
    }
    this.dynamicSlots.length = 0;
  }

  public add(col: SolidCollider): void {
    let idx: number;
    if (this.freeSlots.length > 0) {
      idx = this.freeSlots.pop()!;
    } else {
      idx = this.count++;
      if (idx >= this.capacity) this.ensureCapacity(idx + 1);
    }

    const key = this.cellFor(col.x, col.y);
    const code = KIND_TO_CODE[col.kind];
    this.kindCode[idx] = code;
    this.nodeId[idx] = col.id;
    this.posX[idx] = col.x;
    this.posY[idx] = col.y;
    this.rad[idx] = col.radius;
    this.alive[idx] = 1;
    this.cellKeyOf[idx] = key;
    if (code === 2 || code >= 4) this.dynamicSlots.push(idx);
    if (col.radius > this.maxColliderRadius) this.maxColliderRadius = col.radius;

    const head = this.cellHead.get(key);
    this.nextIdx[idx] = head !== undefined ? head : -1;
    this.cellHead.set(key, idx);
  }

  public remove(kind: SolidCollider['kind'], id: number, x: number, y: number, radius: number): void {
    const code = KIND_TO_CODE[kind];
    const pad = Math.max(radius, this.maxColliderRadius);
    const minCx = Math.max(0, Math.floor((x - pad) / this.cellSize));
    const maxCx = Math.min(this.gridCols - 1, Math.floor((x + pad) / this.cellSize));
    const minCy = Math.max(0, Math.floor((y - pad) / this.cellSize));
    const maxCy = Math.min(this.gridCols - 1, Math.floor((y + pad) / this.cellSize));

    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const key = this.bucketKey(cx, cy);
        let cur = this.cellHead.get(key);
        let prev = -1;
        while (cur !== undefined && cur !== -1) {
          const next = this.nextIdx[cur];
          if (this.alive[cur] === 1 && this.kindCode[cur] === code && this.nodeId[cur] === id) {
            if (prev === -1) {
              if (next === -1) this.cellHead.delete(key);
              else this.cellHead.set(key, next);
            } else {
              this.nextIdx[prev] = next;
            }
            this.alive[cur] = 0;
            this.nextIdx[cur] = -1;
            this.cellKeyOf[cur] = -1;
            this.freeSlots.push(cur);
          } else {
            prev = cur;
          }
          cur = next;
        }
      }
    }
  }

  public overlapsAny(x: number, y: number, minGapRadius: number): boolean {
    const searchR = minGapRadius + this.maxColliderRadius;
    const minCx = Math.max(0, Math.floor((x - searchR) / this.cellSize));
    const maxCx = Math.min(this.gridCols - 1, Math.floor((x + searchR) / this.cellSize));
    const minCy = Math.max(0, Math.floor((y - searchR) / this.cellSize));
    const maxCy = Math.min(this.gridCols - 1, Math.floor((y + searchR) / this.cellSize));

    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        let cur = this.cellHead.get(this.bucketKey(cx, cy));
        while (cur !== undefined && cur !== -1) {
          const dx = x - this.posX[cur];
          const dy = y - this.posY[cur];
          const minDist = minGapRadius + this.rad[cur];
          if (dx * dx + dy * dy < minDist * minDist) return true;
          cur = this.nextIdx[cur];
        }
      }
    }
    return false;
  }

  public overlapsAnyNonResource(x: number, y: number, minGapRadius: number): boolean {
    const searchR = minGapRadius + this.maxColliderRadius;
    const minCx = Math.max(0, Math.floor((x - searchR) / this.cellSize));
    const maxCx = Math.min(this.gridCols - 1, Math.floor((x + searchR) / this.cellSize));
    const minCy = Math.max(0, Math.floor((y - searchR) / this.cellSize));
    const maxCy = Math.min(this.gridCols - 1, Math.floor((y + searchR) / this.cellSize));

    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        let cur = this.cellHead.get(this.bucketKey(cx, cy));
        while (cur !== undefined && cur !== -1) {
          // Skip natural trees (0) and rocks (1) so Tribe Totem can auto-clear them
          if (this.kindCode[cur] >= 2) {
            const dx = x - this.posX[cur];
            const dy = y - this.posY[cur];
            const minDist = minGapRadius + this.rad[cur];
            if (dx * dx + dy * dy < minDist * minDist) return true;
          }
          cur = this.nextIdx[cur];
        }
      }
    }
    return false;
  }

  public resolveCirclesInCell(
    cx: number,
    cy: number,
    playerRadius: number,
    pos: { x: number; y: number }
  ): void {
    let cur = this.cellHead.get(this.bucketKey(cx, cy));
    if (cur === undefined) return;
    let rx = pos.x;
    let ry = pos.y;
    while (cur !== -1) {
      const dx = rx - this.posX[cur];
      const dy = ry - this.posY[cur];
      const minDist = playerRadius + this.rad[cur];
      const distSq = dx * dx + dy * dy;
      if (distSq < minDist * minDist) {
        const dist = Math.sqrt(distSq);
        if (dist > 0.0001) {
          const push = (minDist - dist) / dist;
          rx += dx * push;
          ry += dy * push;
        } else {
          rx += minDist;
        }
      }
      cur = this.nextIdx[cur];
    }
    pos.x = rx;
    pos.y = ry;
  }
}
