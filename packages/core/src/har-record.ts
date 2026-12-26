import { groupEntries, secretSpans, utf8ToBase64, type EntryExtra, type HarResult, type HarStep, type HarStream } from './har-read';
import { MAX_RECORD_BODY, MAX_STREAM_BYTES, MAX_STREAM_STEPS, type RecordedCall } from './record';
import { chunkOf, type SendStep } from './stream';
import { problem } from './problem';
import { operationName } from './operation';

// Reads calls recorded on a page into the same groups as a HAR file: each call becomes a HAR-shaped entry and goes
// through the HAR entry reader, so grouping and secret removal are the HAR rules. Pure: no browser API, network or timers.

export { MAX_RECORD_BODY, MAX_STREAM_BYTES, MAX_STREAM_STEPS, type RecordedCall, type RecordedPart, type RecordedStream } from './record';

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
      const bin = atob(b64);
      // Backed off to a UTF-8 character boundary, as for text (at most 3 bytes; binary data loses at most those).
      let end = MAX_RECORD_BODY;
      while (end > MAX_RECORD_BODY - 3 && (bin.charCodeAt(end) & 0xc0) === 0x80) end--;
      const kept = btoa(bin.slice(0, end));
      return { content: { size: end, mimeType: '', text: kept, encoding: 'base64' }, cut: { size: Math.max(given ?? 0, bytes) } };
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

/**
 * `open`: the unfinished last event or line. `src`: the recorded text of the event or line a text step was read from.
 * `pre`: the recorded bytes of the data-less events whose `id`/`retry` a text step carries (sent first when the step is cut).
 */
type Piece = { at?: number; text?: string; base64?: string; event?: string; id?: string; retry?: number; open?: boolean; src?: string; pre?: Uint8Array };

const binOf = (bytes: Uint8Array) => {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return bin;
};
function bytesOf(b64: string): Uint8Array | undefined {
  try {
    const bin = atob(b64.replace(/\s+/g, ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return undefined;
  }
}

/** Ends (exclusive) of whole SSE events (a blank line) or ndjson lines in `len` codes read by `code`. */
function frameEnds(len: number, code: (i: number) => number, sse: boolean): number[] {
  const ends: number[] = [];
  let line = 0;
  for (let i = 0; i < len; i++) {
    const c = code(i);
    if (c !== 10 && c !== 13) {
      line++;
      continue;
    }
    if (c === 13 && i + 1 < len && code(i + 1) === 10) i++;
    if (!sse || line === 0) ends.push(i + 1);
    line = 0;
  }
  return ends;
}

/**
 * Fetch chunks split anywhere (inside a key, a value, a UTF-8 character), so SSE and ndjson chunks are joined and cut
 * again into whole events / lines before cleaning. Each one arrives with the chunk that completes it; an unfinished
 * last one is kept as it is, marked `open`. Text stays text; any base64 chunk makes every piece base64 (bytes kept as received).
 */
function regroup(parts: Piece[], sse: boolean): Piece[] {
  const partEnds: number[] = [];
  let len = 0;
  let code: (i: number) => number;
  let slice: (a: number, b: number) => Piece;
  if (parts.every((p) => p.text !== undefined)) {
    for (const p of parts) partEnds.push((len += p.text!.length));
    const full = parts.map((p) => p.text!).join('');
    code = (i) => full.charCodeAt(i);
    slice = (a, b) => ({ text: full.slice(a, b) });
  } else {
    const chunks = parts.map((p) => (p.text !== undefined ? new TextEncoder().encode(p.text) : (bytesOf(p.base64!) ?? new Uint8Array())));
    for (const c of chunks) partEnds.push((len += c.length));
    const full = new Uint8Array(len);
    chunks.forEach((c, i) => full.set(c, (partEnds[i] ?? 0) - c.length));
    code = (i) => full[i]!;
    slice = (a, b) => ({ base64: btoa(binOf(full.subarray(a, b))) });
  }
  const ends = frameEnds(len, code, sse);
  const open = len > 0 && ends.at(-1) !== len;
  if (open) ends.push(len);
  const out: Piece[] = [];
  let k = 0;
  let from = 0;
  for (const end of ends) {
    while (k < partEnds.length - 1 && partEnds[k]! < end) k++;
    out.push({ ...slice(from, end), at: parts[k]!.at, ...(open && end === len ? { open: true } : {}) });
    from = end;
  }
  return out;
}

/** A piece as one raw step of the bytes it was recorded as: playback sends them as they are. */
const rawPiece = (p: Piece): Piece => ({ at: p.at, base64: p.base64 ?? utf8ToBase64(p.text ?? '') });
/** The bytes a piece was recorded as. */
const rawBytes = (p: Piece): Uint8Array => (p.base64 !== undefined ? (bytesOf(p.base64) ?? new Uint8Array()) : new TextEncoder().encode(p.src ?? p.text ?? ''));
function joinBytes(list: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(list.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of list) {
    out.set(b, at);
    at += b.length;
  }
  return out;
}

/**
 * Whole SSE events as steps in the meaning of a `send` with `format: sse`: `text` is the event's data (its `data` lines
 * joined with \n), with its `event`, `id` and `retry`, so playback frames it again as it came. Comments and unknown
 * fields are dropped. An event with no data dispatches nothing: it gives no step, and its `id` and `retry` go to the
 * next event that has no own; when no event with data follows, it goes out raw, so the page still gets its id and retry.
 * An unfinished last event goes out raw too (a browser dispatches nothing for it). Bytes that are not UTF-8 stay raw base64.
 */
function sseSteps(pieces: Piece[]): Piece[] {
  const out: Piece[] = [];
  let carry: { id?: string; retry?: number } = {};
  /** Data-less events with an own `id` or `retry` since the last event with data. */
  let pending: Piece[] = [];
  let open: Piece | undefined;
  pieces.forEach((p, n) => {
    if (p.open) {
      open = p;
      return;
    }
    let text = p.text;
    if (text === undefined) {
      try {
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytesOf(p.base64!) ?? new Uint8Array());
      } catch {
        // The page now has the pending id and retry from their own bytes: the next event does not send them again.
        out.push(...pending.map(rawPiece), p);
        pending = [];
        carry = {};
        return;
      }
    }
    const src = text;
    if (n === 0 && text[0] === '\ufeff') text = text.slice(1);
    const data: string[] = [];
    let event: string | undefined;
    let id = carry.id;
    let retry = carry.retry;
    let own = false;
    for (const line of text.split(/\r\n|\r|\n/)) {
      if (line === '' || line[0] === ':') continue;
      const at = line.indexOf(':');
      const name = at === -1 ? line : line.slice(0, at);
      let value = at === -1 ? '' : line.slice(at + 1);
      if (value[0] === ' ') value = value.slice(1);
      if (name === 'data') data.push(value);
      else if (name === 'event') event = value;
      else if (name === 'id' && !value.includes('\0')) {
        id = value;
        own = true;
      } else if (name === 'retry' && /^\d+$/.test(value)) {
        retry = Number(value);
        own = true;
      }
    }
    if (data.length === 0) {
      carry = { id, retry };
      if (own) pending.push(p);
      return;
    }
    const pre = pending.length > 0 ? joinBytes(pending.map(rawBytes)) : undefined;
    carry = {};
    pending = [];
    out.push({ at: p.at, text: data.join('\n'), ...(event !== undefined ? { event } : {}), ...(id !== undefined ? { id } : {}), ...(retry !== undefined ? { retry } : {}), src, ...(pre ? { pre } : {}) });
  });
  return [...out, ...pending.map(rawPiece), ...(open ? [rawPiece(open)] : [])];
}

/**
 * A plain fetch stream keeps its chunks (their timing is the point, e.g. a text stream without newlines). Secrets are
 * looked for in the joined text, and only the chunks one spans are joined into one piece, at the time of the last.
 * Bytes that are not UTF-8 text are left as they are.
 */
function joinSecretChunks(parts: Piece[]): Piece[] {
  const ends: number[] = [];
  let len = 0;
  let text: string;
  /** Position in the chunks of a character position of `text`. */
  let pos: (i: number) => number = (i) => i;
  if (parts.every((p) => p.text !== undefined)) {
    for (const p of parts) ends.push((len += p.text!.length));
    text = parts.map((p) => p.text!).join('');
  } else {
    const chunks = parts.map((p) => (p.text !== undefined ? new TextEncoder().encode(p.text) : (bytesOf(p.base64!) ?? new Uint8Array())));
    for (const c of chunks) ends.push((len += c.length));
    const full = new Uint8Array(len);
    chunks.forEach((c, i) => full.set(c, ends[i]! - c.length));
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(full);
    } catch {
      return parts;
    }
    const at = new Uint32Array(text.length + 1);
    for (let i = 0, b = 0; i <= text.length; i++) {
      at[i] = b;
      const c = text.charCodeAt(i);
      b += c < 0x80 ? 1 : c < 0x800 ? 2 : c >= 0xd800 && c < 0xdc00 ? 4 : c >= 0xdc00 && c < 0xe000 ? 0 : 3;
    }
    pos = (i) => at[i]!;
  }
  /** joined[i]: chunk i is joined with chunk i + 1. */
  const joined = new Array<boolean>(parts.length).fill(false);
  for (const [a, b] of secretSpans(text)) {
    if (b <= a) continue;
    const from = ends.findIndex((e) => e > pos(a));
    let to = ends.findIndex((e) => e >= pos(b));
    if (to < 0) to = parts.length - 1;
    for (let i = from; i < to; i++) joined[i] = true;
  }
  const out: Piece[] = [];
  for (let i = 0; i < parts.length; i++) {
    let j = i;
    while (joined[j]) j++;
    if (j === i) out.push(parts[i]!);
    else {
      const group = parts.slice(i, j + 1);
      out.push(
        group.every((p) => p.text !== undefined)
          ? { text: group.map((p) => p.text!).join(''), at: parts[j]!.at }
          : { base64: btoa(binOf(new Uint8Array(group.flatMap((p) => [...(p.text !== undefined ? new TextEncoder().encode(p.text) : (bytesOf(p.base64!) ?? []))])))), at: parts[j]!.at },
      );
    }
    i = j;
  }
  return out;
}

/**
 * The first `max` bytes of the event or line a piece was recorded as (after the data-less events it carries the id and
 * retry of), backed off to a UTF-8 character boundary (at most 3 bytes, so binary data loses at most those). Undefined
 * when nothing is left.
 */
function rawHead(p: Piece, max: number): Uint8Array | undefined {
  const bytes = p.pre ? joinBytes([p.pre, rawBytes(p)]) : rawBytes(p);
  let end = Math.min(max, bytes.length);
  while (end > 0 && end > max - 3 && end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
  return end > 0 ? bytes.subarray(0, end) : undefined;
}

/** Parts as `send` steps with the measured gaps as `wait` steps (rounded on the running total, so they do not drift). */
function streamOf(raw: Obj, kind: HarStream['kind'], callStart: number, headers: [string, string][]): HarStream {
  const start = num(raw.start) ?? callStart;
  const end = (typeof raw.end === 'string' && ENDS.has(raw.end) ? raw.end : 'never') as HarStream['end'];
  const format = kind === 'fetch' ? formatOf(mimeOf(headers)) : undefined;
  let pieces: Piece[] = [];
  for (const p of Array.isArray(raw.parts) ? (raw.parts as unknown[]) : []) {
    if (!isObj(p)) continue;
    const text = str(p.text);
    const base64 = text === undefined ? str(p.base64) : undefined;
    if (text === undefined && base64 === undefined) continue;
    pieces.push({ at: num(p.at), ...(text !== undefined ? { text } : { base64 }), ...(kind === 'eventsource' ? { event: str(p.event), id: str(p.id) } : {}) });
  }
  // SSE by event (as its data, see `sseSteps`), ndjson by line; plain keeps its chunks, joining only those a secret spans.
  const grouped = format !== undefined;
  if (format === 'sse') pieces = sseSteps(regroup(pieces, true));
  // An ndjson line ended by LF as its text without the LF: playback adds one (`chunkOf`). A line ended by CRLF or CR,
  // or the unfinished last one, goes out raw, so playback sends the same bytes. Raw base64 goes out as it came.
  else if (format === 'ndjson') pieces = regroup(pieces, false).map((p) => (p.text === undefined ? p : !p.open && /(^|[^\r])\n$/.test(p.text) ? { at: p.at, text: p.text.slice(0, -1), src: p.text } : rawPiece(p)));
  else if (format === 'plain') pieces = joinSecretChunks(pieces);
  const steps: HarStep[] = [];
  let prev = 0;
  let bytes = 0;
  let cut = false;
  for (const p of pieces) {
    const t = p.at === undefined ? prev : Math.max(prev, Math.round(p.at - start));
    const need = t > prev ? 2 : 1;
    if (steps.length + need > MAX_STREAM_STEPS) {
      cut = true;
      break;
    }
    let send: HarStep = p.text !== undefined ? { do: 'send', text: p.text } : { do: 'send', base64: p.base64! };
    if (p.event && p.event !== 'message') send.event = p.event;
    // An SSE `id:` with no value resets the last event id, so it is kept.
    if (p.id || (format === 'sse' && p.id !== undefined)) send.id = p.id;
    if (p.retry !== undefined) send.retry = p.retry;
    // The bytes playback sends for the step (framed as an SSE event or an ndjson line), before secrets are removed.
    let size = send.base64 !== undefined ? base64Length(send.base64) : chunkOf(send as SendStep, format).length;
    if (bytes + size > MAX_STREAM_BYTES) {
      cut = true;
      // The event or line over the budget keeps its start as recorded, up to the cap (cleaned like a cut body).
      const head = grouped ? rawHead(p, MAX_STREAM_BYTES - bytes) : undefined;
      if (!head) break;
      send = { do: 'send', base64: btoa(binOf(head)) };
      size = head.length;
    }
    if (t > prev) steps.push({ do: 'wait', ms: t - prev });
    prev = t;
    steps.push(send);
    bytes += size;
    if (cut) break;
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
  return { kind, ...(format ? { format } : {}), steps, end, ...(cut ? { cut: true as const } : {}) };
}

/** A recorded call as a HAR entry (request headers by name only, no request body) and what the entry cannot hold. */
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
  const operation = operationName(String(c.method), c.operationName);
  if (operation !== undefined) extra.operationName = operation;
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
    return { ok: false, errors: [problem('(file)', 'RECORDING_UNREADABLE')] };
  }
}
