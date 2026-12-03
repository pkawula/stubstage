import { describe, expect, it } from 'vitest';
import { changedIds, tabCounters, type Area } from './tab-counters';

const memory = () => {
  const data = new Map<string, unknown>();
  const area: Area = {
    get: async (keys) => {
      await Promise.resolve();
      const list = keys == null ? [...data.keys()] : Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(list.filter((k) => data.has(k)).map((k) => [k, structuredClone(data.get(k))]));
    },
    set: async (items) => {
      await Promise.resolve();
      for (const [k, v] of Object.entries(items)) data.set(k, structuredClone(v));
    },
    remove: async (keys) => void [keys].flat().forEach((k) => data.delete(k)),
  };
  return { data, area };
};

describe('tab counters', () => {
  it('hands out call numbers one at a time, also when asked in parallel', async () => {
    const { area } = memory();
    const c = tabCounters(area);
    const got = await Promise.all(Array.from({ length: 5 }, () => c.tick(1, 'm', '')));
    expect(got.map((g) => g.calls)).toEqual([0, 1, 2, 3, 4]);
  });
  it('keeps one counter per tab, mock and key, and survives a new instance (a worker stop)', async () => {
    const { area } = memory();
    let t = 100;
    const c = tabCounters(area, () => t);
    await c.tick(1, 'm', '/a');
    t = 160;
    expect(await c.tick(1, 'm', '/a')).toEqual({ calls: 1, elapsed: 60 });
    expect((await c.tick(2, 'm', '/a')).calls).toBe(0);
    expect((await c.tick(1, 'm', '/b')).calls).toBe(0);
    expect((await c.tick(1, 'n', '/a')).calls).toBe(0);
    expect((await tabCounters(area, () => t).tick(1, 'm', '/a')).calls).toBe(2);
  });
  it('is safe against names like __proto__', async () => {
    const { area } = memory();
    const c = tabCounters(area);
    await c.tick(1, '__proto__', '__proto__');
    expect((await c.tick(1, '__proto__', '__proto__')).calls).toBe(1);
    expect(({} as Record<string, unknown>).calls).toBeUndefined();
  });
  it('restart clears one mock or all of one tab only', async () => {
    const { area } = memory();
    const c = tabCounters(area);
    for (const [tab, mock] of [[1, 'a'], [1, 'b'], [2, 'a']] as const) await c.tick(tab, mock, '');
    await c.restart(1, 'a');
    expect([(await c.tick(1, 'a', '')).calls, (await c.tick(1, 'b', '')).calls, (await c.tick(2, 'a', '')).calls]).toEqual([0, 1, 1]);
    await c.restart(1);
    expect([(await c.tick(1, 'b', '')).calls, (await c.tick(2, 'a', '')).calls]).toEqual([0, 2]);
  });
  it('closing a tab drops its counters; drop() restarts the given mocks in every tab', async () => {
    const { area, data } = memory();
    const c = tabCounters(area);
    for (const tab of [1, 2]) for (const mock of ['a', 'b']) await c.tick(tab, mock, '');
    await c.close(1);
    expect([...data.keys()]).toEqual(['stubstage:tab:2']);
    await c.drop(['a']);
    expect([(await c.tick(2, 'a', '')).calls, (await c.tick(2, 'b', '')).calls]).toEqual([0, 1]);
  });
  it('finds the mocks that changed or went away between two page copies', () => {
    const copy = (...ms: object[]) => JSON.stringify(ms);
    const a = { id: 'a', x: 1 };
    const b = { id: 'b', x: 1 };
    expect(changedIds(copy(a, b), copy(a, { ...b, x: 2 }))).toEqual(['b']);
    expect(changedIds(copy(a, b), copy(a))).toEqual(['b']);
    expect(changedIds(copy(a), copy(a, b))).toEqual([]);
    expect(changedIds(copy(a, b), copy(a, b))).toEqual([]);
    expect(changedIds(undefined, copy(a))).toEqual([]);
    expect(changedIds(copy(a), undefined)).toEqual(['a']);
  });
});
