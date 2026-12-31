import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dripFetch, type Piece } from './ai-drip-fixtures';
import { AI_ORIGINS, IDLE_MS, LOCAL_LIMITS, makeAdapters, OLLAMA_ORIGIN, type AiAdapter, type AiEvent, type GenerateRequest, type LanguageModelApi } from './ai';

const here = dirname(fileURLToPath(import.meta.url));
const FIX = join(here, 'ai/fixtures');
const NOW = Date.parse('2026-12-09T12:00:00Z');
const SCHEMA = { type: 'object', properties: { mocks: { type: 'array', items: { type: 'object' } } }, required: ['mocks'], additionalProperties: false };
const REQ: GenerateRequest = { model: 'qwen3:30b-a3b', system: 'You write mocks.', prompt: 'Users API', schema: SCHEMA, schemaName: 'mock_list' };
const ANSWER = { mocks: [{ path: '/users', status: 200 }] };

interface Fixture { source: string; status: number; headers: Record<string, string>; body: string }
function fixture(name: string): Fixture {
  const text = readFileSync(join(FIX, 'ollama', `${name}.http`), 'utf8');
  const cut = text.indexOf('\n---\n');
  const meta: Record<string, string> = {};
  for (const line of text.slice(0, cut).split('\n')) meta[line.slice(0, line.indexOf(': ')).toLowerCase()] = line.slice(line.indexOf(': ') + 2);
  delete meta.doc;
  const { source = '', status = '200', ...headers } = meta;
  return { source, status: Number(status), headers, body: text.slice(cut + 5) };
}

type Reply = Fixture | { hang: string } | { silent: true } | { reject: true };
interface Sent { url: string; init: RequestInit }
/** A fetch that plays replies in order (the last repeats), in 23-byte chunks; `hang` sends its text then never ends; `silent` never answers. Honors the signal. */
function fakeFetch(...replies: Reply[]) {
  const sent: Sent[] = [];
  let i = 0;
  const fn = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    sent.push({ url: String(input), init });
    const r = replies[Math.min(i++, replies.length - 1)]!;
    const signal = init.signal;
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
    if ('reject' in r) throw new TypeError('Failed to fetch');
    if ('silent' in r) return new Promise<Response>((_res, rej) => signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))));
    const bytes = new TextEncoder().encode('hang' in r ? r.hang : r.body);
    let at = 0;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        signal?.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError')), { once: true });
      },
      async pull(c) {
        await Promise.resolve();
        if (at < bytes.length) {
          c.enqueue(bytes.slice(at, at + 23));
          at += 23;
        } else if (!('hang' in r)) c.close();
        else await new Promise(() => {});
      },
    });
    return new Response(body, { status: 'hang' in r ? 200 : r.status, headers: 'hang' in r ? {} : r.headers });
  }) as typeof fetch;
  return { fn, sent };
}

async function collect(it: AsyncIterable<AiEvent>): Promise<AiEvent[]> {
  const out: AiEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}
const adapters = (fn: typeof fetch, languageModel?: LanguageModelApi) => makeAdapters({ fetch: fn, now: () => NOW, ...(languageModel ? { languageModel } : {}) });
const ollama = (fn: typeof fetch): AiAdapter => adapters(fn).ollama;
const last = (events: AiEvent[]) => events[events.length - 1];
const errorOf = (events: AiEvent[]) => {
  const e = last(events);
  return e?.type === 'error' ? e.error : undefined;
};
async function run(...replies: Reply[]) {
  const f = fakeFetch(...replies);
  const events = await collect(ollama(f.fn).generate(REQ, '', new AbortController().signal));
  return { events, sent: f.sent };
}
const lines = (body: string) => body.split('\n').filter(Boolean);

// #30 AC-3 guard: nothing here reaches the real network or a real model.
let netCalls: string[] = [];
const realFetch = globalThis.fetch;
beforeEach(() => {
  netCalls = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    netCalls.push(String(input));
    throw new Error('network call in a test');
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  vi.useRealTimers();
  expect(netCalls, 'no test may call the real network').toEqual([]);
});

describe('#32 AC-1: Ollama streamed answer', () => {
  it('calls /api/chat on localhost:11434 only: no key, no Authorization, credentials omit, format = schema, think false, stream true', async () => {
    const { events, sent } = await run(fixture('stream-ok'));
    expect(sent).toHaveLength(1);
    const { url, init } = sent[0]!;
    expect(url).toBe('http://localhost:11434/api/chat');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('omit');
    const headers = Object.keys(init.headers as Record<string, string>).map((h) => h.toLowerCase());
    expect(headers).toEqual(['content-type']);
    expect(JSON.stringify(init)).not.toMatch(/authorization|x-api-key|bearer/i);
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'qwen3:30b-a3b',
      messages: [{ role: 'system', content: 'You write mocks.' }, { role: 'user', content: 'Users API' }],
      format: SCHEMA,
      think: false,
      stream: true,
      options: { num_predict: 8192 },
    });
    expect(OLLAMA_ORIGIN).toBe('http://localhost:11434');
    expect(events.slice(0, -1).every((e) => e.type === 'progress')).toBe(true);
    expect(events.filter((e) => e.type === 'progress').length).toBeGreaterThan(1);
    expect(events.filter((e) => e.type === 'result')).toEqual([{ type: 'result', value: ANSWER }]);
    expect(last(events)).toEqual({ type: 'result', value: ANSWER });
  });
  it('progress counts the characters of the answer so far, rising', async () => {
    const { events } = await run(fixture('stream-ok'));
    const chars = events.flatMap((e) => (e.type === 'progress' ? [e.chars] : []));
    expect(chars).toEqual([...chars].sort((a, b) => a - b));
    expect(chars[chars.length - 1]).toBe(JSON.stringify(ANSWER).length);
  });
  it('thinking text is never read', async () => {
    expect(last((await run(fixture('stream-thinking'))).events)).toEqual({ type: 'result', value: ANSWER });
  });
  it('lines split across network chunks and a last line without a newline still decode', async () => {
    const f = fixture('stream-ok');
    expect(last((await run({ ...f, body: f.body.trimEnd() })).events)).toEqual({ type: 'result', value: ANSWER });
  });
  it('cut off (done_reason length, or no done line) -> output', async () => {
    expect(errorOf((await run(fixture('stream-length'))).events)).toEqual({ kind: 'output' });
    const f = fixture('stream-ok');
    expect(errorOf((await run({ ...f, body: lines(f.body).slice(0, -1).join('\n') + '\n' })).events)).toEqual({ kind: 'output' });
  });
  it('a non-object answer -> output', async () => {
    const f = fixture('stream-ok');
    const line = (c: string, done: boolean) => JSON.stringify({ model: 'm', message: { role: 'assistant', content: c }, done, ...(done ? { done_reason: 'stop' } : {}) });
    for (const text of ['[1,2]', '"just text"', 'not json']) {
      expect(errorOf((await run({ ...f, body: `${line(text, false)}\n${line('', true)}\n` })).events), text).toEqual({ kind: 'output' });
    }
  });
  it('an error line in the middle of the stream -> provider, no result', async () => {
    const { events } = await run(fixture('stream-error'));
    expect(errorOf(events)).toEqual({ kind: 'provider' });
    expect(events.some((e) => e.type === 'result')).toBe(false);
  });
});

describe('#32 AC-2: Ollama models', () => {
  const names = (f: Fixture) => (JSON.parse(f.body) as { models: { name: string }[] }).models.map((m) => m.name);
  it('GET /api/tags, every model sorted by name, qwen3:30b-a3b preselected', async () => {
    // The recorded reply lists one model; add two more (unsorted) so the sorting is exercised.
    const rec = fixture('tags');
    const one = (JSON.parse(rec.body) as { models: { name: string }[] }).models[0]!;
    const many = { ...rec, body: JSON.stringify({ models: [{ ...one, name: 'zeta:1b', model: 'zeta:1b' }, one, { ...one, name: 'alpha:3b', model: 'alpha:3b' }] }) };
    const f = fakeFetch(many);
    const r = await ollama(f.fn).listModels('', new AbortController().signal);
    expect(f.sent[0]!.url).toBe('http://localhost:11434/api/tags');
    expect(f.sent[0]!.init.method).toBe('GET');
    expect(f.sent[0]!.init.credentials).toBe('omit');
    const want = names(many).sort((a, b) => a.localeCompare(b, 'en'));
    expect(want.length).toBeGreaterThan(1);
    expect(r).toEqual({ ok: true, models: want.map((id) => ({ id, name: id })), preselected: 'qwen3:30b-a3b' });
  });
  it('the first model is preselected when qwen3:30b-a3b is not listed', async () => {
    const r = await ollama(fakeFetch(fixture('tags-no-preferred')).fn).listModels('', new AbortController().signal);
    const want = names(fixture('tags-no-preferred')).sort((a, b) => a.localeCompare(b, 'en'));
    expect(r).toEqual({ ok: true, models: want.map((id) => ({ id, name: id })), preselected: want[0] });
  });
  it('no models -> { ok: true, models: [] }', async () => {
    expect(await ollama(fakeFetch(fixture('tags-empty')).fn).listModels('', new AbortController().signal)).toEqual({ ok: true, models: [] });
  });
  it('needs no key, and says so', () => {
    const a = adapters(fakeFetch(fixture('tags')).fn);
    expect([a.ollama.needsKey, a.chrome.needsKey, a.openai.needsKey, a.anthropic.needsKey, a.openrouter.needsKey]).toEqual([false, false, true, true, true]);
    expect(a.ollama.origin).toBe('http://localhost:11434');
    expect(a.chrome.origin).toBeUndefined();
  });
  it('Ollama and Chrome are not in the remote origin list', () => {
    expect(Object.keys(AI_ORIGINS)).toEqual(['anthropic', 'openai', 'openrouter']);
    expect(Object.values(AI_ORIGINS).join()).not.toMatch(/localhost|11434/);
  });
});

describe('#32 AC-3: Ollama errors', () => {
  const kinds = async (reply: Reply) => ({ gen: errorOf((await run(reply)).events), list: await ollama(fakeFetch(reply).fn).listModels('', new AbortController().signal) });
  it('fetch fails (not running, or origin blocked) -> offline', async () => {
    const { gen, list } = await kinds({ reject: true });
    expect(gen).toEqual({ kind: 'offline' });
    expect(list).toEqual({ ok: false, error: { kind: 'offline' } });
  });
  it('403 -> noAccess', async () => {
    const { gen, list } = await kinds(fixture('err-403'));
    expect(gen).toEqual({ kind: 'noAccess', status: 403 });
    expect(list).toEqual({ ok: false, error: { kind: 'noAccess', status: 403 } });
  });
  it('404 / model not found -> model', async () => {
    expect((await kinds(fixture('err-404'))).gen).toEqual({ kind: 'model', status: 404 });
  });
  it('5xx -> provider with status', async () => {
    const { gen, list } = await kinds(fixture('err-500'));
    expect(gen).toEqual({ kind: 'provider', status: 500 });
    expect(list).toEqual({ ok: false, error: { kind: 'provider', status: 500 } });
  });
  it('no Ollama text reaches the error', async () => {
    for (const n of ['err-404', 'err-500', 'stream-error']) expect(JSON.stringify((await kinds(fixture(n))).gen), n).not.toMatch(/runner|pulling|removed-model|EOF/);
  });
  it('a tags reply that is not JSON -> provider', async () => {
    expect((await kinds({ ...fixture('tags'), body: 'not json' })).list).toEqual({ ok: false, error: { kind: 'provider', status: 200 } });
  });
});

describe('#32 AC-4: only localhost:11434, cancel, local idle limits', () => {
  it('a URL off the origin is refused before fetch (other port, other host, https)', async () => {
    const f = fakeFetch(fixture('tags'));
    const { Call } = await import('./ai');
    const call = new Call({ fetch: f.fn }, OLLAMA_ORIGIN, new AbortController().signal, LOCAL_LIMITS);
    for (const url of ['http://localhost:11435/api/tags', 'http://127.0.0.1:11434/api/tags', 'https://localhost:11434/api/tags', 'http://localhost.evil.test:11434/api/tags', 'http://localhost:11434@evil.test/api/tags']) {
      expect(await call.fetch(url, { method: 'GET', headers: {} }), url).toEqual({ ok: false, error: { kind: 'provider' } });
    }
    call.done();
    expect(f.sent).toEqual([]);
  });
  it('abort by the caller aborts the fetch; nothing after, no late result', async () => {
    const f = fakeFetch({ hang: fixture('stream-ok').body.slice(0, 300) });
    const ctl = new AbortController();
    const it = ollama(f.fn).generate(REQ, '', ctl.signal)[Symbol.asyncIterator]();
    expect((await it.next()).value).toMatchObject({ type: 'progress' });
    ctl.abort();
    expect(await it.next()).toEqual({ done: true, value: undefined });
    expect(f.sent[0]!.init.signal!.aborted).toBe(true);
  });
  it('abort before the call sends nothing', async () => {
    const f = fakeFetch(fixture('stream-ok'));
    const ctl = new AbortController();
    ctl.abort();
    expect(await collect(ollama(f.fn).generate(REQ, '', ctl.signal))).toEqual([]);
    expect(await ollama(f.fn).listModels('', ctl.signal)).toEqual({ ok: false, error: { kind: 'offline' } });
  });
  it('the many lines of one network chunk are dropped once the caller cancels', async () => {
    const f = fixture('stream-ok');
    const ctl = new AbortController();
    const seen: AiEvent[] = [];
    for await (const e of ollama(fakeFetch({ ...f }).fn).generate(REQ, '', ctl.signal)) {
      seen.push(e);
      ctl.abort();
    }
    expect(seen).toHaveLength(1);
  });
  it('limits: 180 s to the first byte, then 60 s between bytes; the remote 60 s is unchanged', () => {
    expect(LOCAL_LIMITS).toEqual({ firstMs: 180_000, betweenMs: 60_000, onTimeout: 'provider' });
    expect(IDLE_MS).toBe(60_000);
  });
  it('no answer for 180 s -> provider (not at 179.999 s, not offline)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const f = fakeFetch({ silent: true });
    const done = collect(ollama(f.fn).generate(REQ, '', new AbortController().signal));
    let ended = false;
    void done.then(() => (ended = true));
    await vi.advanceTimersByTimeAsync(179_999);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await done).toEqual([{ type: 'error', error: { kind: 'provider' } }]);
    expect(f.sent[0]!.init.signal!.aborted).toBe(true);
  });
  it('headers arrived but no body byte: still 180 s to the first byte', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const f = fakeFetch({ hang: '' });
    let ended = false;
    const done = collect(ollama(f.fn).generate(REQ, '', new AbortController().signal));
    void done.then(() => (ended = true));
    await vi.advanceTimersByTimeAsync(179_999);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await done).toEqual([{ type: 'error', error: { kind: 'provider' } }]);
  });
  it('after the first byte, 60 s of quiet -> provider', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const f = fakeFetch({ hang: fixture('stream-ok').body.slice(0, 300) });
    let events: AiEvent[] = [];
    let ended = false;
    void collect(ollama(f.fn).generate(REQ, '', new AbortController().signal)).then((e) => {
      events = e;
      ended = true;
    });
    await vi.advanceTimersByTimeAsync(59_999);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(ended).toBe(true));
    expect(last(events)).toEqual({ type: 'error', error: { kind: 'provider' } });
  });
  it('a model list that never answers is provider after 180 s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const done = ollama(fakeFetch({ silent: true }).fn).listModels('', new AbortController().signal);
    await vi.advanceTimersByTimeAsync(180_000);
    expect(await done).toEqual({ ok: false, error: { kind: 'provider' } });
  });
});

// Chrome's built-in model: a fake `LanguageModel` replaying recorded chunks.
interface Chrome { api: LanguageModelApi; created: { signal?: AbortSignal; initialPrompts?: unknown }[]; prompts: { input: string; options: { signal?: AbortSignal; responseConstraint?: unknown } }[]; destroyed: number }
const chromeFixture = JSON.parse(readFileSync(join(FIX, 'chrome/stream-ok.json'), 'utf8')) as { source: string; chunks: string[] };
function fakeChrome(chunks: string[], opts: { hang?: boolean; availability?: 'unavailable' | 'downloadable' | 'downloading' | 'available' } = {}): Chrome {
  const c: Chrome = { created: [], prompts: [], destroyed: 0, api: undefined as never };
  c.api = {
    availability: async () => opts.availability ?? 'available',
    create: async (o = {}) => {
      c.created.push(o);
      return {
        promptStreaming(input, options = {}) {
          c.prompts.push({ input, options });
          let i = 0;
          return new ReadableStream<string>({
            async pull(ctl) {
              await Promise.resolve();
              if (i < chunks.length) ctl.enqueue(chunks[i++]!);
              else if (opts.hang) await new Promise(() => {});
              else ctl.close();
            },
          });
        },
        destroy: () => void c.destroyed++,
      };
    },
  };
  return c;
}
const chromeRun = (c: Chrome, signal = new AbortController().signal) => collect(adapters(fakeFetch(fixture('tags')).fn, c.api).chrome.generate(REQ, '', signal));

describe('#32 AC-5: Chrome built-in model', () => {
  it('recorded chunks -> progress then one result; schema is the responseConstraint; no fetch', async () => {
    const c = fakeChrome(chromeFixture.chunks);
    const f = fakeFetch();
    const events = await collect(adapters(f.fn, c.api).chrome.generate(REQ, '', new AbortController().signal));
    expect(events.slice(0, -1).every((e) => e.type === 'progress')).toBe(true);
    expect(events.filter((e) => e.type === 'progress')).toHaveLength(chromeFixture.chunks.length);
    expect(events.filter((e) => e.type === 'result')).toEqual([{ type: 'result', value: ANSWER }]);
    expect(last(events)).toEqual({ type: 'result', value: ANSWER });
    expect(c.prompts).toHaveLength(1);
    expect(c.prompts[0]!.input).toBe('Users API');
    expect(c.prompts[0]!.options.responseConstraint).toEqual(SCHEMA);
    expect(c.created[0]!.initialPrompts).toEqual([{ role: 'system', content: 'You write mocks.' }]);
    expect(c.destroyed).toBe(1);
    expect(f.sent).toEqual([]);
  });
  it('chunks that are not a JSON object -> output', async () => {
    for (const chunks of [['[1,', '2]'], ['"text"'], ['{"mocks":'], []]) expect(errorOf(await chromeRun(fakeChrome(chunks))), chunks.join()).toEqual({ kind: 'output' });
  });
  it('cancel aborts via the session signal, destroys the session, sends no later event', async () => {
    const c = fakeChrome(chromeFixture.chunks.slice(0, 2), { hang: true });
    const ctl = new AbortController();
    const it = adapters(fakeFetch().fn, c.api).chrome.generate(REQ, '', ctl.signal)[Symbol.asyncIterator]();
    expect((await it.next()).value).toMatchObject({ type: 'progress' });
    ctl.abort();
    expect(await it.next()).toEqual({ done: true, value: undefined });
    expect(c.prompts[0]!.options.signal).toBe(ctl.signal);
    expect(c.created[0]!.signal).toBe(ctl.signal);
    expect(c.destroyed).toBe(1);
  });
  it('abort before the call: no session, no event', async () => {
    const c = fakeChrome(chromeFixture.chunks);
    const ctl = new AbortController();
    ctl.abort();
    expect(await chromeRun(c, ctl.signal)).toEqual([]);
    expect(c.created).toEqual([]);
  });
  it('a failing session -> provider; the session is still destroyed', async () => {
    const c = fakeChrome([]);
    const api: LanguageModelApi = { ...c.api, create: async () => ({ promptStreaming: () => { throw new Error('boom'); }, destroy: () => void c.destroyed++ }) };
    expect(errorOf(await collect(adapters(fakeFetch().fn, api).chrome.generate(REQ, '', new AbortController().signal)))).toEqual({ kind: 'provider' });
    expect(c.destroyed).toBe(1);
  });
  it('no LanguageModel -> model error; models list only when available, fixed single model', async () => {
    expect(errorOf(await collect(adapters(fakeFetch().fn).chrome.generate(REQ, '', new AbortController().signal)))).toEqual({ kind: 'model' });
    const list = (s: 'unavailable' | 'downloadable' | 'downloading' | 'available') => adapters(fakeFetch().fn, fakeChrome([], { availability: s }).api).chrome.listModels('', new AbortController().signal);
    const ok = await list('available');
    expect(ok).toMatchObject({ ok: true, models: [{ id: expect.any(String) }] });
    expect(await list('unavailable')).toEqual({ ok: false, error: { kind: 'model' } });
    for (const s of ['downloadable', 'downloading'] as const) expect(await list(s), s).toEqual({ ok: false, error: { kind: 'download' } });
  });
});

describe('#32 AC-16: fixtures and no network', () => {
  const files = readdirSync(join(FIX, 'ollama')).map((f) => join(FIX, 'ollama', f));
  it('Ollama fixtures declare their source and hold no key, account id or host path', () => {
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) {
      const t = readFileSync(f, 'utf8');
      expect(t, relative(FIX, f)).toMatch(/^source: (recorded|docs)\n/);
      for (const bad of ['sk-', 'Bearer ', 'x-api-key', 'user_id', '/Users/', '/home/', 'C:\\\\']) expect(t.includes(bad), `${relative(FIX, f)} has ${bad}`).toBe(false);
    }
  });
  it('the Chrome fixture declares its source', () => {
    expect(chromeFixture.source).toMatch(/^(recorded|docs)$/);
    expect(chromeFixture.chunks.length).toBeGreaterThan(1);
  });
  it('the record script covers Ollama with no key', () => {
    const script = readFileSync(join(here, '../scripts', ['ai', 'record.mjs'].join('-')), 'utf8');
    expect(script).toMatch(/ollama/);
    expect(script).toMatch(/http:\/\/localhost:11434/);
  });
  it('the trap catches a test that used the real fetch', async () => {
    await expect(globalThis.fetch('http://localhost:11434/api/tags')).rejects.toThrow('network call');
    netCalls = [];
  });
});

describe('#291: an Ollama call that gets no answer ends', () => {
  const line = (message: Record<string, unknown>, more: Record<string, unknown> = {}) => `${JSON.stringify({ message: { role: 'assistant', content: '', ...message }, done: false, ...more })}\n`;
  const finish = line({}, { done: true, done_reason: 'stop' });
  function dripRun(everyMs: number, piece: Piece) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const f = dripFetch(everyMs, piece);
    const got = { events: [] as AiEvent[], ended: false };
    void (async () => {
      for await (const e of ollama(f.fn).generate(REQ, '', new AbortController().signal)) got.events.push(e);
      got.ended = true;
    })();
    return { got, signals: f.signals };
  }
  const done: AiEvent[] = [{ type: 'progress', chars: JSON.stringify(ANSWER).length }, { type: 'result', value: ANSWER }];

  it('#291 AC-5: thinking every 30 s for over 10 minutes then the answer -> the full result, no progress for thinking', async () => {
    const { got } = dripRun(30_000, (n) => {
      if (n <= 20) return line({ thinking: 'hmm' });
      if (n === 21) return line({ content: JSON.stringify(ANSWER) }) + finish;
      return null;
    });
    await vi.advanceTimersByTimeAsync(600_000);
    expect(got).toEqual({ events: [], ended: false });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(got.events).toEqual(done);
  });
  it('#291 AC-7: lines with empty content and no thinking -> provider at 300 s', async () => {
    const { got, signals } = dripRun(15_000, () => line({}));
    await vi.advanceTimersByTimeAsync(299_999);
    expect(got.ended).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(got).toEqual({ events: [{ type: 'error', error: { kind: 'provider' } }], ended: true });
    expect(signals[0]!.aborted).toBe(true);
  });
  it('#291 AC-7: a first byte just before 180 s and the first word 30 s later are not cut off', async () => {
    const { got } = dripRun(1000, (n) => {
      if (n === 179) return line({});
      if (n === 209) return line({ content: JSON.stringify(ANSWER) }) + finish;
      return n < 209 ? undefined : null;
    });
    await vi.advanceTimersByTimeAsync(211_000);
    expect(got).toEqual({ events: done, ended: true });
  });

  for (const [what, keep] of [['silent', undefined], ['sending empty lines', line({})]] as const) {
    it(`#291 AC-12: an answer and done: true, the connection stays open ${what} -> the full result at once`, async () => {
      const { got, signals } = dripRun(15_000, (n) => (n === 0 ? line({ content: JSON.stringify(ANSWER) }) + finish : keep));
      await vi.advanceTimersByTimeAsync(0);
      expect(got).toEqual({ events: done, ended: true });
      expect(signals[0]!.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    });
  }
  it('#291 AC-12: the last text on the done: true line, and done_reason length -> output at once on an open connection', async () => {
    const { got } = dripRun(15_000, (n) => (n === 0 ? line({ content: '{' }, { done: true, done_reason: 'length' }) : undefined));
    await vi.advanceTimersByTimeAsync(0);
    expect(got).toEqual({ events: [{ type: 'progress', chars: 1 }, { type: 'error', error: { kind: 'output' } }], ended: true });
    expect(vi.getTimerCount()).toBe(0);
  });
  it('#291 AC-13: the answer limit starts at the first body byte: first line at 179 s, first word at 400 s -> the full result', async () => {
    const { got } = dripRun(1000, (n) => {
      if (n === 400) return line({ content: JSON.stringify(ANSWER) }) + finish;
      if (n >= 179 && n < 400 && (n - 179) % 30 === 0) return line({});
      return n < 400 ? undefined : null;
    });
    await vi.advanceTimersByTimeAsync(401_000);
    expect(got).toEqual({ events: done, ended: true });
  });
  it('#291 AC-10: Stop at the progress of the line that also has done: true -> no result', async () => {
    const f = dripFetch(15_000, (n) => (n === 0 ? line({ content: JSON.stringify(ANSWER) }, { done: true, done_reason: 'stop' }) : undefined));
    const ctl = new AbortController();
    const it = ollama(f.fn).generate(REQ, '', ctl.signal)[Symbol.asyncIterator]();
    expect((await it.next()).value).toEqual(done[0]);
    ctl.abort();
    expect(await it.next()).toEqual({ done: true, value: undefined });
    expect(f.signals[0]!.aborted).toBe(true);
  });
});
