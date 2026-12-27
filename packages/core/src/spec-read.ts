import { parseDocument } from 'yaml';
import { MAX_ERRORS } from './load';
import { problem, type LoadError, type ProblemCode, type ProblemParams, type PlainCode } from './problem';
import { MAX_DEPTH, jsonParseError, lineCol } from './json-text';
import { MAX_IMPORT_BYTES } from './share';

// Parsing, `$ref` and schema helpers shared by the OpenAPI and AsyncAPI readers. Pure TypeScript: no network, no extension APIs.

export type Obj = Record<string, unknown>;
export const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
export const own = (o: Obj, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);

export const SCHEMA_DIALECT = 'https://json-schema.org/draft/2020-12/schema';
const MAX_NODES = 3_000_000;
const MAX_ALIASES = 50;

/** A refusal with this one problem (at `path`, default the whole file). */
export function fail<C extends PlainCode>(code: C, path?: string): { ok: false; errors: LoadError[] };
export function fail<C extends ProblemCode>(code: C, path: string, params: ProblemParams[C]): { ok: false; errors: LoadError[] };
export function fail(code: ProblemCode, path = '(file)', params: object = {}): { ok: false; errors: LoadError[] } {
  return { ok: false, errors: [{ path, code, params } as LoadError] };
}
/** A refusal with a problem that already exists (a reader passes on what a parser found). */
export const failWith = (error: LoadError): { ok: false; errors: LoadError[] } => ({ ok: false, errors: [error] });

// --- Text to data ---

export type Parsed = { ok: true; data: unknown; syntax: 'JSON' | 'YAML' } | { ok: false; errors: LoadError[] };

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
    if (++nodes > MAX_NODES) return [problem('(file)', 'TOO_LARGE_TO_READ')];
    if (depth > MAX_DEPTH) return [problem(at || '(file)', 'TOO_DEEP')];
    if (onPath.has(x)) return [problem(at || '(file)', 'YAML_LOOP')];
    onPath.add(x);
    work.push({ close: x });
    if (Array.isArray(x)) x.forEach((item, i) => work.push({ x: item, at: `${at}[${i}]`, depth: depth + 1 }));
    else
      for (const k of Object.keys(x as Obj)) {
        const path = at === '' ? k : `${at}.${k}`;
        if (k === '__proto__') {
          if (errors.length < MAX_ERRORS) errors.push(problem(path, 'PROTO_KEY'));
        }
        work.push({ x: (x as Obj)[k], at: path, depth: depth + 1 });
      }
    if (errors.length >= MAX_ERRORS) break;
  }
  return errors;
}

export function parseText(raw: string): Parsed {
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  if (text.trim() === '') return fail('NOTHING_TO_IMPORT');
  // A UTF-8 byte count is never below the character count and never above three times it.
  if (text.length > MAX_IMPORT_BYTES || (text.length * 3 > MAX_IMPORT_BYTES && new TextEncoder().encode(text).length > MAX_IMPORT_BYTES)) {
    return fail('TOO_BIG', '(file)', { mb: MAX_IMPORT_BYTES / 1024 / 1024 });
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
        return failWith(err);
      }
    } else {
      syntax = 'YAML';
      const doc = parseDocument(text, { schema: 'core', prettyErrors: false, merge: true, logLevel: 'error' });
      const bad = doc.errors[0];
      if (bad) {
        const pos = bad.linePos?.[0] ?? (bad.pos ? lineCol(text, bad.pos[0]) : undefined);
        const reason = bad.message.split('\n')[0] ?? 'Not valid YAML';
        if (/call stack/i.test(reason)) return fail('TOO_DEEP');
        return failWith(
          pos
            ? problem(`line ${pos.line}, column ${pos.col}`, 'SYNTAX_AT', { syntax: 'YAML', line: pos.line, col: pos.col, detail: reason })
            : problem('(file)', 'SYNTAX', { syntax: 'YAML', detail: reason }),
        );
      }
      data = doc.toJS({ maxAliasCount: MAX_ALIASES });
    }
  } catch (e) {
    if (e instanceof RangeError) return fail('TOO_DEEP');
    if (e instanceof ReferenceError || (e instanceof Error && /alias/i.test(e.message))) return fail('YAML_ALIASES');
    return fail('UNREADABLE');
  }
  const shape = checkShape(data);
  if (shape.length > 0) return { ok: false, errors: shape };
  // Plain JSON data from here on: no shared parts, no non-finite numbers.
  try {
    data = JSON.parse(JSON.stringify(data));
  } catch {
    return fail('TOO_DEEP');
  }
  return { ok: true, data, syntax };
}

// --- References ---

export interface Scope {
  /** `''` for the file itself, else the remote target. */
  id: string;
  root: unknown;
}
export interface Ctx {
  main: Scope;
  remote: Readonly<Record<string, string>>;
  remoteScopes: Map<string, Scope | null>;
  remoteRefs: Set<string>;
  /** Remote targets met while reading the current endpoint. */
  using: Set<string>;
  skippedRemote: Set<string>;
  errors: LoadError[];
  dialect: 'oas30' | 'oas31' | 'swagger2';
  /** OpenAPI 3.2: media types with `itemSchema` are streams. */
  streams?: boolean;
  /** AsyncAPI: `contentSchema` is walked (its `$ref`s resolved), as for OpenAPI 3.2. */
  contentSchema?: boolean;
}

export const decode = (s: string) => {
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

export type Target = { kind: 'ok'; scope: Scope; pointer: string; value: unknown } | { kind: 'remote' } | { kind: 'missing' };

export function target(ref: string, scope: Scope, ctx: Ctx): Target {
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

export const addError = (ctx: Ctx, error: LoadError) => {
  if (ctx.errors.length < MAX_ERRORS) ctx.errors.push(error);
};
export const missing = (ctx: Ctx, ref: string, path: string) => addError(ctx, problem(path, 'REF_MISSING', { ref }));
export const join = (path: string, key: string | number) => (path === '' ? String(key) : `${path}.${key}`);

/** Follows `$ref`s of a non-schema object (path item, response, example). Undefined when it cannot be followed. */
export function deref(value: unknown, scope: Scope, path: string, ctx: Ctx): { value: Obj; scope: Scope } | undefined {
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
  addError(ctx, problem(path, 'REF_LOOP'));
  return undefined;
}

// --- Schemas ---

const SCHEMA_MAPS = ['properties', 'patternProperties', 'dependentSchemas', '$defs', 'definitions'];
const SCHEMA_LISTS = ['prefixItems', 'allOf', 'anyOf', 'oneOf'];
const SCHEMA_ONE = ['not', 'additionalProperties', 'additionalItems', 'contains', 'if', 'then', 'else', 'propertyNames', 'unevaluatedProperties', 'unevaluatedItems', 'contentSchema'];
const DROPPED_OLD = ['discriminator', 'xml', 'externalDocs', 'nullable', 'example'];

interface DefJob {
  name: string;
  scope: Scope;
  value: unknown;
  path: string;
}

/** Converts one response schema into a self-contained one. Shared parts go to `$defs`; cycles stay as `$ref`s. */
export function convertSchema(raw: unknown, scope: Scope, path: string, ctx: Ctx): { schema: Obj; strict: string[] } {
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
      // `contentSchema` is walked for OpenAPI 3.2 (SSE data) and AsyncAPI; older OpenAPI files keep it as written.
      else if (SCHEMA_ONE.includes(k) && (k !== 'contentSchema' || ctx.streams || ctx.contentSchema) && (isObj(v) || typeof v === 'boolean')) {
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
export function sampleOf(schema: unknown, defs: Obj): unknown {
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
