import { groupEntries, type EntryExtra, type HarResult, type HarStep, type HarStream } from './har-read';

// Reads calls recorded on a page into the same groups as a HAR file: each call becomes a HAR-shaped entry and goes
// through the HAR entry reader, so grouping and secret removal are the HAR rules. Pure: no browser API, network or timers.

/** Bytes of one recorded body kept; the rest is cut. */
export const MAX_RECORD_BODY = 1024 * 1024;
/** Bytes of `send` payload kept per recorded stream. */
export const MAX_STREAM_BYTES = 1024 * 1024;
/** Steps kept per recorded stream. */
export const MAX_STREAM_STEPS = 2000;
export const RECORDING_UNREADABLE = 'The recording cannot be read';

/** One chunk (fetch), event (EventSource) or server message (socket). `at`: ms since the epoch. */
export interface RecordedPart {
  at: number;
  text?: string;
  base64?: string;
  /** EventSource event type. */
  event?: string;
  /** EventSource last event id. */
  id?: string;
}

export interface RecordedStream {
  /** When the response started (ms since the epoch): the first wait counts from here. */
  start: number;
  parts: RecordedPart[];
  /** `never`: still open at Stop. */
  end: 'close' | 'error' | 'never';
  endAt?: number;
  /** Socket close code and reason, as observed. */
  code?: number;
  reason?: string;
}

/** One call answered by the real server, as the page saw it. Request header values and bodies are never recorded. */
export interface RecordedCall {
  kind: 'fetch' | 'xhr' | 'eventsource' | 'websocket';
  method: string;
  url: string;
  /** ms since the epoch. */
  start: number;
  /** 0 for a call that failed. EventSource and socket: 200 (or 101) once open, 0 when they failed before. */
  status: number;
  statusText?: string;
  headers: [string, string][];
  /** Names only. */
  requestHeaderNames: string[];
  body?: { text: string } | { base64: string };
  /** Original body size in bytes, when known. */
  size?: number;
  /** The body was already cut before it got here. */
  cut?: boolean;
  /** The page script could not read the body (opaque, XHR document). */
  bodyMissing?: boolean;
  stream?: RecordedStream;
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
const num = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
const str = (x: unknown): string | undefined => (typeof x === 'string' ? x : undefined);
const utf8Bytes = (s: string) => (s.length * 3 <= MAX_RECORD_BODY ? undefined : new TextEncoder().encode(s));
const utf8Length = (s: string) => new TextEncoder().encode(s).length;
const base64Length = (b64: string) => Math.floor((b64.length * 3) / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0);

/** The body within the cap; `cut` with the original size when it went over (or was cut before). */
function capBody(c: Obj): { content: Obj; cut?: { size?: number } } {
  const body = c.body;
  const given = num(c.size);
  const before = c.cut === true ? { cut: given === undefined ? {} : { size: given } } : {};
  if (isObj(body) && typeof body.text === 'string') {
    const text = body.text;
    const bytes = utf8Bytes(text);
    if (!bytes || bytes.length <= MAX_RECORD_BODY) return { content: { size: bytes?.length ?? utf8Length(text), mimeType: '', text }, ...before };
    // Cut at a character boundary: never in the middle of a UTF-8 sequence.
    let end = MAX_RECORD_BODY;
    while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
    const kept = new TextDecoder().decode(bytes.subarray(0, end));
    return { content: { size: end, mimeType: '', text: kept }, cut: { size: Math.max(given ?? 0, bytes.length) } };
  }
  if (isObj(body) && typeof body.base64 === 'string') {
    const b64 = body.base64.replace(/\s+/g, '');
    const bytes = base64Length(b64);
    if (bytes <= MAX_RECORD_BODY) return { content: { size: bytes, mimeType: '', text: b64, encoding: 'base64' }, ...before };
    try {
      const kept = btoa(atob(b64).slice(0, MAX_RECORD_BODY));
      return { content: { size: MAX_RECORD_BODY, mimeType: '', text: kept, encoding: 'base64' }, cut: { size: Math.max(given ?? 0, bytes) } };
    } catch {
      return { content: { mimeType: '' } }; // not base64: "body not in file"
    }
  }
  return { content: c.bodyMissing === true ? { mimeType: '' } : { size: 0, mimeType: '' }, ...before };
}

const mimeOf = (headers: [string, string][]) => (headers.find(([n]) => n.toLowerCase() === 'content-type')?.[1].split(';')[0] ?? '').trim().toLowerCase();
const formatOf = (mime: string): HarStream['format'] => (mime === 'text/event-stream' ? 'sse' : /^application\/(x-)?(ndjson|jsonl|jsonlines)$/.test(mime) ? 'ndjson' : 'plain');
const ENDS = new Set(['close', 'error', 'never']);
/** Close codes never sent in a close frame (no status, abnormal, TLS): the socket just ends as `close`. */
const NO_SEND = new Set([1004, 1005, 1006, 1015]);

/** Parts as `send` steps with the measured gaps as `wait` steps (rounded on the running total, so they do not drift). */
function streamOf(raw: Obj, kind: HarStream['kind'], callStart: number, headers: [string, string][]): HarStream {
  const start = num(raw.start) ?? callStart;
  const end = (typeof raw.end === 'string' && ENDS.has(raw.end) ? raw.end : 'never') as HarStream['end'];
  const steps: HarStep[] = [];
  let prev = 0;
  let bytes = 0;
  let cut = false;
  for (const p of Array.isArray(raw.parts) ? (raw.parts as unknown[]) : []) {
    if (!isObj(p)) continue;
    const text = str(p.text);
    const base64 = text === undefined ? str(p.base64) : undefined;
    if (text === undefined && base64 === undefined) continue;
    const size = text !== undefined ? utf8Length(text) : base64Length(base64!);
    const at = num(p.at);
    const t = at === undefined ? prev : Math.max(prev, Math.round(at - start));
    const need = t > prev ? 2 : 1;
    if (bytes + size > MAX_STREAM_BYTES || steps.length + need > MAX_STREAM_STEPS) {
      cut = true;
      break;
    }
    if (t > prev) steps.push({ do: 'wait', ms: t - prev });
    prev = t;
    const send: HarStep = text !== undefined ? { do: 'send', text } : { do: 'send', base64: base64! };
    if (kind === 'eventsource') {
      const event = str(p.event);
      const id = str(p.id);
      if (event && event !== 'message') send.event = event;
      if (id) send.id = id;
    }
    steps.push(send);
    bytes += size;
  }
  if (!cut && end !== 'never') {
    const endAt = num(raw.endAt);
    const t = endAt === undefined ? prev : Math.round(endAt - start);
    if (t > prev && steps.length < MAX_STREAM_STEPS) steps.push({ do: 'wait', ms: t - prev });
    const code = num(raw.code);
    const reason = str(raw.reason);
    if (kind === 'websocket' && end === 'close' && code !== undefined && Number.isInteger(code) && code >= 1000 && code <= 4999 && !NO_SEND.has(code) && steps.length < MAX_STREAM_STEPS) {
      steps.push({ do: 'close', code, ...(reason ? { reason } : {}) });
    }
  }
  return { kind, ...(kind === 'fetch' ? { format: formatOf(mimeOf(headers)) } : {}), steps, end, ...(cut ? { cut: true as const } : {}) };
}

/** A recorded call as a HAR entry (request headers by name only) and what the entry cannot hold. */
function toEntry(c: unknown): { entry: unknown; extra?: EntryExtra } {
  if (!isObj(c)) return { entry: null };
  const kind = c.kind;
  const headers = (Array.isArray(c.headers) ? (c.headers as unknown[]) : []).filter((h): h is [string, string] => Array.isArray(h) && typeof h[0] === 'string' && typeof h[1] === 'string');
  const names = (Array.isArray(c.requestHeaderNames) ? (c.requestHeaderNames as unknown[]) : []).filter((n): n is string => typeof n === 'string');
  const start = num(c.start);
  const url = str(c.url)?.replace(/^ws(s?):/i, 'http$1:');
  const isSocket = kind === 'websocket';
  const status = isSocket && c.status === 101 ? 200 : c.status;
  const streamKind: HarStream['kind'] | undefined = !isObj(c.stream) ? undefined : isSocket ? 'websocket' : kind === 'eventsource' ? 'eventsource' : kind === 'fetch' ? 'fetch' : undefined;
  const capped = streamKind ? { content: { size: 0, mimeType: '' } } : capBody(c);
  const entry = {
    startedDateTime: start === undefined ? '' : new Date(start).toISOString(),
    request: { method: c.method, url, headers: names.map((name) => ({ name, value: '' })) },
    response: { status, statusText: str(c.statusText) ?? '', headers: headers.map(([name, value]) => ({ name, value })), content: capped.content },
  };
  const extra: EntryExtra = {};
  if (capped.cut) extra.cut = capped.cut;
  if (streamKind) extra.stream = streamOf(c.stream as Obj, streamKind, start ?? 0, headers);
  return { entry, extra };
}

/** Reads recorded calls into HAR groups (same shape and rules as `readHar`). All or nothing; never throws. */
export function readRecording(calls: readonly RecordedCall[]): HarResult {
  try {
    const read = (calls as readonly unknown[]).map(toEntry);
    return groupEntries(
      read.map((r) => r.entry),
      { creator: { name: 'Stubstage', version: '' } },
      {},
      read.map((r) => r.extra),
    );
  } catch {
    return { ok: false, errors: [{ path: '(file)', message: RECORDING_UNREADABLE }] };
  }
}
