import type { SupabaseClient } from '@supabase/supabase-js';
import { CONFIG } from '../config/index.js';
import { createTimedSupabaseClient, getRuntimePerfSnapshot } from './supabaseClientFactory.js';

export const WORLD_UPSERT_TIMEOUT_MS = 20_000;
export const DEFAULT_DIRTY_DEBOUNCE_MS = 12_000;
export const PERIODIC_CHECK_MS = 60_000;
export const IDLE_CHECKPOINT_MS = 10 * 60_000;
export const SLOW_WRITE_WARN_MS = 2_000;
export const BACKOFF_STEPS_MS = [30_000, 60_000, 120_000] as const;

export interface WorldUpsertRowPayload {
  region_id: string;
  world_seed: number;
  day_number: number;
  tick_accumulator: number;
  state_json: unknown;
}

export function createDefaultWorldSupabaseClient(): SupabaseClient | null {
  const key = CONFIG.SUPABASE_SERVICE_ROLE_KEY || CONFIG.SUPABASE_ANON_KEY;
  if (!CONFIG.SUPABASE_URL || !key) return null;
  return createTimedSupabaseClient(CONFIG.SUPABASE_URL, key, WORLD_UPSERT_TIMEOUT_MS);
}

export function measureJsonSizeKB(value: unknown): number {
  try {
    return Math.round((Buffer.byteLength(JSON.stringify(value), 'utf8') / 1024) * 10) / 10;
  } catch {
    return -1;
  }
}

export function formatSupabaseErrorCause(err: unknown): string {
  if (!err || typeof err !== 'object') return '';
  const cause = (err as { cause?: unknown }).cause;
  if (!cause) return '';
  if (cause instanceof Error) return ` cause=${cause.name}:${cause.message}`;
  return ` cause=${String(cause)}`;
}

export interface WorldUpsertExecutionResult {
  ok: boolean;
  elapsedMs: number;
  rawKB: number;
  rssMB: number;
  lagMs: number;
  errorText?: string;
  tableMissing?: boolean;
}

export async function executeWorldStateUpsert(
  supabase: SupabaseClient,
  row: WorldUpsertRowPayload,
  savedAtMs: number
): Promise<WorldUpsertExecutionResult> {
  const startedAt = Date.now();
  try {
    const { error } = await supabase.from('triberush_world_state').upsert(
      {
        region_id: row.region_id,
        world_seed: row.world_seed,
        day_number: row.day_number,
        tick_accumulator: row.tick_accumulator,
        state_json: row.state_json,
        updated_at: new Date(savedAtMs).toISOString()
      },
      { onConflict: 'region_id' }
    );
    const elapsedMs = Date.now() - startedAt;
    const perf = getRuntimePerfSnapshot();
    if (error) {
      const rawKB = measureJsonSizeKB(row.state_json);
      const tableMissing = error.code === '42P01' || error.code === 'PGRST205';
      const detail = `${error.code || 'ERR'}: ${error.message}`;
      return { ok: false, elapsedMs, rawKB, rssMB: perf.rssMB, lagMs: perf.eventLoopLagMs, errorText: detail, tableMissing };
    }
    const rawKB = elapsedMs >= SLOW_WRITE_WARN_MS ? measureJsonSizeKB(row.state_json) : -1;
    return { ok: true, elapsedMs, rawKB, rssMB: perf.rssMB, lagMs: perf.eventLoopLagMs };
  } catch (err) {
    const elapsedMs = Date.now() - startedAt;
    const rawKB = measureJsonSizeKB(row.state_json);
    const perf = getRuntimePerfSnapshot();
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      elapsedMs,
      rawKB,
      rssMB: perf.rssMB,
      lagMs: perf.eventLoopLagMs,
      errorText: `${msg}${formatSupabaseErrorCause(err)}`
    };
  }
}

export function computeBackoffDelayMs(consecutiveFailures: number): number {
  const idx = Math.max(0, Math.min(consecutiveFailures - 1, BACKOFF_STEPS_MS.length - 1));
  return BACKOFF_STEPS_MS[idx];
}
