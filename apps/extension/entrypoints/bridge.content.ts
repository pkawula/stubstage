import { ACK, channel, decode, decodeLog, decodeMissed, decodeTick, encode, forOrigin, HELLO, isSecret, MISSED, SECRET } from '@stubstage/core';
import { LIVE_KEY } from '../shared/keys';

/** Carries mocks from extension storage to the page script, over a link only the two scripts know (docs/ARCHITECTURE.md). */
/** A batch is sent when it reaches this size (one more entry of at most 4 KB still keeps it under 64 KB). */
const LOG_BATCH = 48 * 1024;

export default defineContentScript({
  registration: 'runtime',
  runAt: 'document_start',
  main() {
    if (import.meta.env.MODE === 'e2e') {
      performance.mark('ss-bridge-start'); // test build only: which script started first
      // Test build only: can this script read the request log? (It must not.)
      browser.storage.session.get(null).then(
        () => performance.mark('ss-session-readable'),
        () => performance.mark('ss-session-closed'),
      );
    }
    // Only mocks that can apply to this frame's origin leave the bridge.
    let origin = 'null';
    try {
      origin = new URL(location.href).origin;
    } catch {
      /* no filtering */
    }
    let names: ReturnType<typeof channel> | undefined;
    let detail: string | undefined;
    let reported = false;
    const emit = (name: string, text?: string) => void document.dispatchEvent(new CustomEvent(name, { detail: text }));
    const hear = (name: string, fn: (detail: unknown) => void) => document.addEventListener(name, (e) => fn((e as CustomEvent).detail));
    const send = () => {
      if (names && detail !== undefined) emit(names.mocks, detail);
    };
    // At most one miss goes to the background for each page load; the page cannot make more.
    const missed = () => {
      if (reported) return;
      reported = true;
      void browser.runtime.sendMessage({ type: 'missed' });
    };
    // The request log: entries from the page script go to the worker in batches (at most 64 KB each, no more than one
    // each 100 ms). Nothing here waits for the worker or can make a request fail.
    let batch: Record<string, unknown>[] = [];
    let size = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      clearTimeout(timer);
      timer = undefined;
      if (batch.length === 0) return;
      const entries = batch;
      batch = [];
      size = 0;
      try {
        browser.runtime.sendMessage({ type: 'log', entries }).catch(() => {});
      } catch {
        // the extension was reloaded or the worker is gone: the entries are lost, the page is not affected
      }
    };
    addEventListener('pagehide', flush);
    // The handshake: the first secret is taken, a later one is ignored. Then the link uses names that contain it.
    hear(SECRET, (secret) => {
      if (names || !isSecret(secret)) return;
      names = channel(secret);
      emit(ACK);
      // Tab counters live in the background (session storage is closed to this script): ask there, one call at a time.
      hear(names.tick, (d) => {
        const tick = decodeTick(d);
        if (!tick || !names) return;
        const to = names.ticked;
        const answer = (extra: object) => emit(to, JSON.stringify({ id: tick.id, ...extra }));
        browser.runtime.sendMessage({ type: 'tick', mock: tick.mock, key: tick.key }).then(
          (r: { calls?: number; elapsed?: number } | undefined) => answer({ calls: r?.calls, elapsed: r?.elapsed }),
          () => answer({}),
        );
      });
      hear(names.missed, (d) => decodeMissed(d) && missed());
      hear(names.log, (d) => {
        const got = decodeLog(d);
        if (!got) return;
        batch.push(got.item);
        size += got.bytes;
        if (size >= LOG_BATCH) flush();
        else timer ??= setTimeout(flush, 100);
      });
      send();
    });
    // Without an agreed secret the page can still report a miss (own tab, once); with one, this name is ignored.
    hear(MISSED, (d) => !names && decodeMissed(d) && missed());
    emit(HELLO);
    // The extension asks this tab's frames to start their page counters again.
    browser.runtime.onMessage.addListener((message: unknown, sender) => {
      const m = message as { type?: unknown; mock?: unknown } | null;
      const keys = typeof m === 'object' && m !== null ? Object.keys(m) : [];
      if (sender.id !== browser.runtime.id || !names || m?.type !== 'restart' || !keys.every((k) => k === 'type' || k === 'mock')) return;
      if (m.mock !== undefined && typeof m.mock !== 'string') return;
      emit(names.restart, JSON.stringify(m.mock === undefined ? {} : { mock: m.mock }));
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

    /** The checked copy as text, cut down to the mocks that can apply here. */
    function ready(value: unknown): string | undefined {
      const mocks = typeof value === 'string' ? decode(value) : undefined;
      return mocks && encode(forOrigin(mocks, origin));
    }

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
  },
});
