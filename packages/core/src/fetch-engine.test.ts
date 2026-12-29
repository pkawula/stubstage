import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installFetch, patchJson, testMock, unsupportedReasons, type BodyChangeDef, type CueDef, type MockDef } from './index';

// Run A of issues 7-11: the fetch engine. Acceptance criteria AC-1 to 7 and 19 to 26 (fetch half).
const API = 'https://shop.test/api/items';

const mock = (over: Partial<MockDef> = {}): MockDef => ({ id: 'm', name: 'm', enabled: true, match: { url: { type: 'exact', value: API } }, ...over });
const cues = (...list: CueDef[]): MockDef => mock({ sequence: { pick: 'order', cues: list } });
const reply = (over: object = {}): CueDef => ({ type: 'response', status: 200, ...over }) as CueDef;
const realOf = (res: Response | (() => Response) = () => new Response('real', { headers: { 'x-real': '1' } })) =>
  vi.fn<typeof fetch>(async () => (typeof res === 'function' ? res() : res));

function setup(mocks: MockDef[], options: Parameters<typeof installFetch>[1] = {}, real = realOf()) {
  const onNote = vi.fn();
  const page = { fetch: real as typeof fetch };
  installFetch(page, { onNote, ...options }).setMocks(mocks);
  return { page, real, onNote };
}

/** Reads a body to the end or to the first error: the chunks and the error. */
async function drain(res: Response): Promise<{ bytes: number[]; error?: unknown }> {
  const reader = res.body!.getReader();
  const bytes: number[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return { bytes };
      bytes.push(...value);
    }
  } catch (error) {
    return { bytes, error };
  }
}
const enc = (s: string) => [...new TextEncoder().encode(s)];

describe('AC-1 response cues', () => {
  it('gives status, headers and exact bytes for json, text and base64', async () => {
    const { page, real } = setup([cues(reply({ status: 201, json: { a: 'é' }, headers: { 'x-a': '1' } }), reply({ text: 'héllo' }), reply({ base64: btoa('\u0000ÿ\u0001') }))]);
    const json = await page.fetch(API);
    expect([json.status, json.ok, json.url, json.headers.get('x-a'), json.headers.get('content-type')]).toEqual([201, true, API, '1', 'application/json']);
    expect(await json.clone().json()).toEqual({ a: 'é' });
    expect((await drain(json)).bytes).toEqual(enc('{"a":"é"}'));
    expect((await drain(await page.fetch(API))).bytes).toEqual(enc('héllo'));
    expect((await drain(await page.fetch(API))).bytes).toEqual([0, 255, 1]);
    expect(real).not.toHaveBeenCalled();
  });
  it('gives no body for 204, 205 and 304, and ok follows the status', async () => {
    const list = [204, 205, 304, 500].map((status) => reply({ status, json: { a: 1 } }));
    const { page } = setup([cues(...list)]);
    for (const status of [204, 205, 304]) {
      const res = await page.fetch(API);
      expect([res.status, res.body, await res.text()]).toEqual([status, null, '']);
    }
    const res = await page.fetch(API);
    expect([res.ok, res.status]).toEqual([false, 500]);
  });
});

describe('AC-2 request shapes', () => {
  it('answers a string, a URL and a Request, and init overrides the Request', async () => {
    const m = mock({ match: { methods: ['PUT'], url: { type: 'exact', value: API } }, sequence: { pick: 'order', cues: [reply({ text: 'mocked' })] } });
    const { page, real } = setup([m]);
    for (const input of [API, new URL(API)]) expect(await (await page.fetch(input, { method: 'PUT' })).text()).toBe('mocked');
    expect(await (await page.fetch(new Request(API, { method: 'POST' }), { method: 'PUT' })).text()).toBe('mocked');
    expect(await (await page.fetch(new Request(API, { method: 'PUT' }))).text()).toBe('mocked');
    expect(await (await page.fetch(new Request(API, { method: 'PUT' }), { method: 'POST' })).text()).toBe('real');
    expect(real).toHaveBeenCalledTimes(1);
  });
  it('init headers replace the Request headers', async () => {
    const m = mock({ match: { url: { type: 'exact', value: API }, headers: { 'x-a': { equals: '2' } } }, sequence: { pick: 'order', cues: [reply({ text: 'mocked' })] } });
    const { page } = setup([m]);
    const request = new Request(API, { headers: { 'x-a': '1' } });
    expect(await (await page.fetch(request, { headers: { 'x-a': '2' } })).text()).toBe('mocked');
    expect(await (await page.fetch(request)).text()).toBe('real');
  });
});

describe('AC-3 abort', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('rejects with the signal reason, also a custom one, before the call', async () => {
    const { page } = setup([cues(reply())]);
    await expect(page.fetch(API, { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' });
    const reason = new Error('custom');
    await expect(page.fetch(API, { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
  });
  it('uses no cue when the abort comes before a cue is picked (during the body read)', async () => {
    const m = mock({ match: { url: { type: 'exact', value: API }, body: { contains: 'x' } }, sequence: { pick: 'order', cues: [reply({ status: 201 }), reply({ status: 202 })] } });
    const { page } = setup([m]);
    const never = new ReadableStream<Uint8Array>({});
    const request = new Request(API, { method: 'POST', body: never, duplex: 'half' } as RequestInit);
    const control = new AbortController();
    const pending = page.fetch(request, { signal: control.signal });
    await vi.advanceTimersByTimeAsync(10);
    control.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect((await page.fetch(API, { method: 'POST', body: 'x' })).status).toBe(201);
  });
  it('rejects at once during a delay', async () => {
    const { page, real } = setup([cues(reply({ delay: 1000 }))]);
    const control = new AbortController();
    const pending = page.fetch(API, { signal: control.signal });
    await vi.advanceTimersByTimeAsync(500);
    control.abort(new Error('stop'));
    await expect(pending).rejects.toThrow('stop');
    await vi.advanceTimersByTimeAsync(5000);
    expect(real).not.toHaveBeenCalled();
  });
  it('fails the body read when the abort comes while the page reads the body', async () => {
    const { page } = setup([cues(reply({ text: 'abc' }))]);
    const control = new AbortController();
    const res = await page.fetch(API, { signal: control.signal });
    control.abort();
    await expect(res.text()).rejects.toMatchObject({ name: 'AbortError' });
  });
  it('still reads the body when no abort comes', async () => {
    const { page } = setup([cues(reply({ text: 'abc' }))]);
    const res = await page.fetch(API, { signal: new AbortController().signal });
    expect(await res.text()).toBe('abc');
  });
});

describe('AC-4 no match', () => {
  it('sends the same arguments once and the page sees the same result or error', async () => {
    const error = new TypeError('boom');
    const real = vi.fn<typeof fetch>().mockRejectedValueOnce(error);
    const { page } = setup([mock({ match: { url: { type: 'exact', value: API + '/other' } } , sequence: { pick: 'order', cues: [reply()] }, })], {}, real);
    const init = { method: 'POST', body: 'x', headers: { a: 'b' } };
    await expect(page.fetch(API, init)).rejects.toBe(error);
    expect(real).toHaveBeenCalledTimes(1);
    expect(real).toHaveBeenCalledWith(API, init);
  });
  it('hands a ReadableStream body over intact, also when a body condition exists', async () => {
    const m = mock({ match: { body: { contains: 'x' } }, sequence: { pick: 'order', cues: [reply()] } });
    const { page, real } = setup([m]);
    const stream = new ReadableStream<Uint8Array>({ start: (c) => (c.enqueue(new TextEncoder().encode('chunk')), c.close()) });
    const init = { method: 'POST', body: stream, duplex: 'half' } as RequestInit;
    await page.fetch(API, init);
    expect(real).toHaveBeenCalledWith(API, init);
    expect((real.mock.calls[0]![1] as RequestInit).body).toBe(stream);
    expect([stream.locked]).toEqual([false]);
    expect(await new Response(stream).text()).toBe('chunk');
  });
});

describe('AC-5 body conditions', () => {
  const bodyMock = (body: object): MockDef => mock({ match: { body }, sequence: { pick: 'order', cues: [reply({ text: 'mocked' })] } });
  const live = async (m: MockDef, input: RequestInfo | URL, init?: RequestInit) => (await setup([m]).page.fetch(input, init).then((r) => r.text())) === 'mocked';
  const api = (text: string | undefined, m: MockDef) => testMock({ mocks: [m], scenes: [] }, 'm', { method: 'POST', url: API, ...(text === undefined ? {} : { body: text }) })!.matched;

  const bytes = new TextEncoder().encode('{"a":1,"n":"héllo"}');
  const shapes: [string, () => RequestInfo | URL, () => RequestInit | undefined, string][] = [
    ['string', () => API, () => ({ method: 'POST', body: 'a=1&b=2' }), 'a=1&b=2'],
    ['URLSearchParams', () => API, () => ({ method: 'POST', body: new URLSearchParams({ a: '1', b: 'é' }) }), 'a=1&b=%C3%A9'],
    ['Blob', () => API, () => ({ method: 'POST', body: new Blob(['a=1&b=2']) }), 'a=1&b=2'],
    ['ArrayBuffer', () => API, () => ({ method: 'POST', body: bytes.buffer.slice(0) }), '{"a":1,"n":"héllo"}'],
    ['typed array', () => API, () => ({ method: 'POST', body: bytes.slice() }), '{"a":1,"n":"héllo"}'],
    ['view with offset', () => API, () => ({ method: 'POST', body: new Uint8Array([120, ...bytes, 121]).subarray(1, bytes.length + 1) }), '{"a":1,"n":"héllo"}'],
    ['Request', () => new Request(API, { method: 'POST', body: 'a=1&b=2' }), () => undefined, 'a=1&b=2'],
  ];
  it.each(shapes)('%s: the live match equals the test API', async (_n, input, init, text) => {
    for (const body of [{ contains: 'a' }, { equals: text }, { regex: '^\\{|^a=' }, { json: { a: 1 } }, { contains: 'zzz' }]) {
      const m = bodyMock(body);
      expect(await live(m, input(), init()), JSON.stringify(body)).toBe(api(text, m));
    }
  });
  it('does not match FormData, a ReadableStream or a Request with a used body', async () => {
    const m = bodyMock({ contains: '' });
    expect(await live(m, API, { method: 'POST', body: new FormData() })).toBe(false);
    const stream = new ReadableStream<Uint8Array>({ start: (c) => (c.enqueue(new Uint8Array([97])), c.close()) });
    expect(await live(m, API, { method: 'POST', body: stream, duplex: 'half' } as RequestInit)).toBe(false);
    expect(api(undefined, m)).toBe(false);
    const used = new Request(API, { method: 'POST', body: 'a' });
    await used.text();
    expect(await live(m, used)).toBe(false);
  });
  it('uses the body as it was at the time of the call', async () => {
    const buffer = new TextEncoder().encode('abc');
    const { page } = setup([bodyMock({ equals: 'abc' })]);
    const pending = page.fetch(API, { method: 'POST', body: buffer });
    buffer.fill(122);
    expect(await (await pending).text()).toBe('mocked');
  });
  it('reads the body only when the other conditions hold', async () => {
    const m = mock({ match: { methods: ['PUT'], body: { contains: 'a' } }, sequence: { pick: 'order', cues: [reply({ text: 'mocked' })] } });
    const { page } = setup([m]);
    const read = vi.spyOn(Response.prototype, 'text');
    await page.fetch(API, { method: 'POST', body: 'a' });
    expect(read).not.toHaveBeenCalled();
    expect(await (await page.fetch(API, { method: 'PUT', body: 'a' })).text()).toBe('mocked');
    read.mockRestore();
  });
});

describe('AC-6 response changes', () => {
  const json = () => new Response('{"a":1,"b":{"c":2}}', { status: 200, statusText: 'OK', headers: { 'content-type': 'application/json', 'content-length': '19', 'content-encoding': 'gzip', 'x-keep': '1' } });
  const changing = (response: MockDef['response']) => mock({ response });
  const run = async (response: MockDef['response'], real = realOf(json)) => {
    const s = setup([changing(response)], {}, real);
    return { ...s, res: await s.page.fetch(API) };
  };
  it('changes the status and merge-patches the body, keeping the other headers and dropping the stale ones', async () => {
    const { res, real } = await run({ status: 201, body: { type: 'merge-patch', patch: { a: null, b: { d: 3 } } } });
    expect([res.status, await res.json()]).toEqual([201, { b: { c: 2, d: 3 } }]);
    expect([res.headers.get('x-keep'), res.headers.get('content-type'), res.headers.has('content-length'), res.headers.has('content-encoding')]).toEqual(['1', 'application/json', false, false]);
    expect(real).toHaveBeenCalledTimes(1);
  });
  it('keeps the url and redirected flag of the real response', async () => {
    const original = json();
    Object.defineProperty(original, 'url', { value: 'https://shop.test/final' });
    Object.defineProperty(original, 'redirected', { value: true });
    const { res } = await run({ status: 202 }, realOf(original));
    expect([res.url, res.redirected, res.status, res.statusText]).toEqual(['https://shop.test/final', true, 202, '']);
  });
  it('a status-only change leaves the body and headers as they are', async () => {
    const { res } = await run({ status: 404 });
    expect([await res.json(), res.headers.get('content-length')]).toEqual([{ a: 1, b: { c: 2 } }, '19']);
  });
  it('json-patch and replace', async () => {
    const patch = await run({ body: { type: 'json-patch', ops: [{ op: 'replace', path: '/a', value: 9 }, { op: 'add', path: '/b/list', value: [1] }, { op: 'test', path: '/a', value: 9 }] } });
    expect(await patch.res.json()).toEqual({ a: 9, b: { c: 2, list: [1] } });
    for (const [body, want] of [
      [{ type: 'replace', json: { z: 1 } }, '{"z":1}'],
      [{ type: 'replace', text: 'plain' }, 'plain'],
      [{ type: 'replace', base64: btoa('bin') }, 'bin'],
    ] as [BodyChangeDef, string][]) expect(await (await run({ body })).res.text()).toBe(want);
  });
  it('204 stays without a body', async () => {
    const { res } = await run({ status: 204, body: { type: 'replace', text: 'x' } });
    expect([res.status, res.body]).toEqual([204, null]);
  });
  it('leaves the body unchanged and notes it when a patch fails', async () => {
    const bad: [string, BodyChangeDef, () => Response][] = [
      ['not json', { type: 'merge-patch', patch: { a: 1 } }, () => new Response('plain text', { headers: { 'content-length': '10' } })],
      ['bad path', { type: 'json-patch', ops: [{ op: 'remove', path: '/nope/deeper' }] }, json],
      ['failed test', { type: 'json-patch', ops: [{ op: 'replace', path: '/a', value: 5 }, { op: 'test', path: '/a', value: 6 }] }, json],
    ];
    for (const [, body, make] of bad) {
      const original = await make().clone().text();
      const s = await run({ body }, realOf(make));
      expect(await s.res.text()).toBe(original);
      expect(s.onNote).toHaveBeenCalledWith('m', expect.stringContaining('not changed'));
    }
  });
  it('leaves binary bodies exact when the patch fails', async () => {
    const raw = new Uint8Array([255, 254, 0, 1]);
    const s = await run({ body: { type: 'merge-patch', patch: {} } }, realOf(() => new Response(raw)));
    expect([...new Uint8Array(await s.res.arrayBuffer())]).toEqual([...raw]);
  });
  it('leaves opaque responses and real failures alone', async () => {
    const opaque = new Response('x');
    Object.defineProperty(opaque, 'type', { value: 'opaque' });
    expect((await run({ status: 500 }, realOf(opaque))).res).toBe(opaque);
    const failure = new TypeError('Failed to fetch');
    const { page } = setup([changing({ status: 500 })], {}, vi.fn<typeof fetch>().mockRejectedValue(failure));
    await expect(page.fetch(API)).rejects.toBe(failure);
  });
  it('is not applied to a mocked response', async () => {
    const { page } = setup([mock({ sequence: { pick: 'order', cues: [reply({ status: 201, text: 'mine' })] }, response: { status: 500, body: { type: 'replace', text: 'x' } } })]);
    const res = await page.fetch(API);
    expect([res.status, await res.text()]).toEqual([201, 'mine']);
  });
  it('a mock with only changes goes to the real server', async () => {
    const { real } = await run({ status: 201 });
    expect(real).toHaveBeenCalledTimes(1);
  });
});

describe('AC-7 skipped mocks', () => {
  const unsupported: [string, Partial<MockDef>][] = [
    ['websocket mock with a response cue', { sequence: { pick: 'order', cues: [{ type: 'stream', kind: 'websocket', steps: [], end: 'close' }, { type: 'response', status: 200 }] } }],
  ];
  it.each(unsupported)('%s is skipped in a live request and the test API says so', async (_n, over) => {
    const skipped = mock({ id: 'skipped', ...over });
    const next = mock({ id: 'next', sequence: { pick: 'order', cues: [reply({ text: 'next' })] } });
    const { page } = setup([skipped, next]);
    expect(await (await page.fetch(API)).text()).toBe('next');
    const r = testMock({ mocks: [skipped], scenes: [] }, 'skipped', { method: 'GET', url: API })!;
    expect([r.matched, r.reason, r.unsupported.join()]).toEqual([false, expect.stringMatching(/mock is skipped/), expect.stringMatching(/not for a WebSocket mock/)]);
    expect(unsupportedReasons(skipped).length).toBeGreaterThan(0);
  });
});

describe('AC-19 delay', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const settled = (p: Promise<unknown>) => {
    const state = { done: false };
    p.then(() => (state.done = true), () => (state.done = true));
    return state;
  };

  it('waits at least the fixed delay before every cue type', async () => {
    const types: CueDef[] = [reply({ delay: 400 }), { type: 'fault', kind: 'network-error', delay: 400 }, { type: 'real', delay: 400 }, { type: 'fault', kind: 'cut-body', bytes: 1, text: 'ab', delay: 400 }];
    for (const cue of types) {
      const { page, real } = setup([cues(cue)]);
      const state = settled(page.fetch(API));
      await vi.advanceTimersByTimeAsync(399);
      expect(state.done, cue.type).toBe(false);
      expect(real).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(state.done, cue.type).toBe(true);
      expect(real).toHaveBeenCalledTimes(cue.type === 'real' ? 1 : 0);
    }
  });
  it('spreads a random delay between min and max with the replaceable random source', async () => {
    for (const [r, wait] of [[0, 100], [0.5, 200], [0.75, 250]] as const) {
      const { page } = setup([cues(reply({ delay: { min: 100, max: 300 } }))], { random: () => r });
      const state = settled(page.fetch(API));
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(state.done, String(r)).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(state.done, String(r)).toBe(true);
    }
  });
  it('does not wait when there is no delay', async () => {
    const { page } = setup([cues(reply())]);
    expect((await page.fetch(API)).status).toBe(200);
  });
});

describe('AC-20 no hidden delay limit', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  it('does not fire early for a delay over 2,147,483,647 ms', async () => {
    const { page } = setup([cues(reply({ delay: 2_147_483_648 }))]);
    let done = false;
    void page.fetch(API).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(2_147_483_647);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
  });
  it('waits a delay of many times the limit', async () => {
    const { page } = setup([cues(reply({ delay: 3 * 2_147_483_647 + 5 }))]);
    let done = false;
    void page.fetch(API).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(3 * 2_147_483_647 + 4);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
  });
});

describe('AC-21 abort during a delay', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  it('ends at once and never calls the server, also for a real cue', async () => {
    const { page, real } = setup([cues({ type: 'real', delay: 1000 })]);
    const control = new AbortController();
    const pending = page.fetch(API, { signal: control.signal });
    await vi.advanceTimersByTimeAsync(10);
    control.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(real).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('AC-22 network-error and block', () => {
  it.each(['network-error', 'block'] as const)('%s rejects with TypeError: Failed to fetch and the server is not called', async (kind) => {
    const { page, real } = setup([cues({ type: 'fault', kind })]);
    const error = await page.fetch(API).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toBe('Failed to fetch');
    expect(real).not.toHaveBeenCalled();
  });
});

describe('AC-23 timeout fault', () => {
  it('never answers until the page aborts', async () => {
    vi.useFakeTimers();
    try {
      const { page, real } = setup([cues({ type: 'fault', kind: 'timeout' })]);
      const control = new AbortController();
      let state = 'pending';
      const run = page.fetch(API, { signal: control.signal }).then(() => (state = 'done'), (e: Error) => (state = e.name));
      void page.fetch(API); // without a signal it just never settles
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(state).toBe('pending');
      control.abort();
      await run;
      expect(state).toBe('AbortError');
      expect(real).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('AC-24 cut-body', () => {
  const cut = (over: object) => cues({ type: 'fault', kind: 'cut-body', bytes: 3, ...over } as CueDef);
  it('with a body: exactly N bytes, status (200 by default) and headers, without the server, then a TypeError', async () => {
    const { page, real } = setup([cut({ text: 'héllo', headers: { 'x-a': '1' } })]);
    const res = await page.fetch(API);
    expect([res.status, res.headers.get('x-a')]).toEqual([200, '1']);
    const r = await drain(res);
    expect(r.bytes).toEqual(enc('héllo').slice(0, 3));
    expect(r.error).toBeInstanceOf(TypeError);
    expect(real).not.toHaveBeenCalled();
  });
  it('uses the given status and every body kind', async () => {
    for (const body of [{ json: { a: 1 } }, { base64: btoa('abcdef') }]) {
      const res = await setup([cut({ status: 206, ...body })]).page.fetch(API);
      expect(res.status).toBe(206);
      const r = await drain(res);
      expect(r.bytes.length).toBe(3);
      expect(r.error).toBeInstanceOf(TypeError);
    }
  });
  it('N of at least the body length ends the same way after the whole body', async () => {
    for (const bytes of [5, 50]) {
      const r = await drain(await setup([cut({ bytes, text: 'hello' })]).page.fetch(API));
      expect(r.bytes).toEqual(enc('hello'));
      expect(r.error).toBeInstanceOf(TypeError);
    }
  });
  it('0 bytes fails at once', async () => {
    const r = await drain(await setup([cut({ bytes: 0, text: 'hello' })]).page.fetch(API));
    expect([r.bytes, r.error]).toEqual([[], expect.any(TypeError)]);
  });
  it('text() and json() fail with a TypeError', async () => {
    await expect((await setup([cut({ text: 'hello' })]).page.fetch(API)).text()).rejects.toBeInstanceOf(TypeError);
  });
  it('without a body: the real response is cut after N bytes', async () => {
    const { page, real } = setup([cut({ bytes: 4 })], {}, realOf(() => new Response('0123456789', { status: 202, headers: { 'x-real': '1' } })));
    const res = await page.fetch(API);
    expect([res.status, res.headers.get('x-real')]).toEqual([202, '1']);
    const r = await drain(res);
    expect(r.bytes).toEqual(enc('0123'));
    expect(r.error).toBeInstanceOf(TypeError);
    expect(real).toHaveBeenCalledTimes(1);
    const whole = await drain(await setup([cut({ bytes: 99 })], {}, realOf(() => new Response('0123'))).page.fetch(API));
    expect(whole.bytes).toEqual(enc('0123'));
    expect(whole.error).toBeInstanceOf(TypeError);
  });
});

describe('AC-25 and AC-26 request body changes', () => {
  const change = (body: BodyChangeDef, over: Partial<MockDef> = {}) => mock({ request: { body }, ...over });
  const sent = async (real: ReturnType<typeof realOf>) => {
    const request = real.mock.calls[0]![0] as Request;
    return { request, body: await request.text() };
  };
  const post = (body: unknown, headers: Record<string, string> = {}) => ({ method: 'POST', body: body as BodyInit, headers });

  it('replaces the body with json, text or base64', async () => {
    for (const [body, want] of [
      [{ type: 'replace', json: { a: 1 } }, '{"a":1}'],
      [{ type: 'replace', text: 'new' }, 'new'],
      [{ type: 'replace', base64: btoa('bin') }, 'bin'],
    ] as [BodyChangeDef, string][]) {
      const real = realOf();
      const { page } = setup([change(body)], {}, real);
      await page.fetch(API, post('old'));
      expect((await sent(real)).body).toBe(want);
      expect(real).toHaveBeenCalledTimes(1);
    }
  });
  it('json-patches and merge-patches the original body', async () => {
    for (const [body, want] of [
      [{ type: 'json-patch', ops: [{ op: 'replace', path: '/a', value: 2 }, { op: 'add', path: '/l/-', value: 3 }] }, { a: 2, l: [1, 3] }],
      [{ type: 'merge-patch', patch: { a: 2, l: null, n: 1 } }, { a: 2, n: 1 }],
    ] as [BodyChangeDef, unknown][]) {
      const real = realOf();
      const { page } = setup([change(body)], {}, real);
      await page.fetch(API, post('{"a":1,"l":[1]}', { 'content-type': 'application/json' }));
      expect(JSON.parse((await sent(real)).body)).toEqual(want);
    }
  });
  it('works with a Request input, and while waiting for the mocks', async () => {
    const real = realOf();
    const { page } = setup([change({ type: 'replace', text: 'new' })], {}, real);
    await page.fetch(new Request(API, { method: 'POST', body: 'old' }));
    expect((await sent(real)).body).toBe('new');

    vi.useFakeTimers();
    try {
      const late = realOf();
      const page2 = { fetch: late as typeof fetch };
      const stage = installFetch(page2);
      const pending = page2.fetch(API, post('old'));
      stage.setMocks([change({ type: 'replace', text: 'late' })]);
      await pending;
      expect((await sent(late)).body).toBe('late');
    } finally {
      vi.useRealTimers();
    }
  });
  it('sets content-type: application/json on a JSON replace unless the page set one; a patch keeps the page type', async () => {
    const cases: [BodyChangeDef, Record<string, string>, string | null][] = [
      [{ type: 'replace', json: { a: 1 } }, {}, 'application/json'],
      [{ type: 'replace', json: { a: 1 } }, { 'content-type': 'text/x-mine' }, 'text/x-mine'],
      [{ type: 'replace', text: 'x' }, { 'content-type': 'text/x-mine' }, 'text/x-mine'],
      [{ type: 'merge-patch', patch: { a: 2 } }, { 'content-type': 'text/x-mine' }, 'text/x-mine'],
      [{ type: 'merge-patch', patch: { a: 2 } }, {}, 'text/plain;charset=UTF-8'],
    ];
    for (const [body, headers, want] of cases) {
      const real = realOf();
      const { page } = setup([change(body)], {}, real);
      await page.fetch(API, post('{"a":1}', headers));
      expect((await sent(real)).request.headers.get('content-type'), JSON.stringify([body, headers])).toBe(want);
    }
  });
  it('keeps other headers, method, credentials and abort', async () => {
    const real = realOf();
    const { page } = setup([change({ type: 'replace', json: { a: 1 } })], {}, real);
    const control = new AbortController();
    await page.fetch(API, { method: 'PUT', body: 'old', headers: { 'x-a': '1', authorization: 'Bearer t' }, credentials: 'include', signal: control.signal });
    const { request } = await sent(real);
    expect([request.method, request.headers.get('x-a'), request.headers.get('authorization'), request.credentials]).toEqual(['PUT', '1', 'Bearer t', 'include']);
    expect(request.signal.aborted).toBe(false);
    control.abort();
    expect(request.signal.aborted).toBe(true);
  });
  it('sends the body unchanged and notes it when the original is not JSON or a patch fails', async () => {
    const cases: BodyChangeDef[] = [
      { type: 'merge-patch', patch: { a: 1 } },
      { type: 'json-patch', ops: [{ op: 'replace', path: '/a', value: 1 }] },
    ];
    for (const [i, body] of cases.entries()) {
      const real = realOf();
      const { page, onNote } = setup([change(body)], {}, real);
      await page.fetch(API, post('not json'));
      expect((await sent(real)).body).toBe('not json');
      expect(onNote, String(i)).toHaveBeenCalledWith('m', expect.stringContaining('not changed'));
    }
    const real = realOf();
    const { page, onNote } = setup([change({ type: 'json-patch', ops: [{ op: 'test', path: '/a', value: 2 }, { op: 'replace', path: '/a', value: 9 }] })], {}, real);
    await page.fetch(API, post('{"a":1}'));
    expect((await sent(real)).body).toBe('{"a":1}');
    expect(onNote).toHaveBeenCalledTimes(1);
  });
  it('sends GET and HEAD unchanged with a note', async () => {
    for (const method of ['GET', 'HEAD']) {
      const real = realOf();
      const { page, onNote } = setup([change({ type: 'replace', text: 'x' })], {}, real);
      await page.fetch(API, { method });
      expect([(await sent(real)).request.method, (await sent(real).catch(() => ({ body: '' }))).body]).toEqual([method, '']);
      expect(onNote).toHaveBeenCalledWith('m', expect.stringContaining(method));
    }
  });
  it('body conditions see the original body', async () => {
    const real = realOf();
    const m = change({ type: 'replace', text: 'changed' }, { match: { body: { equals: 'original' } } });
    const { page } = setup([m], {}, real);
    await page.fetch(API, post('original'));
    expect((await sent(real)).body).toBe('changed');
    await page.fetch(API, post('changed'));
    expect(real).toHaveBeenCalledTimes(2);
    expect(((real.mock.calls[1] as unknown[])[1] as RequestInit).body).toBe('changed'); // no match: passed as it came
  });
  it('a request change does not apply to a mocked response', async () => {
    const real = realOf();
    const { page } = setup([change({ type: 'replace', text: 'x' }, { sequence: { pick: 'order', cues: [reply({ text: 'mine' })] } })], {}, real);
    expect(await (await page.fetch(API, post('o'))).text()).toBe('mine');
    expect(real).not.toHaveBeenCalled();
  });
});

describe('patches', () => {
  const j = (change: BodyChangeDef, doc: unknown) => JSON.parse(patchJson(change, JSON.stringify(doc)));
  const ops = (...list: object[]): BodyChangeDef => ({ type: 'json-patch', ops: list as never });
  it('RFC 7396 examples', () => {
    const merge = (patch: unknown, doc: unknown) => j({ type: 'merge-patch', patch } as BodyChangeDef, doc);
    expect(merge({ a: 'z', c: { f: null } }, { a: 'b', c: { d: 'e', f: 'g' } })).toEqual({ a: 'z', c: { d: 'e' } });
    expect(merge({ a: [1] }, { a: { b: 1 } })).toEqual({ a: [1] });
    expect(merge(['g'], { a: 1 })).toEqual(['g']);
    expect(merge({ a: 1 }, 'string')).toEqual({ a: 1 });
    expect(merge({ a: { bb: { ccc: null } } }, { a: { bb: { ccc: 1, d: 2 } } })).toEqual({ a: { bb: { d: 2 } } });
    expect(merge({ a: null }, {})).toEqual({});
  });
  it('RFC 6902 operations', () => {
    expect(j(ops({ op: 'add', path: '/baz', value: 'qux' }), { foo: 'bar' })).toEqual({ foo: 'bar', baz: 'qux' });
    expect(j(ops({ op: 'add', path: '/foo/1', value: 'qux' }), { foo: ['bar', 'baz'] })).toEqual({ foo: ['bar', 'qux', 'baz'] });
    expect(j(ops({ op: 'add', path: '/foo/-', value: 'qux' }), { foo: ['bar'] })).toEqual({ foo: ['bar', 'qux'] });
    expect(j(ops({ op: 'remove', path: '/baz' }), { baz: 'qux', foo: 'bar' })).toEqual({ foo: 'bar' });
    expect(j(ops({ op: 'remove', path: '/foo/1' }), { foo: ['bar', 'qux', 'baz'] })).toEqual({ foo: ['bar', 'baz'] });
    expect(j(ops({ op: 'replace', path: '/baz', value: 'boo' }), { baz: 'qux' })).toEqual({ baz: 'boo' });
    expect(j(ops({ op: 'move', from: '/foo/waldo', path: '/qux/thud' }), { foo: { bar: 'baz', waldo: 'fred' }, qux: { corge: 'grault' } })).toEqual({ foo: { bar: 'baz' }, qux: { corge: 'grault', thud: 'fred' } });
    expect(j(ops({ op: 'move', from: '/foo/1', path: '/foo/3' }), { foo: ['all', 'grass', 'cows', 'eat'] })).toEqual({ foo: ['all', 'cows', 'eat', 'grass'] });
    expect(j(ops({ op: 'copy', from: '/foo/waldo', path: '/qux/thud' }), { foo: { waldo: 'fred' }, qux: {} })).toEqual({ foo: { waldo: 'fred' }, qux: { thud: 'fred' } });
    expect(j(ops({ op: 'test', path: '/a/b', value: [1, { c: 2 }] }, { op: 'replace', path: '', value: 1 }), { a: { b: [1, { c: 2 }] } })).toBe(1);
    expect(j(ops({ op: 'add', path: '/a~1b/c~0d', value: 1 }), { 'a/b': {} })).toEqual({ 'a/b': { 'c~d': 1 } });
  });
  it('is all or nothing and throws a plain reason', () => {
    const doc = { a: 1 };
    const text = JSON.stringify(doc);
    for (const bad of [
      ops({ op: 'replace', path: '/a', value: 2 }, { op: 'remove', path: '/zzz' }),
      ops({ op: 'test', path: '/a', value: 2 }),
      ops({ op: 'add', path: '/x/y', value: 1 }),
      ops({ op: 'add', path: 'no-slash', value: 1 }),
      ops({ op: 'add', path: '/a' }),
      ops({ op: 'move', from: '/a', path: '/a/b' }),
      ops({ op: 'add', path: '/l/5', value: 1 }),
    ]) expect(() => patchJson(bad, JSON.stringify({ a: 1, l: [] })), JSON.stringify(bad)).toThrow(/patch step \d \(\w+\) failed/);
    expect(() => patchJson(ops(), 'nope')).toThrow('the body is not JSON');
    expect(text).toBe('{"a":1}');
  });
  it('is safe against __proto__', () => {
    const merged = patchJson({ type: 'merge-patch', patch: JSON.parse('{"__proto__":{"polluted":1},"a":{"__proto__":{"x":1}}}') }, '{}');
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(JSON.parse(merged)).toEqual(JSON.parse('{"__proto__":{"polluted":1},"a":{"__proto__":{"x":1}}}'));
    const out = patchJson(ops({ op: 'add', path: '/__proto__/polluted', value: 1 }, { op: 'add', path: '/__proto__', value: { y: 1 } }) as BodyChangeDef, '{"__proto__":{}}');
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(({} as Record<string, unknown>)['y']).toBeUndefined();
    expect(Object.getPrototypeOf(JSON.parse(out))).toBe(Object.prototype);
  });
});

describe('#236 early calls and body conditions', () => {
  afterEach(() => void vi.useRealTimers());

  const bodyMock = (body: object): MockDef => mock({ match: { body }, sequence: { pick: 'order', cues: [reply({ text: 'mocked' })] } });
  const A = '{"operationName":"A"}';
  const B = '{"operationName":"B"}';
  const onA = bodyMock({ json: { operationName: 'A' } });
  const post = (body: BodyInit, headers: Record<string, string> = {}) => ({ method: 'POST', body, headers, duplex: 'half' }) as RequestInit;
  const req = (body: BodyInit, headers?: Record<string, string>) => new Request(API, post(body, headers));
  const finite = (text: string) => new ReadableStream<Uint8Array>({ start: (c) => (c.enqueue(new TextEncoder().encode(text)), c.close()) });
  const form = (value: string) => {
    const f = new FormData();
    f.set('a', value);
    return f;
  };
  /** A page whose mocks have not arrived yet. */
  function waiting() {
    const real = realOf();
    const page = { fetch: real as typeof fetch };
    return { real, page, stage: installFetch(page) };
  }
  /** Calls fetch before the mocks arrive, then gives them. */
  async function early(m: MockDef, input: RequestInfo | URL, init?: RequestInit) {
    const { real, page, stage } = waiting();
    const pending = page.fetch(input, init);
    stage.setMocks([m]);
    return { text: await (await pending).text(), real };
  }
  /** The body the real server got, from whatever arguments the real fetch was called with. */
  const got = (real: ReturnType<typeof realOf>) => new Request(...(real.mock.calls[0]! as [RequestInfo, RequestInit?])).text();

  it('#236 AC-1: an early Request matches by its body', async () => {
    const { text, real } = await early(onA, req(A));
    expect(text).toBe('mocked');
    expect(real).not.toHaveBeenCalled();
  });

  it('#236 AC-2: an early call with an address and a body matches', async () => {
    const { text, real } = await early(onA, API, post(A));
    expect(text).toBe('mocked');
    expect(real).not.toHaveBeenCalled();
  });

  it.each([['{}', {}], ['body: null', { body: null }]])('#236 AC-3: with init %s the body of the Request is matched', async (_n, init) => {
    expect((await early(onA, req(A), init)).text).toBe('mocked');
  });

  it('#236 AC-3: with init.body set only init.body is matched', async () => {
    expect((await early(onA, req(B), { body: A })).text).toBe('mocked');
    const other = await early(onA, req(A), { body: B });
    expect(other.text).toBe('real');
    expect(await got(other.real)).toBe(B);
  });

  it.each(['no match', 'mocks never arrive', 'empty list'])('#236 AC-4: the real server gets the whole request: %s', async (how) => {
    vi.useFakeTimers();
    const { real, page, stage } = waiting();
    const pending = page.fetch(req(B, { 'x-a': '1' }));
    if (how === 'no match') stage.setMocks([onA]);
    else if (how === 'empty list') stage.setMocks([]);
    else await vi.advanceTimersByTimeAsync(300);
    expect(await (await pending).text()).toBe('real');
    expect(real).toHaveBeenCalledTimes(1);
    const sent = new Request(...(real.mock.calls[0]! as [RequestInfo, RequestInit?]));
    expect([sent.method, sent.url, sent.headers.get('x-a'), await sent.text()]).toEqual(['POST', API, '1', B]);
  });

  it.each([
    ['FormData, address', () => form('whole'), () => API as RequestInfo],
    ['FormData, Request', () => form('whole'), () => req('old')],
    ['stream, address', () => finite('whole'), () => API as RequestInfo],
    ['stream, Request', () => finite('whole'), () => req('old')],
  ])('#236 AC-5: init.body is not read for matching: %s', async (_n, body, input) => {
    const read = vi.spyOn(Response.prototype, 'text');
    const clone = vi.spyOn(Request.prototype, 'clone');
    const { real, page, stage } = waiting();
    const pending = page.fetch(input(), post(body()));
    stage.setMocks([bodyMock({ contains: '' })]);
    await pending;
    expect([read.mock.calls.length, clone.mock.calls.length]).toEqual([0, 0]);
    read.mockRestore();
    clone.mockRestore();
    expect(real).toHaveBeenCalledTimes(1);
    expect(await got(real)).toContain('whole');
  });

  it.each([
    ['FormData', () => form('whole')],
    ['stream', () => finite('whole')],
  ])('#236 AC-6: a Request made with %s gives the same result early and late', async (_n, body) => {
    for (const [wanted, result] of [['whole', 'mocked'], ['zzz', 'real']] as const) {
      const m = bodyMock({ contains: wanted });
      const soon = await early(m, req(body()));
      const late = setup([m]);
      expect([soon.text, await (await late.page.fetch(req(body()))).text()]).toEqual([result, result]);
      if (result === 'real') expect(await got(soon.real)).toContain('whole');
    }
  });

  it('#236 AC-7: an early Request with a used body rejects and nothing is sent', async () => {
    const used = req(A);
    await used.text();
    let expected: unknown;
    try {
      new Request(used);
    } catch (error) {
      expected = error;
    }
    const { real, page, stage } = waiting();
    const pending = page.fetch(used);
    stage.setMocks([onA]);
    await expect(pending).rejects.toThrow(TypeError);
    await expect(pending).rejects.toThrow((expected as Error).message);
    expect(real).not.toHaveBeenCalled();
  });
});
