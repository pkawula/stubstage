import { MAX_ERRORS, type LoadError } from './load';
import { MAX_DEPTH, TOO_DEEP, jsonParseError } from './json-text';
import { isSensitiveHeader } from './network';
import { NOTHING_TO_IMPORT } from './share';

// Reads a HAR 1.2 file (Chrome, Firefox) into requests grouped by method + path. Secrets are removed here, while reading,
// so the UI and the mocks only ever see the cleaned calls. The originals of keepable removals stay in `call.restore`.
// Pure: takes text, no network, no extension APIs, no timers. #28 calls it on pasted text.

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
const own = (o: Obj, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);
const str = (x: unknown): string | undefined => (typeof x === 'string' ? x : undefined);

export const MAX_HAR_BYTES = 100 * 1024 * 1024;
export const HAR_TOO_BIG_MESSAGE = 'The file is larger than 100 MB';
export const NOT_HAR_MESSAGE = 'This is not a HAR file: no log.entries';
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
  /** The whole body. */
  | { id: string; kind: 'body'; body: HarBody };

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
}

export interface HarGroup {
  /** `METHOD path`, unique in the file. */
  id: string;
  method: string;
  /** Path only: no origin, query or fragment. */
  path: string;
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

const fail = (message: string, path = '(file)'): { ok: false; errors: LoadError[] } => ({ ok: false, errors: [{ path, message }] });

/** `__proto__` keys and nesting over MAX_DEPTH, with a stack of its own so deep data cannot overflow the call stack. */
function shapeErrors(root: unknown, max: number): LoadError[] {
  const errors: LoadError[] = [];
  const work: [unknown, string, number][] = [[root, '', 0]];
  while (work.length > 0) {
    const [x, at, depth] = work.pop()!;
    if (typeof x !== 'object' || x === null) continue;
    if (depth > max) return [{ path: at || '(file)', message: TOO_DEEP }];
    if (Array.isArray(x)) x.forEach((item, i) => work.push([item, `${at}[${i}]`, depth + 1]));
    else
      for (const k of Object.keys(x)) {
        const path = at === '' ? k : `${at}.${k}`;
        if (k === '__proto__') {
          errors.push({ path, message: 'A __proto__ key is not allowed' });
          if (errors.length >= MAX_ERRORS) return errors;
        }
        work.push([(x as Obj)[k], path, depth + 1]);
      }
  }
  return errors;
}

// --- Secrets ---

/** JSON keys and header names that hold secrets. `auth` but not `author`. */
const SECRET_KEY = /token|secret|passw(?:or)?d|pwd|api[-_ ]?key|private[-_ ]?key|credential|session|auth(?!or)|cookie|csrf|xsrf|signature/i;
/**
 * Query or fragment parameters in header values (`location`, `link`, …) that hold secrets: OAuth codes and tokens.
 * The value runs to the next `&`, `#`, `>` (end of a `<url>` in `link`) or the end, so `token=a,b` or `token=a;b` is removed whole.
 */
const URL_PARAM = /([?&#])([^=&#\s"'<>,;]+)=([^&#>]+)/g;
const isSecretParam = (name: string) => SECRET_KEY.test(name) || /^(code|otp)$/i.test(name);
const JWT = /eyJ[A-Za-z0-9_-]{2,}\.[A-Za-z0-9_-]{2,}\.[A-Za-z0-9_-]*/g;
const hasJwt = (s: string) => s.search(JWT) >= 0;
const REQUEST_SECRETS = ['cookie', 'authorization', 'proxy-authorization'];
/** The body is already decoded in the file: these would be wrong in a mock. */
const TRANSPORT = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'connection']);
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

function cleanText(text: string, original: HarBody, rm: Removals): string {
  if (!hasJwt(text)) return text;
  rm.add('JWT', 'response body', true, (id) => ({ id, kind: 'body', body: original }));
  return text.replace(JWT, REMOVED);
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
function cleanBody(text: string, original: HarBody, rm: Removals): { text: string; json?: { value: unknown } } {
  const parsed = bodyJson(text);
  if (parsed?.safe) {
    const before = rm.count;
    const value = cleanJson(parsed.value, [], rm);
    return { text: rm.count > before ? JSON.stringify(value) : text, json: { value } };
  }
  const keys = parsed ? secretKeys(parsed.value) : [];
  if (keys.length > 0) {
    rm.add(keys.join(', '), 'response body', true, (id) => ({ id, kind: 'body', body: original }));
    return { text: REMOVED };
  }
  const form = cleanForm(text, rm);
  return { text: cleanText(form, original, rm) };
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

function readBody(content: Obj, mime: string, rm: Removals): { body?: HarBody; missing: boolean } {
  const text = str(own(content, 'text'));
  if (text === undefined) return { missing: own(content, 'size') !== 0 };
  if (own(content, 'encoding') === 'base64') {
    const b64 = text.replace(/\s+/g, '');
    if (!BASE64.test(b64) || b64.length % 4 === 1) return { missing: true };
    const decoded = base64ToUtf8(b64);
    if (decoded === undefined) return { body: { base64: b64 }, missing: false };
    // Text inside base64 is checked for secrets too; the body stays base64.
    const cleaned = cleanBody(decoded, { base64: b64 }, rm).text;
    return { body: { base64: cleaned === decoded ? b64 : utf8ToBase64(cleaned) }, missing: false };
  }
  if (isJsonMime(mime)) {
    const cleaned = cleanBody(text, { text }, rm);
    return { body: cleaned.json ? { json: cleaned.json.value } : { text: cleaned.text }, missing: false };
  }
  if (isTextMime(mime)) return { body: { text: cleanBody(text, { text }, rm).text }, missing: false };
  const original = utf8ToBase64(text);
  const cleaned = cleanBody(text, { base64: original }, rm).text;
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

function readHeaders(response: Obj, rm: Removals): Record<string, string> {
  const merged = new Map<string, string[]>();
  for (const [name, value] of headerList(own(response, 'headers'))) {
    if (!TOKEN.test(name) || /[\r\n\0]/.test(value)) continue; // pseudo headers (`:status`) and broken ones
    merged.set(name, [...(merged.get(name) ?? []), value]);
  }
  const out: Record<string, string> = {};
  for (const [name, values] of merged) {
    if (TRANSPORT.has(name)) continue;
    const value = values.join(', ');
    // One restore per set-cookie line: joined with ", " they could not be told apart (Expires dates hold commas).
    if (name === 'set-cookie') for (const v of values) rm.add(name, 'response header', true, (id) => ({ id, kind: 'header', name, value: v }));
    else if (isSensitiveHeader(name) || SECRET_KEY.test(name) || hasJwt(value)) {
      rm.add(name, 'response header', true, (id) => ({ id, kind: 'header', name, value }));
    } else {
      const cleaned = value.replace(URL_PARAM, (all, sep: string, key: string) => (isSecretParam(safeDecode(key)) ? `${sep}${key}=${REMOVED}` : all));
      if (cleaned !== value) rm.add(name, 'response header', true, (id) => ({ id, kind: 'header', name, value }));
      out[name] = cleaned;
    }
  }
  const cookies = own(response, 'cookies');
  if (!merged.has('set-cookie') && Array.isArray(cookies) && cookies.length > 0) rm.add('set-cookie', 'response header', false);
  return out;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
}

const mimeOf = (m: string) => (m.split(';')[0] ?? '').trim().toLowerCase();

type Read = { kind: 'skip' } | { kind: 'drop'; key: string; method: string; path: string } | { kind: 'call'; key: string; method: string; path: string; call: HarCall; removals: HarRemoval[] };

function readEntry(entry: unknown): Read {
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
  // A JWT in the path would reach the mock name and URL: its segment becomes a `:jwt` param that matches any token.
  const segments = url.pathname.split('/');
  const path = segments.map((s) => (hasJwt(s) ? ':jwt' : s)).join('/');
  const key = `${method} ${path}`;
  if ((status >= 100 && status < 200) || status === 304) return { kind: 'drop', key, method, path };

  const rm = new Removals();
  if (segments.some(hasJwt)) rm.add('JWT', 'request path', false);
  // Request secrets are never read, only named.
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
    call.headers = readHeaders(response, rm);
    const content = own(response, 'content');
    const mime = mimeOf(isObj(content) ? (str(own(content, 'mimeType')) ?? '') : '') || mimeOf(call.headers['content-type'] ?? '');
    call.mimeType = mime === 'x-unknown' ? '' : mime;
    const read = isObj(content) ? readBody(content, call.mimeType, rm) : { missing: true };
    if (read.body) call.body = read.body;
    call.bodyMissing = read.missing;
  }
  call.removed = rm.list.map((r) => r.id);
  call.restore = rm.restore;
  return { kind: 'call', key, method, path, call, removals: rm.list };
}

/** Reads the text of a HAR file. All or nothing; never throws. */
export function readHar(raw: string, options: HarReadOptions = {}): HarResult {
  try {
    return readText(raw, options);
  } catch (e) {
    return fail(e instanceof RangeError ? TOO_DEEP : 'The file cannot be read');
  }
}

function readText(raw: string, options: HarReadOptions): HarResult {
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  // A UTF-8 byte count is never below the character count and never above three times it.
  if (text.length > MAX_HAR_BYTES || (text.length * 3 > MAX_HAR_BYTES && new TextEncoder().encode(text).length > MAX_HAR_BYTES)) return fail(HAR_TOO_BIG_MESSAGE);
  if (text.trim() === '') return fail(NOTHING_TO_IMPORT);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    const err = jsonParseError(text, e);
    return fail(err.message, err.path);
  }
  const shape = shapeErrors(data, MAX_DEPTH);
  if (shape.length > 0) return { ok: false, errors: shape };
  const log = isObj(data) ? own(data, 'log') : undefined;
  const entries = isObj(log) ? own(log, 'entries') : undefined;
  if (!isObj(log) || !Array.isArray(entries)) return fail(NOT_HAR_MESSAGE);

  const creatorRaw = own(log, 'creator');
  const creator = { name: (isObj(creatorRaw) && str(own(creatorRaw, 'name'))) || '', version: (isObj(creatorRaw) && str(own(creatorRaw, 'version'))) || '' };
  const browserRaw = own(log, 'browser');
  const browser = (isObj(browserRaw) && str(own(browserRaw, 'name'))) || (creator.name === 'WebInspector' ? 'Chrome' : creator.name) || undefined;

  const total = entries.length;
  const step = Math.max(1, Math.ceil(total / 100));
  options.onProgress?.(0, total);
  type Slot = { method: string; path: string; calls: { call: HarCall; removals: HarRemoval[]; time: number; at: number }[]; dropped: number };
  const slots = new Map<string, Slot>();
  let skipped = 0;
  let dropped = 0;
  let lastTime = 0;
  entries.forEach((entry, at) => {
    const r = readEntry(entry);
    if (r.kind === 'skip') skipped++;
    else {
      let slot = slots.get(r.key);
      if (!slot) slots.set(r.key, (slot = { method: r.method, path: r.path, calls: [], dropped: 0 }));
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
    groups.push({ group: { id, method: slot.method, path: slot.path, calls: slot.calls.map((c) => c.call), removed, dropped: slot.dropped }, first: slot.calls[0]! });
  }
  if (groups.length === 0) return fail(NOTHING_TO_IMPORT);
  groups.sort((a, b) => byTime(a.first, b.first));
  return { ok: true, file: { creator, ...(browser ? { browser } : {}), groups: groups.map((g) => g.group), entries: total, skipped, dropped } };
}
