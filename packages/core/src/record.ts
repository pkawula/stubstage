// What a page recording is made of, and the strict check of the messages that carry it (page script → bridge → panel).
// No browser API and no imports: the page script, the bridge and the panel all use it.

/** Bytes of one recorded body kept; the rest is cut. */
export const MAX_RECORD_BODY = 1024 * 1024;
/** Bytes of `send` payload kept per recorded stream. */
export const MAX_STREAM_BYTES = 1024 * 1024;
/** Steps kept per recorded stream. */
export const MAX_STREAM_STEPS = 2000;
/** Longest GraphQL operation name (#227). */
export const MAX_OPERATION_NAME = 200;
/** Longest recording message from the page (JSON text, in characters): a 1 MB body even with every character escaped, and its head. */
export const RECORD_LIMIT = 8 * 1024 * 1024;
/** The only request headers whose names are recorded (so they can be listed as removed). Values never are. */
export const SIGN_IN_HEADERS = ['cookie', 'authorization', 'proxy-authorization'];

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

/** One call answered by the real server, as the page saw it. Request header values and bodies are never recorded: of a request body, only the GraphQL operation name is. */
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
  /** GraphQL `operationName` of the request body (#227). */
  operationName?: string;
  body?: { text: string } | { base64: string };
  /** Original body size in bytes, when known. */
  size?: number;
  /** The body was already cut before it got here. */
  cut?: boolean;
  /** The page script could not read the body (opaque, XHR document). */
  bodyMissing?: boolean;
  stream?: RecordedStream;
}

/**
 * One recording message. `call`: a finished call, or the head of a stream (`stream.parts` empty, `end: never`);
 * `part`: the next part of stream `id`; `end`: how stream `id` ended. Ids are per page load and frame.
 */
export type RecordItem =
  | { op: 'call'; id: number; call: RecordedCall }
  | { op: 'part'; id: number; part: RecordedPart }
  | { op: 'end'; id: number; end: 'close' | 'error'; endAt: number; code?: number; reason?: string };

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
/** Exactly these keys (no `__proto__`), the required ones present. */
const shaped = (x: unknown, need: string[], may: string[] = []): x is Obj =>
  isObj(x) && need.every((k) => Object.hasOwn(x, k)) && Object.keys(x).every((k) => need.includes(k) || may.includes(k));
const time = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x >= 0;
const str = (x: unknown) => typeof x === 'string';
const optional = (o: Obj, k: string, ok: (x: unknown) => boolean) => !Object.hasOwn(o, k) || ok(o[k]);
const KINDS = ['fetch', 'xhr', 'eventsource', 'websocket'];
/** Text or base64, exactly one. */
const payload = (o: Obj) => str(o.text) !== str(o.base64) && (o.text === undefined || o.base64 === undefined);

function isCall(c: unknown): c is RecordedCall {
  if (!shaped(c, ['kind', 'method', 'url', 'start', 'status', 'headers', 'requestHeaderNames'], ['statusText', 'operationName', 'body', 'size', 'cut', 'bodyMissing', 'stream'])) return false;
  const s = c.stream;
  return (
    KINDS.includes(c.kind as string) &&
    str(c.method) &&
    str(c.url) &&
    time(c.start) &&
    Number.isInteger(c.status) &&
    (c.status as number) >= 0 &&
    (c.status as number) <= 999 &&
    optional(c, 'statusText', str) &&
    optional(c, 'operationName', (x) => typeof x === 'string' && x.length >= 1 && x.length <= MAX_OPERATION_NAME) &&
    Array.isArray(c.headers) &&
    c.headers.every((h) => Array.isArray(h) && h.length === 2 && str(h[0]) && str(h[1])) &&
    Array.isArray(c.requestHeaderNames) &&
    c.requestHeaderNames.every((n) => SIGN_IN_HEADERS.includes(n as string)) &&
    optional(c, 'body', (b) => shaped(b, [], ['text', 'base64']) && payload(b)) &&
    optional(c, 'size', time) &&
    optional(c, 'cut', (x) => x === true) &&
    optional(c, 'bodyMissing', (x) => x === true) &&
    // A stream starts empty and open; its parts and end come as their own messages.
    (s === undefined || (shaped(s, ['start', 'parts', 'end']) && time(s.start) && Array.isArray(s.parts) && s.parts.length === 0 && s.end === 'never'))
  );
}

/** A recording message of the exact shape, or undefined. Never throws. */
export function checkRecord(v: unknown): RecordItem | undefined {
  try {
    if (!isObj(v) || !Number.isSafeInteger(v.id) || (v.id as number) < 1) return undefined;
    if (v.op === 'call') return shaped(v, ['op', 'id', 'call']) && isCall(v.call) ? (v as RecordItem) : undefined;
    if (v.op === 'part') {
      const p = v.part;
      return shaped(v, ['op', 'id', 'part']) && shaped(p, ['at'], ['text', 'base64', 'event', 'id']) && time(p.at) && payload(p) && optional(p, 'event', str) && optional(p, 'id', str) ? (v as RecordItem) : undefined;
    }
    if (v.op === 'end')
      return shaped(v, ['op', 'id', 'end', 'endAt'], ['code', 'reason']) && (v.end === 'close' || v.end === 'error') && time(v.endAt) && optional(v, 'code', Number.isInteger) && optional(v, 'reason', str) ? (v as RecordItem) : undefined;
  } catch {
    // not a message
  }
  return undefined;
}
