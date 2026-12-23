import { readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { parseLogExport } from '@stubstage/core';
import { chromium, expect, test as base, type Page, type TestInfo } from '@playwright/test';
import { stubstage, type Stage } from 'stubstage/playwright';
import { cue, mock, reply } from './rig';
import type { MockData } from './fixtures';

// Issue 161: the headless runner in plain headless Chromium, with no extension (AC-1, 8, 11, 12, 13, 15, 16, 17).

interface Site {
  url: string;
  other: string;
  hits: string[];
  /** The `x-n` header of each hit. */
  marks: (string | undefined)[];
}

// The first thing the page does: a fetch, an async XHR and a sync XHR.
const FIRST = `<!doctype html><script>
const api = '/api/x';
const early = fetch(api).then((r) => r.text());
const later = new Promise((resolve) => { const x = new XMLHttpRequest(); x.open('GET', api); x.onload = () => resolve(x.responseText); x.send(); });
const s = new XMLHttpRequest();
s.open('GET', api, false);
s.send();
window.result = Promise.all([early, later, s.responseText]);
</script>`;
const ONE = `<!doctype html><script>window.result = fetch('/api/x').then((r) => r.text());</script><p>one`;

const test = base.extend<{ site: Site }>({
  site: async ({}, provide) => {
    const site: Site = { url: '', other: '', hits: [], marks: [] };
    const server: Server = createServer((req, res) => {
      const path = (req.url ?? '').split('?')[0]!;
      const html = (body: string, headers: Record<string, string> = {}) => res.writeHead(200, { 'content-type': 'text/html', ...headers }).end(body);
      if (path.startsWith('/api/')) {
        site.hits.push(req.url!);
        site.marks.push(req.headers['x-n'] as string | undefined);
        res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*', 'set-cookie': 'seen=1' }).end('real');
      } else if (path === '/first') html(FIRST);
      else if (path === '/one') html(ONE);
      // A page that puts its own value on a request API before it uses any.
      else if (path === '/assigns') html(`<!doctype html><script>window.EventSource = window.EventSource; window.result = fetch('/api/x').then((r) => r.text());</script>`);
      else if (path === '/frames') html(`<!doctype html><iframe src="/one"></iframe><iframe src="${site.other}/one"></iframe><iframe src="about:blank"></iframe>`);
      else if (path === '/csp') html(`<!doctype html><script nonce="n1">window.result = fetch('/api/x').then((r) => r.text());</script>`, { 'content-security-policy': "default-src 'none'; script-src 'nonce-n1'" });
      else if (path === '/sw.js') res.writeHead(200, { 'content-type': 'text/javascript' }).end(`addEventListener('install', () => skipWaiting()); addEventListener('activate', (e) => e.waitUntil(clients.claim())); addEventListener('fetch', (e) => { if (e.request.url.includes('/api/')) e.respondWith(new Response('worker')); });`);
      else html('<!doctype html><p>page');
    });
    await new Promise<void>((done) => server.listen(0, done));
    const { port } = server.address() as AddressInfo;
    site.url = `http://127.0.0.1:${port}`;
    site.other = `http://two.localhost:${port}`;
    await provide(site);
    server.closeAllConnections();
    server.close();
  },
});

const M = [mock('m', '/api/', cue(reply({ text: 'mocked' })))];
let n = 0;
const write = (info: TestInfo, mocks: MockData[] = M, scenes: unknown[] = []) => {
  const path = info.outputPath(`mocks-${n++}.stubstage.json`);
  writeFileSync(path, JSON.stringify({ version: 1, mocks, scenes }));
  return path;
};
const result = (at: { evaluate: Page['evaluate'] }) => at.evaluate(() => (window as unknown as { result: Promise<unknown> }).result);
const get = (at: { evaluate: Page['evaluate'] }, url = '/api/x') => at.evaluate(async (u) => (await fetch(u)).text(), url);
const paths = async (stage: Stage, site: Site) => (await stage.log()).entries.map((e) => e.url.replace(site.url, '').replace(site.other, ''));

test('AC-1: the first requests of a page are mocked in 20 of 20 loads, and the server gets none', async ({ browser, site }, info) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await stubstage(page, { file: write(info) });
  await page.goto(`${site.url}/first`);
  const results = [await result(page)];
  for (let i = 1; i < 20; i++) {
    await page.reload();
    results.push(await result(page));
  }
  expect(results).toEqual(Array(20).fill(['mocked', 'mocked', 'mocked']));
  expect(site.hits).toEqual([]);
  await context.close();
});

test('AC-8: a named scene is on and the others off', async ({ browser, site }, info) => {
  const scenes = [{ id: 'a', name: 'A', enabled: true }, { id: 'b', name: 'B', enabled: false }];
  const file = write(info, [mock('a', '/api/', { sceneId: 'a', ...cue(reply({ text: 'from a' })) }), mock('b', '/api/', { sceneId: 'b', ...cue(reply({ text: 'from b' })) })], scenes);
  const got: string[] = [];
  for (const scene of [undefined, 'B']) {
    const page = await browser.newPage();
    const stage = await stubstage(page, { file, ...(scene ? { scene } : {}) });
    await page.goto(site.url);
    got.push(await get(page));
    expect((await stage.log()).entries.map((e) => e.scene?.name)).toEqual([scene ?? 'A']);
    await page.close();
  }
  expect(got).toEqual(['from a', 'from b']);
});

test('AC-10: a file whose mocks are all off lets every request reach the server', async ({ browser, site }, info) => {
  const page = await browser.newPage();
  await stubstage(page, { file: write(info, [mock('m', '/api/', { enabled: false, ...cue(reply({ text: 'mocked' })) })]) });
  await page.goto(`${site.url}/first`);
  expect(await result(page)).toEqual(['real', 'real', 'real']);
  expect(site.hits).toHaveLength(3);
  await page.close();
});

test('AC-11: a page target covers its navigations, not other pages or its popups', async ({ browser, site }, info) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const stage = await stubstage(page, { file: write(info) });
  await page.goto(`${site.url}/one`);
  expect(await result(page)).toBe('mocked');
  await page.goto(`${site.other}/one`);
  expect(await result(page)).toBe('mocked');
  await page.reload();
  expect(await result(page)).toBe('mocked');
  const other = await context.newPage();
  await other.goto(`${site.url}/one`);
  expect(await result(other)).toBe('real');
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.evaluate((u) => void window.open(u), `${site.url}/one`)]);
  await popup.waitForLoadState();
  expect(await result(popup)).toBe('real');
  expect((await stage.log()).entries).toHaveLength(3);
  await context.close();
});

test('AC-11: a context target covers pages opened later and popups, also the first request of a popup', async ({ browser, site }, info) => {
  const context = await browser.newContext();
  const stage = await stubstage(context, { file: write(info) });
  const page = await context.newPage();
  await page.goto(`${site.url}/one`);
  expect(await result(page)).toBe('mocked');
  const later = await context.newPage();
  await later.goto(`${site.other}/one`);
  expect(await result(later)).toBe('mocked');
  for (let i = 0; i < 5; i++) {
    const [popup] = await Promise.all([page.waitForEvent('popup'), page.evaluate((u) => void window.open(u), `${site.url}/first`)]);
    await popup.waitForLoadState();
    expect(await result(popup)).toEqual(['mocked', 'mocked', 'mocked']);
    await popup.close();
  }
  const [assigns] = await Promise.all([page.waitForEvent('popup'), page.evaluate((u) => void window.open(u), `${site.url}/assigns`)]);
  await assigns.waitForLoadState();
  expect(await result(assigns)).toBe('mocked');
  expect(site.hits).toEqual([]);
  // One log for all pages.
  await expect.poll(async () => (await stage.log()).entries.length).toBe(18);
  await context.close();
});

test('AC-12: frames of both origins, a strict CSP and a service worker page are mocked; a page without a web address is not', async ({ browser, site }, info) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await stubstage(page, { file: write(info) });
  await page.goto(`${site.url}/frames`);
  const frames = page.frames().filter((f) => f.url().endsWith('/one'));
  expect(frames).toHaveLength(2);
  for (const frame of frames) expect(await result(frame), frame.url()).toBe('mocked');
  const blank = page.frames().find((f) => f.url() === 'about:blank')!;
  expect(await blank.evaluate(() => String(window.fetch))).toContain('[native code]');

  // A frame made by script starts as about:blank and gets its address later.
  expect(await page.evaluate(async () => {
    const frame = document.createElement('iframe');
    document.body.append(frame);
    await new Promise((resolve) => ((frame.onload = resolve), (frame.src = '/one')));
    return (frame.contentWindow as unknown as { result: Promise<string> }).result;
  })).toBe('mocked');

  await page.goto(`${site.url}/csp`);
  expect(await result(page)).toBe('mocked');

  await page.goto(`${site.url}/`);
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js');
    if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
  });
  await page.goto(`${site.url}/one`);
  expect(await page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
  expect(await result(page)).toBe('mocked');
  expect(site.hits).toEqual([]);

  const empty = await context.newPage();
  await stubstage(empty, { file: write(info) });
  await empty.setContent('<p>no address');
  expect(await empty.evaluate(() => String(window.fetch))).toContain('[native code]');
  await context.close();
});

test('AC-13: after a load the open document is unchanged, the next one is mocked; a second call is refused', async ({ browser, site }, info) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${site.url}/one`);
  const stage = await stubstage(page, { file: write(info) });
  expect(await get(page)).toBe('real');
  expect(await page.evaluate(() => String(window.fetch))).toContain('[native code]');
  await page.reload();
  expect(await result(page)).toBe('mocked');

  const second = write(info, [mock('m', '/api/', cue(reply({ text: 'second' })))]);
  await expect(stubstage(page, { file: second })).rejects.toThrow(/already has a stage/);
  await expect(stubstage(context, { file: second })).rejects.toThrow(/already has a stage/);
  await page.reload();
  expect(await result(page)).toBe('mocked');
  expect((await stage.log()).entries).toHaveLength(2);
  await context.close();

  const whole = await browser.newContext();
  await stubstage(whole, { file: write(info) });
  await expect(stubstage(await whole.newPage(), { file: second })).rejects.toThrow(/already has a stage/);
  await whole.close();
});

test('AC-15: the log is a log export of the cli tool, with no entries before the first request', async ({ browser, site }, info) => {
  const page = await browser.newPage();
  const stage = await stubstage(page, { file: write(info) });
  expect(await stage.log()).toMatchObject({ seen: 0, dropped: 0, entries: [] });
  await page.goto(`${site.url}/one`);
  await result(page);
  const log = await stage.log();
  expect(parseLogExport(JSON.parse(JSON.stringify(log))).success).toBe(true);
  const { version } = JSON.parse(readFileSync(fileURLToPath(new URL('../../../packages/stubstage/package.json', import.meta.url)), 'utf8')) as { version: string };
  expect(log.source).toEqual({ tool: 'cli', version, page: `${site.url}/one` });
  expect([log.filter, log.seen, log.dropped, log.entries.length]).toEqual([null, 1, 0, 1]);
  await page.close();
});

test('AC-16: entries survive navigation, reload and page close, also a request sent just before a navigation', async ({ browser, site }, info) => {
  const context = await browser.newContext();
  const stage = await stubstage(context, { file: write(info, [mock('m', '/api/mocked', cue(reply({ text: 'mocked' })))]) });
  const page = await context.newPage();
  await page.goto(site.url);
  const sent: string[] = [];
  for (let i = 0; i < 10; i++) {
    // Mocked and real, fetch and XHR, then away at once: to the same and to another origin.
    const urls = [`/api/mocked?f${i}`, `/api/real?f${i}`, `/api/mocked?x${i}`];
    sent.push(...urls);
    await Promise.all([
      page.waitForEvent('load'),
      page.evaluate(
        ([[a, b, c], next]) => {
          void fetch(a!);
          void fetch(b!);
          const x = new XMLHttpRequest();
          x.open('GET', c!);
          x.send();
          if (next) location.href = next;
          else location.reload();
        },
        [urls, i % 3 === 2 ? null : `${i % 2 ? site.url : site.other}/?${i}`] as const,
      ),
    ]);
  }
  await page.evaluate(() => void fetch('/api/mocked?last'));
  sent.push('/api/mocked?last');
  await page.close();
  await expect.poll(async () => (await paths(stage, site)).length).toBe(sent.length);
  const log = await stage.log();
  // Oldest first by time; requests of one tick are stamped when each is decided, so their order among themselves may differ.
  expect(log.entries.map((e) => e.time)).toEqual(log.entries.map((e) => e.time).toSorted());
  const got = await paths(stage, site);
  for (let at = 0; at < sent.length; at += 3) expect(got.slice(at, at + 3).toSorted(), `round ${at / 3}`).toEqual(sent.slice(at, at + 3).toSorted());
  await context.close();
});

test('AC-16: the newest 1,000 entries of each page are kept, older ones count as dropped', async ({ browser, site }, info) => {
  const context = await browser.newContext();
  const stage = await stubstage(context, { file: write(info) });
  for (const count of [1005, 3]) {
    const page = await context.newPage();
    await page.goto(site.url);
    await page.evaluate(async (total) => {
      for (let i = 0; i < total; i++) await fetch(`/api/${total}?n=${i}`);
    }, count);
    await page.close();
  }
  await expect.poll(async () => (await stage.log()).seen).toBe(1008);
  const log = await stage.log();
  expect([log.dropped, log.entries.length]).toEqual([5, 1003]);
  expect(log.entries[0]!.url).toContain('/api/1005?n=5');
  expect(log.entries.at(-1)!.url).toContain('/api/3?n=2');
  await context.close();
});

test('AC-17: a token is masked, no header or body value is logged, and forged items are ignored', async ({ browser, site }, info) => {
  const page = await browser.newPage();
  const headers = { 'x-mock-header': 'mock-header-value' };
  const stage = await stubstage(page, { file: write(info, [mock('m', '/api/', cue(reply({ text: 'mock-body-value', headers })))]) });
  await page.goto(site.url);
  await page.evaluate(async () => {
    await (await fetch('/api/x?access_token=query-secret&a=1', { method: 'POST', body: 'request-body-value', headers: { authorization: 'request-header-value' } })).text();
    const runner = (window as unknown as { __stubstageRunner(...args: unknown[]): Promise<unknown> }).__stubstageRunner;
    const bad: unknown[][] = [[], [null], ['log'], ['log', 1, 2, 3], ['log', 'd', 'o', '{'], ['log', 'd', 'o', JSON.stringify({ n: 1, body: 'forged' })], ['log', 'd', 'o', 'x'.repeat(100_000)], ['tick'], ['tick', 'm', 'k'], ['tick', {}, []], [{ a: [1] }]];
    for (const args of bad) await runner(...args);
  });
  const log = await stage.log();
  expect(log.entries.map((e) => e.url)).toEqual([`${site.url}/api/x?access_token=***&a=1`]);
  expect(JSON.stringify(log)).not.toMatch(/query-secret|mock-header-value|mock-body-value|request-body-value|request-header-value|forged/);
  await page.close();
});

// Network changes: what is not the same in the extension, so not in the shared cases of parity.spec.ts.
const header = (value: string, op = 'set', name = 'x-n') => ({ op, name, value });
const MARK = (value = '1') => [mock('n', '/api/x', { request: { headers: [header(value)] } })];
const move = (to: string) => [mock('r', '', { match: { url: { type: 'exact', value: '/api/x' } }, request: { redirect: to } })];

test('network: a page target changes its own requests only; each stage of a browser has its own changes', async ({ browser, site }, info) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const { warnings } = await stubstage(page, { file: write(info, MARK('page')) });
  expect(warnings).toEqual([]);
  const other = await context.newPage();
  const whole = await browser.newContext();
  await stubstage(whole, { file: write(info, MARK('context')) });
  const third = await whole.newPage();
  for (const p of [page, other, third]) await p.goto(site.url);
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.evaluate((u) => void window.open(u), site.url)]);
  await popup.waitForLoadState();
  const ask = async (p: Page) => (await get(p), site.marks.at(-1));
  expect([await ask(page), await ask(other), await ask(popup), await ask(third)]).toEqual(['page', undefined, undefined, 'context']);
  // The same request from all pages at once.
  site.marks.length = 0;
  for (let i = 0; i < 5; i++) await Promise.all([page, other, popup, third].map((p) => get(p)));
  expect(site.marks.map(String).toSorted()).toEqual([...Array<string>(5).fill('context'), ...Array<string>(5).fill('page'), ...Array<string>(10).fill('undefined')]);
  await page.close();
  expect(await ask(third)).toBe('context');
  await whole.close();
  expect(await ask(other)).toBeUndefined();
  await context.close();
});

test('network: the first requests of a page, of frames of both origins and of a popup are changed', async ({ browser, site }, info) => {
  const context = await browser.newContext();
  await stubstage(context, { file: write(info, move(`${site.url}/api/moved`)) });
  const page = await context.newPage();
  await page.goto(`${site.url}/first`);
  expect(await result(page)).toEqual(['real', 'real', 'real']);
  await page.goto(`${site.url}/frames`);
  for (const frame of page.frames().filter((f) => f.url().endsWith('/one'))) expect(await result(frame)).toBe('real');
  for (let i = 0; i < 5; i++) {
    const [popup] = await Promise.all([page.waitForEvent('popup'), page.evaluate((u) => void window.open(u), `${site.url}/first`)]);
    await popup.waitForLoadState();
    expect(await result(popup)).toEqual(['real', 'real', 'real']);
    await popup.close();
  }
  expect(site.hits).toEqual(Array(20).fill('/api/moved'));
  await context.close();
});

test('network: works in a persistent context and next to routes of the test; a stopped request does no harm', async ({ site }, info) => {
  const context = await chromium.launchPersistentContext('');
  const stage = await stubstage(context, { file: write(info, MARK()) });
  const page = await context.newPage();
  await page.goto(site.url);
  await page.route('**/api/x?own', (route) => route.fulfill({ body: 'own' }));
  await page.route('**/api/x?on', (route) => route.continue({ headers: { ...route.request().headers(), 'x-own': '1' } }));
  expect([await get(page, '/api/x?own'), site.hits.length]).toEqual(['own', 0]);
  expect([await get(page, '/api/x?on'), site.marks]).toEqual(['real', ['1']]);
  await page.evaluate(async () => {
    for (let i = 0; i < 20; i++) {
      const stop = new AbortController();
      const asked = fetch('/api/x', { signal: stop.signal }).catch(() => {});
      if (i % 2) await new Promise((r) => setTimeout(r));
      stop.abort();
      await asked;
    }
  });
  expect(await get(page)).toBe('real');
  expect(stage.warnings).toEqual([]);
  await context.close();
});

test('network: header changes the browser refuses are named in the warnings, the others are made', async ({ browser, site }, info) => {
  const page = await browser.newPage();
  const headers = [header('1'), header('secret', 'add', 'TE'), header('x', 'add', 'accept-encoding')];
  const stage = await stubstage(page, { file: write(info, [mock('m', '/api/', { request: { headers }, response: { headers: [header('a=1', 'add', 'Set-Cookie')] } })]) });
  await page.goto(site.url);
  expect([await get(page), site.marks]).toEqual(['real', ['1']]);
  expect(stage.warnings).toEqual(['Mock "m": the request header te cannot be changed; the request header accept-encoding can only be set; the response header set-cookie does not change the stored cookies']);
  await page.close();
});
