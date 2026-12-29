import { describe, expect, it, vi } from 'vitest';
import { checkMatch, installFetch, isActive, matches, selectMock, testMock, unsupportedReasons, urlMatches, type MockDef, type RequestSample, type SceneDef } from './index';

type Match = MockDef['match'];
type Pattern = NonNullable<Match['url']>;
const u = (type: Pattern['type'], value: string): Pattern => ({ type, value });
const url = (type: Pattern['type'], value: string, target: string) => urlMatches(u(type, value), target).pass;
const sample = (over: Partial<RequestSample> = {}): RequestSample => ({ method: 'GET', url: 'https://a.test/api/orders/7?x=1', ...over });

describe('AC-15 method', () => {
  it('ignores case, and no list means any', () => {
    expect(matches({ methods: ['get'] }, sample())).toBe(true);
    expect(matches({ methods: ['POST', 'Get'] }, sample({ method: 'get' }))).toBe(true);
    expect(matches({ methods: ['POST'] }, sample())).toBe(false);
    expect(matches({}, sample({ method: 'PURGE' }))).toBe(true);
  });
});

describe('AC-16 url patterns', () => {
  it('exact', () => {
    expect(url('exact', 'https://a.test/api/orders/7', 'https://a.test/api/orders/7')).toBe(true);
    expect(url('exact', 'https://a.test/api/orders/7', 'https://a.test/api/orders/7?x=1')).toBe(true); // query ignored
    expect(url('exact', 'https://a.test/api/orders/7?x=1', 'https://a.test/api/orders/7?x=1')).toBe(true);
    expect(url('exact', 'https://a.test/api/orders/7?x=1', 'https://a.test/api/orders/7?x=2')).toBe(false);
    expect(url('exact', 'https://a.test/api/orders/7?x=1', 'https://a.test/api/orders/7')).toBe(false);
    expect(url('exact', 'https://a.test/api/orders', 'https://a.test/api/orders/')).toBe(false); // trailing slash counts
    expect(url('exact', 'https://a.test/api/Orders', 'https://a.test/api/orders')).toBe(false); // path case
    expect(url('exact', 'https://A.test/api', 'https://a.test/api')).toBe(true); // host case is not part of the path
    expect(url('exact', 'https://a.test/api#top', 'https://a.test/api#other')).toBe(true); // fragments
  });
  it('a pattern starting with / is compared with the path on any host', () => {
    expect(url('exact', '/api/orders/7', 'https://a.test/api/orders/7')).toBe(true);
    expect(url('exact', '/api/orders/7', 'https://other.test:8080/api/orders/7?q=1')).toBe(true);
    expect(url('exact', '/api/orders/7?q=1', 'https://other.test/api/orders/7?q=1')).toBe(true);
    expect(url('exact', '/api/orders/7?q=1', 'https://other.test/api/orders/7')).toBe(false);
    expect(url('wildcard', '/api/*', 'https://z.test/api/x/y')).toBe(true);
    expect(url('wildcard', '/api/*', 'https://z.test/v2/api/x')).toBe(false);
    expect(url('param', '/api/orders/:id', 'https://z.test/api/orders/9')).toBe(true);
    // contains and regex see the whole URL, so "/" does not make them path-only
    expect(url('contains', '/api/orders', 'https://z.test/api/orders/9')).toBe(true);
    expect(url('contains', 'https://z.test/api', 'https://z.test/api/orders/9')).toBe(true);
    expect(url('regex', '^/api', 'https://z.test/api/orders/9')).toBe(false);
    expect(url('regex', '^https://z\\.test/api', 'https://z.test/api/orders/9')).toBe(true);
  });
  it('contains', () => {
    expect(url('contains', 'orders/7', 'https://a.test/api/orders/7?x=1')).toBe(true);
    expect(url('contains', 'x=1', 'https://a.test/api/orders/7?x=1')).toBe(true);
    expect(url('contains', 'Orders', 'https://a.test/api/orders/7')).toBe(false);
    expect(url('contains', 'orders#frag', 'https://a.test/api/orders#frag')).toBe(true); // pattern fragment dropped
  });
  it('wildcard', () => {
    expect(url('wildcard', 'https://a.test/api/*', 'https://a.test/api/orders/7')).toBe(true);
    expect(url('wildcard', 'https://a.test/api/*/7', 'https://a.test/api/orders/7')).toBe(true);
    expect(url('wildcard', 'https://a.test/api/*/7', 'https://a.test/api/orders/8')).toBe(false);
    expect(url('wildcard', 'https://a.test/api/*', 'https://a.test/api/orders?x=1')).toBe(true);
    expect(url('wildcard', 'https://a.test/api/orders*', 'https://a.test/api/orders?x=1')).toBe(true);
    expect(url('wildcard', 'https://a.test/a.c', 'https://a.test/abc')).toBe(false); // dot is a dot
    expect(url('wildcard', 'https://a.test/api?x=*', 'https://a.test/api?x=2&y=3')).toBe(true);
    expect(url('wildcard', 'https://a.test/api?x=*', 'https://a.test/api')).toBe(false);
  });
  it('regex is found anywhere', () => {
    expect(url('regex', 'orders/\\d+', 'https://a.test/api/orders/7')).toBe(true);
    expect(url('regex', '^orders', 'https://a.test/api/orders/7')).toBe(false);
    expect(url('regex', 'x=1$', 'https://a.test/api/orders/7?x=1#f')).toBe(true);
  });
  it('param', () => {
    expect(url('param', '/api/orders/:id', 'https://a.test/api/orders/7')).toBe(true);
    expect(url('param', '/api/orders/:id', 'https://a.test/api/orders/7?x=1')).toBe(true);
    expect(url('param', '/api/orders/:id', 'https://a.test/api/orders/')).toBe(false); // non-empty
    expect(url('param', '/api/orders/:id', 'https://a.test/api/orders/7/items')).toBe(false); // one segment
    expect(url('param', '/api/:kind/:id', 'https://a.test/api/orders/7')).toBe(true);
    expect(url('param', '/api/orders/:id', 'https://a.test/api/Orders/7')).toBe(false);
    expect(url('param', '/api/orders/:id/', 'https://a.test/api/orders/7')).toBe(false); // trailing slash counts
    expect(url('param', 'https://a.test/api/orders/:id', 'https://a.test/api/orders/7')).toBe(true);
    expect(url('param', 'https://a.test/api/orders/:id', 'https://b.test/api/orders/7')).toBe(false);
  });
});

describe('AC-17 query and headers', () => {
  const q = (c: NonNullable<Match['query']>, s: string) => matches({ query: c }, sample({ url: 'https://a.test/p?' + s }));
  it('query operators', () => {
    expect(q({ a: { equals: '1' } }, 'a=1')).toBe(true);
    expect(q({ a: { equals: '1' } }, 'a=12')).toBe(false);
    expect(q({ a: { equals: '1' } }, 'b=1')).toBe(false);
    expect(q({ a: { contains: 'b' } }, 'a=abc')).toBe(true);
    expect(q({ a: { regex: '^a.c$' } }, 'a=abc')).toBe(true);
    expect(q({ a: { regex: '^a.c$' } }, 'a=abcd')).toBe(false);
    expect(q({ a: { present: true } }, 'a=')).toBe(true);
    expect(q({ a: { present: true } }, 'b=1')).toBe(false);
    expect(q({ a: { absent: true } }, 'b=1')).toBe(true);
    expect(q({ a: { absent: true } }, 'a=1')).toBe(false);
  });
  it('repeated keys: any one value may match', () => {
    expect(q({ a: { equals: '2' } }, 'a=1&a=2&a=3')).toBe(true);
    expect(q({ a: { equals: '9' } }, 'a=1&a=2')).toBe(false);
    expect(q({ a: { absent: true } }, 'a=1&a=2')).toBe(false);
  });
  it('several entries must all hold', () => {
    expect(q({ a: { equals: '1' }, b: { absent: true } }, 'a=1')).toBe(true);
    expect(q({ a: { equals: '1' }, b: { absent: true } }, 'a=1&b=2')).toBe(false);
  });
  it('headers: names are case-insensitive', () => {
    const h = (c: NonNullable<Match['headers']>, headers: RequestSample['headers']) => matches({ headers: c }, sample({ headers }));
    expect(h({ 'X-Token': { equals: 'abc' } }, { 'x-token': 'abc' })).toBe(true);
    expect(h({ 'x-token': { equals: 'abc' } }, { 'X-TOKEN': 'abc' })).toBe(true);
    expect(h({ 'x-token': { equals: 'abc' } }, { 'x-token': 'abd' })).toBe(false);
    expect(h({ 'x-token': { present: true } }, undefined)).toBe(false);
    expect(h({ 'x-token': { absent: true } }, undefined)).toBe(true);
    expect(h({ accept: { contains: 'json' } }, { Accept: ['text/html', 'application/json'] })).toBe(true);
    expect(h({ accept: { regex: 'js.n$' } }, { Accept: 'application/json' })).toBe(true);
  });
});

describe('AC-18 body', () => {
  const b = (c: NonNullable<Match['body']>, body: string | undefined) => matches({ body: c }, sample({ ...(body === undefined ? {} : { body }) }));
  it('text conditions', () => {
    expect(b({ equals: 'abc' }, 'abc')).toBe(true);
    expect(b({ equals: 'abc' }, 'abcd')).toBe(false);
    expect(b({ contains: 'bc' }, 'abcd')).toBe(true);
    expect(b({ regex: 'b+c' }, 'abbcd')).toBe(true);
    expect(b({ regex: '^b' }, 'abbcd')).toBe(false);
  });
  it('json contains at least these fields; arrays must be equal', () => {
    expect(b({ json: { a: 1 } }, '{"a":1,"b":2}')).toBe(true);
    expect(b({ json: { a: 2 } }, '{"a":1,"b":2}')).toBe(false);
    expect(b({ json: { a: { c: 1 } } }, '{"a":{"c":1,"d":2}}')).toBe(true);
    expect(b({ json: { a: [1, 2] } }, '{"a":[1,2]}')).toBe(true);
    expect(b({ json: { a: [1, 2] } }, '{"a":[1,2,3]}')).toBe(false);
    expect(b({ json: { a: [{ x: 1 }] } }, '{"a":[{"x":1,"y":2}]}')).toBe(false);
    expect(b({ json: { a: null } }, '{"a":null}')).toBe(true);
    expect(b({ json: { a: null } }, '{}')).toBe(false);
    expect(b({ json: {} }, '{"a":1}')).toBe(true);
    expect(b({ json: [1] }, '[1]')).toBe(true);
    expect(b({ json: { a: 1 } }, '[1]')).toBe(false);
  });
  it('missing, unreadable or non-JSON body is a non-match and never throws', () => {
    expect(b({ equals: '' }, undefined)).toBe(false);
    expect(b({ contains: 'x' }, undefined)).toBe(false);
    expect(b({ json: { a: 1 } }, 'not json')).toBe(false);
    expect(b({ json: {} }, '')).toBe(false);
    expect(checkMatch({ body: { json: { a: 1 } } }, sample({ body: '{' }))[0]?.detail).toBe('Body is not JSON');
  });
  it('gh-51 AC-2: GraphQL operation and variables: extra variables are ignored, lists must be equal', () => {
    const c = { json: { operationName: 'A', variables: { id: 1, tags: ['a'] } } };
    const req = (variables: unknown) => b(c, JSON.stringify({ operationName: 'A', query: 'query A { a }', variables }));
    expect(req({ id: 1, tags: ['a'] })).toBe(true);
    expect(req({ id: 1, tags: ['a'], extra: true })).toBe(true);
    expect(req({ id: 2, tags: ['a'] })).toBe(false);
    expect(req({ tags: ['a'] })).toBe(false);
    expect(req({ id: 1, tags: ['a', 'b'] })).toBe(false);
  });
  it('all given body conditions must hold', () => {
    expect(b({ contains: 'a', json: { a: 1 } }, '{"a":1}')).toBe(true);
    expect(b({ contains: 'zzz', json: { a: 1 } }, '{"a":1}')).toBe(false);
  });
});

describe('AC-19 page url', () => {
  it('uses the sample page url; unknown page url fails', () => {
    const m: Match = { pageUrl: u('wildcard', 'https://app.test/*') };
    expect(matches(m, sample({ pageUrl: 'https://app.test/checkout' }))).toBe(true);
    expect(matches(m, sample({ pageUrl: 'https://other.test/checkout' }))).toBe(false);
    expect(matches(m, sample())).toBe(false);
  });
  it('the page script passes the requesting frame\'s own address at request time', async () => {
    const real = vi.fn<typeof fetch>(async () => new Response('real'));
    const frame = { fetch: real as typeof fetch, location: { href: 'https://app.test/one#x' } };
    const stage = installFetch(frame);
    stage.setMocks([
      {
        id: 'p',
        name: 'p',
        enabled: true,
        match: { methods: ['GET'], url: u('exact', '/api/x'), pageUrl: u('exact', 'https://app.test/two') },
        sequence: { pick: 'order', cues: [{ type: 'response', status: 200 }] },
      },
    ]);
    expect(await (await frame.fetch('https://a.test/api/x')).text()).toBe('real');
    frame.location.href = 'https://app.test/two'; // navigated (pushState) before the next request
    expect((await frame.fetch('https://a.test/api/x')).status).toBe(200);
  });
});

// --- AC-20 ---
const FULL: Match = {
  methods: ['POST'],
  url: u('param', '/api/orders/:id'),
  query: { page: { equals: '2' } },
  headers: { 'x-a': { equals: 'b' } },
  body: { json: { k: 1 } },
  pageUrl: u('contains', 'app.test'),
};
const GOOD: RequestSample = {
  method: 'post',
  url: 'https://a.test/api/orders/7?page=2',
  headers: { 'X-A': 'b' },
  body: '{"k":1,"z":0}',
  pageUrl: 'https://app.test/home',
};
/** One way to break each condition. */
const BREAK: Record<keyof Match, (s: RequestSample) => RequestSample> = {
  methods: (s) => ({ ...s, method: 'GET' }),
  url: (s) => ({ ...s, url: 'https://a.test/api/other/7?page=2' }),
  query: (s) => ({ ...s, url: 'https://a.test/api/orders/7?page=3' }),
  headers: (s) => ({ ...s, headers: { 'X-A': 'c' } }),
  body: (s) => ({ ...s, body: '{"k":2}' }),
  pageUrl: (s) => ({ ...s, pageUrl: 'https://elsewhere.test/' }),
};
const KEYS = Object.keys(FULL) as (keyof Match)[];

function subsets(): (keyof Match)[][] {
  const out: (keyof Match)[][] = [];
  for (let mask = 1; mask < 1 << KEYS.length; mask++) {
    const set = KEYS.filter((_, i) => mask & (1 << i));
    if (set.length === 1 || set.length === 2 || set.length === KEYS.length) out.push(set);
  }
  return out;
}

describe('AC-20 every condition alone, every pair, all together', () => {
  const cases = subsets();
  it('covers 6 + 15 + 1 combinations', () => expect(cases).toHaveLength(22));
  for (const set of cases) {
    it(`${set.join(' + ')}: match and each miss`, () => {
      const match = Object.fromEntries(set.map((k) => [k, FULL[k]])) as Match;
      expect(matches(match, GOOD)).toBe(true);
      for (const k of set) expect(matches(match, BREAK[k](GOOD)), `breaking ${k}`).toBe(false);
    });
  }
  it('a condition outside the match does not matter', () => {
    expect(matches({ methods: ['POST'] }, BREAK.url(GOOD))).toBe(true);
  });
});

describe('AC-20 first active mock wins', () => {
  const mk = (id: string, over: Partial<MockDef> = {}): MockDef => ({
    id,
    name: id,
    enabled: true,
    match: { url: u('contains', '/api') },
    sequence: { pick: 'order', cues: [{ type: 'response', status: 200 }] },
    ...over,
  });
  const scenes: SceneDef[] = [
    { id: 'on', name: 'on', enabled: true },
    { id: 'off', name: 'off', enabled: false },
  ];
  it('picks by order and skips inactive ones', () => {
    const s = sample();
    expect(selectMock([mk('a'), mk('b')], scenes, s)?.id).toBe('a');
    expect(selectMock([mk('a', { enabled: false }), mk('b')], scenes, s)?.id).toBe('b');
    expect(selectMock([mk('a', { sceneId: 'off' }), mk('b', { sceneId: 'on' })], scenes, s)?.id).toBe('b');
    expect(selectMock([mk('a', { match: { methods: ['POST'] } }), mk('b')], scenes, s)?.id).toBe('b');
    expect(selectMock([mk('a', { enabled: false })], scenes, s)).toBeUndefined();
    expect(isActive(mk('a', { sceneId: 'off' }), scenes)).toBe(false);
  });
});

// --- AC-21 ---
describe('AC-21 test API', () => {
  const scenes: SceneDef[] = [{ id: 'off', name: 'Off', enabled: false }];
  const resp: NonNullable<MockDef['sequence']> = { pick: 'order', cues: [{ type: 'response', status: 200 }] };
  const mocks: MockDef[] = [
    { id: 'first', name: 'First', enabled: true, match: { url: u('contains', '/api') }, sequence: resp },
    { id: 'full', name: 'Full', enabled: true, match: FULL, sequence: resp },
    { id: 'off', name: 'Off mock', enabled: false, match: {}, sequence: resp },
    { id: 'scened', name: 'In off scene', enabled: true, sceneId: 'off', match: {}, sequence: resp },
    { id: 'rnd', name: 'Random', enabled: true, match: {}, sequence: { pick: 'order', cues: [{ type: 'stream', kind: 'websocket', steps: [], end: 'close' }, { type: 'response', status: 200 }] } },
    { id: 'skipme', name: 'Skip', enabled: true, match: { url: u('contains', '/zzz') }, sequence: resp },
  ];
  const file = { mocks, scenes };
  const bad = sample({ method: 'GET', url: 'https://a.test/zzz' });

  it('reports every condition with expected and actual', () => {
    const r = testMock({ mocks: [mocks[1]!], scenes }, 'full', { ...GOOD, method: 'GET', body: '{"k":2}' })!;
    expect(r.conditions.map((c) => [c.condition, c.pass])).toEqual([
      ['methods', false],
      ['url', true],
      ['pageUrl', true],
      ['query.page', true],
      ['headers.x-a', true],
      ['body', false],
    ]);
    expect(r.conditions[0]).toMatchObject({ expected: ['POST'], actual: 'GET' });
    expect(r.conditions[5]).toMatchObject({ expected: { json: { k: 1 } }, actual: '{"k":2}' });
    expect(r.matched).toBe(false);
    expect(r.reason).toContain('methods, body');
  });
  it('says match when all hold and no earlier mock wins', () => {
    const r = testMock({ mocks: [mocks[1]!], scenes }, 'full', GOOD)!;
    expect(r).toMatchObject({ matched: true, conditionsPass: true, mockOff: false, sceneOff: false, unsupported: [] });
    expect(r.earlierWinner).toBeUndefined();
  });
  it('names an earlier winner', () => {
    const r = testMock(file, 'full', GOOD)!;
    expect(r.conditionsPass).toBe(true);
    expect(r.matched).toBe(false);
    expect(r.earlierWinner).toEqual({ id: 'first', name: 'First' });
    expect(r.reason).toContain('First');
  });
  it('reports mock off and scene off', () => {
    expect(testMock(file, 'off', bad)).toMatchObject({ matched: false, mockOff: true, conditionsPass: true });
    expect(testMock(file, 'scened', bad)).toMatchObject({ matched: false, sceneOff: true, conditionsPass: true });
  });
  it('reports a skipped mock and does not let it win', () => {
    const r = testMock(file, 'rnd', bad)!;
    expect(r.matched).toBe(false);
    expect(r.unsupported[0]).toMatch(/not for a WebSocket mock/);
    expect(r.reason).toMatch(/mock is skipped/);
    // an unsupported earlier mock does not block a later one
    expect(testMock({ mocks: [mocks[4]!, mocks[5]!], scenes }, 'skipme', bad)?.matched).toBe(true);
  });
  it('is pure: same input, same answer, no cue used', () => {
    const before = JSON.stringify(file);
    expect(testMock(file, 'first', GOOD)).toEqual(testMock(file, 'first', GOOD));
    expect(JSON.stringify(file)).toBe(before);
    expect(testMock(file, 'nope', GOOD)).toBeUndefined();
  });
});

// --- AC-22 ---
describe('AC-22 hostile patterns', () => {
  const big = 'a'.repeat(64 * 1024);
  // Best of 5 after a warm-up: load from other test files only slows a run, so the fastest run shows the pattern's own cost.
  const time = (fn: () => unknown) => {
    fn();
    let best = Infinity;
    for (let i = 0; i < 5; i++) {
      const t = performance.now();
      fn();
      best = Math.min(best, performance.now() - t);
    }
    return best;
  };
  // A backtracking engine would need far longer than this for the same input; a slow CI machine needs up to 150 ms.
  it('hostile regex on the largest allowed input runs under 500 ms', () => {
    const patterns = ['(a+)+$', '(a*)*b', '(a|aa)+$', '(.*a){12}$', '^(a+)+c'];
    for (const p of patterns) {
      const input = big + '!';
      const sampleBig = sample({ body: input, url: 'https://a.test/' + input.slice(0, 60000) });
      for (const m of [{ body: { regex: p } }, { url: u('regex', p) }, { headers: { x: { regex: p } } }, { query: { q: { regex: p } } }] as Match[]) {
        const s = { ...sampleBig, headers: { x: input }, url: m.query ? 'https://a.test/?q=' + input.slice(0, 60000) : sampleBig.url };
        const ms = time(() => matches(m, s));
        expect(ms, `${p} took ${ms} ms`).toBeLessThan(500);
      }
    }
  }, 60_000);
  it('input over 64 KB is a non-match with a reason', () => {
    const r = checkMatch({ body: { regex: 'a' } }, sample({ body: 'a'.repeat(64 * 1024 + 1) }))[0]!;
    expect(r.pass).toBe(false);
    expect(r.detail).toMatch(/64 KB/);
    expect(matches({ body: { regex: 'a' } }, sample({ body: 'a'.repeat(64 * 1024) }))).toBe(true);
  });
  it('is refused on load: see format.test.ts (over 1,000 characters, lookaround, backreference)', async () => {
    const { loadMockFile } = await import('./format-entry');
    const file = (re: string) => ({ version: 1, scenes: [], mocks: [{ id: 'a', name: 'a', enabled: true, match: { url: { type: 'regex', value: re } }, sequence: { pick: 'order', cues: [{ type: 'real' }] } }] });
    for (const re of ['a'.repeat(1001), '(?=a)', '(?<!a)b', '(a)\\1']) {
      const r = loadMockFile(file(re));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.errors[0]?.path).toBe('mocks[0].match.url.value');
    }
    expect(loadMockFile(file('a'.repeat(1000))).ok).toBe(true);
  });
});

// --- AC-23 ---
describe('AC-23 not built yet is skipped', () => {
  const base = { id: 'm', name: 'm', enabled: true, match: {} } as const;
  const seq = (s: object): MockDef => ({ ...base, sequence: s as never });
  const ok = { pick: 'order', cues: [{ type: 'response', status: 200 }] };
  it('plain response cues with every body type work now', () => {
    for (const body of [{ json: { a: 1 } }, { text: 'x' }, { base64: 'eA==' }, {}]) {
      expect(unsupportedReasons(seq({ ...ok, cues: [{ type: 'response', status: 200, headers: { a: 'b' }, ...body }] }))).toEqual([]);
    }
    expect(unsupportedReasons(seq({ ...ok, after: 'last', count: 'page' }))).toEqual([]);
  });
  it('a stream kind with no player is not supported yet', () => {
    const cases: object[] = [
      seq({ ...ok, cues: [{ type: 'stream', kind: 'future', steps: [], end: 'close' }] as never }),
    ];
    cases.forEach((m, i) => expect(unsupportedReasons(m as MockDef).join(), `case ${i}`).toMatch(/not supported yet/));
  });
  it('delays, faults, real cues and request/response body changes work now (issue 7)', () => {
    const cue = { type: 'response', status: 200 };
    const cases: object[] = [
      seq({ pick: 'random', after: 'loop', count: 'tab', counterBy: 'path', cues: [{ ...cue, repeat: 2, weight: 1, calls: { from: 1 }, time: { to: 5 } }] }),
      seq({ ...ok, pick: 'call', after: 'real', counterBy: 'id' }),
      seq({ ...ok, pick: 'time' }),
      seq({ ...ok, cues: [{ ...cue, delay: 5 }, { ...cue, delay: { min: 1, max: 2 } }] }),
      seq({ ...ok, cues: [{ type: 'fault', kind: 'timeout' }, { type: 'fault', kind: 'block' }, { type: 'fault', kind: 'network-error', delay: 1 }] }),
      seq({ ...ok, cues: [{ type: 'fault', kind: 'cut-body', bytes: 3, status: 200, text: 'abc' }, { type: 'real' }] }),
      { ...base, request: { body: { type: 'replace', text: 'x' } } },
      { ...base, response: { status: 201, body: { type: 'merge-patch', patch: {} } } },
      { ...seq(ok), request: { body: { type: 'json-patch', ops: [] } }, response: { status: 201 } },
    ];
    cases.forEach((m, i) => expect(unsupportedReasons(m as MockDef), `case ${i}`).toEqual([]));
  });
  it('the live picker skips it and tries the next mock', () => {
    const rnd: MockDef = { ...seq({ ...ok, cues: [{ type: 'stream', kind: 'future', steps: [], end: 'close' }] as never }), id: 'rnd' };
    const next: MockDef = { ...seq(ok), id: 'next' };
    expect(selectMock([rnd, next], [], sample())?.id).toBe('next');
    expect(selectMock([rnd], [], sample())).toBeUndefined();
  });
});
