import { decode, decodeRestart, HELLO, installStage, MISSED, MOCKS, RESTART, tabOverEvents } from '@stubstage/core';

/** Runs in the page's own world, before any page script. */
export default defineContentScript({
  registration: 'runtime',
  world: 'MAIN',
  runAt: 'document_start',
  main() {
    const stage = installStage(window, {
      tab: tabOverEvents(document),
      onMissed: (method, url) =>
        document.dispatchEvent(new CustomEvent(MISSED, { detail: JSON.stringify({ method, url }) })),
    });
    document.addEventListener(MOCKS, (event) => {
      const mocks = decode((event as CustomEvent).detail);
      if (mocks) stage.setMocks(mocks);
    });
    document.addEventListener(RESTART, (event) => {
      const got = decodeRestart((event as CustomEvent).detail);
      if (got) stage.restart(got.mock);
    });
    // Covers the case where the bridge started first.
    document.dispatchEvent(new CustomEvent(HELLO));
  },
});
