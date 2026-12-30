import { CONFIG } from '../../config/index.js';

export interface SurfaceWeather {
  /** Intensities in [0,1]. Cosmetic only, never used for crops, visibility or movement. */
  rain: number;
  wetness: number;
}

function ramp(t: number): number {
  const v = Math.max(0, Math.min(1, t));
  return v * v * (3 - 2 * v);
}

// Derive showers from the persisted world clock. No timers, per-player state or extra broadcasts.
export function getSurfaceWeather(seed: number, day: number, tick: number): SurfaceWeather {
  const halfDay = CONFIG.DAY_CYCLE_TICKS / 2;
  const slot = Math.floor(tick / halfDay);
  const local = tick % halfDay;
  const variation = Math.imul(seed ^ Math.imul(day * 2 + slot, 2654435761), 1597334677) >>> 0;
  const start = 1200 + variation % 4800;
  const age = local - start;
  const duration = 1350 + (variation >>> 10) % 1360;
  const strength = 0.55 + (variation >>> 24) / 255 * 0.45;
  const rain = strength * ramp(age / 480) * ramp((duration - age) / 520);
  const wetness = strength * ramp(age / 940) * ramp((duration + 1800 - age) / 2200);
  return { rain: Math.round(rain * 1000) / 1000, wetness: Math.round(wetness * 1000) / 1000 };
}
