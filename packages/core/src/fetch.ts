import { cueForCall, findMock, type Mock } from './mock';

export const GATE_TIMEOUT_MS = 300;

/** Statuses whose responses must not have a body. */
const NO_BODY = new Set([204, 205, 304]);

export interface FetchInterceptor {
  setMocks(mocks: Mock[]): void;
}

interface Options {
  timeoutMs?: number;
  /** A request left for the real server because the mocks had not arrived. */
  onMissed?: (method: string, url: string) => void;
}

/** Replaces `target.fetch`. Must run before any page script. */
export function installFetch(
  target: { fetch: typeof fetch; location?: { href: string } },
  { timeoutMs = GATE_TIMEOUT_MS, onMissed }: Options = {},
): FetchInterceptor {
  const realFetch = target.fetch;
  const calls = new Map<string, number>();
  let mocks: Mock[] | undefined;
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
    const mock = findMock(mocks, method, url, target.location?.href);
    if (!mock) return pass(input, init);

    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    if (signal?.aborted) return Promise.reject(signal.reason);

    const call = calls.get(mock.id) ?? 0;
    const cue = cueForCall(mock, call);
    if (!cue) return pass(input, init);
    calls.set(mock.id, call + 1);

    const body = NO_BODY.has(cue.status) || cue.body === undefined ? null : JSON.stringify(cue.body);
    const response = new Response(body, {
      status: cue.status,
      headers: { ...(body === null ? {} : { 'content-type': 'application/json' }), ...cue.headers },
    });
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
      mocks = next;
      clearTimeout(timer);
      openGate();
    },
  };
}
