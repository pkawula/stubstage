import { ACK, channel, decode, decodeLog, decodeMissed, decodeRecord, decodeTick, encode, forOrigin, HELLO, isSecret, MISSED, SECRET } from '@stubstage/core';
import { LIVE_KEY, OFF_KEY } from '../shared/keys';

/** Carries mocks from extension storage to the page script, over a link only the two scripts know (docs/ARCHITECTURE.md). */
/** A batch is sent when it reaches this size (one more entry of at most 4 KB still keeps it under 64 KB). */
const LOG_BATCH = 48 * 1024;
/** A recording batch is sent when it reaches this many characters; one message (at most `RECORD_LIMIT`, 8M characters) may top it, so a batch stays under 12M. */
const RECORD_BATCH = 4 * 1024 * 1024;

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
    // This frame's site (scheme and exact host, every port), as in the off list.
    const site = `${location.protocol}//${location.hostname}/*`;
    let names: ReturnType<typeof channel> | undefined;
    // The mocks as text, and whether this site is switched off (then the page gets an empty list, never the off list).
    let live: string | undefined;
    let off = false;
    let detail: string | undefined;
    let reported = false;
    // The marker for the page: version at once, on or off after the first read. Only these two facts leave here, and the page's own
    // changes to it are never read.
    const root = document.documentElement as HTMLElement | null;
    let announced = false;
    const mark = () => {
      try {
        root?.setAttribute('data-stubstage', browser.runtime.getManifest().version);
      } catch {
        /* no marker */
      }
    };
    const markState = () => {
      if (!root) return;
      mark();
      root.setAttribute('data-stubstage-state', off ? 'off' : 'on');
      if (announced) return;
      announced = true;
      window.dispatchEvent(new Event('stubstage:ready'));
    };
    mark();
    const emit = (name: string, text?: string) => void document.dispatchEvent(new CustomEvent(name, { detail: text }));
    const hear = (name: string, fn: (detail: unknown) => void) => document.addEventListener(name, (e) => fn((e as CustomEvent).detail));
    const send = () => {
      detail = off ? '[]' : live;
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
    // Recording (issue 22): only the side panel that records this tab says on. The page script is told; its messages go to
    // the panel in batches (the worker does not keep them). A batch the panel does not take back turns recording off here.
    let recording: boolean | undefined;
    let told = false;
    let recBatch: unknown[] = [];
    let recSize = 0;
    let recTimer: ReturnType<typeof setTimeout> | undefined;
    const tell = () => names && recording !== undefined && emit(names.recording, JSON.stringify({ on: recording }));
    const setRecording = (on: boolean) => {
      recording = on;
      if (!on) {
        recBatch = [];
        recSize = 0;
      }
      tell();
    };
    const recFlush = () => {
      clearTimeout(recTimer);
      recTimer = undefined;
      if (recBatch.length === 0) return;
      const items = recBatch;
      recBatch = [];
      recSize = 0;
      const lost = () => recording && setRecording(false);
      try {
        browser.runtime.sendMessage({ type: 'recorded', items }).then((r: { on?: unknown } | undefined) => r?.on === true || lost(), lost);
      } catch {
        lost();
      }
    };
    addEventListener('pagehide', recFlush);
    browser.runtime.sendMessage({ type: 'recordAsk' }).then(
      (r: { on?: unknown } | undefined) => told || setRecording(r?.on === true),
      () => told || setRecording(false),
    );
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
      hear(names.record, (d) => {
        const item = recording && decodeRecord(d);
        if (!item) return;
        recBatch.push(item);
        recSize += (d as string).length;
        if (recSize >= RECORD_BATCH) recFlush();
        else recTimer ??= setTimeout(recFlush, 100);
      });
      tell();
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
      const m = message as { type?: unknown; mock?: unknown; on?: unknown } | null;
      const keys = typeof m === 'object' && m !== null ? Object.keys(m) : [];
      if (sender.id !== browser.runtime.id) return;
      // The panel starts or stops recording this tab (every frame).
      if (m?.type === 'record' && typeof m.on === 'boolean' && keys.every((k) => k === 'type' || k === 'on')) {
        told = true;
        return void setRecording(m.on);
      }
      if (!names || m?.type !== 'restart' || !keys.every((k) => k === 'type' || k === 'mock')) return;
      if (m.mock !== undefined && typeof m.mock !== 'string') return;
      emit(names.restart, JSON.stringify(m.mock === undefined ? {} : { mock: m.mock }));
    });
    // Changes arrive in order with their new value, so none is skipped (a removed and re-added mock restarts its cues).
    // Switching the site off sends an empty list; switching it on sends the mocks again, so their page counters start again.
    let changedLive = false;
    let changedOff = false;
    browser.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      const change = changes[LIVE_KEY];
      const offChange = changes[OFF_KEY];
      if (!change && !offChange) return;
      if (change) {
        changedLive = true;
        // The copy was removed or is not usable (stored data went bad after the page loaded): the page gets no mocks.
        live = ready(change.newValue) ?? '[]';
      }
      if (offChange) {
        changedOff = true;
        off = isOff(offChange.newValue);
      }
      send();
      if (offChange && announced) markState();
    });
    // If storage cannot be read or is broken, nothing is sent and the page script lets requests through after 300 ms.
    load().then(
      (got) => {
        // A newer value already arrived: it wins.
        if (!changedLive) live = got.live;
        if (!changedOff) off = got.off;
        send();
        markState();
      },
      () => markState(),
    );
    // The top frame says a page load started (an empty log batch), so the count of the tab starts again at once.
    if (window === window.top) browser.runtime.sendMessage({ type: 'log', entries: [] }).catch(() => {});

    /** Is this site in the off list? A missing or broken list is empty. Only a boolean leaves here. */
    function isOff(value: unknown): boolean {
      return Array.isArray(value) && value.includes(site);
    }

    /** The checked copy as text, cut down to the mocks that can apply here. */
    function ready(value: unknown): string | undefined {
      const mocks = typeof value === 'string' ? decode(value) : undefined;
      return mocks && encode(forOrigin(mocks, origin));
    }

    async function load(): Promise<{ live: string | undefined; off: boolean }> {
      if (import.meta.env.MODE === 'e2e') {
        // Test build only: make storage fail, send bad data, or hold the mocks back.
        const { testFault, testDelayMs = 0 } = await browser.storage.local.get<{
          testFault?: 'unreadable' | 'garbage';
          testDelayMs?: number;
        }>(['testFault', 'testDelayMs']);
        if (testFault === 'unreadable') throw new Error('storage unreadable');
        if (testFault === 'garbage') return { live: '{"not":"mocks"}', off: false };
        if (testDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, testDelayMs));
      }
      // Only the checked copy made when saving and the off list are read here (one read), so the validator stays out of this script.
      const got = await browser.storage.local.get([LIVE_KEY, OFF_KEY]);
      const value = ready(got[LIVE_KEY]);
      const off = isOff(got[OFF_KEY]);
      // A site that is off needs no copy: its page gets the empty list.
      if (value === undefined && !off) throw new Error('no usable mocks in storage');
      return { live: value, off };
    }
  },
});
