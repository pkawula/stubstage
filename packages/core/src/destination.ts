import type { MockDef } from './format';
import { isSensitiveHeader } from './network';

// Where a mock sends real requests after its `request.redirect` or `request.replaceUrl` (gh-55), compared with the original
// request (`match.url`) and the page (`match.pageUrl`). Pure TypeScript, no extension APIs. Never part of the page script or the bridge.
//
// Sites are compared by origin as `new URL` reads them: punycode, lower case, no login details, IPs in canonical form, default
// ports left out. One trailing dot on the host is removed. Only an `exact` url names the original's origin. The destination of
// a `replaceUrl` is also computed for `wildcard` and `param` urls whose fixed start names a host.

/** The start of the confirmation key of a destination that cannot be known; a hash of what decides it follows (Amendment A1). */
export const UNKNOWN = 'unknown:';

// --- SHA-256 (FIPS 180-4), so a key of an unknown destination cannot be matched by another change on purpose ---
const K = Uint32Array.from(
  '428a2f98 71374491 b5c0fbcf e9b5dba5 3956c25b 59f111f1 923f82a4 ab1c5ed5 d807aa98 12835b01 243185be 550c7dc3 72be5d74 80deb1fe 9bdc06a7 c19bf174 e49b69c1 efbe4786 0fc19dc6 240ca1cc 2de92c6f 4a7484aa 5cb0a9dc 76f988da 983e5152 a831c66d b00327c8 bf597fc7 c6e00bf3 d5a79147 06ca6351 14292967 27b70a85 2e1b2138 4d2c6dfc 53380d13 650a7354 766a0abb 81c2c92e 92722c85 a2bfe8a1 a81a664b c24b8b70 c76c51a3 d192e819 d6990624 f40e3585 106aa070 19a4c116 1e376c08 2748774c 34b0bcb5 391c0cb3 4ed8aa4a 5b9cca4f 682e6ff3 748f82ee 78a5636f 84c87814 8cc70208 90befffa a4506ceb bef9a3f7 c67178f2'
    .split(' ')
    .map((h) => parseInt(h, 16)),
);
const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
/** The SHA-256 of a text (UTF-8), in hex. */
export function sha256(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const blocks = Math.ceil((bytes.length + 9) / 64);
  const msg = new Uint8Array(blocks * 64);
  msg.set(bytes);
  msg[bytes.length] = 0x80;
  const view = new DataView(msg.buffer);
  view.setUint32(msg.length - 8, Math.floor((bytes.length * 8) / 2 ** 32));
  view.setUint32(msg.length - 4, (bytes.length * 8) >>> 0);
  const h = Uint32Array.from([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  for (let b = 0; b < blocks; b++) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(b * 64 + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let [a, bb, c, d, e, f, g, hh] = h as unknown as number[];
    for (let i = 0; i < 64; i++) {
      const t1 = (hh! + (rotr(e!, 6) ^ rotr(e!, 11) ^ rotr(e!, 25)) + ((e! & f!) ^ (~e! & g!)) + K[i]! + w[i]!) >>> 0;
      const t2 = ((rotr(a!, 2) ^ rotr(a!, 13) ^ rotr(a!, 22)) + ((a! & bb!) ^ (a! & c!) ^ (bb! & c!))) >>> 0;
      [hh, g, f, e, d, c, bb, a] = [g, f, e, (d! + t1) >>> 0, c, bb, a, (t1 + t2) >>> 0];
    }
    [a, bb, c, d, e, f, g, hh].forEach((x, i) => (h[i] = (h[i]! + x!) >>> 0));
  }
  return [...h].map((x) => x.toString(16).padStart(8, '0')).join('');
}

/** JSON with object keys sorted, so equal data gives equal text. */
const stable = (x: unknown): string =>
  JSON.stringify(x, (_k, v: unknown) => (isObj(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v)) ?? 'null';

export interface OffSite {
  /** The destination origin. Missing when it cannot be known. */
  origin?: string;
  /** What a confirmation is for: the origin, or `unknown:` and a hash of everything that decides where requests go. */
  key: string;
  /** The destination is this computer (localhost, 127.0.0.1, [::1]). */
  local: boolean;
  /** The destination, the original or the page cannot be known for sure. */
  unknown: boolean;
}

/** An address whose host and port end with `/`, `?`, `#` or `\\` (nothing after them can become part of the host). */
const CLOSED = /^https?:\/\/[^/?#\\]*[/?#\\]/i;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const noFragment = (s: string): string => (s.includes('#') ? s.slice(0, s.indexOf('#')) : s);

function parse(value: string): URL | undefined {
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u : undefined;
  } catch {
    return undefined;
  }
}

/** Scheme, host and port of an http(s) address, and its host. */
function siteOf(value: string): { origin: string; host: string } | undefined {
  const u = parse(value);
  const host = u?.hostname.replace(/\.$/, '');
  if (!u || !host) return undefined;
  return { origin: `${u.protocol}//${host}${u.port ? `:${u.port}` : ''}`, host };
}

/** The address an `exact` pattern names, as the browser writes it. Undefined for other patterns and for a path alone. */
function exactAddress(p: unknown): string | undefined {
  if (!isObj(p) || p.type !== 'exact' || typeof p.value !== 'string') return undefined;
  const u = parse(noFragment(p.value));
  return u ? u.origin + u.pathname + u.search : undefined;
}

/**
 * The text every address a `wildcard` or `param` url fits starts with, as the browser writes it, when it names the host (a `/`
 * after it before any free part). Undefined when it does not, or when the browser would write that text another way.
 */
function fixedStart(p: unknown): string | undefined {
  if (!isObj(p) || typeof p.value !== 'string' || (p.type !== 'wildcard' && p.type !== 'param')) return undefined;
  const value = noFragment(p.value);
  const first = p.type === 'wildcard' ? value.split('*')[0]! : value.split(/(?<=\/):[^/]+/)[0]!;
  const m = /^(https?:\/\/[^/?#*]+)(\/.*)$/i.exec(first);
  const u = m ? parse(m[1]! + m[2]!) : undefined;
  if (!m || !u || u.username || u.password) return undefined;
  const rest = m[2]!;
  // The path and query must already be as the browser writes them, else `find` could be read in another place.
  return u.pathname + u.search === rest ? u.origin + rest : undefined;
}

/** Where requests go after the change, or undefined when that cannot be known. */
function destination(m: { match?: unknown; request?: unknown }): { origin: string; host: string } | undefined {
  const r = m.request as Record<string, unknown>;
  if (r.redirect !== undefined) return typeof r.redirect === 'string' ? siteOf(r.redirect) : undefined;
  const rep = r.replaceUrl;
  const url = isObj(m.match) ? m.match.url : undefined;
  const address = exactAddress(url) ?? fixedStart(url);
  if (!isObj(rep) || typeof rep.find !== 'string' || typeof rep.with !== 'string' || address === undefined) return undefined;
  // Chrome changes the first place `find` is in. Every fitting address starts with `address`, so a place found inside it is the
  // first one (an earlier place would end inside it too). Not found: it may cross into the free part, so it cannot be known.
  const at = address.indexOf(rep.find);
  if (at === -1) return undefined;
  const to = address.slice(0, at) + rep.with + address.slice(at + rep.find.length);
  // The host (and port) must end inside the known text: else the free part of the real address would carry it on.
  return CLOSED.test(to) ? siteOf(to) : undefined;
}

/**
 * The warning about a mock that may send requests to another site, or undefined when it cannot: no redirect or replaceUrl, or
 * the destination is the site of the original request and of the page (when the mock names one). Never throws, also on a
 * half-typed draft.
 */
export function offSiteOf(m: Pick<MockDef, 'match' | 'request'>): OffSite | undefined {
  if (!isObj(m) || !isObj(m.request) || (m.request.redirect === undefined && m.request.replaceUrl === undefined)) return undefined;
  const match = isObj(m.match) ? m.match : {};
  const to = destination(m);
  const original = exactAddress(match.url);
  const from = original === undefined ? undefined : siteOf(original);
  // No page URL: there is no page side to compare.
  const page = match.pageUrl === undefined ? null : exactAddress(match.pageUrl);
  const pageSite = page === null ? null : page === undefined ? undefined : siteOf(page);
  if (to && from && to.origin === from.origin && (pageSite === null || pageSite?.origin === to.origin)) return undefined;
  return {
    ...(to ? { origin: to.origin } : {}),
    key: to?.origin ?? UNKNOWN + sha256(stable([match.url ?? null, m.request.redirect ?? null, m.request.replaceUrl ?? null, m.request.query ?? null])),
    local: to !== undefined && LOCAL_HOSTS.has(to.host),
    unknown: !to || !from || pageSite === undefined,
  };
}

/** The start of the confirmation key of header changes (150c, F-05); a hash of the sensitive ops follows. */
export const HEADERS = 'headers:';

export interface SensitiveHeaders {
  /** What a confirmation is for: `headers:` and a hash of the sorted (section, op, lower-cased name) of the sensitive ops. Never header values. */
  key: string;
  /** The sensitive header names (lower case, once each, in order of first use). */
  names: string[];
}

/**
 * The sensitive header ops of a mock (`isSensitiveHeader`, request and response), or undefined when it has none. The key depends on
 * the set of (section, op, name) only, so changing values or non-sensitive headers never makes a mock wait again. Never throws, also on a half-typed draft.
 */
export function sensitiveHeadersOf(m: Pick<MockDef, 'request' | 'response'>): SensitiveHeaders | undefined {
  if (!isObj(m)) return undefined;
  const set = new Set<string>();
  const names: string[] = [];
  for (const section of ['request', 'response'] as const) {
    const part = (m as Record<string, unknown>)[section];
    const list = isObj(part) ? part.headers : undefined;
    if (!Array.isArray(list)) continue;
    for (const h of list as unknown[]) {
      if (!isObj(h) || typeof h.name !== 'string' || typeof h.op !== 'string' || !isSensitiveHeader(h.name)) continue;
      const name = h.name.toLowerCase();
      set.add(`${section}|${h.op}|${name}`);
      if (!names.includes(name)) names.push(name);
    }
  }
  if (set.size === 0) return undefined;
  return { key: HEADERS + sha256(JSON.stringify([...set].sort())), names };
}
