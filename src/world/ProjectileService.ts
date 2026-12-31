import { CONFIG } from '../config/index.js';
import type { ActiveWorldPlayer, WorldLayerKind } from '../models/types.js';
import { ANIMAL_SPECIES, applyAnimalHitReaction } from './animals/animalConfig.js';
import { damageAnimalByNpcCore } from './npcs/npcChaseSpreadHelper.js';
import { isDeerProtectedFromAttacker } from './animals/biomeWildlifeCatalog.js';
import {
  getClosedWallGateHalfExtents,
  getWallHalfExtents,
  segmentIntersectsAabb
} from './handlers/building/StructureWallOcclusionHelper.js';
import {
  damageCompletedBuildingCore,
  damageWallOrBuildingCore,
  findFirstHostileRoofHitAlongRay
} from './handlers/building/StructuralBuildingDamageHandler.js';
import type { WorldRoomContext } from './handlers/roomContext.js';
import { getEffectiveStructureTiles } from './handlers/building/BenchAndFloorHandler.js';
import { applyVenomToPlayerCore } from './handlers/combat/WildlifeStatusHandler.js';
import { sampleCaveFieldAt } from './underground/caveGeography.js';
import { getPlayerWorldLayer } from './underground/UndergroundService.js';

export interface ActiveArrowProjectile {
  id: number;
  ownerId: string;
  ownerShortId: number;
  ownerTribeId: string | null;
  ownerName: string;
  isNpc: boolean;
  npcClanId?: 'fang' | 'ward' | 'sun' | 'iron';
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  charge: number;
  damage: number;
  knockback: number;
  remainingRange: number;
  bornAt: number;
  elevatedWatchtowerId: number | null;
  worldLayer: WorldLayerKind;
  worldLayerInstanceId: number;
  isPoisonDart?: boolean;
  poisonDurationMs?: number;
  poisonTickDamage?: number;
  poisonTickIntervalMs?: number;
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
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) {
    return Math.hypot(ax - cx, ay - cy) <= radius ? 0 : null;
  }
  const t = Math.max(0, Math.min(1, ((cx - ax) * dx + (cy - ay) * dy) / lenSq));
  const px = ax + dx * t;
  const py = ay + dy * t;
  const distSq = (px - cx) * (px - cx) + (py - cy) * (py - cy);
  return distSq <= radius * radius ? t : null;
}

export class ProjectileService {
  public readonly arrows = new Map<number, ActiveArrowProjectile>();
  private nextArrowId = 1;

  public clear(): void {
    this.arrows.clear();
  }

  public spawnArrow(
    ctx: WorldRoomContext,
    params: {
      ownerId: string;
      ownerShortId: number;
      ownerTribeId: string | null;
      ownerName: string;
      isNpc: boolean;
      npcClanId?: 'fang' | 'ward' | 'sun' | 'iron';
      x: number;
      y: number;
      originX?: number;
      originY?: number;
      angle: number;
      charge: number;
      elevatedWatchtowerId?: number | null;
      worldLayer?: WorldLayerKind;
      worldLayerInstanceId?: number;
      isPoisonDart?: boolean;
      poisonDurationMs?: number;
      poisonTickDamage?: number;
      poisonTickIntervalMs?: number;
    },
    now: number = Date.now()
  ): ActiveArrowProjectile {
    const c = Math.max(0, Math.min(1, params.charge));
    const isDart = Boolean(params.isPoisonDart);
    const speed = isDart ? 650 : CONFIG.BOW_QUICK_SPEED + (CONFIG.BOW_FULL_SPEED - CONFIG.BOW_QUICK_SPEED) * c;
    const rawDamage = CONFIG.BOW_QUICK_DAMAGE + (CONFIG.BOW_FULL_DAMAGE - CONFIG.BOW_QUICK_DAMAGE) * c;
    const damage = isDart ? 10 : Math.round(params.isNpc ? rawDamage * 0.68 : rawDamage);
    const knockback = isDart ? 85 : Math.round(CONFIG.BOW_QUICK_KNOCKBACK + (CONFIG.BOW_FULL_KNOCKBACK - CONFIG.BOW_QUICK_KNOCKBACK) * c);
    const range = isDart ? 540 : Math.round(CONFIG.BOW_QUICK_RANGE + (CONFIG.BOW_FULL_RANGE - CONFIG.BOW_QUICK_RANGE) * c);

    if (this.arrows.size >= CONFIG.MAX_ACTIVE_ARROWS) {
      const oldest = this.arrows.keys().next().value;
      if (typeof oldest === 'number') this.arrows.delete(oldest);
    }

    const arrowLayer: WorldLayerKind = params.worldLayer || 'surface';
    const arrowInst = arrowLayer === 'mineshaft' ? (params.worldLayerInstanceId || 0) : 0;
    const arrow: ActiveArrowProjectile = {
      id: this.nextArrowId++,
      ownerId: params.ownerId,
      ownerShortId: params.ownerShortId,
      ownerTribeId: params.ownerTribeId,
      ownerName: params.ownerName,
      isNpc: params.isNpc,
      npcClanId: params.npcClanId,
      x: params.x,
      y: params.y,
      vx: Math.cos(params.angle) * speed,
      vy: Math.sin(params.angle) * speed,
      angle: params.angle,
      charge: c,
      damage,
      knockback,
      remainingRange: range,
      bornAt: now,
      elevatedWatchtowerId: arrowLayer === 'surface' ? (params.elevatedWatchtowerId ?? null) : null,
      worldLayer: arrowLayer, worldLayerInstanceId: arrowInst,
      ...(isDart ? { isPoisonDart: true, poisonDurationMs: params.poisonDurationMs ?? 8000, poisonTickDamage: params.poisonTickDamage ?? 4, poisonTickIntervalMs: params.poisonTickIntervalMs ?? 1500 } : {})
    };
    if (
      typeof params.originX === 'number' &&
      typeof params.originY === 'number' &&
      Number.isFinite(params.originX) &&
      Number.isFinite(params.originY)
    ) {
      const muzzleHit = this.resolveEarliestArrowHit(
        ctx,
        arrow,
        params.originX,
        params.originY,
        params.x,
        params.y,
        now
      );
      if (muzzleHit) {
        this.applyArrowHit(ctx, arrow, muzzleHit, now);
        return arrow;
      }
    }

    this.arrows.set(arrow.id, arrow);

    const firedPayload = {
      type: 'ARROW_FIRED',
      id: arrow.id,
      ownerShortId: arrow.ownerShortId,
      isNpc: arrow.isNpc,
      x: Math.round(arrow.x * 10) / 10,
      y: Math.round(arrow.y * 10) / 10,
      vx: Math.round(arrow.vx),
      vy: Math.round(arrow.vy),
      angle: Number(arrow.angle.toFixed(4)),
      charge: Number(c.toFixed(2)),
      maxRange: range,
      ...(arrow.isPoisonDart ? { isPoisonDart: true } : {})
    };
    if (arrowLayer === 'surface') {
      ctx.broadcastProximityEvent(arrow.x, arrow.y, firedPayload);
    } else {
      ctx.undergroundService.broadcastToLayer(ctx, arrowLayer, arrowInst, firedPayload, { x: arrow.x, y: arrow.y, maxDist: 2800 });
    }
    return arrow;
  }

  public step(ctx: WorldRoomContext, dt: number, now: number): void {
    if (this.arrows.size === 0) return;
    for (const [arrowId, arrow] of this.arrows.entries()) {
      if (arrow.remainingRange <= 0 || now - arrow.bornAt > 3500) {
        this.arrows.delete(arrowId);
        continue;
      }

      const prevX = arrow.x;
      const prevY = arrow.y;
      const nextX = prevX + arrow.vx * dt;
      const nextY = prevY + arrow.vy * dt;
      const stepDist = Math.hypot(nextX - prevX, nextY - prevY);

      if (
        nextX < 24 ||
        nextX > ctx.world.size - 24 ||
        nextY < 24 ||
        nextY > ctx.world.size - 24
      ) {
        this.arrows.delete(arrowId);
        continue;
      }

      const hit = this.resolveEarliestArrowHit(ctx, arrow, prevX, prevY, nextX, nextY, now);
      if (hit) {
        this.applyArrowHit(ctx, arrow, hit, now);
        this.arrows.delete(arrowId);
        continue;
      }

      arrow.x = nextX;
      arrow.y = nextY;
      arrow.remainingRange -= stepDist;
      if (arrow.remainingRange <= 0) {
        this.arrows.delete(arrowId);
      }
    }
  }

  private resolveEarliestArrowHit(
    ctx: WorldRoomContext,
    arrow: ActiveArrowProjectile,
    ax: number,
    ay: number,
    bx: number,
    by: number,
    now: number
  ):
    | { kind: 'wall'; t: number; x: number; y: number; wallId: number }
    | { kind: 'roof'; t: number; x: number; y: number; buildingId: number }
    | { kind: 'structure'; t: number; x: number; y: number; structureId: number }
    | { kind: 'obstacle'; t: number; x: number; y: number }
    | { kind: 'player'; t: number; x: number; y: number; player: ActiveWorldPlayer }
    | { kind: 'animal'; t: number; x: number; y: number; animalId: number }
    | { kind: 'npc'; t: number; x: number; y: number; npcId: number }
    | null {
    let bestT = 1.0001;
    let best:
      | { kind: 'wall'; t: number; x: number; y: number; wallId: number }
      | { kind: 'roof'; t: number; x: number; y: number; buildingId: number }
      | { kind: 'structure'; t: number; x: number; y: number; structureId: number }
      | { kind: 'obstacle'; t: number; x: number; y: number }
      | { kind: 'player'; t: number; x: number; y: number; player: ActiveWorldPlayer }
      | { kind: 'animal'; t: number; x: number; y: number; animalId: number }
      | { kind: 'npc'; t: number; x: number; y: number; npcId: number }
      | null = null;

    const midX = (ax + bx) * 0.5;
    const midY = (ay + by) * 0.5;
    const segHalf = Math.hypot(bx - ax, by - ay) * 0.5 + 80;

    // Underground arrow isolation: collide ONLY against cave/mineshaft walls, underground boulders, and same-layer players!
    if (arrow.worldLayer !== 'surface') {
      const currentDay = ctx.getDayCycleSnapshot().dayNumber;
      // 1. Subterranean solid wall check along arrow step
      const samples = 4;
      for (let s = 1; s <= samples; s++) {
        const frac = s / samples;
        const sx = ax + (bx - ax) * frac;
        const sy = ay + (by - ay) * frac;
        let hitWall = false;
        if (arrow.worldLayer === 'cave') {
          hitWall = !sampleCaveFieldAt(sx, sy, ctx.undergroundService.worldSeed, ctx.undergroundService.worldSize).walkable;
        } else if (arrow.worldLayerInstanceId > 0) {
          const inst = ctx.undergroundService.getOrCreateMineshaftInstance(arrow.worldLayerInstanceId, currentDay);
          const col = Math.floor(sx / inst.tileSize);
          const row = Math.floor(sy / inst.tileSize);
          hitWall = col < 0 || col >= inst.cols || row < 0 || row >= inst.rows || inst.grid[row * inst.cols + col] === 0;
        }
        if (hitWall && frac < bestT) {
          bestT = frac;
          best = { kind: 'obstacle', t: frac, x: sx, y: sy };
          break;
        }
      }

      // 2. Underground boulders
      const uRocks = ctx.undergroundService.queryNearbyUndergroundRocks(
        { worldLayer: arrow.worldLayer, worldLayerInstanceId: arrow.worldLayerInstanceId, x: midX, y: midY },
        now,
        currentDay
      );
      for (let i = 0; i < uRocks.length; i++) {
        const rk = uRocks[i];
        const t = segmentToCircleT(ax, ay, bx, by, rk.x, rk.y, rk.radius * 0.88 + 3);
        if (t !== null && t < bestT) {
          bestT = t;
          best = { kind: 'obstacle', t, x: ax + (bx - ax) * t, y: ay + (by - ay) * t };
        }
      }

      // 3. Same-layer underground players
      const nearPlayers = ctx.spatialGrid.queryNearby(midX, midY, segHalf + 40);
      for (let i = 0; i < nearPlayers.length; i++) {
        const p = nearPlayers[i];
        if (p.isDead || p.skyWalk) continue;
        const pl = getPlayerWorldLayer(p);
        if (pl.layer !== arrow.worldLayer || pl.instanceId !== arrow.worldLayerInstanceId) continue;
        if (!arrow.isNpc && p.id === arrow.ownerId) continue;
        if (!arrow.isNpc && arrow.ownerTribeId && p.tribeId === arrow.ownerTribeId) continue;
        const t = segmentToCircleT(ax, ay, bx, by, p.x, p.y, CONFIG.PLAYER_RADIUS + 4);
        if (t !== null && t < bestT) {
          bestT = t;
          best = { kind: 'player', t, x: ax + (bx - ax) * t, y: ay + (by - ay) * t, player: p };
        }
      }
      return best;
    }

    const isElevated = arrow.elevatedWatchtowerId !== null;

    // 1. Placed Walls & Closed Wall Doors (open Wall Doors let arrows pass; elevated Watchtower arrows clear walls!)
    if (!isElevated) {
      for (const wall of ctx.placedWalls.values()) {
        if (wall.wallTier === 'build_door' && wall.doorOpen) continue;
        const { halfW, halfH } = getWallHalfExtents(wall);
        if (Math.abs(wall.x - midX) > halfW + segHalf || Math.abs(wall.y - midY) > halfH + segHalf) continue;
        const t = segmentIntersectsAabb(
          ax, ay, bx, by,
          wall.x - halfW - 3, wall.x + halfW + 3,
          wall.y - halfH - 3, wall.y + halfH + 3
        );
        if (t !== null && t < bestT) {
          bestT = t;
          best = { kind: 'wall', t, x: ax + (bx - ax) * t, y: ay + (by - ay) * t, wallId: wall.id };
        }
      }
    } else if (!arrow.isNpc) {
      const roofHit = findFirstHostileRoofHitAlongRay(
        ctx, ax, ay, bx, by, arrow.ownerId, arrow.ownerTribeId, bestT
      );
      if (roofHit && roofHit.t < bestT) {
        bestT = roofHit.t;
        best = { kind: 'roof', t: roofHit.t, x: roofHit.x, y: roofHit.y, buildingId: roofHit.buildingId };
      }
    }

    // 2. Closed Wall Gates & Enclosed Buildings (dock_hut, watchtower)
    for (const s of ctx.placedStructures.values()) {
      if (s.kind === 'wall_gate' && (s.gateOpen || isElevated)) continue;
      if (s.kind === 'watchtower' && s.id === arrow.elevatedWatchtowerId) continue;
      if (
        s.kind !== 'wall_gate' &&
        s.kind !== 'dock_hut' &&
        s.kind !== 'watchtower'
      ) {
        continue;
      }
      let halfW: number;
      let halfH: number;
      if (s.kind === 'wall_gate') {
        const ext = getClosedWallGateHalfExtents(s);
        halfW = ext.halfW + 3;
        halfH = ext.halfH + 3;
      } else {
        const eff = getEffectiveStructureTiles(s.tilesW, s.tilesH, s.rotationQuarter);
        halfW = (eff.tilesW * CONFIG.BUILD_GRID_SIZE) / 2;
        halfH = (eff.tilesH * CONFIG.BUILD_GRID_SIZE) / 2;
      }
      if (Math.abs(s.x - midX) > halfW + segHalf || Math.abs(s.y - midY) > halfH + segHalf) continue;
      const t = segmentIntersectsAabb(ax, ay, bx, by, s.x - halfW, s.x + halfW, s.y - halfH, s.y + halfH);
      if (t !== null && t < bestT) {
        bestT = t;
        best = { kind: 'structure', t, x: ax + (bx - ax) * t, y: ay + (by - ay) * t, structureId: s.id };
      }
    }

    // 3. Natural Trees & Rocks
    const nearTrees = ctx.world.queryNearbyTrees(midX, midY);
    for (let i = 0; i < nearTrees.length; i++) {
      const tr = nearTrees[i];
      if (tr.destroyedAt !== null) continue;
      const t = segmentToCircleT(ax, ay, bx, by, tr.x, tr.y, tr.trunkRadius + 3);
      if (t !== null && t < bestT) {
        bestT = t;
        best = { kind: 'obstacle', t, x: ax + (bx - ax) * t, y: ay + (by - ay) * t };
      }
    }
    const nearRocks = ctx.world.queryNearbyRocks(midX, midY);
    for (let i = 0; i < nearRocks.length; i++) {
      const rk = nearRocks[i];
      if (rk.destroyedAt !== null) continue;
      const t = segmentToCircleT(ax, ay, bx, by, rk.x, rk.y, rk.radius + 3);
      if (t !== null && t < bestT) {
        bestT = t;
        best = { kind: 'obstacle', t, x: ax + (bx - ax) * t, y: ay + (by - ay) * t };
      }
    }

    // 4. Players (Friendly Fire OFF! Surface layer only)
    const nearPlayers = ctx.spatialGrid.queryNearby(midX, midY, segHalf + 40);
    for (let i = 0; i < nearPlayers.length; i++) {
      const p = nearPlayers[i];
      if (p.isDead || p.isAirborneInViper || p.skyWalk) continue;
      if (getPlayerWorldLayer(p).layer !== 'surface') continue;
      if (!arrow.isNpc && p.id === arrow.ownerId) continue;
      if (!arrow.isNpc && arrow.ownerTribeId && p.tribeId === arrow.ownerTribeId) continue;
      const t = segmentToCircleT(ax, ay, bx, by, p.x, p.y, CONFIG.PLAYER_RADIUS + 4);
      if (t !== null && t < bestT) {
        bestT = t;
        best = { kind: 'player', t, x: ax + (bx - ax) * t, y: ay + (by - ay) * t, player: p };
      }
    }

    // 5. Wildlife Animals (Player arrows & NPC Bow Archer arrows — excludes Blowgun Poison Darts)
    if (!arrow.isPoisonDart) {
      const shooter = arrow.isNpc ? undefined : ctx.playersById.get(arrow.ownerId);
      const nearAnimals = ctx.animalService.queryNearby(midX, midY, segHalf + 40);
      for (let i = 0; i < nearAnimals.length; i++) {
        const a = nearAnimals[i];
        if (a.isDead || a.isHiddenByCycle || a.isAirborne) continue;
        if (shooter && isDeerProtectedFromAttacker(shooter, a.kind)) continue;
        const t = segmentToCircleT(ax, ay, bx, by, a.x, a.y, a.radius + 5);
        if (t !== null && t < bestT) {
          bestT = t;
          best = { kind: 'animal', t, x: ax + (bx - ax) * t, y: ay + (by - ay) * t, animalId: a.id };
        }
      }
    }

    // 6. NPC Tribe Warriors & Raiders
    if (!arrow.isNpc && ctx.npcTribeService) {
      const nearNpcs = ctx.npcTribeService.queryNearbyNpcs(midX, midY, segHalf + 40);
      for (let i = 0; i < nearNpcs.length; i++) {
        const n = nearNpcs[i];
        if (n.isDead) continue;
        if (now < n.spawnProtectedUntil) continue;
        const t = segmentToCircleT(ax, ay, bx, by, n.x, n.y, n.radius + 5);
        if (t !== null && t < bestT) {
          bestT = t;
          best = { kind: 'npc', t, x: ax + (bx - ax) * t, y: ay + (by - ay) * t, npcId: n.id };
        }
      }
    }

    return best;
  }

  private applyArrowHit(
    ctx: WorldRoomContext,
    arrow: ActiveArrowProjectile,
    hit: NonNullable<ReturnType<ProjectileService['resolveEarliestArrowHit']>>,
    now: number
  ): void {
    const dirX = Math.cos(arrow.angle);
    const dirY = Math.sin(arrow.angle);

    if (hit.kind === 'wall') {
      const wall = ctx.placedWalls.get(hit.wallId);
      let wallChip = 0;
      if (
        wall &&
        (arrow.isNpc ||
          (wall.ownerId !== arrow.ownerId && (!arrow.ownerTribeId || wall.tribeId !== arrow.ownerTribeId)))
      ) {
        wallChip = Math.round(5 + arrow.charge * 5);
        damageWallOrBuildingCore(ctx, wall.id, wallChip, now);
      }
      this.emitArrowHit(ctx, arrow, hit.x, hit.y, 'wall', true, wallChip);
      return;
    }

    if (hit.kind === 'roof') {
      const roofChip = Math.round(5 + arrow.charge * 5);
      damageCompletedBuildingCore(ctx, hit.buildingId, roofChip, now);
      this.emitArrowHit(ctx, arrow, hit.x, hit.y, 'wall', true, roofChip);
      return;
    }

    if (hit.kind === 'structure') {
      const s = ctx.placedStructures.get(hit.structureId);
      let structChip = 0;
      if (
        s &&
        (arrow.isNpc ||
          (s.ownerId !== arrow.ownerId && (!arrow.ownerTribeId || s.tribeId !== arrow.ownerTribeId)))
      ) {
        structChip = Math.round(5 + arrow.charge * 5);
        s.hp = Math.max(0, s.hp - structChip);
        s.lastDamagedAt = now;
        const destroyed = s.hp <= 0;
        if (destroyed) {
          ctx.removeStructureEntity(s);
          ctx.spawnGroundDrop('wood', 6, s.x, s.y);
          ctx.syncStandingBaseAutosave(s.tribeId || s.ownerId, now);
          ctx.markWorldStateDirty();
        }
        const payload = { type: 'STRUCTURE_HIT', id: s.id, hp: s.hp, maxHp: s.maxHp, destroyed };
        if (destroyed) ctx.emitRosterEvent(payload);
        else ctx.broadcastProximityEvent(s.x, s.y, payload);
      }
      this.emitArrowHit(ctx, arrow, hit.x, hit.y, 'structure', true, structChip);
      return;
    }

    if (hit.kind === 'obstacle') {
      this.emitArrowHit(ctx, arrow, hit.x, hit.y, 'obstacle', true);
      return;
    }

    if (hit.kind === 'player') {
      const target = hit.player;
      if (target.skyWalk || now < target.spawnProtectedUntil) {
        if (!arrow.isNpc) {
          ctx.emitPlayerEvent(arrow.ownerId, {
            type: 'ACTION_NOTICE',
            message: 'Target has Spawn Protection',
            x: Math.round(target.x),
            y: Math.round(target.y)
          });
        }
        this.emitArrowHit(ctx, arrow, hit.x, hit.y, 'blocked', false);
        return;
      }
      if (target.isAdmin && target.hasLimitless && target.limitlessActive && target.infinityActive) {
        ctx.broadcastProximityEvent(target.x, target.y, {
          type: 'LIMITLESS_FX',
          kind: 'infinity_deflect',
          casterShortId: target.shortId,
          x: Math.round(target.x * 10) / 10,
          y: Math.round(target.y * 10) / 10,
          angle: Number(Math.atan2(-dirY, -dirX).toFixed(4))
        });
        this.emitArrowHit(ctx, arrow, hit.x, hit.y, 'blocked', false);
        return;
      }

      const attackerPlayer = arrow.isNpc ? null : ctx.playersById.get(arrow.ownerId) || null;
      if (attackerPlayer && now < attackerPlayer.spawnProtectedUntil) {
        attackerPlayer.spawnProtectedUntil = 0;
      }
      if (attackerPlayer) attackerPlayer.combatUntil = now + CONFIG.COMBAT_MODE_MS;
      target.combatUntil = now + CONFIG.COMBAT_MODE_MS;
      target.lastDamagedAt = now;
      target.hp = Math.max(0, target.hp - arrow.damage);
      target.kbVx = dirX * arrow.knockback;
      target.kbVy = dirY * arrow.knockback;

      const hitPayload = {
        type: 'PLAYER_HIT',
        targetShortId: target.shortId,
        attackerShortId: arrow.ownerShortId,
        damage: arrow.damage,
        hp: target.hp,
        maxHp: target.maxHp,
        dirX: Number(dirX.toFixed(3)),
        dirY: Number(dirY.toFixed(3)),
        weaponId: 'wooden_bow',
        attackerCombatRemainingMs: attackerPlayer ? Math.max(0, attackerPlayer.combatUntil - now) : 0,
        targetCombatRemainingMs: Math.max(0, target.combatUntil - now)
      };
      if (arrow.worldLayer === 'surface') {
        ctx.broadcastProximityEvent(target.x, target.y, hitPayload);
      } else {
        ctx.undergroundService.broadcastToLayer(ctx, arrow.worldLayer, arrow.worldLayerInstanceId, hitPayload, { x: target.x, y: target.y, maxDist: CONFIG.EVENT_AOI_RADIUS });
      }

      if (target.hp <= 0) {
        if (attackerPlayer) {
          attackerPlayer.pvpKills += 1;
          attackerPlayer.score += 150;
          ctx.syncPlayerInventory(attackerPlayer);
        }
        const cause = arrow.isPoisonDart
          ? 'Struck down by a Jungle Blowgun Dart'
          : arrow.isNpc
            ? `Shot down by ${arrow.ownerName}`
            : `Eliminated by ${arrow.ownerName} with Hunting Bow`;
        ctx.combatService.handlePlayerDeath(target, attackerPlayer, cause, {
          onSpawnDrop: (itemId, count, ox, oy, dur) =>
            ctx.spawnGroundDrop(itemId, count, ox, oy, undefined, undefined, false, dur, arrow.worldLayer, arrow.worldLayerInstanceId),
          onBroadcastProximityEvent: (x, y, payload) =>
            arrow.worldLayer === 'surface'
              ? ctx.broadcastProximityEvent(x, y, payload)
              : ctx.undergroundService.broadcastToLayer(ctx, arrow.worldLayer, arrow.worldLayerInstanceId, payload, { x, y, maxDist: 2800 }),
          onBroadcastGlobalEvent: (payload) => ctx.emitRosterEvent(payload),
          onSendPlayerEvent: (pid, payload) => ctx.emitPlayerEvent(pid, payload),
          onSyncInventory: (v) => ctx.syncPlayerInventory(v),
          onPlayerDied: (v) => {
            ctx.clearPlayerInventoryPersistence(v.id);
            ctx.clearSessionResume(v.id);
          }
        });
      } else {
        if (arrow.isPoisonDart) applyVenomToPlayerCore(ctx, target, arrow.poisonDurationMs ?? 8000, 'Blowgun Poison', now, arrow.poisonTickDamage ?? 4, arrow.poisonTickIntervalMs ?? 1500);
        ctx.syncPlayerInventory(target);
      }
      this.emitArrowHit(ctx, arrow, hit.x, hit.y, 'player', false, arrow.damage);
      return;
    }

    if (hit.kind === 'animal') {
      const animal = ctx.animalService.animalsById.get(hit.animalId);
      if (arrow.isNpc && animal && !animal.isDead) {
        const npcId = arrow.ownerId.startsWith('npc_') ? Number(arrow.ownerId.slice(4)) : 0;
        damageAnimalByNpcCore(ctx, animal, Number.isFinite(npcId) ? npcId : 0, arrow.damage, dirX, dirY, arrow.knockback, 'wooden_bow', now);
        this.emitArrowHit(ctx, arrow, hit.x, hit.y, 'animal', false, arrow.damage);
        return;
      }
      const attackerPlayer = ctx.playersById.get(arrow.ownerId);
      if (attackerPlayer && animal && !animal.isDead && !isDeerProtectedFromAttacker(attackerPlayer, animal.kind)) {
        animal.hp = Math.max(0, animal.hp - arrow.damage);
        animal.lastDamagedAt = now;
        const kbResist = Math.max(0, Math.min(0.95, ANIMAL_SPECIES[animal.kind].knockbackResist ?? 0));
        animal.kbVx = dirX * arrow.knockback * (1 - kbResist);
        animal.kbVy = dirY * arrow.knockback * (1 - kbResist);
        const killed = animal.hp <= 0;
        if (killed) {
          animal.isDead = true;
          animal.respawnAt = now + 45000;
          animal.fleeUntil = 0; animal.isMoving = false; animal.isAirborne = false;
          animal.aggroTargetId = null; animal.grabTargetPlayerId = null; animal.grabTargetAnimalId = null;
          animal.kbVx = 0; animal.kbVy = 0;
          attackerPlayer.animalKills += 1;
          attackerPlayer.score += 25;
          const spec = ANIMAL_SPECIES[animal.kind];
          if (spec && spec.meatMax > 0 && spec.meatItem) {
            const mc = spec.meatMin + Math.floor(Math.random() * (spec.meatMax - spec.meatMin + 1));
            ctx.spawnGroundDrop(spec.meatItem, mc, animal.x, animal.y);
          }
          if (animal.kind === 'sheep') ctx.spawnGroundDrop('wool', 1, animal.x, animal.y);
          if (spec && spec.leatherChance > 0 && Math.random() < spec.leatherChance) {
            ctx.spawnGroundDrop('leather', 1 + (Math.random() < 0.5 ? 1 : 0), animal.x, animal.y);
          }
          if (animal.kind === 'chicken' || animal.kind === 'duck' || animal.kind === 'sparrow' || animal.kind === 'crow') {
            ctx.spawnGroundDrop('feather', 2 + Math.floor(Math.random() * 2), animal.x, animal.y);
          }
        } else {
          applyAnimalHitReaction(animal, attackerPlayer.id, dirX, dirY, now, 4500);
          ctx.animalService.markAnimalActive(animal);
        }
        ctx.broadcastProximityEvent(animal.x, animal.y, {
          type: 'ANIMAL_HIT',
          id: animal.id,
          kind: animal.kind,
          attackerShortId: arrow.ownerShortId,
          damage: arrow.damage,
          hp: animal.hp,
          maxHp: animal.maxHp,
          x: Math.round(animal.x),
          y: Math.round(animal.y),
          dirX: Number(dirX.toFixed(3)),
          dirY: Number(dirY.toFixed(3)),
          weaponId: 'wooden_bow',
          killed
        });
      }
      this.emitArrowHit(ctx, arrow, hit.x, hit.y, 'animal', false, arrow.damage);
      return;
    }

    if (hit.kind === 'npc' && ctx.npcTribeService) {
      const attackerPlayer = ctx.playersById.get(arrow.ownerId) || null;
      ctx.npcTribeService.damageNpcWarrior(ctx, hit.npcId, arrow.damage, dirX, dirY, arrow.knockback, attackerPlayer, now);
      this.emitArrowHit(ctx, arrow, hit.x, hit.y, 'npc', false, arrow.damage);
    }
  }

  private emitArrowHit(
    ctx: WorldRoomContext,
    arrow: ActiveArrowProjectile,
    x: number,
    y: number,
    targetKind: string,
    lodge: boolean,
    damage = 0
  ): void {
    const payload = {
      type: 'ARROW_HIT',
      id: arrow.id,
      x: Math.round(x * 10) / 10,
      y: Math.round(y * 10) / 10,
      angle: Number(arrow.angle.toFixed(4)),
      charge: Number(arrow.charge.toFixed(2)),
      targetKind,
      lodge,
      damage,
      ...(arrow.isPoisonDart ? { isPoisonDart: true } : {})
    };
    if (arrow.worldLayer === 'surface') {
      ctx.broadcastProximityEvent(x, y, payload);
    } else {
      ctx.undergroundService.broadcastToLayer(ctx, arrow.worldLayer, arrow.worldLayerInstanceId, payload, { x, y, maxDist: 2800 });
    }
  }
}
