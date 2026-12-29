import type { CueDef } from './format';
import { MAX_ERRORS } from './load';
import { problem, type LoadError, type PlainCode, type ProblemCode, type ProblemParams } from './problem';
import { MAX_DEPTH, jsonParseError } from './json-text';
import { isSensitiveHeader } from './network';
import { bodyOperationName, JWT_PATTERN } from './operation';
import { sitePageUrl, siteHost } from './site-url';

// Reads a HAR 1.2 file (Chrome, Firefox) into requests grouped by method + path (+ GraphQL operation). Secrets are removed here, while reading,
// so the UI and the mocks only ever see the cleaned calls. The originals of keepable removals stay in `call.restore`.
// Pure: takes text, no network, no extension APIs, no timers. #28 calls it on pasted text.

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
const own = (o: Obj, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);
const str = (x: unknown): string | undefined => (typeof x === 'string' ? x : undefined);

export const MAX_HAR_BYTES = 100 * 1024 * 1024;
/** What a removed secret becomes. */
export const REMOVED = '[removed]';

/** True when a file of this many bytes is too big. Lets a page refuse before reading the file. */
export const harTooBig = (bytes: number) => bytes > MAX_HAR_BYTES;

export type HarBody = { json: unknown } | { text: string } | { base64: string };

/** One secret removed from a group's calls, listed once per group. */
export interface HarRemoval {
  /** Unique in the group: `where: name`. */
  id: string;
  /** Header name, JSON key, or `JWT`. */
  name: string;
  /** `request header`, `request path`, `response header`, `response body` or `response body at <path>`. */
  where: string;
  /** False for request headers: they are never stored, so there is nothing to put back. */
  canKeep: boolean;
}

/** The original of a removed item, used only when the user keeps it. Never shown. */
export type HarRestore =
  /** One per `set-cookie` line; a mock holds one value per header, so the last kept line wins. */
  | { id: string; kind: 'header'; name: string; value: string }
  /** A value in the JSON body (for a text or base64 body: in the JSON it holds). */
  | { id: string; kind: 'json'; path: (string | number)[]; value: unknown }
  /** The value of the `index`th `name=value` pair of a form-encoded text or base64 body. */
  | { id: string; kind: 'form'; index: number; name: string; value: string }
  /** The whole body. With `all`, only when every id in it is kept (one item must not bring back another). */
  | { id: string; kind: 'body'; body: HarBody; all?: string[] }
  /** The whole `index`th step of a stream, only when every id in `all` is kept. */
  | { id: string; kind: 'step'; index: number; step: HarStep; all: string[] };

export type HarStep = Extract<CueDef, { type: 'stream' }>['steps'][number];

/** A recorded stream: fetch body chunks, EventSource events or socket messages, with the measured waits. */
export interface HarStream {
  kind: 'fetch' | 'eventsource' | 'websocket';
  /** Kind fetch only. */
  format?: 'sse' | 'ndjson' | 'plain';
  /** Cleaned like a body. */
  steps: HarStep[];
  end: 'close' | 'error' | 'never';
  /** True when the stream went over its cap and later steps are not kept. */
  cut?: true;
}

export interface HarCall {
  startedDateTime: string;
  /** 0 for a call that failed (no response). */
  status: number;
  statusText: string;
  /** Lowercase names. Secrets and transport headers removed. */
  headers: Record<string, string>;
  /** Without parameters, lowercase. Empty when unknown. */
  mimeType: string;
  body?: HarBody;
  /** True when the response had a body the file does not hold ("body not in file"). */
  bodyMissing: boolean;
  /** No response: replayed as a network error. */
  failed: boolean;
  /** Ids of the group's `removed` items found in this call. */
  removed: string[];
  restore: HarRestore[];
  /** Recorded only: the body went over its cap and only its start is kept. `size`: original bytes, when known. */
  cut?: { size?: number };
  /** Recorded only: a streamed response; it has no `body`. */
  stream?: HarStream;
}

export interface HarGroup {
  /** `METHOD path`, plus ` Operation` with an operation name; unique in the file. */
  id: string;
  method: string;
  /** Path only: no origin, query or fragment. */
  path: string;
  /** GraphQL operation of every call of the group (#227). */
  operationName?: string;
  /** In `startedDateTime` order. Never empty. */
  calls: HarCall[];
  removed: HarRemoval[];
  /** 1xx and 304 calls left out. */
  dropped: number;
}

export interface HarFile {
  creator: { name: string; version: string };
  /** `Chrome`, `Firefox`, … when known. */
  browser?: string;
  /** The site the file was made on, as `scheme://host` (no port, path or query): the first page title that is an http(s) URL, else the Referer/Origin of the earliest request (#150). */
  origin?: string;
  groups: HarGroup[];
  /** Number of entries in the file. */
  entries: number;
  /** Entries without a valid http(s) URL, method or status. */
  skipped: number;
  /** 1xx and 304 calls left out, in all groups (also groups not offered). */
  dropped: number;
}

export type HarResult = { ok: true; file: HarFile } | { ok: false; errors: LoadError[] };
export interface HarReadOptions {
  /** Called with entries done and the total, at most about 100 times plus the start. */
  onProgress?: (done: number, total: number) => void;
}

function fail<C extends PlainCode>(code: C): { ok: false; errors: LoadError[] };
function fail<C extends ProblemCode>(code: C, params: ProblemParams[C]): { ok: false; errors: LoadError[] };
function fail(code: ProblemCode, params: object = {}): { ok: false; errors: LoadError[] } {
  return { ok: false, errors: [{ path: '(file)', code, params } as LoadError] };
}

/** `__proto__` keys and nesting over MAX_DEPTH, with a stack of its own so deep data cannot overflow the call stack. */
function shapeErrors(root: unknown, max: number): LoadError[] {
  const errors: LoadError[] = [];
  const work: [unknown, string, number][] = [[root, '', 0]];
  while (work.length > 0) {
    const [x, at, depth] = work.pop()!;
    if (typeof x !== 'object' || x === null) continue;
    if (depth > max) return [problem(at || '(file)', 'TOO_DEEP')];
    if (Array.isArray(x)) x.forEach((item, i) => work.push([item, `${at}[${i}]`, depth + 1]));
    else
      for (const k of Object.keys(x)) {
        const path = at === '' ? k : `${at}.${k}`;
        if (k === '__proto__') {
          errors.push(problem(path, 'PROTO_KEY'));
          if (errors.length >= MAX_ERRORS) return errors;
        }
        work.push([(x as Obj)[k], path, depth + 1]);
      }
  }
  return errors;
}

// --- Secrets ---

/** JSON keys and header names that hold secrets. `auth` but not `author`. */
export const SECRET_KEY = /token|secret|passw(?:or)?d|pwd|api[-_ ]?key|private[-_ ]?key|credential|session|auth(?!or)|cookie|csrf|xsrf|signature/i;
/**
 * Query or fragment parameters in header values (`location`, `link`, …) that hold secrets: OAuth codes and tokens.
 * The value runs to the next `&`, `#`, `>` (end of a `<url>` in `link`) or the end, so `token=a,b` or `token=a;b` is removed whole.
 */
export const URL_PARAM = /([?&#])([^=&#\s"'<>,;]+)=([^&#>]+)/g;
export const isSecretParam = (name: string) => SECRET_KEY.test(name) || /^(code|otp)$/i.test(name);
const JWT = new RegExp(JWT_PATTERN, 'g');
const hasJwt = (s: string) => s.search(JWT) >= 0;
const REQUEST_SECRETS = ['cookie', 'authorization', 'proxy-authorization'];
/** A JWT in the path would reach the mock name and URL: its segment becomes a `:jwt` param that matches any token. */
export const maskPath = (pathname: string): string =>
  pathname
    .split('/')
    .map((s) => (hasJwt(s) ? ':jwt' : s))
    .join('/');
/** The body is already decoded in the file: these would be wrong in a mock. */
const TRANSPORT = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'connection']);
/** Set per response (time, request ids, traces, CDN cache state): a mock would replay stale values. Dropped silently. */
const VOLATILE = new Set([
  'date', 'age', 'cf-ray', 'cf-cache-status', 'report-to', 'nel', 'alt-svc', 'server-timing', 'x-request-id', 'x-correlation-id', 'x-amzn-requestid', 'x-amzn-trace-id', 'x-amz-request-id',
  'x-amz-id-2', 'x-amz-cf-id', 'x-amz-cf-pop', 'x-cache', 'x-served-by', 'x-timer', 'via', 'traceparent', 'tracestate', 'x-cloud-trace-context', 'x-vercel-id', 'x-vercel-cache', 'x-runtime',
]);
const TOKEN = /^[!#$%&'*+.^_`|~0-9a-z-]+$/;

const pathText = (path: (string | number)[]) => path.reduce<string>((out, k) => (typeof k === 'number' ? `${out}[${k}]` : out ? `${out}.${k}` : k), '');

/** Collects the removals of one call. */
class Removals {
  list: HarRemoval[] = [];
  restore: HarRestore[] = [];
  /** Every removal, also repeats of a listed one. */
  count = 0;
  add(name: string, where: string, canKeep: boolean, restore?: (id: string) => HarRestore): void {
    this.count++;
    const id = `${where}: ${name}`;
    if (!this.list.some((r) => r.id === id)) this.list.push({ id, name, where, canKeep });
    if (restore) this.restore.push(restore(id));
  }
  /** Adds the removals of `other`, each restore changed by `patch`. */
  merge(other: Removals, patch: (r: HarRestore) => HarRestore): void {
    this.count += other.count;
    for (const r of other.list) if (!this.list.some((x) => x.id === r.id)) this.list.push(r);
    for (const r of other.restore) this.restore.push(patch(r));
  }
}

const holds = (x: unknown) => (typeof x === 'string' && x !== '') || typeof x === 'number' || (typeof x === 'object' && x !== null);

/** Secret key names in JSON data of any shape (`__proto__` keys, any depth): own keys only, with a stack of its own. */
function secretKeys(root: unknown): string[] {
  const found = new Set<string>();
  const work: unknown[] = [root];
  while (work.length > 0) {
    const x = work.pop();
    if (typeof x !== 'object' || x === null) continue;
    if (Array.isArray(x)) for (const item of x) work.push(item);
    else
      for (const k of Object.keys(x)) {
        const v = (x as Obj)[k];
        if (holds(v) && SECRET_KEY.test(k)) found.add(k.replace(JWT, REMOVED));
        else work.push(v);
      }
  }
  return [...found];
}

/** Secrets in a JSON body (any depth) become REMOVED. Null, booleans and empty strings are left: they hold nothing. */
function cleanJson(value: unknown, path: (string | number)[], rm: Removals): unknown {
  if (typeof value === 'string') {
    if (!hasJwt(value)) return value;
    rm.add('JWT', `response body at ${pathText(path)}`, true, (id) => ({ id, kind: 'json', path: [...path], value }));
    return value.replace(JWT, REMOVED);
  }
  if (Array.isArray(value)) return value.map((x, i) => cleanJson(x, [...path, i], rm));
  if (isObj(value)) {
    const out: Obj = {};
    for (const key of Object.keys(value)) {
      const x = value[key];
      // A JWT-shaped key is renamed; the original cannot be put back.
      const k = hasJwt(key) ? key.replace(JWT, REMOVED) : key;
      if (k !== key) rm.add('JWT', `response body at ${pathText([...path, k])}`, false);
      if (holds(x) && SECRET_KEY.test(k)) {
        const at = [...path, k];
        rm.add(k, `response body at ${pathText(at)}`, true, (id) => ({ id, kind: 'json', path: at, value: x }));
        out[k] = REMOVED;
      } else out[k] = cleanJson(x, [...path, k], rm);
    }
    return out;
  }
  return value;
}

/** A JWT cut before its signature at the end of a cut text (`header.payload`, or part of the header). */
const JWT_TAIL = /eyJ[A-Za-z0-9_-]{2,}(?:\.[A-Za-z0-9_-]*)?$/;
function cleanText(text: string, original: HarBody, rm: Removals, loose = false): string {
  const tail = loose && JWT_TAIL.test(text);
  if (!hasJwt(text) && !tail) return text;
  rm.add('JWT', 'response body', true, (id) => ({ id, kind: 'body', body: original }));
  const out = text.replace(JWT, REMOVED);
  return tail ? out.replace(JWT_TAIL, REMOVED) : out;
}

// --- Bodies ---

const isJsonMime = (m: string) => m === 'application/json' || m.endsWith('+json') || /^application\/[\w.-]*json$/.test(m);
const isTextMime = (m: string) => m.startsWith('text/') || /^application\/(x-)?(javascript|ecmascript)$/.test(m) || m === 'application/xml' || m.endsWith('+xml');

/** JSON data of a body; `safe` is false for `__proto__` keys or nesting over MAX_DEPTH. Undefined when it does not parse. */
function bodyJson(text: string): { value: unknown; safe: boolean } | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return { value, safe: shapeErrors(value, MAX_DEPTH).length === 0 };
  } catch {
    return undefined;
  }
}

/**
 * Secrets in the text of a body, whatever its mime. JSON text is cleaned by key and JWT, and written again only when
 * something was removed (`json` is the cleaned data). JSON too odd to rebuild (`__proto__`, too deep) holding a secret key
 * is removed whole. Other text: JWTs.
 */
function cleanBody(text: string, original: HarBody, rm: Removals, loose = false): { text: string; json?: { value: unknown } } {
  const parsed = bodyJson(text);
  if (parsed?.safe) {
    const before = rm.count;
    const value = cleanJson(parsed.value, [], rm);
    if (rm.count === before) return { text, json: { value } };
    // A stream line or event keeps the white space around it.
    const around = loose ? [text.slice(0, text.length - text.trimStart().length), text.slice(text.trimEnd().length)] : ['', ''];
    return { text: around[0] + JSON.stringify(value) + around[1], json: { value } };
  }
  const keys = parsed ? secretKeys(parsed.value) : [];
  if (keys.length > 0) {
    rm.add(keys.join(', '), 'response body', true, (id) => ({ id, kind: 'body', body: original }));
    return { text: REMOVED };
  }
  // Loose (a cut body, a stream step): JSON that does not parse whole may still hold `"key": value` pairs.
  const scanned = loose && !parsed ? scrubJsonText(text, original, rm) : text;
  const form = cleanForm(scanned, rm);
  return { text: cleanText(form, original, rm, loose) };
}

/**
 * A `"key":` or `'key':` in JSON-like text that may be cut or split. Its value: a string (to its end or the end of the
 * text), an object/array, or a bare word (number, unquoted value) except `null`, `true`, `false`.
 */
const JSON_KEY = /(?:"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)')\s*:\s*/g;
const BARE = /[^\s,}\]"']+/y;
/** A key as JSON or JS reads it: `\u006b` is `k`. */
const keyText = (raw: string) => raw.replace(/\\u([0-9a-fA-F]{4})|\\(.)/g, (_, hex: string | undefined, c: string | undefined) => (hex ? String.fromCharCode(parseInt(hex, 16)) : c!));
function jsonValueEnd(text: string, at: number): number {
  const c = text[at];
  if (c === '"' || c === "'") {
    for (let i = at + 1; i < text.length; i++) {
      if (text[i] === '\\') i++;
      else if (text[i] === c) return i + 1;
    }
    return text.length;
  }
  if (c === '{' || c === '[') {
    let depth = 0;
    for (let i = at; i < text.length; i++) {
      const x = text[i];
      if (x === '"') i = jsonValueEnd(text, i) - 1;
      else if (x === '{' || x === '[') depth++;
      else if ((x === '}' || x === ']') && --depth === 0) return i + 1;
    }
    return text.length;
  }
  BARE.lastIndex = at;
  const m = BARE.exec(text);
  return m && !/^(null|true|false)$/.test(m[0]) ? at + m[0].length : at;
}
/** Secret-named `key: value` pairs in JSON-like text: where the key starts, where its value starts and ends. */
function secretPairs(text: string): { at: number; start: number; end: number; key: string }[] {
  const out: { at: number; start: number; end: number; key: string }[] = [];
  JSON_KEY.lastIndex = 0;
  for (let m = JSON_KEY.exec(text); m; m = JSON_KEY.exec(text)) {
    const start = JSON_KEY.lastIndex;
    const key = keyText(m[1] ?? m[2]!);
    if (!SECRET_KEY.test(key)) continue;
    const end = jsonValueEnd(text, start);
    // Null, booleans and empty strings hold nothing (as in `holds`).
    if (end === start || (end - start === 2 && /^(""|'')$/.test(text.slice(start, end)))) continue;
    out.push({ at: m.index, start, end, key });
    JSON_KEY.lastIndex = end;
  }
  return out;
}
function scrubJsonText(text: string, original: HarBody, rm: Removals): string {
  const pairs = secretPairs(text);
  if (pairs.length === 0) return text;
  let out = '';
  let from = 0;
  for (const p of pairs) {
    out += `${text.slice(from, p.start)}"${REMOVED}"`;
    from = p.end;
  }
  rm.add([...new Set(pairs.map((p) => p.key.replace(JWT, REMOVED)))].join(', '), 'response body', true, (id) => ({ id, kind: 'body', body: original }));
  return out + text.slice(from);
}

/**
 * Where the loose cleaning finds secrets in `text` (ranges [start, end)): secret `key: value` pairs, JWTs (also one cut
 * at the end). Whole JSON or form text holding a secret is one range. Lets a stream join only the chunks a secret spans.
 */
export function secretSpans(text: string): [number, number][] {
  if (bodyJson(text) || FORM.test(text.trim())) {
    const rm = new Removals();
    cleanBody(text, { text }, rm, true);
    return rm.count > 0 ? [[0, text.length]] : [];
  }
  const spans: [number, number][] = secretPairs(text).map((p) => [p.at, p.end]);
  for (const m of text.matchAll(JWT)) spans.push([m.index, m.index + m[0].length]);
  const tail = JWT_TAIL.exec(text);
  if (tail) spans.push([tail.index, text.length]);
  return spans;
}

/** Form-encoded text (`a=1&b=2`, e.g. an OAuth token response): secret-named params' values become REMOVED. */
const FORM = /^[^=&\s]+=[^&\s]*(?:&[^=&\s]+=[^&\s]*)*$/;
function cleanForm(text: string, rm: Removals): string {
  if (!FORM.test(text.trim())) return text;
  const pairs = text.split('&');
  let changed = false;
  pairs.forEach((pair, index) => {
    const at = pair.indexOf('=');
    const key = pair.slice(0, at);
    const value = pair.slice(at + 1);
    const name = safeDecode(key.trim());
    if (value.trim() === '' || !isSecretParam(name)) return;
    rm.add(name.replace(JWT, REMOVED), 'response body', true, (id) => ({ id, kind: 'form', index, name: key, value }));
    pairs[index] = `${key}=${REMOVED}`;
    changed = true;
  });
  return changed ? pairs.join('&') : text;
}

export function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
/** UTF-8 text of base64 data, or undefined when it is not valid UTF-8 (binary). */
export function base64ToUtf8(b64: string): string | undefined {
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

const binOf = (bytes: Uint8Array) => {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return bin;
};
/**
 * Base64 data of a piece of UTF-8 text whose edges may split a character (a cut body, a stream chunk): up to 3 bytes
 * at each edge that are not a whole character are kept apart (`head`, `tail`, binary strings) from the text between.
 * Undefined when the text between is not UTF-8 (binary) or the data is not base64.
 */
function utf8Edges(b64: string): { head: string; text: string; tail: string } | undefined {
  let bin: string;
  try {
    bin = atob(b64);
  } catch {
    return undefined;
  }
  let from = 0;
  while (from < 3 && from < bin.length && (bin.charCodeAt(from) & 0xc0) === 0x80) from++;
  let to = bin.length;
  for (let i = to - 1; i >= Math.max(from, to - 3); i--) {
    const c = bin.charCodeAt(i);
    if ((c & 0xc0) === 0x80) continue;
    if (c >= 0xc0 && to - i < (c >= 0xf0 ? 4 : c >= 0xe0 ? 3 : 2)) to = i;
    break;
  }
  const bytes = new Uint8Array(to - from);
  for (let i = from; i < to; i++) bytes[i - from] = bin.charCodeAt(i);
  try {
    return { head: bin.slice(0, from), text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), tail: bin.slice(to) };
  } catch {
    return undefined;
  }
}
/** Base64 data loosely cleaned as UTF-8 text with split characters at its edges; the same data when nothing was removed. */
function cleanBase64Piece(b64: string, rm: Removals, clean: (text: string, original: HarBody, rm: Removals) => { text: string }): string {
  const e = utf8Edges(b64);
  if (!e) return b64;
  const cleaned = clean(e.text, { base64: b64 }, rm).text;
  return cleaned === e.text ? b64 : btoa(e.head + binOf(new TextEncoder().encode(cleaned)) + e.tail);
}

/**
 * Loose cleaning of one piece of text (a cut body, a stream step). A whole-body restore comes back only when every
 * item removed from this text is kept, so keeping one item never brings back another.
 */
function cleanPiece(text: string, original: HarBody, rm: Removals): { text: string; json?: { value: unknown } } {
  const local = new Removals();
  const out = cleanBody(text, original, local, true);
  const all = local.list.map((r) => r.id);
  rm.merge(local, (r) => (r.kind === 'body' ? { ...r, all } : r));
  return out;
}

function readBody(content: Obj, mime: string, rm: Removals, cut = false): { body?: HarBody; missing: boolean } {
  const clean = (t: string, original: HarBody) => (cut ? cleanPiece(t, original, rm) : cleanBody(t, original, rm));
  const text = str(own(content, 'text'));
  if (text === undefined) return { missing: own(content, 'size') !== 0 };
  if (own(content, 'encoding') === 'base64') {
    const b64 = text.replace(/\s+/g, '');
    if (!BASE64.test(b64) || b64.length % 4 === 1) return { missing: true };
    if (cut) return { body: { base64: cleanBase64Piece(b64, rm, cleanPiece) }, missing: false };
    const decoded = base64ToUtf8(b64);
    if (decoded === undefined) return { body: { base64: b64 }, missing: false };
    // Text inside base64 is checked for secrets too; the body stays base64.
    const cleaned = clean(decoded, { base64: b64 }).text;
    return { body: { base64: cleaned === decoded ? b64 : utf8ToBase64(cleaned) }, missing: false };
  }
  if (isJsonMime(mime)) {
    const cleaned = clean(text, { text });
    // A cut JSON body is kept as text, even when its start happens to parse.
    return { body: cleaned.json && !cut ? { json: cleaned.json.value } : { text: cleaned.text }, missing: false };
  }
  if (isTextMime(mime)) return { body: { text: clean(text, { text }).text }, missing: false };
  const original = utf8ToBase64(text);
  const cleaned = clean(text, { base64: original }).text;
  return { body: { base64: cleaned === text ? original : utf8ToBase64(cleaned) }, missing: false };
}

// --- Entries ---

function headerList(x: unknown): [string, string][] {
  if (!Array.isArray(x)) return [];
  const out: [string, string][] = [];
  for (const h of x) {
    if (!isObj(h)) continue;
    const name = str(own(h, 'name'));
    const value = str(own(h, 'value'));
    if (name !== undefined && value !== undefined) out.push([name.trim().toLowerCase(), value]);
  }
  return out;
}

/** `keepable` false: the cue cannot hold headers (EventSource, socket), so a removed one is not offered to keep. */
function readHeaders(response: Obj, rm: Removals, keepable = true): Record<string, string> {
  const merged = new Map<string, string[]>();
  for (const [name, value] of headerList(own(response, 'headers'))) {
    if (!TOKEN.test(name) || /[\r\n\0]/.test(value)) continue; // pseudo headers (`:status`) and broken ones
    merged.set(name, [...(merged.get(name) ?? []), value]);
  }
  const out: Record<string, string> = {};
  for (const [name, values] of merged) {
    if (TRANSPORT.has(name) || VOLATILE.has(name)) continue;
    const value = values.join(', ');
    // One restore per set-cookie line: joined with ", " they could not be told apart (Expires dates hold commas).
    const keep = (v: string) => (keepable ? (id: string): HarRestore => ({ id, kind: 'header', name, value: v }) : undefined);
    if (name === 'set-cookie') for (const v of values) rm.add(name, 'response header', keepable, keep(v));
    else if (isSensitiveHeader(name) || SECRET_KEY.test(name) || hasJwt(value)) {
      rm.add(name, 'response header', keepable, keep(value));
    } else {
      const cleaned = value.replace(URL_PARAM, (all, sep: string, key: string) => (isSecretParam(safeDecode(key)) ? `${sep}${key}=${REMOVED}` : all));
      if (cleaned !== value) rm.add(name, 'response header', keepable, keep(value));
      out[name] = cleaned;
    }
  }
  const cookies = own(response, 'cookies');
  if (!merged.has('set-cookie') && Array.isArray(cookies) && cookies.length > 0) rm.add('set-cookie', 'response header', false);
  return out;
}

export function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
}

const mimeOf = (m: string) => (m.split(';')[0] ?? '').trim().toLowerCase();

type Grouped = { key: string; method: string; path: string; operationName?: string };
type Read = { kind: 'skip' } | ({ kind: 'drop' } & Grouped) | ({ kind: 'call'; call: HarCall; removals: HarRemoval[] } & Grouped);

/** What a recorded call adds to its HAR-shaped entry. `stream.steps` are not cleaned yet. */
export interface EntryExtra {
  cut?: { size?: number };
  stream?: HarStream;
  /** Of the request body, which the entry does not hold. */
  operationName?: string;
}

/** Stream steps cleaned with the body rules. A kept item brings back its whole step, only when every item of that step is kept. */
function cleanSteps(stream: HarStream, rm: Removals): HarStream {
  const steps = stream.steps.map((step, index): HarStep => {
    if (step.do !== 'send') return step;
    const local = new Removals();
    const out = { ...step };
    if (step.text !== undefined) out.text = cleanBody(step.text, { text: step.text }, local, true).text;
    else if (step.base64 !== undefined) out.base64 = cleanBase64Piece(step.base64, local, (t, original, r) => cleanBody(t, original, r, true));
    // The `id` and `event` of an SSE or EventSource step came from the response too.
    for (const f of ['id', 'event'] as const) {
      const val = step[f];
      if (val === undefined || !hasJwt(val)) continue;
      local.add('JWT', 'response body', true);
      out[f] = val.replace(JWT, REMOVED);
    }
    const all = local.list.map((r) => r.id);
    // The originals of the step's items are replaced by one restore of the whole step per item.
    local.restore = local.list.map((r) => ({ id: r.id, kind: 'step', index, step, all }));
    rm.merge(local, (r) => r);
    return out;
  });
  return { ...stream, steps };
}

function readEntry(entry: unknown, extra?: EntryExtra): Read {
  if (!isObj(entry)) return { kind: 'skip' };
  const request = own(entry, 'request');
  const response = own(entry, 'response');
  if (!isObj(request) || !isObj(response)) return { kind: 'skip' };
  const method = str(own(request, 'method'))?.toUpperCase();
  const rawUrl = str(own(request, 'url'));
  const status = own(response, 'status');
  if (!method || !TOKEN.test(method.toLowerCase()) || rawUrl === undefined || typeof status !== 'number' || !Number.isFinite(status)) return { kind: 'skip' };
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { kind: 'skip' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { kind: 'skip' };
  const segments = url.pathname.split('/');
  const path = maskPath(url.pathname);
  // A socket gets its own group: its mock must hold only socket cues. So does each GraphQL operation (#227): of the
  // request body only its name is read.
  const socket = extra?.stream?.kind === 'websocket';
  const postData = own(request, 'postData');
  const operationName = socket ? undefined : (extra?.operationName ?? (isObj(postData) ? bodyOperationName(method, own(postData, 'text')) : undefined));
  const key = socket ? `WS ${path}` : `${method} ${path}${operationName === undefined ? '' : ` ${operationName}`}`;
  const grouped: Grouped = { key, method, path, ...(operationName === undefined ? {} : { operationName }) };
  if ((status >= 100 && status < 200) || status === 304) return { kind: 'drop', ...grouped };

  const rm = new Removals();
  if (segments.some(hasJwt)) rm.add('JWT', 'request path', false);
  // Request secrets are never kept, only named.
  const reqNames = new Set(headerList(own(request, 'headers')).map(([n]) => n));
  const reqCookies = own(request, 'cookies');
  if (Array.isArray(reqCookies) && reqCookies.length > 0) reqNames.add('cookie');
  for (const name of REQUEST_SECRETS) if (reqNames.has(name)) rm.add(name, 'request header', false);

  const failed = !Number.isInteger(status) || status < 200 || status > 599;
  const call: HarCall = {
    startedDateTime: str(own(entry, 'startedDateTime')) ?? '',
    status: failed ? 0 : status,
    statusText: str(own(response, 'statusText')) ?? '',
    headers: {},
    mimeType: '',
    bodyMissing: false,
    failed,
    removed: [],
    restore: [],
  };
  if (!failed) {
    call.headers = readHeaders(response, rm, !extra?.stream || extra.stream.kind === 'fetch');
    const content = own(response, 'content');
    const mime = mimeOf(isObj(content) ? (str(own(content, 'mimeType')) ?? '') : '') || mimeOf(call.headers['content-type'] ?? '');
    call.mimeType = mime === 'x-unknown' ? '' : mime;
    if (extra?.stream) call.stream = cleanSteps(extra.stream, rm);
    else {
      const read = isObj(content) ? readBody(content, call.mimeType, rm, extra?.cut !== undefined) : { missing: true };
      if (read.body) call.body = read.body;
      call.bodyMissing = read.missing;
    }
    if (extra?.cut) call.cut = { ...extra.cut };
  }
  call.removed = rm.list.map((r) => r.id);
  call.restore = rm.restore;
  return { kind: 'call', ...grouped, call, removals: rm.list };
}

/** Reads the text of a HAR file. All or nothing; never throws. */
export function readHar(raw: string, options: HarReadOptions = {}): HarResult {
  try {
    return readText(raw, options);
  } catch (e) {
    return fail(e instanceof RangeError ? 'TOO_DEEP' : 'UNREADABLE');
  }
}

function readText(raw: string, options: HarReadOptions): HarResult {
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  // A UTF-8 byte count is never below the character count and never above three times it.
  if (text.length > MAX_HAR_BYTES || (text.length * 3 > MAX_HAR_BYTES && new TextEncoder().encode(text).length > MAX_HAR_BYTES)) return fail('TOO_BIG', { mb: MAX_HAR_BYTES / 1024 / 1024 });
  if (text.trim() === '') return fail('NOTHING_TO_IMPORT');
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    const err = jsonParseError(text, e);
    return { ok: false, errors: [err] };
  }
  const shape = shapeErrors(data, MAX_DEPTH);
  if (shape.length > 0) return { ok: false, errors: shape };
  const log = isObj(data) ? own(data, 'log') : undefined;
  const entries = isObj(log) ? own(log, 'entries') : undefined;
  if (!isObj(log) || !Array.isArray(entries)) return fail('NOT_HAR');

  const creatorRaw = own(log, 'creator');
  const creator = { name: (isObj(creatorRaw) && str(own(creatorRaw, 'name'))) || '', version: (isObj(creatorRaw) && str(own(creatorRaw, 'version'))) || '' };
  const browserRaw = own(log, 'browser');
  const browser = (isObj(browserRaw) && str(own(browserRaw, 'name'))) || (creator.name === 'WebInspector' ? 'Chrome' : creator.name) || undefined;
  const origin = fileOrigin(log, entries);
  return groupEntries(entries, { creator, ...(browser ? { browser } : {}), ...(origin ? { origin } : {}) }, options);
}

/** `scheme://host` of an http(s) URL, or undefined. */
function originOf(url: unknown): string | undefined {
  const s = str(url);
  if (!s || !/^https?:\/\//i.test(s)) return undefined;
  const page = sitePageUrl(s);
  return page ? `${s.slice(0, s.indexOf('://')).toLowerCase()}://${siteHost(page)}` : undefined;
}

/** The site a file was made on (#150): the first page title that is an http(s) URL, else the Referer/Origin header of the earliest request that has one. */
function fileOrigin(log: Obj, entries: readonly unknown[]): string | undefined {
  const pages = own(log, 'pages');
  if (Array.isArray(pages)) {
    for (const p of pages) {
      const o = isObj(p) ? originOf(own(p, 'title')) : undefined;
      if (o) return o;
    }
  }
  let best: { time: number; at: number; origin: string } | undefined;
  entries.forEach((e, at) => {
    const req = isObj(e) ? own(e, 'request') : undefined;
    const headers = isObj(req) ? own(req, 'headers') : undefined;
    if (!Array.isArray(headers)) return;
    let origin: string | undefined;
    for (const h of headers) {
      if (!isObj(h)) continue;
      const name = str(own(h, 'name'))?.toLowerCase();
      if (name === 'referer' || name === 'origin') origin ??= originOf(own(h, 'value'));
    }
    if (!origin) return;
    const t = Date.parse(str(isObj(e) ? own(e, 'startedDateTime') : undefined) ?? '');
    const time = Number.isFinite(t) ? t : Infinity;
    if (!best || time < best.time) best = { time, at, origin };
  });
  return best?.origin;
}

/**
 * Reads HAR-shaped entries (a file's, or recorded calls made into entries) into groups. `extras[i]` belongs to `entries[i]`.
 * Never throws on odd entries: they are skipped.
 */
export function groupEntries(entries: readonly unknown[], head: Pick<HarFile, 'creator' | 'browser' | 'origin'>, options: HarReadOptions = {}, extras: readonly (EntryExtra | undefined)[] = []): HarResult {
  const total = entries.length;
  const step = Math.max(1, Math.ceil(total / 100));
  options.onProgress?.(0, total);
  type Slot = { method: string; path: string; operationName?: string; calls: { call: HarCall; removals: HarRemoval[]; time: number; at: number }[]; dropped: number };
  const slots = new Map<string, Slot>();
  let skipped = 0;
  let dropped = 0;
  let lastTime = 0;
  entries.forEach((entry, at) => {
    const r = readEntry(entry, extras[at]);
    if (r.kind === 'skip') skipped++;
    else {
      let slot = slots.get(r.key);
      if (!slot) slots.set(r.key, (slot = { method: r.method, path: r.path, operationName: r.operationName, calls: [], dropped: 0 }));
      if (r.kind === 'drop') {
        slot.dropped++;
        dropped++;
      } else {
        // An entry without a readable time stays after the one before it.
        const parsed = Date.parse(r.call.startedDateTime);
        if (Number.isFinite(parsed)) lastTime = parsed;
        slot.calls.push({ call: r.call, removals: r.removals, time: lastTime, at });
      }
    }
    if ((at + 1) % step === 0 || at + 1 === total) options.onProgress?.(at + 1, total);
  });

  const byTime = (a: { time: number; at: number }, b: { time: number; at: number }) => a.time - b.time || a.at - b.at;
  const groups: { group: HarGroup; first: { time: number; at: number } }[] = [];
  for (const [id, slot] of slots) {
    if (slot.calls.length === 0) continue;
    slot.calls.sort(byTime);
    const removed: HarRemoval[] = [];
    for (const c of slot.calls) for (const r of c.removals) if (!removed.some((x) => x.id === r.id)) removed.push(r);
    groups.push({ group: { id, method: slot.method, path: slot.path, ...(slot.operationName === undefined ? {} : { operationName: slot.operationName }), calls: slot.calls.map((c) => c.call), removed, dropped: slot.dropped }, first: slot.calls[0]! });
  }
  if (groups.length === 0) return fail('NOTHING_TO_IMPORT');
  groups.sort((a, b) => byTime(a.first, b.first));
  return { ok: true, file: { ...head, groups: groups.map((g) => g.group), entries: total, skipped, dropped } };
}
