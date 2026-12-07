import { describe, expect, it } from 'vitest';
import type { MockDef } from './format';
import { offSiteOf, sha256, UNKNOWN } from './destination';

type Match = MockDef['match'];
type Pattern = NonNullable<Match['url']>;
const exact = (value: string): Pattern => ({ type: 'exact', value });
const mk = (match: Match, request: MockDef['request']): MockDef => ({ id: 'm', name: 'M', enabled: true, match, ...(request ? { request } : {}), response: { status: 200 } });
const redirect = (to: string, url: Pattern | null = exact('https://app.test/x'), pageUrl?: Pattern) => mk({ ...(url ? { url } : {}), ...(pageUrl ? { pageUrl } : {}) }, { redirect: to });

describe('AC-1: the destination of a redirect or text replacement', () => {
  it('warns with the destination origin when it differs from the original', () => {
    expect(offSiteOf(redirect('https://evil.test/a'))).toEqual({ origin: 'https://evil.test', key: 'https://evil.test', local: false, unknown: false });
    expect(offSiteOf(redirect('http://app.test/x'))?.origin).toBe('http://app.test'); // scheme counts
    expect(offSiteOf(redirect('https://app.test:8443/x'))?.origin).toBe('https://app.test:8443'); // port counts
    expect(offSiteOf(redirect('https://api.app.test/x'))?.origin).toBe('https://api.app.test');
  });
  it('warns when it differs from the page, and not when it equals both (or the original without a page)', () => {
    expect(offSiteOf(redirect('https://app.test/y'))).toBeUndefined();
    expect(offSiteOf(redirect('https://app.test/y?q=1#f'))).toBeUndefined(); // path, query and fragment do not count
    expect(offSiteOf(redirect('https://app.test/y', exact('https://app.test/x'), exact('https://app.test/page')))).toBeUndefined();
    expect(offSiteOf(redirect('https://app.test/y', exact('https://app.test/x'), exact('https://web.test/page')))).toEqual({ origin: 'https://app.test', key: 'https://app.test', local: false, unknown: false });
  });
  it('mocks without redirect or replaceUrl give nothing, also with query or header changes', () => {
    expect(offSiteOf(mk({ url: exact('/x') }, undefined))).toBeUndefined();
    expect(offSiteOf(mk({ url: exact('/x') }, { query: { set: { a: '1' } }, headers: [{ op: 'set', name: 'Authorization', value: 'x' }] }))).toBeUndefined();
  });
  it('computes replaceUrl on an exact url when find is in it', () => {
    const rep = (url: string, find: string, to: string) => offSiteOf(mk({ url: exact(url) }, { replaceUrl: { find, with: to } }));
    expect(rep('https://app.test/v1/x', 'v1', 'v2')).toBeUndefined();
    expect(rep('https://app.test/v1/x', 'app.test', 'evil.test')).toMatchObject({ origin: 'https://evil.test', unknown: false });
    expect(rep('https://app.test/x', 'https://app.test', 'http://other.test:81')).toMatchObject({ origin: 'http://other.test:81' });
    // The first place, as Chrome does it.
    expect(rep('https://a.test/a.test', 'a.test', 'b.test')).toMatchObject({ origin: 'https://b.test' });
    expect(rep('HTTPS://APP.TEST/x', 'app.test', 'evil.test')).toMatchObject({ origin: 'https://evil.test' }); // the address as the browser writes it
  });
});

describe('AC-2: look-alikes cannot hide the destination', () => {
  const from = exact('https://app.test/x');
  it.each([
    ['https://app.test@evil.test/', 'https://evil.test'],
    ['https://app.test:pw@evil.test/', 'https://evil.test'],
    ['https://exämple.test/', 'https://xn--exmple-cua.test'],
    ['https://xn--exmple-cua.test/', 'https://xn--exmple-cua.test'],
    ['https:\\\\evil.test\\x', 'https://evil.test'],
    ['https://ev\til.test/', 'https://evil.test'],
    ['https:/\\evil.test/', 'https://evil.test'],
    ['  https://EVIL.test./  ', 'https://evil.test'],
    ['https://evil.test../', 'https://evil.test.'], // only one dot goes
    ['https://[0:0:0:0:0:ffff:7f00:1]/', 'https://[::ffff:7f00:1]'],
  ])('%s goes to %s', (to, origin) => {
    const w = offSiteOf(redirect(to, from));
    expect(w?.origin).toBe(origin);
    expect(w?.origin).not.toContain('@');
    expect(w?.origin).not.toContain('app.test');
  });
  it.each([['http://2130706433/'], ['http://0x7f.1/'], ['http://127.1/'], ['http://LOCALHOST./'], ['http://[0::1]/']])('%s is this computer', (to) => {
    expect(offSiteOf(redirect(to, from))).toMatchObject({ local: true, unknown: false });
  });
  it('same-origin variants do not warn', () => {
    for (const to of ['https://app.test:443/y', 'https://app.test./y', 'HTTPS://App.Test:443/', 'https://APP.test/', 'https://user@app.test/y', 'https:\\\\app.test\\y']) expect(offSiteOf(redirect(to, from)), to).toBeUndefined();
    expect(offSiteOf(redirect('http://app.test/', exact('HTTP://App.Test.:80/x')))).toBeUndefined();
    expect(offSiteOf(redirect('https://exämple.test/', exact('https://xn--exmple-cua.test/x')))).toBeUndefined();
  });
});

describe('AC-3: what cannot be known warns, names no host it does not know; local is softer', () => {
  it('an unknown original or page', () => {
    for (const url of [exact('/x'), { type: 'wildcard', value: 'https://app.test/*' }, { type: 'contains', value: 'app.test' }, { type: 'param', value: 'https://app.test/:id' }, { type: 'regex', value: '^https://app\\.test/' }] as Pattern[]) {
      expect(offSiteOf(redirect('https://app.test/y', url)), url.type).toEqual({ origin: 'https://app.test', key: 'https://app.test', local: false, unknown: true });
    }
    expect(offSiteOf(redirect('https://app.test/y', null))).toMatchObject({ unknown: true });
    expect(offSiteOf(redirect('https://app.test/y', exact('https://app.test/x'), { type: 'wildcard', value: 'https://app.test*' }))).toMatchObject({ unknown: true });
    expect(offSiteOf(redirect('https://app.test/y', exact('not an address')))).toMatchObject({ unknown: true });
  });
  it('a destination that cannot be computed', () => {
    const rep = (url: Pattern, find = 'app') => offSiteOf(mk({ url }, { replaceUrl: { find, with: 'x' } }));
    const none = { key: expect.stringMatching(new RegExp(`^${UNKNOWN}[0-9a-f]{64}$`)), local: false, unknown: true };
    expect(rep(exact('/app/x'))).toEqual(none); // a path: find may be in the host
    expect(rep({ type: 'wildcard', value: 'https://app.test*' })).toEqual(none); // a * may be part of the host
    expect(rep({ type: 'wildcard', value: 'https://ap*' })).toEqual(none);
    expect(rep({ type: 'contains', value: 'app.test' })).toEqual(none);
    expect(rep(exact('https://app.test/x'), 'nothere')).toEqual(none);
    expect(rep(exact('https://app.test/x'), 'https:')).toEqual(none); // not http(s) any more
    expect(offSiteOf(redirect('javascript:alert(1)'))).toEqual(none);
    expect(offSiteOf(redirect('not an address'))).toEqual(none);
    expect(offSiteOf(redirect('file:///etc/passwd'))).toEqual(none);
  });
  it('a local destination is named', () => {
    expect(offSiteOf(redirect('http://localhost:3000/x'))).toEqual({ origin: 'http://localhost:3000', key: 'http://localhost:3000', local: true, unknown: false });
    expect(offSiteOf(redirect('http://[::1]:8080/x'))).toMatchObject({ origin: 'http://[::1]:8080', local: true });
    expect(offSiteOf(redirect('http://localhost.evil.test/'))).toMatchObject({ local: false });
  });
  it('a half-typed draft never throws', () => {
    for (const junk of [{}, { match: null }, { match: { url: 5 }, request: { redirect: 5 } }, { match: {}, request: { replaceUrl: 'x' } }, { match: { url: { type: 'exact' } }, request: { replaceUrl: { find: 1 } } }]) {
      expect(() => offSiteOf(junk as unknown as MockDef)).not.toThrow();
    }
    expect(offSiteOf({ match: {}, request: { replaceUrl: 'x' } } as unknown as MockDef)).toMatchObject({ unknown: true });
  });
});

describe('Amendment A1: a confirmation never acts as a wildcard', () => {
  it('SHA-256 gives the standard values', () => {
    expect(sha256('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256('a'.repeat(1000))).toBe('41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3');
    expect(sha256('zażółć')).toHaveLength(64);
  });
  it('the key of an unknown destination changes with every part that decides it', () => {
    const base = mk({ url: { type: 'contains', value: 'app.test' } }, { replaceUrl: { find: 'app.test', with: 'staging.test' } });
    const key = offSiteOf(base)!.key;
    expect(key).toMatch(/^unknown:/);
    expect(offSiteOf({ ...base })!.key).toBe(key); // stable
    const other = [
      mk({ url: { type: 'contains', value: 'app.test' } }, { replaceUrl: { find: 'app.test', with: 'evil.test' } }),
      mk({ url: { type: 'contains', value: 'app.tes' } }, { replaceUrl: { find: 'app.test', with: 'staging.test' } }),
      mk({ url: { type: 'contains', value: 'app.test' } }, { replaceUrl: { find: 'app.tes', with: 'staging.test' } }),
      mk({ url: { type: 'contains', value: 'app.test' } }, { replaceUrl: { find: 'app.test', with: 'staging.test' }, query: { set: { a: '1' } } }),
      mk({ url: { type: 'regex', value: 'app.test' } }, { replaceUrl: { find: 'app.test', with: 'staging.test' } }),
    ];
    for (const m of other) expect(offSiteOf(m)!.key, JSON.stringify(m)).not.toBe(key);
  });
  it('replaceUrl on a wildcard or param url that names its host is computed', () => {
    const rep = (url: Pattern, find: string, to: string) => offSiteOf(mk({ url }, { replaceUrl: { find, with: to } }));
    expect(rep({ type: 'wildcard', value: 'https://app.test/*' }, 'app.test', 'staging.test')).toEqual({ origin: 'https://staging.test', key: 'https://staging.test', local: false, unknown: true });
    expect(rep({ type: 'param', value: 'https://app.test/users/:id' }, 'users', 'people')).toMatchObject({ origin: 'https://app.test', unknown: true });
    expect(rep({ type: 'wildcard', value: 'https://app.test/v1/*' }, 'v1', 'v2')).toMatchObject({ origin: 'https://app.test' });
    // Worked out on the host as the browser writes it (lower case). Chrome's rule keeps the url's case, so it may never fit; it warns anyway.
    expect(rep({ type: 'wildcard', value: 'https://APP.test/app/*' }, 'app', 'evil')).toMatchObject({ origin: 'https://evil.test' });
    // `find` not in the fixed start may cross into the free part (here: from the host into the path).
    expect(rep({ type: 'wildcard', value: 'https://app.test/*' }, 'test/evil', 'x')).toMatchObject({ unknown: true, key: expect.stringMatching(/^unknown:/) });
    // The host left open at its end: the free part of the real address would carry it on (review full-2 R-1).
    expect(rep({ type: 'wildcard', value: 'https://app.test/*' }, 'app.test/', 'staging.test.')).toMatchObject({ key: expect.stringMatching(/^unknown:/) });
    expect(rep({ type: 'wildcard', value: 'https://app.test/*' }, 'app.test/', 'staging.te')).toMatchObject({ key: expect.stringMatching(/^unknown:/) });
    expect(rep({ type: 'param', value: 'https://app.test/:x/y' }, 'app.test/', 'staging.test:8')).toMatchObject({ key: expect.stringMatching(/^unknown:/) });
    expect(rep(exact('https://app.test/x'), 'app.test/', 'staging.test')).toMatchObject({ key: expect.stringMatching(/^unknown:/) });
    expect(rep({ type: 'wildcard', value: 'https://app.test/*' }, 'app.test/', 'staging.test/')).toMatchObject({ origin: 'https://staging.test' });
    expect(rep({ type: 'wildcard', value: 'https://app.test/*' }, 'app.test/', 'staging.test?')).toMatchObject({ origin: 'https://staging.test' });
    // A path the browser would write another way cannot be trusted.
    expect(rep({ type: 'wildcard', value: 'https://app.test/a b/*' }, 'app', 'x')).toMatchObject({ key: expect.stringMatching(/^unknown:/) });
  });
});
