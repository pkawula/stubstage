import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { instructionsTokens, outputSchema, buildPrompt, dealSlots, SCENARIO_SYSTEM, standInMock, standInPayload, type Kind, type PendingPack, type RunInput, type SlotState } from '@stubstage/core/ai-scenarios';
import { buildAiPayload } from '@stubstage/core/ai-payload';
import { exportText } from '@stubstage/core/format';
import { AI_PORT, serveAiPort, type AiPort } from './ai-port';
import { discardPending, parsePending, readPending, savePending } from './ai-pending';
import { startRun } from './ai-run';
import { defaultForm, endpointOf, formView, progressView, withSlot, type RunForm } from './ai-run-view';
import { fakeAdapter, type FakeStep } from './ai/fake';
import type { AiAdapter, AiProviderId, GenerateRequest } from './ai/types';
import type { LocalArea } from './off';
import { AI_PENDING_KEY } from './keys';
import { ENDPOINTS, loadFixtures, type ScenarioFixture } from './ai-scenario-fixtures';
import { previewView } from './ai-preview-view';
import { en } from './text/en';

// #34b: the AI tab's form, progress, port run and pending pack, with a fake provider behind the real worker port (AC-17).

const OWN = { id: 'ext-id', url: 'chrome-extension://ext-id/sidepanel.html' };
const fixtures = loadFixtures();
const named = (file: string): ScenarioFixture => fixtures.find((f) => f.file === file)!.fixture;
const users = ENDPOINTS.users!;
const feed = ENDPOINTS.feed!;
const all = Object.values(ENDPOINTS);

function storage(initial: Record<string, unknown> = {}, over: Partial<LocalArea> = {}) {
  const data = new Map(Object.entries(initial));
  const area: LocalArea = { get: async (k) => (data.has(k) ? { [k]: structuredClone(data.get(k)) } : {}), set: async (items) => void Object.entries(items).forEach(([k, v]) => data.set(k, structuredClone(v))), ...over };
  return { area, data };
}

/** A page end and the worker end of one port, wired in memory; the worker end is served by the real `serveAiPort`. */
function link(adapters: Record<string, AiAdapter>, chosen: AiProviderId | undefined = 'ollama') {
  let connections = 0;
  const connect = (): AiPort => {
    connections++;
    const toWorker: ((m: unknown) => void)[] = [];
    const toPage: ((m: unknown) => void)[] = [];
    const discW: (() => void)[] = [];
    const discP: (() => void)[] = [];
    let open = true;
    const end = (fromPage: boolean) => {
      if (!open) return;
      open = false;
      (fromPage ? discW : discP).forEach((cb) => queueMicrotask(cb));
    };
    const worker: AiPort = {
      name: AI_PORT,
      sender: OWN,
      postMessage: (m) => void (open && toPage.forEach((cb) => queueMicrotask(() => cb(structuredClone(m))))),
      disconnect: () => end(false),
      onMessage: { addListener: (cb) => void toWorker.push(cb) },
      onDisconnect: { addListener: (cb) => void discW.push(cb) },
    };
    serveAiPort(worker, {
      id: OWN.id,
      base: 'chrome-extension://ext-id/',
      adapters: adapters as never,
      keys: { getKey: async () => ({ ok: true, value: undefined }), status: async () => ({ ok: true, value: { providers: [], locked: false } }) } as never,
      hasAccess: async () => true,
      chosen: async () => chosen,
    });
    return {
      name: AI_PORT,
      postMessage: (m) => void (open && toWorker.forEach((cb) => queueMicrotask(() => cb(structuredClone(m))))),
      disconnect: () => end(true),
      onMessage: { addListener: (cb) => void toPage.push(cb) },
      onDisconnect: { addListener: (cb) => void discP.push(cb) },
    };
  };
  return { connect, get connections() { return connections; } };
}

/** The fake provider replaying a fixture's replies (the last repeats), or given steps. */
function provider(steps: FakeStep[] | ScenarioFixture) {
  const list: FakeStep[] = Array.isArray(steps) ? steps : steps.replies.map((reply) => ({ reply }));
  const seen: GenerateRequest[] = [];
  let i = 0;
  const adapter = fakeAdapter('ollama', () => list[Math.min(i++, list.length - 1)], (r) => void seen.push(r));
  return { adapters: { ollama: adapter } as Record<string, AiAdapter>, seen };
}

function input(fx: ScenarioFixture, over: Partial<RunInput> = {}): RunInput {
  const endpoint = ENDPOINTS[fx.endpoint]!;
  return { endpoint, kinds: fx.kinds, count: fx.count, model: fx.model, provider: 'ollama', site: 'localhost', apiName: 'fixture', payloadText: standInPayload(endpoint).text, text: en.check, words: en.scenarioCheck, ...over };
}

describe('AC-2, AC-3: the form', () => {
  const form = (over: Partial<RunForm> = {}): RunForm => ({ ...defaultForm(), ...over });
  it('lists endpoints in file order as METHOD /path/:param, From <file>, default kinds and 6', () => {
    const v = formView(all, form(), 'ready', 'orders.yaml');
    expect(v.endpoints.map((e) => e.label)).toEqual(['GET /api/users/:id', 'GET /api/feed', 'POST /api/events']);
    expect(v.from).toBe('From orders.yaml');
    expect(v.selected).toBe('GET /api/users/:id');
    expect(v.kinds.filter((k) => k.checked).map((k) => k.kind)).toEqual(['normal', 'missing', 'edge', 'error']);
    expect(v.kinds.map((k) => k.label)).toEqual(['Normal reply', 'Missing data', 'Edge values', 'Errors', 'Slow reply', 'Good, bad, then good', 'Streams']);
    expect(defaultForm().count).toBe('6');
    expect(v.canCheck).toBe(true);
  });
  it('Streams only on an endpoint with a stream response, else disabled with "Stream endpoints only"', () => {
    const s = formView(all, form({ endpoint: 'GET /api/users/:id' }), 'ready', 'f').kinds.find((k) => k.kind === 'stream')!;
    expect(s).toMatchObject({ disabled: true, checked: false, reason: 'Stream endpoints only' });
    expect(formView(all, form({ endpoint: 'GET /api/feed', kinds: ['stream'] }), 'ready', 'f').kinds.find((k) => k.kind === 'stream')).toMatchObject({ disabled: false, checked: true });
  });
  it('a kind whose status rule has no listed status is disabled with a reason and never written', () => {
    // feed lists only a 200 stream: no error status, no bad cue
    const v = formView(all, form({ endpoint: 'GET /api/feed', kinds: ['normal', 'error', 'goodBadGood', 'stream'] }), 'ready', 'f');
    const by = (k: Kind) => v.kinds.find((x) => x.kind === k)!;
    expect(by('error')).toMatchObject({ disabled: true, checked: false, reason: 'No listed status fits' });
    expect(by('goodBadGood')).toMatchObject({ disabled: true, checked: false });
    expect(v.chosen).toEqual(['stream']);
  });
  it('stream-only endpoint: plain kinds disabled with a reason, only those ticked -> nothing chosen and a clear message', () => {
    const v = formView(all, form({ endpoint: 'GET /api/feed', kinds: ['normal', 'missing', 'edge', 'slow', 'goodBadGood'] }), 'ready', 'f');
    for (const k of ['normal', 'missing', 'edge', 'slow', 'goodBadGood'] as const) expect(v.kinds.find((x) => x.kind === k)).toMatchObject({ disabled: true, checked: false, reason: 'Needs a JSON reply; this endpoint only streams' });
    expect(v.chosen).toEqual([]);
    expect(v).toMatchObject({ canCheck: false, reason: 'None of the ticked kinds fit this endpoint. Tick another kind.' });
    const u = formView(all, form({ endpoint: 'GET /api/users/:id' }), 'ready', 'f');
    expect(u.kinds.find((x) => x.kind === 'normal')).toMatchObject({ disabled: false });
  });
  it('no kind, or a count outside 1..12 or not whole: the button is off with the reason; connection not ready too', () => {
    expect(formView(all, form({ kinds: [] }), 'ready', 'f')).toMatchObject({ canCheck: false, reason: 'Tick at least one kind.' });
    for (const count of ['0', '13', '2.5', '', 'x', '-1', '1e1']) {
      const v = formView(all, form({ count }), 'ready', 'f');
      expect(v, count).toMatchObject({ canCheck: false, countError: 'Use a whole number from 1 to 12.', count: undefined });
    }
    for (const count of ['1', '12', ' 7 ']) expect(formView(all, form({ count }), 'ready', 'f').canCheck, count).toBe(true);
    for (const c of ['needsKey', 'locked', 'needsAccess'] as const) expect(formView(all, form(), c, 'f')).toMatchObject({ canCheck: false, reason: en.ai.gen.notReady });
  });
  it('a replaced API file that no longer lists the pick falls back to the first endpoint', () => {
    expect(endpointOf(all, form({ endpoint: 'DELETE /gone' }))).toBe(all[0]);
    expect(endpointOf([], form())).toBeUndefined();
    expect(formView([], form(), 'ready', 'f').canCheck).toBe(false);
  });
});

describe('AC-4: what the preview shows', () => {
  it('the stand-in holds only method, path and one cue per listed status: no values, no example option data', () => {
    const b = buildAiPayload({ mock: standInMock(users), endpoints: [users] }, { examples: false, leftOut: [] });
    expect(b.payload).toMatchObject({ method: 'GET', path: '/api/users/:id' });
    expect(b.payload.cues.map((c) => c.status)).toEqual([200, 404]);
    expect(b.removed).toBe(0);
    expect(en.ai.gen.removedBy(b.removedBy)).toBe('Nothing removed');
  });
  it('removed counts by kind: "3 headers, 1 cookie, 1 value that looks like a token"', () => {
    expect(en.ai.gen.removedBy({ headers: 3, cookies: 1, tokens: 1, other: 0 })).toBe('3 headers, 1 cookie, 1 value that looks like a token');
    expect(en.ai.gen.removedBy({ headers: 1, cookies: 2, tokens: 2, other: 3 })).toBe('1 header, 2 cookies, 2 values that look like a token, 3 other details');
  });
  it('"About N tokens with instructions": N = ceil(UTF-8 bytes of system + prompt + schema / 4) of the first call', async () => {
    const fx = named('users-default.json');
    const p = provider(fx);
    const slots = dealSlots(fx.kinds, fx.count);
    const text = standInPayload(users).text;
    const n = instructionsTokens(SCENARIO_SYSTEM, buildPrompt(text, slots), outputSchema());
    await startRun(input(fx), { connect: link(p.adapters).connect, area: storage().area, provider: 'ollama' }).done;
    const first = p.seen[0]!;
    expect(n).toBe(Math.ceil(Buffer.byteLength(`${first.system}\n${first.prompt}\n${JSON.stringify(first.schema, null, 2)}`) / 4));
    expect(en.ai.gen.tokensWith(n)).toBe(`About ${n.toLocaleString('en-US')} tokens with instructions`);
  });
});

describe('AC-4: the preview view of a run', () => {
  const b = buildAiPayload({ mock: standInMock(users), endpoints: [users] }, { examples: false, leftOut: [] });
  it('a run: removed by kind and the estimate with instructions; #33 wording is unchanged without a run', () => {
    const v = previewView(b, { kind: 'ready' }, { host: 'shop.test' }, 'Ollama', { instructionsTokens: 1234 });
    expect([v.removed, v.tokens]).toEqual(['Nothing removed', 'About 1,234 tokens with instructions']);
    const plain = previewView(b, { kind: 'ready' }, { host: 'shop.test' }, 'Ollama');
    expect([plain.removed, plain.tokens]).toEqual(['0 removed (headers, cookies, tokens)', `About ${b.tokenEstimate} tokens`]);
  });
});

describe('AC-11: progress', () => {
  it('title, bar, "k of N checked · model", one row per reached slot with its chip, "N more" for the rest', () => {
    const states: SlotState[] = [
      { slot: 0, kind: 'normal', state: 'kept', tries: 1, broken: false, name: 'Normal order' },
      { slot: 1, kind: 'missing', state: 'kept', tries: 1, broken: true, name: 'Status is missing' },
      { slot: 2, kind: 'edge', state: 'dropped', failure: { field: 'total', rule: 'type', message: 'must be a number' }, name: 'Huge total' },
      { slot: 3, kind: 'error', state: 'checking', tries: 2, failure: { field: 'total', rule: 'type', message: 'must be a number' } },
    ];
    const v = progressView(6, states, 'Claude Sonnet 5.5');
    expect(v.title).toBe('Writing 6 scenarios');
    expect(v.percent).toBe(50);
    expect(v.label).toBe('3 of 6 checked · Claude Sonnet 5.5');
    expect(v.rows.map((r) => [r.name, r.chip.text, r.note])).toEqual([
      ['Normal order', 'Matches API', undefined],
      ['Status is missing', 'Breaks on purpose', undefined],
      ['Huge total', 'Dropped', undefined],
      ['Errors', 'Checking', 'Try 2 of 3: total must be a number'],
    ]);
    expect(v.more).toBe('2 more');
    expect(v.announce).toBe('Errors: Checking');
    expect(progressView(1, [], 'm')).toMatchObject({ title: 'Writing 1 scenario', percent: 0, more: '1 more', announce: '' });
  });
  it('withSlot keeps the latest state of each slot', () => {
    const a: SlotState = { slot: 0, kind: 'normal', state: 'checking', tries: 2 };
    const b: SlotState = { slot: 0, kind: 'normal', state: 'kept', tries: 2, broken: false, name: 'x' };
    expect(withSlot([a], b)).toEqual([b]);
  });
});

describe('AC-12, AC-13, AC-14, AC-17: a run through the worker port with a fake provider', () => {
  it('replays the recorded fixture: every call goes through the port to the chosen provider, the pack is kept, nothing else is written', async () => {
    const fx = named('users-default.json');
    const p = provider(fx);
    const { area, data } = storage();
    const slots: SlotState[] = [];
    const h = startRun(input(fx), { connect: link(p.adapters).connect, area, provider: 'ollama', onSlot: (s) => slots.push(s) });
    const out = await h.done;
    expect(out.kind).toBe('pending');
    expect([...data.keys()]).toEqual([AI_PENDING_KEY]);
    const pack = data.get(AI_PENDING_KEY) as PendingPack;
    expect(pack).toMatchObject({ v: 1, provider: 'ollama', model: fx.model, site: 'localhost', endpoint: 'GET /api/users/:id', apiName: 'fixture' });
    expect(pack.promptHash).toMatch(/^[0-9a-f]{64}$/);
    expect(Number.isInteger(pack.seed) && pack.seed >= 0 && pack.seed <= 2 ** 31 - 1).toBe(true);
    expect(pack.scenarios.length + pack.dropped.length).toBe(fx.count);
    expect(slots.at(-1)).toBeDefined();
    // the seed and the model went through the port
    expect(p.seen[0]).toMatchObject({ model: fx.model, seed: pack.seed });
    expect(p.seen.length).toBeLessThanOrEqual(1 + 2 * fx.count);
    expect(parsePending(data.get(AI_PENDING_KEY))).toBeDefined();
  });

  it('retries after a broken answer (400 for missing) and keeps the second try', async () => {
    const fx = named('made-missing-400-then-ok.json');
    const p = provider(fx);
    const { area, data } = storage();
    const out = await startRun(input(fx), { connect: link(p.adapters).connect, area, provider: 'ollama' }).done;
    expect(out.kind).toBe('pending');
    expect(p.seen).toHaveLength(2);
    const pack = data.get(AI_PENDING_KEY) as PendingPack;
    expect(pack.scenarios.map((s) => s.tries)).toEqual([2]);
  });

  it('a run where everything is dropped still keeps a pack: 0 ready, N dropped', async () => {
    const fx = named('made-missing-400.json');
    const p = provider(fx);
    const { area, data } = storage();
    const out = await startRun(input(fx), { connect: link(p.adapters).connect, area, provider: 'ollama' }).done;
    expect(out.kind).toBe('pending');
    const pack = data.get(AI_PENDING_KEY) as PendingPack;
    expect([pack.scenarios.length, pack.dropped.length]).toEqual([0, 1]);
  });

  it('Stop cancels the call in flight through the port: nothing later is used; none kept -> back to the form, nothing stored', async () => {
    const fx = named('users-default.json');
    const p = provider([{ hang: true }]);
    const { area, data } = storage();
    const l = link(p.adapters);
    const h = startRun(input(fx), { connect: l.connect, area, provider: 'ollama' });
    await vi.waitFor(() => expect(p.seen).toHaveLength(1));
    h.stop();
    expect(await h.done).toEqual({ kind: 'form' });
    expect(data.size).toBe(0);
    expect(l.connections).toBe(1);
  });

  it('Stop after some scenarios were kept: they go to the pending pack', async () => {
    // two slots; the first answer fails slot 1 once, so a retry call is in flight (hangs) while slot 0 is already kept
    const fx = named('users-default.json');
    const first = fx.replies[0]!;
    const all = fx.replies.flatMap((r) => r.scenarios as Record<string, unknown>[]);
    // slot 0: the normal answer the recorded run kept (its last answer for slot 0); slot 1 without a name, so it is retried
    const kept0 = all.filter((s) => s.slot === 0).at(-1)!;
    const slot1 = all.find((s) => s.slot === 1)!;
    const bad = { ...first, scenarios: [kept0, { ...slot1, name: '' }] };
    const p = provider([{ reply: bad }, { hang: true }]);
    const { area, data } = storage();
    const h = startRun(input(fx, { count: 2, kinds: ['normal', 'missing'] }), { connect: link(p.adapters).connect, area, provider: 'ollama' });
    await vi.waitFor(() => expect(p.seen).toHaveLength(2));
    h.stop();
    expect((await h.done).kind).toBe('pending');
    const pack = data.get(AI_PENDING_KEY) as PendingPack;
    expect(pack.scenarios.map((s) => s.kind)).toEqual(['normal']);
  });

  it('an AI error with none kept: back to the form with the error, nothing stored', async () => {
    const fx = named('users-default.json');
    const p = provider([{ error: { kind: 'limit', retryAfterS: 20 } }]);
    const { area, data } = storage();
    const out = await startRun(input(fx), { connect: link(p.adapters).connect, area, provider: 'ollama' }).done;
    expect(out).toEqual({ kind: 'form', error: { kind: 'limit', retryAfterS: 20 } });
    expect(data.size).toBe(0);
  });

  it('only the chosen provider is called: another one gets noAccess from the worker, nothing stored', async () => {
    const fx = named('users-default.json');
    const p = provider(fx);
    const { area, data } = storage();
    const out = await startRun(input(fx), { connect: link(p.adapters, 'openai').connect, area, provider: 'ollama' }).done;
    expect(out).toEqual({ kind: 'form', error: { kind: 'noAccess' } });
    expect(p.seen).toHaveLength(0);
    expect(data.size).toBe(0);
  });

  it('savePending writes nothing when keep() turns false while it waits for the lock', async () => {
    const { area, data } = storage();
    let ok = true;
    const slow = { ...area, get: async (k: string) => { ok = false; return area.get(k); } };
    expect(await savePending(slow, { v: 1 } as unknown as PendingPack, () => ok)).toBe('failed');
    expect(data.size).toBe(0);
  });

  it('closing the panel mid-run (dispose) cancels and stores nothing', async () => {
    const fx = named('users-default.json');
    const p = provider([{ hang: true }]);
    const { area, data } = storage();
    const h = startRun(input(fx), { connect: link(p.adapters).connect, area, provider: 'ollama' });
    await vi.waitFor(() => expect(p.seen).toHaveLength(1));
    h.dispose();
    expect(await h.done).toEqual({ kind: 'closed' });
    expect(data.size).toBe(0);
  });

  it('one pending pack at a time: a second pack is not written and the first stays', async () => {
    const fx = named('users-default.json');
    const old = (await (async () => {
      const s = storage();
      await startRun(input(fx), { connect: link(provider(fx).adapters).connect, area: s.area, provider: 'ollama' }).done;
      return s.data.get(AI_PENDING_KEY);
    })()) as PendingPack;
    const { area, data } = storage({ [AI_PENDING_KEY]: old });
    const out = await startRun(input(fx), { connect: link(provider(fx).adapters).connect, area, provider: 'ollama' }).done;
    expect(out).toEqual({ kind: 'form', keep: 'exists' });
    expect(data.get(AI_PENDING_KEY)).toEqual(old);
  });

  it('a save that fails is reported, not lost silently', async () => {
    const fx = named('users-default.json');
    const { area } = storage({}, { set: () => Promise.reject(new Error('quota')) });
    expect(await startRun(input(fx), { connect: link(provider(fx).adapters).connect, area, provider: 'ollama' }).done).toEqual({ kind: 'form', keep: 'failed' });
  });

  it('SSE stream run on a stream endpoint: the recorded fixture goes through the same path', async () => {
    const fx = named('made-sse-ok.json');
    const p = provider(fx);
    const { area, data } = storage();
    expect((await startRun(input(fx), { connect: link(p.adapters).connect, area, provider: 'ollama' }).done).kind).toBe('pending');
    const pack = data.get(AI_PENDING_KEY) as PendingPack;
    expect(pack.scenarios[0]!.mock.sequence?.cues[0]).toMatchObject({ type: 'stream', kind: 'eventsource' });
    expect(feed).toBeDefined();
  });
});

describe('AC-13: the pending pack is kept apart', () => {
  it('reads, saves once, discards; broken or newer data is no pack', async () => {
    const fx = named('users-default.json');
    const s = storage();
    await startRun(input(fx), { connect: link(provider(fx).adapters).connect, area: s.area, provider: 'ollama' }).done;
    const pack = s.data.get(AI_PENDING_KEY) as PendingPack;
    expect(await readPending(s.area)).toEqual(pack);
    expect(await savePending(s.area, pack)).toBe('exists');
    expect(parsePending({ ...pack, v: 2 })).toBeUndefined();
    expect(parsePending({ ...pack, scenarios: 'x' })).toBeUndefined();
    expect(parsePending('junk')).toBeUndefined();
    const remove = vi.fn(async (k: string) => void s.data.delete(k));
    expect(await discardPending({ remove })).toBe(true);
    expect(await readPending(s.area)).toBeUndefined();
    expect(await discardPending({ remove: () => Promise.reject(new Error('x')) })).toBe(false);
    expect(await readPending({ get: () => Promise.reject(new Error('x')) })).toBeUndefined();
    expect(await savePending({ get: () => Promise.reject(new Error('x')), set: async () => {} }, pack)).toBe('failed');
  });
  it('is saved under a Web Lock', async () => {
    const names: string[] = [];
    const real = globalThis.navigator;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: { request: (name: string, fn: () => Promise<unknown>) => (names.push(name), fn()) } } });
    try {
      const fx = named('users-default.json');
      await startRun(input(fx), { connect: link(provider(fx).adapters).connect, area: storage().area, provider: 'ollama' }).done;
    } finally {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: real });
    }
    expect(names).toEqual(['stubstage-ai-pending']);
  });
  it('is never exported and never read by the bridge, the page script or the worker', () => {
    expect(exportText({ version: 1, mocks: [], scenes: [] })).not.toContain('ai-pending');
    const src = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
    for (const f of ['../entrypoints/bridge.content.ts', '../entrypoints/page.content.ts', '../entrypoints/background.ts', './store.ts', './net-sync.ts']) {
      expect(src(f), f).not.toMatch(/AI_PENDING_KEY|ai-pending/);
    }
    expect(src('./keys.ts')).toContain("'stubstage:ai-pending'");
  });
});

describe('the port accepts a seed, only a whole number in range (provenance, 34a AC-14)', () => {
  it('rejects a bad seed, accepts none', async () => {
    const { parseAsk } = await import('./ai-port');
    const base = { model: 'm', system: 's', prompt: 'p', schema: {}, schemaName: 'x' };
    const ask = (seed: unknown) => parseAsk({ type: 'generate', provider: 'ollama', request: { ...base, ...(seed === undefined ? {} : { seed }) } });
    expect(ask(undefined)).toBeDefined();
    expect(ask(0)).toBeDefined();
    expect(ask(2 ** 31 - 1)).toBeDefined();
    for (const bad of [-1, 2 ** 31, 1.5, '7', null, NaN]) expect(ask(bad), String(bad)).toBeUndefined();
  });
});
