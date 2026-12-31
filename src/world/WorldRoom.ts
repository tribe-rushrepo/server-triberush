import { stepPolearmPowers } from './handlers/admin/AdminPolearmHandler.js';
import { CONFIG } from '../config/index.js';
import type {
  ActiveWorldPlayer, BlueprintPlacementMode, BlueprintTargetKind, BrokenTotemCollapseZone, DayCycleSnapshot, DayPhaseName, InventorySlotItem,
  ItemId, LeaderboardEntry, PlayerProfileData, RotationQuarter, TribeRole, TribeSummary, WallOrientation,
  WorldBushNode, WorldFloorTile, WorldGroundDrop, WorldMushroomNode, WorldPirateBoat, WorldPlacedTank, WorldPlacedViper, WorldPlacedObsidianSpire, WorldPlacedChest, WorldPlacedStructure, WorldPlacedTorch,
  WorldPlacedTotem, WorldPlacedWall, WorldRockNode, WorldTreeNode
} from '../models/types.js';
import type { CompactInventorySave, SavedPlayerWorldState } from '../services/PlayerSaveService.js';
import { AnimalService } from './AnimalService.js';
import { BlueprintService } from './BlueprintService.js';
import { CombatService } from './CombatService.js';
import { FarmingService } from './FarmingService.js';
import { PirateBoatService } from './PirateBoatService.js';
import { AdminTankService } from './AdminTankService.js'; import { AdminViperService } from './AdminViperService.js'; import { AdminObsidianSpireService } from './AdminObsidianSpireService.js';
import { ProjectileService } from './ProjectileService.js';
import { isCollectibleSeashellItem, SeashellService } from './SeashellService.js';
import { NpcTribeService } from './npcs/NpcTribeService.js';
import { UndergroundService } from './underground/UndergroundService.js';
import { handleUndergroundPortalCore, type UndergroundPortalAction } from './handlers/underground/UndergroundPortalHandler.js';
import { clearBowStateForPlayer, handleBowActionCore } from './handlers/combat/BowAndQuiverHandler.js';
import { handleEquipCosmeticCore, handleUnequipCosmeticCore } from './handlers/player/CosmeticSlotHandler.js';
import { SeededWorld } from './SeededWorld.js'; import { SpatialGrid } from './SpatialGrid.js';
import { StructuralRoofEngine } from './structuralRoofEngine.js'; import { SurvivalService } from './SurvivalService.js';
import { TotemService } from './TotemService.js'; import { TribeManager } from './TribeManager.js';
import { handleLoadBlueprintBuildCore, handleSaveBlueprintBuildCore } from './handlers/building/BlueprintBaseHandler.js';
import { handleBlueprintMoveEntityCore, handleBlueprintPlaceBuildCore, handleBlueprintRemoveEntityCore, handleBlueprintRotateEntityCore } from './handlers/building/BlueprintEditHandler.js';
import { handleUseOrPlaceItemCore } from './handlers/building/BuildingHandler.js';
import { handleRespawnCore, handleSwingCore } from './handlers/combat/CombatSwingHandler.js';
import { handleToggleAdminPolearmCore } from './handlers/admin/AdminPolearmHandler.js';
import { handleAdminSlashCommandCore, type ForceDisconnectPlayerFn } from './handlers/admin/AdminCommandHandler.js';
import type { TribeRushAuthService } from '../services/AuthService.js';
import { addItemToSlotsCore, countPlayerItemCore, deductPlayerItemCore, handleCraftItemCore, handleDropHeldItemCore, handleEquipHeldItemCore, handleMoveSlotCore, handleOpenChestCore, handlePickupOrHarvestCore, handleSetChestSignCore, spawnGroundDropCore } from './handlers/player/InventoryHandler.js';
import { joinPlayerCore, removePlayerCore, stepPlayersAndWorldCore, type LifecycleHooks } from './handlers/player/PlayerLifecycleHandler.js';
import { enqueuePlayerInputState } from './handlers/player/PlayerMovementStepHelper.js';
import { buildAllPlayersMeta, buildDynamicWorldStateSnapshot, buildLeaderboardEntries, checkpointDirtyPlayerInventories, collectSafePlayerInventorySnapshots, encodePlayerBinarySnapshot, sendPlayerInventorySync, sendPlayerVitalsSync } from './handlers/player/SnapshotHandler.js';
import { handleRemoveTotemCore, handleUpgradeTotemCore, purgeUnpackedBuildsForTribeCore, purgeUnpackedSoloBuildsForOwnerCore, registerStructureCollidersCore, removeStructureEntityCore, removeTotemFromWorldCore, stripSpareTribeTotemItemsCore, sweepExpiredOfflineBasesCore } from './handlers/building/TotemHutHandler.js';
import { handleToggleWallDoorCore } from './handlers/building/StructuralWallHelper.js';
import { registerStructuralRoofEngineForStructuresMap } from './handlers/building/BoxHutInteriorHelper.js';
import {
  getBlueprintSummaryForPlayerCore, handleBlueprintRetrieveBoatCore,
  stepDormantTotemsAndCollapseZonesCore, syncBoatBlueprintForOwner, syncStandingBaseAutosaveCore
} from './handlers/building/TotemLifecycleHandler.js';
import {
  handleCollectCookedCore,
  handleCookMeatCore,
  handleFeedStructureCore
} from './handlers/building/StructureFuelCookHandler.js';
import { handleSitBenchCore } from './handlers/building/BenchAndFloorHandler.js';
import { handleSetRespawnTentCore } from './handlers/building/SurvivalTentHandler.js';
import {
  handleChatMessageCore, handleCreateTribeCore, handleDisbandTribeCore, handleJoinTribeCore,
  handleKickTribeMemberCore, handleLeaveTribeCore, handleRenameTribeCore, handleRespondTribeLeaveCore,
  handleRespondTribeRequestCore, handleSetTribeBuildPermissionCore, handleSetTribeMemberRolesCore,
  handleSetTribeVisibilityCore
} from './handlers/player/TribeChatHandler.js';
import { BINARY_PACKET_SNAPSHOT, SNAPSHOT_HEADER_BYTES, SNAPSHOT_PLAYER_STRIDE, SNAPSHOT_TRAILER_BYTES, type WorldRoomContext } from './handlers/roomContext.js';
import { SessionResumeCache } from './handlers/sessionResumeCache.js';

export { BINARY_PACKET_SNAPSHOT, SNAPSHOT_HEADER_BYTES, SNAPSHOT_PLAYER_STRIDE, SNAPSHOT_TRAILER_BYTES };

export interface WorldPersistenceCounters {
  dropIdSeq: number; chestIdSeq: number; torchIdSeq: number; wallIdSeq: number;
  totemIdSeq: number; structureIdSeq: number; floorTileIdSeq?: number; boatIdSeq?: number;
}

export class WorldRoom {
  public readonly world: SeededWorld; public readonly tribeManager: TribeManager;
  public readonly survivalService: SurvivalService; public readonly combatService: CombatService;
  public readonly farmingService: FarmingService; public readonly animalService: AnimalService;
  public readonly totemService: TotemService; public readonly blueprintService: BlueprintService;
  public readonly pirateBoatService: PirateBoatService; public readonly adminTankService: AdminTankService; public readonly adminViperService: AdminViperService; public readonly adminObsidianSpireService: AdminObsidianSpireService; public readonly seashellService: SeashellService;
  public readonly projectileService: ProjectileService; public readonly npcTribeService: NpcTribeService;
  public readonly undergroundService: UndergroundService; public readonly structuralRoofEngine: StructuralRoofEngine;

  private readonly spatialGrid: SpatialGrid;
  private readonly playersById: Map<string, ActiveWorldPlayer> = new Map();
  private readonly playersByShortId: Map<number, ActiveWorldPlayer> = new Map();

  public readonly groundDrops: Map<number, WorldGroundDrop> = new Map();
  public readonly placedChests: Map<number, WorldPlacedChest> = new Map();
  public readonly placedTorches: Map<number, WorldPlacedTorch> = new Map();
  public readonly placedWalls: Map<number, WorldPlacedWall> = new Map();
  public readonly placedTotems: Map<number, WorldPlacedTotem> = new Map();
  public readonly placedStructures: Map<number, WorldPlacedStructure> = new Map();
  public readonly placedFloorTiles: Map<string, WorldFloorTile> = new Map();
  public readonly placedBoats: Map<number, WorldPirateBoat> = new Map();
  public readonly placedTanks: Map<number, WorldPlacedTank> = new Map(); public readonly placedVipers: Map<number, WorldPlacedViper> = new Map(); public readonly placedObsidianSpires: Map<number, WorldPlacedObsidianSpire> = new Map();
  public readonly brokenTotemZones: Map<string, BrokenTotemCollapseZone> = new Map();

  private readonly pendingTreeRespawns: Set<WorldTreeNode> = new Set();
  private readonly pendingRockRespawns: Set<WorldRockNode> = new Set();
  private readonly pendingBushRespawns: Set<WorldBushNode> = new Set();
  private readonly pendingMushroomRespawns: Set<WorldMushroomNode> = new Set();
  private readonly offlineSoloOwners: Map<string, number> = new Map();
  private readonly nearbyPlayersScratch: ActiveWorldPlayer[] = [];

  private nextShortId = 1; private dropIdSeq = 1; private chestIdSeq = 1; private torchIdSeq = 1;
  private wallIdSeq = 1; private totemIdSeq = 1; private structureIdSeq = 1; private floorTileIdSeq = 1; private boatIdSeq = 1;
  private serverTick = 0;

  private dayNumber = 1;
  private tickAccumulator = 0;
  private emptySince: number | null = null;
  private lastDaySyncBroadcastAt = 0;
  private lastLeaderboardSyncAt = 0;
  private perfTickAvgMs = 0;
  private perfTickMaxMs = 0;
  private perfWindowResetAt = Date.now();

  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private tribeSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private lastTribeSyncBroadcastAt = 0;
  private lastTickTime = Date.now();
  private readonly sessionResumeCache = new SessionResumeCache();

  private onBroadcastBinarySnapshot: ((playerId: string, frame: Buffer) => void) | null = null;
  private onBroadcastRosterEvent: ((payload: Record<string, unknown>) => void) | null = null;
  private onSendPlayerEvent: ((playerId: string, payload: Record<string, unknown>) => void) | null = null;
  private onBroadcastProximityEvent: ((recipientIds: string[], payload: Record<string, unknown>) => void) | null = null;

  public onPersistPlayerInventory:
    | ((ownerId: string, compact: CompactInventorySave | null, playerState?: SavedPlayerWorldState | null) => void)
    | null = null;
  public onClearPlayerInventory: ((ownerId: string) => void) | null = null;
  public onMarkWorldDirty: (() => void) | null = null;

  private readonly ctx: WorldRoomContext;
  private readonly lifecycleHooks: LifecycleHooks;

  constructor(seed: number = CONFIG.WORLD_SEED, blueprintStoragePath: string | null = null, options?: { deferInitialWorldGen?: boolean }) {
    const defer = Boolean(options?.deferInitialWorldGen);
    this.world = new SeededWorld(seed, CONFIG.WORLD_SIZE, defer); this.spatialGrid = new SpatialGrid(CONFIG.WORLD_SIZE);
    this.tribeManager = new TribeManager(); this.survivalService = new SurvivalService();
    this.combatService = new CombatService(); this.farmingService = new FarmingService();
    this.animalService = new AnimalService(this.world, defer); this.totemService = new TotemService();
    this.blueprintService = new BlueprintService(blueprintStoragePath); this.pirateBoatService = new PirateBoatService(); this.adminTankService = new AdminTankService(); this.adminViperService = new AdminViperService(); this.adminObsidianSpireService = new AdminObsidianSpireService();
    this.seashellService = new SeashellService(this.world, defer); this.projectileService = new ProjectileService();
    this.npcTribeService = new NpcTribeService(); this.undergroundService = new UndergroundService(seed, CONFIG.WORLD_SIZE);
    this.structuralRoofEngine = new StructuralRoofEngine(); registerStructuralRoofEngineForStructuresMap(this.placedStructures, this.structuralRoofEngine);
    this.blueprintService.onMarkTribeVaultDirty = () => this.onMarkWorldDirty?.();

    this.ctx = {
      world: this.world, spatialGrid: this.spatialGrid, tribeManager: this.tribeManager,
      survivalService: this.survivalService, combatService: this.combatService, farmingService: this.farmingService,
      animalService: this.animalService, totemService: this.totemService, blueprintService: this.blueprintService,
      pirateBoatService: this.pirateBoatService, adminTankService: this.adminTankService, adminViperService: this.adminViperService, adminObsidianSpireService: this.adminObsidianSpireService, seashellService: this.seashellService,
      projectileService: this.projectileService, npcTribeService: this.npcTribeService, undergroundService: this.undergroundService, structuralRoofEngine: this.structuralRoofEngine,
      playersById: this.playersById, playersByShortId: this.playersByShortId, groundDrops: this.groundDrops,
      placedChests: this.placedChests, placedTorches: this.placedTorches, placedWalls: this.placedWalls,
      placedTotems: this.placedTotems, placedStructures: this.placedStructures, placedFloorTiles: this.placedFloorTiles,
      placedBoats: this.placedBoats, placedTanks: this.placedTanks, placedVipers: this.placedVipers, placedObsidianSpires: this.placedObsidianSpires, brokenTotemZones: this.brokenTotemZones,
      pendingTreeRespawns: this.pendingTreeRespawns, pendingRockRespawns: this.pendingRockRespawns,
      pendingBushRespawns: this.pendingBushRespawns, pendingMushroomRespawns: this.pendingMushroomRespawns,
      nextDropId: () => this.dropIdSeq++, nextChestId: () => this.chestIdSeq++, nextTorchId: () => this.torchIdSeq++,
      nextWallId: () => this.wallIdSeq++, nextTotemId: () => this.totemIdSeq++, nextStructureId: () => this.structureIdSeq++,
      nextFloorTileId: () => this.floorTileIdSeq++, nextBoatId: () => this.boatIdSeq++,
      getServerTick: () => this.serverTick,
      emitRosterEvent: (payload) => this.onBroadcastRosterEvent?.(payload),
      emitPlayerEvent: (pid, payload) => this.onSendPlayerEvent?.(pid, payload),
      emitPlayersEvent: (pids, payload) => {
        if (pids.length === 0) return;
        if (this.onBroadcastProximityEvent) this.onBroadcastProximityEvent(pids, payload);
        else if (this.onSendPlayerEvent) { for (let i = 0; i < pids.length; i++) this.onSendPlayerEvent(pids[i], payload); }
      },
      broadcastProximityEvent: (x, y, payload) => this.broadcastProximityEvent(x, y, payload),
      clearPlayerInventoryPersistence: (ownerId) => this.onClearPlayerInventory?.(ownerId),
      clearSessionResume: (playerId) => this.sessionResumeCache.delete(playerId),
      getDayCycleSnapshot: () => this.getDayCycleSnapshot(),
      getTribeSummaries: () => this.getTribeSummaries(),
      getLeaderboardEntries: () => this.getLeaderboardEntries(),
      syncPlayerInventory: (p) => sendPlayerInventorySync(this.ctx, p),
      syncPlayerVitals: (p) => sendPlayerVitalsSync(this.ctx, p),
      addItemToSlots: (slots, max, itemId, count, dur) => addItemToSlotsCore(slots, max, itemId, count, dur),
      countPlayerItem: (p, itemId) => countPlayerItemCore(p, itemId),
      deductPlayerItem: (p, itemId, count) => deductPlayerItemCore(p, itemId, count),
      spawnGroundDrop: (itemId, count, ox, oy, tx, ty, droppedByPlayer, dur, wl, wi) =>
        spawnGroundDropCore(this.ctx, itemId, count, ox, oy, tx, ty, droppedByPlayer, dur, wl, wi),
      registerStructureColliders: (s) => registerStructureCollidersCore(this.ctx, s),
      removeStructureEntity: (s) => removeStructureEntityCore(this.ctx, s),
      removeTotemFromWorld: (totem) => removeTotemFromWorldCore(this.ctx, totem),
      removeTotemForTribe: (tribeId) => {
        const totem = this.totemService.findTotemForTribe(tribeId, this.placedTotems.values());
        if (!totem) return false;
        removeTotemFromWorldCore(this.ctx, totem);
        return true;
      },
      purgeTribeBuilds: (tribeId) => purgeUnpackedBuildsForTribeCore(this.ctx, tribeId),
      purgeSoloOwnerBuilds: (ownerId) => purgeUnpackedSoloBuildsForOwnerCore(this.ctx, ownerId),
      markWorldStateDirty: () => this.onMarkWorldDirty?.(),
      stripSpareTribeTotemItems: (p) => stripSpareTribeTotemItemsCore(p),
      canTribeManageEntity: (player, ownerId, tribeId, hostOnly = false) => {
        if (tribeId) {
          if (player.tribeId !== tribeId) return false;
          return hostOnly ? this.tribeManager.isTribeLeader(player.id, tribeId) : this.tribeManager.hasBuildPermission(player);
        }
        return ownerId === player.id;
      },
      broadcastTribeSync: () => {
        const now = Date.now();
        if (now - this.lastTribeSyncBroadcastAt >= 100) {
          this.lastTribeSyncBroadcastAt = now;
          if (this.tribeSyncTimer) { clearTimeout(this.tribeSyncTimer); this.tribeSyncTimer = null; }
          this.onBroadcastRosterEvent?.({ type: 'TRIBE_LIST_SYNC', tribes: this.getTribeSummaries() });
        } else if (!this.tribeSyncTimer) {
          this.tribeSyncTimer = setTimeout(() => {
            this.tribeSyncTimer = null;
            this.lastTribeSyncBroadcastAt = Date.now();
            this.onBroadcastRosterEvent?.({ type: 'TRIBE_LIST_SYNC', tribes: this.getTribeSummaries() });
          }, 100);
          this.tribeSyncTimer.unref?.();
        }
      },
      syncStandingBaseAutosave: (ownerId, now) => syncStandingBaseAutosaveCore(this.ctx, ownerId, now),
      getBlueprintSummaryForPlayer: (p, now) => getBlueprintSummaryForPlayerCore(this.ctx, p, now)
    };

    this.lifecycleHooks = {
      allocateShortId: () => this.allocateShortId(),
      getEmptySince: () => this.emptySince,
      setEmptySince: (ts) => { this.emptySince = ts; },
      resetWorldToDayOne: () => this.resetWorldToDayOne(),
      persistPlayerInventory: (ownerId, compact, playerState) =>
        this.onPersistPlayerInventory?.(ownerId, compact, playerState),
      markSoloOwnerDisconnected: (ownerId, now) => {
        if (!this.offlineSoloOwners.has(ownerId)) this.offlineSoloOwners.set(ownerId, now);
      },
      clearSoloOwnerDisconnected: (ownerId) => { this.offlineSoloOwners.delete(ownerId); },
      hasGraceProtectedSoloBuilds: (now) => {
        for (const ts of this.offlineSoloOwners.values()) {
          if (now - ts < CONFIG.OFFLINE_BASE_GRACE_MS) return true;
        }
        return false;
      },
      sessionResumeCache: this.sessionResumeCache
    };
    if (!defer) this.spawnDailySeashells();
  }

  public ensureWorldInitialized(): void {
    if (this.world.isGenerated) return;
    this.world.ensureGenerated();
    this.animalService.ensureSpawned();
    this.seashellService.ensureBeachSlotsBuilt();
    this.spawnDailySeashells();
  }

  public hasNonSeashellGroundDrops(): boolean {
    for (const d of this.groundDrops.values()) {
      if (d.droppedByPlayer || !isCollectibleSeashellItem(d.itemId)) return true;
    }
    return false;
  }
  public spawnDailyNpcTribes(chanceOverride?: number) { return this.npcTribeService.rollDailyNpcTribeSpawns(this.ctx, this.dayNumber, Date.now(), chanceOverride); }

  public spawnDailySeashells(chanceOverride?: number): number {
    return this.seashellService.spawnDailyShellsForDay(
      this.dayNumber,
      this.groundDrops,
      (itemId, count, x, y) => spawnGroundDropCore(this.ctx, itemId, count, x, y, x, y, false),
      (dropId) => this.onBroadcastRosterEvent?.({ type: 'DROP_COLLECTED', dropId, collectorShortId: 0 }),
      chanceOverride
    );
  }

  private dirtyIfOk<T extends { ok: boolean }>(res: T): T {
    if (res.ok) this.onMarkWorldDirty?.();
    return res;
  }

  public registerHydratedStructureColliders(s: WorldPlacedStructure): void {
    registerStructureCollidersCore(this.ctx, s);
  }

  public getPersistenceMeta() {
    return {
      dayNumber: this.dayNumber,
      tickAccumulator: this.tickAccumulator,
      emptySince: this.emptySince,
      offlineSoloOwners: this.offlineSoloOwners,
      counters: {
        dropIdSeq: this.dropIdSeq, chestIdSeq: this.chestIdSeq, torchIdSeq: this.torchIdSeq,
        wallIdSeq: this.wallIdSeq, totemIdSeq: this.totemIdSeq, structureIdSeq: this.structureIdSeq,
        floorTileIdSeq: this.floorTileIdSeq, boatIdSeq: this.boatIdSeq
      }
    };
  }

  public setPersistenceMeta(meta: {
    dayNumber: number;
    tickAccumulator: number;
    emptySince: number | null;
    offlineSoloOwners: Map<string, number>;
    counters: WorldPersistenceCounters;
  }): void {
    this.dayNumber = meta.dayNumber;
    this.tickAccumulator = meta.tickAccumulator;
    this.emptySince = meta.emptySince;
    this.offlineSoloOwners.clear();
    for (const [k, v] of meta.offlineSoloOwners.entries()) this.offlineSoloOwners.set(k, v);
    this.dropIdSeq = meta.counters.dropIdSeq;
    this.chestIdSeq = meta.counters.chestIdSeq;
    this.torchIdSeq = meta.counters.torchIdSeq;
    this.wallIdSeq = meta.counters.wallIdSeq;
    this.totemIdSeq = meta.counters.totemIdSeq;
    this.structureIdSeq = meta.counters.structureIdSeq;
    this.floorTileIdSeq = meta.counters.floorTileIdSeq ?? 1;
    this.boatIdSeq = meta.counters.boatIdSeq ?? 1;
  }

  public refreshOfflineGraceForShutdown(now: number = Date.now()): void {
    this.tribeManager.refreshOfflineGraceTimestamps(now, this.playersById);
    for (const ownerId of Array.from(this.offlineSoloOwners.keys())) {
      this.offlineSoloOwners.set(ownerId, now);
    }
  }

  public setCallbacks(callbacks: {
    onBinarySnapshot: (playerId: string, frame: Buffer) => void;
    onRosterEvent: (payload: Record<string, unknown>) => void;
    onPlayerEvent?: (playerId: string, payload: Record<string, unknown>) => void;
    onProximityEvent?: (recipientIds: string[], payload: Record<string, unknown>) => void;
  }): void {
    this.onBroadcastBinarySnapshot = callbacks.onBinarySnapshot;
    this.onBroadcastRosterEvent = callbacks.onRosterEvent;
    this.onSendPlayerEvent = callbacks.onPlayerEvent || null;
    this.onBroadcastProximityEvent = callbacks.onProximityEvent || null;
  }

  public broadcastProximityEvent(x: number, y: number, payload: Record<string, unknown>): void {
    const r = CONFIG.EVENT_AOI_RADIUS;
    const nearbyFromGrid = this.spatialGrid.queryNearby(x, y, r);
    const recipientSet = new Set<string>();
    for (let i = 0; i < nearbyFromGrid.length; i++) recipientSet.add(nearbyFromGrid[i].id);
    if (recipientSet.size === 0) {
      for (const p of this.playersById.values()) {
        if (Math.hypot(p.x - x, p.y - y) <= r) recipientSet.add(p.id);
      }
    }
    const recipients = Array.from(recipientSet);
    if (this.onBroadcastProximityEvent) this.onBroadcastProximityEvent(recipients, payload);
    else if (this.onSendPlayerEvent) {
      for (let i = 0; i < recipients.length; i++) this.onSendPlayerEvent(recipients[i], payload);
    } else this.onBroadcastRosterEvent?.(payload);
  }

  public startSimulationLoop(): void {
    if (this.tickTimer) return;
    this.lastTickTime = Date.now();
    this.tickTimer = setInterval(() => this.stepSimulation(), Math.round(1000 / CONFIG.TICK_RATE_HZ));
    this.tickTimer.unref?.();
  }

  public stopSimulationLoop(): void {
    if (this.tickTimer) { clearInterval(this.tickTimer); this.tickTimer = null; }
    if (this.tribeSyncTimer) { clearTimeout(this.tribeSyncTimer); this.tribeSyncTimer = null; }
  }

  public getPlayerCount(): number { return this.playersById.size; }
  public getPlayer(playerId: string): ActiveWorldPlayer | undefined { return this.playersById.get(playerId); }
  public getTribeSummaries(): TribeSummary[] { return this.tribeManager.getAllTribeSummaries(this.playersById); }

  public getDayCycleSnapshot(): DayCycleSnapshot {
    const tickInDay = Math.floor(this.tickAccumulator) % CONFIG.DAY_CYCLE_TICKS;
    let phase: DayPhaseName = 'DAYTIME';
    if (tickInDay >= CONFIG.NIGHT_END_TICK) phase = 'SUNRISE';
    else if (tickInDay >= CONFIG.SUNSET_END_TICK) phase = 'NIGHTTIME';
    else if (tickInDay >= CONFIG.DAYTIME_END_TICK) phase = 'SUNSET';
    return {
      dayNumber: this.dayNumber, tickInDay, phase, moonPhaseIndex: (this.dayNumber - 1) % 8
    };
  }

  public resetWorldToDayOne(
    explicitSeed?: number,
    options?: { skipMarkDirty?: boolean; skipSeashells?: boolean }
  ): void {
    // On idle empty-server reset (no explicit seed), auto-return parked Pirate Boats to
    // their Tribe/Owner Blueprint vault so ships are never silently deleted while offline.
    if (typeof explicitSeed !== 'number' && this.placedBoats.size > 0) {
      for (const boat of this.placedBoats.values()) {
        const vaultKey = boat.tribeId || boat.ownerId;
        if (!vaultKey) continue;
        const stored = this.blueprintService.getStoredBuildCount(vaultKey, 'pirate_boat');
        if (stored < CONFIG.MAX_PIRATE_BOATS_PER_TRIBE) {
          this.blueprintService.addStoredBuild(vaultKey, 'pirate_boat', 1, { hp: boat.hp, maxHp: boat.maxHp });
        }
      }
    }
    this.dayNumber = 1; this.tickAccumulator = 0; this.emptySince = null;
    this.groundDrops.clear(); this.placedChests.clear(); this.placedTorches.clear();
    this.placedWalls.clear(); this.placedTotems.clear(); this.placedStructures.clear();
    this.placedFloorTiles.clear(); this.farmingService.clear(); this.structuralRoofEngine.clear(); this.placedBoats.clear(); this.placedTanks.clear(); this.placedVipers.clear(); this.placedObsidianSpires.clear(); this.adminObsidianSpireService.clearRuntime();
    this.brokenTotemZones.clear(); this.pendingTreeRespawns.clear(); this.pendingRockRespawns.clear();
    this.pendingBushRespawns.clear(); this.pendingMushroomRespawns.clear(); this.offlineSoloOwners.clear();
    if (typeof explicitSeed === 'number') this.tribeManager.clear();
    this.sessionResumeCache.clear();
    const nextSeed = typeof explicitSeed === 'number' ? explicitSeed : this.world.seed;
    const mustRegenerate = !this.world.isGenerated || nextSeed !== this.world.seed;
    if (mustRegenerate) {
      this.world.regenerateWithSeed(nextSeed);
      this.animalService.regenerate();
      this.seashellService.rebuildBeachSlots();
    } else {
      this.world.resetToFreshSameSeed();
      this.animalService.resetInPlace();
      this.seashellService.ensureBeachSlotsBuilt();
      this.seashellService.resetDayMarker();
    }
    this.projectileService.clear(); this.npcTribeService.clear(); this.undergroundService.resetToDayOne(nextSeed);
    if (!options?.skipSeashells) this.spawnDailySeashells();
    if (!options?.skipMarkDirty) this.onMarkWorldDirty?.();
  }

  public getLeaderboardEntries(): LeaderboardEntry[] { return buildLeaderboardEntries(this.ctx); }
  public getDynamicWorldStateSnapshot() { return buildDynamicWorldStateSnapshot(this.ctx); }
  public getBlueprintSummaryForPlayer(player: ActiveWorldPlayer, now = Date.now()) {
    return getBlueprintSummaryForPlayerCore(this.ctx, player, now);
  }
  public getAllPlayersMeta() { return buildAllPlayersMeta(this.ctx); }
  public getAllSafePlayerInventorySnapshots(now: number = Date.now(), includeCombatPlayers: boolean = false) {
    return collectSafePlayerInventorySnapshots(this.ctx, now, includeCombatPlayers);
  }

  private allocateShortId(): number {
    for (let tries = 0; tries < 65530; tries++) {
      const candidate = this.nextShortId;
      this.nextShortId = this.nextShortId >= 65530 ? 1 : this.nextShortId + 1;
      if (!this.playersByShortId.has(candidate)) return candidate;
    }
    return 1;
  }

  public joinPlayer(
    profile: PlayerProfileData,
    preferredColorIndex?: number,
    restoredInventory?: { hasBackpack: boolean; unlockedSlots: number; inventory: Array<InventorySlotItem | null>; hasQuiver?: boolean; quiverSlots?: [InventorySlotItem | null, InventorySlotItem | null]; equippedMaskId?: string | null } | null,
    restoredPlayerState?: SavedPlayerWorldState | null
  ) {
    this.ensureWorldInitialized();
    return joinPlayerCore(this.ctx, this.lifecycleHooks, profile, preferredColorIndex, restoredInventory, restoredPlayerState);
  }

  public removePlayer(playerId: string, options?: { explicitLeave?: boolean }): void {
    removePlayerCore(this.ctx, this.lifecycleHooks, playerId, options);
  }

  public handleInputState(playerId: string, moveX: number, moveY: number, angle: number, sprint?: boolean, seq?: number, dt?: number): void {
    const player = this.playersById.get(playerId);
    if (!player || player.isDead) return;
    enqueuePlayerInputState(player, moveX, moveY, angle, sprint, seq, dt);
  }

  public handleSelectSlot(playerId: string, slot: number): { ok: boolean; slot?: number } {
    const player = this.playersById.get(playerId);
    if (!player || player.isDead) return { ok: false };
    if (!Number.isInteger(slot) || slot < 0 || slot >= CONFIG.HOTBAR_SLOTS) return { ok: false };
    player.activeSlot = slot;
    clearBowStateForPlayer(player);
    return { ok: true, slot };
  }

  public addItemToSlots(slots: Array<InventorySlotItem | null>, maxSlotIndex: number, itemId: ItemId, count: number, durability?: number): number {
    return addItemToSlotsCore(slots, maxSlotIndex, itemId, count, durability);
  }

  public spawnGroundDrop(itemId: ItemId, count: number, originX: number, originY: number, targetX?: number, targetY?: number, droppedByPlayer = false, durability?: number): WorldGroundDrop {
    return spawnGroundDropCore(this.ctx, itemId, count, originX, originY, targetX, targetY, droppedByPlayer, durability);
  }

  public handleSwing(playerId: string, angle?: number, clayRollOverride?: number) { return handleSwingCore(this.ctx, playerId, angle, clayRollOverride); }
  public handleBowAction(playerId: string, action: 'start' | 'release' | 'cancel', angle?: number) { return handleBowActionCore(this.ctx, playerId, action, angle); }
  public handleFeedStructure(playerId: string, structureId: number, fuelType?: 'wood' | 'stick' | 'coal', count?: number) { return handleFeedStructureCore(this.ctx, playerId, structureId, fuelType, count); }
  public handleCookMeat(playerId: string, structureId: number, rawItemId: ItemId, cookAll = false, count?: number) { return handleCookMeatCore(this.ctx, playerId, structureId, rawItemId, cookAll, count); }
  public handleCollectCooked(playerId: string, structureId: number, cookedItemId?: ItemId) { return handleCollectCookedCore(this.ctx, playerId, structureId, cookedItemId); }
  public handleFarmHarvest(playerId: string, x: number, y: number) {
    const p = this.playersById.get(playerId);
    return p && !p.isDead ? this.dirtyIfOk(this.farmingService.handleHarvestTile(this.ctx, p, x, y)) : { ok: false };
  }
  public handleWindmillAction(playerId: string, structureId: number, action: 'load_2' | 'load_3' | 'load_all' | 'load_qty' | 'collect' | 'collect_flour' | 'set_mode_rice' | 'set_mode_flour', count?: number) { return this.farmingService.handleWindmillAction(this.ctx, playerId, structureId, action, count); }
  public handleComposterConvert(playerId: string, structureId: number, targetSeed: 'corn_seed' | 'potato_seed', convertAll = false, count?: number, action?: 'convert' | 'load' | 'collect') { return this.farmingService.handleComposterConvert(this.ctx, playerId, structureId, targetSeed, convertAll, count, action); }
  public handleToggleWallGate(playerId: string, structureId: number) { return this.dirtyIfOk(this.farmingService.handleToggleWallGate(this.ctx, playerId, structureId)); }
  public handleToggleWallDoor(playerId: string, wallId: number) { return this.dirtyIfOk(handleToggleWallDoorCore(this.ctx, playerId, wallId)); }
  public handleSitBench(playerId: string, structureId: number) { return handleSitBenchCore(this.ctx, playerId, structureId); }
  public handlePickupOrHarvest(playerId: string) { return handlePickupOrHarvestCore(this.ctx, playerId); }
  public handleDropHeldItem(playerId: string, dropAll = false, source: 'inventory' | 'chest' | 'quiver' = 'inventory', explicitSlot?: number, chestId?: number, explicitCount?: number) { const res = handleDropHeldItemCore(this.ctx, playerId, dropAll, source, explicitSlot, chestId, explicitCount); if (res.ok && source === 'chest') this.onMarkWorldDirty?.(); return res; }
  public handleMoveSlot(playerId: string, fromSource: 'inventory' | 'chest' | 'quiver' | 'cosmetic_head', fromSlot: number, toSource: 'inventory' | 'chest' | 'quiver' | 'cosmetic_head', toSlot: number, chestId?: number) { const res = handleMoveSlotCore(this.ctx, playerId, fromSource, fromSlot, toSource, toSlot, chestId); if (res.ok && (fromSource === 'chest' || toSource === 'chest')) this.onMarkWorldDirty?.(); return res; }
  public handleEquipCosmetic(playerId: string, params: { slotIndex?: number; itemId?: ItemId }) { return handleEquipCosmeticCore(this.ctx, playerId, params); }
  public handleUnequipCosmetic(playerId: string, slot: 'head' = 'head') { return handleUnequipCosmeticCore(this.ctx, playerId, slot); }
  public handleCraftItem(playerId: string, recipeItemId: ItemId, count?: number) { return handleCraftItemCore(this.ctx, playerId, recipeItemId, count); }
  public handleEquipHeldItem(playerId: string, explicitSlot?: number) { return handleEquipHeldItemCore(this.ctx, playerId, explicitSlot); }
  public handleUseOrPlaceItem(playerId: string, targetX?: number, targetY?: number, orientation?: WallOrientation, rotationQuarter?: RotationQuarter) { const res = handleUseOrPlaceItemCore(this.ctx, playerId, targetX, targetY, orientation, rotationQuarter); if (res.ok && res.action !== 'healed') this.onMarkWorldDirty?.(); return res; }
  public handleUpgradeTotem(playerId: string, totemId: number) { return this.dirtyIfOk(handleUpgradeTotemCore(this.ctx, playerId, totemId)); }
  public handleRemoveTotem(playerId: string, totemId: number) { return this.dirtyIfOk(handleRemoveTotemCore(this.ctx, playerId, totemId)); }
  public handleSaveBlueprintBuild(playerId: string) { return this.dirtyIfOk(handleSaveBlueprintBuildCore(this.ctx, playerId)); }
  public handleLoadBlueprintBuild(playerId: string, targetX: number, targetY: number, opts?: { verifiedSpireOwners?: ReadonlySet<string> }) { return this.dirtyIfOk(handleLoadBlueprintBuildCore(this.ctx, playerId, targetX, targetY, opts)); }
  public handleBlueprintPlaceBuild(playerId: string, itemId: ItemId, targetX: number, targetY: number, orientation?: WallOrientation, rotationQuarter?: RotationQuarter, placementMode?: BlueprintPlacementMode) {
    return this.dirtyIfOk(handleBlueprintPlaceBuildCore(this.ctx, playerId, itemId, targetX, targetY, orientation, rotationQuarter, placementMode));
  }
  public handleBlueprintRemoveEntity(playerId: string, targetKind: BlueprintTargetKind, targetId: number) {
    return this.dirtyIfOk(handleBlueprintRemoveEntityCore(this.ctx, playerId, targetKind, targetId));
  }
  public handleBlueprintRetrieveBoat(playerId: string) {
    return this.dirtyIfOk(handleBlueprintRetrieveBoatCore(this.ctx, playerId));
  }
  public handleBlueprintRotateEntity(playerId: string, targetKind: 'wall' | 'structure' | 'chest' | 'torch', targetId: number) {
    return this.dirtyIfOk(handleBlueprintRotateEntityCore(this.ctx, playerId, targetKind, targetId));
  }
  public handleBlueprintMoveEntity(playerId: string, targetKind: BlueprintTargetKind, targetId: number, targetX: number, targetY: number, orientation?: WallOrientation, rotationQuarter?: RotationQuarter) {
    return this.dirtyIfOk(handleBlueprintMoveEntityCore(this.ctx, playerId, targetKind, targetId, targetX, targetY, orientation, rotationQuarter));
  }
  public handleInteractBoat(playerId: string, boatId: number, action: 'ladder' | 'wheel') {
    const player = this.playersById.get(playerId);
    if (!player || player.isDead) return { ok: false, error: 'Player not available.' };
    const boat = this.placedBoats.get(boatId);
    if (!boat) return { ok: false, error: 'Boat not found.' };
    const res = this.dirtyIfOk(
      this.pirateBoatService.handleInteractBoat({
        player,
        boat,
        action,
        world: this.world,
        boats: this.placedBoats,
        playersById: this.playersById,
        placedWalls: this.placedWalls.values(),
        placedStructures: this.placedStructures.values(),
        onBoatUpdated: (b) =>
          this.onBroadcastRosterEvent?.({
            type: 'BOAT_UPDATED',
            boat: this.pirateBoatService.serializeBoat(b, this.playersById)
          }),
        onPlayerNotice: (message) => this.onSendPlayerEvent?.(player.id, { type: 'ACTION_NOTICE', message })
      })
    );
    if (res.ok && action === 'ladder') {
      syncBoatBlueprintForOwner(this.ctx, boat.tribeId, boat.ownerId);
    }
    return res;
  }

  public handleOpenChest(playerId: string, chestId: number) { return handleOpenChestCore(this.ctx, playerId, chestId); }
  public handleSetChestSign(playerId: string, chestId: number, itemId: string | null) { return handleSetChestSignCore(this.ctx, playerId, chestId, itemId); }
  public handleUndergroundPortal(playerId: string, action: UndergroundPortalAction, portalId?: number) {
    return handleUndergroundPortalCore(this.ctx, playerId, action, portalId);
  }
  public handleRespawn(playerId: string) { return handleRespawnCore(this.ctx, playerId); }
  public handleSetRespawnTent(playerId: string, structureId: number) { return handleSetRespawnTentCore(this.ctx, playerId, structureId); }
  public handleCreateTribe(playerId: string, name: string, tag: string, visibility: 'public' | 'private' = 'public') {
    return this.dirtyIfOk(handleCreateTribeCore(this.ctx, playerId, name, tag, visibility));
  }
  public handleRenameTribe(actorId: string, name: string, tag: string) {
    return this.dirtyIfOk(handleRenameTribeCore(this.ctx, actorId, name, tag));
  }
  public handleSetTribeVisibility(leaderId: string, visibility: 'public' | 'private') {
    return this.dirtyIfOk(handleSetTribeVisibilityCore(this.ctx, leaderId, visibility));
  }
  public handleSetTribeMemberRoles(actorId: string, updates: ReadonlyArray<{ targetPlayerId: string; role: TribeRole }>) {
    return this.dirtyIfOk(handleSetTribeMemberRolesCore(this.ctx, actorId, updates));
  }
  public handleSetTribeBuildPermission(leaderId: string, targetPlayerId: string, allowed: boolean) {
    return this.dirtyIfOk(handleSetTribeBuildPermissionCore(this.ctx, leaderId, targetPlayerId, allowed));
  }
  public handleJoinTribe(playerId: string, tribeId: string) { return this.dirtyIfOk(handleJoinTribeCore(this.ctx, playerId, tribeId)); }
  public handleRespondTribeRequest(leaderId: string, targetPlayerId: string, accept: boolean) {
    return this.dirtyIfOk(handleRespondTribeRequestCore(this.ctx, leaderId, targetPlayerId, accept));
  }
  public handleLeaveTribe(playerId: string) { return handleLeaveTribeCore(this.ctx, playerId); }
  public handleRespondTribeLeave(actorId: string, targetPlayerId: string, accept: boolean) {
    return this.dirtyIfOk(handleRespondTribeLeaveCore(this.ctx, actorId, targetPlayerId, accept));
  }
  public handleDisbandTribe(playerId: string) { return handleDisbandTribeCore(this.ctx, playerId); }
  public handleKickTribeMember(leaderId: string, targetPlayerId: string) { return this.dirtyIfOk(handleKickTribeMemberCore(this.ctx, leaderId, targetPlayerId)); }
  public handleChatMessage(playerId: string, rawText: string) { return handleChatMessageCore(this.ctx, playerId, rawText); }

  public sweepOfflineBases(now: number = Date.now()): boolean {
    const a = sweepExpiredOfflineBasesCore(this.ctx, this.offlineSoloOwners, CONFIG.OFFLINE_BASE_GRACE_MS, now);
    const b = stepDormantTotemsAndCollapseZonesCore(this.ctx, now);
    return a || b;
  }

  public getPerfTelemetry(): { tickAvgMs: number; tickMaxMs: number } {
    return { tickAvgMs: Math.round(this.perfTickAvgMs * 100) / 100, tickMaxMs: Math.round(this.perfTickMaxMs * 100) / 100 };
  }

  private getCurrentDayPhase(): DayPhaseName {
    const tickInDay = Math.floor(this.tickAccumulator) % CONFIG.DAY_CYCLE_TICKS;
    if (tickInDay >= CONFIG.NIGHT_END_TICK) return 'SUNRISE';
    if (tickInDay >= CONFIG.SUNSET_END_TICK) return 'NIGHTTIME';
    if (tickInDay >= CONFIG.DAYTIME_END_TICK) return 'SUNSET';
    return 'DAYTIME';
  }

  public stepSimulation(fixedDtSeconds?: number): void {
    if (!this.world.isGenerated) return;
    const stepStartedAt = performance.now();
    const now = Date.now();
    const dt = typeof fixedDtSeconds === 'number'
      ? fixedDtSeconds
      : Math.min(0.1, Math.max(0.005, (now - this.lastTickTime) / 1000));
    this.lastTickTime = now;
    this.serverTick = (this.serverTick + 1) >>> 0;

    if (this.serverTick % 100 === 0) this.sweepOfflineBases(now);

    if (this.playersById.size === 0) {
      let hasActiveDormantOrCollapse = false;
      for (const t of this.placedTotems.values()) {
        if (t.dormantExpiresAt && now < t.dormantExpiresAt) { hasActiveDormantOrCollapse = true; break; }
      }
      if (!hasActiveDormantOrCollapse) {
        for (const z of this.brokenTotemZones.values()) {
          if (now < z.expiresAt) { hasActiveDormantOrCollapse = true; break; }
        }
      }
      const hasDirtyWorldState =
        this.dayNumber > 1 || this.tickAccumulator > 0 || this.placedTotems.size > 0 ||
        this.brokenTotemZones.size > 0 || this.placedWalls.size > 0 || this.placedStructures.size > 0 ||
        this.placedChests.size > 0 || this.placedTorches.size > 0 || this.placedBoats.size > 0 ||
        this.placedTanks.size > 0 || this.placedVipers.size > 0 || this.placedObsidianSpires.size > 0 || this.farmingService.tiles.size > 0 || this.placedFloorTiles.size > 0 ||
        this.hasNonSeashellGroundDrops();
      if (
        this.emptySince !== null && now - this.emptySince >= CONFIG.EMPTY_RESET_GRACE_MS &&
        !hasActiveDormantOrCollapse &&
        !this.tribeManager.hasGraceProtectedOfflineTribes(now, CONFIG.DORMANT_TOTEM_DURATION_MS) &&
        this.offlineSoloOwners.size === 0
      ) {
        if (hasDirtyWorldState) this.resetWorldToDayOne();
        else this.emptySince = null;
      }
      return;
    }

    const prevPhase = this.getCurrentDayPhase();
    const prevDay = this.dayNumber;
    this.tickAccumulator += dt * CONFIG.TICK_RATE_HZ;
    while (this.tickAccumulator >= CONFIG.DAY_CYCLE_TICKS) {
      this.tickAccumulator -= CONFIG.DAY_CYCLE_TICKS;
      this.dayNumber += 1;
      this.spawnDailySeashells(); this.farmingService.onNewDayDawn(this.ctx, this.dayNumber - 1, this.dayNumber, now); this.npcTribeService.onNewDayDawn(this.ctx, this.dayNumber, now); this.undergroundService.onNewDayDawn(this.ctx, this.dayNumber, now);
    }
    const currPhase = this.getCurrentDayPhase();
    if (currPhase !== prevPhase || this.dayNumber !== prevDay || now - this.lastDaySyncBroadcastAt >= 10000) {
      this.lastDaySyncBroadcastAt = now;
      this.onBroadcastRosterEvent?.({ type: 'DAY_CYCLE_SYNC', dayCycle: this.getDayCycleSnapshot() });
    }

    if (this.serverTick >= 40 && !this.npcTribeService.hasRolledInitialSpawns) this.npcTribeService.rollDailyNpcTribeSpawns(this.ctx, this.dayNumber, now);
    stepPlayersAndWorldCore(this.ctx, dt, now, this.serverTick, Boolean(this.onSendPlayerEvent), currPhase);
    stepPolearmPowers(this.ctx, now);

    if (this.serverTick % 20 === 0) checkpointDirtyPlayerInventories(this.ctx, this.onPersistPlayerInventory, now);
    if (now - this.lastLeaderboardSyncAt >= CONFIG.LEADERBOARD_SYNC_INTERVAL_MS) {
      this.lastLeaderboardSyncAt = now;
      this.onBroadcastRosterEvent?.({ type: 'LEADERBOARD_SYNC', entries: this.getLeaderboardEntries() });
    }

    if (this.onBroadcastBinarySnapshot) {
      const emptyAnimalFrame = Buffer.from([2, 0, this.serverTick & 0xff, (this.serverTick >> 8) & 0xff]);
      const emptyNpcFrame = Buffer.from([4, 0, this.serverTick & 0xff, (this.serverTick >> 8) & 0xff]);
      for (const viewer of this.playersById.values()) {
        const nearby = this.spatialGrid.queryNearbyInto(viewer.x, viewer.y, CONFIG.AOI_RADIUS, this.nearbyPlayersScratch);
        this.onBroadcastBinarySnapshot(viewer.id, this.encodeBinarySnapshot(viewer, nearby, now));
        const isUnderground = viewer.worldLayer === 'cave' || viewer.worldLayer === 'mineshaft';
        this.onBroadcastBinarySnapshot(viewer.id, isUnderground ? emptyAnimalFrame : this.animalService.encodeBinaryAnimalSnapshot(viewer.x, viewer.y, this.serverTick, now));
        this.onBroadcastBinarySnapshot(viewer.id, isUnderground ? emptyNpcFrame : this.npcTribeService.encodeBinaryNpcSnapshot(viewer.x, viewer.y, this.serverTick, now));
      }
    }
    const elapsedMs = performance.now() - stepStartedAt;
    this.perfTickAvgMs = this.perfTickAvgMs === 0 ? elapsedMs : this.perfTickAvgMs * 0.92 + elapsedMs * 0.08;
    if (now - this.perfWindowResetAt >= 30_000) { this.perfWindowResetAt = now; this.perfTickMaxMs = elapsedMs; }
    else if (elapsedMs > this.perfTickMaxMs) this.perfTickMaxMs = elapsedMs;
  }

  public encodeBinarySnapshot(viewer: ActiveWorldPlayer, nearby: ReadonlyArray<ActiveWorldPlayer>, now: number = Date.now()): Buffer {
    return encodePlayerBinarySnapshot(this.serverTick, viewer, nearby, now);
  }

  public getRoomContext(): WorldRoomContext { return this.ctx; }
  public handleToggleAdminPolearm(playerId: string, active?: boolean) {
    return handleToggleAdminPolearmCore(this.ctx, playerId, active);
  }
  public handleAdminSlashCommand(
    playerId: string, rawText: string, authService: TribeRushAuthService,
    forceDisconnectPlayer?: ForceDisconnectPlayerFn, now?: number
  ) {
    return handleAdminSlashCommandCore({
      ctx: this.ctx, playerId, rawText, authService, forceDisconnectPlayer,
      removePlayerFromWorld: (tid) => this.removePlayer(tid), now
    });
  }
}
