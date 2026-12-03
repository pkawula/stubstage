import { syncScripts } from '../shared/register';
import { handleMessage } from '../shared/messages';
import { onGranted, type SiteApi } from '../shared/site';
import { store } from '../shared/store';
import { DATA_KEY, LIVE_KEY } from '../shared/keys';
import { changedIds, tabCounters } from '../shared/tab-counters';
import { syncWithRetry } from '../shared/sync-retry';
import { requestLog } from '../shared/request-log';

export default defineBackground(() => {
  const counters = tabCounters(browser.storage.session);
  // Test build: how long each task of the log took (it must stay short), and switches to make the log fail.
  const logStats = { tasks: 0, maxMs: 0 };
  const log = requestLog(browser.storage.session, {
    measure: import.meta.env.MODE === 'e2e' ? (ms) => void (logStats.tasks++, (logStats.maxMs = Math.max(logStats.maxMs, ms))) : undefined,
  });
  /** Start again: one mock's counters, or all, in every frame of this tab and in the tab counters. Nothing already answered changes. */
  const restart = async (tabId: number, mockId?: string) => {
    await counters.restart(tabId, mockId);
    await browser.tabs.sendMessage(tabId, { type: 'restart', ...(mockId === undefined ? {} : { mock: mockId }) }).catch(() => {});
  };
  // The page copy of the mocks must match the data after install, update, startup, and data saved before the copy existed.
  // A failed read, set or remove is tried again after 1, 5 and 30 seconds, and at the next data change or worker start.
  const syncLive = syncWithRetry(() => store().syncLive());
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
  browser.tabs.onRemoved.addListener((tabId) => {
    void counters.close(tabId);
    void log.close(tabId);
  });
  syncLive();
  if (import.meta.env.MODE === 'e2e') {
    (globalThis as unknown as { stubstage: unknown }).stubstage = store();
    (globalThis as unknown as { stubstageRestart: unknown }).stubstageRestart = restart;
    (globalThis as unknown as { stubstageLogStats: unknown }).stubstageLogStats = logStats;
  }
  // A grant: scripts first, then the tab that waited for it is reloaded once (the popup may be gone by now).
  browser.permissions.onAdded.addListener((added) => void onGranted(browser as unknown as SiteApi, added));
  browser.permissions.onRemoved.addListener(() => void syncScripts());

  const messageLog: string[] = [];
  if (import.meta.env.MODE === 'e2e') (globalThis as unknown as { stubstageMessages: unknown }).stubstageMessages = messageLog;
  browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    if (import.meta.env.MODE === 'e2e' && messageLog.length < 20_000) messageLog.push(JSON.stringify([message, sender.tab?.id ?? null]));
    // Test build only: make the log fail ('throw') or never answer ('hang'), to show requests do not depend on it.
    const fault = import.meta.env.MODE === 'e2e' ? (globalThis as unknown as { stubstageLogFault?: string }).stubstageLogFault : undefined;
    if (fault && (message as { type?: unknown } | null)?.type === 'log') {
      if (fault === 'throw') throw new Error('log failed');
      return true;
    }
    const answer = handleMessage(message, sender, {
      id: browser.runtime.id,
      base: browser.runtime.getURL('/'),
      readLive: async () => (await browser.storage.local.get(LIVE_KEY))[LIVE_KEY],
      tick: counters.tick,
      restart,
      log: (tabId, frame, origin, items) => void log.add(tabId, frame, origin, items),
      clearLog: (tabId) => log.clear(tabId),
      // Chrome clears a tab's badge when the tab loads another page.
      missed: (tabId) => {
        void browser.action.setBadgeBackgroundColor({ tabId, color: '#CF1F40' });
        void browser.action.setBadgeText({ tabId, text: '!' });
        void browser.action.setTitle({ tabId, title: 'Stubstage: a request was not mocked because the mocks loaded too late' });
      },
    });
    if (!answer) return;
    answer.then(sendResponse, () => sendResponse(undefined));
    return true;
  });
});
