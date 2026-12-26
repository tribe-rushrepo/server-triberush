import type { RockSizeTier, WorldRockNode } from '../../models/types.js';
import {
  ARCHIPELAGO_ISLANDS,
  getIslandSignedDistance,
  type IslandSpec
} from './islandArchipelago.js';
import { isPointInMainlandRiver } from './mainlandRiver.js';
import { createSeededRng, type SolidCollider } from './terrainContours.js';

export const COASTAL_SHOAL_ROCK_ID_BASE = 900000;

export interface CoastalShoalRockTarget {
  readonly seed: number;
  readonly size: number;
  readonly rocks: WorldRockNode[];
  readonly rocksById: Map<number, WorldRockNode>;
  addSolidCollider(col: SolidCollider): void;
  registerRockBucket(node: WorldRockNode): void;
  overlapsAnySolid(x: number, y: number, minGapRadius: number): boolean;
}

const STONE_TIER_SPECS: Readonly<
  Record<'S' | 'M' | 'L', { minR: number; maxR: number; maxHp: number; drops: number }>
> = {
  S: { minR: 22, maxR: 28, maxHp: 52, drops: 3 },
  M: { minR: 33, maxR: 41, maxHp: 145, drops: 6 },
  L: { minR: 45, maxR: 54, maxHp: 340, drops: 11 }
};

function getPolyWindingSign(isl: IslandSpec): 1 | -1 {
  let area2 = 0;
  const poly = isl.poly;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  return area2 >= 0 ? 1 : -1;
}

/**
 * Deterministically populates real, solid, mineable 2x HiDPI coastal sea-rocks
 * along shallow Oak shorelines (70-265px seaward of the waterline, leaving wide
 * open channels clear for Boats). Appended after biome gen so zero existing RNG shifts.
 */
export function populateCoastalShoalRocks(target: CoastalShoalRockTarget): void {
  if (target.size < 50000) return;

  const rng = createSeededRng((target.seed ^ 0x51a7c0de) >>> 0);
  let nextId = COASTAL_SHOAL_ROCK_ID_BASE + 1;
  let kindCursor = 0;

  const trySpawnRock = (
    isl: IslandSpec,
    x: number,
    y: number,
    tier: 'S' | 'M' | 'L'
  ): boolean => {
    const rx = Math.round(x);
    const ry = Math.round(y);
    if (rx < 400 || rx > target.size - 400 || ry < 400 || ry > target.size - 400) return false;
    const spec = STONE_TIER_SPECS[tier];
    const radius = Math.round(spec.minR + rng() * (spec.maxR - spec.minR));
    const seaDist = getIslandSignedDistance(isl, rx, ry);
    if (seaDist < 66 + radius * 0.35 || seaDist > 268) return false;
    if (isPointInMainlandRiver(rx, ry, target.size, 260)) return false;
    if (target.overlapsAnySolid(rx, ry, radius + 24)) return false;

    // Cycle across all 7 real HiDPI rock models (kinds 0..6) with jitter so neighbors never repeat
    const kind = ((kindCursor + Math.floor(rng() * 3)) % 7) as 0 | 1 | 2 | 3 | 4 | 5 | 6;
    kindCursor = (kindCursor + 2) % 7;
    const sizeTier: RockSizeTier = tier;
    const node: WorldRockNode = {
      id: nextId++,
      kind,
      sizeTier,
      x: rx,
      y: ry,
      radius,
      rotation: Number((rng() * Math.PI * 2).toFixed(3)),
      hasCoal: false,
      dropItemId: 'stone',
      dropCount: spec.drops,
      hp: spec.maxHp,
      maxHp: spec.maxHp,
      destroyedAt: null
    };
    target.rocks.push(node);
    target.rocksById.set(node.id, node);
    target.addSolidCollider({ kind: 'rock', id: node.id, x: rx, y: ry, radius });
    target.registerRockBucket(node);
    return true;
  };

  for (let idx = 0; idx < ARCHIPELAGO_ISLANDS.length; idx++) {
    const isl = ARCHIPELAGO_ISLANDS[idx];
    if (isl.biome !== 'oak') continue;

    const poly = isl.poly;
    const orient = getPolyWindingSign(isl);
    let arcAcc = 0;
    let nextSlotArc = 900 + Math.round(rng() * 750);

    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (segLen < 1) continue;
      const nx = ((b[1] - a[1]) / segLen) * orient;
      const ny = (-(b[0] - a[0]) / segLen) * orient;
      const tx = (b[0] - a[0]) / segLen;
      const ty = (b[1] - a[1]) / segLen;

      while (nextSlotArc < arcAcc + segLen) {
        const t = (nextSlotArc - arcAcc) / segLen;
        const sx = a[0] + (b[0] - a[0]) * t;
        const sy = a[1] + (b[1] - a[1]) * t;

        const seaOff = 105 + rng() * 130;
        const px = sx + nx * seaOff;
        const py = sy + ny * seaOff;
        const tierRoll = rng();
        const primaryTier: 'S' | 'M' | 'L' = tierRoll < 0.28 ? 'L' : tierRoll < 0.72 ? 'M' : 'S';

        if (trySpawnRock(isl, px, py, primaryTier)) {
          // 50% of outcrops form natural 2-3 stone coastal clusters (still individually mineable!)
          if (rng() < 0.50) {
            const side = rng() < 0.5 ? -1 : 1;
            const along = (48 + rng() * 44) * side;
            const seaShift = (rng() - 0.5) * 44;
            const satTier: 'S' | 'M' = primaryTier === 'L' && rng() < 0.48 ? 'M' : 'S';
            trySpawnRock(isl, px + tx * along + nx * seaShift, py + ty * along + ny * seaShift, satTier);
            if (primaryTier === 'L' && rng() < 0.38) {
              const along2 = -(44 + rng() * 40) * side;
              const seaShift2 = (rng() - 0.5) * 38;
              trySpawnRock(isl, px + tx * along2 + nx * seaShift2, py + ty * along2 + ny * seaShift2, 'S');
            }
          }
        }

        nextSlotArc += 1450 + Math.round(rng() * 950);
      }
      arcAcc += segLen;
    }
  }
}
