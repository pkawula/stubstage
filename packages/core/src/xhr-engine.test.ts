import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installStage, installXhr, type CueDef, type LogNote, type LogPost, type MockDef } from './index';

// Run B of issues 7-11: the XHR engine, against a small fake of the browser's XMLHttpRequest.
const API = 'https://shop.test/api/items';
const EVENTS = ['readystatechange', 'loadstart', 'progress', 'load', 'loadend', 'error', 'abort', 'timeout'];

interface Reply { status: number; headers?: Record<string, string>; body?: string }

/** The parts of XMLHttpRequest the engine relies on, with the event order of the standard. */
class Fake extends EventTarget {
  static all: Fake[] = [];
  static reply: (r: Fake) => Reply | 'hang' | 'error' = () => ({ status: 200, headers: { 'content-type': 'text/plain', 'x-real': '1' }, body: 'real' });
  static readonly UNSENT = 0;
  static readonly OPENED = 1;
  static readonly DONE = 4;
  upload = new EventTarget();
  sent: { method: string; url: string; headers: Record<string, string>; body: unknown; sync: boolean; timeout: number; credentials: boolean } | undefined;
  #h: Record<string, EventListener | null> = {};
  #state = 0;
  #status = 0;
  #bytes = new Uint8Array();
  #heads = new Headers();
  #type: XMLHttpRequestResponseType = '';
  #timeout = 0;
  #creds = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #req = { method: '', url: '', headers: {} as Record<string, string>, sync: false };
  #flag = false;
  #upPending = false;
  #hasBody = false;

  constructor() {
    super();
    Fake.all.push(this);
    for (const type of EVENTS)
      Object.defineProperty(this, `on${type}`, {
        get: () => this.#h[type] ?? null,
        set: (fn: EventListener | null) => {
          if (this.#h[type]) this.removeEventListener(type, this.#h[type]!);
          this.#h[type] = fn;
          if (fn) this.addEventListener(type, fn);
        },
      });
  }
  get readyState() { return this.#state; }
  get status() { return this.#status; }
  get statusText() { return this.#status ? 'OK' : ''; }
  get responseURL() { return this.#state === 4 && this.#status ? this.#req.url : ''; }
  get responseText() { return String.fromCharCode(...this.#bytes); }
  get response() { return this.#type === 'arraybuffer' ? this.#bytes.slice().buffer : this.responseText; }
  get responseXML() { return null; }
  get responseType() { return this.#type; }
  set responseType(v: XMLHttpRequestResponseType) { this.#type = v; }
  get timeout() { return this.#timeout; }
  set timeout(v: number) { this.#timeout = v; }
  get withCredentials() { return this.#creds; }
  set withCredentials(v: boolean) { this.#creds = v; }
  overrideMimeType() {}
  getResponseHeader(n: string) { return this.#heads.get(n); }
  getAllResponseHeaders() { return [...this.#heads].map(([k, v]) => `${k}: ${v}\r\n`).join(''); }
  open(method: string, url: string, async = true) {
    const was = this.#state;
    this.#state = 1;
    this.#flag = false;
    this.#req = { method: method.toUpperCase(), url: new URL(url, API).href, headers: {}, sync: !async };
    if (was !== 1) this.dispatchEvent(new Event('readystatechange'));
  }
  setRequestHeader(n: string, v: string) {
    if (this.#state !== 1 || this.#flag) throw new DOMException('bad state', 'InvalidStateError');
    this.#req.headers[n.toLowerCase()] = this.#req.headers[n.toLowerCase()] ? `${this.#req.headers[n.toLowerCase()]}, ${v}` : v;
  }
  send(body?: unknown) {
    if (this.#state !== 1 || this.#flag) throw new DOMException('bad state', 'InvalidStateError');
    this.#flag = true;
    this.sent = { ...this.#req, body, timeout: this.#timeout, credentials: this.#creds };
    const reply = Fake.reply(this);
    if (this.#req.sync) {
      if (reply === 'error' || reply === 'hang') throw new DOMException('net', 'NetworkError');
      this.#serve(reply, false);
      return;
    }
    this.dispatchEvent(new Event('loadstart'));
    this.#hasBody = body != null;
    this.#upPending = this.#hasBody;
    if (body != null) this.upload.dispatchEvent(new Event('loadstart'));
    if (this.#timeout > 0) this.#timer = setTimeout(() => this.#end('timeout'), this.#timeout);
    setTimeout(() => {
      if (reply === 'error') this.#end('error');
      else if (reply === 'hang') this.#uploaded();
      else this.#serve(reply, body != null);
    }, 0);
  }
  abort() {
    if (this.#state === 1 && this.#flag) this.#end('abort');
    else if (this.#state > 1 && this.#state < 4) this.#end('abort');
    if (this.#state === 4) this.#state = 0;
  }
  #uploaded() {
    if (!this.#upPending) return;
    this.#upPending = false;
    for (const t of ['progress', 'load', 'loadend']) this.upload.dispatchEvent(new Event(t));
  }
  #end(kind: string) {
    clearTimeout(this.#timer);
    const early = this.#state < 2;
    this.#state = 4;
    this.#flag = false;
    this.#status = 0;
    this.dispatchEvent(new Event('readystatechange'));
    // Like Chrome: a failure before the response ends the upload too, also when there was no body.
    if (early && (this.#upPending || !this.#hasBody)) for (const t of [kind, 'loadend']) this.upload.dispatchEvent(new Event(t));
    this.dispatchEvent(new Event(kind));
    this.dispatchEvent(new Event('loadend'));
  }
  #serve(r: Reply, upload: boolean) {
    clearTimeout(this.#timer);
    if (upload) this.#uploaded();
    this.#status = r.status;
    this.#heads = new Headers(r.headers);
    this.#bytes = new TextEncoder().encode(r.body ?? '');
    this.#state = 2;
    this.dispatchEvent(new Event('readystatechange'));
    this.#state = 3;
    this.dispatchEvent(new Event('readystatechange'));
    this.dispatchEvent(new Event('progress'));
    this.#state = 4;
    this.#flag = false;
    this.dispatchEvent(new Event('readystatechange'));
    this.dispatchEvent(new Event('load'));
    this.dispatchEvent(new Event('loadend'));
  }
}

const mock = (over: Partial<MockDef> = {}): MockDef => ({ id: 'm', name: 'm', enabled: true, match: { url: { type: 'exact', value: API } }, ...over });
const cues = (...list: CueDef[]): MockDef => mock({ sequence: { pick: 'order', cues: list } });
const reply = (over: object = {}): CueDef => ({ type: 'response', status: 200, ...over }) as CueDef;
const fault = (over: object): CueDef => ({ type: 'fault', ...over }) as CueDef;

function setup(mocks: MockDef[] | undefined, options: Parameters<typeof installXhr>[1] = {}) {
  Fake.all = [];
  Fake.reply = () => ({ status: 200, headers: { 'content-type': 'text/plain', 'x-real': '1' }, body: 'real' });
  const onNote = vi.fn();
  const onMissed = vi.fn();
  const page = { XMLHttpRequest: Fake as unknown as typeof XMLHttpRequest };
  const stage = installXhr(page, { onNote, onMissed, ...options });
  if (mocks) stage.setMocks(mocks);
  const X = page.XMLHttpRequest;
  /** Real requests that reached the fake server (not the hidden or never-sent objects). */
  const sentToServer = () => Fake.all.filter((f) => f.sent);
  return { X, onNote, onMissed, sentToServer, stage };
}

/** Records the events of a request, upload ones as `up:`. */
function record(x: XMLHttpRequest): string[] {
  const log: string[] = [];
  for (const t of EVENTS) {
    x.addEventListener(t, () => log.push(t === 'readystatechange' ? `rsc${x.readyState}` : t));
    x.upload.addEventListener(t, () => log.push(`up:${t}`));
  }
  return log;
}
const done = (x: XMLHttpRequest) => new Promise<void>((r) => x.addEventListener('loadend', () => r()));

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('AC-8 async answers', () => {
  it('gives status, headers, text, json, arraybuffer and blob', async () => {
    const { X, sentToServer } = setup([cues(reply({ status: 201, json: { a: 'é' }, headers: { 'x-a': '1', 'set-cookie': 'a=b' } }))]);
    const read = async (type: XMLHttpRequestResponseType) => {
      const x = new X();
      x.open('GET', API);
      x.responseType = type;
      const end = done(x);
      x.send();
      await vi.advanceTimersByTimeAsync(0);
      await end;
      return x;
    };
    const text = await read('');
    expect([text.readyState, text.status, text.statusText, text.responseURL, text.getResponseHeader('X-A'), text.getResponseHeader('set-cookie')]).toEqual([4, 201, 'Created', API, '1', null]);
    expect(text.getAllResponseHeaders()).toBe('content-type: application/json\r\nx-a: 1\r\n');
    expect(text.responseText).toBe('{"a":"é"}');
    expect((await read('json')).response).toEqual({ a: 'é' });
    expect(new TextDecoder().decode((await read('arraybuffer')).response as ArrayBuffer)).toBe('{"a":"é"}');
    const blob = (await read('blob')).response as Blob;
    expect([blob.type, await blob.text()]).toEqual(['application/json', '{"a":"é"}']);
    expect(() => (text as XMLHttpRequest & { responseXML: unknown }).responseXML).not.toThrow();
    expect(sentToServer()).toEqual([]);
  });
  it('throws for responseText of a json response and gives null json for bad text', async () => {
    const { X } = setup([cues(reply({ text: 'not json' }))]);
    const x = new X();
    x.open('GET', API);
    x.responseType = 'json';
    const end = done(x);
    x.send();
    await vi.advanceTimersByTimeAsync(0);
    await end;
    expect(x.response).toBeNull();
    expect(() => x.responseText).toThrow(expect.objectContaining({ name: 'InvalidStateError' }) as Error);
  });
  it('is an instance, has the constants and can be subclassed', () => {
    const { X } = setup([cues(reply())]);
    class Mine extends X {}
    expect(new Mine()).toBeInstanceOf(X);
    expect([X.UNSENT, X.OPENED, X.DONE]).toEqual([0, 1, 4]);
    expect(X.name).toBe('XMLHttpRequest');
  });
  it('works with property handlers and listeners, and can be reused with a second open()', async () => {
    const { X } = setup([cues(reply({ text: 'one' }), reply({ text: 'two' }))]);
    const x = new X();
    const seen: string[] = [];
    x.onload = () => seen.push(`on:${x.responseText}`);
    x.addEventListener('load', () => seen.push(`l:${x.responseText}`));
    x.open('GET', API);
    x.send();
    await vi.advanceTimersByTimeAsync(0);
    x.open('GET', API);
    expect(x.readyState).toBe(1);
    x.send();
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual(['on:one', 'l:one', 'on:two', 'l:two']);
  });
  it('refuses a header or a second send while sending', async () => {
    const { X } = setup([cues(reply({ delay: 100 }))]);
    const x = new X();
    x.open('GET', API);
    x.send();
    expect(() => x.setRequestHeader('a', 'b')).toThrow(expect.objectContaining({ name: 'InvalidStateError' }) as Error);
    expect(() => x.send()).toThrow(expect.objectContaining({ name: 'InvalidStateError' }) as Error);
    await vi.advanceTimersByTimeAsync(100);
  });
});

describe('AC-9 event order', () => {
  const order = async (mocked: boolean, body: string | undefined, how: 'ok' | 'abort' | 'timeout') => {
    const { X } = setup(mocked ? [cues(how === 'ok' ? reply({ text: 'hi' }) : fault({ kind: 'timeout' }))] : [], {});
    if (!mocked) Fake.reply = () => (how === 'ok' ? { status: 200, body: 'hi' } : 'hang');
    const x = new X();
    x.open(body ? 'POST' : 'GET', API);
    if (how === 'timeout') x.timeout = 50;
    const log = record(x);
    x.send(body);
    await vi.advanceTimersByTimeAsync(10);
    if (how === 'abort') x.abort();
    await vi.advanceTimersByTimeAsync(100);
    return log;
  };
  for (const body of [undefined, 'data'])
    for (const how of ['ok', 'abort', 'timeout'] as const)
      it(`is the same with and without a mock: ${how}, ${body ? 'with' : 'no'} body`, async () => {
        const without = await order(false, body, how);
        const mocked = await order(true, body, how);
        expect(mocked).toEqual(without);
        expect(mocked.length).toBeGreaterThan(3);
      });
});

describe('AC-11 the 300 ms rule', () => {
  it('waits for the mocks, then follows them', async () => {
    const { X, stage, sentToServer } = setup(undefined);
    const x = new X();
    x.open('GET', API);
    x.send();
    await vi.advanceTimersByTimeAsync(100);
    expect(x.readyState).toBe(1);
    stage.setMocks([cues(reply({ text: 'mocked' }))]);
    await vi.advanceTimersByTimeAsync(0);
    expect([x.readyState, x.responseText]).toEqual([4, 'mocked']);
    expect(sentToServer()).toEqual([]);
  });
  it('goes to the real server after 300 ms, with the same headers, body, credentials and the rest of the timeout, and tells missed', async () => {
    const { X, onMissed, sentToServer } = setup(undefined);
    const x = new X();
    x.open('POST', API);
    x.setRequestHeader('x-a', '1');
    x.withCredentials = true;
    x.timeout = 1000;
    const log = record(x);
    x.send('body');
    await vi.advanceTimersByTimeAsync(299);
    expect(sentToServer()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(onMissed).toHaveBeenCalledWith('POST', API);
    const sent = sentToServer()[0]!.sent!;
    expect([sent.method, sent.headers['x-a'], sent.body, sent.credentials, sent.timeout]).toEqual(['POST', '1', 'body', true, 700]);
    expect(x.timeout).toBe(1000);
    await vi.advanceTimersByTimeAsync(10);
    expect(log.filter((e) => e === 'loadstart')).toHaveLength(1);
    expect(log.at(-1)).toBe('loadend');
    expect(x.responseText).toBe('real');
  });
  it('copies the body at the time of send()', async () => {
    const { X, stage, sentToServer } = setup(undefined);
    const x = new X();
    x.open('POST', API);
    const buffer = new TextEncoder().encode('abc');
    x.send(buffer);
    buffer[0] = 120;
    stage.setMocks([mock({ match: { url: { type: 'exact', value: API }, body: { equals: 'abc' } }, sequence: { pick: 'order', cues: [reply({ text: 'seen abc' })] } })]);
    await vi.advanceTimersByTimeAsync(0);
    expect(x.responseText).toBe('seen abc');
    expect(sentToServer()).toEqual([]);
  });
  it('lets an abort during the wait end the request with events and no server call', async () => {
    const { X, sentToServer } = setup(undefined);
    const x = new X();
    x.open('GET', API);
    const log = record(x);
    x.send();
    await vi.advanceTimersByTimeAsync(10);
    x.abort();
    await vi.advanceTimersByTimeAsync(1000);
    expect(log).toEqual(['loadstart', 'rsc4', 'up:abort', 'up:loadend', 'abort', 'loadend']);
    expect([x.readyState, x.status]).toEqual([0, 0]);
    expect(sentToServer()).toEqual([]);
  });
  it('does nothing at all when the mocks are empty', async () => {
    const { X, sentToServer } = setup([]);
    const x = await (async () => {
      const r = new X();
      r.open('GET', API);
      const end = done(r);
      r.send();
      await vi.advanceTimersByTimeAsync(0);
      await end;
      return r;
    })();
    expect(x.responseText).toBe('real');
    expect(sentToServer()).toHaveLength(1);
  });
  it('no match: the real XHR runs with the same headers and body', async () => {
    const { X, sentToServer } = setup([mock({ match: { url: { type: 'exact', value: API + '/x' } }, sequence: { pick: 'order', cues: [reply()] } })]);
    const x = new X();
    x.open('PUT', API);
    x.setRequestHeader('x-a', '2');
    const end = done(x);
    x.send('b');
    await vi.advanceTimersByTimeAsync(10);
    await end;
    const sent = sentToServer()[0]!.sent!;
    expect([sent.method, sent.headers['x-a'], sent.body]).toEqual(['PUT', '2', 'b']);
    expect(sentToServer()).toHaveLength(1);
  });
});

describe('AC-12 sync XHR', () => {
  const sync = (X: typeof XMLHttpRequest, body?: unknown) => {
    const x = new X();
    x.open(body === undefined ? 'GET' : 'POST', API, false);
    x.send(body as string);
    return x;
  };
  it('answers a mock that needs no waiting', () => {
    const { X, sentToServer } = setup([cues(reply({ status: 202, text: 'now' }))]);
    const x = sync(X);
    expect([x.readyState, x.status, x.responseText]).toEqual([4, 202, 'now']);
    expect(sentToServer()).toEqual([]);
  });
  it('skips a mock with a delay, or a timeout fault, and tries the next', () => {
    const slow = mock({ id: 'slow', sequence: { pick: 'order', cues: [reply({ delay: 5 })] } });
    const hang = mock({ id: 'hang', sequence: { pick: 'order', cues: [fault({ kind: 'timeout' })] } });
    const fast = mock({ id: 'fast', sequence: { pick: 'order', cues: [reply({ text: 'fast' })] } });
    const { X, onMissed } = setup([slow, hang, fast]);
    expect(sync(X).responseText).toBe('fast');
    expect(onMissed).not.toHaveBeenCalled();
  });
  it('goes to the real server (no !) when nothing is left', () => {
    const { X, sentToServer, onMissed } = setup([cues(reply({ delay: 5 }))]);
    expect(sync(X).responseText).toBe('real');
    expect(sentToServer()).toHaveLength(1);
    expect(onMissed).not.toHaveBeenCalled();
  });
  it('skips a mock with a Blob body condition, and reads strings and buffers', () => {
    const m = mock({ match: { url: { type: 'exact', value: API }, body: { contains: 'x' } }, sequence: { pick: 'order', cues: [reply({ text: 'mocked' })] } });
    const { X } = setup([m]);
    expect(sync(X, new Blob(['x'])).responseText).toBe('real');
    expect(sync(X, 'x').responseText).toBe('mocked');
    expect(sync(X, new TextEncoder().encode('x')).responseText).toBe('mocked');
    expect(sync(X, 'y').responseText).toBe('real');
  });
  it('does not count a skipped mock as a call', () => {
    const m = mock({ sequence: { pick: 'order', cues: [reply({ delay: 5, text: 'a' }), reply({ text: 'b' })] } });
    const { X } = setup([m]);
    expect(sync(X).responseText).toBe('real'); // next cue has a delay: skipped, not used up
    expect(sync(X).responseText).toBe('real');
  });
  it('goes to the real server at once before the mocks arrive, and tells missed', () => {
    const { X, onMissed, sentToServer } = setup(undefined);
    expect(sync(X).responseText).toBe('real');
    expect(onMissed).toHaveBeenCalledWith('GET', API);
    expect(sentToServer()).toHaveLength(1);
  });
  it('fails with a NetworkError for network-error and block', () => {
    const { X } = setup([cues(fault({ kind: 'network-error' }), fault({ kind: 'block' }))]);
    expect(() => sync(X)).toThrow(expect.objectContaining({ name: 'NetworkError' }) as Error);
    expect(() => sync(X)).toThrow(expect.objectContaining({ name: 'NetworkError' }) as Error);
  });
});

describe('AC-19 to 21 delays', () => {
  it('plays no earlier than the delay, also for a real cue', async () => {
    const { X, sentToServer } = setup([cues(reply({ delay: 500, text: 'late' }), { type: 'real', delay: 300 } as CueDef)]);
    const x = new X();
    x.open('GET', API);
    x.send();
    await vi.advanceTimersByTimeAsync(499);
    expect(x.readyState).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(x.responseText).toBe('late');
    const y = new X();
    y.open('GET', API);
    y.send();
    await vi.advanceTimersByTimeAsync(299);
    expect(sentToServer()).toEqual([]);
    await vi.advanceTimersByTimeAsync(10);
    expect(sentToServer()).toHaveLength(1);
  });
  it('spreads a random delay between min and max', async () => {
    const { X } = setup([cues(reply({ delay: { min: 100, max: 300 } }))], { random: () => 0.5 });
    const x = new X();
    x.open('GET', API);
    x.send();
    await vi.advanceTimersByTimeAsync(199);
    expect(x.readyState).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(x.readyState).toBe(4);
  });
  it('does not fire early for a delay over 2,147,483,647 ms', async () => {
    const { X } = setup([cues(reply({ delay: 2_147_483_647 + 1000 }))]);
    const x = new X();
    x.open('GET', API);
    x.send();
    await vi.advanceTimersByTimeAsync(2_147_483_647);
    expect(x.readyState).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(x.readyState).toBe(4);
  });
  it('ends at once with the normal events on abort or timeout during a delay, and never calls the server', async () => {
    const { X, sentToServer } = setup([cues({ type: 'real', delay: 1000 } as CueDef)]);
    const a = new X();
    a.open('GET', API);
    const la = record(a);
    a.send();
    await vi.advanceTimersByTimeAsync(100);
    a.abort();
    const t = new X();
    t.open('GET', API);
    t.timeout = 200;
    const lt = record(t);
    t.send();
    await vi.advanceTimersByTimeAsync(5000);
    expect(la).toEqual(['loadstart', 'rsc4', 'up:abort', 'up:loadend', 'abort', 'loadend']);
    expect(lt).toEqual(['loadstart', 'rsc4', 'up:timeout', 'up:loadend', 'timeout', 'loadend']);
    expect(sentToServer()).toEqual([]);
  });
});

describe('AC-22 to 24 faults', () => {
  it('network-error and block give error with status 0, and no server call', async () => {
    const { X, sentToServer } = setup([cues(fault({ kind: 'network-error' }), fault({ kind: 'block' }))]);
    for (let i = 0; i < 2; i++) {
      const x = new X();
      x.open('POST', API);
      const log = record(x);
      x.send('b');
      await vi.advanceTimersByTimeAsync(0);
      expect(log).toEqual(['loadstart', 'up:loadstart', 'rsc4', 'up:error', 'up:loadend', 'error', 'loadend']);
      expect([x.readyState, x.status]).toEqual([4, 0]);
    }
    expect(sentToServer()).toEqual([]);
  });
  it('timeout never answers until the page aborts or its timeout fires', async () => {
    const { X } = setup([cues(fault({ kind: 'timeout' }))]);
    const x = new X();
    x.open('GET', API);
    const log = record(x);
    x.send();
    await vi.advanceTimersByTimeAsync(100_000);
    expect(log).toEqual(['loadstart']);
    x.abort();
    expect(log).toEqual(['loadstart', 'rsc4', 'up:abort', 'up:loadend', 'abort', 'loadend']);
    const y = new X();
    y.open('GET', API);
    y.timeout = 100;
    const ly = record(y);
    y.send();
    await vi.advanceTimersByTimeAsync(100);
    expect(ly).toEqual(['loadstart', 'rsc4', 'up:timeout', 'up:loadend', 'timeout', 'loadend']);
  });
  it('cut-body with a body gives N bytes, then an error; at least the length: the whole body, then an error', async () => {
    const { X, sentToServer } = setup([cues(fault({ kind: 'cut-body', bytes: 3, status: 206, text: 'abcdef' }), fault({ kind: 'cut-body', bytes: 99, text: 'abcdef' }), fault({ kind: 'cut-body', bytes: 0, text: 'abcdef' }))]);
    const run = async () => {
      const x = new X();
      x.open('GET', API);
      const seen: string[] = [];
      x.addEventListener('readystatechange', () => seen.push(`${x.readyState}:${x.status}:${x.responseText}`));
      const log = record(x);
      x.send();
      await vi.advanceTimersByTimeAsync(0);
      return { seen, log, x };
    };
    const a = await run();
    expect(a.seen).toEqual(['2:206:', '3:206:abc', '4:0:']);
    expect(a.log).toEqual(['loadstart', 'rsc2', 'rsc3', 'progress', 'rsc4', 'error', 'loadend']);
    expect((await run()).seen).toEqual(['2:200:', '3:200:abcdef', '4:0:']);
    expect((await run()).seen).toEqual(['2:200:', '4:0:']);
    expect(sentToServer()).toEqual([]);
  });
  it('cut-body without a body cuts the real response', async () => {
    const { X, sentToServer } = setup([cues(fault({ kind: 'cut-body', bytes: 2 }))]);
    const x = new X();
    x.open('GET', API);
    const seen: string[] = [];
    x.addEventListener('readystatechange', () => seen.push(`${x.readyState}:${x.status}:${x.responseText}`));
    x.send();
    await vi.advanceTimersByTimeAsync(10);
    expect(seen).toEqual(['2:200:', '3:200:re', '4:0:']);
    expect(sentToServer()).toHaveLength(1);
  });
});

describe('AC-6 and AC-25, AC-26 changes (XHR)', () => {
  it('changes status and body of a real response, keeps other headers, drops stale ones', async () => {
    const m = mock({ response: { status: 201, body: { type: 'merge-patch', patch: { a: null, b: { d: 3 } } } }, sequence: { pick: 'order', cues: [{ type: 'real' }] } });
    const { X } = setup([m]);
    Fake.reply = () => ({ status: 200, headers: { 'content-type': 'application/json', 'content-length': '99', 'x-keep': '1' }, body: '{"a":1,"b":{"c":2}}' });
    const x = new X();
    x.open('GET', API);
    const end = done(x);
    x.send();
    await vi.advanceTimersByTimeAsync(10);
    await end;
    expect([x.status, x.responseText, x.getResponseHeader('x-keep'), x.getResponseHeader('content-length')]).toEqual([201, '{"b":{"c":2,"d":3}}', '1', null]);
  });
  it('leaves the body and notes when a response patch fails', async () => {
    const m = mock({ response: { body: { type: 'json-patch', ops: [{ op: 'test', path: '/a', value: 9 }] } }, sequence: { pick: 'order', cues: [{ type: 'real' }] } });
    const { X, onNote } = setup([m]);
    Fake.reply = () => ({ status: 200, body: '{"a":1}' });
    const x = await (async () => {
      const r = new X();
      r.open('GET', API);
      const end = done(r);
      r.send();
      await vi.advanceTimersByTimeAsync(10);
      await end;
      return r;
    })();
    expect(x.responseText).toBe('{"a":1}');
    expect(onNote).toHaveBeenCalledWith('m', expect.stringContaining('Response body not changed'));
  });
  const send = async (X: typeof XMLHttpRequest, method: string, body: string | undefined, headers: Record<string, string> = {}) => {
    const x = new X();
    x.open(method, API);
    for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
    x.send(body);
    await vi.advanceTimersByTimeAsync(10);
    return Fake.all.find((f) => f.sent)!.sent!;
  };
  it('replaces the body with JSON and sets the content type unless the page did', async () => {
    const m = mock({ request: { body: { type: 'replace', json: { n: 1 } } }, sequence: { pick: 'order', cues: [{ type: 'real' }, { type: 'real' }] } });
    const { X } = setup([m]);
    const a = await send(X, 'POST', 'old');
    expect([a.body, a.headers['content-type']]).toEqual(['{"n":1}', 'application/json']);
    Fake.all = [];
    const b = await send(X, 'POST', 'old', { 'content-type': 'text/x-mine' });
    expect([b.body, b.headers['content-type']]).toEqual(['{"n":1}', 'text/x-mine']);
  });
  it('patches the body, keeps the content type, and sends it unchanged with a note when it fails', async () => {
    const m = mock({ request: { body: { type: 'merge-patch', patch: { b: 2 } } }, sequence: { pick: 'order', cues: [{ type: 'real' }, { type: 'real' }, { type: 'real' }] } });
    const { X, onNote } = setup([m]);
    const a = await send(X, 'POST', '{"a":1}', { 'content-type': 'application/x-mine' });
    expect([a.body, a.headers['content-type']]).toEqual(['{"a":1,"b":2}', 'application/x-mine']);
    Fake.all = [];
    expect((await send(X, 'POST', 'not json')).body).toBe('not json');
    expect(onNote).toHaveBeenCalledWith('m', expect.stringContaining('not JSON'));
    Fake.all = [];
    expect((await send(X, 'GET', undefined)).body).toBeFalsy();
    expect(onNote).toHaveBeenCalledWith('m', expect.stringContaining('GET has no body'));
  });
  it('body conditions see the original body', async () => {
    const m = mock({ match: { url: { type: 'exact', value: API }, body: { equals: 'old' } }, request: { body: { type: 'replace', text: 'new' } }, sequence: { pick: 'order', cues: [{ type: 'real' }] } });
    const { X } = setup([m]);
    expect((await send(X, 'POST', 'old')).body).toBe('new');
  });
});

describe('AC-16 counters shared with fetch, and sync XHR with tab counters', () => {
  const seqMock = (over: object = {}) => mock({ sequence: { pick: 'order', cues: [reply({ status: 201 }), reply({ status: 202 }), reply({ status: 203 })], ...over } });
  it('fetch and XHR count on the same counter', async () => {
    Fake.all = [];
    const page = { fetch: vi.fn<typeof fetch>(async () => new Response('real')) as typeof fetch, XMLHttpRequest: Fake as unknown as typeof XMLHttpRequest };
    installStage(page, {}).setMocks([seqMock()]);
    const x = new page.XMLHttpRequest();
    x.open('GET', API, false);
    x.send();
    expect(x.status).toBe(201);
    expect((await page.fetch(API)).status).toBe(202);
    const y = new page.XMLHttpRequest();
    y.open('GET', API, false);
    y.send();
    expect(y.status).toBe(203);
  });
  it('async XHR uses the tab counter, and sync XHR skips the mock (no ! and no call number used)', async () => {
    const tab = vi.fn(async () => ({ calls: 1, elapsed: 0 }));
    const { X, onMissed, sentToServer } = setup([seqMock({ count: 'tab' })], { tab });
    const sx = new X();
    sx.open('GET', API, false);
    sx.send();
    expect([sx.responseText, tab.mock.calls.length, onMissed.mock.calls.length, sentToServer().length]).toEqual(['real', 0, 0, 1]);
    const ax = new X();
    ax.open('GET', API);
    const end = done(ax);
    ax.send();
    await vi.advanceTimersByTimeAsync(0);
    await end;
    expect([ax.status, tab.mock.calls.length]).toEqual([202, 1]);
  });
  it('a sync XHR takes the cue the sequence would play next, not a delayed one it skips', () => {
    const slow = mock({ id: 'slow', sequence: { pick: 'order', cues: [reply({ delay: 5 }), reply({ status: 201 })] } });
    const { X } = setup([slow, mock({ id: 'b', sequence: { pick: 'order', cues: [reply({ status: 209 })] } })]);
    const x = new X();
    x.open('GET', API, false);
    x.send();
    expect(x.status).toBe(209);
    x.open('GET', API, false);
    x.send();
    expect(x.status).toBe(209); // the delayed cue of "slow" was never used up
  });
});

describe('request log (issue 15): one entry for each XHR', () => {
  const logged = (mocks: MockDef[] | undefined) => {
    const items: (LogPost | LogNote)[] = [];
    const ctx = setup(mocks, { onLog: (i) => void items.push(i), now: () => 7 });
    const entries = () => items.filter((i): i is LogPost => 'who' in i);
    return { ...ctx, items, entries };
  };
  const send = async (X: typeof XMLHttpRequest, url = API, sync = false, method = 'GET') => {
    const x = new X();
    x.open(method, url, !sync);
    if (sync) {
      try {
        x.send();
      } catch {
        // a failure cue throws
      }
      return x;
    }
    const end = done(x);
    x.send();
    await vi.advanceTimersByTimeAsync(10);
    await end;
    return x;
  };
  it('an async mocked XHR says xhr, mock, cue and status; no headers or bodies', async () => {
    const { X, entries } = logged([cues(reply({ status: 201, json: { s: 1 } }), reply({ status: 202 }))]);
    await send(X, `${API}?api_key=abc#f`, false, 'post');
    await send(X);
    expect(entries()).toEqual([
      { n: 1, time: 7, method: 'POST', url: `${API}?api_key=***`, kind: 'xhr', who: 'mock', mockId: 'm', mockName: 'm', cue: 1, cueType: 'response', status: 201, next: 2 },
      { n: 2, time: 7, method: 'GET', url: API, kind: 'xhr', who: 'mock', mockId: 'm', mockName: 'm', cue: 2, cueType: 'response', status: 202, next: 2 },
    ]);
  });
  it('a request no mock fits, and one with no mocks at all, say real', async () => {
    const one = logged([mock({ match: { url: { type: 'exact', value: 'https://shop.test/other' } } })]);
    await send(one.X);
    expect(one.entries()).toMatchObject([{ kind: 'xhr', who: 'real', url: API }]);
    expect(one.entries()[0]).not.toHaveProperty('status');
    const none = logged([]);
    await send(none.X, API, false, 'delete');
    expect(none.entries()).toMatchObject([{ kind: 'xhr', who: 'real', method: 'DELETE' }]);
  });
  it('a request before the mocks arrive and after 300 ms says missed, once', async () => {
    const { X, entries, stage } = logged(undefined);
    const x = new X();
    x.open('GET', API);
    const end = done(x);
    x.send();
    await vi.advanceTimersByTimeAsync(300);
    await vi.advanceTimersByTimeAsync(10);
    await end;
    stage.setMocks([]);
    expect(entries()).toMatchObject([{ who: 'missed', reason: 'The mocks had not arrived in time' }]);
  });
  it('a request the page aborts before a choice says aborted', async () => {
    const { X, entries } = logged(undefined);
    const x = new X();
    x.open('GET', API);
    x.send();
    x.abort();
    await vi.advanceTimersByTimeAsync(400);
    expect(entries().map((e) => e.who)).toEqual(['aborted']);
  });
  it('a sync request says real before the mocks arrive (missed), mock after, and real when none fits', async () => {
    const early = logged(undefined);
    await send(early.X, API, true);
    expect(early.entries()).toMatchObject([{ kind: 'xhr', who: 'missed', reason: 'A sync request cannot wait for the mocks' }]);
    const { X, entries } = logged([cues(reply({ status: 203 }))]);
    const hit = await send(X, API, true);
    expect(hit.status).toBe(203);
    await send(X, 'https://shop.test/none', true);
    expect(entries().map((e) => [e.who, e.cue])).toEqual([['mock', 1], ['real', undefined]]);
  });
  it('a note comes later with the same number and never quotes the body', async () => {
    const m = mock({ request: { body: { type: 'json-patch', ops: [{ op: 'replace', path: '/a', value: 1 }] } }, sequence: { pick: 'order', cues: [{ type: 'real' }] } });
    const { X, items, entries } = logged([m]);
    const x = new X();
    x.open('POST', API);
    const end = done(x);
    x.send('not json: top-secret');
    await vi.advanceTimersByTimeAsync(10);
    await end;
    expect(entries()).toHaveLength(1);
    expect(items.filter((i) => 'note' in i)).toEqual([{ n: 1, note: 'Request body not changed' }]);
  });
  it('parallel requests have one entry each', async () => {
    const { X, entries } = logged([cues(reply())]);
    await Promise.all(Array.from({ length: 20 }, () => send(X)));
    expect(entries().map((e) => e.n).sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });
  it('fetch and XHR of one stage share the numbering', async () => {
    const items: (LogPost | LogNote)[] = [];
    const real = vi.fn<typeof fetch>(async () => new Response('real'));
    const page = { fetch: real as typeof fetch, XMLHttpRequest: Fake as unknown as typeof XMLHttpRequest };
    const stage = installStage(page, { onLog: (i) => void items.push(i) });
    stage.setMocks([cues(reply())]);
    await page.fetch(API);
    await send(page.XMLHttpRequest);
    expect(items.map((i) => [i.n, 'kind' in i ? i.kind : '-'])).toEqual([[1, 'fetch'], [2, 'xhr']]);
  });
});

describe('gh-18 AC-16 stream cues play only for fetch', () => {
  const streamMock = (): MockDef => ({ ...cues({ type: 'stream', kind: 'fetch', format: 'plain', steps: [], end: 'close' } as CueDef), id: 'st' });
  const next = (): MockDef => ({ ...cues(reply({ text: 'next' })), id: 'next' });
  it('async: skips the mock, tries the next, and says why', async () => {
    const { X, onNote } = setup([streamMock(), next()]);
    const x = new X();
    x.open('GET', API);
    const end = done(x);
    x.send();
    await vi.runAllTimersAsync();
    await end;
    expect(x.responseText).toBe('next');
    expect(onNote).toHaveBeenCalledWith('st', 'stream cues play only for fetch');
  });
  it('sync: skips the mock and tries the next', () => {
    const { X, onNote } = setup([streamMock(), next()]);
    const x = new X();
    x.open('GET', API, false);
    x.send();
    expect(x.responseText).toBe('next');
    expect(onNote).toHaveBeenCalledWith('st', 'stream cues play only for fetch');
  });
});
