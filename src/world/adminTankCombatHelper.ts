import { CONFIG } from '../config/index.js';
import type {
  ActiveTankProjectile,
  ActiveWorldPlayer,
  WorldPlacedTank
} from '../models/types.js';
import { TANK_CANNON_SPLASH_RADIUS, TANK_ITEM_ID } from '../models/tankTypes.js';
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

const TANK_CRUSH_RADIUS = 108;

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

export function emitTankProximityEvent(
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

/**
 * Crushes trees, rocks, bushes, enemy builds, enemy players, wild animals, and NPC warriors
 * in the path of a moving M1A2 Abrams Tank. Caves & Mineshafts remain strictly indestructible.
 */
export function crushObstaclesAndEnemiesInTankPath(
  ctx: WorldRoomContext,
  tank: WorldPlacedTank,
  driver: ActiveWorldPlayer | null,
  now: number
): void {
  const cx = tank.x + Math.cos(tank.hullAngle) * 28;
  const cy = tank.y + Math.sin(tank.hullAngle) * 28;
  const r = TANK_CRUSH_RADIUS;
  const actorForChecks = driver || ctx.playersById.get(tank.ownerId) || null;
  const combatCb = buildLimitlessCombatCallbacks(ctx);

  // 1. Crush natural Trees, Rocks, and Bushes
  for (const tr of ctx.world.queryNearbyTrees(cx, cy)) {
    if (tr.destroyedAt !== null) continue;
    if (Math.hypot(tr.x - cx, tr.y - cy) <= tr.trunkRadius + r) {
      tr.hp = 0;
      tr.destroyedAt = now;
      ctx.world.alteredTreeIds.add(tr.id);
      ctx.world.removeSolidCollider('tree', tr.id, tr.x, tr.y, tr.trunkRadius);
      ctx.pendingTreeRespawns.add(tr);
      ctx.emitRosterEvent({ type: 'TREE_HIT', id: tr.id, hp: 0, destroyed: true });
    }
  }

  for (const rk of ctx.world.queryNearbyRocks(cx, cy)) {
    if (rk.destroyedAt !== null) continue;
    if (Math.hypot(rk.x - cx, rk.y - cy) <= rk.radius + r) {
      rk.hp = 0;
      rk.destroyedAt = now;
      ctx.world.alteredRockIds.add(rk.id);
      ctx.world.removeSolidCollider('rock', rk.id, rk.x, rk.y, rk.radius);
      ctx.pendingRockRespawns.add(rk);
      ctx.emitRosterEvent({ type: 'ROCK_HIT', id: rk.id, hp: 0, destroyed: true });
    }
  }

  for (const b of ctx.world.queryNearbyBushes(cx, cy)) {
    if (b.destroyedAt !== null) continue;
    if (Math.hypot(b.x - cx, b.y - cy) <= b.radius + r - 8) {
      b.hp = 0;
      b.destroyedAt = now;
      ctx.world.alteredBushIds.add(b.id);
      ctx.pendingBushRespawns.add(b);
      ctx.emitRosterEvent({ type: 'BUSH_HIT', id: b.id, hp: 0, destroyed: true, fruitCount: 0 });
    }
  }

  // 2. Crush Enemy / Non-Own Walls, Structures & Torches (Caves & Mineshafts are IMMUNE!)
  let worldDirty = false;
  for (const w of Array.from(ctx.placedWalls.values())) {
    if (actorForChecks && isOwnProtectedBuild(actorForChecks, w.ownerId, w.tribeId)) continue;
    const halfW = (w.orientation === 'h' ? w.length / 2 : w.thickness / 2) + r;
    const halfH = (w.orientation === 'h' ? w.thickness / 2 : w.length / 2) + r;
    if (Math.abs(cx - w.x) < halfW && Math.abs(cy - w.y) < halfH) {
      const bw = w.orientation === 'h' ? w.length / 2 : w.thickness / 2;
      const bh = w.orientation === 'h' ? w.thickness / 2 : w.length / 2;
      ctx.placedWalls.delete(w.id);
      ctx.world.removeBoxCollider('wall', w.id, w.x, w.y, bw, bh);
      ctx.emitRosterEvent({ type: 'WALL_HIT', id: w.id, hp: 0, destroyed: true });
      worldDirty = true;
    }
  }

  for (const s of Array.from(ctx.placedStructures.values())) {
    if (actorForChecks && isOwnProtectedBuild(actorForChecks, s.ownerId, s.tribeId)) continue;
    const eff = getEffectiveStructureTiles(s.tilesW, s.tilesH, s.rotationQuarter);
    const halfW = (eff.tilesW * CONFIG.BUILD_GRID_SIZE) / 2 + r;
    const halfH = (eff.tilesH * CONFIG.BUILD_GRID_SIZE) / 2 + r;
    if (Math.abs(cx - s.x) < halfW && Math.abs(cy - s.y) < halfH) {
      ctx.removeStructureEntity(s);
      ctx.emitRosterEvent({ type: 'STRUCTURE_HIT', id: s.id, hp: 0, destroyed: true });
      worldDirty = true;
    }
  }

  for (const t of Array.from(ctx.placedTorches.values())) {
    if (actorForChecks && isOwnProtectedBuild(actorForChecks, t.ownerId, t.ownerTribeId)) continue;
    if (Math.hypot(cx - t.x, cy - t.y) <= r) {
      ctx.placedTorches.delete(t.id);
      ctx.emitRosterEvent({ type: 'TORCH_REMOVED', torchId: t.id });
      worldDirty = true;
    }
  }
  if (worldDirty) ctx.markWorldStateDirty();

  // 3. Crush Enemy Players, Wild Animals & NPCs in the Way (respects own-Tribe, Spawn Shield & Infinity!)
  for (const victim of ctx.playersById.values()) {
    if (victim.isDead || victim.aboardTankId === tank.id || victim.isAirborneInViper) continue;
    if (victim.worldLayer && victim.worldLayer !== 'surface') continue;
    const dx = victim.x - cx;
    const dy = victim.y - cy;
    const dist = Math.hypot(dx, dy);
    if (dist > r + CONFIG.PLAYER_RADIUS) continue;

    const nxP = dist > 0.1 ? dx / dist : Math.cos(tank.hullAngle);
    const nyP = dist > 0.1 ? dy / dist : Math.sin(tank.hullAngle);
    const isAlly =
      victim.id === tank.ownerId ||
      Boolean(tank.tribeId && victim.tribeId && victim.tribeId === tank.tribeId);
    if (isAlly || now < victim.spawnProtectedUntil || isPlayerProtectedByInfinity(victim)) {
      const pushed = ctx.world.resolvePlayerPosition(cx + nxP * (r + 30), cy + nyP * (r + 30), CONFIG.PLAYER_RADIUS);
      victim.x = pushed.x;
      victim.y = pushed.y;
      ctx.spatialGrid.insert(victim);
      continue;
    }
    if (actorForChecks) {
      applyLimitlessDamageToPlayer({
        ctx,
        actor: actorForChecks,
        target: victim,
        damage: 250,
        kbVx: nxP * 480,
        kbVy: nyP * 480,
        weaponId: TANK_ITEM_ID,
        weaponLabel: 'M1A2 Abrams Tank',
        now,
        ignoreIframes: true
      });
    } else {
      ctx.combatService.applyEnvironmentalDamage(victim, 250, 'Crushed by M1A2 Abrams Tank', combatCb);
    }
  }

  for (const animal of ctx.animalService.queryNearby(cx, cy, r + 48)) {
    if (animal.isDead) continue;
    const dx = animal.x - cx;
    const dy = animal.y - cy;
    const dist = Math.hypot(dx, dy);
    if (dist > animal.radius + r) continue;
    if (actorForChecks && isDeerProtectedFromAttacker(actorForChecks, animal.kind)) continue;
    if (actorForChecks) {
      const nxA = dist > 0.1 ? dx / dist : 1;
      const nyA = dist > 0.1 ? dy / dist : 0;
      applyLimitlessDamageToAnimal({
        ctx,
        actor: actorForChecks,
        animal,
        damage: 500,
        kbVx: nxA * 460,
        kbVy: nyA * 460,
        weaponId: TANK_ITEM_ID,
        now
      });
    }
  }

  for (const npc of ctx.npcTribeService.queryNearbyNpcs(cx, cy, r + 44)) {
    if (npc.isDead) continue;
    const dx = npc.x - cx;
    const dy = npc.y - cy;
    const dist = Math.hypot(dx, dy);
    if (dist > npc.radius + r) continue;
    if (actorForChecks) {
      const nxN = dist > 0.1 ? dx / dist : 1;
      const nyN = dist > 0.1 ? dy / dist : 0;
      ctx.npcTribeService.damageNpcWarrior(ctx, npc.id, 500, nxN, nyN, 540, actorForChecks, now);
    }
  }
}

export function stepTankProjectilesCore(
  ctx: WorldRoomContext,
  projectiles: ActiveTankProjectile[],
  dt: number,
  now: number
): void {
  for (let i = projectiles.length - 1; i >= 0; i--) {
    const p = projectiles[i];
    const prevX = p.x;
    const prevY = p.y;
    const stepX = p.vx * dt;
    const stepY = p.vy * dt;
    const stepLen = Math.hypot(stepX, stepY);
    const nextX = prevX + stepX;
    const nextY = prevY + stepY;

    let hit = false;
    let hitX = nextX;
    let hitY = nextY;
    let bestT = 2;
    let hitPlayer: ActiveWorldPlayer | null = null;
    let hitAnimalId: number | null = null;
    let hitNpcId: number | null = null;
    let hitWallId: number | null = null;
    let hitStructId: number | null = null;

    const shooter = ctx.playersById.get(p.shooterId) || null;
    const rPad = p.kind === 'cannon' ? 12 : 5;

    const samples = p.kind === 'cannon' ? 4 : 2;
    for (let s = 1; s <= samples; s++) {
      const t = s / samples;
      const sx = prevX + stepX * t;
      const sy = prevY + stepY * t;
      if (ctx.world.overlapsUndergroundPortal(sx, sy, 8)) {
        bestT = t;
        hitX = sx;
        hitY = sy;
        hit = true;
        break;
      }
    }

    for (const target of ctx.playersById.values()) {
      if (target.isDead || target.id === p.shooterId || target.aboardTankId === p.tankId || target.isAirborneInViper) continue;
      if (target.worldLayer && target.worldLayer !== 'surface') continue;
      if (p.shooterTribeId && target.tribeId === p.shooterTribeId) continue;
      const t = segmentToCircleT(prevX, prevY, nextX, nextY, target.x, target.y, CONFIG.PLAYER_RADIUS + rPad);
      if (t !== null && t < bestT) {
        bestT = t; hitX = prevX + stepX * t; hitY = prevY + stepY * t;
        hit = true; hitPlayer = target; hitAnimalId = null; hitNpcId = null; hitWallId = null; hitStructId = null;
      }
    }

    const midX = (prevX + nextX) * 0.5;
    const midY = (prevY + nextY) * 0.5;
    const queryR = stepLen * 0.5 + 80;
    for (const animal of ctx.animalService.queryNearby(midX, midY, queryR)) {
      if (animal.isDead) continue;
      if (shooter && isDeerProtectedFromAttacker(shooter, animal.kind)) continue;
      const t = segmentToCircleT(prevX, prevY, nextX, nextY, animal.x, animal.y, animal.radius + rPad);
      if (t !== null && t < bestT) {
        bestT = t; hitX = prevX + stepX * t; hitY = prevY + stepY * t;
        hit = true; hitPlayer = null; hitAnimalId = animal.id; hitNpcId = null; hitWallId = null; hitStructId = null;
      }
    }

    for (const npc of ctx.npcTribeService.queryNearbyNpcs(midX, midY, queryR)) {
      if (npc.isDead) continue;
      const t = segmentToCircleT(prevX, prevY, nextX, nextY, npc.x, npc.y, npc.radius + rPad);
      if (t !== null && t < bestT) {
        bestT = t; hitX = prevX + stepX * t; hitY = prevY + stepY * t;
        hit = true; hitPlayer = null; hitAnimalId = null; hitNpcId = npc.id; hitWallId = null; hitStructId = null;
      }
    }

    for (const w of ctx.placedWalls.values()) {
      if (shooter && isOwnProtectedBuild(shooter, w.ownerId, w.tribeId)) continue;
      const t = segmentToCircleT(prevX, prevY, nextX, nextY, w.x, w.y, Math.max(w.length, w.thickness) * 0.42 + rPad);
      if (t !== null && t < bestT) {
        bestT = t; hitX = prevX + stepX * t; hitY = prevY + stepY * t;
        hit = true; hitPlayer = null; hitAnimalId = null; hitNpcId = null; hitWallId = w.id; hitStructId = null;
      }
    }
    for (const s of ctx.placedStructures.values()) {
      if (shooter && isOwnProtectedBuild(shooter, s.ownerId, s.tribeId)) continue;
      const eff = getEffectiveStructureTiles(s.tilesW, s.tilesH, s.rotationQuarter);
      const rad = Math.max(eff.tilesW, eff.tilesH) * CONFIG.BUILD_GRID_SIZE * 0.42 + rPad;
      const t = segmentToCircleT(prevX, prevY, nextX, nextY, s.x, s.y, rad);
      if (t !== null && t < bestT) {
        bestT = t; hitX = prevX + stepX * t; hitY = prevY + stepY * t;
        hit = true; hitPlayer = null; hitAnimalId = null; hitNpcId = null; hitWallId = null; hitStructId = s.id;
      }
    }

    if (!hit && stepLen >= p.distLeft) {
      const frac = Math.max(0, p.distLeft / Math.max(1e-5, stepLen));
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
    if (p.kind === 'cannon') {
      detonateCannonShell(ctx, p, shooter, hitX, hitY, now);
    } else {
      applyBulletImpact(ctx, p, shooter, hitPlayer, hitAnimalId, hitNpcId, hitWallId, hitStructId, hitX, hitY, now);
    }
  }
}

function detonateCannonShell(
  ctx: WorldRoomContext,
  p: ActiveTankProjectile,
  shooter: ActiveWorldPlayer | null,
  bx: number,
  by: number,
  now: number
): void {
  const splashR = TANK_CANNON_SPLASH_RADIUS;
  const combatCb = buildLimitlessCombatCallbacks(ctx);

  emitTankProximityEvent(ctx, bx, by, 2600, {
    type: 'TANK_EXPLOSION',
    tankId: p.tankId,
    x: Math.round(bx),
    y: Math.round(by),
    scale: 1.05
  });

  for (const victim of ctx.playersById.values()) {
    if (victim.isDead || victim.aboardTankId === p.tankId || victim.isAirborneInViper) continue;
    if (victim.worldLayer && victim.worldLayer !== 'surface') continue;
    if (p.shooterTribeId && victim.tribeId === p.shooterTribeId) continue;
    if (victim.id === p.shooterId) continue;
    const dx = victim.x - bx;
    const dy = victim.y - by;
    const dist = Math.hypot(dx, dy);
    if (dist > splashR + CONFIG.PLAYER_RADIUS) continue;
    if (now < victim.spawnProtectedUntil) continue;
    if (isPlayerProtectedByInfinity(victim)) {
      emitInfinityDeflectFx(ctx, victim, bx, by);
      continue;
    }
    const falloff = Math.max(0.35, 1 - dist / (splashR + CONFIG.PLAYER_RADIUS));
    const dmg = Math.round(180 * falloff);
    const nx = dist > 0.1 ? dx / dist : 1;
    const ny = dist > 0.1 ? dy / dist : 0;
    if (shooter) {
      applyLimitlessDamageToPlayer({
        ctx,
        actor: shooter,
        target: victim,
        damage: dmg,
        kbVx: nx * 620,
        kbVy: ny * 620,
        weaponId: TANK_ITEM_ID,
        weaponLabel: 'M1A2 Abrams 120mm Cannon',
        now,
        ignoreIframes: true
      });
    } else {
      ctx.combatService.applyEnvironmentalDamage(victim, dmg, 'Blasted by M1A2 Abrams 120mm Cannon', combatCb);
    }
  }

  if (shooter) {
    for (const animal of ctx.animalService.queryNearby(bx, by, splashR + 40)) {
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
          damage: Math.round(240 * Math.max(0.35, 1 - dist / (splashR + animal.radius))),
          kbVx: nx * 560,
          kbVy: ny * 560,
          weaponId: TANK_ITEM_ID,
          now
        });
      }
    }
    for (const npc of ctx.npcTribeService.queryNearbyNpcs(bx, by, splashR + 40)) {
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
          Math.round(240 * Math.max(0.35, 1 - dist / (splashR + npc.radius))),
          nx,
          ny,
          560,
          shooter,
          now
        );
      }
    }
  }

  for (const tr of ctx.world.queryNearbyTrees(bx, by)) {
    if (tr.destroyedAt !== null) continue;
    if (Math.hypot(tr.x - bx, tr.y - by) <= 125 + tr.trunkRadius) {
      tr.hp = 0; tr.destroyedAt = now; ctx.world.alteredTreeIds.add(tr.id);
      ctx.world.removeSolidCollider('tree', tr.id, tr.x, tr.y, tr.trunkRadius);
      ctx.pendingTreeRespawns.add(tr);
      ctx.emitRosterEvent({ type: 'TREE_HIT', id: tr.id, hp: 0, destroyed: true });
    }
  }
  for (const rk of ctx.world.queryNearbyRocks(bx, by)) {
    if (rk.destroyedAt !== null) continue;
    if (Math.hypot(rk.x - bx, rk.y - by) <= 125 + rk.radius) {
      rk.hp = 0; rk.destroyedAt = now; ctx.world.alteredRockIds.add(rk.id);
      ctx.world.removeSolidCollider('rock', rk.id, rk.x, rk.y, rk.radius);
      ctx.pendingRockRespawns.add(rk);
      ctx.emitRosterEvent({ type: 'ROCK_HIT', id: rk.id, hp: 0, destroyed: true });
    }
  }

  let dirty = false;
  for (const w of Array.from(ctx.placedWalls.values())) {
    if (shooter && isOwnProtectedBuild(shooter, w.ownerId, w.tribeId)) continue;
    const dist = Math.hypot(w.x - bx, w.y - by);
    if (dist <= splashR + 64) {
      w.hp = Math.max(0, w.hp - Math.round(900 * Math.max(0.35, 1 - dist / (splashR + 64))));
      const destroyed = w.hp <= 0;
      if (destroyed) {
        const bw = w.orientation === 'h' ? w.length / 2 : w.thickness / 2;
        const bh = w.orientation === 'h' ? w.thickness / 2 : w.length / 2;
        ctx.placedWalls.delete(w.id);
        ctx.world.removeBoxCollider('wall', w.id, w.x, w.y, bw, bh);
      }
      ctx.emitRosterEvent({ type: 'WALL_HIT', id: w.id, hp: w.hp, destroyed });
      dirty = true;
    }
  }
  for (const s of Array.from(ctx.placedStructures.values())) {
    if (shooter && isOwnProtectedBuild(shooter, s.ownerId, s.tribeId)) continue;
    const dist = Math.hypot(s.x - bx, s.y - by);
    if (dist <= splashR + 90) {
      s.hp = Math.max(0, s.hp - Math.round(850 * Math.max(0.35, 1 - dist / (splashR + 90))));
      const destroyed = s.hp <= 0;
      if (destroyed) ctx.removeStructureEntity(s);
      ctx.emitRosterEvent({ type: 'STRUCTURE_HIT', id: s.id, hp: s.hp, destroyed });
      dirty = true;
    }
  }
  if (dirty) ctx.markWorldStateDirty();
}

function applyBulletImpact(
  ctx: WorldRoomContext,
  p: ActiveTankProjectile,
  shooter: ActiveWorldPlayer | null,
  hitPlayer: ActiveWorldPlayer | null,
  hitAnimalId: number | null,
  hitNpcId: number | null,
  hitWallId: number | null,
  hitStructId: number | null,
  hx: number,
  hy: number,
  now: number
): void {
  const dmg = p.kind === '50cal' ? 24 : 14;
  const label = p.kind === '50cal' ? 'Tank .50 Cal Gunner' : 'Tank Coaxial MG';
  const combatCb = buildLimitlessCombatCallbacks(ctx);
  const vLen = Math.hypot(p.vx, p.vy) || 1;
  const dx = p.vx / vLen;
  const dy = p.vy / vLen;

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
        kbVx: dx * 220,
        kbVy: dy * 220,
        weaponId: TANK_ITEM_ID,
        weaponLabel: label,
        now,
        ignoreIframes: true
      });
    } else {
      ctx.combatService.applyEnvironmentalDamage(hitPlayer, dmg, `Shot by ${label}`, combatCb);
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
        damage: Math.round(dmg * 1.4),
        kbVx: dx * 240,
        kbVy: dy * 240,
        weaponId: TANK_ITEM_ID,
        now
      });
    }
    return;
  }
  if (hitNpcId !== null && shooter) {
    const npc = ctx.npcTribeService.npcsById.get(hitNpcId);
    if (npc && !npc.isDead) {
      ctx.npcTribeService.damageNpcWarrior(ctx, npc.id, Math.round(dmg * 1.4), dx, dy, 260, shooter, now);
    }
    return;
  }
  if (hitWallId !== null && p.kind === '50cal') {
    const w = ctx.placedWalls.get(hitWallId);
    if (w) {
      w.hp = Math.max(0, w.hp - 45);
      const destroyed = w.hp <= 0;
      if (destroyed) {
        const bw = w.orientation === 'h' ? w.length / 2 : w.thickness / 2;
        const bh = w.orientation === 'h' ? w.thickness / 2 : w.length / 2;
        ctx.placedWalls.delete(w.id);
        ctx.world.removeBoxCollider('wall', w.id, w.x, w.y, bw, bh);
      }
      ctx.emitRosterEvent({ type: 'WALL_HIT', id: w.id, hp: w.hp, destroyed });
      ctx.markWorldStateDirty();
    }
    return;
  }
  if (hitStructId !== null && p.kind === '50cal') {
    const s = ctx.placedStructures.get(hitStructId);
    if (s) {
      s.hp = Math.max(0, s.hp - 45);
      const destroyed = s.hp <= 0;
      if (destroyed) ctx.removeStructureEntity(s);
      ctx.emitRosterEvent({ type: 'STRUCTURE_HIT', id: s.id, hp: s.hp, destroyed });
      ctx.markWorldStateDirty();
    }
  }
}
