import { encode, HELLO, MISSED, MOCKS } from '@stubstage/core';
import { readMocks } from '../shared/store';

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
    // If storage cannot be read, nothing is sent and the page script lets requests through after 300 ms.
    load().then(
      (value) => {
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
  return encode(await readMocks());
}
