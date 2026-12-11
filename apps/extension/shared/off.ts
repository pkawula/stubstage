import { OFF_KEY } from './keys';
import { en } from './text/en';

/** The part of `storage.local` used here, so tests can pass a fake. */
export interface LocalArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

const PATTERN = /^https?:\/\/[^/*]+\/\*$/;

/** The off list from a stored value: only site patterns count; anything else (missing, broken) is an empty list. */
export function parseOff(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((v): v is string => typeof v === 'string' && PATTERN.test(v)))] : [];
}

/** The saved off list. An unreadable one counts as empty. Never throws. */
export async function readOff(area: Pick<LocalArea, 'get'>): Promise<string[]> {
  try {
    return parseOff((await area.get(OFF_KEY))[OFF_KEY]);
  } catch {
    return [];
  }
}

export type OffResult = { ok: true } | { ok: false; error: string };

/** Without Web Locks (e.g. Node), changes still run one at a time in this context, so none is lost. */
let queue: Promise<unknown> = Promise.resolve();
const locked = <T>(fn: () => Promise<T>): Promise<T> => {
  if (typeof navigator !== 'undefined' && navigator.locks) return navigator.locks.request('stubstage-off', fn);
  const run = queue.then(() => fn(), () => fn());
  queue = run.catch(() => {});
  return run;
};

/**
 * Turns one site off or on. The change is read, edited and written under a lock, so two panels cannot undo each other.
 * If the list cannot be read or saved, the old state stays and the result says why.
 */
export function setSiteOff(area: LocalArea, pattern: string, off: boolean): Promise<OffResult> {
  if (!PATTERN.test(pattern)) return Promise.resolve({ ok: false, error: en.site.cannotSwitch });
  return locked(async (): Promise<OffResult> => {
    try {
      const have = parseOff((await area.get(OFF_KEY))[OFF_KEY]);
      if (have.includes(pattern) === off) return { ok: true };
      await area.set({ [OFF_KEY]: off ? [...have, pattern].sort() : have.filter((p) => p !== pattern) });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: en.common.couldNotSave(e instanceof Error && e.message ? e.message : undefined) };
    }
  });
}
