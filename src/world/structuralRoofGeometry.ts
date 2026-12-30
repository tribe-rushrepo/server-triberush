import { CONFIG } from '../config/index.js';
import type { WallOrientation, WallTier, WorldFloorTile, WorldPlacedWall } from '../models/types.js';

const TILE = CONFIG.BUILD_GRID_SIZE;

function floorTileKeyForCell(col: number, row: number): string {
  return `${col * TILE + TILE / 2},${row * TILE + TILE / 2}`;
}

function hasOwnedFloorTileAtCell(
  placedFloorTiles: ReadonlyMap<string, WorldFloorTile>,
  col: number,
  row: number,
  ownerId: string,
  tribeId: string | null
): boolean {
  const tile = placedFloorTiles.get(floorTileKeyForCell(col, row));
  if (!tile) return false;
  return tribeId ? tile.tribeId === tribeId : !tile.tribeId && tile.ownerId === ownerId;
}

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
 * Verifies that every 1x1 grid-edge segment of a Build Wall or Wall Door borders
 * at least one placed floor tile owned by the same Tribe/player.
 */
export function hasFloorFoundationForStructuralWall(
  placedFloorTiles: ReadonlyMap<string, WorldFloorTile>,
  x: number,
  y: number,
  orientation: WallOrientation,
  length: number,
  ownerId: string,
  tribeId: string | null
): boolean {
  const edges = getWallUnitEdges({ x, y, orientation, length });
  if (edges.length === 0) return false;
  for (let i = 0; i < edges.length; i++) {
    const ed = edges[i];
    const supported =
      ed.axis === 'h'
        ? hasOwnedFloorTileAtCell(placedFloorTiles, ed.col, ed.row - 1, ownerId, tribeId) ||
          hasOwnedFloorTileAtCell(placedFloorTiles, ed.col, ed.row, ownerId, tribeId)
        : hasOwnedFloorTileAtCell(placedFloorTiles, ed.col - 1, ed.row, ownerId, tribeId) ||
          hasOwnedFloorTileAtCell(placedFloorTiles, ed.col, ed.row, ownerId, tribeId);
    if (!supported) return false;
  }
  return true;
}

/**
 * Checks whether removing `tile` would leave any adjacent Build Wall or Wall Door
 * edge with zero supporting flooring on either side.
 */
export function findDependentStructuralWallForFloorTile(
  placedWalls: ReadonlyMap<number, WorldPlacedWall>,
  placedFloorTiles: ReadonlyMap<string, WorldFloorTile>,
  tile: Pick<WorldFloorTile, 'gx' | 'gy' | 'ownerId' | 'tribeId'>
): WorldPlacedWall | null {
  const col = Math.floor(tile.gx / TILE);
  const row = Math.floor(tile.gy / TILE);
  const oppositeByEdge = new Map<string, [number, number]>([
    [`H:${col},${row}`, [col, row - 1]],
    [`H:${col},${row + 1}`, [col, row + 1]],
    [`V:${col},${row}`, [col - 1, row]],
    [`V:${col + 1},${row}`, [col + 1, row]]
  ]);

  for (const w of placedWalls.values()) {
    if (!isStructuralWallTier(w.wallTier)) continue;
    const sameOwner = tile.tribeId
      ? w.tribeId === tile.tribeId
      : !w.tribeId && w.ownerId === tile.ownerId;
    if (!sameOwner) continue;
    const edges = getWallUnitEdges(w);
    for (let i = 0; i < edges.length; i++) {
      const opp = oppositeByEdge.get(edges[i].key);
      if (!opp) continue;
      if (!hasOwnedFloorTileAtCell(placedFloorTiles, opp[0], opp[1], w.ownerId, w.tribeId)) {
        return w;
      }
    }
  }
  return null;
}

/**
 * Validates structural placement invariants:
 * - Requires every unit edge of Build Walls & Wall Doors to border placed flooring.
 * - Prevents any perpendicular wall endpoint from teeing into the center of a 2x2 Wall Door.
 * - Requires Wall Doors (1x1 or 2x2) to connect at either outer endpoint to an adjacent Build Wall.
 */
export function validateStructuralWallPlacement(
  placedWalls: ReadonlyMap<number, WorldPlacedWall>,
  placedFloorTiles: ReadonlyMap<string, WorldFloorTile>,
  x: number,
  y: number,
  orientation: WallOrientation,
  length: number,
  wallTier: WallTier | undefined,
  ownerId: string,
  tribeId: string | null,
  ignoreWallId?: number
): string | null {
  if (
    isStructuralWallTier(wallTier) &&
    !hasFloorFoundationForStructuralWall(
      placedFloorTiles,
      x,
      y,
      orientation,
      length,
      ownerId,
      tribeId
    )
  ) {
    return wallTier === 'build_door'
      ? 'Place flooring first before building Wall Doors.'
      : 'Place flooring first before building Build Walls.';
  }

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
