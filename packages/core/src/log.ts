/**
 * The request log (issue 15): what the page script reports about each fetch or XHR it sees. Never headers, bodies or
 * response data. Addresses are masked here, in the page script, before anything leaves the page.
 */
export type Who = 'mock' | 'real' | 'missed' | 'aborted';
export type LogKind = 'fetch' | 'xhr' | 'eventsource' | 'websocket';
export type CueType = 'response' | 'fault' | 'real' | 'stream';

/** One request, as the page script reports it (once, when it is decided who answers). */
export interface LogPost {
  /** Number of the request in this page load. A later `LogNote` with the same number belongs to it. */
  n: number;
  time: number;
  method: string;
  /** Without login details and fragment, secret-looking query values masked, at most `MAX_URL` characters. */
  url: string;
  kind: LogKind;
  who: Who;
  mockId?: string;
  mockName?: string;
  /** From 1: which cue of the mock was chosen. */
  cue?: number;
  cueType?: CueType;
  /** The status of a mocked response. A real response has none (reading it could change page behavior). */
  status?: number;
  /** Why a request was missed. */
  reason?: string;
  /**
   * The cue the next call of this mock plays, known only where certain (`order` and `call`): from 1, or 0 for the real
   * server. Missing for `random`, `time` and mocks without cues. Counted when this request was decided.
   */
  next?: number;
}
/** A note that came later for the request with number `n`. */
export interface LogNote {
  n: number;
  note: string;
}

export const MAX_URL = 2000;
/** Longest id, name and reason the page script sends (the message is at most 4 KB). */
export const MAX_TEXT = 120;
/** Longest note, and the most notes one entry keeps. */
export const MAX_NOTE = 200;
export const MAX_NOTES = 10;

/** Names whose values are secret-looking (query values in the log, field values sent to an AI). */
export const SENSITIVE = /token|key|secret|password|auth|code|session|sig/i;
const PLAIN = /^https?:\/\/[^@#?\\]*$/;
const WEB = new Set(['http:', 'https:', 'ws:', 'wss:', 'ftp:']);

/**
 * The address as the log keeps it: no login details, no fragment, query values `***` when the name contains one of
 * `token key secret password auth code session sig` (any case). Cut at `MAX_URL` characters after masking.
 * Secrets in the path, or under other names, are not hidden. An address that cannot be read gives ''.
 */
export function maskUrl(url: string): string {
  // The usual case (a web address with no login details, query or fragment) needs no parsing.
  if (PLAIN.test(url)) return url.length > MAX_URL ? url.slice(0, MAX_URL) : url;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return '';
  }
  // data: and blob: addresses may carry the content itself: keep the kind only.
  if (!WEB.has(u.protocol)) return u.protocol;
  let query = '';
  if (u.search.length > 1) {
    query =
      '?' +
      u.search
        .slice(1)
        .split('&')
        .map((part) => {
          const at = part.indexOf('=');
          if (at === -1) return part;
          let name = part.slice(0, at);
          try {
            name = decodeURIComponent(name.replace(/\+/g, ' '));
          } catch {
            // an unreadable name is tested as written
          }
          return SENSITIVE.test(name) ? `${part.slice(0, at)}=***` : part;
        })
        .join('&');
  }
  return `${u.protocol}//${u.host}${u.pathname}${query}`.slice(0, MAX_URL);
}

const SAFE_NOTES = [
  /^Step \d+: (send|received a match|reconnect|error|close( \d+)?)$/,
  /^(… (1 more step|\d+ more steps)\. )?(Ended: (close|error)|Stays open|Stopped by the page)$/,
  /^(Request|Response) body not changed: (GET|HEAD) has no body$/,
  /^Request body not changed: the body cannot be read in a sync request$/,
];
/**
 * A note for the log. Notes never quote body or header values: the reason of a failed change may (a parse error
 * quotes the text), so only known harmless reasons are kept whole; any other is cut at its first ": ".
 */
export function safeNote(reason: string): string {
  if (SAFE_NOTES.some((r) => r.test(reason))) return reason;
  const at = reason.indexOf(': ');
  return (at === -1 ? reason : reason.slice(0, at)).slice(0, MAX_NOTE);
}

export const cut = (text: string, max: number): string => (text.length > max ? text.slice(0, max) : text);

/** Every key a page message about the log may have. */
export const LOG_KEYS = ['n', 'time', 'method', 'url', 'kind', 'who', 'mockId', 'mockName', 'cue', 'cueType', 'status', 'reason', 'next', 'note'] as const;

const WHO = ['mock', 'real', 'missed', 'aborted'];
const CUE_TYPES = ['response', 'fault', 'real', 'stream'];
const METHOD = /^[A-Za-z0-9-]{1,20}$/;

/** What a checked item is: a new entry (without its number), or a note for the entry with that number. */
export type LogItem = { entry: LogPost } | { note: LogNote };

const int = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const text = (v: unknown, max: number, min = 0): v is string => typeof v === 'string' && v.length >= min && v.length <= max;

/** Checks one item from the page: exact keys, own properties only, right types and sizes. Anything else gives undefined. */
export function checkLogItem(value: unknown): LogItem | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const keys = Object.keys(value);
  if (!keys.every((k) => (LOG_KEYS as readonly string[]).includes(k))) return undefined;
  const get = (k: string): unknown => (Object.hasOwn(value, k) ? (value as Record<string, unknown>)[k] : undefined);
  const n = get('n');
  if (!int(n, 0, Number.MAX_SAFE_INTEGER)) return undefined;
  if (keys.includes('note')) {
    const note = get('note');
    return keys.length === 2 && text(note, MAX_NOTE, 1) ? { note: { n, note } } : undefined;
  }
  const time = get('time');
  const method = get('method');
  const url = get('url');
  const kind = get('kind');
  const who = get('who');
  if (typeof time !== 'number' || !Number.isFinite(time) || !(typeof method === 'string' && METHOD.test(method)) || !text(url, MAX_URL)) return undefined;
  if (kind !== 'fetch' && kind !== 'xhr' && kind !== 'eventsource' && kind !== 'websocket') return undefined;
  if (typeof who !== 'string' || !WHO.includes(who)) return undefined;
  const entry: LogPost = { n, time, method, url, kind, who: who as Who };
  const mockId = get('mockId');
  const mockName = get('mockName');
  const cue = get('cue');
  const cueType = get('cueType');
  const status = get('status');
  const reason = get('reason');
  const next = get('next');
  if (next !== undefined) {
    if (!int(next, 0, 100_000)) return undefined;
    entry.next = next;
  }
  if (mockId !== undefined) {
    if (!text(mockId, 200, 1)) return undefined;
    entry.mockId = mockId;
  }
  if (mockName !== undefined) {
    if (!text(mockName, 200)) return undefined;
    entry.mockName = mockName;
  }
  if (cue !== undefined) {
    if (!int(cue, 1, 100_000)) return undefined;
    entry.cue = cue;
  }
  if (cueType !== undefined) {
    if (typeof cueType !== 'string' || !CUE_TYPES.includes(cueType)) return undefined;
    entry.cueType = cueType as CueType;
  }
  if (status !== undefined) {
    if (!int(status, 100, 599)) return undefined;
    entry.status = status;
  }
  if (reason !== undefined) {
    if (!text(reason, 200, 1)) return undefined;
    entry.reason = reason;
  }
  if (entry.who === 'mock' && entry.mockId === undefined) return undefined;
  if (entry.who === 'missed' && entry.reason === undefined) return undefined;
  return { entry };
}
