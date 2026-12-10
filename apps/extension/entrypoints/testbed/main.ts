import { exportText, parseImport } from '@stubstage/core/format';
import { store } from '../../shared/store';
import { browserRecordApi, recordTab } from '../../shared/recording';

// Test build only (left out of other builds by wxt.config.ts). Browser tests open this page twice to act as two panels.
(globalThis as unknown as { stubstage: unknown }).stubstage = store();
// The sharing code, so browser tests can export and import through real `chrome.storage`.
(globalThis as unknown as { stubstageShare: unknown }).stubstageShare = { exportText, parseImport };
// The panel side of recording (issue 22), so browser tests can record a tab before the panel has its screens.
(globalThis as unknown as { stubstageRecord: unknown }).stubstageRecord = (tabId: number) => recordTab(browserRecordApi(), tabId);
// The AI tab screens (issue 29), with `testbed.html?ai`.
if (new URLSearchParams(location.search).has('ai')) void import('./ai-tab');
// The AI preview (issue 33): no production entry point yet.
(globalThis as unknown as { stubstageAi: unknown }).stubstageAi = { open: (o: import('./ai').AiOpen) => import('./ai').then((m) => m.openAi(o)), run: () => import('./ai').then((m) => m.aiRun) };
