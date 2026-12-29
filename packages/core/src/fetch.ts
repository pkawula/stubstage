import type { CueDef, MockDef } from './format';
import { createEngine, until, type Engine, type EngineOptions, type Track } from './engine';
import type { RequestSample } from './match';
import { cueParts, NO_BODY } from './answer';
import { chunkOf, playSteps, stepNotes } from './stream';
import { patchJson, replacement, type BodyChangeDef } from './patch';
import { sentName, signInNames, type SentName } from './capture';

export { GATE_TIMEOUT_MS } from './engine';

/** The type the browser adds to a string body; a Request made with one carries it without the page asking. */
const AUTO_TYPE = 'text/plain;charset=UTF-8';

export interface FetchInterceptor {
  setMocks(mocks: readonly MockDef[]): void;
}

type Options = EngineOptions;

/** A call as the page made it, read at the time of the call. */
interface Call {
  /** What goes to the real server: the page's own arguments, or the copy made while waiting for the mocks. */
  send: [RequestInfo | URL, RequestInit | undefined];
  sample: RequestSample;
  signal: AbortSignal | undefined;
  /** The page set its own content type. */
  typed: boolean;
  /** Text of the body as sent at the time of the call. Undefined when there is none or it cannot be read. */
  body: () => Promise<string | undefined>;
  track: Track;
  /** For the recorder: the operation name of the body, fixed at the time of the call. */
  sent: SentName | undefined;
}

/**
 * Fixes the body now, so later changes by the page (a reused buffer) do not matter: building a Response or cloning
 * a Request copies the bytes. FormData and streams are not read (a stream must reach the server intact).
 */
function snapshot(input: RequestInfo | URL, init?: RequestInit): Call['body'] {
  const b = init?.body;
  let copy: Request | Response | undefined;
  try {
    if (b == null) copy = input instanceof Request && input.body ? input.clone() : undefined;
    else if (!(b instanceof FormData || b instanceof ReadableStream)) copy = new Response(b);
  } catch {
    // used up or unreadable: no body to match
  }
  return () => (copy ? copy.text().catch(() => undefined) : Promise.resolve(undefined));
}

function describe(input: RequestInfo | URL, init: RequestInit | undefined, pageUrl: string | undefined, withBody: boolean, engine: Engine, copy?: Request): Call | undefined {
  const req = input instanceof Request ? input : undefined;
  let url: string;
  let headers: Headers | undefined;
  try {
    url = req ? req.url : new URL(String(input), typeof document === 'undefined' ? undefined : document.baseURI).href;
    headers = init?.headers !== undefined ? new Headers(init.headers) : req?.headers;
  } catch {
    return undefined; // let the real fetch report it
  }
  const type = headers?.get('content-type');
  const sample: RequestSample = { method: init?.method ?? req?.method ?? 'GET', url, headers: headers ? Object.fromEntries(headers.entries()) : {} };
  if (pageUrl !== undefined) sample.pageUrl = pageUrl;
  return {
    send: copy ? [copy, undefined] : [input, init],
    sample,
    signal: init?.signal !== undefined ? (init.signal ?? undefined) : req?.signal,
    typed: type != null && !(headers === req?.headers && type === AUTO_TYPE && req?.body),
    // `copy` holds the body of a waiting call: making it used up the page's Request. Read only without `init.body`.
    body: withBody ? snapshot(copy ?? input, init) : () => Promise.resolve(undefined),
    track: engine.track(sample.method, url, 'fetch'),
    sent: engine.rec && !engine.rec.off ? sentName(sample.method, init?.body, copy ?? req) : undefined,
  };
}

/** A plain response cue: status, headers and one body (json, text or base64). */
function buildResponse(cue: Parameters<typeof cueParts>[0]): Response {
  const { status, headers, bytes } = cueParts(cue);
  return new Response(bytes, { status, headers });
}

/** Gives `res` the address and redirect flag of the request it stands in for. */
function like(res: Response, url: string, redirected = false): Response {
  Object.defineProperty(res, 'url', { value: url, configurable: true });
  if (redirected) Object.defineProperty(res, 'redirected', { value: true, configurable: true });
  return res;
}

/**
 * The same response with its body read through our own stream: it fails when `signal` aborts, and with `cut`
 * it ends in a network error after that many bytes (or after the whole body when that is shorter).
 */
function reshape(res: Response, signal: AbortSignal | undefined, cut?: number): Response {
  if (!res.body || (!signal && cut === undefined)) return res;
  const reader = res.body.getReader();
  let left = cut ?? Infinity;
  const out = new ReadableStream<Uint8Array>({
    start(c) {
      signal?.addEventListener(
        'abort',
        () => {
          c.error(signal.reason);
          void reader.cancel(signal.reason).catch(() => {});
        },
        { once: true },
      );
    },
    async pull(c) {
      try {
        const r = left ? await reader.read() : undefined;
        if (r && !r.done) {
          c.enqueue(r.value.length > left ? r.value.subarray(0, left) : r.value);
          left = Math.max(0, left - r.value.length);
        } else if (cut === undefined) c.close();
        else {
          c.error(new TypeError('network error'));
          void reader.cancel().catch(() => {});
        }
      } catch (e) {
        c.error(e);
      }
    },
  });
  return like(new Response(out, { status: res.status, statusText: res.statusText, headers: res.headers }), res.url, res.redirected);
}

const STREAM_TYPE = { sse: 'text/event-stream', ndjson: 'application/x-ndjson', plain: 'text/plain; charset=utf-8' } as const;

/** A `stream` cue as a response: head from the cue, body fed by the step timeline. It stops when the page aborts or cancels. */
function streamResponse(cue: Extract<CueDef, { type: 'stream' }>, signal: AbortSignal | undefined, track: Track): Response {
  const status = cue.status ?? 200;
  const headers = new Headers();
  if (cue.format) headers.set('content-type', STREAM_TYPE[cue.format]);
  for (const [k, v] of Object.entries(cue.headers ?? {})) headers.set(k, v);
  if (NO_BODY.has(status)) return new Response(null, { status, headers });
  const ctl = new AbortController();
  let failed = false;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      signal?.addEventListener(
        'abort',
        () => {
          ctl.abort();
          c.error(signal.reason);
        },
        { once: true },
      );
      void playSteps(
        cue.steps,
        cue.end,
        {
          send: (step) => c.enqueue(chunkOf(step, cue.format)),
          // An error drops what is queued, so it waits until the page has read every chunk (see `pull`).
          done: (how) => {
            if (how === 'close') return c.close();
            failed = true;
            if (c.desiredSize === 1) c.error(new TypeError('network error'));
          },
        },
        ctl.signal,
        stepNotes(track, ctl.signal),
      );
    },
    pull(c) {
      if (failed) c.error(new TypeError('network error'));
    },
    cancel() {
      ctl.abort();
    },
  });
  return new Response(body, { status, headers });
}

/** Replaces `target.fetch`. Must run before any page script. */
export function installFetch(target: { fetch: typeof fetch; location?: { href: string } }, options: Options = {}): FetchInterceptor {
  const engine = createEngine(options);
  patchFetch(target, engine);
  return { setMocks: (mocks) => engine.setMocks(mocks) };
}

/** Replaces `target.fetch` with one that plays the mocks of a shared engine. */
export function patchFetch(target: { fetch: typeof fetch; location?: { href: string } }, engine: Engine): void {
  const realFetch = target.fetch;
  const pass = (input: RequestInfo | URL, init?: RequestInit) => realFetch.call(target, input, init);
  const passCall = (call: Call) => pass(...call.send);
  const rec = engine.rec;
  /** A call the real server answers, for the recorder: the page's own promise while recording is off. */
  const recCall = (p: Promise<Response>, call: Call) => (rec && !rec.off ? rec.fetch(p, call.sample.method, call.sample.url, signInNames(Object.keys(call.sample.headers ?? {})), call.signal, call.sent) : p);
  function recorded(p: Promise<Response>, got: ReturnType<typeof plain>, init?: RequestInit, sent?: SentName): Promise<Response> {
    if (!rec || rec.off || !got) return p;
    try {
      const headers = init?.headers !== undefined ? new Headers(init.headers) : got[2]?.headers;
      return rec.fetch(p, got[0], got[1], headers ? signInNames(headers.keys()) : [], init?.signal ?? got[2]?.signal, sent);
    } catch {
      return p;
    }
  }
  /** Method, address and Request of a call nothing is done to (read once, the request is not touched); undefined when unreadable. */
  function plain(input: RequestInfo | URL, init?: RequestInit): [string, string, Request | undefined] | undefined {
    try {
      const req = input instanceof Request ? input : undefined;
      return [init?.method ?? req?.method ?? 'GET', req ? req.url : new URL(String(input), typeof document === 'undefined' ? undefined : document.baseURI).href, req];
    } catch {
      return undefined; // the real fetch reports the problem
    }
  }

  /** The request after the mock's `request` changes (or as it is). Only for the real server. */
  async function changedRequest(call: Call, mock: MockDef): Promise<[RequestInfo | URL, RequestInit | undefined]> {
    const change = mock.request?.body;
    if (!change) return call.send;
    const req = new Request(...call.send);
    const unchanged: [Request, undefined] = [req, undefined];
    if (req.method === 'GET' || req.method === 'HEAD') {
      engine.note(mock.id, `Request body not changed: ${req.method} has no body`, call.track);
      return unchanged;
    }
    let body: string | Uint8Array<ArrayBuffer>;
    let json = false;
    const rep = replacement(change);
    if (rep) ({ body, json } = rep);
    else {
      const original = await until(req.clone().text(), call.signal);
      try {
        body = patchJson(change, original);
      } catch (e) {
        engine.note(mock.id, `Request body not changed: ${(e as Error).message}`, call.track);
        return unchanged;
      }
    }
    const headers = new Headers(req.headers);
    if (json && !call.typed) headers.set('content-type', 'application/json');
    return [new Request(req, { body, headers }), undefined];
  }

  /** Applies `response` changes to a real response. Opaque responses stay as they are. */
  async function changedResponse(res: Response, mock: MockDef, track: Track): Promise<Response> {
    const change = mock.response;
    if (!change || res.type === 'opaque' || res.type === 'opaqueredirect') return res;
    const status = change.status ?? res.status;
    const headers = new Headers(res.headers);
    let body: BodyInit | null = res.body;
    if (change.body) body = await changedBody(res, mock.id, change.body, headers, track);
    if (NO_BODY.has(status)) body = null;
    return like(new Response(body, { status, statusText: status === res.status ? res.statusText : '', headers }), res.url, res.redirected);
  }

  async function changedBody(res: Response, id: string, change: BodyChangeDef, headers: Headers, track: Track): Promise<BodyInit | null> {
    const rep = replacement(change);
    const original = rep ? undefined : await res.arrayBuffer();
    if (rep) void res.body?.cancel().catch(() => {});
    let body: BodyInit;
    try {
      body = rep ? rep.body : patchJson(change, new TextDecoder().decode(original));
    } catch (e) {
      engine.note(id, `Response body not changed: ${(e as Error).message}`, track);
      return original as ArrayBuffer;
    }
    headers.delete('content-length');
    headers.delete('content-encoding');
    return body;
  }

  async function real(call: Call, mock: MockDef): Promise<Response> {
    const [input, init] = await changedRequest(call, mock);
    return changedResponse(await pass(input, init), mock, call.track);
  }

  async function play(call: Call, mock: MockDef, cue: CueDef): Promise<Response> {
    const { signal } = call;
    if (cue.type === 'real') return real(call, mock);
    if (cue.type === 'stream') return like(streamResponse(cue, signal, call.track), call.sample.url);
    if (cue.type === 'response') return like(reshape(buildResponse(cue), signal), call.sample.url);
    switch (cue.kind) {
      case 'network-error':
      case 'block':
        throw new TypeError('Failed to fetch');
      case 'timeout':
        return new Promise<Response>((_, reject) => void (signal?.addEventListener('abort', () => reject(signal.reason), { once: true })));
      case 'cut-body': {
        const withBody = cue.json !== undefined || cue.text !== undefined || cue.base64 !== undefined;
        const res = withBody ? like(buildResponse({ ...cue, status: cue.status ?? 200 }), call.sample.url) : await real(call, mock);
        return reshape(res, withBody ? signal : undefined, cue.bytes);
      }
    }
  }

  async function handle(call: Call): Promise<Response> {
    const { signal, sample, track } = call;
    try {
      if (engine.missing) {
        engine.missed(sample.method, sample.url);
        track.done('missed', { reason: 'The mocks had not arrived in time' });
        return passCall(call);
      }
      const mock = await engine.find(sample, call.body, signal);
      if (!mock) {
        track.done('real');
        return recCall(passCall(call), call);
      }
      if (signal?.aborted) throw signal.reason; // no cue is used
      const cue = await engine.next(mock, sample, signal, track);
      if (!cue) {
        track.done('missed', { mock, reason: 'The tab counter did not answer in time' });
        return passCall(call); // the tab counter did not answer
      }
      if (cue.type === 'stream' && cue.kind !== 'fetch') {
        // A cue made for another request type: this call goes to the real server.
        track.done('real', { mock, cue });
        engine.note(mock.id, `stream cue kind ${cue.kind} plays only for ${cue.kind === 'eventsource' ? 'EventSource' : 'WebSocket'}`, track);
        return await recCall(real(call, mock), call);
      }
      track.done(cue.type === 'real' ? 'real' : 'mock', { mock, cue });
      await engine.wait(cue, signal);
      if (signal?.aborted) throw signal.reason;
      return cue.type === 'real' ? recCall(real(call, mock), call) : play(call, mock, cue);
    } catch (e) {
      track.done('aborted'); // does nothing when a choice was already logged
      throw e;
    }
  }

  /**
   * The log entry of a request nothing is done to (no mocks): method and address are read once (also for the recorder,
   * which gets them back), the request is not touched.
   */
  function untouched(input: RequestInfo | URL, init: RequestInit | undefined, who: 'real' | 'aborted' = 'real'): ReturnType<typeof plain> {
    const got = (engine.logging || rec) && plain(input, init);
    if (got && engine.logging) engine.track(got[0], got[1], 'fetch').done(who);
    return got || undefined;
  }

  target.fetch = function fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    if (engine.open) {
      // Nothing to match: do not touch the request at all.
      if (engine.empty) {
        const got = untouched(input, init);
        // Before the real fetch uses the request up.
        const sent = got && rec && !rec.off ? sentName(got[0], init?.body, got[2]) : undefined;
        return recorded(pass(input, init), got, init, sent);
      }
      const call = describe(input, init, target.location?.href, engine.needsBody, engine);
      return call ? handle(call) : pass(input, init);
    }
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    // Copy the request now, so changes the page makes while we wait have no effect.
    let request: Request | undefined;
    let failure: unknown;
    if (!signal?.aborted) {
      try {
        request = new Request(input, init);
      } catch (error) {
        failure = error;
      }
    }
    const call = request ? describe(input, init, target.location?.href, true, engine, request) : undefined;
    if (signal?.aborted) {
      untouched(input, init, 'aborted');
      return Promise.reject(signal.reason);
    }
    if (!request) return Promise.reject(failure);
    return new Promise<Response>((resolve, reject) => {
      const onAbort = () => {
        call?.track.done('aborted');
        reject(signal?.reason);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      void engine.ready.then(() => {
        signal?.removeEventListener('abort', onAbort);
        // An aborted request is already rejected and must not use up a cue.
        if (signal?.aborted) return;
        if (engine.empty || !call) {
          call?.track.done('real');
          resolve(recorded(pass(request), plain(request), undefined, call?.sent));
        } else resolve(handle(call));
      });
    });
  };
}
