import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installFetch, installStage, pickCue, type CueDef, type MockDef, type Tally } from './index';

// Run C of issues 7-11: sequences and counters (AC-13 to 16, and the engine half of 17 and 18).
const API = 'https://shop.test/api/items';
const mk = (sequence: Partial<NonNullable<MockDef['sequence']>> & { cues: CueDef[] }, over: Partial<MockDef> = {}): MockDef => ({
  id: 'm',
  name: 'm',
  enabled: true,
  match: { url: { type: 'contains', value: '/api/' } },
  sequence: { pick: 'order', ...sequence },
  ...over,
});
const r = (status: number, over: object = {}): CueDef => ({ type: 'response', status, ...over }) as CueDef;
const statusOf = (c: CueDef) => (c.type === 'response' ? c.status : c.type);
const run = (m: MockDef, n: number, random?: () => number) => Array.from({ length: n }, (_, i) => statusOf(pickCue(m, { calls: i, elapsed: 0 }, random)));

function setup(mocks: MockDef[], options: Parameters<typeof installFetch>[1] = {}) {
  const real = vi.fn<typeof fetch>(async () => new Response('real'));
  const page = { fetch: real as typeof fetch };
  const stage = installFetch(page, options);
  stage.setMocks(mocks);
  const get = async (path = API) => {
    const res = await page.fetch(path);
    return res.status === 200 && (await res.clone().text()) === 'real' ? 'real' : res.status;
  };
  return { page, real, stage, get };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('AC-13 order', () => {
  it('plays each cue `repeat` times (1 by default), then stays on the last', () => {
    expect(run(mk({ cues: [r(1 + 200), r(2 + 200, { repeat: 2 }), r(3 + 200)] }), 7)).toEqual([201, 202, 202, 203, 203, 203, 203]);
  });
  it('after: loop starts again, after: real goes to the real server, after: last is the default', () => {
    const cues = [r(201), r(202, { repeat: 2 })];
    expect(run(mk({ after: 'loop', cues }), 7)).toEqual([201, 202, 202, 201, 202, 202, 201]);
    expect(run(mk({ after: 'real', cues }), 5)).toEqual([201, 202, 202, 'real', 'real']);
    expect(run(mk({ after: 'last', cues }), 5)).toEqual([201, 202, 202, 202, 202]);
  });
  it('works live in fetch, with the counter reset by an edit and kept for an unchanged mock', async () => {
    const m = mk({ after: 'real', cues: [r(201, { repeat: 2 }), r(202)] });
    const { stage, get } = setup([m]);
    expect([await get(), await get(), await get(), await get()]).toEqual([201, 201, 202, 'real']);
    stage.setMocks([m]);
    expect(await get()).toBe('real');
    stage.setMocks([{ ...m, name: 'edited' }]);
    expect(await get()).toBe(201);
  });
});

describe('AC-14 random', () => {
  const m = mk({ pick: 'random', cues: [r(201), r(202, { weight: 3 }), r(203, { weight: 0 })] });
  it('follows the weights (1 by default) with the random source', () => {
    // total weight 4: [0, .25) -> first, [.25, 1) -> second
    const at = (x: number) => statusOf(pickCue(m, { calls: 0, elapsed: 0 }, () => x));
    expect([0, 0.24, 0.25, 0.5, 0.99999].map(at)).toEqual([201, 201, 202, 202, 202]);
  });
  it('never plays weight 0, and goes to the real server when all are 0', () => {
    const at = (x: number) => statusOf(pickCue(m, { calls: 0, elapsed: 0 }, () => x));
    expect([0.999999999, 1 - Number.EPSILON].map(at)).not.toContain(203);
    expect(statusOf(pickCue(mk({ pick: 'random', cues: [r(201, { weight: 0 }), r(202, { weight: 0 })] }), { calls: 0, elapsed: 0 }, () => 0))).toBe('real');
  });
  it('is used live', async () => {
    const values = [0, 0.9, 0];
    const { get } = setup([m], { random: () => values.shift()! });
    expect([await get(), await get(), await get()]).toEqual([201, 202, 201]);
  });
});

describe('AC-15 call and time', () => {
  it('call: the first cue whose range fits plays; a cue without a range always fits; none fits: real', () => {
    const m = mk({ pick: 'call', cues: [r(201, { calls: { to: 2 } }), r(202, { calls: { from: 3, to: 3 } }), r(203, { calls: { from: 5 } })] });
    expect(run(m, 6)).toEqual([201, 201, 202, 'real', 203, 203]);
    expect(run(mk({ pick: 'call', cues: [r(201, { calls: { to: 1 } }), r(202)] }), 3)).toEqual([201, 202, 202]);
  });
  it('time: ms since the first call, both ends included', () => {
    const m = mk({ pick: 'time', cues: [r(201, { time: { to: 100 } }), r(202, { time: { from: 101, to: 200 } }), r(203, { time: { from: 300 } })] });
    const at = (elapsed: number) => statusOf(pickCue(m, { calls: 0, elapsed }));
    expect([0, 100, 101, 200, 201, 299, 300, 9999].map(at)).toEqual([201, 201, 202, 202, 'real', 'real', 203, 203]);
  });
  it('time is counted from the counter first call, with an injected clock', async () => {
    let t = 1000;
    const m = mk({ pick: 'time', cues: [r(201, { time: { to: 50 } }), r(202, { time: { from: 51 } })] });
    const { get } = setup([m], { now: () => t });
    expect(await get()).toBe(201);
    t = 1050;
    expect(await get()).toBe(201);
    t = 1051;
    expect(await get()).toBe(202);
  });
  it('repeat and after are ignored outside order', () => {
    const m = mk({ pick: 'call', after: 'real', cues: [r(201, { repeat: 5 }), r(202, { calls: { from: 2 } })] });
    expect(run(m, 4)).toEqual([201, 201, 201, 201]);
    expect(run(mk({ pick: 'call', after: 'loop', cues: [r(201, { calls: { to: 1 } })] }), 3)).toEqual([201, 'real', 'real']);
  });
});

describe('AC-16 counterBy', () => {
  const m = mk({ counterBy: 'path', cues: [r(201), r(202), r(203)] }, { match: { url: { type: 'contains', value: '/api/' } } });
  it('each path has its own counter', async () => {
    const { get } = setup([m]);
    const a = 'https://shop.test/api/a?x=1';
    const b = 'https://shop.test/api/b';
    expect([await get(a), await get(b), await get(a), await get('https://shop.test/api/a?x=2'), await get(b)]).toEqual([201, 201, 202, 203, 202]);
  });
  it('each value of the query key has its own counter, and a missing key is an empty value', async () => {
    const { get } = setup([{ ...m, sequence: { ...m.sequence!, counterBy: 'id' } }]);
    const u = (q: string) => `https://shop.test/api/a${q}`;
    expect([await get(u('?id=1')), await get(u('?id=2')), await get(u('?id=1')), await get(u('')), await get(u('?id=')), await get(u('?other=1'))]).toEqual([201, 201, 202, 201, 202, 203]);
  });
  it('parallel calls each get their own cue', async () => {
    const { get } = setup([mk({ cues: [r(201, { delay: 10 }), r(202, { delay: 5 }), r(203)] })]);
    const all = Promise.all([get(), get(), get()]);
    await vi.advanceTimersByTimeAsync(20);
    expect((await all).sort()).toEqual([201, 202, 203]);
  });
});

describe('AC-16 and AC-17 tab counters (engine side)', () => {
  /** A tab counter that hands out call numbers one at a time, like the background does. */
  const tabStore = () => {
    const seen = new Map<string, { calls: number; first: number }>();
    const calls: [string, string][] = [];
    const tab = vi.fn(async (id: string, key: string): Promise<Tally> => {
      calls.push([id, key]);
      const k = `${id}|${key}`;
      const c = seen.get(k) ?? { calls: 0, first: Date.now() };
      seen.set(k, { ...c, calls: c.calls + 1 });
      return { calls: c.calls, elapsed: Date.now() - c.first };
    });
    return { tab, calls };
  };
  const tabbed = mk({ count: 'tab', counterBy: 'path', cues: [r(201), r(202), r(203)] });
  it('takes the call number from the tab counter, keyed by mock and counterBy value', async () => {
    const { tab, calls } = tabStore();
    const { get } = setup([tabbed], { tab });
    expect([await get('https://shop.test/api/a'), await get('https://shop.test/api/a'), await get('https://shop.test/api/b')]).toEqual([201, 202, 201]);
    expect(calls).toEqual([['m', '/api/a'], ['m', '/api/a'], ['m', '/api/b']]);
  });
  it('is shared by two pages (frames) that use the same store, while page counters are alone', async () => {
    const { tab } = tabStore();
    const one = setup([tabbed], { tab });
    const two = setup([tabbed], { tab });
    expect([await one.get(), await two.get(), await one.get()]).toEqual([201, 202, 203]);
    const plain = mk({ cues: [r(201), r(202)] });
    const a = setup([plain]);
    const b = setup([plain]);
    expect([await a.get(), await b.get()]).toEqual([201, 201]);
  });
  it('parallel calls each get their own cue', async () => {
    const { tab } = tabStore();
    const { get } = setup([tabbed], { tab });
    expect((await Promise.all([get(), get(), get()])).sort()).toEqual([201, 202, 203]);
  });
  it('the tab counter drives time and call picking', async () => {
    const tab = async () => ({ calls: 1, elapsed: 120 });
    const { get } = setup([mk({ pick: 'time', count: 'tab', cues: [r(201, { time: { to: 100 } }), r(202, { time: { from: 101 } })] })], { tab });
    expect(await get()).toBe(202);
  });
  it('without an answer in 1 s the request goes to the real server and shows the miss', async () => {
    const onMissed = vi.fn();
    const { get, real } = setup([tabbed], { tab: () => new Promise<never>(() => {}), onMissed });
    const p = get();
    await vi.advanceTimersByTimeAsync(999);
    expect(onMissed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(await p).toBe('real');
    expect([real.mock.calls.length, onMissed.mock.calls.length]).toEqual([1, 1]);
  });
  it('a failing tab counter, or none at all, is handled the same way', async () => {
    const onMissed = vi.fn();
    const a = setup([tabbed], { tab: () => Promise.reject(new Error('worker')), onMissed });
    expect(await a.get()).toBe('real');
    const b = setup([tabbed], { onMissed });
    expect(await b.get()).toBe('real');
    expect(onMissed).toHaveBeenCalledTimes(2);
  });
  it('an abort while waiting for the counter rejects with the reason and the request is not sent', async () => {
    const ctl = new AbortController();
    const { page, real } = setup([tabbed], { tab: () => new Promise<never>(() => {}) });
    const p = page.fetch(API, { signal: ctl.signal });
    const seen = expect(p).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(10);
    ctl.abort();
    await seen;
    expect(real).not.toHaveBeenCalled();
  });
});

describe('AC-17 and AC-18 page counters, edits and restart', () => {
  it('edited, removed and switched-off mocks start again; an unchanged one does not', async () => {
    const m = mk({ cues: [r(201), r(202), r(203)] });
    const { stage, get } = setup([m]);
    await get();
    stage.setMocks([m, mk({ cues: [r(300)] }, { id: 'other' })]);
    expect(await get()).toBe(202);
    stage.setMocks([{ ...m, enabled: false }]);
    stage.setMocks([m]);
    expect(await get()).toBe(201);
  });
  it('restart() starts one mock, or all, again without touching answered requests', async () => {
    const a = mk({ cues: [r(201), r(202)] }, { id: 'a', match: { url: { type: 'contains', value: '/a' } } });
    const b = mk({ cues: [r(301), r(302)] }, { id: 'b', match: { url: { type: 'contains', value: '/b' } } });
    const page = { fetch: vi.fn<typeof fetch>(async () => new Response('real')) as typeof fetch };
    const engineStage = installStage(page, {});
    engineStage.setMocks([a, b]);
    const get = async (p: string) => (await page.fetch('https://shop.test' + p)).status;
    const first = await page.fetch('https://shop.test/a');
    await get('/b');
    engineStage.restart('a');
    expect([await get('/a'), await get('/b')]).toEqual([201, 302]);
    engineStage.restart();
    expect([await get('/a'), await get('/b')]).toEqual([201, 301]);
    expect(first.status).toBe(201);
  });
});
