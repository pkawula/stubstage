// Sample data from a JSON Schema (issue 27). Seeded, offline, no dependency: the same schema + mode + seed gives the same data.
// Pure: no I/O, no clock, no `Math.random`, no validator (tests check the output with `checkMock`). A separate entry (`@stubstage/core/sample`).

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
const own = (o: Obj, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);
const num = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);

export const MAX_SEED = 4_294_967_295;
export type SampleMode = 'valid' | 'empty' | 'enum' | 'minmax' | 'required';
export type UnfilledReason = 'pattern' | 'depth' | 'range' | 'unique' | 'impossible';
export interface Unfilled {
  /** `body`, `items[0].sku`. */
  path: string;
  reason: UnfilledReason;
}
export interface SampleResult {
  /** False when the schema has nothing for this mode (no nullable field, no enum). `bodies` is empty then. */
  available: boolean;
  /** One body, or several: one per enum value (`enum`), smallest and largest (`minmax`). */
  bodies: unknown[];
  /** Fields that could not be filled with a valid value (the body is still filled). Empty = the bodies are valid. */
  unfilled: Unfilled[];
  /** `enum` mode: the field that was varied, and its values (the bodies are in the same order). */
  field?: string;
  values?: unknown[];
}

const MAX_DEPTH = 8;
const MAX_NODES = 2000;
const MAX_STRING = 10_000;
const MAX_ITEMS = 100;
const MAX_ENUM = 20;
const MAX_PATTERN = 256;
const MAX_UNFILLED = 100;
const HOST = 'sample.stubstage.test';

// --- Random numbers: mulberry32 ---

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

// --- State of one run ---

interface Cfg {
  /** Nullable fields become null. */
  nulls: boolean;
  /** Optional properties are filled too. */
  optional: boolean;
  extreme?: 'min' | 'max';
  override?: { path: string; value: unknown };
}
interface EnumField {
  path: string;
  values: unknown[];
}
interface Ctx {
  cfg: Cfg;
  rnd: () => number;
  budget: number;
  root: unknown;
  path: (string | number)[];
  unfilled: Unfilled[];
  enums: EnumField[];
  nulled: boolean;
  refs: Map<string, number>;
}
const OMIT = Symbol('omit');

const IDENT = /^[A-Za-z_$][\w$-]*$/;
function pathStr(path: readonly (string | number)[]): string {
  if (path.length === 0) return 'body';
  let out = '';
  for (const p of path) out += typeof p === 'number' ? `[${p}]` : out === '' ? p : IDENT.test(p) ? `.${p}` : `[${JSON.stringify(p)}]`;
  return out;
}
function note(ctx: Ctx, reason: UnfilledReason): void {
  const path = pathStr(ctx.path);
  if (ctx.unfilled.length < MAX_UNFILLED && !ctx.unfilled.some((u) => u.path === path && u.reason === reason)) ctx.unfilled.push({ path, reason });
}
const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);
const int = (ctx: Ctx, lo: number, hi: number): number => lo + Math.floor(ctx.rnd() * (hi - lo + 1));
const setKey = (o: Obj, k: string, v: unknown): void => {
  Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true });
};

// --- Reading schemas: references and allOf are merged into one flat schema ---

function lookup(root: unknown, ref: string): unknown {
  if (ref === '#') return root;
  if (!ref.startsWith('#/')) return undefined;
  let node: unknown = root;
  for (const raw of ref.slice(2).split('/')) {
    let key: string;
    try {
      key = decodeURIComponent(raw).replace(/~1/g, '/').replace(/~0/g, '~');
    } catch {
      return undefined;
    }
    if (Array.isArray(node)) node = /^\d+$/.test(key) ? node[Number(key)] : undefined;
    else if (isObj(node)) node = own(node, key);
    else return undefined;
    if (node === undefined) return undefined;
  }
  return node;
}

const typeList = (x: unknown): string[] => (typeof x === 'string' ? [x] : Array.isArray(x) ? x.filter((t): t is string => typeof t === 'string') : []);
const typesOf = (e: Obj): string[] | undefined => (Object.hasOwn(e, 'type') ? typeList(e.type) : undefined);

function mergeTypes(a: string[], b: string[]): string[] {
  const out: string[] = [];
  for (const t of a) if (b.includes(t) || (t === 'integer' && b.includes('number'))) out.push(t);
  for (const t of b) if (t === 'integer' && a.includes('number') && !out.includes(t)) out.push(t);
  return out;
}
const MIN_KEYS = new Set(['minimum', 'exclusiveMinimum', 'minLength', 'minItems', 'minProperties']);
const MAX_KEYS = new Set(['maximum', 'exclusiveMaximum', 'maxLength', 'maxItems', 'maxProperties']);

/** `a` and `b` both apply. Keywords that cannot be combined keep the first one's. */
function merge(a: Obj, b: Obj): Obj {
  const out: Obj = { ...a };
  for (const [k, v] of Object.entries(b)) {
    if (!Object.hasOwn(out, k)) {
      setKey(out, k, v);
      continue;
    }
    const x = out[k];
    if (k === 'type') out.type = mergeTypes(typeList(x), typeList(v));
    else if (k === 'properties' && isObj(x) && isObj(v)) {
      const props: Obj = { ...x };
      for (const [pk, pv] of Object.entries(v)) setKey(props, pk, Object.hasOwn(props, pk) ? { allOf: [props[pk], pv] } : pv);
      out.properties = props;
    } else if (k === 'required' && Array.isArray(x) && Array.isArray(v)) out.required = [...new Set([...x, ...v])];
    else if (k === 'enum' && Array.isArray(x) && Array.isArray(v)) out.enum = x.filter((i) => v.some((j) => same(i, j)));
    else if (MIN_KEYS.has(k) && typeof x === 'number' && typeof v === 'number') out[k] = Math.max(x, v);
    else if (MAX_KEYS.has(k) && typeof x === 'number' && typeof v === 'number') out[k] = Math.min(x, v);
    else if (k === 'multipleOf' && typeof x === 'number' && typeof v === 'number') out.multipleOf = x % v === 0 ? x : v % x === 0 ? v : x * v;
    else if (k === 'uniqueItems') out.uniqueItems = x === true || v === true;
    else if (k === 'additionalProperties') out.additionalProperties = x === false || v === false ? false : x;
    else if (k === 'items' && x !== undefined && v !== undefined) out.items = x === false || v === false ? false : { allOf: [x, v] };
  }
  return out;
}

/** The schema with `$ref` followed and `allOf` merged (false when it cannot match anything). `refs` collects the references followed. */
function flatten(ctx: Ctx, s: unknown, seen: ReadonlySet<string>, refs: string[], hops: number): Obj | false {
  if (s === false) return false;
  if (!isObj(s) || hops > 30) return {};
  const { $ref, allOf, ...rest } = s;
  let out: Obj = rest;
  if (typeof $ref === 'string' && !seen.has($ref)) {
    const target = lookup(ctx.root, $ref);
    if (target !== undefined) {
      refs.push($ref);
      const f = flatten(ctx, target, new Set(seen).add($ref), refs, hops + 1);
      if (f === false) return false;
      out = merge(f, out);
    }
  }
  if (Array.isArray(allOf)) {
    for (const part of allOf) {
      const f = flatten(ctx, part, seen, refs, hops + 1);
      if (f === false) return false;
      out = merge(out, f);
    }
  }
  return out;
}

function inferTypes(e: Obj): string[] | undefined {
  const has = (...keys: string[]) => keys.some((k) => Object.hasOwn(e, k));
  if (has('properties', 'required', 'additionalProperties', 'minProperties', 'maxProperties')) return ['object'];
  if (has('items', 'prefixItems', 'minItems', 'maxItems', 'uniqueItems')) return ['array'];
  if (has('minLength', 'maxLength', 'pattern', 'format')) return ['string'];
  if (has('minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf')) return ['number'];
  return undefined;
}

function canNull(ctx: Ctx, e: Obj, depth: number): boolean {
  if (Object.hasOwn(e, 'const')) return e.const === null;
  if (Array.isArray(e.enum)) return e.enum.includes(null);
  const types = typesOf(e);
  if (types?.includes('null')) return true;
  if (depth > 5) return false;
  for (const k of ['oneOf', 'anyOf']) {
    const list = e[k];
    if (!Array.isArray(list)) continue;
    for (const b of list) {
      const f = flatten(ctx, b, new Set(), [], 0);
      if (f !== false && canNull(ctx, f, depth + 1)) return true;
    }
  }
  return false;
}

// --- A loose "does it fit" test, only to keep oneOf to exactly one branch ---

function fits(ctx: Ctx, s: unknown, v: unknown, depth: number): boolean {
  if (depth > 6) return true;
  const f = flatten(ctx, s, new Set(), [], 0);
  if (f === false) return false;
  if (Object.hasOwn(f, 'const') && !same(f.const, v)) return false;
  if (Array.isArray(f.enum) && !f.enum.some((x) => same(x, v))) return false;
  const types = typesOf(f);
  if (types && !types.some((t) => (t === 'integer' ? Number.isInteger(v) : t === 'number' ? typeof v === 'number' : t === 'null' ? v === null : t === 'object' ? isObj(v) : t === 'array' ? Array.isArray(v) : typeof v === t))) return false;
  if (isObj(v)) {
    const props = isObj(f.properties) ? f.properties : {};
    if (Array.isArray(f.required) && f.required.some((k) => typeof k === 'string' && !Object.hasOwn(v, k))) return false;
    for (const [k, x] of Object.entries(v)) {
      if (Object.hasOwn(props, k)) {
        if (!fits(ctx, props[k], x, depth + 1)) return false;
      } else if (f.additionalProperties === false) return false;
      else if (isObj(f.additionalProperties) && !fits(ctx, f.additionalProperties, x, depth + 1)) return false;
    }
  } else if (Array.isArray(v)) {
    const lo = num(f.minItems);
    const hi = num(f.maxItems);
    if ((lo !== undefined && v.length < lo) || (hi !== undefined && v.length > hi)) return false;
    if (isObj(f.items)) for (const x of v.slice(0, 20)) if (!fits(ctx, f.items, x, depth + 1)) return false;
  } else if (typeof v === 'number') {
    const lo = num(f.minimum);
    const hi = num(f.maximum);
    const xl = num(f.exclusiveMinimum);
    const xh = num(f.exclusiveMaximum);
    if ((lo !== undefined && v < lo) || (hi !== undefined && v > hi) || (xl !== undefined && v <= xl) || (xh !== undefined && v >= xh)) return false;
  } else if (typeof v === 'string') {
    const lo = num(f.minLength);
    const hi = num(f.maxLength);
    if ((lo !== undefined && v.length < lo) || (hi !== undefined && v.length > hi)) return false;
  }
  for (const k of ['oneOf', 'anyOf']) {
    const list = f[k];
    if (Array.isArray(list) && list.length > 0 && !list.some((b) => fits(ctx, b, v, depth + 1))) return false;
  }
  return true;
}

// --- The generator ---

function giveUp(ctx: Ctx, s: unknown, optional: boolean): unknown {
  if (optional) return OMIT;
  const e = flatten(ctx, s, new Set(), [], 0);
  if (e === false) {
    note(ctx, 'impossible');
    return null;
  }
  if (canNull(ctx, e, 0)) return null;
  const types = typesOf(e) ?? inferTypes(e) ?? [];
  if (types.includes('array')) {
    if ((num(e.minItems) ?? 0) > 0) note(ctx, 'depth');
    return [];
  }
  if (types.includes('object')) {
    if (Array.isArray(e.required) && e.required.length > 0) note(ctx, 'depth');
    return {};
  }
  note(ctx, 'depth');
  return null;
}

function gen(ctx: Ctx, s: unknown, depth: number, optional: boolean): unknown {
  if (--ctx.budget < 0 || depth > MAX_DEPTH) return giveUp(ctx, s, optional);
  const refs: string[] = [];
  const e = flatten(ctx, s, new Set(), refs, 0);
  if (e === false) {
    if (optional) return OMIT;
    note(ctx, 'impossible');
    return null;
  }
  // A reference already being expanded twice: optional parts stop here, so a tree schema gives a small tree.
  if (optional && refs.some((r) => (ctx.refs.get(r) ?? 0) >= 2)) return OMIT;
  for (const r of refs) ctx.refs.set(r, (ctx.refs.get(r) ?? 0) + 1);
  try {
    return pick(ctx, e, depth, optional);
  } finally {
    for (const r of refs) ctx.refs.set(r, (ctx.refs.get(r) ?? 1) - 1);
  }
}

function pick(ctx: Ctx, e: Obj, depth: number, optional: boolean): unknown {
  if (ctx.cfg.nulls && canNull(ctx, e, 0)) {
    ctx.nulled = true;
    return null;
  }
  if (Object.hasOwn(e, 'const')) return e.const;
  if (Array.isArray(e.enum)) return genEnum(ctx, e, e.enum);
  for (const k of ['oneOf', 'anyOf'] as const) {
    const list = e[k];
    if (Array.isArray(list) && list.length > 0) return genOf(ctx, e, k, list, depth, optional);
  }
  const types = typesOf(e) ?? inferTypes(e);
  if (types === undefined) return {};
  const real = types.filter((t) => t !== 'null');
  if (real.length === 0) {
    if (types.includes('null')) {
      ctx.nulled = true;
      return null;
    }
    note(ctx, 'impossible');
    return null;
  }
  const t = real.length === 1 ? real[0]! : real[int(ctx, 0, real.length - 1)]!;
  switch (t) {
    case 'object':
      return genObject(ctx, e, depth);
    case 'array':
      return genArray(ctx, e, depth);
    case 'string':
      return genString(ctx, e);
    case 'integer':
      return genNumber(ctx, e, true);
    case 'number':
      return genNumber(ctx, e, false);
    case 'boolean':
      return ctx.rnd() < 0.5;
    default:
      return {};
  }
}

function genEnum(ctx: Ctx, e: Obj, values: unknown[]): unknown {
  const key = pathStr(ctx.path);
  ctx.enums.push({ path: key, values });
  if (values.length === 0) {
    note(ctx, 'impossible');
    return null;
  }
  let pool: unknown[] = values.filter((v) => v !== null);
  if (pool.length === 0) pool = values;
  if (typeof e.pattern === 'string') {
    const pattern = e.pattern;
    const ok = pool.filter((v) => typeof v === 'string' && patternOk(pattern, v));
    if (ok.length > 0) pool = ok;
  }
  const chosen = pool[int(ctx, 0, pool.length - 1)];
  return ctx.cfg.override?.path === key ? ctx.cfg.override.value : chosen;
}

/** oneOf / anyOf: one branch (merged with the keywords next to it). For oneOf, a branch no other branch also fits. */
function genOf(ctx: Ctx, e: Obj, key: 'oneOf' | 'anyOf', list: unknown[], depth: number, optional: boolean): unknown {
  const rest: Obj = { ...e };
  delete rest[key];
  const candidate = (b: unknown): unknown => (Object.keys(rest).length === 0 ? b : { allOf: [rest, b] });
  const nullOnly = (b: unknown): boolean => {
    const f = flatten(ctx, b, new Set(), [], 0);
    return f !== false && (Object.hasOwn(f, 'const') ? f.const === null : (typesOf(f)?.every((t) => t === 'null') ?? false));
  };
  const start = int(ctx, 0, list.length - 1);
  const rotated = list.map((_, k) => (start + k) % list.length);
  const order = [...rotated.filter((i) => !nullOnly(list[i])), ...rotated.filter((i) => nullOnly(list[i]))].slice(0, 4);
  let first: { value: unknown; unfilled: Unfilled[]; enums: EnumField[] } | undefined;
  for (const i of order) {
    const u = ctx.unfilled.length;
    const n = ctx.enums.length;
    const value = gen(ctx, candidate(list[i]), depth + 1, optional);
    const kept = { value, unfilled: ctx.unfilled.splice(u), enums: ctx.enums.splice(n) };
    first ??= kept;
    const accepted = key === 'anyOf' || value === OMIT || list.every((b, j) => j === i || !fits(ctx, b, value, 0));
    if (accepted) {
      ctx.unfilled.push(...kept.unfilled);
      ctx.enums.push(...kept.enums);
      return value;
    }
  }
  ctx.unfilled.push(...first!.unfilled);
  ctx.enums.push(...first!.enums);
  return first!.value;
}

function genObject(ctx: Ctx, e: Obj, depth: number): unknown {
  const props = isObj(e.properties) ? e.properties : {};
  const required = Array.isArray(e.required) ? e.required.filter((k): k is string => typeof k === 'string') : [];
  const keys = [...Object.keys(props), ...required.filter((k) => !Object.hasOwn(props, k))];
  const extra = e.additionalProperties;
  const out: Obj = {};
  for (const k of new Set(keys)) {
    const isRequired = required.includes(k);
    if (!isRequired && !ctx.cfg.optional) continue;
    if (ctx.budget < 0) {
      if (isRequired) note(ctx, 'depth');
      break;
    }
    ctx.path.push(k);
    if (!Object.hasOwn(props, k) && extra === false) note(ctx, 'impossible');
    else {
      const v = gen(ctx, Object.hasOwn(props, k) ? props[k] : isObj(extra) ? extra : {}, depth + 1, !isRequired);
      if (v !== OMIT) setKey(out, k, v);
    }
    ctx.path.pop();
  }
  return out;
}

function genArray(ctx: Ctx, e: Obj, depth: number): unknown {
  const prefix = Array.isArray(e.prefixItems) ? e.prefixItems : [];
  const minDeclared = num(e.minItems);
  const maxDeclared = num(e.maxItems);
  const minI = Math.max(0, minDeclared ?? 0);
  const items = e.items;
  const maxAllowed = Math.min(maxDeclared ?? Infinity, items === false ? prefix.length : Infinity);
  let n: number;
  const lo = Math.max(minI, Math.min(1, maxAllowed), Math.min(prefix.length, maxAllowed));
  const validN = (): number => int(ctx, lo, Math.max(lo, Math.min(maxAllowed, Math.max(lo, 3))));
  if (minI > maxAllowed) {
    note(ctx, 'range');
    n = maxAllowed;
  } else if (ctx.cfg.extreme === 'min' && minDeclared !== undefined) n = minI;
  else if (ctx.cfg.extreme === 'max' && maxDeclared !== undefined) n = Math.min(maxAllowed, MAX_ITEMS);
  else n = validN();
  n = Math.min(n, Math.max(minI, MAX_ITEMS));
  const unique = e.uniqueItems === true;
  const out: unknown[] = [];
  for (let i = 0; i < n; i++) {
    if (ctx.budget < 0) {
      if (i < minI) note(ctx, 'depth');
      break;
    }
    const sub = i < prefix.length ? prefix[i] : items === undefined || items === true ? {} : items;
    let value: unknown = OMIT;
    for (let attempt = 0; attempt < 8; attempt++) {
      const u = ctx.unfilled.length;
      const f = ctx.enums.length;
      ctx.path.push(i);
      value = gen(ctx, sub, depth + 1, i >= minI);
      ctx.path.pop();
      if (value === OMIT || !unique || !out.some((x) => same(x, value))) break;
      ctx.unfilled.splice(u);
      ctx.enums.splice(f);
      if (attempt === 7) {
        if (i < minI) {
          ctx.path.push(i);
          note(ctx, 'unique');
          ctx.path.pop();
        } else value = OMIT;
      }
    }
    if (value === OMIT) break;
    out.push(value);
  }
  return out;
}

// --- Numbers: values on a grid (the multipleOf, or 1 / 0.01) inside the bounds ---

const decimals = (x: number): number => {
  const s = String(x);
  const exp = /e-(\d+)$/.exec(s);
  if (exp) return Number(exp[1]) + (s.split('e')[0]!.split('.')[1]?.length ?? 0);
  return s.split('.')[1]?.length ?? 0;
};
const fix = (x: number, dec: number): number => Number(x.toFixed(Math.min(dec, 15)));

function genNumber(ctx: Ctx, e: Obj, integer: boolean): unknown {
  let lo = num(e.minimum);
  let loEx = false;
  const xl = num(e.exclusiveMinimum);
  if (xl !== undefined && (lo === undefined || xl >= lo)) {
    lo = xl;
    loEx = true;
  }
  let hi = num(e.maximum);
  let hiEx = false;
  const xh = num(e.exclusiveMaximum);
  if (xh !== undefined && (hi === undefined || xh <= hi)) {
    hi = xh;
    hiEx = true;
  }
  const m = num(e.multipleOf);
  let step = integer ? 1 : 0.01;
  if (m !== undefined && m > 0) {
    step = m;
    if (integer && !Number.isInteger(m)) {
      const j = Array.from({ length: 1000 }, (_, i) => i + 1).find((i) => Number.isInteger(fix(i * m, 6)));
      step = j === undefined ? m : fix(j * m, 6);
    }
  }
  const dec = decimals(step);
  const val = (k: number): number => fix(k * step, dec);
  const ceilK = (x: number, excl: boolean): number => {
    let k = Math.round(x / step);
    for (let i = 0; i < 4 && (val(k) < x || (excl && val(k) <= x)); i++) k++;
    for (let i = 0; i < 4 && val(k - 1) >= x && !(excl && val(k - 1) <= x); i++) k--;
    return k;
  };
  const floorK = (x: number, excl: boolean): number => {
    let k = Math.round(x / step);
    for (let i = 0; i < 4 && (val(k) > x || (excl && val(k) >= x)); i++) k--;
    for (let i = 0; i < 4 && val(k + 1) <= x && !(excl && val(k + 1) >= x); i++) k++;
    return k;
  };
  const a = lo ?? (hi !== undefined ? (hi >= 0 ? Math.max(0, hi - 1000) : hi - 1000) : 0);
  const b = hi ?? (lo !== undefined ? lo + 1000 : 1000);
  const kLo = ceilK(a, loEx && lo !== undefined);
  const kHi = floorK(b, hiEx && hi !== undefined);
  if (kLo > kHi) {
    // No grid point inside: a plain bound is still fine without a multipleOf.
    if (m === undefined && !integer && lo !== undefined && !loEx && (hi === undefined || lo <= hi)) return lo;
    note(ctx, 'range');
    return lo ?? hi ?? 0;
  }
  const valid = int(ctx, kLo, kHi);
  const k = ctx.cfg.extreme === 'min' && lo !== undefined ? kLo : ctx.cfg.extreme === 'max' && hi !== undefined ? kHi : valid;
  return val(k);
}

// --- Strings ---

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
const word = (ctx: Ctx, min: number, max: number): string => {
  let s = '';
  for (let i = int(ctx, min, max); i > 0; i--) s += LETTERS[int(ctx, 0, 25)];
  return s;
};
const hex = (ctx: Ctx, n: number): string => {
  let s = '';
  for (let i = 0; i < n; i++) s += int(ctx, 0, 15).toString(16);
  return s;
};
const pad = (n: number): string => String(n).padStart(2, '0');

function formatValue(ctx: Ctx, format: string): string | undefined {
  const date = (): string => `${int(ctx, 2000, 2030)}-${pad(int(ctx, 1, 12))}-${pad(int(ctx, 1, 28))}`;
  const time = (): string => `${pad(int(ctx, 0, 23))}:${pad(int(ctx, 0, 59))}:${pad(int(ctx, 0, 59))}`;
  switch (format) {
    case 'date-time':
      return `${date()}T${time()}Z`;
    case 'date':
      return date();
    case 'time':
      return `${time()}Z`;
    case 'email':
      return `${word(ctx, 4, 8)}@${HOST}`;
    case 'uuid':
      return `${hex(ctx, 8)}-${hex(ctx, 4)}-4${hex(ctx, 3)}-${'89ab'[int(ctx, 0, 3)]}${hex(ctx, 3)}-${hex(ctx, 12)}`;
    case 'uri':
    case 'url':
    case 'uri-reference':
      return `https://${word(ctx, 3, 8)}.${HOST}/${word(ctx, 3, 8)}`;
    case 'hostname':
      return `${word(ctx, 3, 8)}.${HOST}`;
    case 'ipv4':
      return `${int(ctx, 1, 223)}.${int(ctx, 0, 255)}.${int(ctx, 0, 255)}.${int(ctx, 1, 254)}`;
    case 'ipv6':
      return Array.from({ length: 8 }, () => hex(ctx, 4)).join(':');
    case 'duration':
      return `P${int(ctx, 1, 30)}D`;
    default:
      return undefined;
  }
}

function plainString(ctx: Ctx, e: Obj): string {
  const minDeclared = num(e.minLength);
  const maxDeclared = num(e.maxLength);
  const minL = Math.max(0, minDeclared ?? 0);
  const maxL = maxDeclared ?? Infinity;
  const lo = Math.max(minL, Math.min(3, maxL));
  const validL = int(ctx, lo, Math.max(lo, Math.min(maxL, Math.max(lo, 10))));
  let len = validL;
  if (minL > maxL) note(ctx, 'range');
  else if (ctx.cfg.extreme === 'min' && minDeclared !== undefined) len = minL;
  else if (ctx.cfg.extreme === 'max' && maxDeclared !== undefined) len = Math.min(maxL, MAX_STRING);
  len = Math.min(len, Math.max(minL, MAX_STRING));
  let s = '';
  for (let i = 0; i < len; i++) s += LETTERS[int(ctx, 0, 25)];
  return s;
}

function genString(ctx: Ctx, e: Obj): unknown {
  if (typeof e.pattern === 'string') return genPattern(ctx, e, e.pattern);
  if (typeof e.format === 'string') {
    const v = formatValue(ctx, e.format);
    if (v !== undefined) return v;
  }
  return plainString(ctx, e);
}

const lengthOk = (e: Obj, s: string): boolean => s.length >= (num(e.minLength) ?? 0) && s.length <= (num(e.maxLength) ?? Infinity);

/** Tests a given example against a pattern: a check of a candidate, never used to make one. */
function patternOk(pattern: string, s: string): boolean {
  if (pattern.length > MAX_PATTERN) return false;
  try {
    return new RegExp(pattern, 'u').test(s);
  } catch {
    return false;
  }
}

function genPattern(ctx: Ctx, e: Obj, pattern: string): string {
  const given = [...(Array.isArray(e.examples) ? e.examples : []), e.default];
  for (const c of given) if (typeof c === 'string' && lengthOk(e, c) && patternOk(pattern, c)) return c;
  if (pattern.length <= MAX_PATTERN) {
    let ast: RNode | undefined;
    try {
      ast = parseRegex(pattern);
    } catch {
      ast = undefined;
    }
    if (ast) {
      for (let attempt = 0; attempt < 20; attempt++) {
        try {
          const s = emit(ctx, ast, 3 + 2 * attempt);
          if (lengthOk(e, s)) return s;
        } catch {
          break;
        }
      }
    }
  }
  note(ctx, 'pattern');
  return plainString(ctx, e);
}

// --- A small regular expression subset: literals, classes, \d \w \s, quantifiers, groups, alternation, anchors ---

type RNode =
  | { t: 'lit'; c: string }
  | { t: 'set'; r: [number, number][]; neg: boolean }
  | { t: 'seq'; n: RNode[] }
  | { t: 'alt'; n: RNode[] }
  | { t: 'rep'; n: RNode; min: number; max: number };
class Unsupported extends Error {}
const DIGITS: [number, number][] = [[48, 57]];
const WORD: [number, number][] = [[48, 57], [65, 90], [97, 122], [95, 95]];
const SPACE: [number, number][] = [[32, 32]];
const MAX_REPEAT = 1000;
const MAX_OUT = 10_000;

function parseRegex(src: string): RNode {
  let i = 0;
  let nest = 0;
  const bad = (): never => {
    throw new Unsupported();
  };
  const hexNum = (n: number): number => {
    const h = src.slice(i, i + n);
    if (h.length !== n || !/^[0-9a-fA-F]+$/.test(h)) return bad();
    i += n;
    return parseInt(h, 16);
  };
  /** After the backslash. A class escape gives a set, anything else one character. */
  const escape = (inClass: boolean): RNode => {
    const ch = src[i++];
    if (ch === undefined) return bad();
    const set = (r: [number, number][], neg: boolean): RNode => {
      if (neg && inClass) return bad();
      return { t: 'set', r, neg };
    };
    switch (ch) {
      case 'd':
        return set(DIGITS, false);
      case 'D':
        return set(DIGITS, true);
      case 'w':
        return set(WORD, false);
      case 'W':
        return set(WORD, true);
      case 's':
        return set(SPACE, false);
      case 'S':
        return set(SPACE, true);
      case 'n':
        return { t: 'lit', c: '\n' };
      case 't':
        return { t: 'lit', c: '\t' };
      case 'r':
        return { t: 'lit', c: '\r' };
      case 'f':
        return { t: 'lit', c: '\f' };
      case 'v':
        return { t: 'lit', c: '\v' };
      case 'x':
        return { t: 'lit', c: String.fromCharCode(hexNum(2)) };
      case 'u':
        return { t: 'lit', c: String.fromCharCode(hexNum(4)) };
      case '0':
        return /\d/.test(src[i] ?? '') ? bad() : { t: 'lit', c: '\0' };
      default:
        return /[\^$\\.*+?()[\]{}|/-]/.test(ch) ? { t: 'lit', c: ch } : bad();
    }
  };
  const klass = (): RNode => {
    let neg = false;
    if (src[i] === '^') {
      neg = true;
      i++;
    }
    const ranges: [number, number][] = [];
    const one = (): number | RNode => {
      const ch = src[i];
      if (ch === undefined) return bad();
      if (ch === '\\') {
        i++;
        const x = escape(true);
        return x.t === 'lit' ? x.c.codePointAt(0)! : x;
      }
      const cp = src.codePointAt(i)!;
      i += cp > 0xffff ? 2 : 1;
      return cp;
    };
    while (src[i] !== ']') {
      const a = one();
      if (typeof a !== 'number') {
        if (a.t === 'set') ranges.push(...a.r);
        continue;
      }
      if (src[i] === '-' && src[i + 1] !== ']' && i + 1 < src.length) {
        i++;
        const b = one();
        if (typeof b !== 'number' || b < a) return bad();
        ranges.push([a, b]);
      } else ranges.push([a, a]);
    }
    i++;
    if (ranges.length === 0) return bad();
    return { t: 'set', r: ranges, neg };
  };
  const atom = (): RNode | undefined => {
    const c = src[i]!;
    if (c === '^' || c === '$') {
      i++;
      return undefined;
    }
    if (c === '(') {
      i++;
      if (src[i] === '?') {
        if (src.startsWith('?:', i)) i += 2;
        else return bad();
      }
      if (++nest > 20) return bad();
      const n = alt();
      if (src[i] !== ')') return bad();
      i++;
      nest--;
      return n;
    }
    if (c === '[') {
      i++;
      return klass();
    }
    if (c === '.') {
      i++;
      return { t: 'set', r: [], neg: true };
    }
    if (c === '\\') {
      i++;
      return escape(false);
    }
    if ('*+?{}])'.includes(c)) return bad();
    const cp = src.codePointAt(i)!;
    i += cp > 0xffff ? 2 : 1;
    return { t: 'lit', c: String.fromCodePoint(cp) };
  };
  const quant = (n: RNode): RNode => {
    const c = src[i];
    let min: number;
    let max: number;
    if (c === '*') [min, max] = [0, Infinity];
    else if (c === '+') [min, max] = [1, Infinity];
    else if (c === '?') [min, max] = [0, 1];
    else if (c === '{') {
      const m = /^\{(\d+)(,(\d*))?\}/.exec(src.slice(i));
      if (!m) return bad();
      min = Number(m[1]);
      max = m[2] === undefined ? min : m[3] === '' ? Infinity : Number(m[3]);
      if (min > MAX_REPEAT || max < min || (max !== Infinity && max > MAX_REPEAT)) return bad();
      i += m[0].length - 1;
    } else return n;
    i++;
    if (src[i] === '?') i++;
    return { t: 'rep', n, min, max };
  };
  const seq = (): RNode => {
    const items: RNode[] = [];
    while (i < src.length && src[i] !== '|' && src[i] !== ')') {
      const a = atom();
      if (a) items.push(quant(a));
    }
    return { t: 'seq', n: items };
  };
  const alt = (): RNode => {
    const alts = [seq()];
    while (src[i] === '|') {
      i++;
      alts.push(seq());
    }
    return alts.length === 1 ? alts[0]! : { t: 'alt', n: alts };
  };
  const ast = alt();
  if (i < src.length) return bad();
  return ast;
}

const ALNUM = (() => {
  const out: number[] = [];
  for (const [a, b] of WORD.slice(0, 3)) for (let c = a; c <= b; c++) out.push(c);
  return out;
})();

function pickChar(ctx: Ctx, set: Extract<RNode, { t: 'set' }>): string {
  const inSet = (c: number): boolean => set.r.some(([a, b]) => c >= a && c <= b);
  if (!set.neg) {
    const total = set.r.reduce((n, [a, b]) => n + (b - a + 1), 0);
    let idx = int(ctx, 0, total - 1);
    for (const [a, b] of set.r) {
      if (idx <= b - a) return String.fromCodePoint(a + idx);
      idx -= b - a + 1;
    }
  }
  let pool = ALNUM.filter((c) => !inSet(c));
  if (pool.length === 0) pool = Array.from({ length: 95 }, (_, k) => k + 32).filter((c) => !inSet(c));
  if (pool.length === 0) throw new Unsupported();
  return String.fromCodePoint(pool[int(ctx, 0, pool.length - 1)]!);
}

/** A string the pattern matches. `extra` is how many repeats an open quantifier may add. */
function emit(ctx: Ctx, node: RNode, extra: number): string {
  let out = '';
  let steps = 0;
  const go = (n: RNode): void => {
    if (++steps > 100_000 || out.length > MAX_OUT) throw new Unsupported();
    switch (n.t) {
      case 'lit':
        out += n.c;
        break;
      case 'set':
        out += pickChar(ctx, n);
        break;
      case 'seq':
        for (const x of n.n) go(x);
        break;
      case 'alt':
        go(n.n[int(ctx, 0, n.n.length - 1)]!);
        break;
      case 'rep': {
        const count = int(ctx, n.min, Math.min(n.max, n.min + extra));
        for (let k = 0; k < count; k++) go(n.n);
        break;
      }
    }
  };
  go(node);
  return out;
}

// --- Entry ---

function run(schema: unknown, cfg: Cfg, seed: number): Ctx & { value: unknown } {
  const ctx: Ctx = { cfg, rnd: mulberry32(seed), budget: MAX_NODES, root: schema, path: [], unfilled: [], enums: [], nulled: false, refs: new Map() };
  const v = gen(ctx, schema, 0, false);
  return Object.assign(ctx, { value: v === OMIT ? null : v });
}

function joinUnfilled(...lists: Unfilled[][]): Unfilled[] {
  const out: Unfilled[] = [];
  for (const u of lists.flat()) if (out.length < MAX_UNFILLED && !out.some((x) => x.path === u.path && x.reason === u.reason)) out.push(u);
  return out;
}

/** Sample bodies for `schema` (a JSON Schema 2020-12 as kept from an API file, with `$defs`). `seed` is an integer 0..2^32-1. Never throws. */
export function sample(schema: unknown, mode: SampleMode, seed = 1): SampleResult {
  const s = Number.isFinite(seed) ? Math.min(MAX_SEED, Math.max(0, Math.floor(seed))) : 0;
  const none: SampleResult = { available: false, bodies: [], unfilled: [] };
  try {
    const base: Cfg = { nulls: false, optional: true };
    switch (mode) {
      case 'valid':
      case 'required': {
        const r = run(schema, { ...base, optional: mode === 'valid' }, s);
        return { available: true, bodies: [r.value], unfilled: r.unfilled };
      }
      case 'empty': {
        const r = run(schema, { ...base, nulls: true }, s);
        return r.nulled ? { available: true, bodies: [r.value], unfilled: r.unfilled } : none;
      }
      case 'minmax': {
        const lo = run(schema, { ...base, extreme: 'min' }, s);
        const hi = run(schema, { ...base, extreme: 'max' }, s);
        // No bound anywhere (or bounds that meet): both bodies are the same, so the mode has nothing to show.
        if (JSON.stringify(lo.value) === JSON.stringify(hi.value)) return none;
        return { available: true, bodies: [lo.value, hi.value], unfilled: joinUnfilled(lo.unfilled, hi.unfilled) };
      }
      case 'enum': {
        const first = run(schema, base, s);
        const field = first.enums[0];
        if (!field || field.values.length === 0) return none;
        const values = field.values.slice(0, MAX_ENUM);
        const runs = values.map((value) => run(schema, { ...base, override: { path: field.path, value } }, s));
        return { available: true, bodies: runs.map((r) => r.value), unfilled: joinUnfilled(first.unfilled, ...runs.map((r) => r.unfilled)), field: field.path, values };
      }
    }
  } catch {
    return { available: false, bodies: [], unfilled: [{ path: 'body', reason: 'impossible' }] };
  }
}
