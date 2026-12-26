import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkRecord, decodeRecord, decodeRecording, installStage, RECORD_LIMIT, type CueDef, type MockDef, type RecordItem } from './index';
import { MAX_STREAM_STEPS, readRecording } from './har';

// Issue 22b: page capture for "Record this page". AC-5 (off: nothing read), AC-6 (on: real calls only, the page gets the
// same), AC-7 (no request header values or bodies leave), AC-8 (the message check).
const API = 'https://shop.test/api/items';
const SECRET = 'SeCrEt-VaLuE-42';
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const until = (fn: () => boolean) => vi.waitFor(() => expect(fn()).toBe(true), { timeout: 2000, interval: 2 });
const mock = (over: Partial<MockDef> = {}): MockDef => ({ id: 'm', name: 'm', enabled: true, match: { url: { type: 'exact', value: API } }, ...over });
const reply = (over: object = {}): CueDef => ({ type: 'response', status: 200, json: { via: 'mock' }, ...over }) as CueDef;

// --- small fakes of the browser objects the patches wrap ---
class FakeES extends EventTarget {
  static all: FakeES[] = [];
  readyState = 0;
  constructor(readonly url: string) {
    super();
    FakeES.all.push(this);
  }
  close() {
    this.readyState = 2;
  }
}
class FakeWS extends EventTarget {
  static all: FakeWS[] = [];
  readyState = 0;
  constructor(readonly url: string) {
    super();
    FakeWS.all.push(this);
  }
  send() {}
  close() {
    this.readyState = 3;
  }
}
/** An XMLHttpRequest with getters on its prototype (as the patch reads them), answering at once with `FakeXHR.body`. */
class FakeXHR extends EventTarget {
  static body: unknown = '{"a":1}';
  static fail = false;
  upload = new EventTarget();
  sent: unknown;
  heads: string[] = [];
  #state = 0;
  #status = 0;
  #type: XMLHttpRequestResponseType = '';
  get readyState() { return this.#state; }
  get status() { return this.#status; }
  get statusText() { return 'OK'; }
  get responseURL() { return API; }
  get responseText() { return String(FakeXHR.body); }
  get response() { return this.#type === 'json' ? JSON.parse(String(FakeXHR.body)) : this.#type === '' || this.#type === 'text' ? String(FakeXHR.body) : FakeXHR.body; }
  get responseXML() { return null; }
  get responseType() { return this.#type; }
  set responseType(v: XMLHttpRequestResponseType) { this.#type = v; }
  get timeout() { return 0; }
  set timeout(_v: number) {}
  get withCredentials() { return false; }
  set withCredentials(_v: boolean) {}
  overrideMimeType() {}
  getResponseHeader() { return null; }
  getAllResponseHeaders() { return 'content-type: application/json\r\nx-real: 1\r\n'; }
  open() { this.#state = 1; }
  setRequestHeader(n: string) { this.heads.push(n); }
  abort() {}
  send(body?: unknown) {
    this.sent = body;
    setTimeout(() => {
      this.#state = 4;
      this.#status = FakeXHR.fail ? 0 : 200;
      this.dispatchEvent(new Event(FakeXHR.fail ? 'error' : 'load'));
      this.dispatchEvent(new Event('loadend'));
    }, 0);
  }
}

type Page = { fetch: typeof fetch; XMLHttpRequest: typeof XMLHttpRequest; EventSource: typeof EventSource; WebSocket: typeof WebSocket; location: { href: string } };

/** The page with a real-server fetch, XHR, EventSource and WebSocket, and the recording messages it sends. */
function setup(real: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = async () => new Response('{"real":true}', { headers: { 'content-type': 'application/json' } })) {
  FakeES.all = [];
  FakeWS.all = [];
  FakeXHR.body = '{"a":1}';
  FakeXHR.fail = false;
  const items: RecordItem[] = [];
  const page: Page = {
    fetch: vi.fn(real) as typeof fetch,
    XMLHttpRequest: FakeXHR as unknown as typeof XMLHttpRequest,
    EventSource: FakeES as unknown as typeof EventSource,
    WebSocket: FakeWS as unknown as typeof WebSocket,
    location: { href: 'https://shop.test/page' },
  };
  // Every message goes through the same strict check the bridge uses.
  const stage = installStage(page, { onRecord: (i) => items.push(checkRecord(JSON.parse(JSON.stringify(i)))!) });
  for (const sym of Object.getOwnPropertySymbols(EventTarget)) Object.defineProperty(page.WebSocket, sym, { value: (EventTarget as unknown as Record<symbol, unknown>)[sym] });
  const calls = () => items.filter((i): i is Extract<RecordItem, { op: 'call' }> => i.op === 'call').map((i) => i.call);
  return { page, stage, items, calls };
}
const xhr = (page: Page, url = API, type: XMLHttpRequestResponseType = '') =>
  new Promise<XMLHttpRequest>((done) => {
    const x = new page.XMLHttpRequest();
    x.open('POST', url);
    x.responseType = type;
    x.setRequestHeader('Authorization', `Bearer ${SECRET}`);
    x.addEventListener('loadend', () => done(x));
    x.send(`body=${SECRET}`);
  });

afterEach(() => vi.restoreAllMocks());

describe('AC-5 recording off: the page script reads nothing', () => {
  it('fetch gives the page its own promise and never clones; XHR, EventSource and WebSocket get no listener of ours', async () => {
    const clone = vi.spyOn(Response.prototype, 'clone');
    const listen = vi.spyOn(EventTarget.prototype, 'addEventListener');
    const { page, stage, items } = setup();
    stage.setMocks([]);
    stage.record(false);
    const before = listen.mock.calls.length;
    expect(await (await page.fetch(API)).json()).toEqual({ real: true });
    const ws = new page.WebSocket('wss://shop.test/ws');
    expect(ws).toBe(FakeWS.all[0]);
    const es = new page.EventSource(API);
    await tick(5);
    const x = await xhr(page);
    // No listener on a socket; on an XHR only the page's own (loadend) and the patch's existing one (loadstart).
    const added = listen.mock.calls.slice(before).map(([type], i) => [listen.mock.contexts[before + i], type] as const);
    expect(added.filter(([t, type]) => FakeWS.all.includes(t as FakeWS) || (t instanceof FakeXHR && !['loadend', 'loadstart'].includes(type)))).toEqual([]);
    expect(clone).not.toHaveBeenCalled();
    FakeES.all[0]!.dispatchEvent(new Event('open'));
    FakeES.all[0]!.dispatchEvent(new MessageEvent('message', { data: 'x' }));
    FakeWS.all[0]!.dispatchEvent(new Event('open'));
    expect([x.status, es.readyState, items]).toEqual([200, 0, []]);
  });
  it('the real fetch promise itself goes back to the page while off', async () => {
    const real = new Response('r');
    const promise = Promise.resolve(real);
    const { page, stage } = setup(() => promise);
    stage.setMocks([]);
    stage.record(false);
    expect(page.fetch(API)).toBe(promise);
  });
  it('before the bridge says, an answer is read only if recording is on by the time it comes', async () => {
    const clone = vi.spyOn(Response.prototype, 'clone');
    let answer!: (r: Response) => void;
    const { page, stage, calls } = setup(() => new Promise<Response>((r) => (answer = r)));
    stage.setMocks([]);
    const res = page.fetch(API);
    stage.record(false);
    answer(new Response('late'));
    expect(await (await res).text()).toBe('late');
    expect([clone.mock.calls.length, calls()]).toEqual([0, []]);
  });
  it('an XHR watched before the bridge says loses our listeners at once when the answer is off', async () => {
    const add = vi.spyOn(EventTarget.prototype, 'addEventListener');
    const remove = vi.spyOn(EventTarget.prototype, 'removeEventListener');
    const { page, stage, calls } = setup();
    stage.setMocks([]);
    const x = new page.XMLHttpRequest();
    x.open('GET', API);
    x.send();
    // Still in flight (the fake answers on a timer): only turning off can remove our listeners now.
    const ours = (spy: typeof add) => spy.mock.calls.filter((_, i) => spy.mock.contexts[i] === x && ['load', 'error', 'timeout', 'abort'].includes(spy.mock.calls[i]![0])).length;
    expect([ours(add), x.readyState]).toEqual([4, 1]);
    stage.record(false);
    expect(ours(remove)).toBe(4);
    await until(() => x.readyState === 4);
    expect(calls()).toEqual([]);
  });
  it('turning off stops reading a stream that is still open', async () => {
    let push!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start: (c) => void (push = c) });
    const { page, stage, items } = setup(async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } }));
    stage.setMocks([]);
    stage.record(true);
    const res = await page.fetch(API);
    push.enqueue(new TextEncoder().encode('data: 1\n\n'));
    await until(() => items.some((i) => i.op === 'part'));
    stage.record(false);
    push.enqueue(new TextEncoder().encode('data: 2\n\n'));
    push.close();
    // The page still reads everything; nothing more is recorded.
    expect(await res.text()).toBe('data: 1\n\ndata: 2\n\n');
    expect(items.filter((i) => i.op === 'part')).toHaveLength(1);
  });
});

describe('AC-6 recording on: real calls are caught, the page gets the same', () => {
  it('fetch: the page gets the very same Response; the call has status, headers and body', async () => {
    const real = new Response('{"real":true}', { status: 201, headers: { 'content-type': 'application/json', 'x-real': '1' } });
    const { page, stage, calls } = setup(async () => real);
    stage.setMocks([]);
    stage.record(true);
    const res = await page.fetch(API, { method: 'post' });
    expect(res).toBe(real);
    expect([res.status, res.bodyUsed, await res.text()]).toEqual([201, false, '{"real":true}']);
    await until(() => calls().length === 1);
    expect(calls()[0]).toMatchObject({ kind: 'fetch', method: 'POST', url: API, status: 201, headers: [['content-type', 'application/json'], ['x-real', '1']], requestHeaderNames: [], body: { text: '{"real":true}' } });
  });
  it('a body the page never reads is still caught, and the page can read it later', async () => {
    const { page, stage, calls } = setup(async () => new Response(new Uint8Array([0, 255, 1])));
    stage.setMocks([]);
    stage.record(true);
    const res = await page.fetch(API);
    await until(() => calls().length === 1);
    expect(calls()[0]!.body).toEqual({ base64: 'AP8B' });
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([0, 255, 1]);
  });
  it('mocked and aborted calls are not caught; real ones next to a mock are; a failed one has status 0', async () => {
    const { page, stage, calls } = setup(async (input, init) => {
      if (String(input).includes('fail')) throw new TypeError('Failed to fetch');
      if (init?.signal?.aborted) throw new DOMException('stop', 'AbortError');
      return new Response('real');
    });
    stage.setMocks([mock({ sequence: { pick: 'order', cues: [reply()] } })]);
    stage.record(true);
    expect(await (await page.fetch(API)).json()).toEqual({ via: 'mock' });
    expect(await (await page.fetch(`${API}/other`)).text()).toBe('real');
    const ac = new AbortController();
    ac.abort();
    await expect(page.fetch(`${API}/x`, { signal: ac.signal })).rejects.toThrow();
    await expect(page.fetch(`${API}/fail`)).rejects.toThrow('Failed to fetch');
    await until(() => calls().length === 2);
    await tick(5);
    expect(calls().map((c) => [c.url, c.status, c.body])).toEqual([
      [`${API}/other`, 200, { text: 'real' }],
      [`${API}/fail`, 0, undefined],
    ]);
  });
  it('an SSE stream: the page gets every chunk as it comes; parts keep their arrival time and the end', async () => {
    let push!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start: (c) => void (push = c) });
    const { page, stage, items, calls } = setup(async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } }));
    stage.setMocks([]);
    stage.record(true);
    const res = await page.fetch(API);
    const reader = res.body!.getReader();
    const got: string[] = [];
    const read = (async () => {
      for (;;) {
        const r = await reader.read();
        if (r.done) return;
        got.push(new TextDecoder().decode(r.value));
      }
    })();
    push.enqueue(new TextEncoder().encode('data: {"tok'));
    await tick(40);
    push.enqueue(new TextEncoder().encode('en":"a"}\n\n'));
    await tick(5);
    push.close();
    await read;
    expect(got).toEqual(['data: {"tok', 'en":"a"}\n\n']);
    await until(() => items.some((i) => i.op === 'end'));
    const parts = items.filter((i) => i.op === 'part').map((i) => (i as Extract<RecordItem, { op: 'part' }>).part);
    expect(parts.map((p) => p.text)).toEqual(['data: {"tok', 'en":"a"}\n\n']);
    expect(parts[1]!.at - parts[0]!.at).toBeGreaterThanOrEqual(35);
    expect(calls()[0]!.stream).toMatchObject({ parts: [], end: 'never' });
    expect(items.at(-1)).toMatchObject({ op: 'end', end: 'close' });
  });
  it('XHR: the answer as the page read it; a failed one has status 0', async () => {
    const { page, stage, calls } = setup();
    stage.setMocks([]);
    stage.record(true);
    const x = await xhr(page);
    expect([x.status, x.responseText]).toEqual([200, '{"a":1}']);
    await xhr(page, API, 'json');
    FakeXHR.body = new Uint8Array([1, 2, 250]).buffer;
    await xhr(page, API, 'arraybuffer');
    FakeXHR.body = '<a/>';
    await xhr(page, API, 'document');
    FakeXHR.fail = true;
    await xhr(page);
    await until(() => calls().length === 5);
    expect(calls().map((c) => [c.kind, c.method, c.status, c.body, c.bodyMissing])).toEqual([
      ['xhr', 'POST', 200, { text: '{"a":1}' }, undefined],
      ['xhr', 'POST', 200, { text: '{"a":1}' }, undefined],
      ['xhr', 'POST', 200, { base64: 'AQL6' }, undefined],
      ['xhr', 'POST', 200, undefined, true],
      ['xhr', 'POST', 0, undefined, undefined],
    ]);
    expect(calls()[0]!.headers).toEqual([['content-type', 'application/json'], ['x-real', '1']]);
  });
  it('EventSource: open, events (named ones the page listens to) and a reconnect, through the existing relay', async () => {
    const { page, stage, items, calls } = setup();
    stage.setMocks([]);
    stage.record(true);
    const es = new page.EventSource(API);
    const seen: string[] = [];
    es.addEventListener('price', (e) => seen.push((e as MessageEvent).data));
    es.onmessage = (e) => seen.push(e.data);
    await tick(5);
    const real = FakeES.all[0]!;
    real.readyState = 1;
    real.dispatchEvent(new Event('open'));
    real.dispatchEvent(new MessageEvent('message', { data: 'm1', lastEventId: '4' }));
    real.dispatchEvent(new MessageEvent('price', { data: 'p1' }));
    real.readyState = 0;
    real.dispatchEvent(new Event('error'));
    real.readyState = 1;
    real.dispatchEvent(new Event('open'));
    real.dispatchEvent(new MessageEvent('message', { data: 'm2' }));
    expect(seen).toEqual(['m1', 'p1', 'm2']);
    expect(calls().map((c) => [c.kind, c.status])).toEqual([['eventsource', 200], ['eventsource', 200]]);
    expect(items.filter((i) => i.op !== 'call').map((i) => (i.op === 'part' ? [i.id, i.part.text, i.part.event, i.part.id] : [i.id, i.end]))).toEqual([
      [1, 'm1', 'message', '4'],
      [1, 'p1', 'price', ''],
      [1, 'close'],
      [2, 'm2', 'message', ''],
    ]);
    es.close(); // closed by the page: no end
    real.dispatchEvent(new MessageEvent('message', { data: 'late' }));
    expect(items.filter((i) => i.id === 2)).toHaveLength(2);
  });
  it('WebSocket: server messages in order (text, binary, Blob) and the close, on the browser socket the page holds', async () => {
    const { page, stage, items, calls } = setup();
    stage.setMocks([]);
    stage.record(true);
    const ws = new page.WebSocket('wss://shop.test/ws');
    expect(ws).toBe(FakeWS.all[0]);
    const real = FakeWS.all[0]!;
    real.dispatchEvent(new Event('open'));
    real.dispatchEvent(new MessageEvent('message', { data: new Blob(['blob']) }));
    real.dispatchEvent(new MessageEvent('message', { data: 'hi' }));
    real.dispatchEvent(new MessageEvent('message', { data: new Uint8Array([1, 2, 3]).buffer }));
    real.dispatchEvent(new CloseEvent('close', { code: 4001, reason: 'bye', wasClean: true }));
    await until(() => items.some((i) => i.op === 'end'));
    expect(calls()[0]).toMatchObject({ kind: 'websocket', url: 'wss://shop.test/ws', status: 101 });
    expect(items.slice(1).map((i) => (i.op === 'part' ? i.part.text ?? i.part.base64 : i.op === 'end' ? [i.end, i.code, i.reason] : i.op))).toEqual(['YmxvYg==', 'hi', 'AQID', ['close', 4001, 'bye']]);
    // A socket the page closes itself has no end; listeners are gone.
    const remove = vi.spyOn(EventTarget.prototype, 'removeEventListener');
    const two = new page.WebSocket('wss://shop.test/ws2');
    FakeWS.all[1]!.dispatchEvent(new Event('open'));
    two.close();
    expect(remove.mock.calls.length).toBe(3);
    FakeWS.all[1]!.dispatchEvent(new CloseEvent('close', { code: 1000, wasClean: true }));
    await tick(5);
    expect(items.filter((i) => i.id === 2).map((i) => i.op)).toEqual(['call']);
  });
  it('a body over 1 MB: the first 1 MB on a character boundary, cut, with the size the server gave', async () => {
    const big = 'é'.repeat(600_000); // 1.2 MB
    const { page, stage, calls } = setup(async () => new Response(big, { headers: { 'content-length': String(1_200_000) } }));
    stage.setMocks([]);
    stage.record(true);
    const res = await page.fetch(API);
    await until(() => calls().length === 1);
    const c = calls()[0]!;
    expect([c.cut, c.size, (c.body as { text: string }).text.length]).toEqual([true, 1_200_000, 524_288]);
    expect(await res.text()).toBe(big);
  });
  it('recorded messages read into the same groups as a HAR (round trip)', async () => {
    const { page, stage, calls } = setup(async (input) => new Response(`{"n":"${String(input).slice(-1)}"}`, { headers: { 'content-type': 'application/json' } }));
    stage.setMocks([]);
    stage.record(true);
    for (const n of [1, 2]) await (await page.fetch(`${API}?n=${n}`)).text();
    await until(() => calls().length === 2);
    const read = readRecording(calls());
    expect(read.ok && read.file.groups.map((g) => [g.method, g.path, g.calls.length])).toEqual([['GET', '/api/items', 2]]);
  });
  it('a stream over the step cap: one part past it is sent, so the reading marks the stream cut', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000); // all at once: one step per part
    const { page, stage, items, calls } = setup();
    stage.setMocks([]);
    stage.record(true);
    new page.WebSocket('wss://shop.test/ws');
    const real = FakeWS.all[0]!;
    real.dispatchEvent(new Event('open'));
    for (let i = 0; i < MAX_STREAM_STEPS + 5; i++) real.dispatchEvent(new MessageEvent('message', { data: String(i) }));
    await tick(20);
    expect(items.filter((i) => i.op === 'part').length).toBeLessThanOrEqual(MAX_STREAM_STEPS + 1);
    const stream = { ...calls()[0]!.stream!, parts: items.flatMap((i) => (i.op === 'part' ? [i.part] : [])) };
    const read = readRecording([{ ...calls()[0]!, stream }]);
    expect(read.ok && JSON.stringify(read.file)).toContain('"cut":true');
  });
  it('a body read that throws never reaches the page as an unhandled rejection', async () => {
    const seen: unknown[] = [];
    const hear = (e: unknown) => seen.push(e);
    process.on('unhandledRejection', hear);
    try {
      const { page, stage, calls } = setup();
      stage.setMocks([]);
      stage.record(true);
      vi.spyOn(Response.prototype, 'clone').mockImplementation(() => {
        throw new TypeError('body used');
      });
      expect(await (await page.fetch(API)).json()).toEqual({ real: true });
      await tick(20);
      expect([seen, calls()]).toEqual([[], []]);
    } finally {
      process.off('unhandledRejection', hear);
    }
  });
  it('a buffer the page transfers in its own handler is still recorded (WebSocket and XHR)', async () => {
    const { page, stage, items, calls } = setup();
    stage.setMocks([]);
    stage.record(true);
    const ws = new page.WebSocket('wss://shop.test/ws');
    const gone = (b: ArrayBuffer) => void structuredClone(b, { transfer: [b] });
    ws.addEventListener('message', (e) => gone((e as MessageEvent).data as ArrayBuffer));
    const real = FakeWS.all[0]!;
    real.dispatchEvent(new Event('open'));
    const sent = new Uint8Array([1, 2, 3]).buffer;
    real.dispatchEvent(new MessageEvent('message', { data: sent }));
    expect(sent.byteLength).toBe(0); // the page took it
    await until(() => items.some((i) => i.op === 'part'));
    expect(items.find((i) => i.op === 'part')).toMatchObject({ part: { base64: 'AQID' } });
    FakeXHR.body = new Uint8Array([1, 2, 250]).buffer;
    await new Promise<void>((done) => {
      const x = new page.XMLHttpRequest();
      x.open('GET', API);
      x.responseType = 'arraybuffer';
      // The page's listener comes before ours (set before send).
      x.addEventListener('load', () => (gone(x.response as ArrayBuffer), done()));
      x.send();
    });
    await until(() => calls().some((c) => c.kind === 'xhr'));
    expect(calls().find((c) => c.kind === 'xhr')!.body).toEqual({ base64: 'AQL6' });
  });
});

describe('AC-7 request header values and bodies never leave the page script', () => {
  it('only sign-in header names, never values, bodies or other headers', async () => {
    const { page, stage, items } = setup(async () => new Response('ok'));
    stage.setMocks([]);
    stage.record(true);
    await (await page.fetch(API, { method: 'POST', headers: { Authorization: `Bearer ${SECRET}`, 'Proxy-Authorization': SECRET, 'x-api-key': SECRET }, body: `{"password":"${SECRET}"}` })).text();
    await (await page.fetch(new Request(API, { method: 'PUT', headers: { authorization: SECRET }, body: SECRET }))).text();
    await xhr(page);
    await until(() => items.length === 3);
    const text = JSON.stringify(items);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain('x-api-key');
    expect(items.map((i) => (i.op === 'call' ? i.call.requestHeaderNames : []))).toEqual([['authorization', 'proxy-authorization'], ['authorization'], ['authorization']]);
  });
  it('an opaque answer is "body not in file"; an opaque redirect is not caught', async () => {
    const opaque = Object.defineProperty(new Response(null), 'type', { value: 'opaque' });
    const redirect = Object.defineProperty(new Response(null), 'type', { value: 'opaqueredirect' });
    let n = 0;
    const { page, stage, calls } = setup(async () => (n++ === 0 ? opaque : redirect));
    stage.setMocks([]);
    stage.record(true);
    await page.fetch(API, { mode: 'no-cors' });
    await page.fetch(API, { redirect: 'manual' });
    await tick(5);
    expect(calls().map((c) => [c.status, c.bodyMissing, c.body])).toEqual([[200, true, undefined]]);
  });
  it('a recording that throws never reaches the page', async () => {
    const page = { fetch: vi.fn(async () => new Response('ok')) as unknown as typeof fetch };
    const stage = installStage(page, {
      onRecord: () => {
        throw new Error('broken');
      },
    });
    stage.setMocks([]);
    stage.record(true);
    expect(await (await page.fetch(API)).text()).toBe('ok');
    await tick(5);
  });
});

describe('AC-8 recording messages have an exact shape', () => {
  const call = { kind: 'fetch', method: 'GET', url: API, start: 1, status: 200, headers: [['a', 'b']], requestHeaderNames: ['cookie'], body: { text: 'x' } };
  const good: unknown[] = [
    { op: 'call', id: 1, call },
    { op: 'call', id: 2, call: { ...call, body: undefined, stream: { start: 2, parts: [], end: 'never' } } },
    { op: 'part', id: 2, part: { at: 3, base64: 'AA==' } },
    { op: 'part', id: 2, part: { at: 3, text: 'x', event: 'e', id: '' } },
    { op: 'end', id: 2, end: 'close', endAt: 4, code: 1000, reason: '' },
  ];
  it('takes exactly the right shapes', () => {
    for (const g of good) expect(checkRecord(JSON.parse(JSON.stringify(g))), JSON.stringify(g)).toBeDefined();
    expect(decodeRecord(JSON.stringify(good[0]))).toEqual(good[0]);
    expect([decodeRecording('{"on":true}'), decodeRecording('{"on":false}')]).toEqual([true, false]);
  });
  it('refuses anything else', () => {
    const bad: unknown[] = [
      null, [], 'x', { op: 'call', id: 0, call }, { op: 'call', id: 1.5, call }, { op: 'call', id: 1, call, x: 1 }, { op: 'other', id: 1 },
      { op: 'call', id: 1, call: { ...call, requestHeaderNames: ['x-api-key'] } },
      { op: 'call', id: 1, call: { ...call, kind: 'beacon' } },
      { op: 'call', id: 1, call: { ...call, extra: 1 } },
      { op: 'call', id: 1, call: { ...call, body: { text: 'a', base64: 'AA==' } } },
      { op: 'call', id: 1, call: { ...call, body: {} } },
      { op: 'call', id: 1, call: { ...call, headers: [['a']] } },
      { op: 'call', id: 1, call: { ...call, status: 1000 } },
      { op: 'call', id: 1, call: { ...call, stream: { start: 1, parts: [{ at: 1, text: 'x' }], end: 'never' } } },
      { op: 'call', id: 1, call: { ...call, stream: { start: 1, parts: [], end: 'close' } } },
      { op: 'part', id: 1, part: { at: 1 } },
      { op: 'part', id: 1, part: { at: 1, text: 'x', base64: 'AA==' } },
      { op: 'part', id: 1, part: { at: -1, text: 'x' } },
      { op: 'end', id: 1, end: 'never', endAt: 1 },
      { op: 'end', id: 1, end: 'close', endAt: 1, code: 1.5 },
      JSON.parse('{"op":"call","id":1,"call":{"__proto__":{}}}'),
    ];
    for (const b of bad) expect(checkRecord(b), JSON.stringify(b)).toBeUndefined();
    expect(decodeRecord(JSON.stringify({ op: 'call', id: 1, call: { ...call, body: { text: 'x'.repeat(RECORD_LIMIT) } } }))).toBeUndefined();
    for (const d of [undefined, 5, '{', '{"on":1}', '{"on":true,"x":1}']) expect(decodeRecording(d)).toBeUndefined();
  });
});

// Issue 227: a recorded call keeps the GraphQL operation name of the request, and nothing else of its body.
describe('#227 operation names in a recording', () => {
  const body = (name = 'GetCart', more: object = {}) => JSON.stringify({ operationName: name, query: `query ${name} { a }`, ...more });
  const bytes = (s: string) => new TextEncoder().encode(s);
  const post = (b: BodyInit) => ({ method: 'POST', body: b });
  const names = (calls: () => { operationName?: string }[]) => calls().map((c) => c.operationName);
  /** A page whose real server keeps the bodies it got. */
  function lab(respond: () => Response = () => new Response('ok')) {
    const got: string[] = [];
    const s = setup(async (input, init) => {
      got.push(await new Request(input, init).text());
      return respond();
    });
    return { ...s, got };
  }
  const sendXhr = (page: Page, sent: unknown, method = 'POST', type: XMLHttpRequestResponseType = '') =>
    new Promise<XMLHttpRequest>((done) => {
      const x = new page.XMLHttpRequest();
      x.open(method, API);
      x.responseType = type;
      x.addEventListener('loadend', () => done(x));
      x.send(sent as XMLHttpRequestBodyInit);
    });
  const padded = () => {
    const all = bytes(`__${body()}__`);
    return all.subarray(2, all.length - 2);
  };
  const kinds: [string, () => BodyInit][] = [
    ['string', () => body()],
    ['Blob', () => new Blob([body()])],
    ['ArrayBuffer', () => bytes(body()).buffer as ArrayBuffer],
    ['typed array', padded],
    ['DataView', () => new DataView(bytes(body()).buffer as ArrayBuffer)],
  ];
  const states: [string, () => readonly MockDef[] | undefined][] = [
    ['no mocks', () => []],
    ['mocks that do not match', () => [mock({ match: { url: { type: 'exact', value: `${API}/no` } } })]],
    ['a body mock that does not match', () => [mock({ match: { body: { json: { operationName: 'Other' } } } })]],
    ['before the mocks arrive', () => undefined],
  ];

  describe.each(states)('AC-9: %s', (_, mocks) => {
    const ways: [string, (page: Page, b: BodyInit) => Promise<unknown>][] = [
      ['fetch(url, init)', (page, b) => page.fetch(API, post(b))],
      ['fetch(Request)', (page, b) => page.fetch(new Request(API, post(b)))],
      ['fetch(Request, init) with a new body', (page, b) => page.fetch(new Request(API, post(body('Old'))), { body: b })],
      ['XHR', (page, b) => sendXhr(page, b)],
    ];
    it.each(ways)('%s', async (way, send) => {
      for (const [kind, make] of kinds) {
        const { page, stage, calls, got } = lab();
        const early = mocks() === undefined;
        if (!early) stage.setMocks(mocks()!);
        stage.record(true);
        const sent = send(page, make());
        if (early) stage.setMocks([]);
        await sent;
        await until(() => calls().length === 1);
        expect(names(calls), kind).toEqual(['GetCart']);
        if (way !== 'XHR') expect(got, kind).toEqual([body()]);
      }
    });
  });

  it('AC-9: fetch(Request) and fetch(Request, init) without a body keep the Request body name', async () => {
    const { page, stage, calls } = lab();
    stage.setMocks([]);
    stage.record(true);
    await page.fetch(new Request(API, post(body('A'))), {});
    await page.fetch(new Request(API, post(body('B'))), { body: null });
    await until(() => calls().length === 2);
    expect(names(calls).sort()).toEqual(['A', 'B']);
  });

  it('AC-10: FormData, stream and unreadable bodies give no name; a stream is never read by us', async () => {
    const reads = vi.spyOn(ReadableStream.prototype, 'getReader');
    const tees = vi.spyOn(ReadableStream.prototype, 'tee');
    const { page, stage, calls } = setup(async () => new Response(null, { status: 204 }));
    stage.setMocks([]);
    stage.record(true);
    const form = new FormData();
    form.set('operationName', 'A');
    const stream = new ReadableStream({ start: (c) => (c.enqueue(bytes(body())), c.close()) });
    const used = new Request(API, post(body()));
    await used.text();
    reads.mockClear();
    tees.mockClear();
    await page.fetch(API, post(form));
    await page.fetch(API, { method: 'POST', body: stream, duplex: 'half' } as RequestInit);
    await page.fetch(used);
    await page.fetch(new Request(API, post(form)));
    await page.fetch(new Request(API, post(new URLSearchParams({ operationName: 'A' }))));
    await sendXhr(page, form);
    await until(() => calls().length === 6);
    expect(names(calls)).toEqual(Array(6).fill(undefined));
    expect(calls().every((c) => !('operationName' in c))).toBe(true);
    expect([reads.mock.calls.length, tees.mock.calls.length, stream.locked]).toEqual([0, 0, false]);
    reads.mockRestore();
    tees.mockRestore();
  });

  it('AC-10: GET, a body over 1 MB, and a body with no usable name give none', async () => {
    const { page, stage, calls } = lab();
    stage.setMocks([]);
    stage.record(true);
    const big = body('A', { pad: 'x'.repeat(1024 * 1024) });
    for (const b of [big, new Blob([big]), bytes(big), body('  '), body('x'.repeat(201)), `[${body()}]`, 'text']) await page.fetch(API, post(b));
    await page.fetch(new Request(API, post(big)));
    await sendXhr(page, body(), 'GET');
    await until(() => calls().length === 9);
    expect(names(calls)).toEqual(Array(9).fill(undefined));
  });

  it('AC-11: a buffer the page changes after sending, and a body a mock changes, keep the name the page sent', async () => {
    const changed = mock({ request: { body: { type: 'replace', text: body('Changed') } }, sequence: { pick: 'order', cues: [{ type: 'real' }] } });
    for (const mocks of [[], [changed]]) {
      const { page, stage, calls, got } = lab();
      stage.setMocks(mocks);
      stage.record(true);
      for (const send of [(b: Uint8Array<ArrayBuffer>) => page.fetch(API, post(b)), (b: Uint8Array<ArrayBuffer>) => sendXhr(page, b)]) {
        const buffer = bytes(body());
        const sent = send(buffer);
        buffer.fill(32);
        await sent;
      }
      await until(() => calls().length === 2);
      expect(names(calls)).toEqual(['GetCart', 'GetCart']);
      if (mocks.length > 0) expect(got).toEqual([body('Changed')]);
    }
  });

  it('AC-11: fetch(Request) a mock changes keeps the name the page sent', async () => {
    const changed = mock({ request: { body: { type: 'replace', text: body('Changed') } }, sequence: { pick: 'order', cues: [{ type: 'real' }] } });
    const { page, stage, calls, got } = lab();
    stage.setMocks([changed]);
    stage.record(true);
    await page.fetch(new Request(API, post(body())));
    await until(() => calls().length === 1);
    expect([names(calls), got]).toEqual([['GetCart'], [body('Changed')]]);
  });

  it('AC-12: a failed call has the name too', async () => {
    const { page, stage, calls } = setup(async () => {
      throw new TypeError('Failed to fetch');
    });
    stage.setMocks([]);
    stage.record(true);
    await expect(page.fetch(API, post(body('A')))).rejects.toThrow('Failed to fetch');
    FakeXHR.fail = true;
    await sendXhr(page, body('B'));
    await until(() => calls().length === 2);
    expect(calls().map((c) => [c.status, c.operationName])).toEqual([[0, 'A'], [0, 'B']]);
  });

  it.each([['string', () => body() as BodyInit], ['Blob', () => new Blob([body()]) as BodyInit]])('AC-12: a streamed answer to a %s body has the name; parts keep order, times and end', async (_, make) => {
    let clock = 1000;
    vi.spyOn(Date, 'now').mockImplementation(() => clock++);
    const sse = () => new Response(new ReadableStream({ start: (c) => (c.enqueue(bytes('data: 1\n\n')), c.enqueue(bytes('data: 2\n\n')), c.close()) }), { headers: { 'content-type': 'text/event-stream' } });
    const { page, stage, items, calls } = setup(async () => sse());
    stage.setMocks([]);
    stage.record(true);
    await (await page.fetch(API, post(make()))).text();
    await until(() => items.some((i) => i.op === 'end'));
    expect(items.map((i) => i.op)).toEqual(['call', 'part', 'part', 'end']);
    expect(names(calls)).toEqual(['GetCart']);
    const ats = items.flatMap((i) => (i.op === 'part' ? [i.part.at] : i.op === 'end' ? [i.endAt] : []));
    expect(ats).toEqual([...ats].sort((a, b) => a - b));
    expect(items.flatMap((i) => (i.op === 'part' ? [i.part.text] : []))).toEqual(['data: 1\n\n', 'data: 2\n\n']);
  });

  it('AC-13: recording off reads and copies no request body and gives the real promise', async () => {
    const clone = vi.spyOn(Request.prototype, 'clone');
    const text = vi.spyOn(Blob.prototype, 'text');
    const decode = vi.spyOn(TextDecoder.prototype, 'decode');
    const promise = Promise.resolve(new Response('r'));
    const { page, stage, items } = setup(() => promise);
    stage.setMocks([]);
    stage.record(false);
    const request = new Request(API, post(body()));
    for (const sent of [page.fetch(request), page.fetch(API, post(body())), page.fetch(API, post(new Blob([body()]))), page.fetch(API, post(bytes(body())))]) expect(sent).toBe(promise);
    await sendXhr(page, bytes(body()).buffer);
    await tick(5);
    expect([clone.mock.calls.length, text.mock.calls.length, decode.mock.calls.length, items]).toEqual([0, 0, 0, []]);
  });

  it('AC-13: an error while reading the name never reaches the page', async () => {
    const seen: unknown[] = [];
    const hear = (e: unknown) => seen.push(e);
    process.on('unhandledRejection', hear);
    try {
      const { page, stage, calls } = setup(async () => new Response('ok'));
      stage.setMocks([]);
      stage.record(true);
      vi.spyOn(Blob.prototype, 'text').mockRejectedValue(new TypeError('unreadable'));
      vi.spyOn(Request.prototype, 'clone').mockImplementation(() => {
        throw new TypeError('body used');
      });
      expect(await (await page.fetch(API, post(new Blob([body()])))).text()).toBe('ok');
      expect(await (await page.fetch(new Request(API, post(body())))).text()).toBe('ok');
      await until(() => calls().length === 2);
      expect([names(calls), seen]).toEqual([[undefined, undefined], []]);
    } finally {
      process.off('unhandledRejection', hear);
    }
  });

  it.each(['application/vnd.platform+json', 'application/vnd.performance.information+json; charset=utf-8', 'application/transform+json'])('AC-9: a %s Request is not taken for a form', async (type) => {
    const { page, stage, calls } = lab();
    stage.setMocks([]);
    stage.record(true);
    await page.fetch(new Request(API, { method: 'POST', headers: { 'content-type': type }, body: body() }));
    await until(() => calls().length === 1);
    expect(names(calls)).toEqual(['GetCart']);
  });

  it('AC-13: a read that throws at once keeps the fetch error of the page', async () => {
    const failure = new TypeError('Failed to fetch');
    const { page, stage, calls } = setup(async () => {
      throw failure;
    });
    stage.setMocks([]);
    stage.record(true);
    vi.spyOn(Blob.prototype, 'text').mockImplementation(() => {
      throw new Error('page code');
    });
    await expect(page.fetch(API, post(new Blob([body()])))).rejects.toBe(failure);
    await until(() => calls().length === 1);
    expect(names(calls)).toEqual([undefined]);
  });

  it('AC-13: the text() of a Blob subclass of the page is not called', async () => {
    const own = vi.fn(async () => body('Other'));
    class PageBlob extends Blob {
      override text = own;
    }
    const { page, stage, calls } = lab();
    stage.setMocks([]);
    stage.record(true);
    await page.fetch(API, post(new PageBlob([body()])));
    await until(() => calls().length === 1);
    expect([names(calls), own.mock.calls.length]).toEqual([['GetCart'], 0]);
  });

  it.each([['a call', 'application/json'], ['a stream', 'text/event-stream']])('%s still waiting for its name does not reach the next recording', async (_, type) => {
    let finish!: (text: string) => void;
    vi.spyOn(Blob.prototype, 'text').mockImplementation(() => new Promise<string>((done) => (finish = done)));
    const sse = type === 'text/event-stream';
    const { page, stage, items } = setup(async () => new Response(sse ? 'data: 1\n\n' : null, { status: sse ? 200 : 204, headers: { 'content-type': type } }));
    stage.setMocks([]);
    stage.record(true);
    await (await page.fetch(API, post(new Blob([body()])))).text();
    await tick(10);
    stage.record(false);
    stage.record(true);
    finish(body());
    await tick(10);
    expect(items).toEqual([]);
  });

  it('AC-14: no message holds any part of the body but the name', async () => {
    const secret = JSON.stringify({ operationName: 'GetCart', query: 'MARK-query', variables: { a: 'MARK-variables' }, extensions: { b: 'MARK-extensions' } });
    const { page, stage, items } = setup(async () => new Response('ok'));
    stage.setMocks([]);
    stage.record(true);
    await page.fetch(API, post(secret));
    await page.fetch(new Request(API, post(secret)));
    await sendXhr(page, new Blob([secret]));
    await until(() => items.length === 3);
    expect(JSON.stringify(items)).not.toContain('MARK');
    expect(JSON.stringify(items)).toContain('GetCart');
  });

  it('AC-15: the check takes the name only as text of 1 to 200 characters', () => {
    const call = { kind: 'fetch', method: 'POST', url: API, start: 1, status: 200, headers: [], requestHeaderNames: [] };
    const check = (more: object) => checkRecord({ op: 'call', id: 1, call: { ...call, ...more } });
    for (const good of [{}, { operationName: 'a' }, { operationName: 'x'.repeat(200) }]) expect(check(good), JSON.stringify(good)).toBeDefined();
    for (const bad of ['', 'x'.repeat(201), 1, null, undefined, {}, ['a']]) expect(check({ operationName: bad }), String(bad)).toBeUndefined();
  });
});
