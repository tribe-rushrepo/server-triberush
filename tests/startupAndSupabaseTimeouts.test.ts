import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createTimedSupabaseFetch } from '../src/services/supabaseClientFactory.js';
import { WorldPersistenceService } from '../src/services/WorldPersistenceService.js';
import { computeBackoffDelayMs, WORLD_UPSERT_TIMEOUT_MS } from '../src/services/worldPersistenceSyncHelper.js';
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

  it('coalesces overlapping world upserts into at most one in-flight and one trailing write with latest state', async () => {
    const upsertDayNumbers: number[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });

    const fakeSupabase = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                region_id: 'asia',
                world_seed: 20265002,
                day_number: 1,
                tick_accumulator: 0,
                state_json: { tribes: [], totems: [], walls: [], structures: [], chests: [], torches: [] }
              },
              error: null
            })
          })
        }),
        upsert: async (payload: { day_number: number }) => {
          upsertDayNumbers.push(payload.day_number);
          if (upsertDayNumbers.length === 1) {
            await firstGate;
          }
          return { error: null };
        }
      })
    };

    const svc = new WorldPersistenceService(fakeSupabase as any);
    const room = new WorldRoom(20265002);
    await svc.hydrateWorldRoom(room, 'asia', 1, 0);
    upsertDayNumbers.length = 0;

    // Fire 5 overlapping saves while the first write is still in flight
    room.dayNumber = 2;
    const p1 = svc.saveWorldRoomNow(room, 'asia');
    room.dayNumber = 3;
    void svc.saveWorldRoomNow(room, 'asia');
    room.dayNumber = 4;
    void svc.saveWorldRoomNow(room, 'asia');
    room.dayNumber = 5;
    void svc.saveWorldRoomNow(room, 'asia');
    room.dayNumber = 6;
    const p5 = svc.saveWorldRoomNow(room, 'asia');

    assert.equal(upsertDayNumbers.length, 1, 'Only 1 upsert must be in flight at a time');
    releaseFirst();
    await Promise.all([p1, p5]);

    assert.deepEqual(upsertDayNumbers, [2, 6], 'Trailing coalesced write must capture the latest state (day 6)');
  });

  it('applies exponential backoff after failed world upserts and uses a 20s world upsert timeout', async () => {
    assert.equal(WORLD_UPSERT_TIMEOUT_MS, 20_000);
    assert.equal(computeBackoffDelayMs(1), 30_000);
    assert.equal(computeBackoffDelayMs(2), 60_000);
    assert.equal(computeBackoffDelayMs(5), 120_000);

    let failUpsert = true;
    let upsertCalls = 0;
    const fakeSupabase = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                region_id: 'asia',
                world_seed: 20265003,
                day_number: 1,
                tick_accumulator: 0,
                state_json: { tribes: [], totems: [], walls: [], structures: [], chests: [], torches: [] }
              },
              error: null
            })
          })
        }),
        upsert: async () => {
          upsertCalls += 1;
          if (failUpsert) {
            throw new Error('Supabase request timed out after 20000ms');
          }
          return { error: null };
        }
      })
    };

    const svc = new WorldPersistenceService(fakeSupabase as any);
    const room = new WorldRoom(20265003);
    await svc.hydrateWorldRoom(room, 'asia', 1, 0);

    // First forced save fails -> enters 30s backoff
    await svc.saveWorldRoomNow(room, 'asia');
    assert.equal(upsertCalls, 1);
    assert.match(svc.getHealthStatus().worldError || '', /timed out/i);

    // Non-forced debounced save fired immediately must be deferred by backoff (NOT call Supabase in 10ms)
    svc.scheduleSave(room, 'asia', 10);
    await new Promise<void>((resolve) => setTimeout(resolve, 60));
    svc.stopTimers();
    assert.equal(upsertCalls, 1, 'scheduleSave must honor active backoff window');

    // Explicit forced save (e.g. shutdown) bypasses backoff and clears failure state on success
    failUpsert = false;
    await svc.saveWorldRoomNow(room, 'asia', true);
    assert.equal(upsertCalls, 2);
    assert.equal(svc.getHealthStatus().worldError, null);
  });
});
