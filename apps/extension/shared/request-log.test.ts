import { describe, expect, it } from 'vitest';
import { LOG_PREFIX, logKey, MAX_BYTES, MAX_ENTRIES, readLog, requestLog, type LogRecord } from './request-log';
import type { Area } from './tab-counters';

// Issue 15: the request log in session storage (AC-10 to AC-15), against a fake of storage.
const memory = () => {
  const data = new Map<string, unknown>();
  const sets: string[] = [];
  const area: Area = {
    get: async (keys) => {
      await Promise.resolve();
      const list = keys == null ? [...data.keys()] : Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(list.filter((k) => data.has(k)).map((k) => [k, structuredClone(data.get(k))]));
    },
    set: async (items) => {
      await Promise.resolve();
      for (const [k, v] of Object.entries(items)) {
        sets.push(k);
        data.set(k, structuredClone(v));
      }
    },
    remove: async (keys) => void [keys].flat().forEach((k) => data.delete(k)),
  };
  return { data, area, sets };
};
const entry = (n: number, over: object = {}) => ({ n, time: n, method: 'GET', url: `https://a.test/p/${n}`, kind: 'fetch', who: 'real', ...over });
const settle = () => new Promise((r) => setTimeout(r, 15));
const saved = async (area: Area, tab = 1): Promise<LogRecord> => readLog(area, tab);

describe('AC-10 what an entry keeps', () => {
  it('keeps the checked fields, the frame origin from the sender, and no headers, bodies or response data', async () => {
    const { area } = memory();
    const log = requestLog(area);
    await log.add(1, 'doc', 'http://a.test', [entry(1, { who: 'mock', mockId: 'm', mockName: 'M', cue: 1, cueType: 'response', status: 200 }), entry(2, { headers: { a: 'b' } }), entry(3, { body: 'x' })]);
    await settle();
    const rec = await saved(area);
    expect(rec.entries).toEqual([{ time: 1, method: 'GET', url: 'https://a.test/p/1', kind: 'fetch', who: 'mock', mockId: 'm', mockName: 'M', cue: 1, cueType: 'response', status: 200, k: 'doc:1', origin: 'http://a.test' }]);
    expect(rec.seen).toBe(1);
  });
  it('masks an address again (a forged one is not kept), and drops one that cannot be read', async () => {
    const { area } = memory();
    const log = requestLog(area);
    await log.add(1, 'd', 'http://a.test', [entry(1, { url: 'https://u:p@a.test/x?token=abc#f' }), entry(2, { url: 'nonsense' })]);
    await settle();
    expect((await saved(area)).entries.map((e) => e.url)).toEqual(['https://a.test/x?token=***']);
  });
  it('a later note goes to the same entry (up to 10), also after a batch; notes for unknown or dropped entries are ignored', async () => {
    const { area } = memory();
    const log = requestLog(area, { maxEntries: 2 });
    await log.add(1, 'd', 'http://a.test', [entry(1), entry(2)]);
    await log.add(1, 'd', 'http://a.test', [{ n: 1, note: 'first' }, { n: 9, note: 'nobody' }, ...Array.from({ length: 12 }, (_, i) => ({ n: 2, note: `n${i}` }))]);
    await settle();
    const rec = await saved(area);
    expect(rec.entries[0]!.notes).toEqual(['first']);
    expect(rec.entries[1]!.notes).toHaveLength(10);
    await log.add(1, 'd', 'http://a.test', [entry(3)]); // entry 1 is dropped
    await log.add(1, 'd', 'http://a.test', [{ n: 1, note: 'late' }]);
    await settle();
    expect((await saved(area)).entries.map((e) => e.k)).toEqual(['d:2', 'd:3']);
  });
  it('tells requests of different documents apart, and ignores a repeated number', async () => {
    const { area } = memory();
    const log = requestLog(area);
    await log.add(1, 'a', 'http://a.test', [entry(1), entry(1, { url: 'https://a.test/other' })]);
    await log.add(1, 'b', 'http://a.test', [entry(1)]);
    await settle();
    expect((await saved(area)).entries.map((e) => e.k)).toEqual(['a:1', 'b:1']);
  });
});

describe('AC-12 where the log lives and when it goes', () => {
  it('survives a worker stop (a new instance reads the saved log and goes on)', async () => {
    const { area } = memory();
    const first = requestLog(area);
    await first.add(1, 'd', 'http://a.test', [entry(1), entry(2)]);
    await settle();
    const second = requestLog(area);
    await second.add(1, 'd2', 'http://a.test', [entry(1)]);
    await settle();
    const rec = await saved(area);
    expect(rec.entries.map((e) => e.k)).toEqual(['d:1', 'd:2', 'd2:1']);
    expect([rec.seen, rec.dropped]).toEqual([3, 0]);
  });
  it('Clear empties one tab only; closing a tab removes its log', async () => {
    const { area, data } = memory();
    const log = requestLog(area);
    await log.add(1, 'd', 'http://a.test', [entry(1)]);
    await log.add(2, 'd', 'http://a.test', [entry(1)]);
    await settle();
    await log.clear(1);
    expect(await saved(area, 1)).toEqual({ seen: 0, dropped: 0, entries: [] });
    expect((await saved(area, 2)).entries).toHaveLength(1);
    await log.add(1, 'd', 'http://a.test', [entry(2)]);
    await settle();
    expect((await saved(area, 1)).seen).toBe(1);
    await log.close(2);
    expect(data.has(logKey(2))).toBe(false);
    expect(data.has(logKey(1))).toBe(true);
    expect(log.bytes).toBeGreaterThan(0);
  });
  it('closing a tab before the log was read still removes it', async () => {
    const { area, data } = memory();
    data.set(logKey(5), { seen: 1, dropped: 0, entries: [] });
    await requestLog(area).close(5);
    expect(data.has(logKey(5))).toBe(false);
  });
  it('only writes its own keys', async () => {
    const { area, sets } = memory();
    const log = requestLog(area);
    await log.add(1, 'd', 'http://a.test', [entry(1)]);
    await settle();
    expect(new Set(sets)).toEqual(new Set([LOG_PREFIX + 1]));
  });
});

describe('AC-13 limits', () => {
  it('keeps the newest 1,000 entries of a tab, and counts what was dropped', async () => {
    const { area } = memory();
    const log = requestLog(area);
    expect(MAX_ENTRIES).toBe(1000);
    for (let i = 0; i < 1500; i += 100) await log.add(1, 'd', 'http://a.test', Array.from({ length: 100 }, (_, j) => entry(i + j + 1)));
    await settle();
    const rec = await saved(area);
    expect(rec.entries).toHaveLength(1000);
    expect(rec.entries[0]!.k).toBe('d:501');
    expect(rec.entries[999]!.k).toBe('d:1500');
    expect([rec.seen, rec.dropped]).toEqual([1500, 500]);
  });
  it('keeps 5 MB in all tabs, the oldest entry of any tab going first, and each entry is counted once', async () => {
    expect(MAX_BYTES).toBe(5 * 1024 * 1024);
    const { area } = memory();
    const log = requestLog(area, { maxBytes: 800 });
    // time decides who is oldest: tab 1 has times 1..10, tab 2 has times 5..14
    await log.add(1, 'a', 'http://a.test', Array.from({ length: 10 }, (_, i) => entry(i + 1, { time: i + 1 })));
    await log.add(2, 'b', 'http://a.test', Array.from({ length: 10 }, (_, i) => entry(i + 1, { time: i + 5 })));
    await settle();
    expect(log.bytes).toBeLessThanOrEqual(800);
    const [one, two] = [await saved(area, 1), await saved(area, 2)];
    expect(one.entries.length + two.entries.length).toBeLessThan(20);
    for (const rec of [one, two]) expect(rec.seen).toBe(rec.entries.length + rec.dropped);
    expect(one.dropped).toBeGreaterThan(0);
    // what is kept is the newest: no kept entry is older than a dropped one of any tab
    const oldestKept = Math.min(...[...one.entries, ...two.entries].map((e) => e.time));
    expect(oldestKept).toBeGreaterThan(1);
  });
  it('an entry alone over the limit is counted as seen and dropped', async () => {
    const { area } = memory();
    const log = requestLog(area, { maxBytes: 10 });
    await log.add(1, 'd', 'http://a.test', [entry(1), entry(2)]);
    await settle();
    expect(await saved(area)).toMatchObject({ seen: 2, dropped: 2, entries: [] });
  });
  it('10,000 requests: each counted once, in the log or as dropped', async () => {
    const { area } = memory();
    const log = requestLog(area);
    for (let i = 0; i < 10000; i += 200) await log.add(1, 'd', 'http://a.test', Array.from({ length: 200 }, (_, j) => entry(i + j + 1)));
    await settle();
    const rec = await saved(area);
    expect([rec.seen, rec.entries.length, rec.dropped]).toEqual([10000, 1000, 9000]);
  });
  it('does not touch the tab counters of the same storage', async () => {
    const { area, data } = memory();
    data.set('stubstage:tab:1', { x: [1, 1] });
    const log = requestLog(area, { maxBytes: 10 });
    await log.add(1, 'd', 'http://a.test', [entry(1)]);
    await settle();
    expect(data.get('stubstage:tab:1')).toEqual({ x: [1, 1] });
  });
});

describe('AC-15 a failing storage never throws into the worker', () => {
  it('a failed read gives up the batch and tries again at the next; a failed write is tried again at the next change', async () => {
    const { area, data } = memory();
    let failGet = true;
    let failSet = true;
    const flaky: Area = {
      ...area,
      get: (k) => (failGet ? Promise.reject(new Error('read')) : area.get(k)),
      set: (i) => (failSet ? Promise.reject(new Error('QUOTA_BYTES')) : area.set(i)),
    };
    const log = requestLog(flaky);
    await expect(log.add(1, 'd', 'http://a.test', [entry(1)])).resolves.toBeUndefined();
    expect(data.size).toBe(0);
    failGet = false;
    await log.add(1, 'd', 'http://a.test', [entry(2)]);
    await settle();
    expect(data.size).toBe(0); // the write failed; the entry is kept in memory
    failSet = false;
    await log.add(1, 'd', 'http://a.test', [entry(3)]);
    await settle();
    expect((await saved(area)).entries.map((e) => e.k)).toEqual(['d:2', 'd:3']);
  });
  it('a hung read of the saved logs is given up', async () => {
    const hang: Area = { ...memory().area, get: () => new Promise(() => {}) };
    const log = requestLog(hang);
    const started = Date.now();
    await log.add(1, 'd', 'http://a.test', [entry(1)]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(1900);
  }, 6000);
  it('bad items and non-arrays are ignored', async () => {
    const { area, data } = memory();
    const log = requestLog(area);
    await log.add(1, 'd', 'http://a.test', [null, 5, 'x', [], {}, { n: 1 }]);
    await settle();
    expect(data.size).toBe(0);
  });
  it('an unreadable saved record gives an empty log', async () => {
    const { area, data } = memory();
    data.set(logKey(1), 'garbage');
    expect(await readLog(area, 1)).toEqual({ seen: 0, dropped: 0, entries: [] });
  });
  it('measures each task', async () => {
    const { area } = memory();
    const times: number[] = [];
    const log = requestLog(area, { measure: (ms) => void times.push(ms) });
    await log.add(1, 'd', 'http://a.test', [entry(1)]);
    await settle();
    expect(times.length).toBeGreaterThanOrEqual(2);
    expect(Math.max(...times)).toBeLessThan(50);
  });
});
