import { connectPage, decode, decodeRecording, decodeRestart, installStage } from '@stubstage/core';

/** Runs in the page's own world, before any page script. */
export default defineContentScript({
  registration: 'runtime',
  world: 'MAIN',
  runAt: 'document_start',
  main() {
    if (import.meta.env.MODE === 'e2e') performance.mark('ss-page-start'); // test build only: which script started first
    // Agrees on a secret with the bridge and keeps private copies of what it needs from the page's built-ins.
    const link = connectPage(document, {
      mocks: (detail) => {
        const mocks = decode(detail);
        if (mocks) stage.setMocks(mocks);
      },
      restart: (detail) => {
        const got = decodeRestart(detail);
        if (got) stage.restart(got.mock);
      },
      // Recording on or off for this page (the panel decides; the bridge says).
      recording: (detail) => {
        const on = decodeRecording(detail);
        if (on !== undefined) stage.record(on);
      },
    });
    // Test build only: a switch set by a test before the page starts turns the log off, to measure what it costs.
    const logOff = import.meta.env.MODE === 'e2e' && (window as unknown as { __ssLogOff?: boolean }).__ssLogOff === true;
    const stage = installStage(window, { tab: link.tab, onMissed: link.missed, onRecord: link.record, ...(logOff ? {} : { onLog: link.log }) });
    if (import.meta.env.MODE === 'e2e') performance.mark(`ss-secret:${link.secret}`); // test build only
  },
});
