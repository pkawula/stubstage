import type { CueDef, MockDef } from './format';
import { isActive, isSupported, isWebSocketMock, matches, websocketReasons, type RequestSample } from './match';
import { pickCue, type Tally } from './mock';
import { cut, maskUrl, MAX_NOTE, MAX_TEXT, safeNote, type LogKind, type LogNote, type LogPost, type Who } from './log';
import { createRecorder } from './capture';
import type { RecordItem } from './record';

export const GATE_TIMEOUT_MS = 300;
/** Longest wait one timer can take; longer delays are waited in pieces. */
const MAX_TIMER = 2_147_483_647;

export interface EngineOptions {
  timeoutMs?: number;
  /** A request left for the real server because the mocks had not arrived. */
  onMissed?: (method: string, url: string) => void;
  /** A change that could not be made (mock id and a plain reason). */
  onNote?: (mockId: string, reason: string) => void;
  /** Random numbers in [0, 1). Tests replace it. */
  random?: () => number;
  /** The clock in ms. Tests replace it. */
  now?: () => number;
  /**
   * Hands out the next call number of a tab counter (`count: tab`): the calls made before this one and the ms since
   * the first. One call at a time, kept outside the page. Undefined or a rejection: the counter cannot be read.
   */
  tab?: (mockId: string, key: string) => Promise<Tally | undefined>;
  /** How long to wait for a tab counter before the request goes to the real server. */
  tabTimeoutMs?: number;
  /**
   * The request log: one entry for each request (see `Engine.track`), and later notes for it. Never waited for; an error
   * in it is swallowed, so a request never fails or waits because of the log. Without it nothing is tracked.
   */
  onLog?: (item: LogPost | LogNote) => void;
  /** Recording (issue 22): messages about calls the real server answered, while recording is on. Without it nothing is recorded. */
  onRecord?: (item: RecordItem) => void;
}

/** What the log is told about one request. `done` once (when it is decided who answers); notes any time after. */
export interface Track {
  /** The cue the next call of the mock plays (from 1; 0 is the real server), when certain. Goes into the entry made by `done`. */
  next(cue: number | undefined): void;
  done(who: Who, info?: { mock?: MockDef; cue?: CueDef; reason?: string }): void;
  note(text: string): void;
}
const NOT_TRACKED: Track = { next() {}, done() {}, note() {} };

export const TAB_TIMEOUT_MS = 1000;

/** A body that can only be read later (a Blob): a sync XHR cannot match on it. */
export const WAIT = Symbol('wait');

/** Rejects with the signal's reason when it aborts first. */
export function until<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
    if (signal.aborted) stop();
  });
}

/** Waits `ms` (any length, never early), or rejects with the signal's reason at once. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  const end = Date.now() + ms;
  let timer: ReturnType<typeof setTimeout>;
  const pieces = (): Promise<void> => {
    const left = end - Date.now();
    return left > 0 ? new Promise<void>((done) => void (timer = setTimeout(done, Math.min(left, MAX_TIMER)))).then(pieces) : Promise.resolve();
  };
  return until(pieces(), signal).finally(() => clearTimeout(timer));
}

/** What fetch and XHR share: the 300 ms gate, the mocks, the matcher and the cue counters. */
export function createEngine({ timeoutMs = GATE_TIMEOUT_MS, onMissed, onNote, onLog, onRecord, random = Math.random, now = Date.now, tab, tabTimeoutMs = TAB_TIMEOUT_MS }: EngineOptions = {}) {
  /** Page counters per mock (one per `counterBy` value). A mock that changed or was removed starts again. */
  type Counter = { calls: number; first: number };
  type Entry = { sig: string; counters: Map<string, Counter> };
  let state = new Map<string, Entry>();
  let mocks: readonly MockDef[] | undefined;
  let usable: MockDef[] = [];
  let sockets: MockDef[] = [];
  let open = false;
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = () => {
      open = true;
      resolve();
    };
  });
  const timer = setTimeout(release, timeoutMs);
  /** Which counter of the mock this request uses: one for all, one per path, or one per value of a query key. */
  const keyOf = (mock: MockDef, sample: RequestSample): string => {
    const by = mock.sequence?.counterBy;
    if (!by) return '';
    try {
      const u = new URL(sample.url);
      return by === 'path' ? u.pathname : (u.searchParams.get(by) ?? '');
    } catch {
      return '';
    }
  };
  /** The cue the next call would play, without counting it. */
  const peek = (mock: MockDef, key: string): CueDef => {
    const c = state.get(mock.id)?.counters.get(key);
    return pickCue(mock, c ? { calls: c.calls, elapsed: now() - c.first } : { calls: 0, elapsed: 0 }, random);
  };
  const count = (mock: MockDef, key: string) => {
    const counters = state.get(mock.id)?.counters;
    if (!counters) return;
    const c = counters.get(key) ?? { calls: 0, first: now() };
    c.calls++;
    counters.set(key, c);
  };
  /** The cue the call after `calls` made so far plays: from 1, 0 for the real server; unknown (undefined) for `random` and `time`. */
  const upcoming = (mock: MockDef, calls: number): number | undefined => {
    const seq = mock.sequence;
    if (!seq || seq.cues.length === 0 || seq.pick === 'random' || seq.pick === 'time') return undefined;
    return seq.cues.indexOf(pickCue(mock, { calls, elapsed: 0 }, random)) + 1;
  };
  const byTab = (mock: MockDef) => mock.sequence?.count === 'tab';
  let seq = 0;
  const post = (item: LogPost | LogNote) => {
    try {
      onLog?.(item);
    } catch {
      // the log never makes a request fail
    }
  };

  /** The tab counter's answer, or undefined when it did not come within the time (the request goes to the real server). */
  async function tabTally(mock: MockDef, key: string, signal?: AbortSignal): Promise<Tally | undefined> {
    if (!tab) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<undefined>((resolve) => void (timer = setTimeout(() => resolve(undefined), tabTimeoutMs)));
    try {
      return await until(Promise.race([tab(mock.id, key).catch(() => undefined), limit]), signal);
    } finally {
      clearTimeout(timer);
    }
  }

  /** XHR does not play stream cues: the mock is skipped, with a note. */
  const skipsXhr = (m: MockDef, track?: Track): boolean => {
    if (!m.sequence?.cues.some((c) => c.type === 'stream')) return false;
    onNote?.(m.id, 'stream cues play only for fetch');
    track?.note('stream cues play only for fetch');
    return true;
  };

  /** A mock with stream cues is for the request types of those cues only (fetch or EventSource); one with none is for all. */
  const suits = (m: MockDef, via: string): boolean => {
    const kinds = m.sequence?.cues.flatMap((c) => (c.type === 'stream' ? [c.kind] : [])) ?? [];
    return kinds.length === 0 || kinds.includes(via as 'fetch');
  };

  return {
    /** The recorder of calls the real server answers (only with `onRecord`). */
    rec: onRecord ? createRecorder(onRecord, now) : undefined,
    /** Resolves when the mocks arrived or the 300 ms passed. */
    ready,
    get open() {
      return open;
    },
    /** Mocks arrived and there are none: nothing to do, touch nothing. */
    get empty() {
      return mocks?.length === 0;
    },
    /** True when the mocks never arrived in time (the request goes to the real server). */
    get missing() {
      return mocks === undefined;
    },
    /** Some mock has a body condition, so request bodies must be kept for reading. */
    get needsBody() {
      return usable.some((m) => m.match.body !== undefined);
    },
    missed: (method: string, url: string) => onMissed?.(method, url),
    note: (mockId: string, reason: string, track?: Track) => {
      onNote?.(mockId, reason);
      track?.note(reason);
    },
    /** The request log is on. */
    get logging() {
      return onLog !== undefined;
    },
    /**
     * Starts the log entry of one request. The address is masked here. Call `done` once, when it is decided who answers
     * (a mock, the real server, nobody in time, or the page stopped it first); a second call does nothing.
     */
    track(method: string, url: string, kind: LogKind): Track {
      if (!onLog) return NOT_TRACKED;
      // Page code may have replaced the built-ins used here: whatever goes wrong, the request goes on as if not logged.
      try {
        const shown = maskUrl(url);
        if (shown === '') return NOT_TRACKED;
        const n = ++seq;
        let finished = false;
        let upcoming: number | undefined;
        return {
          next(cue) {
            upcoming = cue;
          },
          done(who, info = {}) {
            if (finished) return;
            finished = true;
            try {
              const entry: LogPost = { n, time: now(), method: String(method).toUpperCase().slice(0, 20), url: shown, kind, who };
              const { mock, cue, reason } = info;
              if (mock) {
                entry.mockId = cut(mock.id, MAX_TEXT);
                entry.mockName = cut(mock.name, MAX_TEXT);
                const at = cue ? (mock.sequence?.cues.indexOf(cue) ?? -1) : -1;
                if (at !== -1) entry.cue = at + 1;
              }
              if (cue) {
                entry.cueType = cue.type;
                if (cue.type === 'response') entry.status = cue.status;
                else if (cue.type === 'stream') entry.status = cue.status ?? 200;
              }
              if (reason) entry.reason = cut(reason, MAX_TEXT);
              if (upcoming !== undefined && mock) entry.next = upcoming;
              post(entry);
            } catch {
              // not logged
            }
          },
          note(text) {
            try {
              post({ n, note: safeNote(text) || cut(text, MAX_NOTE) });
            } catch {
              // not logged
            }
          },
        };
      } catch {
        return NOT_TRACKED;
      }
    },

    setMocks(next: readonly MockDef[]) {
      const kept = new Map<string, Entry>();
      for (const m of next) {
        const sig = JSON.stringify(m);
        const old = state.get(m.id);
        kept.set(m.id, { sig, counters: old?.sig === sig ? old.counters : new Map() });
      }
      state = kept;
      mocks = next;
      usable = next.filter((m) => isActive(m, []) && isSupported(m) && !isWebSocketMock(m));
      sockets = next.filter((m) => isActive(m, []) && isWebSocketMock(m) && websocketReasons(m).length === 0);
      clearTimeout(timer);
      release();
    },

    /**
     * The first mock that fits. A body is read only when the mock's other conditions hold, and at most once.
     * `body` gives the text of the body as it was at the time of the call (undefined: none or unreadable).
     */
    async find(sample: RequestSample, body: (() => Promise<string | undefined>) | undefined, signal?: AbortSignal, xhr?: Track, via: 'fetch' | 'eventsource' = 'fetch'): Promise<MockDef | undefined> {
      let text: Promise<string | undefined> | undefined;
      for (const m of usable) {
        const { body: wanted, ...rest } = m.match;
        if (!matches(rest, sample)) continue;
        if (xhr && skipsXhr(m, xhr)) continue;
        if (!suits(m, via)) continue;
        if (wanted && !matches({ body: wanted }, { ...sample, body: await until((text ??= body ? body() : Promise.resolve(undefined)), signal) })) continue;
        return m;
      }
      return undefined;
    },

    /** The first WebSocket mock whose conditions hold (a socket has no headers and no body, so a body condition never holds). */
    findSocket(sample: RequestSample): MockDef | undefined {
      return sockets.find((m) => m.match.body === undefined && matches(m.match, sample));
    },

    /**
     * Like `find`, but never waits (a sync XHR cannot), and it counts the call of the mock it returns. A mock that would
     * have to wait is skipped, and the next one tried (nothing counted): one whose next cue has a delay or never answers,
     * one with a tab counter, or one whose body condition needs a body that cannot be read now.
     * `body` is the text of the body, undefined when none or unreadable, or WAIT when it can only be read later (a Blob).
     */
    findNow(sample: RequestSample, body: string | undefined | typeof WAIT, track?: Track): { mock: MockDef; cue: CueDef } | undefined {
      for (const m of usable) {
        const { body: wanted, ...rest } = m.match;
        if (!matches(rest, sample)) continue;
        if (skipsXhr(m, track)) continue;
        if (wanted && (body === WAIT || !matches({ body: wanted }, { ...sample, body }))) continue;
        if (byTab(m)) continue;
        const key = keyOf(m, sample);
        const cue = peek(m, key);
        if (cue.delay !== undefined || (cue.type === 'fault' && cue.kind === 'timeout')) continue;
        count(m, key);
        track?.next(upcoming(m, state.get(m.id)?.counters.get(key)?.calls ?? 0));
        return { mock: m, cue };
      }
      return undefined;
    },

    /**
     * The cue this call plays, and counts the call. A mock without a sequence goes to the real server. A tab counter is
     * read from outside the page: when it does not answer in time the request goes to the real server (undefined), with a miss.
     */
    next(mock: MockDef, sample: RequestSample, signal?: AbortSignal, track?: Track): CueDef | undefined | Promise<CueDef | undefined> {
      const key = keyOf(mock, sample);
      if (!byTab(mock)) {
        const cue = peek(mock, key);
        count(mock, key);
        track?.next(upcoming(mock, state.get(mock.id)?.counters.get(key)?.calls ?? 0));
        return cue;
      }
      return tabTally(mock, key, signal).then((tally) => {
        if (tally) {
          track?.next(upcoming(mock, tally.calls + 1));
          return pickCue(mock, tally, random);
        }
        onMissed?.(sample.method, sample.url);
        return undefined;
      });
    },

    /** Starts the page counters of one mock, or of all, again. Answers already given are not touched. */
    restart(mockId?: string) {
      for (const [id, entry] of state) if (mockId === undefined || id === mockId) entry.counters.clear();
    },

    /** The cue's delay, if it has one. Applies to every cue type. */
    wait(cue: CueDef, signal?: AbortSignal): Promise<void> | undefined {
      const d = cue.delay;
      if (d === undefined) return undefined;
      return sleep(typeof d === 'number' ? d : d.min + random() * (d.max - d.min), signal);
    },
  };
}

export type Engine = ReturnType<typeof createEngine>;
