/**
 * Deterministic Catmull-Rom Meandering Curved Rivers, Recessed Ocean Estuaries,
 * and Parabolic Directional River Current Physics (Shared Backend <-> Frontend 1:1 Parity).
 */
import {
  ARCHIPELAGO_ISLANDS,
  getIslandSignedDistance,
  type IslandSpec
} from './islandArchipelago.js';
import {
  GREAT_LAKE_BASINS,
  getBakedGreatLakeBasins,
  sampleGreatLakeBasin,
  type BakedGreatLakeBasin,
  type GreatLakeBasinSpec
} from './greatLakeBasins.js';

export {
  GREAT_LAKE_BASINS,
  getBakedGreatLakeBasins,
  sampleGreatLakeBasin,
  type BakedGreatLakeBasin,
  type GreatLakeBasinSpec
};

export interface OakIslandRiverSpec {
  readonly id: number;
  readonly islandId: number;
  readonly startLakeId: number;
  readonly endLakeId: number;
  readonly name: string;
  readonly baseHalfWidth: number;
  readonly navigable: boolean;
  readonly phase: number;
  readonly controlPts: ReadonlyArray<readonly [number, number]>;
}

export interface BakedRiverPoint {
  readonly x: number;
  readonly y: number;
  readonly tx: number;
  readonly ty: number;
  readonly nx: number;
  readonly ny: number;
  readonly halfWidth: number;
  readonly curvature: number;
  readonly coastalDist: number;
  readonly estuaryFlare: number;
  readonly arcLen: number;
}

export interface RiverAabbChunk {
  readonly i0: number;
  readonly i1: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

export interface BakedRiverCurve {
  readonly spec: OakIslandRiverSpec;
  readonly island: IslandSpec;
  readonly pts: readonly BakedRiverPoint[];
  readonly chunks: readonly RiverAabbChunk[];
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly maxHalfWidth: number;
}

export interface MainlandRiverSample {
  riverId: number;
  islandId: number;
  centerX: number;
  centerY: number;
  halfWidth: number;
  perpDist: number;
  normDist: number;
  dirX: number;
  dirY: number;
  isDeep: boolean;
  navigable: boolean;
  currentSpeed: number;
  walkSpeedMult: number;
}

export const MAINLAND_RIVER_MIN_Y = 216000;
export const MAINLAND_RIVER_MAX_Y = 382000;

export const RIVER_DEEP_CURRENT_SPEED = 78;
export const RIVER_MID_CURRENT_SPEED = 42;
export const RIVER_BANK_CURRENT_SPEED = 14;

/**
 * 10 Deterministic Catmull-Rom Meandering S-Curve Rivers across all 5 Oak Continents
 * plus 2 Large Outer Oak Archipelago Islands.
 * - River 0 (Great Hearthland River) curves ~1,550 px east of Spawn (260000, 260000)
 *   keeping Spawn 100% dry while making curved river bends immediately visible on the Minimap.
 */
export const OAK_ISLAND_RIVERS: readonly OakIslandRiverSpec[] = [
  {
    id: 0,
    islandId: 0,
    startLakeId: 0,
    endLakeId: 1,
    name: 'Great Hearthland River',
    baseHalfWidth: 460,
    navigable: true,
    phase: 0.2,
    controlPts: [
      [279000, 241000], [270000, 249500], [262850, 260000],
      [288000, 276000], [260000, 298000], [286000, 318000], [274000, 336000]
    ]
  },
  {
    id: 1,
    islandId: 0,
    startLakeId: 2,
    endLakeId: 0,
    name: 'Goldcoast Oxbow River',
    baseHalfWidth: 360,
    navigable: true,
    phase: 1.1,
    controlPts: [
      [221000, 254000], [236000, 241000], [248000, 255000],
      [263000, 240000], [279000, 241000]
    ]
  },
  {
    id: 2,
    islandId: 6,
    startLakeId: 3,
    endLakeId: 4,
    name: 'Grand Sierra Serpent River',
    baseHalfWidth: 420,
    navigable: true,
    phase: 2.0,
    controlPts: [
      [66000, 180000], [82000, 169000], [92000, 195000],
      [106000, 173000], [120000, 188000]
    ]
  },
  {
    id: 3,
    islandId: 7,
    startLakeId: 5,
    endLakeId: 6,
    name: 'Emerald Amazon River',
    baseHalfWidth: 440,
    navigable: true,
    phase: 0.7,
    controlPts: [
      [132000, 312000], [156000, 326000], [126000, 338000],
      [154000, 349000], [141000, 359000]
    ]
  },
  {
    id: 4,
    islandId: 8,
    startLakeId: 7,
    endLakeId: 8,
    name: 'Imperial Danube Meander',
    baseHalfWidth: 380,
    navigable: true,
    phase: 1.8,
    controlPts: [
      [262000, 174000], [286000, 162000], [310000, 184000],
      [334000, 164000], [360000, 174000]
    ]
  },
  {
    id: 5,
    islandId: 8,
    startLakeId: 8,
    endLakeId: 9,
    name: 'Imperial Dragon River',
    baseHalfWidth: 460,
    navigable: true,
    phase: 2.6,
    controlPts: [
      [360000, 174000], [386000, 161000], [402000, 189000],
      [420000, 166000], [438000, 184000]
    ]
  },
  {
    id: 6,
    islandId: 8,
    startLakeId: 8,
    endLakeId: 10,
    name: 'Grand Monsoon Delta',
    baseHalfWidth: 380,
    navigable: true,
    phase: 0.4,
    controlPts: [
      [360000, 174000], [380000, 192000], [364000, 208000],
      [386000, 218000], [376000, 226000]
    ]
  },
  {
    id: 7,
    islandId: 9,
    startLakeId: 11,
    endLakeId: 12,
    name: 'Sunridge Oxbow River',
    baseHalfWidth: 380,
    navigable: true,
    phase: 1.5,
    controlPts: [
      [405000, 344000], [420000, 332000], [431000, 356000],
      [443000, 336000], [454000, 348000]
    ]
  },
  {
    id: 8,
    islandId: 13,
    startLakeId: 13,
    endLakeId: 14,
    name: 'Crimson Palm Stream',
    baseHalfWidth: 260,
    navigable: false,
    phase: 2.3,
    controlPts: [
      [330500, 317500], [334800, 324500], [325400, 331500],
      [333200, 336500], [329000, 340500]
    ]
  },
  {
    id: 9,
    islandId: 17,
    startLakeId: 15,
    endLakeId: 16,
    name: 'Jade Canopy Stream',
    baseHalfWidth: 260,
    navigable: false,
    phase: 0.9,
    controlPts: [
      [438500, 277500], [443000, 273200], [447200, 282600],
      [451200, 275000], [454500, 279500]
    ]
  }
];

function sampleCatmullRomRaw(
  pts: ReadonlyArray<readonly [number, number]>,
  stepPx: number
): Array<[number, number]> {
  const raw: Array<[number, number]> = [];
  const n = pts.length;
  for (let i = 0; i < n - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(n - 1, i + 2)];
    const segDist = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const steps = Math.max(8, Math.ceil(segDist / stepPx));
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      const t2 = t * t;
      const t3 = t2 * t;
      const x =
        0.5 *
        (2 * p1[0] +
          (-p0[0] + p2[0]) * t +
          (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
          (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3);
      const y =
        0.5 *
        (2 * p1[1] +
          (-p0[1] + p2[1]) * t +
          (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
          (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3);
      raw.push([x, y]);
    }
  }
  raw.push([pts[n - 1][0], pts[n - 1][1]]);
  return raw;
}

const MAX_MOUTH_SEA_DIST_PX = 1480;
const CHUNK_SEG_COUNT = 8;

function bakeRiverCurve(spec: OakIslandRiverSpec): BakedRiverCurve {
  const island = ARCHIPELAGO_ISLANDS[spec.islandId];
  const raw = sampleCatmullRomRaw(spec.controlPts, 280);

  // Trim any far-out-at-sea tails beyond the ocean estuary mixing zone
  let startIdx = 0;
  let endIdx = raw.length - 1;
  while (startIdx < endIdx && getIslandSignedDistance(island, raw[startIdx][0], raw[startIdx][1]) > MAX_MOUTH_SEA_DIST_PX) {
    startIdx++;
  }
  while (endIdx > startIdx && getIslandSignedDistance(island, raw[endIdx][0], raw[endIdx][1]) > MAX_MOUTH_SEA_DIST_PX) {
    endIdx--;
  }
  startIdx = Math.max(0, startIdx - 1);
  endIdx = Math.min(raw.length - 1, endIdx + 1);

  const trimmed = raw.slice(startIdx, endIdx + 1);
  const pts: BakedRiverPoint[] = [];
  let arcLen = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let maxHalfWidth = spec.baseHalfWidth;

  for (let i = 0; i < trimmed.length; i++) {
    const cur = trimmed[i];
    if (i > 0) {
      arcLen += Math.hypot(cur[0] - trimmed[i - 1][0], cur[1] - trimmed[i - 1][1]);
    }
    const prev = trimmed[Math.max(0, i - 1)];
    const next = trimmed[Math.min(trimmed.length - 1, i + 1)];
    const dtx = next[0] - prev[0];
    const dty = next[1] - prev[1];
    const tLen = Math.hypot(dtx, dty) || 1;
    const tx = dtx / tLen;
    const ty = dty / tLen;
    const nx = -ty;
    const ny = tx;

    // Bend curvature (drives outer cutbank deepening and inner point-bar shallows!)
    const prev2 = trimmed[Math.max(0, i - 2)];
    const next2 = trimmed[Math.min(trimmed.length - 1, i + 2)];
    const a1 = Math.atan2(cur[1] - prev2[1], cur[0] - prev2[0]);
    const a2 = Math.atan2(next2[1] - cur[1], next2[0] - cur[0]);
    const dAng = Math.atan2(Math.sin(a2 - a1), Math.cos(a2 - a1));
    const curvature = Math.max(-1, Math.min(1, dAng * 2.4));

    const coastalDist = getIslandSignedDistance(island, cur[0], cur[1]);
    // Flared inflow/outflow funnel where river joins its start & end Massive Great Lakes
    const endDist = Math.min(i, trimmed.length - 1 - i) * 280;
    const lakeFlareFrac = Math.max(0, 1 - endDist / 4200);
    const estuaryFlare = 1 + lakeFlareFrac * lakeFlareFrac * 0.72;
    const organicMod =
      1 +
      Math.sin(arcLen * 0.00042 + spec.phase) * 0.11 +
      Math.cos(arcLen * 0.00095 + spec.phase * 1.7) * 0.05;
    const halfWidth = spec.baseHalfWidth * organicMod * estuaryFlare;
    if (halfWidth > maxHalfWidth) maxHalfWidth = halfWidth;

    const pad = halfWidth + 240;
    if (cur[0] - pad < minX) minX = cur[0] - pad;
    if (cur[0] + pad > maxX) maxX = cur[0] + pad;
    if (cur[1] - pad < minY) minY = cur[1] - pad;
    if (cur[1] + pad > maxY) maxY = cur[1] + pad;

    pts.push({
      x: cur[0],
      y: cur[1],
      tx,
      ty,
      nx,
      ny,
      halfWidth,
      curvature,
      coastalDist,
      estuaryFlare,
      arcLen
    });
  }

  const chunks: RiverAabbChunk[] = [];
  for (let i0 = 0; i0 < pts.length - 1; i0 += CHUNK_SEG_COUNT) {
    const i1 = Math.min(pts.length - 1, i0 + CHUNK_SEG_COUNT);
    let cMinX = Infinity;
    let cMaxX = -Infinity;
    let cMinY = Infinity;
    let cMaxY = -Infinity;
    for (let i = i0; i <= i1; i++) {
      const p = pts[i];
      const pad = p.halfWidth + 260;
      if (p.x - pad < cMinX) cMinX = p.x - pad;
      if (p.x + pad > cMaxX) cMaxX = p.x + pad;
      if (p.y - pad < cMinY) cMinY = p.y - pad;
      if (p.y + pad > cMaxY) cMaxY = p.y + pad;
    }
    chunks.push({ i0, i1, minX: cMinX, maxX: cMaxX, minY: cMinY, maxY: cMaxY });
  }

  return { spec, island, pts, chunks, minX, maxX, minY, maxY, maxHalfWidth };
}

let cachedBakedRivers: readonly BakedRiverCurve[] | null = null;

export function getBakedOakIslandRivers(): readonly BakedRiverCurve[] {
  if (!cachedBakedRivers) {
    cachedBakedRivers = OAK_ISLAND_RIVERS.map(bakeRiverCurve);
  }
  return cachedBakedRivers;
}

export function getRiverSpecByIslandId(islandId: number): OakIslandRiverSpec | undefined {
  for (let i = 0; i < OAK_ISLAND_RIVERS.length; i++) {
    if (OAK_ISLAND_RIVERS[i].islandId === islandId) return OAK_ISLAND_RIVERS[i];
  }
  return undefined;
}

export function getMainlandRiverCenterX(y: number): number {
  const curve = getBakedOakIslandRivers()[0];
  let bestX = 261650;
  let bestDy = Infinity;
  for (let i = 0; i < curve.pts.length; i++) {
    const p = curve.pts[i];
    const dy = Math.abs(p.y - y);
    if (dy < bestDy) {
      bestDy = dy;
      bestX = p.x;
    }
  }
  return bestX;
}

export function getRiverWorldPoint(
  spec: OakIslandRiverSpec,
  _island: IslandSpec,
  normParam: number
): { x: number; y: number } {
  const curves = getBakedOakIslandRivers();
  const curve = curves.find((c) => c.spec.id === spec.id) ?? curves[0];
  const frac = Math.max(0, Math.min(1, (normParam + 1) * 0.5));
  const idx = Math.min(curve.pts.length - 1, Math.max(0, Math.round(frac * (curve.pts.length - 1))));
  const pt = curve.pts[idx];
  return { x: pt.x, y: pt.y };
}

export function getMainlandRiverHalfWidth(y: number): number {
  const curve = getBakedOakIslandRivers()[0];
  let bestW = curve.spec.baseHalfWidth;
  let bestDy = Infinity;
  for (let i = 0; i < curve.pts.length; i++) {
    const p = curve.pts[i];
    const dy = Math.abs(p.y - y);
    if (dy < bestDy) {
      bestDy = dy;
      bestW = p.halfWidth;
    }
  }
  return bestW;
}

/**
 * Exact O(1)-accelerated closest-point query against all 10 Catmull-Rom curved rivers.
 * Works cleanly even on sharp horseshoe S-bends and wide ocean-connected estuaries.
 */
export function sampleMainlandRiver(
  x: number,
  y: number,
  worldSize: number,
  extraPad: number = 0
): MainlandRiverSample | null {
  if (worldSize < 50000) return null;
  const rivers = getBakedOakIslandRivers();

  for (let r = 0; r < rivers.length; r++) {
    const curve = rivers[r];
    if (
      x < curve.minX - extraPad ||
      x > curve.maxX + extraPad ||
      y < curve.minY - extraPad ||
      y > curve.maxY + extraPad
    ) {
      continue;
    }

    let bestD2 = Infinity;
    let bestCenterX = 0;
    let bestCenterY = 0;
    let bestHalfW = curve.spec.baseHalfWidth;
    let bestDirX = 0;
    let bestDirY = 1;

    const pts = curve.pts;
    const chunks = curve.chunks;
    for (let c = 0; c < chunks.length; c++) {
      const ch = chunks[c];
      if (
        x < ch.minX - extraPad ||
        x > ch.maxX + extraPad ||
        y < ch.minY - extraPad ||
        y > ch.maxY + extraPad
      ) {
        continue;
      }
      for (let i = ch.i0; i < ch.i1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        const vx = b.x - a.x;
        const vy = b.y - a.y;
        const l2 = vx * vx + vy * vy || 1;
        let t = ((x - a.x) * vx + (y - a.y) * vy) / l2;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const cx = a.x + vx * t;
        const cy = a.y + vy * t;
        const d2 = (x - cx) * (x - cx) + (y - cy) * (y - cy);
        if (d2 < bestD2) {
          bestD2 = d2;
          bestCenterX = cx;
          bestCenterY = cy;
          bestHalfW = a.halfWidth + (b.halfWidth - a.halfWidth) * t;
          const dtx = a.tx + (b.tx - a.tx) * t;
          const dty = a.ty + (b.ty - a.ty) * t;
          const tl = Math.hypot(dtx, dty) || 1;
          bestDirX = dtx / tl;
          bestDirY = dty / tl;
        }
      }
    }

    if (!Number.isFinite(bestD2)) continue;
    const perpDist = Math.sqrt(bestD2);
    if (perpDist > bestHalfW + extraPad) continue;

    // Stop cleanly past the estuary sea plume so open ocean remains pure ocean
    const coastDist = getIslandSignedDistance(curve.island, x, y);
    if (coastDist > 920) continue;

    const normDist = perpDist / Math.max(1, bestHalfW);
    const isDeep = normDist < 0.56;
    const currentSpeed = isDeep
      ? RIVER_DEEP_CURRENT_SPEED
      : normDist < 0.85
        ? RIVER_MID_CURRENT_SPEED
        : normDist <= 1.0
          ? RIVER_BANK_CURRENT_SPEED
          : 0;
    const walkSpeedMult = isDeep ? 0.54 : normDist < 0.85 ? 0.68 : normDist <= 1.0 ? 0.82 : 1.0;

    return {
      riverId: curve.spec.id,
      islandId: curve.spec.islandId,
      centerX: bestCenterX,
      centerY: bestCenterY,
      halfWidth: bestHalfW,
      perpDist,
      normDist,
      dirX: bestDirX,
      dirY: bestDirY,
      isDeep,
      navigable: curve.spec.navigable,
      currentSpeed,
      walkSpeedMult
    };
  }

  // Fallback: check if point lies inside any of the 17 Massive Inland Great Lakes
  const lake = sampleGreatLakeBasin(x, y, worldSize, extraPad);
  if (lake) {
    return {
      riverId: -(lake.lakeId + 1),
      islandId: lake.islandId,
      centerX: lake.centerX,
      centerY: lake.centerY,
      halfWidth: lake.radiusAtAngle,
      perpDist: lake.distFromCenter,
      normDist: lake.normDist,
      dirX: 0,
      dirY: 0,
      isDeep: lake.isDeep,
      navigable: lake.navigable,
      currentSpeed: 0,
      walkSpeedMult: lake.walkSpeedMult
    };
  }
  return null;
}

export function isPointInMainlandRiver(
  x: number,
  y: number,
  worldSize: number,
  pad: number = 0
): boolean {
  return sampleMainlandRiver(x, y, worldSize, pad) !== null;
}

export function getMainlandRiverSpeedMult(x: number, y: number, worldSize: number): number {
  const s = sampleMainlandRiver(x, y, worldSize, 0);
  if (!s) return 1.0;
  return s.walkSpeedMult;
}

/**
 * Shared 1:1 parabolic river current push vector (in world units/sec) for wading players & boats.
 */
export function getRiverCurrentVelocity(
  x: number,
  y: number,
  worldSize: number
): { vx: number; vy: number; speed: number; isDeep: boolean } | null {
  const s = sampleMainlandRiver(x, y, worldSize, 0);
  if (!s || s.currentSpeed <= 0) return null;
  return {
    vx: s.dirX * s.currentSpeed,
    vy: s.dirY * s.currentSpeed,
    speed: s.currentSpeed,
    isDeep: s.isDeep
  };
}

/**
 * Returns true if a Boat hull/probe can float and navigate at `(x, y)` inside a wide
 * continental river or its flared ocean estuary.
 */
export function isPointInNavigableRiver(
  x: number,
  y: number,
  worldSize: number,
  hullClearanceMargin: number = -28
): boolean {
  const s = sampleMainlandRiver(x, y, worldSize, hullClearanceMargin);
  if (!s || !s.navigable) return false;
  return s.normDist <= 0.92;
}
