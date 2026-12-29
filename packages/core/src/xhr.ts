import type { CueDef, MockDef } from './format';
import { createEngine, until, WAIT, type Engine, type EngineOptions, type Track } from './engine';
import { cueParts } from './answer';
import type { RequestSample } from './match';
import { patchJson, replacement, type BodyChangeDef } from './patch';
import { sentName, signInNames, type SentName } from './capture';

type Target = { XMLHttpRequest?: typeof XMLHttpRequest; location?: { href: string } };
type Body = XMLHttpRequestBodyInit | Document | null | undefined;

/** Cancels our own waiting (a delay, a body read) with no events. */
const QUIET = { why: 'quiet' };

const PHRASES: Record<number, string> = {
  200: 'OK', 201: 'Created', 202: 'Accepted', 204: 'No Content', 206: 'Partial Content', 301: 'Moved Permanently', 302: 'Found', 304: 'Not Modified',
  400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed', 409: 'Conflict', 410: 'Gone',
  422: 'Unprocessable Entity', 429: 'Too Many Requests', 500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout',
};
const HIDDEN = new Set(['set-cookie', 'set-cookie2']);
/** The events that end a request (for the recorder). */
const ENDS = ['load', 'error', 'timeout', 'abort'];
/** Header lines as name and value pairs. */
const headerList = (raw: string): [string, string][] =>
  raw.split('\r\n').flatMap((line) => {
    const at = line.indexOf(':');
    return at > 0 ? [[line.slice(0, at).trim(), line.slice(at + 1).trim()] as [string, string]] : [];
  });

/** An answer, as a page sees it: real (read through a hidden request) or from a cue. */
interface Res {
  status: number;
  headers: Headers;
  bytes: Uint8Array<ArrayBuffer>;
  url: string;
  /** A network error: status 0 and nothing to read. */
  failed?: true;
}
const failure = (url = ''): Res => ({ status: 0, headers: new Headers(), bytes: new Uint8Array(), url, failed: true });

/** A request body fixed at the time of send(): later changes by the page do not matter. */
interface Snap {
  /** What to send to the real server. */
  body: Body;
  /** Text of the body (undefined: none or unreadable); a Blob is read later. */
  text: () => Promise<string | undefined>;
  /** Text now (undefined: none or unreadable), or WAIT when it can only be read later. */
  now: string | undefined | typeof WAIT;
  size: number;
}

function fromCue(cue: Parameters<typeof cueParts>[0], url: string): Res {
  const p = cueParts(cue);
  return { status: p.status, headers: new Headers(p.headers), bytes: p.bytes ?? new Uint8Array(), url };
}

const decode = (bytes: BufferSource): string => new TextDecoder().decode(bytes);

function snapshot(body: Body): Snap {
  const none = (copy: Body, now?: string): Snap => ({ body: copy, text: () => Promise.resolve(now), now, size: 0 });
  if (body == null) return none(body);
  if (typeof body === 'string') return { ...none(body, body), size: new TextEncoder().encode(body).length };
  if (body instanceof URLSearchParams) {
    const text = String(body);
    return { ...none(new URLSearchParams(body), text), size: new TextEncoder().encode(text).length };
  }
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    const copy = (body instanceof ArrayBuffer ? new Uint8Array(body.slice(0)) : new Uint8Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength))) as Uint8Array<ArrayBuffer>;
    const text = decode(copy);
    return { ...none(copy, text), size: copy.length };
  }
  if (body instanceof Blob) return { body, text: () => body.text().catch(() => undefined), now: WAIT, size: body.size };
  if (body instanceof FormData) {
    const copy = new FormData();
    for (const [k, v] of body) copy.append(k, v);
    return none(copy);
  }
  return none(body);
}

/** An event of the XHR family: progress events carry sizes. */
function progress(type: string, loaded = 0, total = 0): Event {
  if (typeof ProgressEvent === 'function') return new ProgressEvent(type, { lengthComputable: total > 0, loaded, total });
  return Object.assign(new Event(type), { lengthComputable: total > 0, loaded, total });
}

const invalid = (what: string) => new DOMException(`Failed to execute '${what}' on 'XMLHttpRequest': the object's state must be OPENED.`, 'InvalidStateError');

/** Replaces `target.XMLHttpRequest`. Must run before any page script. */
export function installXhr(target: Target, options: EngineOptions = {}): { setMocks(mocks: readonly MockDef[]): void } {
  const engine = createEngine(options);
  patchXhr(target, engine);
  return { setMocks: (mocks) => engine.setMocks(mocks) };
}

/** Replaces `target.XMLHttpRequest` with a subclass that plays the mocks of a shared engine. */
export function patchXhr(target: Target, engine: Engine): void {
  const Found = target.XMLHttpRequest;
  if (!Found) return;
  const Base: typeof XMLHttpRequest = Found;
  const native = (key: string) => Object.getOwnPropertyDescriptor(Base.prototype, key) as PropertyDescriptor;
  const getNative = (self: XMLHttpRequest, key: string): unknown => native(key).get!.call(self);
  const setNative = (self: XMLHttpRequest, key: string, value: unknown): void => void native(key).set!.call(self, value);
  const baseUrl = () => (typeof document === 'undefined' ? undefined : document.baseURI);

  class StubXHR extends Base {
    /** Our own state is in charge: from send() until the request goes to the real server, or until the next open(). */
    #ours = false;
    #v = 0;
    #sent = false;
    #nativeSent = false;
    #sync = false;
    #method = 'GET';
    #url = '';
    #open: unknown[] = [];
    #req = new Headers();
    #asked: number | undefined;
    #mime: string | undefined;
    #ctl: AbortController | undefined;
    #timer: ReturnType<typeof setTimeout> | undefined;
    #started = 0;
    #res: Res | undefined;
    #hidden: XMLHttpRequest | undefined;
    #cache: Record<string, unknown> = {};
    #muteX = false;
    #muteU = false;
    #upDone = true;
    #upBody = false;
    #size = 0;
    #track: Track | undefined;
    /** A request the real server answers while recording may be on: when it started and the sign-in header names. */
    #rec: { start: number; url: string; names: string[]; sent: SentName | undefined; drop: () => void; copy?: ArrayBuffer } | undefined;
    /** For the recorder: the operation name of the body of the last send(). */
    #name: SentName | undefined;

    constructor() {
      super();
      // Our own loadstart already fired when a request is handed to the real server: hide the real one.
      this.addEventListener('loadstart', (e) => {
        if (this.#muteX) e.stopImmediatePropagation();
        this.#muteX = false;
      });
      this.upload.addEventListener('loadstart', (e) => {
        if (this.#muteU) e.stopImmediatePropagation();
        this.#muteU = false;
      });
    }

    // --- request side ---
    override open(...args: [string, string | URL, boolean?, (string | null)?, (string | null)?]): void {
      const was = this.#ours ? this.#v : -1;
      this.#settle();
      if (this.#rec) this.#unwatch();
      const next = new Headers();
      super.open(...(args as [string, string | URL, boolean, string | null, string | null]));
      this.#ours = false;
      this.#v = 0;
      this.#sent = false;
      this.#nativeSent = false;
      this.#res = undefined;
      this.#cache = {};
      this.#mime = undefined;
      this.#req = next;
      this.#open = args.slice(2);
      this.#sync = args.length > 2 && !args[2];
      this.#method = String(args[0]).toUpperCase();
      this.#url = String(args[1]);
      // We kept the real object at OPENED while ours moved on: it did not see the change, so say it.
      if (was !== -1 && was !== 1) this.dispatchEvent(new Event('readystatechange'));
    }

    override setRequestHeader(name: string, value: string): void {
      if (this.#ours) throw invalid('setRequestHeader');
      super.setRequestHeader(name, value);
      try {
        this.#req.append(name, value);
      } catch {
        // the real object already refused it
      }
    }

    override overrideMimeType(mime: string): void {
      super.overrideMimeType(mime);
      this.#mime = mime;
      this.#cache = {};
    }

    override get timeout(): number {
      return this.#asked ?? (getNative(this, 'timeout') as number);
    }
    override set timeout(value: number) {
      setNative(this, 'timeout', value);
      this.#asked = Number(value) || 0;
    }

    override send(body?: Body): void {
      if (this.#ours) throw invalid("send");
      if (this.#nativeSent || (getNative(this, 'readyState') as number) !== 1) return super.send(body);
      const sample = this.#sample();
      this.#name = engine.rec && !engine.rec.off ? sentName(this.#method, body) : undefined;
      if (engine.open && engine.empty) {
        if (sample && engine.logging) engine.track(sample.method, sample.url, 'xhr').done('real');
        if (sample) this.#record(sample);
        return super.send(body);
      }
      if (!sample) return super.send(body);
      const track = engine.track(sample.method, sample.url, 'xhr');
      this.#track = track;
      if (this.#sync) return this.#sendSync(body, sample, track);
      const snap = snapshot(this.#method === 'GET' || this.#method === 'HEAD' ? null : body);
      const ctl = new AbortController();
      this.#ctl = ctl;
      this.#ours = true;
      this.#sent = true;
      this.#v = 1;
      this.#res = undefined;
      this.#started = Date.now();
      this.#size = snap.size;
      this.#upDone = snap.body == null;
      this.#upBody = !this.#upDone;
      if (this.timeout > 0) this.#timer = setTimeout(() => this.#fail('timeout', ctl), this.timeout);
      this.dispatchEvent(progress('loadstart'));
      if (!this.#upDone) this.upload.dispatchEvent(progress('loadstart', 0, snap.size));
      void this.#run(snap, sample, ctl, track);
    }

    override abort(): void {
      if (!this.#ours) return super.abort();
      if (this.#sent) this.#fail('abort', this.#ctl);
      if (this.#v === 4) this.#v = 0;
    }

    #sample(): RequestSample | undefined {
      try {
        const url = new URL(this.#url, baseUrl()).href;
        const sample: RequestSample = { method: this.#method, url, headers: Object.fromEntries(this.#req.entries()) };
        if (target.location?.href !== undefined) sample.pageUrl = target.location.href;
        return sample;
      } catch {
        return undefined;
      }
    }

    // --- the async request ---
    async #run(snap: Snap, sample: RequestSample, ctl: AbortController, track: Track): Promise<void> {
      const { signal } = ctl;
      try {
        await until(engine.ready, signal);
        if (engine.empty) {
          track.done('real');
          this.#record(sample, this.#started);
          return this.#handOff(snap.body, ctl);
        }
        if (engine.missing) {
          engine.missed(sample.method, sample.url);
          track.done('missed', { reason: 'The mocks had not arrived in time' });
          return this.#handOff(snap.body, ctl);
        }
        const mock = await engine.find(sample, snap.text, signal, track);
        if (!mock) {
          track.done('real');
          this.#record(sample, this.#started);
          return this.#handOff(snap.body, ctl);
        }
        if (signal.aborted) return track.done('aborted'); // no cue is used
        const cue = await engine.next(mock, sample, signal, track);
        if (!cue) {
          track.done('missed', { mock, reason: 'The tab counter did not answer in time' });
          return this.#handOff(snap.body, ctl); // the tab counter did not answer
        }
        if (signal.aborted) return track.done('aborted');
        track.done(cue.type === 'real' || cue.type === 'stream' ? 'real' : 'mock', { mock, cue });
        if (cue.type === 'real' || cue.type === 'stream') {
          this.#record(sample, this.#started);
          await engine.wait(cue, signal);
          return await this.#real(mock, snap, sample, ctl);
        }
        if (cue.type !== 'fault' || cue.kind !== 'network-error' && cue.kind !== 'block') this.#uploadDone();
        await engine.wait(cue, signal);
        if (signal.aborted) return;
        if (cue.type === 'response') return await this.#answer(ctl, fromCue(cue, sample.url));
        if (cue.kind === 'timeout') return await until(new Promise<void>(() => {}), signal);
        if (cue.kind === 'cut-body') return await this.#cut(cue, mock, snap, sample, ctl);
        this.#fail('error', ctl);
      } catch {
        track.done('aborted'); // does nothing when a choice was already logged
        this.#fail('error', ctl); // does nothing when the request was stopped on purpose
      }
    }

    async #cut(cue: Extract<CueDef, { type: 'fault'; kind: 'cut-body' }>, mock: MockDef, snap: Snap, sample: RequestSample, ctl: AbortController): Promise<void> {
      const withBody = cue.json !== undefined || cue.text !== undefined || cue.base64 !== undefined;
      let res: Res;
      if (withBody) {
        res = fromCue({ ...cue, status: cue.status ?? 200 }, sample.url);
      } else res = await this.#readReal(await this.#changedBody(mock, snap, ctl.signal), sample.url);
      return this.#answer(ctl, res, cue.bytes);
    }

    /** The real server answers: unchanged (the request object itself), or through a hidden request when the answer is changed. */
    async #real(mock: MockDef, snap: Snap, sample: RequestSample, ctl: AbortController): Promise<void> {
      const send = await this.#changedBody(mock, snap, ctl.signal);
      if (!mock.response) return this.#handOff(send, ctl);
      this.#uploadDone();
      return this.#answer(ctl, this.#changedResponse(await this.#readReal(send, sample.url), mock));
    }

    /** Sends the request itself to the real server; from here on, the real events are the page's. */
    #handOff(body: Body, ctl: AbortController): void {
      if (this.#ctl !== ctl) return;
      const asked = this.timeout;
      const elapsed = Date.now() - this.#started;
      this.#settle();
      this.#ours = false;
      this.#sent = false;
      this.#nativeSent = true;
      if (asked > 0) setNative(this, 'timeout', Math.max(1, asked - elapsed));
      this.#muteX = true;
      this.#muteU = this.#size > 0 || body != null;
      try {
        super.send(body);
      } finally {
        this.#muteX = false;
        this.#muteU = false;
      }
    }

    /** The request after the mock's `request` body change. Headers are set on the real object (it is still unsent). */
    async #changedBody(mock: MockDef, snap: Snap, signal?: AbortSignal): Promise<Body> {
      const change = mock.request?.body;
      if (!change) return snap.body;
      if (this.#method === 'GET' || this.#method === 'HEAD') {
        engine.note(mock.id, `Request body not changed: ${this.#method} has no body`, this.#track);
        return snap.body;
      }
      const original = replacement(change) ? undefined : snap.body == null ? undefined : await until(snap.text(), signal);
      return this.#applyBody(mock, change, original, snap.body);
    }

    #applyBody(mock: MockDef, change: BodyChangeDef, original: string | undefined, unchanged: Body): Body {
      const rep = replacement(change);
      if (rep) {
        if (rep.json && !this.#req.has('content-type')) {
          Base.prototype.setRequestHeader.call(this, 'content-type', 'application/json');
          this.#req.set('content-type', 'application/json');
        }
        return rep.body as Body;
      }
      try {
        return patchJson(change, original ?? '');
      } catch (e) {
        engine.note(mock.id, `Request body not changed: ${(e as Error).message}`, this.#track);
        return unchanged;
      }
    }

    /** Reads the real answer through a hidden request (async or sync) with the same method, headers, body and credentials. */
    #readReal(body: Body, fallback: string): Promise<Res> {
      return new Promise<Res>((resolve, reject) => {
        const h = new Base();
        this.#hidden = h;
        h.open(this.#method, this.#url, true, ...(this.#open.slice(1) as [string | null, string | null]));
        h.responseType = 'arraybuffer';
        for (const [k, v] of this.#req) h.setRequestHeader(k, v);
        h.withCredentials = getNative(this, 'withCredentials') as boolean;
        h.onload = () => resolve(this.#fromHidden(h, fallback));
        h.onerror = h.ontimeout = h.onabort = () => reject(new TypeError('network error'));
        h.send(body);
      });
    }

    #fromHidden(h: XMLHttpRequest, fallback: string): Res {
      const headers = new Headers(headerList(h.getAllResponseHeaders()));
      return { status: h.status, headers, bytes: new Uint8Array(h.response as ArrayBuffer), url: h.responseURL || fallback };
    }

    /** `response` changes of the mock on a real answer: status and body (patches that fail leave the body and make a note). */
    #changedResponse(res: Res, mock: MockDef): Res {
      const change = mock.response;
      if (!change) return res;
      const out: Res = { ...res, headers: new Headers(res.headers), status: change.status ?? res.status };
      if (change.body) {
        const rep = replacement(change.body);
        try {
          const body = rep ? rep.body : patchJson(change.body, decode(res.bytes));
          out.bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
          out.headers.delete('content-length');
          out.headers.delete('content-encoding');
        } catch (e) {
          engine.note(mock.id, `Response body not changed: ${(e as Error).message}`, this.#track);
        }
      }
      return out;
    }

    // --- events ---
    #uploadDone(): void {
      if (this.#upDone) return;
      this.#upDone = true;
      for (const type of ['progress', 'load', 'loadend']) this.upload.dispatchEvent(progress(type, this.#size, this.#size));
    }

    /** Clears what a request we handle waits on. */
    #settle(): void {
      clearTimeout(this.#timer);
      this.#timer = undefined;
      this.#ctl?.abort(QUIET);
      this.#ctl = undefined;
      const h = this.#hidden;
      this.#hidden = undefined;
      if (h) {
        h.onload = h.onerror = h.ontimeout = h.onabort = null;
        h.abort();
      }
    }

    /** The request ends in an error, a timeout or an abort (the request error steps of the XHR standard). */
    #fail(kind: 'error' | 'timeout' | 'abort', ctl: AbortController | undefined): void {
      if (!ctl || this.#ctl !== ctl) return;
      this.#settle();
      this.#sent = false;
      const early = this.#v < 2;
      this.#res = failure();
      this.#cache = {};
      this.#v = 4;
      this.dispatchEvent(new Event('readystatechange'));
      // Chrome also ends the upload of a request without a body, when the failure comes before the response started.
      if (!this.#upDone || (!this.#upBody && early)) {
        this.#upDone = true;
        this.upload.dispatchEvent(progress(kind));
        this.upload.dispatchEvent(progress('loadend'));
      }
      this.dispatchEvent(progress(kind));
      this.dispatchEvent(progress('loadend'));
    }

    /** Plays an answer: headers, the body, then the end (or, with `cut`, an error after that many bytes). */
    async #answer(ctl: AbortController, res: Res, cut?: number): Promise<void> {
      if (this.#ctl !== ctl) return;
      const total = res.bytes.length;
      const shown = cut === undefined ? res : { ...res, bytes: res.bytes.slice(0, cut) };
      this.#res = shown;
      this.#cache = {};
      this.#v = 2;
      this.dispatchEvent(new Event('readystatechange'));
      if (this.#ctl !== ctl) return;
      if (shown.bytes.length > 0) {
        this.#v = 3;
        this.dispatchEvent(new Event('readystatechange'));
        if (this.#ctl !== ctl) return;
        this.dispatchEvent(progress('progress', shown.bytes.length, total));
        if (this.#ctl !== ctl) return;
      }
      if (cut !== undefined) return this.#fail('error', ctl);
      this.#settle();
      this.#sent = false;
      this.#v = 4;
      this.dispatchEvent(new Event('readystatechange'));
      this.dispatchEvent(progress('load', total, total));
      this.dispatchEvent(progress('loadend', total, total));
    }

    // --- the sync request ---
    #sendSync(body: Body, sample: RequestSample, track: Track): void {
      if (!engine.open || engine.missing) {
        engine.missed(sample.method, sample.url);
        track.done('missed', { reason: 'A sync request cannot wait for the mocks' });
        return super.send(body);
      }
      const snap = snapshot(this.#method === 'GET' || this.#method === 'HEAD' ? null : body);
      const hit = engine.findNow(sample, snap.now, track);
      if (!hit) {
        track.done('real');
        this.#record(sample);
        return super.send(body);
      }
      const { mock, cue } = hit;
      track.done(cue.type === 'real' || cue.type === 'stream' ? 'real' : 'mock', { mock, cue });
      if (cue.type === 'real' || cue.type === 'stream') {
        this.#record(sample);
        const change = mock.request?.body;
        let send: Body = snap.body;
        if (change && (this.#method === 'GET' || this.#method === 'HEAD')) engine.note(mock.id, `Request body not changed: ${this.#method} has no body`, track);
        else if (change) {
          if (!replacement(change) && snap.now === WAIT) engine.note(mock.id, 'Request body not changed: the body cannot be read in a sync request', track);
          else send = this.#applyBody(mock, change, snap.now === WAIT ? undefined : snap.now, snap.body);
        }
        if (!mock.response) {
          this.#nativeSent = true;
          return super.send(send);
        }
        return this.#syncRespond(this.#changedResponse(this.#readRealSync(send), mock));
      }
      if (cue.type === 'response') return this.#syncRespond(fromCue(cue, sample.url));
      if (cue.kind === 'network-error' || cue.kind === 'block') return this.#syncFail();
      if (cue.kind === 'cut-body') {
        // The page cannot see part of a body in a sync request: the request fails after the real answer arrived.
        if (cue.json === undefined && cue.text === undefined && cue.base64 === undefined) this.#readRealSync(snap.body);
        return this.#syncFail();
      }
    }

    #readRealSync(body: Body): Res {
      const h = new Base();
      h.open(this.#method, this.#url, false, ...(this.#open.slice(1) as [string | null, string | null]));
      h.overrideMimeType('text/plain; charset=x-user-defined');
      for (const [k, v] of this.#req) h.setRequestHeader(k, v);
      h.withCredentials = getNative(this, 'withCredentials') as boolean;
      h.send(body);
      const res = this.#fromHidden(h, new URL(this.#url, baseUrl()).href);
      res.bytes = Uint8Array.from(h.responseText, (c) => c.charCodeAt(0) & 0xff);
      return res;
    }

    #syncRespond(res: Res): void {
      this.#ours = true;
      this.#res = res;
      this.#cache = {};
      this.#v = 4;
      this.dispatchEvent(new Event('readystatechange'));
      this.dispatchEvent(progress('load', res.bytes.length, res.bytes.length));
      this.dispatchEvent(progress('loadend', res.bytes.length, res.bytes.length));
    }

    #syncFail(): never {
      this.#ours = true;
      this.#res = failure();
      this.#cache = {};
      this.#v = 4;
      throw new DOMException(`Failed to execute 'send' on 'XMLHttpRequest': Failed to load '${this.#url}'.`, 'NetworkError');
    }

    // --- recording (issue 22) ---
    /** The real server answers: the end of this request is reported to the recorder. Nothing while recording is off. */
    #record(sample: RequestSample, start = Date.now()): void {
      if (!engine.rec || engine.rec.off) return;
      // Turning recording off drops these listeners at once.
      this.#rec = { start, url: sample.url, names: signInNames(this.#req.keys()), sent: this.#name, drop: engine.rec.watch(() => this.#unwatch()) };
      for (const t of ENDS) this.addEventListener(t, this.#seen);
    }
    #unwatch(): void {
      this.#rec?.drop();
      this.#rec = undefined;
      for (const t of ENDS) this.removeEventListener(t, this.#seen);
    }
    /** What the page got, read through this object's own getters (an aborted request is not recorded). */
    #seen = (e: Event): void => {
      const info = this.#rec;
      this.#unwatch();
      if (!info || e.type === 'abort') return;
      try {
        const ok = e.type === 'load';
        const type = getNative(this, 'responseType');
        const r: unknown = !ok ? undefined : type === '' || type === 'text' ? this.responseText : type === 'document' ? null : this.response;
        const head = { kind: 'xhr' as const, method: this.#method, url: info.url, start: info.start, status: ok ? this.status : 0, headers: ok ? headerList(this.getAllResponseHeaders()) : [], requestHeaderNames: info.names };
        engine.rec?.done(head, type === 'json' && ok ? (r === null ? null : JSON.stringify(r)) : ((info.copy ?? r) as string | ArrayBuffer | Blob | null | undefined), false, 0, engine.rec.nameOf(info.sent));
      } catch {
        // not recorded
      }
    };

    // --- what the page reads ---
    override get readyState(): number {
      return this.#ours ? this.#v : (getNative(this, 'readyState') as number);
    }
    override get status(): number {
      return this.#ours ? (this.#v >= 2 && this.#res ? this.#res.status : 0) : (getNative(this, 'status') as number);
    }
    override get statusText(): string {
      return this.#ours ? (this.#v >= 2 && this.#res && !this.#res.failed ? (PHRASES[this.#res.status] ?? '') : '') : (getNative(this, 'statusText') as string);
    }
    override get responseURL(): string {
      return this.#ours ? (this.#v >= 2 && this.#res && !this.#res.failed ? this.#res.url.split('#')[0]! : '') : (getNative(this, 'responseURL') as string);
    }
    override getResponseHeader(name: string): string | null {
      if (!this.#ours) return super.getResponseHeader(name);
      if (this.#v < 2 || !this.#res || this.#res.failed || HIDDEN.has(name.toLowerCase())) return null;
      return this.#res.headers.get(name);
    }
    override getAllResponseHeaders(): string {
      if (!this.#ours) return super.getAllResponseHeaders();
      if (this.#v < 2 || !this.#res || this.#res.failed) return '';
      let out = '';
      for (const [k, v] of this.#res.headers) if (!HIDDEN.has(k)) out += `${k}: ${v}\r\n`;
      return out;
    }

    #text(): string {
      if (!this.#res || this.#v < 3 || this.#res.failed) return '';
      return (this.#cache.text ??= (() => {
        const type = this.#mime ?? this.#res!.headers.get('content-type') ?? '';
        const label = /charset\s*=\s*"?([^";\s]+)/i.exec(type)?.[1] ?? 'utf-8';
        try {
          return new TextDecoder(label).decode(this.#res!.bytes);
        } catch {
          return decode(this.#res!.bytes);
        }
      })()) as string;
    }

    override get responseText(): string {
      if (!this.#ours) return getNative(this, 'responseText') as string;
      const type = getNative(this, 'responseType');
      if (type !== '' && type !== 'text') throw new DOMException("Failed to read the 'responseText' property from 'XMLHttpRequest': The value is only accessible if the object's 'responseType' is '' or 'text'.", 'InvalidStateError');
      return this.#text();
    }

    override get response(): unknown {
      if (!this.#ours) {
        const v = getNative(this, 'response');
        // Watched: a copy at the page's first read, before it can transfer the buffer.
        if (this.#rec && v instanceof ArrayBuffer) this.#rec.copy ??= v.slice(0);
        return v;
      }
      const type = getNative(this, 'responseType') as XMLHttpRequestResponseType;
      if (type === '' || type === 'text') return this.#text();
      const res = this.#res;
      if (this.#v !== 4 || !res || res.failed) return null;
      if (type === 'document') return this.#doc();
      return (this.#cache[type] ??= (() => {
        if (type === 'arraybuffer') return res.bytes.slice().buffer;
        if (type === 'blob') return new Blob([res.bytes], { type: this.#mime ?? res.headers.get('content-type') ?? '' });
        try {
          return JSON.parse(decode(res.bytes));
        } catch {
          return null;
        }
      })());
    }

    #doc(): Document | null {
      if (!this.#res || this.#v !== 4 || this.#res.failed || typeof DOMParser === 'undefined') return null;
      return (this.#cache.document ??= (() => {
        const mime = (this.#mime ?? this.#res!.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
        const html = mime === 'text/html' && getNative(this, 'responseType') === 'document';
        if (!html && mime !== 'text/xml' && mime !== 'application/xml' && !mime.endsWith('+xml')) return null;
        const doc = new DOMParser().parseFromString(this.#text(), html ? 'text/html' : (mime as DOMParserSupportedType));
        return !html && doc.getElementsByTagName('parsererror').length > 0 ? null : doc;
      })()) as Document | null;
    }

    override get responseXML(): Document | null {
      if (!this.#ours) return getNative(this, 'responseXML') as Document | null;
      const type = getNative(this, 'responseType');
      if (type !== '' && type !== 'document') throw new DOMException("Failed to read the 'responseXML' property from 'XMLHttpRequest': The value is only accessible if the object's 'responseType' is '' or 'document'.", 'InvalidStateError');
      return this.#doc();
    }
  }

  Object.defineProperty(StubXHR, 'name', { value: 'XMLHttpRequest' });
  target.XMLHttpRequest = StubXHR as unknown as typeof XMLHttpRequest;
}
