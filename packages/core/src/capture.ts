import { bodyOperationName } from './operation';
import { MAX_RECORD_BODY, MAX_STREAM_BYTES, MAX_STREAM_STEPS, SIGN_IN_HEADERS, type RecordedCall, type RecordItem } from './record';

// Page side of "Record this page" (issue 22). The patches hand over calls the real server answered (`who: real`); this
// reads what the page got and reports it as small messages. It never waits on the page's path, never throws into the
// page, and reads nothing while recording is off: no clone, no listener. Request header values are never read. A request
// body is read for one thing, its GraphQL operation name (#227): no other part of it is kept or sent.

type Head = Omit<RecordedCall, 'body' | 'size' | 'cut' | 'bodyMissing' | 'stream'>;
type Body = string | Uint8Array | ArrayBuffer | Blob | null | undefined;
type Stream = { part(data: string | Uint8Array, at: number, extra?: { event?: string; id?: string }): void; end(how: 'close' | 'error', at: number, code?: number, reason?: string): void };

export const b64 = (bytes: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
};
/** At most the first 1 MB, backed off to a UTF-8 character boundary. */
const cap = (b: Uint8Array) => {
  let end = MAX_RECORD_BODY;
  while (end > 0 && (b[end]! & 0xc0) === 0x80) end--;
  return b.subarray(0, end);
};
/** Text when the bytes are UTF-8 (kept exactly, BOM too), else base64. */
const encode = (b: Uint8Array): { text: string } | { base64: string } => {
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b) };
  } catch {
    return { base64: b64(b) };
  }
};
/** Gives the operation name of a request. */
export type SentName = () => string | undefined | Promise<string | undefined>;
type Name = ReturnType<SentName>;

/** The text of a request body, to 1 MB; undefined when it is longer. */
async function textTo1Mb(req: Request): Promise<string | undefined> {
  const reader = req.body!.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let got = 0;
  for (;;) {
    const r = await reader.read();
    if (r.done) return new Blob(chunks).text();
    if ((got += r.value.length) > MAX_RECORD_BODY) return void reader.cancel().catch(() => {});
    chunks.push(r.value);
  }
}

/**
 * Fixes what is sent now (`body`, else the body of `request`, which must be unused), so later changes by the page do not
 * matter; the name is read when the result is called. FormData and streams are not read.
 */
export function sentName(method: string, body: unknown, request?: Request): SentName | undefined {
  try {
    if (/^(GET|HEAD)$/i.test(method)) return;
    const name = (text?: string) => bodyOperationName(method, text);
    const none = () => undefined;
    if (body != null) {
      if (body instanceof Blob) return body.size > MAX_RECORD_BODY ? undefined : () => Blob.prototype.text.call(body).then(name, none);
      let text: string;
      if (typeof body === 'string') text = body;
      else if ((body instanceof ArrayBuffer || ArrayBuffer.isView(body)) && body.byteLength <= MAX_RECORD_BODY) text = new TextDecoder().decode(body);
      else return;
      return () => name(text);
    }
    // A form is never GraphQL JSON: not read.
    if (!request?.body || /^\s*(multipart\/form-data|application\/x-www-form-urlencoded)/i.test(request.headers.get('content-type') ?? '')) return;
    const copy = request.clone();
    return () => textTo1Mb(copy).then(name, none);
  } catch {
    return; // used up or unreadable: no name
  }
}

const STREAM = /^(text\/event-stream|application\/(x-)?(ndjson|jsonl|jsonlines))\s*(;|$)/i;

/** Names of the sign-in headers the page set (to list them as removed). Values are never read. */
export const signInNames = (names: Iterable<string>): string[] => {
  const all = [...names].map((n) => n.toLowerCase());
  return SIGN_IN_HEADERS.filter((n) => all.includes(n));
};

export function createRecorder(emit: (item: RecordItem) => void, now: () => number = Date.now) {
  /** Undefined until the bridge says: calls are watched then, but read only if recording is on when the answer comes. */
  let on: boolean | undefined;
  let last = 0;
  /** Which recording this is: what waits for a name must not reach a later one. */
  let run = 0;
  const stops = new Set<() => void>();
  const send = (item: RecordItem) => {
    try {
      if (on) emit(item);
    } catch {
      // recording never makes a request fail
    }
  };
  /** Sends a call. A name that is still being read holds it back: `wait` then ends when it is sent. */
  const begin = (call: RecordedCall, name?: Name) => {
    const id = ++last;
    const mine = run;
    /** Sends for this call, as long as its recording is on. */
    const post = (item: RecordItem) => {
      if (mine === run) send(item);
    };
    const go = (n?: string) => post({ op: 'call', id, call: n === undefined ? call : { ...call, operationName: n } });
    return { id, post, wait: typeof name === 'object' ? name.then(go) : void go(name) };
  };
  const head = (kind: Head['kind'], url: string, start: number, status: number): Head => ({ kind, method: 'GET', url, start, status, headers: [], requestHeaderNames: [] });

  /** A finished call. `null` body: the page script cannot read it; a Blob is read first (the page's copy is not touched). */
  function done(h: Head, body: Body, cut?: boolean, size?: number, name?: Name): void {
    if (!on) return;
    if (body instanceof Blob) return void body.arrayBuffer().then((b) => done(h, b, cut, size, name), () => {});
    if (body == null) return void begin(body === null ? { ...h, bodyMissing: true } : h, name);
    const all = typeof body === 'string' ? new TextEncoder().encode(body) : new Uint8Array(body);
    begin({ ...h, body: encode(cap(all)), ...(cut || all.length > MAX_RECORD_BODY ? { cut: true, ...(size ? { size } : {}) } : {}) }, name);
  }

  /** The head of an open stream, then its parts (until the caps) and its end. Socket bytes stay base64 (binary messages). */
  function stream(h: Head, name?: Name): Stream {
    const bytesOnly = h.kind === 'websocket';
    const call = begin({ ...h, stream: { start: now(), parts: [], end: 'never' } }, name);
    const { id, post } = call;
    let { wait } = call;
    // Parts and the end stay behind their call.
    const next = (item: RecordItem) => void (wait ? (wait = wait.then(() => post(item))) : post(item));
    let bytes = 0;
    let count = 0;
    return {
      part(data, at, extra) {
        // One part past a cap is still sent (it is how the reader knows the stream was cut), then nothing.
        if (bytes > MAX_STREAM_BYTES || count++ > MAX_STREAM_STEPS) return;
        const b = typeof data === 'string' ? new TextEncoder().encode(data) : data;
        bytes += b.length;
        next({ op: 'part', id, part: { at, ...(bytesOnly && b === data ? { base64: b64(cap(b)) } : encode(cap(b))), ...extra } });
      },
      end: (how, at, code, reason) => next({ op: 'end', id, end: how, endAt: at, ...(code === undefined ? {} : { code, reason: reason ?? '' }) }),
    };
  }

  /** Reads our copy of a fetch body (the page keeps the original Response): to 1 MB, or as a stream when it is one. */
  async function read(h: Head, res: Response, signal?: AbortSignal | null, name?: Name): Promise<void> {
    const reader = res.clone().body!.getReader();
    const stop = () => void reader.cancel().catch(() => {});
    stops.add(stop);
    const live = STREAM.test(res.headers.get('content-type') ?? '') ? stream(h, name) : undefined;
    const chunks: Uint8Array[] = [];
    let got = 0;
    let broke = false;
    try {
      for (;;) {
        const r = await reader.read();
        if (r.done) break;
        if (live) live.part(r.value, now());
        else chunks.push(r.value);
        got += r.value.length;
        if (got > MAX_RECORD_BODY || !on) return stop();
      }
      live?.end('close', now());
    } catch {
      // The page stopped it: not an end, and no call. A network error: the stream failed, or the body is cut.
      if (signal?.aborted) return void (got = -1);
      broke = true;
      live?.end('error', now());
    } finally {
      stops.delete(stop);
      if (!live && got >= 0) {
        const all = new Uint8Array(got);
        let at = 0;
        for (const c of chunks) all.set(c, (at += c.length) - c.length);
        // The size before the cut is known only when the body was not compressed.
        done(h, all, broke, res.headers.has('content-encoding') ? 0 : Number(res.headers.get('content-length')), name);
      }
    }
  }

  /** Reads the name, only while recording is on. Never throws: the read may run code of the page. */
  const nameOf = (sent?: SentName): Name => {
    try {
      return on ? sent?.() : undefined;
    } catch {
      return undefined;
    }
  };

  return {
    nameOf,
    /** Recording on or off. Off stops every read and listener at once. */
    set(value: boolean) {
      on = value;
      if (!value) run++;
      if (!value) for (const stop of [...stops]) stop();
    },
    get off() {
      return on === false;
    },
    done,
    /** Runs `stop` when recording turns off (until the returned function drops it). */
    watch(stop: () => void): () => void {
      stops.add(stop);
      return () => void stops.delete(stop);
    },

    /** A fetch the real server answers: the page's own promise while recording is off, else one that gives the same result. */
    fetch(p: Promise<Response>, method: string, url: string, names: string[], signal?: AbortSignal | null, sent?: SentName): Promise<Response> {
      // Off: the patch does not call this (it keeps the page's own promise); only web addresses are recorded.
      if (!/^https?:/i.test(url)) return p;
      const h: Head = { ...head('fetch', url, now(), 0), method: String(method).toUpperCase(), requestHeaderNames: names };
      return p.then(
        (res) => {
          try {
            // An opaque answer has no status, headers or body for the page: "body not in file", as a plain 200.
            if (on && res.type !== 'opaqueredirect') {
              const got = { ...h, status: res.type === 'opaque' ? 200 : res.status, headers: [...res.headers] };
              const name = nameOf(sent);
              if (res.type === 'opaque') done(got, null, false, 0, name);
              else if (res.body) read(got, res, signal, name).catch(() => {});
              else done(got, undefined, false, 0, name);
            }
          } catch {
            // not recorded
          }
          return res;
        },
        (e: unknown) => {
          if (!signal?.aborted && (e as Error)?.name !== 'AbortError') done(h, undefined, false, 0, nameOf(sent));
          throw e;
        },
      );
    },

    /** Events of a real EventSource (passed on by the patch, no listener of ours). Undefined while recording is off. */
    source(url: string, es: { readyState: number }): ((e: Event) => void) | undefined {
      if (on === false) return undefined;
      let start = now();
      let live: Stream | undefined;
      // Event type and id go as they are (reading drops `message` and an empty id).
      return (e) => {
        try {
          if (!on) return;
          if (e.type === 'open') live = stream(head('eventsource', url, start, 200));
          else if (e.type === 'error') {
            // Connecting again: this answer closed. Closed for good: it failed (before it opened: a failed call).
            if (live) live.end(es.readyState === 2 ? 'error' : 'close', now());
            else if (es.readyState === 2) done(head('eventsource', url, start, 0), undefined);
            live = undefined;
            start = now();
          } else if (live && e instanceof MessageEvent) live.part(String(e.data), now(), { event: e.type, id: e.lastEventId });
        } catch {
          // not recorded
        }
      };
    },

    /** Listens to a real socket the page uses. Returns the stop for a close by the page (then no end is recorded). */
    socket(ws: WebSocket, url: string): (() => void) | undefined {
      if (on === false) return undefined;
      const start = now();
      let live: Stream | undefined;
      // Messages in order, also when a Blob must be read first.
      let queue: Promise<unknown> = Promise.resolve();
      const later = (fn: () => unknown) => void (queue = queue.then(fn).catch(() => {}));
      const types = ['open', 'message', 'close'];
      const stop = () => {
        stops.delete(stop);
        for (const t of types) ws.removeEventListener(t, hear);
      };
      function hear(e: Event) {
        try {
          if (!on) return;
          const at = now();
          const s = live;
          if (e.type === 'open') live = stream(head('websocket', url, start, 101));
          else if (e.type === 'message' && s) {
            // A copy now, before the page's handlers can transfer the buffer.
            const raw = (e as MessageEvent).data as unknown;
            const d = raw instanceof ArrayBuffer ? raw.slice(0) : raw;
            later(async () => s.part(typeof d === 'string' ? d : new Uint8Array(d instanceof Blob ? await d.arrayBuffer() : (d as ArrayBuffer)), at));
          } else if (e.type === 'close') {
            const { code, reason, wasClean } = e as CloseEvent;
            stop();
            // A socket that broke (an error first) never closes cleanly.
            later(() => (s ? s.end(wasClean ? 'close' : 'error', at, code, reason) : done(head('websocket', url, start, 0), undefined)));
          }
        } catch {
          // not recorded
        }
      }
      for (const t of types) ws.addEventListener(t, hear);
      stops.add(stop);
      return stop;
    },
  };
}

export type Recorder = ReturnType<typeof createRecorder>;
