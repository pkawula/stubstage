/** Tab counters (`count: tab`): call numbers kept per tab in `storage.session`, so they survive reloads and worker stops. */
export interface Area {
  get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

const PREFIX = 'stubstage:tab:';
/** Counter name (JSON of [mock id, counter key], never an object key like `__proto__`) -> [calls so far, time of the first call]. */
type Record_ = Record<string, [number, number]>;
const name = (mockId: string, by: string) => JSON.stringify([mockId, by]);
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

export function tabCounters(area: Area, now: () => number = Date.now) {
  // Every change goes through this line, so call numbers are handed out one at a time.
  let line: Promise<unknown> = Promise.resolve();
  const once = <T>(work: () => Promise<T>): Promise<T> => {
    const run = line.then(work);
    line = run.catch(() => {});
    return run;
  };
  const key = (tabId: number) => PREFIX + tabId;
  const read = async (tabId: number): Promise<Record_> => ((await area.get(key(tabId)))[key(tabId)] as Record_ | undefined) ?? {};

  return {
    /** The calls made before this one, and the ms since the first, for one counter of a tab. Counts this call. */
    tick: (tabId: number, mockId: string, by: string) =>
      once(async () => {
        const rec = await read(tabId);
        const k = name(mockId, by);
        const [calls, first] = Object.hasOwn(rec, k) ? rec[k]! : [0, now()];
        rec[k] = [calls + 1, first];
        await area.set({ [key(tabId)]: rec });
        return { calls, elapsed: now() - first };
      }),
    /** One mock of a tab, or all of them, start again. */
    restart: (tabId: number, mockId?: string) =>
      once(async () => {
        if (mockId === undefined) return area.remove(key(tabId));
        const rec = await read(tabId);
        forget(rec, mockId);
        await area.set({ [key(tabId)]: rec });
      }),
    /** The tab closed. */
    close: (tabId: number) => once(() => area.remove(key(tabId))),
    /** These mocks changed or were removed: their counters start again in every tab. */
    drop: (ids: string[]) =>
      once(async () => {
        if (ids.length === 0) return;
        const all = await area.get(null);
        for (const [k, rec] of Object.entries(all)) {
          if (!k.startsWith(PREFIX)) continue;
          const r = rec as Record_;
          const touched = ids.map((id) => forget(r, id)).some(Boolean);
          if (touched) await area.set({ [k]: r });
        }
      }),
  };
}
