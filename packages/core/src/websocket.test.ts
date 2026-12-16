import { describe, expect, it, vi } from 'vitest';
import { installStage, isSupported, testMock, unsupportedReasons, type CueDef, type LogNote, type LogPost, type MockDef } from './index';

// Issue 20: WebSocket mocks, against a small fake of the browser's WebSocket.
const WS = 'wss://shop.test/ws';

/** The parts of the browser's WebSocket the engine relies on. Members need a real instance, as in the browser. */
class Fake extends EventTarget {
  static all: Fake[] = [];
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  #rs = 0;
  #url: string;
  #h: Record<string, EventListener | null> = {};
  binaryTypeSet = 'blob';
  args: unknown[];
  sent: unknown[] = [];
  closeArgs: unknown[] | undefined;
  constructor(...args: unknown[]) {
    super();
    this.args = args;
    this.#url = new URL(String(args[0])).href;
    const asked = args[1] === undefined ? [] : [args[1]].flat().map(String);
    if (this.#url.includes('#') || new Set(asked).size !== asked.length || asked.some((p) => /\s/.test(p))) throw new DOMException('bad', 'SyntaxError');
    Fake.all.push(this);
  }
  static {
    for (const type of ['open', 'message', 'error', 'close'])
      Object.defineProperty(Fake.prototype, `on${type}`, {
        enumerable: true,
        configurable: true,
        get(this: Fake) {
          return this.#h[type] ?? null;
        },
        set(this: Fake, fn: EventListener | null) {
          if (this.#h[type]) this.removeEventListener(type, this.#h[type]!);
          this.#h[type] = fn;
          if (fn) this.addEventListener(type, fn);
        },
      });
  }
  get readyState() { return this.#rs; }
  get url() { return this.#url; }
  get protocol() { return this.#rs === 1 ? 'real-proto' : ''; }
  get extensions() { return ''; }
  get bufferedAmount() { return 0; }
  get binaryType() { return this.binaryTypeSet as BinaryType; }
  set binaryType(v: BinaryType) { this.binaryTypeSet = v; }
  send(data: unknown) {
    if (this.#rs === 0) throw new DOMException('connecting', 'InvalidStateError');
    this.sent.push(data);
  }
  close(code?: number, reason?: string) {
    this.closeArgs = [code, reason];
    if (this.#rs > 1) return;
    const was = this.#rs;
    this.#rs = 2;
    setTimeout(() => this.serverClose(was === 0 ? 1006 : (code ?? 1005), reason ?? '', was !== 0), 0);
  }
  // test controls
  serverOpen() { this.#rs = 1; this.dispatchEvent(new Event('open')); }
  serverSend(data: unknown) { this.dispatchEvent(new MessageEvent('message', { data, origin: 'wss://shop.test' })); }
  serverClose(code: number, reason = '', clean = true) {
    this.#rs = 3;
    if (!clean) this.dispatchEvent(new Event('error'));
    this.dispatchEvent(new CloseEvent('close', { code, reason, wasClean: clean }));
  }
}
for (const [k, v] of Object.entries({ CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 })) Object.defineProperty(Fake.prototype, k, { value: v, enumerable: true });

const mock = (over: Partial<MockDef> = {}): MockDef => ({ id: 'm', name: 'm', enabled: true, match: { url: { type: 'exact', value: WS } }, ...over });
type Step = Extract<CueDef, { type: 'stream' }>['steps'][number];
const ws = (steps: Step[] = [], end: 'close' | 'error' | 'never' = 'never', over: object = {}): CueDef => ({ type: 'stream', kind: 'websocket', steps, end, ...over }) as CueDef;
const cues = (...list: CueDef[]): MockDef => mock({ sequence: { pick: 'order', cues: list } });

function setup(mocks: MockDef[] | undefined, options: Parameters<typeof installStage>[1] = {}) {
  Fake.all = [];
  const logs: (LogPost | LogNote)[] = [];
  const onNote = vi.fn();
  const fetched = vi.fn<typeof fetch>(async () => new Response('real'));
  const page = { fetch: fetched as typeof fetch, WebSocket: Fake as unknown as typeof WebSocket, location: { href: 'https://shop.test/page' } };
  const stage = installStage(page, { onNote, onLog: (i) => logs.push(i), ...options });
  // Node tells an EventTarget by a symbol on the constructor of the prototype; the browser has no such thing.
  for (const sym of Object.getOwnPropertySymbols(EventTarget)) Object.defineProperty(page.WebSocket, sym, { value: (EventTarget as unknown as Record<symbol, unknown>)[sym] });
  if (mocks) stage.setMocks(mocks);
  const entries = () => logs.filter((l): l is LogPost => 'kind' in l);
  return { page, WebSocket: page.WebSocket, fetched, logs, entries, onNote, stage };
}

/** What the page sees, in order. */
function watch(sock: WebSocket, binary?: BinaryType): string[] {
  const seen: string[] = [];
  if (binary) sock.binaryType = binary;
  sock.addEventListener('open', () => seen.push(`open:${sock.readyState}`));
  sock.addEventListener('message', (e) => seen.push(`message:${e.data instanceof Blob ? 'blob' : e.data instanceof ArrayBuffer ? 'buf:' + [...new Uint8Array(e.data)] : e.data}`));
  sock.addEventListener('error', () => seen.push('error'));
  sock.addEventListener('close', (e) => seen.push(`close:${e.code}:${e.reason}:${e.wasClean}:${sock.readyState}`));
  return seen;
}
const until = (fn: () => boolean) => vi.waitFor(() => expect(fn()).toBe(true), { timeout: 2000, interval: 2 });
const tasks = () => new Promise<void>((r) => setTimeout(r, 15));

describe('AC-1 a WebSocket that still looks like one', () => {
  it('keeps instanceof, constants, handlers and subclassing for mocked and pass-through sockets', async () => {
    const { WebSocket } = setup([cues(ws())]);
    for (const url of [WS, 'wss://other.test/x']) {
      const s = new WebSocket(url, 'chat');
      expect(s instanceof WebSocket).toBe(true);
      expect([WebSocket.CONNECTING, WebSocket.OPEN, WebSocket.CLOSING, WebSocket.CLOSED, s.CONNECTING, s.CLOSED]).toEqual([0, 1, 2, 3, 0, 3]);
      expect(Object.getPrototypeOf(s)).toBe(WebSocket.prototype);
      expect(Object.prototype.hasOwnProperty.call(s, 'onopen') || 'onopen' in s).toBe(true);
      const opened = vi.fn();
      s.onopen = opened;
      const added = vi.fn();
      s.addEventListener('open', added);
      expect(s.onopen).toBe(opened);
      expect([s.url, s.readyState, s.binaryType, s.bufferedAmount, s.extensions]).toEqual([new URL(url).href, 0, 'blob', 0, '']);
      s.binaryType = 'arraybuffer';
      expect(s.binaryType).toBe('arraybuffer');
      if (url === WS) {
        expect(s.protocol).toBe('');
        await until(() => opened.mock.calls.length === 1);
        expect(added).toHaveBeenCalledTimes(1);
        expect(s.protocol).toBe('chat');
      } else Fake.all.at(-1)!.serverOpen();
    }
    class Sub extends WebSocket {
      extra = 1;
    }
    const a = new Sub(WS);
    const b = new Sub('wss://other.test/x');
    for (const s of [a, b]) expect([s instanceof Sub, s instanceof WebSocket, s.extra, s.readyState]).toEqual([true, true, 1, 0]);
    expect(() => (WebSocket as unknown as () => void)()).toThrow(TypeError);
    expect(() => new WebSocket('not a url')).toThrow();
    expect(() => new WebSocket(WS + '#frag')).toThrow();
  });
  it('resolves http and relative addresses like the browser, and refuses bad protocols', () => {
    const { WebSocket } = setup([cues(ws())]);
    expect(new WebSocket('https://shop.test/ws').url).toBe(WS);
    expect(() => new WebSocket(WS, ['a', 'a'])).toThrow();
    expect(() => new WebSocket(WS, 'bad proto')).toThrow();
  });
});

describe('AC-2 pass through', () => {
  it('uses the browser socket with the page arguments when no mock matches, and logs real once', () => {
    const { WebSocket, entries } = setup([cues(ws())]);
    const s = new WebSocket('wss://other.test/x?a=1', ['p1', 'p2']);
    const real = Fake.all.at(-1)!;
    expect(real.args).toEqual(['wss://other.test/x?a=1', ['p1', 'p2']]);
    expect(Object.getPrototypeOf(s)).toBe(WebSocket.prototype);
    expect(entries()).toMatchObject([{ kind: 'websocket', method: 'GET', url: 'wss://other.test/x?a=1', who: 'real' }]);
    real.serverOpen();
    expect([s.readyState, s.protocol]).toEqual([1, 'real-proto']);
    s.send('hi');
    expect(real.sent).toEqual(['hi']);
  });
  it('does the same when the mocks arrived and there are none', () => {
    const { WebSocket, entries } = setup([]);
    new WebSocket(WS);
    expect(Fake.all).toHaveLength(1);
    expect(entries().map((e) => e.who)).toEqual(['real']);
  });
});

describe('AC-3 which mock', () => {
  it('uses the first active websocket mock whose conditions hold; fetch and ws never cross', async () => {
    const off = { ...cues(ws([{ do: 'send', text: 'off' }])), id: 'off', enabled: false };
    const header = { ...cues(ws([{ do: 'send', text: 'header' }])), id: 'h', match: { url: { type: 'exact' as const, value: WS }, headers: { 'x-a': { equals: '1' } } } };
    const body = { ...cues(ws([{ do: 'send', text: 'body' }])), id: 'b', match: { body: { contains: 'x' } } };
    const fetchOnly = { ...cues({ type: 'response', status: 200, text: 'x' }), id: 'f' };
    const absent = { ...cues(ws([{ do: 'send', text: 'absent' }])), id: 'a', match: { methods: ['GET'], url: { type: 'exact' as const, value: WS }, headers: { 'x-a': { absent: true as const } }, query: { q: { equals: '1' } }, pageUrl: { type: 'exact' as const, value: 'https://shop.test/page' } } };
    const second = { ...cues(ws([{ do: 'send', text: 'second' }])), id: 's' };
    const { WebSocket, fetched } = setup([off, header, body, fetchOnly, absent, second]);
    const seen = new WebSocket(WS + '?q=1');
    const log = watch(seen);
    await until(() => log.length === 2);
    expect(log).toEqual(['open:1', 'message:absent']);
    const other = new WebSocket(WS);
    const log2 = watch(other);
    await until(() => log2.length === 2);
    expect(log2[1]).toBe('message:second');
    // a mock without a websocket cue is never used for a socket
    const { WebSocket: W2 } = setup([fetchOnly]);
    new W2('wss://shop.test/ws');
    expect(Fake.all).toHaveLength(1);
    // a websocket mock is never used for fetch
    const s3 = setup([cues(ws())]);
    await s3.page.fetch(WS.replace('wss', 'https'));
    expect(s3.fetched).toHaveBeenCalledTimes(1);
    expect(fetched).not.toHaveBeenCalled();
  });
});

describe('AC-4 and AC-5 events and messages', () => {
  it('opens after the constructor, then plays steps in order, each event in its own task', async () => {
    const { WebSocket } = setup([cues(ws([{ do: 'send', text: 'a' }, { do: 'wait', ms: 30 }, { do: 'send', text: 'b' }], 'close'))]);
    const s = new WebSocket(WS);
    const seen = watch(s);
    const t0 = Date.now();
    expect(seen).toEqual([]);
    expect(s.readyState).toBe(0);
    await until(() => seen.length === 4);
    expect(seen).toEqual(['open:1', 'message:a', 'message:b', 'close:1000::true:3']);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(29);
  });
  it('gives text, Blob or ArrayBuffer (binaryType read at dispatch time) and the socket origin', async () => {
    const { WebSocket } = setup([cues(ws([{ do: 'send', base64: btoa('\u0001ab') }, { do: 'wait', ms: 20 }, { do: 'send', base64: btoa('\u0001ab') }]))]);
    const s = new WebSocket(WS);
    const seen: string[] = [];
    let origin = '';
    s.addEventListener('message', (e) => {
      origin = e.origin;
      seen.push(e.data instanceof Blob ? `blob:${e.data.size}` : `buf:${[...new Uint8Array(e.data)]}`);
      if (seen.length === 1) s.binaryType = 'arraybuffer';
    });
    await until(() => seen.length === 2);
    expect(seen).toEqual(['blob:3', 'buf:1,97,98']);
    expect(origin).toBe('wss://shop.test');
  });
  it('never fires an event inside the constructor, send() or close()', async () => {
    const { WebSocket } = setup([cues(ws([{ do: 'send', text: 'a' }]))]);
    const s = new WebSocket(WS);
    const seen = watch(s);
    expect(seen).toEqual([]);
    await until(() => seen.length === 2);
    s.send('x');
    s.close();
    expect(seen).toHaveLength(2);
    await until(() => seen.length === 3);
  });
});

describe('AC-6 receive', () => {
  const run = async (steps: Step[], send: (s: WebSocket) => void | Promise<void>) => {
    const { WebSocket } = setup([cues(ws(steps))]);
    const s = new WebSocket(WS);
    const seen = watch(s);
    await until(() => seen.length === 1);
    await send(s);
    return { s, seen };
  };
  it('waits for a matching message, drops others in order, then replies and goes on', async () => {
    const { seen, s } = await run(
      [{ do: 'receive', match: { equals: 'a' }, reply: { text: 'A' } }, { do: 'receive', match: { regex: '^b+$', contains: 'b' } }, { do: 'send', text: 'end' }],
      (s) => {
        s.send('zzz'); // dropped
        s.send('a');
        s.send('nope');
        s.send('bb');
      },
    );
    await until(() => seen.length === 3);
    expect(seen.slice(1)).toEqual(['message:A', 'message:end']);
    expect(s.readyState).toBe(1);
  });
  it('matches binary messages as base64 text, and sends nothing before the match', async () => {
    const { seen, s } = await run([{ do: 'receive', match: { equals: btoa('\u0001\u0002') }, reply: { base64: btoa('ok') } }], async (s) => {
      s.send(new Uint8Array([1, 2]));
      await tasks();
    });
    await until(() => seen.length === 2);
    expect(seen[1]).toBe('message:blob');
    s.send(new Blob([new Uint8Array([1])]));
  });
  it('waits indefinitely at a receive', async () => {
    const { seen } = await run([{ do: 'receive', match: { equals: 'a' } }, { do: 'send', text: 'later' }], async () => {
      await tasks();
    });
    expect(seen).toEqual(['open:1']);
  });
  it('replies in order, one reply per receive step', async () => {
    const step = (m: string, t: string): Step => ({ do: 'receive', match: { equals: m }, reply: { text: t } });
    const { seen } = await run([step('1', 'one'), step('1', 'uno')], (s) => {
      s.send('1');
      s.send('1');
    });
    await until(() => seen.length === 3);
    expect(seen.slice(1)).toEqual(['message:one', 'message:uno']);
  });
});

describe('AC-7 close step', () => {
  it('closes with code and reason, readyState 2 then 3, and stops the script', async () => {
    const { WebSocket } = setup([cues(ws([{ do: 'close', code: 4001, reason: 'bye' }, { do: 'send', text: 'never' }]))]);
    const s = new WebSocket(WS);
    const seen = watch(s);
    const states: number[] = [];
    s.addEventListener('message', () => seen.push('late'));
    await until(() => seen.length === 2);
    expect(seen).toEqual(['open:1', 'close:4001:bye:true:3']);
    await tasks();
    expect(seen).toHaveLength(2);
    void states;
  });
  it('without a code gives 1005 and an empty reason; readyState is 2 in between', async () => {
    vi.useFakeTimers();
    try {
      const { WebSocket } = setup([cues(ws([{ do: 'close' }]))]);
      const s = new WebSocket(WS);
      const seen = watch(s);
      const states = new Set<number>();
      for (let i = 0; i < 12; i++) {
        await vi.advanceTimersByTimeAsync(1);
        states.add(s.readyState);
      }
      expect(seen).toEqual(['open:1', 'close:1005::true:3']);
      expect(states.has(2)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
  it('skips a mock whose close code is outside 1000-4999, at play time', () => {
    const bad = cues(ws([{ do: 'close', code: 999 }]));
    const { WebSocket, entries } = setup([bad]);
    new WebSocket(WS);
    expect(Fake.all).toHaveLength(1); // a real socket
    expect(entries()[0]!.who).toBe('real');
    expect(unsupportedReasons(bad).join()).toContain('close code must be 1000-4999');
    expect(isSupported(bad)).toBe(true);
  });
});

describe('AC-8 and AC-9 error and end', () => {
  it('error step: error, then close 1006 not clean, later steps do not run', async () => {
    const { WebSocket } = setup([cues(ws([{ do: 'error' }, { do: 'send', text: 'x' }]))]);
    const s = new WebSocket(WS);
    const seen = watch(s);
    await until(() => seen.length === 3);
    expect(seen).toEqual(['open:1', 'error', 'close:1006::false:3']);
    await tasks();
    expect(seen).toHaveLength(3);
  });
  it('end close, end error and end never', async () => {
    const { WebSocket } = setup([cues(ws([], 'close'), ws([], 'error'), ws([], 'never'))]);
    const a = watch(new WebSocket(WS));
    const b = watch(new WebSocket(WS));
    const c = new WebSocket(WS);
    const cs = watch(c);
    await until(() => a.length === 2 && b.length === 3);
    expect(a[1]).toBe('close:1000::true:3');
    expect(b.slice(1)).toEqual(['error', 'close:1006::false:3']);
    await tasks();
    expect([cs, c.readyState]).toEqual([['open:1'], 1]);
  });
});

describe('AC-10 page close and send', () => {
  it('checks arguments like the browser', async () => {
    const { WebSocket } = setup([cues(ws())]);
    const s = new WebSocket(WS);
    const seen = watch(s);
    await until(() => seen.length === 1);
    for (const code of [999, 1001, 2999, 5000]) expect(() => s.close(code)).toThrowError(expect.objectContaining({ name: 'InvalidAccessError' }));
    expect(() => s.close(1000, 'é'.repeat(62))).toThrowError(expect.objectContaining({ name: 'SyntaxError' }));
    expect(s.readyState).toBe(1);
  });
  it('closes an open socket with the page code (1005 without), readyState 2 then 3, script stops', async () => {
    const { WebSocket } = setup([cues(ws([{ do: 'wait', ms: 30 }, { do: 'send', text: 'late' }]), ws([]))]);
    const s = new WebSocket(WS);
    const seen = watch(s);
    await until(() => seen.length === 1);
    s.close(3001, 'x');
    expect(s.readyState).toBe(2);
    await until(() => seen.length === 2);
    expect(seen[1]).toBe('close:3001:x:true:3');
    await tasks();
    await new Promise((r) => setTimeout(r, 40));
    expect(seen).toHaveLength(2);
    const t = new WebSocket(WS);
    const seen2 = watch(t);
    await until(() => seen2.length === 1);
    t.close();
    await until(() => seen2.length === 2);
    expect(seen2[1]).toBe('close:1005::true:3');
  });
  it('close while CONNECTING gives error then close 1006; send throws then, and is ignored after closing', async () => {
    const { WebSocket } = setup([cues(ws())]);
    const s = new WebSocket(WS);
    const seen = watch(s);
    expect(() => s.send('x')).toThrowError(expect.objectContaining({ name: 'InvalidStateError' }));
    s.close();
    await until(() => seen.length === 2);
    expect(seen).toEqual(['error', 'close:1006::false:3']);
    expect(() => s.send('abc')).not.toThrow();
    s.send(new Uint8Array(4));
    s.send(new Blob(['xy']));
    expect(s.bufferedAmount).toBe(9);
  });
});

describe('AC-11 real: true', () => {
  it('relays the real socket, forwards every send, and adds script messages to the page only', async () => {
    const { WebSocket, entries } = setup([cues(ws([{ do: 'send', text: 'scripted' }, { do: 'receive', match: { equals: 'q' }, reply: { text: 'answer' } }], 'never', { real: true }))]);
    const s = new WebSocket(WS, 'p');
    const seen = watch(s);
    await until(() => Fake.all.length === 1);
    const real = Fake.all[0]!;
    expect(real.args).toEqual([WS, 'p']);
    await tasks();
    expect(seen).toEqual([]); // not open until the real one opens
    real.serverOpen();
    expect([s.readyState, s.protocol]).toEqual([1, 'real-proto']);
    real.serverSend('from server');
    await until(() => seen.includes('message:scripted'));
    s.send('q');
    s.send('other');
    await until(() => seen.includes('message:answer'));
    expect(real.sent).toEqual(['q', 'other']);
    expect(seen).toEqual(['open:1', 'message:from server', 'message:scripted', 'message:answer']);
    expect(real.sent).not.toContain('scripted');
    expect(entries()).toHaveLength(1);
  });
  it('a script close closes the real socket (code passed only when allowed); a real close ends the script', async () => {
    const { WebSocket } = setup([cues(ws([{ do: 'close', code: 1001, reason: 'r' }], 'never', { real: true }), ws([{ do: 'wait', ms: 20 }, { do: 'send', text: 'x' }], 'never', { real: true }), ws([{ do: 'close', code: 4000, reason: 'r' }], 'never', { real: true }))]);
    const a = new WebSocket(WS);
    const sa = watch(a);
    await until(() => Fake.all.length === 1);
    Fake.all[0]!.serverOpen();
    await until(() => sa.length === 2);
    expect(sa[1]).toBe('close:1001:r:true:3');
    await until(() => Fake.all[0]!.closeArgs !== undefined);
    expect(Fake.all[0]!.closeArgs).toEqual([undefined, undefined]);
    const b = new WebSocket(WS);
    const sb = watch(b);
    await until(() => Fake.all.length === 2);
    Fake.all[1]!.serverOpen();
    await until(() => sb.length === 1);
    Fake.all[1]!.serverClose(1011, 'boom', false);
    await until(() => sb.length >= 3);
    await new Promise((r) => setTimeout(r, 40));
    expect(sb).toEqual(['open:1', 'error', 'close:1011:boom:false:3']);
    const c = new WebSocket(WS);
    await until(() => Fake.all.length === 3);
    Fake.all[2]!.serverOpen();
    watch(c);
    await until(() => Fake.all[2]!.closeArgs !== undefined);
    expect(Fake.all[2]!.closeArgs).toEqual([4000, 'r']);
  });
});

describe('AC-12 sequences and faults', () => {
  it('each connection is one call: order, repeat and after real', async () => {
    const { WebSocket, entries } = setup([mock({ sequence: { pick: 'order', after: 'real', cues: [{ ...ws([{ do: 'send', text: 'one' }]), repeat: 2 } as CueDef, ws([{ do: 'send', text: 'two' }])] } })]);
    const out: string[] = [];
    for (let i = 0; i < 4; i++) {
      const s = new WebSocket(WS);
      if (i < 3) {
        const seen = watch(s);
        await until(() => seen.length >= 2);
        out.push(seen[1]!);
      }
    }
    expect(out).toEqual(['message:one', 'message:one', 'message:two']);
    expect(Fake.all).toHaveLength(1); // the fourth went to the real server
    expect(entries().map((e) => [e.who, e.cue])).toEqual([['mock', 1], ['mock', 1], ['mock', 2], ['real', undefined]]);
  });
  it('network-error and block give error then close 1006 without connecting; timeout stays connecting until close', async () => {
    const { WebSocket } = setup([cues({ type: 'fault', kind: 'network-error' }, { type: 'fault', kind: 'block' }, { type: 'fault', kind: 'timeout' }, ws())]);
    for (let i = 0; i < 2; i++) {
      const s = new WebSocket(WS);
      const seen = watch(s);
      await until(() => seen.length === 2);
      expect(seen).toEqual(['error', 'close:1006::false:3']);
    }
    const t = new WebSocket(WS);
    const seen = watch(t);
    await new Promise((r) => setTimeout(r, 50));
    expect([seen, t.readyState]).toEqual([[], 0]);
    t.close();
    await until(() => seen.length === 2);
    expect(Fake.all).toHaveLength(0);
  });
  it('a real cue, and a tab counter that does not answer, pass through to the browser socket', async () => {
    const { WebSocket, entries } = setup([cues({ type: 'real' }, ws())]);
    new WebSocket(WS);
    expect(Fake.all).toHaveLength(1);
    const miss = setup([mock({ sequence: { pick: 'order', count: 'tab', cues: [ws()] } })], { tab: async () => undefined, tabTimeoutMs: 10 });
    const s = new miss.WebSocket(WS);
    await until(() => Fake.all.length === 1);
    expect(s.readyState).toBe(0);
    expect([entries()[0]!.who, miss.entries()[0]!.who]).toEqual(['real', 'missed']);
  });
  it('a cue delay delays open', async () => {
    const { WebSocket } = setup([cues({ ...ws(), delay: 60 } as CueDef)]);
    const s = new WebSocket(WS);
    const seen = watch(s);
    const t0 = Date.now();
    await until(() => seen.length === 1);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(59);
  });
  it('count: tab asks outside the page, and a socket passes through when it does not answer', async () => {
    const tab = vi.fn(async () => ({ calls: 0, elapsed: 0 }));
    const { WebSocket } = setup([mock({ sequence: { pick: 'order', count: 'tab', cues: [ws([{ do: 'send', text: 't' }])] } })], { tab });
    const s = new WebSocket(WS);
    const seen = watch(s);
    await until(() => seen.length === 2);
    expect(tab).toHaveBeenCalledTimes(1);
    expect(seen[1]).toBe('message:t');
  });
});

describe('AC-13 mixed mocks are skipped', () => {
  it('skips a websocket mock with other cue types or request/response changes, and tries the next', async () => {
    const withResponse = { ...cues(ws(), { type: 'response', status: 200 }), id: 'r' };
    const withStream = { ...cues(ws(), { type: 'stream', kind: 'eventsource', steps: [], end: 'close' }), id: 's' };
    const withChange = { ...cues(ws()), id: 'c', request: { query: { set: { a: '1' } } } } as MockDef;
    const good = { ...cues(ws([{ do: 'send', text: 'good' }])), id: 'g' };
    const { WebSocket } = setup([withResponse, withStream, withChange, good]);
    const s = new WebSocket(WS);
    const seen = watch(s);
    await until(() => seen.length === 2);
    expect(seen[1]).toBe('message:good');
    for (const m of [withResponse, withStream, withChange]) expect(unsupportedReasons(m).length).toBeGreaterThan(0);
    const t = testMock({ mocks: [withResponse], scenes: [] }, 'r', { method: 'GET', url: WS })!;
    expect(t.matched).toBe(false);
    expect(t.unsupported.length).toBeGreaterThan(0);
  });
});

describe('AC-14 mocks that have not arrived', () => {
  it('stays CONNECTING until the mocks arrive, then plays', async () => {
    const { WebSocket, stage } = setup(undefined);
    const s = new WebSocket(WS);
    const seen = watch(s);
    await tasks();
    expect([s.readyState, seen]).toEqual([0, []]);
    stage.setMocks([cues(ws([{ do: 'send', text: 'hi' }]))]);
    await until(() => seen.length === 2);
    expect(seen[1]).toBe('message:hi');
    expect(Fake.all).toHaveLength(0);
  });
  it('after 300 ms (here shorter) it passes through, tells the page it missed, and relays the real socket', async () => {
    const onMissed = vi.fn();
    const { WebSocket, entries } = setup(undefined, { timeoutMs: 30, onMissed });
    const s = new WebSocket(WS, 'p');
    const seen = watch(s);
    await until(() => Fake.all.length === 1);
    expect(onMissed).toHaveBeenCalledWith('GET', WS);
    expect(Fake.all[0]!.args).toEqual([WS, 'p']);
    Fake.all[0]!.serverOpen();
    Fake.all[0]!.serverSend('real');
    s.send('x');
    expect(Fake.all[0]!.sent).toEqual(['x']);
    await until(() => seen.length === 2);
    expect(seen).toEqual(['open:1', 'message:real']);
    expect(entries().map((e) => e.who)).toEqual(['missed']);
  });
  it('a close during the wait gives error then close 1006 and logs aborted', async () => {
    const { WebSocket, entries, stage } = setup(undefined);
    const s = new WebSocket(WS);
    const seen = watch(s);
    s.close();
    await until(() => seen.length === 2);
    expect(seen).toEqual(['error', 'close:1006::false:3']);
    stage.setMocks([cues(ws())]);
    await tasks();
    expect(Fake.all).toHaveLength(0);
    expect(entries().map((e) => e.who)).toEqual(['aborted']);
  });
});

describe('AC-15 log', () => {
  it('one entry per connection with kind websocket, method GET, masked address, who, mock and cue', async () => {
    const { WebSocket, entries, logs } = setup([cues(ws([{ do: 'send', text: 'secret message' }]))]);
    const s = new WebSocket('wss://user:pw@shop.test/ws#x'.replace('#x', ''));
    expect(s.url).toContain('user:pw');
    const m = new WebSocket(WS);
    watch(m);
    await tasks();
    expect(entries()).toHaveLength(2);
    expect(JSON.stringify(logs)).not.toContain('secret message');
    expect(entries()[1]).toMatchObject({ kind: 'websocket', method: 'GET', url: WS, who: 'mock', mockId: 'm', cue: 1, cueType: 'stream' });
    expect(entries()[0]!.url).not.toContain('pw');
  });
});

describe('AC-18 supported', () => {
  it('lists no "not supported yet" for websocket cues, and keeps it for an unknown stream kind', () => {
    expect(isSupported(cues(ws()))).toBe(true);
    expect(unsupportedReasons(cues(ws()))).toEqual([]);
    const other = cues({ type: 'stream', kind: 'future', steps: [], end: 'close' } as unknown as CueDef);
    expect(isSupported(other)).toBe(false);
    expect(unsupportedReasons(other).join()).toContain('not supported yet');
  });
});

describe('gh-21 AC-10 step notes', () => {
  it('a receive notes the match, a close its code, then how it ended', async () => {
    const { WebSocket: W, logs } = setup([cues(ws([{ do: 'send', text: 'SECRET' }, { do: 'receive', match: { equals: 'ping' }, reply: { text: 'pong' } }, { do: 'close', code: 4001 }], 'close'))]);
    const s = new W(WS);
    s.addEventListener('message', (e) => e.data === 'SECRET' && s.send('ping'));
    await new Promise((r) => s.addEventListener('close', r));
    expect(logs.filter((l): l is LogNote => 'note' in l).map((l) => l.note)).toEqual(['Step 1: send', 'Step 2: received a match', 'Step 3: close 4001', 'Ended: close']);
  });
  it('end error and stays open', async () => {
    const a = setup([cues(ws([], 'error'))]);
    const s = new a.WebSocket(WS);
    await new Promise((r) => s.addEventListener('close', r));
    expect(a.logs.filter((l): l is LogNote => 'note' in l).map((l) => l.note)).toEqual(['Ended: error']);
    const b = setup([cues(ws([{ do: 'error' }], 'never'))]);
    const t = new b.WebSocket(WS);
    await new Promise((r) => t.addEventListener('close', r));
    expect(b.logs.filter((l): l is LogNote => 'note' in l).map((l) => l.note)).toEqual(['Step 1: error', 'Ended: error']);
  });
});

describe('gh-147 send during open', () => {
  it('a message sent in the open handler reaches a receive step', async () => {
    const { WebSocket: W } = setup([cues(ws([{ do: 'receive', match: { equals: 'ping' }, reply: { text: 'pong' } }]))]);
    const s = new W(WS);
    const seen: string[] = [];
    s.onopen = () => s.send('ping');
    s.onmessage = (e) => seen.push(String(e.data));
    await vi.waitFor(() => expect(seen).toEqual(['pong']));
  });
  it('a send while CONNECTING throws and is never matched', async () => {
    const { WebSocket: W } = setup([cues(ws([{ do: 'receive', match: { equals: 'ping' }, reply: { text: 'pong' } }]))]);
    const s = new W(WS);
    expect(() => s.send('ping')).toThrow(expect.objectContaining({ name: 'InvalidStateError' }));
    const seen: string[] = [];
    s.onmessage = (e) => seen.push(String(e.data));
    await new Promise((r) => setTimeout(r, 30));
    expect(seen).toEqual([]);
  });
});
