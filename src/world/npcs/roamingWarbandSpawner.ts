import { CONFIG } from '../../config/index.js';
import { isPointInsideEnclosedStructure } from '../handlers/building/BoxHutInteriorHelper.js';
import type { WorldRoomContext } from '../handlers/roomContext.js';
import {
  ARCHIPELAGO_ISLANDS,
  classifyArchipelagoPoint,
  isStrictLandGrassPoint
} from '../terrain/islandArchipelago.js';
import { isInsidePlayerSafeSpawn } from './npcCombatAi.js';
import {
  NPC_CLAN_ORDER,
  NPC_CLAN_SPECS,
  NPC_WEAPON_CODE,
  ROAMING_WARBAND_STATE_CODE,
  type NpcClanId,
  type NpcWeaponRole,
  type RoamingNpcWarband,
  type WorldNpcEntity
} from './npcTribeTypes.js';

export const ROAMING_WARBAND_CONTINENT_SPAWN_CHANCE = CONFIG.NPC_ROAMING_WARBAND_SPAWN_CHANCE;

export function isValidWarbandLandPoint(
  ctx: WorldRoomContext,
  islandId: number,
  x: number,
  y: number,
  totemPad = 240
): boolean {
  const arch = classifyArchipelagoPoint(x, y, ctx.world.size);
  if (arch.island?.id !== islandId) return false;
  if (!isStrictLandGrassPoint(x, y, ctx.world.size, 0.03)) return false;
  if (isInsidePlayerSafeSpawn(x, y, 240)) return false;
  if (ctx.world.overlapsWaterOrMud(x, y, 64)) return false;
  if (ctx.world.overlapsAnySolid(x, y, 36)) return false;
  if (isPointInsideEnclosedStructure(ctx.placedStructures, x, y, 36)) return false;
  for (const t of ctx.placedTotems.values()) {
    const half = (t.sizeTiles * CONFIG.BUILD_GRID_SIZE) / 2 + totemPad;
    const cx = t.claimX ?? t.x;
    const cy = t.claimY ?? t.y;
    if (Math.abs(x - cx) <= half && Math.abs(y - cy) <= half) return false;
  }
  return true;
}

/**
 * Picks a distant continent-wide expedition destination (2,200 - 5,600 px away across the continent)
 * so roaming warbands genuinely traverse their whole continent and never stay trapped in one spot.
 */
export function pickContinentExpeditionDest(
  ctx: WorldRoomContext,
  islandIndex: number,
  fromX: number,
  fromY: number
): { x: number; y: number } {
  const isl = ARCHIPELAGO_ISLANDS[islandIndex];
  if (!isl) return { x: fromX, y: fromY };
  const bb = isl.bbox;
  const bbW = bb.maxX - bb.minX;
  const bbH = bb.maxY - bb.minY;

  for (let tries = 0; tries < 48; tries++) {
    const x = Math.round(bb.minX + Math.random() * bbW);
    const y = Math.round(bb.minY + Math.random() * bbH);
    const dist = Math.hypot(x - fromX, y - fromY);
    if (tries < 28 && (dist < 2200 || dist > 5600)) continue;
    if (tries >= 28 && dist < 950) continue;
    if (!isValidWarbandLandPoint(ctx, isl.id, x, y, 220)) continue;
    return { x, y };
  }
  for (let tries = 0; tries < 18; tries++) {
    const ang = Math.random() * Math.PI * 2;
    const dist = 650 + Math.random() * 1400;
    const x = Math.round(fromX + Math.cos(ang) * dist);
    const y = Math.round(fromY + Math.sin(ang) * dist);
    if (isValidWarbandLandPoint(ctx, isl.id, x, y, 160)) return { x, y };
  }
  return { x: fromX, y: fromY };
}

export function spawnRoamingWarbandAt(
  ctx: WorldRoomContext,
  warbandsById: Map<number, RoamingNpcWarband>,
  npcsById: Map<number, WorldNpcEntity>,
  allocWarbandId: () => number,
  allocNpcId: () => number,
  clanId: NpcClanId,
  x: number,
  y: number,
  islandIndex: number,
  dayNumber: number,
  now: number
): RoamingNpcWarband {
  const wbId = allocWarbandId();
  const spec = NPC_CLAN_SPECS[clanId];
  const dest = pickContinentExpeditionDest(ctx, islandIndex, x, y);
  const heading = Math.atan2(dest.y - y, dest.x - x);

  // Squad roster: 1 Chief (stone_sword) + 2-3 Spearmen (stone_spear) + 1-2 Archers (wooden_bow)
  const roles: NpcWeaponRole[] = Math.random() < 0.5
    ? ['sword', 'spear', 'spear', 'bow', 'bow']
    : ['sword', 'spear', 'spear', 'spear', 'bow'];
  const memberIds: number[] = [];
  let leaderNpcId = 0;

  const cosH = Math.cos(heading);
  const sinH = Math.sin(heading);
  for (let i = 0; i < roles.length; i++) {
    const role = roles[i];
    const isLeader = i === 0;
    const forwardOff = isLeader ? 0 : role === 'spear' ? 54 : -52;
    const sideOff = isLeader ? 0 : ((i % 2 === 0 ? 1 : -1) * (34 + Math.floor(i / 2) * 14));
    const sx = x + cosH * forwardOff - sinH * sideOff;
    const sy = y + sinH * forwardOff + cosH * sideOff;
    const res = ctx.world.resolvePlayerPosition(sx, sy, isLeader ? 24 : 22);
    const npcId = allocNpcId();
    if (isLeader) leaderNpcId = npcId;
    const maxHp = isLeader ? 165 : role === 'bow' ? 90 : 115;

    const npc: WorldNpcEntity = {
      id: npcId,
      campId: null,
      raidId: null,
      warbandId: wbId,
      islandIndex,
      clanId,
      clanCode: spec.code,
      clanTag: spec.tag,
      role,
      roleCode: NPC_WEAPON_CODE[role],
      isLeader,
      isRoamingWarband: true,
      aiActivityCode: ROAMING_WARBAND_STATE_CODE.march,
      flankSlotIndex: i,
      flankSlotCount: roles.length,
      x: res.x,
      y: res.y,
      vx: 0,
      vy: 0,
      kbVx: 0,
      kbVy: 0,
      angle: heading,
      radius: isLeader ? 24 : 22,
      homeX: x,
      homeY: y,
      patrolAngle: heading,
      patrolRadius: 900,
      patrolSpeed: 0.35,
      hp: maxHp,
      maxHp,
      isDead: false,
      isMoving: false,
      isRaider: false,
      wearsTribalMask: false,
      spawnProtectedUntil: 0,
      aggroPlayerId: null,
      aggroAnimalId: null,
      targetTotemId: null,
      bowChargeStartedAt: 0,
      bowReloadUntil: 0,
      swingUntil: 0,
      lastAttackAt: 0,
      lastDamagedAt: 0
    };
    npcsById.set(npcId, npc);
    memberIds.push(npcId);
  }

  let centroidX = 0;
  let centroidY = 0;
  for (let i = 0; i < memberIds.length; i++) {
    const m = npcsById.get(memberIds[i])!;
    centroidX += m.x;
    centroidY += m.y;
  }
  const anchorX = memberIds.length > 0 ? centroidX / memberIds.length : x;
  const anchorY = memberIds.length > 0 ? centroidY / memberIds.length : y;

  const wb: RoamingNpcWarband = {
    id: wbId,
    clanId,
    clanCode: spec.code,
    clanTag: spec.tag,
    islandIndex,
    leaderNpcId,
    memberIds,
    anchorX,
    anchorY,
    destX: dest.x,
    destY: dest.y,
    heading,
    state: 'march',
    stateUntil: 0,
    targetPlayerId: null,
    targetAnimalId: null,
    probeBushId: null,
    probeBushX: 0,
    probeBushY: 0,
    nextProbeAt: now + 9000 + Math.floor(Math.random() * 8000),
    lastScanAt: 0,
    lastOffscreenStepAt: now,
    spawnedAt: now,
    spawnedDay: dayNumber,
    moraleBrokenUntil: 0,
    isAwake: false
  };
  warbandsById.set(wbId, wb);
  return wb;
}

/**
 * 70% Continent Spawn Roll for Roaming NPC Tribe Warbands across all 9 Continents (5 Oak + 4 Snow).
 */
export function rollRoamingWarbandsForContinents(
  ctx: WorldRoomContext,
  warbandsById: Map<number, RoamingNpcWarband>,
  npcsById: Map<number, WorldNpcEntity>,
  allocWarbandId: () => number,
  allocNpcId: () => number,
  dayNumber: number,
  now: number,
  chanceOverride?: number
): RoamingNpcWarband[] {
  const chance = typeof chanceOverride === 'number' ? chanceOverride : CONFIG.NPC_ROAMING_WARBAND_SPAWN_CHANCE;
  const spawned: RoamingNpcWarband[] = [];
  if (chance <= 0) return spawned;

  for (const [wbId, wb] of Array.from(warbandsById.entries())) {
    const alive = wb.memberIds.some((id) => {
      const m = npcsById.get(id);
      return Boolean(m && !m.isDead);
    });
    if (!alive) warbandsById.delete(wbId);
  }

  for (let i = 0; i < ARCHIPELAGO_ISLANDS.length; i++) {
    const isl = ARCHIPELAGO_ISLANDS[i];
    if (!isl.isContinent) continue;

    let alreadyHas = false;
    for (const wb of warbandsById.values()) {
      if (wb.islandIndex === i) { alreadyHas = true; break; }
    }
    if (alreadyHas) continue;
    if (Math.random() >= chance) continue;

    const bb = isl.bbox;
    const bbW = bb.maxX - bb.minX;
    const bbH = bb.maxY - bb.minY;
    let spot: { x: number; y: number } | null = null;
    for (let tries = 0; tries < 60; tries++) {
      const x = Math.round(bb.minX + Math.random() * bbW);
      const y = Math.round(bb.minY + Math.random() * bbH);
      if (isValidWarbandLandPoint(ctx, isl.id, x, y, 280)) {
        spot = { x, y };
        break;
      }
    }
    if (!spot) continue;
    const clanId = NPC_CLAN_ORDER[(i + dayNumber + Math.floor(Math.random() * 4)) % NPC_CLAN_ORDER.length];
    spawned.push(
      spawnRoamingWarbandAt(
        ctx, warbandsById, npcsById, allocWarbandId, allocNpcId,
        clanId, spot.x, spot.y, i, dayNumber, now
      )
    );
  }
  return spawned;
}
