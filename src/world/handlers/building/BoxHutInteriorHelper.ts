import type { RotationQuarter, StructureKind, WorldPlacedStructure } from '../../../models/types.js';
import type { StructuralRoofEngine } from '../../structuralRoofEngine.js';

const roofEngineByStructuresMap = new WeakMap<
  ReadonlyMap<number, WorldPlacedStructure>,
  StructuralRoofEngine
>();

/**
 * Associates a room's `placedStructures` map with its `StructuralRoofEngine` so
 * wildlife AI, birds, NPC scouts, and shelter queries automatically respect
 * custom enclosed roofed rooms in O(1) time without changing caller signatures.
 */
export function registerStructuralRoofEngineForStructuresMap(
  structures: ReadonlyMap<number, WorldPlacedStructure>,
  roofEngine: StructuralRoofEngine
): void {
  roofEngineByStructuresMap.set(structures, roofEngine);
}

/**
 * Checks whether a world point `(x, y)` lies inside (or within `pad` of) any enclosed
 * roofed structure (`dock_hut` OR any completed custom structural building roof).
 * Used so flying birds can soar over roofs freely but never land inside buildings,
 * and predators/NPCs respect enclosed shelters.
 */
export function isPointInsideEnclosedStructure(
  structures: ReadonlyMap<number, WorldPlacedStructure> | undefined,
  x: number,
  y: number,
  pad = 0
): boolean {
  if (!structures) return false;
  const roofEngine = roofEngineByStructuresMap.get(structures);
  if (roofEngine && roofEngine.isPointRoofed(x, y, pad)) {
    return true;
  }
  if (structures.size === 0) return false;
  for (const s of structures.values()) {
    if (s.kind === 'dock_hut') {
      const dx = x - s.x;
      const dy = y - s.y;
      const rot = (s.rotationQuarter ?? 0) & 3;
      const lx = rot === 1 ? dy : rot === 2 ? -dx : rot === 3 ? -dy : dx;
      const ly = rot === 1 ? -dx : rot === 2 ? -dy : rot === 3 ? dx : dy;
      if (lx >= -152 - pad && lx <= 20 + pad && ly >= -146 - pad && ly <= 118 + pad) return true;
    }
  }
  return false;
}

export function getStructureFootprintHalfExtents(
  s: Pick<WorldPlacedStructure, 'kind' | 'tilesW' | 'tilesH'> & { rotationQuarter?: RotationQuarter }
): { halfW: number; halfH: number } {
  if (s.kind === 'wall_gate') {
    const isV = ((s.rotationQuarter ?? 0) & 1) === 1;
    return { halfW: isV ? 4 : 64, halfH: isV ? 64 : 4 };
  }
  return {
    halfW: ((s.tilesW || 2) * 64) / 2,
    halfH: ((s.tilesH || 2) * 64) / 2
  };
}

/**
 * Returns true if a wall segment centered at `(placeX, placeY)` would cross into
 * the interior of any placed structure (`dock_hut`, stations, etc.),
 * while still allowing walls flush along the exterior perimeter grid line.
 */
export function doesWallOverlapAnyStructure(
  structures: ReadonlyMap<
    number,
    Pick<WorldPlacedStructure, 'kind' | 'x' | 'y' | 'tilesW' | 'tilesH'> & {
      rotationQuarter?: RotationQuarter;
    }
  >,
  placeX: number,
  placeY: number,
  wallOri: 'h' | 'v',
  length: number
): boolean {
  const spanX = wallOri === 'h' ? length / 2 - 4 : 2;
  const spanY = wallOri === 'v' ? length / 2 - 4 : 2;
  for (const s of structures.values()) {
    const ext = getStructureFootprintHalfExtents(s);
    const sHalfW = Math.max(2, ext.halfW - 4);
    const sHalfH = Math.max(2, ext.halfH - 4);
    if (Math.abs(placeX - s.x) < spanX + sHalfW && Math.abs(placeY - s.y) < spanY + sHalfH) {
      return true;
    }
  }
  return false;
}

/**
 * Returns true if a structure/chest footprint cuts across an existing wall,
 * while still allowing structures placed flush against an outer perimeter wall.
 */
export function doesStructureOverlapAnyWall(
  walls: ReadonlyMap<number, { x: number; y: number; orientation: 'h' | 'v'; length: number }>,
  placeX: number,
  placeY: number,
  halfW: number,
  halfH: number
): boolean {
  for (const w of walls.values()) {
    const spanX = w.orientation === 'h' ? w.length / 2 - 4 : 2;
    const spanY = w.orientation === 'v' ? w.length / 2 - 4 : 2;
    if (Math.abs(placeX - w.x) < halfW + spanX && Math.abs(placeY - w.y) < halfH + spanY) {
      return true;
    }
  }
  return false;
}

/**
 * Checks whether a 1x1 chest or storage barrel overlaps any placed structure footprint.
 */
export function doesChestOverlapAnyStructure(
  structures: ReadonlyMap<number, WorldPlacedStructure>,
  placeX: number,
  placeY: number
): boolean {
  for (const s of structures.values()) {
    const ext = getStructureFootprintHalfExtents(s);
    if (Math.abs(placeX - s.x) < 28 + ext.halfW && Math.abs(placeY - s.y) < 28 + ext.halfH) {
      return true;
    }
  }
  return false;
}

export function canStructureCoexistInsideBoxHut(
  _sKind: StructureKind,
  _placeX: number,
  _placeY: number,
  _halfW: number,
  _halfH: number,
  _other: WorldPlacedStructure
): boolean {
  return false;
}
