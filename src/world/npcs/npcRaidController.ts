import { CONFIG } from '../../config/index.js';
import type { WorldPlacedTotem } from '../../models/types.js';
import type { WorldRoomContext } from '../handlers/roomContext.js';
import {
  NPC_CLAN_ORDER,
  NPC_CLAN_SPECS,
  NPC_WEAPON_CODE,
  type ActivePlayerBaseRaid,
  type NpcClanId,
  type NpcWeaponRole,
  type WorldNpcEntity
} from './npcTribeTypes.js';

export class NpcRaidController {
  public readonly activeRaids = new Map<number, ActivePlayerBaseRaid>();
  private readonly tribeLastRaidedAt = new Map<string, number>();
  private nextRaidId = 1;
  private lastEvaluatedDay = 0;

  public clear(): void {
    this.activeRaids.clear();
    this.tribeLastRaidedAt.clear();
    this.lastEvaluatedDay = 0;
  }

  public evaluateDailyRaidRolls(
    ctx: WorldRoomContext,
    npcsById: Map<number, WorldNpcEntity>,
    allocNpcId: () => number,
    dayNumber: number,
    now: number,
    chanceOverride?: number
  ): ActivePlayerBaseRaid[] {
    if (chanceOverride === undefined && dayNumber <= this.lastEvaluatedDay) {
      return [];
    }
    this.lastEvaluatedDay = Math.max(this.lastEvaluatedDay, dayNumber);

    const rollChance = typeof chanceOverride === 'number' ? chanceOverride : CONFIG.NPC_RAID_CHANCE;
    const spawned: ActivePlayerBaseRaid[] = [];

    for (const totem of ctx.placedTotems.values()) {
      if (this.activeRaids.size >= CONFIG.NPC_RAID_MAX_CONCURRENT) break;
      if (totem.isNpcTribe || totem.kind === 'banner' || !totem.tribeId) continue;
      if (totem.dormantExpiresAt && now < totem.dormantExpiresAt) continue;

      // Require at least 1 online tribe member for fairness
      const onlineMembers: string[] = [];
      for (const p of ctx.playersById.values()) {
        if (!p.isDead && p.tribeId === totem.tribeId) onlineMembers.push(p.id);
      }
      if (onlineMembers.length === 0) continue;

      // Already under active raid?
      let alreadyRaided = false;
      for (const r of this.activeRaids.values()) {
        if (r.targetTribeId === totem.tribeId) {
          alreadyRaided = true;
          break;
        }
      }
      if (alreadyRaided) continue;

      const lastAt = this.tribeLastRaidedAt.get(totem.tribeId!) || 0;
      if (chanceOverride === undefined && now - lastAt < CONFIG.NPC_RAID_TRIBE_COOLDOWN_MS) {
        continue;
      }

      // Independent randomized 10% chance per eligible player base!
      if (Math.random() >= rollChance) continue;

      const raid = this.triggerRaidOnTotem(ctx, totem, onlineMembers, npcsById, allocNpcId, now);
      if (raid) spawned.push(raid);
    }

    return spawned;
  }

  public triggerRaidOnTotem(
    ctx: WorldRoomContext,
    totem: WorldPlacedTotem,
    onlineMemberIds: string[],
    npcsById: Map<number, WorldNpcEntity>,
    allocNpcId: () => number,
    now: number
  ): ActivePlayerBaseRaid | null {
    const clanId: NpcClanId = NPC_CLAN_ORDER[Math.floor(Math.random() * NPC_CLAN_ORDER.length)];
    const spec = NPC_CLAN_SPECS[clanId];
    const raiderCount =
      CONFIG.NPC_RAID_MIN_RAIDERS +
      Math.floor(Math.random() * (CONFIG.NPC_RAID_MAX_RAIDERS - CONFIG.NPC_RAID_MIN_RAIDERS + 1));

    const raidId = this.nextRaidId++;
    const totemHalf = (totem.sizeTiles * CONFIG.BUILD_GRID_SIZE) / 2;
    const baseRingR = Math.min(980, Math.max(360, totemHalf + 180));
    const raiderIds: number[] = [];

    for (let i = 0; i < raiderCount; i++) {
      const ang = (i / raiderCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.14;
      const dist = baseRingR + (i % 3) * 32;
      const rawX = Math.max(80, Math.min(ctx.world.size - 80, totem.x + Math.cos(ang) * dist));
      const rawY = Math.max(80, Math.min(ctx.world.size - 80, totem.y + Math.sin(ang) * dist));
      const resolved = ctx.world.resolvePlayerPosition(rawX, rawY, 22);
      const role: NpcWeaponRole = i % 3 === 0 ? 'bow' : i % 3 === 1 ? 'spear' : 'sword';
      const npcId = allocNpcId();
      const npc: WorldNpcEntity = {
        id: npcId,
        campId: null,
        raidId,
        clanId,
        clanCode: spec.code,
        clanTag: spec.tag,
        role,
        roleCode: NPC_WEAPON_CODE[role],
        x: resolved.x,
        y: resolved.y,
        vx: 0,
        vy: 0,
        kbVx: 0,
        kbVy: 0,
        angle: Math.atan2(totem.y - resolved.y, totem.x - resolved.x),
        radius: 22,
        homeX: totem.x,
        homeY: totem.y,
        patrolAngle: ang,
        patrolRadius: role === 'bow' ? 290 : 120,
        patrolSpeed: 0.4,
        hp: role === 'bow' ? 80 : 105,
        maxHp: role === 'bow' ? 80 : 105,
        isDead: false,
        isMoving: true,
        isRaider: true,
        wearsTribalMask: Math.random() < 0.25,
        spawnProtectedUntil: now + 3500,
        aggroPlayerId: null,
        targetTotemId: totem.id,
        bowChargeStartedAt: 0,
        bowReloadUntil: 0,
        swingUntil: 0,
        lastAttackAt: 0,
        lastDamagedAt: 0
      };
      npcsById.set(npcId, npc);
      raiderIds.push(npcId);
    }

    const tribeKey = totem.tribeId || totem.ownerId;
    const raid: ActivePlayerBaseRaid = {
      id: raidId,
      clanId,
      clanTag: spec.tag,
      clanName: spec.name,
      targetTribeId: tribeKey,
      targetTotemId: totem.id,
      targetX: totem.x,
      targetY: totem.y,
      raiderIds,
      totalRaiders: raiderIds.length,
      startedAt: now,
      expiresAt: now + CONFIG.NPC_RAID_DURATION_MS
    };
    this.activeRaids.set(raidId, raid);
    this.tribeLastRaidedAt.set(tribeKey, now);

    ctx.emitPlayersEvent(onlineMemberIds, {
      type: 'RAID_ALERT',
      active: true,
      raidId,
      clanTag: spec.tag,
      clanName: spec.name,
      remaining: raiderIds.length,
      total: raiderIds.length,
      x: Math.round(totem.x),
      y: Math.round(totem.y)
    });
    ctx.emitPlayersEvent(onlineMemberIds, {
      type: 'ACTION_NOTICE',
      message: `RAID ALERT: [${spec.tag}] ${spec.name} (${raiderIds.length} Raiders) encircling your Totem!`,
      x: Math.round(totem.x),
      y: Math.round(totem.y)
    });
    return raid;
  }

  public stepRaids(
    ctx: WorldRoomContext,
    npcsById: Map<number, WorldNpcEntity>,
    now: number
  ): void {
    for (const [raidId, raid] of this.activeRaids.entries()) {
      const aliveIds: number[] = [];
      for (let i = 0; i < raid.raiderIds.length; i++) {
        const n = npcsById.get(raid.raiderIds[i]);
        if (n && !n.isDead) aliveIds.push(n.id);
      }
      raid.raiderIds = aliveIds;

      const totemStillAlive = ctx.placedTotems.has(raid.targetTotemId);
      const onlineMembers: string[] = [];
      for (const p of ctx.playersById.values()) {
        if (p.tribeId === raid.targetTribeId) onlineMembers.push(p.id);
      }

      const defeated = aliveIds.length === 0;
      const expired = now >= raid.expiresAt || !totemStillAlive || onlineMembers.length === 0;
      if (defeated || expired) {
        for (let i = 0; i < aliveIds.length; i++) {
          npcsById.delete(aliveIds[i]);
        }
        this.activeRaids.delete(raidId);
        if (onlineMembers.length > 0) {
          ctx.emitPlayersEvent(onlineMembers, {
            type: 'RAID_ALERT',
            active: false,
            raidId,
            clanTag: raid.clanTag,
            clanName: raid.clanName,
            remaining: 0,
            total: raid.totalRaiders,
            victory: defeated
          });
          ctx.emitPlayersEvent(onlineMembers, {
            type: 'ACTION_NOTICE',
            message: defeated
              ? `Raid Defended! [${raid.clanTag}] Warband defeated!`
              : !totemStillAlive
                ? `[${raid.clanTag}] Raiders destroyed your Totem and retreated.`
                : `[${raid.clanTag}] Raiders withdrew from your territory.`
          });
        }
      }
    }
  }
}
