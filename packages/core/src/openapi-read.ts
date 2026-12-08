import { parseDocument } from 'yaml';
import { MAX_ERRORS, type LoadError } from './load';
import { MAX_DEPTH, TOO_DEEP, jsonParseError, lineCol } from './json-text';
import { MAX_IMPORT_BYTES, NOTHING_TO_IMPORT, TOO_BIG_MESSAGE } from './share';

export { MAX_DEPTH };

// Reads an OpenAPI 3.0 / 3.1 or Swagger 2.0 file (JSON or YAML) into endpoints with one JSON Schema and one example body per status.
// Pure TypeScript: no network, no extension APIs. Remote `$ref`s are only listed; their text can be given back through `options.remote`.

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
const own = (o: Obj, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);

export const SCHEMA_DIALECT = 'https://json-schema.org/draft/2020-12/schema';
const MAX_NODES = 3_000_000;
const MAX_ALIASES = 50;
const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;

export interface OpenApiResponse {
  status: number;
  /** Media type of the body (without parameters). Missing when the status has no content. */
  mediaType?: string;
  /** Self-contained JSON Schema (draft 2020-12), with `$defs` when it uses shared parts. */
  schema?: Obj;
  /** The example body from the file, or a plain sample. Missing when there is no content or nothing to build one from. */
  body?: unknown;
  /** True when `body` is a sample built from the schema, not an example from the file. */
  sample: boolean;
  /** JSON Pointers (into `schema`) of objects the file closes with `additionalProperties: false`. OpenAPI 3.0 and Swagger 2.0 only: `schema` itself keeps `{}` there. Checks only. */
  strictObjects?: string[];
}
export interface OpenApiEndpoint {
  /** `METHOD path`, unique in the file. */
  id: string;
  method: string;
  path: string;
  tags: string[];
  name: string;
  /** Lowest first. */
  statuses: number[];
  responses: OpenApiResponse[];
  /** The `default` response (status 0), when the file has one. Not part of `responses`; used by checks only. */
  defaultResponse?: OpenApiResponse;
  /** Range responses (`2XX`, `4XX`...), one per class, status = class * 100. Not part of `responses` (a range there is only a stand-in for its first status); used by checks only. */
  ranges?: OpenApiResponse[];
  /** Remote `$ref` targets this endpoint uses that were not given (a subset of the file's `remoteRefs`). */
  remoteRefs: string[];
}
export interface OpenApiFile {
  title: string;
  version: string;
  format: 'OpenAPI 3.0' | 'OpenAPI 3.1' | 'Swagger 2.0';
  syntax: 'JSON' | 'YAML';
  /** Path prefix of the API, e.g. `/v1`. Empty when none. */
  basePath: string;
  endpoints: OpenApiEndpoint[];
  /** Distinct targets of `$ref`s to other files or URLs that were not given in `options.remote`. */
  remoteRefs: string[];
  /** Remote `$ref`s found inside given remote files. They are skipped. */
  skippedRemote: string[];
}
export type OpenApiResult = { ok: true; file: OpenApiFile } | { ok: false; errors: LoadError[] };
export interface ReadOptions {
  /** Text of remote files by the `$ref` target (the part before `#`). Fetching is the caller's job. */
  remote?: Readonly<Record<string, string>>;
}

const fail = (message: string, path = '(file)'): { ok: false; errors: LoadError[] } => ({ ok: false, errors: [{ path, message }] });

// --- Text to data ---

type Parsed = { ok: true; data: unknown; syntax: 'JSON' | 'YAML' } | { ok: false; errors: LoadError[] };

/** Checks size, `__proto__` keys, depth and cycles with a stack of its own, so deep data cannot overflow the call stack. */
function checkShape(root: unknown): LoadError[] {
  const errors: LoadError[] = [];
  // A node is "open" until all of its children are done: a close marker follows them on the stack.
  type Item = { x: unknown; at: string; depth: number } | { close: unknown };
  const work: Item[] = [{ x: root, at: '', depth: 0 }];
  const onPath = new Set<unknown>();
  let nodes = 0;
  while (work.length > 0) {
    const top = work.pop()!;
    if ('close' in top) {
      onPath.delete(top.close);
      continue;
    }
    const { x, at, depth } = top;
    if (typeof x !== 'object' || x === null) continue;
    if (++nodes > MAX_NODES) return [{ path: '(file)', message: 'The file is too large to read' }];
    if (depth > MAX_DEPTH) return [{ path: at || '(file)', message: TOO_DEEP }];
    if (onPath.has(x)) return [{ path: at || '(file)', message: 'The file refers to itself in a loop (YAML anchors)' }];
    onPath.add(x);
    work.push({ close: x });
    if (Array.isArray(x)) x.forEach((item, i) => work.push({ x: item, at: `${at}[${i}]`, depth: depth + 1 }));
    else
      for (const k of Object.keys(x as Obj)) {
        const path = at === '' ? k : `${at}.${k}`;
        if (k === '__proto__') {
          if (errors.length < MAX_ERRORS) errors.push({ path, message: 'A __proto__ key is not allowed' });
        }
        work.push({ x: (x as Obj)[k], at: path, depth: depth + 1 });
      }
    if (errors.length >= MAX_ERRORS) break;
  }
  return errors;
}

function parseText(raw: string): Parsed {
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  if (text.trim() === '') return fail(NOTHING_TO_IMPORT);
  // A UTF-8 byte count is never below the character count and never above three times it.
  if (text.length > MAX_IMPORT_BYTES || (text.length * 3 > MAX_IMPORT_BYTES && new TextEncoder().encode(text).length > MAX_IMPORT_BYTES)) {
    return fail(TOO_BIG_MESSAGE);
  }
  let data: unknown;
  let syntax: 'JSON' | 'YAML';
  const first = text.trimStart()[0];
  try {
    if (first === '{' || first === '[') {
      syntax = 'JSON';
      try {
        data = JSON.parse(text);
      } catch (e) {
        const err = jsonParseError(text, e);
        return fail(err.message, err.path);
      }
    } else {
      syntax = 'YAML';
      const doc = parseDocument(text, { schema: 'core', prettyErrors: false, merge: true });
      const bad = doc.errors[0];
      if (bad) {
        const pos = bad.linePos?.[0] ?? (bad.pos ? lineCol(text, bad.pos[0]) : undefined);
        const reason = bad.message.split('\n')[0] ?? 'Not valid YAML';
        if (/call stack/i.test(reason)) return fail(TOO_DEEP);
        return fail(pos ? `Not valid YAML at line ${pos.line}, column ${pos.col}: ${reason}` : `Not valid YAML: ${reason}`, pos ? `line ${pos.line}, column ${pos.col}` : '(file)');
      }
      data = doc.toJS({ maxAliasCount: MAX_ALIASES });
    }
  } catch (e) {
    if (e instanceof RangeError) return fail(TOO_DEEP);
    if (e instanceof ReferenceError || (e instanceof Error && /alias/i.test(e.message))) return fail('The file uses too many YAML aliases (anchors) to read safely');
    return fail('The file cannot be read');
  }
  const shape = checkShape(data);
  if (shape.length > 0) return { ok: false, errors: shape };
  // Plain JSON data from here on: no shared parts, no non-finite numbers.
  try {
    data = JSON.parse(JSON.stringify(data));
  } catch {
    return fail(TOO_DEEP);
  }
  return { ok: true, data, syntax };
}

// --- References ---

interface Scope {
  /** `''` for the file itself, else the remote target. */
  id: string;
  root: unknown;
}
interface Ctx {
  main: Scope;
  remote: Readonly<Record<string, string>>;
  remoteScopes: Map<string, Scope | null>;
  remoteRefs: Set<string>;
  /** Remote targets met while reading the current endpoint. */
  using: Set<string>;
  skippedRemote: Set<string>;
  errors: LoadError[];
  dialect: 'oas30' | 'oas31' | 'swagger2';
}

const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

function pointerGet(root: unknown, pointer: string): { found: boolean; value?: unknown } {
  if (pointer === '') return { found: true, value: root };
  if (!pointer.startsWith('/')) return { found: false };
  let cur: unknown = root;
  for (const raw of pointer.slice(1).split('/')) {
    const key = decode(raw).replace(/~1/g, '/').replace(/~0/g, '~');
    if (Array.isArray(cur) && /^\d+$/.test(key) && Number(key) < cur.length) cur = cur[Number(key)];
    else if (isObj(cur) && Object.hasOwn(cur, key)) cur = cur[key];
    else return { found: false };
  }
  return { found: true, value: cur };
}

type Target = { kind: 'ok'; scope: Scope; pointer: string; value: unknown } | { kind: 'remote' } | { kind: 'missing' };

function target(ref: string, scope: Scope, ctx: Ctx): Target {
  const hash = ref.indexOf('#');
  const file = hash < 0 ? ref : ref.slice(0, hash);
  const pointer = hash < 0 ? '' : ref.slice(hash + 1);
  if (file === '') {
    if (pointer === '') return { kind: 'missing' }; // `#` alone is the whole file: not a usable target
    const got = pointerGet(scope.root, pointer);
    return got.found ? { kind: 'ok', scope, pointer, value: got.value } : { kind: 'missing' };
  }
  if (scope.id !== '') {
    ctx.skippedRemote.add(file);
    return { kind: 'remote' };
  }
  let rs = ctx.remoteScopes.get(file);
  if (rs === undefined) {
    const text = Object.hasOwn(ctx.remote, file) ? ctx.remote[file] : undefined;
    const parsed = text === undefined ? undefined : parseText(text);
    rs = parsed && parsed.ok ? { id: file, root: parsed.data } : null;
    ctx.remoteScopes.set(file, rs);
  }
  if (rs === null) {
    ctx.remoteRefs.add(file);
    ctx.using.add(file);
    return { kind: 'remote' };
  }
  const got = pointerGet(rs.root, pointer);
  return got.found ? { kind: 'ok', scope: rs, pointer, value: got.value } : { kind: 'missing' };
}

const addError = (ctx: Ctx, path: string, message: string) => {
  if (ctx.errors.length < MAX_ERRORS) ctx.errors.push({ path, message });
};
const missing = (ctx: Ctx, ref: string, path: string) => addError(ctx, path, `The reference ${ref} points to something that does not exist`);
const join = (path: string, key: string | number) => (path === '' ? String(key) : `${path}.${key}`);

/** Follows `$ref`s of a non-schema object (path item, response, example). Undefined when it cannot be followed. */
function deref(value: unknown, scope: Scope, path: string, ctx: Ctx): { value: Obj; scope: Scope } | undefined {
  let cur = value;
  let sc = scope;
  for (let i = 0; i < 20; i++) {
    if (!isObj(cur)) return undefined;
    const ref = own(cur, '$ref');
    if (typeof ref !== 'string') return { value: cur, scope: sc };
    const t = target(ref, sc, ctx);
    if (t.kind === 'missing') {
      missing(ctx, ref, path);
      return undefined;
    }
    if (t.kind === 'remote') return undefined;
    cur = t.value;
    sc = t.scope;
  }
  addError(ctx, path, 'The references loop and never reach a value');
  return undefined;
}

// --- Schemas ---

const SCHEMA_MAPS = ['properties', 'patternProperties', 'dependentSchemas', '$defs', 'definitions'];
const SCHEMA_LISTS = ['prefixItems', 'allOf', 'anyOf', 'oneOf'];
const SCHEMA_ONE = ['not', 'additionalProperties', 'additionalItems', 'contains', 'if', 'then', 'else', 'propertyNames', 'unevaluatedProperties', 'unevaluatedItems'];
const DROPPED_OLD = ['discriminator', 'xml', 'externalDocs', 'nullable', 'example'];

interface DefJob {
  name: string;
  scope: Scope;
  value: unknown;
  path: string;
}

/** Converts one response schema into a self-contained one. Shared parts go to `$defs`; cycles stay as `$ref`s. */
function convertSchema(raw: unknown, scope: Scope, path: string, ctx: Ctx): { schema: Obj; strict: string[] } {
  const defs: Obj = {};
  const names = new Map<string, string>(); // `${scope.id}#${pointer}` -> name
  const taken = new Set<string>();
  const jobs: DefJob[] = [];
  const strict: string[] = [];
  const esc = (k: string) => k.replace(/~/g, '~0').replace(/\//g, '~1');

  const nameFor = (sc: Scope, pointer: string, value: unknown, at: string): string => {
    const key = `${sc.id}#${pointer}`;
    const have = names.get(key);
    if (have) return have;
    const last = decode(pointer.split('/').pop() ?? '') || 'Schema';
    const base = last.replace(/[^A-Za-z0-9_.-]/g, '_');
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base}_${n}`;
    taken.add(name);
    names.set(key, name);
    jobs.push({ name, scope: sc, value, path: at });
    return name;
  };

  const conv = (node: unknown, sc: Scope, at: string, ptr: string): unknown => {
    if (typeof node === 'boolean') return ctx.dialect === 'oas31' ? node : {};
    if (!isObj(node)) return {};
    const old = ctx.dialect !== 'oas31';
    const out: Obj = {};
    const start = strict.length;
    const ref = own(node, '$ref');
    if (typeof ref === 'string') {
      const t = target(ref, sc, ctx);
      if (t.kind === 'missing') missing(ctx, ref, at);
      else if (t.kind === 'ok') out.$ref = `#/$defs/${nameFor(t.scope, t.pointer, t.value, join(at, '$ref'))}`;
      if (old) return t.kind === 'ok' ? out : {};
    }
    for (const k of Object.keys(node)) {
      const v = node[k];
      if (k === '$ref') continue;
      if (old && (DROPPED_OLD.includes(k) || k.startsWith('x-'))) continue;
      if (SCHEMA_MAPS.includes(k) && isObj(v)) {
        const m: Obj = {};
        for (const name of Object.keys(v)) Object.defineProperty(m, name, { value: conv(v[name], sc, join(join(at, k), name), `${ptr}/${k}/${esc(name)}`), enumerable: true, writable: true, configurable: true });
        out[k] = m;
      } else if (SCHEMA_LISTS.includes(k) && Array.isArray(v)) out[k] = v.map((s, i) => conv(s, sc, `${join(at, k)}[${i}]`, `${ptr}/${k}/${i}`));
      else if (k === 'items' && Array.isArray(v)) out.prefixItems = v.map((s, i) => conv(s, sc, `${join(at, k)}[${i}]`, `${ptr}/prefixItems/${i}`));
      else if (k === 'items') out[k] = conv(v, sc, join(at, k), `${ptr}/items`);
      else if (SCHEMA_ONE.includes(k) && (isObj(v) || typeof v === 'boolean')) {
        if (old && k === 'additionalProperties' && v === false) strict.push(ptr);
        out[k] = conv(v, sc, join(at, k), `${ptr}/${k}`);
      }
      else if (old && (k === 'exclusiveMinimum' || k === 'exclusiveMaximum') && typeof v === 'boolean') {
        const bound = k === 'exclusiveMinimum' ? 'minimum' : 'maximum';
        if (v && typeof node[bound] === 'number') out[k] = node[bound];
      } else if (old && (k === 'minimum' || k === 'maximum') && node[k === 'minimum' ? 'exclusiveMinimum' : 'exclusiveMaximum'] === true) continue;
      else if (old && k === 'type' && v === 'file') out.type = 'string';
      else out[k] = v;
    }
    if (old && own(node, 'example') !== undefined) out.examples = [node.example];
    if (old && node.nullable === true) {
      if (typeof out.type === 'string') {
        out.type = [out.type, 'null'];
        if (Array.isArray(out.enum) && !out.enum.includes(null)) out.enum = [...out.enum, null];
      } else {
        for (let i = start; i < strict.length; i++) strict[i] = `${ptr}/anyOf/0${strict[i]!.slice(ptr.length)}`;
        return { anyOf: [out, { type: 'null' }] };
      }
    }
    return out;
  };

  const root = conv(raw, scope, path, '');
  const result: Obj = { $schema: SCHEMA_DIALECT, ...(isObj(root) ? root : {}) };
  // Each job may add jobs: a queue, so a long chain of references never nests calls.
  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i]!;
    Object.defineProperty(defs, job.name, { value: conv(job.value, job.scope, job.path, `/$defs/${esc(job.name)}`), enumerable: true, writable: true, configurable: true });
  }
  if (jobs.length > 0) result.$defs = defs;
  return { schema: result, strict };
}

// --- Samples ---

const SAMPLE_DEPTH = 8;
const SAMPLE_NODES = 2000;

/** A plain sample from a converted schema: required properties, type placeholders, `default`, first `enum`. */
function sampleOf(schema: unknown, defs: Obj): unknown {
  let budget = SAMPLE_NODES;
  const go = (s: unknown, depth: number): unknown => {
    if (--budget < 0 || depth > SAMPLE_DEPTH || !isObj(s)) return depth > SAMPLE_DEPTH || budget < 0 ? null : {};
    const ref = own(s, '$ref');
    if (typeof ref === 'string') {
      const target = ref.startsWith('#/$defs/') ? own(defs, ref.slice(8)) : undefined;
      return target === undefined ? {} : go(target, depth + 1);
    }
    if (own(s, 'const') !== undefined) return s.const;
    if (own(s, 'default') !== undefined) return s.default;
    if (Array.isArray(s.enum) && s.enum.length > 0) return s.enum[0];
    if (Array.isArray(s.allOf) && s.allOf.length > 0) {
      const parts = s.allOf.map((p) => go(p, depth + 1));
      return parts.every(isObj) ? Object.assign({}, ...parts) : parts[0];
    }
    for (const k of ['oneOf', 'anyOf']) {
      const list = s[k];
      if (Array.isArray(list) && list.length > 0) return go(list[0], depth + 1);
    }
    const t = Array.isArray(s.type) ? (s.type.find((x) => x !== 'null') ?? 'null') : s.type;
    if (t === 'object' || (t === undefined && isObj(s.properties))) {
      const out: Obj = {};
      const props = isObj(s.properties) ? s.properties : {};
      const required = Array.isArray(s.required) ? s.required : [];
      for (const k of required) {
        if (typeof k !== 'string') continue;
        Object.defineProperty(out, k, { value: Object.hasOwn(props, k) ? go(props[k], depth + 1) : {}, enumerable: true, writable: true, configurable: true });
      }
      return out;
    }
    if (t === 'array') return depth + 1 > SAMPLE_DEPTH || s.items === undefined ? [] : [go(s.items, depth + 1)];
    if (t === 'string') return 'string';
    if (t === 'integer' || t === 'number') return 0;
    if (t === 'boolean') return false;
    if (t === 'null') return null;
    return {};
  };
  return go(schema, 0);
}

// --- Document ---

const isJsonMedia = (m: string) => m === 'application/json' || m.endsWith('+json') || /^application\/[\w.-]*json$/.test(m);
const bare = (m: string) => (m.split(';')[0] ?? '').trim().toLowerCase();

function pickMedia(types: string[]): string | undefined {
  return types.find(isJsonMedia) ?? types.find((m) => m.startsWith('text/')) ?? types[0];
}

/** A status key as a number: `404` as is, `2XX` as 200. Undefined for `default`, extensions and 1xx or other codes. */
function statusOfKey(key: string): number | undefined {
  const m = /^([1-5])(?:XX|xx)$/.exec(key);
  if (m) return Number(m[1]) * 100;
  return /^[1-5]\d\d$/.test(key) ? Number(key) : undefined;
}

function exampleOf(media: Obj | undefined, schemaRaw: unknown, scope: Scope, ctx: Ctx, swaggerExamples: unknown, mime: string, path: string): unknown {
  if (media) {
    if (own(media, 'example') !== undefined) return media.example;
    if (isObj(media.examples)) {
      for (const k of Object.keys(media.examples)) {
        const ex = deref(media.examples[k], scope, `${path}.examples.${k}`, ctx);
        if (ex && own(ex.value, 'externalValue') === undefined && own(ex.value, 'value') !== undefined) return ex.value.value;
      }
    }
  }
  // The schema's own example; a `$ref` schema is followed one step for it.
  let s = schemaRaw;
  if (isObj(s) && typeof s.$ref === 'string') {
    const t = target(s.$ref, scope, ctx);
    s = t.kind === 'ok' ? t.value : undefined;
  }
  if (isObj(s)) {
    if (own(s, 'example') !== undefined) return s.example;
    if (Array.isArray(s.examples) && s.examples.length > 0) return s.examples[0];
  }
  if (isObj(swaggerExamples) && Object.hasOwn(swaggerExamples, mime)) return swaggerExamples[mime];
  return undefined;
}

function readResponse(status: number, raw: unknown, scope: Scope, path: string, rootProduces: string[], opProduces: string[] | undefined, ctx: Ctx): OpenApiResponse {
  const found = deref(raw, scope, path, ctx);
  const res = found?.value;
  const sc = found?.scope ?? scope;
  const swagger = ctx.dialect === 'swagger2';
  let mediaType: string | undefined;
  let media: Obj | undefined;
  let schemaRaw: unknown;
  let mediaPath = path;
  if (res) {
    if (swagger) {
      schemaRaw = own(res, 'schema');
      const produces = opProduces ?? rootProduces;
      mediaType = schemaRaw !== undefined || isObj(res.examples) ? (pickMedia(produces) ?? (isObj(res.examples) ? Object.keys(res.examples)[0] : undefined) ?? 'application/json') : undefined;
      mediaPath = join(path, 'schema');
    } else if (isObj(res.content)) {
      const types = Object.keys(res.content);
      const key = pickMedia(types.map(bare));
      const real = types.find((t) => bare(t) === key);
      if (real !== undefined && isObj(res.content[real])) {
        media = res.content[real];
        mediaType = key;
        schemaRaw = own(media, 'schema');
        mediaPath = join(join(join(path, 'content'), real), 'schema');
      }
    }
  }
  if (!res || mediaType === undefined) return { status, sample: false };
  const out: OpenApiResponse = { status, mediaType, sample: false };
  let defs: Obj = {};
  if (schemaRaw !== undefined) {
    const conv = convertSchema(schemaRaw, sc, mediaPath, ctx);
    out.schema = conv.schema;
    if (conv.strict.length > 0) out.strictObjects = conv.strict;
    defs = isObj(out.schema.$defs) ? out.schema.$defs : {};
  }
  const example = exampleOf(media, schemaRaw, sc, ctx, swagger ? res.examples : undefined, mediaType, path);
  if (example !== undefined) out.body = example;
  else if (out.schema) {
    out.body = sampleOf(out.schema, defs);
    out.sample = true;
  }
  return out;
}

function basePathOf(doc: Obj, dialect: Ctx['dialect']): string {
  let p = '';
  if (dialect === 'swagger2') p = typeof doc.basePath === 'string' ? doc.basePath : '';
  else if (Array.isArray(doc.servers) && isObj(doc.servers[0]) && typeof doc.servers[0].url === 'string') {
    const server = doc.servers[0];
    let url = String(server.url);
    const vars = isObj(server.variables) ? server.variables : {};
    url = url.replace(/\{([^}]+)\}/g, (all, name: string) => {
      const v = Object.hasOwn(vars, name) ? vars[name] : undefined;
      return isObj(v) && (typeof v.default === 'string' || typeof v.default === 'number') ? String(v.default) : all;
    });
    p = url.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*/, '').replace(/^\/\/[^/?#]*/, '').replace(/[?#].*$/, '');
  }
  p = p.replace(/\/+$/, '');
  return p === '' ? '' : p.startsWith('/') ? p : `/${p}`;
}

const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : []);

/** Reads the text of an API description. Never throws. */
export function readOpenApi(text: string, options: ReadOptions = {}): OpenApiResult {
  try {
    return read(text, options);
  } catch (e) {
    return fail(e instanceof RangeError ? TOO_DEEP : 'The file cannot be read');
  }
}

function read(text: string, options: ReadOptions): OpenApiResult {
  const parsed = parseText(text);
  if (!parsed.ok) return parsed;
  const doc = parsed.data;
  if (!isObj(doc)) return fail('Expected an API description (an object), found something else');

  const hasVersion = Object.hasOwn(doc, 'openapi') || Object.hasOwn(doc, 'swagger');
  const missingNow: LoadError[] = [];
  if (!hasVersion) missingNow.push({ path: '(file)', message: "Missing the 'openapi' (or 'swagger') field. This may be a schema fragment, not a whole API file" });
  if (!isObj(doc.paths)) missingNow.push({ path: '(file)', message: "Missing the 'paths' field" });
  let dialect: Ctx['dialect'];
  let format: OpenApiFile['format'];
  if (hasVersion) {
    const isSwagger = Object.hasOwn(doc, 'swagger') && !Object.hasOwn(doc, 'openapi');
    const rawVer = isSwagger ? doc.swagger : doc.openapi;
    // Unquoted YAML `3.0` is the number 3: keep its trailing .0.
    const ver = typeof rawVer === 'number' && Number.isInteger(rawVer) ? rawVer.toFixed(1) : String(rawVer);
    const m = isSwagger ? /^2(\.0)?$/.exec(ver) : /^3\.([01])(\.\d+.*)?$/.exec(ver);
    if (!m) return fail(`${isSwagger ? 'Swagger' : 'OpenAPI'} version ${ver} is not supported. Use OpenAPI 3.0, 3.1 or Swagger 2.0`, isSwagger ? 'swagger' : 'openapi');
    dialect = isSwagger ? 'swagger2' : m[1] === '1' ? 'oas31' : 'oas30';
    format = isSwagger ? 'Swagger 2.0' : m[1] === '1' ? 'OpenAPI 3.1' : 'OpenAPI 3.0';
  } else {
    dialect = 'oas30';
    format = 'OpenAPI 3.0';
  }
  if (missingNow.length > 0) return { ok: false, errors: missingNow };

  const paths = doc.paths as Obj;
  const main: Scope = { id: '', root: doc };
  const ctx: Ctx = { main, remote: options.remote ?? {}, remoteScopes: new Map(), remoteRefs: new Set(), using: new Set(), skippedRemote: new Set(), errors: [], dialect };
  const rootProduces = strings(doc.produces);
  const endpoints: OpenApiEndpoint[] = [];

  for (const path of Object.keys(paths)) {
    if (path.startsWith('x-')) continue;
    const here = `paths.${path}`;
    ctx.using = new Set();
    const item = deref(paths[path], main, here, ctx);
    if (!item) continue;
    const itemUses = [...ctx.using];
    for (const method of METHODS) {
      const op = own(item.value, method);
      if (!isObj(op)) continue;
      const M = method.toUpperCase();
      const at = `${here}.${method}`;
      const id = `${M} ${path}`;
      ctx.using = new Set(itemUses);
      const responses = isObj(op.responses) ? op.responses : {};
      const byStatus = new Map<number, { raw: unknown; key: string; explicit: boolean }>();
      let dflt: { raw: unknown; key: string } | undefined;
      const ranges = new Map<number, { raw: unknown; key: string }>();
      for (const key of Object.keys(responses)) {
        if (key === 'default') dflt = { raw: responses[key], key };
        else {
          const status = statusOfKey(key);
          if (status === undefined || status < 200) continue;
          const explicit = !/xx$/i.test(key);
          if (!explicit && !ranges.has(status)) ranges.set(status, { raw: responses[key], key });
          const have = byStatus.get(status);
          if (!have || (explicit && !have.explicit)) byStatus.set(status, { raw: responses[key], key, explicit });
        }
      }
      if (byStatus.size === 0 && dflt) byStatus.set(200, { ...dflt, explicit: false });
      const opProduces = Array.isArray(op.produces) ? strings(op.produces) : undefined;
      const list = [...byStatus.keys()].sort((a, b) => a - b).map((status) => {
        const e = byStatus.get(status)!;
        return readResponse(status, e.raw, main, `${at}.responses.${e.key}`, rootProduces, opProduces, ctx);
      });
      const name = [op.summary, op.operationId].find((s): s is string => typeof s === 'string' && s.trim() !== '')?.trim() ?? id;
      const endpoint: OpenApiEndpoint = { id, method: M, path, tags: strings(op.tags), name, statuses: list.map((r) => r.status), responses: list, remoteRefs: [] };
      endpoint.remoteRefs = [...ctx.using];
      // Extra reads for checks only: they must not add remote refs or errors to the file.
      const quiet = <T>(fn: () => T): T => {
        const keep = { using: ctx.using, remoteRefs: new Set(ctx.remoteRefs), skipped: new Set(ctx.skippedRemote), errors: ctx.errors.length };
        try {
          return fn();
        } finally {
          ctx.using = keep.using;
          ctx.remoteRefs = keep.remoteRefs;
          ctx.skippedRemote = keep.skipped;
          ctx.errors.length = keep.errors;
        }
      };
      if (dflt) endpoint.defaultResponse = quiet(() => readResponse(0, dflt.raw, main, `${at}.responses.default`, rootProduces, opProduces, ctx));
      if (ranges.size > 0) endpoint.ranges = [...ranges.entries()].sort((a, b) => a[0] - b[0]).map(([status, r]) => quiet(() => readResponse(status, r.raw, main, `${at}.responses.${r.key}`, rootProduces, opProduces, ctx)));
      endpoints.push(endpoint);
    }
  }

  if (ctx.errors.length > 0) return { ok: false, errors: ctx.errors };
  if (endpoints.length === 0) return fail('No endpoints in this file', 'paths');
  const info = isObj(doc.info) ? doc.info : {};
  return {
    ok: true,
    file: {
      title: typeof info.title === 'string' && info.title.trim() !== '' ? info.title.trim() : 'Imported API',
      version: typeof info.version === 'string' || typeof info.version === 'number' ? String(info.version) : '',
      format,
      syntax: parsed.syntax,
      basePath: basePathOf(doc, dialect),
      endpoints,
      remoteRefs: [...ctx.remoteRefs],
      skippedRemote: [...ctx.skippedRemote],
    },
  };
}
