import { decode, decodeTick, HELLO, MISSED, MOCKS, RESTART, TICK, TICKED } from '@stubstage/core';
import { LIVE_KEY } from '../shared/keys';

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
    // Tab counters live in the background (session storage is closed to this script): ask there, one call at a time.
    document.addEventListener(TICK, (event) => {
      const tick = decodeTick((event as CustomEvent).detail);
      if (!tick) return;
      const answer = (extra: object) => document.dispatchEvent(new CustomEvent(TICKED, { detail: JSON.stringify({ id: tick.id, ...extra }) }));
      browser.runtime.sendMessage({ type: 'tick', mock: tick.mock, key: tick.key }).then(
        (r: { calls?: number; elapsed?: number } | undefined) => answer({ calls: r?.calls, elapsed: r?.elapsed }),
        () => answer({}),
      );
    });
    // The extension asks this tab's frames to start their page counters again.
    browser.runtime.onMessage.addListener((message: unknown) => {
      const m = message as { type?: string; mock?: unknown } | null;
      if (m?.type !== 'restart' || (m.mock !== undefined && typeof m.mock !== 'string')) return;
      document.dispatchEvent(new CustomEvent(RESTART, { detail: JSON.stringify(m.mock === undefined ? {} : { mock: m.mock }) }));
    });
    // Changes arrive in order with their new value, so none is skipped (a removed and re-added mock restarts its cues).
    let changed = false;
    browser.storage.onChanged.addListener((changes, area) => {
      const change = changes[LIVE_KEY];
      if (area !== 'local' || !change) return;
      changed = true;
      // The copy was removed or is not usable (stored data went bad after the page loaded): the page gets no mocks.
      detail = ready(change.newValue) ?? '[]';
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
  // Only the checked copy made when saving is read here, so the validator stays out of this script.
  const value = ready((await browser.storage.local.get(LIVE_KEY))[LIVE_KEY]);
  if (value === undefined) throw new Error('no usable mocks in storage');
  return value;
}

/** The copy as text when it has the right shape (the page script checks it again). */
const ready = (value: unknown): string | undefined => (typeof value === 'string' && decode(value) ? value : undefined);
