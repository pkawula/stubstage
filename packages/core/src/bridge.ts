import type { MockDef } from './format';
import type { Tally } from './mock';
import { LOG_KEYS } from './log';
import { checkRecord, RECORD_LIMIT, type RecordItem } from './record';

/**
 * How the page script (MAIN world) and the bridge (ISOLATED world) talk. The page can see and fake DOM events, so:
 * - Both scripts start before any page script. They agree on a random secret in a handshake (public event names,
 *   before the page can listen). After it, every message uses an event name that contains the secret. A page that
 *   does not know the secret cannot send to the bridge, cannot listen, and cannot fake the page script's input.
 * - The page script keeps its own copies of the DOM and JSON functions it needs, so page code that replaces them
 *   later never sees the secret (it is only ever inside event names given to those copies).
 * - The messages toward the extension are small, strictly shaped JSON text (`LIMIT` bytes).
 */
export const HELLO = 'stubstage:hello';
export const SECRET = 'stubstage:secret';
export const ACK = 'stubstage:ack';
/** Only used when no secret was agreed (the bridge accepts it then, once). Otherwise a missed request uses the secret name. */
export const MISSED = 'stubstage:missed';
/** Longest message from the page toward the extension, in bytes. */
export const LIMIT = 4096;

const SECRET_FORMAT = /^[0-9a-f]{32}$/;
export const isSecret = (value: unknown): value is string => typeof value === 'string' && SECRET_FORMAT.test(value);

/**
 * The event names of one page load. `mocks`, `restart`, `ticked` and `recording` go to the page; `tick`, `missed`, `log`
 * and `record` come from it. `record` has its own size limit (`RECORD_LIMIT`), not `LIMIT`.
 */
export const channel = (secret: string) => ({
  mocks: `stubstage:${secret}:mocks`,
  restart: `stubstage:${secret}:restart`,
  ticked: `stubstage:${secret}:ticked`,
  tick: `stubstage:${secret}:tick`,
  missed: `stubstage:${secret}:missed`,
  log: `stubstage:${secret}:log`,
  record: `stubstage:${secret}:record`,
  recording: `stubstage:${secret}:recording`,
});

/** JSON text of a plain object with exactly the allowed keys (none of them `__proto__`), within `LIMIT` bytes. Says its size too. */
function read(detail: unknown, allowed: readonly string[]): { value: Record<string, unknown>; bytes: number } | undefined {
  if (typeof detail !== 'string' || detail.length > LIMIT) return undefined;
  const bytes = new TextEncoder().encode(detail).length;
  if (bytes > LIMIT) return undefined;
  try {
    const v: unknown = JSON.parse(detail);
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return undefined;
    return Object.keys(v).every((k) => allowed.includes(k)) ? { value: v as Record<string, unknown>, bytes } : undefined;
  } catch {
    return undefined;
  }
}
const parse = (detail: unknown, allowed: readonly string[]) => read(detail, allowed)?.value;
const own = (v: Record<string, unknown>, key: string) => (Object.hasOwn(v, key) ? v[key] : undefined);

/** A checked TICK message: which counter (mock id and `counterBy` value) and the page's request number. */
export function decodeTick(detail: unknown): { id: number; mock: string; key: string } | undefined {
  const v = parse(detail, ['id', 'mock', 'key']);
  const id = v && own(v, 'id');
  const mock = v && own(v, 'mock');
  const key = v && own(v, 'key');
  return typeof id === 'number' && Number.isSafeInteger(id) && id >= 0 && typeof mock === 'string' && typeof key === 'string' ? { id, mock, key } : undefined;
}

/** A checked LOG message: one entry or note of the request log (shape only; the worker checks it fully). Its size is in bytes. */
export function decodeLog(detail: unknown): { item: Record<string, unknown>; bytes: number } | undefined {
  const got = read(detail, LOG_KEYS);
  return got && { item: got.value, bytes: got.bytes };
}

/** A checked RECORD message (one part of a page recording), within `RECORD_LIMIT` characters. */
export function decodeRecord(detail: unknown): RecordItem | undefined {
  if (typeof detail !== 'string' || detail.length > RECORD_LIMIT) return undefined;
  try {
    return checkRecord(JSON.parse(detail));
  } catch {
    return undefined;
  }
}

/** A checked RECORDING message: `{ on }`, a boolean. */
export function decodeRecording(detail: unknown): boolean | undefined {
  const on = parse(detail, ['on'])?.on;
  return typeof on === 'boolean' ? on : undefined;
}

/** A checked MISSED message: nothing but `{}`. */
export const decodeMissed = (detail: unknown): boolean => parse(detail, []) !== undefined;

/** A checked RESTART message: the mock id, or undefined for all. Anything else is refused (null). */
export function decodeRestart(detail: unknown): { mock?: string } | null {
  const v = parse(detail, ['mock']);
  const mock = v && own(v, 'mock');
  if (!v || (mock !== undefined && typeof mock !== 'string')) return null;
  return mock === undefined ? {} : { mock };
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** A checked answer to a tab counter call. Missing numbers mean the counter could not be read. */
export function decodeTicked(detail: unknown): { id: number; tally?: Tally } | undefined {
  const v = parse(detail, ['id', 'calls', 'elapsed']);
  const id = v && own(v, 'id');
  if (!v || typeof id !== 'number') return undefined;
  const calls = own(v, 'calls');
  const elapsed = own(v, 'elapsed');
  return num(calls) && num(elapsed) ? { id, tally: { calls, elapsed } } : { id };
}

/**
 * Page side of the link. Takes its own copies of the functions it needs before any page script runs (this must be
 * called at `document_start`). The secret is only ever passed as an event name to those copies.
 */
export function connectPage(doc: Document, on: { mocks(detail: unknown): void; restart(detail: unknown): void; recording?(detail: unknown): void }) {
  const apply = Reflect.apply;
  const Event_ = CustomEvent;
  const dispatch = EventTarget.prototype.dispatchEvent;
  const listen = EventTarget.prototype.addEventListener;
  const detailOf = Object.getOwnPropertyDescriptor(CustomEvent.prototype, 'detail')!.get!;
  const stringify = JSON.stringify;
  const emit = (name: string, detail?: string) => void apply(dispatch, doc, [new Event_(name, { __proto__: null, detail } as CustomEventInit)]);
  const hear = (name: string, fn: (detail: unknown) => void) => void apply(listen, doc, [name, (e: Event) => fn(apply(detailOf, e, []))]);

  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let secret = '';
  for (let i = 0; i < 16; i++) secret += (bytes[i]! + 256).toString(16).slice(1);
  const names = channel(secret);
  /** The bridge has the secret (it answered, or we answered its hello). Later hellos and acks are ignored. */
  let agreed = false;
  hear(ACK, () => void (agreed = true));
  hear(HELLO, () => {
    if (agreed) return;
    agreed = true;
    emit(SECRET, secret);
  });
  hear(names.mocks, on.mocks);
  hear(names.restart, on.restart);
  if (on.recording) hear(names.recording, on.recording);

  let next = 0;
  const waiting = new Map<number, (t: Tally | undefined) => void>();
  hear(names.ticked, (detail) => {
    const got = decodeTicked(detail);
    const done = got && waiting.get(got.id);
    if (got && done) {
      waiting.delete(got.id);
      done(got.tally);
    }
  });
  // Bridge first: it is already listening. Page first: it answers our hello.
  emit(SECRET, secret);

  return {
    secret,
    /** Asks for the next call number of a tab counter. */
    tab: (mock: string, key: string) =>
      new Promise<Tally | undefined>((resolve) => {
        const id = ++next;
        waiting.set(id, resolve);
        emit(names.tick, stringify({ id, mock, key }));
      }),
    missed: () => emit(agreed ? names.missed : MISSED, '{}'),
    /** Reports a log entry or note to the bridge. Does nothing before a secret is agreed. Never throws and never waits. */
    log: (item: object) => {
      if (!agreed) return;
      try {
        emit(names.log, stringify(item));
      } catch {
        // the log never makes a request fail
      }
    },
    /** Reports a recording message to the bridge, like `log`: never throws, never waits. */
    record: (item: RecordItem) => {
      if (!agreed) return;
      try {
        emit(names.record, stringify(item));
      } catch {
        // recording never makes a request fail
      }
    },
  };
}

/**
 * A wildcard whose origin part has a `*` (`http://127.0.0.1*`, `*://app.test*`): it is anchored at the start, so the text before the
 * first `*` must be the start of the page address `origin + path`. Left out only when that text and the origin cannot both be the
 * start of one address (the path starts with `/`, so a longer text is judged no further: unsure, kept). A `*` that opens the pattern
 * (`*://`) is passed, and the host part after it is judged the same way against the origin's host.
 */
function wildcardReaches(value: string, origin: string): boolean {
  const lead = (s: string) => s.slice(0, s.indexOf('*') === -1 ? s.length : s.indexOf('*'));
  const compatible = (text: string, against: string) => against.startsWith(text) || text.startsWith(against);
  if (value.startsWith('*://')) {
    const at = origin.indexOf('://');
    return at === -1 || compatible(lead(value.slice(4)), origin.slice(at + 3));
  }
  return compatible(lead(value), origin);
}

/** Whether a mock's page URL condition can hold for a frame of this origin. When unsure: true. Mirrors `urlMatches` in match.ts. */
function reaches(pattern: { type: string; value: string } | undefined, origin: string): boolean {
  if (!pattern || origin === 'null' || !['exact', 'wildcard', 'param'].includes(pattern.type)) return true;
  const hash = pattern.value.indexOf('#');
  const value = hash === -1 ? pattern.value : pattern.value.slice(0, hash);
  if (value.startsWith('/')) return true;
  const at = value.indexOf('/', value.indexOf('//') + 2);
  const named = at === -1 ? value : value.slice(0, at);
  if (pattern.type === 'param') return named.toLowerCase() === origin;
  if (pattern.type === 'wildcard') return named.includes('*') ? wildcardReaches(value, origin) : named === origin;
  try {
    return new URL(value).origin === origin;
  } catch {
    return true;
  }
}

/** The mocks that can apply to a frame of this origin (a page URL condition naming another origin leaves a mock out). Order is kept. */
export const forOrigin = (mocks: readonly MockDef[], origin: string): MockDef[] => mocks.filter((m) => reaches(m.match.pageUrl, origin));

export const encode = (mocks: readonly MockDef[]): string => JSON.stringify(mocks);

export function decode(detail: unknown): MockDef[] | undefined {
  if (typeof detail !== 'string') return undefined;
  try {
    const value: unknown = JSON.parse(detail);
    return Array.isArray(value) && value.every(isMock) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Shape check only (the page script must not bundle the validator). The bridge sends data the loader already checked. */
function isMock(value: unknown): value is MockDef {
  const m = value as Partial<MockDef> | null;
  if (typeof m !== 'object' || m === null || typeof m.id !== 'string' || typeof m.enabled !== 'boolean') return false;
  if (typeof m.match !== 'object' || m.match === null || Array.isArray(m.match)) return false;
  if (m.sequence === undefined) return true;
  const cues = (m.sequence as { cues?: unknown } | null)?.cues;
  return Array.isArray(cues) && cues.every((c) => typeof c === 'object' && c !== null && typeof (c as { type?: unknown }).type === 'string');
}
