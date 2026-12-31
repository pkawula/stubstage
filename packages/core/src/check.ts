import { Validator } from '@cfworker/json-schema';
import type { RE2JS } from 're2js';
import { schemaPattern } from './regex';
import type { MockDef } from './format';
import type { OpenApiFile, OpenApiResponse } from './openapi-read';
import type { AsyncApiFile } from './asyncapi-read';
import { checkable, isSocketMock, linkChannel, linkMock, listedResponse, urlPath } from './link';

// Checks mocks against the endpoints of an API file (issue 26). A separate entry (`@stubstage/core/check`): the page script and the bridge never import it.
// Pure: no extension APIs. Words come from the caller (`CheckText`, see `shared/text/en.ts`).

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);

export const MAX_PATTERN_LENGTH = 256;
export const MAX_PATTERN_VALUE = 10_000;
const MAX_DEPTH = 200;

// --- What is kept of an API file (derived data, not the raw text) ---

export interface ApiResponse {
  status: number;
  schema?: Obj;
  /** An example body from the file (never a built sample). */
  example?: unknown;
  /** OpenAPI 3.2 streamed body (issue 25): each `send` step of a stream cue is checked against `itemSchema`. */
  stream?: { format: 'sse' | 'ndjson'; itemSchema?: Obj };
}
export interface ApiEndpoint {
  method: string;
  /** Base path + path, `{id}` style. */
  path: string;
  responses: ApiResponse[];
  default?: Omit<ApiResponse, 'status'>;
  /** Range responses (`2XX`...), status = class * 100. */
  ranges?: ApiResponse[];
}

/** A copy of `schema` with `additionalProperties: false` put back at the given JSON Pointers (the reader writes `{}` there for OpenAPI 3.0 and Swagger 2.0). */
function closeObjects(schema: Obj, pointers: readonly string[]): Obj {
  const root: Obj = { ...schema };
  const copied = new Map<string, Obj | unknown[]>([['', root]]);
  for (const ptr of pointers) {
    let node: Obj | unknown[] = root;
    let at = '';
    let ok = true;
    for (const raw of ptr === '' ? [] : ptr.slice(1).split('/')) {
      const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
      at += `/${raw}`;
      let next = copied.get(at);
      if (!next) {
        const child: unknown = (node as Obj)[key];
        if (!isObj(child) && !Array.isArray(child)) {
          ok = false;
          break;
        }
        next = Array.isArray(child) ? [...child] : { ...child };
        (node as Obj)[key] = next;
        copied.set(at, next);
      }
      node = next;
    }
    if (ok && !Array.isArray(node)) node.additionalProperties = false;
  }
  return root;
}

const keep = (r: OpenApiResponse): ApiResponse => {
  const out: ApiResponse = { status: r.status };
  if (r.schema) out.schema = r.strictObjects && r.strictObjects.length > 0 ? closeObjects(r.schema, r.strictObjects) : r.schema;
  if (r.body !== undefined && !r.sample) out.example = r.body;
  if (r.stream) out.stream = r.stream.itemSchema ? { format: r.stream.format, itemSchema: r.stream.itemSchema } : { format: r.stream.format };
  return out;
};

/** The parts of an API file the checks need. */
export function apiEndpoints(file: OpenApiFile): ApiEndpoint[] {
  return file.endpoints.map((e) => {
    const out: ApiEndpoint = { method: e.method.toUpperCase(), path: file.basePath + (e.path.startsWith('/') ? e.path : `/${e.path}`), responses: e.responses.map(keep) };
    if (e.defaultResponse) {
      const d = keep(e.defaultResponse);
      delete (d as Partial<ApiResponse>).status;
      out.default = d as Omit<ApiResponse, 'status'>;
    }
    if (e.ranges && e.ranges.length > 0) out.ranges = e.ranges.map(keep);
    return out;
  });
}

/** A message the server sends on a WebSocket channel (issue 25). No `schema`: its shape was not read (Avro...), it is skipped. */
export interface ApiMessage {
  name: string;
  schema?: Obj;
}
/** A WebSocket channel of an AsyncAPI file: `path` in `{x}` style, like `ApiEndpoint.path`. */
export interface ApiChannel {
  path: string;
  /** Only "Server sends" messages: the steps a mock sends are checked against them. */
  messages: ApiMessage[];
}

/** The parts of an AsyncAPI file the checks need. */
export function apiChannels(file: AsyncApiFile): ApiChannel[] {
  return file.channels.map((c) => ({
    path: c.mockPath.replace(/:([^/]+)/g, '{$1}'),
    // A reply the file declares is sent by the server too.
    messages: c.messages.flatMap((m) => {
      if (m.direction === 'server-sends') return [m.schema ? { name: m.name, schema: m.schema } : { name: m.name }];
      return m.reply?.schema ? [{ name: m.reply.name ?? m.name, schema: m.reply.schema }] : [];
    }),
  }));
}

// --- Words ---

export type JsonKind = 'text' | 'number' | 'whole' | 'boolean' | 'list' | 'object' | 'null';

/** Words for a problem. Each rule's text takes the `field` too: a sentence with the field inside, so a language puts it where its word order needs it. */
export interface CheckText {
  statusNotListed: (status: number, listed: readonly number[]) => string;
  /** `expected` are JSON type names ("string", "number", "integer", "boolean", "array", "object", "null"). */
  typeMessage: (expected: readonly string[], field: string) => string;
  typeDetail: (kind: JsonKind, shown: string) => string;
  notNull: (field: string) => string;
  enumMessage: (allowed: readonly string[], field: string) => string;
  enumDetail: (shown: string) => string;
  required: (field: string) => string;
  extra: (field: string) => string;
  min: (limit: number, exclusive: boolean, field: string) => string;
  max: (limit: number, exclusive: boolean, field: string) => string;
  minLength: (n: number, field: string) => string;
  maxLength: (n: number, field: string) => string;
  minItems: (n: number, field: string) => string;
  maxItems: (n: number, field: string) => string;
  pattern: (field: string) => string;
  format: (name: string, field: string) => string;
  constant: (shown: string, field: string) => string;
  oneOf: (field: string) => string;
  other: (rule: string, field: string) => string;
  fixEnum: (shown: string) => string;
  fixNumber: (shown: string) => string;
  fixString: (shown: string) => string;
}

// --- Results ---

export type Rule = 'status' | 'type' | 'null' | 'enum' | 'required' | 'extra' | 'min' | 'max' | 'minLength' | 'maxLength' | 'minItems' | 'maxItems' | 'pattern' | 'format' | 'const' | 'oneOf' | 'other';

export interface Fix {
  label: string;
  /** Set this value at `path` inside the cue's `json` (empty path = the whole body). */
  path: (string | number)[];
  value: unknown;
}
export interface Problem {
  /** Index of the cue in the mock's sequence. */
  cue: number;
  /** The cue's status, only when the mock has more than one cue. */
  status?: number;
  /** `status`, `body`, `total`, `items[0].price`. */
  field: string;
  rule: Rule;
  message: string;
  detail?: string;
  fix?: Fix;
  /** Expected JSON types of this problem, for rule `type` only (#298): a retry names one problem and must give its types. */
  types?: string[];
  /** Where in the body the problem is (#288): `field` cannot tell a property named `body` from the whole body. In a stream it starts with the step's index. Not set for `status` and WebSocket problems. */
  path?: (string | number)[];
  /** `enum` / `const`, and `required` of a field with such a schema: the allowed value the AI scenarios put in (#288); the editor offers `fix`, not this. A stream step is text: `step` names it, `asText` says the text itself is the value. */
  fixed?: { path: (string | number)[]; value: unknown; step?: number; asText?: true };
}
export interface NotChecked {
  cue: number;
  status?: number;
  field: string;
  rule: 'pattern';
}
export type CheckState = 'not-checked' | 'not-in-api' | 'checked';
export interface MockCheck {
  mockId: string;
  state: CheckState;
  /** `METHOD path` of the linked endpoint. */
  endpoint?: string;
  problems: Problem[];
  notChecked: NotChecked[];
}

// --- Linking: in `link.ts` (no validator there, so `ai-payload.ts` can use it) ---

export { isSocketMock, linkChannel, linkMock, listedResponse } from './link';

// --- Schemas: made safe once, validators built once per schema ---

interface Prepared {
  root: Obj;
  /** A pattern longer than the limit was dropped. */
  longPattern: boolean;
  /** Validator with long and invalid patterns removed. */
  validator: Validator;
  /** Placeholder source -> linear-time pattern, for `withLinearRegExp`. */
  res: Map<string, RE2JS>;
  /** Validator with no patterns at all (used when a value is too long to run them on). */
  bare?: Validator;
}
const cache = new WeakMap<object, Prepared>();

function lookupRef(root: Obj, ref: string): unknown {
  if (!ref.startsWith('#')) return undefined;
  if (ref === '#') return root;
  if (!ref.startsWith('#/')) return undefined;
  let node: unknown = root;
  for (const raw of ref.slice(2).split('/')) {
    const key = decodeURIComponent(raw).replace(/~1/g, '/').replace(/~0/g, '~');
    if (!isObj(node) && !Array.isArray(node)) return undefined;
    node = (node as Obj)[key];
    if (node === undefined) return undefined;
  }
  return node;
}

interface SanitizeFlags {
  /** A pattern was left out of the check (too long, or valid in JS but not runnable here). */
  long: boolean;
  /** Placeholder source -> linear-time pattern. Present only when patterns are kept. */
  res?: Map<string, RE2JS>;
}

/** Maps whose keys are names, not keywords. */
const NAME_MAPS = new Set(['properties', '$defs', 'definitions', 'dependentSchemas']);

/** Keywords whose value is data, not a schema: copied as-is so a `pattern` key in it stays data. */
const DATA_KEYWORDS = new Set(['const', 'enum', 'default', 'example', 'examples']);

/** A placeholder the stand-in RegExp recognises: the API pattern itself never reaches the validator. */
function placeholder(re: RE2JS, flags: SanitizeFlags): string {
  const res = flags.res!;
  const key = `\u0000re2:${res.size}`;
  res.set(key, re);
  return key;
}

function sanitize(node: unknown, root: Obj, mode: 'keep-short' | 'none', flags: SanitizeFlags, depth: number): unknown {
  if (depth > MAX_DEPTH) return {};
  if (Array.isArray(node)) return node.map((x) => sanitize(x, root, mode, flags, depth + 1));
  if (!isObj(node)) return node;
  const out: Obj = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === '__proto__') continue;
    if (k === 'pattern' && typeof v === 'string') {
      if (v.length > MAX_PATTERN_LENGTH) flags.long = true;
      else {
        const p = schemaPattern(v);
        if ('re' in p) {
          if (mode === 'keep-short') out[k] = placeholder(p.re, flags);
        } else if (p.skip === 'refused') flags.long = true;
      }
      continue;
    }
    if (k === 'patternProperties' && isObj(v)) {
      const m: Obj = {};
      for (const [pk, pv] of Object.entries(v)) {
        if (pk === '__proto__') continue;
        const p = pk.length > MAX_PATTERN_LENGTH ? undefined : schemaPattern(pk);
        if (mode === 'keep-short' && p && 're' in p) m[placeholder(p.re, flags)] = sanitize(pv, root, mode, flags, depth + 1);
      }
      out[k] = m;
      continue;
    }
    if (DATA_KEYWORDS.has(k)) {
      out[k] = v;
      continue;
    }
    if (NAME_MAPS.has(k) && isObj(v)) {
      const m: Obj = {};
      for (const [mk, mv] of Object.entries(v)) if (mk !== '__proto__') m[mk] = sanitize(mv, root, mode, flags, depth + 1);
      out[k] = m;
      continue;
    }
    if (k === '$ref' && typeof v === 'string') {
      if (lookupRef(root, v) === undefined) return {};
      out[k] = v;
      continue;
    }
    out[k] = typeof v === 'object' && v !== null ? sanitize(v, root, mode, flags, depth + 1) : v;
  }
  return out;
}

/**
 * Runs `fn` with a RegExp that answers the placeholders on the linear-time engine.
 * The validator builds `new RegExp(pattern, 'u')` itself and has no engine hook. Synchronous, so the swap cannot leak into other work.
 */
function withLinearRegExp<T>(res: Map<string, RE2JS>, fn: () => T): T {
  if (res.size === 0) return fn();
  const Native = globalThis.RegExp;
  globalThis.RegExp = new Proxy(Native, {
    construct(target, args, newTarget) {
      const re = typeof args[0] === 'string' ? res.get(args[0]) : undefined;
      if (re) return { test: (s: string) => re.matcher(s).find() };
      return Reflect.construct(target, args, newTarget);
    },
  });
  try {
    return fn();
  } finally {
    globalThis.RegExp = Native;
  }
}

const build = (schema: unknown): Validator => new Validator(schema as ConstructorParameters<typeof Validator>[0], '2020-12', false);

function prepare(schema: Obj): Prepared {
  const hit = cache.get(schema);
  if (hit) return hit;
  const flags: SanitizeFlags = { long: false, res: new Map() };
  const clean = sanitize(schema, schema, 'keep-short', flags, 0) as Obj;
  const p: Prepared = { root: clean, longPattern: flags.long, validator: build(clean), res: flags.res! };
  cache.set(schema, p);
  return p;
}

function bareOf(schema: Obj, p: Prepared): Validator {
  p.bare ??= build(sanitize(schema, schema, 'none', { long: false }, 0));
  return p.bare;
}

const hasLongString = (x: unknown, depth = 0): boolean => {
  if (typeof x === 'string') return x.length > MAX_PATTERN_VALUE;
  if (depth > MAX_DEPTH || typeof x !== 'object' || x === null) return false;
  for (const v of Array.isArray(x) ? x : Object.values(x)) if (hasLongString(v, depth + 1)) return true;
  return false;
};

// --- Paths and messages ---

const IDENT = /^[A-Za-z_$][\w$-]*$/;
function fieldOf(path: readonly (string | number)[]): string {
  if (path.length === 0) return 'body';
  let out = '';
  for (const p of path) out += typeof p === 'number' ? `[${p}]` : out === '' ? p : IDENT.test(p) ? `.${p}` : `[${JSON.stringify(p)}]`;
  return out;
}

function pathOfLocation(loc: string): (string | number)[] {
  if (loc === '#' || loc === '') return [];
  return loc
    .replace(/^#\//, '')
    .split('/')
    .map((raw) => {
      const s = decodeURIComponent(raw).replace(/~1/g, '/').replace(/~0/g, '~');
      return /^(0|[1-9]\d*)$/.test(s) ? Number(s) : s;
    });
}

/** Instance path with array indexes, read against the actual body so a numeric key of an object stays a key. */
function typedPath(body: unknown, loc: string): (string | number)[] {
  const raw = pathOfLocation(loc);
  const out: (string | number)[] = [];
  let node = body;
  for (const seg of raw) {
    if (Array.isArray(node)) {
      out.push(Number(seg));
      node = node[Number(seg)];
    } else {
      out.push(String(seg));
      node = isObj(node) ? node[String(seg)] : undefined;
    }
  }
  return out;
}

const valueAt = (body: unknown, path: readonly (string | number)[]): unknown => {
  let node = body;
  for (const p of path) {
    if (Array.isArray(node) && typeof p === 'number') node = node[p];
    else if (isObj(node)) node = node[String(p)];
    else return undefined;
  }
  return node;
};

function kindOf(v: unknown): JsonKind {
  if (v === null) return 'null';
  if (typeof v === 'string') return 'text';
  if (typeof v === 'number') return Number.isInteger(v) ? 'whole' : 'number';
  if (typeof v === 'boolean') return 'boolean';
  return Array.isArray(v) ? 'list' : 'object';
}

const show = (v: unknown): string => {
  const s = JSON.stringify(v);
  return s === undefined ? String(v) : s.length > 60 ? `${s.slice(0, 57)}...` : s;
};
const showEnum = (v: unknown): string => (typeof v === 'string' ? v : show(v));
const quote = (v: unknown): string => (typeof v === 'string' ? `“${v}”` : show(v));

/** Follows a keyword location (`#/properties/a/$ref/properties/b/minimum`) through the schema; `$ref` is followed where it is named. */
function schemaAt(root: Obj, location: string): unknown {
  let node: unknown = root;
  for (const raw of location.replace(/^#\/?/, '').split('/')) {
    if (raw === '') continue;
    const key = decodeURIComponent(raw).replace(/~1/g, '/').replace(/~0/g, '~');
    if (key === '$ref' && isObj(node) && typeof node.$ref === 'string') {
      node = lookupRef(root, node.$ref);
      continue;
    }
    if (!isObj(node) && !Array.isArray(node)) return undefined;
    node = (node as Obj)[key];
  }
  return node;
}

const CONTAINERS = new Set(['properties', 'items', 'prefixItems', '$ref', 'additionalProperties', 'patternProperties', 'allOf', 'dependentSchemas', 'unevaluatedProperties', 'unevaluatedItems', 'contains', 'propertyNames', 'if', 'then', 'else']);
const RULES: Record<string, Rule> = {
  type: 'type', enum: 'enum', required: 'required', minimum: 'min', exclusiveMinimum: 'min', maximum: 'max', exclusiveMaximum: 'max',
  minLength: 'minLength', maxLength: 'maxLength', minItems: 'minItems', maxItems: 'maxItems', pattern: 'pattern', format: 'format', const: 'const', oneOf: 'oneOf', anyOf: 'oneOf',
};

interface RawError {
  instanceLocation: string;
  keyword: string;
  keywordLocation: string;
  error: string;
}

function describe(e: RawError, p: Prepared, body: unknown, text: CheckText, endpointExample: unknown): Omit<Problem, 'cue' | 'status'> | undefined {
  const found = problemOf(e, p, body, text, endpointExample);
  return found && { path: typedPath(body, e.instanceLocation), ...found };
}

function problemOf(e: RawError, p: Prepared, body: unknown, text: CheckText, endpointExample: unknown): Omit<Problem, 'cue' | 'status'> | undefined {
  const path = typedPath(body, e.instanceLocation);
  const rule = RULES[e.keyword];

  if (e.keyword === 'false') {
    // An extra field where `additionalProperties: false`.
    const at = fieldOf(path);
    return { field: at, rule: 'extra', message: text.extra(at) };
  }
  if (e.keyword === 'required') {
    const name = /"([^"]*)"/.exec(e.error)?.[1];
    if (name === undefined) return undefined;
    const at = fieldOf([...path, name]);
    // `contains` is not looked into: a value put there could change which items match.
    const found = e.keywordLocation.includes('/contains/') ? undefined : fixedFor(p.root, [...path, name], endpointExample);
    return { field: at, path: [...path, name], rule: 'required', message: text.required(at), ...(found ? { fixed: { path: [...path, name], value: found.value } } : {}) };
  }
  const field = fieldOf(path);
  const value = valueAt(body, path);
  const at = schemaAt(p.root, e.keywordLocation);
  const num = (x: unknown): number => (typeof x === 'number' ? x : Number(x));

  switch (rule) {
    case 'type': {
      const expected = (Array.isArray(at) ? at : [at]).filter((t): t is string => typeof t === 'string');
      if (expected.length === 0) return { field, rule: 'other', message: text.other('type', field) };
      if (value === null) return { field, rule: 'null', message: text.notNull(field) };
      const out: Omit<Problem, 'cue' | 'status'> = { field, rule: 'type', types: expected, message: text.typeMessage(expected, field), detail: text.typeDetail(kindOf(value), show(value)) };
      const wantsNumber = expected.some((t) => t === 'number' || t === 'integer');
      if (typeof value === 'string' && wantsNumber && !expected.includes('string') && value.trim() !== '') {
        const n = Number(value);
        if (Number.isFinite(n) && (expected.includes('number') || Number.isInteger(n))) out.fix = { label: text.fixNumber(String(n)), path, value: n };
      } else if (typeof value === 'number' && expected.includes('string') && !wantsNumber) {
        out.fix = { label: text.fixString(JSON.stringify(String(value))), path, value: String(value) };
      }
      return out;
    }
    case 'enum': {
      const allowed = Array.isArray(at) ? at : [];
      const out: Omit<Problem, 'cue' | 'status'> = { field, rule: 'enum', message: text.enumMessage(allowed.map(showEnum), field), detail: text.enumDetail(quote(value)) };
      if (allowed.length > 0) {
        const pick = pickAllowed(allowed, valueAt(endpointExample, path));
        out.fix = { label: text.fixEnum(showEnum(pick)), path, value: pick };
        out.fixed = { path, value: pick };
      }
      return out;
    }
    case 'min':
      return { field, rule, message: text.min(num(at), e.keyword === 'exclusiveMinimum', field) };
    case 'max':
      return { field, rule, message: text.max(num(at), e.keyword === 'exclusiveMaximum', field) };
    case 'minLength':
      return { field, rule, message: text.minLength(num(at), field) };
    case 'maxLength':
      return { field, rule, message: text.maxLength(num(at), field) };
    case 'minItems':
      return { field, rule, message: text.minItems(num(at), field) };
    case 'maxItems':
      return { field, rule, message: text.maxItems(num(at), field) };
    case 'pattern':
      return { field, rule, message: text.pattern(field) };
    case 'format':
      return { field, rule, message: text.format(String(at), field) };
    case 'const':
      return { field, rule, message: text.constant(show(at), field), fixed: { path, value: at } };
    case 'oneOf':
      return { field, rule, message: text.oneOf(field) };
    default:
      if (CONTAINERS.has(e.keyword)) return undefined;
      return { field, rule: 'other', message: text.other(e.keyword, field) };
  }
}

/** `node` with everything its `$ref` and `allOf` bring in. */
function partsOf(root: Obj, node: unknown, seen: Set<unknown> = new Set()): Obj[] {
  if (!isObj(node) || seen.has(node)) return [];
  seen.add(node);
  const more = [...(typeof node.$ref === 'string' ? [lookupRef(root, node.$ref)] : []), ...(Array.isArray(node.allOf) ? node.allOf : [])];
  return [node, ...more.flatMap((m) => partsOf(root, m, seen))];
}

/** Whether the body schema names a property `name` at its top. */
export function declaresProperty(schema: Obj | undefined, name: string): boolean {
  return !!schema && partsOf(schema, schema).some((n) => isObj(n.properties) && Object.hasOwn(n.properties, name));
}

/** The schemas a value's parts give its member `key`. */
function memberOf(root: Obj, parts: readonly Obj[], key: string | number): Obj[] {
  return parts.flatMap((n) => {
    let s: unknown;
    if (typeof key === 'number') s = Array.isArray(n.prefixItems) && key < n.prefixItems.length ? n.prefixItems[key] : n.items;
    else if (isObj(n.properties) && Object.hasOwn(n.properties, key)) s = n.properties[key];
    else if (!isObj(n.patternProperties)) s = n.additionalProperties;
    return partsOf(root, s);
  });
}

/** The value for a left-out field whose own schema is a fixed value (#288): the same choice as for a wrong one. */
function fixedFor(root: Obj, path: readonly (string | number)[], example: unknown): { value: unknown } | undefined {
  const parts = path.reduce<Obj[]>((at, key) => memberOf(root, at, key), partsOf(root, root));
  if (parts.some((n) => n.oneOf !== undefined || n.anyOf !== undefined)) return undefined;
  const constant = parts.find((n) => n.const !== undefined);
  if (constant) return { value: constant.const };
  const allowed = parts.find((n) => Array.isArray(n.enum))?.enum as unknown[] | undefined;
  return allowed && allowed.length > 0 ? { value: pickAllowed(allowed, valueAt(example, path)) } : undefined;
}

/** The example value when it is allowed, else the first allowed one. */
const pickAllowed = (allowed: readonly unknown[], example: unknown): unknown =>
  example !== undefined && allowed.some((a) => JSON.stringify(a) === JSON.stringify(example)) ? example : allowed[0];

/** Drops container errors ("Property x does not match schema") and the branch errors under a oneOf/anyOf error. */
function leafErrors(errors: readonly RawError[]): RawError[] {
  const alts = errors.filter((e) => e.keyword === 'oneOf' || e.keyword === 'anyOf');
  return errors.filter((e) => {
    if (e.keyword !== 'false' && CONTAINERS.has(e.keyword)) return false;
    return !alts.some((a) => a !== e && (e.instanceLocation === a.instanceLocation || e.instanceLocation.startsWith(`${a.instanceLocation}/`)) && e.keywordLocation.startsWith(`${a.keywordLocation}/`));
  });
}

/** Fields whose pattern rule was skipped: a pattern over the length limit, or a value over the size limit. */
function skippedFields(node: unknown, root: Obj, value: unknown, path: (string | number)[], out: string[], depth: number): void {
  if (depth > 60 || !isObj(node)) return;
  let n: Obj = node;
  for (let hops = 0; typeof n.$ref === 'string' && hops < 20; hops++) {
    const t = lookupRef(root, n.$ref);
    if (!isObj(t)) return;
    n = t;
  }
  if (typeof value === 'string' && typeof n.pattern === 'string') {
    const pat = n.pattern.length > MAX_PATTERN_LENGTH ? undefined : schemaPattern(n.pattern);
    if (!pat || ('skip' in pat ? pat.skip === 'refused' : value.length > MAX_PATTERN_VALUE)) out.push(fieldOf(path));
  }
  if (Array.isArray(n.allOf)) for (const s of n.allOf) skippedFields(s, root, value, path, out, depth + 1);
  if (Array.isArray(value)) {
    const items = n.items;
    const prefix = Array.isArray(n.prefixItems) ? n.prefixItems : [];
    value.forEach((v, i) => skippedFields(i < prefix.length ? prefix[i] : items, root, v, [...path, i], out, depth + 1));
  } else if (isObj(value)) {
    const props = isObj(n.properties) ? n.properties : {};
    for (const [k, v] of Object.entries(value)) skippedFields(Object.hasOwn(props, k) ? props[k] : n.additionalProperties, root, v, [...path, k], out, depth + 1);
  }
}

function checkBody(schema: Obj, body: unknown, example: unknown, text: CheckText): { problems: Omit<Problem, 'cue' | 'status'>[]; skipped: string[] } {
  const p = prepare(schema);
  const long = hasLongString(body);
  const skipped: string[] = [];
  if (long || p.longPattern) skippedFields(schema, schema, body, [], skipped, 0);
  let errors: RawError[];
  try {
    errors = (long ? bareOf(schema, p).validate(body) : withLinearRegExp(p.res, () => p.validator.validate(body))).errors as RawError[];
  } catch {
    return { problems: [], skipped };
  }
  const seen = new Set<string>();
  const problems: Omit<Problem, 'cue' | 'status'>[] = [];
  for (const e of leafErrors(errors)) {
    const d = describe(e, p, body, text, example);
    if (!d) continue;
    const key = `${d.field}\u0000${d.rule}`;
    if (seen.has(key)) continue;
    seen.add(key);
    problems.push(d);
  }
  return { problems, skipped };
}

// --- Stream steps (issue 25) ---

type Cue = NonNullable<MockDef['sequence']>['cues'][number];
type StreamCue = Extract<Cue, { type: 'stream' }>;
type Found = { problems: Omit<Problem, 'cue' | 'status'>[]; skipped: string[] };

/** `steps[2]` + `items[0].price` → `steps[2].items[0].price`; the root is the prefix itself. */
const under = (prefix: string, field: string): string => (field === 'body' ? prefix : field.startsWith('[') ? `${prefix}${field}` : `${prefix}.${field}`);

/** Step text as JSON when it is JSON, else the text itself. */
const valueOfText = (t: string): unknown => {
  try {
    return JSON.parse(t) as unknown;
  } catch {
    return t;
  }
};

/** The same words with every field put under `prefix`, so a sentence names the field a person sees (`steps[1].price`), not the one inside the step. */
function withPrefix(text: CheckText, prefix: string): CheckText {
  const f = (field: string) => under(prefix, field);
  return {
    ...text,
    typeMessage: (e, field) => text.typeMessage(e, f(field)),
    notNull: (field) => text.notNull(f(field)),
    enumMessage: (a, field) => text.enumMessage(a, f(field)),
    required: (field) => text.required(f(field)),
    extra: (field) => text.extra(f(field)),
    min: (n, x, field) => text.min(n, x, f(field)),
    max: (n, x, field) => text.max(n, x, f(field)),
    minLength: (n, field) => text.minLength(n, f(field)),
    maxLength: (n, field) => text.maxLength(n, f(field)),
    minItems: (n, field) => text.minItems(n, f(field)),
    maxItems: (n, field) => text.maxItems(n, f(field)),
    pattern: (field) => text.pattern(f(field)),
    format: (n, field) => text.format(n, f(field)),
    constant: (s, field) => text.constant(s, f(field)),
    oneOf: (field) => text.oneOf(f(field)),
    other: (r, field) => text.other(r, f(field)),
  };
}

/** Stream problems carry no fix: fixes change a `json` body, and a step holds text. */
function prefixed(found: Found, prefix: string): Found {
  const problems = found.problems.map((p) => {
    const out = { ...p, field: under(prefix, p.field) };
    delete out.fix;
    delete out.fixed;
    delete out.path;
    return out;
  });
  return { problems, skipped: found.skipped.map((f) => under(prefix, f)) };
}

/** Top-level keys of `value` the schema names: how alike a message and a schema look. */
function overlap(schema: Obj, value: unknown): number {
  if (!isObj(value)) return 0;
  let s: unknown = schema;
  for (let hops = 0; isObj(s) && typeof s.$ref === 'string' && hops < 20; hops++) s = lookupRef(schema, s.$ref);
  const props = isObj(s) && isObj(s.properties) ? s.properties : {};
  return Object.keys(value).filter((k) => Object.hasOwn(props, k)).length;
}

/** Passes when the value matches any schema; else the problems of the closest one (most shared keys, then fewest problems). */
function checkAny(schemas: readonly Obj[], value: unknown, text: CheckText): Found {
  let best: { r: Found; score: number } | undefined;
  for (const schema of schemas) {
    const r = checkBody(schema, value, undefined, text);
    if (r.problems.length === 0) return r;
    const score = overlap(schema, value);
    if (!best || score > best.score || (score === best.score && r.problems.length < best.r.problems.length)) best = { r, score };
  }
  return best?.r ?? { problems: [], skipped: [] };
}

/** The schema of an SSE event's `data`: its `contentSchema` (with the item's `$defs`), else the `data` schema; undefined: the item is the whole schema. */
const dataSchemas = new WeakMap<Obj, { schema?: Obj; parse: boolean }>();
function sseData(item: Obj): { schema?: Obj; parse: boolean } {
  const hit = dataSchemas.get(item);
  if (hit) return hit;
  const defs = isObj(item.$defs) ? { $defs: item.$defs } : {};
  const props = isObj(item.properties) ? item.properties : undefined;
  let data: unknown = props && Object.hasOwn(props, 'data') ? props.data : undefined;
  for (let hops = 0; isObj(data) && typeof data.$ref === 'string' && hops < 20; hops++) data = lookupRef(item, data.$ref);
  let out: { schema?: Obj; parse: boolean };
  if (!props) out = { schema: item, parse: true };
  else if (!isObj(data)) out = { parse: false };
  else if (isObj(data.contentSchema)) out = { schema: { ...data.contentSchema, ...defs }, parse: true };
  else out = { schema: { ...data, ...defs }, parse: false };
  dataSchemas.set(item, out);
  return out;
}

/** Each `send` step of a fetch / EventSource stream against the item schema (AC-14). SSE: the step text is the event's `data`. */
function checkStreamSteps(cue: StreamCue, stream: NonNullable<ApiResponse['stream']>, text: CheckText): Found {
  const out: Found = { problems: [], skipped: [] };
  const item = stream.itemSchema;
  if (!item) return out;
  const sse = cue.kind === 'eventsource' || cue.format === 'sse';
  if (cue.kind === 'fetch' && cue.format !== 'sse' && cue.format !== 'ndjson') return out;
  const target = sse ? sseData(item) : { schema: item, parse: true };
  if (!target.schema) return out;
  cue.steps.forEach((step, i) => {
    if (step.do !== 'send' || step.text === undefined) return;
    const value = target.parse ? valueOfText(step.text) : step.text;
    const found = checkBody(target.schema!, value, undefined, withPrefix(text, `steps[${i}]`));
    const r = prefixed(found, `steps[${i}]`);
    const asText = value === step.text ? { asText: true as const } : {};
    // `prefixed` drops `path` and `fixed` (WebSocket steps have no use for them); put them back with the step they belong to.
    out.problems.push(
      ...r.problems.map((p, n) => {
        const { path = [], fixed } = found.problems[n]!;
        return { ...p, path: [i, ...path], ...(fixed ? { fixed: { ...fixed, step: i, ...asText } } : {}) };
      }),
    );
    out.skipped.push(...r.skipped);
  });
  return out;
}

/** Each `send` step and `receive` reply of a WebSocket cue against the "Server sends" messages of the channel (AC-13). */
function checkSocketSteps(cue: StreamCue, channel: ApiChannel, text: CheckText): Found {
  const out: Found = { problems: [], skipped: [] };
  const schemas = channel.messages.flatMap((m) => (m.schema ? [m.schema] : []));
  if (schemas.length === 0) return out;
  const one = (t: string | undefined, prefix: string) => {
    if (t === undefined) return;
    const r = prefixed(checkAny(schemas, valueOfText(t), withPrefix(text, prefix)), prefix);
    out.problems.push(...r.problems);
    out.skipped.push(...r.skipped);
  };
  cue.steps.forEach((step, i) => {
    if (step.do === 'send') one(step.text, `steps[${i}]`);
    else if (step.do === 'receive') one(step.reply?.text, `steps[${i}].reply`);
  });
  return out;
}

// --- The check ---

/** EventSource plays a 200; a fetch stream has its status (200 when not set). */
const streamStatus = (cue: StreamCue): number => (cue.kind === 'fetch' ? (cue.status ?? 200) : 200);

const listedFor = listedResponse;

/** Checks a WebSocket mock against the kept channels. */
function checkSocket(mock: MockDef, channels: readonly ApiChannel[], text: CheckText): MockCheck {
  const base = { mockId: mock.id, problems: [] as Problem[], notChecked: [] as NotChecked[] };
  if (urlPath(mock) === undefined) return { ...base, state: 'not-checked' };
  const channel = linkChannel(mock, channels);
  if (!channel) return { ...base, state: 'not-in-api' };
  const cues = mock.sequence?.cues ?? [];
  cues.forEach((cue, index) => {
    if (cue.type !== 'stream' || cue.kind !== 'websocket') return;
    const r = checkSocketSteps(cue, channel, text);
    for (const p of r.problems) base.problems.push({ cue: index, ...p });
    for (const field of r.skipped) base.notChecked.push({ cue: index, field, rule: 'pattern' });
  });
  return { ...base, state: 'checked', endpoint: channel.path };
}

/**
 * Checks one mock. `endpoints` come from `apiEndpoints` (undefined: no OpenAPI file, so HTTP mocks are not checked),
 * `channels` from `apiChannels` (undefined: no AsyncAPI file, so WebSocket mocks are not checked).
 */
export function checkMock(mock: MockDef, endpoints: readonly ApiEndpoint[] | undefined, text: CheckText, channels?: readonly ApiChannel[]): MockCheck {
  const base = { mockId: mock.id, problems: [] as Problem[], notChecked: [] as NotChecked[] };
  if (isSocketMock(mock)) return channels ? checkSocket(mock, channels, text) : { ...base, state: 'not-checked' };
  if (!endpoints || !checkable(mock)) return { ...base, state: 'not-checked' };
  const cues = mock.sequence?.cues ?? [];
  const endpoint = linkMock(mock, endpoints);
  // No response cue: only checked when a stream cue resolves to a stream the file describes (issue 26 AC-2 kept; issue 25 AC-14).
  if (!cues.some((c) => c.type === 'response')) {
    const described = endpoint && cues.some((c) => c.type === 'stream' && !!listedFor(endpoint, streamStatus(c))?.stream?.itemSchema);
    if (!described) return { ...base, state: 'not-checked' };
  }
  if (!endpoint) return { ...base, state: 'not-in-api' };

  const multi = cues.length > 1;
  const problems: Problem[] = [];
  const notChecked: NotChecked[] = [];
  cues.forEach((cue, index) => {
    if (cue.type !== 'response' && cue.type !== 'stream') return;
    const status = cue.type === 'response' ? cue.status : streamStatus(cue);
    const tag = multi && cue.type === 'response' ? { status } : {};
    const listed = listedFor(endpoint, status);
    if (cue.type === 'stream') {
      // Only a stream the file describes (OpenAPI 3.2 `itemSchema`) is checked; its status is not judged (issue 26 AC-4).
      if (!listed?.stream) return;
      const r = checkStreamSteps(cue, listed.stream, text);
      for (const p of r.problems) problems.push({ cue: index, ...p });
      for (const field of r.skipped) notChecked.push({ cue: index, field, rule: 'pattern' });
      return;
    }
    if (!listed) {
      problems.push({ cue: index, ...tag, field: 'status', rule: 'status', message: text.statusNotListed(cue.status, endpoint.responses.map((r) => r.status)) });
      return;
    }
    if (cue.json === undefined || !listed.schema) return;
    const r = checkBody(listed.schema, cue.json, listed.example, text);
    for (const p of r.problems) problems.push({ cue: index, ...tag, ...p });
    for (const field of r.skipped) notChecked.push({ cue: index, ...tag, field, rule: 'pattern' });
  });
  return { mockId: mock.id, state: 'checked', endpoint: `${endpoint.method} ${endpoint.path}`, problems, notChecked };
}

/** Checks every mock. Validators are built once per schema (and kept while the schema objects stay the same). */
export function checkMocks(mocks: readonly MockDef[], endpoints: readonly ApiEndpoint[] | undefined, text: CheckText, channels?: readonly ApiChannel[]): MockCheck[] {
  return mocks.map((m) => checkMock(m, endpoints, text, channels));
}

/** A copy of `json` with `value` put at `path`. */
export function applyFix(json: unknown, fix: Pick<Fix, 'path' | 'value'>): unknown {
  const set = (node: unknown, i: number): unknown => {
    if (i === fix.path.length) return fix.value;
    const key = fix.path[i]!;
    if (Array.isArray(node) && typeof key === 'number') return node.map((x, j) => (j === key ? set(x, i + 1) : x));
    if (isObj(node)) return { ...node, [key]: set(node[String(key)], i + 1) };
    return node;
  };
  return set(json, 0);
}
