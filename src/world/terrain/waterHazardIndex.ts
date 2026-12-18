/**
 * O(1) Spatial Hash for Lakes, Ponds, and Mud Patches.
 * Accelerates overlapsWaterOrMud() during dense continent generation and runtime placement.
 */
const WATER_HAZARD_CELL_SIZE = 2048;

export interface WaterHazardCircle {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
}

export class WaterHazardSpatialIndex {
  private readonly gridCols: number;
  private readonly buckets: Map<number, WaterHazardCircle[]> = new Map();

  constructor(worldSize: number) {
    this.gridCols = Math.max(1, Math.ceil(worldSize / WATER_HAZARD_CELL_SIZE));
  }

  public clear(): void {
    this.buckets.clear();
  }

  public insert(x: number, y: number, radius: number): void {
    const entry: WaterHazardCircle = { x, y, radius };
    const minCx = Math.max(0, Math.floor((x - radius) / WATER_HAZARD_CELL_SIZE));
    const maxCx = Math.min(this.gridCols - 1, Math.floor((x + radius) / WATER_HAZARD_CELL_SIZE));
    const minCy = Math.max(0, Math.floor((y - radius) / WATER_HAZARD_CELL_SIZE));
    const maxCy = Math.min(this.gridCols - 1, Math.floor((y + radius) / WATER_HAZARD_CELL_SIZE));
    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const key = cy * this.gridCols + cx;
        let list = this.buckets.get(key);
        if (!list) {
          list = [];
          this.buckets.set(key, list);
        }
        list.push(entry);
      }
    }
  }

  public rebuildFromLists(
    lakes: ReadonlyArray<{ x: number; y: number; outerRadius: number }>,
    ponds: ReadonlyArray<{ x: number; y: number; radius: number }>,
    mudPatches: ReadonlyArray<{ x: number; y: number; radius: number }>
  ): void {
    this.buckets.clear();
    for (let i = 0; i < lakes.length; i++) {
      this.insert(lakes[i].x, lakes[i].y, lakes[i].outerRadius);
    }
    for (let i = 0; i < ponds.length; i++) {
      this.insert(ponds[i].x, ponds[i].y, ponds[i].radius);
    }
    for (let i = 0; i < mudPatches.length; i++) {
      this.insert(mudPatches[i].x, mudPatches[i].y, mudPatches[i].radius * 0.72);
    }
  }

  public overlaps(x: number, y: number, padding: number): boolean {
    if (this.buckets.size === 0) return false;
    const pad = Math.max(0, padding);
    const minCx = Math.max(0, Math.floor((x - pad) / WATER_HAZARD_CELL_SIZE));
    const maxCx = Math.min(this.gridCols - 1, Math.floor((x + pad) / WATER_HAZARD_CELL_SIZE));
    const minCy = Math.max(0, Math.floor((y - pad) / WATER_HAZARD_CELL_SIZE));
    const maxCy = Math.min(this.gridCols - 1, Math.floor((y + pad) / WATER_HAZARD_CELL_SIZE));
    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const list = this.buckets.get(cy * this.gridCols + cx);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const h = list[i];
          const d = h.radius + pad;
          const dx = x - h.x;
          const dy = y - h.y;
          if (dx * dx + dy * dy < d * d) return true;
        }
      }
    }
    return false;
  }
}
