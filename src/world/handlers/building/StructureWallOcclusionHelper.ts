import { CONFIG } from '../../../config/index.js';
import type { WorldPlacedStructure, WorldPlacedWall } from '../../../models/types.js';
import { getEffectiveStructureTiles } from './BenchAndFloorHandler.js';

export interface OcclusionBox {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/**
 * Exact 2D ray-segment vs AABB slab intersection (Kay-Kajiya).
 * Returns parametric t in [0, 1] of first entry, or null if the segment does not intersect.
 */
export function segmentIntersectsAabb(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number
): number | null {
  const dx = bx - ax;
  const dy = by - ay;
  let tMin = 0;
  let tMax = 1;

  if (Math.abs(dx) < 1e-8) {
    if (ax < minX || ax > maxX) return null;
  } else {
    const invD = 1 / dx;
    let t1 = (minX - ax) * invD;
    let t2 = (maxX - ax) * invD;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return null;
  }

  if (Math.abs(dy) < 1e-8) {
    if (ay < minY || ay > maxY) return null;
  } else {
    const invD = 1 / dy;
    let t1 = (minY - ay) * invD;
    let t2 = (maxY - ay) * invD;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return null;
  }

  return tMin;
}

export function getWallHalfExtents(wall: Pick<WorldPlacedWall, 'orientation' | 'length' | 'thickness'>): {
  halfW: number;
  halfH: number;
} {
  return {
    halfW: wall.orientation === 'h' ? wall.length / 2 : wall.thickness / 2,
    halfH: wall.orientation === 'h' ? wall.thickness / 2 : wall.length / 2
  };
}

export function getClosedWallGateHalfExtents(
  s: Pick<WorldPlacedStructure, 'rotationQuarter'>
): { halfW: number; halfH: number } {
  const vertical = s.rotationQuarter === 1 || s.rotationQuarter === 3;
  const len = CONFIG.BUILD_GRID_SIZE * 2;
  const thick = CONFIG.WALL_THICKNESS;
  return {
    halfW: vertical ? thick / 2 : len / 2,
    halfH: vertical ? len / 2 : thick / 2
  };
}

export function getStructureNearestPoint(
  s: WorldPlacedStructure,
  px: number,
  py: number
): { cx: number; cy: number; dist: number; halfW: number; halfH: number } {
  let halfW: number;
  let halfH: number;
  if (s.kind === 'wall_gate') {
    const ext = getClosedWallGateHalfExtents(s);
    halfW = ext.halfW;
    halfH = ext.halfH;
  } else {
    const eff = getEffectiveStructureTiles(s.tilesW, s.tilesH, s.rotationQuarter);
    halfW = (eff.tilesW * CONFIG.BUILD_GRID_SIZE) / 2;
    halfH = (eff.tilesH * CONFIG.BUILD_GRID_SIZE) / 2;
  }
  const cx = Math.max(s.x - halfW, Math.min(px, s.x + halfW));
  const cy = Math.max(s.y - halfH, Math.min(py, s.y + halfH));
  return { cx, cy, dist: Math.hypot(cx - px, cy - py), halfW, halfH };
}

/**
 * Checks whether ANY placed Wooden Wall or closed Wall Gate (friendly OR hostile)
 * lies strictly between `(ax, ay)` and `(tx, ty)`, blocking structure-to-structure cleave hits.
 */
export function findOccludingWallOrClosedGate(
  ax: number,
  ay: number,
  tx: number,
  ty: number,
  placedWalls: Iterable<WorldPlacedWall>,
  placedStructures: Iterable<WorldPlacedStructure>,
  ignoreWallId?: number,
  ignoreStructureId?: number
): { kind: 'wall'; wall: WorldPlacedWall; t: number } | { kind: 'gate'; structure: WorldPlacedStructure; t: number } | null {
  let bestT = 0.995;
  let bestHit:
    | { kind: 'wall'; wall: WorldPlacedWall; t: number }
    | { kind: 'gate'; structure: WorldPlacedStructure; t: number }
    | null = null;

  const pad = 2;
  for (const wall of placedWalls) {
    if (ignoreWallId !== undefined && wall.id === ignoreWallId) continue;
    if (wall.wallTier === 'build_door' && wall.doorOpen) continue;
    const { halfW, halfH } = getWallHalfExtents(wall);
    const t = segmentIntersectsAabb(
      ax,
      ay,
      tx,
      ty,
      wall.x - halfW - pad,
      wall.x + halfW + pad,
      wall.y - halfH - pad,
      wall.y + halfH + pad
    );
    if (t !== null && t < bestT) {
      bestT = t;
      bestHit = { kind: 'wall', wall, t };
    }
  }

  for (const s of placedStructures) {
    if (s.kind !== 'wall_gate' || s.gateOpen) continue;
    if (ignoreStructureId !== undefined && s.id === ignoreStructureId) continue;
    const { halfW, halfH } = getClosedWallGateHalfExtents(s);
    const t = segmentIntersectsAabb(
      ax,
      ay,
      tx,
      ty,
      s.x - halfW - pad,
      s.x + halfW + pad,
      s.y - halfH - pad,
      s.y + halfH + pad
    );
    if (t !== null && t < bestT) {
      bestT = t;
      bestHit = { kind: 'gate', structure: s, t };
    }
  }

  return bestHit;
}

/**
 * Returns the Wooden Watchtower whose elevated deck contains `(px, py)`, or null if the shooter is at ground level.
 * Parapet outer faces sit at +/-57u (outside players >= 79u, ladder dismount at 78u), so +/-54u strictly matches the deck.
 */
export function findElevatedWatchtowerForPoint(
  placedStructures: Iterable<WorldPlacedStructure>,
  px: number,
  py: number
): WorldPlacedStructure | null {
  for (const s of placedStructures) {
    if (s.kind !== 'watchtower') continue;
    if (Math.abs(px - s.x) <= 54 && Math.abs(py - s.y) <= 54) {
      return s;
    }
  }
  return null;
}
