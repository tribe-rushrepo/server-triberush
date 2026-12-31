import { CONFIG } from '../../config/index.js';
import type { ActiveWorldPlayer, WorldPlacedTotem } from '../../models/types.js';
import {
  findOccludingWallOrClosedGate,
  getClosedWallGateHalfExtents,
  getWallHalfExtents
} from '../handlers/building/StructureWallOcclusionHelper.js';
import { damageWallOrBuildingCore } from '../handlers/building/StructuralBuildingDamageHandler.js';
import { isPointInsideEnclosedStructure } from '../handlers/building/BoxHutInteriorHelper.js';
import { startBrokenTotemCollapseCore } from '../handlers/building/TotemLifecycleHandler.js';
import type { WorldRoomContext } from '../handlers/roomContext.js';
import {
  applyAllySeparationForce,
  computeFlankChaseVector,
  damageAnimalByNpcCore,
  findNearestHostilePredatorForNpc
} from './npcChaseSpreadHelper.js';
import {
  BINARY_PACKET_NPC_SNAPSHOT,
  NPC_SNAPSHOT_HEADER_BYTES,
  NPC_SNAPSHOT_STRIDE,
  type NpcTribeCamp,
  type WorldNpcEntity
} from './npcTribeTypes.js';

const npcSpreadScratch = { mx: 0, my: 0 };
const npcSepScratch = { mx: 0, my: 0 };

function turnAngleSmoothly(cur: number, target: number, maxStep: number): number {
  let diff = target - cur;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  if (Math.abs(diff) <= maxStep) return target;
  return cur + Math.sign(diff) * maxStep;
}

function pickNaturalNpcRoamTarget(ctx: WorldRoomContext, npc: WorldNpcEntity): { x: number; y: number } {
  const maxR = Math.max(260, Math.min(430, npc.patrolRadius + 140));
  for (let tries = 0; tries < 10; tries++) {
    const ang = Math.random() * Math.PI * 2;
    const dist = 85 + Math.random() * (maxR - 85);
    const candX = npc.homeX + Math.cos(ang) * dist;
    const candY = npc.homeY + Math.sin(ang) * dist;
    if (isInsidePlayerSafeSpawn(candX, candY, 170)) continue;
    if (ctx.world.overlapsWaterOrMud(candX, candY, 34)) continue;
    if (isPointInsideEnclosedStructure(ctx.placedStructures, candX, candY, 26)) continue;
    if (ctx.world.overlapsAnySolid(candX, candY, 26)) continue;
    return { x: candX, y: candY };
  }
  return { x: npc.x, y: npc.y };
}

export function isInsidePlayerSafeSpawn(x: number, y: number, extraBuffer = 180): boolean {
  return (
    Math.hypot(x - CONFIG.SPAWN_CENTER, y - CONFIG.SPAWN_CENTER) <=
    CONFIG.SPAWN_CLEARING_RADIUS + extraBuffer
  );
}

export function stepSingleNpcAi(
  ctx: WorldRoomContext,
  campsById: Map<number, NpcTribeCamp>,
  npc: WorldNpcEntity,
  dt: number,
  now: number,
  kbDecay: number,
  allNpcs?: ReadonlyMap<number, WorldNpcEntity>
): void {
  npc.kbVx *= kbDecay;
  npc.kbVy *= kbDecay;
  if (Math.hypot(npc.kbVx, npc.kbVy) < 4) { npc.kbVx = 0; npc.kbVy = 0; }

  const spotRadius = npc.isRaider ? CONFIG.NPC_RAID_PLAYER_SPOT_RADIUS : CONFIG.NPC_TRIBE_AGGRO_RADIUS;
  let targetPlayer: ActiveWorldPlayer | null = null;
  if (npc.aggroPlayerId) {
    const existing = ctx.playersById.get(npc.aggroPlayerId);
    if (
      existing &&
      !existing.isDead &&
      !(existing.isAirborneInViper || existing.skyWalk) &&
      now >= existing.spawnProtectedUntil &&
      !isInsidePlayerSafeSpawn(existing.x, existing.y, 140) &&
      Math.hypot(existing.x - npc.homeX, existing.y - npc.homeY) <= (npc.isRaider ? 1100 : CONFIG.NPC_TRIBE_LEASH_RADIUS)
    ) {
      targetPlayer = existing;
    } else {
      npc.aggroPlayerId = null;
    }
  }
  if (!targetPlayer) {
    let bestD = spotRadius;
    for (const p of ctx.playersById.values()) {
      if (p.isDead || p.isAirborneInViper || p.skyWalk || now < p.spawnProtectedUntil) continue;
      if (isInsidePlayerSafeSpawn(p.x, p.y, 140)) continue;
      const d = Math.hypot(p.x - npc.x, p.y - npc.y);
      if (d <= bestD) { bestD = d; targetPlayer = p; }
    }
    if (targetPlayer) npc.aggroPlayerId = targetPlayer.id;
  }

  // If no player target (and not raiding a player base), check nearby hostile predators!
  let targetAnimal = null;
  if (!targetPlayer && !npc.isRaider) {
    if (typeof npc.aggroAnimalId === 'number') {
      const exA = ctx.animalService.animalsById.get(npc.aggroAnimalId);
      if (exA && !exA.isDead && !exA.isHiddenByCycle && Math.hypot(exA.x - npc.homeX, exA.y - npc.homeY) <= CONFIG.NPC_TRIBE_LEASH_RADIUS) {
        targetAnimal = exA;
      } else {
        npc.aggroAnimalId = null;
      }
    }
    if (!targetAnimal && now >= npc.spawnProtectedUntil && ((Math.floor(now / 250) + npc.id) % 2 === 0)) {
      const pred = findNearestHostilePredatorForNpc(ctx, npc.x, npc.y, 320);
      if (pred) {
        targetAnimal = pred;
        npc.aggroAnimalId = pred.id;
      }
    }
  }

  let moveX = 0;
  let moveY = 0;
  let speed = npc.role === 'bow' ? 148 : 168;

  if (targetPlayer) {
    if (now < npc.spawnProtectedUntil) npc.spawnProtectedUntil = 0;
    if (npc.campId !== null) {
      const camp = campsById.get(npc.campId);
      if (camp) camp.lastCombatAt = now;
    }
    const dx = targetPlayer.x - npc.x;
    const dy = targetPlayer.y - npc.y;
    const dist = Math.hypot(dx, dy);
    npc.angle = Math.atan2(dy, dx);

    const desiredRange = npc.role === 'bow' ? 295 : npc.role === 'spear' ? 118 : 76;
    const fvec = computeFlankChaseVector(npc, targetPlayer.x, targetPlayer.y, desiredRange, targetPlayer.vx, targetPlayer.vy, npcSpreadScratch);
    moveX = fvec.mx;
    moveY = fvec.my;

    if (npc.role === 'bow') {
      if (dist <= 520 && now >= npc.bowReloadUntil) {
        if (npc.bowChargeStartedAt <= 0) npc.bowChargeStartedAt = now;
        const charge = Math.min(1, (now - npc.bowChargeStartedAt) / 900);
        speed *= Math.max(0.52, 0.86 - 0.34 * charge);
        if (charge >= 1) {
          npc.bowChargeStartedAt = 0;
          npc.bowReloadUntil = now + 900;
          ctx.projectileService.spawnArrow(
            ctx,
            {
              ownerId: `npc_${npc.id}`,
              ownerShortId: 0,
              ownerTribeId: npc.campId !== null ? `npc_tribe_${npc.campId}` : `npc_raid_${npc.raidId}`,
              ownerName: `[${npc.clanTag}] Archer`,
              isNpc: true,
              npcClanId: npc.clanId,
              x: npc.x + Math.cos(npc.angle) * 32,
              y: npc.y + Math.sin(npc.angle) * 32,
              angle: npc.angle,
              charge: 0.72
            },
            now
          );
        }
      } else {
        npc.bowChargeStartedAt = 0;
      }
    } else if (dist <= desiredRange + 14 && now - npc.lastAttackAt >= (npc.role === 'spear' ? 780 : 680)) {
      npc.lastAttackAt = now;
      npc.swingUntil = now + 300;
      applyNpcMeleeHitPlayer(ctx, npc, targetPlayer, now);
    }
  } else if (targetAnimal) {
    if (now < npc.spawnProtectedUntil) npc.spawnProtectedUntil = 0;
    const dx = targetAnimal.x - npc.x;
    const dy = targetAnimal.y - npc.y;
    const dist = Math.hypot(dx, dy);
    npc.angle = Math.atan2(dy, dx);
    const desiredRange = npc.role === 'bow' ? 290 : (npc.role === 'spear' ? 116 : 74) + targetAnimal.radius;
    const fvec = computeFlankChaseVector(npc, targetAnimal.x, targetAnimal.y, desiredRange, 0, 0, npcSpreadScratch);
    moveX = fvec.mx;
    moveY = fvec.my;

    if (npc.role === 'bow') {
      if (dist <= 520 && now >= npc.bowReloadUntil) {
        if (npc.bowChargeStartedAt <= 0) npc.bowChargeStartedAt = now;
        const charge = Math.min(1, (now - npc.bowChargeStartedAt) / 900);
        speed *= Math.max(0.54, 0.86 - 0.32 * charge);
        if (charge >= 1) {
          npc.bowChargeStartedAt = 0;
          npc.bowReloadUntil = now + 900;
          ctx.projectileService.spawnArrow(
            ctx,
            {
              ownerId: `npc_${npc.id}`,
              ownerShortId: 0,
              ownerTribeId: npc.campId !== null ? `npc_tribe_${npc.campId}` : `npc_raid_${npc.raidId}`,
              ownerName: `[${npc.clanTag}] Archer`,
              isNpc: true,
              npcClanId: npc.clanId,
              x: npc.x + Math.cos(npc.angle) * 32,
              y: npc.y + Math.sin(npc.angle) * 32,
              angle: npc.angle,
              charge: 0.72
            },
            now
          );
        }
      } else {
        npc.bowChargeStartedAt = 0;
      }
    } else if (dist <= desiredRange + 16 && now - npc.lastAttackAt >= (npc.role === 'spear' ? 780 : 680)) {
      npc.lastAttackAt = now;
      npc.swingUntil = now + 300;
      const nx = dist > 0.01 ? dx / dist : Math.cos(npc.angle);
      const ny = dist > 0.01 ? dy / dist : Math.sin(npc.angle);
      damageAnimalByNpcCore(
        ctx, targetAnimal, npc.id, npc.role === 'sword' ? 14 : 11, nx, ny, 210,
        npc.role === 'sword' ? 'stone_sword' : 'stone_spear', now
      );
    }
  } else if (npc.isRaider && npc.targetTotemId !== null) {
    const totem = ctx.placedTotems.get(npc.targetTotemId);
    if (totem) {
      const dx = totem.x - npc.x;
      const dy = totem.y - npc.y;
      const dist = Math.hypot(dx, dy);
      npc.angle = Math.atan2(dy, dx);
      const attackDist = npc.role === 'bow' ? 280 : 88;
      if (dist > attackDist) { moveX = dx / Math.max(1, dist); moveY = dy / Math.max(1, dist); }
      if (now - npc.lastAttackAt >= 900) tryRaiderSiegeStrike(ctx, npc, totem, now);
    }
  } else {
    // Natural player-like camp roaming: walk to a waypoint, pause & stand still, look around smoothly, then stroll on!
    npc.bowChargeStartedAt = 0;
    if (typeof npc.roamTargetX !== 'number' || typeof npc.roamTargetY !== 'number') {
      const initPt = pickNaturalNpcRoamTarget(ctx, npc);
      npc.roamTargetX = initPt.x;
      npc.roamTargetY = initPt.y;
      if (typeof npc.roamWaitUntil !== 'number') {
        npc.roamWaitUntil = now + 800 + Math.floor(Math.random() * 1800);
      }
      npc.roamGlanceUntil = now + 700;
      npc.roamLookAngle = npc.angle;
      npc.roamStuckSec = 0;
    }

    const waitUntil = npc.roamWaitUntil ?? 0;
    if (now < waitUntil) {
      // Standing still like an idle player, occasionally glancing around smoothly
      if (now >= (npc.roamGlanceUntil ?? 0)) {
        npc.roamGlanceUntil = now + 1100 + Math.floor(Math.random() * 1800);
        const turnOffset = (Math.random() - 0.5) * 2.4;
        npc.roamLookAngle = npc.angle + turnOffset;
      }
      npc.angle = turnAngleSmoothly(npc.angle, npc.roamLookAngle ?? npc.angle, dt * 3.8);
    } else {
      const dx = npc.roamTargetX - npc.x;
      const dy = npc.roamTargetY - npc.y;
      const d = Math.hypot(dx, dy);
      if (d <= 22 || (npc.roamStuckSec ?? 0) >= 0.75) {
        // Reached destination (or bumped an obstacle) -> stop naturally for 1.5 - 4.4 seconds!
        npc.roamWaitUntil = now + 1500 + Math.floor(Math.random() * 2900);
        npc.roamGlanceUntil = now + 650 + Math.floor(Math.random() * 900);
        npc.roamLookAngle = npc.angle + (Math.random() - 0.5) * 1.6;
        npc.roamStuckSec = 0;
        const nextPt = pickNaturalNpcRoamTarget(ctx, npc);
        npc.roamTargetX = nextPt.x;
        npc.roamTargetY = nextPt.y;
      } else {
        moveX = dx / d;
        moveY = dy / d;
        speed = npc.role === 'bow' ? 112 : 126;
        npc.angle = turnAngleSmoothly(npc.angle, Math.atan2(dy, dx), dt * 6.8);
      }
    }
  }

  if (allNpcs && (targetPlayer || targetAnimal || npc.isRaider || Math.hypot(moveX, moveY) > 0.05)) {
    const sep = applyAllySeparationForce(npc, allNpcs, moveX, moveY, npcSepScratch, 60);
    moveX = sep.mx;
    moveY = sep.my;
  }

  const totalVx = moveX * speed + npc.kbVx;
  const totalVy = moveY * speed + npc.kbVy;
  npc.isMoving = Math.hypot(moveX, moveY) > 0.08;
  if (totalVx !== 0 || totalVy !== 0) {
    const prevX = npc.x;
    const prevY = npc.y;
    const nextX = npc.x + totalVx * dt;
    const nextY = npc.y + totalVy * dt;
    if (!isInsidePlayerSafeSpawn(nextX, nextY, 160)) {
      const res = ctx.world.resolvePlayerPosition(nextX, nextY, npc.radius);
      npc.x = res.x;
      npc.y = res.y;
    }
    if (!targetPlayer && !targetAnimal && npc.isMoving) {
      const movedDist = Math.hypot(npc.x - prevX, npc.y - prevY);
      if (movedDist < speed * dt * 0.25) npc.roamStuckSec = (npc.roamStuckSec ?? 0) + dt;
      else npc.roamStuckSec = 0;
    }
  }
}

export function applyNpcMeleeHitPlayer(
  ctx: WorldRoomContext,
  npc: WorldNpcEntity,
  victim: ActiveWorldPlayer,
  now: number
): void {
  if (victim.isDead || victim.skyWalk || now < victim.spawnProtectedUntil) return;
  if (victim.isAdmin && victim.hasLimitless && victim.limitlessActive && victim.infinityActive) {
    ctx.broadcastProximityEvent(victim.x, victim.y, {
      type: 'LIMITLESS_FX',
      kind: 'infinity_deflect',
      casterShortId: victim.shortId,
      x: Math.round(victim.x),
      y: Math.round(victim.y),
      angle: Number(Math.atan2(npc.y - victim.y, npc.x - victim.x).toFixed(3))
    });
    return;
  }
  const dmg = npc.isLeader ? 16 : npc.role === 'sword' ? 14 : 11;
  const dx = victim.x - npc.x;
  const dy = victim.y - npc.y;
  const d = Math.max(1, Math.hypot(dx, dy));
  victim.hp = Math.max(0, victim.hp - dmg);
  victim.lastDamagedAt = now;
  victim.combatUntil = now + CONFIG.COMBAT_MODE_MS;
  victim.kbVx = (dx / d) * 230;
  victim.kbVy = (dy / d) * 230;

  ctx.broadcastProximityEvent(victim.x, victim.y, {
    type: 'PLAYER_HIT',
    targetShortId: victim.shortId,
    attackerShortId: 0,
    damage: dmg,
    hp: victim.hp,
    maxHp: victim.maxHp,
    dirX: Number((dx / d).toFixed(3)),
    dirY: Number((dy / d).toFixed(3)),
    weaponId: npc.role === 'sword' ? 'stone_sword' : 'stone_spear',
    attackerCombatRemainingMs: 0,
    targetCombatRemainingMs: CONFIG.COMBAT_MODE_MS
  });

  if (victim.hp <= 0) {
    const label = `[${npc.clanTag}] ${npc.isLeader ? 'Chief' : npc.role === 'sword' ? 'Swordsman' : 'Spearman'}`;
    ctx.combatService.handlePlayerDeath(victim, null, `Defeated by ${label}`, {
      onSpawnDrop: (itemId, count, ox, oy, dur) => ctx.spawnGroundDrop(itemId, count, ox, oy, undefined, undefined, false, dur),
      onBroadcastProximityEvent: (x, y, payload) => ctx.broadcastProximityEvent(x, y, payload),
      onBroadcastGlobalEvent: (payload) => ctx.emitRosterEvent(payload),
      onSendPlayerEvent: (pid, payload) => ctx.emitPlayerEvent(pid, payload),
      onSyncInventory: (v) => ctx.syncPlayerInventory(v),
      onPlayerDied: (v) => {
        ctx.clearPlayerInventoryPersistence(v.id);
        ctx.clearSessionResume(v.id);
      }
    });
  } else {
    ctx.syncPlayerInventory(victim);
  }
}

function tryRaiderSiegeStrike(
  ctx: WorldRoomContext,
  npc: WorldNpcEntity,
  totem: WorldPlacedTotem,
  now: number
): void {
  const siegeDmg = npc.role === 'bow' ? 8 : 18;
  const occ = findOccludingWallOrClosedGate(
    npc.x, npc.y, totem.x, totem.y,
    ctx.placedWalls.values(), ctx.placedStructures.values()
  );
  if (occ) {
    if (occ.kind === 'wall') {
      const w = occ.wall;
      const { halfW, halfH } = getWallHalfExtents(w);
      const cx = Math.max(w.x - halfW, Math.min(npc.x, w.x + halfW));
      const cy = Math.max(w.y - halfH, Math.min(npc.y, w.y + halfH));
      if (Math.hypot(cx - npc.x, cy - npc.y) <= (npc.role === 'bow' ? 300 : 112)) {
        npc.lastAttackAt = now;
        npc.swingUntil = now + 280;
        damageWallOrBuildingCore(ctx, w.id, siegeDmg, now);
      }
      return;
    }
    const gate = occ.structure;
    const { halfW, halfH } = getClosedWallGateHalfExtents(gate);
    const cx = Math.max(gate.x - halfW, Math.min(npc.x, gate.x + halfW));
    const cy = Math.max(gate.y - halfH, Math.min(npc.y, gate.y + halfH));
    if (Math.hypot(cx - npc.x, cy - npc.y) <= (npc.role === 'bow' ? 300 : 112)) {
      npc.lastAttackAt = now;
      npc.swingUntil = now + 280;
      gate.hp = Math.max(0, gate.hp - siegeDmg);
      gate.lastDamagedAt = now;
      const destroyed = gate.hp <= 0;
      if (destroyed) {
        ctx.removeStructureEntity(gate);
        ctx.spawnGroundDrop('wood', 6, gate.x, gate.y);
        ctx.markWorldStateDirty();
      }
      const payload = { type: 'STRUCTURE_HIT', id: gate.id, hp: gate.hp, maxHp: gate.maxHp, destroyed };
      if (destroyed) ctx.emitRosterEvent(payload);
      else ctx.broadcastProximityEvent(gate.x, gate.y, payload);
    }
    return;
  }

  const dist = Math.hypot(totem.x - npc.x, totem.y - npc.y);
  if (dist <= (npc.role === 'bow' ? 320 : 105)) {
    npc.lastAttackAt = now;
    npc.swingUntil = now + 280;
    totem.hp = Math.max(0, totem.hp - siegeDmg);
    totem.lastDamagedAt = now;
    const destroyed = totem.hp <= 0;
    if (destroyed) {
      ctx.placedTotems.delete(totem.id);
      ctx.world.removeSolidCollider('totem', totem.id, totem.x, totem.y, totem.radius);
      startBrokenTotemCollapseCore(ctx, totem, now);
      ctx.markWorldStateDirty();
    }
    const payload = { type: 'TOTEM_HIT', id: totem.id, hp: totem.hp, maxHp: totem.maxHp, destroyed };
    if (destroyed) ctx.emitRosterEvent(payload);
    else ctx.broadcastProximityEvent(totem.x, totem.y, payload);
  }
}

export function encodeNpcBinaryFrame(
  near: ReadonlyArray<WorldNpcEntity>,
  serverTick: number,
  now: number
): Buffer {
  const count = Math.min(CONFIG.NPC_TRIBE_MAX_STREAM_PER_VIEWER, near.length);
  const buf = Buffer.allocUnsafe(NPC_SNAPSHOT_HEADER_BYTES + count * NPC_SNAPSHOT_STRIDE);

  buf.writeUInt8(BINARY_PACKET_NPC_SNAPSHOT, 0);
  buf.writeUInt8(count, 1);
  buf.writeUInt16LE(serverTick & 0xffff, 2);

  for (let i = 0; i < count; i++) {
    const n = near[i];
    const off = NPC_SNAPSHOT_HEADER_BYTES + i * NPC_SNAPSHOT_STRIDE;
    const bowCharge =
      (n.role === 'bow' || n.role === 'blowgun') && n.bowChargeStartedAt > 0
        ? Math.max(0, Math.min(1, (now - n.bowChargeStartedAt) / (n.role === 'blowgun' ? 850 : 900)))
        : 0;
    const bowChargeQuant = Math.round(bowCharge * 7) & 7;
    const packedMeta =
      (n.clanCode & 3) |
      ((n.roleCode & 3) << 2) |
      (bowChargeQuant << 4) |
      (n.isRaider ? 128 : 0);
    const angleQuant = Math.max(-32767, Math.min(32767, Math.round((n.angle / Math.PI) * 32767)));
    const hpPct = Math.max(1, Math.min(100, Math.round((n.hp / n.maxHp) * 100)));
    const flags =
      (now < n.swingUntil ? 1 : 0) |
      (n.isMoving ? 2 : 0) |
      (n.aggroPlayerId || n.aggroAnimalId ? 4 : 0) |
      (now < n.spawnProtectedUntil ? 8 : 0) |
      (bowCharge > 0.02 ? 16 : 0) |
      (now < n.bowReloadUntil ? 32 : 0) |
      (n.wearsTribalMask ? 64 : 0) |
      (n.isRoamingWarband ? 128 : 0);
    const extraMeta = (n.isLeader ? 1 : 0) | (((n.aiActivityCode ?? 0) & 7) << 1);

    buf.writeUInt16LE(n.id, off);
    buf.writeUInt8(packedMeta, off + 2);
    buf.writeFloatLE(n.x, off + 3);
    buf.writeFloatLE(n.y, off + 7);
    buf.writeInt16LE(angleQuant, off + 11);
    buf.writeUInt8(hpPct, off + 13);
    buf.writeUInt8(flags, off + 14);
    buf.writeUInt8(extraMeta, off + 15);
    buf.writeUInt16LE(0, off + 16);
  }
  return buf;
}
