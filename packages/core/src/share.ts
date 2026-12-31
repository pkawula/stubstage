import { FORMAT_VERSION, type MockDef, type MockFile, type SceneDef } from './format';
import { isSensitiveHeader } from './network';
import { loadMockFile, MAX_ERRORS } from './load';
import { problem, type LoadError } from './problem';

// Sharing mock files: a fixed way to write them (export), and a checked way to bring them in (import).
// Pure TypeScript, no extension APIs. Never imported by the page script or the bridge.

/** Follows the name of a header about sign-in, cookies or browser protection in the import preview. */
export const SENSITIVE_MARK = ' (security header: check)';
export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;

// --- Export: the same data always gives the same bytes ---

type Obj = Record<string, unknown>;
type Walk = (x: unknown) => unknown;

const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
const blank = (): Obj => Object.create(null) as Obj;
// defineProperty, so a key named `__proto__` can never change a prototype.
const put = (o: Obj, k: string, v: unknown) => Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true });
const keep: Walk = (x) => x;

/** Free data (JSON bodies): object keys sorted, arrays untouched. */
function sortDeep(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(sortDeep);
  if (!isObj(x)) return x;
  const out = blank();
  for (const k of Object.keys(x).sort()) put(out, k, sortDeep(x[k]));
  return out;
}

/** Format fields in a fixed order (the order of `format.ts`). Other keys, if any, follow sorted. */
function shaped(x: unknown, order: readonly string[], each: Record<string, Walk> = {}): unknown {
  if (!isObj(x)) return x;
  const out = blank();
  const rest = Object.keys(x).filter((k) => !order.includes(k)).sort();
  for (const k of [...order, ...rest]) if (Object.hasOwn(x, k) && x[k] !== undefined) put(out, k, (each[k] ?? keep)(x[k]));
  return out;
}
/** Names are free data: sorted by key. */
const named = (inner: Walk): Walk => (x) => {
  if (!isObj(x)) return x;
  const out = blank();
  for (const k of Object.keys(x).sort()) put(out, k, inner(x[k]));
  return out;
};
const each = (inner: Walk): Walk => (x) => (Array.isArray(x) ? x.map(inner) : x);

/** The field order of every part of the format. A test compares them with the committed JSON Schema. */
export const FIELD_ORDERS = {
  file: ['$schema', 'version', 'mocks', 'scenes'],
  scene: ['id', 'name', 'enabled', 'generated'],
  generated: ['packId', 'model', 'promptHash', 'seed', 'at'],
  mock: ['id', 'name', 'enabled', 'sceneId', 'match', 'sequence', 'request', 'response'],
  match: ['methods', 'url', 'query', 'headers', 'body', 'pageUrl'],
  pattern: ['type', 'value'],
  condition: ['equals', 'contains', 'regex', 'present', 'absent'],
  body: ['equals', 'contains', 'regex', 'json'],
  sequence: ['pick', 'after', 'count', 'counterBy', 'cues'],
  // One list that fits all four cue types (response, stream, fault, real).
  cue: ['repeat', 'weight', 'calls', 'time', 'delay', 'type', 'kind', 'bytes', 'status', 'headers', 'format', 'real', 'json', 'text', 'base64', 'steps', 'end'],
  range: ['from', 'to'],
  delay: ['min', 'max'],
  step: ['do', 'text', 'base64', 'event', 'id', 'retry', 'ms', 'code', 'reason', 'match', 'reply'],
  receive: ['equals', 'contains', 'regex'],
  reply: ['text', 'base64'],
  request: ['body', 'headers', 'redirect', 'replaceUrl', 'query'],
  response: ['status', 'body', 'headers'],
  change: ['type', 'json', 'text', 'base64', 'ops', 'patch'],
  patchOp: ['op', 'path', 'from', 'value'],
  headerOp: ['op', 'name', 'value'],
  replaceUrl: ['find', 'with'],
  query: ['set', 'remove'],
} as const satisfies Record<string, readonly string[]>;
const O = FIELD_ORDERS;

const pattern: Walk = (x) => shaped(x, O.pattern);
const condition: Walk = (x) => shaped(x, O.condition);
const range: Walk = (x) => shaped(x, O.range);
const headerOp: Walk = (x) => shaped(x, O.headerOp);
const change: Walk = (x) =>
  shaped(x, O.change, { json: sortDeep, patch: sortDeep, ops: each((op) => shaped(op, O.patchOp, { value: sortDeep })) });
const step: Walk = (x) => shaped(x, O.step, { match: (m) => shaped(m, O.receive), reply: (r) => shaped(r, O.reply) });
const cue: Walk = (x) =>
  shaped(x, O.cue, {
    calls: range,
    time: range,
    delay: (d) => (isObj(d) ? shaped(d, O.delay) : d),
    headers: named(keep),
    json: sortDeep,
    steps: each(step),
  });
const mock: Walk = (x) =>
  shaped(x, O.mock, {
    match: (m) =>
      shaped(m, O.match, {
        url: pattern,
        pageUrl: pattern,
        query: named(condition),
        headers: named(condition),
        body: (b) => shaped(b, O.body, { json: sortDeep }),
      }),
    sequence: (s) => shaped(s, O.sequence, { cues: each(cue) }),
    request: (r) =>
      shaped(r, O.request, {
        body: change,
        headers: each(headerOp),
        replaceUrl: (u) => shaped(u, O.replaceUrl),
        query: (q) => shaped(q, O.query, { set: named(keep) }),
      }),
    response: (r) => shaped(r, O.response, { body: change, headers: each(headerOp) }),
  });
const scene: Walk = (x) => shaped(x, O.scene, { generated: (g) => shaped(g, O.generated) });

export type Selection = { kind: 'all' } | { kind: 'mock'; id: string } | { kind: 'scene'; id: string };

/** The part of a file one export holds. A mock brings its scene; a scene brings its mocks. Undefined when the id does not exist. */
export function select(file: MockFile, selection: Selection): MockFile | undefined {
  if (selection.kind === 'all') return { version: FORMAT_VERSION, mocks: file.mocks, scenes: file.scenes };
  if (selection.kind === 'mock') {
    const m = file.mocks.find((x) => x.id === selection.id);
    if (!m) return undefined;
    const s = m.sceneId === undefined ? undefined : file.scenes.find((x) => x.id === m.sceneId);
    return { version: FORMAT_VERSION, mocks: [m], scenes: s ? [s] : [] };
  }
  const s = file.scenes.find((x) => x.id === selection.id);
  if (!s) return undefined;
  return { version: FORMAT_VERSION, mocks: file.mocks.filter((m) => m.sceneId === s.id), scenes: [s] };
}

/**
 * The text of an export: UTF-8, 2-space indent, LF, one final newline, no `$schema`. Equal data gives equal text,
 * whatever order storage returns keys in.
 */
export function exportText(file: MockFile, selection: Selection = { kind: 'all' }): string | undefined {
  const part = select(file, selection);
  if (!part) return undefined;
  const out = shaped({ version: part.version, mocks: part.mocks.map(mock), scenes: part.scenes.map(scene) }, O.file);
  return `${JSON.stringify(out, null, 2)}\n`;
}

// --- Import: check, preview, decide, then one save ---

export type ParseResult = { ok: true; file: MockFile } | { ok: false; errors: LoadError[] };
const refuse = (error: LoadError): { ok: false; errors: LoadError[] } => ({ ok: false, errors: [error] });

/** True when a file of this many bytes is too big. Lets a page refuse before reading the file. */
export const tooBig = (bytes: number) => bytes > MAX_IMPORT_BYTES;

/** Paths of every own `__proto__` key. Walks with a stack of its own, so deep data cannot overflow the call stack. */
function protoPaths(root: unknown): string[] {
  const found: string[] = [];
  const stack: [unknown, string][] = [[root, '']];
  while (stack.length > 0 && found.length < MAX_ERRORS) {
    const [x, at] = stack.pop()!;
    if (Array.isArray(x)) x.forEach((item, i) => stack.push([item, `${at}[${i}]`]));
    else if (isObj(x)) {
      for (const k of Object.keys(x)) {
        const path = at === '' ? k : `${at}.${k}`;
        if (k === '__proto__') found.push(path);
        stack.push([x[k], path]);
      }
    }
  }
  return found;
}

/** Checks the text of a file to import. All or nothing; never throws. Errors have paths, at most 50. */
export function parseImport(text: string): ParseResult {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  if (body.trim() === '') return refuse(problem('(file)', 'NOTHING_TO_IMPORT'));
  // A UTF-8 byte count is never below the character count and never above three times it.
  if (body.length > MAX_IMPORT_BYTES || (body.length * 3 > MAX_IMPORT_BYTES && new TextEncoder().encode(body).length > MAX_IMPORT_BYTES)) {
    return refuse(problem('(file)', 'TOO_BIG', { mb: MAX_IMPORT_BYTES / 1024 / 1024 }));
  }
  try {
    let data: unknown;
    try {
      data = JSON.parse(body);
    } catch {
      return loadMockFile(body) as ParseResult; // the loader words the JSON error
    }
    const bad = protoPaths(data);
    if (bad.length > 0) return { ok: false, errors: bad.map((path) => problem(path, 'PROTO_KEY')) };
    const loaded = loadMockFile(data);
    if (!loaded.ok) return loaded;
    if (loaded.file.mocks.length === 0 && loaded.file.scenes.length === 0) return refuse(problem('(file)', 'NOTHING_TO_IMPORT'));
    return loaded;
  } catch {
    return refuse(problem('(file)', 'TOO_DEEP'));
  }
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  if (!isObj(a) || !isObj(b)) return false;
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && deepEqual(a[k], b[k]));
}

export type ItemStatus = 'new' | 'same' | 'different';
export type Choice = 'add' | 'skip' | 'replace' | 'copy';
/** What to do with each item, by `keyOf`. A missing or impossible choice means the default. */
export type Choices = Record<string, Choice>;
export const keyOf = (kind: 'mock' | 'scene', id: string) => `${kind}:${id}`;

export interface PreviewItem {
  key: string;
  kind: 'mock' | 'scene';
  id: string;
  name: string;
  enabled: boolean;
  status: ItemStatus;
  /** Network changes by name and target address. Never header values. */
  networkChanges: string[];
  /** The same changes as parts, in the same order, for a caller that has its own words. */
  networkParts: NetworkPart[];
}
export interface NameChange {
  op: 'add' | 'set' | 'remove';
  name: string;
  /** A header about sign-in, cookies or browser protection. */
  sensitive: boolean;
}
/** One line of `networkChanges`, named after the field of the mock format it is about. */
export type NetworkPart =
  | { field: 'request.headers' | 'request.query' | 'response.headers'; changes: NameChange[] }
  | { field: 'request.redirect'; address: string }
  | { field: 'request.replaceUrl' };
export interface Preview {
  scenes: PreviewItem[];
  mocks: PreviewItem[];
}

/** Which choices fit a status. The first is the default. */
export const choicesFor = (status: ItemStatus): Choice[] => (status === 'new' ? ['add', 'skip'] : status === 'same' ? ['skip'] : ['skip', 'replace', 'copy']);

function networkParts(m: MockDef): NetworkPart[] {
  const out: NetworkPart[] = [];
  const headers = (field: 'request.headers' | 'response.headers', list: readonly { op: NameChange['op']; name: string }[] | undefined) => {
    if (list && list.length > 0) out.push({ field, changes: list.map((h) => ({ op: h.op, name: h.name, sensitive: isSensitiveHeader(h.name) })) });
  };
  headers('request.headers', m.request?.headers);
  if (m.request?.redirect !== undefined) out.push({ field: 'request.redirect', address: m.request.redirect });
  if (m.request?.replaceUrl) out.push({ field: 'request.replaceUrl' });
  const q = m.request?.query;
  if (q) {
    const named = (op: NameChange['op'], names: string[]) => names.map((name) => ({ op, name, sensitive: false }));
    const changes = [...named('set', Object.keys(q.set ?? {}).sort()), ...named('remove', q.remove ?? [])];
    if (changes.length > 0) out.push({ field: 'request.query', changes });
  }
  headers('response.headers', m.response?.headers);
  return out;
}

function lineOf(part: NetworkPart): string {
  if (part.field === 'request.replaceUrl') return part.field;
  if (part.field === 'request.redirect') return `${part.field}: ${part.address}`;
  return `${part.field}: ${part.changes.map((c) => `${c.op} ${c.name}${c.sensitive ? SENSITIVE_MARK : ''}`).join(', ')}`;
}

const statusOf = (existing: unknown, incoming: unknown): ItemStatus => (existing === undefined ? 'new' : deepEqual(existing, incoming) ? 'same' : 'different');

/** Lists every mock and scene of the file as new, same or different (by id) compared with what is saved. Changes nothing. */
export function previewImport(current: MockFile, incoming: MockFile): Preview {
  const scenes = incoming.scenes.map((s): PreviewItem => ({
    key: keyOf('scene', s.id),
    kind: 'scene',
    id: s.id,
    name: s.name,
    enabled: s.enabled,
    status: statusOf(current.scenes.find((x) => x.id === s.id), s),
    networkChanges: [],
    networkParts: [],
  }));
  const mocks = incoming.mocks.map((m): PreviewItem => {
    const parts = networkParts(m);
    return {
      key: keyOf('mock', m.id),
      kind: 'mock',
      id: m.id,
      name: m.name,
      enabled: m.enabled,
      status: statusOf(current.mocks.find((x) => x.id === m.id), m),
      networkChanges: parts.map(lineOf),
      networkParts: parts,
    };
  });
  return { scenes, mocks };
}

export interface ImportPlan {
  /** The data after the import. */
  file: MockFile;
  /** Notes by item key, e.g. a mock added without its scene. */
  notes: Record<string, string>;
  counts: { added: number; replaced: number; copied: number; skipped: number };
  /** The mocks added as a copy: the new id and the id it has in the file and in the saved data. */
  copies: { id: string; from: string }[];
}
export const NO_SCENE_NOTE = 'Added without a scene: its scene is skipped and does not exist.';

/**
 * Applies the choices. New items go last in file order; a replaced item keeps its place; a copy gets a new id and goes last.
 * Mocks follow a copied scene to its new id. A mock whose scene is skipped and does not exist loses its scene.
 */
export function planImport(current: MockFile, incoming: MockFile, choices: Choices, newId: () => string = () => crypto.randomUUID()): ImportPlan {
  const scenes: SceneDef[] = structuredClone(current.scenes);
  const mocks: MockDef[] = structuredClone(current.mocks);
  const notes: Record<string, string> = {};
  const counts = { added: 0, replaced: 0, copied: 0, skipped: 0 };
  const copies: ImportPlan['copies'] = [];
  const pick = (key: string, status: ItemStatus): Choice => {
    const wanted = Object.hasOwn(choices, key) ? choices[key] : undefined;
    const allowed = choicesFor(status);
    return wanted !== undefined && allowed.includes(wanted) ? wanted : allowed[0]!;
  };

  // Where each scene of the file ends up: its id in the result, or none.
  const sceneAt = new Map<string, string | undefined>();
  for (const s of incoming.scenes) {
    const existing = current.scenes.find((x) => x.id === s.id);
    const status = statusOf(existing, s);
    const choice = pick(keyOf('scene', s.id), status);
    if (choice === 'skip') {
      sceneAt.set(s.id, existing ? s.id : undefined);
      counts.skipped++;
    } else if (choice === 'replace') {
      scenes[scenes.findIndex((x) => x.id === s.id)] = structuredClone(s);
      sceneAt.set(s.id, s.id);
      counts.replaced++;
    } else if (choice === 'copy') {
      const id = newId();
      scenes.push({ ...structuredClone(s), id, name: `${s.name} (copy)` });
      sceneAt.set(s.id, id);
      counts.copied++;
    } else {
      scenes.push(structuredClone(s));
      sceneAt.set(s.id, s.id);
      counts.added++;
    }
  }

  for (const m of incoming.mocks) {
    const status = statusOf(current.mocks.find((x) => x.id === m.id), m);
    const key = keyOf('mock', m.id);
    const choice = pick(key, status);
    if (choice === 'skip') {
      counts.skipped++;
      continue;
    }
    const next: MockDef = structuredClone(m);
    if (m.sceneId !== undefined) {
      const at = sceneAt.get(m.sceneId);
      if (at === undefined) {
        delete next.sceneId;
        notes[key] = NO_SCENE_NOTE;
      } else next.sceneId = at;
    }
    if (choice === 'replace') {
      mocks[mocks.findIndex((x) => x.id === m.id)] = next;
      counts.replaced++;
    } else if (choice === 'copy') {
      const id = newId();
      mocks.push({ ...next, id, name: `${m.name} (copy)` });
      copies.push({ id, from: m.id });
      counts.copied++;
    } else {
      mocks.push(next);
      counts.added++;
    }
  }
  return { file: { version: FORMAT_VERSION, mocks, scenes }, notes, counts, copies };
}

/**
 * `incoming` with its scenes renamed so none takes a name already used (`existing`, or an earlier scene of `incoming`):
 * "Shop API" becomes "Shop API (2)", then "(3)"… Names are compared trimmed and case-sensitive (#92). Mocks are not moved.
 */
export function uniqueScenes<F extends Pick<MockFile, 'scenes'>>(incoming: F, existing: readonly { name: string }[]): F {
  const taken = new Set(existing.map((s) => s.name.trim()));
  const scenes = incoming.scenes.map((s) => {
    const base = s.name.trim();
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base} (${n})`;
    taken.add(name);
    return name === s.name ? s : { ...s, name };
  });
  return { ...incoming, scenes };
}
