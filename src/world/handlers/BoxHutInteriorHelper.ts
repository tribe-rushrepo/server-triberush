import type { RotationQuarter, StructureKind, WorldPlacedStructure } from '../../models/types.js';
import type { BoxCollider } from '../terrain/terrainContours.js';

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
  'bench_chair'
]);

export function isIndoorAllowedInBoxHut(kind: StructureKind): boolean {
  return HUT_BOX_INDOOR_STRUCTURE_KINDS.has(kind);
}

/**
 * Checks whether a small item/furniture box fits cleanly inside the playable square room of a
 * 3x3 Timber Box Hut (`hut_box`) OR 6x6 Grand Townhall (`townhall`).
 */
export function isRectInsideBoxHutInterior(
  hut: Pick<WorldPlacedStructure, 'kind' | 'x' | 'y'>,
  px: number,
  py: number,
  halfW: number,
  halfH: number
): boolean {
  if (hut.kind !== 'hut_box' && hut.kind !== 'townhall') return false;
  const innerLimit = hut.kind === 'townhall' ? 182 : 96;
  return (
    Math.abs(px - hut.x) + halfW <= innerLimit &&
    Math.abs(py - hut.y) + halfH <= innerLimit
  );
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
 * Builds crisp 6x6 hollow perimeter wall BoxColliders for the Grand Townhall (384x384 outer,
 * open 352x352 grand hall interior with a wide 96px arched entrance on the rotated front side).
 */
export function buildTownhallWallColliders(
  structureId: number,
  x: number,
  y: number,
  rotationQuarter: RotationQuarter = 0
): BoxCollider[] {
  const wallCenter = 186;
  const thickHalf = 6;
  const fullHalf = 190;
  // Local entrance side is +Y (South) at rotation 0, leaving 96px doorway (-48..+48)
  const localBoxes: Array<{ lx: number; ly: number; hw: number; hh: number }> = [
    { lx: 0, ly: -wallCenter, hw: fullHalf, hh: thickHalf },
    { lx: -wallCenter, ly: 0, hw: thickHalf, hh: fullHalf },
    { lx: wallCenter, ly: 0, hw: thickHalf, hh: fullHalf },
    { lx: -119, ly: wallCenter, hw: 71, hh: thickHalf },
    { lx: 119, ly: wallCenter, hw: 71, hh: thickHalf }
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
