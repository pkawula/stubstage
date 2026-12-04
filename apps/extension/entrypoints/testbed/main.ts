import { exportText, parseImport } from '@stubstage/core/format';
import { store } from '../../shared/store';

// Test build only (left out of other builds by wxt.config.ts). Browser tests open this page twice to act as two panels.
(globalThis as unknown as { stubstage: unknown }).stubstage = store();
// The sharing code, so browser tests can export and import through real `chrome.storage`.
(globalThis as unknown as { stubstageShare: unknown }).stubstageShare = { exportText, parseImport };
