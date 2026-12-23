import { compile, MAX_REGEX_INPUT } from './match';
import type { NetHeader, NetPlan, NetRule } from './network';

// Does what Chrome's `declarativeNetRequest` does with the rules of `planNetwork`, for a browser without the extension
// (the headless runner). Only the parts of Chrome's rules that `planNetwork` uses. Pure TypeScript, no browser APIs.
// Which hosts a rule is for is decided by the plan, so make one plan for each host that asks.

export interface NetRequest {
  method: string;
  /** With its fragment: the plan marks changed addresses there. */
  url: string;
}
export type HeaderList = { name: string; value: string }[];

export interface NetResult {
  /** Where the request goes instead (with the marker as its fragment). It then asks again, and no other field counts. */
  redirect?: string;
  /** Header changes, in the order to do them. */
  request: NetHeader[];
  response: NetHeader[];
}

const fits = (rule: NetRule, { method, url }: NetRequest): boolean => {
  const { requestMethods, excludedRequestMethods, regexFilter } = rule.condition;
  const m = method.toLowerCase();
  if ((requestMethods && !requestMethods.includes(m)) || excludedRequestMethods?.includes(m)) return false;
  return regexFilter === undefined || (url.length <= MAX_REGEX_INPUT && (compile(regexFilter)?.matcher(url).find() ?? false));
};

/** As Chrome escapes the keys and values of a query change. */
const escaped = (s: string): string => encodeURIComponent(s.replace(/\p{Surrogate}/gu, '\uFFFD')).replace(/%20/g, '+');

function target(rule: NetRule & { action: { type: 'redirect' } }, url: string): string {
  const to = rule.action.redirect;
  if ('url' in to) return to.url;
  if ('regexSubstitution' in to) {
    const m = compile(rule.condition.regexFilter!)!.matcher(url);
    m.find();
    return new URL(to.regexSubstitution.replace(/\\([\\0-9])/g, (_, c: string) => (c === '\\' ? '\\' : (m.group(Number(c)) ?? '')))).href;
  }
  const { removeParams = [], addOrReplaceParams = [] } = to.transform.queryTransform;
  const gone = new Set(removeParams.map(escaped));
  const u = new URL(url);
  const parts = u.search.slice(1).replace(/&$/, '').split('&');
  const kept = u.search === '' ? [] : parts.filter((part) => !gone.has(part.split('=', 1)[0]!));
  // Chrome writes a changed query anew, every part with its `=`.
  if (kept.length < parts.length || addOrReplaceParams.length > 0) {
    u.search = [...kept.map((part) => (part.includes('=') ? part : `${part}=`)), ...addOrReplaceParams.map((p) => `${escaped(p.key)}=${escaped(p.value)}`)].join('&');
  }
  u.hash = to.transform.fragment;
  return u.href;
}

const isRedirect = (r: NetRule): r is NetRule & { action: { type: 'redirect' } } => r.action.type === 'redirect';

/** What the rules do to a request. */
export function runNetwork(plan: NetPlan, asked: NetRequest): NetResult {
  const rules = [...plan.mocks.flatMap((m) => m.rules), ...plan.shared].sort((a, b) => b.priority - a.priority);
  let { url } = asked;
  // The rules stop by themselves (markers); the limit is Chrome's own for redirects.
  for (let i = 0; i < 20; i++) {
    const first = rules.find((r) => r.action.type !== 'modifyHeaders' && fits(r, { ...asked, url }));
    const to = first && isRedirect(first) ? target(first, url) : url;
    if (to === url) break;
    url = to;
  }
  const out: NetResult = { request: [], response: [] };
  if (url !== asked.url) return { ...out, redirect: url };

  const done = { request: new Map<string, NetHeader['operation']>(), response: new Map<string, NetHeader['operation']>() };
  for (const rule of rules) {
    if (rule.action.type === 'redirect' || !fits(rule, asked)) continue;
    // An `allow` rule keeps out every rule below it.
    if (rule.action.type === 'allow') break;
    for (const [side, ops] of [['request', rule.action.requestHeaders], ['response', rule.action.responseHeaders]] as const) {
      for (const op of ops ?? []) {
        // Rules higher up come first: after a remove nothing, after a set or add only another add.
        const before = done[side].get(op.header);
        if (before === 'remove' || (before && op.operation !== 'append')) continue;
        done[side].set(op.header, op.operation);
        out[side].push(op);
      }
    }
  }
  return out;
}

/** The headers after the changes. A value added to a request header is joined to the old one, as in Chrome. */
export function changeHeaders(headers: HeaderList, ops: readonly NetHeader[], side: 'request' | 'response'): HeaderList {
  let out = [...headers];
  for (const op of ops) {
    const same = (h: HeaderList[number]) => h.name.toLowerCase() === op.header;
    const old = out.filter(same);
    if (op.operation !== 'append' || side === 'request') out = out.filter((h) => !same(h));
    if (op.operation === 'remove') continue;
    const joined = op.operation === 'append' && side === 'request' ? [...old.map((h) => h.value), op.value].join(SEPARATORS[op.header] ?? ', ') : op.value;
    out.push({ name: op.header, value: joined });
  }
  return out;
}
const SEPARATORS: Record<string, string> = { cookie: '; ', 'user-agent': ' ' };
