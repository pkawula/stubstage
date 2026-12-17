import type { MockDef, MockFile } from './format';
import { isSecretParam, safeDecode, SECRET_KEY, URL_PARAM } from './har-read';
import { exportText } from './share';

// Feedback, feature requests and bug reports (#59). Stubstage has no server: this builds a prefilled GitHub issue address
// and a mailto link the user opens and sends, and the file they may attach. Pure: no extension APIs, no network.
// Words come from the caller (`FeedbackWords`, see `shared/text/en.ts`).

/** Until the repository is public (#45), only email is offered. */
export const GITHUB_ISSUES_ENABLED = false;
export const GITHUB_REPO = 'pkawula/stubstage';
export const FEEDBACK_EMAIL = 'hello@stubstage.com';
export const MAX_GITHUB_URL = 8000;
/** Of the encoded `body` parameter: mail apps refuse long links. */
export const MAX_MAILTO_BODY = 1800;
/** Short enough that the mail body always fits once message and steps are cut (a topic is in the body too). */
export const MAX_TOPIC = 100;
export const MAX_LOG_ENTRIES = 50;
/** What a hidden value becomes in a mock attachment. */
export const HIDDEN = '[hidden]';

export type FeedbackType = 'feature' | 'bug' | 'feedback';
export const FEEDBACK_TYPES: readonly FeedbackType[] = ['feature', 'bug', 'feedback'];
/** The feature a bug report is about. Labels are in `en.ts`; the issue templates list the same labels. */
export const FEATURES = ['matching', 'sequences', 'redirects', 'streams', 'import', 'record', 'ai', 'log', 'popup', 'settings', 'other'] as const;
export type Feature = (typeof FEATURES)[number];
/** The issue form of each type (`.github/ISSUE_TEMPLATE/`). */
export const TEMPLATES: Record<FeedbackType, string> = { bug: 'bug.yml', feature: 'feature.yml', feedback: 'feedback.yml' };
/** The ids of the issue form fields the address fills. */
export const FIELD_IDS = { message: 'message', steps: 'steps', feature: 'feature', environment: 'environment' } as const;

// --- Hiding values in a mock ---

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
const isSecret = (name: string) => SECRET_KEY.test(name);

/** JSON data with the value of every secret-named key hidden, at any depth. Changes the data it is given (a copy). */
function hideJson(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(hideJson);
  if (!isObj(x)) return x;
  for (const k of Object.keys(x)) x[k] = isSecret(k) ? HIDDEN : hideJson(x[k]);
  return x;
}

/** A URL (or URL-like text) with the values of secret-named query or fragment parameters hidden (the import's names: also code, otp). Paths stay. */
const hideUrl = (url: string): string => url.replace(URL_PARAM, (all, sep: string, key: string) => (isSecretParam(safeDecode(key)) ? `${sep}${key}=${HIDDEN}` : all));
/** Text that parses as JSON, with secret-named keys hidden; unchanged (same text) when nothing was hidden or it is not JSON. */
function hideText(text: string): string {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return text;
  }
  const before = JSON.stringify(data);
  const after = JSON.stringify(hideJson(data));
  return after === before ? text : after;
}

const hideRecord = (r: Record<string, string> | undefined) => {
  if (r) for (const k of Object.keys(r)) r[k] = HIDDEN;
};
const hideOps = (ops: { value?: string }[] | undefined) => {
  for (const op of ops ?? []) if (op.value !== undefined) op.value = HIDDEN;
};
type Body = NonNullable<NonNullable<MockDef['response']>['body']>;
function hideBody(b: Body | undefined) {
  if (!b) return;
  if (b.type === 'replace') {
    if (b.json !== undefined) b.json = hideJson(b.json) as typeof b.json;
    if (b.text !== undefined) b.text = hideText(b.text);
  } else if (b.type === 'merge-patch') b.patch = hideJson(b.patch) as typeof b.patch;
  else
    for (const op of b.ops) {
      if (op.value === undefined) continue;
      const last = op.path.split('/').pop() ?? '';
      op.value = (isSecret(last) ? HIDDEN : hideJson(op.value)) as typeof op.value;
    }
}

/**
 * A copy of the mock with every header value hidden (match conditions, request and response header changes, cue
 * headers), and the values of secret-named query parameters (match.query, request.query.set, inside URL strings) and
 * JSON keys (JSON data and JSON-parsable text). Header names stay; non-JSON text stays. The input is not changed.
 */
export function hideMock(mock: MockDef): MockDef {
  const m = structuredClone(mock);
  for (const c of Object.values(m.match.headers ?? {})) {
    if (c.equals !== undefined) c.equals = HIDDEN;
    if (c.contains !== undefined) c.contains = HIDDEN;
    if (c.regex !== undefined) c.regex = HIDDEN;
  }
  for (const [k, c] of Object.entries(m.match.query ?? {})) {
    if (!isSecret(k)) continue;
    if (c.equals !== undefined) c.equals = HIDDEN;
    if (c.contains !== undefined) c.contains = HIDDEN;
    if (c.regex !== undefined) c.regex = HIDDEN;
  }
  if (m.match.url) m.match.url.value = hideUrl(m.match.url.value);
  const body = m.match.body;
  if (body?.json !== undefined) body.json = hideJson(body.json) as typeof body.json;
  if (body?.equals !== undefined) body.equals = hideText(body.equals);
  if (body?.contains !== undefined) body.contains = hideText(body.contains);
  if (m.request) {
    if (m.request.redirect !== undefined) m.request.redirect = hideUrl(m.request.redirect);
    if (m.request.replaceUrl) m.request.replaceUrl.with = hideUrl(m.request.replaceUrl.with);
    hideOps(m.request.headers);
    const set = m.request.query?.set;
    if (set) for (const k of Object.keys(set)) if (isSecret(k)) set[k] = HIDDEN;
    hideBody(m.request.body);
  }
  if (m.response) {
    hideOps(m.response.headers);
    hideBody(m.response.body);
  }
  for (const cue of m.sequence?.cues ?? []) {
    if ('headers' in cue) hideRecord(cue.headers);
    if ('json' in cue && cue.json !== undefined) cue.json = hideJson(cue.json) as typeof cue.json;
    if ('text' in cue && cue.text !== undefined) cue.text = hideText(cue.text);
    if (cue.type === 'stream')
      for (const step of cue.steps) {
        if (step.do === 'send' && step.text !== undefined) step.text = hideText(step.text);
        if (step.do !== 'receive') continue;
        if (step.match.equals !== undefined) step.match.equals = hideText(step.match.equals);
        if (step.match.contains !== undefined) step.match.contains = hideText(step.match.contains);
        if (step.reply?.text !== undefined) step.reply.text = hideText(step.reply.text);
      }
  }
  return m;
}

/** The export text of one mock (with its scene) for a bug report: values hidden unless `show`. Undefined when the id does not exist. */
export function mockAttachment(file: MockFile, id: string, show = false): string | undefined {
  const selection = { kind: 'mock', id } as const;
  if (show) return exportText(file, selection);
  return exportText({ ...file, mocks: file.mocks.map((m) => (m.id === id ? hideMock(m) : m)) }, selection);
}

/** The last entries of a log (oldest first), as they are. */
export const recentEntries = <T>(entries: readonly T[], max = MAX_LOG_ENTRIES): T[] => entries.slice(Math.max(0, entries.length - max));

// --- Issue text and links ---

export interface Environment {
  extension: string;
  browser: string;
  os: string;
}
/** What the user typed and picked. Mock and log data never go into a link, so they are not here. */
export interface FeedbackInput {
  type: FeedbackType;
  topic: string;
  message: string;
  /** The feature label (bug reports only). */
  feature?: string;
  /** Bug reports only. */
  steps?: string;
  environment?: Environment;
}
export interface FeedbackWords {
  types: Record<FeedbackType, string>;
  type: string;
  topic: string;
  feature: string;
  message: string;
  steps: string;
  environment: string;
  extension: string;
  browser: string;
  os: string;
  /** Ends a field that was cut to fit a link. */
  cut: string;
  subject: (type: string, title: string) => string;
}
export interface FeedbackLinks {
  github: string;
  email: string;
  githubCut: boolean;
  emailCut: boolean;
  /** Either link was cut: the full text belongs in the attachment file. */
  cut: boolean;
}

export const canSend = (message: string): boolean => message.trim() !== '';
export const sendTargets = (enabled: boolean = GITHUB_ISSUES_ENABLED): ('github' | 'email')[] => (enabled ? ['github', 'email'] : ['email']);

/** Code points, so a cut never splits a character made of two UTF-16 units. */
const chars = (s: string) => Array.from(s);
const enc = encodeURIComponent;

const topicOf = (t: string) => chars(t.replace(/\s+/g, ' ').trim()).slice(0, MAX_TOPIC).join('');

interface Fields {
  title: string;
  feature?: string;
  message: string;
  steps?: string;
  environment?: string;
}

function fieldsOf(input: FeedbackInput, w: FeedbackWords): Fields {
  const bug = input.type === 'bug';
  const message = input.message.trim();
  const topic = topicOf(input.topic);
  const title = topic || chars(message.split('\n')[0]!.trim()).slice(0, 80).join('');
  const steps = bug ? input.steps?.trim() : undefined;
  const feature = bug ? input.feature?.trim() : undefined;
  const e = input.environment;
  return {
    title,
    message,
    ...(feature ? { feature } : {}),
    ...(steps ? { steps } : {}),
    ...(e ? { environment: `${w.extension}: ${e.extension}\n${w.browser}: ${e.browser}\n${w.os}: ${e.os}` } : {}),
  };
}

function githubUrl(type: FeedbackType, f: Fields): string {
  const q: [string, string][] = [['template', TEMPLATES[type]], ['title', f.title]];
  if (f.feature) q.push([FIELD_IDS.feature, f.feature]);
  q.push([FIELD_IDS.message, f.message]);
  if (f.steps) q.push([FIELD_IDS.steps, f.steps]);
  if (f.environment) q.push([FIELD_IDS.environment, f.environment]);
  return `https://github.com/${GITHUB_REPO}/issues/new?${q.map(([k, v]) => `${k}=${enc(v)}`).join('&')}`;
}

function issueText(type: FeedbackType, topic: string, f: Fields, w: FeedbackWords): string {
  const head = [`${w.type}: ${w.types[type]}`];
  if (topic) head.push(`${w.topic}: ${topic}`);
  if (f.feature) head.push(`${w.feature}: ${f.feature}`);
  const parts = [head.join('\n'), `${w.message}:\n${f.message}`];
  if (f.steps) parts.push(`${w.steps}:\n${f.steps}`);
  if (f.environment) parts.push(`${w.environment}:\n${f.environment}`);
  return parts.join('\n\n');
}
/** RFC 6068: line breaks in a mailto body are CRLF. */
const mailBody = (text: string) => enc(text.replace(/\n/g, '\r\n'));

/**
 * Cuts steps first, then the message, until `size` fits `max`. A cut field keeps its longest prefix that fits and ends
 * with the cut note. Sizes grow with the prefix length, so each cut is a binary search.
 */
function fit(f: Fields, note: string, size: (f: Fields) => number, max: number): { fields: Fields; cut: boolean } {
  if (size(f) <= max) return { fields: f, cut: false };
  const cutTo = (s: string, n: number) => {
    const head = chars(s).slice(0, n).join('').trimEnd();
    return head ? `${head}\n\n${note}` : note;
  };
  /** The longest prefix of `text` (in code points) for which `make` fits; -1 when none does. */
  const longest = (text: string, make: (n: number) => Fields) => {
    let lo = -1;
    let hi = chars(text).length - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi + 1) / 2);
      if (size(make(mid)) <= max) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  let cur = f;
  if (f.steps) {
    const steps = f.steps;
    const n = longest(steps, (k) => ({ ...f, steps: cutTo(steps, k) }));
    if (n >= 0) return { fields: { ...f, steps: cutTo(steps, n) }, cut: true };
    cur = { ...f, steps: note };
  }
  const message = cur.message;
  const base = cur;
  const n = longest(message, (k) => ({ ...base, message: cutTo(message, k) }));
  return { fields: { ...base, message: cutTo(message, Math.max(0, n)) }, cut: true };
}

/** The prefilled GitHub issue address and mailto link, each cut to its limit on its own. */
export function feedbackLinks(input: FeedbackInput, w: FeedbackWords): FeedbackLinks {
  const f = fieldsOf(input, w);
  const topic = topicOf(input.topic);
  const gh = fit(f, w.cut, (x) => githubUrl(input.type, x).length, MAX_GITHUB_URL);
  const mail = fit(f, w.cut, (x) => mailBody(issueText(input.type, topic, x, w)).length, MAX_MAILTO_BODY);
  const subject = w.subject(w.types[input.type], f.title);
  return {
    github: githubUrl(input.type, gh.fields),
    email: `mailto:${FEEDBACK_EMAIL}?subject=${enc(subject)}&body=${mailBody(issueText(input.type, topic, mail.fields, w))}`,
    githubCut: gh.cut,
    emailCut: mail.cut,
    cut: gh.cut || mail.cut,
  };
}

// --- The attachment file ---

export interface AttachmentParts {
  /** The mock attachment text, as previewed. */
  mock?: string;
  log?: readonly unknown[];
  environment?: Environment;
}

/** The file to attach: the picked parts, and the full message and steps when a link was cut. Undefined when there is nothing. */
export function attachmentText(parts: AttachmentParts, full?: { message: string; steps?: string }): string | undefined {
  const out: Obj = {};
  if (parts.mock !== undefined) out.mock = JSON.parse(parts.mock) as unknown;
  if (parts.log !== undefined) out.log = parts.log;
  if (parts.environment !== undefined) out.environment = parts.environment;
  if (full) {
    out.message = full.message;
    if (full.steps) out.steps = full.steps;
  }
  return Object.keys(out).length === 0 ? undefined : `${JSON.stringify(out, null, 2)}\n`;
}

const two = (n: number) => String(n).padStart(2, '0');
/** `stubstage-feedback-<yyyymmdd-hhmm>.json`, local time. */
export const attachmentName = (d: Date): string =>
  `stubstage-feedback-${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}.json`;
