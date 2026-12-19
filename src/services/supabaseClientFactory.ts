import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export const DEFAULT_SUPABASE_TIMEOUT_MS = 10_000;

/**
 * Wraps `fetch` with a hard per-request AbortController timeout while preserving
 * any caller-supplied AbortSignal. Prevents stale keep-alive sockets or cold/paused
 * Supabase connections from hanging server startup, auth, or JOIN_WORLD indefinitely.
 */
export function createTimedSupabaseFetch(
  timeoutMs: number = DEFAULT_SUPABASE_TIMEOUT_MS,
  baseFetch: typeof fetch = fetch
): typeof fetch {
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

    const timer = setTimeout(() => {
      controller.abort(new Error(`Supabase request timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();

    try {
      return await baseFetch(input, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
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
