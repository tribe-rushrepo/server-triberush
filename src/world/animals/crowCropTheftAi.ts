import type {
  CropKind,
  ItemId,
  WorldAnimalEntity,
  WorldFarmlandTile,
  WorldPlacedStructure
} from '../../models/types.js';
import type { SeededWorld } from '../SeededWorld.js';
import { isPointInsideEnclosedStructure } from '../handlers/building/BoxHutInteriorHelper.js';
import { isStrictLandGrassPoint } from '../terrain/islandArchipelago.js';
import type { AnimalStepCallbacks } from './animalConfig.js';

const CROW_CROP_DETECT_RADIUS = 640;
const CROW_CROP_FLY_SPEED = 192;
const CROW_CROP_ROAM_SPEED = 78;
const CROW_CROP_PECK_MS = 1150;

const CROP_TO_STOLEN: Record<CropKind, { ripeItem: ItemId; seedItem: ItemId }> = {
  wheat: { ripeItem: 'wheat', seedItem: 'wheat_seeds' },
  corn: { ripeItem: 'corn', seedItem: 'corn_seed' },
  potato: { ripeItem: 'potato', seedItem: 'potato_seed' }
};

function pickCrowEscapeSpot(
  world: SeededWorld,
  a: WorldAnimalEntity,
  placedStructures?: ReadonlyMap<number, WorldPlacedStructure>
): { x: number; y: number } {
  const pad = 260;
  let destX = Math.max(pad, Math.min(world.size - pad, a.x + 850));
  let destY = Math.max(pad, Math.min(world.size - pad, a.y));
  for (let tries = 0; tries < 14; tries++) {
    const ang = Math.random() * Math.PI * 2;
    const flightDist = 700 + Math.random() * 520;
    const cx = Math.max(pad, Math.min(world.size - pad, a.x + Math.cos(ang) * flightDist));
    const cy = Math.max(pad, Math.min(world.size - pad, a.y + Math.sin(ang) * flightDist));
    if (
      isStrictLandGrassPoint(cx, cy, world.size, 0.02) &&
      !world.overlapsWaterOrMud(cx, cy, 32) &&
      !world.overlapsAnySolid(cx, cy, 24) &&
      !isPointInsideEnclosedStructure(placedStructures, cx, cy, 24)
    ) {
      destX = cx;
      destY = cy;
      break;
    }
  }
  if (!isStrictLandGrassPoint(destX, destY, world.size, 0.015)) {
    return { x: a.homeX, y: a.homeY };
  }
  return { x: destX, y: destY };
}

/**
 * Phase 22 Crow Crop & Seed Theft AI:
 * Flies toward planted farmland crops, lands & roams/pecks briefly on the plot,
 * grabs the wheat/corn/potato or planted seed into its beak, clears the tile, and flies away!
 * Returns `true` if this crow consumed its step handling crop raiding.
 */
export function tryStepCrowCropRaiding(params: {
  world: SeededWorld;
  animal: WorldAnimalEntity;
  dt: number;
  now: number;
  farmlandTiles?: ReadonlyMap<string, WorldFarmlandTile>;
  claimedFarmKeys?: Set<string>;
  placedStructures?: ReadonlyMap<number, WorldPlacedStructure>;
  callbacks?: AnimalStepCallbacks;
}): boolean {
  const { world, animal: a, dt, now, farmlandTiles, claimedFarmKeys, placedStructures, callbacks } = params;
  if (!farmlandTiles || farmlandTiles.size === 0) return false;
  if (now < a.fleeUntil || (a.stealCooldownUntil && now < a.stealCooldownUntil)) {
    a.targetFarmKey = null;
    a.cropPeckUntil = 0;
    return false;
  }

  let tile: WorldFarmlandTile | undefined = a.targetFarmKey
    ? farmlandTiles.get(a.targetFarmKey)
    : undefined;
  if (!tile || !tile.cropType || tile.stage === null) {
    a.targetFarmKey = null;
    a.cropPeckUntil = 0;
    tile = undefined;
    let bestDist = CROW_CROP_DETECT_RADIUS;
    for (const candidate of farmlandTiles.values()) {
      if (!candidate.cropType || candidate.stage === null) continue;
      if (claimedFarmKeys?.has(candidate.key)) continue;
      const d = Math.hypot(candidate.gx - a.x, candidate.gy - a.y);
      if (d < bestDist) {
        bestDist = d;
        tile = candidate;
      }
    }
    if (tile) {
      a.targetFarmKey = tile.key;
    }
  }

  if (!tile || !tile.cropType || tile.stage === null) return false;
  claimedFarmKeys?.add(tile.key);

  const dx = tile.gx - a.x;
  const dy = tile.gy - a.y;
  const dist = Math.hypot(dx, dy);

  // 1. Fly in from afar (or stay airborne while passing over any roofed house!) until clear to land near the crop patch
  if (dist > 82 || isPointInsideEnclosedStructure(placedStructures, a.x, a.y, 20)) {
    const nx = dx / Math.max(1, dist);
    const ny = dy / Math.max(1, dist);
    a.isAirborne = true;
    a.isMoving = true;
    a.angle = Math.atan2(ny, nx);
    a.x += nx * CROW_CROP_FLY_SPEED * dt;
    a.y += ny * CROW_CROP_FLY_SPEED * dt;
    return true;
  }

  // 2. Land & hop/roam right onto the crop tile
  a.isAirborne = false;
  if (dist > 18) {
    const nx = dx / dist;
    const ny = dy / dist;
    a.angle = Math.atan2(ny, nx);
    a.isMoving = true;
    a.x += nx * CROW_CROP_ROAM_SPEED * dt;
    a.y += ny * CROW_CROP_ROAM_SPEED * dt;
    return true;
  }

  // 3. Roam / peck briefly on the crop before plucking it!
  if (!a.cropPeckUntil || a.cropPeckUntil <= 0) {
    a.cropPeckUntil = now + CROW_CROP_PECK_MS;
    a.isMoving = false;
    return true;
  }
  if (now < a.cropPeckUntil) {
    // Subtle ground pecking fidget
    a.angle += Math.sin(now * 0.015) * 0.08;
    a.isMoving = false;
    return true;
  }

  // 4. Grab the planted crop or seed & fly away!
  const info = CROP_TO_STOLEN[tile.cropType];
  const stolenItemId: ItemId = tile.stage >= 3 ? info.ripeItem : info.seedItem;
  const stolenOk = callbacks?.onCrowStealCrop
    ? callbacks.onCrowStealCrop(a, tile, stolenItemId)
    : false;
  a.targetFarmKey = null;
  a.cropPeckUntil = 0;
  if (!stolenOk) return false;

  a.carriedItemId = stolenItemId;
  a.carriedItemCount = 1;
  const dest = pickCrowEscapeSpot(world, a, placedStructures);
  a.dropOffX = dest.x;
  a.dropOffY = dest.y;
  a.isAirborne = true;
  a.isMoving = true;
  a.angle = Math.atan2(dest.y - a.y, dest.x - a.x);
  return true;
}
