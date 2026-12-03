import { HELLO, MISSED, MOCKS } from '@stubstage/core';
import { pagePayload } from '../shared/live';
import { DATA_KEY } from '../shared/store';

/** Carries mocks from extension storage to the page script. */
export default defineContentScript({
  registration: 'runtime',
  runAt: 'document_start',
  main() {
    let detail: string | undefined;
    const send = () => {
      if (detail !== undefined) document.dispatchEvent(new CustomEvent(MOCKS, { detail }));
    };
    document.addEventListener(HELLO, send);
    document.addEventListener(MISSED, () => void browser.runtime.sendMessage({ type: 'missed' }));
    // Changes arrive in order with their new value, so none is skipped (a removed and re-added mock restarts its cues).
    let changed = false;
    browser.storage.onChanged.addListener((changes, area) => {
      const change = changes[DATA_KEY];
      if (area !== 'local' || !change) return;
      changed = true;
      const payload = pagePayload(change.newValue);
      // Stored data went bad after the page loaded: the page gets no mocks.
      detail = payload.ok ? payload.detail : '[]';
      send();
    });
    // If storage cannot be read or is broken, nothing is sent and the page script lets requests through after 300 ms.
    load().then(
      (value) => {
        if (changed) return; // a newer value already arrived
        detail = value;
        send();
      },
      () => {},
    );
  },
});

async function load(): Promise<string> {
  if (import.meta.env.MODE === 'e2e') {
    // Test build only: make storage fail, send bad data, or hold the mocks back.
    const { testFault, testDelayMs = 0 } = await browser.storage.local.get<{
      testFault?: 'unreadable' | 'garbage';
      testDelayMs?: number;
    }>(['testFault', 'testDelayMs']);
    if (testFault === 'unreadable') throw new Error('storage unreadable');
    if (testFault === 'garbage') return '{"not":"mocks"}';
    if (testDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, testDelayMs));
  }
  const stored = (await browser.storage.local.get(DATA_KEY))[DATA_KEY];
  const payload = pagePayload(stored);
  if (!payload.ok) throw new Error(payload.error.message);
  return payload.detail;
}
