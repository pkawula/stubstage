import { useCallback, useEffect, useRef, useState } from 'react';
import { API_KEY, DATA_KEY, OFF_KEY } from '../../shared/keys';
import { parseKeptFiles, type KeptFiles } from '../../shared/api-check';
import { readOff } from '../../shared/off';
import { type HeaderState } from '../../shared/panel-view';
import { popupState, watchGrants, type SiteApi } from '../../shared/site';
import { store } from '../../shared/store';
import type { MockFile } from '@stubstage/core/format';
import { problemOf, type Problem } from '../../shared/panel-view';
import { isDirty, keepDraft, readDraft, type Draft } from '../../shared/editor';
import { readStats, statsKey } from '../../shared/tab-stats';
import { text } from '../../shared/text/text';

const api = browser as unknown as SiteApi;
const e2e = import.meta.env.MODE === 'e2e';
const named = (key: string) => (e2e ? new URLSearchParams(location.search).get(key) : null);

/** The tab the panel is for. `url` is undefined when Chrome hides the address. */
export interface Target { tabId?: number; url?: string; ready: boolean }

/**
 * The active tab of this panel's window. The test build can name a tab (`?tab=`) or a window (`?window=`) in the address,
 * because a test opens this page as a tab, and an address (`?url=`) that Chrome would show to a real panel through activeTab.
 */
async function resolve(): Promise<{ id?: number; url?: string }> {
  const tab = named('tab');
  const win = named('window');
  const found = tab !== null ? await browser.tabs.get(Number(tab)).catch(() => undefined) : (await browser.tabs.query(win !== null ? { active: true, windowId: Number(win) } : { active: true, currentWindow: true }))[0];
  return { id: found?.id, url: named('url') ?? found?.url };
}

export function useTarget(): Target {
  const [target, setTarget] = useState<Target>({ ready: false });
  useEffect(() => {
    let alive = true;
    const pick = () =>
      void resolve().then(
        (t) => alive && setTarget((old) => (old.ready && old.tabId === t.id && old.url === t.url ? old : { tabId: t.id, url: t.url, ready: true })),
        () => alive && setTarget((old) => (old.ready && old.tabId === undefined && old.url === undefined ? old : { ready: true })),
      );
    pick();
    browser.tabs.onActivated.addListener(pick);
    browser.tabs.onUpdated.addListener(pick);
    browser.tabs.onRemoved.addListener(pick);
    browser.windows?.onFocusChanged.addListener(pick);
    return () => {
      alive = false;
      browser.tabs.onActivated.removeListener(pick);
      browser.tabs.onUpdated.removeListener(pick);
      browser.tabs.onRemoved.removeListener(pick);
      browser.windows?.onFocusChanged.removeListener(pick);
    };
  }, []);
  return target;
}

/** What the header knows about the target: allowed or not, on or off. Follows access and the off list. */
export function useSite(target: Target): { state: HeaderState | undefined; refresh: () => void } {
  const [state, setState] = useState<{ for: string; value: HeaderState }>();
  const key = `${target.ready}|${target.tabId}|${target.url}`;
  const refresh = useCallback(() => {
    if (!target.ready) return;
    const done = (value: HeaderState) => setState({ for: key, value });
    if (target.tabId === undefined) return done({ kind: 'none' });
    if (target.url === undefined) return done({ kind: 'hidden' });
    void readOff(browser.storage.local)
      .then((off) => popupState(api, { id: target.tabId, url: target.url }, off))
      .then(done, () => done({ kind: 'none' }));
  }, [target, key]);
  useEffect(() => {
    refresh();
    const onChange = (changes: Record<string, unknown>, area: string) => area === 'local' && OFF_KEY in changes && refresh();
    browser.storage.onChanged.addListener(onChange);
    const stop = watchGrants(browser.permissions as unknown as Parameters<typeof watchGrants>[0], refresh);
    return () => {
      browser.storage.onChanged.removeListener(onChange);
      stop();
    };
  }, [refresh]);
  return { state: state?.for === key ? state.value : undefined, refresh };
}

export type Data = { status: 'loading' } | { status: 'ready'; file: MockFile } | { status: 'problem'; problem: Problem };

/** The saved mocks. Changes made anywhere else show at once. */
export function useData(): { data: Data; reload: () => Promise<void> } {
  const [data, setData] = useState<Data>({ status: 'loading' });
  const reload = useCallback(() => {
    return store()
      .read()
      .then(
        (r) => setData(r.ok ? { status: 'ready', file: r.value } : { status: 'problem', problem: problemOf(r.error) }),
        (e: unknown) => setData({ status: 'problem', problem: { text: text.common.couldNotRead({ message: e instanceof Error ? e.message : String(e) }), locked: false } }),
      );
  }, []);
  useEffect(() => {
    void reload();
    const onChange = (changes: Record<string, unknown>, area: string) => area === 'local' && DATA_KEY in changes && void reload();
    browser.storage.onChanged.addListener(onChange);
    return () => browser.storage.onChanged.removeListener(onChange);
  }, [reload]);
  return { data, reload };
}

/** The kept API files (issue 26; one per kind since issue 25), following changes made anywhere. Empty: none, or they cannot be read. */
export function useApi(): KeptFiles {
  const [kept, setKept] = useState<KeptFiles>({});
  useEffect(() => {
    let alive = true;
    const load = () =>
      void browser.storage.local.get(API_KEY).then(
        (r) => alive && setKept(parseKeptFiles(r[API_KEY])),
        () => alive && setKept({}),
      );
    load();
    const onChange = (changes: Record<string, unknown>, area: string) => area === 'local' && API_KEY in changes && load();
    browser.storage.onChanged.addListener(onChange);
    return () => {
      alive = false;
      browser.storage.onChanged.removeListener(onChange);
    };
  }, []);
  return kept;
}

/** The mock and cue that last answered in a tab since its page load (the editor marks it "Last played"). */
export function usePlayed(tabId: number | undefined): { id: string; cue: number } | undefined {
  const [got, setGot] = useState<{ tab: number; value: { id: string; cue: number } | undefined }>();
  useEffect(() => {
    if (tabId === undefined) return;
    let alive = true;
    const load = () =>
      void readStats(browser.storage.session, tabId).then(
        (s) => alive && setGot({ tab: tabId, value: s.played }),
        () => alive && setGot({ tab: tabId, value: undefined }),
      );
    load();
    const onChange = (changes: Record<string, unknown>, area: string) => area === 'session' && statsKey(tabId) in changes && load();
    browser.storage.onChanged.addListener(onChange);
    return () => {
      alive = false;
      browser.storage.onChanged.removeListener(onChange);
    };
  }, [tabId]);
  return got && got.tab === tabId ? got.value : undefined;
}

export type DraftUpdate = Draft | undefined | ((old: Draft | undefined) => Draft | undefined);

/**
 * The unsaved mock of the editor. It is kept in `storage.session` while it has unsaved changes, so it comes back when the
 * panel is closed and opened again (until the browser closes). `kept` says when storage refused it.
 */
export function useDraft(): { draft: Draft | undefined; setDraft: (next: DraftUpdate) => void; kept: string | undefined } {
  const [draft, setState] = useState<Draft>();
  const [kept, setKept] = useState<string>();
  const now = useRef<Draft>(undefined);
  // Every write waits for the first read, and for the writes before it.
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    chain.current = readDraft(browser.storage.session).then(
      (d) => {
        if (d && now.current === undefined) {
          now.current = d;
          setState(d);
        }
      },
      () => {},
    );
  }, []);
  const setDraft = useCallback((next: DraftUpdate) => {
    const value = typeof next === 'function' ? next(now.current) : next;
    now.current = value;
    setState(value);
    chain.current = chain.current
      .then(() => keepDraft(browser.storage.session, value))
      .then(
        () => setKept(undefined),
        (e: unknown) => setKept(value && isDirty(value) ? text.panel.draftNotKept({ message: e instanceof Error ? e.message : String(e) }) : undefined),
      );
  }, []);
  return { draft, setDraft, kept };
}
