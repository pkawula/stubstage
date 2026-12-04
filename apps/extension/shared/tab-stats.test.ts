import { describe, expect, it, vi } from 'vitest';
import type { Area } from './tab-counters';
import { badgeFor, emptyStats, statsKey, STEP_MS, tabStats, type From, type Stats } from './tab-stats';

function area() {
  const data = new Map<string, unknown>();
  const a: Area = {
    get: async (k) => (k === null || k === undefined ? Object.fromEntries(data) : typeof k === 'string' ? (data.has(k) ? { [k]: structuredClone(data.get(k)) } : {}) : {}),
    set: async (items) => void Object.entries(items).forEach(([k, v]) => data.set(k, structuredClone(v))),
    remove: async (k) => void [k].flat().forEach((x) => data.delete(x)),
  };
  return { a, data };
}
const entry = (n: number, over: object = {}) => ({ n, time: 1, method: 'GET', url: 'http://a.test/x', kind: 'fetch', who: 'real', ...over });
const answer = (n: number, over: object = {}) => entry(n, { who: 'mock', mockId: 'm', mockName: 'Order', cue: 1, cueType: 'response', status: 200, ...over });
const top = (doc = 'top1'): From => ({ frame: 0, doc, site: 'http://a.test/*' });
const sub = (doc: string, parent: string): From => ({ frame: 1, doc, parent, site: 'http://a.test/*' });
const read = async (s: ReturnType<typeof tabStats>, tab = 1) => s.read(tab);

describe('gh-13-14 AC-8: the count of a tab', () => {
  it('counts requests mocks answered, and missed ones, from checked entries only', async () => {
    const { a } = area();
    const s = tabStats(a);
    await s.add(1, top(), [answer(1), answer(2), entry(3), entry(4, { who: 'missed', reason: 'late' }), entry(5, { who: 'aborted' }), { n: 6, junk: true }, 'x', null, { note: 'x', n: 1 }]);
    expect(await read(s)).toMatchObject({ answered: 2, missed: 1, flag: false, site: 'http://a.test/*' });
  });
  it('does not depend on the log limits: 5,000 answers all count', async () => {
    const { a } = area();
    const s = tabStats(a);
    for (let i = 0; i < 5; i++) await s.add(1, top(), Array.from({ length: 1000 }, (_, k) => answer(i * 1000 + k)));
    expect((await read(s)).answered).toBe(5000);
  });
  it('is right for parallel reports (no step is lost) and for frames', async () => {
    const { a } = area();
    const s = tabStats(a);
    await s.add(1, top(), []);
    await Promise.all([
      ...Array.from({ length: 40 }, () => s.add(1, top(), [answer(1)])),
      ...Array.from({ length: 40 }, () => s.add(1, sub('f1', 'top1'), [answer(1)])),
      ...Array.from({ length: 20 }, () => s.add(1, sub('f2', 'f1'), [entry(1, { who: 'missed', reason: 'late' })])),
    ]);
    expect(await read(s)).toMatchObject({ answered: 80, missed: 20 });
  });
  it('is right after a worker stop: a new worker (a new object over the same storage) goes on from the saved counts', async () => {
    const { a } = area();
    await tabStats(a).add(1, top(), [answer(1), answer(2)]);
    const next = tabStats(a);
    await next.add(1, top(), [answer(3)]);
    expect(await read(next)).toMatchObject({ answered: 3 });
  });
  it('tabs are counted apart, and a closed tab is forgotten', async () => {
    const { a, data } = area();
    const s = tabStats(a);
    await s.add(1, top(), [answer(1)]);
    await s.add(2, top(), [answer(1), answer(2)]);
    expect([(await read(s, 1)).answered, (await read(s, 2)).answered]).toEqual([1, 2]);
    await s.close(1);
    expect(data.has(statsKey(1))).toBe(false);
    expect((await read(s, 1)).answered).toBe(0);
  });
  it('a new page load (a top frame with a new document) starts again; the old page\'s late reports are ignored', async () => {
    const { a } = area();
    const s = tabStats(a);
    await s.add(1, top('p1'), [answer(1), answer(2)]);
    await s.add(1, sub('f1', 'p1'), [answer(1)]);
    await s.add(1, top('p2'), []); // the new page's bridge says it started
    expect(await read(s)).toMatchObject({ answered: 0, missed: 0, flag: false, latest: undefined });
    await s.add(1, top('p1'), [answer(9)]); // the old page's last batch (pagehide)
    await s.add(1, sub('f1', 'p1'), [answer(9)]); // the old page's frame
    await s.add(1, sub('f9', 'f1'), [answer(9)]); // a frame inside it, never seen before
    expect((await read(s)).answered).toBe(0);
    await s.add(1, top('p2'), [answer(1)]);
    await s.add(1, sub('g1', 'p2'), [answer(1)]);
    expect((await read(s)).answered).toBe(2);
  });
  it('the same document reporting again is not a new page (pushState is not a page load)', async () => {
    const { a } = area();
    const s = tabStats(a);
    await s.add(1, top('p1'), [answer(1)]);
    await s.add(1, top('p1'), [answer(2)]);
    expect((await read(s)).answered).toBe(2);
  });
  it('a missed message sets the flag (also with the log off); a late one from an old page does not', async () => {
    const { a } = area();
    const s = tabStats(a);
    await s.add(1, top('p1'), []);
    await s.flag(1, top('p1'));
    expect((await read(s)).flag).toBe(true);
    await s.add(1, top('p2'), []);
    expect((await read(s)).flag).toBe(false);
    await s.flag(1, top('p1'));
    expect((await read(s)).flag).toBe(false);
  });
  it('never throws when storage fails, and goes on after', async () => {
    const { a } = area();
    let fail = true;
    const broken: Area = { ...a, set: async (i) => (fail ? Promise.reject(new Error('quota')) : a.set(i)) };
    const s = tabStats(broken);
    await expect(s.add(1, top(), [answer(1)])).resolves.toBeUndefined();
    fail = false;
    await s.add(1, top(), [answer(2)]);
    expect((await read(s)).answered).toBe(1);
  });
  it('keeps the saved record small however many frames and pages come', async () => {
    const { a, data } = area();
    const s = tabStats(a);
    for (let i = 0; i < 400; i++) {
      await s.add(1, top(`p${i}`), []);
      await s.add(1, sub(`f${i}`, `p${i}`), [answer(1)]);
    }
    const stats = data.get(statsKey(1)) as Stats;
    expect(stats.retired.length).toBeLessThanOrEqual(600);
    expect(Object.keys(stats.docs).length).toBeLessThanOrEqual(300);
  });
});

describe('gh-13-14 AC-8: the badge', () => {
  const stats = (over: Partial<Stats>): Stats => ({ ...emptyStats(), ...over });
  it('shows the count, "999+" above 999, and nothing at 0', () => {
    expect(badgeFor(stats({}), false).text).toBe('');
    expect(badgeFor(stats({ answered: 1 }), false)).toEqual({ text: '1', title: 'Stubstage: 1 request answered by mocks' });
    expect(badgeFor(stats({ answered: 999 }), false).text).toBe('999');
    expect(badgeFor(stats({ answered: 1000 }), false).text).toBe('999+');
    expect(badgeFor(stats({ answered: 123456 }), false).text).toBe('999+');
  });
  it('any missed request shows "!" instead, and the hover text gives both facts', () => {
    const b = badgeFor(stats({ answered: 5, missed: 2 }), false);
    expect(b.text).toBe('!');
    expect(b.title).toContain('2 requests not mocked');
    expect(b.title).toContain('5 requests answered');
    expect(badgeFor(stats({ flag: true }), false)).toMatchObject({ text: '!' });
    expect(badgeFor(stats({ flag: true, answered: 1 }), false).title).toContain('1 request answered');
  });
  it('an off site shows no badge, and the hover text says off', () => {
    expect(badgeFor(stats({ answered: 5, missed: 1 }), true, 'a.test')).toEqual({ text: '', title: 'Stubstage is off for a.test' });
  });
});

describe('gh-13-14 AC-4: the latest answer and its next cue', () => {
  it('keeps the latest answer with its next cue, from the newest entry', async () => {
    const { a } = area();
    const s = tabStats(a);
    await s.add(1, top(), [answer(1, { next: 2 }), answer(2, { next: 0, mockId: 'n', mockName: 'Other' })]);
    expect((await read(s)).latest).toEqual({ id: 'n', name: 'Other', next: 0 });
  });
  it('no line when the latest answer has no certain next (random, time), and none before the first answer', async () => {
    const { a } = area();
    const s = tabStats(a);
    expect((await read(s)).latest).toBeUndefined();
    await s.add(1, top(), [answer(1, { next: 2 })]);
    await s.add(1, top(), [answer(2)]);
    expect((await read(s)).latest).toBeUndefined();
  });
  it('a real or missed request does not replace the latest answer', async () => {
    const { a } = area();
    const s = tabStats(a);
    await s.add(1, top(), [answer(1, { next: 2 }), entry(2)]);
    expect((await read(s)).latest?.next).toBe(2);
  });
  it('goes on restart (that mock or all), edit or removal of the mock, site switched off, and a new page load', async () => {
    const { a } = area();
    const s = tabStats(a);
    const fresh = async () => void (await s.add(1, top('p'), [answer(1, { next: 2 })]));
    await fresh();
    await s.restart(1, 'other');
    expect((await read(s)).latest).toBeDefined();
    await s.restart(1, 'm');
    expect((await read(s)).latest).toBeUndefined();
    await fresh();
    await s.restart(1);
    expect((await read(s)).latest).toBeUndefined();
    await fresh();
    await s.forMocks(['x']);
    expect((await read(s)).latest).toBeDefined();
    await s.forMocks(['m']);
    expect((await read(s)).latest).toBeUndefined();
    await fresh();
    await s.forSites(['http://b.test/*']);
    expect((await read(s)).latest).toBeDefined();
    await s.forSites(['http://a.test/*']);
    expect((await read(s)).latest).toBeUndefined();
    await fresh();
    await s.add(1, top('p2'), []);
    expect((await read(s)).latest).toBeUndefined();
  });
  it('a site switched off clears only that site\'s tabs, and keeps the count', async () => {
    const { a } = area();
    const s = tabStats(a);
    await s.add(1, top(), [answer(1, { next: 2 })]);
    await s.add(2, { frame: 0, doc: 'x', site: 'http://b.test/*' }, [answer(1, { next: 2 })]);
    await s.forSites(['http://a.test/*']);
    expect((await read(s, 1)).latest).toBeUndefined();
    expect((await read(s, 1)).answered).toBe(1);
    expect((await read(s, 2)).latest).toBeDefined();
  });
});

describe('gh-13-14 AC-22: the cue that last answered', () => {
  it('keeps the mock and cue of the newest answer, also when the next cue is not certain', async () => {
    const { a } = area();
    const s = tabStats(a);
    expect((await read(s)).played).toBeUndefined();
    await s.add(1, top(), [answer(1, { cue: 1, next: 2 }), answer(2, { cue: 2 })]);
    expect((await read(s)).played).toEqual({ id: 'm', cue: 2 });
    await s.add(1, top(), [entry(3), entry(4, { who: 'missed', reason: 'late' })]);
    expect((await read(s)).played).toEqual({ id: 'm', cue: 2 });
  });
  it('goes on restart (that mock or all), edit or removal, site switched off, and a new page load; other tabs stay', async () => {
    const { a } = area();
    const s = tabStats(a);
    const fresh = async () => void (await s.add(1, top('p'), [answer(1, { cue: 2 })]));
    await fresh();
    await s.restart(1, 'other');
    expect((await read(s)).played).toBeDefined();
    await s.restart(1, 'm');
    expect((await read(s)).played).toBeUndefined();
    await fresh();
    await s.restart(1);
    expect((await read(s)).played).toBeUndefined();
    await fresh();
    await s.forMocks(['x']);
    expect((await read(s)).played).toBeDefined();
    await s.forMocks(['m']);
    expect((await read(s)).played).toBeUndefined();
    await fresh();
    await s.forSites(['http://a.test/*']);
    expect((await read(s)).played).toBeUndefined();
    await fresh();
    await s.add(1, top('p2'), []);
    expect((await read(s)).played).toBeUndefined();
  });
});

describe('gh-13-14 AC-8: a storage that hangs', () => {
  it('gives up a step after a while, shows a bare `!` for a miss, and the steps after it work', async () => {
    vi.useFakeTimers();
    try {
      const { a } = area();
      let hang = true;
      const slow: Area = { ...a, get: (k) => (hang ? new Promise(() => {}) : a.get(k)) };
      const painted: [number, Stats][] = [];
      const s = tabStats(slow, { changed: (t, st) => void painted.push([t, st]) });
      const missed = s.flag(1, top());
      await vi.advanceTimersByTimeAsync(STEP_MS + 10);
      await missed;
      expect(painted).toHaveLength(1);
      expect(badgeFor(painted[0]![1], false).text).toBe('!');
      hang = false;
      await s.add(1, top(), [answer(1)]);
      expect((await s.read(1)).answered).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
