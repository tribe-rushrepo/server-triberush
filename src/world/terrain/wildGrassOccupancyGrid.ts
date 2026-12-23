/**
 * Zero-object flat TypedArray 256px spatial occupancy grid used during deterministic
 * Wild Grass placement in biomeGenerator.ts. Replaces ~210,000 temporary `{x, y, r}`
 * JS objects and ~40,000 temporary Arrays that previously spiked startup RSS by ~60 MB.
 */
export class WildGrassOccupancyGrid {
  private readonly cellHead = new Map<number, number>();
  private xs: Int32Array;
  private ys: Int32Array;
  private rs: Uint16Array;
  private nextIdx: Int32Array;
  private capacity: number;
  private count = 0;

  constructor(initialCapacity = 230_000) {
    this.capacity = initialCapacity;
    this.xs = new Int32Array(initialCapacity);
    this.ys = new Int32Array(initialCapacity);
    this.rs = new Uint16Array(initialCapacity);
    this.nextIdx = new Int32Array(initialCapacity).fill(-1);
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
    const nextRs = new Uint16Array(nextCap);
    nextRs.set(this.rs);
    this.xs = growI32(this.xs);
    this.ys = growI32(this.ys);
    this.rs = nextRs;
    this.nextIdx = growI32(this.nextIdx, -1);
    this.capacity = nextCap;
  }

  private cellKey(cx: number, cy: number): number {
    return (cy << 16) ^ cx;
  }

  public add(x: number, y: number, r: number): void {
    const idx = this.count++;
    if (idx >= this.capacity) this.ensureCapacity(idx + 1);
    this.xs[idx] = x;
    this.ys[idx] = y;
    this.rs[idx] = r;
    const k = this.cellKey(Math.floor(x / 256), Math.floor(y / 256));
    const head = this.cellHead.get(k);
    this.nextIdx[idx] = head !== undefined ? head : -1;
    this.cellHead.set(k, idx);
  }

  public overlaps(x: number, y: number, r: number, pad: number): boolean {
    const cx0 = Math.floor(x / 256);
    const cy0 = Math.floor(y / 256);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        let cur = this.cellHead.get(this.cellKey(cx0 + dx, cy0 + dy));
        while (cur !== undefined && cur !== -1) {
          const minD = r + this.rs[cur] + pad;
          const ddx = x - this.xs[cur];
          const ddy = y - this.ys[cur];
          if (ddx * ddx + ddy * ddy < minD * minD) return true;
          cur = this.nextIdx[cur];
        }
      }
    }
    return false;
  }
}
