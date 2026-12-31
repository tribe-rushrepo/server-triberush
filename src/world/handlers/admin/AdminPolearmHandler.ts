import { advanceStarshot, markSnowguard, type Starshot } from './PolearmTargeting.js';
import { clearLimitlessStateForPlayer } from './AdminLimitlessHandler.js';
import type { ActiveWorldPlayer, ItemId } from '../../../models/types.js';
import { isPlayerGrabbedOrParalyzed } from '../player/playerStateGuards.js';
import { resolvePolearmContact } from './PolearmContacts.js';
import type { WorldRoomContext } from '../roomContext.js';

export interface PolearmComboStageSpec {
  stage: 1 | 2 | 3 | 4 | 5;
  durationMs: number;
  totalDmg: number;
  reach: number;
  knockback: number;
  fullCircle?: boolean;
  coneDotMin: number;
}

/**
 * Authoritative Admin Cryo Sovereign Polearm N1-N5 combo specification.
 * Durations strictly lock the next attack until the current animation finishes,
 * and total damage applies the Admin boost over standard stone_spear (18).
 */
export const POLEARM_COMBO_SPECS: Record<1 | 2 | 3 | 4 | 5, PolearmComboStageSpec> = {
  1: { stage: 1, durationMs: 380, totalDmg: 36, reach: 162, knockback: 260, coneDotMin: 0.15 },
  2: { stage: 2, durationMs: 510, totalDmg: 60, reach: 170, knockback: 290, fullCircle: true, coneDotMin: -1 },
  3: { stage: 3, durationMs: 420, totalDmg: 56, reach: 196, knockback: 340, coneDotMin: 0.25 },
  4: { stage: 4, durationMs: 740, totalDmg: 84, reach: 215, knockback: 380, coneDotMin: 0.18 },
  5: { stage: 5, durationMs: 830, totalDmg: 114, reach: 255, knockback: 450, coneDotMin: 0.28 }
};

export const POLEARM_COMBO_RESET_IDLE_MS = 1800;

export function canPlayerUseFrostPolearm(player: ActiveWorldPlayer): boolean {
  return Boolean(player.isAdmin && player.hasFrostPolearm);
}

export function handleToggleAdminPolearmCore(
  ctx: WorldRoomContext,
  playerId: string,
  explicitActive?: boolean
): { ok: boolean; active?: boolean; error?: string } {
  const player = ctx.playersById.get(playerId);
  if (!player) return { ok: false, error: 'Player not found.' };
  if (!canPlayerUseFrostPolearm(player)) {
    return { ok: false, error: 'Unauthorized: Cryo Polearm requires an Admin grant.' };
  }
  if (player.isDead) {
    return { ok: false, error: 'Cannot toggle Cryo Polearm while dead.' };
  }

  const nextActive =
    typeof explicitActive === 'boolean' ? explicitActive : !Boolean(player.polearmStanceActive);
  if (nextActive && player.limitlessActive) {
    clearLimitlessStateForPlayer(ctx, player, false);
  }
  if (player.polearmStanceActive === nextActive) return { ok: true, active: nextActive };
  resetPolearmPower(player);
  player.polearmStanceActive = nextActive;
  player.polearmComboStage = 0;
  player.polearmLastAttackEndAt = 0;

  ctx.emitRosterEvent({
    type: 'PLAYER_POLEARM_STANCE',
    shortId: player.shortId,
    active: nextActive
  });

  ctx.emitPlayerEvent(player.id, {
    type: 'ACTION_NOTICE',
    message: nextActive
      ? 'Cryo Polearm summoned'
      : 'Cryo Polearm dismissed',
    x: Math.round(player.x),
    y: Math.round(player.y)
  });

  return { ok: true, active: nextActive };
}

/**
 * Executes an authoritative Admin Cryo Sovereign Polearm N1-N5 combo stage.
 * Enforces strict server-side animation-completion lock (`now < player.swingUntil`).
 */
export function handleAdminPolearmSwingCore(
  ctx: WorldRoomContext,
  playerId: string,
  angle?: number
): {
  ok: boolean;
  swingHand?: 0 | 1;
  toolId?: ItemId;
  stage?: 1 | 2 | 3 | 4 | 5;
  durationMs?: number;
  blockedReason?: string;
  pvpHits?: number;
  animalHits?: number;
} | null {
  const player = ctx.playersById.get(playerId);
  if (!player || player.isDead) return null;
  if (!canPlayerUseFrostPolearm(player) || !player.polearmStanceActive) {
    return null;
  }

  const now = Date.now();
  // Strict animation-completion lock (small 35ms network arrival jitter cushion only)
  if (now < player.swingUntil - 35) {
    return { ok: false, blockedReason: 'Wait up!' };
  }

  if (typeof angle === 'number' && Number.isFinite(angle)) {
    let a = angle % (Math.PI * 2);
    if (a > Math.PI) a -= Math.PI * 2;
    if (a < -Math.PI) a += Math.PI * 2;
    player.angle = a;
  }

  const state = power(player);
  if (state.sealEnd && state.sealEnd <= now + 35) {
    state.finisher = state.mode === 'guard' ? 'return' : 'flurry';
    state.finisherEnd = now + 10000;
    state.sealEnd = 0;
  }
  if (state.finisher && now < state.finisherEnd) {
    const action = state.finisher;
    const cast = finishers[action];
    state.finisher = cast.next;
    player.swingUntil = now + cast.duration;
    player.polearmComboStage = 0;
    if ('draw' in cast) {
      state.shot = { fireAt: now + cast.draw, angle: player.angle, travelled: 0 };
    } else {
      const marks = action === 'return' ? markSnowguard(ctx, player, now, cast.range, cast.times[0], 1,
        event => broadcast(ctx, player, event)) : undefined;
      queueHits(player, state, now, cast.times, cast.damage, cast.range, cast.cone, 250, 1, marks);
    }
    publish(ctx, player, state, action, now);
    return { ok: true, swingHand: 1, toolId: 'admin_frost_polearm', durationMs: cast.duration };
  }
  const lastEndAt = player.polearmLastAttackEndAt || 0;
  const prevStage = player.polearmComboStage || 0;
  const nextStageNum: 1 | 2 | 3 | 4 | 5 =
    prevStage >= 1 && prevStage < 5 && now - lastEndAt <= POLEARM_COMBO_RESET_IDLE_MS
      ? ((prevStage + 1) as 2 | 3 | 4 | 5)
      : 1;

  const spec = POLEARM_COMBO_SPECS[nextStageNum];
  player.polearmComboStage = nextStageNum;
  player.lastSwingAt = now;
  player.swingHand = (nextStageNum % 2 === 1 ? 1 : 0) as 0 | 1;
  player.swingUntil = now + spec.durationMs;
  player.polearmLastAttackEndAt = now + spec.durationMs;

  const dirX = Math.cos(player.angle);
  const dirY = Math.sin(player.angle);


  if (state.layer !== layerOf(player)) {
    resetPolearmPower(player);
    return { ok: false };
  }
  const times = contacts[nextStageNum];
  queueHits(player, state, now, times, spec.totalDmg / times.length, spec.reach, spec.coneDotMin, spec.knockback, nextStageNum);
  if (state.sealEnd && state.mode === 'lance') {
    state.progress++;
    state.sealEnd = Math.min(state.sealEnd - 1800, state.progress >= 5 ? player.swingUntil : Infinity);
    publish(ctx, player, state, 'charge', now);
  }
  const reach = Math.min(spec.reach, nextStageNum === 5 ? 210 : 150);
  broadcast(ctx, player, {
    type: 'POLEARM_COMBO_FX', attackerShortId: player.shortId, stage: nextStageNum, angle: player.angle,
    x: player.x, y: player.y, targetX: player.x + dirX * reach, targetY: player.y + dirY * reach, durationMs: spec.durationMs
  });
  return { ok: true, swingHand: player.swingHand, toolId: 'admin_frost_polearm', stage: nextStageNum, durationMs: spec.durationMs };
}

const contacts = { 1: [125], 2: [110, 360], 3: [170], 4: [110, 350, 590], 5: [165, 390, 650] };
const finishers = {
  flurry: { times: [100, 335, 570], damage: 20, range: 240, cone: -0.15, duration: 740, next: 'backcut' },
  backcut: { times: [210], damage: 65, range: 255, cone: -0.35, duration: 445, next: 'starshot' },
  starshot: { draw: 745, duration: 1020, next: '' },
  return: { times: [260], damage: 60, range: 230, cone: -1, duration: 450, next: '' }
} as const;
type Finisher = keyof typeof finishers | '';
interface Power {
  mode: 'guard' | 'lance' | 'none';
  until: number;
  boostedUntil: number;
  nextPulse: number;
  skillAt: number;
  burstAt: number;
  sealEnd: number;
  progress: number;
  finisher: Finisher;
  finisherEnd: number;
  layer: string;
  shot?: Starshot;
  marks?: Set<string>;
  hits: { targets?: Set<string>; at: number; spec: PolearmComboStageSpec; angle: number }[];
}
const powers = new WeakMap<ActiveWorldPlayer, Power>();
const layerOf = (p: ActiveWorldPlayer) => (p.worldLayer || 'surface') + '/' + (p.worldLayerInstanceId || 0);

function power(p: ActiveWorldPlayer): Power {
  let s = powers.get(p);
  if (!s) {
    s = { mode: 'none', until: 0, boostedUntil: 0, nextPulse: 0, skillAt: 0, burstAt: 0,
      sealEnd: 0, progress: 0, finisher: '', finisherEnd: 0, hits: [], layer: layerOf(p) };
    powers.set(p, s);
  }
  return s;
}

export function resetPolearmPower(p: ActiveWorldPlayer) {
  const old = powers.get(p);
  if (!old) return;
  powers.delete(p);
  // Preserve cooldowns across switches, death and teleports within the session.
  const fresh = power(p);
  fresh.skillAt = old.skillAt;
  fresh.burstAt = old.burstAt;
}

function broadcast(ctx: WorldRoomContext, p: ActiveWorldPlayer, event: Record<string, unknown>) {
  if (!p.worldLayer || p.worldLayer === 'surface') ctx.broadcastProximityEvent(p.x, p.y, event);
  else ctx.undergroundService.broadcastToLayer(ctx, p.worldLayer, p.worldLayerInstanceId || 0, event,
    { x: p.x, y: p.y, maxDist: 1800 });
}

function publish(ctx: WorldRoomContext, p: ActiveWorldPlayer, s: Power, action: string, now: number) {
  const left = (end: number) => Math.max(0, end - now);
  broadcast(ctx, p, { type: 'POLEARM_POWER', shortId: p.shortId, x: p.x, y: p.y, angle: p.angle, action,
    mode: s.mode, remaining: left(s.until), boost: left(s.boostedUntil), pulse: left(s.nextPulse),
    skill: left(s.skillAt), burst: left(s.burstAt), seal: left(s.sealEnd), progress: s.progress,
    finisher: s.finisher, window: left(s.finisherEnd), lock: left(p.swingUntil) });
}

function queueHits(p: ActiveWorldPlayer, s: Power, start: number, times: readonly number[],
  damage: number, reach: number, cone: number, push: number, stage: PolearmComboStageSpec['stage'] = 1, targets?: Set<string>) {
  times.forEach((offset, i) => {
    s.hits.push({ targets, at: start + offset, angle: p.angle, spec: { stage, durationMs: times[times.length - 1],
      totalDmg: damage, reach, coneDotMin: cone, fullCircle: cone === -1, knockback: i === times.length - 1 ? push : 0 } });
  });
  s.hits.sort((a, b) => a.at - b.at);
}

function eligible(p: ActiveWorldPlayer, now: number) {
  return canPlayerUseFrostPolearm(p) && p.polearmStanceActive && !p.isDead && !p.limitlessActive &&
    !p.aboardTankId && !p.aboardViperId && !isPlayerGrabbedOrParalyzed(p, now);
}

export function castPolearm(ctx: WorldRoomContext, id: string, kind: 'guard' | 'lance' | 'burst', angle: number, now = Date.now()) {
  const p = ctx.playersById.get(id);
  if (!p || !eligible(p, now) || !Number.isFinite(angle) || p.seatedBenchId || now < p.swingUntil - 35) return false;
  const s = power(p);
  if (s.sealEnd || s.finisher || (kind === 'burst' ? now < s.burstAt : now < s.skillAt)) return false;
  if (kind === 'burst' && (s.mode === 'none' || now >= s.until || (s.mode === 'guard' && s.boostedUntil > 0))) return false;
  p.angle = Math.atan2(Math.sin(angle), Math.cos(angle));
  p.polearmComboStage = 0;
  p.polearmLastAttackEndAt = 0;
  s.progress = 0;
  s.layer = layerOf(p);
  if (kind !== 'burst') {
    s.marks = undefined;
    s.mode = kind;
    s.until = now + (kind === 'guard' ? 20000 : 15000);
    s.nextPulse = kind === 'guard' ? now + 2000 : 0;
    s.skillAt = now + 4000;
    s.boostedUntil = 0;
    p.swingUntil = now + 275;
    const marks = kind === 'guard' ? markSnowguard(ctx, p, now, 210, 125, 1,
      event => broadcast(ctx, p, event)) : undefined;
    queueHits(p, s, now, [125], 24, 210, -1, 50, 1, marks);
    publish(ctx, p, s, kind, now);
  } else {
    s.burstAt = now + 18000;
    if (s.mode === 'guard') {
      s.until += 20000;
      s.boostedUntil = now + 20000;
      s.burstAt = s.boostedUntil;
      s.sealEnd = now + 1200;
      p.swingUntil = s.sealEnd;
      const marks = markSnowguard(ctx, p, now, 230, 740, 1, event => broadcast(ctx, p, event));
      queueHits(p, s, now, [740], 58, 230, -1, 85, 1, marks);
      publish(ctx, p, s, 'garden', now);
    } else {
      s.until += 14000;
      s.sealEnd = now + 14000;
      p.swingUntil = now + 1500;
      queueHits(p, s, now, [1110], 95, 265, -1, 130);
      publish(ctx, p, s, 'winter', now);
    }
  }
  return true;
}

// Run after movement and spatial-grid rebuild, including actors above the canopy.
export function stepPolearmPowers(ctx: WorldRoomContext, now: number) {
  for (const p of ctx.playersById.values()) {
    const s = powers.get(p);
    if (!s) continue;
    if (!eligible(p, now) || s.layer !== layerOf(p)) {
      if (s.mode !== 'none' || s.hits.length || s.finisher || s.shot) {
        resetPolearmPower(p);
        publish(ctx, p, power(p), 'reset', now);
      } else s.layer = layerOf(p);
      continue;
    }
    if (s.sealEnd && now >= s.sealEnd && now >= p.swingUntil - 35) {
      s.finisher = s.mode === 'guard' ? 'return' : 'flurry';
      s.finisherEnd = now + 10000;
      s.sealEnd = 0;
      publish(ctx, p, s, 'ready', now);
    }
    if (s.finisher && now >= s.finisherEnd) {
      s.finisher = '';
      publish(ctx, p, s, 'expired', now);
    }
    if (s.shot && advanceStarshot(ctx, p, s.shot, now, event => broadcast(ctx, p, event))) {
      s.shot = undefined;
    }
    if (s.nextPulse && s.nextPulse <= s.until && now >= s.nextPulse - 420 && !s.marks) {
      s.marks = markSnowguard(ctx, p, now, 230, Math.max(0, s.nextPulse - now),
        s.nextPulse <= s.boostedUntil ? 3 : 2, event => broadcast(ctx, p, event));
    }
    if (s.nextPulse && s.nextPulse <= now && s.nextPulse <= s.until) {
      const count = s.nextPulse <= s.boostedUntil ? 3 : 2;
      queueHits(p, s, s.nextPulse, count === 3 ? [0, 230, 460] : [0, 230], 12, 230, -1, 12, 1, s.marks);
      s.marks = undefined;
      s.nextPulse += 2000;
      if (s.nextPulse <= now) s.nextPulse = now + 2000;
      publish(ctx, p, s, 'pulse', now);
    }
    if (s.until && now >= s.until) {
      s.mode = 'none';
      s.until = s.nextPulse = s.boostedUntil = 0;
      publish(ctx, p, s, 'end', now);
    }
    while (s.hits.length && s.hits[0].at <= now) {
      const hit = s.hits.shift()!;
      if (now - hit.at < 500) resolvePolearmContact(ctx, p, hit.spec, hit.angle, hit.at,
        hit.targets && { x: p.x, y: p.y, targets: hit.targets });
    }
  }
}
