import { syncScripts, type RegisterApi } from './register';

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
  storage: { session: { get(key: string): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void>; remove(key: string): Promise<void> } };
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
  // Chrome refuses IPv6 hosts in match patterns.
  if (!host || host.includes(':') || host.startsWith('[')) return undefined;
  return { pattern: `${u.protocol}//${host}/*`, host };
}

export type PopupState =
  | { kind: 'unsupported' }
  | { kind: 'allow'; site: Site }
  | { kind: 'allowed'; site: Site }
  | { kind: 'wider'; site: Site };

/** What the popup shows for a tab. Chrome's grants are the only list: nothing is stored. */
export async function popupState(api: SiteApi, tab: { id?: number; url?: string }): Promise<PopupState> {
  const site = tab.id === undefined ? undefined : siteOf(tab.url);
  if (!site) return { kind: 'unsupported' };
  if (!(await api.permissions.contains({ origins: [site.pattern] }))) return { kind: 'allow', site };
  const { origins = [] } = await api.permissions.getAll();
  return origins.includes(site.pattern) ? { kind: 'allowed', site } : { kind: 'wider', site };
}

export type RequestResult = 'granted' | 'refused' | 'failed';

/**
 * The Allow click. Nothing is awaited before `permissions.request`: Chrome wants it straight from the click.
 * The waiting tab is saved in the same breath, so the worker can reload it if the popup closes.
 */
export function requestSite(api: SiteApi, tab: { id: number; url?: string }): Promise<RequestResult> {
  const site = siteOf(tab.url);
  if (!site) return Promise.resolve('failed');
  const pending: Pending = { tabId: tab.id, pattern: site.pattern, at: Date.now() };
  const saved = Promise.resolve(api.storage.session.set({ [PENDING_KEY]: pending })).catch(() => {});
  let asked: Promise<boolean>;
  try {
    asked = api.permissions.request({ origins: [site.pattern] });
  } catch (e) {
    asked = Promise.reject(e);
  }
  return asked.then(
    async (ok): Promise<RequestResult> => {
      if (ok) return 'granted';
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
  const tab = await api.tabs.get(mine.tabId).catch(() => undefined);
  if (siteOf(tab?.url)?.pattern === mine.pattern) await api.tabs.reload(mine.tabId).catch(() => {});
}

export type RemoveResult = { ok: true } | { ok: false; error: string };

/** Takes back one grant (only that one) and makes the scripts stop matching it. */
export async function removeSite(api: SiteApi, origin: string): Promise<RemoveResult> {
  try {
    if (!(await api.permissions.remove({ origins: [origin] }))) return { ok: false, error: 'Chrome did not remove this access' };
    await syncScripts(api);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Removing access failed' };
  }
}

export interface Grant { origin: string; host: string; label: string; wide: boolean; removeLabel: string }

/** Everything Chrome has granted, sorted by host. Wider grants read "All sites" or show their pattern. */
export async function listGrants(api: Pick<SiteApi, 'permissions'>): Promise<Grant[]> {
  const { origins = [] } = await api.permissions.getAll();
  return origins
    .map((origin): Grant => {
      const all = origin === '<all_urls>' || origin === '*://*/*';
      const m = /^(\*|https?):\/\/([^/]*)\//.exec(origin);
      const host = all ? '*' : (m?.[2] ?? origin);
      const wide = all || host.includes('*') || !m || m[1] === '*' || !origin.endsWith('/*');
      const label = all ? 'All sites' : wide ? origin : `${host} (${m![1]})`;
      return { origin, host, label, wide, removeLabel: `Remove ${label}` };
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

export const RELOAD_NOTE = 'Reload open pages to stop mocking';

export interface PopupView {
  text: string;
  host?: string;
  button?: { kind: 'allow' | 'remove'; text: string; label: string };
  settings?: string;
  error?: string;
  note?: string;
}

/** The popup as plain data, so it can be tested without a DOM. `outcome` is what happened after the last click. */
export function popupView(state: PopupState, outcome?: 'refused' | 'failed' | 'removed' | { removeError: string }): PopupView {
  if (state.kind === 'unsupported') return { text: 'Stubstage cannot run on this page' };
  const { host } = state.site;
  const error = outcome === 'refused' || outcome === 'failed' ? 'Access was not given' : typeof outcome === 'object' ? outcome.removeError : undefined;
  if (state.kind === 'allow') return { text: outcome === 'removed' ? 'Access removed' : 'Stubstage is off for this site', host, ...(outcome === 'removed' ? { note: RELOAD_NOTE } : {}), button: { kind: 'allow', text: 'Allow this site', label: `Allow this site: ${host}` }, ...(error ? { error } : {}) };
  if (state.kind === 'wider') return { text: 'Allowed by a wider grant', host, settings: 'Manage access in settings' };
  return { text: 'Allowed', host, button: { kind: 'remove', text: 'Remove', label: `Remove ${host}` }, ...(error ? { error } : {}) };
}
