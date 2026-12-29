import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as v from 'valibot';
import { MockFileSchema } from './format-entry';
import { MAX_DEPTH } from './json-text';
import { selectMock } from './match';
import { MAX_HAR_BYTES, REMOVED, canMerge, harCues, harToMockFile, harTooBig, readHar, type HarFile, type HarGroup } from './har';

type Rec = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const read = (text: string): HarFile => {
  const r = readHar(text);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.file;
};
const errs = (text: string) => {
  const r = readHar(text);
  if (r.ok) throw new Error('expected an error');
  return r.errors;
};
const group = (file: HarFile, id: string): HarGroup => {
  const g = file.groups.find((x) => x.id === id);
  if (!g) throw new Error(`no group ${id}`);
  return g;
};
/** What the UI and a mock see: everything but the originals kept for "keep". */
const visible = (x: unknown) => JSON.stringify(x, (k, val: unknown) => (k === 'restore' ? undefined : val));
let n = 0;
const newId = () => `id${++n}`;

const JWT = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiI3In0.ZmFrZS1zaWduYXR1cmU';
const SECRETS = ['abc123', JWT, 'tok_test_abc123', 'hunter2', 's-1'];

interface E {
  method?: string;
  url?: string;
  status?: number;
  mime?: string;
  text?: string;
  encoding?: string;
  size?: number;
  headers?: [string, string][];
  reqHeaders?: [string, string][];
  at?: number;
}
const entry = (e: E) => ({
  startedDateTime: new Date(Date.UTC(2026, 11, 1, 10, 0, e.at ?? 0)).toISOString(),
  request: { method: e.method ?? 'GET', url: e.url ?? 'https://a.test/x', httpVersion: 'HTTP/1.1', headers: (e.reqHeaders ?? []).map(([name, value]) => ({ name, value })), cookies: [], queryString: [], headersSize: -1, bodySize: 0 },
  response: {
    status: e.status ?? 200,
    statusText: '',
    httpVersion: 'HTTP/1.1',
    headers: (e.headers ?? []).map(([name, value]) => ({ name, value })),
    cookies: [],
    content: { size: e.size ?? e.text?.length ?? 10, mimeType: e.mime ?? 'application/json', ...(e.text !== undefined ? { text: e.text } : {}), ...(e.encoding ? { encoding: e.encoding } : {}) },
    redirectURL: '',
    headersSize: -1,
    bodySize: -1,
  },
  cache: {},
  timings: { send: 0, wait: 1, receive: 0 },
  time: 1,
});
const har = (...entries: E[]) => JSON.stringify({ log: { version: '1.2', creator: { name: 'Test', version: '1' }, entries: entries.map(entry) } });
const one = (e: E) => read(har(e)).groups[0]!;
const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));

describe('AC-1 reading Chrome and Firefox HAR files', () => {
  const chrome = read(fixture('chrome.har'));
  const firefox = read(fixture('firefox.har'));

  it('reads the creator and browser', () => {
    expect(chrome.creator).toEqual({ name: 'WebInspector', version: '537.36' });
    expect(chrome.browser).toBe('Chrome');
    expect(firefox.creator).toEqual({ name: 'Firefox', version: '133.0' });
    expect(firefox.browser).toBe('Firefox');
  });

  it('groups by method + path, without origin, query or fragment, calls in time order', () => {
    expect(chrome.groups.map((g) => g.id)).toEqual(['GET /api/orders/1042', 'POST /api/login', 'GET /logo.png', 'GET /app.js', 'GET /api/ping', 'GET /api/config']);
    const orders = group(chrome, 'GET /api/orders/1042');
    expect(orders.method).toBe('GET');
    expect(orders.path).toBe('/api/orders/1042');
    expect(orders.calls.map((c) => c.status)).toEqual([200, 200, 503, 200]);
    expect(orders.calls.map((c) => (c.body && 'json' in c.body ? (c.body.json as Rec).status : null))).toEqual(['preparing', 'preparing', null, 'shipped']);
    const first = orders.calls[0]!;
    expect(first.mimeType).toBe('application/json');
    expect(first.headers).toEqual({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    expect(first.body).toEqual({ json: { id: 1042, status: 'preparing' } });
  });

  it('gives the same groups and calls for the same traffic from both browsers (Firefox lists entries out of order)', () => {
    const shape = (f: HarFile) => f.groups.map((g) => ({ id: g.id, calls: g.calls.map((c) => ({ status: c.status, headers: c.headers, body: c.body, mime: c.mimeType, missing: c.bodyMissing, failed: c.failed })) }));
    expect(shape(firefox)).toEqual(shape(chrome));
  });

  it('ignores origin, query and fragment; reads BOM and CRLF text', () => {
    const text = '﻿' + har({ url: 'https://a.test/x?q=1#frag', text: '{"a":1}', at: 2 }, { url: 'http://b.test:8080/x', text: '{"a":2}', at: 1 }).replace(/,/g, ',\r\n');
    const file = read(text);
    expect(file.groups.map((g) => g.id)).toEqual(['GET /x']);
    expect(file.groups[0]!.calls.map((c) => c.body)).toEqual([{ json: { a: 2 } }, { json: { a: 1 } }]);
    expect(read(fixture('chrome.har').replace(/\n/g, '\r\n')).groups.length).toBe(6);
  });

  it('keeps entry order for equal times and uppercases the method', () => {
    const file = read(har({ method: 'post', text: '1' }, { method: 'POST', text: '2' }));
    expect(file.groups.map((g) => g.id)).toEqual(['POST /x']);
    expect(file.groups[0]!.calls.map((c) => c.body)).toEqual([{ json: 1 }, { json: 2 }]);
  });
});

describe('AC-2 response bodies', () => {
  const chrome = read(fixture('chrome.har'));

  it('base64 encoding stays base64', () => {
    const c = group(chrome, 'GET /logo.png').calls[0]!;
    expect(c.body).toEqual({ base64: expect.stringMatching(/^iVBORw0KGgo/) });
    expect(c.mimeType).toBe('image/png');
  });

  it('JS and text/* become text', () => {
    expect(group(chrome, 'GET /app.js').calls[0]!.body).toEqual({ text: "console.log('shop');" });
    expect(group(chrome, 'GET /api/orders/1042').calls[2]!.body).toEqual({ text: 'Service Unavailable' });
    expect(one({ mime: 'application/xml', text: '<a/>' }).calls[0]!.body).toEqual({ text: '<a/>' });
    expect(one({ mime: 'image/svg+xml', text: '<svg/>' }).calls[0]!.body).toEqual({ text: '<svg/>' });
    expect(one({ mime: 'application/x-javascript', text: 'x()' }).calls[0]!.body).toEqual({ text: 'x()' });
  });

  it('JSON mimes that parse become json; ones that do not become text', () => {
    expect(one({ mime: 'application/problem+json; charset=utf-8', text: '{"title":"x"}' }).calls[0]!.body).toEqual({ json: { title: 'x' } });
    expect(one({ mime: 'application/json', text: '{oops' }).calls[0]!.body).toEqual({ text: '{oops' });
  });

  it('other mimes become base64 of the text', () => {
    expect(one({ mime: 'application/octet-stream', text: 'héllo' }).calls[0]!.body).toEqual({ base64: b64('héllo') });
  });

  it('missing content.text: no body and flagged "body not in file"', () => {
    const c = group(chrome, 'GET /api/config').calls[0]!;
    expect(c.body).toBeUndefined();
    expect(c.bodyMissing).toBe(true);
    const firefox = read(fixture('firefox.har'));
    expect(group(firefox, 'GET /api/config').calls[0]!.bodyMissing).toBe(true);
    // An empty body (size 0) is not missing.
    const empty = one({ status: 204, size: 0 }).calls[0]!;
    expect(empty.body).toBeUndefined();
    expect(empty.bodyMissing).toBe(false);
    expect(group(chrome, 'GET /api/orders/1042').calls[0]!.bodyMissing).toBe(false);
  });
});

describe('AC-3 secrets are removed while reading', () => {
  const chrome = read(fixture('chrome.har'));
  const firefox = read(fixture('firefox.har'));

  it('no secret value is visible anywhere in the read file', () => {
    for (const f of [chrome, firefox]) {
      const text = visible(f);
      for (const s of SECRETS) expect(text).not.toContain(s);
    }
  });

  it('removes sensitive response headers and set-cookie, lists each removal per group', () => {
    const login = group(chrome, 'POST /api/login');
    expect(login.calls[0]!.headers['set-cookie']).toBeUndefined();
    expect(login.calls[0]!.headers['access-control-allow-origin']).toBeUndefined();
    expect(login.removed.map((r) => [r.name, r.where, r.canKeep])).toEqual([
      ['cookie', 'request header', false],
      ['authorization', 'request header', false],
      ['set-cookie', 'response header', true],
      ['access-control-allow-origin', 'response header', true],
      ['accessToken', 'response body at user.accessToken', true],
      ['session', 'response body at session', true],
      ['JWT', 'response body at note', true],
    ]);
    expect(group(firefox, 'POST /api/login').removed.map((r) => r.id)).toEqual(login.removed.map((r) => r.id));
    expect(login.calls[0]!.body).toEqual({ json: { user: { id: 7, name: 'Ann', accessToken: REMOVED }, session: REMOVED, remember: true, note: `Bearer ${REMOVED}` } });
  });

  it('request cookie, authorization and proxy-authorization are never stored', () => {
    const file = read(har({ text: '1', reqHeaders: [['Cookie', 'req-cookie-value'], ['Authorization', 'Basic req-auth-value'], ['Proxy-Authorization', 'req-proxy-value']] }));
    const all = JSON.stringify(file);
    for (const s of ['req-cookie-value', 'req-auth-value', 'req-proxy-value']) expect(all).not.toContain(s);
    expect(file.groups[0]!.removed.map((r) => r.name)).toEqual(['cookie', 'authorization', 'proxy-authorization']);
  });

  it('drops content-encoding, content-length, transfer-encoding and connection silently', () => {
    const g = one({ text: '1', headers: [['Content-Encoding', 'br'], ['Content-Length', '9'], ['Transfer-Encoding', 'chunked'], ['Connection', 'keep-alive'], ['X-Kept', 'yes']] });
    expect(g.calls[0]!.headers).toEqual({ 'x-kept': 'yes' });
    expect(g.removed).toEqual([]);
  });

  it('removes secret-named JSON values at any depth and JWTs in any string, keeps harmless values', () => {
    const body = { data: { items: [{ api_key: 'k1', name: 'a' }, { nested: { Password: 42, sessionId: { a: 1 } } }] }, authToken: 'x', author: 'Ann', authenticated: true, token: null, secret: '', list: [JWT, 'ok'] };
    const g = one({ text: JSON.stringify(body) });
    expect(g.calls[0]!.body).toEqual({
      json: { data: { items: [{ api_key: REMOVED, name: 'a' }, { nested: { Password: REMOVED, sessionId: REMOVED } }] }, authToken: REMOVED, author: 'Ann', authenticated: true, token: null, secret: '', list: [REMOVED, 'ok'] },
    });
    expect(g.removed.map((r) => `${r.name} @ ${r.where}`)).toEqual([
      'api_key @ response body at data.items[0].api_key',
      'Password @ response body at data.items[1].nested.Password',
      'sessionId @ response body at data.items[1].nested.sessionId',
      'authToken @ response body at authToken',
      'JWT @ response body at list[0]',
    ]);
  });

  it('removes JWTs in text bodies and in UTF-8 base64 bodies, and in header values', () => {
    expect(one({ mime: 'text/html', text: `<p>${JWT}</p>` }).calls[0]!.body).toEqual({ text: `<p>${REMOVED}</p>` });
    const g = one({ mime: 'application/json', encoding: 'base64', text: b64(JSON.stringify({ token: 'b64-secret', ok: 1 })) });
    expect(g.calls[0]!.body).toEqual({ base64: b64(JSON.stringify({ token: REMOVED, ok: 1 })) });
    expect(g.removed.map((r) => r.name)).toEqual(['token']);
    const h = one({ text: '1', headers: [['X-Auth-Token', 'hdr-secret'], ['X-Trace', JWT]] });
    expect(h.calls[0]!.headers).toEqual({});
    expect(visible(h)).not.toContain('hdr-secret');
  });

  it('the same removal in several calls is listed once', () => {
    const file = read(har({ text: '{"token":"a"}', headers: [['Set-Cookie', 'a=1']] }, { text: '{"token":"b"}', headers: [['set-cookie', 'a=2']] }));
    expect(file.groups[0]!.removed.map((r) => r.name)).toEqual(['set-cookie', 'token']);
  });
});

describe('AC-3 secrets in JSON under any mime, odd JSON, URLs and keys', () => {
  const mockText = (file: HarFile) => JSON.stringify(harToMockFile(file, file.groups.map((g) => g.id), { newId }));
  const noLeak = (e: E, secret: string) => {
    const file = read(har(e));
    expect(visible(file)).not.toContain(secret);
    expect(mockText(file)).not.toContain(secret);
    return file.groups[0]!;
  };

  it('scrubs secret keys in JSON text under text/plain and text/json; the body stays text', () => {
    expect(noLeak({ mime: 'text/plain', text: '{"access_token":"leak-1","a":1}' }, 'leak-1').calls[0]!.body).toEqual({ text: '{"access_token":"[removed]","a":1}' });
    const g = noLeak({ mime: 'text/json', text: '{"token":"leak-2"}' }, 'leak-2');
    expect(g.calls[0]!.body).toEqual({ text: '{"token":"[removed]"}' });
    expect(g.removed.map((r) => r.id)).toEqual(['response body at token: token']);
  });

  it('scrubs JSON with no mime and base64 octet-stream JSON; the body stays base64', () => {
    expect(noLeak({ mime: '', text: '{"password":"leak-3"}' }, 'leak-3').calls[0]!.body).toEqual({ base64: b64('{"password":"[removed]"}') });
    const g = one({ mime: 'application/octet-stream', encoding: 'base64', text: b64('{"secret":"leak-4"}') });
    expect(g.calls[0]!.body).toEqual({ base64: b64('{"secret":"[removed]"}') });
    expect(mockText(read(har({ mime: 'application/octet-stream', encoding: 'base64', text: b64('{"secret":"leak-4"}') })))).not.toContain(b64('{"secret":"leak-4"}'));
  });

  it('keeps a body untouched when nothing is removed', () => {
    expect(one({ mime: 'text/plain', text: '{ "a" : 1 }' }).calls[0]!.body).toEqual({ text: '{ "a" : 1 }' });
  });

  it('a JSON body with __proto__ or nesting over MAX_DEPTH and a secret key is removed whole, and can be kept', () => {
    const proto = noLeak({ text: '{"__proto__":{"x":1},"token":"leak-5"}' }, 'leak-5');
    expect(proto.calls[0]!.body).toEqual({ text: REMOVED });
    expect(proto.removed).toEqual([{ id: 'response body: token', name: 'token', where: 'response body', canKeep: true }]);
    expect(harCues(proto, { keep: ['response body: token'] })[0]).toMatchObject({ text: '{"__proto__":{"x":1},"token":"leak-5"}' });
    expect(({} as Rec).x).toBeUndefined();
    const nested = '{"a":{"__proto__":{"password":"leak-6"}}}';
    expect(noLeak({ mime: 'text/plain', text: nested }, 'leak-6').calls[0]!.body).toEqual({ text: REMOVED });
    const deep = '['.repeat(MAX_DEPTH + 1) + '{"token":"leak-7"}' + ']'.repeat(MAX_DEPTH + 1);
    expect(noLeak({ text: deep }, 'leak-7').calls[0]!.body).toEqual({ text: REMOVED });
    expect(noLeak({ mime: 'application/octet-stream', encoding: 'base64', text: b64(deep) }, 'leak-7').calls[0]!.body).toEqual({ base64: b64(REMOVED) });
  });

  it('keeping a secret in a re-written text body puts back only that value', () => {
    const g = one({ mime: 'text/plain', text: '{"token":"t-1","password":"p-1"}' });
    const cue = harCues(g, { keep: ['response body at token: token'] })[0] as Rec;
    expect(JSON.parse(cue.text)).toEqual({ token: 't-1', password: REMOVED });
  });

  it('JWT-shaped JSON keys are renamed and listed, not keepable', () => {
    const g = noLeak({ text: JSON.stringify({ [JWT]: 1, a: { [`x${JWT}`]: { token: 'leak-8' } } }) }, 'leak-8');
    expect(visible(g)).not.toContain('eyJhbGci');
    expect(g.calls[0]!.body).toEqual({ json: { [REMOVED]: 1, a: { [`x${REMOVED}`]: { token: REMOVED } } } });
    expect(g.removed.find((r) => r.where === `response body at ${REMOVED}`)).toEqual({ id: `response body at ${REMOVED}: JWT`, name: 'JWT', where: `response body at ${REMOVED}`, canKeep: false });
  });

  it('widened secret key names', () => {
    const body = { private_key: 'k', credentials: { u: 1 }, csrf: 'c', xsrfToken: 'x', signature: 's', pwd: 'p', code: 'stays', otp_hint: 'stays' };
    expect(one({ text: JSON.stringify(body) }).calls[0]!.body).toEqual({
      json: { private_key: REMOVED, credentials: REMOVED, csrf: REMOVED, xsrfToken: REMOVED, signature: REMOVED, pwd: REMOVED, code: 'stays', otp_hint: 'stays' },
    });
  });

  it('x-csrf and x-xsrf response headers are removed', () => {
    const g = noLeak({ text: '1', headers: [['X-CSRF', 'leak-9'], ['X-XSRF-Token', 'leak-9'], ['X-Kept', 'ok']] }, 'leak-9');
    expect(g.calls[0]!.headers).toEqual({ 'x-kept': 'ok' });
    expect(g.removed.map((r) => r.name)).toEqual(['x-csrf', 'x-xsrf-token']);
  });

  it('secret query and fragment params in location, link and refresh headers are removed; keep puts the value back', () => {
    const g = noLeak(
      {
        status: 302,
        text: '',
        headers: [
          ['Location', 'https://app.test/cb?code=leak-a&state=s1#access_token=leak-b&x=1'],
          ['Link', '<https://a.test/p?page=2&api_key=leak-c>; rel="next"'],
          ['Refresh', '0; url=https://a.test/?session=leak-d'],
          ['Content-Location', 'https://a.test/x?q=1'],
        ],
      },
      'leak-',
    );
    expect(g.calls[0]!.headers).toEqual({
      location: `https://app.test/cb?code=${REMOVED}&state=s1#access_token=${REMOVED}&x=1`,
      link: `<https://a.test/p?page=2&api_key=${REMOVED}>; rel="next"`,
      refresh: `0; url=https://a.test/?session=${REMOVED}`,
      'content-location': 'https://a.test/x?q=1',
    });
    expect(g.removed.map((r) => r.id)).toEqual(['response header: location', 'response header: link', 'response header: refresh']);
    const cue = harCues(g, { keep: ['response header: link'] })[0] as Rec;
    expect(cue.headers.link).toBe('<https://a.test/p?page=2&api_key=leak-c>; rel="next"');
    expect(cue.headers.location).toContain(REMOVED);
  });

  it('a secret URL param value is removed whole: up to the next &, # or > or the end, not cut at , or ;', () => {
    const link = '<https://a.test/p?token=leak-l1,leak-l2&page=2>; rel="next", <https://a.test/p?page=1&code=leak-l3;leak-l4>; rel="prev"';
    const g = noLeak(
      {
        status: 302,
        text: '',
        headers: [
          ['Location', '/cb?token=abc,leak-c1&state=s1'],
          ['Content-Location', '/cb?code=abc;leak-s1#x=1'],
          ['Link', link],
        ],
      },
      'leak-',
    );
    expect(g.calls[0]!.headers).toEqual({
      location: `/cb?token=${REMOVED}&state=s1`,
      'content-location': `/cb?code=${REMOVED}#x=1`,
      link: `<https://a.test/p?token=${REMOVED}&page=2>; rel="next", <https://a.test/p?page=1&code=${REMOVED}>; rel="prev"`,
    });
    const keep = ['response header: location', 'response header: content-location', 'response header: link'];
    const cue = harCues(g, { keep })[0] as Rec;
    expect(cue.headers).toMatchObject({ location: '/cb?token=abc,leak-c1&state=s1', 'content-location': '/cb?code=abc;leak-s1#x=1', link });
  });

  it('a JWT in the URL path becomes a :jwt param in the group, mock name and match', () => {
    const file = read(har({ url: `https://a.test/reset/${JWT}/confirm`, text: '1' }, { url: `https://a.test/reset/eyJhbGciOiJub25lIn0.eyJzdWIiOiI4In0.c2ln/confirm`, text: '2', at: 1 }));
    expect(file.groups.map((x) => x.id)).toEqual(['GET /reset/:jwt/confirm']);
    expect(file.groups[0]!.calls).toHaveLength(2);
    expect(file.groups[0]!.removed).toEqual([{ id: 'request path: JWT', name: 'JWT', where: 'request path', canKeep: false }]);
    const out = harToMockFile(file, ['GET /reset/:jwt/confirm'], { newId });
    expect(JSON.stringify(out)).not.toContain('eyJ');
    expect(out.mocks[0]!.name).toBe('GET /reset/:jwt/confirm');
    expect(out.mocks[0]!.match.url).toEqual({ type: 'param', value: '/reset/:jwt/confirm' });
  });

  it('form-encoded bodies: secret-named params removed, listed, keepable; the body type stays', () => {
    const form = 'access_token=leak-f1&token_type=bearer&expires_in=3600&refresh_token=leak-f2&scope=a+b';
    const cleaned = `access_token=${REMOVED}&token_type=${REMOVED}&expires_in=3600&refresh_token=${REMOVED}&scope=a+b`;
    const base = noLeak({ mime: 'application/x-www-form-urlencoded', text: form }, 'leak-f');
    expect(base.calls[0]!.body).toEqual({ base64: b64(cleaned) });
    expect(base.removed.map((r) => [r.id, r.canKeep])).toEqual([['response body: access_token', true], ['response body: token_type', true], ['response body: refresh_token', true]]);
    // The secret is hidden in base64: check the decoded body too.
    const enc = one({ mime: 'application/x-www-form-urlencoded', encoding: 'base64', text: b64(form) });
    expect(enc.calls[0]!.body).toEqual({ base64: b64(cleaned) });
    const mock = JSON.stringify(harToMockFile(read(har({ mime: 'application/x-www-form-urlencoded', encoding: 'base64', text: b64(form) })), ['GET /x'], { newId }));
    expect(mock).not.toContain(b64(form));
    expect(atob((harCues(enc)[0] as Rec).base64)).not.toContain('leak-f');
    expect(noLeak({ mime: 'text/plain', text: form }, 'leak-f').calls[0]!.body).toEqual({ text: cleaned });
    const kept = harCues(enc, { keep: ['response body: refresh_token'] })[0] as Rec;
    expect(atob(kept.base64)).toBe(`access_token=${REMOVED}&token_type=${REMOVED}&expires_in=3600&refresh_token=leak-f2&scope=a+b`);
    expect(one({ mime: 'text/plain', text: 'a=1&b=2' }).calls[0]!.body).toEqual({ text: 'a=1&b=2' });
    expect(one({ mime: 'text/plain', text: 'token = x and more' }).calls[0]!.body).toEqual({ text: 'token = x and more' });
  });

  it('several set-cookie lines are kept one by one, never joined with ", "', () => {
    const a = 'a=1; Expires=Wed, 21 Oct 2026 07:28:00 GMT';
    const b = 'b=2; Path=/';
    const g = one({ text: '1', headers: [['Set-Cookie', a], ['Set-Cookie', b]] });
    expect(g.removed.map((r) => r.id)).toEqual(['response header: set-cookie']);
    expect(g.calls[0]!.restore.filter((r) => r.kind === 'header').map((r) => (r.kind === 'header' ? r.value : ''))).toEqual([a, b]);
    const cue = harCues(g, { keep: ['response header: set-cookie'] })[0] as Rec;
    expect(cue.headers['set-cookie']).toBe(b);
  });
});

describe('AC-4 converting picked groups to mocks', () => {
  const chrome = read(fixture('chrome.har'));
  const all = chrome.groups.map((g) => g.id);

  it('passes MockFileSchema: one mock per group, path param match, cues in order', () => {
    const out = harToMockFile(chrome, all, { newId, sceneName: 'checkout.har' });
    expect(v.safeParse(MockFileSchema, out).success).toBe(true);
    expect(out.mocks).toHaveLength(6);
    expect(out.scenes).toEqual([{ id: out.mocks[0]!.sceneId, name: 'checkout.har', enabled: true }]);
    const orders = out.mocks[0]!;
    expect(orders).toMatchObject({ name: 'GET /api/orders/1042', enabled: false, match: { methods: ['GET'], url: { type: 'param', value: '/api/orders/1042' } } });
    expect(orders.sequence).toMatchObject({ pick: 'order', after: 'last' });
    expect(orders.sequence!.cues.map((c) => (c.type === 'response' ? c.status : c.type))).toEqual([200, 200, 503, 200]);
    expect(orders.sequence!.cues[0]).toEqual({ type: 'response', status: 200, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, json: { id: 1042, status: 'preparing' } });
    expect(orders.sequence!.cues[2]).toMatchObject({ text: 'Service Unavailable' });
    const logo = out.mocks.find((m) => m.name === 'GET /logo.png')!;
    expect(logo.sequence!.cues[0]).toMatchObject({ base64: expect.any(String) });
    const config = out.mocks.find((m) => m.name === 'GET /api/config')!;
    expect(config.sequence!.cues[0]).toEqual({ type: 'response', status: 200, headers: expect.any(Object) });
  });

  it('only picked groups; no secret ends up in the mocks', () => {
    const out = harToMockFile(chrome, ['POST /api/login', 'nope'], { newId });
    expect(out.mocks.map((m) => m.name)).toEqual(['POST /api/login']);
    const text = JSON.stringify(out);
    for (const s of SECRETS) expect(text).not.toContain(s);
    expect(JSON.stringify(harToMockFile(read(fixture('firefox.har')), all, { newId }))).not.toMatch(/abc123|tok_test|eyJhbGci/);
  });

  it('status 0 / failed call becomes a network-error fault', () => {
    expect(harCues(group(chrome, 'GET /api/ping'))).toEqual([{ type: 'fault', kind: 'network-error' }]);
    expect(group(chrome, 'GET /api/ping').calls[0]!.failed).toBe(true);
    expect(harCues(group(read(fixture('firefox.har')), 'GET /api/ping'))).toEqual([{ type: 'fault', kind: 'network-error' }]);
  });

  it('1xx and 304 calls are dropped and counted; a group left empty is not offered', () => {
    expect(chrome.groups.some((g) => g.path === '/api/feed')).toBe(false);
    expect(chrome.dropped).toBe(1);
    const file = read(har({ status: 101, text: '' }, { status: 200, text: '1' }, { status: 304 }));
    expect(file.groups[0]!.calls.map((c) => c.status)).toEqual([200]);
    expect(file.groups[0]!.dropped).toBe(2);
    expect(file.dropped).toBe(2);
  });

  it('a kept item is restored to its original value; the others stay removed', () => {
    const login = group(chrome, 'POST /api/login');
    const id = (name: string) => login.removed.find((r) => r.name === name)!.id;
    const out = harToMockFile(chrome, [login.id], { newId, keep: { [login.id]: [id('set-cookie'), id('accessToken'), id('JWT'), id('cookie')] } });
    expect(v.safeParse(MockFileSchema, out).success).toBe(true);
    const cue = out.mocks[0]!.sequence!.cues[0] as Rec;
    expect(cue.headers['set-cookie']).toBe('sid=abc123; Path=/; HttpOnly');
    expect(cue.headers['access-control-allow-origin']).toBeUndefined();
    expect(cue.json).toEqual({ user: { id: 7, name: 'Ann', accessToken: 'tok_test_abc123' }, session: REMOVED, remember: true, note: `Bearer ${JWT}` });
    // Keeping does not change the read file.
    expect(visible(chrome)).not.toContain('tok_test_abc123');
  });

  it('restores kept items in text and base64 bodies', () => {
    const t = one({ mime: 'text/plain', text: `a ${JWT}` });
    expect(harCues(t, { keep: [t.removed[0]!.id] })).toEqual([{ type: 'response', status: 200, text: `a ${JWT}` }]);
    const raw = b64(JSON.stringify({ token: 'b64-secret', ok: 1 }));
    const g = one({ mime: 'application/json', encoding: 'base64', text: raw });
    expect(harCues(g, { keep: [g.removed[0]!.id] })[0]).toMatchObject({ base64: b64(JSON.stringify({ token: 'b64-secret', ok: 1 })) });
  });
});

describe('AC-5 merge same calls', () => {
  const chrome = read(fixture('chrome.har'));
  it('joins neighbouring equal calls with repeat, order unchanged', () => {
    const orders = group(chrome, 'GET /api/orders/1042');
    expect(canMerge(orders)).toBe(true);
    const cues = harCues(orders, { merge: true });
    expect(cues.map((c) => [c.type === 'response' ? c.status : c.type, c.repeat])).toEqual([[200, 2], [503, undefined], [200, undefined]]);
    const out = harToMockFile(chrome, [orders.id], { newId, merge: [orders.id] });
    expect(out.mocks[0]!.sequence!.cues).toHaveLength(3);
    expect(v.safeParse(MockFileSchema, out).success).toBe(true);
  });
  it('does not merge different or non-neighbouring calls', () => {
    expect(canMerge(group(chrome, 'POST /api/login'))).toBe(false);
    const g = one({ text: '1' });
    const file = read(har({ text: '1', at: 0 }, { text: '2', at: 1 }, { text: '1', at: 2 }));
    expect(canMerge(file.groups[0]!)).toBe(false);
    expect(harCues(file.groups[0]!, { merge: true })).toHaveLength(3);
    expect(harCues(g, { merge: true })).toHaveLength(1);
  });
  it('merges failed calls in a row too', () => {
    const file = read(har({ status: 0, at: 0 }, { status: 0, at: 1 }));
    expect(harCues(file.groups[0]!, { merge: true })).toEqual([{ type: 'fault', kind: 'network-error', repeat: 2 }]);
  });
});

describe('AC-6 broken input gives a plain error, never a throw', () => {
  it('not JSON: message with line and column', () => {
    const e = errs('{\n  "log": {\n    "entries": [,]\n  }\n}');
    expect(e[0]).toEqual({ path: 'line 3, column 17', code: 'SYNTAX_AT', params: { syntax: 'JSON', line: 3, col: 17, detail: "Unexpected token ','" } });
  });
  it('JSON without log.entries', () => {
    for (const t of ['{}', '[]', '{"log":{}}', '{"log":{"entries":{}}}', 'null', '"x"']) expect(errs(t)).toEqual([{ path: '(file)', code: 'NOT_HAR', params: {} }]);
  });
  it('empty or no usable entries', () => {
    for (const t of ['', '  \n', '﻿', '{"log":{"entries":[]}}', har({ status: 304 }), har({ url: 'data:text/plain,hi' })]) expect(errs(t)).toEqual([{ path: '(file)', code: 'NOTHING_TO_IMPORT', params: {} }]);
  });
  it('over the 100 MB cap names the cap', () => {
    expect(harTooBig(MAX_HAR_BYTES)).toBe(false);
    expect(harTooBig(MAX_HAR_BYTES + 1)).toBe(true);
    expect(errs(`[${' '.repeat(MAX_HAR_BYTES)}]`)).toEqual([{ path: '(file)', code: 'TOO_BIG', params: { mb: 100 } }]);
  });
  it('__proto__ keys are refused and nothing is polluted', () => {
    const e = errs('{"log":{"entries":[{"__proto__":{"polluted":1},"request":{"method":"GET","url":"https://a.test/"},"response":{"status":200,"content":{"text":"{\\"__proto__\\":{\\"x\\":1}}","mimeType":"application/json"}}}]}}');
    expect(e[0]!.code).toBe('PROTO_KEY');
    expect(({} as Rec).polluted).toBeUndefined();
  });
  it('a __proto__ key inside a body keeps the body as text', () => {
    const g = one({ text: '{"__proto__":{"x":1}}' });
    expect(g.calls[0]!.body).toEqual({ text: '{"__proto__":{"x":1}}' });
    expect(({} as Rec).x).toBeUndefined();
  });
  it('nesting over MAX_DEPTH is stopped', () => {
    const deep = '{"log":{"entries":[],"x":' + '['.repeat(MAX_DEPTH + 5) + ']'.repeat(MAX_DEPTH + 5) + '}}';
    expect(errs(deep)[0]!.code).toBe('TOO_DEEP');
    const veryDeep = '['.repeat(200_000) + ']'.repeat(200_000);
    expect(errs(veryDeep)[0]!.code).toMatch(/^(TOO_DEEP|SYNTAX)/);
  });
  it('skips and counts entries without a valid http(s) URL or method', () => {
    const file = read(har({ text: '1' }, { url: 'data:text/plain,x' }, { url: 'not a url' }, { url: 'wss://a.test/s' }, { method: 'G ET' }, { method: '' }));
    expect(file.groups.map((g) => g.id)).toEqual(['GET /x']);
    expect(file.skipped).toBe(5);
    expect(file.entries).toBe(6);
    const chrome = read(fixture('chrome.har'));
    expect(chrome.skipped).toBe(1);
  });
  it('odd entry shapes are skipped, not thrown', () => {
    const t = JSON.stringify({ log: { entries: [null, 1, 'x', {}, { request: {} }, { request: { method: 'GET', url: 'https://a.test/' } }, { request: { method: 'GET', url: 'https://a.test/' }, response: { status: '200', content: 5, headers: 'x' } }, JSON.parse(har({ text: '1' })).log.entries[0]] } });
    const file = read(t);
    expect(file.groups.map((g) => g.id)).toEqual(['GET /x']);
    expect(file.skipped).toBe(7);
  });
});

describe('AC-7 pure reader with progress', () => {
  it('reports progress (done, total) up to the end', () => {
    const calls: [number, number][] = [];
    const text = har(...Array.from({ length: 250 }, (_, i) => ({ url: `https://a.test/p${i % 3}`, text: String(i), at: i % 60 })));
    const r = readHar(text, { onProgress: (done, total) => calls.push([done, total]) });
    expect(r.ok).toBe(true);
    expect(calls[0]).toEqual([0, 250]);
    expect(calls.at(-1)).toEqual([250, 250]);
    expect(calls.length).toBeLessThanOrEqual(110);
    expect(calls.every(([d], i) => i === 0 || d > calls[i - 1]![0])).toBe(true);
  });
  it('the HAR modules use no browser API, network or timers', () => {
    for (const f of ['har.ts', 'har-read.ts', 'har-mocks.ts', 'json-text.ts']) {
      const src = readFileSync(new URL(`./${f}`, import.meta.url), 'utf8');
      expect(src, f).not.toMatch(/\b(browser|chrome)\.|\bfetch\(|XMLHttpRequest|WebSocket|setTimeout|setInterval|requestAnimationFrame|import\(/);
      expect(src, f).not.toMatch(/from '\.\/(openapi|index|engine|bridge)'/);
    }
  });
});

// Issue 227: each named GraphQL operation is its own group and mock.
const GQL = 'https://a.test/graphql';
const gqlEntry = (postData: unknown, over: E = {}) => {
  const e = entry({ method: 'POST', url: GQL, ...over }) as Rec;
  if (postData !== undefined) e.request.postData = postData;
  return e;
};
const op = (name: unknown, more: object = {}) => ({ mimeType: 'application/json', text: JSON.stringify({ operationName: name, ...more }) });
const harRaw = (...entries: unknown[]) => JSON.stringify({ log: { version: '1.2', creator: { name: 'Test', version: '1' }, entries } });
const mocksOf = (file: HarFile, options: Parameters<typeof harToMockFile>[2] = {}) => harToMockFile(file, file.groups.map((g) => g.id), { newId, ...options }).mocks;

describe('#227 GraphQL operations', () => {
  const file = read(
    harRaw(
      gqlEntry(op('GetCart'), { at: 3, text: '{"n":3}' }),
      gqlEntry(op('GetUser'), { at: 2, text: '{"n":2}' }),
      gqlEntry(op('GetCart'), { at: 1, text: '{"n":1}' }),
    ),
  );

  it('AC-1: two mocks, each with its own answers in time order', () => {
    expect(file.groups.map((g) => [g.id, g.method, g.path, g.operationName, g.calls.length])).toEqual([
      ['POST /graphql GetCart', 'POST', '/graphql', 'GetCart', 2],
      ['POST /graphql GetUser', 'POST', '/graphql', 'GetUser', 1],
    ]);
    expect(mocksOf(file).map((m) => m.sequence!.cues.map((c) => (c as Rec).json.n))).toEqual([[1, 3], [2]]);
  });

  it('AC-2, AC-3: the match adds the operation name, the name ends with it, the file passes the schema', () => {
    const out = harToMockFile(file, file.groups.map((g) => g.id), { newId, site: 'https://a.test/' });
    expect(out.mocks[0]!.name).toBe('POST /graphql GetCart');
    expect(out.mocks[0]!.match).toEqual({ methods: ['POST'], url: { type: 'param', value: '/graphql' }, body: { json: { operationName: 'GetCart' } }, pageUrl: { type: 'wildcard', value: 'https://a.test*' } });
    expect(v.safeParse(MockFileSchema, out).success).toBe(true);
  });

  it('AC-4: variables do not split an operation; merge and keep work per group', () => {
    const f = read(
      harRaw(
        gqlEntry(op('A', { variables: { id: 1 } }), { at: 1, text: '{"token":"t"}' }),
        gqlEntry(op('A', { variables: { id: 2 } }), { at: 2, text: '{"token":"t"}' }),
        gqlEntry(op('B'), { at: 3, text: '{"token":"u"}' }),
        gqlEntry(op('B'), { at: 4, text: '{"token":"u"}' }),
      ),
    );
    expect(f.groups.map((g) => [g.id, g.calls.length])).toEqual([['POST /graphql A', 2], ['POST /graphql B', 2]]);
    const mocks = mocksOf(f, { merge: ['POST /graphql A'], keep: { 'POST /graphql A': f.groups[0]!.removed.map((r) => r.id) } });
    expect(mocks[0]!.sequence!.cues).toEqual([expect.objectContaining({ json: { token: 't' }, repeat: 2 })]);
    expect(mocks[1]!.sequence!.cues).toEqual([expect.objectContaining({ json: { token: REMOVED } }), expect.objectContaining({ json: { token: REMOVED } })]);
  });

  it.each([['plain first', [0, 1, 2]], ['plain last', [2, 1, 0]], ['plain between', [1, 0, 2]]])('AC-5: operation mocks come before the plain mock and each call gets its own (%s)', (_, at) => {
    const bodies = [undefined, op('A'), op('B')];
    const f = read(harRaw(...bodies.map((b, i) => gqlEntry(b, { at: at[i]!, text: `{"n":${i}}` })), gqlEntry(undefined, { url: 'https://a.test/other', at: 9 })));
    const out = harToMockFile(f, f.groups.map((g) => g.id), { newId });
    const names = out.mocks.map((m) => m.name);
    expect(names.indexOf('POST /graphql')).toBeGreaterThan(Math.max(names.indexOf('POST /graphql A'), names.indexOf('POST /graphql B')));
    const on = out.mocks.map((m) => ({ ...m, enabled: true }));
    const answered = (body?: string) => selectMock(on, out.scenes, { method: 'POST', url: GQL, ...(body === undefined ? {} : { body }) })?.name;
    expect([answered(), answered(bodies[1]!.text), answered(bodies[2]!.text), answered('{"operationName":"C"}')]).toEqual(['POST /graphql', 'POST /graphql A', 'POST /graphql B', 'POST /graphql']);
  });

  it('AC-5: operation mocks come before all other mocks, which keep their order', () => {
    const f = read(harRaw(gqlEntry(undefined, { url: 'https://a.test/first', at: 1 }), gqlEntry(undefined, { at: 2 }), gqlEntry(op('A'), { at: 3 }), gqlEntry(undefined, { url: 'https://a.test/last', at: 4 })));
    expect(mocksOf(f).map((m) => m.name)).toEqual(['POST /graphql A', 'POST /first', 'POST /graphql', 'POST /last']);
  });

  it('AC-5: a plain `:jwt` mock that also fits the address does not answer an operation', () => {
    const f = read(harRaw(gqlEntry(undefined, { url: `https://a.test/api/${JWT}`, at: 1 }), gqlEntry(op('A'), { url: 'https://a.test/api/graphql', at: 2 })));
    const out = harToMockFile(f, f.groups.map((g) => g.id), { newId });
    const on = out.mocks.map((m) => ({ ...m, enabled: true }));
    expect(selectMock(on, out.scenes, { method: 'POST', url: 'https://a.test/api/graphql', body: op('A').text })?.name).toBe('POST /api/graphql A');
  });

  it('keeps the name exactly as sent', () => {
    const f = read(harRaw(gqlEntry(op(' get Cart '))));
    expect([f.groups[0]!.id, mocksOf(f)[0]!.match.body]).toEqual(['POST /graphql  get Cart ', { json: { operationName: ' get Cart ' } }]);
    expect(read(harRaw(gqlEntry(op('x'.repeat(200))))).groups[0]!.operationName).toHaveLength(200);
  });

  const none: [string, unknown, E?][] = [
    ['no body', undefined],
    ['form text', { mimeType: 'application/x-www-form-urlencoded', text: 'operationName=A' }],
    ['other text', { text: 'hello' }],
    ['invalid JSON', { text: '{"operationName":"A"' }],
    ['JSON array (batch)', { text: '[{"operationName":"A"}]' }],
    ['JSON null', { text: 'null' }],
    ['missing', { text: '{"query":"query A { a }"}' }],
    ['null', op(null)],
    ['number', op(1)],
    ['object', op({ a: 1 })],
    ['empty', op('')],
    ['blank', op('  \n ')],
    ['201 characters', op('x'.repeat(201))],
    ['holding a JWT', op(`A ${JWT}`)],
    ['only nested', { text: '{"extensions":{"operationName":"A"}}' }],
    ['only in the URL query', undefined, { url: `${GQL}?operationName=A` }],
    ['GET with a body', op('A'), { method: 'GET' }],
    ['HEAD with a body', op('A'), { method: 'HEAD' }],
    ['body over 1 MB', op('A', { pad: 'x'.repeat(1024 * 1024) })],
    ['body over 1 MB in bytes only', op('A', { pad: 'é'.repeat(600_000) })],
    ['postData not an object', 'x'],
    ['text not a string', { text: { operationName: 'A' } }],
    ['only params', { mimeType: 'application/json', params: [{ name: 'operationName', value: 'A' }] }],
  ];
  it.each(none)('AC-6: no operation name: %s', (_, postData, over) => {
    const f = read(harRaw(gqlEntry(postData, over)));
    const method = over?.method ?? 'POST';
    expect(f.groups.map((g) => [g.id, g.operationName])).toEqual([[`${method} /graphql`, undefined]]);
    const mock = mocksOf(f)[0]!;
    expect([mock.name, mock.match]).toEqual([`${method} /graphql`, { methods: [method], url: { type: 'param', value: '/graphql' } }]);
  });
});
