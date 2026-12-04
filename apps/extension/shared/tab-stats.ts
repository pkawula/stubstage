import { checkLogItem } from '@stubstage/core';
import type { Area } from './tab-counters';

/**
 * What the popup and the toolbar badge say about one tab (gh-13-14), kept in `storage.session` (closed to content
 * scripts, survives a worker stop). The counts come from every checked entry the frames report, before the request log
 * applies any limit, so they never depend on it.
 */
export const STATS_PREFIX = 'stubstage:stats:';
export const statsKey = (tabId: number) => STATS_PREFIX + tabId;

/** The latest mock answer, when its next cue is certain. `next` is from 1; 0 is the real server. */
export interface Latest { id: string; name: string; next: number }
export interface Stats {
  /** Requests mocks answered since the page load. */
  answered: number;
  /** Requests missed since the page load. */
  missed: number;
  /** A miss was reported (it may come before the log's entry, or with the log off). */
  flag: boolean;
  /** The site of the page, from the sender of the last report (`http://host/*`). */
  site?: string;
  latest?: Latest;
  /** The mock and cue (from 1) of the newest answer, for "Last played" in the editor. Goes with `latest`. */
  played?: { id: string; cue: number };
  /** The document of the top frame of this page load, and the documents seen since (document -> parent document). */
  top?: string;
  docs: Record<string, string>;
  /** Documents of earlier page loads: their late reports are ignored. */
  retired: string[];
}
export const emptyStats = (): Stats => ({ answered: 0, missed: 0, flag: false, docs: {}, retired: [] });

/** Who reported: the frame, its document and its parent's, and the site of its address. All from the message sender. */
export interface From { frame: number; doc?: string; parent?: string; site?: string }

const MAX_DOCS = 300;
const MAX_RETIRED = 600;

/** Starts a page load: counts and the latest answer start again, and every document seen so far is retired. */
function newPage(s: Stats): void {
  s.retired = [...s.retired, ...Object.keys(s.docs)].slice(-MAX_RETIRED);
  s.docs = {};
  s.answered = 0;
  s.missed = 0;
  s.flag = false;
  s.latest = undefined;
  s.played = undefined;
}

/**
 * Does a report belong to the current page load? A top frame with a new document starts a new page load; a frame
 * whose parent chain reaches an old page's document is a late report of that page and is ignored.
 */
function accept(s: Stats, from: From): boolean {
  const doc = from.doc ?? `frame:${from.frame}`;
  if (s.retired.includes(doc)) return false;
  if (from.frame === 0) {
    if (s.top !== undefined && s.top !== doc) newPage(s);
    s.top = doc;
    s.docs[doc] = '';
  } else {
    let p = from.parent;
    for (let depth = 0; p && depth < 20; depth++) {
      if (s.retired.includes(p)) {
        s.retired.push(doc);
        return false;
      }
      p = s.docs[p];
    }
    s.docs[doc] = from.parent ?? '';
  }
  const ids = Object.keys(s.docs);
  if (ids.length > MAX_DOCS) for (const id of ids.slice(0, ids.length - MAX_DOCS)) if (id !== s.top) delete s.docs[id];
  if (from.site) s.site = from.site;
  return true;
}

/** The saved stats of a tab (the popup reads them directly). A broken value gives empty stats. */
export async function readStats(area: Pick<Area, 'get'>, tabId: number): Promise<Stats> {
  const v = (await area.get(statsKey(tabId)))[statsKey(tabId)] as Partial<Stats> | undefined;
  return v && typeof v.answered === 'number' && typeof v.missed === 'number' && typeof v.docs === 'object' && v.docs !== null && Array.isArray(v.retired) ? ({ ...emptyStats(), ...v } as Stats) : emptyStats();
}

/** The toolbar badge of a tab: `!` for any missed request, else the count ("999+" above 999, empty at 0); nothing when the site is off. */
export function badgeFor(stats: Stats, off: boolean, host?: string): { text: string; title: string } {
  if (off) return { text: '', title: `Stubstage is off${host ? ` for ${host}` : ''}` };
  const answered = `${stats.answered} ${stats.answered === 1 ? 'request' : 'requests'} answered by mocks`;
  if (stats.flag || stats.missed > 0) {
    const missed = stats.missed > 0 ? `${stats.missed} ${stats.missed === 1 ? 'request' : 'requests'} not mocked because the mocks loaded too late` : 'A request was not mocked because the mocks loaded too late';
    return { text: '!', title: `Stubstage: ${missed}; ${answered}` };
  }
  if (stats.answered === 0) return { text: '', title: 'Stubstage' };
  return { text: stats.answered > 999 ? '999+' : String(stats.answered), title: `Stubstage: ${answered}` };
}

/** A step that takes longer than this (a hung storage read) is given up, so it cannot block the steps after it. */
export const STEP_MS = 800;
const TIMED_OUT = Symbol('timed out');

export interface StatsOptions {
  /** Called after a tab's stats changed (the worker paints the badge). Errors are swallowed. */
  changed?: (tabId: number, stats: Stats) => void;
}

/** The worker's side. Every step reads the saved stats, edits them and writes them, one step at a time, so nothing is lost after a worker stop or with parallel reports. Never throws. */
export function tabStats(area: Area, { changed }: StatsOptions = {}) {
  let queue: Promise<unknown> = Promise.resolve();
  const step = <T>(fn: () => Promise<T>): Promise<T | typeof TIMED_OUT | undefined> => {
    const run = queue.then(
      () => limited(fn),
      () => limited(fn),
    );
    queue = run;
    return run;
  };
  const limited = async <T>(fn: () => Promise<T>): Promise<T | typeof TIMED_OUT | undefined> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([fn(), new Promise<typeof TIMED_OUT>((resolve) => void (timer = setTimeout(() => resolve(TIMED_OUT), STEP_MS)))]);
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  };
  const save = async (tabId: number, s: Stats) => {
    await area.set({ [statsKey(tabId)]: s });
    try {
      changed?.(tabId, s);
    } catch {
      /* painting never breaks counting */
    }
  };
  const all = async (): Promise<[number, Stats][]> => {
    const out: [number, Stats][] = [];
    for (const key of Object.keys(await area.get(null))) {
      const id = key.startsWith(STATS_PREFIX) ? Number(key.slice(STATS_PREFIX.length)) : NaN;
      if (Number.isSafeInteger(id)) out.push([id, await readStats(area, id)]);
    }
    return out;
  };
  const clearLatest = (hit: (s: Stats, mock: string) => boolean) =>
    step(async () => {
      for (const [id, s] of await all()) {
        const mock = s.latest?.id ?? s.played?.id;
        if (mock === undefined || !hit(s, mock)) continue;
        s.latest = undefined;
        s.played = undefined;
        await save(id, s);
      }
    });

  return {
    /** Checked entries of one frame (an empty list is the top frame saying a page load started). */
    add: (tabId: number, from: From, items: readonly unknown[]) =>
      step(async () => {
        const s = await readStats(area, tabId);
        if (!accept(s, from)) return;
        for (const raw of items) {
          const got = checkLogItem(raw);
          if (!got || !('entry' in got)) continue;
          const e = got.entry;
          if (e.who === 'mock') {
            s.answered++;
            s.latest = e.next === undefined ? undefined : { id: e.mockId!, name: e.mockName || e.mockId!, next: e.next };
            s.played = e.mockId !== undefined && e.cue !== undefined ? { id: e.mockId, cue: e.cue } : undefined;
          } else if (e.who === 'missed') s.missed++;
        }
        await save(tabId, s);
      }),
    /** A frame said a request was missed. */
    flag: async (tabId: number, from: From) => {
      const done = await step(async () => {
        const s = await readStats(area, tabId);
        if (!accept(s, from)) return;
        s.flag = true;
        await save(tabId, s);
      });
      // The saved count cannot be read or written: the miss still shows, as a bare `!`.
      if (done === TIMED_OUT) {
        try {
          changed?.(tabId, { ...emptyStats(), flag: true, site: from.site });
        } catch {
          /* painting never breaks counting */
        }
      }
    },
    /** Start again: the line about the next cue goes until the next answer. */
    restart: (tabId: number, mockId?: string) =>
      step(async () => {
        const s = await readStats(area, tabId);
        const hit = (id: string | undefined) => id !== undefined && (mockId === undefined || id === mockId);
        if (!hit(s.latest?.id) && !hit(s.played?.id)) return;
        s.latest = undefined;
        s.played = undefined;
        await save(tabId, s);
      }),
    /** Mocks edited, removed or switched off: their line goes. */
    forMocks: (ids: readonly string[]) => clearLatest((_, mock) => ids.includes(mock)),
    /** Sites switched off: their lines go. */
    forSites: (sites: readonly string[]) => clearLatest((s) => s.site !== undefined && sites.includes(s.site)),
    read: (tabId: number) => readStats(area, tabId),
    all: () => step(all).then((v) => (Array.isArray(v) ? v : [])),
    close: (tabId: number) => step(() => area.remove(statsKey(tabId))),
  };
}
