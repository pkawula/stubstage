import type { StoreResult } from './store';

/** Waits before each retry of a failed page-copy sync. After the last one, the next data change or worker start tries again. */
export const RETRY_DELAYS_MS = [1_000, 5_000, 30_000];

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const browserTimers: Timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

/** A read, set or remove that failed can work later. Broken or newer data cannot, so it is not retried. */
const retryable = (r: StoreResult<void>) => !r.ok && (r.error.type === 'read-failed' || r.error.type === 'write-failed' || r.error.type === 'storage-full');

/**
 * Returns a trigger that runs `sync` and, when it fails, again after 1, 5 and 30 seconds. Every trigger (a data change, a worker start)
 * cancels the waiting retry and starts over. `sync` reads the newest data under the store lock each time, so a retry never writes an old copy.
 */
export function syncWithRetry(sync: () => Promise<StoreResult<void>>, timers: Timers = browserTimers, delays: readonly number[] = RETRY_DELAYS_MS): () => void {
  let generation = 0;
  let waiting: unknown;
  let isWaiting = false;

  const attempt = async (mine: number, n: number): Promise<void> => {
    let result: StoreResult<void>;
    try {
      result = await sync();
    } catch (e) {
      result = { ok: false, error: { type: 'write-failed', message: String(e) } };
    }
    if (mine !== generation || !retryable(result)) return; // a newer trigger took over, or retrying cannot help
    const delay = delays[n];
    if (delay === undefined) return;
    isWaiting = true;
    waiting = timers.set(() => {
      isWaiting = false;
      void attempt(mine, n + 1);
    }, delay);
  };

  return () => {
    generation++;
    if (isWaiting) timers.clear(waiting);
    isWaiting = false;
    void attempt(generation, 0);
  };
}
