import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AI_PORT, askAi, askOnce, serveAiPort, type AiPort, type AiPortDeps, type AiReply } from './ai-port';
import { makeAdapters, type AiAdapter, type AiEvent, type AiProviderId, type GenerateRequest } from './ai';
import type { Sender } from './messages';

// #30b: the worker port. Pages reach the AI providers only through it; the key never crosses it.
const ID = 'ext-id';
const BASE = 'chrome-extension://ext-id/';
const KEY = 'sk-SENTINEL-port-0123456789abcdef';
const OWN: Sender = { id: ID, url: `${BASE}sidepanel.html` };
const REQ: GenerateRequest = { model: 'm-1', system: 'You write mocks.', prompt: 'Users API', schema: { type: 'object' }, schemaName: 'mock_list' };
const tick = () => new Promise((r) => setTimeout(r, 0));

type Listener<F> = { addListener(cb: F): void };
/** One side of a port: the worker's. `send` is what the page posts; `posted` what the worker sent back. */
function fakePort(sender: Sender | undefined, name = AI_PORT) {
  const onMessage: ((m: unknown) => void)[] = [];
  const onDisconnect: (() => void)[] = [];
  const posted: unknown[] = [];
  let open = true;
  const port: AiPort = {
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
    /** The page went away. */
    drop: () => {
      open = false;
      onDisconnect.forEach((cb) => cb());
    },
  };
}

/** A fetch that answers the OpenAI and OpenRouter model lists and the OpenRouter key check. */
function fakeFetch() {
  const fn = vi.fn(async (url: RequestInfo | URL) => {
    const u = String(url);
    if (u.endsWith('/api/v1/key')) return new Response('{"data":{}}', { status: 200 });
    if (u.includes('openrouter')) return new Response(JSON.stringify({ data: [{ id: 'a/b', name: 'B', supported_parameters: ['structured_outputs'] }] }), { status: 200 });
    return new Response(JSON.stringify({ data: [{ id: 'gpt-5-mini' }, { id: 'gpt-5' }] }), { status: 200 });
  });
  return fn;
}

function deps(over: Partial<AiPortDeps> = {}) {
  const fetch = fakeFetch();
  const keys = {
    getKey: vi.fn(async () => ({ ok: true as const, value: KEY as string | undefined })),
    status: vi.fn(async () => ({ ok: true as const, value: { providers: [{ id: 'openai', saved: false }], locked: false } })),
  };
  const hasAccess = vi.fn(async () => true);
  const chosen = vi.fn(async (): Promise<AiProviderId | undefined> => 'openai');
  const keepAlive = vi.fn(async (): Promise<unknown> => ({}));
  const d: AiPortDeps = { id: ID, base: BASE, adapters: makeAdapters({ fetch: fetch as unknown as typeof globalThis.fetch }), keys, hasAccess, chosen, keepAlive, ...over };
  return { d, fetch, keys, hasAccess, keepAlive };
}

let consoleCalls: unknown[][] = [];
beforeEach(() => {
  consoleCalls = [];
  for (const k of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, k).mockImplementation((...a: unknown[]) => void consoleCalls.push(a));
});
afterEach(() => {
  vi.restoreAllMocks();
  // AC-6: no console line holds the key
  expect(JSON.stringify(consoleCalls)).not.toContain('SENTINEL');
});

describe('#30 AC-6: only this extension pages can run a call', () => {
  const asks = [{ type: 'models', provider: 'openai' }, { type: 'checkKey', provider: 'openrouter' }, { type: 'generate', provider: 'openai', request: REQ }];
  const strangers: [string, Sender | undefined][] = [
    ['a content script (sender address is the web page)', { id: ID, url: 'https://shop.test/', tab: { id: 3 } }],
    ['a content script in a frame of our own page address? no: a web page frame', { id: ID, url: 'https://evil.test/chrome-extension://ext-id/' }],
    ['another extension', { id: 'other', url: 'chrome-extension://other/page.html' }],
    ['another extension using our page address', { id: 'other', url: `${BASE}sidepanel.html` }],
    ['no sender', undefined],
    ['no url', { id: ID }],
  ];
  for (const [name, sender] of strangers)
    it(`${name}: no event, no effect`, async () => {
      for (const ask of asks) {
        const { d, fetch, keys, hasAccess } = deps();
        const p = fakePort(sender);
        expect(serveAiPort(p.port, d)).toBe(true);
        p.send(ask);
        await tick();
        expect(p.posted).toEqual([]);
        expect(p.open).toBe(false);
        expect(fetch).not.toHaveBeenCalled();
        expect(keys.getKey).not.toHaveBeenCalled();
        expect(hasAccess).not.toHaveBeenCalled();
      }
    });

  it('an unknown message shape from our own page: no event, no effect', async () => {
    const bad = [
      null,
      'models',
      [],
      { type: 'nope', provider: 'openai' },
      { type: 'models' },
      { type: 'models', provider: 'lmstudio' },
      { type: 'models', provider: 'constructor' },
      { type: 'models', provider: 'openai', key: KEY },
      { type: 'checkKey', provider: 'openai', origin: 'https://evil.test' },
      { type: 'generate', provider: 'openai' },
      { type: 'generate', provider: 'openai', request: { ...REQ, schemaName: 'bad name!' } },
      { type: 'generate', provider: 'openai', request: { ...REQ, schema: [] } },
      { type: 'generate', provider: 'openai', request: { ...REQ, model: 7 } },
      { type: 'generate', provider: 'openai', request: { ...REQ, url: 'https://evil.test' } },
      { type: 'cancel' },
    ];
    for (const m of bad) {
      const { d, fetch, keys, hasAccess } = deps();
      const p = fakePort(OWN);
      serveAiPort(p.port, d);
      p.send(m);
      await tick();
      expect(p.posted, JSON.stringify(m)).toEqual([]);
      expect(p.open).toBe(false);
      expect(fetch).not.toHaveBeenCalled();
      expect(keys.getKey).not.toHaveBeenCalled();
      expect(hasAccess).not.toHaveBeenCalled();
    }
  });

  it('a port with another name is not handled', () => {
    const { d } = deps();
    const p = fakePort(OWN, 'something-else');
    expect(serveAiPort(p.port, d)).toBe(false);
    expect(p.open).toBe(true);
  });

  it('our own page: models from the chosen provider only; the key goes to the adapter, never into a message', async () => {
    const { d, fetch, keys, hasAccess } = deps();
    const p = fakePort(OWN);
    serveAiPort(p.port, d);
    p.send({ type: 'models', provider: 'openai' });
    await vi.waitFor(() => expect(p.open).toBe(false));
    expect(hasAccess).toHaveBeenCalledWith('https://api.openai.com/*');
    expect(keys.getKey).toHaveBeenCalledWith('openai');
    expect(fetch.mock.calls.map((c) => new URL(String(c[0])).origin)).toEqual(['https://api.openai.com']);
    expect(p.posted).toEqual([{ type: 'models', models: [{ id: 'gpt-5', name: 'gpt-5' }, { id: 'gpt-5-mini', name: 'gpt-5-mini' }], preselected: 'gpt-5-mini' }]);
    expect(JSON.stringify(p.posted)).not.toContain('SENTINEL');
  });

  it('one ask per port: a second message is ignored', async () => {
    const { d, fetch } = deps();
    const p = fakePort(OWN);
    serveAiPort(p.port, d);
    p.send({ type: 'models', provider: 'openai' });
    p.send({ type: 'models', provider: 'openrouter' });
    await vi.waitFor(() => expect(p.open).toBe(false));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(p.posted).toHaveLength(1);
  });

  it('OpenRouter key check through the port (#30 AC-19 wiring); other providers have no check and answer ok without a call', async () => {
    const a = deps({ chosen: async () => 'openrouter' });
    const p = fakePort(OWN);
    serveAiPort(p.port, a.d);
    p.send({ type: 'checkKey', provider: 'openrouter' });
    await vi.waitFor(() => expect(p.open).toBe(false));
    expect(a.fetch.mock.calls.map((c) => String(c[0]))).toEqual(['https://openrouter.ai/api/v1/key']);
    expect(p.posted).toEqual([{ type: 'ok' }]);

    const b = deps({ chosen: async () => 'anthropic' });
    const q = fakePort(OWN);
    serveAiPort(q.port, b.d);
    q.send({ type: 'checkKey', provider: 'anthropic' });
    await vi.waitFor(() => expect(q.open).toBe(false));
    expect(b.fetch).not.toHaveBeenCalled();
    expect(q.posted).toEqual([{ type: 'ok' }]);
  });

  it('a provider error is passed as a value with no provider text and no key', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ error: { message: `Incorrect API key provided: ${KEY}` } }), { status: 401 }));
    const { d } = deps({ adapters: makeAdapters({ fetch: fetch as unknown as typeof globalThis.fetch }) });
    const p = fakePort(OWN);
    serveAiPort(p.port, d);
    p.send({ type: 'models', provider: 'openai' });
    await vi.waitFor(() => expect(p.open).toBe(false));
    expect(p.posted).toEqual([{ type: 'error', error: { kind: 'key', status: 401 } }]);
  });
});

describe('#30 AC-10: no access -> noAccess before any fetch; no key -> noKey / locked', () => {
  it('the chosen provider grant was removed: noAccess, no fetch, the key is not even read', async () => {
    for (const ask of [{ type: 'models', provider: 'anthropic' }, { type: 'checkKey', provider: 'openrouter' }, { type: 'generate', provider: 'openai', request: REQ }] as const) {
      const hasAccess = vi.fn(async () => false);
      const { d, fetch, keys } = deps({ hasAccess, chosen: async () => ask.provider });
      const p = fakePort(OWN);
      serveAiPort(p.port, d);
      p.send(ask);
      await vi.waitFor(() => expect(p.open).toBe(false));
      expect(hasAccess).toHaveBeenCalledTimes(1);
      expect(fetch).not.toHaveBeenCalled();
      expect(keys.getKey).not.toHaveBeenCalled();
      expect(p.posted).toEqual([{ type: 'error', error: { kind: 'noAccess' } }]);
    }
  });

  it('KEY-STORAGE rule 5: a provider that is not the chosen one is refused before the grant, the key and any fetch, even with its grant', async () => {
    for (const [chosen, ask] of [
      ['openai', { type: 'models', provider: 'anthropic' }],
      ['anthropic', { type: 'checkKey', provider: 'openrouter' }],
      ['anthropic', { type: 'generate', provider: 'openai', request: REQ }],
      [undefined, { type: 'models', provider: 'openai' }],
    ] as const) {
      const { d, fetch, keys, hasAccess } = deps({ chosen: async () => chosen });
      const p = fakePort(OWN);
      serveAiPort(p.port, d);
      p.send(ask);
      await vi.waitFor(() => expect(p.open).toBe(false));
      expect(hasAccess).not.toHaveBeenCalled();
      expect(keys.getKey).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
      expect(p.posted).toEqual([{ type: 'error', error: { kind: 'noAccess' } }]);
    }
    const { d, fetch } = deps({ chosen: () => Promise.reject(new Error('x')) });
    const p = fakePort(OWN);
    serveAiPort(p.port, d);
    p.send({ type: 'models', provider: 'openai' });
    await vi.waitFor(() => expect(p.open).toBe(false));
    expect(fetch).not.toHaveBeenCalled();
    expect(p.posted).toEqual([{ type: 'error', error: { kind: 'noAccess' } }]);
  });

  it('a failing access check counts as no access', async () => {
    const { d, fetch } = deps({ hasAccess: vi.fn(async () => Promise.reject(new Error('x'))) });
    const p = fakePort(OWN);
    serveAiPort(p.port, d);
    p.send({ type: 'models', provider: 'openai' });
    await vi.waitFor(() => expect(p.open).toBe(false));
    expect(fetch).not.toHaveBeenCalled();
    expect(p.posted).toEqual([{ type: 'error', error: { kind: 'noAccess' } }]);
  });

  it('no key -> noKey; saved in a locked vault -> locked; no fetch', async () => {
    const none = deps();
    none.keys.getKey.mockResolvedValue({ ok: true, value: undefined });
    const p = fakePort(OWN);
    serveAiPort(p.port, none.d);
    p.send({ type: 'models', provider: 'openai' });
    await vi.waitFor(() => expect(p.open).toBe(false));
    expect(p.posted).toEqual([{ type: 'error', error: { kind: 'noKey' } }]);
    expect(none.fetch).not.toHaveBeenCalled();

    const locked = deps();
    locked.keys.getKey.mockResolvedValue({ ok: true, value: undefined });
    locked.keys.status.mockResolvedValue({ ok: true, value: { providers: [{ id: 'openai', saved: true }], locked: true } });
    const q = fakePort(OWN);
    serveAiPort(q.port, locked.d);
    q.send({ type: 'models', provider: 'openai' });
    await vi.waitFor(() => expect(q.open).toBe(false));
    expect(q.posted).toEqual([{ type: 'error', error: { kind: 'locked' } }]);
  });
});

/** An adapter whose generate streams what the test pushes, and records its signal. */
function streamingAdapter() {
  const events: AiEvent[] = [];
  let wake: (() => void) | undefined;
  const seen: { signal?: AbortSignal; key?: string } = {};
  const push = (e: AiEvent) => {
    events.push(e);
    wake?.();
  };
  const adapter = {
    id: 'openai',
    needsKey: true,
    origin: 'https://api.openai.com',
    suggestedModel: 'x',
    listModels: async () => ({ ok: true, models: [] }),
    async *generate(_req: GenerateRequest, key: string, signal: AbortSignal) {
      seen.signal = signal;
      seen.key = key;
      for (;;) {
        while (events.length) {
          const e = events.shift()!;
          if (signal.aborted) return;
          yield e;
          if (e.type !== 'progress') return;
        }
        await new Promise<void>((r) => (wake = r));
        if (signal.aborted) return;
      }
    },
  } as AiAdapter;
  return { adapter, push, seen };
}

describe('#30 AC-4 through the port: generate streams, cancel and disconnect abort', () => {
  const withStream = () => {
    const s = streamingAdapter();
    const { d } = deps();
    d.adapters = { ...d.adapters, openai: s.adapter } as Record<AiProviderId, AiAdapter>;
    const p = fakePort(OWN);
    serveAiPort(p.port, d);
    p.send({ type: 'generate', provider: 'openai', request: REQ });
    return { ...s, p };
  };

  it('progress then one result, then the port closes', async () => {
    const s = withStream();
    await vi.waitFor(() => expect(s.seen.signal).toBeDefined());
    expect(s.seen.key).toBe(KEY);
    s.push({ type: 'progress', chars: 5 });
    s.push({ type: 'result', value: { mocks: [] } });
    await vi.waitFor(() => expect(s.p.open).toBe(false));
    expect(s.p.posted).toEqual([{ type: 'progress', chars: 5 }, { type: 'result', value: { mocks: [] } }]);
  });

  it('cancel: the signal is aborted, nothing more is sent, the port closes', async () => {
    const s = withStream();
    await vi.waitFor(() => expect(s.seen.signal).toBeDefined());
    s.push({ type: 'progress', chars: 5 });
    await vi.waitFor(() => expect(s.p.posted).toHaveLength(1));
    s.p.send({ type: 'cancel' });
    expect(s.seen.signal!.aborted).toBe(true);
    s.push({ type: 'result', value: { late: true } });
    await tick();
    expect(s.p.posted).toEqual([{ type: 'progress', chars: 5 }]);
    expect(s.p.open).toBe(false);
  });

  it('the page disconnects: the signal is aborted, nothing is sent', async () => {
    const s = withStream();
    await vi.waitFor(() => expect(s.seen.signal).toBeDefined());
    s.p.drop();
    expect(s.seen.signal!.aborted).toBe(true);
    s.push({ type: 'result', value: { late: true } });
    await tick();
    expect(s.p.posted).toEqual([]);
  });

  it('cancel before the worker started the call: no fetch at all', async () => {
    const { d, fetch } = deps();
    let release!: (v: boolean) => void;
    d.hasAccess = () => new Promise((r) => (release = r));
    const p = fakePort(OWN);
    serveAiPort(p.port, d);
    p.send({ type: 'models', provider: 'openai' });
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    p.send({ type: 'cancel' });
    release(true);
    await tick();
    await tick();
    expect(fetch).not.toHaveBeenCalled();
    expect(p.posted).toEqual([]);
  });
});

/** A connected pair: the page side (what `askAi` uses) and the worker side (served by `serveAiPort`). */
function pair(d: AiPortDeps) {
  const w = fakePort(OWN);
  const pageMsg: ((m: unknown) => void)[] = [];
  const pageDis: (() => void)[] = [];
  let connected = true;
  // Worker posts go to the page; a worker disconnect reaches the page.
  w.port.postMessage = (m) => {
    if (connected) queueMicrotask(() => pageMsg.forEach((cb) => cb(structuredClone(m))));
  };
  w.port.disconnect = () => {
    if (!connected) return;
    connected = false;
    queueMicrotask(() => pageDis.forEach((cb) => cb()));
  };
  const page: AiPort = {
    name: AI_PORT,
    postMessage: (m) => void (connected && w.send(structuredClone(m))),
    disconnect: () => {
      if (!connected) return;
      connected = false;
      w.drop();
    },
    onMessage: { addListener: (cb) => void pageMsg.push(cb) },
    onDisconnect: { addListener: (cb) => void pageDis.push(cb) },
  };
  return {
    connect: () => {
      serveAiPort(w.port, d);
      return page;
    },
  };
}

describe('the page client', () => {
  it('askOnce: the one reply; the key is never in it', async () => {
    const { d } = deps({ chosen: async () => 'openrouter' });
    const r = await askOnce(pair(d).connect, { type: 'models', provider: 'openrouter' });
    expect(r).toEqual({ type: 'models', models: [{ id: 'a/b', name: 'B' }], preselected: 'a/b' });
  });

  it('askOnce: a worker that closes without a reply gives offline', async () => {
    const { d } = deps({ id: 'not-us' });
    expect(await askOnce(pair(d).connect, { type: 'models', provider: 'openai' })).toEqual({ type: 'error', error: { kind: 'offline' } });
  });

  it('askAi: events in order; the returned cancel stops the call', async () => {
    const s = streamingAdapter();
    const { d } = deps();
    d.adapters = { ...d.adapters, openai: s.adapter } as Record<AiProviderId, AiAdapter>;
    const got: AiReply[] = [];
    const cancel = askAi(pair(d).connect, { type: 'generate', provider: 'openai', request: REQ }, (e) => got.push(e));
    await vi.waitFor(() => expect(s.seen.signal).toBeDefined());
    s.push({ type: 'progress', chars: 3 });
    await vi.waitFor(() => expect(got).toEqual([{ type: 'progress', chars: 3 }]));
    cancel();
    expect(s.seen.signal!.aborted).toBe(true);
    s.push({ type: 'result', value: {} });
    await tick();
    expect(got).toEqual([{ type: 'progress', chars: 3 }]);
  });
});

describe('#291 AC-14: the worker is kept awake while an ask runs', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }));
  afterEach(() => vi.useRealTimers());

  /** An adapter whose calls settle only when the test says so; it ignores the abort signal. */
  function held() {
    let release!: () => void;
    let failIt!: () => void;
    const gate = new Promise<void>((res, rej) => {
      release = res;
      failIt = () => rej(new Error('boom'));
    });
    const adapter = {
      id: 'openai',
      needsKey: true,
      origin: 'https://api.openai.com',
      suggestedModel: 'x',
      listModels: async () => (await gate, { ok: true, models: [] }),
      checkKey: async () => (await gate, { ok: true }),
      async *generate() {
        await gate;
        yield { type: 'result', value: { mocks: [] } } as AiEvent;
      },
    } as unknown as AiAdapter;
    return { adapter, release: () => release(), fail: () => failIt() };
  }

  const ASKS = {
    generate: { type: 'generate', provider: 'openai', request: REQ },
    models: { type: 'models', provider: 'openai' },
    checkKey: { type: 'checkKey', provider: 'openai' },
  };

  function start(ask: keyof typeof ASKS, over: Partial<AiPortDeps> = {}) {
    const h = held();
    const x = deps(over);
    x.d.adapters = { ...x.d.adapters, openai: h.adapter } as Record<AiProviderId, AiAdapter>;
    const p = fakePort(OWN);
    serveAiPort(p.port, x.d);
    p.send(ASKS[ask]);
    return { ...h, ...x, p };
  }

  const ENDS: [string, (s: ReturnType<typeof start>) => void][] = [
    ['a result', (s) => s.release()],
    ['an error', (s) => s.fail()],
    ['Stop, with an adapter that never returns', (s) => s.p.send({ type: 'cancel' })],
    ['a closed port, with an adapter that never returns', (s) => s.p.drop()],
  ];

  for (const ask of ['generate', 'models', 'checkKey'] as const)
    for (const [name, end] of ENDS)
      it(`#291 AC-14: ${ask} ending by ${name}: a call every 20 s until then, none after, no timer left`, async () => {
        const s = start(ask);
        await vi.advanceTimersByTimeAsync(19_999);
        expect(s.keepAlive).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(s.keepAlive).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(300_000);
        expect(s.keepAlive).toHaveBeenCalledTimes(16);
        end(s);
        await vi.advanceTimersByTimeAsync(0);
        expect(vi.getTimerCount()).toBe(0);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(s.keepAlive).toHaveBeenCalledTimes(16);
      });

  it('#291 AC-14: no timer before the ask, and none for a stranger, a bad message or a port closed first', async () => {
    const x = deps();
    const p = fakePort(OWN);
    serveAiPort(p.port, x.d);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(vi.getTimerCount()).toBe(0);
    p.send({ type: 'nope' });
    const stranger = fakePort({ id: 'other', url: 'chrome-extension://other/page.html' });
    serveAiPort(stranger.port, x.d);
    stranger.send(ASKS.models);
    const gone = fakePort(OWN);
    serveAiPort(gone.port, x.d);
    gone.drop();
    gone.send(ASKS.models);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(vi.getTimerCount()).toBe(0);
    expect(x.keepAlive).not.toHaveBeenCalled();
  });

  it('#291 AC-14: two asks at once each have their own timer, stopped at their own end', async () => {
    const a = start('generate');
    const b = start('generate');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(vi.getTimerCount()).toBe(2);
    a.release();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(vi.getTimerCount()).toBe(1);
    expect(a.keepAlive).toHaveBeenCalledTimes(1);
    expect(b.keepAlive).toHaveBeenCalledTimes(2);
    b.p.drop();
    expect(vi.getTimerCount()).toBe(0);
  });

  const BROKEN: [string, () => Promise<unknown>][] = [
    ['rejects', () => Promise.reject(new Error('no'))],
    [
      'throws',
      () => {
        throw new Error('no');
      },
    ],
  ];
  for (const [name, broken] of BROKEN)
    it(`#291 AC-14: a keep-alive call that ${name} changes nothing`, async () => {
      const keepAlive = vi.fn(broken);
      const s = start('generate', { keepAlive });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(keepAlive).toHaveBeenCalledTimes(3);
      s.release();
      await vi.advanceTimersByTimeAsync(0);
      expect(s.p.posted).toEqual([{ type: 'result', value: { mocks: [] } }]);
      expect(vi.getTimerCount()).toBe(0);
    });
});
