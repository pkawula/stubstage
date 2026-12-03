/// <reference types="chrome" />
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { test as base, chromium, expect, type BrowserContext, type Page, type Worker } from '@playwright/test';

const EXTENSION = fileURLToPath(new URL('../.output/chrome-mv3-e2e', import.meta.url));
const API = '/api/stubstage-proof';

// The fetch is the first thing this page does.
const PAGE = `<!doctype html><script>
const early = [fetch('${API}'), fetch('${API}')];
window.result = Promise.all(early.map(async (p) => { const r = await p; return [r.status, (await r.json()).cue ?? 'real']; }));
</script><p>Test page`;

interface Site { url: string; otherUrl: string; apiHits: number }

const launch = (profile: string) =>
  chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
  });
const registered = (worker: Worker) =>
  worker.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).length);

const test = base.extend<{ context: BrowserContext; worker: Worker; site: Site }>({
  context: async ({}, provide) => {
    const context = await launch('');
    await provide(context);
    await context.close();
  },
  worker: async ({ context }, provide) => {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    await expect.poll(() => registered(worker)).toBe(2);
    await expect.poll(() => worker.evaluate(async () => 'mocks' in (await chrome.storage.local.get()))).toBe(true);
    await provide(worker);
  },
  site: async ({}, provide) => {
    const site: Site = { url: '', otherUrl: '', apiHits: 0 };
    const server: Server = createServer((req, res) => {
      if (req.url?.startsWith('/api/')) {
        site.apiHits++;
        res.setHeader('content-type', 'application/json').end('{"cue":"real"}');
      } else {
        res.setHeader('content-type', 'text/html').end(PAGE);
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

const result = (page: Page) => page.evaluate(() => (window as unknown as { result: Promise<unknown> }).result);
const title = (worker: Worker, url: string) =>
  worker.evaluate(async (u) => {
    const tab = (await chrome.tabs.query({})).find((t) => t.url === u);
    return chrome.action.getTitle({ tabId: tab!.id! });
  }, url);
const badge = (worker: Worker, url: string) =>
  worker.evaluate(async (u) => {
    const tab = (await chrome.tabs.query({})).find((t) => t.url === u);
    return chrome.action.getBadgeText({ tabId: tab!.id! });
  }, url);

test('mocks the first request in every one of 101 loads (the first, then 100 reloads)', async ({ context, worker, site }) => {
  const page = await context.newPage();
  await page.goto(site.url);
  const results = [await result(page)];
  const badges = [await badge(worker, site.url)];
  for (let i = 0; i < 100; i++) {
    await page.reload();
    results.push(await result(page));
    badges.push(await badge(worker, site.url));
  }
  expect(results).toEqual(Array(101).fill([[200, 1], [503, 2]]));
  expect(badges).toEqual(Array(101).fill(''));
  expect(site.apiHits).toBe(0);
});

test('lets requests through and shows a warning when mocks are late', async ({ context, worker, site }) => {
  await worker.evaluate(() => chrome.storage.local.set({ testDelayMs: 1000 }));
  const page = await context.newPage();
  await page.goto(site.url);
  expect(await result(page)).toEqual([[200, 'real'], [200, 'real']]);
  expect(site.apiHits).toBe(2);
  await expect.poll(() => badge(worker, site.url)).toBe('!');
  expect(await title(worker, site.url)).toContain('not mocked');

  // Once the mocks arrive, later requests are mocked.
  await expect.poll(() => page.evaluate(async (u) => (await fetch(u)).json(), API)).toHaveProperty('cue', 2);

  await worker.evaluate(() => chrome.storage.local.set({ testDelayMs: 0 }));
  await page.reload();
  expect(await result(page)).toEqual([[200, 1], [503, 2]]);
  await expect.poll(() => badge(worker, site.url)).toBe('');
});

for (const fault of ['unreadable', 'garbage'] as const) {
  test(`lets requests through and shows a warning when storage is ${fault === 'unreadable' ? 'unreadable' : 'read but the bridge sends bad data'}`, async ({ context, worker, site }) => {
    await worker.evaluate((f) => chrome.storage.local.set({ testFault: f }), fault);
    const page = await context.newPage();
    const started = Date.now();
    await page.goto(site.url);
    expect(await result(page)).toEqual([[200, 'real'], [200, 'real']]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(250); // waited for the 300 ms limit (allowing for timer skew)
    expect(site.apiHits).toBe(2);
    await expect.poll(() => badge(worker, site.url)).toBe('!');
  });
}

test('leaves fetch alone on a site without access', async ({ context, worker, site }) => {
  const page = await context.newPage();
  await page.goto(site.otherUrl);
  expect(await page.evaluate(() => Function.prototype.toString.call(window.fetch))).toContain('[native code]');
  expect(await result(page)).toEqual([[200, 'real'], [200, 'real']]);
  expect(site.apiHits).toBe(2);
  expect(await worker.evaluate(async () => (await chrome.permissions.getAll()).origins)).not.toContain('http://localhost/*');
});

// Known gap (AC-13, strict proof deferred to issue 44, an installed unlisted build): Chrome drops persisted registrations whenever an unpacked extension is loaded, and an
// unpacked load is the only way to run the extension here. So this test cannot prove that the saved
// registration alone serves the first page; it proves the whole restart path (saved or startup re-registration).
test('mocks the first request on the first page after the browser restarts', async ({ site }, info) => {
  const profile = info.outputPath('profile');
  const first = await launch(profile);
  const worker = first.serviceWorkers()[0] ?? (await first.waitForEvent('serviceworker'));
  await expect.poll(() => registered(worker)).toBe(2);
  await first.close();

  const second = await launch(profile);
  try {
    const again = second.serviceWorkers()[0] ?? (await second.waitForEvent('serviceworker'));
    await expect.poll(() => registered(again)).toBe(2);
    const page = await second.newPage();
    await page.goto(site.url);
    expect(await result(page)).toEqual([[200, 1], [503, 2]]);
    expect(site.apiHits).toBe(0);
  } finally {
    await second.close();
  }
});
