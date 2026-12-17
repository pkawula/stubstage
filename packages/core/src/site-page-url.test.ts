import { describe, expect, it } from 'vitest';
import { forOrigin } from './bridge';
import type { MockDef } from './format';
import { harToMockFile, readHar, readRecording, sitePageUrl, type HarFile, type RecordedCall } from './har';
import { matches, urlMatches } from './match';
import { networkReasons } from './network';

// #150: mocks made from real traffic (Record, HAR import) and by AI reach only the site they belong to.

const T0 = Date.UTC(2026, 11, 1, 10, 0, 0);
const rec = (url: string, at = 0): RecordedCall => ({ kind: 'fetch', method: 'GET', url, start: T0 + at, status: 200, headers: [['content-type', 'application/json']], requestHeaderNames: [], body: { text: '1' } });
const recording = (): HarFile => {
  const r = readRecording([rec('http://127.0.0.1:4321/api/a'), rec('http://127.0.0.1:4321/api/b', 1)]);
  if (!r.ok) throw new Error('unreadable');
  return r.file;
};
const harText = (opts: { title?: string; reqHeaders?: [string, string][]; at?: number; lateReferer?: boolean }) =>
  JSON.stringify({
    log: {
      version: '1.2',
      creator: { name: 'Test', version: '1' },
      ...(opts.title ? { pages: [{ id: 'p1', title: 'not a url' }, { id: 'p2', title: opts.title }] } : {}),
      entries: [
        { startedDateTime: new Date(T0 + 5000).toISOString(), request: { method: 'GET', url: 'https://cdn.other.test/late', headers: opts.lateReferer ? [{ name: 'Referer', value: 'https://late.example/' }] : [] }, response: { status: 200, statusText: '', headers: [], content: { size: 1, mimeType: 'text/plain', text: 'x' } } },
        { startedDateTime: new Date(T0 + (opts.at ?? 0)).toISOString(), request: { method: 'GET', url: 'http://two.localhost:5173/api/x', headers: (opts.reqHeaders ?? []).map(([name, value]) => ({ name, value })) }, response: { status: 200, statusText: '', headers: [], content: { size: 1, mimeType: 'text/plain', text: 'x' } } },
      ],
    },
  });
const read = (text: string): HarFile => {
  const r = readHar(text);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.file;
};
const pageUrls = (file: HarFile, site?: string) => {
  const out = harToMockFile(file, file.groups.map((g) => g.id), { newId: (() => { let n = 0; return () => `id${++n}`; })(), ...(site ? { site } : {}) });
  return out.mocks.map((m) => m.match.pageUrl);
};

describe('sitePageUrl', () => {
  it('scheme and host only, lower case; the scheme is * when unknown', () => {
    expect(sitePageUrl('http://127.0.0.1:4321')).toBe('http://127.0.0.1*');
    expect(sitePageUrl('http://127.0.0.1/*')).toBe('http://127.0.0.1*');
    expect(sitePageUrl('HTTPS://Shop.Example.com:8443/cart?x=1#f')).toBe('https://shop.example.com*');
    expect(sitePageUrl('https://user:pw@shop.example.com/')).toBe('https://shop.example.com*');
    expect(sitePageUrl('app.test')).toBe('*://app.test*');
    expect(sitePageUrl('*://app.test')).toBe('*://app.test*');
  });
  it('nothing for what is no site', () => {
    for (const s of [undefined, '', 'ftp://a.test', 'http://', 'http://[::1]:3000', 'a b', 'http://*.test', 'javascript:alert(1)']) expect(sitePageUrl(s), String(s)).toBeUndefined();
  });
});

describe('AC-1: a recording gets the page URL of the site it started on', () => {
  it('every mock has it; methods and url are unchanged', () => {
    const file = recording();
    const out = harToMockFile(file, file.groups.map((g) => g.id), { site: 'http://127.0.0.1:4321' });
    expect(out.mocks).toHaveLength(2);
    for (const m of out.mocks) expect(m.match).toMatchObject({ methods: ['GET'], url: { type: 'param' }, pageUrl: { type: 'wildcard', value: 'http://127.0.0.1*' } });
    expect(out.mocks[0]!.match.url).toEqual({ type: 'param', value: '/api/a' });
  });
  it('with no site, none (as before)', () => {
    expect(pageUrls(recording())).toEqual([undefined, undefined]);
  });
});

describe('AC-2: HAR import, panel site first, then the file page title', () => {
  it('the panel site wins over the file site', () => {
    const file = read(harText({ title: 'https://shop.example.com/cart?x=1' }));
    expect(pageUrls(file, 'http://127.0.0.1:4321').every((p) => p?.value === 'http://127.0.0.1*')).toBe(true);
  });
  it('with no panel site, the first page title that is an http(s) URL: no path, query or port', () => {
    const file = read(harText({ title: 'https://shop.example.com:8443/cart?x=1' }));
    expect(file.origin).toBe('https://shop.example.com');
    expect(pageUrls(file)).toEqual([{ type: 'wildcard', value: 'https://shop.example.com*' }, { type: 'wildcard', value: 'https://shop.example.com*' }]);
  });
});

describe('AC-3: HAR import, Referer/Origin of the earliest request', () => {
  it('uses the earliest request that names a site', () => {
    const file = read(harText({ reqHeaders: [['Referer', 'http://two.localhost:5173/p']] }));
    expect(pageUrls(file).every((p) => p?.value === 'http://two.localhost*')).toBe(true);
    expect(read(harText({ lateReferer: true, reqHeaders: [['Referer', 'http://two.localhost:5173/p']] })).origin).toBe('http://two.localhost');
    expect(read(harText({ lateReferer: true })).origin).toBe('https://late.example');
    const viaOrigin = read(harText({ reqHeaders: [['origin', 'http://two.localhost:5173']] }));
    expect(viaOrigin.origin).toBe('http://two.localhost');
  });
  it('a title wins over headers; no title, no Referer/Origin: no page URL', () => {
    expect(read(harText({ title: 'https://t.example/', reqHeaders: [['Referer', 'http://two.localhost/']] })).origin).toBe('https://t.example');
    const none = read(harText({ reqHeaders: [['Accept', '*/*'], ['Referer', 'about:blank']] }));
    expect(none.origin).toBeUndefined();
    expect(pageUrls(none)).toEqual([undefined, undefined]);
  });
  it('never keeps a path or query of the header', () => {
    const file = read(harText({ reqHeaders: [['Referer', 'http://two.localhost:5173/p?token=secret#h']] }));
    expect(JSON.stringify(pageUrls(file))).not.toMatch(/token|secret|\/p/);
  });
});

describe('AC-5: forOrigin keeps a mock whenever urlMatches could pass', () => {
  const mk = (id: string, value: string, type = 'wildcard'): MockDef => ({ id, enabled: true, match: { pageUrl: { type, value } } }) as MockDef;
  const kept = (value: string, origin: string, type?: string) => forOrigin([mk('m', value, type)], origin).length === 1;
  it('the site page URL: kept for its host on any port, left out for another host', () => {
    expect(kept('http://127.0.0.1*', 'http://127.0.0.1:4321')).toBe(true);
    expect(kept('http://127.0.0.1*', 'http://two.localhost:4321')).toBe(false);
    expect(kept('http://127.0.0.1*', 'https://127.0.0.1')).toBe(false);
    expect(kept('*://app.test*', 'https://app.test')).toBe(true);
    expect(kept('*://app.test*', 'http://two.localhost:4321')).toBe(false);
    // a page at https://b.test/x://app.test has origin https://b.test: the path cannot make it reach
    expect(kept('https://app.test*', new URL('https://b.test/x://app.test').origin)).toBe(false);
    expect(kept('https://app.test*', 'https://app.test')).toBe(true);
    expect(urlMatches({ type: 'wildcard', value: 'https://app.test*' }, 'https://b.test/x://app.test').pass).toBe(false);
  });
  it('what it cannot judge stays', () => {
    for (const v of ['*', '/*', 'http://*', 'http://*.test/*', '*://*', 'http*://a.test*']) expect(kept(v, 'http://two.localhost:4321'), v).toBe(true);
    expect(kept('http://app.test*', 'http://app.testing.com')).toBe(true);
    expect(kept('http://app.test*', 'http://app.test:81')).toBe(true);
  });

  // The same patterns and pages against urlMatches: nothing urlMatches passes may be left out.
  let seed = 12345;
  const rnd = (n: number) => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed % n;
  };
  const pick = <T,>(xs: readonly T[]): T => xs[rnd(xs.length)]!;
  const SCHEMES = ['http', 'https', '*', 'HTTP', ''];
  const HOSTS = ['127.0.0.1', 'two.localhost', 'app.test', 'app.testing.com', 'a', 'A.Test', '', '*', '*.test', 'app*', 'app.test*'];
  const PORTS = ['', ':80', ':4321', ':443', ':*', '*'];
  const TAILS = ['', '*', '/*', '/x*', '/x', '?q=*', '*/*', '/*/y*', '#f*', '*x'];
  const ORIGINS = ['http://127.0.0.1:4321', 'http://127.0.0.1', 'https://127.0.0.1', 'http://127.0.0.10:80', 'http://two.localhost:4321', 'https://app.test', 'http://app.test', 'http://app.testing.com', 'http://app.test:81', 'http://a', 'http://a.test', 'https://sub.app.test', 'http://xapp.test'];
  const PATHS = ['/', '/x', '/x/y', '/xx', '/y/x', '/a.b', '/x?q=1', '/x?q=*'];
  it('property: over many generated patterns and pages, forOrigin never leaves out a mock urlMatches passes', () => {
    let judged = 0;
    let dropped = 0;
    for (let i = 0; i < 4000; i++) {
      const scheme = pick(SCHEMES);
      const value = `${scheme}${scheme === '' ? '' : '://'}${pick(HOSTS)}${pick(PORTS)}${pick(TAILS)}`;
      const type = pick(['wildcard', 'wildcard', 'exact', 'param', 'contains']);
      const m = mk('m', value, type);
      for (const origin of ORIGINS) {
        const left = forOrigin([m], origin).length === 0;
        judged++;
        if (!left) continue;
        dropped++;
        for (const path of PATHS) expect(urlMatches(m.match.pageUrl!, origin + path).pass, `${type} ${value} on ${origin}${path}`).toBe(false);
      }
    }
    // The check is no empty one: some mocks were left out, some kept.
    expect(dropped).toBeGreaterThan(500);
    expect(dropped).toBeLessThan(judged);
  });
  it('property: the site page URL of every site reaches its own pages and matches there', () => {
    for (const origin of ORIGINS) {
      const page = sitePageUrl(origin)!;
      expect(kept(page, origin), page).toBe(true);
      for (const path of PATHS) expect(matches(mk('m', page).match, { method: 'GET', url: 'http://x.test/', pageUrl: origin + path }), `${page} ${origin}${path}`).toBe(true);
    }
  });
  it('left-out matches nothing: other-site pages never match the site page URL', () => {
    const m = mk('m', 'http://127.0.0.1*');
    expect(matches(m.match, { method: 'GET', url: 'http://x.test/', pageUrl: 'http://two.localhost:4321/' })).toBe(false);
  });
});

describe('AC-9: a site page URL does not make a network change skip', () => {
  it('no match.pageUrl reason for the recorded mock with a header change', () => {
    const file = recording();
    const out = harToMockFile(file, file.groups.map((g) => g.id), { site: 'http://127.0.0.1:4321' });
    const m: MockDef = { ...out.mocks[0]!, request: { headers: [{ op: 'set', name: 'X-A', value: '1' }] } };
    expect(networkReasons(m).filter((r) => r.startsWith('match.pageUrl'))).toEqual([]);
    const ai: MockDef = { ...m, match: { ...m.match, pageUrl: { type: 'wildcard', value: '*://app.test*' } } };
    expect(networkReasons(ai).filter((r) => r.startsWith('match.pageUrl'))).toEqual([]);
  });
});
