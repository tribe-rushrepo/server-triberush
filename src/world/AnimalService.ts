import { CONFIG } from '../config/index.js';
import type { ItemCombatConfig } from '../data/items/index.js';
import type {
  ActiveWorldPlayer,
  AnimalKind,
  DayPhaseName,
  WorldAnimalEntity,
  WorldFarmlandTile,
  WorldGroundDrop,
  WorldPlacedStructure,
  WorldPlacedTotem,
  WorldPlacedWall
} from '../models/types.js';
import type { SeededWorld } from './SeededWorld.js';
import {
  ANIMAL_AOI_RADIUS, ANIMAL_FLEE_DURATION_MS, ANIMAL_GRID_CELL, ANIMAL_HEADER_BYTES,
  ANIMAL_MAX_DUCKS, ANIMAL_RECORD_STRIDE, ANIMAL_RESPAWN_MS, ANIMAL_SPECIES, ANIMAL_WAKE_RADIUS,
  BINARY_PACKET_ANIMALS, COW_LEATHER_DROP_CHANCE, DUCK_SPAWN_RATE, PIG_SPAWN_RATE,
  applyAnimalHitReaction, createMonomorphicAnimalEntity, encodeBinaryAnimalSnapshotBuffer,
  type AnimalCombatCallbacks, type AnimalSpeciesSpec, type AnimalStepCallbacks
} from './animals/animalConfig.js';
import { isBeachWildlifeSpecies, stepBeachWildlifeEntity } from './animals/beachWildlifeAi.js';
import { stepPredatorOrBirdEntity } from './animals/predatorAndBirdAi.js';
import { handleAnimalKillDrops } from './animals/animalDeathDrops.js';
import { isBiomeWildlifeSpecies, isDeerProtectedFromAttacker } from './animals/biomeWildlifeCatalog.js';
import { stepBiomeWildlifeEntity } from './animals/biomeWildlifeAi.js';
import { tryStepPredatorVsNpcCombat } from './animals/predatorNpcCombatHelper.js';
import { applyLimitlessInfinityToAnimalStep } from './handlers/admin/AdminLimitlessInfinityHelper.js';
import { spawnInitialWildlifeEntities } from './animals/animalSpawner.js';
import { resetWildlifeEntitiesInPlace } from './animals/animalResetHelper.js';
import { AnimalSpatialGrid } from './animals/AnimalSpatialGrid.js';
import {
  expelAnimalsFromBaseRect, expelAnimalsFromPlayerBases, relocateAnimalForRespawn, type WildlifeExclusionZones
} from './animals/wildlifePlacementHelper.js';
import { isStrictLandGrassPoint } from './terrain/islandArchipelago.js';
import { findOccludingWallOrClosedGate } from './handlers/building/StructureWallOcclusionHelper.js';

export {
  ANIMAL_AOI_RADIUS, ANIMAL_FLEE_DURATION_MS, ANIMAL_HEADER_BYTES, ANIMAL_MAX_DUCKS,
  ANIMAL_RECORD_STRIDE, ANIMAL_RESPAWN_MS, ANIMAL_SPECIES, ANIMAL_WAKE_RADIUS,
  BINARY_PACKET_ANIMALS, COW_LEATHER_DROP_CHANCE, DUCK_SPAWN_RATE, PIG_SPAWN_RATE,
  type AnimalCombatCallbacks, type AnimalSpeciesSpec
};

/**
 * Server-Authoritative Wildlife Spawning, Dormancy-Aware AI, 4-Second Hit-Flee,
 * O(1) Spatial Grid, Loot Drops, and 16-Byte Binary Encoding.
 */
export class AnimalService {
  public readonly animals: WorldAnimalEntity[] = [];
  public readonly animalsById: Map<number, WorldAnimalEntity> = new Map();

  private readonly spatialGrid: AnimalSpatialGrid;
  private readonly cycleSpeciesAnimals: WorldAnimalEntity[] = [];
  private readonly persistentActiveAnimals: Set<WorldAnimalEntity> = new Set();
  private readonly deadAnimalsPendingRespawn: Set<WorldAnimalEntity> = new Set();
  private readonly activeAnimalsScratch: WorldAnimalEntity[] = [];
  private readonly activeAnimalIdsScratch: Set<number> = new Set();
  private readonly claimedDropIdsScratch: Set<number> = new Set();
  private readonly claimedFarmKeysScratch: Set<string> = new Set();
  private readonly snapshotNearbyScratch: WorldAnimalEntity[] = [];
  private readonly aiNearbyScratch: WorldAnimalEntity[] = [];
  private readonly resolvePosScratch = { x: 0, y: 0 };
  private readonly queryNearbyAiBound: (qx: number, qy: number, qRad: number) => ReadonlyArray<WorldAnimalEntity>;
  private readonly beachStepArg: Parameters<typeof stepBeachWildlifeEntity>[0];
  private readonly predatorStepArg: Parameters<typeof stepPredatorOrBirdEntity>[0];
  private readonly biomeStepArg: Parameters<typeof stepBiomeWildlifeEntity>[0];
  private lastDayPhase: DayPhaseName | null = null;
  private lastRespawnSweepAt = 0;
  private nextAnimalId = 1;
  private exclusionZones: WildlifeExclusionZones = {};
  public isSpawned = false;

  constructor(private readonly world: SeededWorld, deferSpawn = false) {
    this.spatialGrid = new AnimalSpatialGrid(world.size);
    this.queryNearbyAiBound = (qx: number, qy: number, qRad: number) => this.queryNearbyInto(qx, qy, qRad, this.aiNearbyScratch);
    const ph = null as unknown as WorldAnimalEntity;
    this.beachStepArg = { world, animal: ph, dt: 0, now: 0, activePlayers: [], placedStructures: undefined, callbacks: undefined };
    this.predatorStepArg = {
      world, animal: ph, dt: 0, now: 0, dayPhase: 'DAYTIME', activePlayers: [], playersById: undefined,
      groundDrops: undefined, claimedDropIds: this.claimedDropIdsScratch, farmlandTiles: undefined,
      claimedFarmKeys: this.claimedFarmKeysScratch, placedStructures: undefined, callbacks: undefined
    };
    this.biomeStepArg = {
      world, animal: ph, allAnimals: this.animals, queryNearbyAnimals: this.queryNearbyAiBound, animalsById: this.animalsById,
      dt: 0, now: 0, dayPhase: 'DAYTIME', activePlayers: [], playersById: undefined, groundDrops: undefined, callbacks: undefined, onRemoveGroundDrop: undefined
    };
    if (!deferSpawn) this.spawnInitialWildlife();
  }

  public ensureSpawned(): void { if (!this.isSpawned) this.spawnInitialWildlife(); }

  public resetInPlace(): void {
    if (!this.isSpawned) { this.spawnInitialWildlife(); return; }
    this.persistentActiveAnimals.clear(); this.deadAnimalsPendingRespawn.clear();
    this.lastDayPhase = null; this.lastRespawnSweepAt = 0;
    resetWildlifeEntitiesInPlace(this.animals, this.animalsById, this.cycleSpeciesAnimals, Date.now());
    this.rebuildSpatialGrid();
  }

  public regenerate(): void {
    this.animals.length = 0; this.animalsById.clear(); this.spatialGrid.clear();
    this.cycleSpeciesAnimals.length = 0; this.persistentActiveAnimals.clear();
    this.deadAnimalsPendingRespawn.clear(); this.lastDayPhase = null;
    this.lastRespawnSweepAt = 0; this.nextAnimalId = 1; this.isSpawned = false;
    this.spawnInitialWildlife();
  }

  private syncAnimalCell(a: WorldAnimalEntity): void { this.spatialGrid.sync(a, this.deadAnimalsPendingRespawn); }
  private rebuildSpatialGrid(): void { this.spatialGrid.rebuild(this.animals); }

  public queryNearbyInto(x: number, y: number, radius: number, out: WorldAnimalEntity[]): WorldAnimalEntity[] {
    return this.spatialGrid.queryNearbyInto(x, y, radius, out);
  }
  public queryNearby(x: number, y: number, radius: number): WorldAnimalEntity[] {
    return this.spatialGrid.queryNearbyInto(x, y, radius, []);
  }
  public markAnimalActive(a: WorldAnimalEntity): void { this.persistentActiveAnimals.add(a); }

  private createAnimal(
    kind: AnimalKind, x: number, y: number, homeX: number, homeY: number, homeRadius: number,
    rng: () => number, waterMeta?: { waterKind: 'pond' | 'lake' | 'sea_cove'; waterId: number }
  ): WorldAnimalEntity {
    while (this.nextAnimalId > 65534 || this.animalsById.has(this.nextAnimalId)) {
      this.nextAnimalId = this.nextAnimalId >= 65534 ? 1 : this.nextAnimalId + 1;
    }
    const entity = createMonomorphicAnimalEntity(
      this.nextAnimalId++, kind, x, y, homeX, homeY, homeRadius, rng, waterMeta
    );
    this.animals.push(entity);
    this.animalsById.set(entity.id, entity);
    if (kind === 'wolf' || kind === 'lion' || kind === 'panther') {
      this.cycleSpeciesAnimals.push(entity);
    }
    return entity;
  }

  public expelFromPlayerBases(
    totems?: ReadonlyMap<number, WorldPlacedTotem>,
    structures?: ReadonlyMap<number, WorldPlacedStructure>
  ): number {
    this.exclusionZones = { totems, structures };
    if (!this.isSpawned) return 0;
    return expelAnimalsFromPlayerBases(this.world, this.animals, this.exclusionZones, (a) => this.syncAnimalCell(a));
  }

  public expelFromPlayerBaseRect(cx: number, cy: number, halfPx: number, totems?: ReadonlyMap<number, WorldPlacedTotem>, structures?: ReadonlyMap<number, WorldPlacedStructure>): number {
    this.exclusionZones = { totems, structures };
    if (!this.isSpawned) return 0;
    const nearby = this.spatialGrid.queryNearbyInto(cx, cy, Math.ceil(halfPx * 1.45) + 64, []);
    return expelAnimalsFromBaseRect(this.world, nearby, cx, cy, halfPx, this.exclusionZones, (a) => this.syncAnimalCell(a));
  }

  private spawnInitialWildlife(): void {
    spawnInitialWildlifeEntities(
      this.world,
      (kind, x, y, hx, hy, hr, rng, waterMeta) => this.createAnimal(kind, x, y, hx, hy, hr, rng, waterMeta),
      this.exclusionZones
    );
    this.rebuildSpatialGrid();
    this.isSpawned = true;
  }

  public resolveMeleeAnimalHits(
    attacker: ActiveWorldPlayer,
    weaponId: string,
    stats: ItemCombatConfig,
    callbacks: AnimalCombatCallbacks,
    now: number = Date.now(),
    leatherRollOverride?: number,
    featherRollOverride?: number,
    placedWalls?: Iterable<WorldPlacedWall>,
    placedStructures?: Iterable<WorldPlacedStructure>,
    polearm?: { angle: number; coneDotMin: number; area?: { x: number; y: number; targets?: ReadonlySet<string> } }
  ): number {
    if (attacker.isDead || stats.combatDmg <= 0) return 0;

    const dirX = Math.cos(polearm?.angle ?? attacker.angle);
    const dirY = Math.sin(polearm?.angle ?? attacker.angle);
    const isSpear = weaponId === 'wooden_spear' || weaponId === 'stone_spear';
    const effectiveReach = polearm ? stats.reach :
      weaponId === 'bare_hands'
        ? Math.min(stats.reach, 52)
        : isSpear
          ? Math.min(stats.reach, 132)
          : Math.min(stats.reach, 86);
    const origin = polearm?.area ?? attacker;
    const nearby = this.queryNearby(origin.x, origin.y, effectiveReach + 56);
    let hits = 0;

    for (let i = 0; i < nearby.length; i++) {
      const animal = nearby[i];
      if (polearm?.area?.targets && !polearm.area.targets.has('a' + animal.id)) continue;
      if (animal.isDead || animal.isHiddenByCycle) continue;
      if (isDeerProtectedFromAttacker(attacker, animal.kind)) continue;
      if (
        (animal.kind === 'sparrow' ||
          animal.kind === 'crow' ||
          animal.kind === 'sandpiper' ||
          (animal.kind === 'seagull' && !animal.carriedItemId)) &&
        animal.isAirborne
      ) {
        continue;
      }
      if (now - animal.lastDamagedAt < CONFIG.HIT_IFRAME_MS) continue;

      const dx = animal.x - origin.x;
      const dy = animal.y - origin.y;
      const dist = Math.hypot(dx, dy);
      const maxReach = effectiveReach + animal.radius;
      if (dist > maxReach) continue;

      const nx = dist > 0.001 ? dx / dist : dirX;
      const ny = dist > 0.001 ? dy / dist : dirY;
      const dot = nx * dirX + ny * dirY;
      const proj = dx * dirX + dy * dirY;
      const perpDist = Math.abs(dx * -dirY + dy * dirX);
      const inSpearCorridor =
        isSpear && proj > 0 && proj <= maxReach && perpDist <= animal.radius + 16;
      const isPointBlank = dist <= CONFIG.PLAYER_RADIUS + animal.radius + 4;
      if (polearm ? dot < polearm.coneDotMin : !isPointBlank && dot < 0.3 && !inSpearCorridor) continue;
      if (
        placedWalls &&
        placedStructures &&
        findOccludingWallOrClosedGate(origin.x, origin.y, animal.x, animal.y, placedWalls, placedStructures)
      ) {
        continue;
      }

      animal.lastDamagedAt = now;
      animal.hp = Math.max(0, animal.hp - stats.combatDmg);

      const specForKb = ANIMAL_SPECIES[animal.kind];
      const kbResist = Math.max(0, Math.min(0.95, specForKb.knockbackResist ?? 0));
      const kbSpeed = (polearm ? (stats.knockback ?? 210) : (stats.knockback || 210)) * 0.42 * (1 - kbResist);
      animal.kbVx = nx * kbSpeed;
      animal.kbVy = ny * kbSpeed;

      applyAnimalHitReaction(animal, attacker.id, nx, ny, now, ANIMAL_FLEE_DURATION_MS);

      const killed = animal.hp <= 0;
      hits += 1;

      callbacks.onBroadcastProximityEvent(animal.x, animal.y, {
        type: 'ANIMAL_HIT', id: animal.id, kind: animal.kind,
        attackerShortId: attacker.shortId, damage: stats.combatDmg,
        hp: animal.hp, maxHp: animal.maxHp,
        x: Math.round(animal.x), y: Math.round(animal.y),
        dirX: Number(nx.toFixed(3)), dirY: Number(ny.toFixed(3)),
        weaponId, killed
      });

      if (killed) {
        animal.isDead = true;
        animal.respawnAt = animal.despawnAt ? null : now + ANIMAL_RESPAWN_MS;
        animal.fleeUntil = 0; animal.isMoving = false; animal.isAirborne = false;
        animal.aggroTargetId = null; animal.lionSneakReady = false; animal.lionSpotted = false;
        animal.grabTargetPlayerId = null; animal.grabTargetAnimalId = null;
        animal.kbVx = 0; animal.kbVy = 0;

        handleAnimalKillDrops({
          animal,
          attacker,
          callbacks,
          now,
          leatherRollOverride,
          featherRollOverride,
          onSpawnAntSwarm: (mound, killer, ts) => this.spawnAngryAntSwarm(mound, killer, ts)
        });
        callbacks.onAnimalKilled?.(attacker, animal.kind);
      } else {
        this.persistentActiveAnimals.add(animal);
      }
      this.syncAnimalCell(animal);
    }

    return hits;
  }

  public spawnAngryAntSwarm(
    mound: WorldAnimalEntity,
    targetPlayer: ActiveWorldPlayer,
    now: number = Date.now()
  ): WorldAnimalEntity[] {
    const spawned: WorldAnimalEntity[] = [];
    const swarmCount = 14;
    const rng = () => Math.random();
    for (let i = 0; i < swarmCount; i++) {
      const ang = (i / swarmCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.25;
      const dist = 16 + Math.random() * 22;
      const ant = this.createAnimal('ant_swarm', mound.x + Math.cos(ang) * dist, mound.y + Math.sin(ang) * dist, mound.x, mound.y, 700, rng);
      ant.aggroTargetId = targetPlayer.id;
      ant.antColonyId = mound.id;
      ant.despawnAt = now + 35_000;
      this.syncAnimalCell(ant);
      this.persistentActiveAnimals.add(ant);
      spawned.push(ant);
    }
    return spawned;
  }

  public step(
    dt: number,
    now: number,
    activePlayers: ReadonlyArray<ActiveWorldPlayer>,
    stepCtx?: {
      dayPhase?: DayPhaseName;
      playersById?: ReadonlyMap<string, ActiveWorldPlayer>;
      groundDrops?: ReadonlyMap<number, WorldGroundDrop>;
      farmlandTiles?: ReadonlyMap<string, WorldFarmlandTile>;
      placedStructures?: ReadonlyMap<number, WorldPlacedStructure>;
      placedTotems?: ReadonlyMap<number, WorldPlacedTotem>;
      callbacks?: AnimalStepCallbacks;
    }
  ): void {
    if (stepCtx?.placedTotems || stepCtx?.placedStructures) {
      this.exclusionZones = { totems: stepCtx.placedTotems, structures: stepCtx.placedStructures };
    }
    const kbDecay = Math.exp(-CONFIG.KNOCKBACK_DAMPING * dt);
    const dayPhase: DayPhaseName = stepCtx?.dayPhase ?? 'DAYTIME';

    // 1. Cycle visibility updates (Wolf / Panther / Lion) ONLY when dayPhase transitions
    if (this.lastDayPhase !== dayPhase) {
      this.lastDayPhase = dayPhase;
      for (let i = 0; i < this.cycleSpeciesAnimals.length; i++) {
        const a = this.cycleSpeciesAnimals[i];
        if (a.isDead) continue;
        const shouldHide =
          a.kind === 'wolf' || a.kind === 'panther'
            ? dayPhase !== 'NIGHTTIME'
            : dayPhase !== 'DAYTIME' && dayPhase !== 'SUNRISE';
        if (Boolean(a.isHiddenByCycle) !== shouldHide) {
          if (shouldHide) {
            a.isHiddenByCycle = true;
            a.aggroTargetId = null;
            a.grabTargetPlayerId = null;
            a.lionSneakReady = false;
            a.lionSpotted = false;
            a.isMoving = false;
          } else {
            a.isHiddenByCycle = false;
            if (a.kind === 'panther') a.lionSneakReady = true;
          }
          this.syncAnimalCell(a);
        }
      }
    }

    // 2. Respawn dead animals (O(dead) every tick, plus 1 Hz catch-all for predator-killed prey)
    if (this.deadAnimalsPendingRespawn.size > 0) {
      for (const d of this.deadAnimalsPendingRespawn) {
        if (!d.isDead || d.respawnAt === null) {
          this.deadAnimalsPendingRespawn.delete(d);
        } else if (now >= d.respawnAt) {
          this.deadAnimalsPendingRespawn.delete(d);
          this.respawnAnimal(d, now, dayPhase);
          this.syncAnimalCell(d);
        }
      }
    }
    if (now - this.lastRespawnSweepAt >= 1000) {
      this.lastRespawnSweepAt = now;
      for (let i = 0; i < this.animals.length; i++) {
        const a = this.animals[i];
        if (a.isDead && a.respawnAt !== null) {
          if (now >= a.respawnAt) {
            this.respawnAnimal(a, now, dayPhase);
            this.syncAnimalCell(a);
          } else {
            this.deadAnimalsPendingRespawn.add(a);
          }
        }
      }
    }

    // 3. Reconcile any external coordinate/state mutations incrementally (0 allocs, ~0.008ms)
    this.spatialGrid.syncDrifted(this.animals, this.deadAnimalsPendingRespawn);

    // 4. Collect ONLY awake animals inside active spatial cells around online players + persistent active set
    const activeList = this.activeAnimalsScratch;
    this.spatialGrid.collectAwakeAroundPlayers(
      activePlayers,
      this.persistentActiveAnimals,
      now,
      activeList,
      this.activeAnimalIdsScratch
    );

    const claimedDropIds = this.claimedDropIdsScratch;
    const claimedFarmKeys = this.claimedFarmKeysScratch;
    claimedDropIds.clear();
    claimedFarmKeys.clear();
    for (let i = 0; i < activeList.length; i++) {
      const ca = activeList[i];
      if (ca.kind === 'crow') {
        if (typeof ca.targetDropId === 'number') claimedDropIds.add(ca.targetDropId);
        if (typeof ca.targetFarmKey === 'string') claimedFarmKeys.add(ca.targetFarmKey);
      }
    }

    const beachArg = this.beachStepArg;
    beachArg.dt = dt;
    beachArg.now = now;
    beachArg.activePlayers = activePlayers;
    beachArg.placedStructures = stepCtx?.placedStructures;
    beachArg.callbacks = stepCtx?.callbacks;

    const predatorArg = this.predatorStepArg;
    predatorArg.dt = dt;
    predatorArg.now = now;
    predatorArg.dayPhase = dayPhase;
    predatorArg.activePlayers = activePlayers;
    predatorArg.playersById = stepCtx?.playersById;
    predatorArg.groundDrops = stepCtx?.groundDrops;
    predatorArg.farmlandTiles = stepCtx?.farmlandTiles;
    predatorArg.placedStructures = stepCtx?.placedStructures;
    predatorArg.callbacks = stepCtx?.callbacks;

    const biomeArg = this.biomeStepArg;
    biomeArg.dt = dt;
    biomeArg.now = now;
    biomeArg.dayPhase = dayPhase;
    biomeArg.activePlayers = activePlayers;
    biomeArg.playersById = stepCtx?.playersById;
    biomeArg.groundDrops = stepCtx?.groundDrops;
    biomeArg.callbacks = stepCtx?.callbacks;
    biomeArg.onRemoveGroundDrop = stepCtx?.callbacks?.onRemoveGroundDrop;

    for (let i = 0; i < activeList.length; i++) {
      const a = activeList[i];
      if (a.isDead || a.isHiddenByCycle) continue;

      const isPredatorOrBirdSpecies =
        a.kind === 'wolf' || a.kind === 'lion' || a.kind === 'sparrow' || a.kind === 'crow';

      a.kbVx *= kbDecay;
      a.kbVy *= kbDecay;
      if (Math.hypot(a.kbVx, a.kbVy) < 4) {
        a.kbVx = 0;
        a.kbVy = 0;
      }

      if (now < (a.domainParalyzedUntil || 0)) { a.isMoving = false; continue; }
      const prevAx = a.x;
      const prevAy = a.y;
      if (isBeachWildlifeSpecies(a.kind)) {
        beachArg.animal = a;
        if (stepBeachWildlifeEntity(beachArg)) {
          applyLimitlessInfinityToAnimalStep(a, prevAx, prevAy, activePlayers);
          this.syncAnimalCell(a);
        }
        if (a.isMoving || a.carriedItemId || now < a.fleeUntil) this.persistentActiveAnimals.add(a);
        continue;
      }

      if (isPredatorOrBirdSpecies) {
        predatorArg.animal = a;
        const npcFought = !a.aggroTargetId && (a.kind === 'wolf' || a.kind === 'lion') && tryStepPredatorVsNpcCombat(this.world, a, dt, now, stepCtx?.callbacks);
        const moved = npcFought ? true : stepPredatorOrBirdEntity(predatorArg);
        if (moved) {
          applyLimitlessInfinityToAnimalStep(a, prevAx, prevAy, activePlayers);
          this.syncAnimalCell(a);
        }
        if (a.isMoving || a.carriedItemId || a.aggroNpcId || now < a.fleeUntil) this.persistentActiveAnimals.add(a);
        continue;
      }

      if (isBiomeWildlifeSpecies(a.kind)) {
        biomeArg.animal = a;
        const npcFought = !a.aggroTargetId && !a.grabTargetPlayerId && tryStepPredatorVsNpcCombat(this.world, a, dt, now, stepCtx?.callbacks);
        const moved = npcFought ? true : stepBiomeWildlifeEntity(biomeArg);
        if (moved || a.isDead) {
          if (!a.isDead) applyLimitlessInfinityToAnimalStep(a, prevAx, prevAy, activePlayers);
          this.syncAnimalCell(a);
        }
        if (!a.isDead && (a.isMoving || a.carriedItemId || a.aggroNpcId || a.grabTargetPlayerId || a.grabTargetAnimalId || now < a.fleeUntil)) {
          this.persistentActiveAnimals.add(a);
        }
        continue;
      }

      let moveVx = 0;
      let moveVy = 0;

      if (now < a.fleeUntil) {
        // Brief 220ms hit-stagger pause so knockback and flee speed never stack to 500 px/s
        if (now - a.lastDamagedAt >= 220) {
          moveVx = a.fleeDirX * a.fleeSpeed;
          moveVy = a.fleeDirY * a.fleeSpeed;
        }
        a.angle = Math.atan2(a.fleeDirY, a.fleeDirX);
        a.isMoving = true;
      } else {
        if (a.fleeUntil > 0 && now >= a.fleeUntil) {
          a.fleeUntil = 0;
          a.isMoving = false;
          a.wanderTargetX = a.x;
          a.wanderTargetY = a.y;
          a.wanderWaitUntil = now + 1100 + Math.floor(Math.random() * 1600);
        }

        const dxTarget = a.wanderTargetX - a.x;
        const dyTarget = a.wanderTargetY - a.y;
        const distTarget = Math.hypot(dxTarget, dyTarget);

        if (distTarget > 18 && now >= a.wanderWaitUntil) {
          const nx = dxTarget / distTarget;
          const ny = dyTarget / distTarget;
          moveVx = nx * a.roamSpeed;
          moveVy = ny * a.roamSpeed;
          a.angle = Math.atan2(ny, nx);
          a.isMoving = true;
        } else {
          a.isMoving = false;
          if (now >= a.wanderWaitUntil) {
            this.pickNextWanderTarget(a, now);
          }
        }
      }

      const totalVx = moveVx + a.kbVx;
      const totalVy = moveVy + a.kbVy;

      if (totalVx !== 0 || totalVy !== 0) {
        const candX = a.x + totalVx * dt;
        const candY = a.y + totalVy * dt;

        if (a.kind === 'duck' && a.homeWaterKind && typeof a.homeWaterId === 'number') {
          if (
            this.world.isPointInsideWaterBody(
              candX,
              candY,
              a.homeWaterKind,
              a.homeWaterId,
              0.84
            )
          ) {
            a.x = candX;
            a.y = candY;
            this.syncAnimalCell(a);
          } else {
            const toCenterAngle = Math.atan2(a.homeY - a.y, a.homeX - a.x);
            const deflected = toCenterAngle + (Math.random() - 0.5) * 1.1;
            a.fleeDirX = Math.cos(deflected);
            a.fleeDirY = Math.sin(deflected);
            a.angle = deflected;
            a.wanderTargetX = a.homeX + Math.cos(deflected) * a.homeRadius * 0.45;
            a.wanderTargetY = a.homeY + Math.sin(deflected) * a.homeRadius * 0.45;
          }
        } else {
          const resolved = this.world.resolvePositionInto(candX, candY, a.radius, this.resolvePosScratch);
          const blocked = Math.hypot(resolved.x - candX, resolved.y - candY) > 1.5;

          let hitsWater = !isStrictLandGrassPoint(resolved.x, resolved.y, this.world.size, 0.015);
          if (!hitsWater) {
            for (let li = 0; li < this.world.lakes.length; li++) {
              const lk = this.world.lakes[li];
              const dxL = resolved.x - lk.x;
              const dyL = resolved.y - lk.y;
              if (Math.abs(dxL) >= lk.outerRadius || Math.abs(dyL) >= lk.outerRadius) continue;
              if (dxL * dxL + dyL * dyL < lk.outerRadius * lk.outerRadius) {
                if (this.world.isPointInsideWaterBody(resolved.x, resolved.y, 'lake', lk.id, 0.96)) {
                  hitsWater = true;
                  break;
                }
              }
            }
          }
          if (!hitsWater) {
            for (let pi = 0; pi < this.world.ponds.length; pi++) {
              const pd = this.world.ponds[pi];
              const dxP = resolved.x - pd.x;
              const dyP = resolved.y - pd.y;
              if (Math.abs(dxP) >= pd.radius || Math.abs(dyP) >= pd.radius) continue;
              if (dxP * dxP + dyP * dyP < pd.radius * pd.radius) {
                if (this.world.isPointInsideWaterBody(resolved.x, resolved.y, 'pond', pd.id, 0.96)) {
                  hitsWater = true;
                  break;
                }
              }
            }
          }

          if (!hitsWater) {
            a.x = resolved.x;
            a.y = resolved.y;
            applyLimitlessInfinityToAnimalStep(a, prevAx, prevAy, activePlayers);
            this.syncAnimalCell(a);
          }

          if (blocked || hitsWater) {
            if (now < a.fleeUntil) {
              const curAngle = Math.atan2(a.fleeDirY, a.fleeDirX);
              const turn = (a.id % 2 === 0 ? 1 : -1) * (0.75 + Math.random() * 0.45);
              const nextAngle = curAngle + turn;
              a.fleeDirX = Math.cos(nextAngle);
              a.fleeDirY = Math.sin(nextAngle);
            } else {
              a.wanderTargetX = a.x;
              a.wanderTargetY = a.y;
              a.wanderWaitUntil = now + 700;
            }
          }
        }
      }
      if (a.isMoving || now < a.fleeUntil) this.persistentActiveAnimals.add(a);
    }
  }

  private pickNextWanderTarget(a: WorldAnimalEntity, now: number): void {
    const waitMs = 1500 + Math.floor(Math.random() * 2800);
    a.wanderWaitUntil = now + waitMs;

    if (a.kind === 'duck' && a.homeWaterKind && typeof a.homeWaterId === 'number') {
      for (let tries = 0; tries < 8; tries++) {
        const ang = Math.random() * Math.PI * 2;
        const dist = Math.random() * a.homeRadius * 0.72;
        const tx = a.homeX + Math.cos(ang) * dist;
        const ty = a.homeY + Math.sin(ang) * dist;
        if (this.world.isPointInsideWaterBody(tx, ty, a.homeWaterKind, a.homeWaterId, 0.8)) {
          a.wanderTargetX = tx;
          a.wanderTargetY = ty;
          return;
        }
      }
      a.wanderTargetX = a.homeX;
      a.wanderTargetY = a.homeY;
      return;
    }

    const distFromHome = Math.hypot(a.x - a.homeX, a.y - a.homeY);
    if (a.kind === 'pig' && distFromHome > a.homeRadius) {
      const backAngle = Math.atan2(a.homeY - a.y, a.homeX - a.x) + (Math.random() - 0.5) * 0.6;
      const stepDist = 110 + Math.random() * 140;
      a.wanderTargetX = a.x + Math.cos(backAngle) * stepDist;
      a.wanderTargetY = a.y + Math.sin(backAngle) * stepDist;
      return;
    }

    const pad = 160;
    for (let tries = 0; tries < 8; tries++) {
      const ang = Math.random() * Math.PI * 2;
      const stepDist = 90 + Math.random() * 220;
      const tx = Math.max(pad, Math.min(this.world.size - pad, a.x + Math.cos(ang) * stepDist));
      const ty = Math.max(pad, Math.min(this.world.size - pad, a.y + Math.sin(ang) * stepDist));
      if (isStrictLandGrassPoint(tx, ty, this.world.size, 0.02)) {
        a.wanderTargetX = tx;
        a.wanderTargetY = ty;
        return;
      }
    }
    a.wanderTargetX = a.homeX;
    a.wanderTargetY = a.homeY;
  }

  private respawnAnimal(a: WorldAnimalEntity, now: number, dayPhase: DayPhaseName = 'DAYTIME'): void {
    const spec = ANIMAL_SPECIES[a.kind];
    const scale = a.kind === 'turtle' ? (a.sizeVariant === 1 ? 0.72 : a.sizeVariant === 2 ? 1.28 : 1.0) : 1.0;
    a.maxHp = Math.round(spec.maxHp * scale); a.hp = a.maxHp; a.isDead = false; a.respawnAt = null;
    a.fleeUntil = 0; a.kbVx = 0; a.kbVy = 0; a.isMoving = false;
    a.aggroTargetId = null; a.lionSneakReady = false; a.lionSpotted = false;
    a.carriedItemId = null; a.carriedItemCount = 0; a.stealFlightEndAt = 0; a.targetDropId = null;
    if (a.kind === 'wolf' || a.kind === 'panther') {
      a.isHiddenByCycle = dayPhase !== 'NIGHTTIME';
      if (a.kind === 'panther') a.lionSneakReady = true;
    } else if (a.kind === 'lion') {
      a.isHiddenByCycle = dayPhase !== 'DAYTIME' && dayPhase !== 'SUNRISE';
    } else if (a.kind === 'arctic_owl' || a.kind === 'arctic_tern') {
      a.isAirborne = true; a.birdPhaseUntil = now + 5000 + Math.floor(Math.random() * 5000);
    } else if (a.kind === 'sparrow' || a.kind === 'crow' || a.kind === 'seagull' || a.kind === 'sandpiper') {
      a.isAirborne = false; a.birdPhaseUntil = now + 4500 + Math.floor(Math.random() * 3500);
    }
    if (a.kind === 'ant_mound') a.storedFoodItems = [];
    if (a.kind === 'tiger') a.lionSneakReady = true;
    a.grabTargetPlayerId = null; a.grabTargetAnimalId = null; a.grabCooldownUntil = 0;
    a.wanderWaitUntil = now + 1500;
    relocateAnimalForRespawn(this.world, a, this.exclusionZones);
  }

  public encodeBinaryAnimalSnapshot(
    viewerX: number,
    viewerY: number,
    serverTick: number,
    now: number = Date.now()
  ): Buffer {
    const nearby = this.queryNearbyInto(viewerX, viewerY, ANIMAL_AOI_RADIUS, this.snapshotNearbyScratch);
    return encodeBinaryAnimalSnapshotBuffer(nearby, serverTick, now);
  }
}
