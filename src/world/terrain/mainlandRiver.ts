import {
  ARCHIPELAGO_ISLANDS,
  getNormalizedIslandRadialRatio,
  type IslandSpec
} from './islandArchipelago.js';

export interface OakIslandRiverSpec {
  readonly islandId: number;
  readonly axisAngle: number;
  readonly ux: number;
  readonly uy: number;
  readonly px: number;
  readonly py: number;
  readonly lateralOffset: number;
  readonly driftSlope: number;
  readonly baseHalfWidth: number;
  readonly spanHalfLen: number;
  readonly amp1: number;
  readonly freq1: number;
  readonly phase1: number;
  readonly amp2: number;
  readonly freq2: number;
  readonly phase2: number;
  readonly maxReach: number;
}

export interface MainlandRiverSample {
  islandId: number;
  centerX: number;
  centerY: number;
  halfWidth: number;
  perpDist: number;
  normDist: number;
  dirX: number;
  dirY: number;
  isDeep: boolean;
}

function makeRiverSpec(cfg: {
  islandId: number;
  axisAngle: number;
  lateralOffset: number;
  driftSlope: number;
  baseHalfWidth: number;
  amp1: number;
  freq1: number;
  phase1: number;
  amp2: number;
  freq2: number;
  phase2: number;
}): OakIslandRiverSpec {
  const isl = ARCHIPELAGO_ISLANDS[cfg.islandId];
  const ux = Math.cos(cfg.axisAngle);
  const uy = Math.sin(cfg.axisAngle);
  const spanHalfLen = Math.max(isl.rx, isl.ry) * 1.46;
  return {
    ...cfg,
    ux,
    uy,
    px: -uy,
    py: ux,
    spanHalfLen,
    maxReach: Math.max(isl.rx, isl.ry) * 1.65
  };
}

/**
 * Deterministic coast-to-coast flowing rivers splitting the Center Mainland Island
 * AND all 10 outer Oak Biome Islands (id 8..17). Zero RNG calls — 1:1 frontend mirror.
 *
 * Mainland river sweeps gracefully ~1,150px east of Spawn Center (260000, 260000),
 * keeping the spawn clearing 100% dry while making the river immediately visible on
 * the Minimap upon spawning and dramatic on the World Map.
 */
export const OAK_ISLAND_RIVERS: readonly OakIslandRiverSpec[] = [
  // id 0: Center Mainland Island (flows NNW -> SSE, sweeping ~1,150px east of Spawn Center)
  makeRiverSpec({
    islandId: 0,
    axisAngle: Math.PI * 0.5 - 0.14,
    lateralOffset: -1180,
    driftSlope: -1650,
    baseHalfWidth: 355,
    amp1: 1450,
    freq1: 3.1,
    phase1: 0.0,
    amp2: 460,
    freq2: 6.2,
    phase2: Math.PI * 0.5
  }),
  // id 8: Emerald Fang Archipelago
  makeRiverSpec({
    islandId: 8,
    axisAngle: 0.92,
    lateralOffset: 240,
    driftSlope: -900,
    baseHalfWidth: 295,
    amp1: 1180,
    freq1: 3.3,
    phase1: 0.4,
    amp2: 360,
    freq2: 6.4,
    phase2: 1.1
  }),
  // id 9: Amber Horse Plains
  makeRiverSpec({
    islandId: 9,
    axisAngle: 1.88,
    lateralOffset: -260,
    driftSlope: 820,
    baseHalfWidth: 300,
    amp1: 1220,
    freq1: 2.9,
    phase1: 1.2,
    amp2: 390,
    freq2: 5.9,
    phase2: 0.3
  }),
  // id 10: Serpent Mangrove Reach
  makeRiverSpec({
    islandId: 10,
    axisAngle: 0.22,
    lateralOffset: 180,
    driftSlope: -750,
    baseHalfWidth: 295,
    amp1: 1320,
    freq1: 3.6,
    phase1: 2.1,
    amp2: 420,
    freq2: 6.8,
    phase2: 0.8
  }),
  // id 11: Shadowclaw Jungle Isle
  makeRiverSpec({
    islandId: 11,
    axisAngle: 1.26,
    lateralOffset: -220,
    driftSlope: 940,
    baseHalfWidth: 310,
    amp1: 1260,
    freq1: 3.2,
    phase1: 0.7,
    amp2: 380,
    freq2: 6.1,
    phase2: 2.2
  }),
  // id 12: Peacock Plume Crescent
  makeRiverSpec({
    islandId: 12,
    axisAngle: 2.18,
    lateralOffset: 140,
    driftSlope: -680,
    baseHalfWidth: 275,
    amp1: 1080,
    freq1: 3.4,
    phase1: 1.8,
    amp2: 320,
    freq2: 6.5,
    phase2: 0.6
  }),
  // id 13: Briar Bear Highlands
  makeRiverSpec({
    islandId: 13,
    axisAngle: 0.68,
    lateralOffset: -190,
    driftSlope: 860,
    baseHalfWidth: 305,
    amp1: 1280,
    freq1: 3.0,
    phase1: 2.6,
    amp2: 390,
    freq2: 6.3,
    phase2: 1.4
  }),
  // id 14: Sunken Crown Shoals
  makeRiverSpec({
    islandId: 14,
    axisAngle: 1.66,
    lateralOffset: 210,
    driftSlope: -620,
    baseHalfWidth: 265,
    amp1: 980,
    freq1: 3.5,
    phase1: 0.3,
    amp2: 310,
    freq2: 6.7,
    phase2: 2.0
  }),
  // id 15: Corsair Timber Ridge
  makeRiverSpec({
    islandId: 15,
    axisAngle: 1.18,
    lateralOffset: -180,
    driftSlope: 780,
    baseHalfWidth: 290,
    amp1: 1180,
    freq1: 3.2,
    phase1: 1.5,
    amp2: 350,
    freq2: 6.0,
    phase2: 0.9
  }),
  // id 16: Sunspit Western Cay
  makeRiverSpec({
    islandId: 16,
    axisAngle: 0.38,
    lateralOffset: 120,
    driftSlope: -540,
    baseHalfWidth: 255,
    amp1: 880,
    freq1: 3.3,
    phase1: 2.3,
    amp2: 280,
    freq2: 6.2,
    phase2: 1.7
  }),
  // id 17: Far East Talon Isle
  makeRiverSpec({
    islandId: 17,
    axisAngle: 2.42,
    lateralOffset: -160,
    driftSlope: 660,
    baseHalfWidth: 275,
    amp1: 1020,
    freq1: 3.4,
    phase1: 0.9,
    amp2: 330,
    freq2: 6.6,
    phase2: 2.5
  })
];

export const MAINLAND_RIVER_MIN_Y = 241800;
export const MAINLAND_RIVER_MAX_Y = 278200;

export function getRiverSpecByIslandId(islandId: number): OakIslandRiverSpec | undefined {
  for (let i = 0; i < OAK_ISLAND_RIVERS.length; i++) {
    if (OAK_ISLAND_RIVERS[i].islandId === islandId) return OAK_ISLAND_RIVERS[i];
  }
  return undefined;
}

export function evalRiverLateralOffset(spec: OakIslandRiverSpec, s: number): number {
  const u = s / spec.spanHalfLen;
  return (
    spec.lateralOffset +
    spec.driftSlope * u +
    spec.amp1 * Math.sin(u * spec.freq1 + spec.phase1) +
    spec.amp2 * Math.cos(u * spec.freq2 + spec.phase2)
  );
}

export function evalRiverSlope(spec: OakIslandRiverSpec, s: number): number {
  return (evalRiverLateralOffset(spec, s + 24) - evalRiverLateralOffset(spec, s - 24)) / 48;
}

export function evalRiverHalfWidth(spec: OakIslandRiverSpec, s: number): number {
  const u = s / spec.spanHalfLen;
  const estuaryFlare = Math.max(0, Math.abs(u) - 0.58) * (spec.baseHalfWidth * 1.45);
  return (
    spec.baseHalfWidth +
    Math.sin(u * 5.2 + spec.phase1) * (spec.baseHalfWidth * 0.11) +
    Math.cos(u * 8.9 + spec.phase2) * (spec.baseHalfWidth * 0.05) +
    estuaryFlare
  );
}

export function getRiverWorldPoint(
  spec: OakIslandRiverSpec,
  isl: IslandSpec,
  s: number
): { x: number; y: number } {
  const ct = evalRiverLateralOffset(spec, s);
  return {
    x: isl.cx + s * spec.ux + ct * spec.px,
    y: isl.cy + s * spec.uy + ct * spec.py
  };
}

export function getMainlandRiverCenterX(y: number): number {
  const spec = OAK_ISLAND_RIVERS[0];
  const isl = ARCHIPELAGO_ISLANDS[0];
  let s = (y - isl.cy) / spec.uy;
  for (let i = 0; i < 4; i++) {
    s = (y - isl.cy - evalRiverLateralOffset(spec, s) * spec.py) / spec.uy;
  }
  return getRiverWorldPoint(spec, isl, s).x;
}

export function getMainlandRiverHalfWidth(y: number): number {
  const spec = OAK_ISLAND_RIVERS[0];
  const isl = ARCHIPELAGO_ISLANDS[0];
  const s = (y - isl.cy) / Math.max(0.25, spec.uy);
  return evalRiverHalfWidth(spec, s);
}

export function sampleMainlandRiver(
  x: number,
  y: number,
  worldSize: number,
  extraPad: number = 0
): MainlandRiverSample | null {
  if (worldSize < 50000) return null;

  for (let i = 0; i < OAK_ISLAND_RIVERS.length; i++) {
    const spec = OAK_ISLAND_RIVERS[i];
    const isl = ARCHIPELAGO_ISLANDS[spec.islandId];
    const dx = x - isl.cx;
    const dy = y - isl.cy;
    const reach = spec.maxReach + extraPad;
    if (Math.abs(dx) > reach || Math.abs(dy) > reach) continue;

    const s = dx * spec.ux + dy * spec.uy;
    if (Math.abs(s) > spec.spanHalfLen + extraPad) continue;

    const t = dx * spec.px + dy * spec.py;
    const ct = evalRiverLateralOffset(spec, s);
    const halfWidth = evalRiverHalfWidth(spec, s);
    const maxW = halfWidth + extraPad;
    const absDt = Math.abs(t - ct);
    if (absDt > maxW * 1.48) continue;

    const slope = evalRiverSlope(spec, s);
    const invLen = 1 / Math.hypot(1, slope);
    const perpDist = absDt * invLen;
    if (perpDist > maxW) continue;

    const ratio = getNormalizedIslandRadialRatio(isl, x, y);
    if (ratio > 1.036) continue;

    const normDist = perpDist / Math.max(1, halfWidth);
    return {
      islandId: spec.islandId,
      centerX: isl.cx + s * spec.ux + ct * spec.px,
      centerY: isl.cy + s * spec.uy + ct * spec.py,
      halfWidth,
      perpDist,
      normDist,
      dirX: (spec.ux + slope * spec.px) * invLen,
      dirY: (spec.uy + slope * spec.py) * invLen,
      isDeep: normDist < 0.56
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
  return s.isDeep ? 0.52 : 0.66;
}
