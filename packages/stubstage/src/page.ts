import { decode, encode, forOrigin, installStage, type Tally } from '@stubstage/core';

// Runs in the page as a Playwright init script, before any page script, with the mocks already there (no 300 ms wait).
// `live` (the MCP server): `key` is the property under which new mocks arrive, `rev` numbers the mocks of this script.
declare const __STUBSTAGE_CONFIG__: { binding: string; mocks: string; live?: { key: string; rev: number } };

const NAMES = ['fetch', 'XMLHttpRequest', 'EventSource', 'WebSocket'] as const;
// Private copies, taken before page code can replace them.
const send = (window as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)[__STUBSTAGE_CONFIG__.binding]!;
const stringify = JSON.stringify;
// As the extension: only documents with a web address. Read at each call, the document of a window can change.
const web = () => location.protocol === 'http:' || location.protocol === 'https:';

const live = __STUBSTAGE_CONFIG__.live;
// `origin` is inherited from the opener or parent; a page with no web origin (`setContent`, a new tab) is left alone.
const inherited = window.origin;
const later = location.href === 'about:blank' && /^https?:/.test(inherited);
const origin = () => (web() ? location.origin : inherited);
// Read and cut to this origin before any page code runs: page code can replace what reading uses, and must see no other mocks.
let mocks = web() || later ? forOrigin(decode(__STUBSTAGE_CONFIG__.mocks) ?? [], origin()) : [];
let rev = live?.rev ?? 0;
let apply: (() => void) | undefined;

/**
 * The only thing page code can reach: it takes newer mocks and tells the origin to cut them for. Nothing can be read from it.
 */
function push(next?: number, encoded?: string): string {
  if (typeof next === 'number' && next > rev) {
    rev = next;
    mocks = decode(encoded) ?? [];
    apply?.();
  }
  return origin();
}

function start(): void {
  const here = location.origin;
  // Tells this document's request numbers apart from those of other documents.
  const doc = Array.from(crypto.getRandomValues(new Uint32Array(3)), (n) => n.toString(36)).join('-');
  const stage = installStage(window, {
    tab: async (mock, key) => ((await send('tick', mock, key)) as Tally | null) ?? undefined,
    // Sent at once, one by one, so an entry is out before a navigation starts.
    onLog: (item) => void send('log', doc, here, stringify(item)).catch(() => {}),
  });
  apply = () => stage.setMocks(mocks);
  apply();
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

type Push = typeof push;
// Init scripts run before any page code, so a property that is there was made by an earlier one of ours.
const held = live ? (window as unknown as Record<string, Push | undefined>)[live.key] : undefined;
// Two scripts in one document: the mocks were being changed while it started.
if (held) held(rev, encode(mocks));
else {
  // In every document, so page code never gets to put something of its own there.
  if (live) Object.defineProperty(window, live.key, { value: push });
  if (web()) start();
  else if (later) startLater();
  // Asks for mocks changed since this script was made.
  if (live && (web() || later)) void send('hello', rev).catch(() => {});
}
