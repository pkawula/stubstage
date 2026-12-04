import { describe, expect, it } from 'vitest';
import { encode, activeMocks } from '@stubstage/core';
import type { MockDef } from '@stubstage/core/format';
import { createStore, DATA_KEY, LIVE_KEY, type StoreApi } from './store';
import { RETRY_DELAYS_MS, syncWithRetry, type Timers } from './sync-retry';

const mock = (id: string, enabled = true): MockDef => ({ id, name: id, enabled, match: {}, response: { status: 200 } });
const file = (...mocks: MockDef[]) => ({ version: 1, mocks, scenes: [] });
const live = (...mocks: MockDef[]) => encode(activeMocks(file(...mocks)));

/** Storage that can fail on read, set or remove, and a clock the test moves by hand. */
function rig(data?: unknown, copy?: string) {
  const mem = new Map<string, unknown>();
  if (data !== undefined) mem.set(DATA_KEY, structuredClone(data));
  if (copy !== undefined) mem.set(LIVE_KEY, copy);
  const fail = { get: 0, set: 0, remove: 0 }; // how many next calls fail
  const calls = { get: 0, set: 0, remove: 0 };
  const api: StoreApi = {
    storage: {
      get: async (key) => {
        calls.get++;
        if (fail.get > 0) { fail.get--; throw new Error('get failed'); }
        return Object.fromEntries([key].flat().filter((k) => mem.has(k)).map((k) => [k, structuredClone(mem.get(k))]));
      },
      set: async (items) => {
        calls.set++;
        if (fail.set > 0) { fail.set--; throw new Error('set failed'); }
        for (const [k, v] of Object.entries(items)) mem.set(k, structuredClone(v));
      },
      remove: async (key) => {
        calls.remove++;
        if (fail.remove > 0) { fail.remove--; throw new Error('remove failed'); }
        mem.delete(key);
      },
    },
  };
  const store = createStore(api);
  let now = 0;
  let nextId = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const clock: Timers = {
    set: (fn, ms) => (timers.set(++nextId, { at: now + ms, fn }), nextId),
    clear: (h) => void timers.delete(h as number),
  };
  const trigger = syncWithRetry(() => store.syncLive(), clock);
  const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
  /** Moves the clock and runs the timers that fall due. */
  const advance = async (ms: number) => {
    now += ms;
    for (const [id, t] of [...timers]) if (t.at <= now) { timers.delete(id); t.fn(); await flush(); }
  };
  return { mem, fail, calls, store, trigger, flush, advance, pending: () => [...timers.values()].map((t) => t.at - now) };
}

describe('AC-8: syncLive retries', () => {
  it('waits 1, 5 and 30 seconds', () => {
    expect(RETRY_DELAYS_MS).toEqual([1000, 5000, 30000]);
  });

  it('a failed read is retried after 1 s, then 5 s, then 30 s, then stops', async () => {
    const r = rig(file(mock('a')));
    r.fail.get = 4;
    r.trigger();
    await r.flush();
    expect(r.calls.get).toBe(1);
    expect(r.pending()).toEqual([1000]);
    await r.advance(999);
    expect(r.calls.get).toBe(1);
    await r.advance(1);
    expect(r.calls.get).toBe(2);
    expect(r.pending()).toEqual([5000]);
    await r.advance(5000);
    expect(r.calls.get).toBe(3);
    expect(r.pending()).toEqual([30000]);
    await r.advance(30000);
    expect(r.calls.get).toBe(4);
    expect(r.pending()).toEqual([]); // no more until the next change or start
    expect(r.mem.has(LIVE_KEY)).toBe(false);
    r.trigger(); // the next trigger works (the fault is over)
    await r.flush();
    expect(r.mem.get(LIVE_KEY)).toBe(live(mock('a')));
  });

  it('a failed set is retried and then the copy is right', async () => {
    const r = rig(file(mock('a')));
    r.fail.set = 1;
    r.trigger();
    await r.flush();
    expect(r.mem.has(LIVE_KEY)).toBe(false);
    await r.advance(1000);
    expect(r.mem.get(LIVE_KEY)).toBe(live(mock('a')));
    expect(r.pending()).toEqual([]); // success: no more retries
  });

  it('broken data whose old copy could not be removed is retried until it is removed', async () => {
    const r = rig({ version: 1, mocks: [{ id: 'x' }], scenes: [] }, live(mock('old')));
    r.fail.remove = 1;
    r.trigger();
    await r.flush();
    expect(r.mem.get(LIVE_KEY)).toBe(live(mock('old')));
    expect(r.pending()).toEqual([1000]);
    await r.advance(1000);
    expect(r.mem.has(LIVE_KEY)).toBe(false);
    expect(r.pending()).toEqual([]);
  });

  it('broken or newer data that was handled is not retried', async () => {
    for (const bad of [{ version: 1, mocks: [{ id: 'x' }], scenes: [] }, { version: 2, mocks: [], scenes: [] }]) {
      const r = rig(bad, live(mock('old')));
      r.trigger();
      await r.flush();
      expect(r.mem.has(LIVE_KEY)).toBe(false);
      expect(r.pending()).toEqual([]);
    }
  });

  it('a retry uses the newest data and never overwrites a newer copy', async () => {
    const r = rig(file(mock('a')));
    r.fail.set = 1;
    r.trigger();
    await r.flush();
    // The store saves newer data (and its copy) while the retry waits.
    const saved = await r.store.createMock(mock('b'));
    expect(saved.ok).toBe(true);
    const newest = live(mock('a'), mock('b'));
    expect(r.mem.get(LIVE_KEY)).toBe(newest);
    await r.advance(1000);
    expect(r.mem.get(LIVE_KEY)).toBe(newest);
    expect(r.mem.get(DATA_KEY)).toEqual(file(mock('a'), mock('b')));
  });

  it('a data change starts over: the waiting retry is cancelled and the sync runs at once', async () => {
    const r = rig(file(mock('a')));
    r.fail.set = 1;
    r.trigger();
    await r.flush();
    expect(r.pending()).toEqual([1000]);
    await r.advance(400);
    r.trigger(); // a data change
    await r.flush();
    expect(r.mem.get(LIVE_KEY)).toBe(live(mock('a')));
    expect(r.pending()).toEqual([]);
  });

  it('a write made outside the store gets its copy, also after failures', async () => {
    const r = rig();
    r.mem.set(DATA_KEY, file(mock('out')) as unknown); // written by something other than the store
    r.fail.get = 1;
    r.trigger(); // the storage change event
    await r.flush();
    expect(r.mem.has(LIVE_KEY)).toBe(false);
    await r.advance(1000);
    expect(r.mem.get(LIVE_KEY)).toBe(live(mock('out')));
    // and another outside write later
    r.mem.set(DATA_KEY, file(mock('out'), mock('two')));
    r.trigger();
    await r.flush();
    expect(r.mem.get(LIVE_KEY)).toBe(live(mock('out'), mock('two')));
  });

  it('a sync that throws counts as a failure', async () => {
    let n = 0;
    const timers: { fn: () => void; ms: number }[] = [];
    const trigger = syncWithRetry(
      async () => {
        n++;
        throw new Error('lock failed');
      },
      { set: (fn, ms) => (timers.push({ fn, ms }), timers.length), clear: () => {} },
    );
    trigger();
    await new Promise((r) => setTimeout(r, 0));
    expect(n).toBe(1);
    expect(timers.map((t) => t.ms)).toEqual([1000]);
  });

  it('an old run that finishes late does not schedule over a newer trigger', async () => {
    const r = rig(file(mock('a')));
    r.fail.get = 1;
    r.trigger();
    r.trigger(); // second trigger before the first finished
    await r.flush();
    expect(r.pending().length).toBeLessThanOrEqual(1);
    await r.advance(40_000);
    expect(r.mem.get(LIVE_KEY)).toBe(live(mock('a')));
  });
});
