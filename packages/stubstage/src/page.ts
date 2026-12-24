import { decode, forOrigin, installStage, type Tally } from '@stubstage/core';

// Runs in the page as a Playwright init script, before any page script, with the mocks already there (no 300 ms wait).
declare const __STUBSTAGE_CONFIG__: { binding: string; mocks: string };

const NAMES = ['fetch', 'XMLHttpRequest', 'EventSource', 'WebSocket'] as const;
// Private copies, taken before page code can replace them.
const send = (window as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)[__STUBSTAGE_CONFIG__.binding]!;
const stringify = JSON.stringify;
// As the extension: only documents with a web address. Read at each call, the document of a window can change.
const web = () => location.protocol === 'http:' || location.protocol === 'https:';

function start(): void {
  const origin = location.origin;
  // Tells this document's request numbers apart from those of other documents.
  const doc = Array.from(crypto.getRandomValues(new Uint32Array(3)), (n) => n.toString(36)).join('-');
  const stage = installStage(window, {
    tab: async (mock, key) => ((await send('tick', mock, key)) as Tally | null) ?? undefined,
    // Sent at once, one by one, so an entry is out before a navigation starts.
    onLog: (item) => void send('log', doc, origin, stringify(item)).catch(() => {}),
  });
  stage.setMocks(forOrigin(decode(__STUBSTAGE_CONFIG__.mocks) ?? [], origin));
}

/**
 * A new popup or frame starts as `about:blank`, and Chrome can keep that window for the page loaded next in it, where no
 * init script runs again. So the window is watched: the first use of a request API under a web address starts the engine.
 * Until then each name gives the browser's own.
 */
function startLater(): void {
  const found = NAMES.flatMap((name) => {
    const own = Object.getOwnPropertyDescriptor(window, name);
    return own ? [{ name, own }] : [];
  });
  const target = window as unknown as Record<string, unknown>;
  const restore = () => {
    for (const { name, own } of found) Object.defineProperty(window, name, own);
  };
  for (const { name, own } of found) {
    Object.defineProperty(window, name, {
      configurable: true,
      enumerable: own.enumerable!,
      get: () => {
        if (!web()) return own.value as unknown;
        restore();
        start();
        return target[name];
      },
      set: (value: unknown) => {
        if (web()) {
          restore();
          start();
          target[name] = value;
        } else Object.defineProperty(window, name, { ...own, value });
      },
    });
  }
}

if (web()) start();
// `origin` is inherited from the opener or parent; a page with no web origin (`setContent`, a new tab) is left alone.
else if (location.href === 'about:blank' && /^https?:/.test(origin)) startLater();
