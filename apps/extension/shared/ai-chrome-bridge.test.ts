import { describe, expect, it, vi } from 'vitest';
import { LM_PORT, lmProxy, offscreenOnce, serveLm, type LmPort } from './ai/chrome-bridge';
import { chrome } from './ai/chrome';
import type { LanguageModelApi } from './ai/types';

// #32 D-1 / D-11: the worker has no LanguageModel (Prompt API docs: not in Web Workers), so an offscreen document runs it.
const ID = 'abc';
const own = { id: ID, base: `chrome-extension://${ID}/` };
const WORKER = { id: ID, url: `chrome-extension://${ID}/background.js` };

/** A pair of linked fake ports (worker end, offscreen end). */
function pair(sender: object | null = WORKER) {
  const mk = () => ({ on: [] as ((m: unknown) => void)[], off: [] as (() => void)[], closed: false });
  const a = mk();
  const b = mk();
  const end = (me: typeof a, other: typeof a, name: string, s?: object | null): LmPort => ({
    name,
    ...(s ? { sender: s as LmPort['sender'] } : {}),
    postMessage: (m) => void (!me.closed && queueMicrotask(() => other.on.forEach((cb) => cb(structuredClone(m))))),
    disconnect: () => {
      if (me.closed) return;
      me.closed = other.closed = true;
      queueMicrotask(() => [...me.off, ...other.off].forEach((cb) => cb()));
    },
    onMessage: { addListener: (cb) => void me.on.push(cb) },
    onDisconnect: { addListener: (cb) => void me.off.push(cb) },
  });
  return { worker: end(a, b, LM_PORT), page: end(b, a, LM_PORT, sender), a, b };
}
const stream = (chunks: string[]) => new ReadableStream<string>({ start: (c) => (chunks.forEach((x) => c.enqueue(x)), c.close()) });
const model = (over: Partial<LanguageModelApi> = {}): LanguageModelApi => ({
  availability: async () => 'available',
  create: async () => ({ promptStreaming: () => stream(['{"a":', '1}']), destroy: () => {} }),
  ...over,
});
/** The whole bridge wired: worker proxy -> fake port -> serveLm on `lm`. */
function wired(lm: LanguageModelApi | undefined, sender: object | null = WORKER) {
  const served: boolean[] = [];
  const proxy = lmProxy(() => {
    const p = pair(sender);
    served.push(serveLm(p.page, lm, own));
    return p.worker;
  }, async () => {});
  return { proxy, served };
}
const req = { model: 'chrome-built-in', system: 'sys', prompt: 'go', schema: { type: 'object' }, schemaName: 's' };

describe('offscreen bridge: the worker reaches the model through the offscreen document', () => {
  it('availability comes from the offscreen model; none there is unavailable', async () => {
    expect(await wired(model({ availability: async () => 'downloadable' }), WORKER).proxy.availability()).toBe('downloadable');
    expect(await wired(undefined).proxy.availability()).toBe('unavailable');
  });
  it('the chrome adapter lists and generates through it (system prompt and schema reach the model, chunks come back)', async () => {
    const create = vi.fn(async () => ({ promptStreaming: vi.fn(() => stream(['{"a":', '1}'])), destroy: vi.fn() }));
    const { proxy } = wired(model({ create }));
    const adapter = chrome({ fetch, languageModel: proxy });
    const sig = new AbortController().signal;
    expect(await adapter.listModels('', sig)).toMatchObject({ ok: true, preselected: 'chrome-built-in' });
    const events = [];
    for await (const e of adapter.generate(req, '', sig)) events.push(e);
    expect(events.at(-1)).toEqual({ type: 'result', value: { a: 1 } });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ initialPrompts: [{ role: 'system', content: 'sys' }] }));
    const session = await create.mock.results[0]!.value;
    expect(session.promptStreaming).toHaveBeenCalledWith('go', expect.objectContaining({ responseConstraint: { type: 'object' } }));
    expect(session.destroy).toHaveBeenCalled();
  });
  it('a model that fails is an error on the stream, never a hang', async () => {
    const { proxy } = wired(model({ create: async () => { throw new Error('x'); } }));
    const s = await proxy.create({ initialPrompts: [{ role: 'system', content: 's' }] });
    await expect(s.promptStreaming('p').getReader().read()).rejects.toThrow();
  });
  it('cancelling the stream (or the signal) aborts the model run', async () => {
    let seen: AbortSignal | undefined;
    const { proxy } = wired(model({ create: async (o) => ((seen = o?.signal), { promptStreaming: () => new ReadableStream<string>(), destroy: () => {} }) }));
    const s = await proxy.create({});
    const r = s.promptStreaming('p').getReader();
    await vi.waitFor(() => expect(seen).toBeDefined());
    await r.cancel();
    await vi.waitFor(() => expect(seen!.aborted).toBe(true));
  });
});

describe('offscreen bridge: who may ask', () => {
  it('a port of another name is not served; a sender that is not this extension\'s own page is closed with no answer', async () => {
    const p = pair();
    expect(serveLm({ ...p.page, name: 'other' }, model(), own)).toBe(false);
    for (const sender of [null, { id: 'evil', url: `chrome-extension://${ID}/x` }, { id: ID, url: 'https://web.page/' }]) {
      const q = pair(sender);
      const got = vi.fn();
      q.worker.onMessage.addListener(got);
      expect(serveLm(q.page, model(), own)).toBe(true);
      q.worker.postMessage({ type: 'availability' });
      await new Promise((r) => setTimeout(r));
      expect(got).not.toHaveBeenCalled();
      expect(q.a.closed).toBe(true);
    }
  });
  it('a malformed first message is closed with no answer', async () => {
    for (const bad of [{ type: 'run' }, { type: 'availability', extra: 1 }, { type: 'run', system: 's', prompt: 'p', schema: [] }, 'x']) {
      const q = pair();
      const got = vi.fn();
      q.worker.onMessage.addListener(got);
      serveLm(q.page, model(), own);
      q.worker.postMessage(bad);
      await new Promise((r) => setTimeout(r));
      expect(got, JSON.stringify(bad)).not.toHaveBeenCalled();
      expect(q.a.closed).toBe(true);
    }
  });
});

describe('offscreen document: created once, again if closed, retried after a failure', () => {
  it('creates only when there is none, and only once for concurrent users', async () => {
    let has = false;
    const create = vi.fn(async () => void (has = true));
    const ensure = offscreenOnce({ has: async () => has, create });
    await Promise.all([ensure(), ensure(), ensure()]);
    expect(create).toHaveBeenCalledTimes(1);
    has = false; // the browser closed it
    await ensure();
    expect(create).toHaveBeenCalledTimes(2);
  });
  it('a failed create is tried again next time', async () => {
    const create = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValue(undefined);
    const ensure = offscreenOnce({ has: async () => false, create });
    await expect(ensure()).rejects.toThrow();
    await ensure();
    expect(create).toHaveBeenCalledTimes(2);
  });
});
