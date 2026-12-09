import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AUTH_URL,
  authUrl,
  authWindowBox,
  base64url,
  challengeOf,
  codeFrom,
  DEFAULT_LIMIT,
  exchange,
  KEYS_URL,
  newVerifier,
  parseLimit,
  requestSignInAccess,
  serveSignInPort,
  SIGNIN_PORT,
  usedCodes,
  type IdentityApi,
  type SignInDeps,
  type SignInPort,
  type WindowBounds,
  type WindowsApi,
} from './openrouter-signin';
import type { Sender } from './messages';

// #31: Sign in with OpenRouter (OAuth PKCE S256). The worker owns the verifier, the code and the key; the panel gets only the outcome.
const ID = 'ext-id';
const BASE = 'chrome-extension://ext-id/';
const OWN: Sender = { id: ID, url: `${BASE}sidepanel.html` };
const CALLBACK = 'https://lcbebgocohhmkefplkbcjjfaghdekncp.chromiumapp.org/';
const KEY = 'sk-or-v1-SENTINEL31-0123456789abcdef';
const CODE = 'code-SENTINEL31-abc';
const tick = () => new Promise((r) => setTimeout(r, 0));
const flush = async () => {
  for (let i = 0; i < 20; i++) await tick();
};
const sha256b64url = (s: string) => createHash('sha256').update(s).digest('base64url');

type Listener<F> = { addListener(cb: F): void };
function fakePort(sender: Sender | undefined, name = SIGNIN_PORT) {
  const onMessage: ((m: unknown) => void)[] = [];
  const onDisconnect: (() => void)[] = [];
  const posted: unknown[] = [];
  let open = true;
  const port: SignInPort = {
    name,
    sender,
    postMessage: (m) => {
      if (!open) throw new Error('Attempting to use a disconnected port object');
      posted.push(structuredClone(m));
    },
    disconnect: () => void (open = false),
    onMessage: { addListener: (cb) => void onMessage.push(cb) } as Listener<(m: unknown) => void>,
    onDisconnect: { addListener: (cb) => void onDisconnect.push(cb) } as Listener<() => void>,
  };
  return {
    port,
    posted,
    get open() {
      return open;
    },
    send: (m: unknown) => onMessage.forEach((cb) => cb(m)),
    drop: () => {
      open = false;
      onDisconnect.forEach((cb) => cb());
    },
  };
}

/** An auth window the test finishes: each launch waits until the test resolves or rejects it. */
function fakeIdentity(callback = CALLBACK) {
  const launches: { url: string; interactive: boolean; resolve: (u: string | undefined) => void; reject: (e: unknown) => void }[] = [];
  const api: IdentityApi = {
    getRedirectURL: () => callback,
    launchWebAuthFlow: (o) =>
      new Promise((resolve, reject) => {
        launches.push({ ...o, resolve, reject });
      }),
  };
  return { api, launches };
}

function setup(over: Partial<SignInDeps> = {}) {
  const id = fakeIdentity();
  const fetch = vi.fn<(u: RequestInfo | URL, i?: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify({ key: KEY, user_id: 'u' }), { status: 200 }));
  const setKey = vi.fn<(p: 'openrouter', k: string, still: () => boolean) => Promise<{ ok: boolean }>>(async () => ({ ok: true }));
  const hasAccess = vi.fn(async () => true);
  let n = 0;
  const random = vi.fn((a: Uint8Array) => {
    n++;
    a.fill(n);
    return a;
  });
  const d: SignInDeps = { id: ID, base: BASE, identity: () => id.api, hasAccess, fetch: fetch as unknown as typeof globalThis.fetch, setKey, random, used: usedCodes(), ...over };
  return { d, id, fetch, setKey, hasAccess, random };
}
const bodyOf = (fetch: ReturnType<typeof setup>['fetch'], i = 0) => JSON.parse(String(fetch.mock.calls[i]![1]!.body)) as Record<string, string>;
const paramsOf = (url: string) => new URL(url).searchParams;

let consoleCalls: unknown[][] = [];
beforeEach(() => {
  consoleCalls = [];
  for (const k of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, k).mockImplementation((...a: unknown[]) => void consoleCalls.push(a));
});
afterEach(() => {
  vi.restoreAllMocks();
  // AC-5: no console line holds the key, the code or a verifier
  expect(JSON.stringify(consoleCalls)).not.toMatch(/SENTINEL|verifier/i);
});

describe('AC-6: spending limit', () => {
  it('defaults to 5; empty is no limit', () => {
    expect(DEFAULT_LIMIT).toBe('5');
    expect(parseLimit('')).toEqual({ ok: true });
    expect(parseLimit('   ')).toEqual({ ok: true });
  });
  it('accepts a number > 0 with at most 2 decimals, normalized', () => {
    const cases: [string, string][] = [['5', '5'], ['2', '2'], ['0.5', '0.5'], ['12.50', '12.5'], ['0.01', '0.01'], ['999999.99', '999999.99'], [' 25 ', '25'], ['05', '5'], ['.5', '0.5'], ['5.', '5'], ['007.10', '7.1'], ['0005', '5']];
    for (const [v, want] of cases) expect(parseLimit(v), v).toEqual({ ok: true, limit: want });
  });
  it('refuses anything else', () => {
    for (const v of ['0', '0.00', '00', '.', '-1', '1.234', 'abc', '1e3', '1,5', '..5', '5..', 'Infinity', 'NaN', '0x10', '1 000', '1000000', '5000000', '0999999.995', '1'.repeat(21)]) expect(parseLimit(v), v).toEqual({ ok: false });
  });
});

describe('AC-3: verifier, challenge, auth URL', () => {
  it('the verifier is 32 random bytes from the given source, base64url', () => {
    const random = vi.fn((a: Uint8Array) => a.fill(255));
    const v = newVerifier(random);
    expect(random).toHaveBeenCalledOnce();
    expect(random.mock.calls[0]![0]).toHaveLength(32);
    expect(v).toBe(base64url(new Uint8Array(32).fill(255)));
    expect(v).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
  it('the challenge is base64url(SHA-256(verifier))', async () => {
    // RFC 7636 appendix B
    expect(await challengeOf('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });
  it('the auth URL has the callback, the challenge, S256 and the limit, and nothing else', () => {
    const u = new URL(authUrl(CALLBACK, 'CH', '2.50'));
    expect(`${u.origin}${u.pathname}`).toBe(AUTH_URL);
    expect(AUTH_URL).toBe('https://openrouter.ai/auth');
    expect([...u.searchParams.keys()].sort()).toEqual(['callback_url', 'code_challenge', 'code_challenge_method', 'limit']);
    expect(u.searchParams.get('callback_url')).toBe(CALLBACK);
    expect(u.searchParams.get('code_challenge')).toBe('CH');
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('limit')).toBe('2.50');
    expect(new URL(authUrl(CALLBACK, 'CH')).searchParams.has('limit')).toBe(false);
  });
});

describe('AC-4: the redirect', () => {
  it('is used only on the exact callback origin and path, with one non-empty code', () => {
    expect(codeFrom(`${CALLBACK}?code=abc`, CALLBACK)).toBe('abc');
    expect(codeFrom(`${CALLBACK}?state=x&code=abc#frag`, CALLBACK)).toBe('abc');
    const bad = [
      undefined,
      '',
      'not a url',
      CALLBACK,
      `${CALLBACK}?code=`,
      `${CALLBACK}?code=a&code=b`,
      `${CALLBACK}?code=a&code=a`,
      `${CALLBACK}?error=access_denied`,
      `${CALLBACK}cb?code=abc`,
      `${CALLBACK}/?code=abc`,
      'https://evil.chromiumapp.org/?code=abc',
      'http://lcbebgocohhmkefplkbcjjfaghdekncp.chromiumapp.org/?code=abc',
      'https://lcbebgocohhmkefplkbcjjfaghdekncp.chromiumapp.org:444/?code=abc',
      'https://lcbebgocohhmkefplkbcjjfaghdekncp.chromiumapp.org.evil.com/?code=abc',
      `https://openrouter.ai/?code=abc`,
      `${CALLBACK}#code=abc`,
    ];
    for (const r of bad) expect(codeFrom(r, CALLBACK), String(r)).toBeUndefined();
  });
  it('the exchange POSTs code, verifier and S256 to OpenRouter with no cookies, and returns the key', async () => {
    const { fetch } = setup();
    const got = await exchange({ fetch: fetch as unknown as typeof globalThis.fetch }, 'c1', 'v1', new AbortController().signal);
    expect(got).toEqual({ ok: true, key: KEY });
    expect(KEYS_URL).toBe('https://openrouter.ai/api/v1/auth/keys');
    expect(String(fetch.mock.calls[0]![0])).toBe(KEYS_URL);
    const init = fetch.mock.calls[0]![1]!;
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('omit');
    expect(JSON.parse(String(init.body))).toEqual({ code: 'c1', code_verifier: 'v1', code_challenge_method: 'S256' });
  });
  it('non-200, no key, a network error: failed', async () => {
    for (const res of [
      () => new Response(JSON.stringify({ key: KEY }), { status: 403 }),
      () => new Response(JSON.stringify({ key: KEY }), { status: 201 }),
      () => new Response('{}', { status: 200 }),
      () => new Response(JSON.stringify({ key: '  ' }), { status: 200 }),
      () => new Response(JSON.stringify({ key: 42 }), { status: 200 }),
      () => new Response('not json', { status: 200 }),
      () => Promise.reject(new TypeError('Failed to fetch')),
    ]) {
      const fetch = vi.fn(async () => res());
      expect(await exchange({ fetch: fetch as unknown as typeof globalThis.fetch }, 'c', 'v', new AbortController().signal)).toEqual({ ok: false });
    }
  });
});

describe('AC-2: access asked straight from the click', () => {
  it('requests identity and the OpenRouter host synchronously', async () => {
    const request = vi.fn(async () => true);
    const asked = requestSignInAccess({ permissions: { request } });
    expect(request).toHaveBeenCalledWith({ permissions: ['identity'], origins: ['https://openrouter.ai/*'] });
    expect(await asked).toBe('granted');
    expect(await requestSignInAccess({ permissions: { request: async () => false } })).toBe('refused');
    expect(await requestSignInAccess({ permissions: { request: () => Promise.reject(new Error('x')) } })).toBe('failed');
    expect(
      await requestSignInAccess({
        permissions: {
          request: () => {
            throw new Error('x');
          },
        },
      }),
    ).toBe('failed');
  });
});

describe('the worker port: one attempt at a time', () => {
  it('AC-3, AC-4, AC-5: start -> auth window -> exchange -> setKey; only `done` crosses the port', async () => {
    const { d, id, fetch, setKey } = setup();
    const p = fakePort(OWN);
    expect(serveSignInPort(p.port, d)).toBe(true);
    p.send({ type: 'start', limit: '2' });
    await flush();
    expect(id.launches).toHaveLength(1);
    const l = id.launches[0]!;
    expect(l.interactive).toBe(true);
    const q = paramsOf(l.url);
    expect(q.get('limit')).toBe('2');
    expect(q.get('callback_url')).toBe(CALLBACK);
    l.resolve(`${CALLBACK}?code=${CODE}`);
    await flush();
    expect(fetch).toHaveBeenCalledOnce();
    const body = bodyOf(fetch);
    expect(body.code).toBe(CODE);
    expect(sha256b64url(body.code_verifier!)).toBe(q.get('code_challenge'));
    expect(l.url).not.toContain(body.code_verifier);
    expect(setKey).toHaveBeenCalledWith('openrouter', KEY, expect.any(Function));
    expect(p.posted).toEqual([{ type: 'done' }]);
    expect(JSON.stringify(p.posted)).not.toMatch(/SENTINEL|code|verifier/);
  });

  it('AC-6: an empty limit sends none; a bad one from the page fails without a window', async () => {
    const { d, id } = setup();
    const p = fakePort(OWN);
    serveSignInPort(p.port, d);
    p.send({ type: 'start', limit: '' });
    await flush();
    expect(paramsOf(id.launches[0]!.url).has('limit')).toBe(false);
    const p2 = fakePort(OWN);
    serveSignInPort(p2.port, d);
    p2.send({ type: 'start', limit: '1.234' });
    await flush();
    expect(id.launches).toHaveLength(1);
    expect(p2.posted).toEqual([{ type: 'failed' }]);
  });

  it('AC-2: without the grants (or the identity API) no window opens', async () => {
    const a = setup({ hasAccess: vi.fn(async () => false) });
    const p = fakePort(OWN);
    serveSignInPort(p.port, a.d);
    p.send({ type: 'start', limit: '5' });
    await flush();
    expect(a.id.launches).toHaveLength(0);
    expect(p.posted).toEqual([{ type: 'failed' }]);
    const b = setup({ identity: () => undefined });
    const p2 = fakePort(OWN);
    serveSignInPort(p2.port, b.d);
    p2.send({ type: 'start', limit: '5' });
    await flush();
    expect(p2.posted).toEqual([{ type: 'failed' }]);
  });

  it('AC-4, AC-10: a bad redirect, a missing code, a non-200 or an auth error: failed, no key, no provider text', async () => {
    const cases: [string, (l: ReturnType<typeof fakeIdentity>['launches'][number]) => void, Response?][] = [
      ['other host', (l) => l.resolve(`https://evil.example/?code=${CODE}`)],
      ['no code', (l) => l.resolve(`${CALLBACK}?error=access_denied`)],
      ['two codes', (l) => l.resolve(`${CALLBACK}?code=a&code=b`)],
      ['undefined', (l) => l.resolve(undefined)],
      ['auth error', (l) => l.reject(new Error('Authorization page could not be loaded.'))],
      ['403', (l) => l.resolve(`${CALLBACK}?code=c403`), new Response('{"error":{"message":"Invalid code SENTINEL31"}}', { status: 403 })],
    ];
    for (const [name, finish, res] of cases) {
      const { d, id, setKey, fetch } = setup();
      if (res) fetch.mockResolvedValueOnce(res);
      const p = fakePort(OWN);
      serveSignInPort(p.port, d);
      p.send({ type: 'start', limit: '5' });
      await flush();
      finish(id.launches[0]!);
      await flush();
      expect(setKey, name).not.toHaveBeenCalled();
      expect(p.posted, name).toEqual([{ type: 'failed' }]);
      if (!res) expect(fetch, name).not.toHaveBeenCalled();
    }
  });

  it('AC-5: a store failure is failed', async () => {
    const { d, id } = setup({ setKey: vi.fn(async () => ({ ok: false })) });
    const p = fakePort(OWN);
    serveSignInPort(p.port, d);
    p.send({ type: 'start', limit: '5' });
    await flush();
    id.launches[0]!.resolve(`${CALLBACK}?code=${CODE}`);
    await flush();
    expect(p.posted).toEqual([{ type: 'failed' }]);
  });

  it('AC-8: closing the auth window is cancelled (not failed); no key', async () => {
    for (const msg of ['The user did not approve access.', 'User cancelled or denied access.']) {
      const { d, id, setKey } = setup();
      const p = fakePort(OWN);
      serveSignInPort(p.port, d);
      p.send({ type: 'start', limit: '5' });
      await flush();
      id.launches[0]!.reject(new Error(msg));
      await flush();
      expect(p.posted, msg).toEqual([{ type: 'cancelled' }]);
      expect(setKey).not.toHaveBeenCalled();
    }
  });

  it('AC-8: after Cancel, a later redirect for that attempt is ignored: no exchange, no key, no reply', async () => {
    const { d, id, fetch, setKey } = setup();
    const p = fakePort(OWN);
    serveSignInPort(p.port, d);
    p.send({ type: 'start', limit: '5' });
    await flush();
    p.send({ type: 'cancel' });
    id.launches[0]!.resolve(`${CALLBACK}?code=${CODE}`);
    await flush();
    expect(fetch).not.toHaveBeenCalled();
    expect(setKey).not.toHaveBeenCalled();
    expect(p.posted).toEqual([]);
  });

  it('AC-8: Cancel during the exchange aborts it and stores nothing', async () => {
    const { d, id, fetch, setKey } = setup();
    let seen: AbortSignal | undefined;
    let answer!: (r: Response) => void;
    fetch.mockImplementationOnce((_u, init) => {
      seen = init?.signal ?? undefined;
      return new Promise<Response>((r) => (answer = r));
    });
    const p = fakePort(OWN);
    serveSignInPort(p.port, d);
    p.send({ type: 'start', limit: '5' });
    await flush();
    id.launches[0]!.resolve(`${CALLBACK}?code=${CODE}`);
    await flush();
    expect(fetch).toHaveBeenCalledOnce();
    p.send({ type: 'cancel' });
    expect(seen?.aborted).toBe(true);
    answer(new Response(JSON.stringify({ key: KEY }), { status: 200 }));
    await flush();
    expect(setKey).not.toHaveBeenCalled();
    expect(p.posted).toEqual([]);
  });

  it('AC-8: Cancel while the store is busy: its last check, right before it writes, says no; no reply', async () => {
    const stored: string[] = [];
    let release!: () => void;
    // Like the key store: it waits (lock, reads), then asks `still` and writes in the same tick.
    const setKey = vi.fn(async (_p: 'openrouter', k: string, still: () => boolean) => {
      await new Promise<void>((r) => (release = r));
      if (!still()) return { ok: false };
      stored.push(k);
      return { ok: true };
    });
    const { d, id } = setup({ setKey });
    const p = fakePort(OWN);
    serveSignInPort(p.port, d);
    p.send({ type: 'start', limit: '5' });
    await flush();
    id.launches[0]!.resolve(`${CALLBACK}?code=${CODE}`);
    await flush();
    expect(setKey).toHaveBeenCalledOnce();
    p.send({ type: 'cancel' });
    release();
    await flush();
    expect(stored).toEqual([]);
    expect(p.posted).toEqual([]);
  });

  it('AC-11: the panel closing while waiting cancels the attempt', async () => {
    const { d, id, fetch, setKey } = setup();
    const p = fakePort(OWN);
    serveSignInPort(p.port, d);
    p.send({ type: 'start', limit: '5' });
    await flush();
    p.drop();
    id.launches[0]!.resolve(`${CALLBACK}?code=${CODE}`);
    await flush();
    expect(fetch).not.toHaveBeenCalled();
    expect(setKey).not.toHaveBeenCalled();
  });

  it('AC-9: "Open the tab again" abandons the attempt (its code is ignored) and starts one with a new verifier', async () => {
    const { d, id, fetch, setKey } = setup();
    const p = fakePort(OWN);
    serveSignInPort(p.port, d);
    p.send({ type: 'start', limit: '5' });
    await flush();
    p.send({ type: 'start', limit: '5' });
    await flush();
    expect(id.launches).toHaveLength(2);
    const [first, second] = id.launches as [(typeof id.launches)[number], (typeof id.launches)[number]];
    const c1 = paramsOf(first.url).get('code_challenge');
    const c2 = paramsOf(second.url).get('code_challenge');
    expect(c1).not.toBe(c2);
    first.resolve(`${CALLBACK}?code=old-code`);
    await flush();
    expect(fetch).not.toHaveBeenCalled();
    second.resolve(`${CALLBACK}?code=new-code`);
    await flush();
    expect(fetch).toHaveBeenCalledOnce();
    expect(bodyOf(fetch).code).toBe('new-code');
    expect(sha256b64url(bodyOf(fetch).code_verifier!)).toBe(c2);
    expect(setKey).toHaveBeenCalledOnce();
    expect(p.posted).toEqual([{ type: 'done' }]);
  });

  it('AC-12: a code is sent once; a replay into a new attempt is never sent again; each retry has a new verifier', async () => {
    const { d, id, fetch } = setup();
    fetch.mockResolvedValueOnce(new Response('{}', { status: 403 }));
    const p = fakePort(OWN);
    serveSignInPort(p.port, d);
    p.send({ type: 'start', limit: '5' });
    await flush();
    id.launches[0]!.resolve(`${CALLBACK}?code=${CODE}`);
    await flush();
    expect(p.posted).toEqual([{ type: 'failed' }]);
    // retry: a new attempt, a new verifier; the same code replayed into it is refused before any request
    p.send({ type: 'start', limit: '5' });
    await flush();
    expect(paramsOf(id.launches[1]!.url).get('code_challenge')).not.toBe(paramsOf(id.launches[0]!.url).get('code_challenge'));
    id.launches[1]!.resolve(`${CALLBACK}?code=${CODE}`);
    await flush();
    expect(fetch).toHaveBeenCalledOnce();
    expect(p.posted).toEqual([{ type: 'failed' }, { type: 'failed' }]);
    // also from another panel (the list is the worker's)
    const p2 = fakePort(OWN);
    serveSignInPort(p2.port, d);
    p2.send({ type: 'start', limit: '5' });
    await flush();
    id.launches[2]!.resolve(`${CALLBACK}?code=${CODE}`);
    await flush();
    expect(fetch).toHaveBeenCalledOnce();
    expect(p2.posted).toEqual([{ type: 'failed' }]);
  });

  it('AC-12: a finished attempt ignores a late second redirect; nothing is sent twice', async () => {
    const { d, id, fetch, setKey } = setup();
    const p = fakePort(OWN);
    serveSignInPort(p.port, d);
    p.send({ type: 'start', limit: '5' });
    await flush();
    id.launches[0]!.resolve(`${CALLBACK}?code=${CODE}`);
    id.launches[0]!.resolve(`${CALLBACK}?code=other`);
    await flush();
    expect(fetch).toHaveBeenCalledOnce();
    expect(setKey).toHaveBeenCalledOnce();
  });

  it('usedCodes keeps no code text and refuses a seen one', async () => {
    const u = usedCodes();
    expect(await u.take('abc')).toBe(true);
    expect(await u.take('abc')).toBe(false);
    expect(await u.take('abd')).toBe(true);
    expect(JSON.stringify([...u.hashes()])).not.toContain('abc');
  });

  it('AC-13: a port from a content script, another extension or no sender gets no reply and no effect', async () => {
    for (const sender of [undefined, { id: ID, url: 'https://shop.test/', tab: { id: 3 } }, { id: 'other', url: 'chrome-extension://other/x.html' }, { id: ID }] as (Sender | undefined)[]) {
      const { d, id } = setup();
      const p = fakePort(sender);
      expect(serveSignInPort(p.port, d)).toBe(true);
      p.send({ type: 'start', limit: '5' });
      await flush();
      expect(id.launches, JSON.stringify(sender)).toHaveLength(0);
      expect(p.posted).toEqual([]);
      expect(p.open).toBe(false);
    }
  });

  it('AC-13: unknown messages get no reply and no effect; another port name is not served', async () => {
    const { d, id } = setup();
    expect(serveSignInPort(fakePort(OWN, 'stubstage:ai').port, d)).toBe(false);
    const p = fakePort(OWN);
    serveSignInPort(p.port, d);
    for (const m of [null, 'start', { type: 'start' }, { type: 'start', limit: 5 }, { type: 'start', limit: '5', code: 'x' }, { type: 'start', limit: 'x'.repeat(50) }, { type: 'done' }, { type: 'cancel', x: 1 }, ['start']]) p.send(m);
    await flush();
    expect(id.launches).toHaveLength(0);
    expect(p.posted).toEqual([]);
  });
});

/** A windows API the test drives: the last focused window, and popups it "creates". */
function fakeWindows(last: WindowBounds | Error = { left: 100, top: 50, width: 1400, height: 900 }) {
  const listeners = new Set<(w: WindowBounds) => void>();
  const updates: { id: number; info: unknown }[] = [];
  const api: WindowsApi = {
    getLastFocused: async () => {
      if (last instanceof Error) throw last;
      return last;
    },
    update: async (id, info) => void updates.push({ id, info }),
    onCreated: { addListener: (cb) => void listeners.add(cb), removeListener: (cb) => void listeners.delete(cb) },
  };
  return { api, listeners, updates, create: (w: WindowBounds) => [...listeners].forEach((cb) => cb(w)) };
}

describe('auth window placement (best effort)', () => {
  it('centers 500x700 on the window, shrinks to fit it, and skips unusable bounds', () => {
    expect(authWindowBox({ left: 100, top: 50, width: 1400, height: 900 })).toEqual({ left: 550, top: 150, width: 500, height: 700 });
    expect(authWindowBox({ left: -1000, top: 0, width: 400, height: 600 })).toEqual({ left: -1000, top: 0, width: 400, height: 600 });
    expect(authWindowBox({ left: 0, top: 0, width: 800, height: 500 })).toEqual({ left: 150, top: 0, width: 500, height: 500 });
    expect(authWindowBox({ left: 0, top: 0, width: 0, height: 500 })).toBeUndefined();
    expect(authWindowBox({ width: 800, height: 500 })).toBeUndefined();
  });

  it('moves the one popup created during the launch, then removes its listener', async () => {
    const w = fakeWindows();
    const { d, id } = setup({ windows: () => w.api });
    const p = fakePort(OWN);
    serveSignInPort(p.port, d);
    p.send({ type: 'start', limit: '5' });
    await flush();
    expect(w.listeners.size).toBe(1);
    w.create({ id: 7, type: 'normal' });
    expect(w.updates).toEqual([]);
    w.create({ id: 8, type: 'popup' });
    w.create({ id: 9, type: 'popup' });
    expect(w.updates).toEqual([{ id: 8, info: { left: 550, top: 150, width: 500, height: 700 } }]);
    id.launches[0]!.reject(new Error('The user did not approve access.'));
    await flush();
    expect(w.listeners.size).toBe(0);
    expect(p.posted).toEqual([{ type: 'cancelled' }]);
    w.create({ id: 10, type: 'popup' });
    expect(w.updates).toHaveLength(1);
  });

  it('no window API, a failing one, or a failing update: sign-in still completes', async () => {
    const rejecting = fakeWindows();
    rejecting.api.update = () => Promise.reject(new Error('no'));
    const throwing = fakeWindows();
    throwing.api.update = () => {
      throw new Error('no');
    };
    const noEvents = { ...fakeWindows().api, onCreated: undefined as never };
    for (const [i, api] of [undefined, fakeWindows(new Error('x')).api, rejecting.api, throwing.api, noEvents].entries()) {
      const { d, id, setKey } = setup({ windows: () => api });
      const p = fakePort(OWN);
      serveSignInPort(p.port, d);
      p.send({ type: 'start', limit: '5' });
      await flush();
      rejecting.create({ id: 1, type: 'popup' });
      throwing.create({ id: 1, type: 'popup' });
      id.launches[0]!.resolve(`${CALLBACK}?code=${CODE}${i}`);
      await flush();
      expect(p.posted, String(i)).toEqual([{ type: 'done' }]);
      expect(setKey).toHaveBeenCalledOnce();
    }
  });

  it('a launch that fails leaves no listener and the error reply is unchanged', async () => {
    const w = fakeWindows();
    const { d, id } = setup({ windows: () => w.api });
    const p = fakePort(OWN);
    serveSignInPort(p.port, d);
    p.send({ type: 'start', limit: '5' });
    await flush();
    id.launches[0]!.reject(new Error('Authorization page could not be loaded.'));
    await flush();
    expect(w.listeners.size).toBe(0);
    expect(p.posted).toEqual([{ type: 'failed' }]);
  });
});
