import { AI_LEFT_OUT_KEY } from './keys';
import type { LocalArea } from './off';
import { en } from './text/en';

// The fields left out of what is sent to an AI, per site (issue 33). Like `off.ts`: parse, read, a locked set.
// Unlike the off list, a read that fails is reported: nothing may be sent when the list is not known (D-7).

const PATTERN = /^https?:\/\/[^/*]+\/\*$/;
const MAX_PATH = 1000;

export type LeftOutMap = Record<string, string[]>;

const paths = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((p): p is string => typeof p === 'string' && p.length > 0 && p.length <= MAX_PATH))] : []);

/** The stored map: only site patterns with lists of paths count; anything else (missing, broken) is nothing left out. */
export function parseLeftOut(value: unknown): LeftOutMap {
  const out: LeftOutMap = {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return out;
  for (const [site, list] of Object.entries(value)) {
    if (!PATTERN.test(site)) continue;
    const p = paths(list);
    if (p.length > 0) out[site] = p;
  }
  return out;
}

export type LeftOutRead = { ok: true; paths: string[] } | { ok: false; error: string };

/** The paths left out on one site. A read that fails gives an error, never an empty list. */
export async function readLeftOut(area: Pick<LocalArea, 'get'>, site: string): Promise<LeftOutRead> {
  try {
    return { ok: true, paths: parseLeftOut((await area.get(AI_LEFT_OUT_KEY))[AI_LEFT_OUT_KEY])[site] ?? [] };
  } catch {
    return { ok: false, error: en.ai.readError };
  }
}

export type LeftOutResult = { ok: true } | { ok: false; error: string };

const locked = <T>(fn: () => Promise<T>): Promise<T> => (typeof navigator !== 'undefined' && navigator.locks ? navigator.locks.request('stubstage-ai-left-out', fn) : fn());

/** Leaves one path out on a site, or puts it back. Read, edited and written under a lock, so two panels cannot undo each other. */
export function setLeftOut(area: LocalArea, site: string, path: string, out: boolean): Promise<LeftOutResult> {
  if (!PATTERN.test(site) || path.length === 0 || path.length > MAX_PATH) return Promise.resolve({ ok: false, error: en.ai.saveError() });
  return locked(async (): Promise<LeftOutResult> => {
    try {
      const map = parseLeftOut((await area.get(AI_LEFT_OUT_KEY))[AI_LEFT_OUT_KEY]);
      const have = map[site] ?? [];
      if (have.includes(path) === out) return { ok: true };
      const next = out ? [...have, path].sort() : have.filter((p) => p !== path);
      if (next.length > 0) map[site] = next;
      else delete map[site];
      await area.set({ [AI_LEFT_OUT_KEY]: map });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: en.ai.saveError(e instanceof Error && e.message ? e.message : undefined) };
    }
  });
}
