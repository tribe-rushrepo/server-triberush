import type { ActiveWorldPlayer, DayPhaseName, WorldAnimalEntity } from '../../models/types.js';
import type { WorldRoomContext } from '../handlers/roomContext.js';
import {
  ARCHIPELAGO_ISLANDS,
  isStrictLandGrassPoint
} from '../terrain/islandArchipelago.js';
import {
  applyAllySeparationForce,
  computeFlankChaseVector,
  damageAnimalByNpcCore,
  findNearestHostilePredatorForNpc
} from './npcChaseSpreadHelper.js';
import { applyNpcMeleeHitPlayer, isInsidePlayerSafeSpawn } from './npcCombatAi.js';
import {
  ROAMING_WARBAND_STATE_CODE,
  type RoamingNpcWarband,
  type WorldNpcEntity
} from './npcTribeTypes.js';
import {
  ROAMING_WARBAND_CONTINENT_SPAWN_CHANCE,
  pickContinentExpeditionDest,
  rollRoamingWarbandsForContinents,
  spawnRoamingWarbandAt
} from './roamingWarbandSpawner.js';

export {
  ROAMING_WARBAND_CONTINENT_SPAWN_CHANCE,
  pickContinentExpeditionDest,
  rollRoamingWarbandsForContinents,
  spawnRoamingWarbandAt
};

const WARBAND_WAKE_RADIUS = 1480;
const WARBAND_VIEWPORT_SPOT_RADIUS = 720;
const WARBAND_LEASH_RADIUS = 1280;
const WARBAND_STALK_MAX_MS = 4600;
const WARBAND_STALK_TRIGGER_DIST = 185;
const WARBAND_BUSH_SCAN_RADIUS = 340;
const WARBAND_PREDATOR_SCAN_RADIUS = 360;
const WARBAND_MARCH_SPEED = 116;
const WARBAND_STALK_SPEED = 128;
const WARBAND_COMBAT_SPEED = 178;

const sepScratch = { mx: 0, my: 0 };
const flankScratch = { mx: 0, my: 0 };
const OFFSCREEN_DETOUR_OFFSETS = [0, 0.65, -0.65, 1.25, -1.25] as const;

function wrapAngle(a: number): number {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

function turnSmooth(cur: number, target: number, maxStep: number): number {
  const diff = wrapAngle(target - cur);
  if (Math.abs(diff) <= maxStep) return target;
  return cur + Math.sign(diff) * maxStep;
}

function getLiveMembers(wb: RoamingNpcWarband, npcsById: Map<number, WorldNpcEntity>, out: WorldNpcEntity[]): void {
  out.length = 0;
  for (let i = 0; i < wb.memberIds.length; i++) {
    const m = npcsById.get(wb.memberIds[i]);
    if (m && !m.isDead) out.push(m);
  }
}

const liveMembersScratch: WorldNpcEntity[] = [];

/**
 * Alerts every living warrior in a warband when one member is attacked by a player or predator.
 */
export function alertWarbandOnDamage(
  warbandsById: Map<number, RoamingNpcWarband>,
  npcsById: Map<number, WorldNpcEntity>,
  hitNpc: WorldNpcEntity,
  attackerPlayerId: string | null,
  attackerAnimalId: number | null,
  now: number
): void {
  if (typeof hitNpc.warbandId !== 'number') return;
  const wb = warbandsById.get(hitNpc.warbandId);
  if (!wb) return;
  if (attackerPlayerId) {
    wb.targetPlayerId = attackerPlayerId;
    wb.targetAnimalId = null;
    wb.state = 'ambush_collapse';
    wb.stateUntil = now + 9000;
  } else if (typeof attackerAnimalId === 'number' && !wb.targetPlayerId) {
    wb.targetAnimalId = attackerAnimalId;
  }
  for (let i = 0; i < wb.memberIds.length; i++) {
    const ally = npcsById.get(wb.memberIds[i]);
    if (!ally || ally.isDead) continue;
    if (attackerPlayerId) {
      ally.aggroPlayerId = attackerPlayerId;
      ally.aggroAnimalId = null;
    } else if (typeof attackerAnimalId === 'number' && !ally.aggroPlayerId) {
      ally.aggroAnimalId = attackerAnimalId;
    }
  }
}

/**
 * Triggers brief tactical morale shock across surviving warband warriors when their Tribe Leader falls!
 */
export function onWarbandLeaderKilled(
  warbandsById: Map<number, RoamingNpcWarband>,
  npcsById: Map<number, WorldNpcEntity>,
  leaderNpc: WorldNpcEntity,
  now: number
): void {
  if (!leaderNpc.isLeader || typeof leaderNpc.warbandId !== 'number') return;
  const wb = warbandsById.get(leaderNpc.warbandId);
  if (!wb || wb.leaderNpcId !== leaderNpc.id) return;
  wb.moraleBrokenUntil = now + 1650;
  wb.state = 'morale_break';
  wb.stateUntil = wb.moraleBrokenUntil;
  for (let i = 0; i < wb.memberIds.length; i++) {
    const m = npcsById.get(wb.memberIds[i]);
    if (m && !m.isDead) m.aiActivityCode = ROAMING_WARBAND_STATE_CODE.morale_break;
  }
}

function advanceWarbandMember(
  ctx: WorldRoomContext,
  npc: WorldNpcEntity,
  moveX: number,
  moveY: number,
  speed: number,
  dt: number
): void {
  const totalVx = moveX * speed + npc.kbVx;
  const totalVy = moveY * speed + npc.kbVy;
  npc.isMoving = Math.hypot(moveX, moveY) > 0.08;
  if (totalVx === 0 && totalVy === 0) return;

  const nextX = npc.x + totalVx * dt;
  const nextY = npc.y + totalVy * dt;
  if (isInsidePlayerSafeSpawn(nextX, nextY, 160)) return;
  if (!isStrictLandGrassPoint(nextX, nextY, ctx.world.size, 0.02)) return;
  const res = ctx.world.resolvePlayerPosition(nextX, nextY, npc.radius);
  npc.x = res.x;
  npc.y = res.y;
  npc.homeX = res.x;
  npc.homeY = res.y;
}

function fireWarbandArrow(ctx: WorldRoomContext, npc: WorldNpcEntity, angle: number, now: number): void {
  ctx.projectileService.spawnArrow(
    ctx,
    {
      ownerId: `npc_${npc.id}`,
      ownerShortId: 0,
      ownerTribeId: `npc_warband_${npc.warbandId ?? 0}`,
      ownerName: `[${npc.clanTag}] Archer`,
      isNpc: true,
      npcClanId: npc.clanId,
      x: npc.x + Math.cos(angle) * 32,
      y: npc.y + Math.sin(angle) * 32,
      angle,
      charge: 0.74
    },
    now
  );
}

/**
 * Steps all Roaming NPC Tribe Warbands with tiered FPS-friendly CPU budgets:
 * - Off-screen (>1480px from all players): lightweight 1 Hz virtual continent travel (0 spatial scans!)
 * - Awake (near players): 20 Hz organic wedge marching, staggered 4 Hz bush/player/predator scanning,
 *   sneaky 360-degree viewport encirclement, spread-out pincer pursuit, and bidirectional predator combat!
 */
export function stepAllRoamingWarbands(
  ctx: WorldRoomContext,
  warbandsById: Map<number, RoamingNpcWarband>,
  npcsById: Map<number, WorldNpcEntity>,
  dt: number,
  now: number,
  kbDecay: number,
  dayPhase: DayPhaseName
): void {
  if (warbandsById.size === 0) return;
  const wakeSq = WARBAND_WAKE_RADIUS * WARBAND_WAKE_RADIUS;

  for (const [wbId, wb] of Array.from(warbandsById.entries())) {
    getLiveMembers(wb, npcsById, liveMembersScratch);
    if (liveMembersScratch.length === 0) {
      warbandsById.delete(wbId);
      continue;
    }

    // Recompute squad centroid & check player wake distance
    let sumX = 0;
    let sumY = 0;
    for (let i = 0; i < liveMembersScratch.length; i++) {
      sumX += liveMembersScratch[i].x;
      sumY += liveMembersScratch[i].y;
      liveMembersScratch[i].flankSlotIndex = i;
      liveMembersScratch[i].flankSlotCount = liveMembersScratch.length;
    }
    wb.anchorX = sumX / liveMembersScratch.length;
    wb.anchorY = sumY / liveMembersScratch.length;

    let awake = Boolean(wb.targetPlayerId || wb.targetAnimalId);
    if (!awake) {
      for (const p of ctx.playersById.values()) {
        if (p.isDead) continue;
        const dx = p.x - wb.anchorX;
        const dy = p.y - wb.anchorY;
        if (dx * dx + dy * dy <= wakeSq) { awake = true; break; }
      }
    }
    wb.isAwake = awake;

    // ---- TIER 1: OFF-SCREEN 1 Hz VIRTUAL CONTINENT MIGRATION (O(1) CPU!) ----
    if (!awake) {
      if (now - wb.lastOffscreenStepAt < 1000) continue;
      const stepSec = Math.min(2.5, (now - wb.lastOffscreenStepAt) / 1000);
      wb.lastOffscreenStepAt = now;
      const dx = wb.destX - wb.anchorX;
      const dy = wb.destY - wb.anchorY;
      const dist = Math.hypot(dx, dy);
      if (dist < 160) {
        const nextDest = pickContinentExpeditionDest(ctx, wb.islandIndex, wb.anchorX, wb.anchorY);
        wb.destX = nextDest.x;
        wb.destY = nextDest.y;
        continue;
      }
      const stepD = Math.min(dist, WARBAND_MARCH_SPEED * 0.85 * stepSec);
      const baseAng = Math.atan2(dy, dx);
      const isl = ARCHIPELAGO_ISLANDS[wb.islandIndex];
      let movedOffscreen = false;
      if (isl) {
        for (let k = 0; k < OFFSCREEN_DETOUR_OFFSETS.length; k++) {
          const tryAng = baseAng + OFFSCREEN_DETOUR_OFFSETS[k];
          const nx = wb.anchorX + Math.cos(tryAng) * stepD;
          const ny = wb.anchorY + Math.sin(tryAng) * stepD;
          if (!isStrictLandGrassPoint(nx, ny, ctx.world.size, 0.03) || isInsidePlayerSafeSpawn(nx, ny, 220)) continue;
          const shiftX = nx - wb.anchorX;
          const shiftY = ny - wb.anchorY;
          wb.anchorX = nx;
          wb.anchorY = ny;
          wb.heading = tryAng;
          for (let i = 0; i < liveMembersScratch.length; i++) {
            const m = liveMembersScratch[i];
            m.x += shiftX;
            m.y += shiftY;
            m.homeX = m.x;
            m.homeY = m.y;
            m.angle = wb.heading;
            m.isMoving = true;
          }
          movedOffscreen = true;
          break;
        }
      }
      if (!movedOffscreen) {
        const nextDest = pickContinentExpeditionDest(ctx, wb.islandIndex, wb.anchorX, wb.anchorY);
        wb.destX = nextDest.x;
        wb.destY = nextDest.y;
      }
      continue;
    }

    // ---- TIER 2: AWAKE 20 Hz SMART SQUAD AI ----
    for (let i = 0; i < liveMembersScratch.length; i++) {
      const m = liveMembersScratch[i];
      m.kbVx *= kbDecay;
      m.kbVy *= kbDecay;
      if (Math.hypot(m.kbVx, m.kbVy) < 4) { m.kbVx = 0; m.kbVy = 0; }
    }

    // Validate existing targets
    let targetPlayer: ActiveWorldPlayer | null = null;
    if (wb.targetPlayerId) {
      const p = ctx.playersById.get(wb.targetPlayerId);
      if (
        p && !p.isDead && !(p.isAirborneInViper || p.skyWalk) &&
        now >= p.spawnProtectedUntil &&
        !isInsidePlayerSafeSpawn(p.x, p.y, 150) &&
        Math.hypot(p.x - wb.anchorX, p.y - wb.anchorY) <= WARBAND_LEASH_RADIUS
      ) {
        targetPlayer = p;
      } else {
        wb.targetPlayerId = null;
        for (let i = 0; i < liveMembersScratch.length; i++) liveMembersScratch[i].aggroPlayerId = null;
      }
    }

    let targetAnimal: WorldAnimalEntity | null = null;
    if (!targetPlayer && typeof wb.targetAnimalId === 'number') {
      const a = ctx.animalService.animalsById.get(wb.targetAnimalId);
      if (a && !a.isDead && !a.isHiddenByCycle && Math.hypot(a.x - wb.anchorX, a.y - wb.anchorY) <= 720) {
        targetAnimal = a;
      } else {
        wb.targetAnimalId = null;
        for (let i = 0; i < liveMembersScratch.length; i++) liveMembersScratch[i].aggroAnimalId = null;
      }
    }

    // Staggered 4 Hz spatial sensor scan (players near viewport, hostile predators, and nearby bushes!)
    const canScan = now - wb.lastScanAt >= 250;
    if (canScan) {
      wb.lastScanAt = now;
      if (!targetPlayer) {
        let bestD = WARBAND_VIEWPORT_SPOT_RADIUS;
        for (const p of ctx.playersById.values()) {
          if (p.isDead || p.isAirborneInViper || p.skyWalk || now < p.spawnProtectedUntil) continue;
          if (isInsidePlayerSafeSpawn(p.x, p.y, 160)) continue;
          const d = Math.hypot(p.x - wb.anchorX, p.y - wb.anchorY);
          if (d <= bestD) { bestD = d; targetPlayer = p; }
        }
        if (targetPlayer) {
          wb.targetPlayerId = targetPlayer.id;
          wb.targetAnimalId = null;
          wb.state = bestD <= WARBAND_STALK_TRIGGER_DIST ? 'ambush_collapse' : 'stalk_surround';
          wb.stateUntil = now + WARBAND_STALK_MAX_MS;
          for (let i = 0; i < liveMembersScratch.length; i++) {
            liveMembersScratch[i].aggroPlayerId = targetPlayer.id;
            liveMembersScratch[i].aggroAnimalId = null;
          }
        }
      }
      if (!targetPlayer && !targetAnimal) {
        const pred = findNearestHostilePredatorForNpc(ctx, wb.anchorX, wb.anchorY, WARBAND_PREDATOR_SCAN_RADIUS);
        if (pred) {
          targetAnimal = pred;
          wb.targetAnimalId = pred.id;
          for (let i = 0; i < liveMembersScratch.length; i++) liveMembersScratch[i].aggroAnimalId = pred.id;
        }
      }
      // Curious bush probe scan while marching during daytime
      if (!targetPlayer && !targetAnimal && wb.state === 'march' && now >= wb.nextProbeAt) {
        const bushes = ctx.world.queryNearbyBushes(wb.anchorX, wb.anchorY);
        let picked = null;
        for (let i = 0; i < bushes.length; i++) {
          const b = bushes[i];
          if (b.destroyedAt !== null || b.kind === 12) continue;
          const d = Math.hypot(b.x - wb.anchorX, b.y - wb.anchorY);
          if (d >= 55 && d <= WARBAND_BUSH_SCAN_RADIUS) { picked = b; break; }
        }
        wb.nextProbeAt = now + 11_000 + Math.floor(Math.random() * 8000);
        if (picked) {
          wb.state = 'probe_bush';
          wb.probeBushId = picked.id;
          wb.probeBushX = picked.x;
          wb.probeBushY = picked.y;
          wb.stateUntil = now + 2600 + Math.floor(Math.random() * 900);
        }
      }
    }

    // ---- STATE TRANSITIONS ----
    if (now < wb.moraleBrokenUntil) {
      wb.state = 'morale_break';
    } else if (targetPlayer) {
      if (wb.state !== 'stalk_surround' && wb.state !== 'ambush_collapse') {
        wb.state = 'stalk_surround';
        wb.stateUntil = now + WARBAND_STALK_MAX_MS;
      }
      if (wb.state === 'stalk_surround') {
        let readyCount = 0;
        let closeBreak = false;
        for (let i = 0; i < liveMembersScratch.length; i++) {
          const m = liveMembersScratch[i];
          const d = Math.hypot(targetPlayer.x - m.x, targetPlayer.y - m.y);
          if (d <= WARBAND_STALK_TRIGGER_DIST || now - m.lastDamagedAt < 700) { closeBreak = true; break; }
          const goalAng = targetPlayer.angle + ((i / liveMembersScratch.length) * Math.PI * 2);
          const curAng = Math.atan2(m.y - targetPlayer.y, m.x - targetPlayer.x);
          if (Math.abs(wrapAngle(goalAng - curAng)) < 0.42 && d <= 420) readyCount++;
        }
        if (closeBreak || readyCount >= Math.ceil(liveMembersScratch.length * 0.7) || now >= wb.stateUntil) {
          wb.state = 'ambush_collapse';
          wb.stateUntil = now + 10_000;
        }
      }
    } else if (targetAnimal) {
      wb.state = 'ambush_collapse';
    } else {
      if (wb.state === 'stalk_surround' || wb.state === 'ambush_collapse' || wb.state === 'morale_break') {
        wb.state = 'march';
      } else if (wb.state === 'probe_bush' && now >= wb.stateUntil) {
        wb.state = 'march';
        wb.probeBushId = null;
      } else if (wb.state === 'night_watch' && (dayPhase !== 'NIGHTTIME' || now >= wb.stateUntil)) {
        wb.state = 'march';
      } else if (wb.state === 'march' && dayPhase === 'NIGHTTIME' && Math.random() < 0.002) {
        // Brief 6-second defensive night watch scan before continuing migration
        wb.state = 'night_watch';
        wb.stateUntil = now + 6000;
      }
    }

    // Advance macro destination during march
    if (wb.state === 'march') {
      const dxD = wb.destX - wb.anchorX;
      const dyD = wb.destY - wb.anchorY;
      const dDest = Math.hypot(dxD, dyD);
      if (dDest < 140) {
        const nextDest = pickContinentExpeditionDest(ctx, wb.islandIndex, wb.anchorX, wb.anchorY);
        wb.destX = nextDest.x;
        wb.destY = nextDest.y;
      } else {
        wb.heading = turnSmooth(wb.heading, Math.atan2(dyD, dxD), dt * 2.4);
      }
    }

    const actCode = ROAMING_WARBAND_STATE_CODE[wb.state];
    const cosH = Math.cos(wb.heading);
    const sinH = Math.sin(wb.heading);

    // ---- STEP EACH WARBAND MEMBER ----
    for (let i = 0; i < liveMembersScratch.length; i++) {
      const m = liveMembersScratch[i];
      m.aiActivityCode = actCode;
      let moveX = 0;
      let moveY = 0;
      let speed = m.role === 'bow' ? 148 : WARBAND_COMBAT_SPEED;

      if (wb.state === 'morale_break') {
        // Brief scatter/falter after Tribe Leader falls
        const angOut = Math.atan2(m.y - wb.anchorY, m.x - wb.anchorX) + (i % 2 === 0 ? 0.35 : -0.35);
        moveX = Math.cos(angOut);
        moveY = Math.sin(angOut);
        speed = 140;
        m.angle = turnSmooth(m.angle, angOut, dt * 7);
        m.bowChargeStartedAt = 0;
      } else if (wb.state === 'stalk_surround' && targetPlayer) {
        // SNEAKY 360-DEGREE VIEWPORT ENCIRCLEMENT: orbit around perimeter, eyes locked on target!
        const sectorAng = targetPlayer.angle + ((i / liveMembersScratch.length) * Math.PI * 2);
        const ringR = m.role === 'bow' ? 350 : m.isLeader ? 275 : 245;
        const curAng = Math.atan2(m.y - targetPlayer.y, m.x - targetPlayer.x);
        const curR = Math.hypot(m.x - targetPlayer.x, m.y - targetPlayer.y) || 1;
        const angDiff = wrapAngle(sectorAng - curAng);
        let goalX = targetPlayer.x + Math.cos(sectorAng) * ringR;
        let goalY = targetPlayer.y + Math.sin(sectorAng) * ringR;
        if (Math.abs(angDiff) > 0.34) {
          const stepAng = curAng + Math.sign(angDiff) * 0.48;
          const orbitR = Math.max(ringR, curR * 0.94);
          goalX = targetPlayer.x + Math.cos(stepAng) * orbitR;
          goalY = targetPlayer.y + Math.sin(stepAng) * orbitR;
        }
        const gx = goalX - m.x;
        const gy = goalY - m.y;
        const gd = Math.hypot(gx, gy);
        if (gd > 16) {
          moveX = gx / gd;
          moveY = gy / gd;
        }
        speed = WARBAND_STALK_SPEED;
        m.angle = turnSmooth(m.angle, Math.atan2(targetPlayer.y - m.y, targetPlayer.x - m.x), dt * 8);
        if (m.role === 'bow' && curR <= 520 && now >= m.bowReloadUntil) {
          if (m.bowChargeStartedAt <= 0) m.bowChargeStartedAt = now;
        }
      } else if (wb.state === 'ambush_collapse' && targetPlayer) {
        // SPREAD-OUT 360-DEGREE PINCER PURSUIT & ATTACK (NEVER SINGLE-FILE!)
        const desiredRange = m.role === 'bow' ? 305 : m.role === 'spear' ? 120 : 80;
        const fvec = computeFlankChaseVector(m, targetPlayer.x, targetPlayer.y, desiredRange, targetPlayer.vx, targetPlayer.vy, flankScratch);
        moveX = fvec.mx;
        moveY = fvec.my;
        const dx = targetPlayer.x - m.x;
        const dy = targetPlayer.y - m.y;
        const dist = Math.hypot(dx, dy);
        m.angle = Math.atan2(dy, dx);

        if (m.role === 'bow') {
          if (dist <= 540 && now >= m.bowReloadUntil) {
            if (m.bowChargeStartedAt <= 0) m.bowChargeStartedAt = now;
            const charge = Math.min(1, (now - m.bowChargeStartedAt) / 880);
            speed *= Math.max(0.55, 0.88 - 0.32 * charge);
            if (charge >= 1) {
              m.bowChargeStartedAt = 0;
              m.bowReloadUntil = now + 900;
              fireWarbandArrow(ctx, m, m.angle, now);
            }
          } else {
            m.bowChargeStartedAt = 0;
          }
        } else if (dist <= desiredRange + 16 && now - m.lastAttackAt >= (m.isLeader ? 650 : 760)) {
          m.lastAttackAt = now;
          m.swingUntil = now + 300;
          applyNpcMeleeHitPlayer(ctx, m, targetPlayer, now);
        }
      } else if (targetAnimal) {
        // BIDIRECTIONAL WARBAND VS PREDATOR COMBAT!
        const desiredRange = m.role === 'bow' ? 300 : m.role === 'spear' ? 118 + targetAnimal.radius : 76 + targetAnimal.radius;
        const fvec = computeFlankChaseVector(m, targetAnimal.x, targetAnimal.y, desiredRange, 0, 0, flankScratch);
        moveX = fvec.mx;
        moveY = fvec.my;
        const dx = targetAnimal.x - m.x;
        const dy = targetAnimal.y - m.y;
        const dist = Math.hypot(dx, dy);
        m.angle = Math.atan2(dy, dx);

        if (m.role === 'bow') {
          if (dist <= 520 && now >= m.bowReloadUntil) {
            if (m.bowChargeStartedAt <= 0) m.bowChargeStartedAt = now;
            const charge = Math.min(1, (now - m.bowChargeStartedAt) / 880);
            speed *= Math.max(0.56, 0.88 - 0.32 * charge);
            if (charge >= 1) {
              m.bowChargeStartedAt = 0;
              m.bowReloadUntil = now + 920;
              fireWarbandArrow(ctx, m, m.angle, now);
            }
          } else {
            m.bowChargeStartedAt = 0;
          }
        } else if (dist <= desiredRange + 16 && now - m.lastAttackAt >= (m.isLeader ? 680 : 780)) {
          m.lastAttackAt = now;
          m.swingUntil = now + 300;
          const dmg = m.isLeader ? 16 : m.role === 'sword' ? 14 : 11;
          const nx = dist > 0.01 ? dx / dist : Math.cos(m.angle);
          const ny = dist > 0.01 ? dy / dist : Math.sin(m.angle);
          damageAnimalByNpcCore(ctx, targetAnimal, m.id, dmg, nx, ny, 210, m.role === 'spear' ? 'stone_spear' : 'stone_sword', now);
        }
      } else if (wb.state === 'probe_bush') {
        // CURIOUS BUSH PROBING & HIDDEN-PLAYER FLUSH!
        m.bowChargeStartedAt = 0;
        const isProber = m.role === 'spear' && i <= 1;
        if (isProber) {
          const angB = Math.atan2(wb.probeBushY - m.y, wb.probeBushX - m.x);
          const dB = Math.hypot(wb.probeBushX - m.x, wb.probeBushY - m.y);
          m.angle = turnSmooth(m.angle, angB, dt * 8);
          if (dB > 56) {
            moveX = Math.cos(angB);
            moveY = Math.sin(angB);
            speed = 122;
          } else if (now - m.lastAttackAt >= 1050) {
            m.lastAttackAt = now;
            m.swingUntil = now + 320; // Spear poke anim + frontend bush rustle trigger!
            // Check if any player is hiding inside this bush -> FLUSH INTO AMBUSH!
            for (const p of ctx.playersById.values()) {
              if (p.isDead || p.isAirborneInViper || p.skyWalk || now < p.spawnProtectedUntil) continue;
              if (Math.hypot(p.x - wb.probeBushX, p.y - wb.probeBushY) <= 74) {
                wb.targetPlayerId = p.id;
                wb.state = 'ambush_collapse';
                wb.stateUntil = now + 10_000;
                for (let k = 0; k < liveMembersScratch.length; k++) liveMembersScratch[k].aggroPlayerId = p.id;
                break;
              }
            }
          }
        } else {
          // Chief & Archers hold perimeter facing bush & scanning flanks
          const watchAng = Math.atan2(wb.probeBushY - m.y, wb.probeBushX - m.x) + (m.role === 'bow' ? Math.sin(now * 0.002 + i) * 0.85 : 0);
          m.angle = turnSmooth(m.angle, watchAng, dt * 5);
        }
      } else if (wb.state === 'night_watch') {
        m.bowChargeStartedAt = 0;
        const watchAng = m.isLeader ? wb.heading + Math.sin(now * 0.0012) * 1.1 : ((i / liveMembersScratch.length) * Math.PI * 2);
        const gx = wb.anchorX + (m.isLeader ? 0 : Math.cos(watchAng) * 68);
        const gy = wb.anchorY + (m.isLeader ? 0 : Math.sin(watchAng) * 68);
        const dG = Math.hypot(gx - m.x, gy - m.y);
        if (dG > 14) { moveX = (gx - m.x) / dG; moveY = (gy - m.y) / dG; speed = 92; }
        m.angle = turnSmooth(m.angle, watchAng + Math.sin(now * 0.0016 + i) * 0.5, dt * 4.5);
      } else {
        // CONTINUOUS CONTINENT WEDGE MARCH (Leader center, Spearmen wide front flanks, Archers wide rear!)
        m.bowChargeStartedAt = 0;
        const fwd = m.isLeader ? 0 : m.role === 'spear' ? 62 : -58;
        const side = m.isLeader ? 0 : (i % 2 === 0 ? 1 : -1) * (46 + Math.floor(i / 2) * 16);
        const targetX = wb.anchorX + cosH * (fwd + 90) - sinH * side;
        const targetY = wb.anchorY + sinH * (fwd + 90) + cosH * side;
        const dxM = targetX - m.x;
        const dyM = targetY - m.y;
        const dM = Math.hypot(dxM, dyM);
        if (dM > 8) {
          moveX = dxM / dM;
          moveY = dyM / dM;
        }
        speed = WARBAND_MARCH_SPEED;
        const glance = m.role === 'bow' ? Math.sin(now * 0.0018 + i * 1.7) * 0.45 : 0;
        m.angle = turnSmooth(m.angle, Math.atan2(moveY || sinH, moveX || cosH) + glance, dt * 5.8);
      }

      // ALWAYS apply ally separation so warriors never bunch up in a single line!
      const sep = applyAllySeparationForce(m, npcsById, moveX, moveY, sepScratch, 64);
      advanceWarbandMember(ctx, m, sep.mx, sep.my, speed, dt);
    }
  }
}
