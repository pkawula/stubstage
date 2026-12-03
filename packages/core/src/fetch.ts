import type { CueDef, MockDef } from './format';
import { createEngine, until, type EngineOptions } from './engine';
import type { RequestSample } from './match';
import { bytesOf, patchJson, replacement, type BodyChangeDef } from './patch';

export { GATE_TIMEOUT_MS } from './engine';

/** Statuses whose responses must not have a body. */
const NO_BODY = new Set([204, 205, 304]);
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

function describe(input: RequestInfo | URL, init: RequestInit | undefined, pageUrl: string | undefined, withBody: boolean, copy?: Request): Call | undefined {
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
    body: withBody ? snapshot(input, init) : () => Promise.resolve(undefined),
  };
}

/** A plain response cue: status, headers and one body (json, text or base64). */
function buildResponse(cue: { status: number; headers?: Record<string, string> | undefined; json?: unknown; text?: string | undefined; base64?: string | undefined }): Response {
  let body: string | Uint8Array<ArrayBuffer> | null = null;
  let type: string | undefined;
  if (!NO_BODY.has(cue.status)) {
    if (cue.json !== undefined) {
      body = JSON.stringify(cue.json);
      type = 'application/json';
    } else if (cue.text !== undefined) {
      body = cue.text;
    } else if (cue.base64 !== undefined) {
      body = bytesOf(cue.base64);
    }
  }
  return new Response(body, { status: cue.status, headers: { ...(type ? { 'content-type': type } : {}), ...cue.headers } });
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

/** Replaces `target.fetch`. Must run before any page script. */
export function installFetch(target: { fetch: typeof fetch; location?: { href: string } }, options: Options = {}): FetchInterceptor {
  const realFetch = target.fetch;
  const engine = createEngine(options);
  const pass = (input: RequestInfo | URL, init?: RequestInit) => realFetch.call(target, input, init);
  const passCall = (call: Call) => pass(...call.send);

  /** The request after the mock's `request` changes (or as it is). Only for the real server. */
  async function changedRequest(call: Call, mock: MockDef): Promise<[RequestInfo | URL, RequestInit | undefined]> {
    const change = mock.request?.body;
    if (!change) return call.send;
    const req = new Request(...call.send);
    const unchanged: [Request, undefined] = [req, undefined];
    if (req.method === 'GET' || req.method === 'HEAD') {
      engine.note(mock.id, `Request body not changed: ${req.method} has no body`);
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
        engine.note(mock.id, `Request body not changed: ${(e as Error).message}`);
        return unchanged;
      }
    }
    const headers = new Headers(req.headers);
    if (json && !call.typed) headers.set('content-type', 'application/json');
    return [new Request(req, { body, headers }), undefined];
  }

  /** Applies `response` changes to a real response. Opaque responses stay as they are. */
  async function changedResponse(res: Response, mock: MockDef): Promise<Response> {
    const change = mock.response;
    if (!change || res.type === 'opaque' || res.type === 'opaqueredirect') return res;
    const status = change.status ?? res.status;
    const headers = new Headers(res.headers);
    let body: BodyInit | null = res.body;
    if (change.body) body = await changedBody(res, mock.id, change.body, headers);
    if (NO_BODY.has(status)) body = null;
    return like(new Response(body, { status, statusText: status === res.status ? res.statusText : '', headers }), res.url, res.redirected);
  }

  async function changedBody(res: Response, id: string, change: BodyChangeDef, headers: Headers): Promise<BodyInit | null> {
    const rep = replacement(change);
    const original = rep ? undefined : await res.arrayBuffer();
    if (rep) void res.body?.cancel().catch(() => {});
    let body: BodyInit;
    try {
      body = rep ? rep.body : patchJson(change, new TextDecoder().decode(original));
    } catch (e) {
      engine.note(id, `Response body not changed: ${(e as Error).message}`);
      return original as ArrayBuffer;
    }
    headers.delete('content-length');
    headers.delete('content-encoding');
    return body;
  }

  async function real(call: Call, mock: MockDef): Promise<Response> {
    const [input, init] = await changedRequest(call, mock);
    return changedResponse(await pass(input, init), mock);
  }

  async function play(call: Call, mock: MockDef, cue: CueDef): Promise<Response> {
    const { signal } = call;
    if (cue.type === 'real' || cue.type === 'stream') return real(call, mock);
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
    const { signal, sample } = call;
    if (engine.missing) {
      engine.missed(sample.method, sample.url);
      return passCall(call);
    }
    const mock = await engine.find(sample, call.body, signal);
    if (!mock) return passCall(call);
    if (signal?.aborted) throw signal.reason; // no cue is used
    const cue = engine.next(mock);
    await engine.wait(cue, signal);
    if (signal?.aborted) throw signal.reason;
    return play(call, mock, cue);
  }

  target.fetch = function fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    if (engine.open) {
      // Nothing to match: do not touch the request at all.
      if (engine.empty) return pass(input, init);
      const call = describe(input, init, target.location?.href, engine.needsBody);
      return call ? handle(call) : pass(input, init);
    }
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    if (signal?.aborted) return Promise.reject(signal.reason);
    // Copy the request now, so changes the page makes while we wait have no effect.
    let request: Request;
    try {
      request = new Request(input, init);
    } catch (error) {
      return Promise.reject(error);
    }
    const call = describe(input, init, target.location?.href, true, request);
    return new Promise<Response>((resolve, reject) => {
      const onAbort = () => reject(signal?.reason);
      signal?.addEventListener('abort', onAbort, { once: true });
      void engine.ready.then(() => {
        signal?.removeEventListener('abort', onAbort);
        // An aborted request is already rejected and must not use up a cue.
        if (signal?.aborted) return;
        resolve(engine.empty || !call ? pass(request) : handle(call));
      });
    });
  };

  return { setMocks: (mocks) => engine.setMocks(mocks) };
}
