import type { ApiChannel, ApiEndpoint } from './check';
import { linkChannel, linkMock, listedResponse } from './link';
import type { CueDef, MockDef } from './format';
import { MAX_DEPTH } from './json-text';
import { SENSITIVE } from './log';

// What is sent to an AI for one mock (issue 33). A separate entry (`@stubstage/core/ai-payload`): only the side panel imports it,
// never the page script or the bridge. Pure: no extension APIs, no DOM.
// Allow-list: the payload is built from method, path, cue types and statuses and body shapes only. Headers, cookies, query,
// login details, fragment, redirect and replaceUrl are never read into it; they are only counted in `removed`.

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);

export type Prim = string | number | boolean | null;
/** A body: its JSON root type, or `text` / `binary` when it is not JSON. Field paths (`user.email`, `items[].sku`, `[]`) map to JSON types. */
export interface AiBody {
  body?: string;
  fields?: Record<string, string>;
  /** Only when "Also send example values from this mock" is on. */
  examples?: Record<string, Prim>;
}
export interface AiStep extends AiBody {
  do: string;
  event?: string;
  ms?: number;
  code?: number;
}
export interface AiCue extends AiBody {
  type: CueDef['type'];
  kind?: string;
  status?: number;
  bytes?: number;
  format?: string;
  end?: string;
  real?: boolean;
  steps?: AiStep[];
}
/** What leaves the computer. Never the mock name or id. */
export interface AiPayload {
  method: string;
  path: string;
  cues: AiCue[];
}
/** One field of the preview list. `chosen`: the user left out this path itself; `leftOut`: it or a parent is left out. */
export interface AiField {
  path: string;
  type: string;
  leftOut: boolean;
  chosen: boolean;
}
/** What was removed, by kind: headers, cookies, values that look like tokens, and other parts (query, login details, fragment, redirects). */
export interface RemovedBy {
  headers: number;
  cookies: number;
  tokens: number;
  other: number;
}
export interface AiBuild {
  payload: AiPayload;
  /** The payload as sent: stable key order. */
  text: string;
  /** Items taken out (headers, cookies, query and login parts, token-like values): beside the payload, not in it. */
  removed: number;
  /** `removed` split by kind (they add up to `removed`). */
  removedBy: RemovedBy;
  /** Left-out paths that are fields of this payload. */
  leftOut: number;
  fields: AiField[];
  tokenEstimate: number;
}
/** The mock and, when one fits, the kept API file's endpoints and channels. */
export interface AiSource {
  mock: MockDef;
  endpoints?: readonly ApiEndpoint[];
  channels?: readonly ApiChannel[];
}
export interface AiOptions {
  examples: boolean;
  leftOut: readonly string[];
}

// --- Token-like ---

const RUN = /[A-Za-z0-9_\-+/=.]{20,}/g;
const PREFIX = /(?:^|[^A-Za-z0-9])(?:sk-|ghp_|xox|AKIA)/;
const BEARER = /\bbearer\s+\S/i;
const JWT = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/;

/** A JWT, `Bearer …`, a known key prefix, or 20+ characters of `[A-Za-z0-9_\-+/=.]` with both letters and digits, anywhere in `s`. */
export function isTokenLike(s: string): boolean {
  if (BEARER.test(s) || JWT.test(s) || PREFIX.test(s)) return true;
  for (const m of s.matchAll(RUN)) if (/[A-Za-z]/.test(m[0]) && /\d/.test(m[0])) return true;
  return false;
}

// --- Text ---

const sorted = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(sorted);
  if (!isObj(v)) return v;
  const out: Obj = {};
  for (const k of Object.keys(v).sort()) out[k] = sorted(v[k]);
  return out;
};
/** JSON with keys sorted at every level, two-space indent. */
export const stableJson = (v: unknown): string => JSON.stringify(sorted(v), null, 2);
/** About one token per 4 bytes of UTF-8. */
export const tokenEstimate = (text: string): number => Math.ceil(new TextEncoder().encode(text).length / 4);

// --- Shapes ---

const CUT = '…';
type Shape = Map<string, Set<string>>;
type Values = Map<string, Prim[]>;
interface Ctx {
  removed: number;
  by: RemovedBy;
}
const drop = (ctx: Ctx, kind: keyof RemovedBy, n = 1): void => {
  ctx.removed += n;
  ctx.by[kind] += n;
};
/** Header names of a record or of header changes: cookies (`cookie`, `set-cookie`) counted apart from other headers. */
const dropHeaders = (ctx: Ctx, names: readonly string[] | undefined): void => {
  for (const n of names ?? []) drop(ctx, /^(?:set-)?cookie$/i.test(n) ? 'cookies' : 'headers');
};

const typeOf = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'object' ? 'object' : typeof v);
const join = (path: string, key: string): string => (path === '' ? key : `${path}.${key}`);
const add = (shape: Shape, path: string, type: string) => {
  const have = shape.get(path);
  if (have) have.add(type);
  else shape.set(path, new Set([type]));
};
/** A key as sent: token-like keys are `{key}` and count. */
const keyName = (key: string, ctx: Ctx | undefined): string => {
  if (!isTokenLike(key)) return key;
  if (ctx) drop(ctx, 'tokens');
  return '{key}';
};

/** Field paths and types of a JSON value; `values` collects leaf values per path. `ctx` given: token-like keys count. */
function walkValue(v: unknown, path: string, depth: number, shape: Shape, values: Values | undefined, ctx: Ctx | undefined): void {
  if (Array.isArray(v)) {
    const child = `${path}[]`;
    if (depth + 1 > MAX_DEPTH) return void (v.length > 0 && add(shape, child, CUT));
    for (const item of v) {
      add(shape, child, typeOf(item));
      walkValue(item, child, depth + 1, shape, values, ctx);
    }
    return;
  }
  if (isObj(v)) {
    for (const key of Object.keys(v)) {
      const child = join(path, keyName(key, ctx));
      if (depth + 1 > MAX_DEPTH) {
        add(shape, child, CUT);
        continue;
      }
      add(shape, child, typeOf(v[key]));
      walkValue(v[key], child, depth + 1, shape, values, ctx);
    }
    return;
  }
  if (values && path !== '') {
    const list = values.get(path);
    if (list) list.push(v as Prim);
    else values.set(path, [v as Prim]);
  }
}

const TYPES = new Set(['string', 'number', 'integer', 'boolean', 'null', 'object', 'array']);
const jsonType = (t: string): string => (t === 'integer' ? 'number' : t);

/** The types a schema allows, never its values: `type`, else inferred from properties / items / enum / const. */
function schemaTypes(s: Obj): string[] {
  const t = s.type;
  if (typeof t === 'string' && TYPES.has(t)) return [jsonType(t)];
  if (Array.isArray(t)) return [...new Set(t.filter((x): x is string => typeof x === 'string' && TYPES.has(x)).map(jsonType))];
  if (isObj(s.properties) || isObj(s.additionalProperties)) return ['object'];
  if (s.items !== undefined || Array.isArray(s.prefixItems)) return ['array'];
  const vals = Array.isArray(s.enum) ? s.enum : 'const' in s ? [s.const] : [];
  return [...new Set(vals.map(typeOf))];
}

/** Field paths and types of a schema. `$ref`s to `#/$defs/x` are followed; a schema that refers to itself stops there. */
function walkSchema(root: Obj, node: unknown, path: string, depth: number, shape: Shape, stack: readonly string[], ctx: Ctx): string[] {
  if (!isObj(node)) return [];
  let s = node;
  let refs = stack;
  const ref = s.$ref;
  if (typeof ref === 'string') {
    if (refs.includes(ref)) return schemaTypes(s).length > 0 ? schemaTypes(s) : ['object'];
    const m = /^#\/\$defs\/(.+)$/.exec(ref);
    const target = m && isObj(root.$defs) ? (root.$defs as Obj)[m[1]!.replace(/~1/g, '/').replace(/~0/g, '~')] : undefined;
    if (!isObj(target)) return [];
    refs = [...refs, ref];
    s = target;
  }
  const types = new Set(schemaTypes(s));
  const child = (sub: unknown, at: string) => {
    if (depth + 1 > MAX_DEPTH) return void add(shape, at, CUT);
    const t = walkSchema(root, sub, at, depth + 1, shape, refs, ctx);
    for (const x of t.length > 0 ? t : ['any']) add(shape, at, x);
  };
  if (isObj(s.properties)) for (const key of Object.keys(s.properties)) child(s.properties[key], join(path, keyName(key, ctx)));
  if (isObj(s.additionalProperties)) child(s.additionalProperties, join(path, '{key}'));
  if (isObj(s.items)) child(s.items, `${path}[]`);
  if (Array.isArray(s.prefixItems)) for (const sub of s.prefixItems) child(sub, `${path}[]`);
  for (const list of ['allOf', 'anyOf', 'oneOf'] as const) {
    const subs = s[list];
    if (Array.isArray(subs)) for (const sub of subs) for (const t of walkSchema(root, sub, path, depth, shape, refs, ctx)) types.add(t);
  }
  return [...types];
}

/** Left out: the path itself or one of its parents is in the list. */
const isLeftOut = (path: string, list: readonly string[]): boolean => list.some((l) => path === l || path.startsWith(`${l}.`) || path.startsWith(`${l}[]`));

interface Run {
  options: AiOptions;
  ctx: Ctx;
  /** Every field path seen (before leave-out), for the field list. */
  all: Shape;
}

/** 13-19 digits (card, account, phone-like numbers); spaces, dashes, brackets and `+` allowed in strings. */
const LONG_DIGITS = /^\d{13,19}$/;
const longDigits = (v: Prim): boolean =>
  typeof v === 'number' ? Number.isInteger(v) && LONG_DIGITS.test(String(Math.abs(v))) : typeof v === 'string' && LONG_DIGITS.test(v.replace(/[\s()+-]/g, ''));
/** A value that must not go as an example: token-like, 13-19 digits, or under a name like `SENSITIVE`. */
const hidden = (path: string, v: Prim): boolean => SENSITIVE.test(path) || longDigits(v) || (typeof v === 'string' && isTokenLike(v));

/** The body part of a cue or step. `schema`: the kept API schema for it, when one fits. */
function bodyOf(raw: { json?: unknown; text?: string; base64?: string }, schema: Obj | undefined, run: Run): AiBody {
  let value: unknown;
  if (raw.json !== undefined) value = raw.json;
  else if (raw.text !== undefined) {
    try {
      value = JSON.parse(raw.text);
    } catch {
      return { body: 'text' };
    }
  } else if (raw.base64 !== undefined) return { body: 'binary' };
  else return {};
  const shape: Shape = new Map();
  let root: string;
  try {
    if (schema) {
      const t = walkSchema(schema, schema, '', 0, shape, [], run.ctx);
      root = t.length > 0 ? t.sort().join('|') : typeOf(value);
    } else {
      walkValue(value, '', 0, shape, undefined, run.ctx);
      root = typeOf(value);
    }
  } catch {
    return { body: 'text' };
  }
  const out: AiBody = { body: root };
  const fields: Record<string, string> = {};
  for (const [path, types] of shape) {
    const type = [...types].sort().join('|');
    for (const t of types) add(run.all, path, t);
    if (!isLeftOut(path, run.options.leftOut)) fields[path] = type;
  }
  if (Object.keys(fields).length > 0) out.fields = fields;
  if (run.options.examples) {
    const values: Values = new Map();
    walkValue(value, '', 0, new Map(), values, undefined);
    const examples: Record<string, Prim> = {};
    for (const path of Object.keys(fields).sort()) {
      for (const v of values.get(path) ?? []) {
        if (hidden(path, v)) { drop(run.ctx, 'tokens'); continue; }
        if (!(path in examples)) examples[path] = v;
      }
    }
    if (Object.keys(examples).length > 0) out.examples = examples;
  }
  return out;
}

const count = (o: object | undefined): number => (o ? Object.keys(o).length : 0);

const EVENT = /^[A-Za-z][\w.:-]{0,39}$/;

function stepsOf(cue: Extract<CueDef, { type: 'stream' }>, schema: Obj | undefined, run: Run): AiStep[] {
  return cue.steps.map((step): AiStep => {
    switch (step.do) {
      case 'send': {
        const out: AiStep = { do: 'send', ...bodyOf(step, schema, run) };
        if (step.event !== undefined) {
          if (EVENT.test(step.event) && !isTokenLike(step.event)) out.event = step.event;
          else drop(run.ctx, 'tokens');
        }
        return out;
      }
      case 'receive':
        return { do: 'receive', ...(step.reply ? bodyOf(step.reply, schema, run) : {}) };
      case 'wait':
        return { do: 'wait', ms: step.ms };
      case 'close':
        return step.code !== undefined ? { do: 'close', code: step.code } : { do: 'close' };
      case 'reconnect':
        return step.ms !== undefined ? { do: 'reconnect', ms: step.ms } : { do: 'reconnect' };
      default:
        return { do: step.do };
    }
  });
}

/** Merges the message schemas of a channel into one schema (fields of any message). */
const anyOf = (schemas: Obj[]): Obj | undefined => (schemas.length === 0 ? undefined : schemas.length === 1 ? schemas[0] : { anyOf: schemas, $defs: Object.assign({}, ...schemas.map((s) => (isObj(s.$defs) ? s.$defs : {}))) });

/** The schema of an SSE event's `data`: its `contentSchema`, else the `data` schema (with the item's `$defs`); an item without a `data` field as before. */
function sseDataSchema(item: Obj): Obj {
  const data = isObj(item.properties) ? item.properties.data : undefined;
  if (!isObj(data)) return item;
  const defs = isObj(item.$defs) ? { $defs: item.$defs } : {};
  return isObj(data.contentSchema) ? { ...data.contentSchema, ...defs } : { ...data, ...defs };
}

function cueOf(cue: CueDef, source: AiSource, endpoint: ApiEndpoint | undefined, run: Run): AiCue {
  switch (cue.type) {
    case 'response': {
      dropHeaders(run.ctx, cue.headers && Object.keys(cue.headers));
      const schema = endpoint ? listedResponse(endpoint, cue.status)?.schema : undefined;
      return { type: 'response', status: cue.status, ...bodyOf(cue, schema, run) };
    }
    case 'fault': {
      if (cue.kind !== 'cut-body') return { type: 'fault', kind: cue.kind };
      dropHeaders(run.ctx, cue.headers && Object.keys(cue.headers));
      const out: AiCue = { type: 'fault', kind: cue.kind, bytes: cue.bytes };
      if (cue.status !== undefined) out.status = cue.status;
      const schema = endpoint ? listedResponse(endpoint, cue.status ?? 200)?.schema : undefined;
      return { ...out, ...bodyOf(cue, schema, run) };
    }
    case 'stream': {
      const out: AiCue = { type: 'stream', kind: cue.kind, end: cue.end };
      let schema: Obj | undefined;
      if (cue.kind === 'fetch') {
        dropHeaders(run.ctx, cue.headers && Object.keys(cue.headers));
        if (cue.status !== undefined) out.status = cue.status;
        if (cue.format !== undefined) out.format = cue.format;
      }
      if (cue.kind === 'websocket') {
        if (cue.real) out.real = true;
        const channel = source.channels ? linkChannel(source.mock, source.channels) : undefined;
        schema = channel ? anyOf(channel.messages.flatMap((m) => (m.schema ? [m.schema] : []))) : undefined;
      } else if (endpoint) {
        const item = listedResponse(endpoint, cue.kind === 'fetch' ? (cue.status ?? 200) : 200)?.stream?.itemSchema;
        // SSE: a step's text is the event's `data` (as the check reads it), so its fields are those of `data`, not of the event.
        schema = item && (cue.kind === 'eventsource' || cue.format === 'sse') ? sseDataSchema(item) : item;
      }
      out.steps = stepsOf(cue, schema, run);
      return out;
    }
    default:
      return { type: cue.type };
  }
}

const METHOD = /^[A-Za-z][A-Za-z-]{0,19}$/;
const EMAIL = /[^\s@/]+@[^\s@/]+\.[^\s@/]+/;

/** The path of the mock's address: no scheme, host, login details, query or fragment (each counts); token-like and email-like segments are `{param}`. */
function pathOf(mock: MockDef, ctx: Ctx): string {
  const url = mock.match.url;
  if (!url) return '*';
  if (url.type === 'regex') return '(regex)';
  let s = url.value;
  const hash = s.indexOf('#');
  if (hash !== -1) {
    if (hash < s.length - 1) drop(ctx, 'other');
    s = s.slice(0, hash);
  }
  const q = s.indexOf('?');
  if (q !== -1) {
    drop(
      ctx,
      'other',
      s
        .slice(q + 1)
        .split('&')
        .filter((p) => p !== '').length,
    );
    s = s.slice(0, q);
  }
  // Scheme (`https://`, `*://`) or `//`: everything up to the next `/` is the host. No scheme and not starting with `/`
  // (`contains` / `wildcard` values like `user:pw@host/v1`, `*.host/api`): the same, up to the first `/`.
  const scheme = /^(?:[A-Za-z][A-Za-z0-9+.-]*|\*)?:\/\//.exec(s) ?? (s.startsWith('//') ? ['//'] : null);
  if (scheme || !s.startsWith('/')) {
    const rest = scheme ? s.slice(scheme[0].length) : s;
    const slash = rest.indexOf('/');
    const authority = slash === -1 ? rest : rest.slice(0, slash);
    // Scheme-less with no `/`: a host only when it looks like one (`.`, `:` port, `@` login); `orders`, `*` stay.
    if (scheme || slash !== -1 || /[.:@]/.test(authority)) {
      if (authority.includes('@')) drop(ctx, 'other');
      s = slash !== -1 ? rest.slice(slash) : scheme ? '/' : '*';
    }
  }
  return s
    .split('/')
    .map((seg) => {
      let plain = seg;
      try {
        plain = decodeURIComponent(seg);
      } catch {
        // tested as written
      }
      if (!isTokenLike(seg) && !isTokenLike(plain) && !EMAIL.test(plain)) return seg;
      drop(ctx, isTokenLike(seg) || isTokenLike(plain) ? 'tokens' : 'other');
      return '{param}';
    })
    .join('/');
}

/** Everything the mock has that is never sent, counted (AC-3). */
function countOthers(mock: MockDef, ctx: Ctx): void {
  dropHeaders(ctx, mock.match.headers && Object.keys(mock.match.headers));
  drop(ctx, 'other', count(mock.match.query));
  const req = mock.request;
  if (req) {
    dropHeaders(ctx, req.headers?.map((h) => h.name));
    drop(ctx, 'other', count(req.query?.set));
    if (req.redirect !== undefined) drop(ctx, 'other');
    if (req.replaceUrl !== undefined) drop(ctx, 'other');
  }
  dropHeaders(ctx, mock.response?.headers?.map((h) => h.name));
}

/** The payload for one mock, its text, what was removed and left out, and the token estimate. Never throws on a valid mock. */
export function buildAiPayload(source: AiSource, options: AiOptions): AiBuild {
  const ctx: Ctx = { removed: 0, by: { headers: 0, cookies: 0, tokens: 0, other: 0 } };
  const run: Run = { options, ctx, all: new Map() };
  const { mock } = source;
  const methods: string[] = [];
  for (const m of mock.match.methods ?? []) {
    if (METHOD.test(m)) methods.push(m.toUpperCase());
    else drop(ctx, 'other');
  }
  const path = pathOf(mock, ctx);
  countOthers(mock, ctx);
  const endpoint = source.endpoints ? linkMock(mock, source.endpoints) : undefined;
  const cues = (mock.sequence?.cues ?? []).map((c) => cueOf(c, source, endpoint, run));
  const payload: AiPayload = { method: methods.length > 0 ? [...new Set(methods)].join(', ') : 'ANY', path, cues };
  const text = stableJson(payload);
  const fields: AiField[] = [...run.all.keys()].sort().map((p) => ({ path: p, type: [...run.all.get(p)!].sort().join('|'), leftOut: isLeftOut(p, options.leftOut), chosen: options.leftOut.includes(p) }));
  const leftOut = new Set(options.leftOut.filter((l) => run.all.has(l))).size;
  return { payload, text, removed: ctx.removed, removedBy: ctx.by, leftOut, fields, tokenEstimate: tokenEstimate(text) };
}
