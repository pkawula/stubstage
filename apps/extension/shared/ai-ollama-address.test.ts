import { describe, expect, it, vi } from 'vitest';
import { makeAdapters, OLLAMA_ORIGIN, ollamaAddress } from './ai';
import { ollamaOf, parsePrefs, withOllama } from './ai-settings-view';

describe('Ollama address: this computer only (KEY-STORAGE rule 5)', () => {
  const accept: [string, string][] = [
    ['http://localhost:11434', 'http://localhost:11434'],
    ['http://localhost:11434/', 'http://localhost:11434'],
    ['  http://LOCALHOST:8080  ', 'http://localhost:8080'],
    ['http://127.0.0.1:1', 'http://127.0.0.1:1'],
    ['http://127.0.0.1:65535', 'http://127.0.0.1:65535'],
    ['http://[::1]:11435', 'http://[::1]:11435'],
    ['http://localhost:80', 'http://localhost'],
  ];
  it.each(accept)('accepts %s', (input, out) => expect(ollamaAddress(input)).toBe(out));
  const refuse = ['http://evil.com', 'http://evil.com:11434', 'http://localhost.evil.com:11434', 'http://127.0.0.2:11434', 'http://127.0.0.1.evil.com', 'https://localhost:11434', 'localhost:11434', 'ftp://localhost', 'http://user@localhost:11434', 'http://user:pw@localhost:11434', 'http://localhost:11434/api', 'http://localhost:11434/?a=1', 'http://localhost:11434#x', 'http://localhost:0', 'http://localhost:65536', 'http://localhost:99999999', 'http://localhost:-1', 'http://localhost:abc', 'http://[::2]:11434', 'http://0.0.0.0:11434', 'http://localhost@evil.com', 'http://localhost:11434@evil.com', '', '   ', 'http://localhost :11434', 'http://localhost', 'http://127.0.0.1', 'http://[::1]', 'http://localhost:', 'http://localhost.:11434', 'http://127.1:11434', 'http://2130706433:11434', 'http://0x7f000001:11434', 'http://[::]:11434', 'http://[::ffff:127.0.0.1]:11434', 'http://ｌocalhost:11434', 'http:\\\\localhost:11434', 'http://localhost\\@evil.com:11434', 'http://localhost\\@evil.com', 'http://127.0.0.1:11434@evil.com', 'http://127.0.0.1:11434@evil.com:80', 'http://%6cocalhost:11434', 'http://localhost%2e:11434', 'http://%2e:11434', '//localhost:11434', 'http://localhost:\n11434', 'http://local\nhost:11434', 'http://::1:11434', 'http://::1', '::1', '[::1]:11434'];
  it.each(refuse)('refuses %j', (input) => expect(ollamaAddress(input)).toBeUndefined());
  it('refuses non-strings', () => {
    for (const x of [undefined, null, 5, {}, ['http://localhost:1']]) expect(ollamaAddress(x)).toBeUndefined();
  });
});

describe('Ollama address in the AI settings', () => {
  it('kept normalized; the default is kept as nothing; a bad stored one is dropped', () => {
    expect(parsePrefs({ ollama: 'http://localhost:9000/' })).toEqual({ models: {}, ollama: 'http://localhost:9000' });
    expect(parsePrefs({ ollama: OLLAMA_ORIGIN })).toEqual({ models: {} });
    expect(parsePrefs({ ollama: 'http://evil.com' })).toEqual({ models: {}, ollamaBad: true });
    expect(ollamaOf({ models: {} })).toBe(OLLAMA_ORIGIN);
    expect(parsePrefs({ ollama: 'http://evil.com' }).ollamaBad).toBe(true);
    expect(parsePrefs({ ollama: null }).ollamaBad).toBe(true);
    expect(parsePrefs({}).ollamaBad).toBeUndefined();
    expect(parsePrefs({ ollama: 'http://localhost:99' }).ollamaBad).toBeUndefined();
    expect(withOllama({ models: {}, provider: 'ollama' }, 'http://localhost:9000')).toEqual({ models: {}, provider: 'ollama', ollama: 'http://localhost:9000' });
    expect(withOllama({ models: {}, ollama: 'http://localhost:9000' }, undefined)).toEqual({ models: {} });
  });
});

describe('the worker checks the stored address before every call', () => {
  const sig = () => new AbortController().signal;
  const tags = () => new Response(JSON.stringify({ models: [{ name: 'm:1' }] }), { status: 200 });
  it('uses the stored loopback address; nothing stored is the default', async () => {
    const f = vi.fn<(...a: unknown[]) => Promise<Response>>(async () => tags());
    await makeAdapters({ fetch: f as unknown as typeof fetch, ollamaAddress: async () => 'http://127.0.0.1:12345' }).ollama.listModels('', sig());
    expect(f.mock.calls[0]![0]).toBe('http://127.0.0.1:12345/api/tags');
    const g = vi.fn<(...a: unknown[]) => Promise<Response>>(async () => tags());
    await makeAdapters({ fetch: g as unknown as typeof fetch, ollamaAddress: async () => undefined }).ollama.listModels('', sig());
    expect(g.mock.calls[0]![0]).toBe(`${OLLAMA_ORIGIN}/api/tags`);
  });
  it.each(['http://evil.com', 'http://localhost.evil.com:11434', 'https://localhost', 'http://localhost:11434/x', 5, null])('a tampered stored address %j: no fetch at all, list and generate', async (bad) => {
    const f = vi.fn<(...a: unknown[]) => Promise<Response>>(async () => tags());
    const a = makeAdapters({ fetch: f as unknown as typeof fetch, ollamaAddress: async () => bad }).ollama;
    expect(await a.listModels('', sig())).toEqual({ ok: false, error: { kind: 'addressInvalid' } });
    const events = [];
    for await (const e of a.generate({ model: 'm', system: '', prompt: 'p', schema: {}, schemaName: 's' }, '', sig())) events.push(e);
    expect(events).toEqual([{ type: 'error', error: { kind: 'addressInvalid' } }]);
    expect(f).not.toHaveBeenCalled();
  });
  it('an unreadable storage refuses too', async () => {
    const f = vi.fn<(...a: unknown[]) => Promise<Response>>(async () => tags());
    const r = await makeAdapters({ fetch: f as unknown as typeof fetch, ollamaAddress: async () => Promise.reject(new Error('x')) }).ollama.listModels('', sig());
    expect(r).toEqual({ ok: false, error: { kind: 'addressInvalid' } });
    expect(f).not.toHaveBeenCalled();
  });
});

describe('refused origin versus not running', () => {
  const sig = () => new AbortController().signal;
  it('network failure but a no-cors ping answers: noAccess (running, refuses this origin)', async () => {
    const f = vi.fn(async (_u: unknown, init?: RequestInit) => {
      if (init?.mode === 'no-cors') return new Response(null, { status: 200 });
      throw new TypeError('Failed to fetch');
    });
    expect(await makeAdapters({ fetch: f as unknown as typeof fetch }).ollama.listModels('', sig())).toEqual({ ok: false, error: { kind: 'noAccess' } });
    expect(f.mock.calls[1]![0]).toBe(`${OLLAMA_ORIGIN}/`);
  });
  it('network failure and no answer to the ping: offline', async () => {
    const f = vi.fn(async () => Promise.reject(new TypeError('Failed to fetch')));
    expect(await makeAdapters({ fetch: f as unknown as typeof fetch }).ollama.listModels('', sig())).toEqual({ ok: false, error: { kind: 'offline' } });
  });
  it('a 403 answer is noAccess without a ping', async () => {
    const f = vi.fn(async () => new Response('forbidden', { status: 403 }));
    expect(await makeAdapters({ fetch: f as unknown as typeof fetch }).ollama.listModels('', sig())).toMatchObject({ ok: false, error: { kind: 'noAccess' } });
    expect(f).toHaveBeenCalledTimes(1);
  });
  it('AbortSignal.any missing (older browser): offline, not a crash', async () => {
    const orig = AbortSignal.any;
    const f = vi.fn(async (u: unknown) => (String(u).endsWith('/api/tags') ? Promise.reject(new TypeError('Failed to fetch')) : new Response('', { status: 200 })));
    Object.defineProperty(AbortSignal, 'any', { value: undefined, configurable: true, writable: true });
    try {
      expect(await makeAdapters({ fetch: f as unknown as typeof fetch }).ollama.listModels('', sig())).toEqual({ ok: false, error: { kind: 'offline' } });
    } finally {
      Object.defineProperty(AbortSignal, 'any', { value: orig, configurable: true, writable: true });
    }
  });
});
