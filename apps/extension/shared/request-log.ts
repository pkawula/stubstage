import { checkLogItem, maskUrl, MAX_NOTE, MAX_NOTES, type LogPost } from '@stubstage/core';
import type { Area } from './tab-counters';

/**
 * The request log (issue 15), kept per tab in `storage.session` (memory only, closed to content scripts): it survives a
 * reload and a worker stop, and goes on Clear, tab close or browser close. It holds no headers, bodies or response data.
 */
export const LOG_PREFIX = 'stubstage:log:';
export const logKey = (tabId: number) => LOG_PREFIX + tabId;
/** At most this many entries per tab, and this many bytes in all tabs; the oldest go first. */
export const MAX_ENTRIES = 1000;
export const MAX_BYTES = 5 * 1024 * 1024;

/** An entry as kept: the page's fields, a key that tells the request apart (document and number), the frame's origin and notes. */
export interface Stored extends Omit<LogPost, 'n'> {
  k: string;
  origin: string;
  notes?: string[];
}
/** What is saved for one tab. Always `seen == entries.length + dropped`. */
export interface LogRecord {
  /** Requests seen in this tab since the last Clear. */
  seen: number;
  /** Of those, entries that are no longer (or never were) in the log because a limit was reached. */
  dropped: number;
  /** Oldest first. */
  entries: Stored[];
}
export const emptyLog = (): LogRecord => ({ seen: 0, dropped: 0, entries: [] });

/** The saved log of a tab (the panel reads it directly). A broken value gives an empty log. */
export async function readLog(area: Pick<Area, 'get'>, tabId: number): Promise<LogRecord> {
  const v = (await area.get(logKey(tabId)))[logKey(tabId)] as Partial<LogRecord> | undefined;
  return v && Array.isArray(v.entries) && typeof v.seen === 'number' && typeof v.dropped === 'number' ? (v as LogRecord) : emptyLog();
}

interface Tab extends LogRecord {
  sizes: number[];
  bytes: number;
  index: Map<string, Stored>;
}
const size = (e: unknown) => JSON.stringify(e).length;
/** How long to wait for the saved logs when the worker starts, before the batch is given up. */
const LOAD_MS = 2000;

export interface LogOptions {
  maxEntries?: number;
  maxBytes?: number;
  /** Test build: how long each task of the log took, in ms. */
  measure?: (ms: number) => void;
}

export function requestLog(area: Area, { maxEntries = MAX_ENTRIES, maxBytes = MAX_BYTES, measure }: LogOptions = {}) {
  const tabs = new Map<number, Tab>();
  let total = 0;
  let loading: Promise<boolean> | undefined;
  const pending = new Set<number>();
  let writing = false;

  const open = (rec: LogRecord): Tab => {
    const sizes = rec.entries.map(size);
    return { ...rec, sizes, bytes: sizes.reduce((a, b) => a + b, 0), index: new Map(rec.entries.map((e) => [e.k, e])) };
  };

  /** Reads what an earlier worker saved (once). A failure or a hang gives up this batch and tries again at the next one. */
  function ready(): Promise<boolean> {
    if (loading) return loading;
    const attempt = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const all = await Promise.race([area.get(null), new Promise<never>((_, reject) => void (timer = setTimeout(() => reject(new Error('storage did not answer')), LOAD_MS)))]);
        for (const [key, value] of Object.entries(all)) {
          const id = key.startsWith(LOG_PREFIX) ? Number(key.slice(LOG_PREFIX.length)) : NaN;
          const rec = value as Partial<LogRecord> | undefined;
          if (!Number.isSafeInteger(id) || tabs.has(id) || !rec || !Array.isArray(rec.entries) || typeof rec.seen !== 'number' || typeof rec.dropped !== 'number') continue;
          const tab = open(rec as LogRecord);
          tabs.set(id, tab);
          total += tab.bytes;
        }
        return true;
      } catch {
        return false;
      } finally {
        clearTimeout(timer);
      }
    })();
    loading = attempt;
    void attempt.then((ok) => {
      if (!ok) loading = undefined;
    });
    return attempt;
  }

  /** One write at a time; what changed meanwhile goes in the next. A failed write (a full storage) is tried again at the next change. */
  async function persist(): Promise<void> {
    if (writing) return;
    writing = true;
    try {
      while (pending.size > 0) {
        const ids = [...pending];
        pending.clear();
        const started = performance.now();
        for (const [at, id] of ids.entries()) {
          const tab = tabs.get(id);
          try {
            if (tab) await area.set({ [logKey(id)]: { seen: tab.seen, dropped: tab.dropped, entries: tab.entries } satisfies LogRecord });
            else await area.remove(logKey(id));
          } catch {
            for (const left of ids.slice(at)) pending.add(left);
            return;
          }
        }
        measure?.(performance.now() - started);
      }
    } finally {
      writing = false;
    }
  }

  /** Keeps the limits: this tab's entry count, then all tabs' bytes (the oldest entry of any tab goes first). */
  function trim(tab: Tab): void {
    while (tab.entries.length > maxEntries) evict(tab);
    while (total > maxBytes) {
      let oldest: Tab | undefined;
      for (const t of tabs.values()) if (t.entries.length > 0 && (!oldest || t.entries[0]!.time < oldest.entries[0]!.time)) oldest = t;
      if (!oldest) break;
      evict(oldest);
    }
  }
  function evict(tab: Tab): void {
    const gone = tab.entries.shift()!;
    const bytes = tab.sizes.shift()!;
    tab.bytes -= bytes;
    total -= bytes;
    tab.index.delete(gone.k);
    tab.dropped++;
  }

  /** Adds the checked items of one frame; unchecked or forged ones are ignored. Never throws. */
  async function add(tabId: number, frame: string, origin: string, items: readonly unknown[]): Promise<void> {
    const started = performance.now();
    try {
      if (!(await ready())) return;
      let tab = tabs.get(tabId);
      let changed = false;
      for (const raw of items) {
        const got = checkLogItem(raw);
        if (!got) continue;
        tab ??= (() => {
          const fresh = open(emptyLog());
          tabs.set(tabId, fresh);
          return fresh;
        })();
        if ('entry' in got) {
          const { n, ...fields } = got.entry;
          const k = `${frame}:${n}`;
          if (tab.index.has(k)) continue;
          const url = maskUrl(fields.url);
          if (url === '') continue;
          const entry: Stored = { ...fields, url, k, origin };
          const bytes = size(entry);
          tab.entries.push(entry);
          tab.sizes.push(bytes);
          tab.index.set(k, entry);
          tab.bytes += bytes;
          total += bytes;
          tab.seen++;
          trim(tab);
        } else {
          const entry = tab.index.get(`${frame}:${got.note.n}`);
          if (!entry || (entry.notes?.length ?? 0) >= MAX_NOTES) continue;
          const at = tab.entries.lastIndexOf(entry);
          (entry.notes ??= []).push(got.note.note.slice(0, MAX_NOTE));
          const bytes = size(entry);
          total += bytes - tab.sizes[at]!;
          tab.bytes += bytes - tab.sizes[at]!;
          tab.sizes[at] = bytes;
          trim(tab);
        }
        changed = true;
      }
      if (changed) {
        pending.add(tabId);
        void persist();
      }
    } catch {
      // the log never throws into the worker
    } finally {
      measure?.(performance.now() - started);
    }
  }

  return {
    add,
    /** Clear: the log of one tab starts empty. */
    async clear(tabId: number): Promise<void> {
      if (!(await ready())) return;
      const tab = tabs.get(tabId);
      if (tab) total -= tab.bytes;
      tabs.set(tabId, open(emptyLog()));
      pending.add(tabId);
      await persist();
    },
    /** The tab closed. */
    async close(tabId: number): Promise<void> {
      if (!(await ready())) {
        await area.remove(logKey(tabId)).catch(() => {});
        return;
      }
      const tab = tabs.get(tabId);
      if (tab) total -= tab.bytes;
      tabs.delete(tabId);
      pending.add(tabId);
      await persist();
    },
    /** For tests: bytes held in all tabs. */
    get bytes() {
      return total;
    },
  };
}

export type RequestLog = ReturnType<typeof requestLog>;
