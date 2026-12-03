import type { CueDef, MockDef } from './format';
import { isActive, isSupported, matches, type RequestSample } from './match';
import { cueForCall } from './mock';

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
}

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
export function createEngine({ timeoutMs = GATE_TIMEOUT_MS, onMissed, onNote, random = Math.random }: EngineOptions = {}) {
  /** Cue position per mock. A mock that changed or was removed starts again at cue 1. */
  let state = new Map<string, { sig: string; calls: number }>();
  let mocks: readonly MockDef[] | undefined;
  let usable: MockDef[] = [];
  let open = false;
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = () => {
      open = true;
      resolve();
    };
  });
  const timer = setTimeout(release, timeoutMs);
  /** The cue the next call would play, without counting it. */
  const peek = (mock: MockDef): CueDef => cueForCall(mock, state.get(mock.id)?.calls ?? 0) ?? { type: 'real' };

  return {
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
    note: (mockId: string, reason: string) => onNote?.(mockId, reason),

    setMocks(next: readonly MockDef[]) {
      const kept = new Map<string, { sig: string; calls: number }>();
      for (const m of next) {
        const sig = JSON.stringify(m);
        const old = state.get(m.id);
        kept.set(m.id, { sig, calls: old?.sig === sig ? old.calls : 0 });
      }
      state = kept;
      mocks = next;
      usable = next.filter((m) => isActive(m, []) && isSupported(m));
      clearTimeout(timer);
      release();
    },

    /**
     * The first mock that fits. A body is read only when the mock's other conditions hold, and at most once.
     * `body` gives the text of the body as it was at the time of the call (undefined: none or unreadable).
     */
    async find(sample: RequestSample, body: (() => Promise<string | undefined>) | undefined, signal?: AbortSignal): Promise<MockDef | undefined> {
      let text: Promise<string | undefined> | undefined;
      for (const m of usable) {
        const { body: wanted, ...rest } = m.match;
        if (!matches(rest, sample)) continue;
        if (wanted && !matches({ body: wanted }, { ...sample, body: await until((text ??= body ? body() : Promise.resolve(undefined)), signal) })) continue;
        return m;
      }
      return undefined;
    },

    /**
     * Like `find`, but never waits (a sync XHR cannot). A mock that would have to wait is skipped, and the next one tried:
     * one whose next cue has a delay or never answers, or whose body condition needs a body that cannot be read now.
     * `body` is the text of the body, undefined when none or unreadable, or WAIT when it can only be read later (a Blob).
     */
    findNow(sample: RequestSample, body: string | undefined | typeof WAIT): MockDef | undefined {
      for (const m of usable) {
        const { body: wanted, ...rest } = m.match;
        if (!matches(rest, sample)) continue;
        if (wanted && (body === WAIT || !matches({ body: wanted }, { ...sample, body }))) continue;
        const cue = peek(m);
        if (cue.delay !== undefined || (cue.type === 'fault' && cue.kind === 'timeout')) continue;
        return m;
      }
      return undefined;
    },

    /** The cue this call plays (a mock without a sequence goes to the real server), and counts the call. */
    next(mock: MockDef): CueDef {
      const cue = peek(mock);
      const entry = state.get(mock.id);
      if (entry) entry.calls++;
      return cue;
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
