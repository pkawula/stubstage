import { syncScripts } from '../shared/register';
import { store } from '../shared/store';
import { DATA_KEY } from '../shared/keys';

export default defineBackground(() => {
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
  });
  syncLive();
  if (import.meta.env.MODE === 'e2e') (globalThis as unknown as { stubstage: unknown }).stubstage = store();
  browser.permissions.onAdded.addListener(() => void syncScripts());
  browser.permissions.onRemoved.addListener(() => void syncScripts());

  // Chrome clears a tab's badge when the tab loads another page.
  browser.runtime.onMessage.addListener((message: unknown, sender) => {
    const tabId = sender.tab?.id;
    if (tabId === undefined || (message as { type?: string })?.type !== 'missed') return;
    void browser.action.setBadgeBackgroundColor({ tabId, color: '#CF1F40' });
    void browser.action.setBadgeText({ tabId, text: '!' });
    void browser.action.setTitle({ tabId, title: 'Stubstage: a request was not mocked because the mocks loaded too late' });
  });
});
