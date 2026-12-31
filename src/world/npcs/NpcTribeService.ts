import { CONFIG } from '../../config/index.js';
import type { ActiveWorldPlayer, DayPhaseName } from '../../models/types.js';
import { isPointInsideEnclosedStructure } from '../handlers/building/BoxHutInteriorHelper.js';
import type { WorldRoomContext } from '../handlers/roomContext.js';
import {
  ARCHIPELAGO_ISLANDS,
  classifyArchipelagoPoint,
  isStrictLandGrassPoint
} from '../terrain/islandArchipelago.js';
import { dematerializeNpcBase, materializeNpcBase } from './npcBaseTemplates.js';
import { rollRoamingBlowgunScoutsForContinents, stepBlowgunScoutAi } from './blowgunScoutAi.js';
import { encodeNpcBinaryFrame, isInsidePlayerSafeSpawn, stepSingleNpcAi } from './npcCombatAi.js';
import { NpcRaidController } from './npcRaidController.js';
import {
  alertWarbandOnDamage,
  onWarbandLeaderKilled,
  rollRoamingWarbandsForContinents,
  spawnRoamingWarbandAt,
  stepAllRoamingWarbands
} from './roamingWarbandAi.js';
import {
  NPC_CLAN_ORDER,
  NPC_CLAN_SPECS,
  NPC_WEAPON_CODE,
  type ActivePlayerBaseRaid,
  type NpcClanId,
  type NpcTribeCamp,
  type RoamingNpcWarband,
  type WorldNpcEntity
} from './npcTribeTypes.js';

export class NpcTribeService {
  public readonly campsById = new Map<number, NpcTribeCamp>();
  public readonly warbandsById = new Map<number, RoamingNpcWarband>();
  public readonly npcsById = new Map<number, WorldNpcEntity>();
  public readonly raidController = new NpcRaidController();
  public hasRolledInitialSpawns = false;
  private nextCampId = 1;
  private nextWarbandId = 1;
  private nextNpcId = 1;
  private lastRotationCheckAt = 0;
  private readonly snapshotNpcsScratch: WorldNpcEntity[] = [];

  public clear(ctx?: WorldRoomContext): void {
    if (ctx) {
      for (const camp of this.campsById.values()) dematerializeNpcBase(ctx, camp, false);
    }
    this.campsById.clear();
    this.warbandsById.clear();
    this.npcsById.clear();
    this.raidController.clear();
    this.hasRolledInitialSpawns = false;
    this.nextCampId = 1;
    this.nextWarbandId = 1;
    this.nextNpcId = 1;
  }

  private allocNpcId(): number {
    for (let tries = 0; tries < 60000; tries++) {
      const id = this.nextNpcId;
      this.nextNpcId = this.nextNpcId >= 60000 ? 1 : this.nextNpcId + 1;
      if (!this.npcsById.has(id)) return id;
    }
    return 1;
  }

  public isInsidePlayerSafeSpawnZone(x: number, y: number, extraBuffer = 180): boolean {
    return isInsidePlayerSafeSpawn(x, y, extraBuffer);
  }

  public findNpcCampCoveringPoint(x: number, y: number, pad = 260): NpcTribeCamp | null {
    const baseHalf = (CONFIG.NPC_TRIBE_CLAIM_TILES * CONFIG.BUILD_GRID_SIZE) / 2 + pad;
    for (const camp of this.campsById.values()) {
      if (Math.abs(x - camp.centerX) <= baseHalf && Math.abs(y - camp.centerY) <= baseHalf) {
        return camp;
      }
    }
    return null;
  }

  public queryNearbyNpcs(x: number, y: number, radius: number): WorldNpcEntity[] {
    const out: WorldNpcEntity[] = [];
    const rSq = radius * radius;
    for (const n of this.npcsById.values()) {
      if (n.isDead) continue;
      const dx = n.x - x;
      const dy = n.y - y;
      if (dx * dx + dy * dy <= rSq) out.push(n);
    }
    return out;
  }

  public rollDailyNpcTribeSpawns(
    ctx: WorldRoomContext,
    dayNumber: number,
    now: number = Date.now(),
    chanceOverride?: number
  ): NpcTribeCamp[] {
    this.hasRolledInitialSpawns = true;
    const spawned: NpcTribeCamp[] = [];
    const chance = typeof chanceOverride === 'number' ? chanceOverride : CONFIG.NPC_TRIBE_SPAWN_CHANCE;

    for (const [campId, camp] of Array.from(this.campsById.entries())) {
      if (now >= camp.expiresAt && now - camp.lastCombatAt >= 30_000) {
        this.despawnCamp(ctx, campId, false);
      }
    }

    if (this.campsById.size >= CONFIG.NPC_TRIBE_MAX_WORLD_BASES) return spawned;

    const countOnIsland = (islIdx: number): number => {
      let c = 0;
      for (const camp of this.campsById.values()) if (camp.islandIndex === islIdx) c++;
      return c;
    };

    const usedClans = new Set<NpcClanId>();
    for (const camp of this.campsById.values()) usedClans.add(camp.clanId);
    const pickClan = (): NpcClanId => {
      const unused = NPC_CLAN_ORDER.filter((c) => !usedClans.has(c));
      const pool = unused.length > 0 ? unused : NPC_CLAN_ORDER;
      const chosen = pool[Math.floor(Math.random() * pool.length)];
      usedClans.add(chosen);
      return chosen;
    };

    // 1. Mainland (Colossal Hearthland) — 75%/day rolls up to 5 NPC Tribes per continent
    const maxMainland = CONFIG.NPC_TRIBE_MAX_MAINLAND_BASES;
    for (let slot = 0; slot < maxMainland + 3; slot++) {
      if (this.campsById.size >= CONFIG.NPC_TRIBE_MAX_WORLD_BASES) break;
      if (countOnIsland(0) >= maxMainland) break;
      if (Math.random() >= chance) continue;
      const pt = this.findRandomValidCampSpot(ctx, 0);
      if (pt) spawned.push(this.spawnCampAt(ctx, pickClan(), pt.x, pt.y, 0, dayNumber, now));
    }
    if (chance > 0 && countOnIsland(0) < 2 && this.campsById.size < CONFIG.NPC_TRIBE_MAX_WORLD_BASES) {
      const pt = this.findRandomValidCampSpot(ctx, 0);
      if (pt) spawned.push(this.spawnCampAt(ctx, pickClan(), pt.x, pt.y, 0, dayNumber, now));
    }

    // 2. Outer Oak Continents — 75%/day rolls up to 5 NPC Tribes per continent
    const maxPerContinent = CONFIG.NPC_TRIBE_MAX_CONTINENT_BASES;
    const oakContinentIndices: number[] = [];
    for (let i = 1; i < ARCHIPELAGO_ISLANDS.length; i++) {
      const isl = ARCHIPELAGO_ISLANDS[i];
      if (!isl.isContinent || isl.biome !== 'oak') continue;
      oakContinentIndices.push(i);
      for (let slot = 0; slot < maxPerContinent + 3; slot++) {
        if (this.campsById.size >= CONFIG.NPC_TRIBE_MAX_WORLD_BASES) break;
        if (countOnIsland(i) >= maxPerContinent) break;
        if (Math.random() >= chance) continue;
        const pt = this.findRandomValidCampSpot(ctx, i);
        if (pt) spawned.push(this.spawnCampAt(ctx, pickClan(), pt.x, pt.y, i, dayNumber, now));
      }
      if (chance > 0 && countOnIsland(i) === 0 && this.campsById.size < CONFIG.NPC_TRIBE_MAX_WORLD_BASES) {
        const pt = this.findRandomValidCampSpot(ctx, i);
        if (pt) spawned.push(this.spawnCampAt(ctx, pickClan(), pt.x, pt.y, i, dayNumber, now));
      }
    }

    // 2b. Snow Continents — 75%/day rolls up to 3 NPC Tribes per snow continent
    const maxPerSnowContinent = CONFIG.NPC_TRIBE_MAX_SNOW_CONTINENT_BASES;
    const snowContinentIndices: number[] = [];
    for (let i = 1; i < ARCHIPELAGO_ISLANDS.length; i++) {
      const isl = ARCHIPELAGO_ISLANDS[i];
      if (!isl.isContinent || isl.biome !== 'snow') continue;
      snowContinentIndices.push(i);
      for (let slot = 0; slot < maxPerSnowContinent + 2; slot++) {
        if (this.campsById.size >= CONFIG.NPC_TRIBE_MAX_WORLD_BASES) break;
        if (countOnIsland(i) >= maxPerSnowContinent) break;
        if (Math.random() >= chance) continue;
        const pt = this.findRandomValidCampSpot(ctx, i);
        if (pt) spawned.push(this.spawnCampAt(ctx, pickClan(), pt.x, pt.y, i, dayNumber, now));
      }
      if (chance >= 0.5 && countOnIsland(i) === 0 && this.campsById.size < CONFIG.NPC_TRIBE_MAX_WORLD_BASES) {
        const pt = this.findRandomValidCampSpot(ctx, i);
        if (pt) spawned.push(this.spawnCampAt(ctx, pickClan(), pt.x, pt.y, i, dayNumber, now));
      }
    }

    // 3. Smaller Outer Oak & Snow Islands (1 base cap each at 75%)
    const smallIslandIndices: number[] = [];
    for (let i = 1; i < ARCHIPELAGO_ISLANDS.length; i++) {
      if (!ARCHIPELAGO_ISLANDS[i].isContinent) smallIslandIndices.push(i);
    }
    for (let r = 0; r < smallIslandIndices.length; r++) {
      const i = smallIslandIndices[r];
      if (this.campsById.size >= CONFIG.NPC_TRIBE_MAX_WORLD_BASES) break;
      if (countOnIsland(i) >= 1) continue;
      if (Math.random() >= chance) continue;
      const pt = this.findRandomValidCampSpot(ctx, i);
      if (pt) spawned.push(this.spawnCampAt(ctx, pickClan(), pt.x, pt.y, i, dayNumber, now));
    }

    // 4. Guarantee healthy daily continent population (>= 15 tribes on 75% rolls, >= 7 on 35%+)
    const minPopulation = chance >= 0.65 ? 15 : chance >= 0.35 ? 7 : 0;
    if (minPopulation > 0 && this.campsById.size < minPopulation) {
      const continentPool = [0, ...oakContinentIndices, ...snowContinentIndices];
      for (let pass = 0; pass < 24 && this.campsById.size < minPopulation && this.campsById.size < CONFIG.NPC_TRIBE_MAX_WORLD_BASES; pass++) {
        const targetIsl = continentPool[pass % continentPool.length];
        const isl = ARCHIPELAGO_ISLANDS[targetIsl];
        const cap = targetIsl === 0 ? maxMainland : isl?.biome === 'snow' ? maxPerSnowContinent : maxPerContinent;
        if (countOnIsland(targetIsl) >= cap) continue;
        const pt = this.findRandomValidCampSpot(ctx, targetIsl);
        if (pt) spawned.push(this.spawnCampAt(ctx, pickClan(), pt.x, pt.y, targetIsl, dayNumber, now));
      }
    }

    if (this.campsById.size === 0 && chance > 0) {
      const pt = this.findRandomValidCampSpot(ctx, 0);
      if (pt) spawned.push(this.spawnCampAt(ctx, pickClan(), pt.x, pt.y, 0, dayNumber, now));
    }
    rollRoamingBlowgunScoutsForContinents(
      ctx,
      this.npcsById,
      () => this.allocNpcId(),
      now,
      typeof chanceOverride === 'number' ? chanceOverride : undefined
    );
    rollRoamingWarbandsForContinents(
      ctx,
      this.warbandsById,
      this.npcsById,
      () => this.nextWarbandId++,
      () => this.allocNpcId(),
      dayNumber,
      now,
      typeof chanceOverride === 'number' ? chanceOverride : undefined
    );
    return spawned;
  }

  public rollRoamingWarbands(
    ctx: WorldRoomContext,
    dayNumber = 1,
    now: number = Date.now(),
    chanceOverride?: number
  ): RoamingNpcWarband[] {
    return rollRoamingWarbandsForContinents(
      ctx, this.warbandsById, this.npcsById,
      () => this.nextWarbandId++, () => this.allocNpcId(),
      dayNumber, now, chanceOverride
    );
  }

  public spawnRoamingWarband(
    ctx: WorldRoomContext,
    clanId: NpcClanId,
    x: number,
    y: number,
    islandIndex = 0,
    dayNumber = 1,
    now: number = Date.now()
  ): RoamingNpcWarband {
    return spawnRoamingWarbandAt(
      ctx, this.warbandsById, this.npcsById,
      () => this.nextWarbandId++, () => this.allocNpcId(),
      clanId, x, y, islandIndex, dayNumber, now
    );
  }

  public rollRoamingBlowgunScouts(
    ctx: WorldRoomContext,
    now: number = Date.now(),
    chanceOverride?: number
  ): WorldNpcEntity[] {
    return rollRoamingBlowgunScoutsForContinents(ctx, this.npcsById, () => this.allocNpcId(), now, chanceOverride);
  }

  private findRandomValidCampSpot(ctx: WorldRoomContext, islandIdx: number): { x: number; y: number } | null {
    const isl = ARCHIPELAGO_ISLANDS[islandIdx];
    if (!isl) return null;
    const bb = isl.bbox;
    const bbW = bb.maxX - bb.minX;
    const bbH = bb.maxY - bb.minY;

    for (let attempt = 0; attempt < 72; attempt++) {
      const x = Math.round(bb.minX + Math.random() * bbW);
      const y = Math.round(bb.minY + Math.random() * bbH);

      const arch = classifyArchipelagoPoint(x, y, ctx.world.size);
      if (arch.island?.id !== isl.id) continue;
      if (!isStrictLandGrassPoint(x, y, ctx.world.size, 0.04)) continue;
      if (Math.hypot(x - CONFIG.SPAWN_CENTER, y - CONFIG.SPAWN_CENTER) < CONFIG.NPC_TRIBE_PLAYER_SPAWN_BUFFER) continue;
      if (ctx.world.overlapsWaterOrMud(x, y, 220)) continue;
      if (ctx.world.isPointInTallgrass(x, y, 220)) continue;
      if (ctx.world.overlapsAnySolid(x, y, 64)) continue;

      let blocked = false;
      for (const t of ctx.placedTotems.values()) {
        if (!t.isNpcTribe && Math.hypot(t.x - x, t.y - y) < CONFIG.NPC_TRIBE_PLAYER_TOTEM_BUFFER) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      for (const camp of this.campsById.values()) {
        if (Math.hypot(camp.centerX - x, camp.centerY - y) < CONFIG.NPC_TRIBE_MIN_CAMP_SPACING) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      return { x, y };
    }
    return null;
  }

  public spawnCampAt(
    ctx: WorldRoomContext,
    clanId: NpcClanId,
    x: number,
    y: number,
    islandIndex: number,
    dayNumber: number,
    now: number
  ): NpcTribeCamp {
    const campId = this.nextCampId++;
    const camp = materializeNpcBase(ctx, campId, clanId, x, y, islandIndex, dayNumber, now);
    const spec = NPC_CLAN_SPECS[clanId];

    const findSafeExteriorSpawn = (baseAng: number, baseR: number): { x: number; y: number } => {
      const radii = [baseR, baseR + 96, 375, 430, 140];
      const angOffsets = [0, 0.35, -0.35, 0.72, -0.72, 1.15, -1.15, 1.65];
      for (let ri = 0; ri < radii.length; ri++) {
        for (let ai = 0; ai < angOffsets.length; ai++) {
          const a = baseAng + angOffsets[ai];
          const cand = ctx.world.resolvePlayerPosition(
            camp.centerX + Math.cos(a) * radii[ri],
            camp.centerY + Math.sin(a) * radii[ri],
            22
          );
          if (isPointInsideEnclosedStructure(ctx.placedStructures, cand.x, cand.y, 26)) continue;
          if (ctx.world.overlapsWaterOrMud(cand.x, cand.y, 24)) continue;
          return cand;
        }
      }
      return ctx.world.resolvePlayerPosition(camp.centerX + 380, camp.centerY, 22);
    };

    for (let i = 0; i < spec.garrisonRoles.length; i++) {
      const role = spec.garrisonRoles[i];
      const ang = (i / spec.garrisonRoles.length) * Math.PI * 2;
      const orbitR = i % 2 === 0 ? 340 : 195;
      const resolved = findSafeExteriorSpawn(ang, orbitR);
      const npcId = this.allocNpcId();
      const npc: WorldNpcEntity = {
        id: npcId,
        campId,
        raidId: null,
        clanId,
        clanCode: spec.code,
        clanTag: spec.tag,
        role,
        roleCode: NPC_WEAPON_CODE[role],
        flankSlotIndex: i,
        flankSlotCount: spec.garrisonRoles.length,
        x: resolved.x,
        y: resolved.y,
        vx: 0,
        vy: 0,
        kbVx: 0,
        kbVy: 0,
        angle: ang + Math.PI / 2,
        radius: 22,
        homeX: camp.centerX,
        homeY: camp.centerY,
        patrolAngle: ang,
        patrolRadius: orbitR,
        patrolSpeed: (i % 2 === 0 ? 1 : -1) * (0.28 + (i % 3) * 0.06),
        roamWaitUntil: now + 900 + Math.floor(Math.random() * 2400),
        roamGlanceUntil: now + 600 + Math.floor(Math.random() * 1400),
        roamLookAngle: ang + Math.PI / 2,
        roamStuckSec: 0,
        hp: role === 'bow' ? 85 : 110,
        maxHp: role === 'bow' ? 85 : 110,
        isDead: false,
        isMoving: false,
        isRaider: false,
        wearsTribalMask: Math.random() < 0.25,
        spawnProtectedUntil: camp.spawnProtectedUntil,
        aggroPlayerId: null,
        targetTotemId: null,
        bowChargeStartedAt: 0,
        bowReloadUntil: 0,
        swingUntil: 0,
        lastAttackAt: 0,
        lastDamagedAt: 0
      };
      this.npcsById.set(npcId, npc);
      camp.npcIds.push(npcId);
    }

    this.campsById.set(campId, camp);
    return camp;
  }

  public despawnCamp(ctx: WorldRoomContext, campId: number, dropTreasuryLoot: boolean): void {
    const camp = this.campsById.get(campId);
    if (!camp) return;
    for (let i = 0; i < camp.npcIds.length; i++) this.npcsById.delete(camp.npcIds[i]);
    dematerializeNpcBase(ctx, camp, dropTreasuryLoot);
    this.campsById.delete(campId);
  }

  public onNpcTotemDestroyed(ctx: WorldRoomContext, totemId: number): boolean {
    for (const [campId, camp] of this.campsById.entries()) {
      if (camp.totemId === totemId) {
        this.despawnCamp(ctx, campId, true);
        return true;
      }
    }
    return false;
  }

  public onNewDayDawn(ctx: WorldRoomContext, dayNumber: number, now: number): {
    spawnedCamps: NpcTribeCamp[];
    spawnedRaids: ActivePlayerBaseRaid[];
  } {
    const spawnedCamps = this.rollDailyNpcTribeSpawns(ctx, dayNumber, now);
    const spawnedRaids = this.raidController.evaluateDailyRaidRolls(
      ctx,
      this.npcsById,
      () => this.allocNpcId(),
      dayNumber,
      now
    );
    return { spawnedCamps, spawnedRaids };
  }

  public damageNpcWarrior(
    ctx: WorldRoomContext,
    npcId: number,
    damage: number,
    dirX: number,
    dirY: number,
    knockback: number,
    attacker: ActiveWorldPlayer | null,
    now: number
  ): { hit: boolean; killed: boolean; blockedBySpawnShield?: boolean } {
    const npc = this.npcsById.get(npcId);
    if (!npc || npc.isDead) return { hit: false, killed: false };

    if (now < npc.spawnProtectedUntil) {
      if (attacker) {
        ctx.emitPlayerEvent(attacker.id, {
          type: 'ACTION_NOTICE',
          message: `[${npc.clanTag}] Warrior has Spawn Protection`,
          x: Math.round(npc.x),
          y: Math.round(npc.y)
        });
      }
      return { hit: false, killed: false, blockedBySpawnShield: true };
    }

    npc.hp = Math.max(0, npc.hp - damage);
    npc.lastDamagedAt = now;
    npc.kbVx = dirX * knockback;
    npc.kbVy = dirY * knockback;
    if (attacker && !attacker.isDead) {
      npc.aggroPlayerId = attacker.id;
      if (typeof npc.warbandId === 'number') {
        alertWarbandOnDamage(this.warbandsById, this.npcsById, npc, attacker.id, null, now);
      }
      if (npc.campId !== null) {
        const camp = this.campsById.get(npc.campId);
        if (camp) {
          camp.lastCombatAt = now;
          for (let i = 0; i < camp.npcIds.length; i++) {
            const ally = this.npcsById.get(camp.npcIds[i]);
            if (ally && !ally.isDead && !ally.aggroPlayerId) {
              ally.aggroPlayerId = attacker.id;
              ally.spawnProtectedUntil = 0;
            }
          }
        }
      }
    }

    const killed = npc.hp <= 0;
    ctx.broadcastProximityEvent(npc.x, npc.y, {
      type: 'NPC_HIT',
      id: npc.id,
      damage,
      hp: npc.hp,
      maxHp: npc.maxHp,
      killed,
      dirX: Number(dirX.toFixed(3)),
      dirY: Number(dirY.toFixed(3))
    });

    if (killed) {
      npc.isDead = true;
      this.npcsById.delete(npc.id);
      if (npc.isLeader) onWarbandLeaderKilled(this.warbandsById, this.npcsById, npc, now);
      if (attacker) attacker.score += npc.isLeader ? 110 : 45;
      if (npc.isLeader) {
        ctx.spawnGroundDrop('stone_sword', 1, npc.x, npc.y);
        ctx.spawnGroundDrop('arrow', 5 + Math.floor(Math.random() * 4), npc.x, npc.y);
        ctx.spawnGroundDrop('cooked_pork', 2, npc.x, npc.y);
        if (Math.random() < 0.25) ctx.spawnGroundDrop('mask_bone_war', 1, npc.x, npc.y);
      } else if (npc.role === 'blowgun') {
        ctx.spawnGroundDrop('feather', 3, npc.x, npc.y);
        ctx.spawnGroundDrop('stick', 3, npc.x, npc.y);
      } else if (npc.role === 'bow') {
        ctx.spawnGroundDrop('arrow', 3 + Math.floor(Math.random() * 4), npc.x, npc.y);
        ctx.spawnGroundDrop('feather', 2, npc.x, npc.y);
      } else {
        ctx.spawnGroundDrop('stick', 3, npc.x, npc.y);
        ctx.spawnGroundDrop('wood', 2, npc.x, npc.y);
      }
      if (npc.wearsTribalMask && Math.random() < 0.15) {
        ctx.spawnGroundDrop('mask_tribal_wood', 1, npc.x, npc.y);
      }
      if (!npc.isLeader && Math.random() < 0.45) ctx.spawnGroundDrop('cooked_pork', 1, npc.x, npc.y);
    }

    return { hit: true, killed };
  }

  public damageNpcByPredator(
    ctx: WorldRoomContext,
    npcId: number,
    predatorId: number,
    damage: number,
    dirX: number,
    dirY: number,
    knockback: number,
    now: number
  ): { hit: boolean; killed: boolean } {
    const npc = this.npcsById.get(npcId);
    if (!npc || npc.isDead || now < npc.spawnProtectedUntil) return { hit: false, killed: false };
    npc.hp = Math.max(0, npc.hp - damage);
    npc.lastDamagedAt = now;
    npc.kbVx = dirX * knockback;
    npc.kbVy = dirY * knockback;
    if (!npc.aggroPlayerId) npc.aggroAnimalId = predatorId;
    if (typeof npc.warbandId === 'number') {
      alertWarbandOnDamage(this.warbandsById, this.npcsById, npc, null, predatorId, now);
    } else if (npc.campId !== null) {
      const camp = this.campsById.get(npc.campId);
      if (camp) {
        camp.lastCombatAt = now;
        for (let i = 0; i < camp.npcIds.length; i++) {
          const ally = this.npcsById.get(camp.npcIds[i]);
          if (ally && !ally.isDead && !ally.aggroPlayerId && !ally.aggroAnimalId) {
            ally.aggroAnimalId = predatorId;
          }
        }
      }
    }

    const killed = npc.hp <= 0;
    ctx.broadcastProximityEvent(npc.x, npc.y, {
      type: 'NPC_HIT',
      id: npc.id,
      damage,
      hp: npc.hp,
      maxHp: npc.maxHp,
      killed,
      dirX: Number(dirX.toFixed(3)),
      dirY: Number(dirY.toFixed(3))
    });
    if (killed) {
      npc.isDead = true;
      this.npcsById.delete(npc.id);
      if (npc.isLeader) onWarbandLeaderKilled(this.warbandsById, this.npcsById, npc, now);
    }
    return { hit: true, killed };
  }

  public step(ctx: WorldRoomContext, dt: number, now: number, dayPhase: DayPhaseName = 'DAYTIME'): void {
    if (now - this.lastRotationCheckAt >= 15_000) {
      this.lastRotationCheckAt = now;
      for (const [campId, camp] of Array.from(this.campsById.entries())) {
        if (now >= camp.expiresAt && now - camp.lastCombatAt >= 30_000) {
          this.despawnCamp(ctx, campId, false);
        }
      }
    }
    if (this.npcsById.size === 0) return;

    const sleepSq = CONFIG.NPC_TRIBE_SLEEP_RADIUS * CONFIG.NPC_TRIBE_SLEEP_RADIUS;
    for (const camp of this.campsById.values()) {
      let awake = false;
      for (const p of ctx.playersById.values()) {
        if (p.isDead || p.skyWalk) continue;
        const dx = p.x - camp.centerX;
        const dy = p.y - camp.centerY;
        if (dx * dx + dy * dy <= sleepSq) { awake = true; break; }
      }
      camp.isAwake = awake;
    }

    const kbDecay = Math.exp(-CONFIG.KNOCKBACK_DAMPING * dt);
    if (this.warbandsById.size > 0) {
      stepAllRoamingWarbands(ctx, this.warbandsById, this.npcsById, dt, now, kbDecay, dayPhase);
    }
    for (const npc of this.npcsById.values()) {
      if (npc.isDead || npc.isRoamingWarband) continue;
      if (npc.role === 'blowgun') {
        let nearAnyPlayer = false;
        for (const p of ctx.playersById.values()) {
          if (p.isDead || p.skyWalk) continue;
          const dx = p.x - npc.x;
          const dy = p.y - npc.y;
          if (dx * dx + dy * dy <= sleepSq) { nearAnyPlayer = true; break; }
        }
        if (!nearAnyPlayer) continue;
        stepBlowgunScoutAi(ctx, npc, dt, now, kbDecay);
        continue;
      }
      if (npc.campId !== null) {
        const camp = this.campsById.get(npc.campId);
        if (!camp || !camp.isAwake) continue;
      }
      stepSingleNpcAi(ctx, this.campsById, npc, dt, now, kbDecay, this.npcsById);
    }

    if (this.raidController.activeRaids.size > 0) {
      this.raidController.stepRaids(ctx, this.npcsById, now);
    }
  }

  public encodeBinaryNpcSnapshot(viewerX: number, viewerY: number, serverTick: number, now: number): Buffer {
    const out = this.snapshotNpcsScratch;
    out.length = 0;
    const rSq = CONFIG.NPC_TRIBE_STREAM_RADIUS * CONFIG.NPC_TRIBE_STREAM_RADIUS;
    for (const n of this.npcsById.values()) {
      if (n.isDead) continue;
      const dx = n.x - viewerX;
      const dy = n.y - viewerY;
      if (dx * dx + dy * dy <= rSq) out.push(n);
    }
    return encodeNpcBinaryFrame(out, serverTick, now);
  }
}
