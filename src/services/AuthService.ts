import crypto from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { CONFIG } from '../config/index.js';
import type { PlayerProfileData } from '../models/types.js';
import { createTimedSupabaseClient } from './supabaseClientFactory.js';

/**
 * Federated Auth & Single-Database Profile Service for Marble Tribe Rush.
 *
 * - Exchanges 30-second one-time SSO codes with Marble Games Hub (`GameListerServer`).
 * - Shares ONE Supabase database across all regional servers (Asia, Europe, International).
 * - Zero database queries run during active 20Hz gameplay ticks.
 */
export class TribeRushAuthService {
  private supabase: SupabaseClient | null = null;
  private memoryProfiles: Map<string, PlayerProfileData> = new Map();
  private memoryAdminGrants: Map<string, Set<string>> = new Map();
  private verifiedGrantCache: Map<
    string,
    { allowed: boolean; expiresAt: number; checkedAt: number; refreshing?: boolean }
  > = new Map();

  constructor() {
    const key = CONFIG.SUPABASE_SERVICE_ROLE_KEY || CONFIG.SUPABASE_ANON_KEY;
    if (CONFIG.SUPABASE_URL && key) {
      this.supabase = createTimedSupabaseClient(CONFIG.SUPABASE_URL, key, 8_000);
      console.log(`[TRIBERUSH-AUTH] Connected to Shared Supabase (${CONFIG.REGION_NAME})`);
    } else {
      console.log(
        `[TRIBERUSH-AUTH] Running in high-speed in-memory mode (${CONFIG.REGION_NAME} region).`
      );
    }
  }

  public generateToken(
    playerId: string,
    username: string,
    ttlSeconds: number = CONFIG.SESSION_TTL_SECONDS
  ): string {
    const now = Math.floor(Date.now() / 1000);
    const payload = JSON.stringify({
      playerId,
      username,
      iat: now,
      exp: now + ttlSeconds
    });
    const signature = crypto.createHmac('sha256', CONFIG.JWT_SECRET).update(payload).digest('hex');
    return Buffer.from(payload).toString('base64') + '.' + signature;
  }

  public verifyToken(token: string): { playerId: string; username: string } | null {
    try {
      const parts = token.split('.');
      if (parts.length !== 2) return null;

      const payloadRaw = Buffer.from(parts[0], 'base64').toString('utf8');
      const expected = crypto.createHmac('sha256', CONFIG.JWT_SECRET).update(payloadRaw).digest();
      const provided = Buffer.from(parts[1], 'hex');
      if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) {
        return null;
      }

      const parsed = JSON.parse(payloadRaw);
      if (typeof parsed.exp !== 'number' || parsed.exp <= Math.floor(Date.now() / 1000)) {
        return null;
      }
      if (typeof parsed.playerId !== 'string' || typeof parsed.username !== 'string') {
        return null;
      }
      return { playerId: parsed.playerId, username: parsed.username };
    } catch {
      return null;
    }
  }

  private mapRowToProfile(row: Record<string, any>): PlayerProfileData {
    return {
      id: String(row.id),
      username: String(row.username || 'Explorer'),
      elo: typeof row.elo === 'number' ? row.elo : CONFIG.DEFAULT_ELO,
      earnedTitle: row.earned_title ?? null,
      isAdmin: Boolean(row.is_admin),
      hasFrostPolearm: Boolean(row.has_frost_polearm),
      canUseAdminCmds: Boolean(row.can_use_admin_cmds),
      isBanned: Boolean(row.is_banned),
      banReason: row.ban_reason || null
    };
  }

  private async fetchHubJsonWithRetry(
    url: string,
    init: RequestInit,
    maxAttempts = 2,
    timeoutMs = 15_000
  ): Promise<{ ok: boolean; status: number; data: any; rawText: string }> {
    let lastErr: unknown = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const res = await fetch(url, {
          ...init,
          headers: {
            Accept: 'application/json',
            'User-Agent': 'TribeRush-Server/1.0',
            ...(init.headers as Record<string, string> | undefined)
          },
          signal: AbortSignal.timeout(timeoutMs)
        });
        const rawText = await res.text().catch(() => '');
        let data: any = null;
        try {
          data = rawText ? JSON.parse(rawText) : null;
        } catch {
          data = null;
        }
        const transient = res.status === 502 || res.status === 503 || res.status === 504;
        if (transient && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 900));
          continue;
        }
        return { ok: res.ok, status: res.status, data, rawText };
      } catch (err) {
        lastErr = err;
        if (attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 900));
          continue;
        }
      }
    }
    const msg = lastErr instanceof Error ? lastErr.message : 'Hub request timed out.';
    const wrapped = new Error(`Could not reach Marble Games Hub (${msg}).`) as Error & { statusCode?: number };
    wrapped.statusCode = 502;
    throw wrapped;
  }

  private async finalizeHubAuthPlayer(hubPlayer: PlayerProfileData): Promise<{
    success: boolean;
    token: string;
    player: PlayerProfileData;
  }> {
    if (hubPlayer.isBanned) {
      throw new Error(
        `Your account is suspended. Reason: ${hubPlayer.banReason || 'Violation of rules'}`
      );
    }
    const synced = await this.upsertFederatedProfile(hubPlayer);
    if (synced.isBanned) {
      throw new Error(
        `Your account is suspended. Reason: ${synced.banReason || 'Violation of rules'}`
      );
    }
    const token = this.generateToken(synced.id, synced.username);
    return { success: true, token, player: synced };
  }

  public async exchangeSsoCode(
    code: string
  ): Promise<{ success: boolean; token: string; player: PlayerProfileData }> {
    const hubUrl = `${CONFIG.HUB_AUTH_API_URL}/api/auth/sso-exchange`;
    const res = await this.fetchHubJsonWithRetry(
      hubUrl,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code })
      },
      2
    );
    if (!res.ok || !res.data?.player?.id) {
      console.warn(
        `[TRIBERUSH-AUTH] Hub SSO exchange failed (HTTP ${res.status}) at ${hubUrl}: ${res.rawText.slice(0, 180)}`
      );
      const err = new Error(
        res.data?.error || `Marble Games Hub rejected SSO (HTTP ${res.status}). Please launch again from the Hub.`
      ) as Error & { statusCode?: number };
      err.statusCode = res.status >= 500 ? 502 : 401;
      throw err;
    }
    return this.finalizeHubAuthPlayer({
      id: String(res.data.player.id),
      username: String(res.data.player.username || 'Explorer'),
      elo: CONFIG.DEFAULT_ELO,
      earnedTitle: res.data.player.earnedTitle ?? null,
      isAdmin: Boolean(res.data.player.isAdmin),
      isBanned: Boolean(res.data.player.isBanned),
      banReason: res.data.player.banReason || null
    });
  }

  public async exchangeHubToken(
    hubToken: string
  ): Promise<{ success: boolean; token: string; player: PlayerProfileData }> {
    const localVerified = this.verifyToken(hubToken);
    const hubMeUrl = `${CONFIG.HUB_AUTH_API_URL}/api/auth/me`;
    try {
      // Fast probe when token is already locally HMAC-verifiable so slow Hub responses never time out SSO
      const res = await this.fetchHubJsonWithRetry(
        hubMeUrl,
        { method: 'GET', headers: { Authorization: `Bearer ${hubToken}` } },
        localVerified ? 1 : 2,
        localVerified ? 4_500 : 6_500
      );
      if (res.ok && res.data?.player?.id) {
        return this.finalizeHubAuthPlayer({
          id: String(res.data.player.id),
          username: String(res.data.player.username || 'Explorer'),
          elo: CONFIG.DEFAULT_ELO,
          earnedTitle: res.data.player.earnedTitle ?? null,
          isAdmin: Boolean(res.data.player.isAdmin),
          isBanned: Boolean(res.data.player.isBanned),
          banReason: res.data.player.banReason || null
        });
      }
      if (res.status === 401 || res.status === 403) {
        const authErr = new Error(
          res.data?.error || (res.status === 403 ? 'Your account is suspended.' : 'Hub session expired. Please relaunch from Marble Games Hub.')
        ) as Error & { statusCode?: number };
        authErr.statusCode = res.status;
        throw authErr;
      }
      console.warn(
        `[TRIBERUSH-AUTH] Hub /api/auth/me returned HTTP ${res.status}, using local HMAC verification.`
      );
    } catch (err: any) {
      if (err?.statusCode === 401 || err?.statusCode === 403) {
        throw err;
      }
      if (
        !localVerified &&
        err?.statusCode !== 502 &&
        !/Could not reach Marble Games Hub/i.test(String(err?.message || ''))
      ) {
        throw err;
      }
      console.warn(`[TRIBERUSH-AUTH] Hub /api/auth/me unavailable, using local HMAC verification.`);
    }

    // Fallback: verify signed Hub token locally with shared JWT_SECRET
    const verified = localVerified ?? this.verifyToken(hubToken);
    if (!verified) {
      throw new Error('Could not verify Marble Games Hub session. Please launch again from the Hub.');
    }
    const existing = await this.getPlayerByIdAsync(verified.playerId, verified.username, true);
    if (!existing) {
      throw new Error('Failed to load survivor profile.');
    }
    if (existing.isBanned) {
      throw new Error(
        `Your account is suspended. Reason: ${existing.banReason || 'Violation of rules'}`
      );
    }
    const token = this.generateToken(existing.id, existing.username);
    return { success: true, token, player: existing };
  }

  public async upsertFederatedProfile(identity: {
    id: string;
    username: string;
    isAdmin?: boolean;
    hasFrostPolearm?: boolean;
    canUseAdminCmds?: boolean;
    earnedTitle?: string | null;
    isBanned?: boolean;
    banReason?: string | null;
  }): Promise<PlayerProfileData> {
    const nowIso = new Date().toISOString();
    const isLocalDevAccount =
      CONFIG.NODE_ENV === 'development' && identity.id.startsWith('dev-');
    const resolvedIsAdmin = isLocalDevAccount ? true : Boolean(identity.isAdmin);
    const resolvedHasPolearm = isLocalDevAccount
      ? true
      : Boolean(identity.hasFrostPolearm);
    const resolvedCanUseAdminCmds = isLocalDevAccount
      ? true
      : Boolean(identity.canUseAdminCmds);

    if (this.supabase && !isLocalDevAccount) {
      try {
        const { data: existing, error: fetchErr } = await this.supabase
          .from('triberush_profiles')
          .select('*')
          .eq('id', identity.id)
          .maybeSingle();
        if (fetchErr) throw fetchErr;

        if (existing) {
          const updatedTitle =
            typeof identity.earnedTitle === 'string' &&
            identity.earnedTitle.trim().toUpperCase() === 'AEON'
              ? 'AEON'
              : existing.earned_title || null;

          // Sticky Tribe Rush flags: Hub SSO login must NEVER wipe SQL-granted is_admin or bans!
          const stickyAdmin = Boolean(existing.is_admin || identity.isAdmin);
          const stickyBanned = Boolean(existing.is_banned || identity.isBanned);
          const stickyBanReason = existing.is_banned
            ? existing.ban_reason || identity.banReason || 'Banned by Admin'
            : identity.banReason || null;

          const { data: updatedRow } = await this.supabase
            .from('triberush_profiles')
            .update({
              username: identity.username,
              is_admin: stickyAdmin,
              earned_title: updatedTitle,
              is_banned: stickyBanned,
              ban_reason: stickyBanReason,
              updated_at: nowIso
            })
            .eq('id', identity.id)
            .select('*')
            .maybeSingle();

          const mapped = this.mapRowToProfile(
            updatedRow || {
              ...existing,
              username: identity.username,
              is_banned: stickyBanned,
              ban_reason: stickyBanReason
            }
          );
          this.memoryProfiles.set(mapped.id, mapped);
          return mapped;
        }

        const newRecord = {
          id: identity.id,
          username: identity.username,
          elo: CONFIG.DEFAULT_ELO,
          earned_title:
            typeof identity.earnedTitle === 'string' &&
            identity.earnedTitle.trim().toUpperCase() === 'AEON'
              ? 'AEON'
              : null,
          wins: 0,
          losses: 0,
          is_admin: Boolean(identity.isAdmin),
          has_frost_polearm: false,
          can_use_admin_cmds: false,
          is_banned: Boolean(identity.isBanned),
          ban_reason: identity.banReason || null,
          created_at: nowIso,
          updated_at: nowIso
        };

        await this.supabase.from('triberush_profiles').insert(newRecord);
        const mapped = this.mapRowToProfile(newRecord);
        this.memoryProfiles.set(mapped.id, mapped);
        return mapped;
      } catch {
        // Fallback to memory cache
      }
    }

    const existingMem = this.memoryProfiles.get(identity.id);
    const stickyMemBanned = Boolean(existingMem?.isBanned || identity.isBanned);
    const stickyMemBanReason = existingMem?.isBanned
      ? existingMem.banReason || identity.banReason || 'Banned by Admin'
      : identity.banReason || null;
    const profile: PlayerProfileData = existingMem
      ? {
          ...existingMem,
          username: identity.username,
          isAdmin: Boolean(existingMem.isAdmin || resolvedIsAdmin),
          hasFrostPolearm: existingMem.hasFrostPolearm || resolvedHasPolearm,
          canUseAdminCmds: existingMem.canUseAdminCmds || resolvedCanUseAdminCmds,
          earnedTitle:
            typeof identity.earnedTitle === 'string' &&
            identity.earnedTitle.trim().toUpperCase() === 'AEON'
              ? 'AEON'
              : existingMem.earnedTitle,
          isBanned: stickyMemBanned,
          banReason: stickyMemBanReason
        }
      : {
          id: identity.id,
          username: identity.username,
          elo: CONFIG.DEFAULT_ELO,
          earnedTitle:
            typeof identity.earnedTitle === 'string' &&
            identity.earnedTitle.trim().toUpperCase() === 'AEON'
              ? 'AEON'
              : null,
          isAdmin: resolvedIsAdmin,
          hasFrostPolearm: resolvedHasPolearm,
          canUseAdminCmds: resolvedCanUseAdminCmds,
          isBanned: Boolean(identity.isBanned),
          banReason: identity.banReason || null
        };

    this.memoryProfiles.set(profile.id, profile);
    return profile;
  }

  public async getPlayerByIdAsync(
    playerId: string,
    fallbackUsername?: string,
    forceFreshDb: boolean = false, strict = false
  ): Promise<PlayerProfileData | null> {
    if (!forceFreshDb) {
      const cached = this.memoryProfiles.get(playerId);
      if (cached) return cached;
    }

    if (this.supabase && !playerId.startsWith('dev-')) {
      try {
        const { data } = await this.supabase
          .from('triberush_profiles')
          .select('*')
          .eq('id', playerId)
          .maybeSingle();

        if (data) {
          const mapped = this.mapRowToProfile(data);
          this.memoryProfiles.set(mapped.id, mapped);
          return mapped;
        }
      } catch {
        // Fallback to memory cache if transient DB blip
      }
    }

    if (strict) return null;
    const cachedFallback = this.memoryProfiles.get(playerId);
    if (cachedFallback) return cachedFallback;

    if (fallbackUsername) {
      return this.upsertFederatedProfile({
        id: playerId,
        username: fallbackUsername
      });
    }

    return null;
  }

  /**
   * Live authoritative verification before executing high-privilege admin commands.
   * Re-reads Supabase directly (ignoring stale memory caches) when Supabase is active
   * so recently demoted or banned admins cannot execute /tp or /ban.
   */
  public async verifyAdminCommandAccessAsync(playerId: string): Promise<{
    allowed: boolean;
    profile: PlayerProfileData | null;
  }> {
    const profile = await this.getPlayerByIdAsync(playerId, undefined, true);
    if (!profile) return { allowed: false, profile: null };
    const allowed = Boolean(profile.isAdmin && profile.canUseAdminCmds && !profile.isBanned);
    return { allowed, profile };
  }

  /**
   * Zero-Trust live authoritative verification against the private RLS-locked
   * `public.triberush_admin_grants` table (via service_role only).
   * Requires BOTH `triberush_profiles.is_admin = TRUE` AND an active unexpired grant row.
   *
   * Uses a 15-second verified SWR cache (non-blocking background refresh after 7s) for hot-path
   * skill casts (< 1ms), while explicit toggles and JOIN_WORLD pass `{ forceFresh: true }` and
   * fetch profile + grant in parallel via `Promise.all`.
   */
  private syncGrantFlag(profile: PlayerProfileData, grantKey: string, val: boolean): void {
    if (grantKey === 'sky_walk') profile.hasSkyWalk = val;
    else if (grantKey === 'limitless_gojo') profile.hasLimitless = val;
    else if (grantKey === 'cosmetic_kitsune_mask') profile.hasAdminKitsuneMask = val;
    else if (grantKey === 'weapon_barrett_m82a1') profile.hasAdminBarrettM82 = val;
    else if (grantKey === 'deer_friend_hart') profile.hasDeerFriendGrant = val;
    else if (grantKey === 'vehicle_m1_abrams') profile.hasAdminTank = val;
    else if (grantKey === 'vehicle_ah1z_viper') profile.hasAdminViper = val;
    else if (grantKey === 'defense_magma_spire') profile.hasAdminMagmaSpire = val;
    else if (grantKey === 'defense_electric_spire') profile.hasAdminElectricSpire = val;
  }

  public async verifyAdminGrantAsync(
    playerId: string,
    grantKey: string,
    options?: { forceFresh?: boolean }
  ): Promise<{ allowed: boolean; profile: PlayerProfileData | null; expiresAt?: number; reason?: string }> {
    const isLocalDev = CONFIG.NODE_ENV === 'development' && playerId.startsWith('dev-');
    if (isLocalDev) {
      const profile = await this.getPlayerByIdAsync(playerId, undefined, false);
      if (!profile || profile.isBanned) {
        return { allowed: false, profile, reason: 'profile_unavailable' };
      }
      this.syncGrantFlag(profile, grantKey, true);
      return { allowed: true, profile };
    }
    const cacheKey = `${playerId}:${grantKey}`;
    const now = Date.now();
    if (this.supabase && !options?.forceFresh) {
      const cachedGrant = this.verifiedGrantCache.get(cacheKey);
      const cachedProfile = this.memoryProfiles.get(playerId) || null;
      if (
        cachedGrant &&
        cachedGrant.allowed &&
        now - cachedGrant.checkedAt < 15_000 &&
        cachedGrant.expiresAt > now &&
        cachedProfile &&
        !cachedProfile.isBanned &&
        cachedProfile.isAdmin
      ) {
        if (now - cachedGrant.checkedAt >= 7_000 && !cachedGrant.refreshing) {
          cachedGrant.refreshing = true;
          void this.verifyAdminGrantAsync(playerId, grantKey, { forceFresh: true }).finally(() => {
            const latest = this.verifiedGrantCache.get(cacheKey);
            if (latest) latest.refreshing = false;
          });
        }
        this.syncGrantFlag(cachedProfile, grantKey, true);
        return { allowed: true, profile: cachedProfile, expiresAt: cachedGrant.expiresAt };
      }
    }

    if (this.supabase) {
      try {
        const [profile, grantRes] = await Promise.all([
          this.getPlayerByIdAsync(playerId, undefined, true, grantKey === 'sky_walk'),
          this.supabase
            .from('triberush_admin_grants')
            .select('grant_key, expires_at')
            .eq('player_id', playerId)
            .eq('grant_key', grantKey)
            .maybeSingle()
        ]);
        if (!profile || profile.isBanned) {
          this.verifiedGrantCache.delete(cacheKey);
          return { allowed: false, profile, reason: 'profile_unavailable' };
        }
        if (!profile.isAdmin) {
          this.verifiedGrantCache.delete(cacheKey);
          return { allowed: false, profile, reason: 'not_admin' };
        }
        if (grantRes.error) {
          console.warn(
            `[TRIBERUSH-AUTH] triberush_admin_grants query error (${grantRes.error.code}): ${grantRes.error.message}`
          );
          this.verifiedGrantCache.delete(cacheKey);
          return { allowed: false, profile, reason: `db_error:${grantRes.error.code || 'unknown'}` };
        }
        if (!grantRes.data) {
          this.verifiedGrantCache.delete(cacheKey);
          this.syncGrantFlag(profile, grantKey, false);
          return { allowed: false, profile, reason: 'no_grant_row' };
        }
        let grantExpMs = Number.POSITIVE_INFINITY;
        if (grantRes.data.expires_at) {
          const parsedExp = Date.parse(String(grantRes.data.expires_at));
          if (Number.isFinite(parsedExp)) {
            grantExpMs = parsedExp;
            if (parsedExp <= Date.now()) {
              this.verifiedGrantCache.delete(cacheKey);
              this.syncGrantFlag(profile, grantKey, false);
              return { allowed: false, profile, reason: 'expired' };
            }
          }
        }
        this.syncGrantFlag(profile, grantKey, true);
        this.verifiedGrantCache.set(cacheKey, {
          allowed: true,
          expiresAt: grantExpMs,
          checkedAt: Date.now(),
          refreshing: false
        });
        return { allowed: true, profile, expiresAt: grantExpMs };
      } catch (err: any) {
        console.warn(`[TRIBERUSH-AUTH] triberush_admin_grants exception: ${err?.message || err}`);
        this.verifiedGrantCache.delete(cacheKey);
        return { allowed: false, profile: this.memoryProfiles.get(playerId) || null, reason: 'db_exception' };
      }
    }

    const profile = await this.getPlayerByIdAsync(playerId, undefined, false);
    if (!profile || profile.isBanned) {
      return { allowed: false, profile, reason: 'profile_unavailable' };
    }
    if (!profile.isAdmin) {
      return { allowed: false, profile, reason: 'not_admin' };
    }
    const granted = Boolean(this.memoryAdminGrants.get(playerId)?.has(grantKey));
    this.syncGrantFlag(profile, grantKey, granted);
    return { allowed: granted, profile, reason: granted ? undefined : 'no_grant_row' };
  }

  /** Used in automated security tests to grant or revoke private admin power rows. */
  public setMemoryAdminGrantForTest(playerId: string, grantKey: string, granted: boolean): void {
    let set = this.memoryAdminGrants.get(playerId);
    if (!set) { set = new Set(); this.memoryAdminGrants.set(playerId, set); }
    if (granted) set.add(grantKey); else set.delete(grantKey);
    this.verifiedGrantCache.delete(`${playerId}:${grantKey}`);
    const cached = this.memoryProfiles.get(playerId);
    if (cached) this.syncGrantFlag(cached, grantKey, granted);
  }

  /** Clears cached admin grants for a player (used on bans or revocations). */
  public invalidateAdminGrantCache(playerId: string): void {
    const prefix = `${playerId}:`;
    for (const key of this.verifiedGrantCache.keys()) {
      if (key.startsWith(prefix)) this.verifiedGrantCache.delete(key);
    }
  }

  /**
   * Persists a sticky Tribe Rush ban to Supabase (via service_role) and updates
   * memoryProfiles immediately so existing JWT tokens are rejected instantly.
   */
  public async banPlayerAccountAsync(
    targetPlayerId: string,
    reason: string,
    targetUsername?: string
  ): Promise<{ ok: boolean; error?: string }> {
    const cleanReason = reason.trim().slice(0, 120) || 'Banned by Admin';
    const nowIso = new Date().toISOString();

    if (this.supabase && !targetPlayerId.startsWith('dev-')) {
      try {
        const { error } = await this.supabase
          .from('triberush_profiles')
          .update({
            is_banned: true,
            ban_reason: cleanReason,
            updated_at: nowIso
          })
          .eq('id', targetPlayerId);
        if (error) {
          return { ok: false, error: `Failed to persist ban: ${error.message}` };
        }
      } catch (err: any) {
        return { ok: false, error: err?.message || 'Database error persisting ban.' };
      }
    }

    this.invalidateAdminGrantCache(targetPlayerId);
    const cached = this.memoryProfiles.get(targetPlayerId);
    if (cached) {
      cached.isBanned = true;
      cached.banReason = cleanReason;
    } else {
      this.memoryProfiles.set(targetPlayerId, {
        id: targetPlayerId,
        username: targetUsername || 'BannedPlayer',
        elo: CONFIG.DEFAULT_ELO,
        earnedTitle: null,
        isAdmin: false,
        hasFrostPolearm: false,
        canUseAdminCmds: false,
        isBanned: true,
        banReason: cleanReason
      });
    }
    return { ok: true };
  }

  public async unbanPlayerByUsernameAsync(
    rawUsername: string
  ): Promise<{ ok: boolean; username?: string; error?: string }> {
    const targetName = rawUsername.trim();
    if (!targetName) return { ok: false, error: 'Username is required.' };
    const targetLower = targetName.toLowerCase();
    const nowIso = new Date().toISOString();

    if (this.supabase) {
      try {
        const { data: rows, error } = await this.supabase
          .from('triberush_profiles')
          .select('id, username, is_banned')
          .ilike('username', targetName)
          .limit(5);
        if (error) return { ok: false, error: `Database lookup failed: ${error.message}` };
        const exact = (rows || []).filter((r: any) => String(r.username || '').toLowerCase() === targetLower);
        if (exact.length === 0) return { ok: false, error: `No account found matching "${targetName}".` };
        if (exact.length > 1) return { ok: false, error: `Multiple accounts match "${targetName}". Unban via Supabase SQL.` };
        const row = exact[0];
        const { error: updErr } = await this.supabase
          .from('triberush_profiles')
          .update({ is_banned: false, ban_reason: null, updated_at: nowIso })
          .eq('id', row.id);
        if (updErr) return { ok: false, error: `Failed to unban: ${updErr.message}` };
        const cached = this.memoryProfiles.get(String(row.id));
        if (cached) { cached.isBanned = false; cached.banReason = null; }
        return { ok: true, username: String(row.username) };
      } catch (err: any) {
        return { ok: false, error: err?.message || 'Database error unbanning account.' };
      }
    }

    for (const prof of this.memoryProfiles.values()) {
      if (prof.username.toLowerCase() === targetLower) {
        prof.isBanned = false;
        prof.banReason = null;
        return { ok: true, username: prof.username };
      }
    }
    return { ok: false, error: `No account found matching "${targetName}".` };
  }

  /** Used in automated security tests to simulate DB grant revocation or seed profiles. */
  public setMemoryProfileForTest(profile: PlayerProfileData): void {
    this.memoryProfiles.set(profile.id, { ...profile });
  }
}

export const tribeRushAuthService = new TribeRushAuthService();
