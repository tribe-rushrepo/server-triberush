import { CONFIG } from '../../../config/index.js';
import type { ActiveWorldPlayer, WorldAnimalEntity } from '../../../models/types.js';
import { isSameWorldLayer } from '../../underground/UndergroundService.js';
import { isPlayerProtectedByInfinity } from './LimitlessDestructionHelper.js';
import type { WorldRoomContext } from '../roomContext.js';

export const INFINITY_OUTER_RADIUS = 172;
export const INFINITY_FREEZE_RADIUS = 54;

/**
 * Phase 21 Anime-Accurate Gojo Infinity Spatial Time-Dilation Slowdown (Players):
 * Non-allied players stepping within 172px have BOTH inward velocity crushed asymptotically
 * to 0 at 54px AND tangential/turning movement heavily slowed down to 18% near the inner wall.
 */
export function applyLimitlessInfinityMovement(
  ctx: WorldRoomContext,
  mover: ActiveWorldPlayer,
  vx: number,
  vy: number
): { vx: number; vy: number } {
  let outVx = vx;
  let outVy = vy;

  for (const defender of ctx.playersById.values()) {
    if (defender.id === mover.id || !isPlayerProtectedByInfinity(defender)) continue;
    if (!isSameWorldLayer(defender, mover)) continue;
    if (ctx.tribeManager.areAllies(defender, mover)) continue;
    const dx = defender.x - mover.x;
    const dy = defender.y - mover.y;
    const dist = Math.hypot(dx, dy);
    if (dist <= 0.001 || dist >= INFINITY_OUTER_RADIUS) continue;

    const nx = dx / dist;
    const ny = dy / dist;
    const norm = Math.max(
      0,
      (dist - INFINITY_FREEZE_RADIUS) / (INFINITY_OUTER_RADIUS - INFINITY_FREEZE_RADIUS)
    );
    const inwardScale = Math.pow(norm, 2.2);
    const tangentScale = 0.18 + 0.82 * Math.pow(norm, 1.45);

    const inward = outVx * nx + outVy * ny;
    const tx = outVx - nx * inward;
    const ty = outVy - ny * inward;
    const adjInward = inward > 0 ? inward * inwardScale : inward * tangentScale;

    outVx = nx * adjInward + tx * tangentScale;
    outVy = ny * adjInward + ty * tangentScale;

    if (dist < INFINITY_FREEZE_RADIUS + 2) {
      const targetX = defender.x - nx * (INFINITY_FREEZE_RADIUS + 2);
      const targetY = defender.y - ny * (INFINITY_FREEZE_RADIUS + 2);
      const resolved =
        !mover.worldLayer || mover.worldLayer === 'surface'
          ? ctx.world.resolvePlayerPosition(targetX, targetY, CONFIG.PLAYER_RADIUS)
          : ctx.undergroundService.resolvePlayerPosition(mover, targetX, targetY, CONFIG.PLAYER_RADIUS);
      mover.x = resolved.x;
      mover.y = resolved.y;
    }
  }
  return { vx: outVx, vy: outVy };
}

/**
 * Phase 21 Gojo Infinity Full Slowdown for Predators & Wildlife (Wolves, Lions, Birds, All Animals):
 * Dampens any animal's step displacement smoothly inside 172px and suspends it outside 54px.
 */
export function applyLimitlessInfinityToAnimalStep(
  animal: WorldAnimalEntity,
  prevX: number,
  prevY: number,
  activePlayers: ReadonlyArray<ActiveWorldPlayer>
): void {
  let stepX = animal.x - prevX;
  let stepY = animal.y - prevY;
  let adjusted = false;

  for (let i = 0; i < activePlayers.length; i++) {
    const defender = activePlayers[i];
    if (!isPlayerProtectedByInfinity(defender)) continue;
    const dx = defender.x - prevX;
    const dy = defender.y - prevY;
    const dist = Math.hypot(dx, dy);
    if (dist <= 0.001 || dist >= INFINITY_OUTER_RADIUS) continue;

    adjusted = true;
    const nx = dx / dist;
    const ny = dy / dist;
    const freezeR = INFINITY_FREEZE_RADIUS + Math.min(10, animal.radius * 0.35);
    const norm = Math.max(0, (dist - freezeR) / Math.max(1, INFINITY_OUTER_RADIUS - freezeR));
    const inwardScale = Math.pow(norm, 2.2);
    const tangentScale = 0.18 + 0.82 * Math.pow(norm, 1.45);

    const inward = stepX * nx + stepY * ny;
    const tx = stepX - nx * inward;
    const ty = stepY - ny * inward;
    const adjInward = inward > 0 ? inward * inwardScale : inward * tangentScale;

    stepX = nx * adjInward + tx * tangentScale;
    stepY = ny * adjInward + ty * tangentScale;
  }

  if (!adjusted) return;
  animal.x = prevX + stepX;
  animal.y = prevY + stepY;

  for (let i = 0; i < activePlayers.length; i++) {
    const defender = activePlayers[i];
    if (!isPlayerProtectedByInfinity(defender)) continue;
    const dx = animal.x - defender.x;
    const dy = animal.y - defender.y;
    const dist = Math.hypot(dx, dy);
    const minDist = INFINITY_FREEZE_RADIUS + Math.min(10, animal.radius * 0.35);
    if (dist < minDist) {
      const nx = dist > 0.001 ? dx / dist : 1;
      const ny = dist > 0.001 ? dy / dist : 0;
      animal.x = defender.x + nx * minDist;
      animal.y = defender.y + ny * minDist;
      animal.kbVx *= 0.25;
      animal.kbVy *= 0.25;
    }
  }
}
