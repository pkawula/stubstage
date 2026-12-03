import { syncScripts } from '../shared/register';
import { onGranted, type SiteApi } from '../shared/site';
import { store } from '../shared/store';
import { DATA_KEY, LIVE_KEY } from '../shared/keys';
import { changedIds, tabCounters } from '../shared/tab-counters';

export default defineBackground(() => {
  const counters = tabCounters(browser.storage.session);
  /** Start again: one mock's counters, or all, in every frame of this tab and in the tab counters. Nothing already answered changes. */
  const restart = async (tabId: number, mockId?: string) => {
    await counters.restart(tabId, mockId);
    await browser.tabs.sendMessage(tabId, { type: 'restart', ...(mockId === undefined ? {} : { mock: mockId }) }).catch(() => {});
  };
  // The page copy of the mocks must match the data after install, update, startup, and data saved before the copy existed.
  const syncLive = () => void store().syncLive();
  browser.runtime.onInstalled.addListener(() => {
    void syncScripts();
    syncLive();
  });
  browser.runtime.onStartup.addListener(() => {
    void syncScripts();
    syncLive();
  });
  // Data written by anything other than the store (an import later, a fault) gets its copy too.
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[DATA_KEY]) syncLive();
    // An edited, removed or switched-off mock starts its tab counters again.
    const live = area === 'local' ? changes[LIVE_KEY] : undefined;
    if (live) void counters.drop(changedIds(live.oldValue, live.newValue));
  });
  browser.tabs.onRemoved.addListener((tabId) => void counters.close(tabId));
  syncLive();
  if (import.meta.env.MODE === 'e2e') {
    (globalThis as unknown as { stubstage: unknown }).stubstage = store();
    (globalThis as unknown as { stubstageRestart: unknown }).stubstageRestart = restart;
  }
  // A grant: scripts first, then the tab that waited for it is reloaded once (the popup may be gone by now).
  browser.permissions.onAdded.addListener((added) => void onGranted(browser as unknown as SiteApi, added));
  browser.permissions.onRemoved.addListener(() => void syncScripts());

  browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    const m = message as { type?: string; mock?: unknown; key?: unknown; tabId?: unknown } | null;
    const tabId = sender.tab?.id;
    // The tab counter call: the tab comes from the sender, never from the page.
    if (m?.type === 'tick' && tabId !== undefined && typeof m.mock === 'string' && typeof m.key === 'string') {
      counters.tick(tabId, m.mock, m.key).then(sendResponse, () => sendResponse(undefined));
      return true;
    }
    // Start again: only from our own pages (a content script's sender url is the web page).
    if (m?.type === 'restart' && typeof m.tabId === 'number' && sender.url?.startsWith(browser.runtime.getURL('/')) && (m.mock === undefined || typeof m.mock === 'string')) {
      void restart(m.tabId, m.mock);
      return;
    }
    // Chrome clears a tab's badge when the tab loads another page.
    if (tabId === undefined || m?.type !== 'missed') return;
    void browser.action.setBadgeBackgroundColor({ tabId, color: '#CF1F40' });
    void browser.action.setBadgeText({ tabId, text: '!' });
    void browser.action.setTitle({ tabId, title: 'Stubstage: a request was not mocked because the mocks loaded too late' });
  });
});
