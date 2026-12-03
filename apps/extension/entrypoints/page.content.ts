import { connectPage, decode, decodeRestart, installStage } from '@stubstage/core';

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
    });
    const stage = installStage(window, { tab: link.tab, onMissed: link.missed });
    if (import.meta.env.MODE === 'e2e') performance.mark(`ss-secret:${link.secret}`); // test build only
  },
});
