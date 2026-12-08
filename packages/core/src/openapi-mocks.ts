import type { CueDef, MockDef, MockFile } from './format';
import { FORMAT_VERSION } from './format';
import type { OpenApiEndpoint, OpenApiFile, OpenApiResponse } from './openapi-read';

// Turns picked endpoints into a Stubstage mock file. Pure: ids come from `newId` (random by default).

export interface ToMocksOptions {
  newId?: () => string;
}

const isJsonMedia = (m: string) => m === 'application/json' || m.endsWith('+json') || /^application\/[\w.-]*json$/.test(m);

/** `{id}` becomes `:id`; the base path comes first. */
export function mockPath(basePath: string, path: string): string {
  const full = basePath + (path.startsWith('/') ? path : `/${path}`);
  return full.replace(/\{([^{}/]+)\}/g, ':$1');
}

type Step = Extract<CueDef, { type: 'stream' }>['steps'][number];

function streamStep(format: 'sse' | 'ndjson', item: unknown): Step {
  if (format === 'ndjson') return { do: 'send', text: JSON.stringify(item) };
  if (!isPlain(item)) return { do: 'send', text: typeof item === 'string' ? item : JSON.stringify(item) };
  const step: Extract<Step, { do: 'send' }> = { do: 'send' };
  const { data, event, id, retry } = item;
  if (typeof event === 'string') step.event = event;
  if (typeof id === 'string' || typeof id === 'number') step.id = String(id);
  if (typeof retry === 'number' && Number.isFinite(retry) && retry >= 0) step.retry = retry;
  const named = step.event !== undefined || step.id !== undefined || step.retry !== undefined;
  step.text = data === undefined ? (named ? '' : JSON.stringify(item)) : typeof data === 'string' ? data : JSON.stringify(data);
  return step;
}
const isPlain = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

function streamCue(method: string, r: OpenApiResponse): CueDef {
  const { format, items } = r.stream!;
  const steps = items.map((i) => streamStep(format, i));
  // EventSource only plays a 200; other statuses fall back to a fetch cue.
  if (format === 'sse' && method === 'GET' && r.status === 200) return { type: 'stream', kind: 'eventsource', steps, end: 'never' };
  return { type: 'stream', kind: 'fetch', status: r.status, headers: { 'content-type': r.mediaType! }, format, steps, end: format === 'sse' ? 'never' : 'close' };
}

function cueOf(r: OpenApiResponse, method = ''): CueDef {
  if (r.stream) return streamCue(method, r);
  const cue: Extract<CueDef, { type: 'response' }> = { type: 'response', status: r.status };
  if (r.mediaType !== undefined && r.body !== undefined) {
    if (isJsonMedia(r.mediaType)) {
      cue.json = r.body;
      cue.headers = { 'content-type': r.mediaType };
    } else if (r.mediaType.startsWith('text/')) {
      cue.text = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
      cue.headers = { 'content-type': r.mediaType };
    }
  }
  return cue;
}

/** The cues of one endpoint: the success status (lowest 2xx) first, then the others, lowest first. */
export function cuesOf(endpoint: OpenApiEndpoint): CueDef[] {
  const list = endpoint.responses.length > 0 ? endpoint.responses : [{ status: 200, sample: false } as OpenApiResponse];
  const success = list.find((r) => r.status >= 200 && r.status < 300) ?? list[0]!;
  return [success, ...list.filter((r) => r !== success)].map((r) => cueOf(r, endpoint.method));
}

/** One mock per picked endpoint (by `id`), switched off, in one new scene named after the API. */
export function toMockFile(file: OpenApiFile, picked: readonly string[], options: ToMocksOptions = {}): MockFile {
  const newId = options.newId ?? (() => crypto.randomUUID());
  const want = new Set(picked);
  const sceneId = newId();
  const mocks: MockDef[] = file.endpoints
    .filter((e) => want.has(e.id))
    .map((e) => ({
      id: newId(),
      name: e.name,
      enabled: false,
      sceneId,
      match: { methods: [e.method], url: { type: 'param' as const, value: mockPath(file.basePath, e.path) } },
      sequence: { pick: 'call' as const, cues: cuesOf(e) },
    }));
  return { version: FORMAT_VERSION, mocks, scenes: [{ id: sceneId, name: file.title, enabled: true }] };
}
