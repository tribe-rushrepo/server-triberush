/**
 * Deterministic Surface Movement Physics:
 * - Slippery Frozen Ice momentum, low-traction drift steering, and coasting slide on key release.
 * - Parabolic Directional River Current push along curved continental & island rivers.
 * Shared 1:1 between server PlayerMovementStepHelper and client prediction.
 */
import { getRiverCurrentVelocity } from './mainlandRiver.js';

export const ICE_SPEED_MULT = 1.22;
export const ICE_ACCEL_RATE = 2.6;
export const ICE_COAST_DRAG = 1.45;
export const ICE_STOP_THRESHOLD = 4.0;

export interface SurfaceStepResult {
  vx: number;
  vy: number;
  iceVx: number;
  iceVy: number;
  onIce: boolean;
  isDrifting: boolean;
  inRiverCurrent: boolean;
}

export function computeSurfaceMovementStep(params: {
  x: number;
  y: number;
  moveX: number;
  moveY: number;
  effectiveBaseSpeed: number;
  terrainMult: number;
  onIce: boolean;
  worldSize: number;
  dt: number;
  prevIceVx: number;
  prevIceVy: number;
  paralyzed?: boolean;
}): SurfaceStepResult {
  const {
    x,
    y,
    moveX,
    moveY,
    effectiveBaseSpeed,
    terrainMult,
    onIce,
    worldSize,
    dt,
    prevIceVx,
    prevIceVy,
    paralyzed = false
  } = params;

  if (paralyzed) {
    return { vx: 0, vy: 0, iceVx: 0, iceVy: 0, onIce, isDrifting: false, inRiverCurrent: false };
  }

  const mag = Math.hypot(moveX, moveY);

  if (onIce) {
    let nextVx = prevIceVx;
    let nextVy = prevIceVy;
    let isDrifting = false;
    if (mag > 0.01) {
      const targetVx = moveX * effectiveBaseSpeed * ICE_SPEED_MULT;
      const targetVy = moveY * effectiveBaseSpeed * ICE_SPEED_MULT;
      const blend = 1 - Math.exp(-ICE_ACCEL_RATE * dt);
      nextVx += (targetVx - nextVx) * blend;
      nextVy += (targetVy - nextVy) * blend;
      const spd = Math.hypot(nextVx, nextVy);
      if (spd > 52) {
        const dot = (nextVx * (moveX / mag) + nextVy * (moveY / mag)) / spd;
        isDrifting = dot < 0.74;
      }
    } else {
      const damp = Math.exp(-ICE_COAST_DRAG * dt);
      nextVx *= damp;
      nextVy *= damp;
      if (Math.hypot(nextVx, nextVy) < ICE_STOP_THRESHOLD) {
        nextVx = 0;
        nextVy = 0;
      }
    }
    return {
      vx: nextVx,
      vy: nextVy,
      iceVx: nextVx,
      iceVy: nextVy,
      onIce: true,
      isDrifting,
      inRiverCurrent: false
    };
  }

  // Non-ice surface: crisp traction (reset slide velocity) + river current drift when wading in a river
  const effectiveSpeed = effectiveBaseSpeed * terrainMult;
  let vx = moveX * effectiveSpeed;
  let vy = moveY * effectiveSpeed;
  let inRiverCurrent = false;

  if (worldSize >= 50000) {
    const current = getRiverCurrentVelocity(x, y, worldSize);
    if (current) {
      vx += current.vx;
      vy += current.vy;
      inRiverCurrent = true;
    }
  }

  return {
    vx,
    vy,
    iceVx: 0,
    iceVy: 0,
    onIce: false,
    isDrifting: false,
    inRiverCurrent
  };
}
