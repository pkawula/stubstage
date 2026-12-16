import type { CueDef } from './format';
import { sleep, until, type Engine, type Track } from './engine';
import { stepNotes } from './stream';
import { textMatches, type RequestSample } from './match';
import { b64 } from './capture';

type Stream = Extract<CueDef, { type: 'stream' }>;
type Payload = { text?: string; base64?: string };
type Page = { WebSocket?: typeof WebSocket; location?: { href: string } };
type Plan = CueDef | undefined;

const STOP = Symbol('stop');
const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

const utf8 = (s: string): number => new TextEncoder().encode(s).length;
type Bin = { buffer?: ArrayBuffer; byteOffset?: number; byteLength: number };
const bin = (d: Bin): Uint8Array => new Uint8Array(d.buffer ?? (d as ArrayBuffer), d.byteOffset, d.byteLength);
const size = (d: unknown): number => (d as Blob).size ?? (d as Bin).byteLength ?? utf8(String(d));
/** What a `receive` step matches against: text as it is, binary as base64 (read now, so a reused buffer does not matter). */
const textOf = (d: unknown): Promise<string> =>
  d instanceof Blob ? d.arrayBuffer().then((b) => b64(new Uint8Array(b))) : Promise.resolve((d as Bin).byteLength === undefined ? String(d) : b64(bin(d as Bin)));
/** A close code the browser lets a page send. */
const sendable = (code: number): boolean => code === 1000 || (code >= 3000 && code <= 4999);
const never = (): Promise<never> => new Promise<never>(() => {});

/**
 * Replaces `target.WebSocket`. A socket that no mock wants is the browser's own, made with the page's own arguments.
 * Any other is an object of ours that looks the same (a prototype that serves both) and plays the cue of a shared engine;
 * `real: true` cues, and sockets that had to wait for the mocks, wrap a real socket and pass everything through.
 */
export function patchWebSocket(target: Page, engine: Engine): void {
  const N = target.WebSocket;
  if (!N) return;
  const st = setTimeout;
  const socks = new WeakMap<object, Sock>();
  /** Stops recording a real socket the page holds itself, when the page closes it (then no end is recorded). */
  const recs = new WeakMap<object, () => void>();

  class Sock {
    readyState = 0;
    protocol = '';
    extensions = '';
    binaryType: BinaryType = 'blob';
    private ba = 0;
    private n: WebSocket | undefined;
    private cue: Stream | undefined;
    private x = false;
    private l = false;
    private w: (() => void) | undefined;
    private q: Promise<string>[] = [];
    private h: Record<string, ((e: Event) => void) | null> = {};
    /** The real server answers this socket (who: real): it is recorded. */
    real = false;
    private r: (() => void) | undefined;

    constructor(
      private me: EventTarget,
      readonly url: string,
      private args: unknown[],
      private asked: string[],
      readonly track: Track,
      readonly ac: AbortController,
    ) {}

    get bufferedAmount(): number {
      return this.ba + (this.n?.bufferedAmount ?? 0);
    }
    read(k: string): unknown {
      return k.startsWith('on') ? (this.h[k] ?? null) : (this as unknown as Record<string, unknown>)[k];
    }
    write(k: string, v: unknown): void {
      if (k.startsWith('on')) {
        if (!(k in this.h)) this.me.addEventListener(k.slice(2), (e) => this.h[k]?.call(this.me, e));
        this.h[k] = typeof v === 'function' ? (v as (e: Event) => void) : null;
      } else if (k === 'binaryType' && (v === 'blob' || v === 'arraybuffer')) {
        this.binaryType = v;
        if (this.n) this.n.binaryType = v;
      }
    }

    private say(e: Event): void {
      this.me.dispatchEvent(e);
    }
    private sh(code: number, reason: string, clean: boolean): void {
      this.say(new CloseEvent('close', { code, reason, wasClean: clean }));
    }
    private org(): string {
      return new URL(this.url).origin;
    }
    /** The next task, and the end of the script when the page closed the socket meanwhile. */
    private nx = (): Promise<void> => new Promise<void>((r) => st(r, 0));
    private async tk(): Promise<void> {
      await this.nx();
      if (this.ac.signal.aborted) throw STOP;
    }
    private cn(code?: number, reason?: string): void {
      try {
        if (code !== undefined && sendable(code) && utf8(reason ?? '') <= 123) this.n?.close(code, reason);
        else this.n?.close();
      } catch {
        // already closed
      }
    }

    /** Decides who plays this socket, then plays it. Never throws: a page that closed the socket ends it quietly. */
    async go(plan: Plan | Promise<Plan>): Promise<void> {
      try {
        const cue = await plan;
        if (!cue) return this.rl();
        await engine.wait(cue, this.ac.signal);
        if (cue.type === 'fault') {
          if (cue.kind === 'timeout') await until(never(), this.ac.signal);
          else await this.end(1006, '', true);
        } else if (cue.type === 'stream') {
          this.cue = cue;
          if (cue.real) return this.rl();
          await this.tk();
          this.readyState = 1;
          this.protocol = this.asked[0] ?? '';
          this.l = cue.steps.some((s) => s.do === 'receive');
          this.say(new Event('open'));
          await this.run(cue);
        }
      } catch {
        // closed by the page
      }
    }

    /** A real socket behind this one: its events are ours, the page's sends go to it. */
    private rl(): void {
      let n: WebSocket;
      try {
        n = new N!(...(this.args as [string]));
      } catch {
        return void this.end(1006, '', true).catch(() => {});
      }
      this.n = n;
      if (this.real) this.r = engine.rec?.socket(n, this.url);
      n.binaryType = this.binaryType;
      n.addEventListener('open', () => {
        if (this.x || this.readyState !== 0) return;
        this.readyState = 1;
        this.protocol = n.protocol;
        this.extensions = n.extensions;
        if (this.cue) this.l = this.cue.steps.some((s) => s.do === 'receive');
        this.say(new Event('open'));
        if (this.cue) void this.run(this.cue);
      });
      n.addEventListener('message', (e) => {
        if (!this.x && this.readyState !== 3) this.say(new MessageEvent('message', { data: e.data, origin: e.origin }));
      });
      n.addEventListener('error', () => {
        if (this.x || this.readyState === 3) return;
        this.readyState = n.readyState;
        this.say(new Event('error'));
      });
      n.addEventListener('close', (e) => {
        if (this.x) return;
        this.ac.abort(STOP);
        this.readyState = 3;
        this.sh(e.code, e.reason, e.wasClean);
      });
    }

    /** The steps of a cue, then its `end`. */
    private async run(cue: Stream): Promise<void> {
      const nt = stepNotes(this.track, this.ac.signal);
      try {
        for (const s of cue.steps) {
          if (s.do !== 'receive') nt.at(s);
          if (s.do === 'wait') await sleep(s.ms, this.ac.signal);
          else if (s.do === 'send') await this.dv(s);
          else if (s.do === 'receive') {
            await this.rc(s);
            nt.at(s);
          } else if (s.do === 'close' || s.do === 'error') {
            nt.end(s.do);
            return await (s.do === 'close' ? this.end(s.code ?? 1005, s.reason ?? '', false) : this.end(1006, '', true));
          }
        }
        nt.end(cue.end);
        if (cue.end !== 'never') await this.end(cue.end === 'close' ? 1000 : 1006, '', cue.end === 'error');
      } catch {
        // closed by the page, or a step that cannot play
      }
    }

    private async dv(p: Payload): Promise<void> {
      await this.tk();
      if (this.readyState !== 1) throw STOP;
      let data: string | ArrayBuffer | Blob;
      if (p.text !== undefined) data = p.text;
      else {
        const bytes = Uint8Array.from(atob(p.base64!), (c) => c.charCodeAt(0));
        data = this.binaryType === 'arraybuffer' ? bytes.buffer : new Blob([bytes]);
      }
      this.say(new MessageEvent('message', { data, origin: this.org() }));
    }

    private async rc(s: Extract<Stream['steps'][number], { do: 'receive' }>): Promise<void> {
      for (;;) {
        while (this.q.length) {
          if (textMatches(s.match, await this.q.shift()!)) {
            if (s.reply) await this.dv(s.reply);
            return;
          }
        }
        await until(new Promise<void>((r) => (this.w = r)), this.ac.signal);
      }
    }

    /** The script closes the socket (also the real one) or breaks it. */
    private async end(code: number, reason: string, error: boolean): Promise<void> {
      await this.tk();
      this.x = true;
      this.cn(code, reason);
      if (error) {
        this.readyState = 3;
        this.say(new Event('error'));
        await this.nx();
        this.sh(1006, '', false);
      } else {
        this.readyState = 2;
        await this.nx();
        this.readyState = 3;
        this.sh(code, reason, true);
      }
      this.ac.abort(STOP);
    }

    send(data: unknown): void {
      const rs = this.readyState;
      if (rs === 0) throw new DOMException('Still CONNECTING', 'InvalidStateError');
      if (this.n) this.n.send(data as string);
      else if (rs !== 1) this.ba += size(data);
      if (rs === 1 && this.l) {
        this.q.push(textOf(data));
        this.w?.();
      }
    }

    close(code?: number, reason?: string): void {
      if (code !== undefined && !sendable((code = +code || 0)))
        throw new DOMException('Code not 1000 or 3000-4999', 'InvalidAccessError');
      if (reason !== undefined && utf8((reason = String(reason))) > 123) throw new DOMException('Reason over 123 bytes', 'SyntaxError');
      const rs = this.readyState;
      if (rs > 1) return;
      this.ac.abort(STOP);
      this.track.done('aborted'); // does nothing when a choice was already logged
      this.r?.();
      this.readyState = 2;
      if (this.n) {
        this.n.close(code, reason);
      } else if (rs === 0) {
        st(() => {
          this.readyState = 3;
          this.say(new Event('error'));
        }, 0);
        st(() => this.sh(1006, '', false), 0);
      } else {
        st(() => {
          this.readyState = 3;
          this.sh(code ?? 1005, code === undefined ? '' : (reason ?? ''), true);
        }, 0);
      }
    }
  }

  /** The cue a new socket plays, undefined when it goes to the real server. A tab counter makes it a promise. */
  function decide(sample: RequestSample, track: Track, signal: AbortSignal, real: () => void): Plan | Promise<Plan> {
    if (engine.missing) {
      engine.missed(sample.method, sample.url);
      track.done('missed', { reason: 'The mocks had not arrived in time' });
      return undefined;
    }
    const mock = engine.empty ? undefined : engine.findSocket(sample);
    if (!mock) {
      track.done('real');
      real();
      return undefined;
    }
    const pick = (cue: CueDef | undefined): Plan => {
      if (!cue) track.done('missed', { mock, reason: 'The tab counter did not answer in time' });
      else track.done(cue.type === 'real' ? 'real' : 'mock', { mock, cue });
      if (cue?.type === 'real') real();
      return cue?.type === 'real' ? undefined : cue;
    };
    const cue = engine.next(mock, sample, signal, track);
    return cue instanceof Promise ? cue.then(pick) : pick(cue);
  }

  /** Address and protocols as the browser reads them; undefined when it would refuse them (it then reports the error itself). */
  function parse(args: unknown[]): { url: string; asked: string[] } | undefined {
    try {
      if (args.length === 0) return undefined;
      const u = new URL(String(args[0]), typeof document === 'undefined' ? undefined : document.baseURI);
      u.protocol = u.protocol.replace('http', 'ws');
      if ((u.protocol !== 'ws:' && u.protocol !== 'wss:') || u.href.includes('#')) return undefined;
      const p = args[1];
      const asked = p === undefined ? [] : Array.isArray(p) ? p.map(String) : [String(p)];
      return asked.every((x) => TOKEN.test(x)) && new Set(asked).size === asked.length ? { url: u.href, asked } : undefined;
    } catch {
      return undefined;
    }
  }

  const proto = Object.create(Object.getPrototypeOf(N.prototype) as object) as object;
  const F = function WebSocket(this: unknown, ...args: unknown[]): unknown {
    const nt = new.target;
    if (!nt) return (N as unknown as (...a: unknown[]) => unknown)(...args);
    const make = () => Reflect.construct(N, args, nt) as object;
    const info = parse(args);
    if (!info) return make();
    const sample: RequestSample = { method: 'GET', url: info.url, headers: {} };
    if (target.location?.href !== undefined) sample.pageUrl = target.location.href;
    const track = engine.track('GET', info.url, 'websocket');
    const ac = new AbortController();
    const open = engine.open;
    // Who answers may be decided later (a tab counter, the mocks still on their way): the socket made then is recorded.
    const made: { sock?: Sock } = {};
    let real = false;
    const mark = () => void (made.sock ? (made.sock.real = true) : (real = true));
    const first = open ? decide(sample, track, ac.signal, mark) : undefined;
    if (open && first === undefined) {
      const ws = make();
      const stop = real ? engine.rec?.socket(ws as WebSocket, info.url) : undefined;
      if (stop) recs.set(ws, stop);
      return ws;
    }
    const self = Reflect.construct(EventTarget, [], nt) as EventTarget;
    const sock = (made.sock = new Sock(self, info.url, args, info.asked, track, ac));
    socks.set(self, sock);
    void sock.go(open ? first : until(engine.ready, ac.signal).then(() => decide(sample, track, ac.signal, mark)));
    return self;
  };

  // The prototype of the browser's WebSocket, with each member served by our object when `this` is one, else by the browser.
  for (const k of Reflect.ownKeys(N.prototype)) {
    const d = Reflect.getOwnPropertyDescriptor(N.prototype, k)!;
    const { get, set, value } = d;
    if (get) {
      d.get = function (this: object) {
        const s = socks.get(this);
        return s ? s.read(k as string) : get.call(this);
      };
      if (set) {
        d.set = function (this: object, v: unknown) {
          const s = socks.get(this);
          return s ? s.write(k as string, v) : set.call(this, v);
        };
      }
    } else if (k === 'constructor') d.value = F;
    else if (typeof value === 'function') {
      d.value = function (this: object, ...a: unknown[]) {
        const s = socks.get(this) as unknown as Record<string, (...a: unknown[]) => unknown> | undefined;
        if (k === 'close') recs.get(this)?.();
        return s ? s[k as string]!(...a) : value.apply(this, a);
      };
    }
    Object.defineProperty(proto, k, d);
  }
  Object.defineProperties(F, { ...Object.getOwnPropertyDescriptors(N), prototype: { value: proto } });
  target.WebSocket = F as unknown as typeof WebSocket;
}
