import fs from 'fs';
import path from 'path';
import { CONFIG } from '../config/index.js';
import type {
  ActiveWorldPlayer, BlueprintStoredBuilds, ItemId, SavedBaseBlueprintSlot, SavedBlueprintRoofAgeItem,
  WorldFarmlandTile, WorldFloorTile, WorldPlacedChest, WorldPlacedObsidianSpire, WorldPlacedStructure,
  WorldPlacedTorch, WorldPlacedTotem, WorldPlacedWall
} from '../models/types.js';
import type { TotemService } from './TotemService.js';
import { StoredBuildHpVault, type StoredBuildHpMap } from './StoredBuildHpVault.js';

export interface BlueprintSlotSummary {
  hasSavedBuild: boolean;
  totemLevel: number;
  sizeTiles: number;
  wallCount: number;
  hutCount: number;
  watchtowerCount: number;
  campfireCount: number;
  cookingPotCount?: number;
  chestCount: number;
  torchCount: number;
  savedAt: number;
  deployCooldownRemainingMs: number;
  storedBuilds: BlueprintStoredBuilds;
  canLoadBaseNow: boolean;
  totemAvailableToCraft: boolean;
  loadedBoatsCount?: number;
  emptyLoadedBoatsCount?: number;
  occupiedLoadedBoatsCount?: number;
  boatRetrieveCooldownRemainingMs?: number;
  maxBoatsPerTribe?: number;
}

interface PersistedBlueprintPayload {
  slots: Record<string, SavedBaseBlueprintSlot>;
  lastDeployAt: Record<string, number>;
  lastBoatRetrieveAt?: Record<string, number>;
  storedBuilds?: Record<string, BlueprintStoredBuilds>;
  storedBuildHps?: Record<string, StoredBuildHpMap>;
}

const ALLOWED_STORED_BUILD_IDS = new Set<string>([
  'tribe_totem', 'pole_banner',
  'wooden_wall', 'wooden_wall_1x1', 'stone_wall', 'stone_wall_1x1', 'wall_gate',
  'build_wall_2x2', 'build_wall_1x1', 'wall_door_2x2', 'wall_door', 'townhall_pillar',
  'campfire', 'cooking_pot', 'furnace', 'wooden_chest', 'storage_barrel', 'torch',
  'bench_chair', 'survival_tent', 'wooden_tile', 'stone_tile',
  'windmill', 'composter', 'water_wheel', 'well_water', 'watchtower', 'dock_hut', 'pirate_boat'
]);

export function sanitizeStoredBuilds(raw: unknown): BlueprintStoredBuilds {
  const clean: BlueprintStoredBuilds = {};
  if (!raw || typeof raw !== 'object') return clean;
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!ALLOWED_STORED_BUILD_IDS.has(key)) continue;
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      clean[key] = Math.min(200, Math.floor(val));
    }
  }
  return clean;
}

export class BlueprintService {
  private readonly slotsByOwnerId = new Map<string, SavedBaseBlueprintSlot>();
  private readonly lastDeployAtByOwnerId = new Map<string, number>();
  private readonly lastBoatRetrieveAtByOwnerId = new Map<string, number>();
  private readonly storedBuildsByOwnerId = new Map<string, BlueprintStoredBuilds>();
  private readonly storedHpVault = new StoredBuildHpVault();
  private readonly storageFilePath: string | null;
  private diskWriteTimer: ReturnType<typeof setTimeout> | null = null;
  private diskDirty = false;
  private diskWriteChain: Promise<void> = Promise.resolve();
  public onPersistOwnerState:
    | ((
        ownerId: string,
        slot: SavedBaseBlueprintSlot | null,
        lastDeployAt: number,
        storedBuilds: BlueprintStoredBuilds
      ) => void)
    | null = null;
  public onMarkTribeVaultDirty: (() => void) | null = null;

  private notifyVaultChanged(vaultKey: string): void {
    this.persistToDisk();
    if (vaultKey.startsWith('trb_') || vaultKey.startsWith('tribe-')) {
      this.onMarkTribeVaultDirty?.();
      return;
    }
    this.onPersistOwnerState?.(
      vaultKey,
      this.slotsByOwnerId.get(vaultKey) || null,
      this.getLastDeployTimestamp(vaultKey),
      this.getStoredBuilds(vaultKey)
    );
  }

  /** Moves any legacy personal Host blueprint save & stored builds into the Tribe Totem Vault. */
  public migrateLegacyOwnerToTribe(ownerId: string, tribeId: string): boolean {
    if (!ownerId || !tribeId || ownerId === tribeId) return false;
    const legacySlot = this.slotsByOwnerId.get(ownerId) || null;
    const legacyBuilds = this.storedBuildsByOwnerId.get(ownerId);
    const hasLegacyBuilds = Boolean(legacyBuilds && Object.keys(legacyBuilds).length > 0);
    if (!legacySlot && !hasLegacyBuilds) return false;

    if (legacySlot && !this.slotsByOwnerId.has(tribeId)) {
      this.slotsByOwnerId.set(tribeId, {
        ...legacySlot,
        tribeId
      });
    }
    if (hasLegacyBuilds && legacyBuilds) {
      const target = this.storedBuildsByOwnerId.get(tribeId) || {};
      for (const [itemId, count] of Object.entries(legacyBuilds)) {
        if (!ALLOWED_STORED_BUILD_IDS.has(itemId) || count <= 0) continue;
        const cap = itemId === 'pirate_boat' ? CONFIG.MAX_PIRATE_BOATS_PER_TRIBE : 999999;
        target[itemId] = Math.min(cap, (target[itemId] || 0) + Math.floor(count));
      }
      if (Object.keys(target).length > 0) {
        this.storedBuildsByOwnerId.set(tribeId, target);
      }
      this.storedHpVault.migrateOwner(ownerId, tribeId, target);
    }

    this.slotsByOwnerId.delete(ownerId);
    this.storedBuildsByOwnerId.delete(ownerId);
    this.lastDeployAtByOwnerId.delete(ownerId);
    this.persistToDisk();
    this.onPersistOwnerState?.(ownerId, null, 0, {});
    this.onMarkTribeVaultDirty?.();
    return true;
  }

  constructor(storageFilePath: string | null = null) {
    this.storageFilePath = storageFilePath;
    if (this.storageFilePath) {
      this.loadFromDisk();
    }
  }

  /** Hydrates a player's saved Blueprint slot, stored removed builds, and deploy cooldown from Supabase. */
  public hydrateOwnerState(
    ownerId: string,
    slot: SavedBaseBlueprintSlot | null,
    lastDeployAt: number,
    storedBuilds?: BlueprintStoredBuilds | null
  ): void {
    if (slot && typeof slot.totemLevel === 'number') {
      this.slotsByOwnerId.set(ownerId, {
        ...slot,
        totemLevel: 1,
        sizeTiles: CONFIG.TOTEM_SIZE_TILES
      });
    }
    if (typeof lastDeployAt === 'number' && Number.isFinite(lastDeployAt) && lastDeployAt > 0) {
      const existing = this.lastDeployAtByOwnerId.get(ownerId) || 0;
      if (lastDeployAt > existing) {
        this.lastDeployAtByOwnerId.set(ownerId, lastDeployAt);
      }
    }
    if (storedBuilds && typeof storedBuilds === 'object') {
      const clean = sanitizeStoredBuilds(storedBuilds);
      if (Object.keys(clean).length > 0) {
        this.storedBuildsByOwnerId.set(ownerId, clean);
        this.storedHpVault.trimToCounts(ownerId, clean);
      }
    }
  }

  public getLastDeployTimestamp(ownerId: string): number {
    return this.lastDeployAtByOwnerId.get(ownerId) || 0;
  }

  public getStoredBuilds(ownerId: string): BlueprintStoredBuilds {
    const map = this.storedBuildsByOwnerId.get(ownerId);
    return map ? { ...map } : {};
  }
  public getStoredBuildCount(ownerId: string, itemId: string): number {
    return this.storedBuildsByOwnerId.get(ownerId)?.[itemId] || 0;
  }
  public exportAllStoredBuildHps(): Record<string, StoredBuildHpMap> {
    return this.storedHpVault.serializeAll();
  }
  public hydrateAllStoredBuildHps(raw: Record<string, StoredBuildHpMap> | undefined): void {
    if (!raw || typeof raw !== 'object') return;
    for (const [ownerId, hps] of Object.entries(raw)) {
      const counts = this.storedBuildsByOwnerId.get(ownerId);
      if (counts) this.storedHpVault.hydrateOwner(ownerId, hps, ALLOWED_STORED_BUILD_IDS, counts);
    }
  }

  public addStoredBuild(ownerId: string, itemId: string, delta = 1, damagedHp?: { hp: number; maxHp: number }): number {
    if (!ALLOWED_STORED_BUILD_IDS.has(itemId) || delta <= 0) return 0;
    const current = this.storedBuildsByOwnerId.get(ownerId) || {};
    const cap = itemId === 'pirate_boat' ? CONFIG.MAX_PIRATE_BOATS_PER_TRIBE : 999999;
    const nextCount = Math.min(cap, (current[itemId] || 0) + Math.floor(delta));
    current[itemId] = nextCount;
    this.storedBuildsByOwnerId.set(ownerId, current);
    if (damagedHp) this.storedHpVault.recordDamaged(ownerId, itemId, damagedHp.hp, damagedHp.maxHp, nextCount);
    this.notifyVaultChanged(ownerId);
    return nextCount;
  }

  public consumeStoredBuildWithHp(ownerId: string, itemId: string): { ok: boolean; initialHp?: number } {
    const current = this.storedBuildsByOwnerId.get(ownerId);
    if (!current || !current[itemId] || current[itemId] <= 0) return { ok: false };
    current[itemId] -= 1;
    const remaining = current[itemId];
    if (remaining <= 0) delete current[itemId];
    if (Object.keys(current).length === 0) this.storedBuildsByOwnerId.delete(ownerId);
    const initialHp = this.storedHpVault.popDamaged(ownerId, itemId, remaining);
    this.notifyVaultChanged(ownerId);
    return { ok: true, initialHp };
  }

  public consumeStoredBuild(ownerId: string, itemId: string): boolean {
    return this.consumeStoredBuildWithHp(ownerId, itemId).ok;
  }

  private loadFromDisk(): void {
    if (!this.storageFilePath) return;
    try {
      if (!fs.existsSync(this.storageFilePath)) return;
      const raw = fs.readFileSync(this.storageFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedBlueprintPayload>;
      if (parsed.slots && typeof parsed.slots === 'object') {
        for (const [ownerId, slot] of Object.entries(parsed.slots)) {
          if (slot && typeof slot.totemLevel === 'number') {
            this.slotsByOwnerId.set(ownerId, {
              ...slot,
              totemLevel: 1,
              sizeTiles: CONFIG.TOTEM_SIZE_TILES
            });
          }
        }
      }
      if (parsed.lastDeployAt && typeof parsed.lastDeployAt === 'object') {
        for (const [ownerId, ts] of Object.entries(parsed.lastDeployAt)) {
          if (typeof ts === 'number' && Number.isFinite(ts)) {
            this.lastDeployAtByOwnerId.set(ownerId, ts);
          }
        }
      }
      if (parsed.lastBoatRetrieveAt && typeof parsed.lastBoatRetrieveAt === 'object') {
        for (const [ownerId, ts] of Object.entries(parsed.lastBoatRetrieveAt)) {
          if (typeof ts === 'number' && Number.isFinite(ts)) {
            this.lastBoatRetrieveAtByOwnerId.set(ownerId, ts);
          }
        }
      }
      if (parsed.storedBuilds && typeof parsed.storedBuilds === 'object') {
        for (const [ownerId, builds] of Object.entries(parsed.storedBuilds)) {
          const clean = sanitizeStoredBuilds(builds);
          if (Object.keys(clean).length > 0) {
            this.storedBuildsByOwnerId.set(ownerId, clean);
            const rawHps = parsed.storedBuildHps?.[ownerId];
            if (rawHps) this.storedHpVault.hydrateOwner(ownerId, rawHps, ALLOWED_STORED_BUILD_IDS, clean);
          }
        }
      }
    } catch {
      // Non-fatal: start fresh if file is unreadable
    }
  }

  private buildSerializedDiskPayload(): string {
    const payload: PersistedBlueprintPayload = {
      slots: Object.fromEntries(this.slotsByOwnerId.entries()),
      lastDeployAt: Object.fromEntries(this.lastDeployAtByOwnerId.entries()),
      lastBoatRetrieveAt: Object.fromEntries(this.lastBoatRetrieveAtByOwnerId.entries()),
      storedBuilds: Object.fromEntries(this.storedBuildsByOwnerId.entries()),
      storedBuildHps: this.storedHpVault.serializeAll()
    };
    return JSON.stringify(payload);
  }

  /** Non-blocking debounced async disk persistence so live 20Hz ticks never stall on fs sync calls. */
  private persistToDisk(): void {
    if (!this.storageFilePath) return;
    this.diskDirty = true;
    if (this.diskWriteTimer) return;
    this.diskWriteTimer = setTimeout(() => {
      this.diskWriteTimer = null;
      void this.flushPendingDiskWrite();
    }, 2000);
    this.diskWriteTimer.unref?.();
  }

  public async flushPendingDiskWrite(): Promise<void> {
    if (!this.storageFilePath) return;
    if (this.diskWriteTimer) {
      clearTimeout(this.diskWriteTimer);
      this.diskWriteTimer = null;
    }
    if (!this.diskDirty) {
      await this.diskWriteChain;
      return;
    }
    this.diskDirty = false;
    const filePath = this.storageFilePath;
    const serialized = this.buildSerializedDiskPayload();
    const task = this.diskWriteChain
      .catch(() => {})
      .then(async () => {
        try {
          const dir = path.dirname(filePath);
          await fs.promises.mkdir(dir, { recursive: true });
          const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
          await fs.promises.writeFile(tmpPath, serialized, 'utf8');
          await fs.promises.rename(tmpPath, filePath);
        } catch {
          // Ignore disk persistence errors
        }
      });
    this.diskWriteChain = task;
    await task;
  }

  public flushPendingDiskWriteSync(): void {
    if (!this.storageFilePath) return;
    if (this.diskWriteTimer) {
      clearTimeout(this.diskWriteTimer);
      this.diskWriteTimer = null;
    }
    if (!this.diskDirty) return;
    this.diskDirty = false;
    try {
      const dir = path.dirname(this.storageFilePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const tmpPath = `${this.storageFilePath}.tmp`;
      fs.writeFileSync(tmpPath, this.buildSerializedDiskPayload(), 'utf8');
      fs.renameSync(tmpPath, this.storageFilePath);
    } catch {
      // Ignore disk persistence errors
    }
  }

  public getSlot(ownerId: string): SavedBaseBlueprintSlot | null {
    return this.slotsByOwnerId.get(ownerId) || null;
  }

  public getDeployCooldownRemainingMs(ownerId: string, now = Date.now()): number {
    const last = this.lastDeployAtByOwnerId.get(ownerId) || 0;
    if (last <= 0) return 0;
    return Math.max(0, last + CONFIG.BLUEPRINT_DEPLOY_COOLDOWN_MS - now);
  }

  public recordDeployTimestamp(ownerId: string, now = Date.now(), silent = false): void {
    this.lastDeployAtByOwnerId.set(ownerId, now);
    if (!silent) this.notifyVaultChanged(ownerId);
  }

  public getBoatRetrieveCooldownRemainingMs(ownerId: string, now = Date.now()): number {
    const last = this.lastBoatRetrieveAtByOwnerId.get(ownerId) || 0;
    if (last <= 0) return 0;
    return Math.max(0, last + CONFIG.BOAT_RETRIEVE_COOLDOWN_MS - now);
  }

  public recordBoatRetrieveTimestamp(ownerId: string, now = Date.now()): void {
    this.lastBoatRetrieveAtByOwnerId.set(ownerId, now);
    this.persistToDisk();
  }

  public clearAll(): void {
    this.slotsByOwnerId.clear();
    this.lastDeployAtByOwnerId.clear();
    this.lastBoatRetrieveAtByOwnerId.clear();
    this.storedBuildsByOwnerId.clear();
    this.storedHpVault.clear();
    this.persistToDisk();
  }

  public clearSlot(ownerId: string): void {
    if (this.slotsByOwnerId.delete(ownerId)) {
      this.notifyVaultChanged(ownerId);
    }
  }

  public getSummary(
    player: ActiveWorldPlayer,
    now = Date.now(),
    opts?: {
      vaultKey?: string;
      canBuildOrLoad?: boolean;
      hasStandingOrDormantTotem?: boolean;
      hasTotemItemInInv?: boolean;
      hasActiveCollapseZone?: boolean;
      loadedBoatsCount?: number;
      emptyLoadedBoatsCount?: number;
      occupiedLoadedBoatsCount?: number;
    }
  ): BlueprintSlotSummary {
    const key = opts?.vaultKey || player.tribeId || player.id;
    const slot = this.slotsByOwnerId.get(key);
    const cooldownRem = this.getDeployCooldownRemainingMs(key, now);
    const boatRetrieveRem = this.getBoatRetrieveCooldownRemainingMs(key, now);
    const storedBuilds = player.tribeId ? this.getStoredBuilds(player.tribeId) : this.getStoredBuilds(player.id);
    const hasStanding = Boolean(opts?.hasStandingOrDormantTotem);
    const hasInvTotem = Boolean(opts?.hasTotemItemInInv);
    const hasCollapse = Boolean(opts?.hasActiveCollapseZone);
    const canBuild = opts?.canBuildOrLoad !== false;
    const loadedBoatsCount = opts?.loadedBoatsCount ?? 0;
    const emptyLoadedBoatsCount = opts?.emptyLoadedBoatsCount ?? 0;
    const occupiedLoadedBoatsCount = opts?.occupiedLoadedBoatsCount ?? 0;

    const totemAvailableToCraft = hasCollapse
      ? canBuild && !hasStanding && !hasInvTotem && !(storedBuilds.tribe_totem > 0)
      : canBuild && !slot && !hasStanding && !hasInvTotem && !(storedBuilds.tribe_totem > 0);

    const canLoadBaseNow = Boolean(
      canBuild && slot && !hasStanding && !hasCollapse
    );

    if (!slot) {
      return {
        hasSavedBuild: false,
        totemLevel: 0,
        sizeTiles: 0,
        wallCount: 0,
        hutCount: 0,
        watchtowerCount: 0,
        campfireCount: 0,
        cookingPotCount: 0,
        chestCount: 0,
        torchCount: 0,
        savedAt: 0,
        deployCooldownRemainingMs: cooldownRem,
        storedBuilds,
        canLoadBaseNow: false,
        totemAvailableToCraft,
        loadedBoatsCount,
        emptyLoadedBoatsCount,
        occupiedLoadedBoatsCount,
        boatRetrieveCooldownRemainingMs: boatRetrieveRem,
        maxBoatsPerTribe: CONFIG.MAX_PIRATE_BOATS_PER_TRIBE
      };
    }

    let hutCount = 0;
    let watchtowerCount = 0;
    let campfireCount = 0;
    let cookingPotCount = 0;
    for (const s of slot.structures) {
      if (s.kind === 'townhall_pillar') hutCount++;
      else if (s.kind === 'watchtower') watchtowerCount++;
      else if (s.kind === 'campfire') campfireCount++;
      else if (s.kind === 'cooking_pot') cookingPotCount++;
    }

    return {
      hasSavedBuild: true,
      totemLevel: 1,
      sizeTiles: CONFIG.TOTEM_SIZE_TILES,
      wallCount: slot.walls.length,
      hutCount,
      watchtowerCount,
      campfireCount,
      cookingPotCount,
      chestCount: slot.chests.length,
      torchCount: slot.torches.length,
      savedAt: slot.savedAt,
      deployCooldownRemainingMs: cooldownRem,
      storedBuilds,
      canLoadBaseNow,
      totemAvailableToCraft,
      loadedBoatsCount,
      emptyLoadedBoatsCount,
      occupiedLoadedBoatsCount,
      boatRetrieveCooldownRemainingMs: boatRetrieveRem,
      maxBoatsPerTribe: CONFIG.MAX_PIRATE_BOATS_PER_TRIBE
    };
  }

  /** Verifies player is allowed to pack up their live Tribe Totem + builds. */
  public validatePackUp(params: {
    player: ActiveWorldPlayer;
    tribeLeaderId: string;
    totem: WorldPlacedTotem;
    totemService: TotemService;
    allPlayers: Iterable<ActiveWorldPlayer>;
    walls: Iterable<WorldPlacedWall>;
    structures: Iterable<WorldPlacedStructure>;
    chests: Iterable<WorldPlacedChest>;
    torches: Iterable<WorldPlacedTorch>;
    now: number;
  }): {
    ok: boolean;
    reason?: string;
    capturedWalls?: WorldPlacedWall[];
    capturedStructures?: WorldPlacedStructure[];
    capturedChests?: WorldPlacedChest[];
    capturedTorches?: WorldPlacedTorch[];
  } {
    const { player, tribeLeaderId, totem, totemService, allPlayers, now } = params;

    if (player.id !== tribeLeaderId) {
      return { ok: false, reason: 'Only the Tribe Leader can save and pack the Tribe base.' };
    }
    if (now < player.combatUntil) {
      return { ok: false, reason: 'Cannot save base while in Combat Mode.' };
    }
    if (totem.lastDamagedAt > 0 && now - totem.lastDamagedAt < CONFIG.BLUEPRINT_RAID_LOCK_MS) {
      return {
        ok: false,
        reason: 'Raid Lock active: Tribe Totem took damage within the last 60s.'
      };
    }

    const bounds = totemService.getTotemBounds(totem);
    const safeRadius = CONFIG.BLUEPRINT_ENEMY_SAFE_RADIUS;

    for (const other of allPlayers) {
      if (other.isDead) continue;
      if (other.tribeId === totem.tribeId) {
        if (now < other.combatUntil) {
          return {
            ok: false,
            reason: 'Cannot pack base while a Tribemate is in Combat Mode.'
          };
        }
        continue;
      }
      // Enemy proximity check against Totem territory bounds
      const nearestX = Math.max(bounds.minX, Math.min(other.x, bounds.maxX));
      const nearestY = Math.max(bounds.minY, Math.min(other.y, bounds.maxY));
      const dist = Math.hypot(other.x - nearestX, other.y - nearestY);
      if (dist < safeRadius) {
        return {
          ok: false,
          reason: 'Cannot pack base while enemy players are nearby.'
        };
      }
    }

    const capturedWalls: WorldPlacedWall[] = [];
    for (const w of params.walls) {
      if (w.tribeId !== totem.tribeId) continue;
      if (!totemService.isPointInsideTotem(totem, w.x, w.y, -2)) continue;
      if (w.lastDamagedAt > 0 && now - w.lastDamagedAt < CONFIG.BLUEPRINT_RAID_LOCK_MS) {
        return {
          ok: false,
          reason: 'Raid Lock active: a Tribe Wall took damage within the last 60s.'
        };
      }
      capturedWalls.push(w);
    }

    const capturedStructures: WorldPlacedStructure[] = [];
    for (const s of params.structures) {
      if (s.tribeId !== totem.tribeId) continue;
      if (!totemService.isPointInsideTotem(totem, s.x, s.y, -2)) continue;
      if (s.lastDamagedAt > 0 && now - s.lastDamagedAt < CONFIG.BLUEPRINT_RAID_LOCK_MS) {
        return {
          ok: false,
          reason: 'Raid Lock active: a Tribe structure took damage within the last 60s.'
        };
      }
      capturedStructures.push(s);
    }

    const capturedChests: WorldPlacedChest[] = [];
    for (const c of params.chests) {
      if (c.ownerTribeId !== totem.tribeId && c.ownerId !== player.id) continue;
      if (!totemService.isPointInsideTotem(totem, c.x, c.y, -2)) continue;
      capturedChests.push(c);
    }

    const capturedTorches: WorldPlacedTorch[] = [];
    for (const t of params.torches) {
      if (t.ownerTribeId !== totem.tribeId && t.ownerId !== player.id) continue;
      if (!totemService.isPointInsideTotem(totem, t.x, t.y, -2)) continue;
      capturedTorches.push(t);
    }

    return {
      ok: true,
      capturedWalls,
      capturedStructures,
      capturedChests,
      capturedTorches
    };
  }

  public saveSlot(params: {
    ownerId: string;
    totem: WorldPlacedTotem;
    walls: WorldPlacedWall[];
    structures: WorldPlacedStructure[];
    chests: WorldPlacedChest[];
    torches: WorldPlacedTorch[];
    farmland?: WorldFarmlandTile[];
    floorTiles?: WorldFloorTile[];
    obsidianSpires?: WorldPlacedObsidianSpire[];
    roofAges?: SavedBlueprintRoofAgeItem[];
    now: number;
  }): SavedBaseBlueprintSlot {
    const { ownerId, totem, walls, structures, chests, torches, farmland, floorTiles, obsidianSpires, roofAges, now } = params;
    const anchorX = typeof totem.claimX === 'number' ? totem.claimX : totem.x;
    const anchorY = typeof totem.claimY === 'number' ? totem.claimY : totem.y;
    const slot: SavedBaseBlueprintSlot = {
      ownerId,
      ...(totem.tribeId ? { tribeId: totem.tribeId } : {}),
      totemLevel: 1,
      sizeTiles: CONFIG.TOTEM_SIZE_TILES,
      totemDx: totem.x - anchorX,
      totemDy: totem.y - anchorY,
      ...(totem.hp < totem.maxHp ? { totemHp: Math.max(1, Math.round(totem.hp)) } : {}),
      huntCounts: { ...totem.huntCounts },
      walls: walls.map((w) => ({
        dx: w.x - anchorX,
        dy: w.y - anchorY,
        orientation: w.orientation,
        ...(w.wallTier && w.wallTier !== 'wood' ? { wallTier: w.wallTier } : {}),
        ...(w.length !== CONFIG.WALL_LENGTH ? { length: w.length } : {}),
        ...(w.doorOpen ? { doorOpen: true } : {}),
        ...(typeof w.hpRatio === 'number' && w.hpRatio < 1 ? { hpRatio: Math.max(0.01, Math.min(1, w.hpRatio)) } : {}),
        ...(w.hp < w.maxHp ? { hp: Math.max(1, Math.round(w.hp)) } : {})
      })),
      structures: structures.map((s) => ({
        kind: s.kind,
        dx: s.x - anchorX,
        dy: s.y - anchorY,
        rotationQuarter: s.rotationQuarter,
        ...(s.hp < s.maxHp ? { hp: Math.max(1, Math.round(s.hp)) } : {})
      })),
      chests: chests.map((c) => {
        const sparseItems: Array<[number, ItemId, number] | [number, ItemId, number, number]> = [];
        for (let idx = 0; idx < c.slots.length; idx++) {
          const item = c.slots[idx];
          if (item && item.count > 0 && item.itemId !== 'tribe_totem') {
            if (typeof item.durability === 'number' && Number.isFinite(item.durability)) {
              sparseItems.push([idx, item.itemId, Math.floor(item.count), Math.floor(item.durability)]);
            } else {
              sparseItems.push([idx, item.itemId, Math.floor(item.count)]);
            }
          }
        }
        return {
          dx: c.x - anchorX,
          dy: c.y - anchorY,
          ...(c.variant ? { variant: c.variant } : {}),
          ...(typeof c.rotationQuarter === 'number' ? { rotationQuarter: c.rotationQuarter } : {}),
          ...(c.signItemId ? { signItemId: c.signItemId } : {}),
          ...(sparseItems.length > 0 ? { items: sparseItems } : {})
        };
      }),
      torches: torches.map((t) => ({
        dx: t.x - anchorX,
        dy: t.y - anchorY,
        ...(t.orientation ? { orientation: t.orientation } : {})
      })),
      ...(farmland && farmland.length > 0
        ? {
            farmland: farmland.map((f) => ({
              dx: f.gx - anchorX,
              dy: f.gy - anchorY,
              cropType: f.cropType,
              stage: f.stage,
              stageProgressMs: Math.max(0, Math.round(f.stageProgressMs || 0)),
              ...(typeof f.daysGrown === 'number' && f.daysGrown > 0 ? { daysGrown: Math.floor(f.daysGrown) } : {}),
              wateredRemainingMs: Math.max(0, Math.round((f.wateredUntil || 0) - now))
            }))
          }
        : {}),
      ...(floorTiles && floorTiles.length > 0
        ? { floorTiles: floorTiles.map((ft) => ({ dx: ft.gx - anchorX, dy: ft.gy - anchorY, kind: ft.kind })) }
        : {}),
      ...(obsidianSpires && obsidianSpires.length > 0
        ? {
            obsidianSpires: obsidianSpires.map((sp) => ({
              variant: sp.variant, dx: sp.x - anchorX, dy: sp.y - anchorY,
              ...(sp.hp < sp.maxHp ? { hp: Math.max(1, Math.round(sp.hp)) } : {}),
              ownerId: sp.ownerId, ...(sp.ownerUsername ? { ownerUsername: sp.ownerUsername } : {})
            }))
          }
        : {}),
      ...(roofAges && roofAges.length > 0 ? { roofAges } : {}),
      savedAt: now
    };
    this.slotsByOwnerId.set(ownerId, slot);
    this.notifyVaultChanged(ownerId);
    return slot;
  }

  /** Consumes the 1 saved slot on successful deployment so a base can never be cloned twice. */
  public consumeSlot(ownerId: string, silent = false): SavedBaseBlueprintSlot | null {
    const slot = this.slotsByOwnerId.get(ownerId) || null;
    if (slot) {
      this.slotsByOwnerId.delete(ownerId);
      if (!silent) this.notifyVaultChanged(ownerId);
    }
    return slot;
  }
}
