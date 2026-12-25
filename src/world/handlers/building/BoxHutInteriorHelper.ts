import type { RotationQuarter, StructureKind, WorldPlacedStructure } from '../../../models/types.js';
import type { BoxCollider } from '../../terrain/terrainContours.js';

/**
 * Extensible allowlist of indoor furniture/stations permitted inside a 3x3 Timber Box Hut (`hut_box`).
 * Wooden Chests (`wooden_chest`) are also permitted inside `hut_box`.
 * Large outdoor buildings (huts, windmills, watchtowers, water wheels, wells, gates, walls) remain strictly blocked!
 */
export const HUT_BOX_INDOOR_STRUCTURE_KINDS: ReadonlySet<StructureKind> = new Set<StructureKind>([
  'composter',
  'haybale',
  'campfire',
  'cooking_pot',
  'furnace',
  'bench_chair'
]);

export function isIndoorAllowedInBoxHut(kind: StructureKind): boolean {
  return HUT_BOX_INDOOR_STRUCTURE_KINDS.has(kind);
}

/**
 * Checks whether a world point `(x, y)` lies inside (or within `pad` of) any enclosed
 * roofed structure (`townhall`, `hut_box`, `hut`, `dock_hut`). Used to ensure flying
 * birds can soar over roofs freely but NEVER land inside or walk into houses.
 */
export function isPointInsideEnclosedStructure(
  structures: ReadonlyMap<number, WorldPlacedStructure> | undefined,
  x: number,
  y: number,
  pad = 0
): boolean {
  if (!structures || structures.size === 0) return false;
  for (const s of structures.values()) {
    if (s.kind === 'townhall') {
      const dx = x - s.x;
      const dy = y - s.y;
      const rot = (s.rotationQuarter ?? 0) & 3;
      const lx = rot === 1 ? dy : rot === 2 ? -dx : rot === 3 ? -dy : dx;
      const ly = rot === 1 ? -dx : rot === 2 ? -dy : rot === 3 ? dx : dy;
      if (Math.abs(lx) <= 224 + pad && Math.abs(ly) <= 192 + pad) return true;
    } else if (s.kind === 'hut_box') {
      if (Math.abs(x - s.x) <= 96 + pad && Math.abs(y - s.y) <= 96 + pad) return true;
    } else if (s.kind === 'hut') {
      const r = 96 + pad;
      const dx = x - s.x;
      const dy = y - s.y;
      if (dx * dx + dy * dy <= r * r) return true;
    } else if (s.kind === 'dock_hut') {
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

/**
 * Checks whether a small item/furniture box fits cleanly inside the playable room of a
 * 3x3 Timber Box Hut (`hut_box`) OR 7x6 Grand Townhall (`townhall`).
 */
export function isRectInsideBoxHutInterior(
  hut: Pick<WorldPlacedStructure, 'kind' | 'x' | 'y'> & { rotationQuarter?: RotationQuarter },
  px: number,
  py: number,
  halfW: number,
  halfH: number
): boolean {
  if (hut.kind !== 'hut_box' && hut.kind !== 'townhall') return false;
  if (hut.kind === 'townhall') {
    const isV = ((hut.rotationQuarter ?? 0) & 1) === 1;
    const limitX = isV ? 192 : 224;
    const limitY = isV ? 224 : 192;
    return (
      Math.abs(px - hut.x) + halfW <= limitX &&
      Math.abs(py - hut.y) + halfH <= limitY
    );
  }
  return (
    Math.abs(px - hut.x) + halfW <= 96 &&
    Math.abs(py - hut.y) + halfH <= 96
  );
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
 * the interior of any placed structure (`townhall`, `hut_box`, `hut`, `dock_hut`, etc.),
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
 * Checks whether a 1x1 chest or storage barrel overlaps any placed structure footprint
 * (while permitting indoor chests/barrels inside `hut_box` and `townhall`).
 */
export function doesChestOverlapAnyStructure(
  structures: ReadonlyMap<number, WorldPlacedStructure>,
  placeX: number,
  placeY: number
): boolean {
  for (const s of structures.values()) {
    const ext = getStructureFootprintHalfExtents(s);
    if (Math.abs(placeX - s.x) < 28 + ext.halfW && Math.abs(placeY - s.y) < 28 + ext.halfH) {
      if ((s.kind === 'hut_box' || s.kind === 'townhall') && isRectInsideBoxHutInterior(s, placeX, placeY, 28, 28)) {
        continue;
      }
      return true;
    }
  }
  return false;
}

/**
 * Determines whether a candidate structure placement (`sKind` at `placeX, placeY`) may coexist
 * with an already-placed structure `other` (allowing indoor stations/furniture inside `hut_box` or `townhall`).
 */
export function canStructureCoexistInsideBoxHut(
  sKind: StructureKind,
  placeX: number,
  placeY: number,
  halfW: number,
  halfH: number,
  other: WorldPlacedStructure
): boolean {
  if ((other.kind === 'hut_box' || other.kind === 'townhall') && isIndoorAllowedInBoxHut(sKind)) {
    return isRectInsideBoxHutInterior(other, placeX, placeY, halfW, halfH);
  }
  return false;
}

/**
 * Builds crisp square perimeter wall BoxColliders for a 3x3 Timber Box Hut (192x192 outer,
 * hollow 152x152 interior room with an open 56px doorway on the rotated front side).
 * Unlike the circular hut's ring colliders, this leaves the entire square interior unobstructed
 * so players can walk freely inside and place Chests, Composters, Haybales, etc.!
 */
export function buildBoxHutWallColliders(
  structureId: number,
  x: number,
  y: number,
  rotationQuarter: RotationQuarter = 0
): BoxCollider[] {
  const wallCenter = 92;
  const thickHalf = 4;
  const fullHalf = 94;
  // Local door side is +Y (South) at rotation 0, split into left & right jamb segments leaving 60px gap (-30..+30)
  const localBoxes: Array<{ lx: number; ly: number; hw: number; hh: number }> = [
    { lx: 0, ly: -wallCenter, hw: fullHalf, hh: thickHalf },
    { lx: -wallCenter, ly: 0, hw: thickHalf, hh: fullHalf },
    { lx: wallCenter, ly: 0, hw: thickHalf, hh: fullHalf },
    { lx: -62, ly: wallCenter, hw: 32, hh: thickHalf },
    { lx: 62, ly: wallCenter, hw: 32, hh: thickHalf }
  ];

  const rot = (rotationQuarter & 3) as RotationQuarter;
  const out: BoxCollider[] = [];
  for (let i = 0; i < localBoxes.length; i++) {
    const b = localBoxes[i];
    let rx = b.lx;
    let ry = b.ly;
    let rhw = b.hw;
    let rhh = b.hh;
    if (rot === 1) {
      rx = -b.ly;
      ry = b.lx;
      rhw = b.hh;
      rhh = b.hw;
    } else if (rot === 2) {
      rx = -b.lx;
      ry = -b.ly;
    } else if (rot === 3) {
      rx = b.ly;
      ry = -b.lx;
      rhw = b.hh;
      rhh = b.hw;
    }
    out.push({
      kind: 'structure',
      id: structureId,
      x: x + rx,
      y: y + ry,
      halfW: rhw,
      halfH: rhh
    });
  }
  return out;
}

/**
 * Builds crisp 7x6 hollow perimeter wall BoxColliders for the Classic Grand Box Townhall
 * (448x384 outer, open 408x344 grand hall interior with a 2-tile 120px double entrance
 * centered across rows 3 & 4 on the +X gable end at rotation 0, rotating cleanly for 0..3).
 */
export function buildTownhallWallColliders(
  structureId: number,
  x: number,
  y: number,
  rotationQuarter: RotationQuarter = 0
): BoxCollider[] {
  const thickHalf = 8;
  // Local entrance side is +X (East gable) at rotation 0, leaving 120px gap (-60..+60) across tiles 3 & 4
  const localBoxes: Array<{ lx: number; ly: number; hw: number; hh: number }> = [
    { lx: -212, ly: 0, hw: thickHalf, hh: 188 },
    { lx: 0, ly: -180, hw: 220, hh: thickHalf },
    { lx: 0, ly: 180, hw: 220, hh: thickHalf },
    { lx: 212, ly: -124, hw: thickHalf, hh: 64 },
    { lx: 212, ly: 124, hw: thickHalf, hh: 64 }
  ];
  const rot = (rotationQuarter & 3) as RotationQuarter;
  const out: BoxCollider[] = [];
  for (let i = 0; i < localBoxes.length; i++) {
    const b = localBoxes[i];
    let rx = b.lx;
    let ry = b.ly;
    let rhw = b.hw;
    let rhh = b.hh;
    if (rot === 1) {
      rx = -b.ly;
      ry = b.lx;
      rhw = b.hh;
      rhh = b.hw;
    } else if (rot === 2) {
      rx = -b.lx;
      ry = -b.ly;
    } else if (rot === 3) {
      rx = b.ly;
      ry = -b.lx;
      rhw = b.hh;
      rhh = b.hw;
    }
    out.push({
      kind: 'structure',
      id: structureId,
      x: x + rx,
      y: y + ry,
      halfW: rhw,
      halfH: rhh
    });
  }
  return out;
}
