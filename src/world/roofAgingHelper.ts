import { CONFIG } from '../config/index.js';
import type { SavedBlueprintRoofAgeItem, WorldPlacedTotem } from '../models/types.js';
import type { WorldRoomContext } from './handlers/roomContext.js';

export function computeRoofDecayStage(roofAgeMs: number | undefined): number {
  const fullMs = CONFIG.ROOF_DECAY_FULL_MS;
  if (!Number.isFinite(roofAgeMs) || !roofAgeMs || roofAgeMs <= 0 || fullMs <= 0) return 0;
  const ratio = Math.max(0, Math.min(1, roofAgeMs / fullMs));
  return Math.round(ratio * CONFIG.ROOF_DECAY_FULL_DAYS);
}

/**
 * Advances roof weathering (`roofAgeMs`) strictly while buildings are loaded/standing in the live world.
 * Time never advances while a base is stored in a Base Blueprint or while the server is offline.
 * Broadcasts `STRUCTURAL_BUILDING_UPDATED` ONLY when a building steps into a new integer decay day (0..14).
 */
export function stepLoadedRoofAgingCore(
  ctx: WorldRoomContext,
  elapsedMs: number,
  now: number
): number {
  if (elapsedMs <= 0 || ctx.structuralRoofEngine.buildingsById.size === 0) return 0;
  const maxMs = CONFIG.ROOF_DECAY_FULL_MS;
  let stageChanges = 0;
  const dirtyOwners = new Set<string>();

  for (const b of ctx.structuralRoofEngine.buildingsById.values()) {
    const prevMs = typeof b.roofAgeMs === 'number' && Number.isFinite(b.roofAgeMs) ? b.roofAgeMs : 0;
    if (prevMs >= maxMs) continue;
    const prevStage = computeRoofDecayStage(prevMs);
    const nextMs = Math.min(maxMs, prevMs + elapsedMs);
    b.roofAgeMs = nextMs;
    const nextStage = computeRoofDecayStage(nextMs);
    if (nextStage !== prevStage) {
      stageChanges++;
      ctx.emitRosterEvent({
        type: 'STRUCTURAL_BUILDING_UPDATED',
        building: {
          ...b,
          enclosedTileKeys: [...b.enclosedTileKeys],
          wallIds: [...b.wallIds],
          doorIds: [...b.doorIds]
        }
      });
      const ownerKey = b.tribeId || b.ownerId;
      if (ownerKey && !ownerKey.startsWith('npc_')) dirtyOwners.add(ownerKey);
    }
  }

  if (stageChanges > 0) {
    ctx.markWorldStateDirty();
    for (const key of dirtyOwners) {
      ctx.syncStandingBaseAutosave(key, now);
    }
  }
  return stageChanges;
}

/** Captures relative centers and accumulated loaded ages of all standing roofs inside a Totem's claim. */
export function collectRoofAgesForTotem(
  ctx: WorldRoomContext,
  totem: WorldPlacedTotem
): SavedBlueprintRoofAgeItem[] {
  const anchorX = typeof totem.claimX === 'number' ? totem.claimX : totem.x;
  const anchorY = typeof totem.claimY === 'number' ? totem.claimY : totem.y;
  const out: SavedBlueprintRoofAgeItem[] = [];
  for (const b of ctx.structuralRoofEngine.buildingsById.values()) {
    const matchesOwner = totem.tribeId
      ? b.tribeId === totem.tribeId
      : !b.tribeId && b.ownerId === (totem.dormantOwnerId || totem.ownerId);
    if (!matchesOwner) continue;
    if (!ctx.totemService.isPointInsideTotem(totem, b.cx, b.cy, 32)) continue;
    const age = typeof b.roofAgeMs === 'number' && Number.isFinite(b.roofAgeMs) ? Math.round(b.roofAgeMs) : 0;
    if (age > 0) {
      out.push({ dx: Math.round(b.cx - anchorX), dy: Math.round(b.cy - anchorY), roofAgeMs: age });
    }
  }
  return out;
}

/** Restores saved loaded roof ages onto newly re-deployed buildings after Base Blueprint deployment. */
export function restoreRoofAgesAfterDeploy(
  ctx: WorldRoomContext,
  cx: number,
  cy: number,
  savedRoofAges: ReadonlyArray<SavedBlueprintRoofAgeItem> | undefined
): number {
  if (!Array.isArray(savedRoofAges) || savedRoofAges.length === 0) return 0;
  const maxMs = CONFIG.ROOF_DECAY_FULL_MS;
  const used = new Set<number>();
  let restored = 0;

  for (const b of ctx.structuralRoofEngine.buildingsById.values()) {
    let bestIdx = -1;
    let bestDist = 128;
    for (let i = 0; i < savedRoofAges.length; i++) {
      if (used.has(i)) continue;
      const ra = savedRoofAges[i];
      if (!ra || typeof ra.roofAgeMs !== 'number' || ra.roofAgeMs <= 0) continue;
      const d = Math.hypot(b.cx - (cx + ra.dx), b.cy - (cy + ra.dy));
      if (d <= bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      used.add(bestIdx);
      b.roofAgeMs = Math.max(0, Math.min(maxMs, Math.round(savedRoofAges[bestIdx].roofAgeMs)));
      restored++;
    }
  }

  if (restored > 0) {
    ctx.emitRosterEvent({
      type: 'STRUCTURAL_BUILDINGS_SYNC',
      buildings: ctx.structuralRoofEngine.serializeAll()
    });
  }
  return restored;
}
