import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createTimedSupabaseFetch } from '../src/services/supabaseClientFactory.js';
import { WorldPersistenceService } from '../src/services/WorldPersistenceService.js';
import { WorldRoom } from '../src/world/WorldRoom.js';

describe('Startup Hydration Single-Flight Lock & Supabase Request Timeouts', () => {
  it('aborts hung Supabase HTTP requests promptly when timeoutMs elapses', async () => {
    const hungFetch: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason || new Error('aborted'));
        });
      });

    const timed = createTimedSupabaseFetch(60, hungFetch);
    const started = Date.now();
    await assert.rejects(() => timed('https://example.supabase.co/rest/v1/triberush_profiles'), /timed out/i);
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 40 && elapsed < 1000, `Expected timeout abort near 60ms, got ${elapsed}ms`);
  });

  it('forwards caller AbortSignal cancellation and completes fast requests normally', async () => {
    const okFetch: typeof fetch = async () => new Response(JSON.stringify({ ok: true }), { status: 200 });
    const timedOk = createTimedSupabaseFetch(500, okFetch);
    const res = await timedOk('https://example.supabase.co/rest/v1/health');
    assert.equal(res.status, 200);

    const caller = new AbortController();
    const slowFetch: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason || new Error('caller_abort')));
      });
    const timedSlow = createTimedSupabaseFetch(5_000, slowFetch);
    setTimeout(() => caller.abort(new Error('caller_cancelled')), 25);
    await assert.rejects(() => timedSlow('https://example.supabase.co/rest/v1/slow', { signal: caller.signal }), /caller_cancelled/);
  });

  it('coalesces overlapping hydrateWorldRoom calls into a single Supabase read', async () => {
    let dbCalls = 0;
    let releaseRead!: () => void;
    const gate = new Promise<void>((resolve) => { releaseRead = resolve; });

    const fakeSupabase = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => {
              dbCalls += 1;
              await gate;
              return {
                data: {
                  region_id: 'asia',
                  world_seed: 91234567,
                  day_number: 4,
                  tick_accumulator: 120,
                  state_json: { tribes: [], totems: [], walls: [], structures: [], chests: [], torches: [] }
                },
                error: null
              };
            }
          })
        })
      })
    };

    const svc = new WorldPersistenceService(fakeSupabase as any);
    const room = new WorldRoom(20265001);
    const p1 = svc.hydrateWorldRoom(room, 'asia', 2, 100);
    const p2 = svc.hydrateWorldRoom(room, 'asia', 2, 100);
    assert.equal(svc.isHydrating(), true);
    assert.equal(p1, p2, 'Concurrent hydrateWorldRoom calls must share the exact same promise');
    releaseRead();

    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1, true);
    assert.equal(r2, true);
    assert.equal(dbCalls, 1, 'Expected exactly 1 DB query across concurrent callers');
    assert.equal(svc.isHydrating(), false);
    assert.equal(svc.isHydrated(), true);
    assert.equal(room.world.seed, 91234567);
  });
});
