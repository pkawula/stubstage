import { afterEach, describe, expect, it, vi } from 'vitest';
import { installFetch, testMock, unsupportedReasons, chunkOf, sseEvent, type CueDef, type MockDef } from './index';

const API = 'https://shop.test/api/stream';
const mock = (cues: CueDef[], over: Partial<MockDef> = {}): MockDef => ({ id: 'm', name: 'm', enabled: true, match: { url: { type: 'exact', value: API } }, sequence: { pick: 'order', cues }, ...over });
const stream = (over: object = {}): CueDef => ({ type: 'stream', kind: 'fetch', format: 'plain', steps: [], end: 'close', ...over }) as CueDef;
const send = (text: string, extra: object = {}) => ({ do: 'send', text, ...extra });
const b64 = (bytes: number[]) => btoa(String.fromCharCode(...bytes));

function setup(mocks: MockDef[], options: Parameters<typeof installFetch>[1] = {}) {
  const page = { fetch: vi.fn<typeof fetch>(async () => new Response('real')) as typeof fetch };
  installFetch(page, options).setMocks(mocks);
  return page;
}
async function chunks(res: Response): Promise<{ got: string[]; error?: unknown }> {
  const r = res.body!.getReader();
  const got: string[] = [];
  const dec = new TextDecoder();
  try {
    for (;;) {
      const { done, value } = await r.read();
      if (done) return { got };
      got.push(dec.decode(value));
    }
  } catch (error) {
    return { got, error };
  }
}

afterEach(() => vi.useRealTimers());

describe('AC-1 timeline', () => {
  it('sends separate chunks, wait is relative, head from the cue', async () => {
    const page = setup([mock([stream({ steps: [send('Hel'), { do: 'wait', ms: 100 }, send('lo')] })])]);
    const res = await page.fetch(API);
    expect([res.status, res.headers.get('content-type'), res.url]).toEqual([200, 'text/plain; charset=utf-8', API]);
    const r = res.body!.getReader();
    const a = await r.read();
    const t = Date.now();
    const b = await r.read();
    expect(Date.now() - t).toBeGreaterThanOrEqual(90);
    expect([a, b].map((x) => new TextDecoder().decode(x.value))).toEqual(['Hel', 'lo']);
    expect((await r.read()).done).toBe(true);
  });
});

describe('AC-2/3/4 framing and head', () => {
  it('frames sse', async () => {
    const page = setup([mock([stream({ format: 'sse', steps: [send('a\nb', { event: 'tok', id: '7', retry: 500 }), send('x\r\ny\rz'), send('')] })])]);
    const res = await page.fetch(API);
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    expect((await chunks(res)).got).toEqual(['event: tok\nid: 7\nretry: 500\ndata: a\ndata: b\n\n', 'data: x\ndata: y\ndata: z\n\n', 'data: \n\n']);
    expect(new TextDecoder().decode(chunkOf({ do: 'send', text: 'a', event: 'e' }, 'plain'))).toBe('a');
    expect(sseEvent({ text: 'a' })).toBe('data: a\n\n');
  });
  it('frames ndjson and ignores event/id/retry outside sse', async () => {
    const page = setup([mock([stream({ format: 'ndjson', steps: [send('{"t":1}', { event: 'x' }), send('{"t":2}')] })])]);
    const res = await page.fetch(API);
    expect(res.headers.get('content-type')).toBe('application/x-ndjson');
    expect(await res.text()).toBe('{"t":1}\n{"t":2}\n');
  });
  it('cue headers and status win, no default type added', async () => {
    const page = setup([mock([stream({ status: 201, headers: { 'Content-Type': 'text/x-custom' }, steps: [send('x')] })])]);
    const res = await page.fetch(API);
    expect([res.status, res.headers.get('content-type'), [...res.headers].length]).toEqual([201, 'text/x-custom', 1]);
  });
});

describe('AC-5/6/7 endings', () => {
  it('end error and error step fail with TypeError, later steps not played', async () => {
    for (const cue of [stream({ end: 'error', steps: [send('1'), send('2')] }), stream({ steps: [send('1'), send('2'), { do: 'error' }, send('3')] })]) {
      const { got, error } = await chunks(await setup([mock([cue])]).fetch(API));
      expect(got).toEqual(['1', '2']);
      expect(error).toBeInstanceOf(TypeError);
    }
  });
  it('close step ends the body', async () => {
    const res = await setup([mock([stream({ steps: [send('1'), { do: 'close', code: 1000 }, send('2')] })])]).fetch(API);
    expect(await chunks(res)).toEqual({ got: ['1'] });
  });
  it('never stays pending until abort, then rejects with the reason', async () => {
    const ctl = new AbortController();
    const res = await setup([mock([stream({ end: 'never', steps: [send('1')] })])]).fetch(API, { signal: ctl.signal });
    const r = res.body!.getReader();
    expect((await r.read()).value).toBeDefined();
    let settled = false;
    const p = r.read().then(() => (settled = true), (e) => e);
    await new Promise((x) => setTimeout(x, 30));
    expect(settled).toBe(false);
    ctl.abort(new Error('stop'));
    expect(await p).toEqual(new Error('stop'));
  });
});

describe('AC-8 abort and cancel', () => {
  it.each(['abort', 'cancel'])('%s clears the pending wait', async (how) => {
    vi.useFakeTimers();
    const ctl = new AbortController();
    const page = setup([mock([stream({ steps: [send('1'), { do: 'wait', ms: 1000 }, send('2')] })])]);
    const res = await page.fetch(API, { signal: ctl.signal });
    const r = res.body!.getReader();
    await r.read();
    expect(vi.getTimerCount()).toBe(1);
    if (how === 'abort') {
      ctl.abort();
      await expect(r.read()).rejects.toBeDefined();
    } else await r.cancel();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(5000);
  });
  it('abort during the delay rejects fetch with AbortError', async () => {
    const ctl = new AbortController();
    const page = setup([mock([stream({ delay: 500 })])]);
    const p = page.fetch(API, { signal: ctl.signal });
    ctl.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('AC-9 bytes', () => {
  it('split multi-byte characters decode whole', async () => {
    const bytes = [...new TextEncoder().encode('é€😀')];
    const parts = [bytes.slice(0, 3), bytes.slice(3, 6), bytes.slice(6)];
    const cue = stream({ steps: parts.map((p) => ({ do: 'send', base64: b64(p) })) });
    const res = await setup([mock([cue])]).fetch(API);
    const r = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    let text = '';
    for (let x = await r.read(); !x.done; x = await r.read()) text += x.value;
    expect(text).toBe('é€😀');
    expect(await (await setup([mock([cue])]).fetch(API)).text()).toBe('é€😀');
  });
  it('base64 is raw in sse', async () => {
    const res = await setup([mock([stream({ format: 'sse', steps: [{ do: 'send', base64: b64([65, 66]) }] })])]).fetch(API);
    expect((await chunks(res)).got).toEqual(['AB']);
  });
});

describe('AC-10 empty and no body', () => {
  it('empty steps give an empty body; 204 gives null', async () => {
    const page = setup([mock([stream(), stream({ status: 204, steps: [send('x')] })])]);
    expect(await (await page.fetch(API)).text()).toBe('');
    const res = await page.fetch(API);
    expect([res.status, res.body]).toEqual([204, null]);
  });
});

describe('AC-11 slow reader', () => {
  it('keeps every send, in order', async () => {
    const res = await setup([mock([stream({ steps: ['a', 'b', 'c', 'd'].map((t) => send(t)) })])]).fetch(API);
    await new Promise((x) => setTimeout(x, 20));
    expect((await chunks(res)).got).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('AC-12 support', () => {
  const kinds = (kind: string) => mock([stream({ kind })]);
  it('fetch reports nothing and matches; eventsource plays (issue 19), websocket plays (issue 20), an unknown kind is unsupported', () => {
    expect(unsupportedReasons(kinds('fetch'))).toEqual([]);
    const f = { mocks: [kinds('fetch')], scenes: [] };
    expect(testMock(f, 'm', { method: 'GET', url: API })).toMatchObject({ matched: true, unsupported: [] });
    expect(unsupportedReasons(kinds('eventsource'))).toEqual([]);
    expect(unsupportedReasons(kinds('websocket'))).toEqual([]);
    expect(unsupportedReasons(kinds('future')).join()).toMatch(/not supported yet/);
  });
});

describe('AC-13 log and sequence', () => {
  it('logs mock/stream/cue/status and counts calls', async () => {
    const onLog = vi.fn();
    const page = setup([mock([stream({ status: 202 }), stream({ steps: [send('x')] })])], { onLog });
    await (await page.fetch(API)).text();
    await (await page.fetch(API)).text();
    const entries = onLog.mock.calls.map((c) => c[0]).filter((e) => e.who);
    expect(entries[0]).toMatchObject({ who: 'mock', cueType: 'stream', cue: 1, status: 202 });
    expect(entries[1]).toMatchObject({ who: 'mock', cueType: 'stream', cue: 2, status: 200 });
    expect(page.fetch).toBeDefined();
  });
});
