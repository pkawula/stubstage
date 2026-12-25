import { createHash } from 'node:crypto';
import type { Tally } from '@stubstage/core';

/** At most this many tab counters for one page, as in the extension. */
const MAX_COUNTERS = 1000;

/** Tab counters (`count: tab`): call numbers kept per page outside the page, so they survive navigations and are shared by its frames. */
export function createTabCounters(now: () => number = Date.now) {
  const pages = new WeakMap<object, Map<string, { calls: number; first: number; version: string }>>();
  // `version`: what the mock is like now. A counter made for another one starts again.
  return (page: object, mockId: string, key: string, version = ''): Tally | null => {
    let counters = pages.get(page);
    if (!counters) pages.set(page, (counters = new Map()));
    // The key comes from the page: a hash keeps the record small.
    const name = JSON.stringify([mockId, createHash('sha256').update(key).digest('base64')]);
    let counter = counters.get(name);
    if (!counter || counter.version !== version) {
      if (!counter && counters.size >= MAX_COUNTERS) return null;
      counters.set(name, (counter = { calls: 0, first: now(), version }));
    }
    return { calls: counter.calls++, elapsed: now() - counter.first };
  };
}
