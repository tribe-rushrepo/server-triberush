import type { WorldRoomContext } from '../roomContext.js';

export interface ClearFootprintBox {
  cx: number;
  cy: number;
  halfW: number;
  halfH: number;
}

export interface ClearFootprintCircle {
  cx: number;
  cy: number;
  radius: number;
}

export interface TerritoryBatchClearParams {
  claimCx: number;
  claimCy: number;
  claimHalfPx: number;
  clearWildGrass?: boolean;
  clearRainforestBushes?: boolean;
  boxes?: ReadonlyArray<ClearFootprintBox>;
  circles?: ReadonlyArray<ClearFootprintCircle>;
  now: number;
}

function circleHitsAnyFootprint(
  nx: number,
  ny: number,
  nodeRadius: number,
  boxes: ReadonlyArray<ClearFootprintBox>,
  circles: ReadonlyArray<ClearFootprintCircle>
): boolean {
  const boxPad = nodeRadius + 4;
  const boxPadSq = boxPad * boxPad;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    const qx = Math.max(b.cx - b.halfW, Math.min(nx, b.cx + b.halfW));
    const qy = Math.max(b.cy - b.halfH, Math.min(ny, b.cy + b.halfH));
    const dx = nx - qx;
    const dy = ny - qy;
    if (dx * dx + dy * dy < boxPadSq) return true;
  }
  for (let i = 0; i < circles.length; i++) {
    const c = circles[i];
    const minD = c.radius + nodeRadius;
    const dx = nx - c.cx;
    const dy = ny - c.cy;
    if (dx * dx + dy * dy < minD * minD) return true;
  }
  return false;
}

/**
 * Single-pass territory natural-resource clearer used by Load Base and Pole Banner operations.
 * Queries spatial indexes ONCE over the claim rectangle, clears all colliding trees/rocks/bushes
 * in memory, and emits ONE compact batched `WORLD_RESOURCES_CLEARED` packet instead of
 * hundreds of individual per-node `TREE_HIT` / `ROCK_HIT` / `BUSH_HIT` broadcasts.
 */
export function clearTerritoryResourcesBatchCore(
  ctx: WorldRoomContext,
  params: TerritoryBatchClearParams
): { treesCleared: number; rocksCleared: number; bushesCleared: number } {
  const {
    claimCx,
    claimCy,
    claimHalfPx,
    clearWildGrass = false,
    clearRainforestBushes = false,
    boxes = [],
    circles = [],
    now
  } = params;

  const treeIds: number[] = [];
  const rockIds: number[] = [];
  const bushIds: number[] = [];
  const clearedBushIdSet = new Set<number>();

  const hasFootprints = boxes.length > 0 || circles.length > 0;

  if (clearWildGrass) {
    const wg = ctx.world.wildGrass.collectInRect(
      claimCx,
      claimCy,
      claimHalfPx + 16,
      ctx.world.alteredBushIds,
      ctx.world.relocatedBushIds
    );
    for (let i = 0; i < wg.length; i++) {
      const b = wg[i];
      if (b.destroyedAt !== null) continue;
      b.hp = 0;
      b.destroyedAt = now;
      b.hasFruit = false;
      ctx.world.alteredBushIds.add(b.id);
      ctx.pendingBushRespawns.add(b);
      clearedBushIdSet.add(b.id);
      bushIds.push(b.id);
    }
  }

  if (clearRainforestBushes) {
    const rf = ctx.world.rainforestBushes.collectInRect(
      claimCx,
      claimCy,
      claimHalfPx + 16,
      ctx.world.alteredBushIds,
      ctx.world.relocatedBushIds
    );
    for (let i = 0; i < rf.length; i++) {
      const b = rf[i];
      if (b.destroyedAt !== null || clearedBushIdSet.has(b.id)) continue;
      b.hp = 0;
      b.destroyedAt = now;
      b.hasFruit = false;
      ctx.world.alteredBushIds.add(b.id);
      ctx.pendingBushRespawns.add(b);
      clearedBushIdSet.add(b.id);
      bushIds.push(b.id);
    }
  }

  if (hasFootprints) {
    const trees = ctx.world.collectTreesInRect(claimCx, claimCy, claimHalfPx + 48);
    for (let i = 0; i < trees.length; i++) {
      const t = trees[i];
      if (t.destroyedAt !== null) continue;
      if (!circleHitsAnyFootprint(t.x, t.y, t.trunkRadius, boxes, circles)) continue;
      t.hp = 0;
      t.destroyedAt = now;
      ctx.world.alteredTreeIds.add(t.id);
      ctx.pendingTreeRespawns.add(t);
      ctx.world.removeSolidCollider('tree', t.id, t.x, t.y, t.trunkRadius);
      treeIds.push(t.id);
    }

    const rocks = ctx.world.collectRocksInRect(claimCx, claimCy, claimHalfPx + 48);
    for (let i = 0; i < rocks.length; i++) {
      const r = rocks[i];
      if (r.destroyedAt !== null) continue;
      if (!circleHitsAnyFootprint(r.x, r.y, r.radius, boxes, circles)) continue;
      r.hp = 0;
      r.destroyedAt = now;
      ctx.world.alteredRockIds.add(r.id);
      ctx.pendingRockRespawns.add(r);
      ctx.world.removeSolidCollider('rock', r.id, r.x, r.y, r.radius);
      rockIds.push(r.id);
    }

    const regBushes = ctx.world.collectRegularBushesInRect(claimCx, claimCy, claimHalfPx + 48);
    for (let i = 0; i < regBushes.length; i++) {
      const b = regBushes[i];
      if (b.destroyedAt !== null || clearedBushIdSet.has(b.id)) continue;
      if (!circleHitsAnyFootprint(b.x, b.y, b.radius, boxes, circles)) continue;
      b.hp = 0;
      b.destroyedAt = now;
      b.hasFruit = false;
      ctx.world.alteredBushIds.add(b.id);
      ctx.pendingBushRespawns.add(b);
      clearedBushIdSet.add(b.id);
      bushIds.push(b.id);
    }
  }

  if (treeIds.length > 0 || rockIds.length > 0 || bushIds.length > 0) {
    ctx.emitRosterEvent({
      type: 'WORLD_RESOURCES_CLEARED',
      treeIds,
      rockIds,
      bushIds
    });
  }

  return {
    treesCleared: treeIds.length,
    rocksCleared: rockIds.length,
    bushesCleared: bushIds.length
  };
}
