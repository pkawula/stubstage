import { decode, forOrigin } from '@stubstage/core';
import { isAiHost, siteGrants } from './ai/types';
import { setSiteOff, type LocalArea } from './off';
import { syncScripts, type RegisterApi } from './register';
import type { Latest } from './tab-stats';
import { text } from './text/text';

/** One allowed site: scheme + exact host, every port (`http://localhost/*` covers `localhost:3000`). */
export interface Site { pattern: string; host: string }

/** Where the tab waiting for its grant is kept, so the worker can still reload it if the popup closed. */
export const PENDING_KEY = 'stubstage:pending';
/** A pending tab older than this is stale: the question was refused or abandoned. */
const PENDING_MS = 120_000;

interface Pending { tabId: number; pattern: string; at: number }
type Origins = { origins?: string[] };

/** The parts of the browser API used here, so tests can pass a fake. */
export interface SiteApi extends RegisterApi {
  permissions: RegisterApi['permissions'] & {
    request(p: { origins: string[] }): Promise<boolean>;
    remove(p: { origins: string[] }): Promise<boolean>;
    contains(p: { origins: string[] }): Promise<boolean>;
  };
  tabs: { get(id: number): Promise<{ url?: string }>; reload(id: number): Promise<unknown> };
  storage: {
    session: { get(key: string): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void>; remove(key: string): Promise<void> };
    local: LocalArea;
  };
}
export interface GrantEvents {
  onAdded: { addListener(cb: () => void): void; removeListener(cb: () => void): void };
  onRemoved: { addListener(cb: () => void): void; removeListener(cb: () => void): void };
}

/** The site of a page address, or nothing when Stubstage cannot run there (not http(s), no host, IPv6). Never keeps port, path, query or login. */
export function siteOf(url: string | undefined): Site | undefined {
  if (!url) return undefined;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
  const host = u.hostname;
  // Chrome keeps extensions out of the Chrome Web Store.
  if (host === 'chromewebstore.google.com' || (host === 'chrome.google.com' && u.pathname.startsWith('/webstore'))) return undefined;
  // Chrome refuses IPv6 hosts in match patterns.
  if (!host || host.includes(':') || host.startsWith('[')) return undefined;
  return { pattern: `${u.protocol}//${host}/*`, host };
}

export type PopupState =
  | { kind: 'unsupported' }
  | { kind: 'allow'; site: Site; off: boolean }
  | { kind: 'allowed'; site: Site; off: boolean }
  | { kind: 'wider'; site: Site; off: boolean };

/** What the popup shows for a tab. Chrome's grants are the only list of allowed sites: nothing of it is stored. `off` is the saved off list. */
export async function popupState(api: SiteApi, tab: { id?: number; url?: string }, off: readonly string[] = []): Promise<PopupState> {
  const site = tab.id === undefined ? undefined : siteOf(tab.url);
  // An AI provider's origin (#30) is never a site, even when its grant is there.
  if (!site || isAiHost(site.pattern)) return { kind: 'unsupported' };
  const isOff = off.includes(site.pattern);
  if (!(await api.permissions.contains({ origins: [site.pattern] }))) return { kind: 'allow', site, off: isOff };
  const { origins = [] } = await api.permissions.getAll();
  return origins.includes(site.pattern) ? { kind: 'allowed', site, off: isOff } : { kind: 'wider', site, off: isOff };
}

export type RequestResult = 'granted' | 'refused' | 'failed';

/**
 * The Turn on and reload click. Nothing is awaited before `permissions.request`: Chrome wants it straight from the click.
 * The waiting tab is saved in the same breath, so the worker can reload it if the popup closes. If that write failed
 * and the grant came, the popup does the worker's part itself (switch the site on, register, reload).
 */
export function requestSite(api: SiteApi, tab: { id: number; url?: string }): Promise<RequestResult> {
  const site = siteOf(tab.url);
  if (!site) return Promise.resolve('failed');
  const pending: Pending = { tabId: tab.id, pattern: site.pattern, at: Date.now() };
  const saved = Promise.resolve(api.storage.session.set({ [PENDING_KEY]: pending })).then(
    () => true,
    () => false,
  );
  let asked: Promise<boolean>;
  try {
    asked = api.permissions.request({ origins: [site.pattern] });
  } catch (e) {
    asked = Promise.reject(e);
  }
  return asked.then(
    async (ok): Promise<RequestResult> => {
      if (ok) {
        if (!(await saved)) await finish(api, tab.id, site.pattern);
        return 'granted';
      }
      await saved;
      await api.storage.session.remove(PENDING_KEY).catch(() => {});
      return 'refused';
    },
    async (): Promise<RequestResult> => {
      await saved;
      await api.storage.session.remove(PENDING_KEY).catch(() => {});
      return 'failed';
    },
  );
}

/** What follows a grant: the site is on, the scripts are registered, then the tab is reloaded (only if it is still on that site). */
async function finish(api: SiteApi, tabId: number, pattern: string): Promise<void> {
  await setSiteOff(api.storage.local, pattern, false);
  // The worker registers too when it hears of the grant; if the two collide, one more try sees the other's result.
  for (let attempt = 0; ; attempt++) {
    try {
      await syncScripts(api);
      break;
    } catch {
      if (attempt >= 1) return;
    }
  }
  const tab = await api.tabs.get(tabId).catch(() => undefined);
  if (siteOf(tab?.url)?.pattern === pattern) await api.tabs.reload(tabId).catch(() => {});
}

let grantQueue: Promise<void> = Promise.resolve();

/**
 * The worker's answer to a grant: registers the scripts first, then reloads the waiting tab once, only if it is
 * still open and still on that site. A failed registration means no reload.
 */
export function onGranted(api: SiteApi, added: Origins): Promise<void> {
  grantQueue = grantQueue.catch(() => {}).then(() => granted(api, added));
  return grantQueue;
}

async function granted(api: SiteApi, added: Origins): Promise<void> {
  const raw = ((await api.storage.session.get(PENDING_KEY).catch(() => ({}))) as Record<string, unknown>)[PENDING_KEY] as Pending | undefined;
  const mine = raw && added.origins?.includes(raw.pattern) && Date.now() - raw.at <= PENDING_MS ? raw : undefined;
  if (raw && (mine || Date.now() - raw.at > PENDING_MS)) await api.storage.session.remove(PENDING_KEY).catch(() => {});
  try {
    await syncScripts(api);
  } catch {
    return;
  }
  if (!mine) return;
  // Accepting the question for a site that was off turns it on too.
  await setSiteOff(api.storage.local, mine.pattern, false);
  const tab = await api.tabs.get(mine.tabId).catch(() => undefined);
  if (siteOf(tab?.url)?.pattern === mine.pattern) await api.tabs.reload(mine.tabId).catch(() => {});
}

/**
 * Forgets the waiting tab when the question was probably left: the user went to another tab or the tab went to another
 * page (a refusal with the popup closed gives no other sign). A later grant, from settings for example, then reloads nothing.
 */
export function dropPending(api: SiteApi, when: (pending: { tabId: number; pattern: string }) => boolean): Promise<void> {
  grantQueue = grantQueue
    .catch(() => {})
    .then(async () => {
      const raw = ((await api.storage.session.get(PENDING_KEY).catch(() => ({}))) as Record<string, unknown>)[PENDING_KEY] as Pending | undefined;
      if (raw && when(raw)) await api.storage.session.remove(PENDING_KEY).catch(() => {});
    });
  return grantQueue;
}

export type RemoveResult = { ok: true } | { ok: false; error: string };

/** Takes back one grant (only that one) and makes the scripts stop matching it. */
export async function removeSite(api: SiteApi, origin: string): Promise<RemoveResult> {
  try {
    if (!(await api.permissions.remove({ origins: [origin] }))) return { ok: false, error: text.site.notRemoved };
    await syncScripts(api);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : text.site.removeFailed };
  }
}

export interface Grant { origin: string; host: string; label: string; wide: boolean; removeLabel: string }

/** Everything Chrome has granted, sorted by host. Wider grants read "All sites" or show their pattern. */
export async function listGrants(api: Pick<SiteApi, 'permissions'>): Promise<Grant[]> {
  // AI provider grants (#30) are not sites; they are removed in AI settings.
  return siteGrants((await api.permissions.getAll()).origins ?? [])
    .map((origin): Grant => {
      const all = origin === '<all_urls>' || origin === '*://*/*';
      const m = /^(\*|https?):\/\/([^/]*)\//.exec(origin);
      const host = all ? '*' : (m?.[2] ?? origin);
      const wide = all || host.includes('*') || !m || m[1] === '*' || !origin.endsWith('/*');
      const scheme = m?.[1] ?? '';
      // The words are read when they are drawn, so they follow the language.
      const label = () => (all ? text.site.allSites : wide ? origin : text.site.grant({ host, scheme }));
      return {
        origin,
        host,
        wide,
        get label() {
          return label();
        },
        get removeLabel() {
          return text.site.removeGrant({ label: label() });
        },
      };
    })
    .sort((a, b) => a.host.localeCompare(b.host) || a.origin.localeCompare(b.origin));
}

/** Calls `cb` whenever Chrome's grants change (also changes made in Chrome's own settings). Returns the stop function. */
export function watchGrants(events: GrantEvents, cb: () => void): () => void {
  events.onAdded.addListener(cb);
  events.onRemoved.addListener(cb);
  return () => {
    events.onAdded.removeListener(cb);
    events.onRemoved.removeListener(cb);
  };
}

/** How many of the active mocks would be sent to this page (gh-5-17 AC-16): the mocks of the page copy that fit the page's origin. */
export function mocksOn(live: unknown, pageUrl: string | undefined): number {
  const mocks = typeof live === 'string' ? decode(live) : undefined;
  if (!mocks || !pageUrl) return 0;
  try {
    return forOrigin(mocks, new URL(pageUrl).origin).length;
  } catch {
    return 0;
  }
}

/** The line about the next cue, or nothing. */
export const cueLine = (latest: Latest | undefined): string | undefined => (latest ? text.popup.nextCue({ name: latest.name, next: latest.next }) : undefined);

export type ButtonKind = 'allow' | 'off' | 'on' | 'remove';
export interface PopupView {
  heading: string;
  /** The line under the heading (counts, the permission question, a note). */
  text?: string;
  host?: string;
  /** The line about the next cue. */
  cue?: string;
  /** The main action of the state. */
  button?: { kind: ButtonKind; text: string; label: string };
  /** A quieter action next to it. */
  remove?: { kind: 'remove'; text: string; label: string };
  settings?: string;
  error?: string;
  note?: string;
}
/** What the popup knows about the tab besides the state. */
export interface PopupInfo { mocksOn: number; answered: number; latest?: Latest }
export type Outcome = 'refused' | 'failed' | 'removed' | { removeError: string } | { error: string };

/** The popup as plain data, so it can be tested without a DOM. `outcome` is what happened after the last click. */
export function popupView(state: PopupState, outcome?: Outcome, info: PopupInfo = { mocksOn: 0, answered: 0 }): PopupView {
  if (state.kind === 'unsupported') return { heading: text.site.cannotRun };
  const { host } = state.site;
  const error = outcome === 'refused' || outcome === 'failed' ? text.site.accessNotGiven : typeof outcome === 'object' ? ('removeError' in outcome ? outcome.removeError : outcome.error) : undefined;
  if (state.kind === 'allow') {
    return {
      heading: outcome === 'removed' ? text.popup.accessRemoved : text.popup.useOn({ host }),
      host,
      ...(outcome === 'removed' ? { note: text.site.reloadNote } : { text: text.site.permission }),
      button: { kind: 'allow', text: text.site.turnOnReload, label: text.site.turnOnReloadLabel({ host }) },
      ...(error ? { error } : {}),
    };
  }
  const own = state.kind === 'allowed' ? { remove: { kind: 'remove' as const, text: text.popup.removeAccess, label: text.popup.removeAccessLabel({ host }) } } : { settings: text.popup.manage };
  if (state.off) return { heading: text.popup.offFor({ host }), host, text: text.popup.paused, button: { kind: 'on', text: text.popup.turnOn, label: text.popup.turnOnLabel({ host }) }, ...own, ...(error ? { error } : {}) };
  const cue = cueLine(info.latest);
  return {
    heading: text.popup.mocking({ host }),
    host,
    text: text.popup.counts({ mocksOn: info.mocksOn, answered: info.answered }),
    ...(cue ? { cue } : {}),
    button: { kind: 'off', text: text.popup.turnOff, label: text.popup.turnOffLabel({ host }) },
    ...own,
    ...(error ? { error } : {}),
  };
}

/** The part of the browser API "Open panel" uses. */
export interface PanelApi { sidePanel: { open(options: { windowId: number }): Promise<unknown> } }

/**
 * Open panel. `sidePanel.open` is called synchronously, straight from the click: nothing is awaited before it (Chrome
 * wants a user gesture), so the window id is read when the popup opens. A failure comes back as an error to show.
 */
export function openPanel(api: PanelApi, windowId: number | undefined): Promise<{ ok: true } | { ok: false; error: string }> {
  const fail = { ok: false as const, error: text.popup.panelNotOpened };
  if (windowId === undefined) return Promise.resolve(fail);
  let opened: Promise<unknown>;
  try {
    opened = Promise.resolve(api.sidePanel.open({ windowId }));
  } catch (e) {
    opened = Promise.reject(e);
  }
  return opened.then(() => ({ ok: true as const }), () => fail);
}
