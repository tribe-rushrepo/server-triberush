import { CONFIG } from '../config/index.js';
import type {
  ActiveWorldPlayer,
  ObsidianSpireVariant,
  WorldPlacedObsidianSpire
} from '../models/types.js';
import {
  ELECTRIC_SPIRE_ITEM_ID,
  ELECTRIC_SPIRE_STRIKE_DAMAGE,
  ELECTRIC_SPIRE_STRIKE_RADIUS,
  ELECTRIFIED_DURATION_MS,
  ELECTRIFIED_TICK_DAMAGE,
  ELECTRIFIED_TICK_MS,
  HOSTILE_PREDATOR_ANIMAL_KINDS,
  MAGMA_SPIRE_BLAST_RADIUS,
  MAGMA_SPIRE_CENTER_DAMAGE,
  MAGMA_SPIRE_EDGE_DAMAGE,
  MAGMA_SPIRE_ITEM_ID,
  OBSIDIAN_SPIRE_MAX_HP,
  OBSIDIAN_SPIRE_MIN_RANGE
} from '../models/obsidianSpireTypes.js';
import {
  applyLimitlessDamageToAnimal,
  applyLimitlessDamageToPlayer,
  buildLimitlessCombatCallbacks,
  emitInfinityDeflectFx,
  isPlayerProtectedByInfinity
} from './handlers/admin/LimitlessDestructionHelper.js';
import { getEffectiveStructureTiles } from './handlers/building/BenchAndFloorHandler.js';
import type { WorldRoomContext } from './handlers/roomContext.js';
import type { WorldRoom } from './WorldRoom.js';

export function emitSpireProximityEvent(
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

export function isFriendlyBuild(
  spire: Pick<WorldPlacedObsidianSpire, 'ownerId' | 'tribeId'>,
  ownerId: string,
  tribeId: string | null | undefined
): boolean {
  if (spire.tribeId && tribeId && spire.tribeId === tribeId) return true;
  return ownerId === spire.ownerId;
}

export function resolveLiveTargetPos(
  ctx: WorldRoomContext,
  entityKind: 'player' | 'npc' | 'animal',
  entityId: string | number,
  leadSec: number
): { x: number; y: number; alive: boolean } {
  if (entityKind === 'player') {
    const p = ctx.playersById.get(String(entityId));
    if (!p || p.isDead || (p.worldLayer && p.worldLayer !== 'surface')) {
      return { x: 0, y: 0, alive: false };
    }
    return {
      x: Math.max(64, Math.min(ctx.world.size - 64, p.x + p.vx * leadSec)),
      y: Math.max(64, Math.min(ctx.world.size - 64, p.y + p.vy * leadSec)),
      alive: true
    };
  }
  if (entityKind === 'npc') {
    const npc = ctx.npcTribeService.npcsById.get(Number(entityId));
    if (!npc || npc.isDead) return { x: 0, y: 0, alive: false };
    return { x: npc.x + (npc.vx || 0) * leadSec, y: npc.y + (npc.vy || 0) * leadSec, alive: true };
  }
  const animal = ctx.animalService.animalsById.get(Number(entityId));
  if (!animal || animal.isDead || animal.isHiddenByCycle || !HOSTILE_PREDATOR_ANIMAL_KINDS.has(animal.kind)) {
    return { x: 0, y: 0, alive: false };
  }
  const moveSpd = animal.isMoving ? 115 : 0;
  return {
    x: animal.x + Math.cos(animal.angle) * moveSpd * leadSec,
    y: animal.y + Math.sin(animal.angle) * moveSpd * leadSec,
    alive: true
  };
}

export function collectHostilesInRadius(
  ctx: WorldRoomContext,
  spire: WorldPlacedObsidianSpire,
  radius: number,
  now: number
): Array<{
  entityKind: 'player' | 'npc' | 'animal';
  entityId: string | number;
  x: number;
  y: number;
  dist: number;
  priority: number;
}> {
  const out: Array<{
    entityKind: 'player' | 'npc' | 'animal';
    entityId: string | number;
    x: number;
    y: number;
    dist: number;
    priority: number;
  }> = [];
  const owner = ctx.playersById.get(spire.ownerId);
  const activeTribeId = owner ? owner.tribeId : spire.tribeId;

  // 1. Enemy Players (highest priority = 0; ignores owner, Tribe members, underground, spawn-protected)
  for (const p of ctx.playersById.values()) {
    if (p.isDead || p.id === spire.ownerId || p.isAirborneInViper) continue;
    if (p.worldLayer && p.worldLayer !== 'surface') continue;
    if (activeTribeId && p.tribeId === activeTribeId) continue;
    if (now < p.spawnProtectedUntil) continue;
    const d = Math.hypot(p.x - spire.x, p.y - spire.y);
    if (d <= radius && d >= OBSIDIAN_SPIRE_MIN_RANGE) {
      out.push({ entityKind: 'player', entityId: p.id, x: p.x, y: p.y, dist: d, priority: 0 });
    }
  }

  // 2. Hostile NPC Raiders (priority = 1)
  for (const npc of ctx.npcTribeService.queryNearbyNpcs(spire.x, spire.y, radius)) {
    if (npc.isDead) continue;
    const d = Math.hypot(npc.x - spire.x, npc.y - spire.y);
    if (d <= radius && d >= OBSIDIAN_SPIRE_MIN_RANGE) {
      out.push({ entityKind: 'npc', entityId: npc.id, x: npc.x, y: npc.y, dist: d, priority: 1 });
    }
  }

  // 3. Hostile Predator Animals ONLY (priority = 2; passive wildlife strictly ignored!)
  for (const animal of ctx.animalService.queryNearby(spire.x, spire.y, radius)) {
    if (animal.isDead || animal.isHiddenByCycle || !HOSTILE_PREDATOR_ANIMAL_KINDS.has(animal.kind)) continue;
    const d = Math.hypot(animal.x - spire.x, animal.y - spire.y);
    if (d <= radius && d >= OBSIDIAN_SPIRE_MIN_RANGE) {
      out.push({ entityKind: 'animal', entityId: animal.id, x: animal.x, y: animal.y, dist: d, priority: 2 });
    }
  }

  out.sort((a, b) => a.priority - b.priority || a.dist - b.dist);
  return out;
}

export function detonateMagmaShellCore(
  ctx: WorldRoomContext,
  spire: WorldPlacedObsidianSpire,
  bx: number,
  by: number,
  now: number
): void {
  const splashR = MAGMA_SPIRE_BLAST_RADIUS;
  const owner = ctx.playersById.get(spire.ownerId) || null;
  const activeTribeId = owner ? owner.tribeId : spire.tribeId;
  const combatCb = buildLimitlessCombatCallbacks(ctx);

  emitSpireProximityEvent(ctx, bx, by, 3000, {
    type: 'SPIRE_MAGMA_EXPLOSION',
    spireId: spire.id,
    x: Math.round(bx),
    y: Math.round(by),
    scale: 1.95
  });

  // 1. Hostile Players (Owner & Tribe immune!)
  for (const victim of ctx.playersById.values()) {
    if (victim.isDead || victim.id === spire.ownerId || victim.isAirborneInViper) continue;
    if (victim.worldLayer && victim.worldLayer !== 'surface') continue;
    if (activeTribeId && victim.tribeId === activeTribeId) continue;
    if (now < victim.spawnProtectedUntil) continue;
    const dx = victim.x - bx;
    const dy = victim.y - by;
    const dist = Math.hypot(dx, dy);
    if (dist > splashR + CONFIG.PLAYER_RADIUS) continue;
    if (isPlayerProtectedByInfinity(victim)) {
      emitInfinityDeflectFx(ctx, victim, bx, by);
      continue;
    }
    const ratio = Math.min(1, dist / (splashR + CONFIG.PLAYER_RADIUS));
    const dmg = Math.round(
      MAGMA_SPIRE_CENTER_DAMAGE - (MAGMA_SPIRE_CENTER_DAMAGE - MAGMA_SPIRE_EDGE_DAMAGE) * ratio
    );
    const nx = dist > 0.1 ? dx / dist : 1;
    const ny = dist > 0.1 ? dy / dist : 0;
    if (owner) {
      applyLimitlessDamageToPlayer({
        ctx, actor: owner, target: victim, damage: dmg,
        kbVx: nx * 920, kbVy: ny * 920,
        weaponId: MAGMA_SPIRE_ITEM_ID, weaponLabel: 'Obsidian Crucible Spire', now, ignoreIframes: true
      });
    } else {
      ctx.combatService.applyEnvironmentalDamage(victim, dmg, 'Obliterated by Obsidian Crucible Spire', combatCb);
    }
  }

  // 2. Hostile Predator Animals ONLY (Passive wildlife 100% immune!)
  for (const animal of ctx.animalService.queryNearby(bx, by, splashR + 50)) {
    if (animal.isDead || animal.isHiddenByCycle || !HOSTILE_PREDATOR_ANIMAL_KINDS.has(animal.kind)) continue;
    const dx = animal.x - bx;
    const dy = animal.y - by;
    const dist = Math.hypot(dx, dy);
    if (dist > splashR + animal.radius) continue;
    const nx = dist > 0.1 ? dx / dist : 1;
    const ny = dist > 0.1 ? dy / dist : 0;
    if (owner) {
      applyLimitlessDamageToAnimal({
        ctx, actor: owner, animal, damage: 999,
        kbVx: nx * 720, kbVy: ny * 720, weaponId: MAGMA_SPIRE_ITEM_ID, now, oneHitKill: true
      });
    } else {
      animal.hp = 0;
      animal.isDead = true;
    }
  }

  // 3. Hostile NPC Raiders
  for (const npc of ctx.npcTribeService.queryNearbyNpcs(bx, by, splashR + 50)) {
    if (npc.isDead) continue;
    const dx = npc.x - bx;
    const dy = npc.y - by;
    const dist = Math.hypot(dx, dy);
    if (dist > splashR + npc.radius) continue;
    const nx = dist > 0.1 ? dx / dist : 1;
    const ny = dist > 0.1 ? dy / dist : 0;
    ctx.npcTribeService.damageNpcWarrior(ctx, npc.id, 999, nx, ny, 720, owner || null, now);
  }

  // 4. Surface trees, rocks & ENEMY structures/walls (Caves, Mineshafts, & Friendly Tribe Builds are UNTOUCHED!)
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
  let dirty = false;
  for (const w of Array.from(ctx.placedWalls.values())) {
    if (isFriendlyBuild(spire, w.ownerId, w.tribeId)) continue;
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
    if (isFriendlyBuild(spire, s.ownerId, s.tribeId)) continue;
    const eff = getEffectiveStructureTiles(s.tilesW, s.tilesH, s.rotationQuarter);
    const halfSpan = (Math.max(eff.tilesW, eff.tilesH) * CONFIG.BUILD_GRID_SIZE) * 0.5;
    if (Math.hypot(s.x - bx, s.y - by) <= splashR + halfSpan) {
      ctx.removeStructureEntity(s);
      ctx.emitRosterEvent({ type: 'STRUCTURE_HIT', id: s.id, hp: 0, maxHp: s.maxHp, destroyed: true });
      dirty = true;
    }
  }
  if (dirty) ctx.markWorldStateDirty();
}

export function strikeElectricBoltCore(
  ctx: WorldRoomContext,
  spire: WorldPlacedObsidianSpire,
  tx: number,
  ty: number,
  patternIndex: number,
  now: number
): void {
  const strikeR = ELECTRIC_SPIRE_STRIKE_RADIUS;
  const owner = ctx.playersById.get(spire.ownerId) || null;
  const activeTribeId = owner ? owner.tribeId : spire.tribeId;
  const combatCb = buildLimitlessCombatCallbacks(ctx);

  emitSpireProximityEvent(ctx, tx, ty, 2800, {
    type: 'SPIRE_LIGHTNING_STRIKE',
    spireId: spire.id,
    x: Math.round(tx),
    y: Math.round(ty),
    patternIndex
  });

  // 1. Hostile Players inside 160px massive strike hitbox -> instant shock + silent 2-minute persistent Electrified!
  for (const victim of ctx.playersById.values()) {
    if (victim.isDead || victim.id === spire.ownerId || victim.isAirborneInViper) continue;
    if (victim.worldLayer && victim.worldLayer !== 'surface') continue;
    if (activeTribeId && victim.tribeId === activeTribeId) continue;
    if (now < victim.spawnProtectedUntil) continue;
    const dist = Math.hypot(victim.x - tx, victim.y - ty);
    if (dist > strikeR + CONFIG.PLAYER_RADIUS) continue;
    if (isPlayerProtectedByInfinity(victim)) {
      emitInfinityDeflectFx(ctx, victim, tx, ty);
      continue;
    }

    // Apply persistent 2-minute Electrified timer (never cleared on death or respawn; silent!)
    const wasElectrified = typeof victim.electrifiedUntil === 'number' && victim.electrifiedUntil > now;
    victim.electrifiedUntil = now + ELECTRIFIED_DURATION_MS;
    victim.electrifiedNextTickAt = now + ELECTRIFIED_TICK_MS;
    if (!wasElectrified) {
      ctx.emitRosterEvent({ type: 'PLAYER_ELECTRIFIED_SYNC', shortId: victim.shortId, active: true });
    }

    if (owner) {
      applyLimitlessDamageToPlayer({
        ctx, actor: owner, target: victim, damage: ELECTRIC_SPIRE_STRIKE_DAMAGE,
        kbVx: 0, kbVy: 0,
        weaponId: ELECTRIC_SPIRE_ITEM_ID, weaponLabel: 'Obsidian Electric Spire', now, ignoreIframes: true
      });
    } else {
      ctx.combatService.applyEnvironmentalDamage(victim, ELECTRIC_SPIRE_STRIKE_DAMAGE, 'Struck by Obsidian Electric Spire', combatCb);
    }
  }

  // 2. Hostile Predator Animals ONLY (Passive wildlife 100% immune!)
  for (const animal of ctx.animalService.queryNearby(tx, ty, strikeR + 40)) {
    if (animal.isDead || animal.isHiddenByCycle || !HOSTILE_PREDATOR_ANIMAL_KINDS.has(animal.kind)) continue;
    if (Math.hypot(animal.x - tx, animal.y - ty) > strikeR + animal.radius) continue;
    if (owner) {
      applyLimitlessDamageToAnimal({
        ctx, actor: owner, animal, damage: 180,
        kbVx: 0, kbVy: 0, weaponId: ELECTRIC_SPIRE_ITEM_ID, now
      });
    } else {
      animal.hp = Math.max(0, animal.hp - 180);
      if (animal.hp <= 0) animal.isDead = true;
    }
  }

  // 3. Hostile NPC Raiders
  for (const npc of ctx.npcTribeService.queryNearbyNpcs(tx, ty, strikeR + 40)) {
    if (npc.isDead) continue;
    if (Math.hypot(npc.x - tx, npc.y - ty) > strikeR + npc.radius) continue;
    ctx.npcTribeService.damageNpcWarrior(ctx, npc.id, 180, 0, 0, 120, owner || null, now);
  }
}

/**
 * Silent server-authoritative tick for Electrified players (-10 HP every 1.0s for 2 minutes).
 * Persists silently through death and respawn until `electrifiedUntil` naturally expires!
 */
export function stepElectrifiedPlayersCore(ctx: WorldRoomContext, now: number): void {
  const combatCb = buildLimitlessCombatCallbacks(ctx);
  for (const p of ctx.playersById.values()) {
    if (!p.electrifiedUntil) continue;
    if (now >= p.electrifiedUntil) {
      p.electrifiedUntil = 0;
      p.electrifiedNextTickAt = 0;
      ctx.emitRosterEvent({ type: 'PLAYER_ELECTRIFIED_SYNC', shortId: p.shortId, active: false });
      continue;
    }
    if (p.isDead) continue;
    if (!p.electrifiedNextTickAt) p.electrifiedNextTickAt = now + ELECTRIFIED_TICK_MS;
    if (now >= p.electrifiedNextTickAt) {
      p.electrifiedNextTickAt = now + ELECTRIFIED_TICK_MS;
      ctx.combatService.applyEnvironmentalDamage(
        p,
        ELECTRIFIED_TICK_DAMAGE,
        'Electrified by Obsidian Crucible Spire',
        combatCb
      );
    }
  }
}

export interface PersistedObsidianSpireRecord {
  id: number;
  variant: ObsidianSpireVariant;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  ownerId: string;
  ownerUsername: string;
  tribeId: string | null;
  tribeTag: string | null;
  createdAt: number;
}

export function serializeObsidianSpiresForPersistence(room: WorldRoom): PersistedObsidianSpireRecord[] {
  const out: PersistedObsidianSpireRecord[] = [];
  for (const sp of room.placedObsidianSpires.values()) {
    out.push({
      id: sp.id, variant: sp.variant, x: sp.x, y: sp.y, hp: sp.hp, maxHp: sp.maxHp,
      ownerId: sp.ownerId, ownerUsername: sp.ownerUsername,
      tribeId: sp.tribeId, tribeTag: sp.tribeTag, createdAt: sp.createdAt
    });
  }
  return out;
}

export function hydrateObsidianSpiresFromPersistence(
  room: WorldRoom,
  rawList: PersistedObsidianSpireRecord[] | undefined,
  shiftPt: (px: number, py: number) => { x: number; y: number },
  bootNow: number
): void {
  if (!Array.isArray(rawList)) return;
  let maxId = 0;
  const ctx = room.getRoomContext();
  for (const raw of rawList) {
    if (!raw || typeof raw.id !== 'number') continue;
    const pos = shiftPt(Number(raw.x) || 0, Number(raw.y) || 0);
    const variant: ObsidianSpireVariant = raw.variant === 'electric' ? 'electric' : 'magma';
    const spire: WorldPlacedObsidianSpire = {
      id: Math.floor(raw.id),
      variant,
      x: pos.x,
      y: pos.y,
      hp: Math.max(1, Math.min(OBSIDIAN_SPIRE_MAX_HP, Number(raw.hp) || OBSIDIAN_SPIRE_MAX_HP)),
      maxHp: Number(raw.maxHp) || OBSIDIAN_SPIRE_MAX_HP,
      ownerId: String(raw.ownerId || ''),
      ownerUsername: String(raw.ownerUsername || 'Admin'),
      tribeId: raw.tribeId && room.tribeManager.hasTribe(raw.tribeId) ? raw.tribeId : null,
      tribeTag: raw.tribeTag ? String(raw.tribeTag) : null,
      stage: 'standby',
      stageStartedAt: bootNow,
      stageEndsAt: bootNow,
      targets: [],
      salvoFired: 0,
      nextShotAt: 0,
      lastPatternIdx: -1,
      lastSyncAt: bootNow,
      lastDamagedAt: 0,
      createdAt: Number(raw.createdAt) || bootNow
    };
    room.placedObsidianSpires.set(spire.id, spire);
    room.adminObsidianSpireService.registerSpireCollider(ctx, spire);
    if (spire.id > maxId) maxId = spire.id;
  }
  room.adminObsidianSpireService.syncNextSpireId(maxId);
}
