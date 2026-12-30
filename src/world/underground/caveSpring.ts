import type { SurfaceCaveEntrance } from './caveGeography.js';

// Ordinary rock IDs use 26 packed cell bits above 10,000,000.
export const ISLET_ROCK_BASE = 80_000_000;
export const SPRING_ISLET_RADIUS = 188;
export const SHALLOW_EDGE = 0.05;
export const DEEP_EDGE = 0.42;

type Point = readonly [number, number];
const trailCache = new WeakMap<SurfaceCaveEntrance, readonly Point[]>();

// Follow the outside of the spring from the arrival hall to the linked arch.
export function springTrail(e: SurfaceCaveEntrance): readonly Point[] {
  const cached = trailCache.get(e);
  if (cached) return cached;
  const a = e.linkedExitAngle;
  const trail: Point[] = [[e.x, e.y]];
  for (let k = 0; k <= 12; k++) {
    const t = a - Math.PI + k * Math.PI / 12;
    const r = e.waterCaveRadius + 245 + Math.sin(k * 1.7) * 33;
    trail.push([e.waterCaveX + Math.cos(t) * r, e.waterCaveY + Math.sin(t) * r]);
  }
  trail.push([e.linkedExitEntryX, e.linkedExitEntryY]);
  trailCache.set(e, trail);
  return trail;
}

export function distanceToTrail(e: SurfaceCaveEntrance, x: number, y: number): number {
  const points = springTrail(e);
  let best = Infinity;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy)));
    const ux = x - a[0] - t * dx, uy = y - a[1] - t * dy;
    best = Math.min(best, ux * ux + uy * uy);
  }
  return Math.sqrt(best);
}

export function shelfAngle(id: number, entranceAngle?: number): number {
  return entranceAngle == null ? id * 2.399963 : entranceAngle - Math.PI * 0.2 + 0.09;
}

// The shoal and the island must stay visible even where a second lake overlaps.
export function springDepthLimit(dx: number, dy: number, angle: number): number {
  const shore = (Math.sqrt(dx * dx + dy * dy) - SPRING_ISLET_RADIUS) / 132;
  const across = Math.abs(dx * Math.sin(angle) - dy * Math.cos(angle));
  return Math.max(0, Math.min(1, shore, 0.20 + Math.max(0, across - 48) / 100));
}
