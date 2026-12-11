import { describe, expect, it } from 'vitest';
import { OFF_KEY } from './keys';
import { parseOff, readOff, setSiteOff, type LocalArea } from './off';

function area(initial?: unknown, over: Partial<LocalArea> = {}) {
  const data = new Map<string, unknown>(initial === undefined ? [] : [[OFF_KEY, initial]]);
  const a: LocalArea = { get: async (k) => (data.has(k) ? { [k]: data.get(k) } : {}), set: async (items) => void Object.entries(items).forEach(([k, v]) => data.set(k, v)), ...over };
  return { a, data };
}

describe('gh-13-14 AC-3: the off list', () => {
  it('stores only what is off, as site patterns', async () => {
    const { a, data } = area();
    expect(await setSiteOff(a, 'http://b.test/*', true)).toEqual({ ok: true });
    expect(await setSiteOff(a, 'https://a.test/*', true)).toEqual({ ok: true });
    expect(data.get(OFF_KEY)).toEqual(['http://b.test/*', 'https://a.test/*']);
    expect([...data.keys()]).toEqual([OFF_KEY]);
    expect(await setSiteOff(a, 'https://a.test/*', false)).toEqual({ ok: true });
    expect(data.get(OFF_KEY)).toEqual(['http://b.test/*']);
  });
  it('a missing, broken or unreadable list counts as empty', async () => {
    for (const bad of [undefined, null, 'x', 5, {}, { 0: 'http://a.test/*' }, [1, null, {}, 'not a pattern', 'http://a.test/*/x', 'http://*/*']]) expect(parseOff(bad), String(bad)).toEqual([]);
    expect(parseOff(['http://a.test/*', 'http://a.test/*', 7])).toEqual(['http://a.test/*']);
    expect(await readOff(area('garbage').a)).toEqual([]);
    expect(await readOff(area(undefined, { get: () => Promise.reject(new Error('x')) }).a)).toEqual([]);
  });
  it('a broken list is replaced by a good one when the user switches a site', async () => {
    const { a, data } = area('garbage');
    expect(await setSiteOff(a, 'http://a.test/*', true)).toEqual({ ok: true });
    expect(data.get(OFF_KEY)).toEqual(['http://a.test/*']);
  });
  it('saving failure keeps the old state and gives an error', async () => {
    const { a, data } = area(['http://a.test/*'], { set: () => Promise.reject(new Error('quota')) });
    expect(await setSiteOff(a, 'http://b.test/*', true)).toEqual({ ok: false, error: 'Could not save: quota' });
    expect(data.get(OFF_KEY)).toEqual(['http://a.test/*']);
    const unreadable = area(undefined, { get: () => Promise.reject(new Error('x')) });
    expect((await setSiteOff(unreadable.a, 'http://b.test/*', true)).ok).toBe(false);
  });
  it('refuses anything that is not one site pattern, and does nothing when nothing changes', async () => {
    const { a, data } = area();
    for (const bad of ['', 'http://*/*', '<all_urls>', 'chrome://x/*', 'http://a.test/x', 'a.test']) expect((await setSiteOff(a, bad, true)).ok, bad).toBe(false);
    expect(await setSiteOff(a, 'http://a.test/*', false)).toEqual({ ok: true });
    expect(data.has(OFF_KEY)).toBe(false);
  });
  it('two changes at once do not undo each other', async () => {
    const { a, data } = area();
    await Promise.all([setSiteOff(a, 'http://a.test/*', true), setSiteOff(a, 'http://b.test/*', true), setSiteOff(a, 'http://c.test/*', true)]);
    expect(data.get(OFF_KEY)).toEqual(['http://a.test/*', 'http://b.test/*', 'http://c.test/*']);
  });
  it('gh-121 AC-6: without Web Locks, three sites switched off at once all end up off', async () => {
    const real = globalThis.navigator;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
    try {
      const { a, data } = area();
      const out = await Promise.all([setSiteOff(a, 'http://a.test/*', true), setSiteOff(a, 'http://b.test/*', true), setSiteOff(a, 'http://c.test/*', true)]);
      expect(out).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
      expect(data.get(OFF_KEY)).toEqual(['http://a.test/*', 'http://b.test/*', 'http://c.test/*']);
    } finally {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: real });
    }
  });
});
