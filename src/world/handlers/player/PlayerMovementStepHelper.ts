import { CONFIG } from '../../../config/index.js';
import type { ActiveWorldPlayer, QueuedPlayerInput } from '../../../models/types.js';
import type { ShelterCheck, SurvivalDamageEvent } from '../../SurvivalService.js';
import { resolvePlayerOutOfBoats } from '../../pirateBoatCollision.js';
import { computeSurfaceMovementStep } from '../../terrain/surfaceMovementPhysics.js';
import { applyLimitlessInfinityMovement } from '../admin/AdminLimitlessInfinityHelper.js';
import { applyDoorwayCornerSlideAssist } from '../building/StructuralWallHelper.js';
import { checkUndergroundWalkThroughExit } from '../underground/UndergroundPortalHandler.js';
import type { WorldRoomContext } from '../roomContext.js';

const MAX_QUEUED_INPUTS = 24;
const MAX_SINGLE_INPUT_DT = 0.12;
const ACTIVE_TIME_CREDIT_CAP = 0.24;
const IDLE_TIME_CREDIT_CAP = 0.065;
const ATOMIC_SLICE_CUSHION = 0.012;
const ELASTIC_QUEUE_CATCHUP_DT = 0.008;
const ELASTIC_EXCESS_CAP = 0.06;
const ELASTIC_EXCESS_DECAY_RATE = 0.04;
const resolvePosScratch = { x: 0, y: 0 };
const stepResultScratch: {
  vitalsChanged: boolean;
  exhaustedChanged: boolean;
  damageEvent: SurvivalDamageEvent | null;
} = {
  vitalsChanged: false,
  exhaustedChanged: false,
  damageEvent: null
};

export function enqueuePlayerInputState(
  player: ActiveWorldPlayer,
  moveX: number,
  moveY: number,
  angle: number,
  sprint?: boolean,
  seq?: number,
  dt?: number,
  now: number = Date.now()
): void {
  let nx = Number.isFinite(moveX) ? Math.max(-1, Math.min(1, moveX)) : 0;
  let ny = Number.isFinite(moveY) ? Math.max(-1, Math.min(1, moveY)) : 0;
  const mag = Math.hypot(nx, ny);
  if (mag > 1) {
    nx /= mag;
    ny /= mag;
  }

  if (Number.isFinite(angle)) {
    let a = angle % (Math.PI * 2);
    if (a > Math.PI) a -= Math.PI * 2;
    if (a < -Math.PI) a += Math.PI * 2;
    player.angle = a;
  }

  const hasSeq = typeof seq === 'number' && Number.isInteger(seq) && seq >= 0;
  const hasTimedDt = typeof dt === 'number' && Number.isFinite(dt) && dt >= 0;
  const cleanSeq = hasSeq ? seq! & 0xffff : undefined;

  // Pirate boat helmsman/passenger and bench un-seating consume direct moveX/moveY
  if (!hasTimedDt || !hasSeq || player.aboardBoatId || player.seatedBenchId) {
    if (!hasTimedDt) {
      player.usesTimedInputs = false;
    }
    if (player.inputQueue && player.inputQueue.length > 0) {
      player.inputQueue.length = 0;
    }
    player.moveX = nx;
    player.moveY = ny;
    if (typeof sprint === 'boolean') player.isSprinting = sprint;
    if (cleanSeq !== undefined) player.pendingInputSeq = cleanSeq;
    return;
  }

  player.usesTimedInputs = true;
  player.pendingInputSeq = cleanSeq;
  const cleanDt = Math.max(0, Math.min(MAX_SINGLE_INPUT_DT, dt!));
  if (!player.inputQueue) player.inputQueue = [];
  const cmd: QueuedPlayerInput = {
    moveX: nx,
    moveY: ny,
    isSprinting: Boolean(sprint),
    dt: cleanDt,
    seq: cleanSeq!
  };
  if (player.inputQueue.length >= MAX_QUEUED_INPUTS) {
    player.inputQueue.shift();
  }
  player.inputQueue.push(cmd);
  if (player.inputQueue.length === 1) {
    player.moveX = nx;
    player.moveY = ny;
    player.isSprinting = cmd.isSprinting;
  }
  if (mag > 0.01) {
    player.lastActiveTimedMoveAt = now;
  } else {
    player.lastActiveTimedMoveAt = 0;
  }
}

export function clearPlayerInputQueue(player: ActiveWorldPlayer): void {
  if (player.inputQueue) player.inputQueue.length = 0;
  player.inputTimeCredit = 0;
  player.moveDtConsumedInWindow = 0;
  player.iceVx = 0;
  player.iceVy = 0;
}

function applySingleMovementSlice(
  ctx: WorldRoomContext,
  p: ActiveWorldPlayer,
  sliceDt: number,
  now: number,
  effectiveBaseSpeed: number
): void {
  if (p.skyWalk) {
    const speed = p.skyWalk.mode === 'flying' ? (p.isSprinting ? 860 : 430) : 0;
    const margin = CONFIG.PLAYER_RADIUS + 14;
    p.vx = speed * p.moveX;
    p.vy = speed * p.moveY;
    p.x = Math.max(margin, Math.min(CONFIG.WORLD_SIZE - margin, p.x + p.vx * sliceDt));
    p.y = Math.max(margin, Math.min(CONFIG.WORLD_SIZE - margin, p.y + p.vy * sliceDt));
    return;
  }
  const isUnderground = p.worldLayer === 'cave' || p.worldLayer === 'mineshaft';
  const onIce = !isUnderground && ctx.world.isPointOnFrozenIce(p.x, p.y);
  const terrainMult = isUnderground
    ? ctx.undergroundService.getMovementSpeedMultiplier(p)
    : ctx.world.getMovementSpeedMultiplier(p.x, p.y);
  const surf = computeSurfaceMovementStep({
    x: p.x,
    y: p.y,
    moveX: p.moveX,
    moveY: p.moveY,
    effectiveBaseSpeed,
    terrainMult,
    onIce,
    worldSize: ctx.world.size,
    dt: sliceDt,
    prevIceVx: p.iceVx ?? 0,
    prevIceVy: p.iceVy ?? 0,
    paralyzed: now < (p.domainParalyzedUntil || 0)
  });
  p.vx = surf.vx;
  p.vy = surf.vy;
  p.iceVx = surf.iceVx;
  p.iceVy = surf.iceVy;

  const kbDecay = Math.exp(-CONFIG.KNOCKBACK_DAMPING * sliceDt);
  p.kbVx *= kbDecay;
  p.kbVy *= kbDecay;
  if (Math.hypot(p.kbVx, p.kbVy) < 4) {
    p.kbVx = 0;
    p.kbVy = 0;
  }

  let totalVx = p.vx + p.kbVx;
  let totalVy = p.vy + p.kbVy;
  if (!isUnderground && ctx.playersById.size > 1) {
    const infVel = applyLimitlessInfinityMovement(ctx, p, totalVx, totalVy);
    totalVx = infVel.vx;
    totalVy = infVel.vy;
  }
  if (totalVx !== 0 || totalVy !== 0) {
    const prevX = p.x;
    const prevY = p.y;
    const intendedX = totalVx * sliceDt;
    const intendedY = totalVy * sliceDt;
    if (isUnderground) {
      const uResolved = ctx.undergroundService.resolvePlayerPosition(
        p,
        prevX + intendedX,
        prevY + intendedY,
        CONFIG.PLAYER_RADIUS,
        now,
        ctx.getDayCycleSnapshot().dayNumber
      );
      p.x = uResolved.x;
      p.y = uResolved.y;
      checkUndergroundWalkThroughExit(ctx, p, now);
      return;
    }
    const assisted =
      ctx.placedWalls.size > 0
        ? applyDoorwayCornerSlideAssist(
            prevX + intendedX,
            prevY + intendedY,
            intendedX,
            intendedY,
            CONFIG.PLAYER_RADIUS,
            ctx.placedWalls.values()
          )
        : { x: prevX + intendedX, y: prevY + intendedY };
    const resolved = ctx.world.resolvePositionInto(
      assisted.x,
      assisted.y,
      CONFIG.PLAYER_RADIUS,
      resolvePosScratch
    );
    if (ctx.placedBoats.size > 0) {
      const boatResolved = resolvePlayerOutOfBoats(
        ctx.placedBoats.values(),
        resolved.x,
        resolved.y,
        p.aboardBoatId,
        ctx.world,
        CONFIG.PLAYER_RADIUS
      );
      p.x = boatResolved.x;
      p.y = boatResolved.y;
    } else {
      p.x = resolved.x;
      p.y = resolved.y;
    }
    // Slide cleanly along solid walls/trees on ice instead of banking blocked momentum
    if (surf.onIce && sliceDt > 0.0005) {
      if (Math.abs(intendedX) > 0.5 && Math.abs(p.x - prevX) < Math.abs(intendedX) * 0.35) {
        p.iceVx = (p.iceVx ?? 0) * 0.2;
      }
      if (Math.abs(intendedY) > 0.5 && Math.abs(p.y - prevY) < Math.abs(intendedY) * 0.35) {
        p.iceVy = (p.iceVy ?? 0) * 0.2;
      }
    }
  } else if (ctx.placedBoats.size > 0) {
    const boatResolved = resolvePlayerOutOfBoats(
      ctx.placedBoats.values(),
      p.x,
      p.y,
      p.aboardBoatId,
      ctx.world,
      CONFIG.PLAYER_RADIUS
    );
    p.x = boatResolved.x;
    p.y = boatResolved.y;
  }
}

export function stepActivePlayerMovementCore(
  ctx: WorldRoomContext,
  p: ActiveWorldPlayer,
  dt: number,
  now: number,
  shelterFn: (px: number, py: number) => ShelterCheck
): { vitalsChanged: boolean; exhaustedChanged: boolean; damageEvent: SurvivalDamageEvent | null } {
  if (!p.usesTimedInputs) {
    const surv = ctx.survivalService.stepPlayerSurvival(p, dt, now, shelterFn);
    applySingleMovementSlice(ctx, p, dt, now, surv.effectiveBaseSpeed);
    if (p.pendingInputSeq !== undefined) {
      p.lastProcessedInputSeq = p.pendingInputSeq;
    }
    stepResultScratch.vitalsChanged = surv.vitalsChanged;
    stepResultScratch.exhaustedChanged = surv.exhaustedChanged;
    stepResultScratch.damageEvent = surv.damageEvent;
    return stepResultScratch;
  }

  const queue = p.inputQueue;
  const hasQueued = Boolean(queue && queue.length > 0);
  const recentlyActive =
    hasQueued || (typeof p.lastActiveTimedMoveAt === 'number' && now - p.lastActiveTimedMoveAt < 250);
  const creditCap = recentlyActive ? ACTIVE_TIME_CREDIT_CAP : IDLE_TIME_CREDIT_CAP;

  let queuedTotalDt = 0;
  if (queue) {
    for (let i = 0; i < queue.length; i++) queuedTotalDt += queue[i].dt;
  }

  // Decay bounded elastic excess debt at <= 4% of real dt (anti-speedhack ceiling <= 1.04x)
  const baseAvail = (p.inputTimeCredit ?? 0) + dt;
  let excessDebt = Math.max(0, (p.moveDtConsumedInWindow ?? 0) - dt * ELASTIC_EXCESS_DECAY_RATE);
  let extraCredit = 0;
  if (queue && queue.length >= 2 && queuedTotalDt > baseAvail + 0.015 && excessDebt < ELASTIC_EXCESS_CAP) {
    extraCredit = Math.min(ELASTIC_QUEUE_CATCHUP_DT, queuedTotalDt - baseAvail, ELASTIC_EXCESS_CAP - excessDebt);
    excessDebt += extraCredit;
  }
  p.moveDtConsumedInWindow = excessDebt;
  p.inputTimeCredit = Math.min(creditCap, baseAvail + extraCredit);

  let consumedDt = 0;
  let vitalsChanged = false;
  let exhaustedChanged = false;
  let damageEvent: SurvivalDamageEvent | null = null;
  let lastSliceMoveX = 0;
  let lastSliceMoveY = 0;
  let lastSliceSprint = false;

  if (queue) {
    while (queue.length > 0) {
      const cmd = queue[0];
      if (cmd.dt <= 0.0002) {
        p.moveX = cmd.moveX;
        p.moveY = cmd.moveY;
        p.isSprinting = cmd.isSprinting;
        p.lastProcessedInputSeq = cmd.seq;
        if (Math.hypot(cmd.moveX, cmd.moveY) < 0.01) {
          p.lastActiveTimedMoveAt = 0;
        }
        queue.shift();
        continue;
      }
      const avail: number = p.inputTimeCredit ?? 0;
      if (avail <= 0.0005) break;

      // Atomic whole-slice completion: finish slices within 12ms cushion to prevent partial-slice double-replay
      const canFinishAtomically: boolean = cmd.dt > avail && cmd.dt - avail <= ATOMIC_SLICE_CUSHION;
      const sliceDt: number = canFinishAtomically ? cmd.dt : Math.min(cmd.dt, avail);
      p.inputTimeCredit = canFinishAtomically
        ? Math.max(-ATOMIC_SLICE_CUSHION, avail - sliceDt)
        : Math.max(0, avail - sliceDt);
      cmd.dt = Math.max(0, cmd.dt - sliceDt);
      consumedDt += sliceDt;

      p.moveX = cmd.moveX;
      p.moveY = cmd.moveY;
      p.isSprinting = cmd.isSprinting;
      lastSliceMoveX = cmd.moveX;
      lastSliceMoveY = cmd.moveY;
      lastSliceSprint = cmd.isSprinting;
      if (Math.hypot(cmd.moveX, cmd.moveY) > 0.01) {
        p.lastActiveTimedMoveAt = now;
      } else {
        p.lastActiveTimedMoveAt = 0;
      }

      const surv = ctx.survivalService.stepPlayerSurvival(p, sliceDt, now, shelterFn);
      if (surv.vitalsChanged) vitalsChanged = true;
      if (surv.exhaustedChanged) exhaustedChanged = true;
      if (surv.damageEvent && !damageEvent) damageEvent = surv.damageEvent;
      applySingleMovementSlice(ctx, p, sliceDt, now, surv.effectiveBaseSpeed);

      if (cmd.dt <= 0.0005) {
        p.lastProcessedInputSeq = cmd.seq;
        queue.shift();
      }
    }
  }

  const remDt = Math.max(0, dt - consumedDt);
  if (remDt > 0.0005) {
    // Never extrapolate stale movement during network jitter or after STOP
    const inActiveJitterGrace =
      typeof p.lastActiveTimedMoveAt === 'number' && now - p.lastActiveTimedMoveAt < 140;
    const savedIceVx = p.iceVx ?? 0;
    const savedIceVy = p.iceVy ?? 0;
    p.moveX = 0;
    p.moveY = 0;
    p.isSprinting = false;
    const surv = ctx.survivalService.stepPlayerSurvival(p, remDt, now, shelterFn);
    if (surv.vitalsChanged) vitalsChanged = true;
    if (surv.exhaustedChanged) exhaustedChanged = true;
    if (surv.damageEvent && !damageEvent) damageEvent = surv.damageEvent;
    applySingleMovementSlice(ctx, p, remDt, now, 0);
    if (inActiveJitterGrace && (savedIceVx !== 0 || savedIceVy !== 0)) {
      p.iceVx = savedIceVx;
      p.iceVy = savedIceVy;
    }
  }

  if (consumedDt > 0) {
    p.moveX = lastSliceMoveX;
    p.moveY = lastSliceMoveY;
    p.isSprinting = lastSliceSprint;
  }

  stepResultScratch.vitalsChanged = vitalsChanged;
  stepResultScratch.exhaustedChanged = exhaustedChanged;
  stepResultScratch.damageEvent = damageEvent;
  return stepResultScratch;
}
