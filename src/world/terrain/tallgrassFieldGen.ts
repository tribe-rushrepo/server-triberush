import type { WorldTallgrassFieldNode, WorldTallgrassLobe } from '../../models/types.js';
import {
  ARCHIPELAGO_ISLANDS,
  MAINLAND_LEGACY_OFFSET,
  getNormalizedIslandRadialRatio,
  type IslandSpec
} from './islandArchipelago.js';
import { createSeededRng } from './terrainContours.js';

export const TALLGRASS_DENSITY_THRESHOLD = 0.43;
const TALLGRASS_CELL_SIZE = 1024;

export function evalTallgrassFieldDensity(
  field: WorldTallgrassFieldNode,
  x: number,
  y: number
): number {
  let sum = 0;
  const lobes = field.lobes;
  for (let i = 0; i < lobes.length; i++) {
    const l = lobes[i];
    const dx = (x - l.cx) / l.rx;
    const dy = (y - l.cy) / l.ry;
    const d2 = dx * dx + dy * dy;
    if (d2 < 2.2) sum += Math.exp(-d2 * 1.45);
  }
  if (sum <= 0.08) return 0;
  return sum + (Math.sin(x * 0.03 + y * 0.021) * 0.055 + Math.cos(y * 0.042 - x * 0.017) * 0.045);
}

export function evalTallgrassFieldDensityPadded(
  field: WorldTallgrassFieldNode,
  x: number,
  y: number,
  pad: number
): number {
  if (pad <= 0) return evalTallgrassFieldDensity(field, x, y);
  let sum = 0;
  const lobes = field.lobes;
  for (let i = 0; i < lobes.length; i++) {
    const l = lobes[i];
    const dx = (x - l.cx) / (l.rx + pad);
    const dy = (y - l.cy) / (l.ry + pad);
    const d2 = dx * dx + dy * dy;
    if (d2 < 2.2) sum += Math.exp(-d2 * 1.45);
  }
  if (sum <= 0.08) return 0;
  return sum + 0.11;
}

export class TallgrassSpatialIndex {
  private readonly gridCols: number;
  private readonly buckets: Map<number, WorldTallgrassFieldNode[]> = new Map();
  private readonly seenScratch: Set<number> = new Set();

  constructor(worldSize: number) {
    this.gridCols = Math.max(1, Math.ceil(worldSize / TALLGRASS_CELL_SIZE));
  }

  public clear(): void {
    this.buckets.clear();
  }

  public rebuildFrom(fields: readonly WorldTallgrassFieldNode[]): void {
    this.clear();
    for (let i = 0; i < fields.length; i++) this.insert(fields[i]);
  }

  public insert(field: WorldTallgrassFieldNode): void {
    const pad = 72;
    const minCx = Math.max(0, Math.floor((field.minX - pad) / TALLGRASS_CELL_SIZE));
    const maxCx = Math.min(this.gridCols - 1, Math.floor((field.maxX + pad) / TALLGRASS_CELL_SIZE));
    const minCy = Math.max(0, Math.floor((field.minY - pad) / TALLGRASS_CELL_SIZE));
    const maxCy = Math.min(this.gridCols - 1, Math.floor((field.maxY + pad) / TALLGRASS_CELL_SIZE));
    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const key = cy * this.gridCols + cx;
        let list = this.buckets.get(key);
        if (!list) {
          list = [];
          this.buckets.set(key, list);
        }
        list.push(field);
      }
    }
  }

  public isPointInTallgrass(x: number, y: number, pad: number = 0): boolean {
    if (this.buckets.size === 0) return false;
    if (pad <= 64) {
      const cx = Math.max(0, Math.min(this.gridCols - 1, Math.floor(x / TALLGRASS_CELL_SIZE)));
      const cy = Math.max(0, Math.min(this.gridCols - 1, Math.floor(y / TALLGRASS_CELL_SIZE)));
      const list = this.buckets.get(cy * this.gridCols + cx);
      if (!list) return false;
      for (let i = 0; i < list.length; i++) {
        const f = list[i];
        if (x < f.minX - pad || x > f.maxX + pad || y < f.minY - pad || y > f.maxY + pad) continue;
        if (evalTallgrassFieldDensityPadded(f, x, y, pad) >= TALLGRASS_DENSITY_THRESHOLD) return true;
      }
      return false;
    }
    const minCx = Math.max(0, Math.floor((x - pad) / TALLGRASS_CELL_SIZE));
    const maxCx = Math.min(this.gridCols - 1, Math.floor((x + pad) / TALLGRASS_CELL_SIZE));
    const minCy = Math.max(0, Math.floor((y - pad) / TALLGRASS_CELL_SIZE));
    const maxCy = Math.min(this.gridCols - 1, Math.floor((y + pad) / TALLGRASS_CELL_SIZE));
    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const list = this.buckets.get(cy * this.gridCols + cx);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const f = list[i];
          if (x < f.minX - pad || x > f.maxX + pad || y < f.minY - pad || y > f.maxY + pad) continue;
          if (evalTallgrassFieldDensityPadded(f, x, y, pad) >= TALLGRASS_DENSITY_THRESHOLD) return true;
        }
      }
    }
    return false;
  }

  public queryFieldsInRect(
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
    out: WorldTallgrassFieldNode[]
  ): WorldTallgrassFieldNode[] {
    out.length = 0;
    if (this.buckets.size === 0) return out;
    const minCx = Math.max(0, Math.floor(minX / TALLGRASS_CELL_SIZE));
    const maxCx = Math.min(this.gridCols - 1, Math.floor(maxX / TALLGRASS_CELL_SIZE));
    const minCy = Math.max(0, Math.floor(minY / TALLGRASS_CELL_SIZE));
    const maxCy = Math.min(this.gridCols - 1, Math.floor(maxY / TALLGRASS_CELL_SIZE));
    this.seenScratch.clear();
    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const list = this.buckets.get(cy * this.gridCols + cx);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const f = list[i];
          if (f.maxX < minX || f.minX > maxX || f.maxY < minY || f.minY > maxY) continue;
          if (this.seenScratch.has(f.id)) continue;
          this.seenScratch.add(f.id);
          out.push(f);
        }
      }
    }
    return out;
  }

  public overlapsRect(
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
    pad: number = 0
  ): boolean {
    if (this.buckets.size === 0) return false;
    const minCx = Math.max(0, Math.floor((minX - pad) / TALLGRASS_CELL_SIZE));
    const maxCx = Math.min(this.gridCols - 1, Math.floor((maxX + pad) / TALLGRASS_CELL_SIZE));
    const minCy = Math.max(0, Math.floor((minY - pad) / TALLGRASS_CELL_SIZE));
    const maxCy = Math.min(this.gridCols - 1, Math.floor((maxY + pad) / TALLGRASS_CELL_SIZE));
    this.seenScratch.clear();
    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const list = this.buckets.get(cy * this.gridCols + cx);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const f = list[i];
          if (f.maxX + pad < minX || f.minX - pad > maxX || f.maxY + pad < minY || f.minY - pad > maxY) {
            continue;
          }
          if (this.seenScratch.has(f.id)) continue;
          this.seenScratch.add(f.id);
          for (let li = 0; li < f.lobes.length; li++) {
            const lb = f.lobes[li];
            const qx = Math.max(minX, Math.min(lb.cx, maxX));
            const qy = Math.max(minY, Math.min(lb.cy, maxY));
            if (evalTallgrassFieldDensityPadded(f, qx, qy, pad) >= TALLGRASS_DENSITY_THRESHOLD) {
              return true;
            }
          }
        }
      }
    }
    return false;
  }
}

export interface TallgrassPopulateTarget {
  readonly seed: number;
  readonly size: number;
  readonly tallgrassFields: WorldTallgrassFieldNode[];
  registerTallgrassField(field: WorldTallgrassFieldNode): void;
  overlapsWaterOrMud(x: number, y: number, padding?: number): boolean;
}

function buildOrganicTallgrassField(
  id: number,
  cx: number,
  cy: number,
  sizeClass: 'S' | 'M' | 'L',
  islandId: number,
  isSnow: boolean,
  rng: () => number
): WorldTallgrassFieldNode {
  const lobeCount = sizeClass === 'S' ? 3 : sizeClass === 'M' ? 5 : 7;
  const rxMin = sizeClass === 'S' ? 140 : sizeClass === 'M' ? 185 : 235;
  const rxSpan = sizeClass === 'S' ? 55 : sizeClass === 'M' ? 80 : 115;
  const spreadMin = sizeClass === 'S' ? 75 : sizeClass === 'M' ? 125 : 175;
  const spreadSpan = sizeClass === 'S' ? 75 : sizeClass === 'M' ? 130 : 225;

  const lobes: WorldTallgrassLobe[] = [];
  const baseAngle = rng() * Math.PI * 2;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < lobeCount; i++) {
    let lx = cx;
    let ly = cy;
    if (i > 0) {
      const ang = baseAngle + ((i - 1) / (lobeCount - 1)) * Math.PI * 2 + (rng() - 0.5) * 0.55;
      const dist = spreadMin + rng() * spreadSpan;
      lx = Math.round(cx + Math.cos(ang) * dist);
      ly = Math.round(cy + Math.sin(ang) * dist * 0.86);
    }
    const rx = Math.round(rxMin + rng() * rxSpan);
    const ry = Math.round(rx * (0.74 + rng() * 0.24));
    lobes.push({ cx: lx, cy: ly, rx, ry });
    const bx = Math.ceil(rx * 1.18);
    const by = Math.ceil(ry * 1.18);
    if (lx - bx < minX) minX = lx - bx;
    if (lx + bx > maxX) maxX = lx + bx;
    if (ly - by < minY) minY = ly - by;
    if (ly + by > maxY) maxY = ly + by;
  }

  const maxRadius = Math.ceil(Math.max(maxX - cx, cx - minX, maxY - cy, cy - minY));
  return {
    id,
    x: cx,
    y: cy,
    minX,
    maxX,
    minY,
    maxY,
    maxRadius,
    sizeClass,
    islandId,
    isSnow,
    lobes
  };
}

function isFieldValidOnIsland(
  field: WorldTallgrassFieldNode,
  isl: IslandSpec | null,
  maxRatio: number,
  existing: readonly WorldTallgrassFieldNode[],
  overlapsWaterOrMud: (x: number, y: number, pad?: number) => boolean,
  spawnGuard?: { cx: number; cy: number; minDist: number }
): boolean {
  if (spawnGuard) {
    if (Math.hypot(field.x - spawnGuard.cx, field.y - spawnGuard.cy) < field.maxRadius + spawnGuard.minDist) {
      return false;
    }
  }
  for (let i = 0; i < existing.length; i++) {
    const o = existing[i];
    if (o.islandId !== field.islandId) continue;
    const gap = field.maxRadius + o.maxRadius + 160;
    const dx = field.x - o.x;
    const dy = field.y - o.y;
    if (dx * dx + dy * dy < gap * gap) return false;
  }
  for (let i = 0; i < field.lobes.length; i++) {
    const l = field.lobes[i];
    const waterPad = Math.max(l.rx, l.ry) + 76;
    if (overlapsWaterOrMud(l.cx, l.cy, waterPad)) return false;
    if (isl) {
      if (getNormalizedIslandRadialRatio(isl, l.cx, l.cy) > maxRatio) return false;
      if (getNormalizedIslandRadialRatio(isl, l.cx + l.rx, l.cy) > maxRatio) return false;
      if (getNormalizedIslandRadialRatio(isl, l.cx - l.rx, l.cy) > maxRatio) return false;
      if (getNormalizedIslandRadialRatio(isl, l.cx, l.cy + l.ry) > maxRatio) return false;
      if (getNormalizedIslandRadialRatio(isl, l.cx, l.cy - l.ry) > maxRatio) return false;
    }
  }
  return true;
}

function pickSizeClass(roll: number): 'S' | 'M' | 'L' {
  return roll < 0.36 ? 'S' : roll < 0.76 ? 'M' : 'L';
}

export function populateMainlandCoreTallgrass(target: TallgrassPopulateTarget): void {
  const rng = createSeededRng((target.seed ^ 0x6a09e667) >>> 0);
  const isArchipelago = target.size >= 50000;
  const mainOrigin = isArchipelago ? MAINLAND_LEGACY_OFFSET : 0;
  const mainSpan = isArchipelago ? 25600 : target.size;
  const mainIsl = isArchipelago ? ARCHIPELAGO_ISLANDS[0] : null;
  const center = mainOrigin + mainSpan / 2;
  const scaleFactor = Math.min(12, (mainSpan / 6400) * (mainSpan / 6400));
  const targetCount = Math.max(8, Math.round(2.8 * scaleFactor));
  const margin = 520;
  const maxRatio = mainIsl ? mainIsl.greenRatio - 0.045 : 1;

  let nextId = target.tallgrassFields.length > 0
    ? target.tallgrassFields[target.tallgrassFields.length - 1].id + 1
    : 1;
  let placed = 0;
  for (let attempt = 0; attempt < targetCount * 14 && placed < targetCount; attempt++) {
    const cx = Math.round(mainOrigin + margin + rng() * (mainSpan - margin * 2));
    const cy = Math.round(mainOrigin + margin + rng() * (mainSpan - margin * 2));
    const sizeClass = pickSizeClass(rng());
    const field = buildOrganicTallgrassField(nextId, cx, cy, sizeClass, 0, false, rng);
    if (
      !isFieldValidOnIsland(
        field,
        mainIsl,
        maxRatio,
        target.tallgrassFields,
        target.overlapsWaterOrMud,
        { cx: center, cy: center, minDist: 780 }
      )
    ) {
      continue;
    }
    nextId++;
    target.tallgrassFields.push(field);
    target.registerTallgrassField(field);
    placed++;
  }
}

export function populateMainlandOuterRimTallgrass(target: TallgrassPopulateTarget): void {
  const rng = createSeededRng((target.seed ^ 0xbb67ae85) >>> 0);
  const mainIsl = ARCHIPELAGO_ISLANDS[0];
  const innerMin = MAINLAND_LEGACY_OFFSET + 280;
  const innerMax = MAINLAND_LEGACY_OFFSET + 25600 - 280;
  const maxRatio = mainIsl.greenRatio - 0.05;
  const bb = mainIsl.bbox;
  const bbW = bb.maxX - bb.minX;
  const bbH = bb.maxY - bb.minY;
  const targetCount = 240;

  const islandExisting = target.tallgrassFields.filter((f) => f.islandId === 0);
  let nextId = target.tallgrassFields.length > 0
    ? target.tallgrassFields[target.tallgrassFields.length - 1].id + 1
    : 1;
  let placed = 0;
  for (let attempt = 0; attempt < targetCount * 14 && placed < targetCount; attempt++) {
    const cx = Math.round(bb.minX + rng() * bbW);
    const cy = Math.round(bb.minY + rng() * bbH);
    if (cx >= innerMin && cx <= innerMax && cy >= innerMin && cy <= innerMax) continue;
    if (getNormalizedIslandRadialRatio(mainIsl, cx, cy) > maxRatio) continue;
    const sizeClass = pickSizeClass(rng());
    const field = buildOrganicTallgrassField(nextId, cx, cy, sizeClass, 0, false, rng);
    if (
      field.maxX >= innerMin - 48 &&
      field.minX <= innerMax + 48 &&
      field.maxY >= innerMin - 48 &&
      field.minY <= innerMax + 48
    ) {
      continue;
    }
    if (!isFieldValidOnIsland(field, mainIsl, maxRatio, islandExisting, target.overlapsWaterOrMud)) {
      continue;
    }
    nextId++;
    target.tallgrassFields.push(field);
    islandExisting.push(field);
    target.registerTallgrassField(field);
    placed++;
  }
}

export function populateOuterIslandTallgrass(
  target: TallgrassPopulateTarget,
  isl: IslandSpec,
  areaScale: number
): void {
  const rng = createSeededRng((target.seed ^ 0x3c6ef372 ^ Math.imul(isl.id, 0x9e3779b1)) >>> 0);
  const isSnow = isl.biome === 'snow';
  const maxRatio = isl.greenRatio - 0.055;
  const bb = isl.bbox;
  const bbW = bb.maxX - bb.minX;
  const bbH = bb.maxY - bb.minY;
  const areaM = isl.areaPxSq / 1_000_000;
  const targetCount = isSnow
    ? Math.min(280, Math.max(8, Math.round(areaM * 0.018 + areaScale * 0)))
    : Math.min(320, Math.max(8, Math.round(areaM * 0.022 + areaScale * 0)));

  const islandExisting: WorldTallgrassFieldNode[] = [];
  let nextId = target.tallgrassFields.length > 0
    ? target.tallgrassFields[target.tallgrassFields.length - 1].id + 1
    : 1;
  let placed = 0;
  for (let attempt = 0; attempt < targetCount * 14 && placed < targetCount; attempt++) {
    const cx = Math.round(bb.minX + rng() * bbW);
    const cy = Math.round(bb.minY + rng() * bbH);
    if (getNormalizedIslandRadialRatio(isl, cx, cy) > maxRatio) continue;
    const sizeClass = pickSizeClass(rng());
    const field = buildOrganicTallgrassField(nextId, cx, cy, sizeClass, isl.id, isSnow, rng);
    if (!isFieldValidOnIsland(field, isl, maxRatio, islandExisting, target.overlapsWaterOrMud)) {
      continue;
    }
    nextId++;
    target.tallgrassFields.push(field);
    islandExisting.push(field);
    target.registerTallgrassField(field);
    placed++;
  }
}
