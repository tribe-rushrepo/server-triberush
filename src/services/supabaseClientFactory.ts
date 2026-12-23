import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export const DEFAULT_SUPABASE_TIMEOUT_MS = 10_000;

let lastLagSampleAt = Date.now();
let latestEventLoopLagMs = 0;
let peakEventLoopLagMs = 0;
let lagMonitorStarted = false;

function ensureEventLoopLagMonitor(): void {
  if (lagMonitorStarted) return;
  lagMonitorStarted = true;
  lastLagSampleAt = Date.now();
  const intervalMs = 2_000;
  const timer = setInterval(() => {
    const now = Date.now();
    const drift = Math.max(0, now - lastLagSampleAt - intervalMs);
    lastLagSampleAt = now;
    latestEventLoopLagMs = drift;
    if (drift > peakEventLoopLagMs) peakEventLoopLagMs = drift;
  }, intervalMs);
  timer.unref?.();
}

export function getRuntimePerfSnapshot(): {
  rssMB: number;
  heapUsedMB: number;
  eventLoopLagMs: number;
  eventLoopMaxLagMs: number;
} {
  ensureEventLoopLagMonitor();
  const mem = process.memoryUsage();
  return {
    rssMB: Math.round((mem.rss / 1048576) * 10) / 10,
    heapUsedMB: Math.round((mem.heapUsed / 1048576) * 10) / 10,
    eventLoopLagMs: latestEventLoopLagMs,
    eventLoopMaxLagMs: peakEventLoopLagMs
  };
}

function createTimeoutAbortError(timeoutMs: number): Error {
  const err = new Error(`Supabase request timed out after ${timeoutMs}ms`);
  // Standard AbortError name ensures postgrest-js fetchWithRetry never multiplies timed-out GETs into 4x retries.
  err.name = 'AbortError';
  return err;
}

/**
 * Wraps `fetch` with a hard per-request AbortController + Promise.race wall-clock deadline
 * while preserving any caller-supplied AbortSignal. Prevents stale keep-alive sockets or
 * cold/paused Supabase connections from hanging server startup, auth, or world upserts.
 */
export function createTimedSupabaseFetch(
  timeoutMs: number = DEFAULT_SUPABASE_TIMEOUT_MS,
  baseFetch: typeof fetch = fetch
): typeof fetch {
  ensureEventLoopLagMonitor();
  return async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): Promise<Response> => {
    const controller = new AbortController();
    const callerSignal = init?.signal;
    const onCallerAbort = () => controller.abort(callerSignal?.reason);

    if (callerSignal) {
      if (callerSignal.aborted) {
        controller.abort(callerSignal.reason);
      } else {
        callerSignal.addEventListener('abort', onCallerAbort, { once: true });
      }
    }

    let abortTimer: ReturnType<typeof setTimeout> | null = null;
    let hardTimer: ReturnType<typeof setTimeout> | null = null;

    const hardTimeoutPromise = new Promise<never>((_resolve, reject) => {
      abortTimer = setTimeout(() => {
        const timeoutErr = createTimeoutAbortError(timeoutMs);
        controller.abort(timeoutErr);
        // Hard safety fuse: if an underlying socket ignores AbortSignal, settle promptly anyway.
        hardTimer = setTimeout(() => reject(timeoutErr), 250);
        hardTimer.unref?.();
      }, timeoutMs);
      abortTimer.unref?.();
    });

    try {
      const fetchPromise = Promise.resolve().then(() =>
        baseFetch(input, { ...init, signal: controller.signal })
      );
      // Prevent unhandled rejection if hardTimeoutPromise wins slightly before baseFetch rejects.
      fetchPromise.catch(() => {});
      return await Promise.race([fetchPromise, hardTimeoutPromise]);
    } finally {
      if (abortTimer) clearTimeout(abortTimer);
      if (hardTimer) clearTimeout(hardTimer);
      if (callerSignal) {
        callerSignal.removeEventListener('abort', onCallerAbort);
      }
    }
  };
}

export function createTimedSupabaseClient(
  url: string,
  key: string,
  timeoutMs: number = DEFAULT_SUPABASE_TIMEOUT_MS
): SupabaseClient {
  return createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false
    },
    global: {
      fetch: createTimedSupabaseFetch(timeoutMs)
    }
  });
}
