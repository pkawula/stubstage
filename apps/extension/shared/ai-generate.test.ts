import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { instructionsTokens, openSlots, outputSchema, buildPrompt, dealSlots, SCENARIO_SYSTEM, standInMock, standInPayload, type Kind, type PendingPack, type RunInput, type SlotState } from '@stubstage/core/ai-scenarios';
import { buildAiPayload } from '@stubstage/core/ai-payload';
import { exportText } from '@stubstage/core/format';
import { dripFetch } from './ai-drip-fixtures';
import { openrouter } from './ai/chat';
import { AI_PORT, serveAiPort, type AiPort } from './ai-port';
import { discardPending, parsePending, readPending, savePending, updatePending } from './ai-pending';
import { startRun } from './ai-run';
import { defaultForm, endpointOf, failReason, formView, progressView, withSlot, type RunForm } from './ai-run-view';
import { retryView, reviewView } from './ai-review-view';
import { fakeAdapter, type FakeStep } from './ai/fake';
import type { AiAdapter, AiProviderId, GenerateRequest } from './ai/types';
import type { LocalArea } from './off';
import { AI_PENDING_KEY } from './keys';
import { answersOf, ENDPOINTS, loadFixtures, stepsOf, type ScenarioFixture } from './ai-scenario-fixtures';
import { previewView } from './ai-preview-view';
import { text as ui } from './text/text';
import { checkText, removedBy, scenarioWords } from './text/compose';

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
function link(adapters: Record<string, AiAdapter>, chosen: AiProviderId | undefined = 'ollama', key?: string) {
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
      keys: { getKey: async () => ({ ok: true, value: key }), status: async () => ({ ok: true, value: { providers: [], locked: false } }) } as never,
      hasAccess: async () => true,
      chosen: async () => chosen,
      keepAlive: () => {},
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
  const list: FakeStep[] = Array.isArray(steps) ? steps : stepsOf(steps);
  const seen: GenerateRequest[] = [];
  let i = 0;
  const adapter = fakeAdapter('ollama', () => list[Math.min(i++, list.length - 1)], (r) => void seen.push(r));
  return { adapters: { ollama: adapter } as Record<string, AiAdapter>, seen };
}

function input(fx: ScenarioFixture, over: Partial<RunInput> = {}): RunInput {
  const endpoint = ENDPOINTS[fx.endpoint]!;
  return { endpoint, kinds: fx.kinds, count: fx.count, model: fx.model, provider: 'ollama', site: 'localhost', apiName: 'fixture', payloadText: standInPayload(endpoint).text, text: checkText, words: scenarioWords, ...over };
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
    for (const c of ['needsKey', 'locked', 'needsAccess'] as const) expect(formView(all, form(), c, 'f')).toMatchObject({ canCheck: false, reason: ui.ai.gen.notReady });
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
    expect(removedBy(b.removedBy)).toBe('Nothing removed');
  });
  it('removed counts by kind: "3 headers, 1 cookie, 1 value that looks like a token"', () => {
    expect(removedBy({ headers: 3, cookies: 1, tokens: 1, other: 0 })).toBe('3 headers, 1 cookie, 1 value that looks like a token');
    expect(removedBy({ headers: 1, cookies: 2, tokens: 2, other: 3 })).toBe('1 header, 2 cookies, 2 values that look like a token, 3 other details');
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
    expect(ui.ai.gen.tokensWith({ n })).toBe(`About ${n.toLocaleString('en-US')} tokens with instructions`);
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
    const all = answersOf(fx).flatMap((r) => r.scenarios as Record<string, unknown>[]);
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
  it('gh-121 AC-9: without Web Locks, two saves at once into an empty slot: one saved, one exists, the saved pack stays', async () => {
    const real = globalThis.navigator;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
    try {
      const fx = named('users-default.json');
      const s = storage();
      await startRun(input(fx), { connect: link(provider(fx).adapters).connect, area: s.area, provider: 'ollama' }).done;
      const pack = s.data.get(AI_PENDING_KEY) as PendingPack;
      const other: PendingPack = { ...pack, packId: `${pack.packId}-other` };
      const { area, data } = storage();
      const out = await Promise.all([savePending(area, pack), savePending(area, other)]);
      expect([...out].sort()).toEqual(['exists', 'saved']);
      expect(data.get(AI_PENDING_KEY)).toEqual(out[0] === 'saved' ? pack : other);
    } finally {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: real });
    }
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

// --- #109: a provider error does not end the whole run ---

const go = (fx: ScenarioFixture, p: ReturnType<typeof provider>, area: LocalArea, over: Partial<RunInput> = {}, more: Partial<Parameters<typeof startRun>[1]> = {}) =>
  startRun(input(fx, over), { connect: link(p.adapters).connect, area, provider: 'ollama', ...more });
const packOf = (data: Map<string, unknown>) => data.get(AI_PENDING_KEY) as PendingPack;

describe('#109 AC-1, AC-3, AC-16: slot errors through the worker port', () => {
  it('batch `output` then recovery: every slot is kept on its retry', async () => {
    const fx = named('made-batch-output-then-ok.json');
    const p = provider(stepsOf(fx));
    const { area, data } = storage();
    const out = await go(fx, p, area).done;
    expect(out.kind).toBe('pending');
    expect(p.seen).toHaveLength(3);
    expect(packOf(data).scenarios.map((s) => [s.id, s.tries])).toEqual([['s1', 2], ['s2', 2]]);
    expect(packOf(data).failed).toBeUndefined();
    expect(p.seen[1]!.prompt).not.toContain('<failure>');
    expect(p.seen[1]!.system).toBe(p.seen[0]!.system);
  });
  it('`provider` 500 mid-run: the slot ends failed, the kept one stays, the pack is kept with no error box', async () => {
    const fx = named('made-provider-500-mid-run.json');
    const { area, data } = storage();
    const out = await go(fx, provider(stepsOf(fx)), area).done;
    expect(out).toMatchObject({ kind: 'pending' });
    expect(out).not.toHaveProperty('error');
    expect(packOf(data).scenarios.map((s) => s.id)).toEqual(['s1']);
    expect(packOf(data).failed).toEqual([{ slot: 1, kind: 'error', reason: 'provider' }]);
  });
  it('a slot failing 3x on `output` ends failed, calls <= groups + 2N', async () => {
    const fx = named('made-output-three-times.json');
    const p = provider(stepsOf(fx));
    const { area, data } = storage();
    expect((await go(fx, p, area).done).kind).toBe('pending');
    expect(p.seen).toHaveLength(5);
    expect(packOf(data)).toMatchObject({ scenarios: [], dropped: [], failed: [{ slot: 0, reason: 'output' }, { slot: 1, reason: 'output' }] });
  });
});

describe('#109 AC-4, AC-8, AC-16: a run error', () => {
  it('`limit` after 2 kept: the pack is kept with the error, the rest ends failed with `limit`, no more calls', async () => {
    const fx = named('made-limit-after-two-kept.json');
    const p = provider(stepsOf(fx));
    const { area, data } = storage();
    const out = await go(fx, p, area).done;
    expect(out).toMatchObject({ kind: 'pending', error: { kind: 'limit', retryAfterS: 20 } });
    expect(p.seen).toHaveLength(2);
    expect(packOf(data).scenarios.map((s) => s.id)).toEqual(['s1', 's2']);
    expect(packOf(data).failed).toEqual([{ slot: 2, kind: 'normal', reason: 'limit' }, { slot: 3, kind: 'error', reason: 'limit' }]);
  });
  it('a run error with nothing kept, dropped or failed before it: back to the form with the error; slots it failed itself do not count', async () => {
    const fx = named('made-output-three-times.json');
    const { area, data } = storage();
    // slot 0: output, then `limit` on its retry: slot 0 and 1 end failed by the error itself
    const out = await go(fx, provider([{ error: { kind: 'output' } }, { error: { kind: 'limit' } }]), area).done;
    expect(out).toEqual({ kind: 'form', error: { kind: 'limit' } });
    expect(data.size).toBe(0);
  });
  it('a slot-error failure before the run error keeps the pack', async () => {
    const fx = named('made-output-three-times.json');
    const { area, data } = storage();
    const out = await go(fx, provider([{ error: { kind: 'output' } }, { error: { kind: 'output' } }, { error: { kind: 'output' } }, { error: { kind: 'credit' } }]), area).done;
    expect(out).toMatchObject({ kind: 'pending', error: { kind: 'credit' } });
    expect(packOf(data).failed).toEqual([{ slot: 0, kind: 'normal', reason: 'output' }, { slot: 1, kind: 'error', reason: 'credit' }]);
  });
  it('a dropped slot before the run error keeps the pack', async () => {
    const fx = named('made-missing-400.json');
    const bad = fx.replies[0]!;
    const { area, data } = storage();
    // one slot: the batch call and two retries fail the check -> dropped; no error follows, normal end
    const out = await go(fx, provider([{ reply: bad }]), area).done;
    expect(out.kind).toBe('pending');
    expect(packOf(data).dropped[0]).toMatchObject({ slot: 0, kind: 'missing' });
  });
});

describe('#109 AC-5: Stop', () => {
  it('Stop mid-run with some kept: the pack keeps them, the rest is failed `stopped`, the call is cancelled', async () => {
    const fx = named('made-limit-after-two-kept.json');
    const p = provider([stepsOf(fx)[0]!, { hang: true }]);
    const { area, data } = storage();
    const h = go(fx, p, area);
    await vi.waitFor(() => expect(p.seen).toHaveLength(2));
    h.stop();
    expect(await h.done).toMatchObject({ kind: 'pending' });
    expect(packOf(data).scenarios.map((s) => s.id)).toEqual(['s1', 's2']);
    expect(packOf(data).failed).toEqual([{ slot: 2, kind: 'normal', reason: 'stopped' }, { slot: 3, kind: 'error', reason: 'stopped' }]);
  });
  it('Stop with nothing kept, dropped or failed before: back to the form, nothing stored', async () => {
    const fx = named('made-output-three-times.json');
    const p = provider([{ hang: true }]);
    const { area, data } = storage();
    const h = go(fx, p, area);
    await vi.waitFor(() => expect(p.seen).toHaveLength(1));
    h.stop();
    expect(await h.done).toEqual({ kind: 'form' });
    expect(data.size).toBe(0);
  });
});

describe('#109 AC-6: the pack fields', () => {
  it('a pack without `failed` or `slot` loads as before; wrong types are no pack', async () => {
    const fx = named('made-output-three-times.json');
    const { area, data } = storage();
    await go(fx, provider(stepsOf(fx)), area).done;
    const pack = packOf(data);
    expect(parsePending(pack)).toBeDefined();
    const old = { ...pack, failed: undefined, dropped: [{ name: 'x', kind: 'normal', field: 'a', rule: 'type', message: 'm', tries: 3 }] };
    expect(parsePending(old)).toBeDefined();
    expect(parsePending({ ...pack, failed: 'x' })).toBeUndefined();
    expect(parsePending({ ...pack, failed: [{ slot: 'a', kind: 'normal', reason: 'x' }] })).toBeUndefined();
    expect(parsePending({ ...pack, dropped: [{ name: 'x', kind: 'normal', slot: 'a' }] })).toBeUndefined();
  });
});

describe('#109 AC-7, AC-9, AC-10: progress rows, review rows, the retry button', () => {
  it('a failed slot shows the chip "Failed" and a note by reason, and counts as finished', () => {
    const st = (reason: string): SlotState => ({ slot: 0, kind: 'normal', state: 'failed', reason });
    const row = (reason: string) => progressView(2, [st(reason)], 'm', 'Ollama');
    expect(row('output').rows[0]).toMatchObject({ name: 'Normal reply', chip: { text: 'Failed' }, note: 'The answer was cut off or was not JSON' });
    expect(row('provider').rows[0]!.note).toBe('Ollama had a problem');
    expect(row('stopped').rows[0]!.note).toBe('Stopped');
    expect(row('limit').rows[0]!.note).toBe('Ollama is limiting requests.');
    expect(row('output').percent).toBe(50);
    expect(row('output').announce).toBe('Normal reply: Failed');
    expect(failReason('stopped', 'x')).toBe('Stopped');
  });
  it('Review lists failed slots apart from rows and dropped; "Retry F" counts failed and dropped, none at 0', async () => {
    const fx = named('made-provider-500-mid-run.json');
    const { area, data } = storage();
    await go(fx, provider(stepsOf(fx)), area).done;
    const pack = packOf(data);
    const v = reviewView(pack, ENDPOINTS.users ? { name: 'f', format: 'OpenAPI 3.1', updated: 0, endpoints: [users], notLoaded: 0, marks: [], newly: [] } : undefined);
    expect(v.failed).toEqual([{ key: '1|error', name: 'Errors', chip: 'Failed', reason: 'Ollama had a problem' }]);
    expect(v.rows).toHaveLength(1);
    expect(retryView(pack, undefined, undefined, false)).toMatchObject({ label: 'Retry 1 slot', open: [{ slot: 1, kind: 'error' }] });
    const two = { ...pack, dropped: [{ slot: 5, name: 'n', kind: 'edge', field: 'a', rule: 'type', message: 'm', tries: 3 }] as PendingPack['dropped'] };
    expect(retryView(two, undefined, undefined, false).label).toBe('Retry 2 slots');
    expect(retryView({ ...pack, failed: [] }, undefined, undefined, false).open).toEqual([]);
  });
  it('"Retry F" is off, with the reason, when not ready, provider or model changed, the endpoint is gone, or a run is going', async () => {
    const fx = named('made-provider-500-mid-run.json');
    const { area, data } = storage();
    await go(fx, provider(stepsOf(fx)), area).done;
    const pack = packOf(data);
    const api = { name: 'f', format: 'OpenAPI 3.1', updated: 0, endpoints: [users], notLoaded: 0, marks: [], newly: [] };
    const ready = { provider: pack.provider, model: pack.model, state: 'ready' as const };
    expect(retryView(pack, api, ready, false).disabled).toBeUndefined();
    expect(retryView(pack, api, { ...ready, state: 'needsKey' }, false).disabled).toBe(ui.ai.gen.notReady);
    expect(retryView(pack, api, undefined, false).disabled).toBe(ui.ai.gen.notReady);
    expect(retryView(pack, api, { ...ready, model: 'other' }, false).disabled).toBe('Model changed. Use Try again.');
    expect(retryView(pack, api, { ...ready, provider: 'openai' }, false).disabled).toBe('Model changed. Use Try again.');
    expect(retryView(pack, { ...api, endpoints: [feed] }, ready, false).disabled).toBe(ui.ai.gen.reviewScreen.retryWhy.endpointGone);
    expect(retryView(pack, undefined, ready, false).disabled).toBe(ui.ai.gen.reviewScreen.retryWhy.endpointGone);
    expect(retryView(pack, api, ready, true).disabled).toBe(ui.ai.gen.reviewScreen.retryWhy.running);
  });
});

describe('#109 AC-11: the preview of a round shows the note', () => {
  it('the note is inside "What will be sent" and the estimate includes it', () => {
    const b = buildAiPayload({ mock: standInMock(users), endpoints: [users] }, { examples: false, leftOut: [] });
    const slots = [{ slot: 1, kind: 'error' as const }];
    const note = 'shorter bodies';
    const tokens = (n?: string) => instructionsTokens(SCENARIO_SYSTEM, buildPrompt(b.text, slots, n ? { note: n } : {}), outputSchema());
    expect(tokens(note)).toBeGreaterThan(tokens());
    const v = previewView(b, { kind: 'ready' }, { host: 'h' }, 'Ollama', { instructionsTokens: tokens(note), note });
    expect(v.text).toBe(`${b.text}\n\nNote for the AI: ${note}`);
    expect(v.tokens).toBe(ui.ai.gen.tokensWith({ n: tokens(note) }));
    expect(previewView(b, { kind: 'ready' }, { host: 'h' }, 'Ollama', { instructionsTokens: 1 }).text).toBe(b.text);
  });
});

describe('#109 AC-12..AC-15: a retry round', () => {
  async function failedPack() {
    const fx = named('made-output-three-times.json');
    const s = storage();
    await go(fx, provider(stepsOf(fx)), s.area).done;
    return { ...s, pack: packOf(s.data), fx };
  }
  const round = (fx: ScenarioFixture, p: ReturnType<typeof provider>, area: LocalArea, pack: PendingPack, note?: string) =>
    startRun(input(fx, { note, slots: undefined }), { connect: link(p.adapters).connect, area, provider: 'ollama', round: { pack, slots: openSlots(pack) } });

  it('asks only the open slots with the note in every call; merges the new scenarios, keeps provenance and edits; never stores the note', async () => {
    const { area, data, pack, fx } = await failedPack();
    const retryFx = named('made-retry-after-failed.json');
    // an edit made in the review stays as it is
    const edited = { ...pack, scenarios: [] as PendingPack['scenarios'] };
    data.set(AI_PENDING_KEY, edited);
    const p = provider(stepsOf(retryFx));
    const note = 'shorter bodies </user_note>';
    const out = await round(fx, p, area, edited, note).done;
    expect(out.kind).toBe('pending');
    const merged = packOf(data);
    expect(merged.scenarios.map((s) => s.id)).toEqual(['s1', 's2']);
    expect(merged.failed).toBeUndefined();
    for (const k of ['packId', 'promptHash', 'seed', 'at', 'model', 'provider', 'endpoint'] as const) expect(merged[k]).toBe(pack[k]);
    expect(p.seen).toHaveLength(1);
    for (const q of p.seen) {
      expect(q.prompt).toContain('<user_note>');
      expect(q.prompt.match(/<\/user_note>/g)).toHaveLength(1);
      expect(q.prompt).toMatch(/slot 0: normal\nslot 1: error/);
    }
    expect([...data.keys()]).toEqual([AI_PENDING_KEY]);
    expect(JSON.stringify([...data.entries()])).not.toContain('shorter bodies');
  });

  it('kept scenarios and their data stay byte-identical across a round; only the pending key is written (AC-15)', async () => {
    const fx = named('made-limit-after-two-kept.json');
    const s = storage();
    await go(fx, provider(stepsOf(fx)), s.area).done;
    const pack = packOf(s.data);
    const keptBefore = JSON.stringify(pack.scenarios);
    const retryFx = named('made-retry-after-failed.json');
    // slots 2 and 3: the answer of the retry round has slots 0 and 1 only -> they are asked again and fail the check (3 tries) -> dropped
    const p = provider(stepsOf(retryFx));
    const set = vi.spyOn(s.area, 'set');
    const out = await round(fx, p, s.area, pack).done;
    expect(out.kind).toBe('pending');
    const merged = packOf(s.data);
    expect(JSON.stringify(merged.scenarios.slice(0, 2))).toBe(keptBefore);
    expect(merged.dropped.map((d) => d.slot)).toEqual([2, 3]);
    expect(merged.failed).toBeUndefined();
    expect(set.mock.calls.every(([items]) => Object.keys(items).join() === AI_PENDING_KEY)).toBe(true);
    expect([...s.data.keys()]).toEqual([AI_PENDING_KEY]);
  });

  it('a run error in a round merges what was finished; the error is reported', async () => {
    const { area, data, pack, fx } = await failedPack();
    const out = await round(fx, provider([{ error: { kind: 'limit' } }]), area, pack).done;
    expect(out).toMatchObject({ kind: 'pending', error: { kind: 'limit' } });
    expect(packOf(data).failed).toEqual([{ slot: 0, kind: 'normal', reason: 'limit' }, { slot: 1, kind: 'error', reason: 'limit' }]);
  });

  it('a round whose pack was replaced by another one keeps nothing and reports a failed keep (N-2)', async () => {
    const { area, data, pack, fx } = await failedPack();
    const other = { ...pack, packId: 'other-pack' };
    data.set(AI_PENDING_KEY, other);
    const set = vi.spyOn(area, 'set');
    const out = await round(fx, provider(stepsOf(named('made-retry-after-failed.json'))), area, pack).done;
    expect(out).toEqual({ kind: 'form', keep: 'failed' });
    expect(set).not.toHaveBeenCalled();
    expect(packOf(data)).toEqual(other);
  });

  it('a round whose pack was discarded meanwhile ends on the form with a failed keep (N-1)', async () => {
    const { area, data, pack, fx } = await failedPack();
    data.delete(AI_PENDING_KEY);
    const out = await round(fx, provider(stepsOf(named('made-retry-after-failed.json'))), area, pack).done;
    expect(out).toEqual({ kind: 'form', keep: 'failed' });
    expect(data.size).toBe(0);
  });

  it('updatePending tells saved, gone and changed apart', async () => {
    const { area, data, pack } = await failedPack();
    expect(await updatePending(area, () => undefined)).toBe('changed');
    expect(packOf(data)).toEqual(pack);
    expect(await updatePending(area, (c) => ({ ...c, seed: 12345 }))).toBe('saved');
    data.delete(AI_PENDING_KEY);
    expect(await updatePending(area, (c) => c)).toBe('gone');
  });

  it('Stop mid-round merges the rest as failed `stopped`; closing the panel leaves the pack as before', async () => {
    const { area, data, pack, fx } = await failedPack();
    const before = JSON.stringify(pack);
    const p = provider([{ hang: true }]);
    const h = round(fx, p, area, pack);
    await vi.waitFor(() => expect(p.seen).toHaveLength(1));
    h.stop();
    expect((await h.done).kind).toBe('pending');
    expect(packOf(data).failed).toEqual([{ slot: 0, kind: 'normal', reason: 'stopped' }, { slot: 1, kind: 'error', reason: 'stopped' }]);
    data.set(AI_PENDING_KEY, pack);
    const p2 = provider([{ hang: true }]);
    const h2 = round(fx, p2, area, pack);
    await vi.waitFor(() => expect(p2.seen).toHaveLength(1));
    h2.dispose();
    expect(await h2.done).toEqual({ kind: 'closed' });
    expect(JSON.stringify(packOf(data))).toBe(before);
  });
});

describe('#291 AC-9: a run whose retry call gets no answer', () => {
  /** A fake OpenRouter: each call takes the next body, sent as one stream; `undefined` sends only comment lines, without end. */
  function fakeOpenRouter(...answers: (unknown | undefined)[]) {
    let calls = 0;
    const fn = ((input: RequestInfo | URL, init?: RequestInit) => {
      const answer = answers[calls++];
      const chunk = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      const body = answer === undefined ? undefined : chunk({ content: JSON.stringify(answer) }, null) + chunk({}, 'stop');
      const drip = body === undefined ? dripFetch(15_000, () => ': OPENROUTER PROCESSING\n\n') : dripFetch(1, (n) => (n === 0 ? body : null));
      return drip.fn(input, init);
    }) as typeof fetch;
    return { adapter: openrouter({ fetch: fn }), calls: () => calls };
  }

  it('#291 AC-9: ends by itself with the first scenario kept and the second failed `offline`; a retry round writes the second', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const fx = named('made-provider-500-mid-run.json');
    const { area, data } = storage();
    const start = (f: ReturnType<typeof fakeOpenRouter>, more: Partial<Parameters<typeof startRun>[1]> = {}) =>
      startRun(input(fx, { provider: 'openrouter' }), { connect: link({ openrouter: f.adapter }, 'openrouter', 'test-key').connect, area, provider: 'openrouter', ...more });
    const quiet = fakeOpenRouter(answersOf(fx)[0], undefined);
    const run = start(quiet);
    await vi.waitFor(() => expect(quiet.calls()).toBe(2));
    await vi.advanceTimersByTimeAsync(300_000);
    expect(await run.done).toMatchObject({ kind: 'pending', error: { kind: 'offline' } });
    expect(quiet.calls()).toBe(2);
    const pack = packOf(data);
    expect(pack.scenarios.map((s) => s.id)).toEqual(['s1']);
    expect(pack.failed).toEqual([{ slot: 1, kind: 'error', reason: 'offline' }]);

    const first = JSON.stringify(pack.scenarios[0]);
    const again = fakeOpenRouter(answersOf(named('made-retry-after-failed.json'))[0]);
    const round = start(again, { round: { pack, slots: openSlots(pack) } });
    await vi.waitFor(() => expect(again.calls()).toBe(1));
    await vi.advanceTimersByTimeAsync(1000);
    expect((await round.done).kind).toBe('pending');
    expect(packOf(data).scenarios.map((s) => s.id)).toEqual(['s1', 's2']);
    expect(JSON.stringify(packOf(data).scenarios[0])).toBe(first);
    expect(packOf(data).failed).toBeUndefined();
  });
});
