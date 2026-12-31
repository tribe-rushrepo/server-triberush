import {
  CAVE_CHUNK_SIZE,
  hashCave2D,
  sampleCaveFieldAt
} from './caveGeography.js';

const CELL = 64;
const CHUNK_CELLS = CAVE_CHUNK_SIZE / CELL; // 32 exact cells across 2048px
const PAD_CELLS = 3; // 192px padding (128px real bleed + 64px outer virtual closure ring)
const GRID_CELLS = CHUNK_CELLS + PAD_CELLS * 2; // 38
const GRID_VERTS = GRID_CELLS + 1; // 39

export interface DarkButtressProp {
  readonly id: number;
  readonly cellKey: string;
  readonly x: number;
  readonly y: number;
  readonly variant: 0 | 1 | 2;
  readonly scale: number;
  readonly rot: number;
}

// 16-case Marching Squares directed edges (solid < iso always on LEFT in Y-down screen coords)
// Edge indices: 0 = Top, 1 = Right, 2 = Bottom, 3 = Left
const MS_SIMPLE_EDGES: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
  [],          // 0: none
  [[3, 0]],    // 1: TL
  [[0, 1]],    // 2: TR
  [[3, 1]],    // 3: TL+TR
  [[1, 2]],    // 4: BR
  [],          // 5: TL+BR saddle (resolved by center value)
  [[0, 2]],    // 6: TR+BR
  [[3, 2]],    // 7: TL+TR+BR
  [[2, 3]],    // 8: BL
  [[2, 0]],    // 9: TL+BL
  [],          // 10: TR+BL saddle (resolved by center value)
  [[2, 1]],    // 11: TL+TR+BL
  [[1, 3]],    // 12: BR+BL
  [[1, 0]],    // 13: TL+BR+BL
  [[0, 3]],    // 14: TR+BR+BL
  []           // 15: all solid
];

function chaikinSmoothClosed(pts: ReadonlyArray<readonly [number, number]>): Array<readonly [number, number]> {
  const n = pts.length;
  if (n < 3) return pts.slice();
  const out: Array<readonly [number, number]> = [];
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    out.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25]);
    out.push([a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
  }
  return out;
}

export function extractClosedContours(
  vals: Float32Array,
  gx0: number,
  gy0: number,
  iso: number,
  step = CELL
): Array<Array<readonly [number, number]>> {
  const stride = Math.sqrt(vals.length);
  const hKey = (r: number, c: number) => (r * stride + c) * 2;
  const vKey = (r: number, c: number) => (r * stride + c) * 2 + 1;

  const edgePos = new Map<number, readonly [number, number]>();
  const nextEdge = new Map<number, number>();

  const interp = (vA: number, vB: number): number => {
    const denom = vB - vA;
    if (Math.abs(denom) < 1e-6) return 0.5;
    return Math.max(0.06, Math.min(0.94, (iso - vA) / denom));
  };

  const resolveEdge = (r: number, c: number, eIdx: number, vTL: number, vTR: number, vBR: number, vBL: number): number => {
    const x0 = gx0 + c * step;
    const y0 = gy0 + r * step;
    let key: number;
    if (eIdx === 0) {
      key = hKey(r, c);
      if (!edgePos.has(key)) edgePos.set(key, [x0 + interp(vTL, vTR) * step, y0]);
    } else if (eIdx === 1) {
      key = vKey(r, c + 1);
      if (!edgePos.has(key)) edgePos.set(key, [x0 + step, y0 + interp(vTR, vBR) * step]);
    } else if (eIdx === 2) {
      key = hKey(r + 1, c);
      if (!edgePos.has(key)) edgePos.set(key, [x0 + interp(vBL, vBR) * step, y0 + step]);
    } else {
      key = vKey(r, c);
      if (!edgePos.has(key)) edgePos.set(key, [x0, y0 + interp(vTL, vBL) * step]);
    }
    return key;
  };

  for (let r = 0; r < (stride - 1); r++) {
    const rowOff = r * stride;
    const nextRowOff = (r + 1) * stride;
    for (let c = 0; c < (stride - 1); c++) {
      const vTL = vals[rowOff + c];
      const vTR = vals[rowOff + c + 1];
      const vBR = vals[nextRowOff + c + 1];
      const vBL = vals[nextRowOff + c];
      const mask =
        (vTL < iso ? 1 : 0) |
        (vTR < iso ? 2 : 0) |
        (vBR < iso ? 4 : 0) |
        (vBL < iso ? 8 : 0);
      if (mask === 0 || mask === 15) continue;

      let pairs: ReadonlyArray<readonly [number, number]>;
      if (mask === 5) {
        const centerSolid = (vTL + vTR + vBR + vBL) * 0.25 < iso;
        pairs = centerSolid ? [[3, 2], [1, 0]] : [[3, 0], [1, 2]];
      } else if (mask === 10) {
        const centerSolid = (vTL + vTR + vBR + vBL) * 0.25 < iso;
        pairs = centerSolid ? [[0, 3], [2, 1]] : [[0, 1], [2, 3]];
      } else {
        pairs = MS_SIMPLE_EDGES[mask];
      }

      for (let p = 0; p < pairs.length; p++) {
        const fromKey = resolveEdge(r, c, pairs[p][0], vTL, vTR, vBR, vBL);
        const toKey = resolveEdge(r, c, pairs[p][1], vTL, vTR, vBR, vBL);
        nextEdge.set(fromKey, toKey);
      }
    }
  }

  const visited = new Set<number>();
  const loops: Array<Array<readonly [number, number]>> = [];
  for (const startKey of nextEdge.keys()) {
    if (visited.has(startKey)) continue;
    const rawPts: Array<readonly [number, number]> = [];
    let cur: number | undefined = startKey;
    let safety = 0;
    while (cur !== undefined && !visited.has(cur) && safety < 4096) {
      visited.add(cur);
      const pt = edgePos.get(cur);
      if (pt) rawPts.push(pt);
      cur = nextEdge.get(cur);
      safety++;
    }
    if (rawPts.length >= 3) {
      loops.push(chaikinSmoothClosed(rawPts));
    }
  }
  return loops;
}


// Reserve 4096 detail IDs per chunk, separate from ore and spring IDs.
export function detailId(x: number, y: number, index: number) {
  return 100_000_000 + ((y / CAVE_CHUNK_SIZE + 2) * 260 + x / CAVE_CHUNK_SIZE + 2) * 4096 + index;
}

export function sampleCaveGrid(worldSeed: number, worldSize: number, baseX: number, baseY: number) {
  const gx0 = baseX - PAD_CELLS * CELL;
  const gy0 = baseY - PAD_CELLS * CELL;

  const vals = new Float32Array(GRID_VERTS * GRID_VERTS);
  for (let r = 0; r < GRID_VERTS; r++) {
    const wy = gy0 + r * CELL;
    const isOuterRow = r === 0 || r === GRID_VERTS - 1;
    const rowOff = r * GRID_VERTS;
    for (let c = 0; c < GRID_VERTS; c++) {
      if (isOuterRow || c === 0 || c === GRID_VERTS - 1) {
        vals[rowOff + c] = 1.0; // Virtual walkable outer ring closes every solid polygon cleanly!
      } else {
        const wx = gx0 + c * CELL;
        vals[rowOff + c] = sampleCaveFieldAt(wx, wy, worldSeed, worldSize).openness;
      }
    }
  }

  const outerLoops = extractClosedContours(vals, gx0, gy0, 0.0);
  return { vals, gx0, gy0, outerLoops };
}

export function placeButtresses(worldSeed: number, baseX: number, baseY: number,
  outerLoops: ReturnType<typeof extractClosedContours>) {
  const chunkMaxX = baseX + CAVE_CHUNK_SIZE;
  const chunkMaxY = baseY + CAVE_CHUNK_SIZE;
  // Deterministic chunk-invariant dark basalt wall buttresses keyed by 240px world grid cell
  const bestByCell = new Map<
    string,
    { distSq: number; gx: number; gy: number; x: number; y: number; dx: number; dy: number; roll: number }
  >();
  const BUTTRESS_CELL = 240;
  for (let li = 0; li < outerLoops.length; li++) {
    const pts = outerLoops[li];
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      const mx = (a[0] + b[0]) * 0.5;
      const my = (a[1] + b[1]) * 0.5;
      if (mx < baseX - 96 || mx > chunkMaxX + 96 || my < baseY - 96 || my > chunkMaxY + 96) {
        continue;
      }
      const gx = Math.floor(mx / BUTTRESS_CELL);
      const gy = Math.floor(my / BUTTRESS_CELL);
      const roll = hashCave2D(gx, gy, worldSeed ^ 0x51a9c37f);
      if (roll > 0.58) continue;
      const cellKey = `${gx}:${gy}`;
      const cxCell = gx * BUTTRESS_CELL + BUTTRESS_CELL * 0.5;
      const cyCell = gy * BUTTRESS_CELL + BUTTRESS_CELL * 0.5;
      const distSq = (mx - cxCell) * (mx - cxCell) + (my - cyCell) * (my - cyCell);
      const prev = bestByCell.get(cellKey);
      if (!prev || distSq < prev.distSq) {
        const segLen = Math.max(1, Math.hypot(b[0] - a[0], b[1] - a[1]));
        bestByCell.set(cellKey, {
          distSq,
          gx,
          gy,
          x: mx,
          y: my,
          dx: (b[0] - a[0]) / segLen,
          dy: (b[1] - a[1]) / segLen,
          roll
        });
      }
    }
  }

  const buttresses: DarkButtressProp[] = [];
  for (const [cellKey, entry] of bestByCell.entries()) {
    // Only emit buttresses owned by this chunk's half-open bounds (deduplicates across borders cleanly)
    if (entry.x < baseX || entry.x >= chunkMaxX || entry.y < baseY || entry.y >= chunkMaxY) {
      continue;
    }
    // In screen Y-down coords, solid wall lies to the LEFT of directed edge (dx, dy) -> normal = (dy, -dx)
    const inNx = entry.dy;
    const inNy = -entry.dx;
    buttresses.push({
      id: detailId(baseX, baseY, 2048 + buttresses.length),
      cellKey,
      x: Math.round(entry.x + inNx * 16),
      y: Math.round(entry.y + inNy * 16),
      variant: (Math.floor(entry.roll * 300) % 3) as 0 | 1 | 2,
      scale: 0.68 + hashCave2D(entry.gx, entry.gy, worldSeed ^ 0x2c4b8f19) * 0.54,
      rot: Math.atan2(entry.dy, entry.dx) + (entry.roll - 0.29) * 0.7
    });
  }

  return buttresses;
}
