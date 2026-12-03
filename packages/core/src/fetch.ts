import type { MockDef } from './format';
import { selectMock, type RequestSample } from './match';
import { cueForCall, type ResponseCue } from './mock';

export const GATE_TIMEOUT_MS = 300;

/** Statuses whose responses must not have a body. */
const NO_BODY = new Set([204, 205, 304]);

export interface FetchInterceptor {
  setMocks(mocks: readonly MockDef[]): void;
}

interface Options {
  timeoutMs?: number;
  /** A request left for the real server because the mocks had not arrived. */
  onMissed?: (method: string, url: string) => void;
}

function headersOf(input: RequestInfo | URL, init?: RequestInit): Record<string, string> {
  try {
    const headers = init?.headers !== undefined ? new Headers(init.headers) : input instanceof Request ? input.headers : new Headers();
    return Object.fromEntries(headers.entries());
  } catch {
    return {};
  }
}

function bytesOf(base64: string): Uint8Array<ArrayBuffer> {
  try {
    const raw = atob(base64);
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  } catch {
    return new Uint8Array();
  }
}

/** A plain response cue: status, headers and one body (json, text or base64). */
function buildResponse(cue: ResponseCue): Response {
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

/** Replaces `target.fetch`. Must run before any page script. */
export function installFetch(
  target: { fetch: typeof fetch; location?: { href: string } },
  { timeoutMs = GATE_TIMEOUT_MS, onMissed }: Options = {},
): FetchInterceptor {
  const realFetch = target.fetch;
  /** Cue position per mock. A mock that changed or was removed starts again at cue 1. */
  let state = new Map<string, { sig: string; calls: number }>();
  let mocks: readonly MockDef[] | undefined;
  let gateOpen = false;
  let openGate!: () => void;
  const gate = new Promise<void>((resolve) => {
    openGate = () => {
      gateOpen = true;
      resolve();
    };
  });
  const timer = setTimeout(openGate, timeoutMs);

  const pass = (input: RequestInfo | URL, init?: RequestInit) => realFetch.call(target, input, init);

  function answer(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    // Nothing to match: do not touch the request at all.
    if (mocks?.length === 0) return pass(input, init);

    let method: string;
    let url: string;
    if (input instanceof Request) {
      method = init?.method ?? input.method;
      url = input.url;
    } else {
      method = init?.method ?? 'GET';
      try {
        url = new URL(String(input), typeof document === 'undefined' ? undefined : document.baseURI).href;
      } catch {
        return pass(input, init); // let the real fetch report the bad URL
      }
    }

    if (!mocks) {
      onMissed?.(method, url);
      return pass(input, init);
    }
    const sample: RequestSample = { method, url, headers: headersOf(input, init) };
    const pageUrl = target.location?.href;
    if (pageUrl !== undefined) sample.pageUrl = pageUrl;
    // Body conditions are not read on live pages yet (issue 7), so such mocks do not match here.
    const mock = selectMock(mocks, [], sample);
    if (!mock) return pass(input, init);

    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    if (signal?.aborted) return Promise.reject(signal.reason);

    const entry = state.get(mock.id);
    const call = entry?.calls ?? 0;
    const cue = cueForCall(mock, call);
    if (!cue || !entry) return pass(input, init);
    entry.calls = call + 1;

    const response = buildResponse(cue);
    Object.defineProperty(response, 'url', { value: url });
    return Promise.resolve(response);
  }

  target.fetch = function fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    if (gateOpen) return answer(input, init);
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    if (signal?.aborted) return Promise.reject(signal.reason);
    // Copy the request now, so changes the page makes while we wait have no effect.
    let request: Request;
    try {
      request = new Request(input, init);
    } catch (error) {
      return Promise.reject(error);
    }
    return new Promise<Response>((resolve, reject) => {
      const onAbort = () => reject(signal?.reason);
      signal?.addEventListener('abort', onAbort, { once: true });
      void gate.then(() => {
        signal?.removeEventListener('abort', onAbort);
        // An aborted request is already rejected and must not use up a cue.
        if (!signal?.aborted) resolve(answer(request));
      });
    });
  };

  return {
    setMocks(next) {
      const kept = new Map<string, { sig: string; calls: number }>();
      for (const m of next) {
        const sig = JSON.stringify(m);
        const old = state.get(m.id);
        kept.set(m.id, { sig, calls: old?.sig === sig ? old.calls : 0 });
      }
      state = kept;
      mocks = next;
      clearTimeout(timer);
      openGate();
    },
  };
}
