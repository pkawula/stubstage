import { PROOF_MOCKS } from '@stubstage/core';
import { syncScripts } from '../shared/register';
import { writeMocks } from '../shared/store';

export default defineBackground(() => {
  browser.runtime.onInstalled.addListener(() => {
    void writeMocks(PROOF_MOCKS);
    void syncScripts();
  });
  browser.runtime.onStartup.addListener(() => void syncScripts());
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
