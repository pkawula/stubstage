import type { ApiChannel, ApiEndpoint, ApiResponse } from './check';
import type { MockDef } from './format';

// Which endpoint or channel of a kept API file a mock belongs to (issue 26). Apart from `check.ts` so code that only links
// (the AI payload, issue 33) does not carry the validator.

const pathOf = (value: string): string => {
  let s = value;
  const hash = s.indexOf('#');
  if (hash !== -1) s = s.slice(0, hash);
  if (!s.startsWith('/')) {
    try {
      s = new URL(s).pathname;
    } catch {
      return '';
    }
  }
  const q = s.indexOf('?');
  return q === -1 ? s : s.slice(0, q);
};

/** Segment by segment. Returns the number of literal segments of the endpoint path, or -1 when they differ. */
function segmentScore(endpointPath: string, mockPath: string): number {
  const want = endpointPath.split('/');
  const got = mockPath.split('/');
  if (want.length !== got.length) return -1;
  let literals = 0;
  for (let i = 0; i < want.length; i++) {
    const w = want[i]!;
    if (w.startsWith('{') && w.endsWith('}') && w.length > 2) {
      if (got[i] === '') return -1;
    } else if (w !== got[i]) return -1;
    else literals++;
  }
  return literals;
}

/** A mock with a WebSocket cue is checked against the channels of an AsyncAPI file (issue 25), never against endpoints. */
export const isSocketMock = (mock: MockDef): boolean => !!mock.sequence?.cues.some((c) => c.type === 'stream' && c.kind === 'websocket');

/** The path of a `param` / `exact` url, or undefined. */
export function urlPath(mock: MockDef): string | undefined {
  const url = mock.match?.url;
  if (!url || (url.type !== 'param' && url.type !== 'exact')) return undefined;
  const path = pathOf(url.value);
  return path === '' ? undefined : path;
}

/** The checkable path of a mock, or undefined when the mock is not checkable (AC-2). Stream cues (fetch, EventSource) count since issue 25. */
export function checkable(mock: MockDef): { methods: string[]; path: string } | undefined {
  const methods = mock.match?.methods;
  if (isSocketMock(mock)) return undefined;
  if (!methods || methods.length === 0) return undefined;
  if (!mock.sequence || !mock.sequence.cues.some((c) => c.type === 'response' || c.type === 'stream')) return undefined;
  const path = urlPath(mock);
  if (path === undefined) return undefined;
  return { methods: methods.map((m) => m.toUpperCase()), path };
}

/** The endpoint a mock is linked to: the best segment match, most literal segments first. */
export function linkMock(mock: MockDef, endpoints: readonly ApiEndpoint[]): ApiEndpoint | undefined {
  const c = checkable(mock);
  if (!c) return undefined;
  let best: ApiEndpoint | undefined;
  let bestScore = -1;
  for (const e of endpoints) {
    if (!c.methods.includes(e.method.toUpperCase())) continue;
    const score = segmentScore(e.path, c.path);
    if (score > bestScore) {
      best = e;
      bestScore = score;
    }
  }
  return best;
}

/** The channel a WebSocket mock is linked to: segment match on the url path, methods ignored (issue 25, AC-12). */
export function linkChannel(mock: MockDef, channels: readonly ApiChannel[]): ApiChannel | undefined {
  if (!isSocketMock(mock)) return undefined;
  const path = urlPath(mock);
  if (path === undefined) return undefined;
  let best: ApiChannel | undefined;
  let bestScore = -1;
  for (const c of channels) {
    const score = segmentScore(c.path, path);
    if (score > bestScore) {
      best = c;
      bestScore = score;
    }
  }
  return best;
}


/** What the API file lists for `status` of `endpoint`: the exact status, else its range (5XX), else the default. */
export function listedResponse(endpoint: ApiEndpoint, status: number): Omit<ApiResponse, 'status'> | undefined {
  return endpoint.responses.find((r) => r.status === status) ?? endpoint.ranges?.find((r) => r.status === Math.floor(status / 100) * 100) ?? endpoint.default;
}
