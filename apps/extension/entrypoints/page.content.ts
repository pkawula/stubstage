import { decode, HELLO, installFetch, MISSED, MOCKS } from '@stubstage/core';

/** Runs in the page's own world, before any page script. */
export default defineContentScript({
  registration: 'runtime',
  world: 'MAIN',
  runAt: 'document_start',
  main() {
    const stage = installFetch(window, {
      onMissed: (method, url) =>
        document.dispatchEvent(new CustomEvent(MISSED, { detail: JSON.stringify({ method, url }) })),
    });
    document.addEventListener(MOCKS, (event) => {
      const mocks = decode((event as CustomEvent).detail);
      if (mocks) stage.setMocks(mocks);
    });
    // Covers the case where the bridge started first.
    document.dispatchEvent(new CustomEvent(HELLO));
  },
});
