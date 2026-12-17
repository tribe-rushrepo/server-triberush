import {
  ARCHIPELAGO_ISLANDS,
  getNormalizedIslandRadialRatio
} from './islandArchipelago.js';

export const MAINLAND_RIVER_MIN_Y = 241800;
export const MAINLAND_RIVER_MAX_Y = 278200;
export const MAINLAND_RIVER_AABB_MIN_X = 256000;
export const MAINLAND_RIVER_AABB_MAX_X = 271500;

export interface MainlandRiverSample {
  centerX: number;
  halfWidth: number;
  perpDist: number;
  normDist: number;
  dirX: number;
  dirY: number;
  isDeep: boolean;
}

/**
 * Smooth deterministic double-meander river splitting the Center Mainland Island
 * from Northwest coast to South-Southwest coast while curving ~1,890px east of
 * Spawn Center (260000, 260000) so the spawn clearing stays 100% dry.
 * Zero RNG calls — 100% identical between backend and frontend.
 */
export function getMainlandRiverCenterX(y: number): number {
  const u = (y - 260000) / 17500;
  return (
    263600 +
    950 * Math.cos(u * 1.45) -
    2200 * u +
    1250 * Math.sin(u * 3.1 + 0.35) +
    440 * Math.sin(u * 6.4 - 0.5)
  );
}

export function getMainlandRiverHalfWidth(y: number): number {
  const u = (y - 260000) / 17500;
  const estuaryFlare = Math.max(0, Math.abs(u) - 0.74) * 440;
  return 255 + Math.sin(u * 5.2 + 0.9) * 28 + Math.cos(u * 9.1) * 14 + estuaryFlare;
}

export function getMainlandRiverSlope(y: number): number {
  return (getMainlandRiverCenterX(y + 24) - getMainlandRiverCenterX(y - 24)) / 48;
}

export function sampleMainlandRiver(
  x: number,
  y: number,
  worldSize: number,
  extraPad: number = 0
): MainlandRiverSample | null {
  if (worldSize < 50000) return null;
  if (
    y < MAINLAND_RIVER_MIN_Y - extraPad ||
    y > MAINLAND_RIVER_MAX_Y + extraPad ||
    x < MAINLAND_RIVER_AABB_MIN_X - extraPad ||
    x > MAINLAND_RIVER_AABB_MAX_X + extraPad
  ) {
    return null;
  }

  const centerX = getMainlandRiverCenterX(y);
  const halfWidth = getMainlandRiverHalfWidth(y);
  const absDx = Math.abs(x - centerX);
  const maxReach = halfWidth + extraPad;
  if (absDx > maxReach * 1.38) return null;

  const slope = getMainlandRiverSlope(y);
  const invLen = 1 / Math.hypot(1, slope);
  const perpDist = absDx * invLen;
  if (perpDist > maxReach) return null;

  const mainRatio = getNormalizedIslandRadialRatio(ARCHIPELAGO_ISLANDS[0], x, y);
  if (mainRatio > 1.032) return null;

  const normDist = perpDist / Math.max(1, halfWidth);
  return {
    centerX,
    halfWidth,
    perpDist,
    normDist,
    dirX: slope * invLen,
    dirY: invLen,
    isDeep: normDist < 0.56
  };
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
