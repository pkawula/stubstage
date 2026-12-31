import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dripFetch, type Piece } from './ai-drip-fixtures';
import { AI_ORIGINS, Call, IDLE_MS, keyFor, makeAdapters, type AiAdapter, type AiEvent, type RemoteProviderId, type GenerateRequest } from './ai';

const here = dirname(fileURLToPath(import.meta.url));
const FIX = join(here, 'ai/fixtures');
const KEY = 'test-key-SENTINEL-0123456789';
const NOW = Date.parse('2026-12-09T12:00:00Z');
const PROVIDERS: RemoteProviderId[] = ['anthropic', 'openai', 'openrouter'];
const SCHEMA = { type: 'object', properties: { mocks: { type: 'array', items: { type: 'object' } } }, required: ['mocks'], additionalProperties: false };
const REQ: GenerateRequest = { model: 'm-1', system: 'You write mocks.', prompt: 'Users API', schema: SCHEMA, schemaName: 'mock_list' };
const ANSWER = { mocks: [{ path: '/users', status: 200 }] };

interface Fixture { source: string; status: number; headers: Record<string, string>; body: string }
/** A fixture file: `name: value` lines (`source`, `doc`, `status`, the rest are response headers), a `---` line, then the body as sent. */
function fixture(provider: string, name: string): Fixture {
  const text = readFileSync(join(FIX, provider, `${name}.http`), 'utf8');
  const cut = text.indexOf('\n---\n');
  const meta: Record<string, string> = {};
  for (const line of text.slice(0, cut).split('\n')) {
    const at = line.indexOf(': ');
    meta[line.slice(0, at).toLowerCase()] = line.slice(at + 2);
  }
  delete meta.doc;
  const { source = '', status = '200', ...headers } = meta;
  return { source, status: Number(status), headers, body: text.slice(cut + 5) };
}

type Reply = Fixture | { hang: string; chunk?: number } | { reject: true };
interface Sent { url: string; init: RequestInit }
/** A fetch that plays fixtures in order (the last one repeats), in 23-byte chunks; `hang` sends its text (in `chunk`-byte chunks) then never ends. Honors the signal. */
function fakeFetch(...replies: Reply[]) {
  const sent: Sent[] = [];
  let i = 0;
  const fn = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    sent.push({ url: String(input), init });
    const r = replies[Math.min(i++, replies.length - 1)]!;
    const signal = init.signal;
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
    if ('reject' in r) throw new TypeError('Failed to fetch');
    const bytes = new TextEncoder().encode('hang' in r ? r.hang : r.body);
    const size = 'hang' in r && r.chunk ? r.chunk : 23;
    let at = 0;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        signal?.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError')), { once: true });
      },
      async pull(c) {
        await Promise.resolve();
        if (at < bytes.length) {
          c.enqueue(bytes.slice(at, at + size));
          at += size;
        } else if (!('hang' in r)) c.close();
        else await new Promise(() => {});
      },
    });
    const status = 'hang' in r ? 200 : r.status;
    return new Response(body, { status, headers: 'hang' in r ? { 'content-type': 'text/event-stream' } : r.headers });
  }) as typeof fetch;
  return { fn, sent };
}

async function collect(it: AsyncIterable<AiEvent>): Promise<AiEvent[]> {
  const out: AiEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}
const adapter = (p: RemoteProviderId, fn: typeof fetch): AiAdapter => makeAdapters({ fetch: fn, now: () => NOW })[p];
async function run(p: RemoteProviderId, ...replies: Reply[]) {
  const f = fakeFetch(...replies);
  const events = await collect(adapter(p, f.fn).generate(REQ, KEY, new AbortController().signal));
  return { events, sent: f.sent };
}
const last = (events: AiEvent[]) => events[events.length - 1];
const errorOf = (events: AiEvent[]) => {
  const e = last(events);
  return e?.type === 'error' ? e.error : undefined;
};
/** Replaces the SSE blocks holding `marker` with one block `block` (at the first one's place). */
function swapBlocks(body: string, marker: string, block: string): string {
  const blocks = body.split('\n\n');
  const first = blocks.findIndex((b) => b.includes(marker));
  return blocks.flatMap((b, i) => (i === first ? [block] : b.includes(marker) ? [] : [b])).join('\n\n');
}
/** The block index of the answer's text, which is not fixed: a thinking block can come first. */
const textIndex = (body: string) => Number(/"index":(\d+),"delta":\{"type":"text_delta"/.exec(body)![1]);
const textDelta = (index: number, text: string) => `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } })}`;
const notObject: Record<RemoteProviderId, (body: string) => string> = {
  anthropic: (b) => swapBlocks(b, '"text_delta"', textDelta(textIndex(b), '[1, 2]')),
  openai: (b) => swapBlocks(b, '"content":"', `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '"just text"' }, finish_reason: null }] })}`),
  openrouter: (b) => swapBlocks(b, '"content":"', `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '42' }, finish_reason: null }] })}`),
};
/** One mid-stream error event per provider (Anthropic's documented `error` event; OpenAI/OpenRouter `data: {"error": …}`). */
const midStreamError: Record<RemoteProviderId, string> = {
  anthropic: `event: error\ndata: ${JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } })}`,
  openai: `data: ${JSON.stringify({ error: { message: 'The server had an error while processing your request.', type: 'server_error', code: 500 } })}`,
  openrouter: `data: ${JSON.stringify({ error: { code: 502, message: 'Provider disconnected unexpectedly' }, choices: [{ index: 0, delta: { content: '' }, finish_reason: 'error' }] })}`,
};
/** The body cut before the provider says the answer is complete. */
const cutOff: Record<RemoteProviderId, (body: string) => string> = {
  anthropic: (b) => b.slice(0, b.indexOf('event: message_delta')),
  openai: (b) => b.slice(0, b.lastIndexOf('data: {', b.indexOf('"finish_reason":"stop"'))),
  openrouter: (b) => b.slice(0, b.lastIndexOf('data: {', b.indexOf('"finish_reason":"stop"'))),
};

// AC-3: no test reaches the network. Adapters get the fake; anything that uses the real global fetch fails the test.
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

describe('#30 AC-1: calls and structured output', () => {
  it('anthropic: fixed endpoint, auth headers, no credentials, streaming, structured output', async () => {
    const { events, sent } = await run('anthropic', fixture('anthropic', 'stream-ok'));
    expect(sent).toHaveLength(1);
    const { url, init } = sent[0]!;
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('omit');
    const h = new Headers(init.headers);
    expect(h.get('x-api-key')).toBe(KEY);
    expect(h.get('anthropic-version')).toBe('2023-06-01');
    expect(h.get('anthropic-dangerous-direct-browser-access')).toBe('true');
    expect(h.get('authorization')).toBeNull();
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ model: 'm-1', system: 'You write mocks.', stream: true, messages: [{ role: 'user', content: 'Users API' }] });
    expect(body.output_config).toEqual({ format: { type: 'json_schema', schema: SCHEMA } });
    expectProgressThenResult(events);
  });
  for (const p of ['openai', 'openrouter'] as const) {
    it(`${p}: fixed endpoint, Bearer, no credentials, streaming, json_schema strict`, async () => {
      const { events, sent } = await run(p, fixture(p, 'stream-ok'));
      expect(sent).toHaveLength(1);
      const { url, init } = sent[0]!;
      expect(url).toBe(p === 'openai' ? 'https://api.openai.com/v1/chat/completions' : 'https://openrouter.ai/api/v1/chat/completions');
      expect(init.method).toBe('POST');
      expect(init.credentials).toBe('omit');
      const h = new Headers(init.headers);
      expect(h.get('authorization')).toBe(`Bearer ${KEY}`);
      expect(h.get('x-api-key')).toBeNull();
      const body = JSON.parse(String(init.body));
      expect(body).toMatchObject({ model: 'm-1', stream: true, messages: [{ role: 'system', content: 'You write mocks.' }, { role: 'user', content: 'Users API' }] });
      expect(body.response_format).toEqual({ type: 'json_schema', json_schema: { name: 'mock_list', strict: true, schema: SCHEMA } });
      if (p === 'openrouter') expect(body.provider).toEqual({ require_parameters: true });
      else expect(body.provider).toBeUndefined();
      expectProgressThenResult(events);
    });
  }
  function expectProgressThenResult(events: AiEvent[]) {
    expect(events.length).toBeGreaterThan(1);
    expect(events.slice(0, -1).every((e) => e.type === 'progress')).toBe(true);
    const chars = events.flatMap((e) => (e.type === 'progress' ? [e.chars] : []));
    expect(chars).toEqual([...chars].sort((a, b) => a - b));
    expect(last(events)).toEqual({ type: 'result', value: ANSWER });
  }
  it('never throws: a fetch that throws synchronously still ends with one error event', async () => {
    const fn = (() => {
      throw new Error('boom');
    }) as unknown as typeof fetch;
    for (const p of PROVIDERS) {
      const events = await collect(adapter(p, fn).generate(REQ, KEY, new AbortController().signal));
      expect(events).toHaveLength(1);
      expect(events[0]!.type).toBe('error');
    }
  });
});

describe('#30 AC-2: cut off, refused or not an object -> output', () => {
  for (const p of PROVIDERS) {
    it(`${p}: cut off`, async () => {
      const ok = fixture(p, 'stream-ok');
      expect(errorOf((await run(p, { ...ok, body: cutOff[p](ok.body) })).events)).toEqual({ kind: 'output' });
    });
    it(`${p}: refused`, async () => {
      expect(errorOf((await run(p, fixture(p, 'stream-refusal'))).events)).toEqual({ kind: 'output' });
    });
    it(`${p}: structured part is not a JSON object`, async () => {
      const ok = fixture(p, 'stream-ok');
      expect(errorOf((await run(p, { ...ok, body: notObject[p](ok.body) })).events)).toEqual({ kind: 'output' });
    });
  }
  it('anthropic: stopped at max_tokens is cut off', async () => {
    const ok = fixture('anthropic', 'stream-ok');
    expect(errorOf((await run('anthropic', { ...ok, body: ok.body.replace('"stop_reason":"end_turn"', '"stop_reason":"max_tokens"') })).events)).toEqual({ kind: 'output' });
  });
  it('openai: finish_reason length is cut off', async () => {
    const ok = fixture('openai', 'stream-ok');
    expect(errorOf((await run('openai', { ...ok, body: ok.body.replace('"finish_reason":"stop"', '"finish_reason":"length"') })).events)).toEqual({ kind: 'output' });
  });
});

describe('#292: Claude structured output', () => {
  const stream = (body: string): Fixture => ({ ...fixture('anthropic', 'stream-ok'), body });
  const sse = (d: { type: string } & Record<string, unknown>) => `event: ${d.type}\ndata: ${JSON.stringify(d)}\n\n`;
  const block = (index: number, content_block: { type: string; id?: string; name?: string }, ...deltas: Record<string, unknown>[]) =>
    sse({ type: 'content_block_start', index, content_block }) + deltas.map((delta) => sse({ type: 'content_block_delta', index, delta })).join('') + sse({ type: 'content_block_stop', index });
  const text = (index: number, ...parts: string[]) => block(index, { type: 'text' }, ...parts.map((t) => ({ type: 'text_delta', text: t })));
  const thinking = (index: number, t: string) => block(index, { type: 'thinking' }, { type: 'thinking_delta', thinking: t });
  const tool = (index: number, json: string) => block(index, { type: 'tool_use', id: 'toolu_1', name: REQ.schemaName }, { type: 'input_json_delta', partial_json: json });
  const message = (blocks: string, stop: string | null = 'end_turn') => sse({ type: 'message_start' }) + blocks + sse({ type: 'message_delta', delta: { stop_reason: stop } }) + sse({ type: 'message_stop' });
  const events = async (body: string) => (await run('anthropic', stream(body))).events;
  const JSON_TEXT = JSON.stringify(ANSWER);

  it('#292 AC-1: any model gets one request with output_config, 32,000 tokens, no tools and no beta header', async () => {
    for (const model of ['claude-sonnet-5-5', 'claude-haiku-4-5', 'm-1']) {
      const f = fakeFetch(fixture('anthropic', 'stream-ok'));
      await collect(adapter('anthropic', f.fn).generate({ ...REQ, model }, KEY, new AbortController().signal));
      expect(f.sent).toHaveLength(1);
      const { url, init } = f.sent[0]!;
      expect(url).toBe('https://api.anthropic.com/v1/messages');
      expect(JSON.parse(String(init.body))).toEqual({ model, max_tokens: 32_000, system: REQ.system, messages: [{ role: 'user', content: REQ.prompt }], output_config: { format: { type: 'json_schema', schema: SCHEMA } }, stream: true });
      expect([...new Headers(init.headers).keys()].sort()).toEqual(['anthropic-dangerous-direct-browser-access', 'anthropic-version', 'content-type', 'x-api-key']);
    }
  });
  it('#292 AC-2: JSON split over text deltas gives growing progress, then the object', async () => {
    const got = await events(message(text(0, JSON_TEXT.slice(0, 5), JSON_TEXT.slice(5, 20), JSON_TEXT.slice(20))));
    expect(got).toEqual([{ type: 'progress', chars: 5 }, { type: 'progress', chars: 20 }, { type: 'progress', chars: JSON_TEXT.length }, { type: 'result', value: ANSWER }]);
  });
  it('#292 AC-3: a thinking block first changes neither the result nor the progress', async () => {
    const want = await events(message(text(0, JSON_TEXT.slice(0, 5), JSON_TEXT.slice(5))));
    expect(await events(message(thinking(0, '{"mocks": []} or more?') + text(1, JSON_TEXT.slice(0, 5), JSON_TEXT.slice(5))))).toEqual(want);
    expect(last((await run('anthropic', fixture('anthropic', 'stream-thinking'))).events)).toEqual({ type: 'result', value: ANSWER });
  });
  it('#292 AC-4: only the last text block is parsed', async () => {
    for (const earlier of ['Here is the list.', '{"mocks":[]}']) expect(last(await events(message(text(0, earlier) + text(1, JSON_TEXT))))).toEqual({ type: 'result', value: ANSWER });
  });
  for (const stop of ['max_tokens', 'refusal', 'schema_enforcement_failed', 'tool_use', 'stop_sequence', null]) {
    it(`#292 AC-5: valid JSON with stop_reason ${stop ?? 'none'} is an output error`, async () => {
      const got = await events(message(text(0, JSON_TEXT), stop));
      expect(last(got)).toEqual({ type: 'error', error: { kind: 'output' } });
      expect(got.filter((e) => e.type !== 'progress')).toHaveLength(1);
    });
  }
  const unusable: [string, string][] = [
    ['cut before message_stop', message(text(0, JSON_TEXT)).split('event: message_stop')[0]!],
    ['only thinking', message(thinking(0, JSON_TEXT))],
    ['only a tool block holding JSON', message(tool(0, JSON_TEXT))],
    ['an array', message(text(0, '[1, 2]'))],
    ['plain text', message(text(0, 'no mocks today'))],
    ['empty text', message(text(0, ''))],
  ];
  for (const [name, body] of unusable) {
    it(`#292 AC-6: ${name} is an output error`, async () => {
      expect(last(await events(body))).toEqual({ type: 'error', error: { kind: 'output' } });
    });
  }
  it('#292 AC-8: only a model with structured_outputs.supported false is left out', async () => {
    const m = (id: string, capabilities?: unknown) => ({ id, display_name: id, ...(capabilities === undefined ? {} : { capabilities }) });
    const so = (supported: unknown) => ({ structured_outputs: { supported } });
    const page = (data: unknown[], more: boolean): Fixture => ({ ...fixture('anthropic', 'models-1'), body: JSON.stringify({ data, has_more: more, last_id: 'x' }) });
    const f = fakeFetch(page([m('claude-sonnet-5-5', so(false)), m('d-yes', so(true)), m('b-absent')], true), page([m('a-null', null), m('c-nofield', {}), m('e-null-field', { structured_outputs: null }), m('f-no', so(false)), m('g-null-flag', so(null))], false));
    const r = await adapter('anthropic', f.fn).listModels(KEY, new AbortController().signal);
    expect(f.sent).toHaveLength(2);
    const ids = ['a-null', 'b-absent', 'c-nofield', 'd-yes', 'e-null-field', 'g-null-flag'];
    expect(r).toEqual({ ok: true, models: ids.map((id) => ({ id, name: id })), preselected: 'a-null' });
  });
});

describe('#30 AC-3: fixtures and no network', () => {
  const files = PROVIDERS.flatMap((p) => readdirSync(join(FIX, p)).map((f) => join(FIX, p, f)));
  it('every provider has fixtures, each declaring source: recorded or source: docs', () => {
    for (const p of PROVIDERS) expect(readdirSync(join(FIX, p)).length).toBeGreaterThan(3);
    for (const f of files) expect(readFileSync(f, 'utf8'), relative(FIX, f)).toMatch(/^source: (recorded|docs)\n/);
  });
  it('fixtures hold no key, account or org id', () => {
    for (const f of files) {
      const t = readFileSync(f, 'utf8');
      for (const bad of ['sk-', 'Bearer ', 'x-api-key', 'openai-organization', 'org-', 'user_id', 'anthropic-organization-id']) expect(t.includes(bad), `${relative(FIX, f)} has ${bad}`).toBe(false);
    }
  });
  it('the ai:record script is dev only: no test or app code imports it, CI does not run it', () => {
    const root = join(here, '../../..');
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(pkg.scripts['ai:record']).toMatch(/ai-record\.mjs/);
    for (const [name, cmd] of Object.entries(pkg.scripts)) if (name !== 'ai:record') expect(cmd, name).not.toMatch(/ai:record|ai-record/);
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.name === 'node_modules' || e.name.startsWith('.') ? [] : e.isDirectory() ? walk(join(d, e.name)) : /\.(ts|tsx|mts|mjs)$/.test(e.name) ? [join(d, e.name)] : []));
    for (const f of [...walk(join(root, 'apps/extension')), ...walk(join(root, 'packages'))]) if (!f.endsWith('ai-record.mjs') && !f.endsWith('ai.test.ts')) expect(readFileSync(f, 'utf8'), f).not.toMatch(/ai-record/);
  });
  it('a test that used the real fetch would fail (the trap records it)', async () => {
    await expect(globalThis.fetch('https://api.openai.com/v1/models')).rejects.toThrow('network call');
    expect(netCalls).toEqual(['https://api.openai.com/v1/models']);
    netCalls = [];
  });
});

describe('#30 AC-4: cancel', () => {
  const partial = (p: RemoteProviderId) => cutOff[p](fixture(p, 'stream-ok').body);
  for (const p of PROVIDERS) {
    it(`${p}: abort by the caller aborts the fetch; nothing after, no late result`, async () => {
      const f = fakeFetch({ hang: partial(p) });
      const ctl = new AbortController();
      const it = adapter(p, f.fn).generate(REQ, KEY, ctl.signal)[Symbol.asyncIterator]();
      const first = await it.next();
      expect(first.value).toMatchObject({ type: 'progress' });
      const pending = it.next();
      ctl.abort();
      expect(f.sent[0]!.init.signal!.aborted, 'the abort reaches fetch at once, not only when the generator ends').toBe(true);
      expect(await pending).toEqual({ done: true, value: undefined });
      expect(await it.next()).toEqual({ done: true, value: undefined });
      await new Promise((r) => setTimeout(r, 20));
      expect(await it.next()).toEqual({ done: true, value: undefined });
    });
    it(`${p}: events already received in the same chunk are not sent after abort`, async () => {
      // The whole partial answer arrives in one network chunk, so several events are parsed before the first is yielded.
      const all = await collect(adapter(p, fakeFetch({ ...fixture(p, 'stream-ok'), body: partial(p) }).fn).generate(REQ, KEY, new AbortController().signal));
      expect(all.filter((e) => e.type === 'progress').length).toBeGreaterThan(1);
      const f = fakeFetch({ hang: partial(p), chunk: Infinity });
      const ctl = new AbortController();
      const it = adapter(p, f.fn).generate(REQ, KEY, ctl.signal)[Symbol.asyncIterator]();
      expect((await it.next()).value).toMatchObject({ type: 'progress' });
      ctl.abort();
      expect(await it.next()).toEqual({ done: true, value: undefined });
      expect(f.sent[0]!.init.signal!.aborted).toBe(true);
    });
    it(`${p}: a mid-stream error in the same chunk is not sent after abort`, async () => {
      const f = fakeFetch({ hang: partial(p) + '\n\n' + midStreamError[p], chunk: Infinity });
      const ctl = new AbortController();
      const it = adapter(p, f.fn).generate(REQ, KEY, ctl.signal)[Symbol.asyncIterator]();
      expect((await it.next()).value).toMatchObject({ type: 'progress' });
      ctl.abort();
      expect(await it.next()).toEqual({ done: true, value: undefined });
    });
    it(`${p}: the caller stopping the stream (port disconnect) aborts the fetch`, async () => {
      const f = fakeFetch({ hang: partial(p) });
      const it = adapter(p, f.fn).generate(REQ, KEY, new AbortController().signal)[Symbol.asyncIterator]();
      await it.next();
      await it.return?.(undefined);
      expect(f.sent[0]!.init.signal!.aborted).toBe(true);
      expect(await it.next()).toEqual({ done: true, value: undefined });
    });
  }
  it('abort while the server has not answered yet: fetch aborted at once, no event', async () => {
    const fn = ((_: unknown, init: RequestInit) => new Promise((_r, reject) => init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))) as typeof fetch;
    const f = { calls: [] as RequestInit[] };
    const ctl = new AbortController();
    const done = collect(adapter('openai', ((u: RequestInfo | URL, init: RequestInit) => (f.calls.push(init), fn(u, init))) as typeof fetch).generate(REQ, KEY, ctl.signal));
    await vi.waitFor(() => expect(f.calls).toHaveLength(1));
    ctl.abort();
    expect(f.calls[0]!.signal!.aborted).toBe(true);
    expect(await done).toEqual([]);
  });
  it('already aborted: no fetch, no event', async () => {
    const f = fakeFetch(fixture('openai', 'stream-ok'));
    const ctl = new AbortController();
    ctl.abort();
    expect(await collect(adapter('openai', f.fn).generate(REQ, KEY, ctl.signal))).toEqual([]);
    expect(f.sent).toEqual([]);
  });
});

describe('#30 AC-5: only the chosen provider', () => {
  for (const p of PROVIDERS) {
    it(`${p}: every request of listModels and generate goes to its own origin`, async () => {
      const models = p === 'anthropic' ? [fixture(p, 'models-1'), fixture(p, 'models-2')] : [fixture(p, 'models')];
      const f = fakeFetch(...models, fixture(p, 'stream-ok'));
      const a = adapter(p, f.fn);
      expect(a.origin).toBe(AI_ORIGINS[p]);
      await a.listModels(KEY, new AbortController().signal);
      await collect(a.generate(REQ, KEY, new AbortController().signal));
      expect(f.sent.length).toBe(models.length + 1);
      for (const s of f.sent) expect(new URL(s.url).origin).toBe(AI_ORIGINS[p]);
      for (const s of f.sent) expect(s.init.redirect).toBe('error');
    });
  }
  it('one fixed origin per provider, all https', () => {
    expect(AI_ORIGINS).toEqual({ anthropic: 'https://api.anthropic.com', openai: 'https://api.openai.com', openrouter: 'https://openrouter.ai' });
  });
  it('a URL outside the provider origin is refused before fetch', async () => {
    const f = fakeFetch(fixture('openai', 'models'));
    for (const url of ['https://evil.test/v1/models', 'https://api.openai.com.evil.test/v1/models', 'http://api.openai.com/v1/models', 'https://openrouter.ai/api/v1/models']) {
      const call = new Call({ fetch: f.fn }, 'https://api.openai.com', new AbortController().signal);
      const r = await call.fetch(url, { method: 'GET', headers: { authorization: `Bearer ${KEY}` } });
      call.done();
      expect(r).toEqual({ ok: false, error: { kind: 'provider' } });
    }
    expect(f.sent).toEqual([]);
  });
});

describe('#30 AC-11: models', () => {
  // Expectations come from the fixtures, so they hold after `pnpm ai:record`; the filters are also checked on fixed lists below.
  const data = (p: RemoteProviderId, name: string) => (JSON.parse(fixture(p, name).body) as { data: Record<string, unknown>[] }).data;
  const byName = (ms: { id: string; name: string }[]) => [...ms].sort((a, b) => a.name.localeCompare(b.name, 'en') || a.id.localeCompare(b.id, 'en'));
  const pre = (ms: { id: string }[], suggested: string) => (ms.some((m) => m.id === suggested) ? suggested : ms[0]?.id);
  it('anthropic: all pages, sorted, suggested model preselected', async () => {
    const f = fakeFetch(fixture('anthropic', 'models-1'), fixture('anthropic', 'models-2'));
    const a = adapter('anthropic', f.fn);
    const r = await a.listModels(KEY, new AbortController().signal);
    const lastId = (JSON.parse(fixture('anthropic', 'models-1').body) as { last_id: string }).last_id;
    expect(f.sent.map((s) => s.url)).toEqual(['https://api.anthropic.com/v1/models?limit=1000', `https://api.anthropic.com/v1/models?limit=1000&after_id=${encodeURIComponent(lastId)}`]);
    for (const s of f.sent) expect(new Headers(s.init.headers).get('x-api-key')).toBe(KEY);
    const want = byName([...data('anthropic', 'models-1'), ...data('anthropic', 'models-2')].map((m) => ({ id: String(m.id), name: String(m.display_name) })));
    expect(want.length).toBeGreaterThan(2);
    expect(r).toEqual({ ok: true, models: want, preselected: pre(want, a.suggestedModel) });
    expect(a.suggestedModel).toBe('claude-sonnet-5-5');
  });
  it('anthropic: at most 10 pages', async () => {
    const f = fakeFetch(fixture('anthropic', 'models-1'));
    const r = await adapter('anthropic', f.fn).listModels(KEY, new AbortController().signal);
    expect(f.sent).toHaveLength(10);
    expect(r.ok).toBe(true);
  });
  it('openai: only text models with structured output, sorted', async () => {
    const f = fakeFetch(fixture('openai', 'models'));
    const a = adapter('openai', f.fn);
    const r = await a.listModels(KEY, new AbortController().signal);
    expect(f.sent.map((s) => s.url)).toEqual(['https://api.openai.com/v1/models']);
    expect(new Headers(f.sent[0]!.init.headers).get('authorization')).toBe(`Bearer ${KEY}`);
    const ids = data('openai', 'models').map((m) => String(m.id));
    const kept = r.ok ? r.models.map((m) => m.id) : [];
    expect(kept).toEqual([...kept].sort());
    for (const id of kept) expect(ids).toContain(id);
    for (const id of ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'gpt-5-mini']) if (ids.includes(id)) expect(kept).toContain(id);
    for (const id of kept) expect(id).not.toMatch(/embedding|whisper|tts|dall-e|realtime|audio|transcribe|image|moderation|davinci|babbage|gpt-3\.5/);
    expect(r).toMatchObject({ ok: true, preselected: pre(kept.map((id) => ({ id })), 'gpt-5-mini') });
    expect(a.suggestedModel).toBe('gpt-5-mini');
  });
  it('openai: the filter on a fixed list', async () => {
    const ids = ['gpt-5-mini', 'gpt-5.1', 'gpt-4o', 'gpt-4o-2024-05-13', 'gpt-4o-2024-08-06', 'gpt-4o-mini', 'gpt-4.1', 'gpt-4.1-nano', 'o3-mini', 'o4-mini', 'o1', 'o1-mini', 'o3-pro', 'gpt-4o-realtime-preview', 'gpt-4o-audio-preview', 'gpt-4o-mini-transcribe', 'gpt-4o-mini-tts', 'gpt-4o-search-preview', 'gpt-image-1', 'gpt-5-codex', 'gpt-3.5-turbo', 'gpt-4', 'gpt-4-turbo', 'text-embedding-3-small', 'whisper-1', 'tts-1', 'dall-e-3', 'omni-moderation-latest', 'davinci-002', 'chatgpt-4o-latest', 'gpt-5-chat-latest'];
    const one = fixture('openai', 'models');
    const r = await adapter('openai', fakeFetch({ ...one, body: JSON.stringify({ object: 'list', data: ids.map((id) => ({ id, object: 'model' })) }) }).fn).listModels(KEY, new AbortController().signal);
    expect(r.ok && r.models.map((m) => m.id)).toEqual(['gpt-4.1', 'gpt-4.1-nano', 'gpt-4o', 'gpt-4o-2024-08-06', 'gpt-4o-mini', 'gpt-5-mini', 'gpt-5.1', 'o1', 'o3-mini', 'o4-mini']);
  });
  it('openrouter: only models with structured_outputs, sorted by name', async () => {
    const f = fakeFetch(fixture('openrouter', 'models'));
    const a = adapter('openrouter', f.fn);
    const r = await a.listModels(KEY, new AbortController().signal);
    expect(f.sent.map((s) => s.url)).toEqual(['https://openrouter.ai/api/v1/models?supported_parameters=structured_outputs']);
    const want = byName(data('openrouter', 'models').filter((m) => (m.supported_parameters as string[]).includes('structured_outputs')).map((m) => ({ id: String(m.id), name: String(m.name) })));
    expect(want.length).toBeGreaterThan(1);
    expect(r).toEqual({ ok: true, models: want, preselected: pre(want, a.suggestedModel) });
    expect(a.suggestedModel).toBe('openai/gpt-5-mini');
  });
  it('openrouter: the filter on a fixed list', async () => {
    const list = [
      { id: 'b/two', name: 'B Two', supported_parameters: ['structured_outputs'] },
      { id: 'a/one', name: 'A One', supported_parameters: ['tools', 'structured_outputs'] },
      { id: 'c/no', name: 'C No', supported_parameters: ['response_format', 'tools'] },
      { id: 'd/none', name: 'D None' },
    ];
    const r = await adapter('openrouter', fakeFetch({ ...fixture('openrouter', 'models'), body: JSON.stringify({ data: list }) }).fn).listModels(KEY, new AbortController().signal);
    expect(r).toEqual({ ok: true, models: [{ id: 'a/one', name: 'A One' }, { id: 'b/two', name: 'B Two' }], preselected: 'a/one' });
  });
  it('without the suggested model the first one is preselected; an empty list has none', async () => {
    const one = fixture('openai', 'models');
    const body = JSON.stringify({ object: 'list', data: [{ id: 'o3-mini' }, { id: 'gpt-4o' }] });
    expect(await adapter('openai', fakeFetch({ ...one, body }).fn).listModels(KEY, new AbortController().signal)).toMatchObject({ ok: true, preselected: 'gpt-4o' });
    expect(await adapter('openai', fakeFetch({ ...one, body: '{"data":[]}' }).fn).listModels(KEY, new AbortController().signal)).toEqual({ ok: true, models: [] });
  });
  it('a failing or broken list gives an error, never throws', async () => {
    for (const p of PROVIDERS) {
      expect(await adapter(p, fakeFetch(fixture(p, 'err-401')).fn).listModels(KEY, new AbortController().signal)).toEqual({ ok: false, error: { kind: 'key', status: 401 } });
      expect(await adapter(p, fakeFetch({ reject: true }).fn).listModels(KEY, new AbortController().signal)).toEqual({ ok: false, error: { kind: 'offline' } });
      const broken = { ...fixture(p, 'err-401'), status: 200, body: 'not json' };
      expect(await adapter(p, fakeFetch(broken).fn).listModels(KEY, new AbortController().signal)).toEqual({ ok: false, error: { kind: 'provider', status: 200 } });
    }
  });
});

describe('#30 AC-14: errors', () => {
  const table: [RemoteProviderId, string, object][] = [
    ['anthropic', 'err-401', { kind: 'key', status: 401 }],
    ['anthropic', 'err-credit', { kind: 'credit', status: 400 }],
    ['anthropic', 'err-429', { kind: 'limit', status: 429, retryAfterS: 17 }],
    ['anthropic', 'err-429-reset', { kind: 'limit', status: 429, retryAfterS: 45 }],
    ['anthropic', 'err-404', { kind: 'model', status: 404 }],
    ['anthropic', 'err-529', { kind: 'provider', status: 529 }],
    ['anthropic', 'err-500', { kind: 'provider', status: 500 }],
    ['anthropic', 'stream-error', { kind: 'provider', status: 529 }],
    ['openai', 'err-401', { kind: 'key', status: 401 }],
    ['openai', 'err-quota', { kind: 'credit', status: 429 }],
    ['openai', 'err-429', { kind: 'limit', status: 429, retryAfterS: 20 }],
    ['openai', 'err-429-reset', { kind: 'limit', status: 429, retryAfterS: 360 }],
    ['openai', 'err-404', { kind: 'model', status: 404 }],
    ['openai', 'err-500', { kind: 'provider', status: 500 }],
    ['openai', 'err-503', { kind: 'provider', status: 503 }],
    ['openrouter', 'err-401', { kind: 'key', status: 401 }],
    ['openrouter', 'err-402', { kind: 'credit', status: 402 }],
    ['openrouter', 'err-429', { kind: 'limit', status: 429, retryAfterS: 9 }],
    ['openrouter', 'err-429-reset', { kind: 'limit', status: 429, retryAfterS: 60 }],
    ['openrouter', 'err-404', { kind: 'model', status: 404 }],
    ['openrouter', 'err-400-model', { kind: 'model', status: 400 }],
    ['openrouter', 'err-502', { kind: 'provider', status: 502 }],
    ['openrouter', 'stream-error', { kind: 'provider' }],
  ];
  for (const [p, name, want] of table) {
    it(`${p} ${name} -> ${JSON.stringify(want)}`, async () => {
      const { events } = await run(p, fixture(p, name));
      expect(events.filter((e) => e.type !== 'progress')).toEqual([{ type: 'error', error: want }]);
      expect(JSON.stringify(events)).not.toContain(KEY);
    });
  }
  for (const p of PROVIDERS) {
    it(`${p}: 429 with no retry-after and no reset header -> limit with no number`, async () => {
      const f = fixture(p, 'err-429');
      const headers = { 'content-type': 'application/json' };
      expect(errorOf((await run(p, { ...f, headers, body: '{"error":{"code":429,"message":"slow down"}}' })).events)).toEqual({ kind: 'limit', status: 429 });
    });
    it(`${p}: 403 (the recorded 401 with the status changed) -> key`, async () => {
      expect(errorOf((await run(p, { ...fixture(p, 'err-401'), status: 403 })).events)).toEqual({ kind: 'key', status: 403 });
    });
    it(`${p}: network failure -> offline`, async () => {
      expect((await run(p, { reject: true })).events).toEqual([{ type: 'error', error: { kind: 'offline' } }]);
    });
    it(`${p}: an unknown 4xx -> provider with status`, async () => {
      expect(errorOf((await run(p, { ...fixture(p, 'err-401'), status: 400, body: '{}' })).events)).toEqual({ kind: 'provider', status: 400 });
    });
  }
  it('openai: a mid-stream error event -> provider with its status, nothing after', async () => {
    const ok = fixture('openai', 'stream-ok');
    const { events } = await run('openai', { ...ok, body: cutOff.openai(ok.body) + '\n\n' + midStreamError.openai + '\n\n' + ok.body.slice(cutOff.openai(ok.body).length) });
    expect(events.filter((e) => e.type !== 'progress')).toEqual([{ type: 'error', error: { kind: 'provider', status: 500 } }]);
  });
  it('retry-after as an HTTP date', async () => {
    const f = fixture('openai', 'err-429');
    const headers = { 'content-type': 'application/json', 'retry-after': new Date(NOW + 30_000).toUTCString() };
    expect(errorOf((await run('openai', { ...f, headers })).events)).toEqual({ kind: 'limit', status: 429, retryAfterS: 30 });
  });
  it('missing key -> noKey; locked vault -> locked (from getKey undefined + status)', async () => {
    const store = (key: string | undefined, locked: boolean, saved: boolean) => ({
      getKey: async () => ({ ok: true as const, value: key }),
      status: async () => ({ ok: true as const, value: { providers: saved ? [{ id: 'openai', inMemory: false, saved: true }] : [], hasVault: saved, locked } }),
    });
    expect(await keyFor(store(KEY, false, true), 'openai')).toEqual({ ok: true, key: KEY });
    expect(await keyFor(store(undefined, false, false), 'openai')).toEqual({ ok: false, error: { kind: 'noKey' } });
    expect(await keyFor(store(undefined, true, true), 'openai')).toEqual({ ok: false, error: { kind: 'locked' } });
    expect(await keyFor(store(undefined, true, false), 'openai')).toEqual({ ok: false, error: { kind: 'noKey' } });
    expect(await keyFor({ getKey: async () => ({ ok: false as const, error: 'x' }), status: async () => ({ ok: false as const, error: 'x' }) }, 'openai')).toEqual({ ok: false, error: { kind: 'noKey' } });
    expect(await keyFor({ getKey: () => Promise.reject(new Error('x')), status: () => Promise.reject(new Error('x')) }, 'openai')).toEqual({ ok: false, error: { kind: 'noKey' } });
  });
});

describe('#30 AC-16: 60 s without data -> offline', () => {
  it('the limit is 60 s', () => expect(IDLE_MS).toBe(60_000));
  for (const p of PROVIDERS) {
    it(`${p}: a stream that goes quiet is aborted and ends with offline`, async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const f = fakeFetch({ hang: cutOff[p](fixture(p, 'stream-ok').body) });
      const events: AiEvent[] = [];
      let ended = false;
      void collect(adapter(p, f.fn).generate(REQ, KEY, new AbortController().signal)).then((e) => {
        events.push(...e);
        ended = true;
      });
      await vi.advanceTimersByTimeAsync(IDLE_MS - 1);
      expect(ended).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await vi.waitFor(() => expect(ended).toBe(true));
      expect(f.sent[0]!.init.signal!.aborted).toBe(true);
      expect(last(events)).toEqual({ type: 'error', error: { kind: 'offline' } });
    });
  }
  it('a server that never answers is also offline after 60 s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const fn = ((_: unknown, init: RequestInit) => new Promise((_r, reject) => init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))) as typeof fetch;
    const done = collect(adapter('openai', fn).generate(REQ, KEY, new AbortController().signal));
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    expect(await done).toEqual([{ type: 'error', error: { kind: 'offline' } }]);
  });
});

describe('#30 AC-19: OpenRouter key check', () => {
  it('GET /api/v1/key with Bearer and no credentials; 200 -> ok', async () => {
    const f = fakeFetch(fixture('openrouter', 'key-ok'));
    const a = adapter('openrouter', f.fn);
    expect(await a.checkKey!(KEY, new AbortController().signal)).toEqual({ ok: true });
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]!.url).toBe('https://openrouter.ai/api/v1/key');
    expect(f.sent[0]!.init.method).toBe('GET');
    expect(f.sent[0]!.init.credentials).toBe('omit');
    expect(new Headers(f.sent[0]!.init.headers).get('authorization')).toBe(`Bearer ${KEY}`);
  });
  it('401/403 -> key (403: the recorded 401 with the status changed)', async () => {
    for (const status of [401, 403]) expect(await adapter('openrouter', fakeFetch({ ...fixture('openrouter', 'err-401'), status }).fn).checkKey!(KEY, new AbortController().signal)).toEqual({ ok: false, error: { kind: 'key', status } });
  });
});

const sse = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`;
const chatDelta = (delta: Record<string, unknown>) => sse({ choices: [{ index: 0, delta, finish_reason: null }] });
const anthropicDelta = (delta: Record<string, unknown>) => sse({ type: 'content_block_delta', index: 0, delta });
/** What comes before the first piece of the answer, one piece of it, and the normal end, per provider. */
const opening: Record<RemoteProviderId, string> = { anthropic: sse({ type: 'content_block_start', index: 0, content_block: { type: 'text' } }), openai: '', openrouter: '' };
const written: Record<RemoteProviderId, (text: string) => string> = {
  anthropic: (text) => anthropicDelta({ type: 'text_delta', text }),
  openai: (text) => chatDelta({ content: text }),
  openrouter: (text) => chatDelta({ content: text }),
};
const chatEnd = `${sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}data: [DONE]\n\n`;
const closing: Record<RemoteProviderId, string> = { anthropic: sse({ type: 'message_delta', delta: { stop_reason: 'end_turn' } }) + sse({ type: 'message_stop' }), openai: chatEnd, openrouter: chatEnd };
/** Runs `generate` on fake timers against a body that arrives over time. */
function dripRun(p: RemoteProviderId, everyMs: number, piece: Piece, status = 200) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const f = dripFetch(everyMs, piece, status);
  const ctl = new AbortController();
  const got = { events: [] as AiEvent[], ended: false };
  void (async () => {
    for await (const e of adapter(p, f.fn).generate(REQ, KEY, ctl.signal)) got.events.push(e);
    got.ended = true;
  })();
  return { got, signals: f.signals, ctl };
}
/** Not ended just before `ms`, ended at `ms`. */
async function endsAt(got: { ended: boolean }, ms: number) {
  await vi.advanceTimersByTimeAsync(ms - 1);
  expect(got.ended, `not ended before ${ms} ms`).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await vi.advanceTimersByTimeAsync(0);
  expect(got.ended, `ended at ${ms} ms`).toBe(true);
}
const COMMENT = ': OPENROUTER PROCESSING\n\n';
const OFFLINE: AiEvent[] = [{ type: 'error', error: { kind: 'offline' } }];

describe('#291: a call that gets no answer ends', () => {
  it('#291 AC-1: openrouter, only comment lines every 15 s -> one offline error at 300 s, the request aborted', async () => {
    const { got, signals } = dripRun('openrouter', 15_000, () => COMMENT);
    await endsAt(got, 300_000);
    expect(got.events).toEqual(OFFLINE);
    expect(signals[0]!.aborted).toBe(true);
  });

  const keepAlive: [RemoteProviderId, string, string][] = [
    ['openrouter', 'an event with empty content', sse({ choices: [{ index: 0, delta: { content: '' }, finish_reason: null }] })],
    ['openai', 'a role-only event', sse({ choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] })],
    ['anthropic', 'ping', `event: ping\n${sse({ type: 'ping' })}`],
    ['openai', 'bytes with no line end', 'x'],
  ];
  for (const [p, what, piece] of keepAlive) {
    it(`#291 AC-2: ${p}, only ${what} -> the same end at 300 s`, async () => {
      const { got, signals } = dripRun(p, 15_000, () => piece);
      await endsAt(got, 300_000);
      expect(got.events).toEqual(OFFLINE);
      expect(signals[0]!.aborted).toBe(true);
    });
  }

  for (const p of PROVIDERS) {
    it(`#291 AC-3: ${p}, part of an answer then keep-alive data -> offline 300 s after the last piece, no result`, async () => {
      // The piece arrives at 60 s.
      const { got } = dripRun(p, 15_000, (n) => (n === 0 ? opening[p] + COMMENT : n === 4 ? written[p]('{"mocks":') : COMMENT));
      await endsAt(got, 360_000);
      expect(got.events).toEqual([{ type: 'progress', chars: 9 }, ...OFFLINE]);
    });
  }

  for (const p of PROVIDERS) {
    it(`#291 AC-4: ${p}, one piece of the answer every 290 s for over 15 minutes -> the full result`, async () => {
      const text = JSON.stringify(ANSWER);
      const parts = [0, 1, 2, 3, 4].map((i) => text.slice(i * 9, i === 4 ? undefined : i * 9 + 9));
      expect(parts.join('')).toBe(text);
      const { got, signals } = dripRun(p, 10_000, (n) => {
        if (n <= 116) return n % 29 === 0 ? (n === 0 ? opening[p] : '') + written[p](parts[n / 29]!) : COMMENT;
        return n === 117 ? closing[p] : null;
      });
      await vi.advanceTimersByTimeAsync(1_160_000);
      expect(got.ended).toBe(false);
      expect(signals[0]!.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(last(got.events)).toEqual({ type: 'result', value: ANSWER });
    });
  }

  it('#291 AC-5: openrouter, reasoning every 30 s for over 10 minutes then the answer -> the full result, no progress for reasoning', async () => {
    const { got } = dripRun('openrouter', 30_000, (n) => {
      if (n <= 20) return chatDelta({ content: '', reasoning: 'hmm' });
      if (n === 21) return written.openrouter(JSON.stringify(ANSWER)) + closing.openrouter;
      return null;
    });
    await vi.advanceTimersByTimeAsync(600_000);
    expect(got).toEqual({ events: [], ended: false });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(got.events).toEqual([{ type: 'progress', chars: JSON.stringify(ANSWER).length }, { type: 'result', value: ANSWER }]);
  });
  const thinking: [RemoteProviderId, string, string][] = [
    ['openrouter', 'reasoning_content', chatDelta({ reasoning_content: 'hmm' })],
    ['openrouter', 'reasoning_details', chatDelta({ reasoning_details: [{ type: 'reasoning.encrypted', data: 'x' }] })],
    ['openai', 'refusal', chatDelta({ refusal: 'No' })],
    ['anthropic', 'thinking_delta', anthropicDelta({ type: 'thinking_delta', thinking: 'hmm' })],
  ];
  for (const [p, field, piece] of thinking) {
    it(`#291 AC-5: ${p}, ${field} counts as the model writing`, async () => {
      const { got, ctl } = dripRun(p, 30_000, () => piece);
      await vi.advanceTimersByTimeAsync(900_000);
      expect(got).toEqual({ events: [], ended: false });
      ctl.abort();
    });
  }

  const failures: [number, AiEvent][] = [
    [429, { type: 'error', error: { kind: 'limit', status: 429 } }],
    [500, { type: 'error', error: { kind: 'provider', status: 500 } }],
  ];
  for (const [status, event] of failures) {
    it(`#291 AC-6: an HTTP ${status} body that drips without end -> the error for the status at 300 s`, async () => {
      const { got, signals } = dripRun('openrouter', 15_000, () => 'x', status);
      await endsAt(got, 300_000);
      expect(got.events).toEqual([event]);
      expect(signals[0]!.aborted).toBe(true);
    });
  }

  it('#291 AC-10: Stop while only keep-alive data arrives ends at once, with no event and no timer left', async () => {
    const { got, signals, ctl } = dripRun('openrouter', 15_000, () => COMMENT);
    await vi.advanceTimersByTimeAsync(100_000);
    ctl.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(got).toEqual({ events: [], ended: true });
    expect(signals[0]!.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('#291 AC-10: no timer is left after a result or an error', async () => {
    const ok = dripRun('openai', 1000, (n) => (n === 0 ? written.openai(JSON.stringify(ANSWER)) + closing.openai : null));
    await vi.advanceTimersByTimeAsync(1000);
    expect(last(ok.got.events)).toEqual({ type: 'result', value: ANSWER });
    expect(vi.getTimerCount()).toBe(0);
    const failed = dripRun('openai', 15_000, () => COMMENT);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(failed.got.events).toEqual(OFFLINE);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('#291 AC-11: anthropic, thinking that is not shown, each new content block counts as the model writing', async () => {
    const start = (index: number, type: string) => sse({ type: 'content_block_start', index, content_block: { type } });
    // Thinking starts at 250 s, the text block at 500 s and its text at 750 s, with only pings between.
    const answer = anthropicDelta({ type: 'text_delta', text: JSON.stringify(ANSWER) }).replace('"index":0', '"index":1') + closing.anthropic;
    const at: Record<number, string> = { 10: start(0, 'thinking'), 20: start(1, 'text'), 30: answer };
    const { got } = dripRun('anthropic', 25_000, (n) => (n <= 30 ? (at[n] ?? `event: ping\n${sse({ type: 'ping' })}`) : null));
    await vi.advanceTimersByTimeAsync(750_000);
    expect(last(got.events)).toEqual({ type: 'result', value: ANSWER });
  });

  const whole = JSON.stringify(ANSWER);
  const after: [string, Record<RemoteProviderId, string | undefined>][] = [
    ['silent', { anthropic: undefined, openai: undefined, openrouter: undefined }],
    ['sending keep-alive data', { anthropic: `event: ping\n${sse({ type: 'ping' })}`, openai: COMMENT, openrouter: COMMENT }],
  ];
  for (const p of PROVIDERS) {
    for (const [what, keep] of after) {
      it(`#291 AC-12: ${p}, answer and end marker, the connection stays open ${what} -> the full result at once`, async () => {
        const { got, signals } = dripRun(p, 15_000, (n) => (n === 0 ? opening[p] + written[p](whole) + closing[p] : keep[p]));
        await vi.advanceTimersByTimeAsync(0);
        expect(got).toEqual({ events: [{ type: 'progress', chars: whole.length }, { type: 'result', value: ANSWER }], ended: true });
        expect(signals[0]!.aborted).toBe(true);
        expect(vi.getTimerCount()).toBe(0);
      });
    }
    it(`#291 AC-12: ${p}, a cut-off answer and end marker on an open connection -> output at once`, async () => {
      const end = closing[p].replace('"end_turn"', '"max_tokens"').replace('"stop"', '"length"');
      const { got, signals } = dripRun(p, 15_000, (n) => (n === 0 ? opening[p] + written[p]('{"mocks":') + end : undefined));
      await vi.advanceTimersByTimeAsync(0);
      expect(got).toEqual({ events: [{ type: 'progress', chars: 9 }, { type: 'error', error: { kind: 'output' } }], ended: true });
      expect(signals[0]!.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    });
  }
});
