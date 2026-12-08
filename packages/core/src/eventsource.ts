import type { CueDef } from './format';
import { sleep, type Engine, type Track } from './engine';
import { cueParts } from './answer';
import type { RequestSample } from './match';
import { chunkOf, playSteps, sseParser, stepNotes, type SseEvent } from './stream';

type Target = { EventSource?: typeof EventSource; location?: { href: string } };
type StreamCue = Extract<CueDef, { type: 'stream' }>;

/** The reconnection time of a new EventSource (as Chrome). */
const RETRY_MS = 3000;

/** Replaces `target.EventSource` with an object that plays the mocks of a shared engine, or hands the page a real one. */
export function patchEventSource(target: Target, engine: Engine): void {
  const Found = target.EventSource;
  if (!Found) return;
  const Base: typeof EventSource = Found;
  // Private copies: the page may replace these later.
  const ET = EventTarget;
  const Ev = Event;
  const Msg = MessageEvent;
  const Dom = DOMException;
  const URLs = URL;
  const dispatch = ET.prototype.dispatchEvent;
  const FORWARDED = ['open', 'error', 'message'];

  class StubEventSource extends ET {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSED = 2;
    #url: string;
    #origin: string;
    #creds: boolean;
    #state = 0;
    #retry = RETRY_MS;
    #id = '';
    #ctl = new AbortController();
    #real: EventSource | undefined;
    #types = new Set(FORWARDED);
    #init: EventSourceInit | undefined;
    /** The recorder's view of the real connection (only while recording may be on). */
    #rec: ((e: Event) => void) | undefined;

    constructor(url: string | URL, init?: EventSourceInit) {
      super();
      let u: URL;
      try {
        u = new URLs(String(url), typeof document === 'undefined' ? undefined : document.baseURI);
      } catch {
        throw new Dom(`Failed to construct 'EventSource': Cannot resolve '${String(url)}'.`, 'SyntaxError');
      }
      this.#url = u.href;
      this.#origin = u.origin;
      this.#creds = Boolean(init?.withCredentials);
      this.#init = init;
      void this.#connect();
    }

    get url(): string {
      return this.#url;
    }
    get withCredentials(): boolean {
      return this.#creds;
    }
    get readyState(): number {
      return this.#real ? this.#real.readyState : this.#state;
    }
    close(): void {
      this.#rec = undefined; // closed by the page: no end is recorded
      this.#ctl.abort();
      this.#state = 2;
      this.#real?.close();
    }
    override addEventListener(type: string, ...rest: [EventListenerOrEventListenerObject | null, (boolean | AddEventListenerOptions)?]): void {
      super.addEventListener(type, ...rest);
      if (!this.#types.has(type)) {
        this.#types.add(type);
        this.#real?.addEventListener(type, this.#relay);
      }
    }

    #emit(e: Event): void {
      dispatch.call(this, e);
    }
    #fire(type: string): void {
      this.#emit(new Ev(type));
    }
    #relay = (e: Event): void => {
      this.#rec?.(e);
      this.#emit(e instanceof Msg ? new Msg(e.type, { data: e.data, origin: e.origin, lastEventId: e.lastEventId }) : new Ev(e.type));
    };

    /** The page gets a real connection; its events are passed on as ours. */
    #goReal(record: boolean): void {
      if (this.#ctl.signal.aborted) return;
      const real = (this.#real = new Base(this.#url, this.#init));
      if (record) this.#rec = engine.rec?.source(this.#url, real);
      for (const t of this.#types) real.addEventListener(t, this.#relay);
    }

    /** One connection attempt: decided by the engine, then played or handed to the real server. */
    async #connect(): Promise<void> {
      const { signal } = this.#ctl;
      const sample: RequestSample = { method: 'GET', url: this.#url, headers: { accept: 'text/event-stream', ...(this.#id ? { 'last-event-id': this.#id } : {}) } };
      if (target.location?.href !== undefined) sample.pageUrl = target.location.href;
      const track = engine.track('GET', this.#url, 'eventsource');
      const real = (record = true) => this.#goReal(record);
      try {
        if (!engine.open) {
          await new Promise<void>((resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            void engine.ready.then(resolve);
          });
        }
        if (signal.aborted) throw signal.reason;
        if (engine.empty) {
          track.done('real');
          return real();
        }
        if (engine.missing) {
          engine.missed('GET', this.#url);
          track.done('missed', { reason: 'The mocks had not arrived in time' });
          return real(false);
        }
        const mock = await engine.find(sample, undefined, signal, undefined, 'eventsource');
        if (!mock) {
          track.done('real');
          return real();
        }
        if (signal.aborted) throw signal.reason;
        const cue = await engine.next(mock, sample, signal, track);
        if (!cue) {
          track.done('missed', { mock, reason: 'The tab counter did not answer in time' });
          return real(false);
        }
        if (cue.type === 'stream' && cue.kind !== 'eventsource') {
          track.done('real', { mock, cue });
          engine.note(mock.id, `stream cue kind ${cue.kind} plays only for ${cue.kind === 'fetch' ? 'fetch' : 'WebSocket'}`, track);
          return real();
        }
        track.done(cue.type === 'real' ? 'real' : 'mock', { mock, cue });
        await engine.wait(cue, signal);
        if (signal.aborted) throw signal.reason;
        if (cue.type === 'real') return real();
        await this.#play(cue, signal, track);
      } catch {
        track.done('aborted'); // does nothing when a choice was already logged; the page closed it
      }
    }

    /** Opens, and feeds `bytes` (what the server would send) through the parser. */
    #open(): ReturnType<typeof sseParser> {
      this.#state = 1;
      this.#fire('open');
      return sseParser(
        {
          id: (id) => void (this.#id = id),
          event: (e: SseEvent) => {
            if (this.#state === 1) this.#emit(new Msg(e.type, { data: e.data, origin: this.#origin, lastEventId: e.lastEventId }));
          },
          retry: (ms) => void (this.#retry = ms),
        },
        this.#id,
      );
    }

    /** The connection failed for good. */
    #fail(): void {
      this.#state = 2;
      this.#ctl.abort();
      this.#fire('error');
    }

    /** The connection dropped: error now, and after `ms` (the retry time when not given) it goes on. */
    async #drop(ms?: number): Promise<void> {
      const { signal } = this.#ctl;
      this.#state = 0;
      this.#fire('error');
      await sleep(ms ?? this.#retry, signal);
    }

    async #play(cue: CueDef, signal: AbortSignal, track: Track): Promise<void> {
      if (cue.type === 'stream') return this.#stream(cue, signal, track);
      if (cue.type === 'response') {
        const { status, headers, bytes } = cueParts(cue);
        const type = new Headers(headers).get('content-type') ?? '';
        if (status !== 200 || !/^text\/event-stream\s*(;|$)/i.test(type)) return this.#fail();
        if (bytes) this.#open().push(bytes);
        else this.#open();
        return this.#reconnect();
      }
      if (cue.type === 'fault') {
        if (cue.kind === 'block') return this.#fail();
        if (cue.kind === 'timeout') return;
        return this.#reconnect(); // network-error, cut-body
      }
    }

    /** Ends as a close: error, wait, and a new call through the engine. */
    async #reconnect(): Promise<void> {
      const { signal } = this.#ctl;
      try {
        await this.#drop();
      } catch {
        return; // closed while waiting
      }
      if (!signal.aborted) await this.#connect();
    }

    async #stream(cue: StreamCue, signal: AbortSignal, track: Track): Promise<void> {
      let parser = this.#open();
      const notes = stepNotes(track, signal);
      let rest = cue.steps;
      for (;;) {
        const at = rest.findIndex((s) => s.do === 'reconnect');
        const last = at === -1;
        let ended: 'close' | 'error' | undefined;
        await playSteps(
          last ? rest : rest.slice(0, at),
          last ? cue.end : 'never',
          {
            send: (step) => parser.push(chunkOf(step, 'sse')),
            done: (how) => void (ended = how),
          },
          signal,
          last ? notes : { ...notes, end: (how) => how === 'never' || notes.end(how) },
        );
        if (signal.aborted) return;
        if (ended === 'error') return this.#fail();
        if (ended === 'close') return this.#reconnect();
        if (last) return; // never
        const step = rest[at]!;
        notes.at(step);
        try {
          await this.#drop(step.do === 'reconnect' ? step.ms : undefined);
        } catch {
          return;
        }
        parser = this.#open();
        rest = rest.slice(at + 1);
      }
    }
  }

  const handlers = new WeakMap<object, Record<string, EventListener | null>>();
  // Handlers `onopen`, `onmessage`, `onerror`: a function or null.
  for (const type of FORWARDED) {
    Object.defineProperty(StubEventSource.prototype, `on${type}`, {
      configurable: true,
      enumerable: true,
      get(this: StubEventSource): EventListener | null {
        return handlers.get(this)?.[type] ?? null;
      },
      set(this: StubEventSource, fn: unknown) {
        const mine = handlers.get(this) ?? {};
        handlers.set(this, mine);
        const had = type in mine;
        mine[type] = typeof fn === 'function' ? (fn as EventListener) : null;
        if (!had) this.addEventListener(type, (e) => mine[type]?.call(this, e));
      },
    });
  }
  Object.setPrototypeOf(StubEventSource.prototype, Base.prototype);
  Object.defineProperty(StubEventSource, 'name', { value: 'EventSource', configurable: true });
  for (const [k, v] of [['CONNECTING', 0], ['OPEN', 1], ['CLOSED', 2]] as const) Object.defineProperty(StubEventSource.prototype, k, { value: v, enumerable: true });
  target.EventSource = StubEventSource as unknown as typeof EventSource;
}
