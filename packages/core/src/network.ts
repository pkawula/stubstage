import type { MockDef, SceneDef } from './format';
import { isActive, unsupportedReasons, urlMatches } from './match';

// Network changes: redirects, address and query changes and header changes of real requests, made by Chrome's own
// `declarativeNetRequest` rules. Pure TypeScript, no extension APIs. Never part of the page script or the bridge.
//
// A rule fits the same requests as its mock's conditions, or fewer. Chrome matches a rule again after each redirect, so every
// address change adds a fragment (never sent to a server, not shown by `Response.url`): `#~q` after a query change, `#~r<n><key>`
// after a redirect or text replacement, `#~p<n><key>` between the two steps of a text replacement. The key is the worker's
// own, so a page cannot ask for a marked address itself.
//
// Chrome rules see what the mock does not: the fragment and login details (`user:pass@`). Two `allow` rules keep them out:
// one above all rules for addresses with login details, and one for addresses with a fragment, placed above the rules of
// `regex` urls (which cannot leave the fragment out). The rules of other mocks then come twice: a copy without fragment
// below that `allow` rule, in mock order with the regex rules, and a copy for fragments only above it.

type Pattern = NonNullable<MockDef['match']['url']>;
type HeaderOp = NonNullable<NonNullable<MockDef['request']>['headers']>[number];

export type NetHeader = { header: string; operation: 'append' | 'set'; value: string } | { header: string; operation: 'remove' };
export interface NetRule {
  id: number;
  priority: number;
  condition: {
    regexFilter?: string;
    isUrlFilterCaseSensitive: true;
    resourceTypes: ['xmlhttprequest'];
    initiatorDomains: string[];
    excludedInitiatorDomains?: string[];
    requestMethods?: string[];
    excludedRequestMethods?: string[];
  };
  action:
    | { type: 'allow' }
    | {
        type: 'redirect';
        redirect:
          | { url: string }
          | { regexSubstitution: string }
          | { transform: { fragment: string; queryTransform: { removeParams?: string[]; addOrReplaceParams?: { key: string; value: string }[] } } };
      }
    | { type: 'modifyHeaders'; requestHeaders?: NetHeader[]; responseHeaders?: NetHeader[] };
}

// --- what a mock changes ---
const has = (o: object | undefined): boolean => o !== undefined && Object.keys(o).length > 0;
const some = (a: readonly unknown[] | undefined): boolean => a !== undefined && a.length > 0;

function changes(m: MockDef) {
  const r = m.request;
  const query = r?.query && (has(r.query.set) || some(r.query.remove)) ? r.query : undefined;
  return {
    redirect: r?.redirect,
    replaceUrl: r?.replaceUrl,
    query,
    address: r?.redirect !== undefined || r?.replaceUrl !== undefined || query !== undefined,
    request: r?.headers ?? [],
    response: m.response?.headers ?? [],
  };
}

export const hasNetworkChange = (m: MockDef): boolean => {
  const c = changes(m);
  return c.address || c.request.length > 0 || c.response.length > 0;
};

/** Request headers Chrome can append to (its own list, the same since Chrome 116). */
const APPENDABLE = new Set(
  'accept accept-encoding accept-language access-control-request-headers cache-control connection content-language cookie forwarded if-match if-none-match keep-alive range te trailer transfer-encoding upgrade user-agent via want-digest x-forwarded-for'.split(' '),
);
const METHODS = ['connect', 'delete', 'get', 'head', 'patch', 'post', 'put'];
const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/** The ops of one direction per header, reduced to what they come to when done in order. Chrome only adds after a set or add. */
function folded(ops: readonly HeaderOp[]): Map<string, NetHeader[]> {
  const out = new Map<string, NetHeader[]>();
  for (const op of ops) {
    const header = op.name.toLowerCase();
    const before = out.get(header);
    if (op.op === 'remove') out.set(header, [{ header, operation: 'remove' }]);
    else if (op.op === 'set' || before?.[0]?.operation === 'remove') out.set(header, [{ header, operation: 'set', value: op.value ?? '' }]);
    else out.set(header, [...(before ?? []), { header, operation: 'append', value: op.value ?? '' }]);
  }
  return out;
}

// --- address patterns as regexes ---
const quote = (s: string): string => s.replace(/[\\.+*?()|[\]{}^$]/g, '\\$&');
const noFragment = (s: string): string => (s.includes('#') ? s.slice(0, s.indexOf('#')) : s);
const HOST = '^https?://[^/?#]+';
/** End of an address: no fragment, or the page's own (never one of ours). */
const END = '(?:#(?:[^~].*)?)?$';
/** Same, or after a query change (which does not change what a condition without a query sees). */
const END_Q = '(?:#(?:~q|[^~].*)?)?$';
/** The same two, for addresses with a fragment only. */
const FRAG = '#(?:[^~].*)?$';
const FRAG_Q = '#(?:~q|[^~].*)?$';
/** An address with login details. */
const LOGIN = '^https?://[^/?#]*@';

function canonical(value: string): URL | undefined {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}

/** The pattern looks at the query of the address. */
const usesQuery = (p: Pattern | undefined): boolean => p !== undefined && (p.type === 'contains' || p.type === 'regex' || (p.type !== 'param' && noFragment(p.value).includes('?')));

/** The regex of an address without its end, or undefined when no address can fit. Not for `regex` patterns. */
function body(p: Pattern | undefined): string | undefined {
  if (!p) return '^https?://[^#]*';
  const value = noFragment(p.value);
  const query = usesQuery(p) ? '' : '(?:\\?[^#]*)?';
  const start = value.startsWith('/') ? HOST : '^';
  if (p.type === 'contains') return `^[^#]*${quote(value)}${value.endsWith('?') ? '[^#]' : ''}[^#]*`;
  if (p.type === 'param') {
    if (value.includes('?')) return undefined;
    const origin = value.startsWith('/') ? '' : /^[^/]*\/\/[^/]*|^[^/]*/.exec(value)![0];
    const path = value.slice(origin.length) || '/';
    const parts = path.split('/').map((s) => (s.length > 1 && s.startsWith(':') ? '[^/?#]+' : quote(s)));
    return `${start}${quote(origin.toLowerCase())}${parts.join('/')}${query}`;
  }
  if (p.type === 'exact') {
    const u = value.startsWith('/') ? undefined : canonical(value);
    const want = u ? (u.origin === 'null' ? value : u.origin + u.pathname + (usesQuery(p) ? u.search : '')) : value;
    return want.endsWith('?') ? undefined : start + quote(want) + query;
  }
  // wildcard: a `?` at the very end of an address is no query, so a pattern must not end on it.
  const any = usesQuery(p) ? '[^#]' : '[^?#]';
  const bare = value.replace(/\*+$/, '');
  if (bare.endsWith('?') && bare === value) return undefined;
  const tail = bare === value ? '' : bare.endsWith('?') ? `${any}+` : `${any}*`;
  return start + bare.split(/\*+/).map(quote).join(`${any}*`) + tail + query;
}

/** A `regex` url Chrome must use as it is (it then also sees the fragment). */
const isRegex = (p: Pattern | undefined): boolean => p?.type === 'regex' && p.value !== '';

/** The address filter of a rule (undefined: any address). `null` when no address can fit. `fragment`: only addresses with one. */
export function filterOf(p: Pattern | undefined, end: 'address' | 'headers', fragment = false): string | undefined | null {
  if (p?.type === 'regex') return p.value === '' ? filterOf(undefined, end, fragment) : fragment ? null : p.value;
  const q = end === 'headers' && !usesQuery(p);
  if (!p && end === 'headers') return fragment ? '#' : undefined;
  const b = body(p);
  return b === undefined ? null : b + (fragment ? (q ? FRAG_Q : FRAG) : q ? END_Q : END);
}

/** The url can fit addresses with login details (a free part before the path, or no fixed start). */
const seesLogin = (p: Pattern | undefined): boolean => p !== undefined && (p.type === 'contains' || isRegex(p) || (p.type === 'wildcard' && !noFragment(p.value).startsWith('/')));

/** The literal text in a pattern, in pieces. */
function fixedText(p: Pattern | undefined): string[] {
  if (!p || p.type === 'regex') return [];
  const value = noFragment(p.value);
  if (p.type === 'wildcard') return value.split('*');
  if (p.type === 'param') return value.split(/(?<=\/):[^/]+/);
  const u = p.type === 'exact' && !value.startsWith('/') ? canonical(value) : undefined;
  return [u && u.origin !== 'null' ? u.origin + u.pathname + u.search : value];
}

/** The scheme, host and port the pattern names, when it names exactly one. */
function originOf(p: Pattern | undefined): string | undefined {
  if (!p || p.type === 'regex') return undefined;
  const first = fixedText(p)[0] ?? '';
  // Up to the first `/` after the host, so a `*` cannot be part of the host. `contains` can be anywhere in the address (its query too).
  if (p.type === 'contains' || !/^https?:\/\/[^/?#]+(\/|$)/i.test(first) || (p.type === 'wildcard' && !/^https?:\/\/[^/?#]+\//i.test(first))) return undefined;
  return canonical(first)?.origin;
}

// --- page URL: Chrome knows only the host of the page that asks ---
const ALL_PAGES = /^(\*+|\/\*+|\*+(:\/)?\/\*+|\*+\/\/\*+)$/;
const pageIsAll = (p: Pattern): boolean => p.type === 'wildcard' && ALL_PAGES.test(noFragment(p.value));

/** A page URL that does not depend on port, path or query (those are not known to a network rule). */
function pageUsable(p: Pattern): boolean {
  const value = noFragment(p.value);
  if (p.type === 'wildcard') return pageIsAll(p) || (/\*$/.test(value) && /^((https?|\*)?:?\/\/)?[^/?:]+$/i.test(value.replace(/\*+$/, '')));
  return p.type === 'contains' && /^((https?)?:?\/\/)?[^/?:#]+$/i.test(value);
}
/** Every page of this scheme and host fits, whatever its port and path (`pageUsable` made sure the pattern names neither). */
const pageFits = (p: Pattern, scheme: string, host: string): boolean => pageIsAll(p) || urlMatches(p, `${scheme}://${host}`).pass;

// --- reasons to skip ---
/** Why Chrome rules cannot do what the mock asks (empty: they can). The mock is then skipped as a whole. Quotes no values. */
export function networkReasons(m: MockDef): string[] {
  if (!hasNetworkChange(m)) return [];
  const { match: c } = m;
  const n = changes(m);
  const out: string[] = [];
  const only = 'network changes can only use methods, url and page URL conditions';
  for (const k of ['query', 'headers', 'body'] as const) if (c[k] !== undefined && (k === 'body' || has(c[k]))) out.push(`match.${k}: ${only}`);
  for (const method of c.methods ?? []) {
    if (method.toLowerCase() === 'options') out.push('match.methods: OPTIONS cannot be used, Chrome would also change its own preflight requests');
    else if (!METHODS.includes(method.toLowerCase())) out.push(`match.methods: Chrome rules cannot pick the method ${method}`);
  }
  if (c.url && filterOf(c.url, 'address') === null) out.push('match.url: no address can fit it');
  if (c.pageUrl && !pageUsable(c.pageUrl)) {
    out.push('match.pageUrl: Chrome rules know the host of a page, not its port, path or query. Use a wildcard that ends right after the host, like http://app.test*');
  }
  for (const [label, ops] of [['request', n.request], ['response', n.response]] as const) {
    for (const op of ops) {
      if (!TOKEN.test(op.name)) out.push(`${label}.headers: a header name is not valid`);
      else if (op.value !== undefined && /[\r\n\0]/.test(op.value)) out.push(`${label}.headers: the value of ${op.name} is not valid`);
      else if (op.op === 'add' && label === 'request' && !APPENDABLE.has(op.name.toLowerCase())) out.push(`request.headers: Chrome cannot add to ${op.name}, use set`);
    }
  }
  if (n.redirect !== undefined) {
    const to = canonical(n.redirect);
    if (!to || (to.protocol !== 'http:' && to.protocol !== 'https:') || !/^https?:\/\//i.test(n.redirect)) out.push('request.redirect: must be a full http or https address');
    else if (!c.url || urlMatches(c.url, targetOf(n)).pass || urlMatches(c.url, n.redirect).pass) out.push('request.redirect: the new address fits its own url');
  }
  if (n.replaceUrl) {
    const { find, with: to } = n.replaceUrl;
    if (n.redirect !== undefined || n.query) out.push('request.replaceUrl: cannot be used with another address change');
    if (c.url?.type === 'regex') out.push('request.replaceUrl: cannot be used with a regex url');
    else if (!fixedText(c.url).some((t) => t.includes(find))) out.push('request.replaceUrl: find must be inside the fixed text of url');
    if (to.includes(find)) out.push('request.replaceUrl: with must not contain find');
  }
  if (out.length === 0 && n.address && n.request.length + n.response.length > 0) {
    if (n.replaceUrl && hostOpen(m)) out.push('request.replaceUrl: with header changes, the new host must end inside the fixed text of url (with a / after it), else it depends on the request');
    else if (n.replaceUrl && newOrigin(m) === undefined) out.push('request.replaceUrl: with header changes, url must name a host (exact, wildcard or param)');
    if (n.query && n.redirect === undefined && usesQuery(c.url)) out.push('request.query: with header changes, url must not look at the query (use exact, wildcard or param without ?)');
  }
  return out;
}

/** The address a redirect goes to, with the query changes of the mock. Without a fragment. */
function targetOf(n: ReturnType<typeof changes>): string {
  const u = new URL(n.redirect!);
  u.hash = '';
  for (const k of n.query?.remove ?? []) u.searchParams.delete(k);
  for (const [k, v] of Object.entries(n.query?.set ?? {})) u.searchParams.set(k, v);
  return u.href;
}

/** An address whose host and port end with `/`, `?`, `#` or `\\`: the free part of a url cannot become part of its host. */
const CLOSED = /^https?:\/\/[^/?#\\]*[/?#\\]/i;

/** The text a replacement leaves before the free part of the url, when it names a host. */
function replacedStart(m: MockDef): string | undefined {
  const { replaceUrl } = changes(m);
  if (!replaceUrl || !originOf(m.match.url)) return undefined;
  const first = fixedText(m.match.url)[0]!;
  const at = first.indexOf(replaceUrl.find);
  return at === -1 ? first : first.slice(0, at) + replaceUrl.with + first.slice(at + replaceUrl.find.length);
}

/** The replacement leaves the host open at its end, so the real host or port depends on the request (`app.test/` to `staging.test.`). */
const hostOpen = (m: MockDef): boolean => {
  const to = replacedStart(m);
  return to !== undefined && !CLOSED.test(to);
};

/** Where a text replacement sends requests, when that is always the same scheme, host and port. Never a guess. */
function newOrigin(m: MockDef): string | undefined {
  const to = replacedStart(m);
  const u = to === undefined || !CLOSED.test(to) ? undefined : canonical(to);
  return u && (u.protocol === 'http:' || u.protocol === 'https:') ? u.origin : undefined;
}

// --- the copy of the mocks for pages ---
/** A mock without its network changes: they are made by Chrome, so a page never sees their values. */
export function withoutNetworkChanges(m: MockDef): MockDef {
  if (!m.request && !m.response) return m;
  const { request, response, ...rest } = m;
  const out: MockDef = rest;
  if (request?.body) out.request = { body: request.body };
  if (response && (response.status !== undefined || response.body)) {
    out.response = { ...(response.status === undefined ? {} : { status: response.status }), ...(response.body ? { body: response.body } : {}) };
  }
  return out;
}

/** The mocks a page may get: active, usable as a whole, without network changes. Order is kept. */
export const pageMocks = (file: { mocks: readonly MockDef[]; scenes: readonly SceneDef[] }): MockDef[] =>
  file.mocks.filter((m) => isActive(m, file.scenes) && unsupportedReasons(m).length === 0).map(withoutNetworkChanges);

// --- sites ---
export interface Access {
  /** What Chrome has granted (match patterns). */
  origins: readonly string[];
  /** Sites switched off (`http://host/*`). */
  off: readonly string[];
}
interface Grant {
  scheme: '*' | 'http' | 'https';
  /** The host, or its parent for a `*.` grant. */
  host: string;
  sub: boolean;
}

function grantsOf(origins: readonly string[]): Grant[] {
  return origins.flatMap((o): Grant[] => {
    const m = /^(\*|https?):\/\/(\*\.)?([^/*:]+)(?::[^/]*)?\//.exec(o);
    return m ? [{ scheme: m[1] as Grant['scheme'], sub: m[2] !== undefined, host: m[3]!.toLowerCase() }] : [];
  });
}
const covers = (g: Grant, host: string): boolean => g.host === host || (g.sub && host.endsWith(`.${g.host}`));
const under = (host: string, parent: string): boolean => host.endsWith(`.${parent}`);

/** The hosts whose pages a rule of this mock is for. Chrome counts subdomains too, so those that must stay out are listed. */
function hostsFor(p: Pattern | undefined, access: Access): { hosts: string[]; not: string[] } {
  const grants = grantsOf(access.origins);
  const off = new Set(
    access.off.flatMap((o) => grantsOf([o])).filter((x) => grants.some((g) => covers(g, x.host) && (g.scheme === '*' || g.scheme === x.scheme))).map((x) => x.host),
  );
  const all = [...new Set(grants.map((g) => g.host))];
  const in_ = all.filter((h) => {
    if (off.has(h)) return false;
    if (!p || pageIsAll(p)) return true;
    // Unknown subdomains (a `*.` grant) cannot be told apart from the page's host.
    if (grants.some((g) => g.sub && (g.host === h || under(g.host, h) || under(h, g.host)))) return false;
    const schemes = new Set(grants.filter((g) => covers(g, h)).flatMap((g) => (g.scheme === '*' ? ['http', 'https'] : [g.scheme])));
    return [...schemes].every((s) => pageFits(p, s, h));
  });
  const not = [...new Set([...all, ...off])].filter((h) => !in_.includes(h) && in_.some((i) => under(h, i)));
  return { hosts: in_.sort(), not: not.sort() };
}

// --- clashes ---
/** False only when no request can fit both conditions. */
export function mayMeet(a: MockDef['match'], b: MockDef['match']): boolean {
  const methods = (m: MockDef['match']) => (some(m.methods) ? m.methods!.map((x) => x.toUpperCase()) : undefined);
  const ma = methods(a);
  const mb = methods(b);
  if (ma && mb && !ma.some((x) => mb.includes(x))) return false;
  const p = a.url;
  const q = b.url;
  if (!p || !q) return true;
  const op = originOf(p);
  const oq = originOf(q);
  if (op && oq && op !== oq) return false;
  for (const [one, two] of [[p, q], [q, p]] as const) {
    if (one.type !== 'exact') continue;
    const value = noFragment(one.value);
    const path = value.startsWith('/');
    const known = path ? originOf(two) : undefined;
    // A path alone stands for every host: it can only be tried on a pattern that names one host, or none.
    if (path && !known && !(two.type === 'exact' || two.type === 'param' || two.type === 'wildcard')) continue;
    if (path && !known && !noFragment(two.value).startsWith('/')) continue;
    const full = usesQuery(one) || !usesQuery(two);
    const address = path ? `${known ?? 'http://any.invalid'}${value}` : value;
    if (full && canonical(address) && !urlMatches(two, address).pass) return false;
  }
  // Different text before the first free part.
  const text = (x: Pattern) => (x.type === 'contains' || x.type === 'regex' ? undefined : (fixedText(x)[0] ?? ''));
  const tp = text(p);
  const tq = text(q);
  if (tp !== undefined && tq !== undefined && ((op && oq) || (tp.startsWith('/') && tq.startsWith('/')))) {
    const path = (t: string) => t.replace(/^https?:\/\/[^/]*/i, '');
    const x = path(tp);
    const y = path(tq);
    const n = Math.min(x.length, y.length);
    if (x.slice(0, n) !== y.slice(0, n)) return false;
  }
  if (p.type === 'param' && q.type === 'param') {
    const parts = (x: Pattern) => noFragment(x.value).replace(/^https?:\/\/[^/]*/i, '').split('/');
    const x = parts(p);
    const y = parts(q);
    const free = (s: string) => s.length > 1 && s.startsWith(':');
    if (x.length !== y.length || x.some((s, i) => !free(s) && !free(y[i]!) && s !== y[i])) return false;
  }
  return true;
}

export interface Clash {
  /** The other mock. */
  id: string;
  name: string;
  /** This mock is the earlier one, so it wins. */
  wins: boolean;
  message: string;
}

// --- the plan ---
export interface NetPlan {
  /** One entry for each mock with network changes that is on (and in a scene that is on), in order. */
  mocks: {
    id: string;
    name: string;
    /** Why the mock is skipped as a whole. */
    reasons: string[];
    clashes: Clash[];
    /** Site patterns the rule needs access to. */
    targets: string[];
    /** Allowed sites whose pages the rule is for. */
    hosts: string[];
    rules: NetRule[];
  }[];
  /** Rules of no single mock, all `allow`: they keep address changes from following each other, and keep fragments and login
   * details away from rules that would see them. */
  shared: NetRule[];
}

export const ADD_LEFT_OUT = 'Its "add" to that header is left out, because Chrome would add both.';

/**
 * Turns the saved mocks into Chrome rules. Rule ids are 1, 2, 3 and so on. `without` are mocks Chrome refused. `key` goes into
 * the markers (letters and digits after a dot, or empty).
 */
export function planNetwork(file: { mocks: readonly MockDef[]; scenes: readonly SceneDef[] }, access: Access, without: ReadonlySet<string> = new Set(), key = ''): NetPlan {
  const wanted = file.mocks.filter((m) => isActive(m, file.scenes) && hasNetworkChange(m));
  const out: NetPlan = { mocks: [], shared: [] };
  interface Live { m: MockDef; entry: NetPlan['mocks'][number]; n: ReturnType<typeof changes>; req: Map<string, NetHeader[]>; res: Map<string, NetHeader[]>; hosts: ReturnType<typeof hostsFor> }
  const live: Live[] = [];
  for (const m of wanted) {
    const reasons = unsupportedReasons(m);
    const entry: NetPlan['mocks'][number] = { id: m.id, name: m.name, reasons, clashes: [], targets: reasons.length ? [] : targetsOf(m), hosts: [], rules: [] };
    out.mocks.push(entry);
    if (reasons.length > 0 || without.has(m.id)) continue;
    const n = changes(m);
    const hosts = hostsFor(m.match.pageUrl, access);
    entry.hosts = hosts.hosts;
    live.push({ m, entry, n, req: folded(n.request), res: folded(n.response), hosts });
  }

  live.forEach((late, j) => {
    for (const early of live.slice(0, j)) {
      const both = [...(early.n.address && late.n.address ? ['the address'] : [])];
      const shared: [Map<string, NetHeader[]>, string][] = [];
      for (const [x, y, label] of [[early.req, late.req, 'request'], [early.res, late.res, 'response']] as const) {
        for (const name of y.keys()) {
          if (!x.has(name)) continue;
          both.push(`the ${label} header ${name}`);
          shared.push([y, name]);
        }
      }
      if (both.length === 0 || !mayMeet(early.m.match, late.m.match) || !sitesMeet(early.m.match.pageUrl, late.m.match.pageUrl, early.hosts, late.hosts)) continue;
      const what = both.join(', ');
      const left = shared.filter(([map, name]) => map.get(name)?.some((h) => h.operation === 'append'));
      for (const [map, name] of left) map.delete(name);
      early.entry.clashes.push({ id: late.m.id, name: late.m.name, wins: true, message: `Clashes with "${late.m.name}": both change ${what}. This mock is earlier, so it wins.` });
      late.entry.clashes.push({
        id: early.m.id,
        name: early.m.name,
        wins: false,
        message: `Clashes with "${early.m.name}": both change ${what}. "${early.m.name}" is earlier, so it wins.${left.length ? ` ${ADD_LEFT_OUT}` : ''}`,
      });
    }
  });

  let id = 0;
  const total = live.length;
  let marked = false;
  const used = live.filter((l) => l.hosts.hosts.length > 0);
  const regexLive = used.some((l) => isRegex(l.m.match.url));
  // Priorities, low to high: address rules; header rules without fragment; the fragment `allow` rule; the fragment copies
  // of address rules; second steps; the marker `allow` rule; header rules that may see fragments; the login `allow` rule.
  // Without a regex url the fragment parts are not needed, and each rule is made once (in the higher place).
  const lift = regexLive ? 2 * total + 1 : 0;
  const base = (hosts: Live['hosts'], methods?: readonly string[]): Omit<NetRule['condition'], 'regexFilter'> => ({
    isUrlFilterCaseSensitive: true,
    resourceTypes: ['xmlhttprequest'],
    initiatorDomains: hosts.hosts,
    ...(hosts.not.length ? { excludedInitiatorDomains: hosts.not } : {}),
    // Chrome's own preflight requests (OPTIONS) are never the page's.
    ...(some(methods) ? { requestMethods: [...new Set(methods!.map((x) => x.toLowerCase()))].sort() } : { excludedRequestMethods: ['options'] }),
  });
  live.forEach(({ m, entry, n, req, res, hosts }, i) => {
    if (hosts.hosts.length === 0) return;
    const add = (priority: number, regexFilter: string | undefined, action: NetRule['action']) =>
      void entry.rules.push({ id: ++id, priority, condition: { ...base(hosts, m.match.methods), ...(regexFilter === undefined ? {} : { regexFilter }) }, action });
    const p = m.match.url;
    // A rule that can fit a page's own fragment. With a regex url live, it comes twice (see the top of this file).
    const either = (low: number, high: number, end: 'address' | 'headers', action: NetRule['action'], filter = (fragment: boolean) => filterOf(p, end, fragment) ?? undefined) => {
      if (!regexLive) return add(high, filter(false), action);
      add(low, filter(false), action);
      if (!isRegex(p)) add(high, filter(true), action);
    };
    // Earlier mocks first. Second steps of a replacement go before any other address change; header rules stay above the guard.
    const address = total - i;
    const second = lift + total + 1;
    const headers = lift + total + 2 + (total - i);
    const mark = `~r${i}${key}`;
    let headerFilter: string | undefined;
    if (n.redirect !== undefined) {
      const to = targetOf(n);
      either(address, lift + address, 'address', { type: 'redirect', redirect: { url: `${to}#${mark}` } });
      headerFilter = `^${quote(to)}#${quote(mark)}$`;
    } else if (n.replaceUrl) {
      const step = `~p${i}${key}`;
      either(address, lift + address, 'address', { type: 'redirect', redirect: { regexSubstitution: `\\1#${step}` } }, (fragment) => `^(${body(p)!.slice(1)})${fragment ? FRAG : END}`);
      add(second, `^([^#]*?)${quote(n.replaceUrl.find)}([^#]*)#${quote(step)}$`, { type: 'redirect', redirect: { regexSubstitution: `\\1${n.replaceUrl.with.replace(/\\/g, '\\\\')}\\2#${mark}` } });
      const origin = newOrigin(m);
      if (origin) headerFilter = `^${quote(origin)}/[^#]*#${quote(mark)}$`;
    } else if (n.query) {
      const set = Object.entries(n.query.set ?? {}).sort(([a], [b]) => (a < b ? -1 : 1));
      // Removed first, then added at the end: Chrome alone would change only the first of several.
      const remove = [...new Set([...(n.query.remove ?? []), ...set.map(([k]) => k)])].sort();
      either(address, lift + address, 'address', {
        type: 'redirect',
        redirect: {
          transform: {
            fragment: '#~q',
            queryTransform: { removeParams: remove, ...(set.length ? { addOrReplaceParams: set.map(([key, value]) => ({ key, value })) } : {}) },
          },
        },
      });
    }
    marked ||= n.address;
    const requestHeaders = [...req.values()].flat();
    const responseHeaders = [...res.values()].flat();
    if (requestHeaders.length + responseHeaders.length > 0) {
      const action: NetRule['action'] = {
        type: 'modifyHeaders',
        ...(requestHeaders.length ? { requestHeaders } : {}),
        ...(responseHeaders.length ? { responseHeaders } : {}),
      };
      // A marker filter fits only marked addresses, which no regex rule may see: it needs no copy.
      if (headerFilter !== undefined) add(headers, headerFilter, action);
      else either(total + (total - i), headers, 'headers', action);
    }
  });
  const allHosts = [...new Set(used.flatMap((l) => l.hosts.hosts))].sort();
  const allow = (priority: number, regexFilter: string) => void out.shared.push({ id: ++id, priority, condition: { ...base({ hosts: allHosts, not: [] }), regexFilter }, action: { type: 'allow' } });
  if (allHosts.length > 0) {
    if (marked) allow(lift + total + 2, `#~(?:q|r[0-9]+${quote(key)})$`);
    if (regexLive) allow(2 * total + 1, '#');
    if (used.some((l) => seesLogin(l.m.match.url))) allow(lift + 2 * total + 3, LOGIN);
  }
  return out;
}

/** Some allowed page can be asked by both. */
function sitesMeet(p: Pattern | undefined, q: Pattern | undefined, a: { hosts: string[] }, b: { hosts: string[] }): boolean {
  if (!p && !q) return true;
  return a.hosts.some((h) => b.hosts.some((k) => h === k || under(h, k) || under(k, h)));
}

/** The sites a rule of this mock needs access to, as far as its conditions name them. */
function targetsOf(m: MockDef): string[] {
  const n = changes(m);
  const out = new Set<string>();
  const put = (origin: string | undefined) => {
    const u = origin === undefined ? undefined : canonical(origin);
    if (u) out.add(`${u.protocol}//${u.hostname}/*`);
  };
  put(originOf(m.match.url));
  if (n.request.length + n.response.length > 0) {
    if (n.redirect !== undefined) put(canonical(n.redirect)?.origin);
    put(newOrigin(m));
  }
  return [...out];
}

/** True when Chrome's grants cover the site pattern (`http://host/*`). */
export function isGranted(pattern: string, origins: readonly string[]): boolean {
  if (origins.some((o) => o === '<all_urls>' || o === '*://*/*' || o === `${pattern.split(':')[0]}://*/*`)) return true;
  const [want] = grantsOf([pattern]);
  return want !== undefined && grantsOf(origins).some((g) => covers(g, want.host) && (g.scheme === '*' || g.scheme === want.scheme));
}

/** Headers about sign-in, cookies or browser protection: the import preview marks them. */
const SENSITIVE = /^(authorization|proxy-authorization|www-authenticate|cookie|set-cookie|origin|referer|referrer-policy|permissions-policy|content-security-policy.*|strict-transport-security|x-frame-options|x-content-type-options|x-xss-protection|access-control-.*|cross-origin-.*|sec-.*)$/i;
export const isSensitiveHeader = (name: string): boolean => SENSITIVE.test(name);
