import { CONFIG } from '../config/index.js';
import type { WallOrientation, WallTier, WorldPlacedWall } from '../models/types.js';

const TILE = CONFIG.BUILD_GRID_SIZE;

export interface StructuralUnitEdge {
  key: string;
  axis: 'h' | 'v';
  col: number;
  row: number;
}

export function isStructuralWallTier(tier: WallTier | undefined): boolean {
  return tier === 'build' || tier === 'build_door';
}

export function isWallDoorTier(tier: WallTier | undefined): boolean {
  return tier === 'build_door';
}

export function getWallUnitEdges(
  wall: Pick<WorldPlacedWall, 'x' | 'y' | 'orientation' | 'length'>
): StructuralUnitEdge[] {
  const span = Math.max(1, Math.round(wall.length / TILE));
  const out: StructuralUnitEdge[] = [];
  if (wall.orientation === 'h') {
    const row = Math.round(wall.y / TILE);
    const startCol = Math.round((wall.x - (span * TILE) / 2) / TILE);
    for (let i = 0; i < span; i++) {
      const col = startCol + i;
      out.push({ key: `H:${col},${row}`, axis: 'h', col, row });
    }
  } else {
    const col = Math.round(wall.x / TILE);
    const startRow = Math.round((wall.y - (span * TILE) / 2) / TILE);
    for (let i = 0; i < span; i++) {
      const row = startRow + i;
      out.push({ key: `V:${col},${row}`, axis: 'v', col, row });
    }
  }
  return out;
}

export function getWallOuterEndpoints(
  wall: Pick<WorldPlacedWall, 'x' | 'y' | 'orientation' | 'length'>
): [[number, number], [number, number]] {
  const half = wall.length / 2;
  if (wall.orientation === 'h') {
    return [
      [Math.round(wall.x - half), Math.round(wall.y)],
      [Math.round(wall.x + half), Math.round(wall.y)]
    ];
  }
  return [
    [Math.round(wall.x), Math.round(wall.y - half)],
    [Math.round(wall.x), Math.round(wall.y + half)]
  ];
}

/**
 * Configurable area-based Max HP curve for unified completed buildings.
 * Smoothly interpolates between anchor points in CONFIG.STRUCTURAL_BUILDING_HP_CURVE
 * and rounds to the nearest 50 HP.
 */
export function computeStructureMaxHp(tileCount: number): number {
  const n = Math.max(1, Math.floor(tileCount));
  const curve = CONFIG.STRUCTURAL_BUILDING_HP_CURVE;
  if (curve.length === 0) return Math.max(250, n * 100);
  if (n <= curve[0].tiles) {
    const scaled = (n / Math.max(1, curve[0].tiles)) * curve[0].maxHp;
    return Math.max(250, Math.round(scaled / 50) * 50);
  }
  for (let i = 1; i < curve.length; i++) {
    const prev = curve[i - 1];
    const curr = curve[i];
    if (n <= curr.tiles) {
      const t = (n - prev.tiles) / Math.max(1, curr.tiles - prev.tiles);
      const raw = prev.maxHp + t * (curr.maxHp - prev.maxHp);
      return Math.round(raw / 50) * 50;
    }
  }
  const last = curve[curve.length - 1];
  const extra = (n - last.tiles) * CONFIG.STRUCTURAL_BUILDING_HP_PER_EXTRA_TILE;
  return Math.round((last.maxHp + extra) / 50) * 50;
}

/**
 * Validates structural placement invariants:
 * - Prevents any perpendicular wall endpoint from teeing into the center of a 2x2 Wall Door.
 * - Requires Wall Doors (1x1 or 2x2) to connect at either outer endpoint to an adjacent Build Wall.
 */
export function validateStructuralWallPlacement(
  placedWalls: ReadonlyMap<number, WorldPlacedWall>,
  x: number,
  y: number,
  orientation: WallOrientation,
  length: number,
  wallTier: WallTier | undefined,
  ownerId: string,
  tribeId: string | null,
  ignoreWallId?: number
): string | null {
  const is2x2Door = wallTier === 'build_door' && length > CONFIG.WALL_1X1_LENGTH + 4;
  const [[ax, ay], [bx, by]] = getWallOuterEndpoints({ x, y, orientation, length });
  const nearPt = (px: number, py: number, qx: number, qy: number) =>
    Math.abs(px - qx) <= 4 && Math.abs(py - qy) <= 4;

  let touchesAdjacentStructuralWall = false;

  for (const w of placedWalls.values()) {
    if (ignoreWallId !== undefined && w.id === ignoreWallId) continue;
    const [[wx1, wy1], [wx2, wy2]] = getWallOuterEndpoints(w);

    if (w.wallTier === 'build_door' && w.length > CONFIG.WALL_1X1_LENGTH + 4 && w.orientation !== orientation) {
      if (nearPt(ax, ay, w.x, w.y) || nearPt(bx, by, w.x, w.y)) {
        return 'Cannot attach a perpendicular wall to the center of a 2x2 Wall Door.';
      }
    }
    if (is2x2Door && w.orientation !== orientation) {
      if (nearPt(wx1, wy1, x, y) || nearPt(wx2, wy2, x, y)) {
        return 'A 2x2 Wall Door cannot straddle a perpendicular wall junction.';
      }
    }

    if (wallTier === 'build_door' && isStructuralWallTier(w.wallTier)) {
      const sameOwner = tribeId ? w.tribeId === tribeId : !w.tribeId && w.ownerId === ownerId;
      if (!sameOwner) continue;
      const connects =
        nearPt(ax, ay, wx1, wy1) ||
        nearPt(ax, ay, wx2, wy2) ||
        nearPt(bx, by, wx1, wy1) ||
        nearPt(bx, by, wx2, wy2) ||
        (w.wallTier === 'build' &&
          w.length > CONFIG.WALL_1X1_LENGTH + 4 &&
          (nearPt(ax, ay, w.x, w.y) || nearPt(bx, by, w.x, w.y)));
      if (connects) touchesAdjacentStructuralWall = true;
    }
  }

  if (wallTier === 'build_door' && !touchesAdjacentStructuralWall) {
    return 'Wall Doors must connect to at least one Build Wall.';
  }
  return null;
}
