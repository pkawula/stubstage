/** Tab counters (`count: tab`): call numbers kept per tab in `storage.session`, so they survive reloads and worker stops. */
export interface Area {
  get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

const PREFIX = 'stubstage:tab:';
/** Counter name (JSON of [mock id, counter key], never an object key like `__proto__`) -> [calls so far, time of the first call]. */
type Record_ = Record<string, [number, number]>;
/** At most this many counters for one tab; new ones past it are refused, existing ones keep working. */
export const MAX_COUNTERS = 1000;
/** A step that takes longer than this (a storage read that hangs) is given up, so later calls are not blocked. */
export const STEP_MS = 400;
/** A short fixed-size hash of the `counterBy` value, so a page cannot make big records (53 bits; a clash only merges two counters of the page itself). */
export function hash(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36).padStart(11, '0');
}
const name = (mockId: string, by: string) => JSON.stringify([mockId, hash(by)]);
const ofMock = (mockId: string) => JSON.stringify([mockId]).slice(0, -1) + ',';
const forget = (rec: Record_, mockId: string): boolean => {
  const prefix = ofMock(mockId);
  const hit = Object.keys(rec).filter((k) => k.startsWith(prefix));
  for (const k of hit) delete rec[k];
  return hit.length > 0;
};

/** Mock ids that changed or went away between two page copies (JSON text): their tab counters start again. */
export function changedIds(before: unknown, after: unknown): string[] {
  const read = (v: unknown): Map<string, string> => {
    try {
      const list: unknown = typeof v === 'string' ? JSON.parse(v) : [];
      return new Map((Array.isArray(list) ? list : []).map((m: { id: string }) => [m.id, JSON.stringify(m)]));
    } catch {
      return new Map();
    }
  };
  const was = read(before);
  const now = read(after);
  return [...was].filter(([id, sig]) => now.get(id) !== sig).map(([id]) => id);
}

export function tabCounters(area: Area, now: () => number = Date.now, stepMs: number = STEP_MS) {
  // Every change goes through this line, so call numbers are handed out one at a time. A step that hangs is given up
  // after `stepMs` (the caller gets an error), so it cannot block the ones after it; if it wakes later it writes nothing.
  let line: Promise<unknown> = Promise.resolve();
  const once = <T>(work: (alive: () => boolean) => Promise<T>): Promise<T> => {
    let alive = true;
    const done = line.then(() => {
      // The time limit starts when this step starts, not when it was queued.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const limit = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          alive = false;
          reject(new Error('storage did not answer'));
        }, stepMs);
      });
      const run = work(() => alive);
      void run.then(() => clearTimeout(timer), () => clearTimeout(timer));
      return Promise.race([run, limit]);
    });
    line = done.catch(() => {});
    return done;
  };
  const key = (tabId: number) => PREFIX + tabId;
  // The last record of each tab that a step really wrote (its `set` finished while the step was still alive). Steps still
  // read the storage, but a step that was given up and whose `set` lands late puts this record back, so a late write can
  // never roll a count back.
  const latest = new Map<number, Record_>();
  const read = async (tabId: number): Promise<Record_> => ((await area.get(key(tabId)))[key(tabId)] as Record_ | undefined) ?? {};

  return {
    /** The calls made before this one, and the ms since the first, for one counter of a tab. Counts this call. Rejects when the tab has too many counters. */
    tick: (tabId: number, mockId: string, by: string) =>
      once(async (alive) => {
        const rec = await read(tabId);
        const k = name(mockId, by);
        if (!alive()) throw new Error('given up');
        if (!Object.hasOwn(rec, k) && Object.keys(rec).length >= MAX_COUNTERS) throw new Error('too many counters');
        const [calls, first] = Object.hasOwn(rec, k) ? rec[k]! : [0, now()];
        rec[k] = [calls + 1, first];
        await area.set({ [key(tabId)]: rec });
        if (!alive()) {
          // Given up while the write was on its way: it landed after the steps that came later. Put their state back.
          const newer = latest.get(tabId);
          if (newer) await area.set({ [key(tabId)]: newer });
          throw new Error('given up');
        }
        latest.set(tabId, rec);
        return { calls, elapsed: now() - first };
      }),
    /** One mock of a tab, or all of them, start again. */
    restart: (tabId: number, mockId?: string) =>
      once(async () => {
        if (mockId === undefined) {
          latest.delete(tabId);
          return area.remove(key(tabId));
        }
        const rec = await read(tabId);
        forget(rec, mockId);
        await area.set({ [key(tabId)]: rec });
        latest.set(tabId, rec);
      }),
    /** The tab closed. */
    close: (tabId: number) =>
      once(() => {
        latest.delete(tabId);
        return area.remove(key(tabId));
      }),
    /** These mocks changed or were removed: their counters start again in every tab. */
    drop: (ids: string[]) =>
      once(async () => {
        if (ids.length === 0) return;
        const all = await area.get(null);
        for (const [k, rec] of Object.entries(all)) {
          if (!k.startsWith(PREFIX)) continue;
          const r = rec as Record_;
          const touched = ids.map((id) => forget(r, id)).some(Boolean);
          if (touched) {
            await area.set({ [k]: r });
            latest.set(Number(k.slice(PREFIX.length)), r);
          }
        }
      }),
  };
}
