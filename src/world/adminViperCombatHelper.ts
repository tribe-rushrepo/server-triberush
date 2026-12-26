import { CONFIG } from '../config/index.js';
import type {
  ActiveViperProjectile,
  ActiveWorldPlayer,
  ItemId,
  WorldPlacedViper
} from '../models/types.js';
import {
  VIPER_HELLFIRE_SPLASH_RADIUS,
  VIPER_ITEM_ID,
  VIPER_M197_DAMAGE,
  VIPER_SIDEWINDER_SPLASH_RADIUS,
  VIPER_WORLD_SCALE
} from '../models/viperTypes.js';
import { isDeerProtectedFromAttacker } from './animals/biomeWildlifeCatalog.js';
import {
  applyLimitlessDamageToAnimal,
  applyLimitlessDamageToPlayer,
  buildLimitlessCombatCallbacks,
  emitInfinityDeflectFx,
  isOwnProtectedBuild,
  isPlayerProtectedByInfinity
} from './handlers/admin/LimitlessDestructionHelper.js';
import { getEffectiveStructureTiles } from './handlers/building/BenchAndFloorHandler.js';
import type { WorldRoomContext } from './handlers/roomContext.js';

export function isPlayerAirborneInViper(player: Pick<ActiveWorldPlayer, 'isAirborneInViper'> | null | undefined): boolean {
  return Boolean(player?.isAirborneInViper);
}

function normalizeAngle(a: number): number {
  let out = a % (Math.PI * 2);
  if (out > Math.PI) out -= Math.PI * 2;
  if (out < -Math.PI) out += Math.PI * 2;
  return out;
}

function angleDiff(target: number, current: number): number {
  return normalizeAngle(target - current);
}

function segmentToCircleT(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  radius: number
): number | null {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-6) return Math.hypot(ax - cx, ay - cy) <= radius ? 0 : null;
  const t = Math.max(0, Math.min(1, ((cx - ax) * dx + (cy - ay) * dy) / l2));
  const px = ax + dx * t;
  const py = ay + dy * t;
  return (px - cx) * (px - cx) + (py - cy) * (py - cy) <= radius * radius ? t : null;
}

export function emitViperProximityEvent(
  ctx: WorldRoomContext,
  x: number,
  y: number,
  radius: number,
  payload: Record<string, unknown>
): void {
  const rSq = radius * radius;
  const recipients: string[] = [];
  for (const pl of ctx.playersById.values()) {
    if (pl.worldLayer && pl.worldLayer !== 'surface') continue;
    const dx = pl.x - x;
    const dy = pl.y - y;
    if (dx * dx + dy * dy <= rSq) recipients.push(pl.id);
  }
  if (recipients.length > 0) ctx.emitPlayersEvent(recipients, payload);
}

export function getViperLocalToWorld(
  viper: Pick<WorldPlacedViper, 'x' | 'y' | 'heading' | 'altitude'>,
  lx: number,
  ly: number
): { x: number; y: number } {
  const sc = VIPER_WORLD_SCALE * (1 + (viper.altitude || 0) * 0.16);
  const c = Math.cos(viper.heading);
  const s = Math.sin(viper.heading);
  return { x: viper.x + (lx * c - ly * s) * sc, y: viper.y + (lx * s + ly * c) * sc };
}

export function stepViperProjectilesCore(
  ctx: WorldRoomContext,
  projectiles: ActiveViperProjectile[],
  dt: number,
  now: number
): void {
  for (let i = projectiles.length - 1; i >= 0; i--) {
    const p = projectiles[i];
    const prevX = p.x;
    const prevY = p.y;

    if (p.kind !== 'm197') {
      p.railAgeMs += dt * 1000;
      p.speed = Math.min(p.maxSpeed, p.speed + p.accel * dt);
      if (p.railAgeMs >= p.railMs) {
        const desiredAng = Math.atan2(p.targetY - p.y, p.targetX - p.x);
        const turnRate = p.kind === 'sidewinder' ? 11.5 : 8.5;
        const diff = angleDiff(desiredAng, p.angle);
        p.angle = normalizeAngle(p.angle + Math.sign(diff) * Math.min(Math.abs(diff), turnRate * dt));
      }
      p.vx = Math.cos(p.angle) * p.speed;
      p.vy = Math.sin(p.angle) * p.speed;
    }

    const stepX = p.vx * dt;
    const stepY = p.vy * dt;
    const stepLen = Math.hypot(stepX, stepY);
    const nextX = prevX + stepX;
    const nextY = prevY + stepY;
    const shooter = ctx.playersById.get(p.shooterId) || null;

    let hit = false;
    let hitX = nextX;
    let hitY = nextY;
    let bestT = 2;
    let hitPlayer: ActiveWorldPlayer | null = null;
    let hitAnimalId: number | null = null;
    let hitNpcId: number | null = null;
    let hitWallId: number | null = null;
    let hitStructId: number | null = null;
    let hitTreeId: number | null = null;
    let hitRockId: number | null = null;

    const rPad = p.kind === 'm197' ? 8 : 16;

    // Check target players (exclude own Viper crew and allies; airborne enemies can be struck by Viper missiles!)
    for (const target of ctx.playersById.values()) {
      if (target.isDead || target.id === p.shooterId || target.aboardViperId === p.viperId) continue;
      if (target.worldLayer && target.worldLayer !== 'surface') continue;
      if (p.shooterTribeId && target.tribeId === p.shooterTribeId) continue;
      const t = segmentToCircleT(prevX, prevY, nextX, nextY, target.x, target.y, CONFIG.PLAYER_RADIUS + rPad);
      if (t !== null && t < bestT) {
        bestT = t;
        hitX = prevX + stepX * t;
        hitY = prevY + stepY * t;
        hit = true;
        hitPlayer = target;
        hitAnimalId = null; hitNpcId = null; hitWallId = null; hitStructId = null; hitTreeId = null; hitRockId = null;
      }
    }

    const midX = (prevX + nextX) * 0.5;
    const midY = (prevY + nextY) * 0.5;
    const queryR = stepLen * 0.5 + 88;

    for (const animal of ctx.animalService.queryNearby(midX, midY, queryR)) {
      if (animal.isDead) continue;
      if (shooter && isDeerProtectedFromAttacker(shooter, animal.kind)) continue;
      const t = segmentToCircleT(prevX, prevY, nextX, nextY, animal.x, animal.y, animal.radius + rPad);
      if (t !== null && t < bestT) {
        bestT = t; hitX = prevX + stepX * t; hitY = prevY + stepY * t;
        hit = true; hitPlayer = null; hitAnimalId = animal.id;
        hitNpcId = null; hitWallId = null; hitStructId = null; hitTreeId = null; hitRockId = null;
      }
    }

    for (const npc of ctx.npcTribeService.queryNearbyNpcs(midX, midY, queryR)) {
      if (npc.isDead) continue;
      const t = segmentToCircleT(prevX, prevY, nextX, nextY, npc.x, npc.y, npc.radius + rPad);
      if (t !== null && t < bestT) {
        bestT = t; hitX = prevX + stepX * t; hitY = prevY + stepY * t;
        hit = true; hitPlayer = null; hitAnimalId = null; hitNpcId = npc.id;
        hitWallId = null; hitStructId = null; hitTreeId = null; hitRockId = null;
      }
    }

    if (p.kind === 'm197') {
      for (const w of ctx.placedWalls.values()) {
        if (shooter && isOwnProtectedBuild(shooter, w.ownerId, w.tribeId)) continue;
        const t = segmentToCircleT(prevX, prevY, nextX, nextY, w.x, w.y, Math.max(w.length, w.thickness) * 0.42 + rPad);
        if (t !== null && t < bestT) {
          bestT = t; hitX = prevX + stepX * t; hitY = prevY + stepY * t;
          hit = true; hitPlayer = null; hitAnimalId = null; hitNpcId = null; hitWallId = w.id; hitStructId = null; hitTreeId = null; hitRockId = null;
        }
      }
      for (const s of ctx.placedStructures.values()) {
        if (shooter && isOwnProtectedBuild(shooter, s.ownerId, s.tribeId)) continue;
        const eff = getEffectiveStructureTiles(s.tilesW, s.tilesH, s.rotationQuarter);
        const rad = Math.max(eff.tilesW, eff.tilesH) * CONFIG.BUILD_GRID_SIZE * 0.4 + rPad;
        const t = segmentToCircleT(prevX, prevY, nextX, nextY, s.x, s.y, rad);
        if (t !== null && t < bestT) {
          bestT = t; hitX = prevX + stepX * t; hitY = prevY + stepY * t;
          hit = true; hitPlayer = null; hitAnimalId = null; hitNpcId = null; hitWallId = null; hitStructId = s.id; hitTreeId = null; hitRockId = null;
        }
      }
      for (const tr of ctx.world.queryNearbyTrees(midX, midY)) {
        if (tr.destroyedAt !== null) continue;
        const t = segmentToCircleT(prevX, prevY, nextX, nextY, tr.x, tr.y, tr.trunkRadius + rPad);
        if (t !== null && t < bestT) {
          bestT = t; hitX = prevX + stepX * t; hitY = prevY + stepY * t;
          hit = true; hitPlayer = null; hitAnimalId = null; hitNpcId = null; hitWallId = null; hitStructId = null; hitTreeId = tr.id; hitRockId = null;
        }
      }
      for (const rk of ctx.world.queryNearbyRocks(midX, midY)) {
        if (rk.destroyedAt !== null) continue;
        const t = segmentToCircleT(prevX, prevY, nextX, nextY, rk.x, rk.y, rk.radius + rPad);
        if (t !== null && t < bestT) {
          bestT = t; hitX = prevX + stepX * t; hitY = prevY + stepY * t;
          hit = true; hitPlayer = null; hitAnimalId = null; hitNpcId = null; hitWallId = null; hitStructId = null; hitTreeId = null; hitRockId = rk.id;
        }
      }
    } else {
      // Missiles detonate at aimed cursor point or when distance expires
      const distToTarget = Math.hypot(p.targetX - nextX, p.targetY - nextY);
      if (!hit && distToTarget <= Math.max(32, stepLen * 0.9)) {
        hit = true;
        hitX = p.targetX;
        hitY = p.targetY;
      }
    }

    if (!hit && (stepLen >= p.distLeft || nextX < 40 || nextX > ctx.world.size - 40 || nextY < 40 || nextY > ctx.world.size - 40)) {
      const frac = Math.max(0, Math.min(1, p.distLeft / Math.max(1e-5, stepLen)));
      hitX = prevX + stepX * frac;
      hitY = prevY + stepY * frac;
      hit = true;
    }

    if (!hit) {
      p.x = nextX;
      p.y = nextY;
      p.distLeft -= stepLen;
      continue;
    }

    projectiles.splice(i, 1);
    if (p.kind === 'm197') {
      applyM197RoundImpact(ctx, p, shooter, hitPlayer, hitAnimalId, hitNpcId, hitWallId, hitStructId, hitTreeId, hitRockId, hitX, hitY, now);
    } else {
      detonateViperMissile(ctx, p, shooter, hitX, hitY, now);
    }
  }
}

function applyM197RoundImpact(
  ctx: WorldRoomContext,
  p: ActiveViperProjectile,
  shooter: ActiveWorldPlayer | null,
  hitPlayer: ActiveWorldPlayer | null,
  hitAnimalId: number | null,
  hitNpcId: number | null,
  hitWallId: number | null,
  hitStructId: number | null,
  hitTreeId: number | null,
  hitRockId: number | null,
  hx: number,
  hy: number,
  now: number
): void {
  const dmg = VIPER_M197_DAMAGE;
  const vLen = Math.hypot(p.vx, p.vy) || 1;
  const dx = p.vx / vLen;
  const dy = p.vy / vLen;
  const combatCb = buildLimitlessCombatCallbacks(ctx);

  emitViperProximityEvent(ctx, hx, hy, 1850, {
    type: 'VIPER_M197_IMPACT',
    viperId: p.viperId,
    x: Math.round(hx),
    y: Math.round(hy)
  });

  if (hitPlayer) {
    if (now < hitPlayer.spawnProtectedUntil) return;
    if (isPlayerProtectedByInfinity(hitPlayer)) {
      emitInfinityDeflectFx(ctx, hitPlayer, hx, hy);
      return;
    }
    if (shooter) {
      applyLimitlessDamageToPlayer({
        ctx,
        actor: shooter,
        target: hitPlayer,
        damage: dmg,
        kbVx: dx * 260,
        kbVy: dy * 260,
        weaponId: VIPER_ITEM_ID,
        weaponLabel: 'AH-1Z M197 20mm Cannon',
        now,
        ignoreIframes: true
      });
    } else {
      ctx.combatService.applyEnvironmentalDamage(hitPlayer, dmg, 'Eliminated by AH-1Z M197 20mm Cannon', combatCb);
    }
    return;
  }

  if (hitAnimalId !== null && shooter) {
    const animal = ctx.animalService.animalsById.get(hitAnimalId);
    if (animal && !animal.isDead) {
      applyLimitlessDamageToAnimal({
        ctx,
        actor: shooter,
        animal,
        damage: Math.round(dmg * 1.35),
        kbVx: dx * 240,
        kbVy: dy * 240,
        weaponId: VIPER_ITEM_ID,
        now
      });
    }
    return;
  }

  if (hitNpcId !== null && shooter) {
    const npc = ctx.npcTribeService.npcsById.get(hitNpcId);
    if (npc && !npc.isDead) {
      ctx.npcTribeService.damageNpcWarrior(ctx, npc.id, Math.round(dmg * 1.35), dx, dy, 260, shooter, now);
    }
    return;
  }

  if (hitWallId !== null) {
    const w = ctx.placedWalls.get(hitWallId);
    if (w) {
      w.hp = Math.max(0, w.hp - 75);
      const destroyed = w.hp <= 0;
      if (destroyed) {
        const bw = w.orientation === 'h' ? w.length / 2 : w.thickness / 2;
        const bh = w.orientation === 'h' ? w.thickness / 2 : w.length / 2;
        ctx.placedWalls.delete(w.id);
        ctx.world.removeBoxCollider('wall', w.id, w.x, w.y, bw, bh);
      }
      ctx.emitRosterEvent({ type: 'WALL_HIT', id: w.id, hp: w.hp, maxHp: w.maxHp, destroyed });
      ctx.markWorldStateDirty();
    }
    return;
  }

  if (hitStructId !== null) {
    const s = ctx.placedStructures.get(hitStructId);
    if (s) {
      s.hp = Math.max(0, s.hp - 75);
      const destroyed = s.hp <= 0;
      if (destroyed) ctx.removeStructureEntity(s);
      ctx.emitRosterEvent({ type: 'STRUCTURE_HIT', id: s.id, hp: s.hp, maxHp: s.maxHp, destroyed });
      ctx.markWorldStateDirty();
    }
    return;
  }

  if (hitTreeId !== null) {
    const tr = ctx.world.treesById.get(hitTreeId);
    if (tr && tr.destroyedAt === null) {
      tr.hp = Math.max(0, tr.hp - 60);
      ctx.world.alteredTreeIds.add(tr.id);
      const destroyed = tr.hp <= 0;
      if (destroyed) {
        tr.destroyedAt = now;
        ctx.pendingTreeRespawns.add(tr);
        ctx.world.removeSolidCollider('tree', tr.id, tr.x, tr.y, tr.trunkRadius);
      }
      ctx.emitRosterEvent({ type: 'TREE_HIT', id: tr.id, hp: tr.hp, maxHp: tr.maxHp, destroyed });
    }
    return;
  }

  if (hitRockId !== null) {
    const rk = ctx.world.rocksById.get(hitRockId);
    if (rk && rk.destroyedAt === null) {
      rk.hp = Math.max(0, rk.hp - 60);
      ctx.world.alteredRockIds.add(rk.id);
      const destroyed = rk.hp <= 0;
      if (destroyed) {
        rk.destroyedAt = now;
        ctx.pendingRockRespawns.add(rk);
        ctx.world.removeSolidCollider('rock', rk.id, rk.x, rk.y, rk.radius);
      }
      ctx.emitRosterEvent({ type: 'ROCK_HIT', id: rk.id, hp: rk.hp, maxHp: rk.maxHp, destroyed });
    }
    return;
  }

  // 20mm HEI ground-detonation mini-splash (48px) when round impacts terrain at aimed crosshair
  const heiSplashR = 48;
  for (const victim of ctx.playersById.values()) {
    if (victim.isDead || victim.id === p.shooterId || victim.aboardViperId === p.viperId) continue;
    if (victim.worldLayer && victim.worldLayer !== 'surface') continue;
    if (p.shooterTribeId && victim.tribeId === p.shooterTribeId) continue;
    if (Math.hypot(victim.x - hx, victim.y - hy) > heiSplashR + CONFIG.PLAYER_RADIUS) continue;
    if (now < victim.spawnProtectedUntil) continue;
    if (isPlayerProtectedByInfinity(victim)) { emitInfinityDeflectFx(ctx, victim, hx, hy); continue; }
    if (shooter) {
      applyLimitlessDamageToPlayer({ ctx, actor: shooter, target: victim, damage: dmg, kbVx: dx * 220, kbVy: dy * 220, weaponId: VIPER_ITEM_ID, weaponLabel: 'AH-1Z M197 20mm Cannon', now, ignoreIframes: true });
    } else {
      ctx.combatService.applyEnvironmentalDamage(victim, dmg, 'Eliminated by AH-1Z M197 20mm Cannon', combatCb);
    }
  }
  if (shooter) {
    for (const animal of ctx.animalService.queryNearby(hx, hy, heiSplashR + 30)) {
      if (animal.isDead || isDeerProtectedFromAttacker(shooter, animal.kind)) continue;
      if (Math.hypot(animal.x - hx, animal.y - hy) <= heiSplashR + animal.radius) {
        applyLimitlessDamageToAnimal({ ctx, actor: shooter, animal, damage: Math.round(dmg * 1.35), kbVx: dx * 220, kbVy: dy * 220, weaponId: VIPER_ITEM_ID, now });
      }
    }
    for (const npc of ctx.npcTribeService.queryNearbyNpcs(hx, hy, heiSplashR + 30)) {
      if (npc.isDead) continue;
      if (Math.hypot(npc.x - hx, npc.y - hy) <= heiSplashR + npc.radius) {
        ctx.npcTribeService.damageNpcWarrior(ctx, npc.id, Math.round(dmg * 1.35), dx, dy, 240, shooter, now);
      }
    }
  }
}

/**
 * AGM-114 Hellfire (1.18x Tank-grade blast) & AIM-9X Sidewinder (1.72x massive mega-blast).
 * Destroys EVERYTHING on the surface in blast radius (trees, stone/coal/iron boulders, bushes,
 * mushrooms, farmland, walls, structures, chests, torches, floor tiles, boats, enemy/NPC totems,
 * animals, NPCs, hostile players) while keeping Cave Entrances & Ruined Mineshafts 100% indestructible!
 */
export function detonateViperMissile(
  ctx: WorldRoomContext,
  p: ActiveViperProjectile,
  shooter: ActiveWorldPlayer | null,
  bx: number,
  by: number,
  now: number
): void {
  const isSidewinder = p.kind === 'sidewinder';
  const splashR = isSidewinder ? VIPER_SIDEWINDER_SPLASH_RADIUS : VIPER_HELLFIRE_SPLASH_RADIUS;
  const scale = isSidewinder ? 1.72 : 1.18;
  const basePlayerDmg = isSidewinder ? 320 : 210;
  const weaponLabel = isSidewinder ? 'AH-1Z AIM-9X Sidewinder' : 'AH-1Z AGM-114 Hellfire';
  const combatCb = buildLimitlessCombatCallbacks(ctx);

  emitViperProximityEvent(ctx, bx, by, 3200, {
    type: 'VIPER_EXPLOSION',
    viperId: p.viperId,
    kind: p.kind,
    x: Math.round(bx),
    y: Math.round(by),
    scale
  });

  // 1. Players (hostile / non-allied only; never hurts Viper's own crew or allies)
  for (const victim of ctx.playersById.values()) {
    if (victim.isDead || victim.aboardViperId === p.viperId || victim.id === p.shooterId) continue;
    if (victim.worldLayer && victim.worldLayer !== 'surface') continue;
    if (p.shooterTribeId && victim.tribeId === p.shooterTribeId) continue;
    const dx = victim.x - bx;
    const dy = victim.y - by;
    const dist = Math.hypot(dx, dy);
    if (dist > splashR + CONFIG.PLAYER_RADIUS) continue;
    if (now < victim.spawnProtectedUntil) continue;
    if (isPlayerProtectedByInfinity(victim)) {
      emitInfinityDeflectFx(ctx, victim, bx, by);
      continue;
    }
    const falloff = Math.max(0.45, 1 - dist / (splashR + CONFIG.PLAYER_RADIUS));
    const dmg = Math.round(basePlayerDmg * falloff);
    const nx = dist > 0.1 ? dx / dist : 1;
    const ny = dist > 0.1 ? dy / dist : 0;
    if (shooter) {
      applyLimitlessDamageToPlayer({
        ctx,
        actor: shooter,
        target: victim,
        damage: dmg,
        kbVx: nx * (isSidewinder ? 960 : 680),
        kbVy: ny * (isSidewinder ? 960 : 680),
        weaponId: VIPER_ITEM_ID,
        weaponLabel,
        now,
        ignoreIframes: true
      });
    } else {
      ctx.combatService.applyEnvironmentalDamage(victim, dmg, `Obliterated by ${weaponLabel}`, combatCb);
    }
  }

  // 2. Wildlife & NPC Warriors
  if (shooter) {
    for (const animal of ctx.animalService.queryNearby(bx, by, splashR + 50)) {
      if (animal.isDead || isDeerProtectedFromAttacker(shooter, animal.kind)) continue;
      const dx = animal.x - bx;
      const dy = animal.y - by;
      const dist = Math.hypot(dx, dy);
      if (dist <= splashR + animal.radius) {
        const nx = dist > 0.1 ? dx / dist : 1;
        const ny = dist > 0.1 ? dy / dist : 0;
        applyLimitlessDamageToAnimal({
          ctx,
          actor: shooter,
          animal,
          damage: isSidewinder ? 999 : 480,
          kbVx: nx * 720,
          kbVy: ny * 720,
          weaponId: VIPER_ITEM_ID,
          now,
          oneHitKill: isSidewinder
        });
      }
    }
    for (const npc of ctx.npcTribeService.queryNearbyNpcs(bx, by, splashR + 50)) {
      if (npc.isDead) continue;
      const dx = npc.x - bx;
      const dy = npc.y - by;
      const dist = Math.hypot(dx, dy);
      if (dist <= splashR + npc.radius) {
        const nx = dist > 0.1 ? dx / dist : 1;
        const ny = dist > 0.1 ? dy / dist : 0;
        ctx.npcTribeService.damageNpcWarrior(
          ctx,
          npc.id,
          isSidewinder ? 999 : 480,
          nx,
          ny,
          720,
          shooter,
          now
        );
      }
    }
  }

  // 3. Natural Surface Resources: Trees, Stone/Coal/Iron Rocks, Bushes, Mushrooms (Caves & Mineshafts are UNTOUCHED!)
  for (const tr of ctx.world.queryNearbyTrees(bx, by)) {
    if (tr.destroyedAt !== null) continue;
    if (Math.hypot(tr.x - bx, tr.y - by) <= splashR + tr.trunkRadius) {
      tr.hp = 0; tr.destroyedAt = now; ctx.world.alteredTreeIds.add(tr.id);
      ctx.world.removeSolidCollider('tree', tr.id, tr.x, tr.y, tr.trunkRadius);
      ctx.pendingTreeRespawns.add(tr);
      ctx.emitRosterEvent({ type: 'TREE_HIT', id: tr.id, hp: 0, maxHp: tr.maxHp, destroyed: true });
    }
  }
  for (const rk of ctx.world.queryNearbyRocks(bx, by)) {
    if (rk.destroyedAt !== null) continue;
    if (Math.hypot(rk.x - bx, rk.y - by) <= splashR + rk.radius) {
      rk.hp = 0; rk.destroyedAt = now; ctx.world.alteredRockIds.add(rk.id);
      ctx.world.removeSolidCollider('rock', rk.id, rk.x, rk.y, rk.radius);
      ctx.pendingRockRespawns.add(rk);
      ctx.emitRosterEvent({ type: 'ROCK_HIT', id: rk.id, hp: 0, maxHp: rk.maxHp, destroyed: true });
    }
  }
  for (const b of ctx.world.queryNearbyBushes(bx, by)) {
    if (b.destroyedAt !== null) continue;
    if (Math.hypot(b.x - bx, b.y - by) <= splashR + b.radius) {
      b.hp = 0; b.destroyedAt = now; b.hasFruit = false; ctx.world.alteredBushIds.add(b.id);
      ctx.pendingBushRespawns.add(b);
      ctx.emitRosterEvent({ type: 'BUSH_HIT', id: b.id, hp: 0, maxHp: b.maxHp, hasFruit: false, destroyed: true });
    }
  }
  for (const m of ctx.world.queryNearbyMushrooms(bx, by)) {
    if (m.pickedAt !== null) continue;
    if (Math.hypot(m.x - bx, m.y - by) <= splashR + 24) {
      m.pickedAt = now; ctx.world.alteredMushroomIds.add(m.id);
      ctx.pendingMushroomRespawns.add(m);
      ctx.emitRosterEvent({ type: 'MUSHROOM_PICKED', id: m.id, picked: true });
    }
  }

  // 4. Total Surface Structure Obliteration (Walls, Structures, Chests, Torches, Farmland, Floor Tiles, Boats, Enemy/NPC Totems)
  let dirty = false;
  let farmlandChanged = false;
  let floorsChanged = false;

  for (const w of Array.from(ctx.placedWalls.values())) {
    if (Math.hypot(w.x - bx, w.y - by) <= splashR + Math.max(w.length, w.thickness) * 0.5) {
      const bw = w.orientation === 'h' ? w.length / 2 : w.thickness / 2;
      const bh = w.orientation === 'h' ? w.thickness / 2 : w.length / 2;
      ctx.placedWalls.delete(w.id);
      ctx.world.removeBoxCollider('wall', w.id, w.x, w.y, bw, bh);
      ctx.emitRosterEvent({ type: 'WALL_HIT', id: w.id, hp: 0, maxHp: w.maxHp, destroyed: true });
      dirty = true;
    }
  }
  for (const s of Array.from(ctx.placedStructures.values())) {
    const eff = getEffectiveStructureTiles(s.tilesW, s.tilesH, s.rotationQuarter);
    const halfSpan = (Math.max(eff.tilesW, eff.tilesH) * CONFIG.BUILD_GRID_SIZE) * 0.5;
    if (Math.hypot(s.x - bx, s.y - by) <= splashR + halfSpan) {
      ctx.removeStructureEntity(s);
      ctx.emitRosterEvent({ type: 'STRUCTURE_HIT', id: s.id, hp: 0, maxHp: s.maxHp, destroyed: true });
      dirty = true;
    }
  }
  for (const c of Array.from(ctx.placedChests.values())) {
    if (Math.hypot(c.x - bx, c.y - by) <= splashR + c.radius) {
      for (const sl of c.slots) {
        if (sl && sl.count > 0) ctx.spawnGroundDrop(sl.itemId as ItemId, sl.count, c.x, c.y, undefined, undefined, false, sl.durability);
      }
      ctx.placedChests.delete(c.id);
      ctx.world.removeSolidCollider('chest', c.id, c.x, c.y, c.radius);
      ctx.emitRosterEvent({ type: 'CHEST_REMOVED', id: c.id });
      dirty = true;
    }
  }
  for (const t of Array.from(ctx.placedTorches.values())) {
    if (Math.hypot(t.x - bx, t.y - by) <= splashR + 24) {
      ctx.placedTorches.delete(t.id);
      ctx.emitRosterEvent({ type: 'TORCH_REMOVED', id: t.id });
      dirty = true;
    }
  }
  for (const [fKey, fTile] of Array.from(ctx.farmingService.tiles.entries())) {
    if (Math.hypot(fTile.gx - bx, fTile.gy - by) <= splashR + 36) {
      ctx.farmingService.tiles.delete(fKey);
      farmlandChanged = true;
      dirty = true;
    }
  }
  for (const [flKey, flTile] of Array.from(ctx.placedFloorTiles.entries())) {
    if (Math.hypot(flTile.gx - bx, flTile.gy - by) <= splashR + 36) {
      ctx.placedFloorTiles.delete(flKey);
      floorsChanged = true;
      dirty = true;
    }
  }
  for (const boat of Array.from(ctx.placedBoats.values())) {
    if (Math.hypot(boat.x - bx, boat.y - by) <= splashR + 165) {
      ctx.placedBoats.delete(boat.id);
      ctx.pirateBoatService.ejectAllPassengersFromDestroyedBoat(boat, ctx.world, ctx.playersById);
      ctx.emitRosterEvent({ type: 'BOAT_REMOVED', id: boat.id });
      dirty = true;
    }
  }
  for (const totem of Array.from(ctx.placedTotems.values())) {
    // Protect admin's own active main Tribe Totem from accidental self-claim wipe
    if (totem.kind !== 'banner' && shooter && isOwnProtectedBuild(shooter, totem.ownerId, totem.tribeId)) continue;
    if (Math.hypot(totem.x - bx, totem.y - by) <= splashR + totem.radius) {
      if (totem.isNpcTribe) {
        ctx.npcTribeService.onNpcTotemDestroyed(ctx, totem.id);
      } else {
        ctx.removeTotemFromWorld(totem);
      }
      dirty = true;
    }
  }

  if (farmlandChanged) ctx.emitRosterEvent({ type: 'FARMLAND_SYNC', farmland: ctx.farmingService.serializeAll() });
  if (floorsChanged) ctx.emitRosterEvent({ type: 'FLOOR_TILES_SYNC', floorTiles: Array.from(ctx.placedFloorTiles.values()) });
  if (dirty) ctx.markWorldStateDirty();
}
