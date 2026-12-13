import { CONFIG } from '../../config/index.js';
import type { ActiveWorldPlayer, WorldAnimalEntity } from '../../models/types.js';
import {
  applyLimitlessDamageToAnimal,
  applyLimitlessDamageToPlayer,
  destroyEnvironmentInLimitlessRadius,
  detonateHollowPurpleCataclysm,
  isPlayerProtectedByInfinity
} from './LimitlessDestructionHelper.js';
import {
  ABILITY_COOLDOWNS_MS,
  DOMAIN_RADIUS,
  getLimitlessCooldownMap,
  getLimitlessState,
  segDistToPt
} from './AdminLimitlessState.js';
import type { WorldRoomContext } from './roomContext.js';

/**
 * Anime-accurate Infinity asymptotic spatial deceleration applied during player movement step!
 * Non-allied players approaching inside 138px slow down exponentially until suspended at 50px.
 */
export function applyLimitlessInfinityMovement(
  ctx: WorldRoomContext,
  mover: ActiveWorldPlayer,
  vx: number,
  vy: number
): { vx: number; vy: number } {
  let outVx = vx;
  let outVy = vy;
  const outerR = 138;
  const freezeR = 50;

  for (const defender of ctx.playersById.values()) {
    if (defender.id === mover.id || !isPlayerProtectedByInfinity(defender)) continue;
    if (ctx.tribeManager.areAllies(defender, mover)) continue;
    const dx = defender.x - mover.x;
    const dy = defender.y - mover.y;
    const dist = Math.hypot(dx, dy);
    if (dist <= 0.001 || dist >= outerR) continue;
    const nx = dx / dist;
    const ny = dy / dist;
    const norm = Math.max(0, (dist - freezeR) / (outerR - freezeR));
    const speedScale = Math.pow(norm, 2.05);
    const inward = outVx * nx + outVy * ny;
    if (inward > 0) {
      const reduced = inward * speedScale;
      outVx -= nx * (inward - reduced);
      outVy -= ny * (inward - reduced);
    }
    if (dist < freezeR + 2) {
      mover.x = defender.x - nx * (freezeR + 2);
      mover.y = defender.y - ny * (freezeR + 2);
    }
  }
  return { vx: outVx, vy: outVy };
}

/**
 * Steps all active Limitless Blue orbs, Red railguns, Red->Blue Unlimited Hollow Purple nukes,
 * 5-phase Hollow Purples, Unlimited Void Domains, and Red/Flash Black Flash cutscenes at 20 Hz!
 */
export function stepAdminLimitlessWorldCore(ctx: WorldRoomContext, dt: number, now: number): void {
  const st = getLimitlessState(ctx);

  // 1. Lapse: BLUE Orbs
  for (let i = st.blueOrbs.length - 1; i >= 0; i--) {
    const b = st.blueOrbs[i];
    const owner = ctx.playersById.get(b.ownerId);
    if (!owner || owner.isDead || now >= b.endAt) {
      ctx.broadcastProximityEvent(b.x, b.y, {
        type: 'LIMITLESS_FX',
        kind: 'blue_end',
        id: b.id,
        x: Math.round(b.x),
        y: Math.round(b.y)
      });
      st.blueOrbs.splice(i, 1);
      continue;
    }
    if (now < b.igniteAt) continue;

    const prevX = b.x;
    const prevY = b.y;
    const follow = 1 - Math.exp(-10.5 * dt);
    b.x += (b.tx - b.x) * follow;
    b.y += (b.ty - b.y) * follow;
    b.vx = (b.x - prevX) / Math.max(0.001, dt);
    b.vy = (b.y - prevY) / Math.max(0.001, dt);

    if (now - b.lastBroadcastAt >= 65) {
      b.lastBroadcastAt = now;
      ctx.broadcastProximityEvent(b.x, b.y, {
        type: 'LIMITLESS_FX',
        kind: 'blue_pos',
        id: b.id,
        x: Math.round(b.x),
        y: Math.round(b.y)
      });
    }

    const nearP = ctx.spatialGrid.queryNearby(b.x, b.y, 340);
    for (const p of nearP) {
      if (p.id === owner.id || p.isDead || ctx.tribeManager.areAllies(owner, p)) continue;
      if (isPlayerProtectedByInfinity(p)) continue;
      const dx = b.x - p.x;
      const dy = b.y - p.y;
      const d = Math.hypot(dx, dy) || 1;
      if (d < 340) {
        const pull = (1 - d / 340) * 520;
        p.kbVx += ((dx / d) * pull - (dy / d) * pull * 0.35 + b.vx * 0.3) * dt * 4.2;
        p.kbVy += ((dy / d) * pull + (dx / d) * pull * 0.35 + b.vy * 0.3) * dt * 4.2;
      }
    }
    const nearA = ctx.animalService.queryNearby(b.x, b.y, 320);
    for (const a of nearA) {
      if (a.isDead) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.hypot(dx, dy) || 1;
      if (d < 320) {
        const pull = (1 - d / 320) * 460;
        a.kbVx += ((dx / d) * pull + b.vx * 0.25) * dt * 4;
        a.kbVy += ((dy / d) * pull + b.vy * 0.25) * dt * 4;
      }
    }

    if (now - b.lastTickAt >= 260) {
      b.lastTickAt = now;
      destroyEnvironmentInLimitlessRadius({
        ctx,
        actor: owner,
        cx: b.x,
        cy: b.y,
        radius: 138,
        dmg: 52,
        now,
        maxOps: 18
      });
      for (const p of nearP) {
        if (Math.hypot(p.x - b.x, p.y - b.y) <= 122) {
          applyLimitlessDamageToPlayer({
            ctx,
            actor: owner,
            target: p,
            damage: 10,
            kbVx: b.vx * 0.35,
            kbVy: b.vy * 0.35,
            weaponId: 'limitless_blue',
            weaponLabel: 'Cursed Technique Lapse: Blue',
            now
          });
        }
      }
      for (const a of nearA) {
        if (Math.hypot(a.x - b.x, a.y - b.y) <= 122) {
          applyLimitlessDamageToAnimal({
            ctx,
            actor: owner,
            animal: a,
            damage: 16,
            kbVx: b.vx * 0.35,
            kbVy: b.vy * 0.35,
            weaponId: 'limitless_blue',
            now
          });
        }
      }
    }
  }

  // 2. Reversal: RED Railguns + Swept RED -> BLUE Unlimited Hollow Purple Collision!
  for (let i = st.redBlasts.length - 1; i >= 0; i--) {
    const rd = st.redBlasts[i];
    const owner = ctx.playersById.get(rd.ownerId);
    if (!owner || owner.isDead) {
      st.redBlasts.splice(i, 1);
      continue;
    }
    if (rd.stage === 'charge') {
      rd.angle = owner.angle;
      rd.x = owner.x + Math.cos(rd.angle) * 34;
      rd.y = owner.y + Math.sin(rd.angle) * 34;
      if (now >= rd.fireAt) {
        rd.stage = 'fly';
        ctx.broadcastProximityEvent(rd.x, rd.y, {
          type: 'LIMITLESS_FX',
          kind: 'red_launch',
          id: rd.id,
          casterShortId: owner.shortId,
          x: Math.round(rd.x),
          y: Math.round(rd.y),
          angle: Number(rd.angle.toFixed(4))
        });
      }
      continue;
    }

    const prevX = rd.x;
    const prevY = rd.y;
    const dx = Math.cos(rd.angle);
    const dy = Math.sin(rd.angle);
    const stepPx = 1950 * dt;
    rd.x += dx * stepPx;
    rd.y += dy * stepPx;
    rd.travelDist += stepPx;

    let hitBlueIdx = -1;
    for (let bi = 0; bi < st.blueOrbs.length; bi++) {
      const bo = st.blueOrbs[bi];
      if (
        bo.ownerId === owner.id &&
        now >= bo.igniteAt &&
        segDistToPt(prevX, prevY, rd.x, rd.y, bo.x, bo.y) <= 112
      ) {
        hitBlueIdx = bi;
        break;
      }
    }
    if (hitBlueIdx !== -1) {
      const bo = st.blueOrbs[hitBlueIdx];
      const cds = getLimitlessCooldownMap(st, owner.id);
      if (now >= (cds.unlimited_purple || 0)) {
        cds.unlimited_purple = now + ABILITY_COOLDOWNS_MS.unlimited_purple;
        const cx = (bo.x + rd.x) * 0.5;
        const cy = (bo.y + rd.y) * 0.5;
        st.blueOrbs.splice(hitBlueIdx, 1);
        st.redBlasts.splice(i, 1);
        const nukeId = st.seqId++;
        st.unlimitedNukes.push({
          id: nukeId,
          ownerId: owner.id,
          ownerShortId: owner.shortId,
          x: cx,
          y: cy,
          bornAt: now,
          detonateAt: now + 950
        });
        ctx.broadcastProximityEvent(cx, cy, {
          type: 'LIMITLESS_FX',
          kind: 'unlimited_purple_start',
          id: nukeId,
          blueId: bo.id,
          redId: rd.id,
          casterShortId: owner.shortId,
          x: Math.round(cx),
          y: Math.round(cy)
        });
        continue;
      }
    }

    let hitImpact = rd.travelDist >= rd.maxDist;
    if (!hitImpact) {
      const nearP = ctx.spatialGrid.queryNearby(rd.x, rd.y, 120);
      for (const p of nearP) {
        if (
          p.id !== owner.id &&
          !p.isDead &&
          !ctx.tribeManager.areAllies(owner, p) &&
          segDistToPt(prevX, prevY, rd.x, rd.y, p.x, p.y) < 48
        ) {
          hitImpact = true;
          rd.x = p.x;
          rd.y = p.y;
          break;
        }
      }
    }
    if (!hitImpact) {
      const nearA = ctx.animalService.queryNearby(rd.x, rd.y, 120);
      for (const a of nearA) {
        if (!a.isDead && segDistToPt(prevX, prevY, rd.x, rd.y, a.x, a.y) < a.radius + 26) {
          hitImpact = true;
          rd.x = a.x;
          rd.y = a.y;
          break;
        }
      }
    }
    if (hitImpact) {
      ctx.broadcastProximityEvent(rd.x, rd.y, {
        type: 'LIMITLESS_FX',
        kind: 'red_boom',
        id: rd.id,
        casterShortId: owner.shortId,
        x: Math.round(rd.x),
        y: Math.round(rd.y),
        angle: Number(rd.angle.toFixed(4))
      });
      destroyEnvironmentInLimitlessRadius({
        ctx,
        actor: owner,
        cx: rd.x,
        cy: rd.y,
        radius: 205,
        dmg: 260,
        now,
        maxOps: 32
      });
      for (const p of ctx.spatialGrid.queryNearby(rd.x, rd.y, 275)) {
        const d = Math.hypot(p.x - rd.x, p.y - rd.y) || 1;
        if (d <= 275) {
          applyLimitlessDamageToPlayer({
            ctx,
            actor: owner,
            target: p,
            damage: 75,
            kbVx: ((p.x - rd.x) / d) * 1020,
            kbVy: ((p.y - rd.y) / d) * 1020,
            weaponId: 'limitless_red',
            weaponLabel: 'Cursed Technique Reversal: Red',
            now,
            ignoreIframes: true
          });
        }
      }
      for (const a of ctx.animalService.queryNearby(rd.x, rd.y, 275)) {
        const d = Math.hypot(a.x - rd.x, a.y - rd.y) || 1;
        if (d <= 275) {
          applyLimitlessDamageToAnimal({
            ctx,
            actor: owner,
            animal: a,
            damage: 95,
            kbVx: ((a.x - rd.x) / d) * 950,
            kbVy: ((a.y - rd.y) / d) * 950,
            weaponId: 'limitless_red',
            now
          });
        }
      }
      st.redBlasts.splice(i, 1);
    }
  }

  // 3. Unlimited Hollow Purple (RED -> BLUE Collision Omnidirectional Nuke!)
  for (let i = st.unlimitedNukes.length - 1; i >= 0; i--) {
    const n = st.unlimitedNukes[i];
    const owner = ctx.playersById.get(n.ownerId);
    if (!owner || owner.isDead) {
      st.unlimitedNukes.splice(i, 1);
      continue;
    }
    if (now < n.detonateAt) {
      for (const p of ctx.spatialGrid.queryNearby(n.x, n.y, 400)) {
        if (
          p.id === owner.id ||
          p.isDead ||
          ctx.tribeManager.areAllies(owner, p) ||
          isPlayerProtectedByInfinity(p)
        ) {
          continue;
        }
        const d = Math.hypot(n.x - p.x, n.y - p.y) || 1;
        p.kbVx += ((n.x - p.x) / d) * 480 * dt * 4;
        p.kbVy += ((n.y - p.y) / d) * 480 * dt * 4;
      }
      continue;
    }
    destroyEnvironmentInLimitlessRadius({
      ctx,
      actor: owner,
      cx: n.x,
      cy: n.y,
      radius: 345,
      dmg: 9999,
      now,
      maxOps: 52
    });
    for (const p of ctx.spatialGrid.queryNearby(n.x, n.y, 375)) {
      const d = Math.hypot(p.x - n.x, p.y - n.y) || 1;
      if (d <= 375) {
        applyLimitlessDamageToPlayer({
          ctx,
          actor: owner,
          target: p,
          damage: 180,
          kbVx: ((p.x - n.x) / d) * 1180,
          kbVy: ((p.y - n.y) / d) * 1180,
          weaponId: 'limitless_unlimited_purple',
          weaponLabel: 'Unlimited Hollow Technique: Purple',
          now,
          ignoreIframes: true
        });
      }
    }
    for (const a of ctx.animalService.queryNearby(n.x, n.y, 375)) {
      const d = Math.hypot(a.x - n.x, a.y - n.y) || 1;
      if (d <= 375) {
        applyLimitlessDamageToAnimal({
          ctx,
          actor: owner,
          animal: a,
          damage: 999,
          kbVx: ((a.x - n.x) / d) * 1050,
          kbVy: ((a.y - n.y) / d) * 1050,
          weaponId: 'limitless_unlimited_purple',
          now,
          oneHitKill: true
        });
      }
    }
    st.unlimitedNukes.splice(i, 1);
  }

  // 4. 5-Phase Slow-Burn HOLLOW PURPLE Erasure Corridor!
  for (let i = st.purpleCasts.length - 1; i >= 0; i--) {
    const p = st.purpleCasts[i];
    const owner = ctx.playersById.get(p.ownerId);
    if (!owner || owner.isDead) {
      st.purpleCasts.splice(i, 1);
      continue;
    }
    if (!p.released) {
      p.angle = owner.angle;
      if (now >= p.releaseAt) {
        p.released = true;
        p.orbX = owner.x + Math.cos(p.angle) * 84;
        p.orbY = owner.y + Math.sin(p.angle) * 84;
        ctx.broadcastProximityEvent(p.orbX, p.orbY, {
          type: 'LIMITLESS_FX',
          kind: 'purple_release',
          id: p.id,
          casterShortId: owner.shortId,
          x: Math.round(p.orbX),
          y: Math.round(p.orbY),
          angle: Number(p.angle.toFixed(4))
        });
      }
      continue;
    }
    if (p.detonateAt) {
      for (const t of ctx.spatialGrid.queryNearby(p.orbX, p.orbY, 390)) {
        if (t.id === owner.id || t.isDead || ctx.tribeManager.areAllies(owner, t) || isPlayerProtectedByInfinity(t)) {
          continue;
        }
        const d = Math.hypot(p.orbX - t.x, p.orbY - t.y) || 1;
        t.kbVx += ((p.orbX - t.x) / d) * 520 * dt * 4;
        t.kbVy += ((p.orbY - t.y) / d) * 520 * dt * 4;
      }
      if (now >= p.detonateAt) {
        detonateHollowPurpleCataclysm({
          ctx,
          actor: owner,
          castId: p.id,
          cx: p.orbX,
          cy: p.orbY,
          now
        });
        st.purpleCasts.splice(i, 1);
      }
      continue;
    }

    const dx = Math.cos(p.angle);
    const dy = Math.sin(p.angle);
    const stepPx = 540 * dt;
    p.orbX += dx * stepPx;
    p.orbY += dy * stepPx;
    p.travelDist += stepPx;

    if (now - p.lastDestructAt >= 110) {
      p.lastDestructAt = now;
      destroyEnvironmentInLimitlessRadius({
        ctx,
        actor: owner,
        cx: p.orbX,
        cy: p.orbY,
        radius: 148,
        dmg: 9999,
        now,
        maxOps: 24
      });
      for (const t of ctx.spatialGrid.queryNearby(p.orbX, p.orbY, 152)) {
        if (Math.hypot(t.x - p.orbX, t.y - p.orbY) <= 152) {
          applyLimitlessDamageToPlayer({
            ctx,
            actor: owner,
            target: t,
            damage: 140,
            kbVx: dx * 950,
            kbVy: dy * 950,
            weaponId: 'limitless_purple',
            weaponLabel: 'Hollow Technique: Purple',
            now,
            ignoreIframes: true
          });
        }
      }
      for (const a of ctx.animalService.queryNearby(p.orbX, p.orbY, 152)) {
        if (Math.hypot(a.x - p.orbX, a.y - p.orbY) <= 152) {
          applyLimitlessDamageToAnimal({
            ctx,
            actor: owner,
            animal: a,
            damage: 999,
            kbVx: dx * 900,
            kbVy: dy * 900,
            weaponId: 'limitless_purple',
            now,
            oneHitKill: true
          });
        }
      }
    }
    const nearEdge =
      p.orbX < 120 ||
      p.orbX > CONFIG.WORLD_SIZE - 120 ||
      p.orbY < 120 ||
      p.orbY > CONFIG.WORLD_SIZE - 120;
    if (p.travelDist >= p.maxDist || nearEdge) {
      p.implodingAt = now;
      p.detonateAt = now + 160;
      ctx.broadcastProximityEvent(p.orbX, p.orbY, {
        type: 'LIMITLESS_FX',
        kind: 'purple_implode',
        id: p.id,
        casterShortId: owner.shortId,
        x: Math.round(p.orbX),
        y: Math.round(p.orbY),
        angle: Number(p.angle.toFixed(4))
      });
    }
  }

  // 5. [5] Domain Expansion: UNLIMITED VOID
  for (let i = st.domains.length - 1; i >= 0; i--) {
    const dom = st.domains[i];
    const owner = ctx.playersById.get(dom.ownerId);
    if (!owner || owner.isDead || now >= dom.endAt) {
      ctx.broadcastProximityEvent(dom.originX, dom.originY, {
        type: 'LIMITLESS_FX',
        kind: 'domain_end',
        id: dom.id,
        casterShortId: dom.ownerShortId
      });
      st.domains.splice(i, 1);
      continue;
    }
    if (now < dom.bornAt + 2400) continue;

    const nearP = ctx.spatialGrid.queryNearby(dom.originX, dom.originY, DOMAIN_RADIUS);
    for (const p of nearP) {
      if (p.id === owner.id || p.isDead || ctx.tribeManager.areAllies(owner, p)) continue;
      if (Math.hypot(p.x - dom.originX, p.y - dom.originY) <= DOMAIN_RADIUS) {
        p.domainParalyzedUntil = now + 260;
        p.domainDamageAmpUntil = now + 260;
      }
    }
    const nearA = ctx.animalService.queryNearby(dom.originX, dom.originY, DOMAIN_RADIUS);
    for (const a of nearA) {
      if (a.isDead) continue;
      if (Math.hypot(a.x - dom.originX, a.y - dom.originY) <= DOMAIN_RADIUS) {
        a.domainParalyzedUntil = now + 260;
        a.domainDamageAmpUntil = now + 260;
      }
    }

    if (now >= dom.activeAt && now - dom.lastTickAt >= 780) {
      dom.lastTickAt = now;
      for (const p of nearP) {
        if (Math.hypot(p.x - dom.originX, p.y - dom.originY) <= DOMAIN_RADIUS) {
          applyLimitlessDamageToPlayer({
            ctx,
            actor: owner,
            target: p,
            damage: 10,
            kbVx: 0,
            kbVy: 0,
            weaponId: 'limitless_void',
            weaponLabel: 'Domain Expansion: Unlimited Void',
            now
          });
        }
      }
      for (const a of nearA) {
        if (Math.hypot(a.x - dom.originX, a.y - dom.originY) <= DOMAIN_RADIUS) {
          applyLimitlessDamageToAnimal({
            ctx,
            actor: owner,
            animal: a,
            damage: 14,
            kbVx: 0,
            kbVy: 0,
            weaponId: 'limitless_void',
            now
          });
        }
      }
    }
  }

  // 6. [6] RED/FLASH: Fast Red Loop -> Back Explosion -> Black Flash 1-Hit Kill!
  for (let i = st.redFlashes.length - 1; i >= 0; i--) {
    const rf = st.redFlashes[i];
    const owner = ctx.playersById.get(rf.ownerId);
    if (!owner || owner.isDead) {
      st.redFlashes.splice(i, 1);
      continue;
    }
    const el = now - rf.bornAt;
    const targetPlayer =
      rf.targetKind === 'player' ? ctx.playersById.get(String(rf.targetId)) : undefined;
    const targetAnimal: WorldAnimalEntity | undefined =
      rf.targetKind === 'animal' ? ctx.animalService.animalsById.get(Number(rf.targetId)) : undefined;

    if (targetPlayer && !targetPlayer.isDead) targetPlayer.domainParalyzedUntil = now + 260;
    if (targetAnimal && !targetAnimal.isDead) targetAnimal.domainParalyzedUntil = now + 260;

    if (el >= 430 && !rf.gojoMoved) {
      rf.gojoMoved = true;
      owner.x = rf.meetX;
      owner.y = rf.meetY;
      owner.vx = 0;
      owner.vy = 0;
      owner.angle = Math.atan2(rf.uy, rf.ux);
      ctx.spatialGrid.insert(owner);
      ctx.emitPlayerEvent(owner.id, {
        type: 'PLAYER_TELEPORTED',
        x: Math.round(owner.x * 10) / 10,
        y: Math.round(owner.y * 10) / 10
      });
    }
    if (el >= 780 && !rf.detonatedBack) {
      rf.detonatedBack = true;
      destroyEnvironmentInLimitlessRadius({
        ctx,
        actor: owner,
        cx: rf.p3x,
        cy: rf.p3y,
        radius: 165,
        dmg: 240,
        now,
        maxOps: 22
      });
    }
    if (el >= 780 && el < 1420) {
      const p3 = Math.min(1, (el - 780) / 620);
      const ease = 1 - Math.pow(1 - p3, 3.6);
      const nx = rf.tStartX + (rf.impactX - rf.tStartX) * ease;
      const ny = rf.tStartY + (rf.impactY - rf.tStartY) * ease;
      if (targetPlayer && !targetPlayer.isDead) {
        targetPlayer.x = nx;
        targetPlayer.y = ny;
        ctx.spatialGrid.insert(targetPlayer);
      }
      if (targetAnimal && !targetAnimal.isDead) {
        targetAnimal.x = nx;
        targetAnimal.y = ny;
      }
    }
    if (el >= 2500 && !rf.executedKill) {
      rf.executedKill = true;
      if (targetPlayer && !targetPlayer.isDead) {
        applyLimitlessDamageToPlayer({
          ctx,
          actor: owner,
          target: targetPlayer,
          damage: 9999,
          kbVx: rf.ux * 1150,
          kbVy: rf.uy * 1150,
          weaponId: 'limitless_redflash',
          weaponLabel: 'Red/Flash — Black Flash',
          now,
          ignoreIframes: true,
          oneHitKill: true
        });
      } else if (targetAnimal && !targetAnimal.isDead) {
        applyLimitlessDamageToAnimal({
          ctx,
          actor: owner,
          animal: targetAnimal,
          damage: 9999,
          kbVx: rf.ux * 1000,
          kbVy: rf.uy * 1000,
          weaponId: 'limitless_redflash',
          now,
          oneHitKill: true
        });
      }
      for (let s = 0; s < 4; s++) {
        destroyEnvironmentInLimitlessRadius({
          ctx,
          actor: owner,
          cx: rf.impactX + rf.ux * (s * 80),
          cy: rf.impactY + rf.uy * (s * 80),
          radius: 105,
          dmg: 9999,
          now,
          maxOps: 14
        });
      }
      st.redFlashes.splice(i, 1);
    }
  }
}
