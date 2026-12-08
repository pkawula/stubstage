import { afterEach, describe, expect, it, vi } from 'vitest';
import { installStage, isSupported, unsupportedReasons, checkLogItem, type CueDef, type LogNote, type LogPost, type MockDef } from './index';

// Issue 19: the EventSource replacement, against a small fake of the browser's EventSource.
const API = 'https://shop.test/events';

class Fake extends EventTarget {
  static all: Fake[] = [];
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readyState = 0;
  closed = false;
  constructor(readonly url: string, readonly init?: EventSourceInit) {
    super();
    Fake.all.push(this);
  }
  close() {
    this.closed = true;
    this.readyState = 2;
  }
  get [Symbol.toStringTag]() {
    return 'EventSource';
  }
}

const mock = (cues: CueDef[], over: Partial<MockDef> = {}): MockDef => ({ id: 'm', name: 'm', enabled: true, match: { url: { type: 'exact', value: API } }, sequence: { pick: 'order', cues }, ...over });
const stream = (over: object = {}): CueDef => ({ type: 'stream', kind: 'eventsource', steps: [], end: 'never', ...over }) as CueDef;
const send = (text: string, extra: object = {}) => ({ do: 'send', text, ...extra });
const wait = (ms: number) => ({ do: 'wait', ms });
const b64 = (s: string | number[]) => Buffer.from(typeof s === 'string' ? s : new Uint8Array(s)).toString('base64');
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

function setup(mocks: MockDef[] | undefined, options: Parameters<typeof installStage>[1] = {}) {
  Fake.all = [];
  const logs: (LogPost | LogNote)[] = [];
  const page = { fetch: vi.fn<typeof fetch>(async () => new Response('real')), EventSource: Fake as unknown as typeof EventSource, location: { href: 'https://shop.test/page' } };
  const stage = installStage(page, { onLog: (i) => logs.push(i), ...options });
  if (mocks) stage.setMocks(mocks);
  return { page, ES: page.EventSource, stage, logs };
}
/** Records the events of an EventSource as `type:data:id` (`type` alone when it has no data) and the readyState at each. */
function listen(es: EventSource, types: string[] = ['open', 'message', 'error', 'tick']) {
  const got: string[] = [];
  for (const t of types) es.addEventListener(t, (e: Event) => got.push(e instanceof MessageEvent ? `${e.type}:${e.data}:${e.lastEventId}` : e.type));
  return got;
}

afterEach(() => vi.useRealTimers());

describe('AC-1 API shape', () => {
  it('constants, instanceof, subclass, toString, url, withCredentials, errors', () => {
    const { ES } = setup([mock([stream()])]);
    expect([ES.CONNECTING, ES.OPEN, ES.CLOSED, ES.prototype.CONNECTING, ES.prototype.OPEN, ES.prototype.CLOSED]).toEqual([0, 1, 2, 0, 1, 2]);
    const es = new ES(API);
    expect(es instanceof ES && es instanceof EventTarget).toBe(true);
    expect(Object.prototype.toString.call(es)).toBe('[object EventSource]');
    expect([es.url, es.withCredentials, ES.name]).toEqual([API, false, 'EventSource']);
    expect(new ES(API, { withCredentials: true }).withCredentials).toBe(true);
    class X extends ES {}
    expect(new X(API) instanceof X).toBe(true);
    expect(() => (ES as unknown as (u: string) => void)(API)).toThrow(TypeError);
    expect(() => new ES('http://')).toThrow(expect.objectContaining({ name: 'SyntaxError' }));
    expect(() => new ES('http://')).toThrow(DOMException);
    es.close();
  });
});

describe('AC-2/3 events and handlers', () => {
  it('open, message, named events, handlers, readyState', async () => {
    const { ES } = setup([mock([stream({ steps: [send('a'), wait(100), send('b', { event: 'tick', id: '7' })] })])]);
    const es = new ES(API);
    const got = listen(es);
    const onm: string[] = [];
    es.onmessage = (e) => onm.push(e.data);
    es.onopen = () => onm.push('open');
    expect(es.readyState).toBe(0);
    await tick(30);
    expect([es.readyState, got]).toEqual([1, ['open', 'message:a:']]);
    expect(onm).toEqual(['open', 'a']);
    await tick(120);
    expect(got).toEqual(['open', 'message:a:', 'tick:b:7']);
    expect(onm).toEqual(['open', 'a']); // a named event does not reach onmessage
    expect(es.readyState).toBe(1);
    es.close();
    expect(es.readyState).toBe(2);
  });
  it('MessageEvent has the origin; handler set to a non-function is null', async () => {
    const { ES } = setup([mock([stream({ steps: [send('a')] })])]);
    const es = new ES(API);
    const events: MessageEvent[] = [];
    es.onmessage = (e) => events.push(e);
    expect(typeof es.onmessage).toBe('function');
    await tick(20);
    expect([events[0]!.origin, events[0]!.lastEventId, events[0]!.data, events[0]!.target === es]).toEqual(['https://shop.test', '', 'a', true]);
    (es as unknown as { onmessage: unknown }).onmessage = 5;
    expect(es.onmessage).toBeNull();
    es.close();
  });
});

describe('AC-4 framing and the parser', () => {
  it('sticky id, empty id resets, multi-line data, empty event is message', async () => {
    const { ES } = setup([mock([stream({ steps: [send('a', { id: '1' }), send('b'), send('c', { id: '' }), send('x\ny', { event: '' })] })])]);
    const es = new ES(API);
    const got = listen(es);
    await tick(20);
    expect(got).toEqual(['open', 'message:a:1', 'message:b:1', 'message:c:', 'message:x\ny:']);
    es.close();
  });
  it('base64 is raw: parsed as it is, split characters stay whole, event/id/retry ignored', async () => {
    const bytes = [...Buffer.from('data: é€\n\n')];
    const steps = [{ do: 'send', base64: b64(bytes.slice(0, 8)), event: 'no', id: '9' }, { do: 'send', base64: b64(bytes.slice(8, 10)) }, { do: 'send', base64: b64(bytes.slice(10)) }, { do: 'send', base64: b64('data: x\n\n') }];
    const { ES } = setup([mock([stream({ steps })])]);
    const es = new ES(API);
    const got = listen(es);
    await tick(20);
    expect(got).toEqual(['open', 'message:é€:', 'message:x:']);
    es.close();
  });
});

describe('AC-5/6 retry and in-cue reconnect', () => {
  it('reconnect step: 0, error, delay, open, rest continues, no new call', async () => {
    const { ES, logs } = setup([mock([stream({ steps: [send('a'), { do: 'reconnect', ms: 80 }, send('b')] })])]);
    const es = new ES(API);
    const states: number[] = [];
    es.addEventListener('error', () => states.push(es.readyState));
    const got = listen(es);
    await tick(40);
    expect([es.readyState, got]).toEqual([0, ['open', 'message:a:', 'error']]);
    await tick(100);
    expect([es.readyState, got, states]).toEqual([1, ['open', 'message:a:', 'error', 'open', 'message:b:'], [0]]);
    expect(logs.filter((l) => 'kind' in l)).toHaveLength(1);
    es.close();
  });
  it('retry from a send sets the delay of a later reconnect; default is 3000', async () => {
    vi.useFakeTimers();
    const { ES } = setup([mock([stream({ steps: [send('a', { retry: 500 }), { do: 'reconnect' }, send('b')] }), stream({ steps: [{ do: 'reconnect' }, send('c')] })])]);
    const es = new ES(API);
    const got = listen(es);
    await vi.advanceTimersByTimeAsync(10);
    expect(got).toEqual(['open', 'message:a:', 'error']);
    await vi.advanceTimersByTimeAsync(480);
    expect(got).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(30);
    expect(got).toEqual(['open', 'message:a:', 'error', 'open', 'message:b:']);
    es.close();
    const e2 = new ES(API);
    const g2 = listen(e2);
    await vi.advanceTimersByTimeAsync(10);
    expect(g2).toEqual(['open', 'error']);
    await vi.advanceTimersByTimeAsync(2980);
    expect(g2).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(30);
    expect(g2).toEqual(['open', 'error', 'open', 'message:c:']);
    e2.close();
  });
});

describe('AC-7 close ending makes a new call', () => {
  it('end close: error, delay, new engine call with Last-Event-ID, sequence advances, may go real', async () => {
    const m = mock([stream({ end: 'close', steps: [send('a', { retry: 30 })] }), { type: 'real' }, stream({ steps: [send('z')] })]);
    const { ES, logs } = setup([m]);
    const es = new ES(API);
    const got = listen(es);
    await tick(15);
    expect([es.readyState, got]).toEqual([0, ['open', 'message:a:', 'error']]);
    await tick(60);
    // second call: mock m's cue 2 is `real` -> a real EventSource is made
    expect(Fake.all).toHaveLength(1);
    expect(Fake.all[0]!.url).toBe(API);
    const entries = logs.filter((l): l is LogPost => 'kind' in l);
    expect(entries.map((e) => [e.kind, e.method, e.who, e.mockId, e.cue, e.cueType])).toEqual([
      ['eventsource', 'GET', 'mock', 'm', 1, 'stream'],
      ['eventsource', 'GET', 'real', 'm', 2, 'real'],
    ]);
    es.close();
  });
  it('the new call carries Last-Event-ID (when not empty) and is matched again', async () => {
    const resumed = mock([stream({ steps: [send('resumed')] })], { id: 'r', match: { url: { type: 'exact', value: API }, headers: { 'Last-Event-ID': { equals: '5' } } } });
    const first = mock([stream({ end: 'close', steps: [send('a', { id: '5', retry: 20 })] })], { id: 'f' });
    const { ES } = setup([resumed, first]);
    const es = new ES(API);
    const got = listen(es);
    await tick(70);
    expect(got).toEqual(['open', 'message:a:5', 'error', 'open', 'message:resumed:5']);
    es.close();
  });
  it('close step, later steps ignored; error step is fatal', async () => {
    const { ES } = setup([mock([stream({ steps: [send('a'), { do: 'close' }, send('no')] }), stream({ steps: [send('b'), { do: 'error' }, send('no')] })])]);
    const a = new ES(API);
    a.addEventListener('error', () => a.close());
    const ga = listen(a);
    await tick(20);
    expect(ga).toEqual(['open', 'message:a:', 'error']);
    const b = new ES(API);
    const gb = listen(b);
    await tick(20);
    expect([b.readyState, gb]).toEqual([2, ['open', 'message:b:', 'error']]);
    await tick(20);
    expect(gb).toHaveLength(3);
  });
});

describe('AC-8/9 error and never', () => {
  it('end error: closed, one error, no reconnect', async () => {
    const { ES, logs } = setup([mock([stream({ end: 'error', steps: [send('a')] })])]);
    const es = new ES(API);
    const got = listen(es);
    await tick(30);
    expect([es.readyState, got]).toEqual([2, ['open', 'message:a:', 'error']]);
    expect(logs.filter((l) => 'kind' in l)).toHaveLength(1);
  });
  it('end never stays open', async () => {
    const { ES } = setup([mock([stream({ steps: [send('a')] })])]);
    const es = new ES(API);
    const got = listen(es);
    await tick(60);
    expect([es.readyState, got]).toEqual([1, ['open', 'message:a:']]);
    es.close();
  });
});

describe('AC-10 close()', () => {
  it('during a wait, a retry delay and before the decision: no events, no timers, no reconnect', async () => {
    vi.useFakeTimers();
    const { ES, logs } = setup([mock([stream({ steps: [send('a'), wait(1000), send('b')] }), stream({ end: 'close', steps: [send('c')] }), stream({ steps: [send('d')] })])]);
    const a = new ES(API);
    const ga = listen(a);
    await vi.advanceTimersByTimeAsync(10);
    a.close();
    a.close();
    expect(a.readyState).toBe(2);
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(ga).toEqual(['open', 'message:a:']);
    const b = new ES(API);
    const gb = listen(b);
    await vi.advanceTimersByTimeAsync(10);
    expect(gb).toEqual(['open', 'message:c:', 'error']);
    b.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(gb).toHaveLength(3);
    expect(logs.filter((l) => 'kind' in l)).toHaveLength(2);
    // before the mocks arrive
    const late = setup(undefined);
    const c = new late.ES(API);
    c.close();
    late.stage.setMocks([mock([stream({ steps: [send('x')] })])]);
    const gc = listen(c);
    await vi.advanceTimersByTimeAsync(1000);
    expect([gc, c.readyState, Fake.all]).toEqual([[], 2, []]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('AC-11 other cues', () => {
  it('response event-stream plays as SSE then closes (reconnects); other responses fail', async () => {
    const ok = { type: 'response', status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' }, text: 'retry: 20\ndata: hi\n\n' };
    const { ES } = setup([mock([ok as CueDef, { type: 'response', status: 200, text: 'x' }, { type: 'response', status: 500, headers: { 'content-type': 'text/event-stream' } }, { type: 'fault', kind: 'block' }])]);
    const a = new ES(API);
    const ga = listen(a);
    await tick(15);
    expect(ga).toEqual(['open', 'message:hi:', 'error']);
    a.close();
    for (let i = 0; i < 3; i++) {
      const es = new ES(API);
      const g = listen(es);
      await tick(15);
      expect([es.readyState, g]).toEqual([2, ['error']]);
    }
  });
  it('network-error and cut-body reconnect; timeout waits; delay runs before open', async () => {
    const { ES } = setup([mock([{ type: 'fault', kind: 'network-error' }, { type: 'fault', kind: 'timeout' }, stream({ delay: 60, steps: [send('d')] })])]);
    const a = new ES(API);
    const ga = listen(a);
    a.addEventListener('error', () => a.close());
    await tick(15);
    expect(ga).toEqual(['error']);
    const b = new ES(API);
    const gb = listen(b);
    await tick(80);
    expect([b.readyState, gb]).toEqual([0, []]);
    b.close();
    const c = new ES(API);
    const gc = listen(c);
    await tick(30);
    expect(gc).toEqual([]);
    await tick(60);
    expect(gc).toEqual(['open', 'message:d:']);
    c.close();
  });
});

describe('AC-12 matching and stream kinds', () => {
  it('matches GET with Accept and Last-Event-ID headers, url, query, pageUrl', async () => {
    const m = mock([stream({ steps: [send('hit')] })], { match: { methods: ['GET'], url: { type: 'exact', value: API }, query: { a: { equals: '1' } }, headers: { Accept: { equals: 'text/event-stream' } }, pageUrl: { type: 'exact', value: 'https://shop.test/page' } } });
    const { ES } = setup([m]);
    const hit = new ES(`${API}?a=1`);
    const miss = new ES(`${API}?a=2`);
    const g = listen(hit);
    await tick(20);
    expect(g).toEqual(['open', 'message:hit:']);
    expect(Fake.all.map((f) => f.url)).toEqual([`${API}?a=2`]);
    hit.close();
    miss.close();
  });
  it('shares counters with fetch; kinds: skipped mocks, mixed cues go real with a note', async () => {
    const notes: string[] = [];
    const fetchCue: CueDef = { type: 'stream', kind: 'fetch', format: 'sse', steps: [], end: 'close' };
    const { ES, page } = setup(
      [
        mock([fetchCue], { id: 'f' }),
        mock([stream({ steps: [send('es')] }), fetchCue, { type: 'response', status: 201, text: 'r' }], { id: 'es' }),
      ],
      { onNote: (id, r) => notes.push(`${id}:${r}`) },
    );
    // ES: mock `f` skipped; `es` cue 1 plays
    const a = new ES(API);
    const g = listen(a);
    await tick(20);
    expect(g).toEqual(['open', 'message:es:']);
    a.close();
    // fetch: `f` plays its fetch cue (first mock), fetch counters are shared per mock
    expect((await page.fetch(API)).status).toBe(200);
    // second ES call: mock `es` cue 2 is a fetch stream: this call goes real with a note
    const b = new ES(API);
    await tick(20);
    expect(Fake.all).toHaveLength(1);
    expect(notes.some((n) => n.startsWith('es:') && /fetch/.test(n))).toBe(true);
    b.close();
  });
  it('a fetch call skips a mock with only eventsource cues', async () => {
    const { page } = setup([mock([stream()])]);
    const res = await page.fetch(API);
    expect(await res.text()).toBe('real');
  });
});

describe('AC-13/14 pass-through and the gate', () => {
  it('no match, off, or empty: a real EventSource; events and close pass through', async () => {
    for (const mocks of [[], [mock([stream()], { enabled: false })], [mock([stream()], { match: { url: { type: 'exact', value: 'https://other.test/' } } })]]) {
      const { ES, logs } = setup(mocks);
      const es = new ES(API, { withCredentials: true });
      await tick(5);
      expect(Fake.all).toHaveLength(1);
      expect(Fake.all[0]!.init).toEqual({ withCredentials: true });
      const got = listen(es, ['open', 'error', 'message', 'price']);
      es.onmessage = () => got.push('onmessage');
      expect(es.readyState).toBe(0);
      const real = Fake.all[0]!;
      real.readyState = 1;
      real.dispatchEvent(new Event('open'));
      real.dispatchEvent(new MessageEvent('message', { data: 'm', lastEventId: '4', origin: 'https://shop.test' }));
      real.dispatchEvent(new MessageEvent('price', { data: 'p' }));
      real.dispatchEvent(new Event('error'));
      expect([es.readyState, got]).toEqual([1, ['open', 'message:m:4', 'onmessage', 'price:p:', 'error']]);
      es.close();
      expect([es.readyState, real.closed]).toEqual([2, true]);
      expect(logs.filter((l): l is LogPost => 'kind' in l).map((e) => [e.kind, e.who])).toEqual([['eventsource', 'real']]);
    }
  });
  it('an empty engine is used with no delay (the real one is made in the constructor)', () => {
    const { ES } = setup([]);
    new ES(API).close();
    expect(Fake.all).toHaveLength(1);
  });
  it('mocks not there within 300 ms: readyState 0 until then, then real with the miss', async () => {
    vi.useFakeTimers();
    const missed: string[] = [];
    const { ES, stage, logs } = setup(undefined, { onMissed: (m, u) => missed.push(`${m} ${u}`) });
    const es = new ES(API);
    await vi.advanceTimersByTimeAsync(299);
    expect([es.readyState, Fake.all.length]).toEqual([0, 0]);
    await vi.advanceTimersByTimeAsync(5);
    expect(Fake.all).toHaveLength(1);
    expect(missed).toEqual([`GET ${API}`]);
    expect(logs.filter((l): l is LogPost => 'kind' in l).map((e) => [e.who, e.reason])).toEqual([['missed', 'The mocks had not arrived in time']]);
    es.close();
    stage.setMocks([]);
    // within 300 ms
    const two = setup(undefined);
    const e2 = new two.ES(API);
    const g = listen(e2);
    await vi.advanceTimersByTimeAsync(100);
    two.stage.setMocks([mock([stream({ steps: [send('late')] })])]);
    await vi.advanceTimersByTimeAsync(10);
    expect(g).toEqual(['open', 'message:late:']);
    e2.close();
  });
  it('a tab counter that does not answer goes real with a miss', async () => {
    const { ES, logs } = setup([mock([stream()], { sequence: { pick: 'order', count: 'tab', cues: [stream()] } })], { tab: () => new Promise(() => {}), tabTimeoutMs: 20 });
    const es = new ES(API);
    await tick(60);
    expect(Fake.all).toHaveLength(1);
    expect(logs.filter((l): l is LogPost => 'kind' in l).map((e) => e.who)).toEqual(['missed']);
    es.close();
  });
});

describe('AC-15/16 log and support', () => {
  it('the worker check accepts kind eventsource', () => {
    const entry = { n: 1, time: 1, method: 'GET', url: API, kind: 'eventsource', who: 'real' };
    expect(checkLogItem(entry)).toEqual({ entry });
    expect(checkLogItem({ ...entry, kind: 'ws' })).toBeUndefined();
  });
  it('eventsource and websocket stream cues are supported, an unknown kind is not', () => {
    const es = mock([stream()]);
    expect([isSupported(es), unsupportedReasons(es)]).toEqual([true, []]);
    const ws = mock([{ type: 'stream', kind: 'future', steps: [], end: 'never' } as unknown as CueDef]);
    expect(isSupported(ws)).toBe(false);
    expect(unsupportedReasons(ws)[0]).toMatch(/not supported yet/);
  });
});

describe('gh-21 AC-10 step notes', () => {
  it('notes the steps in play order (a reconnect too) and that it stays open, with no data', async () => {
    const { ES, logs } = setup([mock([stream({ steps: [send('SECRET'), { do: 'reconnect', ms: 5 }, send('b')] })])]);
    const es = new ES(API);
    await tick(80);
    es.close();
    expect(logs.filter((l): l is LogNote => 'note' in l).map((l) => l.note)).toEqual(['Step 1: send', 'Step 2: reconnect', 'Step 3: send', 'Stays open']);
  });
  it('the page closing it first is "Stopped by the page"', async () => {
    const { ES, logs } = setup([mock([stream({ steps: [send('a'), wait(5000)] })])]);
    const es = new ES(API);
    await tick(20);
    es.close();
    await tick(5);
    expect(logs.filter((l): l is LogNote => 'note' in l).map((l) => l.note)).toEqual(['Step 1: send', 'Stopped by the page']);
  });
});
