import { describe, expect, it } from 'vitest';
import { loadMockFile } from '@stubstage/core/format';
import { createHarSession, sniffBrowser, snippetOf, type HarOut } from './har-session';

// #23 chunk b: the worker side of the HAR import. Only summaries cross to the panel; the originals of removed secrets stay here.
const JWT = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiI3In0.ZmFrZS1zaWduYXR1cmU';
const SECRETS = ['SECRET-cookie-1', 'SECRET-auth-2', 'SECRET-token-3', JWT];

const entry = (url: string, status: number, text: string | undefined, at: number, headers: [string, string][] = [], reqHeaders: [string, string][] = []) => ({
  startedDateTime: new Date(Date.UTC(2026, 11, 1, 10, 0, at)).toISOString(),
  request: { method: 'GET', url, httpVersion: 'HTTP/1.1', headers: reqHeaders.map(([name, value]) => ({ name, value })), cookies: [], queryString: [], headersSize: -1, bodySize: 0 },
  response: { status, statusText: status === 503 ? 'Service Unavailable' : 'OK', httpVersion: 'HTTP/1.1', headers: headers.map(([name, value]) => ({ name, value })), cookies: [], content: { size: 10, mimeType: 'application/json', ...(text === undefined ? {} : { text }) }, redirectURL: '', headersSize: -1, bodySize: -1 },
  cache: {},
  timings: { send: 0, wait: 1, receive: 0 },
  time: 1,
});
const HAR = JSON.stringify({
  log: {
    version: '1.2',
    creator: { name: 'WebInspector', version: '537.36' },
    entries: [
      entry('https://shop.test/api/orders/1?x=1', 200, '{"status":"preparing","token":"SECRET-token-3"}', 1, [['set-cookie', 'sid=SECRET-cookie-1']], [['authorization', 'Bearer SECRET-auth-2']]),
      entry('https://shop.test/api/orders/1', 200, '{"status":"preparing","token":"SECRET-token-3"}', 2, [['set-cookie', 'sid=SECRET-cookie-1']]),
      entry('https://shop.test/api/orders/1', 503, '', 3),
      entry('https://shop.test/api/me', 200, `{"name":"Ann","jwt":"${JWT}"}`, 4),
      entry('https://shop.test/img.png', 0, undefined, 5),
    ],
  },
});

async function session(text = HAR, name = 'shop.har') {
  const out: HarOut[] = [];
  const s = createHarSession((m) => out.push(m));
  await s.handle({ type: 'read', file: new File([text], name) });
  return { s, out };
}
const last = <T extends HarOut['type']>(out: HarOut[], type: T) => out.filter((m): m is Extract<HarOut, { type: T }> => m.type === type).at(-1)!;
const noSecret = (x: unknown) => {
  const s = JSON.stringify(x);
  for (const secret of SECRETS) expect(s).not.toContain(secret);
};

describe('read: what crosses to the panel', () => {
  it('posts the browser, progress, then a summary with groups, counts and removals', async () => {
    const { out } = await session();
    expect(out[0]).toEqual({ type: 'about', browser: 'Chrome' });
    expect(out.filter((m) => m.type === 'progress').at(-1)).toEqual({ type: 'progress', done: 5, total: 5 });
    const { summary } = last(out, 'read');
    expect(summary.browser).toBe('Chrome');
    expect(summary.groups.map((g) => [g.id, g.calls, g.statuses, g.failed])).toEqual([
      ['GET /api/orders/1', 3, [200, 503], false],
      ['GET /api/me', 1, [200], false],
      ['GET /img.png', 1, [], true],
    ]);
    expect(summary.groups[0]!.removed.map((r) => [r.name, r.canKeep])).toContainEqual(['authorization', false]);
    expect(summary.groups[0]!.removed.map((r) => r.where)).toContain('response header');
  });

  it('never posts a removed secret, nor the originals kept for "keep" (AC-3, AC-13)', async () => {
    const { s, out } = await session();
    await s.handle({ type: 'preview', id: 1, group: 'GET /api/orders/1', keep: ['response header: set-cookie', 'response body at token: token'], merge: true });
    await s.handle({ type: 'preview', id: 2, group: 'GET /api/me', keep: ['response body at jwt: jwt'], merge: false });
    for (const m of out) noSecret(m);
    expect(JSON.stringify(out)).not.toContain('restore');
  });

  it('a broken file posts the errors (AC-14)', async () => {
    const { out } = await session('{"log": {}}');
    expect(last(out, 'failed').errors).toEqual([{ path: '(file)', message: 'This is not a HAR file: no log.entries' }]);
    const bad = await session('{"log": ');
    expect(last(bad.out, 'failed').errors[0]!.message).toMatch(/^Not valid JSON at line 1, column \d+/);
  });
});

describe('a message that throws', () => {
  it('posts a plain failed message instead of rejecting, and the next message still runs', async () => {
    const out: HarOut[] = [];
    const s = createHarSession((m) => out.push(m));
    // The file moved after it was picked: reading it throws (NotReadableError in a browser).
    const gone = { slice: () => new Blob(['']), text: () => Promise.reject(new Error('NotReadableError')) } as unknown as Blob;
    await expect(s.handle({ type: 'read', file: gone })).resolves.toBeUndefined();
    expect(last(out, 'failed').errors).toEqual([{ path: '(file)', message: 'The file could not be read in this panel' }]);
    await s.handle({ type: 'read', file: new File([HAR], 'shop.har') });
    expect(last(out, 'read').summary.groups).toHaveLength(3);
  });
});

describe('preview (AC-11, AC-5)', () => {
  it('one row per cue with status and a short body, and whether calls can be merged', async () => {
    const { s, out } = await session();
    await s.handle({ type: 'preview', id: 7, group: 'GET /api/orders/1', keep: [], merge: false });
    const p = last(out, 'preview');
    expect(p.id).toBe(7);
    expect(p.preview.canMerge).toBe(true);
    expect(p.preview.cues.map((c) => [c.status, c.snippet, c.statusText, c.repeat])).toEqual([
      [200, '"status": "preparing", "token": "[removed]"', 'OK', 1],
      [200, '"status": "preparing", "token": "[removed]"', 'OK', 1],
      [503, '', 'Service Unavailable', 1],
    ]);
    await s.handle({ type: 'preview', id: 8, group: 'GET /api/orders/1', keep: [], merge: true });
    expect(last(out, 'preview').preview.cues.map((c) => [c.status, c.repeat])).toEqual([
      [200, 2],
      [503, 1],
    ]);
  });

  it('a kept item changes which calls merge, but rows still show the cleaned call', async () => {
    const two = JSON.stringify({
      log: { version: '1.2', creator: { name: 'Firefox', version: '1' }, entries: [entry('https://a.test/a', 200, '{"token":"SECRET-token-3"}', 1), entry('https://a.test/a', 200, '{"token":"SECRET-token-9"}', 2)] },
    });
    const { s, out } = await session(two);
    await s.handle({ type: 'preview', id: 1, group: 'GET /a', keep: ['response body at token: token'], merge: true });
    const p = last(out, 'preview').preview;
    expect(p.canMerge).toBe(false);
    expect(p.cues.map((c) => [c.snippet, c.repeat])).toEqual([
      ['"token": "[removed]"', 1],
      ['"token": "[removed]"', 1],
    ]);
    expect(JSON.stringify(out)).not.toMatch(/SECRET-token/);
  });

  it('a failed call and a missing body say so', async () => {
    const { s, out } = await session();
    await s.handle({ type: 'preview', id: 1, group: 'GET /img.png', keep: [], merge: false });
    expect(last(out, 'preview').preview.cues).toEqual([{ status: 0, failed: true, missing: true, snippet: '', statusText: 'OK', repeat: 1 }]);
  });
});

describe('build (AC-4, AC-12)', () => {
  it('makes a valid mock file of the picked groups; only kept items are put back', async () => {
    const { s, out } = await session();
    await s.handle({ type: 'build', id: 3, picked: ['GET /api/orders/1', 'GET /api/me'], keep: { 'GET /api/orders/1': ['response header: set-cookie'] }, merge: ['GET /api/orders/1'], sceneName: 'shop.har' });
    const { file } = last(out, 'built');
    expect(loadMockFile(file).ok).toBe(true);
    expect(file.scenes.map((x) => x.name)).toEqual(['shop.har']);
    expect(file.mocks.map((m) => [m.name, m.enabled, m.match.url])).toEqual([
      ['GET /api/orders/1', false, { type: 'param', value: '/api/orders/1' }],
      ['GET /api/me', false, { type: 'param', value: '/api/me' }],
    ]);
    const text = JSON.stringify(file);
    expect(text).toContain('SECRET-cookie-1');
    for (const secret of ['SECRET-auth-2', 'SECRET-token-3', JWT]) expect(text).not.toContain(secret);
  });

  it('a keep for a group that is not picked, or of a request header, puts nothing back', async () => {
    const { s, out } = await session();
    await s.handle({ type: 'build', id: 4, picked: ['GET /api/orders/1'], keep: { 'GET /api/me': ['response body at jwt: jwt'], 'GET /api/orders/1': ['request header: authorization'] }, merge: [], sceneName: 'x' });
    noSecret(last(out, 'built').file);
  });
});

describe('helpers', () => {
  it('names the browser from the start of the file', () => {
    expect(sniffBrowser('{"log":{"version":"1.2","creator":{"name":"WebInspector","version":"1"},')).toBe('Chrome');
    expect(sniffBrowser('{\n  "log": {\n    "creator": { "name": "Firefox", "version": "133" },\n    "browser": { "name": "Firefox" }')).toBe('Firefox');
    expect(sniffBrowser('{"log":{"browser":{"name":"Safari"},"creator":{"name":"WebKit"}}')).toBe('Safari');
    expect(sniffBrowser('{"x":1}')).toBeUndefined();
  });
  it('a body snippet is short and on one line', () => {
    expect(snippetOf({ json: { a: 1, b: 'two' } })).toBe('"a": 1, "b": "two"');
    expect(snippetOf({ json: [1, 2] })).toBe('[1, 2]');
    expect(snippetOf({ text: 'hello\n  world' })).toBe('hello world');
    expect(snippetOf({ base64: 'AAAA' })).toBe('');
    expect(snippetOf({ text: 'x'.repeat(500) })).toHaveLength(100);
    expect(snippetOf({ text: 'x'.repeat(500) }).endsWith('…')).toBe(true);
  });
});
