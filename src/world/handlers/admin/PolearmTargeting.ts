import { CONFIG } from '../../../config/index.js';
import type { ActiveWorldPlayer } from '../../../models/types.js';
import { isDeerProtectedFromAttacker } from '../../animals/biomeWildlifeCatalog.js';
import { isSameWorldLayer } from '../../underground/UndergroundService.js';
import { findOccludingWallOrClosedGate } from '../building/StructureWallOcclusionHelper.js';
import { isPlayerOnSurfaceLayer } from '../player/playerStateGuards.js';
import type { WorldRoomContext } from '../roomContext.js';
import { isPlayerProtectedByInfinity } from './LimitlessDestructionHelper.js';
import { resolvePolearmContact } from './PolearmContacts.js';

type Point = { x: number; y: number };
type Target = Point & { key: string; radius: number; distance: number };
type Emit = (event: Record<string, unknown>) => void;

function candidates(ctx: WorldRoomContext, p: ActiveWorldPlayer, origin: Point, reach: number, now: number) {
  const targets: Target[] = [];
  function add(key: string, x: number, y: number, radius: number) {
    const distance = Math.hypot(x - origin.x, y - origin.y);
    if (distance <= reach + radius) targets.push({ key, x, y, radius, distance });
  }
  for (const t of ctx.playersById.values()) {
    if (t === p || t.isDead || t.skyWalk || t.isAirborneInViper || now < t.spawnProtectedUntil ||
        !isSameWorldLayer(p, t) || ctx.tribeManager.areAllies(p, t) || isPlayerProtectedByInfinity(t)) continue;
    add('p' + t.shortId, t.x, t.y, CONFIG.PLAYER_RADIUS);
  }
  if (isPlayerOnSurfaceLayer(p)) {
    for (const a of ctx.animalService.queryNearby(origin.x, origin.y, reach + 56)) {
      if (a.isDead || a.isHiddenByCycle || isDeerProtectedFromAttacker(p, a.kind)) continue;
      if (a.isAirborne && (['sparrow', 'crow', 'sandpiper'].includes(a.kind) ||
          (a.kind === 'seagull' && !a.carriedItemId))) continue;
      add('a' + a.id, a.x, a.y, a.radius);
    }
  }
  return targets;
}

export function markSnowguard(ctx: WorldRoomContext, p: ActiveWorldPlayer, now: number,
  reach: number, delay: number, count: number, emit: Emit) {
  const marks = candidates(ctx, p, p, reach, now)
    .sort((a,b) => a.distance - b.distance || a.key.localeCompare(b.key))
    .filter(t => !isPlayerOnSurfaceLayer(p) || !findOccludingWallOrClosedGate(
      p.x, p.y, t.x, t.y, ctx.placedWalls.values(), ctx.placedStructures.values()))
    .slice(0, 5);
  emit({ type: 'FROST_TARGETS', shortId: p.shortId, marks, delay, count });
  return new Set(marks.map(t => t.key));
}

export interface Starshot {
  fireAt: number;
  origin?: Point;
  angle: number;
  travelled: number;
}

const range = 760;
const speed = 1460;

// Follow input during the draw. Once released, sweep every travelled segment so a slow tick cannot skip a target.
export function advanceStarshot(ctx: WorldRoomContext, p: ActiveWorldPlayer, shot: Starshot, now: number, emit: Emit) {
  if (now < shot.fireAt) return false;
  if (!shot.origin) {
    shot.origin = { x: p.x, y: p.y };
    shot.angle = p.angle;
    emit({ type: 'STARSHOT_RELEASE', shortId: p.shortId, ...shot.origin, angle: shot.angle, range, speed });
  }
  const start = shot.origin, dx = Math.cos(shot.angle), dy = Math.sin(shot.angle);
  const from = shot.travelled;
  const end = Math.min(range, (now - shot.fireAt) * speed / 1000);
  const wall = isPlayerOnSurfaceLayer(p) && findOccludingWallOrClosedGate(start.x, start.y,
    start.x + dx * range, start.y + dy * range, ctx.placedWalls.values(), ctx.placedStructures.values());
  let hit = wall && wall.t * range >= from ? wall.t * range - 1 : range;
  for (const t of candidates(ctx, p, start, end + 13, now)) {
    const x = t.x - start.x, y = t.y - start.y;
    const along = x * dx + y * dy, across = x * dy - y * dx;
    const chord = (t.radius + 13) ** 2 - across ** 2;
    if (chord < 0 || along < 0) continue;
    const half = Math.sqrt(chord);
    if (along + half >= from) hit = Math.min(hit, Math.max(from, along - half));
  }
  shot.travelled = end;
  if (hit > end) return false;
  const impact = { x: start.x + dx * hit, y: start.y + dy * hit };
  resolvePolearmContact(ctx, p, { stage: 5, durationMs: 1020, totalDmg: 96, reach: 144,
    knockback: 450, coneDotMin: -1, fullCircle: true }, shot.angle, now, impact);
  emit({ type: 'STARSHOT_IMPACT', shortId: p.shortId, ...impact, angle: shot.angle });
  return true;
}
