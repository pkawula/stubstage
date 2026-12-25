import { RE2JS } from 're2js';
import { describe, expect, it } from 'vitest';
import type { MockDef } from './format';
import { testMock, unsupportedReasons, urlMatches } from './match';
import { filterOf, hasNetworkChange, isGranted, isSensitiveHeader, mayMeet, networkReasons, pageMocks, planNetwork } from './network';
import { previewImport, SENSITIVE_MARK } from './share';

type Match = MockDef['match'];
const url = (type: string, value: string) => ({ type, value }) as NonNullable<Match['url']>;
const mk = (id: string, match: Match, over: Partial<MockDef> = {}): MockDef => ({ id, name: id.toUpperCase(), enabled: true, match, request: { headers: [{ op: 'set', name: 'X-A', value: '1' }] }, ...over });
const file = (...mocks: MockDef[]) => ({ version: 1 as const, mocks, scenes: [] });
const access = { origins: ['http://a.test/*'], off: [] as string[] };
const plan = (mocks: MockDef[], a: { origins: string[]; off: string[] } = access) => planNetwork(file(...mocks), a);
const request = (r: NonNullable<MockDef['request']>) => ({ request: r });
const A = 'http://a.test';

describe('AC-21: a rule never fits more addresses than the mock does', () => {
  const PATTERNS = [
    ['exact', `${A}/x`], ['exact', `${A}/x?q=1`], ['exact', `${A}`], ['exact', 'HTTP://A.test:80/x'], ['exact', '/x'], ['exact', '/x?q=1'], ['exact', `${A}/x?`], ['exact', '/x.y+(z)'],
    ['contains', '/x'], ['contains', 'x?'], ['contains', '?'], ['contains', ''], ['contains', 'a.test/x'], ['contains', 'q=1'], ['contains', 'x#y'],
    ['wildcard', '/x*'], ['wildcard', '*'], ['wildcard', '/*/y'], ['wildcard', `${A}/*`], ['wildcard', 'http://*/x'], ['wildcard', '/x?*'], ['wildcard', '*?*'], ['wildcard', '/x?q=*'], ['wildcard', `${A}/x*?q=1`],
    ['param', '/x/:id'], ['param', `${A}/x/:id`], ['param', '/x/:id/y'], ['param', 'HTTP://A.TEST/x/:id'], ['param', '/x/:'], ['param', A], ['param', '/:a'],
    ['regex', '/x$'], ['regex', '^http://a\\.test/x'],
  ] as const;
  const ADDRESSES = [A, 'http://b.test', 'https://a.test', 'http://a.test:8080', 'http://sub.a.test', 'http://xa.test'].flatMap((o) =>
    ['/', '/x', '/X', '/x/', '/x/1', '/x/1/y', '/x//y', '/xx', '/y/x', '/x.y+(z)', '/xzy+(z)', '/x/:'].flatMap((p) => ['', '?', '?q=1', '?q=12', '?q=/x', '?a?', '?q=1&x?'].map((q) => o + p + q)),
  );
  for (const [type, value] of PATTERNS) {
    it(`${type} ${value}`, () => {
      const p = url(type, value);
      for (const end of ['address', 'headers'] as const) {
        const f = filterOf(p, end);
        if (f === null) {
          expect(ADDRESSES.filter((a) => urlMatches(p, a).pass && !a.endsWith('?'))).toEqual([]);
          continue;
        }
        const re = f === undefined ? undefined : RE2JS.compile(f);
        for (const a of ADDRESSES) {
          const real = urlMatches(p, a).pass;
          const rule = re ? re.matcher(a).find() : true;
          if (rule) expect(real, `${f} fits ${a}, the mock does not`).toBe(true);
          // Equal, except for an empty query at the end (a bare `?`).
          else if (!a.endsWith('?') && !(type === 'contains' && value.endsWith('?')) ) expect(real, `${f} misses ${a}`).toBe(false);
          // The page's own fragment changes nothing (not for a regex); one of ours is not the page's address.
          if (type !== 'regex' && re) {
            expect(re.matcher(`${a}#x?q=1/x`).find(), `${a}#`).toBe(rule);
            expect(re.matcher(`${a}#~r1`).find()).toBe(false);
            expect(re.matcher(`${a}#~q`).find()).toBe(rule && end === 'headers' && f!.includes('~q'));
          }
        }
      }
    });
  }

  it('only active mocks make rules, only for fetch and XHR, with case set', () => {
    const p = planNetwork({ mocks: [mk('on', {}), mk('off', {}, { enabled: false }), mk('scene', {}, { sceneId: 's' }), mk('none', {}, { request: { body: { type: 'replace', text: 'x' } } })], scenes: [{ id: 's', name: 's', enabled: false }] }, access);
    expect(p.mocks.map((m) => m.id)).toEqual(['on']);
    expect(p.mocks[0]!.rules.map((r) => r.condition)).toEqual([{ resourceTypes: ['xmlhttprequest'], isUrlFilterCaseSensitive: true, initiatorDomains: ['a.test'], excludedRequestMethods: ['options'] }]);
  });
  it('methods', () => {
    expect(plan([mk('m', { methods: ['post', 'GET', 'get'] })]).mocks[0]!.rules[0]!.condition.requestMethods).toEqual(['get', 'post']);
    expect(networkReasons(mk('m', { methods: ['PURGE'] })).join()).toMatch(/PURGE/);
    expect(networkReasons(mk('m', { methods: ['OPTIONS'] })).join()).toMatch(/preflight/);
  });
  it('any other condition skips the mock as a whole; the test API says why', () => {
    for (const c of [{ query: { q: { present: true as const } } }, { headers: { q: { present: true as const } } }, { body: { contains: 'x' } }]) {
      const m = mk('m', c, { sequence: { pick: 'order', cues: [{ type: 'response', status: 200 }] } });
      expect(unsupportedReasons(m)).toHaveLength(1);
      expect(plan([m]).mocks[0]).toMatchObject({ reasons: unsupportedReasons(m), rules: [] });
      expect(pageMocks(file(m))).toEqual([]);
      const t = testMock(file(m), 'm', { method: 'GET', url: `${A}/?q=1`, headers: { q: '1' }, body: 'x' })!;
      expect([t.matched, t.reason]).toEqual([false, expect.stringMatching(/Matches, but the mock is skipped: match\./)]);
    }
    expect(networkReasons(mk('m', { query: {}, headers: {} }))).toEqual([]);
  });
  it('a WebSocket mock with request or response changes does not reach the page, where it would look like one that plays', () => {
    const over = { sequence: { pick: 'order' as const, cues: [{ type: 'stream' as const, kind: 'websocket' as const, steps: [], end: 'never' as const }] } };
    const changed = mk('m', {}, over);
    expect(unsupportedReasons(changed)).toEqual(['request and response changes: not for a WebSocket mock']);
    expect(pageMocks(file(changed, mk('n', {}, { ...over, request: undefined }))).map((m) => m.id)).toEqual(['n']);
  });
  it('a mock with a stream cue is skipped as a whole, so it makes no rule', () => {
    const m = mk('m', {}, { sequence: { pick: 'order', cues: [{ type: 'stream', kind: 'future', steps: [], end: 'close' }] as never } });
    expect(plan([m]).mocks[0]).toMatchObject({ rules: [], reasons: [expect.stringMatching(/not supported yet/)] });
  });

  it('page URL: only what does not depend on port, path or query', () => {
    const reason = (type: string, value: string) => networkReasons(mk('m', { pageUrl: url(type, value) })).length > 0;
    for (const [t, v] of [['wildcard', '/*'], ['wildcard', '*'], ['wildcard', '*/*'], ['wildcard', `${A}*`], ['wildcard', '*://a.test*'], ['contains', A], ['contains', 'a.test']] as const) expect(reason(t, v), v).toBe(false);
    // Chrome does not know a page's port or path: these would fit more pages than the mock does.
    for (const [t, v] of [['wildcard', `${A}/*`], ['wildcard', `${A}:3000/*`], ['wildcard', `${A}/app/*`], ['wildcard', '//*'], ['wildcard', '/*/'], ['wildcard', `${A}*?x*`], ['wildcard', A], ['exact', A], ['exact', '/'], ['param', A], ['regex', 'a'], ['contains', `${A}/`], ['contains', `${A}:3000`], ['contains', '/x'], ['contains', '']] as const) expect(reason(t, v), v).toBe(true);
    expect(networkReasons(mk('m', { pageUrl: url('wildcard', `${A}/*`) })).join()).toContain('http://app.test*');
  });
  it('page URL picks the sites; subdomains and other schemes never slip in', () => {
    const on = (origins: string[], p?: ReturnType<typeof url>, off: string[] = []) => {
      const m = plan([mk('m', p ? { pageUrl: p } : {})], { origins, off }).mocks[0]!;
      const c = m.rules[0]?.condition;
      return [m.hosts, c?.excludedInitiatorDomains ?? []];
    };
    const both = ['http://a.test/*', 'http://b.test/*'];
    expect(on(both)).toEqual([['a.test', 'b.test'], []]);
    expect(on(both, url('wildcard', `${A}*`))).toEqual([['a.test'], []]);
    expect(on(['http://a.test/*', 'https://a.test/*'], url('wildcard', `${A}*`))).toEqual([[], []]);
    expect(on(['http://a.test/*', 'https://a.test/*'], url('wildcard', '*://a.test*'))).toEqual([['a.test'], []]);
    expect(on(['http://a.test/*', 'http://s.a.test/*'], url('wildcard', `${A}*`))).toEqual([['a.test'], ['s.a.test']]);
    expect(on(['http://a.test/*', 'http://*.a.test/*'], url('wildcard', `${A}*`))).toEqual([[], []]);
    expect(on([])).toEqual([[], []]);
    expect(on(['<all_urls>', '*://*/*'])).toEqual([[], []]); // a page without a site would fit too
    // a paused site, also a subdomain of one that is on
    expect(on(both, undefined, ['http://b.test/*'])).toEqual([['a.test'], []]);
    expect(on(['http://a.test/*', 'http://s.a.test/*'], undefined, ['http://s.a.test/*'])).toEqual([['a.test'], ['s.a.test']]);
    expect(on(['http://*.a.test/*'], undefined, ['http://s.a.test/*'])).toEqual([['a.test'], ['s.a.test']]);
    expect(on(['http://a.test/*'], undefined, ['https://a.test/*'])).toEqual([['a.test'], []]); // not granted, so not used anyway
    expect(on(['http://a.test/*', 'https://a.test/*'], undefined, ['https://a.test/*'])).toEqual([[], []]);
    expect(on(['http://a.test:3000/*', 'ftp://x/*', 'nonsense'])).toEqual([['a.test'], []]);
  });
});

describe('AC-18 and AC-19: the rules', () => {
  it('redirect, with query changes and header changes on the new address', () => {
    const m = mk('m', { url: url('exact', '/x') }, { request: { redirect: 'http://b.test/y?a=1&z=1#f', query: { set: { a: '2' }, remove: ['z'] }, headers: [{ op: 'set', name: 'X-A', value: 'v' }] } });
    const [r, h] = plan([m]).mocks[0]!.rules;
    expect(r!.action).toEqual({ type: 'redirect', redirect: { url: 'http://b.test/y?a=2#~r0' } });
    expect(h!.condition.regexFilter).toBe('^http://b\\.test/y\\?a=2#~r0$');
    expect(h!.action).toEqual({ type: 'modifyHeaders', requestHeaders: [{ header: 'x-a', operation: 'set', value: 'v' }] });
  });
  it('replaceUrl runs in two steps, so only the first place changes', () => {
    const [one, two] = plan([mk('m', { url: url('contains', '/old/') }, request({ replaceUrl: { find: 'old', with: '\\1n' } }))]).mocks[0]!.rules;
    const step = (r: typeof one, s: string) => {
      const a = r!.action as { redirect: { regexSubstitution: string } };
      const m = RE2JS.compile(r!.condition.regexFilter!).matcher(s);
      return m.find() ? a.redirect.regexSubstitution.replace(/\\(\\|\d)/g, (_x, d: string) => (d === '\\' ? '\\' : (m.group(Number(d)) ?? ''))) : undefined;
    };
    const first = step(one, `${A}/golden/old/x/old/#f`);
    expect(first).toBe(`${A}/golden/old/x/old/#~p0`);
    expect(step(two, first!)).toBe(`${A}/g\\1nen/old/x/old/#~r0`);
    expect(step(one, `${A}/new/old/#~r0`)).toBeUndefined();
    expect(two!.priority).toBeGreaterThan(one!.priority);
  });
  it('replaceUrl with headers follows to the new host only', () => {
    const r = plan([mk('m', { url: url('wildcard', `${A}/api/*`) }, { request: { replaceUrl: { find: 'a.test', with: 'b.test' }, headers: [{ op: 'set', name: 'a', value: '1' }] } })]).mocks[0]!;
    expect(r.rules[2]!.condition.regexFilter).toBe('^http://b\\.test/[^#]*#~r0$');
    expect(r.targets).toEqual(['http://a.test/*', 'http://b.test/*']);
  });
  it('query: every value of a set name goes, then it is added', () => {
    const [r] = plan([mk('m', { url: url('exact', '/x') }, request({ query: { set: { b: '2', a: '1' }, remove: ['z'] } }))]).mocks[0]!.rules;
    expect(r!.action).toEqual({ type: 'redirect', redirect: { transform: { fragment: '#~q', queryTransform: { removeParams: ['a', 'b', 'z'], addOrReplaceParams: [{ key: 'a', value: '1' }, { key: 'b', value: '2' }] } } } });
  });
  it('header ops come to what they give in order', () => {
    const ops = (...list: [string, string?][]) => list.map(([op, value]) => ({ op, name: 'Accept', ...(value === undefined ? {} : { value }) })) as never;
    const out = (...list: [string, string?][]) =>
      (plan([mk('m', {}, request({ headers: ops(...list) }))]).mocks[0]!.rules[0]!.action as { requestHeaders: { operation: string; value?: string }[] }).requestHeaders.map((h) => `${h.operation} ${h.value ?? ''}`.trim());
    expect(out(['add', '1'], ['add', '2'])).toEqual(['append 1', 'append 2']);
    expect(out(['set', '1'], ['add', '2'])).toEqual(['set 1', 'append 2']);
    expect(out(['add', '1'], ['set', '2'])).toEqual(['set 2']);
    expect(out(['add', '1'], ['remove'])).toEqual(['remove']);
    expect(out(['remove'], ['add', '1'])).toEqual(['set 1']);
  });
  it('empty changes make no rule', () => {
    expect(hasNetworkChange(mk('m', {}, { request: { headers: [], query: { set: {}, remove: [] } }, response: { headers: [] } }))).toBe(false);
  });
});

describe('AC-22: more reasons to skip', () => {
  const reasons = (match: Match, over: Partial<MockDef>) => networkReasons(mk('m', match, over)).join('; ');
  const x = { url: url('contains', '/x') };
  it('add of a request header Chrome cannot append', () => {
    expect(reasons({}, request({ headers: [{ op: 'add', name: 'Authorization', value: 'SECRET' }] }))).toBe('request.headers: Chrome cannot add to Authorization, use set');
    expect(reasons({}, request({ headers: [{ op: 'add', name: 'Cookie', value: 'a' }, { op: 'set', name: 'Authorization', value: 'b' }, { op: 'remove', name: 'x' }] }))).toBe('');
    expect(reasons({}, { request: undefined, response: { headers: [{ op: 'add', name: 'Anything', value: 'a' }] } })).toBe('');
  });
  it('a header name or value that is not valid', () => {
    expect(reasons({}, request({ headers: [{ op: 'set', name: 'a b', value: '' }] }))).toMatch(/name is not valid/);
    expect(reasons({}, request({ headers: [{ op: 'set', name: 'a', value: 'SECRET\r\nx' }] }))).toBe('request.headers: the value of a is not valid');
  });
  it('a redirect that is not http(s) or fits its own url', () => {
    for (const r of ['/y', 'ftp://b.test/', 'javascript:alert(1)', 'data:,x', 'http:b.test', '']) expect(reasons(x, request({ redirect: r })), r).toMatch(/full http or https/);
    expect(reasons(x, request({ redirect: 'https://b.test/x/2' }))).toMatch(/fits its own url/);
    expect(reasons({}, request({ redirect: 'https://b.test/y' }))).toMatch(/fits its own url/);
    expect(reasons({ url: url('regex', 'b=1') }, request({ redirect: 'https://b.test/y', query: { set: { b: '1' } } }))).toMatch(/fits its own url/);
    expect(reasons(x, request({ redirect: 'https://b.test/y' }))).toBe('');
  });
  it('replaceUrl', () => {
    const rep = (find: string, to: string, more = {}) => request({ replaceUrl: { find, with: to }, ...more });
    expect(reasons(x, rep('x', 'y'))).toBe('');
    expect(reasons(x, rep('x', 'y', { query: { remove: ['a'] } }))).toMatch(/another address change/);
    expect(reasons(x, rep('x', 'y', { redirect: 'http://b.test/y' }))).toMatch(/another address change/);
    expect(reasons({ url: url('regex', 'x') }, rep('x', 'y'))).toBe('request.replaceUrl: cannot be used with a regex url');
    expect(reasons(x, rep('z', 'y'))).toMatch(/fixed text/);
    expect(reasons({}, rep('z', 'y'))).toMatch(/fixed text/);
    expect(reasons({ url: url('wildcard', '/a*b') }, rep('a*b', 'y'))).toMatch(/fixed text/);
    expect(reasons({ url: url('param', '/a/:id/b') }, rep('/:id', 'y'))).toMatch(/fixed text/);
    expect(reasons({ url: url('param', '/a/:id/b') }, rep('/b', '/c'))).toBe('');
    expect(reasons(x, rep('x', 'xx'))).toMatch(/must not contain find/);
  });
  it('header changes that could not follow the address change', () => {
    const headers = [{ op: 'set' as const, name: 'a', value: '1' }];
    expect(reasons(x, request({ replaceUrl: { find: 'x', with: 'y' }, headers }))).toMatch(/must name a host/);
    expect(reasons(x, request({ query: { remove: ['a'] }, headers }))).toMatch(/must not look at the query/);
    expect(reasons({ url: url('exact', '/x') }, request({ query: { remove: ['a'] }, headers }))).toBe('');
  });
});

describe('AC-23: clashes', () => {
  const head = (id: string, u: string, op: 'set' | 'add' | 'remove', name = 'Accept', dir: 'request' | 'response' = 'request') =>
    mk(id, { url: url('exact', u) }, { request: undefined, [dir]: { headers: [op === 'remove' ? { op, name } : { op, name, value: '1' }] } } as never);
  const clashes = (...mocks: MockDef[]) => plan(mocks).mocks.map((m) => m.clashes.map((c) => c.id));
  it('both change the address or the same header, in the same direction: both name the other', () => {
    const p = plan([head('a', '/x', 'set'), head('b', '/x', 'set', 'ACCEPT')]).mocks;
    expect(p.map((m) => m.clashes.map((c) => [c.id, c.name, c.wins]))).toEqual([[['b', 'B', true]], [['a', 'A', false]]]);
    expect(p[1]!.clashes[0]!.message).toBe('Clashes with "A": both change the request header accept. "A" is earlier, so it wins.');
    expect(p[0]!.rules[0]!.priority).toBeGreaterThan(p[1]!.rules[0]!.priority);
    const r = (id: string, over: object) => mk(id, { url: url('exact', '/x') }, { request: over } as never);
    expect(clashes(r('a', { redirect: 'http://b.test/y' }), r('b', { query: { remove: ['q'] } }), r('c', { replaceUrl: { find: 'x', with: 'y' } }))).toEqual([['b', 'c'], ['a', 'c'], ['a', 'b']]);
  });
  it('different headers, directions, methods, addresses or pages do not clash, and combine', () => {
    expect(clashes(head('a', '/x', 'set'), head('b', '/x', 'set', 'Other'))).toEqual([[], []]);
    expect(clashes(head('a', '/x', 'set'), head('b', '/x', 'set', 'Accept', 'response'))).toEqual([[], []]);
    expect(clashes(head('a', '/x', 'set'), head('b', '/y', 'set'))).toEqual([[], []]);
    expect(clashes(head('a', '/x', 'set'), { ...head('b', '/x', 'set'), enabled: false })).toEqual([[]]);
    const on = (id: string, host: string) => mk(id, { pageUrl: url('wildcard', `http://${host}*`) });
    expect(planNetwork(file(on('a', 'a.test'), on('b', 'b.test')), { origins: ['http://a.test/*', 'http://b.test/*'], off: [] }).mocks.map((m) => m.clashes)).toEqual([[], []]);
  });
  it('the warning goes when one mock is refused by Chrome or skipped', () => {
    const two = file(head('a', '/x', 'set'), head('b', '/x', 'set'));
    expect(planNetwork(two, access, new Set(['a'])).mocks.map((m) => m.clashes)).toEqual([[], []]);
  });
  it('a later "add" is left out, because Chrome would add both; its other headers stay', () => {
    const b = mk('b', { url: url('exact', '/x') }, request({ headers: [{ op: 'add', name: 'accept', value: '2' }, { op: 'set', name: 'x-b', value: '3' }] }));
    const p = plan([head('a', '/x', 'add'), b]).mocks;
    expect(p[1]!.rules[0]!.action).toEqual({ type: 'modifyHeaders', requestHeaders: [{ header: 'x-b', operation: 'set', value: '3' }] });
    expect(p[1]!.clashes[0]!.message).toMatch(/left out/);
  });
  it('mayMeet says no only when it is certain', () => {
    const meet = (a: Match, b: Match) => {
      expect(mayMeet(b, a)).toBe(mayMeet(a, b));
      return mayMeet(a, b);
    };
    const u = (t: string, v: string) => ({ url: url(t, v) });
    const no: [Match, Match][] = [
      [{ methods: ['GET'] }, { methods: ['POST'] }],
      [u('exact', '/x'), u('exact', '/y')],
      [u('exact', `${A}/x`), u('exact', 'http://b.test/x')],
      [u('exact', `${A}/x`), u('param', 'http://b.test/:id')],
      [u('exact', '/x/1'), u('param', '/y/:id')],
      [u('param', '/x/:id'), u('param', '/y/:id')],
      [u('wildcard', '/x/*'), u('wildcard', '/y/*')],
      [u('exact', `${A}/x?q=1`), u('contains', 'zzz')],
      [u('wildcard', `${A}/*`), u('wildcard', 'http://b.test/*')],
    ];
    for (const [a, b] of no) expect(meet(a, b), JSON.stringify([a, b])).toBe(false);
    const yes: [Match, Match][] = [
      [{}, u('exact', '/x')],
      [{ methods: ['get'] }, { methods: ['GET', 'POST'] }],
      [u('exact', '/x'), u('exact', `${A}/x`)],
      [u('exact', `${A}/x`), u('contains', 'zzz')], // the query may hold it
      [u('contains', '/a'), u('contains', '/b')],
      [u('regex', 'a'), u('exact', '/b')],
      [u('exact', '/x'), u('wildcard', 'http://*/x')],
      [u('contains', 'http://a.test/'), u('contains', 'http://b.test/')],
      [u('param', '/x/:id'), u('exact', `${A}/x/1`)],
      [u('exact', '/x?q=1'), u('exact', '/x')],
    ];
    for (const [a, b] of yes) expect(meet(a, b), JSON.stringify([a, b])).toBe(true);
  });
  it('agrees with the matcher: two patterns that both fit an address may meet', () => {
    const ps = [url('exact', '/x/1'), url('exact', `${A}/x/1`), url('exact', '/x/1?q=1'), url('contains', 'x/'), url('wildcard', '/x/*'), url('wildcard', `${A}/x*`), url('wildcard', '*x*'), url('param', '/x/:id'), url('param', `${A}/:a/:b`), url('regex', '1$')];
    for (const a of [`${A}/x/1`, `${A}/x/1?q=1`, 'http://b.test/x/1', `${A}/x/2`])
      for (const p of ps) for (const q of ps) if (urlMatches(p, a).pass && urlMatches(q, a).pass) expect(mayMeet({ url: p }, { url: q }), `${p.value} ${q.value} ${a}`).toBe(true);
  });
});

describe('AC-24 and AC-25: sites and targets', () => {
  it('a removed or paused site is in no rule', () => {
    const m = [mk('m', { url: url('exact', '/x') }, request({ redirect: 'http://b.test/y' }))];
    const hosts = (a: typeof access) => JSON.stringify(plan(m, a));
    expect(hosts({ origins: ['http://a.test/*', 'http://c.test/*'], off: [] })).toContain('c.test');
    expect(hosts({ origins: ['http://a.test/*'], off: [] })).not.toContain('c.test');
    expect(plan(m, { origins: [], off: [] })).toEqual({ mocks: [expect.objectContaining({ rules: [] })], shared: [] });
  });
  it('targets are the hosts Chrome needs access to', () => {
    const t = (u: ReturnType<typeof url> | undefined, over?: Partial<MockDef>) => plan([mk('m', u ? { url: u } : {}, over)]).mocks[0]!.targets;
    expect(t(url('exact', 'https://api.test:8443/x'))).toEqual(['https://api.test/*']);
    expect(t(url('param', 'https://api.test/x/:id'))).toEqual(['https://api.test/*']);
    expect(t(url('wildcard', 'https://api.test/*'))).toEqual(['https://api.test/*']);
    for (const u of [undefined, url('exact', '/x'), url('contains', 'https://api.test/x'), url('regex', 'https://api.test/'), url('wildcard', 'https://*.test/*'), url('wildcard', 'https://api.test*')]) expect(t(u)).toEqual([]);
    // Going to another host needs no access there; changing headers there does.
    expect(t(url('exact', 'https://api.test/x'), request({ redirect: 'http://b.test/y' }))).toEqual(['https://api.test/*']);
    expect(t(url('exact', 'https://api.test/x'), request({ redirect: 'http://b.test/y', headers: [{ op: 'remove', name: 'a' }] }))).toEqual(['https://api.test/*', 'http://b.test/*']);
  });
  it('a replacement that leaves the host open is never given a guessed host (review gh-55 full-2)', () => {
    const head = { op: 'set' as const, name: 'x-a', value: '1' };
    const cases: [ReturnType<typeof url>, string, string][] = [
      [url('wildcard', 'https://app.test/*'), 'app.test/', 'staging.test.'],
      [url('wildcard', 'https://app.test/*'), 'app.test/', 'staging.te'],
      [url('param', 'https://app.test/:x/y'), 'app.test/', 'staging.test:8'],
    ];
    for (const [u, find, to] of cases) {
      const m = mk('m', { url: u }, request({ replaceUrl: { find, with: to }, headers: [head] }));
      const why = 'request.replaceUrl: with header changes, the new host must end inside the fixed text of url (with a / after it), else it depends on the request';
      expect(networkReasons(m), to).toEqual([why]);
      const p = plan([m]).mocks[0]!;
      expect([p.rules, p.targets], to).toEqual([[], []]);
      expect(JSON.stringify(p), to).not.toMatch(/staging\.te(st)?[^\w]/);
      // Without header changes the address change alone is made; no access to a guessed host is asked for.
      const bare = plan([mk('m', { url: u }, request({ replaceUrl: { find, with: to } }))]).mocks[0]!;
      expect([bare.reasons, bare.targets], to).toEqual([[], ['https://app.test/*']]);
    }
    // Closed: the host is known and gets its header rule and access.
    const ok = plan([mk('m', { url: url('wildcard', 'https://app.test/*') }, request({ replaceUrl: { find: 'app.test/', with: 'staging.test/' }, headers: [head] }))]).mocks[0]!;
    expect(ok.targets).toEqual(['https://app.test/*', 'https://staging.test/*']);
  });
  it('isGranted', () => {
    for (const g of ['http://a.test/*', '*://a.test/*', 'http://*.test/*', '<all_urls>', '*://*/*', 'http://*/*']) expect(isGranted('http://a.test/*', [g]), g).toBe(true);
    for (const g of ['https://a.test/*', 'http://b.test/*', 'http://*.a.test.x/*', 'https://*/*']) expect(isGranted('http://a.test/*', [g]), g).toBe(false);
  });
});

describe('AC-26: the page copy has no network change', () => {
  it('values are taken out; the mock stays and can be chosen', () => {
    const m = mk('m', { url: url('exact', '/x') }, {
      request: { body: { type: 'replace', text: 'body' }, headers: [{ op: 'set', name: 'Authorization', value: 'SECRET1' }], redirect: 'http://SECRET2.test/' },
      response: { headers: [{ op: 'set', name: 'h', value: 'SECRET3' }] },
    });
    const n = mk('n', { url: url('exact', '/x/old') }, { request: { replaceUrl: { find: 'old', with: 'SECRET4' } }, response: { status: 201, headers: [] } });
    const q = mk('q', { url: url('exact', '/x') }, request({ query: { set: { SECRET5: 'SECRET6' }, remove: ['SECRET7'] } }));
    const copy = pageMocks(file(m, n, q));
    expect(JSON.stringify(copy).toUpperCase()).not.toMatch(/SECRET|REDIRECT|AUTHORIZATION|REPLACEURL/);
    expect(copy).toEqual([
      { id: 'm', name: 'M', enabled: true, match: m.match, request: { body: { type: 'replace', text: 'body' } } },
      { id: 'n', name: 'N', enabled: true, match: n.match, response: { status: 201 } },
      { id: 'q', name: 'Q', enabled: true, match: q.match },
    ]);
  });
});

/** What Chrome does with the rules for one request: the redirect that wins, or the header rules that run (highest first). */
function chrome(p: ReturnType<typeof planNetwork>, address: string, initiator = 'a.test', method = 'get') {
  const all = [...p.mocks.flatMap((m) => m.rules.map((r) => ({ r, owner: m.id }))), ...p.shared.map((r) => ({ r, owner: 'allow' }))];
  const fits = all.filter(({ r: { condition: c } }) =>
    c.initiatorDomains.includes(initiator) &&
    (c.requestMethods ? c.requestMethods.includes(method) : !c.excludedRequestMethods?.includes(method)) &&
    (c.regexFilter === undefined || RE2JS.compile(c.regexFilter).matcher(address).find()));
  const priorities = all.map((x) => x.r.priority);
  expect(new Set(priorities).size, 'no two rules share a priority').toBe(priorities.length);
  const top = fits.filter((x) => x.r.action.type !== 'modifyHeaders').sort((a, b) => b.r.priority - a.r.priority)[0];
  if (top?.r.action.type === 'redirect') return { redirect: top.owner, headers: [] as string[] };
  const floor = top?.r.priority ?? 0;
  return { redirect: undefined, headers: fits.filter((x) => x.r.action.type === 'modifyHeaders' && x.r.priority > floor).sort((a, b) => b.r.priority - a.r.priority).map((x) => x.owner) };
}

describe('AC-21 (R-1): a regex url never sees a fragment, its own or one of ours', () => {
  const set = (v: string) => ({ headers: [{ op: 'set' as const, name: 'X-V', value: v }] });
  const re = mk('re', { url: url('regex', '/api/') }, request(set('re')));
  const tilde = mk('tilde', { url: url('regex', '~') }, request(set('tilde')));
  const others = [
    mk('red', { url: url('exact', '/r') }, request({ redirect: 'http://b.test/t', ...set('red') })),
    mk('q', { url: url('exact', '/q') }, request({ query: { set: { n: '1' } }, ...set('q') })),
    mk('rep', { url: url('wildcard', `${A}/old/*`) }, request({ replaceUrl: { find: 'old', with: 'new' }, ...set('rep') })),
    mk('plain', { url: url('exact', '/api/x') }, request(set('plain'))),
    mk('all', {}, request({ headers: [{ op: 'set', name: 'X-All', value: '1' }] })),
  ];
  const withRegex = plan([re, tilde, ...others]);
  it('the regex rules act on an address without a fragment only, in mock order', () => {
    expect(chrome(withRegex, `${A}/api/x`).headers).toEqual(['re', 'plain', 'all']);
    expect(chrome(withRegex, `${A}/api/x#f`).headers).toEqual(['plain', 'all']);
    expect(chrome(withRegex, `${A}/other#/api/x`).headers).toEqual(['all']);
    expect(chrome(withRegex, `${A}/other#~`).headers).toEqual(['all']);
    // Our own markers: another mock's redirect, query change and replacement.
    expect(chrome(withRegex, 'http://b.test/t#~r2').headers).toEqual(['red', 'all']);
    expect(chrome(withRegex, `${A}/q?n=1#~q`).headers).toEqual(['q', 'all']);
    expect(chrome(withRegex, `${A}/new/x#~r4`).headers).toEqual(['rep', 'all']);
  });
  it('the other mocks work as they do without a regex url, also on fragments', () => {
    // Same places (markers name them), but these two have no allowed site, so they make no rule.
    const away = (m: MockDef) => ({ ...m, match: { pageUrl: url('wildcard', 'http://none.test*') } });
    const without = plan([away(re), away(tilde), ...others]);
    const addresses = [A, 'http://b.test'].flatMap((o) => ['/api/x', '/r', '/q', '/q?n=1', '/old/x', '/new/x', '/t', '/other'].flatMap((x) => ['', '#f', '#~q', '#~r0', '#~r2', '#~p4', '#~r4', '#/api/'].map((f) => o + x + f)));
    for (const a of addresses) {
      const one = chrome(without, a);
      const two = chrome(withRegex, a);
      expect({ ...two, headers: two.headers.filter((h) => h !== 're' && h !== 'tilde') }, a).toEqual(one);
      if (a.includes('#')) expect(two.headers, a).not.toContain('re');
      if (a.includes('#')) expect(two.headers, a).not.toContain('tilde');
      if (!a.includes('#')) expect(two.headers.includes('re'), a).toBe(urlMatches(re.match.url!, a).pass && !two.redirect);
    }
  });
  it('a regex redirect does not act on a fragment either; its own headers still follow it', () => {
    const r = plan([mk('rr', { url: url('regex', '/from$') }, request({ redirect: 'http://b.test/to', ...set('rr') })), ...others]);
    expect(chrome(r, `${A}/from`).redirect).toBe('rr');
    expect(chrome(r, `${A}/from#f`).redirect).toBeUndefined();
    expect(chrome(r, `${A}/x#/from`).redirect).toBeUndefined();
    expect(chrome(r, 'http://b.test/to#~r0').headers).toEqual(['rr', 'all']);
  });
  it('without a regex url, each rule is made once and no fragment rule is added', () => {
    expect(plan(others).shared.map((r) => r.condition.regexFilter)).toEqual(['#~(?:q|r[0-9]+)$', '^https?://[^/?#]*@']);
    expect(withRegex.shared.map((r) => r.condition.regexFilter)).toEqual(['#~(?:q|r[0-9]+)$', '#', '^https?://[^/?#]*@']);
  });
});

describe('AC-21 (R-2): login details in an address are never seen by a rule', () => {
  const head = request({ headers: [{ op: 'set', name: 'Authorization', value: 'T' }] });
  const mocks = [
    mk('w', { url: url('wildcard', 'http://good*/x') }, head),
    mk('c', { url: url('contains', 'good:p@') }, head),
    mk('r', { url: url('regex', '^http://good') }, head),
    mk('e', { url: url('exact', 'http://other.test/x') }, head),
  ];
  const p = plan(mocks);
  it('no rule acts on an address with login details', () => {
    for (const a of ['http://good:p@other.test/x', 'http://good@other.test/x', 'http://u:p@good.test/x', 'http://u@other.test/x', 'https://good.test:p@other.test/x']) {
      expect(chrome(p, a), a).toEqual({ redirect: undefined, headers: [] });
    }
    // The mock itself never sees login details.
    expect(urlMatches(mocks[0]!.match.url!, 'http://good:p@other.test/x').pass).toBe(false);
    expect(urlMatches(mocks[1]!.match.url!, 'http://good:p@other.test/x').pass).toBe(false);
    expect(chrome(p, 'http://good.test/x').headers).toEqual(['w', 'r']);
    expect(chrome(p, 'http://other.test/x?a=@b').headers).toEqual(['e']);
    expect(chrome(p, 'http://other.test/x@y/x').headers).toEqual([]); // an @ in the path is no login
  });
  it('the login rule is there only when a url could see login details', () => {
    expect(plan([mocks[3]!, mk('path', { url: url('wildcard', '/x*') }), mk('none', {})]).shared).toEqual([]);
    for (const m of mocks.slice(0, 3)) expect(plan([m]).shared.map((r) => [r.condition.regexFilter, r.action.type]).at(-1), m.id).toEqual(['^https?://[^/?#]*@', 'allow']);
  });
});

describe('the nit: a page cannot ask for a marked address itself', () => {
  it('markers carry the key; without it the header rule does not fit', () => {
    const m = mk('m', { url: url('exact', '/x') }, request({ redirect: 'http://b.test/y', headers: [{ op: 'set', name: 'Authorization', value: 'T' }] }));
    const p = planNetwork(file(m), access, new Set(), '.k3y');
    expect(p.mocks[0]!.rules[0]!.action).toEqual({ type: 'redirect', redirect: { url: 'http://b.test/y#~r0.k3y' } });
    expect(chrome(p, 'http://b.test/y#~r0.k3y').headers).toEqual(['m']);
    for (const a of ['http://b.test/y#~r0', 'http://b.test/y#~r0.k3', 'http://b.test/y#~r0xk3y']) expect(chrome(p, a).headers, a).toEqual([]);
    const rep = planNetwork(file(mk('n', { url: url('exact', `${A}/old`) }, request({ replaceUrl: { find: 'old', with: 'new' } }))), access, new Set(), '.k3y');
    expect(chrome(rep, `${A}/old#~p0`)).toEqual({ redirect: undefined, headers: [] });
    expect(chrome(rep, `${A}/old#~p0.k3y`).redirect).toBe('n');
  });
});

it('sensitive headers are marked in the import preview (approved: all may be changed)', () => {
  for (const n of ['Authorization', 'cookie', 'Set-Cookie', 'Content-Security-Policy', 'content-security-policy-report-only', 'Access-Control-Allow-Origin', 'Sec-Fetch-Site', 'X-Frame-Options']) expect(isSensitiveHeader(n), n).toBe(true);
  for (const n of ['X-A', 'Accept', 'Content-Type']) expect(isSensitiveHeader(n), n).toBe(false);
  const f = file(mk('m', {}, { request: { headers: [{ op: 'set', name: 'Cookie', value: 'SECRET' }, { op: 'set', name: 'X-A', value: 'SECRET' }] } }));
  expect(previewImport(file(), f).mocks[0]!.networkChanges).toEqual([`request.headers: set Cookie${SENSITIVE_MARK}, set X-A`]);
});
