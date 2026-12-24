import type { SupabaseClient } from '@supabase/supabase-js';
import { CONFIG } from '../config/index.js';
import { createTimedSupabaseClient } from './supabaseClientFactory.js';
import { getItemDef } from '../data/items/index.js';
import type {
  BlueprintStoredBuilds,
  InventorySlotItem,
  ItemId,
  SavedBaseBlueprintSlot
} from '../models/types.js';
import { sanitizeStoredBuilds } from '../world/BlueprintService.js';
import {
  decodeSlotTuple,
  encodeSlotTuple,
  type EncodedSlotTuple
} from '../world/handlers/player/ToolDurabilityHelper.js';
import {
  encodePlayerStateColumn,
  extractGameSettingsFromColumn,
  extractTouchHudLayoutFromColumn,
  sanitizeGameSettings,
  sanitizeTouchHudLayout,
  type SavedGameSettings,
  type SavedTouchHudLayout
} from './touchHudLayoutHelper.js';

export type { SavedGameSettings, SavedTouchHudLayout };
export { sanitizeGameSettings, sanitizeTouchHudLayout };

export type PersistenceMode = 'supabase_service_role' | 'supabase_anon_warning' | 'ram_only';

/**
 * Ultra-compact sparse inventory format (~90-300 bytes per player in JSONB!):
 * Empty slots are omitted completely so the database never bloats.
 */
export interface CompactInventorySave {
  bp: boolean; // Has Leather Backpack equipped (unlocks 32 slots)
  s: EncodedSlotTuple[]; // [slotIndex, itemId, count, optionalDurability]
  qv?: boolean; // Has Leather Back Quiver equipped (2 dedicated Arrow stacks)
  qs?: Array<[number, number]>; // [quiverSlotIndex (0|1), arrowCount]
  cm?: { h?: ItemId | null }; // Equipped head cosmetic mask ID
}

export interface SavedPlayerWorldState {
  x: number;
  y: number;
  hp: number;
  stamina: number;
  hunger: number;
  activeSlot: number;
  homeHutId: number | null;
  tribeId: string | null;
  hadBuildPermission: boolean;
  worldSeed: number;
  worldSize?: number;
  savedAt: number;
  archipelagoMigrated?: boolean;
}

interface BlueprintSaveEnvelope {
  __v: 2;
  slot: SavedBaseBlueprintSlot | null;
  storedBuilds: BlueprintStoredBuilds;
}

export interface LoadedPlayerSave {
  inventory: CompactInventorySave | null;
  blueprint: SavedBaseBlueprintSlot | null;
  storedBuilds: BlueprintStoredBuilds;
  lastBlueprintDeployAt: number;
  playerState: SavedPlayerWorldState | null;
  touchLayout?: SavedTouchHudLayout | null;
  gameSettings?: SavedGameSettings | null;
}

export interface LoadPlayerSaveResult {
  ok: boolean;
  save: LoadedPlayerSave | null;
  error?: string;
  code?: string;
  attempts: number;
}

function encodeBlueprintColumn(
  slot: SavedBaseBlueprintSlot | null,
  storedBuilds: BlueprintStoredBuilds
): BlueprintSaveEnvelope | null {
  const cleanBuilds = sanitizeStoredBuilds(storedBuilds);
  const hasStored = Object.keys(cleanBuilds).length > 0;
  if (!slot && !hasStored) return null;
  return {
    __v: 2,
    slot,
    storedBuilds: cleanBuilds
  };
}

function decodeBlueprintColumn(raw: unknown): {
  blueprint: SavedBaseBlueprintSlot | null;
  storedBuilds: BlueprintStoredBuilds;
} {
  if (!raw || typeof raw !== 'object') {
    return { blueprint: null, storedBuilds: {} };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.__v === 2) {
    return {
      blueprint: (obj.slot as SavedBaseBlueprintSlot | null) ?? null,
      storedBuilds: sanitizeStoredBuilds(obj.storedBuilds)
    };
  }
  if (typeof obj.totemLevel === 'number') {
    return {
      blueprint: obj as unknown as SavedBaseBlueprintSlot,
      storedBuilds: {}
    };
  }
  return { blueprint: null, storedBuilds: {} };
}

export function sanitizePlayerWorldState(raw: unknown): SavedPlayerWorldState | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const x = Number(obj.x);
  const y = Number(obj.y);
  const worldSeed = Number(obj.worldSeed);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(worldSeed) || worldSeed <= 0) {
    return null;
  }
  const margin = 48;
  const clampedX = Math.max(margin, Math.min(CONFIG.WORLD_SIZE - margin, x));
  const clampedY = Math.max(margin, Math.min(CONFIG.WORLD_SIZE - margin, y));
  const hpRaw = Number(obj.hp);
  const staminaRaw = Number(obj.stamina);
  const hungerRaw = Number(obj.hunger);
  const slotRaw = Number(obj.activeSlot);
  const hutRaw = obj.homeHutId;
  const tribeRaw = typeof obj.tribeId === 'string' ? obj.tribeId.trim().slice(0, 48) : '';

  return {
    x: Math.round(clampedX * 10) / 10,
    y: Math.round(clampedY * 10) / 10,
    hp: Number.isFinite(hpRaw)
      ? Math.max(1, Math.min(CONFIG.PLAYER_MAX_HP, hpRaw))
      : CONFIG.PLAYER_MAX_HP,
    stamina: Number.isFinite(staminaRaw)
      ? Math.max(0, Math.min(CONFIG.PLAYER_MAX_STAMINA, staminaRaw))
      : CONFIG.PLAYER_MAX_STAMINA,
    hunger: Number.isFinite(hungerRaw)
      ? Math.max(0, Math.min(CONFIG.PLAYER_MAX_HUNGER, hungerRaw))
      : CONFIG.PLAYER_MAX_HUNGER,
    activeSlot:
      Number.isInteger(slotRaw) && slotRaw >= 0 && slotRaw < CONFIG.HOTBAR_SLOTS ? slotRaw : 0,
    homeHutId:
      typeof hutRaw === 'number' && Number.isInteger(hutRaw) && hutRaw > 0 ? hutRaw : null,
    tribeId: tribeRaw || null,
    hadBuildPermission: Boolean(obj.hadBuildPermission),
    worldSeed: Math.floor(worldSeed),
    ...(Number.isFinite(Number(obj.worldSize)) && Number(obj.worldSize) > 0
      ? { worldSize: Math.floor(Number(obj.worldSize)) }
      : {}),
    savedAt: Number.isFinite(Number(obj.savedAt)) ? Number(obj.savedAt) : Date.now(),
    archipelagoMigrated: Boolean(obj.archipelagoMigrated)
  };
}

const MAX_SAVED_SLOTS = CONFIG.INVENTORY_TOTAL_SLOTS;

export function isPersistableAccount(ownerId: string): boolean {
  const id = (ownerId || '').trim();
  if (!id || id.length > 128) return false;
  if (id.startsWith('guest-') || id.startsWith('dev-')) return false;
  return true;
}

export function encodeCompactInventory(
  inventory: ReadonlyArray<InventorySlotItem | null>,
  unlockedSlots: number,
  hasBackpack: boolean,
  hasQuiver: boolean = false,
  quiverSlots?: ReadonlyArray<InventorySlotItem | null>,
  equippedMaskId?: string | null
): CompactInventorySave | null {
  const cap = Math.min(MAX_SAVED_SLOTS, Math.max(CONFIG.INVENTORY_UNLOCKED_SLOTS, unlockedSlots));
  const tuples: EncodedSlotTuple[] = [];

  for (let i = 0; i < cap; i++) {
    const slot = inventory[i];
    if (!slot) continue;
    const encoded = encodeSlotTuple(i, slot);
    if (encoded) tuples.push(encoded);
  }

  const qTuples: Array<[number, number]> = [];
  if (hasQuiver && Array.isArray(quiverSlots)) {
    const arrowMax = getItemDef('arrow')?.maxStack ?? CONFIG.MAX_STACK_SIZE;
    for (let qi = 0; qi < CONFIG.QUIVER_SLOTS; qi++) {
      const qs = quiverSlots[qi];
      if (!qs || qs.itemId !== 'arrow' || qs.count <= 0) continue;
      qTuples.push([qi, Math.min(arrowMax, Math.floor(qs.count))]);
    }
  }

  const maskDef = equippedMaskId ? getItemDef(equippedMaskId) : undefined;
  const cleanMask = maskDef && maskDef.cosmeticSlot === 'head' ? maskDef.id : null;

  if (!hasBackpack && !hasQuiver && !cleanMask && tuples.length === 0) {
    return null;
  }

  return {
    bp: Boolean(hasBackpack),
    s: tuples,
    ...(hasQuiver ? { qv: true, ...(qTuples.length > 0 ? { qs: qTuples } : {}) } : {}),
    ...(cleanMask ? { cm: { h: cleanMask } } : {})
  };
}

export function decodeCompactInventory(
  raw: unknown
): {
  hasBackpack: boolean;
  unlockedSlots: number;
  inventory: Array<InventorySlotItem | null>;
  hasQuiver: boolean;
  quiverSlots: [InventorySlotItem | null, InventorySlotItem | null];
  equippedMaskId: string | null;
} | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<CompactInventorySave>;
  const hasBackpack = Boolean(obj.bp);
  const hasQuiver = Boolean(obj.qv);
  const unlockedSlots = hasBackpack
    ? CONFIG.INVENTORY_TOTAL_SLOTS
    : CONFIG.INVENTORY_UNLOCKED_SLOTS;
  const inventory: Array<InventorySlotItem | null> = Array(CONFIG.INVENTORY_TOTAL_SLOTS).fill(null);
  const quiverSlots: [InventorySlotItem | null, InventorySlotItem | null] = [null, null];

  if (Array.isArray(obj.s)) {
    for (const entry of obj.s) {
      const decoded = decodeSlotTuple(entry, unlockedSlots);
      if (decoded) inventory[decoded.slotIdx] = decoded.item;
    }
  }

  if (hasQuiver && Array.isArray(obj.qs)) {
    const arrowMax = getItemDef('arrow')?.maxStack ?? CONFIG.MAX_STACK_SIZE;
    for (const qEntry of obj.qs) {
      if (!Array.isArray(qEntry) || qEntry.length < 2) continue;
      const [qIdx, count] = qEntry;
      if (!Number.isInteger(qIdx) || qIdx < 0 || qIdx >= CONFIG.QUIVER_SLOTS) continue;
      if (typeof count !== 'number' || !Number.isFinite(count) || count <= 0) continue;
      quiverSlots[qIdx] = { itemId: 'arrow', count: Math.min(arrowMax, Math.floor(count)) };
    }
  }

  const rawHead = obj.cm && typeof obj.cm === 'object' ? obj.cm.h : null;
  const headDef = typeof rawHead === 'string' ? getItemDef(rawHead) : undefined;
  const equippedMaskId = headDef && headDef.cosmeticSlot === 'head' ? headDef.id : null;

  return { hasBackpack, unlockedSlots, inventory, hasQuiver, quiverSlots, equippedMaskId };
}

function isMissingPlayerStateColError(err: { code?: string; message?: string } | null): boolean {
  if (!err) return false;
  const msg = String(err.message || '').toLowerCase();
  return (
    (err.code === '42703' || err.code === 'PGRST204' || msg.includes('player_state')) &&
    msg.includes('player_state')
  );
}

/**
 * Zero-Bloat Server-Authoritative Persistence Service (`public.triberush_player_saves`).
 */
export class PlayerSaveService {
  private readonly supabase: SupabaseClient | null;
  private readonly persistenceMode: PersistenceMode;
  private readonly memorySaves = new Map<string, LoadedPlayerSave>();
  private readonly writeQueues = new Map<string, Promise<void>>();
  private supportsPlayerStateCol = true;
  private lastSuccessfulDbAt = 0;
  private lastLoadError: string | null = null;
  private lastWriteError: string | null = null;

  constructor(enableSupabase = true, supabaseClientOverride?: SupabaseClient | null) {
    if (supabaseClientOverride !== undefined) {
      this.supabase = supabaseClientOverride;
      this.persistenceMode = supabaseClientOverride ? 'supabase_service_role' : 'ram_only';
      return;
    }
    const hasServiceRole = Boolean(CONFIG.SUPABASE_SERVICE_ROLE_KEY);
    const key = CONFIG.SUPABASE_SERVICE_ROLE_KEY || CONFIG.SUPABASE_ANON_KEY;
    if (enableSupabase && CONFIG.SUPABASE_URL && key) {
      this.supabase = createTimedSupabaseClient(CONFIG.SUPABASE_URL, key, 10_000);
      this.persistenceMode = hasServiceRole ? 'supabase_service_role' : 'supabase_anon_warning';
      if (hasServiceRole) {
        console.log('[TRIBERUSH-SAVE] Supabase persistence active (key=service_role).');
      } else {
        console.warn(
          '[TRIBERUSH-SAVE] Supabase persistence using ANON key (SUPABASE_SERVICE_ROLE_KEY missing); RLS may reject server writes.'
        );
      }
    } else {
      this.supabase = null;
      this.persistenceMode = 'ram_only';
      if (enableSupabase) {
        console.warn(
          '[TRIBERUSH-SAVE] Supabase NOT configured; player saves are RAM-only and will reset on redeploy.'
        );
      }
    }
  }

  public isSupabaseEnabled(): boolean {
    return this.supabase !== null;
  }

  public getPersistenceMode(): PersistenceMode {
    return this.persistenceMode;
  }

  public getHealthStatus() {
    return {
      persistenceMode: this.persistenceMode,
      supabaseConnected: this.supabase !== null,
      supportsPlayerStateCol: this.supportsPlayerStateCol,
      lastSuccessfulDbAt: this.lastSuccessfulDbAt,
      lastLoadError: this.lastLoadError,
      lastWriteError: this.lastWriteError
    };
  }

  public getSupabaseClient(): SupabaseClient | null {
    return this.supabase;
  }

  private enqueueWrite(ownerId: string, task: () => Promise<void>): Promise<void> {
    const prev = this.writeQueues.get(ownerId) || Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(task)
      .catch(() => {});
    this.writeQueues.set(ownerId, next);
    void next.finally(() => {
      if (this.writeQueues.get(ownerId) === next) {
        this.writeQueues.delete(ownerId);
      }
    });
    return next;
  }

  public async flushAllPendingWrites(timeoutMs = 4000): Promise<void> {
    const pending = Array.from(this.writeQueues.values());
    if (pending.length === 0) return;
    await Promise.race([
      Promise.allSettled(pending),
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs))
    ]);
  }

  private getOrCreateMem(ownerId: string): LoadedPlayerSave {
    let entry = this.memorySaves.get(ownerId);
    if (!entry) {
      entry = {
        inventory: null,
        blueprint: null,
        storedBuilds: {},
        lastBlueprintDeployAt: 0,
        playerState: null,
        touchLayout: null,
        gameSettings: null
      };
      this.memorySaves.set(ownerId, entry);
    }
    return entry;
  }

  private shouldPruneRow(entry: LoadedPlayerSave, now = Date.now()): boolean {
    const cooldownActive =
      entry.lastBlueprintDeployAt > 0 &&
      entry.lastBlueprintDeployAt + CONFIG.BLUEPRINT_DEPLOY_COOLDOWN_MS > now;
    const hasStoredBuilds = Object.keys(entry.storedBuilds || {}).length > 0;
    return (
      !entry.inventory &&
      !entry.blueprint &&
      !hasStoredBuilds &&
      !cooldownActive &&
      !entry.playerState &&
      !entry.touchLayout &&
      !entry.gameSettings
    );
  }

  private async persistRow(ownerId: string, entry: LoadedPlayerSave): Promise<void> {
    if (!isPersistableAccount(ownerId)) return;

    const now = Date.now();
    if (this.shouldPruneRow(entry, now)) {
      this.memorySaves.delete(ownerId);
      if (this.supabase) {
        try {
          const { error } = await this.supabase
            .from('triberush_player_saves')
            .delete()
            .eq('owner_id', ownerId);
          if (error) {
            console.error('[TRIBERUSH-SAVE] delete failed:', ownerId, error.code, error.message);
          }
        } catch (err) {
          console.error('[TRIBERUSH-SAVE] delete threw:', ownerId, err);
        }
      }
      return;
    }

    this.memorySaves.set(ownerId, entry);
    if (!this.supabase) return;

    const baseRow: Record<string, unknown> = {
      owner_id: ownerId,
      inventory_save: entry.inventory,
      blueprint_save: encodeBlueprintColumn(entry.blueprint, entry.storedBuilds),
      last_blueprint_deploy_at: entry.lastBlueprintDeployAt,
      updated_at: new Date(now).toISOString()
    };
    if (this.supportsPlayerStateCol) {
      baseRow.player_state = encodePlayerStateColumn(entry.playerState, entry.touchLayout ?? null, entry.gameSettings ?? null);
    }

    try {
      const { error } = await this.supabase
        .from('triberush_player_saves')
        .upsert(baseRow, { onConflict: 'owner_id' });
      if (error && this.supportsPlayerStateCol && isMissingPlayerStateColError(error)) {
        this.supportsPlayerStateCol = false;
        console.warn(
          '[TRIBERUSH-SAVE] Column player_state missing in triberush_player_saves — run supabase/01_triberush_profiles.sql to persist coordinates.'
        );
        delete baseRow.player_state;
        const retry = await this.supabase
          .from('triberush_player_saves')
          .upsert(baseRow, { onConflict: 'owner_id' });
        if (retry.error) {
          this.lastWriteError = `${retry.error.code || 'ERR'}: ${retry.error.message}`;
          console.error('[TRIBERUSH-SAVE] upsert failed:', ownerId, retry.error.code, retry.error.message);
        } else {
          this.lastWriteError = null;
          this.lastSuccessfulDbAt = Date.now();
        }
        return;
      }
      if (error) {
        this.lastWriteError = `${error.code || 'ERR'}: ${error.message}`;
        console.error('[TRIBERUSH-SAVE] upsert failed:', ownerId, error.code, error.message);
      } else {
        this.lastWriteError = null;
        this.lastSuccessfulDbAt = Date.now();
      }
    } catch (err) {
      this.lastWriteError = err instanceof Error ? err.message : String(err);
      console.error('[TRIBERUSH-SAVE] upsert threw:', ownerId, err);
    }
  }

  public async loadPlayerSaveStrict(
    ownerId: string,
    maxAttempts = 3,
    retryDelayMs = 600,
    skipQueueWait = false
  ): Promise<LoadPlayerSaveResult> {
    if (!isPersistableAccount(ownerId)) {
      return { ok: true, save: null, attempts: 0 };
    }

    if (!skipQueueWait) {
      const inflight = this.writeQueues.get(ownerId);
      if (inflight) {
        await inflight;
      }
    }

    if (!this.supabase) {
      return { ok: true, save: this.memorySaves.get(ownerId) || null, attempts: 0 };
    }

    let lastErrMsg = 'Unknown database error';
    let lastErrCode: string | undefined;

    for (let attempt = 1; attempt <= Math.max(1, maxAttempts); attempt++) {
      try {
        const initialQuery = this.supportsPlayerStateCol
          ? await this.supabase
              .from('triberush_player_saves')
              .select('inventory_save, blueprint_save, last_blueprint_deploy_at, player_state')
              .eq('owner_id', ownerId)
              .maybeSingle()
          : await this.supabase
              .from('triberush_player_saves')
              .select('inventory_save, blueprint_save, last_blueprint_deploy_at')
              .eq('owner_id', ownerId)
              .maybeSingle();

        let data: Record<string, unknown> | null =
          (initialQuery.data as unknown as Record<string, unknown> | null) ?? null;
        let error = initialQuery.error;

        if (error && this.supportsPlayerStateCol && isMissingPlayerStateColError(error)) {
          this.supportsPlayerStateCol = false;
          console.warn(
            '[TRIBERUSH-SAVE] Column player_state missing on load — run supabase/01_triberush_profiles.sql.'
          );
          const retry = await this.supabase
            .from('triberush_player_saves')
            .select('inventory_save, blueprint_save, last_blueprint_deploy_at')
            .eq('owner_id', ownerId)
            .maybeSingle();
          data = (retry.data as unknown as Record<string, unknown> | null) ?? null;
          error = retry.error;
        }

        if (!error) {
          this.lastLoadError = null;
          this.lastSuccessfulDbAt = Date.now();
          if (!data) {
            return { ok: true, save: null, attempts: attempt };
          }
          const decodedBp = decodeBlueprintColumn(data.blueprint_save);
          const loaded: LoadedPlayerSave = {
            inventory: (data.inventory_save as CompactInventorySave | null) ?? null,
            blueprint: decodedBp.blueprint,
            storedBuilds: decodedBp.storedBuilds,
            lastBlueprintDeployAt: Number(data.last_blueprint_deploy_at || 0),
            playerState: sanitizePlayerWorldState(data.player_state),
            touchLayout: extractTouchHudLayoutFromColumn(data.player_state),
            gameSettings: extractGameSettingsFromColumn(data.player_state)
          };
          this.memorySaves.set(ownerId, loaded);
          return { ok: true, save: loaded, attempts: attempt };
        }

        lastErrCode = error.code;
        lastErrMsg = error.message || 'Database query failed';
        this.lastLoadError = `${error.code || 'ERR'}: ${lastErrMsg}`;
        console.error(
          `[TRIBERUSH-SAVE] load failed (attempt ${attempt}/${maxAttempts}):`,
          ownerId,
          error.code,
          lastErrMsg
        );
        if (error.code === '42501' || error.code === '42P01' || error.code === 'PGRST205') {
          return { ok: false, save: null, error: lastErrMsg, code: lastErrCode, attempts: attempt };
        }
      } catch (err) {
        lastErrCode = 'EXCEPTION';
        lastErrMsg = err instanceof Error ? err.message : String(err);
        this.lastLoadError = lastErrMsg;
        console.error(`[TRIBERUSH-SAVE] load threw (attempt ${attempt}/${maxAttempts}):`, ownerId, err);
      }

      if (attempt < maxAttempts && retryDelayMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, retryDelayMs * attempt));
      }
    }

    return { ok: false, save: null, error: lastErrMsg, code: lastErrCode, attempts: maxAttempts };
  }

  public async loadPlayerSave(ownerId: string): Promise<LoadedPlayerSave | null> {
    const res = await this.loadPlayerSaveStrict(ownerId, 2, 250);
    return res.ok ? res.save : (this.memorySaves.get(ownerId) || null);
  }

  public async savePlayerInventory(
    ownerId: string,
    compact: CompactInventorySave | null,
    playerState?: SavedPlayerWorldState | null
  ): Promise<void> {
    if (!isPersistableAccount(ownerId)) return;
    await this.enqueueWrite(ownerId, async () => {
      const entry = this.getOrCreateMem(ownerId);
      entry.inventory = compact;
      if (playerState !== undefined) {
        entry.playerState = playerState;
      }
      await this.persistRow(ownerId, entry);
    });
  }

  /**
   * Anti-Dupe Guard: clears stored inventory (and optionally player_state) upon join consumption,
   * death, or combat-log disconnect so players can NEVER drop items & relog to clone loot.
   */
  public async clearPlayerInventory(ownerId: string, clearPlayerState = true): Promise<void> {
    if (!isPersistableAccount(ownerId)) return;
    await this.enqueueWrite(ownerId, async () => {
      let entry = this.memorySaves.get(ownerId);
      if (!entry && this.supabase && clearPlayerState) {
        const fetched = await this.loadPlayerSaveStrict(ownerId, 1, 0, true);
        entry = fetched.ok && fetched.save ? fetched.save : undefined;
      }
      if (entry) {
        entry.inventory = null;
        if (clearPlayerState) {
          entry.playerState = null;
        }
        await this.persistRow(ownerId, entry);
        return;
      }
      if (!this.supabase) return;
      try {
        const patch: Record<string, unknown> = {
          inventory_save: null,
          updated_at: new Date().toISOString()
        };
        if (clearPlayerState && this.supportsPlayerStateCol) {
          patch.player_state = null;
        }
        const { error } = await this.supabase
          .from('triberush_player_saves')
          .update(patch)
          .eq('owner_id', ownerId);
        if (error && !isMissingPlayerStateColError(error)) {
          console.error('[TRIBERUSH-SAVE] clear failed:', ownerId, error.code, error.message);
        }
      } catch (err) {
        console.error('[TRIBERUSH-SAVE] clear threw:', ownerId, err);
      }
    });
  }

  public async saveTouchHudLayout(
    ownerId: string,
    layout: SavedTouchHudLayout | null
  ): Promise<SavedTouchHudLayout | null> {
    const clean = layout === null ? null : sanitizeTouchHudLayout(layout);
    if (!isPersistableAccount(ownerId)) return clean;
    await this.enqueueWrite(ownerId, async () => {
      let entry = this.memorySaves.get(ownerId);
      if (!entry && this.supabase) {
        const fetched = await this.loadPlayerSaveStrict(ownerId, 1, 0, true);
        if (fetched.ok && fetched.save) entry = fetched.save;
      }
      if (!entry) entry = this.getOrCreateMem(ownerId);
      entry.touchLayout = clean;
      await this.persistRow(ownerId, entry);
    });
    return clean;
  }

  public async saveGameSettings(
    ownerId: string,
    settings: SavedGameSettings | null
  ): Promise<SavedGameSettings | null> {
    const clean = settings === null ? null : sanitizeGameSettings(settings);
    if (!isPersistableAccount(ownerId)) return clean;
    await this.enqueueWrite(ownerId, async () => {
      let entry = this.memorySaves.get(ownerId);
      if (!entry && this.supabase) {
        const fetched = await this.loadPlayerSaveStrict(ownerId, 1, 0, true);
        if (fetched.ok && fetched.save) entry = fetched.save;
      }
      if (!entry) entry = this.getOrCreateMem(ownerId);
      entry.gameSettings = clean;
      await this.persistRow(ownerId, entry);
    });
    return clean;
  }

  public async saveBlueprintState(
    ownerId: string,
    blueprint: SavedBaseBlueprintSlot | null,
    lastBlueprintDeployAt: number,
    storedBuilds: BlueprintStoredBuilds = {}
  ): Promise<void> {
    if (!isPersistableAccount(ownerId)) return;
    await this.enqueueWrite(ownerId, async () => {
      const entry = this.getOrCreateMem(ownerId);
      entry.blueprint = blueprint;
      entry.storedBuilds = sanitizeStoredBuilds(storedBuilds);
      entry.lastBlueprintDeployAt = lastBlueprintDeployAt;
      await this.persistRow(ownerId, entry);
    });
  }
}

export const playerSaveService = new PlayerSaveService(true);
