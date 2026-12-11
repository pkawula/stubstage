import { describe, expect, it, vi } from 'vitest';
import { fromOf, handleInstall, isPrefetch, safeTarget, type InstallEnv } from './install';

const STORE = 'https://chromewebstore.google.com/detail/stubstage/abcdef';

function fake() {
  const calls: unknown[] = [];
  return { calls, binding: { writeDataPoint: (p: unknown) => void calls.push(p) } };
}
const req = (url = 'https://stubstage.com/install', init: RequestInit = {}) => new Request(url, init);

describe('handleInstall: the counted redirect (AC-1)', () => {
  it('writes exactly one data point and redirects with no-store and no cookie', () => {
    const f = fake();
    const res = handleInstall(req('https://stubstage.com/install?email=a@b.c&utm=1', { headers: { referer: 'https://stubstage.com/compare/mokku?token=secret#x', 'user-agent': 'UA', cookie: 'a=b', 'x-forwarded-for': '1.2.3.4' } }), { INSTALLS: f.binding, INSTALL_TARGET: STORE });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(STORE);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(f.calls).toEqual([{ indexes: ['install'], blobs: ['/compare/mokku'], doubles: [1] }]);
    expect(JSON.stringify(f.calls)).not.toMatch(/secret|a@b|UA|1\.2\.3\.4|utm/);
  });
  it('counts a request with no Referer as direct', () => {
    const f = fake();
    handleInstall(req(), { INSTALLS: f.binding, INSTALL_TARGET: '/' });
    expect(f.calls).toEqual([{ indexes: ['install'], blobs: ['direct'], doubles: [1] }]);
  });
});

describe('fromOf (AC-2)', () => {
  const host = 'stubstage.com';
  it.each([
    ['same host path', 'https://stubstage.com/compare/mokku', '/compare/mokku'],
    ['same host root', 'https://stubstage.com/', '/'],
    ['path with query and hash', 'https://stubstage.com/docs/streams?email=me@x.io&token=abc#top', '/docs/streams'],
    ['other host only', 'https://github.com/pkawula/stubstage/issues?q=secret', 'github.com'],
    ['other host with port and credentials', 'https://user:pw@example.org:8443/a?b=c', 'example.org'],
    ['missing', null, 'direct'],
    ['empty', '', 'direct'],
    ['unparsable', 'not a url', 'direct'],
    ['no host', 'about:blank', 'direct'],
  ])('%s', (_n, referer, want) => {
    expect(fromOf(referer, host)).toBe(want);
  });
  it('cuts a long path to 100 characters', () => {
    const out = fromOf(`https://stubstage.com/${'a'.repeat(300)}`, host);
    expect(out).toHaveLength(100);
    expect(out.startsWith('/aaa')).toBe(true);
  });
});

describe('no count, same redirect (AC-3)', () => {
  const cases: [string, Request][] = [
    ['workers.dev preview', req('https://pr-1-stubstage-website.x.workers.dev/install')],
    ['localhost', req('http://localhost:8787/install')],
    ['127.0.0.1', req('http://127.0.0.1:8787/install')],
    ['www host', req('https://www.stubstage.com/install')],
    ['HEAD', req('https://stubstage.com/install', { method: 'HEAD' })],
    ['Sec-Purpose prefetch', req('https://stubstage.com/install', { headers: { 'sec-purpose': 'prefetch' } })],
    ['Sec-Purpose prefetch;prerender', req('https://stubstage.com/install', { headers: { 'sec-purpose': 'prefetch;prerender' } })],
    ['Purpose prefetch', req('https://stubstage.com/install', { headers: { purpose: 'prefetch' } })],
  ];
  it.each(cases)('%s', (_n, r) => {
    const f = fake();
    const res = handleInstall(r, { INSTALLS: f.binding, INSTALL_TARGET: '/' });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(f.calls).toEqual([]);
  });
  it('a missing binding still redirects', () => {
    const res = handleInstall(req(), { INSTALL_TARGET: '/' });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/');
  });
  it('a throwing writeDataPoint still redirects', () => {
    const write = vi.fn(() => {
      throw new Error('boom');
    });
    const res = handleInstall(req(), { INSTALLS: { writeDataPoint: write }, INSTALL_TARGET: '/' });
    expect(write).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/');
  });
  it.each(['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'])('%s is 405 with no count', (method) => {
    const f = fake();
    const res = handleInstall(req('https://stubstage.com/install', { method }), { INSTALLS: f.binding, INSTALL_TARGET: '/' });
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('GET, HEAD');
    expect(f.calls).toEqual([]);
  });
  it('isPrefetch reads both headers', () => {
    expect(isPrefetch(new Headers({ 'sec-purpose': 'prefetch' }))).toBe(true);
    expect(isPrefetch(new Headers({ purpose: 'Prefetch' }))).toBe(true);
    expect(isPrefetch(new Headers())).toBe(false);
  });
});

describe('INSTALL_TARGET allow-list (AC-4)', () => {
  it.each([
    ['/', '/'],
    [STORE, STORE],
    [undefined, '/'],
    ['', '/'],
    ['https://evil.example/', '/'],
    ['//evil.example', '/'],
    ['/privacy', '/'],
    ['http://chromewebstore.google.com/detail/x', '/'],
    ['https://chromewebstore.google.com/other/x', '/'],
    ['https://chromewebstore.google.com@evil.example/detail/x', '/'],
    ['https://chromewebstore.google.com.evil.example/detail/x', '/'],
    ['javascript:alert(1)', '/'],
  ])('%s -> %s', (value, want) => {
    expect(safeTarget(value)).toBe(want);
    const env: InstallEnv = { INSTALL_TARGET: value };
    expect(handleInstall(req(), env).headers.get('location')).toBe(want);
  });
});
