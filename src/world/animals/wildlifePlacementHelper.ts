import crypto from 'crypto';
import { CONFIG } from '../../config/index.js';
import type {
  AnimalKind,
  WorldAnimalEntity,
  WorldPlacedStructure,
  WorldPlacedTotem
} from '../../models/types.js';
import { createSeededRng, type SeededWorld } from '../SeededWorld.js';
import { isPointInsideEnclosedStructure } from '../handlers/building/BoxHutInteriorHelper.js';
import {
  ARCHIPELAGO_ISLANDS,
  classifyArchipelagoPoint,
  getIslandPointAt,
  getNormalizedIslandRadialRatio,
  isStrictLandGrassPoint,
  type IslandSpec
} from '../terrain/islandArchipelago.js';
import { isBeachWildlifeSpecies } from './beachWildlifeAi.js';

export interface WildlifeExclusionZones {
  totems?: ReadonlyMap<number, WorldPlacedTotem>;
  structures?: ReadonlyMap<number, WorldPlacedStructure>;
}

const SNOW_SPECIES: ReadonlySet<AnimalKind> = new Set([
  'polar_bear',
  'polar_bear_cub',
  'snow_leopard',
  'arctic_owl',
  'arctic_fox',
  'arctic_rabbit',
  'arctic_tern',
  'wolverine',
  'reindeer',
  'walrus',
  'penguin'
]);

const OAK_ISLANDS: ReadonlyArray<IslandSpec> = ARCHIPELAGO_ISLANDS.filter((i) => i.biome === 'oak');
const SNOW_ISLANDS: ReadonlyArray<IslandSpec> = ARCHIPELAGO_ISLANDS.filter((i) => i.biome === 'snow');
const TOTAL_OAK_AREA = OAK_ISLANDS.reduce((s, i) => s + Math.max(1, i.areaPxSq), 0);
const TOTAL_SNOW_AREA = SNOW_ISLANDS.reduce((s, i) => s + Math.max(1, i.areaPxSq), 0);

/**
 * Generates a fresh non-deterministic Mulberry32 RNG per boot/regeneration so wildlife
 * scatters randomly across continents rather than freezing to fixed world.seed coordinates.
 */
export function createRandomizedWildlifeRng(salt = 0): () => number {
  const entropy = crypto.randomBytes(4).readUInt32BE(0);
  const seed = (entropy ^ (Date.now() >>> 0) ^ (Math.floor(Math.random() * 0xffffffff) >>> 0) ^ (salt >>> 0)) >>> 0;
  return createSeededRng(seed || 0x9e3779b9);
}

export function isPointBlockedByPlayerBase(
  x: number,
  y: number,
  pad: number,
  zones?: WildlifeExclusionZones
): boolean {
  if (!zones) return false;
  if (zones.totems && zones.totems.size > 0) {
    for (const totem of zones.totems.values()) {
      const anchorX = typeof totem.claimX === 'number' ? totem.claimX : totem.x;
      const anchorY = typeof totem.claimY === 'number' ? totem.claimY : totem.y;
      const halfPx = (totem.sizeTiles * CONFIG.BUILD_GRID_SIZE) / 2 + pad;
      if (Math.abs(x - anchorX) <= halfPx && Math.abs(y - anchorY) <= halfPx) {
        return true;
      }
    }
  }
  if (zones.structures && zones.structures.size > 0) {
    if (isPointInsideEnclosedStructure(zones.structures, x, y, Math.max(16, pad))) {
      return true;
    }
  }
  return false;
}

function pickWeightedIsland(
  islands: ReadonlyArray<IslandSpec>,
  totalArea: number,
  rng: () => number
): IslandSpec {
  let roll = rng() * totalArea;
  for (let i = 0; i < islands.length; i++) {
    roll -= Math.max(1, islands[i].areaPxSq);
    if (roll <= 0) return islands[i];
  }
  return islands[0];
}

export function sampleRandomIslandTurf(
  world: SeededWorld,
  isl: IslandSpec,
  radius: number,
  rng: () => number,
  zones?: WildlifeExclusionZones,
  pad = 64
): { x: number; y: number } | null {
  const bb = isl.bbox;
  const bbW = bb.maxX - bb.minX;
  const bbH = bb.maxY - bb.minY;
  const limitRatio =
    isl.biome === 'snow' ? Math.min(0.86, isl.greenRatio + 0.02) : Math.max(0.25, isl.greenRatio - 0.03);
  for (let tries = 0; tries < 28; tries++) {
    const x = Math.round(bb.minX + rng() * bbW);
    const y = Math.round(bb.minY + rng() * bbH);
    if (getNormalizedIslandRadialRatio(isl, x, y) > limitRatio) continue;
    if (isl.biome === 'oak' && !isStrictLandGrassPoint(x, y, world.size, 0.02)) continue;
    if (isPointBlockedByPlayerBase(x, y, pad, zones)) continue;
    if (world.overlapsWaterOrMud(x, y, radius + 22)) continue;
    if (world.overlapsAnySolid(x, y, radius + 14)) continue;
    return { x, y };
  }
  return null;
}

function sampleRandomBeachSpot(
  world: SeededWorld,
  isl: IslandSpec,
  radius: number,
  rng: () => number,
  zones?: WildlifeExclusionZones,
  pad = 64
): { x: number; y: number } | null {
  for (let tries = 0; tries < 24; tries++) {
    const ang = rng() * Math.PI * 2;
    const frac =
      isl.biome === 'snow'
        ? isl.greenRatio + (1.0 - isl.greenRatio) * (0.28 + rng() * 0.52)
        : isl.greenRatio + 0.02 + rng() * Math.max(0.02, 0.96 - isl.greenRatio - 0.025);
    const pt = getIslandPointAt(isl, ang, frac);
    const info = classifyArchipelagoPoint(pt.x, pt.y, world.size);
    if (info.isSeawater || info.radialRatio > 0.975) continue;
    if (isl.biome === 'oak' && !info.isSandy) continue;
    if (isPointBlockedByPlayerBase(pt.x, pt.y, pad, zones)) continue;
    if (world.overlapsAnySolid(pt.x, pt.y, radius + 12)) continue;
    return { x: Math.round(pt.x), y: Math.round(pt.y) };
  }
  return null;
}

/**
 * Picks a brand-new randomized respawn location on a matching-biome continent strictly
 * outside all standing Tribe Bases and enclosed structures, updating home coordinates.
 */
export function relocateAnimalForRespawn(
  world: SeededWorld,
  a: WorldAnimalEntity,
  zones?: WildlifeExclusionZones
): void {
  const rng = Math.random;
  const isArch = world.size >= 50000;

  // 1. Water-bound species (Duck, Crocodile, lake-tethered Penguin)
  if ((a.kind === 'duck' || a.kind === 'crocodile') && a.homeWaterKind && typeof a.homeWaterId === 'number') {
    for (let tries = 0; tries < 14; tries++) {
      const ang = rng() * Math.PI * 2;
      const dist = rng() * Math.max(24, a.homeRadius * 0.65);
      const cx = a.homeX + Math.cos(ang) * dist;
      const cy = a.homeY + Math.sin(ang) * dist;
      if (
        world.isPointInsideWaterBody(cx, cy, a.homeWaterKind, a.homeWaterId, 0.78) &&
        !isPointBlockedByPlayerBase(cx, cy, 32, zones)
      ) {
        a.x = cx;
        a.y = cy;
        a.wanderTargetX = cx;
        a.wanderTargetY = cy;
        return;
      }
    }
    a.x = a.homeX;
    a.y = a.homeY;
    a.wanderTargetX = a.x;
    a.wanderTargetY = a.y;
    return;
  }

  // 2. Beach species -> randomize across any Oak continent shoreline outside player bases
  if (isBeachWildlifeSpecies(a.kind) && isArch) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const isl = pickWeightedIsland(OAK_ISLANDS, TOTAL_OAK_AREA, rng);
      const pt = sampleRandomBeachSpot(world, isl, a.radius, rng, zones, 64);
      if (pt) {
        a.x = pt.x;
        a.y = pt.y;
        a.homeX = pt.x;
        a.homeY = pt.y;
        a.islandId = isl.id;
        a.wanderTargetX = pt.x;
        a.wanderTargetY = pt.y;
        return;
      }
    }
  }

  // 3. Snow biome species -> randomize across any Snow island outside player bases
  if (SNOW_SPECIES.has(a.kind) && isArch && SNOW_ISLANDS.length > 0) {
    const isSnowBeach = a.kind === 'walrus' || (a.kind === 'penguin' && !a.homeWaterKind);
    for (let attempt = 0; attempt < 8; attempt++) {
      const isl = pickWeightedIsland(SNOW_ISLANDS, TOTAL_SNOW_AREA, rng);
      const pt = isSnowBeach
        ? sampleRandomBeachSpot(world, isl, a.radius, rng, zones, 64)
        : sampleRandomIslandTurf(world, isl, a.radius, rng, zones, 64);
      if (pt) {
        a.x = pt.x;
        a.y = pt.y;
        a.homeX = pt.x;
        a.homeY = pt.y;
        a.islandId = isl.id;
        a.wanderTargetX = pt.x;
        a.wanderTargetY = pt.y;
        return;
      }
    }
  }

  // 4. Oak land & bird species -> randomize across ALL Oak continents strictly outside player bases
  if (isArch) {
    for (let attempt = 0; attempt < 10; attempt++) {
      const isl = pickWeightedIsland(OAK_ISLANDS, TOTAL_OAK_AREA, rng);
      const pt = sampleRandomIslandTurf(world, isl, a.radius, rng, zones, 64);
      if (pt) {
        a.x = pt.x;
        a.y = pt.y;
        a.homeX = pt.x;
        a.homeY = pt.y;
        a.islandId = isl.id;
        a.wanderTargetX = pt.x;
        a.wanderTargetY = pt.y;
        return;
      }
    }
  } else {
    const pad = 220;
    const span = Math.max(200, world.size - pad * 2);
    for (let tries = 0; tries < 36; tries++) {
      const cx = pad + rng() * span;
      const cy = pad + rng() * span;
      if (!isStrictLandGrassPoint(cx, cy, world.size, 0.02)) continue;
      if (isPointBlockedByPlayerBase(cx, cy, 64, zones)) continue;
      if (world.overlapsWaterOrMud(cx, cy, a.radius + 22)) continue;
      if (world.overlapsAnySolid(cx, cy, a.radius + 14)) continue;
      a.x = cx;
      a.y = cy;
      a.homeX = cx;
      a.homeY = cy;
      a.wanderTargetX = cx;
      a.wanderTargetY = cy;
      return;
    }
  }

  // Safe fallback if world is tiny/congested: keep outside solids & try radial push away from home
  const res = world.resolvePlayerPosition(a.homeX, a.homeY, a.radius);
  a.x = res.x;
  a.y = res.y;
  a.wanderTargetX = a.x;
  a.wanderTargetY = a.y;
}

/**
 * Expels any standing wildlife found inside a newly placed, loaded, or hydrated Tribe Base
 * cleanly outside all player base perimeters and updates their home coordinates.
 */
export function expelAnimalsFromPlayerBases(
  world: SeededWorld,
  animals: ReadonlyArray<WorldAnimalEntity>,
  zones: WildlifeExclusionZones,
  syncCell: (a: WorldAnimalEntity) => void
): number {
  let moved = 0;
  for (let i = 0; i < animals.length; i++) {
    const a = animals[i];
    if (a.isDead) continue;
    if (!isPointBlockedByPlayerBase(a.x, a.y, 12, zones)) continue;
    relocateAnimalForRespawn(world, a, zones);
    a.fleeUntil = 0;
    a.aggroTargetId = null;
    a.isMoving = false;
    syncCell(a);
    moved += 1;
  }
  return moved;
}

/**
 * Fast scoped wildlife expulsion for a newly placed/loaded/moved base rectangle:
 * only checks animals already queried inside the target territory instead of
 * scanning every live animal across the archipelago against every world structure.
 */
export function expelAnimalsFromBaseRect(
  world: SeededWorld,
  candidates: ReadonlyArray<WorldAnimalEntity>,
  cx: number,
  cy: number,
  halfPx: number,
  zones: WildlifeExclusionZones,
  syncCell: (a: WorldAnimalEntity) => void
): number {
  let moved = 0;
  const reach = halfPx + 24;
  for (let i = 0; i < candidates.length; i++) {
    const a = candidates[i];
    if (a.isDead) continue;
    if (Math.abs(a.x - cx) > reach || Math.abs(a.y - cy) > reach) continue;
    relocateAnimalForRespawn(world, a, zones);
    a.fleeUntil = 0;
    a.aggroTargetId = null;
    a.isMoving = false;
    syncCell(a);
    moved += 1;
  }
  return moved;
}
