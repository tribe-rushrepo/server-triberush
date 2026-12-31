import { CAVE_CHUNK_SIZE, hashCave2D, sampleCaveFieldAt } from './caveGeography.js';
import { getVisibleCaveWaterBasins } from './caveLightProps.js';
import { DEEP_EDGE, SHALLOW_EDGE } from './caveSpring.js';
import { extractClosedContours } from './caveContours.js';

type Spot = { x: number; y: number; roll: number };
export const isletRimId = (lakeId: number) => 410_000_000 + lakeId;

export function sampleSpring(seed: number, size: number, geom: { baseX: number; baseY: number },
  decorate?: (wx: number, wy: number, depth: number) => void) {
  const { baseX: x, baseY: y } = geom;
  const maxX = x + CAVE_CHUNK_SIZE, maxY = y + CAVE_CHUNK_SIZE;
  const lakes = getVisibleCaveWaterBasins(x, maxX, y, maxY, seed, size);
  if (!lakes.length) return null;
  const step = 32, pad = 4;
  const x0 = x - step * pad, y0 = y - step * pad;
  const n = CAVE_CHUNK_SIZE / step + 1 + 2 * pad;
  const vals = new Float32Array(n * n);
  const slabs: (Spot & { id: number })[] = [], shore: Spot[] = [];
  let hasWater = false;
  for (let row = 1; row < n - 1; row++) {
    const wy = y0 + step * row;
    for (let col = 1; col < n - 1; col++) {
      const wx = x0 + step * col;
      if (!lakes.some(b => Math.abs(wx - b.x) <= 1.24*b.radius && Math.abs(wy - b.y) <= 1.24*b.radius)) continue;
      const field = sampleCaveFieldAt(wx, wy, seed, size);
      if (!field.walkable) continue;
      vals[row*n + col] = -field.waterDepth;
      if (field.waterDepth <= SHALLOW_EDGE) continue;
      hasWater = true;
      decorate?.(wx, wy, field.waterDepth);
    }
  }
  if (!hasWater) return null;

  const loops = extractClosedContours(vals, x0, y0, -SHALLOW_EDGE, step);
  const occupied = new Set<number>();
  for (const loop of loops) for (const [u,v] of loop) {
    if (u < x || u >= maxX || v < y || v >= maxY) continue;
    const a = Math.floor(u / 128), b = Math.floor(v / 128);
    const key = a * 8192 + b;
    if (occupied.has(key)) continue;
    occupied.add(key);
    shore.push({x:u, y:v, roll: hashCave2D(a,b,seed ^ 0x3252)});
  }
  // Draw a wet rock only on the real shallow strip, including at chunk joins.
  for (const lake of lakes) for (const side of [-1, 1]) {
    for (let j = 0, d = lake.isletRadius + 63; d < lake.radius * 1.23; j++, d += 113) {
      const u = lake.isletX + side * Math.cos(lake.angle)*d;
      const v = lake.isletY + side * Math.sin(lake.angle)*d;
      if (u < x-80 || u >= maxX+80 || v < y-80 || v >= maxY+80) continue;
      const f = sampleCaveFieldAt(u,v,seed,size);
      if (f.walkable && f.waterDepth > SHALLOW_EDGE && f.waterDepth <= DEEP_EDGE) {
        const id = 420_000_000 + lake.id * 64 + (side < 0 ? 0 : 32) + j;
        slabs.push({id, x:u, y:v, roll:hashCave2D(Math.round(u), Math.round(v),seed)});
      }
    }
  }
  return { vals, x0, y0, step, loops, shore, slabs, lakes };
}
