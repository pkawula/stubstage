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

function cueOf(r: OpenApiResponse): CueDef {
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
  return [success, ...list.filter((r) => r !== success)].map(cueOf);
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
