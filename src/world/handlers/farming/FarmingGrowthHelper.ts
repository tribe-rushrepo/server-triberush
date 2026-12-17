import { CONFIG } from '../../../config/index.js';
import type { CropKind, WorldFarmlandTile, WorldPlacedStructure } from '../../../models/types.js';
import type { WorldRoomContext } from '../roomContext.js';
import { classifyArchipelagoPoint } from '../../terrain/islandArchipelago.js';
import { isPointInMainlandRiver } from '../../terrain/mainlandRiver.js';

export function getCropGrowthDays(cropType: CropKind): number {
  if (cropType === 'potato') return Math.max(1, Math.round(CONFIG.POTATO_GROWTH_MS / CONFIG.DAY_CYCLE_MS));
  if (cropType === 'corn') return Math.max(1, Math.round(CONFIG.CORN_GROWTH_MS / CONFIG.DAY_CYCLE_MS));
  return Math.max(1, Math.round(CONFIG.WHEAT_GROWTH_MS / CONFIG.DAY_CYCLE_MS));
}

export function computeCropStageFromDays(daysGrown: number, requiredDays: number): 0 | 1 | 2 | 3 {
  if (daysGrown >= requiredDays) return 3;
  if (daysGrown <= 0) return 0;
  return Math.min(2, Math.max(1, Math.floor((daysGrown / requiredDays) * 3))) as 1 | 2;
}

export function getMsRemainingInCurrentDay(ctx: WorldRoomContext): number {
  const cycle = ctx.getDayCycleSnapshot();
  const ticksLeft = Math.max(1, CONFIG.DAY_CYCLE_TICKS - (cycle.tickInDay % CONFIG.DAY_CYCLE_TICKS));
  return Math.round((ticksLeft / CONFIG.TICK_RATE_HZ) * 1000);
}

export function getCropStageDurationMs(cropType: CropKind): number {
  return Math.round((getCropGrowthDays(cropType) * CONFIG.DAY_CYCLE_MS) / 3);
}

export function isNearIrrigationBuilding(ctx: WorldRoomContext, x: number, y: number): boolean {
  for (const s of ctx.placedStructures.values()) {
    if (s.kind === 'water_wheel' && Math.hypot(x - s.x, y - s.y) <= CONFIG.WATER_WHEEL_IRRIGATE_RADIUS) return true;
  }
  return false;
}

function isNaturalWaterAtPoint(ctx: WorldRoomContext, x: number, y: number, pad = 28): boolean {
  if (ctx.world.size >= 50000) {
    const arch = classifyArchipelagoPoint(x, y, ctx.world.size);
    if (arch.isSeawater) return true;
    // Allow scooping only right at the ocean water's edge (within `pad` px of shoreline), NEVER on dry beach sand!
    if (arch.island) {
      const minAxis = Math.max(800, Math.min(arch.island.rx, arch.island.ry));
      const shoreRatioMargin = pad / minAxis;
      if (arch.radialRatio >= 1.0 - shoreRatioMargin) return true;
    }
    if (isPointInMainlandRiver(x, y, ctx.world.size, pad)) return true;
  }
  for (let i = 0; i < ctx.world.ponds.length; i++) {
    const p = ctx.world.ponds[i];
    if (Math.hypot(x - p.x, y - p.y) <= p.radius + pad) return true;
  }
  for (let i = 0; i < ctx.world.lakes.length; i++) {
    const l = ctx.world.lakes[i];
    if (l.lakeType === 'frozen') continue;
    if (Math.hypot(x - l.x, y - l.y) <= l.outerRadius + pad) return true;
  }
  return false;
}

export function isWaterSourceAtPoint(ctx: WorldRoomContext, x: number, y: number, pad = 28): boolean {
  if (isNaturalWaterAtPoint(ctx, x, y, pad)) return true;
  for (const s of ctx.placedStructures.values()) {
    if (s.kind === 'well_water' && Math.hypot(x - s.x, y - s.y) <= 64 + pad) return true;
    if (s.kind === 'water_wheel' && Math.hypot(x - s.x, y - s.y) <= 86 + pad) return true;
  }
  return false;
}

export function isNearNaturalWater(ctx: WorldRoomContext, x: number, y: number): boolean {
  return isNaturalWaterAtPoint(ctx, x, y, CONFIG.SOIL_PASSIVE_WATER_RADIUS);
}

/**
 * Stardew-Valley Synchronized Dawn Rollover:
 * Every crop watered during `completedDay` (manual bucket OR natural water/Water Wheel)
 * grows by +1 guaranteed day together at Dawn (`n` watered days = Stage 3 Ripe).
 * Well Water does NOT passively hydrate soil — players refill buckets manually at the Well.
 * Unwatered crops stay paused; all manual soil dries cleanly together for `newDay`.
 */
export function runStardewDawnRollover(
  tiles: Map<string, WorldFarmlandTile>,
  serializeAll: () => WorldFarmlandTile[],
  ctx: WorldRoomContext,
  completedDay: number,
  now = Date.now()
): void {
  if (tiles.size === 0) return;
  const waterWheels: WorldPlacedStructure[] = [];
  for (const s of ctx.placedStructures.values()) {
    if (s.kind === 'water_wheel') waterWheels.push(s);
  }

  const dirtyOwners = new Set<string>();
  let anyChanged = false;
  for (const tile of tiles.values()) {
    let passiveWater = isNearNaturalWater(ctx, tile.gx, tile.gy);
    if (!passiveWater) {
      for (let i = 0; i < waterWheels.length; i++) {
        if (Math.hypot(tile.gx - waterWheels[i].x, tile.gy - waterWheels[i].y) <= CONFIG.WATER_WHEEL_IRRIGATE_RADIUS) {
          passiveWater = true; break;
        }
      }
    }

    const wasManual =
      tile.wateredDay === completedDay ||
      (!tile.wateredDay && tile.wateredUntil > 0 && tile.wateredUntil >= now - CONFIG.DAY_CYCLE_MS);
    const wasWatered = passiveWater || wasManual;

    if (tile.cropType && tile.stage !== null && tile.stage < 3 && wasWatered) {
      const reqDays = getCropGrowthDays(tile.cropType);
      const nextDays = Math.min(reqDays, (tile.daysGrown || 0) + 1);
      tile.daysGrown = nextDays;
      tile.stage = computeCropStageFromDays(nextDays, reqDays);
      tile.stageProgressMs = 0;
      dirtyOwners.add(tile.tribeId || tile.ownerId);
      anyChanged = true;
    }

    if ((tile.wateredDay || 0) > 0 || tile.wateredUntil > 0) {
      tile.wateredDay = 0;
      tile.wateredUntil = 0;
      anyChanged = true;
    }
  }

  if (anyChanged) {
    for (const k of dirtyOwners) ctx.syncStandingBaseAutosave(k, now);
    ctx.markWorldStateDirty();
    ctx.emitRosterEvent({ type: 'FARMLAND_SYNC', farmland: serializeAll() });
  }
}
