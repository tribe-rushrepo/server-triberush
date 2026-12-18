/**
 * Deterministic 3-Component Gerstner Deep-Ocean Wave Field (Shared Backend <-> Frontend Parity).
 * Drives both realistic 3D-shaded deep-ocean waves and 4-point Boat wave buoyancy
 * (heave, pitch, roll, down-swell surfing surge, head-sea climb, and beam-sea leeway).
 */

export interface OceanWaveSample {
  readonly height: number;
  readonly dhdx: number;
  readonly dhdy: number;
  readonly crestness: number;
  readonly openSeaFactor: number;
}

export interface BoatWaveHydroSample {
  readonly heave: number;
  readonly pitch: number;
  readonly roll: number;
  readonly surgeSpeed: number;
  readonly leewayVx: number;
  readonly leewayVy: number;
  readonly bowCrestness: number;
  readonly openSeaFactor: number;
}

export const OCEAN_SWELL_DIR_X = -0.90;
export const OCEAN_SWELL_DIR_Y = 0.43;

/**
 * Computes coastal shelter attenuation from signed distance to the nearest landmass (in px).
 * - Inside sheltered harbors, rivers, and shallow reefs (dist <= 1600): calm water (0.08..0.14).
 * - Across open deep ocean (dist >= 5200): full rolling swells (1.0), rising to 1.18 in polar latitudes.
 */
export function computeOpenSeaFactor(coastalDistPx: number, worldY: number): number {
  const raw = Math.max(0, Math.min(1, (coastalDistPx - 1400) / 3800));
  const smooth = raw * raw * (3 - 2 * raw);
  const sheltered = 0.08 + smooth * 0.92;
  // Arctic (y < 120k) & Antarctic (y > 410k) polar oceans roll heavier
  const polarBoost = worldY < 120000 || worldY > 410000 ? 1.16 : 1.0;
  return sheltered * polarBoost;
}

/**
 * Evaluates the 3-component Gerstner ocean surface height, gradient, and constructive crestness
 * at world point `(x, y)` and synchronized time `tSec` (zero allocations beyond the returned struct).
 */
export function sampleOceanWaveField(
  x: number,
  y: number,
  tSec: number,
  openSeaFactor: number = 1.0
): OceanWaveSample {
  const amp = Math.max(0.06, Math.min(1.45, openSeaFactor));

  // Wave 1: Primary deep-ocean trade-wind swell (~1,450 px wavelength, trochoidal sharpened crests)
  const k1 = 0.00433;
  const p1 = (x * OCEAN_SWELL_DIR_X + y * OCEAN_SWELL_DIR_Y) * k1 - tSec * 1.18;
  const sin1 = Math.sin(p1);
  const cos1 = Math.cos(p1);
  const h1 = sin1 + 0.18 * Math.sin(p1 * 2.0 - 0.35);
  const d1 = (cos1 + 0.36 * Math.cos(p1 * 2.0 - 0.35)) * k1;

  // Wave 2: Diagonal cross-swell (~880 px wavelength) creating crossing ocean chop & constructive peaks
  const k2 = 0.00714;
  const p2 = (x * -0.34 + y * 0.94) * k2 - tSec * 1.52;
  const h2 = Math.sin(p2) * 0.50;
  const d2 = Math.cos(p2) * k2 * 0.50;

  // Wave 3: Short wind-driven surface ripples (~410 px wavelength)
  const k3 = 0.0153;
  const p3 = (x * -0.97 + y * -0.22) * k3 - tSec * 2.25;
  const h3 = Math.sin(p3) * 0.22;
  const d3 = Math.cos(p3) * k3 * 0.22;

  const height = (h1 + h2 + h3) * amp;
  const dhdx = (d1 * OCEAN_SWELL_DIR_X + d2 * -0.34 + d3 * -0.97) * amp;
  const dhdy = (d1 * OCEAN_SWELL_DIR_Y + d2 * 0.94 + d3 * -0.22) * amp;
  const crestness = (h1 * 0.68 + h2 * 0.54 + h3 * 0.38) * amp;

  return { height, dhdx, dhdy, crestness, openSeaFactor: amp };
}

/**
 * 4-point Boat hull buoyancy sampling (Bow, Stern, Port Beam, Starboard Beam) on the live wave field.
 * Produces deterministic heave, pitch, roll, down-swell surfing surge, and leeward leeway drift.
 */
export function sampleBoatWaveHydrodynamics(
  x: number,
  y: number,
  angle: number,
  tSec: number,
  coastalDistPx: number,
  angularVel: number = 0
): BoatWaveHydroSample {
  const openSeaFactor = computeOpenSeaFactor(coastalDistPx, y);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const rx = -sin;
  const ry = cos;

  const bow = sampleOceanWaveField(x + cos * 240, y + sin * 240, tSec, openSeaFactor);
  const stern = sampleOceanWaveField(x - cos * 220, y - sin * 220, tSec, openSeaFactor);
  const port = sampleOceanWaveField(x - rx * 110, y - ry * 110, tSec, openSeaFactor);
  const star = sampleOceanWaveField(x + rx * 110, y + ry * 110, tSec, openSeaFactor);

  const heave = (bow.height + stern.height + port.height + star.height) * 0.25;
  const pitch = Math.max(-1, Math.min(1, (bow.height - stern.height) * 0.52));
  const roll = Math.max(-1, Math.min(1, (star.height - port.height) * 0.68 + angularVel * 0.22));

  // Surfing down the face of a wave (stern higher than bow) boosts forward speed;
  // climbing straight up a steep crest resists slightly.
  const downhillSlope = stern.height - bow.height;
  const surgeSpeed = Math.max(-28, Math.min(42, downhillSlope * 26 * openSeaFactor));

  // Gentle windward/beam-sea leeway drift in open deep ocean (zero in calm harbors/rivers)
  const driftMag = Math.max(0, openSeaFactor - 0.18) * 18;
  const leewayVx = OCEAN_SWELL_DIR_X * driftMag;
  const leewayVy = OCEAN_SWELL_DIR_Y * driftMag;

  return {
    heave,
    pitch,
    roll,
    surgeSpeed,
    leewayVx,
    leewayVy,
    bowCrestness: bow.crestness,
    openSeaFactor
  };
}
