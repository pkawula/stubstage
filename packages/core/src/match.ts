import { RE2JS } from 're2js';
import type { MockDef, SceneDef } from './format';
import { networkReasons } from './network';

// Types only come from ./format, so the page script never bundles the validator.
type MatchDef = NonNullable<MockDef['match']>;
type UrlPatternDef = NonNullable<MatchDef['url']>;
type StringConditionDef = NonNullable<MatchDef['query']>[string];

/** Regex input longer than this (in characters) is a non-match, so one request cannot hog the page. */
export const MAX_REGEX_INPUT = 64 * 1024;

/** What a mock is tried against. `body` is undefined when it is missing or unreadable. */
export interface RequestSample {
  method: string;
  /** Absolute URL. */
  url: string;
  headers?: Record<string, string | readonly string[]>;
  body?: string;
  /** The requesting frame's own address at request time. */
  pageUrl?: string;
}

/** Result of one condition: pass or fail, with what was expected and what was seen. */
export interface ConditionReport {
  /** `methods`, `url`, `pageUrl`, `body`, `query.<key>` or `headers.<name>`. */
  condition: string;
  pass: boolean;
  expected: unknown;
  actual: unknown;
  /** Plain reason when something special happened, e.g. regex input too large. */
  detail?: string;
}

// --- regex (linear-time engine only) ---
const compiled = new Map<string, RE2JS | null>();

function compile(pattern: string): RE2JS | null {
  let re = compiled.get(pattern);
  if (re === undefined) {
    try {
      re = RE2JS.compile(pattern);
    } catch {
      re = null;
    }
    if (compiled.size > 500) compiled.clear();
    compiled.set(pattern, re);
  }
  return re;
}

/** `found` is true when the pattern matches anywhere. `problem` says why it could not be tried. */
function regexFind(pattern: string, input: string): { found: boolean; problem?: string } {
  if (input.length > MAX_REGEX_INPUT) return { found: false, problem: 'Input is longer than 64 KB, so the regex was not run' };
  const re = compile(pattern);
  if (!re) return { found: false, problem: 'Regex is not valid' };
  return { found: re.matcher(input).find() };
}

// --- URL patterns ---
function splitUrl(url: string): { origin: string; path: string; search: string } | undefined {
  try {
    const u = new URL(url);
    return { origin: u.origin, path: u.pathname, search: u.search };
  } catch {
    return undefined;
  }
}

function dropFragment(s: string): string {
  const i = s.indexOf('#');
  return i === -1 ? s : s.slice(0, i);
}

function wildcardFind(pattern: string, input: string): boolean {
  // Linear-time: literal pieces are quoted and the whole is matched on the safe engine.
  const source = '^' + pattern.split('*').map((p) => RE2JS.quote(p)).join('(?s:.*)') + '$';
  const re = compile(source);
  return re ? re.matcher(input).find() : false;
}

function paramMatch(pattern: string, path: string): boolean {
  const want = pattern.split('/');
  const got = path.split('/');
  if (want.length !== got.length) return false;
  return want.every((w, i) => (w.length > 1 && w.startsWith(':') ? got[i] !== '' : w === got[i]));
}

/** Plain pass/fail of a URL pattern against an absolute URL. */
export function urlMatches(pattern: UrlPatternDef, rawUrl: string): { pass: boolean; detail?: string } {
  const url = dropFragment(rawUrl);
  const parts = splitUrl(url);
  if (!parts) return { pass: false, detail: 'Not a valid absolute URL' };
  const full = parts.origin + parts.path + parts.search;

  if (pattern.type === 'regex') {
    const r = regexFind(pattern.value, full);
    return r.problem ? { pass: false, detail: r.problem } : { pass: r.found };
  }
  const value = dropFragment(pattern.value);
  if (pattern.type === 'contains') return { pass: full.includes(value) };

  if (pattern.type === 'param') {
    if (value.startsWith('/')) return { pass: paramMatch(value, parts.path) };
    const at = value.indexOf('/', value.indexOf('//') + 2);
    const origin = at === -1 ? value : value.slice(0, at);
    const path = at === -1 ? '/' : value.slice(at);
    return { pass: origin.toLowerCase() === parts.origin && paramMatch(path, parts.path) };
  }

  // exact and wildcard: the query counts only when the pattern has a `?`.
  const withQuery = value.includes('?');
  let subject: string;
  let want = value;
  if (value.startsWith('/')) subject = parts.path + (withQuery ? parts.search : '');
  else {
    subject = parts.origin + parts.path + (withQuery ? parts.search : '');
    if (pattern.type === 'exact') {
      // Same spelling as the browser uses for the request (host case, empty path).
      const canon = splitUrl(value);
      if (canon) want = canon.origin + canon.path + (withQuery ? canon.search : '');
    }
  }
  return { pass: pattern.type === 'exact' ? subject === want : wildcardFind(want, subject) };
}

// --- strings ---
function stringChecks(c: StringConditionDef, values: readonly string[]): { pass: boolean; detail?: string } {
  if (c.absent) return { pass: values.length === 0 };
  if (values.length === 0) return { pass: false };
  let problem: string | undefined;
  const pass = values.some((val) => {
    if (c.equals !== undefined && val !== c.equals) return false;
    if (c.contains !== undefined && !val.includes(c.contains)) return false;
    if (c.regex !== undefined) {
      const r = regexFind(c.regex, val);
      if (r.problem) problem = r.problem;
      if (!r.found) return false;
    }
    return true;
  });
  return problem && !pass ? { pass, detail: problem } : { pass };
}

function headerValues(headers: RequestSample['headers'], name: string): string[] {
  const out: string[] = [];
  const want = name.toLowerCase();
  for (const [k, v] of Object.entries(headers ?? {})) {
    if (k.toLowerCase() === want) out.push(...(typeof v === 'string' ? [v] : v));
  }
  return out;
}

// --- body ---
function jsonContains(have: unknown, want: unknown): boolean {
  if (Array.isArray(want)) return Array.isArray(have) && have.length === want.length && want.every((w, i) => jsonEqual(have[i], w));
  if (typeof want === 'object' && want !== null) {
    if (typeof have !== 'object' || have === null || Array.isArray(have)) return false;
    const h = have as Record<string, unknown>;
    return Object.entries(want).every(([k, w]) => Object.hasOwn(h, k) && jsonContains(h[k], w));
  }
  return have === want;
}

/** Arrays inside must be equal, so nested values compare exactly. */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => jsonEqual(x, b[i]));
  }
  if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && jsonEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return a === b;
}

function bodyCheck(c: NonNullable<MatchDef['body']>, body: string | undefined): { pass: boolean; detail?: string } {
  if (body === undefined) return { pass: false, detail: 'No readable body' };
  if (c.equals !== undefined && body !== c.equals) return { pass: false };
  if (c.contains !== undefined && !body.includes(c.contains)) return { pass: false };
  if (c.regex !== undefined) {
    const r = regexFind(c.regex, body);
    if (!r.found) return r.problem ? { pass: false, detail: r.problem } : { pass: false };
  }
  if (c.json !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      return { pass: false, detail: 'Body is not JSON' };
    }
    if (!jsonContains(parsed, c.json)) return { pass: false };
  }
  return { pass: true };
}

const cut = (s: string | undefined): string | undefined => (s !== undefined && s.length > 200 ? s.slice(0, 200) + '...' : s);

/** Checks every condition of a match. Never throws. Reports all of them, not just the first failure. */
export function checkMatch(match: MatchDef, sample: RequestSample): ConditionReport[] {
  const out: ConditionReport[] = [];
  if (match.methods !== undefined && match.methods.length > 0) {
    out.push({
      condition: 'methods',
      pass: match.methods.some((m) => m.toUpperCase() === sample.method.toUpperCase()),
      expected: match.methods,
      actual: sample.method,
    });
  }
  if (match.url) {
    const r = urlMatches(match.url, sample.url);
    out.push({ condition: 'url', pass: r.pass, expected: match.url, actual: sample.url, ...(r.detail ? { detail: r.detail } : {}) });
  }
  if (match.pageUrl) {
    const r = sample.pageUrl === undefined ? { pass: false, detail: 'Page URL not known' } : urlMatches(match.pageUrl, sample.pageUrl);
    out.push({ condition: 'pageUrl', pass: r.pass, expected: match.pageUrl, actual: sample.pageUrl, ...(r.detail ? { detail: r.detail } : {}) });
  }
  if (match.query) {
    let params: URLSearchParams | undefined;
    try {
      params = new URL(sample.url).searchParams;
    } catch {
      params = undefined;
    }
    for (const [key, cond] of Object.entries(match.query)) {
      const values = params?.getAll(key) ?? [];
      const r = stringChecks(cond, values);
      out.push({ condition: `query.${key}`, pass: r.pass, expected: cond, actual: values, ...(r.detail ? { detail: r.detail } : {}) });
    }
  }
  if (match.headers) {
    for (const [name, cond] of Object.entries(match.headers)) {
      const values = headerValues(sample.headers, name);
      const r = stringChecks(cond, values);
      out.push({ condition: `headers.${name}`, pass: r.pass, expected: cond, actual: values, ...(r.detail ? { detail: r.detail } : {}) });
    }
  }
  if (match.body) {
    const r = bodyCheck(match.body, sample.body);
    out.push({ condition: 'body', pass: r.pass, expected: match.body, actual: cut(sample.body), ...(r.detail ? { detail: r.detail } : {}) });
  }
  return out;
}

/** True when every given condition holds. Stops at the first miss. */
export function matches(match: MatchDef, sample: RequestSample): boolean {
  return checkMatch(match, sample).every((c) => c.pass);
}

// --- what can play today (streams: issues 19-20) ---
/** True when the sequence needs nothing that is not built yet. Network changes are judged before a mock reaches a page (`pageMocks`). */
export const isSupported = (mock: MockDef): boolean => !mock.sequence?.cues.some((c) => c.type === 'stream' && !STREAMS.has(c.kind));

/** The stream kinds that play. */
const STREAMS: ReadonlySet<string> = new Set(['fetch', 'eventsource', 'websocket']);

/** Reasons a mock is skipped as a whole: behavior that is not built yet, or a network change Chrome rules cannot make. Empty = it can play. */
export const unsupportedReasons = (mock: MockDef): string[] => [...streamReasons(mock), ...websocketReasons(mock), ...networkReasons(mock)];

const streamReasons = (mock: MockDef): string[] =>
  mock.sequence?.cues.flatMap((c, i) => (c.type === 'stream' && !STREAMS.has(c.kind) ? [`sequence.cues[${i}] type "stream": not supported yet`] : [])) ?? [];

// --- WebSocket mocks (issue 20): a mock with at least one `stream` cue of kind websocket plays only for sockets ---
type CueList = NonNullable<MockDef['sequence']>['cues'];
const isSocketCue = (c: CueList[number]): boolean => c.type === 'stream' && c.kind === 'websocket';
/** True when the mock has a websocket cue: it plays for `WebSocket` and never for fetch or XHR. */
export const isWebSocketMock = (mock: MockDef): boolean => mock.sequence?.cues.some(isSocketCue) ?? false;

/** Why a WebSocket mock is skipped: a cue of another type, a change of request or response, a close code that cannot be sent. */
export const websocketReasons = (mock: MockDef): string[] => {
  const out: string[] = [];
  if (!isWebSocketMock(mock)) return out;
  mock.sequence?.cues.forEach((c, i) => {
    if (c.type === 'response' || (c.type === 'fault' && c.kind === 'cut-body') || (c.type === 'stream' && c.kind !== 'websocket')) out.push(`sequence.cues[${i}] type "${c.type}": not for a WebSocket mock`);
    if (c.type === 'stream' && c.steps.some((s) => s.do === 'close' && s.code !== undefined && (s.code < 1000 || s.code > 4999))) out.push(`sequence.cues[${i}]: close code must be 1000-4999`);
  });
  if (mock.request || mock.response) out.push('request and response changes: not for a WebSocket mock');
  return out;
};

/** True when `text` satisfies the `equals`, `contains` and `regex` of a condition (all that are given). */
export const textMatches = (cond: StringConditionDef, text: string): boolean => stringChecks(cond, [text]).pass;

/** A mock is active when it is on and its scene (if any) is on. */
export function isActive(mock: MockDef, scenes: readonly SceneDef[]): boolean {
  if (!mock.enabled) return false;
  const scene = mock.sceneId === undefined ? undefined : scenes.find((s) => s.id === mock.sceneId);
  return scene?.enabled !== false;
}

/** The mocks that may reach a page: on, and in a scene that is on. Order is kept. */
export function activeMocks(file: { mocks: readonly MockDef[]; scenes: readonly SceneDef[] }): MockDef[] {
  return file.mocks.filter((m) => isActive(m, file.scenes));
}

/** The mock that answers a request: first active, playable one whose conditions hold. */
export function selectMock(mocks: readonly MockDef[], scenes: readonly SceneDef[], sample: RequestSample): MockDef | undefined {
  return mocks.find((m) => isActive(m, scenes) && unsupportedReasons(m).length === 0 && matches(m.match, sample));
}

/** Answer of the test API. It reads nothing and uses no cue. */
export interface TestResult {
  /** True when this mock would answer the sample request. */
  matched: boolean;
  /** One entry per condition in the mock, all of them. */
  conditions: ConditionReport[];
  conditionsPass: boolean;
  mockOff: boolean;
  sceneOff: boolean;
  /** Why the mock is skipped as a whole (not built yet, or a network change Chrome rules cannot make); empty when it can play. */
  unsupported: string[];
  /** An earlier active mock that would answer instead. */
  earlierWinner?: { id: string; name: string };
  /** One plain sentence. */
  reason: string;
}

/** Tests one mock against a sample request. Unknown mock id returns undefined. */
export function testMock(file: { mocks: readonly MockDef[]; scenes: readonly SceneDef[] }, mockId: string, sample: RequestSample): TestResult | undefined {
  const index = file.mocks.findIndex((m) => m.id === mockId);
  const mock = file.mocks[index];
  if (!mock) return undefined;
  const conditions = checkMatch(mock.match, sample);
  const conditionsPass = conditions.every((c) => c.pass);
  const mockOff = !mock.enabled;
  const sceneOff = mock.sceneId !== undefined && file.scenes.find((s) => s.id === mock.sceneId)?.enabled === false;
  const unsupported = unsupportedReasons(mock);
  const earlier = conditionsPass && !mockOff && !sceneOff && unsupported.length === 0 ? file.mocks.slice(0, index).find((m) => isActive(m, file.scenes) && unsupportedReasons(m).length === 0 && matches(m.match, sample)) : undefined;
  const result: TestResult = {
    matched: false,
    conditions,
    conditionsPass,
    mockOff,
    sceneOff,
    unsupported,
    reason: '',
  };
  if (earlier) result.earlierWinner = { id: earlier.id, name: earlier.name };

  const failed = conditions.filter((c) => !c.pass).map((c) => c.condition);
  if (!conditionsPass) result.reason = `Does not match: ${failed.join(', ')} failed`;
  else if (mockOff) result.reason = 'Matches, but the mock is off';
  else if (sceneOff) result.reason = 'Matches, but its scene is off';
  else if (unsupported.length > 0) result.reason = `Matches, but ${isSupported(mock) ? 'the mock is skipped' : 'not supported yet'}: ${unsupported.join('; ')}`;
  else if (earlier) result.reason = `Matches, but an earlier mock wins: "${earlier.name}"`;
  else {
    result.matched = true;
    result.reason = 'Matches and would answer this request';
  }
  return result;
}
