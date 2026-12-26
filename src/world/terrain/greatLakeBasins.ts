/**
 * Deterministic Colossal Inland Great Lakes Basin Network (Shared Backend <-> Frontend 1:1 Parity).
 * Every Oak continental & large-island river connects Massive Inland Great Lake <-> Massive Inland Great Lake
 * (zero ocean beach cutouts; uninterrupted scenic ocean beaches around every landmass).
 */
import { ARCHIPELAGO_ISLANDS, type IslandSpec } from './islandArchipelago.js';

export interface GreatLakeBasinSpec {
  readonly id: number;
  readonly islandId: number;
  readonly name: string;
  readonly cx: number;
  readonly cy: number;
  readonly rx: number;
  readonly ry: number;
  readonly rotation: number;
  readonly navigable: boolean;
  readonly phase1: number;
  readonly phase2: number;
  readonly phase3: number;
  readonly amp1: number;
  readonly amp2: number;
  readonly amp3: number;
}

export interface BakedGreatLakeBasin {
  readonly spec: GreatLakeBasinSpec;
  readonly island: IslandSpec;
  readonly cosR: number;
  readonly sinR: number;
  readonly maxRadius: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly poly: ReadonlyArray<readonly [number, number]>;
}

export interface GreatLakeSample {
  readonly lakeId: number;
  readonly islandId: number;
  readonly centerX: number;
  readonly centerY: number;
  readonly normDist: number;
  readonly radiusAtAngle: number;
  readonly distFromCenter: number;
  readonly isDeep: boolean;
  readonly navigable: boolean;
  readonly walkSpeedMult: number;
}

/**
 * 17 Colossal Multi-Bay Organic Inland Great Lakes anchoring all 10 Oak rivers:
 * - Hearthland (main): 3 linked colossal Great Lakes (West <-> North <-> South)
 * - Grand Eurasia: 4 linked colossal Great Lakes (Danube West <-> Imperial Central <-> Dragon East + Monsoon South)
 * - Verdant West, Emerald Cone, Sunridge: 2 linked colossal Great Lakes each
 * - Crimson Palm & Jade Canopy: 2 scenic linked island lakes each
 */
export const GREAT_LAKE_BASINS: readonly GreatLakeBasinSpec[] = [
  // Mainland (id 0) — 3 colossal Great Lakes chained by Rivers 0 & 1 (Spawn 260k,260k stays 100% dry!)
  {
    id: 0, islandId: 0, name: 'North Hearthland Great Lake',
    cx: 279000, cy: 241000, rx: 7400, ry: 5200, rotation: -0.22, navigable: true,
    phase1: 0.6, phase2: 1.9, phase3: 3.1, amp1: 0.20, amp2: 0.13, amp3: 0.06
  },
  {
    id: 1, islandId: 0, name: 'South Hearthland Great Lake',
    cx: 274000, cy: 336000, rx: 7600, ry: 5800, rotation: 0.28, navigable: true,
    phase1: 1.4, phase2: 0.7, phase3: 2.5, amp1: 0.21, amp2: 0.12, amp3: 0.06
  },
  {
    id: 2, islandId: 0, name: 'West Goldcoast Great Lake',
    cx: 221000, cy: 254000, rx: 6200, ry: 4600, rotation: 0.16, navigable: true,
    phase1: 2.2, phase2: 3.4, phase3: 0.9, amp1: 0.19, amp2: 0.13, amp3: 0.05
  },

  // Verdant West (id 6) — 2 colossal linked lakes (River 2)
  {
    id: 3, islandId: 6, name: 'Verdant West Great Lake',
    cx: 66000, cy: 180000, rx: 6800, ry: 4900, rotation: -0.18, navigable: true,
    phase1: 0.9, phase2: 2.6, phase3: 4.1, amp1: 0.20, amp2: 0.12, amp3: 0.06
  },
  {
    id: 4, islandId: 6, name: 'Sierra Highland Great Lake',
    cx: 120000, cy: 188000, rx: 5800, ry: 4400, rotation: 0.34, navigable: true,
    phase1: 2.8, phase2: 1.1, phase3: 0.4, amp1: 0.19, amp2: 0.12, amp3: 0.05
  },

  // Emerald Cone (id 7) — 2 colossal linked lakes (River 3)
  {
    id: 5, islandId: 7, name: 'North Emerald Great Lake',
    cx: 132000, cy: 312000, rx: 6800, ry: 4800, rotation: -0.26, navigable: true,
    phase1: 1.7, phase2: 0.5, phase3: 3.8, amp1: 0.20, amp2: 0.12, amp3: 0.06
  },
  {
    id: 6, islandId: 7, name: 'South Amazonian Great Lake',
    cx: 141000, cy: 359000, rx: 5600, ry: 4400, rotation: 0.24, navigable: true,
    phase1: 3.1, phase2: 2.2, phase3: 1.3, amp1: 0.19, amp2: 0.12, amp3: 0.05
  },

  // Grand Eurasia (id 8) — 4 colossal chained Great Lakes (Rivers 4, 5, 6)
  {
    id: 7, islandId: 8, name: 'Danube West Great Lake',
    cx: 262000, cy: 174000, rx: 6200, ry: 4400, rotation: -0.14, navigable: true,
    phase1: 0.4, phase2: 2.9, phase3: 1.7, amp1: 0.20, amp2: 0.12, amp3: 0.05
  },
  {
    id: 8, islandId: 8, name: 'Imperial Central Great Sea',
    cx: 360000, cy: 174000, rx: 8600, ry: 5800, rotation: 0.11, navigable: true,
    phase1: 2.1, phase2: 0.8, phase3: 4.5, amp1: 0.21, amp2: 0.13, amp3: 0.06
  },
  {
    id: 9, islandId: 8, name: 'Dragon East Great Lake',
    cx: 438000, cy: 184000, rx: 7200, ry: 5200, rotation: -0.28, navigable: true,
    phase1: 1.2, phase2: 3.7, phase3: 2.1, amp1: 0.20, amp2: 0.12, amp3: 0.06
  },
  {
    id: 10, islandId: 8, name: 'Monsoon South Great Lake',
    cx: 376000, cy: 226000, rx: 5000, ry: 3800, rotation: 0.22, navigable: true,
    phase1: 3.5, phase2: 1.4, phase3: 0.8, amp1: 0.18, amp2: 0.11, amp3: 0.05
  },

  // Sunridge (id 9) — 2 colossal linked lakes (River 7)
  {
    id: 11, islandId: 9, name: 'Sunridge West Great Lake',
    cx: 405000, cy: 344000, rx: 6200, ry: 4600, rotation: -0.20, navigable: true,
    phase1: 0.8, phase2: 2.1, phase3: 3.6, amp1: 0.20, amp2: 0.12, amp3: 0.05
  },
  {
    id: 12, islandId: 9, name: 'Sunridge East Great Lake',
    cx: 454000, cy: 348000, rx: 5800, ry: 4400, rotation: 0.30, navigable: true,
    phase1: 2.5, phase2: 0.9, phase3: 1.9, amp1: 0.19, amp2: 0.12, amp3: 0.05
  },

  // Crimson Palm Isle (id 13) — 2 scenic island lakes linked by River 8 (non-navigable stream)
  {
    id: 13, islandId: 13, name: 'Crimson North Lake',
    cx: 330500, cy: 317500, rx: 2800, ry: 2200, rotation: 0.15, navigable: false,
    phase1: 1.1, phase2: 2.8, phase3: 0.5, amp1: 0.18, amp2: 0.11, amp3: 0.05
  },
  {
    id: 14, islandId: 13, name: 'Crimson South Lake',
    cx: 329000, cy: 340500, rx: 2800, ry: 2200, rotation: -0.25, navigable: false,
    phase1: 2.9, phase2: 0.6, phase3: 3.2, amp1: 0.18, amp2: 0.11, amp3: 0.05
  },

  // Jade Canopy Isle (id 17) — 2 scenic island lakes linked by River 9 (non-navigable stream)
  {
    id: 15, islandId: 17, name: 'Jade West Lake',
    cx: 438500, cy: 277500, rx: 2500, ry: 1950, rotation: -0.18, navigable: false,
    phase1: 0.5, phase2: 1.8, phase3: 4.0, amp1: 0.18, amp2: 0.11, amp3: 0.05
  },
  {
    id: 16, islandId: 17, name: 'Jade East Lake',
    cx: 454500, cy: 279500, rx: 2500, ry: 1950, rotation: 0.22, navigable: false,
    phase1: 2.0, phase2: 3.3, phase3: 1.1, amp1: 0.18, amp2: 0.11, amp3: 0.05
  }
];

/**
 * Computes the exact organic multi-bay shoreline radius modulation at local angle `theta`
 * (shared 1:1 between physics containment and canvas rendering so zero visual/physics drift occurs).
 */
export function getGreatLakeAngleScale(spec: GreatLakeBasinSpec, theta: number): number {
  return (
    1 +
    Math.sin(theta * 2 + spec.phase1) * spec.amp1 +
    Math.cos(theta * 3 - spec.phase2) * spec.amp2 +
    Math.sin(theta * 5 + spec.phase3) * spec.amp3
  );
}

function bakeGreatLakeBasin(spec: GreatLakeBasinSpec): BakedGreatLakeBasin {
  const island = ARCHIPELAGO_ISLANDS[spec.islandId];
  const cosR = Math.cos(spec.rotation);
  const sinR = Math.sin(spec.rotation);
  const poly: Array<readonly [number, number]> = [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let maxRadius = 0;

  const segs = 40;
  for (let i = 0; i < segs; i++) {
    const theta = (i / segs) * Math.PI * 2;
    const mod = getGreatLakeAngleScale(spec, theta);
    const lx = Math.cos(theta) * spec.rx * mod;
    const ly = Math.sin(theta) * spec.ry * mod;
    const wx = Math.round(spec.cx + lx * cosR - ly * sinR);
    const wy = Math.round(spec.cy + lx * sinR + ly * cosR);
    poly.push([wx, wy]);
    const r = Math.hypot(lx, ly);
    if (r > maxRadius) maxRadius = r;
    if (wx < minX) minX = wx;
    if (wx > maxX) maxX = wx;
    if (wy < minY) minY = wy;
    if (wy > maxY) maxY = wy;
  }

  return { spec, island, cosR, sinR, maxRadius, minX, maxX, minY, maxY, poly };
}

let cachedGreatLakes: readonly BakedGreatLakeBasin[] | null = null;

export function getBakedGreatLakeBasins(): readonly BakedGreatLakeBasin[] {
  if (!cachedGreatLakes) {
    cachedGreatLakes = GREAT_LAKE_BASINS.map(bakeGreatLakeBasin);
  }
  return cachedGreatLakes;
}

/**
 * Exact O(1) containment & depth-ratio query against all 17 Massive Inland Great Lakes.
 */
export function sampleGreatLakeBasin(
  x: number,
  y: number,
  worldSize: number,
  extraPad: number = 0
): GreatLakeSample | null {
  if (worldSize < 50000) return null;
  const basins = getBakedGreatLakeBasins();
  for (let i = 0; i < basins.length; i++) {
    const b = basins[i];
    if (
      x < b.minX - extraPad ||
      x > b.maxX + extraPad ||
      y < b.minY - extraPad ||
      y > b.maxY + extraPad
    ) {
      continue;
    }
    const dx = x - b.spec.cx;
    const dy = y - b.spec.cy;
    const lx = dx * b.cosR + dy * b.sinR;
    const ly = -dx * b.sinR + dy * b.cosR;
    const dist = Math.hypot(lx, ly);
    const theta = Math.atan2(ly / b.spec.ry, lx / b.spec.rx);
    const mod = getGreatLakeAngleScale(b.spec, theta);
    const bx = Math.cos(theta) * b.spec.rx * mod;
    const by = Math.sin(theta) * b.spec.ry * mod;
    const boundR = Math.hypot(bx, by);
    if (dist > boundR + extraPad) continue;

    const normDist = dist / Math.max(1, boundR);
    const isDeep = normDist < 0.62;
    const walkSpeedMult = isDeep ? 0.54 : normDist < 0.86 ? 0.68 : normDist <= 1.0 ? 0.82 : 1.0;
    return {
      lakeId: b.spec.id,
      islandId: b.spec.islandId,
      centerX: b.spec.cx,
      centerY: b.spec.cy,
      normDist,
      radiusAtAngle: boundR,
      distFromCenter: dist,
      isDeep,
      navigable: b.spec.navigable,
      walkSpeedMult
    };
  }
  return null;
}
