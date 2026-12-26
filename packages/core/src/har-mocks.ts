import type { CueDef, MockDef, MockFile } from './format';
import { FORMAT_VERSION } from './format';
import { sitePageUrl } from './site-url';
import { base64ToUtf8, utf8ToBase64, type HarBody, type HarCall, type HarFile, type HarGroup, type HarStream } from './har-read';

// Turns picked HAR groups into a Stubstage mock file. Pure: ids come from `newId` (random by default).

export interface HarCueOptions {
  /** Ids of the group's removed items to put back as they were in the file. */
  keep?: readonly string[];
  /** Join neighbouring equal cues into one with `repeat`. */
  merge?: boolean;
}

export interface HarToMocksOptions {
  newId?: () => string;
  /** Name of the new scene (the file name). */
  sceneName?: string;
  /** Kept removed items by group id. */
  keep?: Readonly<Record<string, readonly string[]>>;
  /** Group ids to merge. */
  merge?: readonly string[];
  /** The site the mocks belong to (a URL, origin or match pattern; #150): each gets its page URL `<scheme>://<host>*`. Wins over the site the file itself names (`HarFile.origin`). */
  site?: string;
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);

function setAt(root: unknown, path: (string | number)[], value: unknown): unknown {
  if (path.length === 0) return value;
  const [head, ...rest] = path;
  if (Array.isArray(root) && typeof head === 'number' && head < root.length) return root.map((x, i) => (i === head ? setAt(x, rest, value) : x));
  if (isObj(root) && typeof head === 'string' && Object.hasOwn(root, head)) {
    const out: Obj = {};
    for (const k of Object.keys(root)) out[k] = k === head ? setAt(root[k], rest, value) : root[k];
    return out;
  }
  return root;
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** The call's headers and body with the kept items put back. */
function restored(call: HarCall, keep: ReadonlySet<string>): { headers: Record<string, string>; body?: HarBody } {
  const headers = { ...call.headers };
  let body = call.body;
  const json = call.restore.filter((r) => r.kind === 'json' && keep.has(r.id));
  for (const r of call.restore) {
    if (!keep.has(r.id)) continue;
    if (r.kind === 'header') headers[r.name] = r.value;
    else if (r.kind === 'body' && (r.all ?? []).every((id) => keep.has(id))) body = r.body;
  }
  if (json.length > 0 && body) {
    const raw = 'json' in body ? undefined : 'text' in body ? body.text : base64ToUtf8(body.base64);
    let data: unknown = 'json' in body ? body.json : raw === undefined ? undefined : parse(raw);
    for (const r of json) if (r.kind === 'json') data = setAt(data, r.path, r.value);
    if (data !== undefined) body = 'json' in body ? { json: data } : 'text' in body ? { text: JSON.stringify(data) } : { base64: utf8ToBase64(JSON.stringify(data)) };
  }
  const form = call.restore.filter((r) => r.kind === 'form' && keep.has(r.id));
  if (form.length > 0 && body && !('json' in body)) {
    const raw = 'text' in body ? body.text : base64ToUtf8(body.base64);
    if (raw !== undefined) {
      const pairs = raw.split('&');
      for (const r of form) if (r.kind === 'form' && r.index < pairs.length) pairs[r.index] = `${r.name}=${r.value}`;
      const text = pairs.join('&');
      body = 'text' in body ? { text } : { base64: utf8ToBase64(text) };
    }
  }
  return body ? { headers, body } : { headers };
}

/** A recorded stream as a `stream` cue; a step comes back whole when all its removed items are kept. */
function streamCue(call: HarCall, stream: HarStream, keep: ReadonlySet<string>): CueDef {
  const steps = [...stream.steps];
  for (const r of call.restore) if (r.kind === 'step' && keep.has(r.id) && r.all.every((id) => keep.has(id)) && r.index < steps.length) steps[r.index] = r.step;
  const cue: CueDef = { type: 'stream', kind: stream.kind, steps, end: stream.end };
  if (stream.kind === 'fetch') {
    const { headers } = restored(call, keep);
    Object.assign(cue, { format: stream.format ?? 'plain', status: call.status }, Object.keys(headers).length > 0 ? { headers } : {});
  }
  return cue;
}

function cueOf(call: HarCall, keep: ReadonlySet<string>): CueDef {
  if (call.failed) return { type: 'fault', kind: 'network-error' };
  if (call.stream) return streamCue(call, call.stream, keep);
  const { headers, body } = restored(call, keep);
  const cue: Extract<CueDef, { type: 'response' }> = { type: 'response', status: call.status };
  if (Object.keys(headers).length > 0) cue.headers = headers;
  if (body) Object.assign(cue, body);
  return cue;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  if (!isObj(a) || !isObj(b)) return false;
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && deepEqual(a[k], b[k]));
}

function mergeCues(cues: CueDef[]): CueDef[] {
  const out: CueDef[] = [];
  for (const cue of cues) {
    const last = out.at(-1);
    if (last) {
      const { repeat, ...rest } = last;
      if (deepEqual(rest, cue)) {
        out[out.length - 1] = { ...last, repeat: (repeat ?? 1) + 1 } as CueDef;
        continue;
      }
    }
    out.push(cue);
  }
  return out;
}

/** The cues of one group, one per call in time order (or merged). */
export function harCues(group: HarGroup, options: HarCueOptions = {}): CueDef[] {
  const keep = new Set(options.keep ?? []);
  const cues = group.calls.map((c) => cueOf(c, keep));
  return options.merge ? mergeCues(cues) : cues;
}

/** True when two neighbouring calls give equal cues. */
export const canMerge = (group: HarGroup, keep?: readonly string[]): boolean => harCues(group, { keep, merge: true }).length < group.calls.length;

/**
 * The first matching mock wins, and a mock without a body condition matches every operation: it moves behind the last
 * operation of its method and path (#227).
 */
function operationsFirst(groups: readonly HarGroup[]): HarGroup[] {
  const key = (g: HarGroup) => `${g.method} ${g.path}`;
  const last = new Map<string, number>();
  groups.forEach((g, i) => {
    if (g.operationName !== undefined) last.set(key(g), i);
  });
  return groups
    .map((g, i) => ({ g, at: g.operationName === undefined ? Math.max(i, (last.get(key(g)) ?? -1) + 0.5) : i }))
    .sort((a, b) => a.at - b.at)
    .map((x) => x.g);
}

/** One mock per picked group (by `id`), switched off, in one new enabled scene. Its page URL is the site page URL (`options.site`, else the file's), or none. */
export function harToMockFile(file: HarFile, picked: readonly string[], options: HarToMocksOptions = {}): MockFile {
  const newId = options.newId ?? (() => crypto.randomUUID());
  const want = new Set(picked);
  const merge = new Set(options.merge ?? []);
  const sceneId = newId();
  const pageUrl = harSite(file, options.site);
  const mocks: MockDef[] = operationsFirst(file.groups.filter((g) => want.has(g.id)))
    .map((g) => ({
      id: newId(),
      name: g.id,
      enabled: false,
      sceneId,
      match: {
        methods: [g.method],
        url: { type: 'param' as const, value: g.path },
        ...(g.operationName === undefined ? {} : { body: { json: { operationName: g.operationName } } }),
        ...(pageUrl ? { pageUrl: { type: 'wildcard' as const, value: pageUrl } } : {}),
      },
      sequence: { pick: 'order' as const, after: 'last' as const, cues: harCues(g, { keep: options.keep?.[g.id], merge: merge.has(g.id) }) },
    }));
  return { version: FORMAT_VERSION, mocks, scenes: [{ id: sceneId, name: options.sceneName ?? 'HAR import', enabled: true }] };
}

/** The page URL value the mocks of a file get: the given site, else the file's own, else none (#150). */
export const harSite = (file: Pick<HarFile, 'origin'>, site?: string): string | undefined => sitePageUrl(site) ?? sitePageUrl(file.origin);
