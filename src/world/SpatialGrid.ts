import type { ActiveWorldPlayer } from '../models/types.js';

const CELL_SIZE = 320;

/**
 * Dynamic O(1) Spatial Hash Grid for 150-Player Area-of-Interest (AOI) Culling.
 * Zero-leak clear (only touches occupied cells) + reusable query output buffer.
 */
export class SpatialGrid {
  private readonly cols: number;
  private readonly buckets: Map<number, ActiveWorldPlayer[]> = new Map();
  private readonly activeKeys: number[] = [];
  private readonly queryScratch: ActiveWorldPlayer[] = [];

  constructor(worldSize: number) {
    this.cols = Math.ceil(worldSize / CELL_SIZE);
  }

  public clear(): void {
    for (let i = 0; i < this.activeKeys.length; i++) {
      const list = this.buckets.get(this.activeKeys[i]);
      if (list) list.length = 0;
    }
    this.activeKeys.length = 0;
    if (this.buckets.size > 512) {
      this.buckets.clear();
    }
  }

  public insert(player: ActiveWorldPlayer): void {
    const cx = Math.max(0, Math.min(this.cols - 1, Math.floor(player.x / CELL_SIZE)));
    const cy = Math.max(0, Math.min(this.cols - 1, Math.floor(player.y / CELL_SIZE)));
    const key = cy * this.cols + cx;
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = [];
      this.buckets.set(key, bucket);
    }
    if (bucket.length === 0) {
      this.activeKeys.push(key);
    }
    bucket.push(player);
  }

  public queryNearbyInto(
    x: number,
    y: number,
    radius: number,
    out: ActiveWorldPlayer[]
  ): ActiveWorldPlayer[] {
    out.length = 0;
    const minCx = Math.max(0, Math.floor((x - radius) / CELL_SIZE));
    const maxCx = Math.min(this.cols - 1, Math.floor((x + radius) / CELL_SIZE));
    const minCy = Math.max(0, Math.floor((y - radius) / CELL_SIZE));
    const maxCy = Math.min(this.cols - 1, Math.floor((y + radius) / CELL_SIZE));
    const rSq = radius * radius;

    for (let cy = minCy; cy <= maxCy; cy++) {
      const rowBase = cy * this.cols;
      for (let cx = minCx; cx <= maxCx; cx++) {
        const bucket = this.buckets.get(rowBase + cx);
        if (!bucket || bucket.length === 0) continue;
        for (let i = 0; i < bucket.length; i++) {
          const p = bucket[i];
          const dx = p.x - x;
          const dy = p.y - y;
          if (dx * dx + dy * dy <= rSq) {
            out.push(p);
          }
        }
      }
    }

    return out;
  }

  public queryNearby(x: number, y: number, radius: number): ActiveWorldPlayer[] {
    return this.queryNearbyInto(x, y, radius, this.queryScratch);
  }
}
