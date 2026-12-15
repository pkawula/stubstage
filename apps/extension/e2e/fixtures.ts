/// <reference types="chrome" />
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { test as base, chromium, expect, type BrowserContext, type Page, type Worker } from '@playwright/test';
import { launchTarget } from './real-apps/targets';

export const EXTENSION = fileURLToPath(new URL('../.output/chrome-mv3-e2e', import.meta.url));
export const API = '/api/stubstage-proof';
export const DATA_KEY = 'stubstage:data';

// The fetch is the first thing this page does.
const PAGE = `<!doctype html><script>
const early = [fetch('${API}'), fetch('${API}')];
window.result = Promise.all(early.map(async (p) => { const r = await p; return [r.status, (await r.json()).cue ?? 'real']; }));
</script><p>Test page`;

// A page with a frame. The frame's own fetch is the first thing it does.
const FRAMED = `<!doctype html><iframe src="/inner"></iframe><script>
window.result = fetch('${API}').then(async (r) => (await r.json()).cue ?? 'real');
</script>`;
const INNER = `<!doctype html><script>
window.result = fetch('${API}').then(async (r) => (await r.json()).cue ?? 'real');
</script>`;

export interface Site { url: string; otherUrl: string; apiHits: number }

/** `TARGET` unset or `chromium`: Playwright Chromium. Other targets (`brave`, `edge`, `chrome-store`) are for `test:real-apps` and keep their own language. */
export const launch = (profile: string, locale = 'en-US') =>
  process.env.TARGET && process.env.TARGET !== 'chromium'
    ? launchTarget(process.env.TARGET, profile, EXTENSION)
    : chromium.launchPersistentContext(profile, {
        channel: 'chromium',
        // The browser's language is fixed, so the language and the dates do not depend on the machine that runs the tests.
        locale,
        args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
      });
export const registered = (worker: Worker) =>
  worker.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).length);

export const test = base.extend<{ context: BrowserContext; worker: Worker; site: Site }>({
  context: async ({}, provide) => {
    // test:real-apps found that this browser does not load the unpacked build: skip with the reason.
    if (process.env.STUBSTAGE_UNSUPPORTED) base.skip(true, process.env.STUBSTAGE_UNSUPPORTED);
    const context = await launch('');
    await provide(context);
    await context.close();
  },
  worker: async ({ context }, provide) => {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    await expect.poll(() => registered(worker)).toBe(2);
    // The worker has made the page copy (empty on a fresh install).
    await expect.poll(() => worker.evaluate(async () => 'stubstage:live' in (await chrome.storage.local.get()))).toBe(true);
    await provide(worker);
  },
  site: async ({}, provide) => {
    const site: Site = { url: '', otherUrl: '', apiHits: 0 };
    const server: Server = createServer((req, res) => {
      if (req.url?.startsWith('/api/')) {
        site.apiHits++;
        res.setHeader('content-type', 'application/json').end('{"cue":"real"}');
      } else {
        const body = req.url === '/framed' ? FRAMED : req.url === '/inner' ? INNER : PAGE;
        res.setHeader('content-type', 'text/html').end(body);
      }
    });
    // No host: listens on all addresses, so both 127.0.0.1 and localhost reach it.
    await new Promise<void>((done) => server.listen(0, done));
    const { port } = server.address() as AddressInfo;
    site.url = `http://127.0.0.1:${port}/`; // allowed in the test build
    site.otherUrl = `http://localhost:${port}/`; // not allowed
    await provide(site);
    server.close();
  },
});

export { expect };
export type { Page, Worker };

/** Mock and scene shapes used by the tests (the mock file format, version 1). */
export interface MockData { id: string; name: string; enabled: boolean; [key: string]: unknown }
export const cueMock = (id: string, url: string, ...statuses: number[]): MockData => ({
  id,
  name: id,
  enabled: true,
  match: { methods: ['GET'], url: { type: 'exact', value: url } },
  sequence: { pick: 'order', cues: statuses.map((status) => ({ type: 'response', status, json: { cue: status } })) },
});
/** The mock the first-request tests rely on: cue 1 answers 200, then 503. */
export const proofMock = (over: Partial<MockData> = {}): MockData => ({
  ...cueMock('proof', API, 200, 503),
  sequence: {
    pick: 'order',
    cues: [
      { type: 'response', status: 200, json: { cue: 1 } },
      { type: 'response', status: 503, json: { cue: 2 } },
    ],
  },
  ...over,
});
export const file = (mocks: MockData[], scenes: unknown[] = []) => ({ version: 1, mocks, scenes });

/** Writes data as another tool would, then has the worker make the page copy (like a startup does). */
export const seed = (worker: Worker, data: unknown) =>
  worker.evaluate(async ([key, value]) => {
    await chrome.storage.local.set({ [key as string]: value });
    await (globalThis as unknown as { stubstage: { syncLive(): Promise<unknown> } }).stubstage.syncLive();
  }, [DATA_KEY, data]);
export const stored = (worker: Worker) => worker.evaluate(async (key) => (await chrome.storage.local.get(key))[key], DATA_KEY);

export const result = (page: Page) => page.evaluate(() => (window as unknown as { result: Promise<unknown> }).result);
export const title = (worker: Worker, url: string) =>
  worker.evaluate(async (u) => {
    const tab = (await chrome.tabs.query({})).find((t) => t.url === u);
    return chrome.action.getTitle({ tabId: tab!.id! });
  }, url);
export const badge = (worker: Worker, url: string) =>
  worker.evaluate(async (u) => {
    const tab = (await chrome.tabs.query({})).find((t) => t.url === u);
    return chrome.action.getBadgeText({ tabId: tab!.id! });
  }, url);
export const call = (page: Page, url = API) => page.evaluate(async (u) => (await fetch(u)).status, url);
