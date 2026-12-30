import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { Duplex } from 'node:stream';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { BrowserContext, Locator } from '@playwright/test';
import { expect, file, seed, stored, test as base, type Page, type Worker } from './fixtures';
import { tripleOver } from './series';

// Issue 22c: "Record this page" in the side panel (AC-9 to AC-15). The panel is opened as a tab for the shop page's tab.
const JWT = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiI3In0.ZmFrZS1zaWduYXR1cmU';
const SECRETS = ['SECRET-cookie-1', 'SECRET-auth-2', 'SECRET-token-3', JWT];
const BIG = Math.round(2.4 * 1024 * 1024);
const SHOTS = process.env.RECORD_SHOTS;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// The shop: its calls, and a count of the Response clones made in it (to see whether anything still reads).
const SHOP = `<!doctype html><title>Checkout</title><script>
window.clones = 0;
const clone = Response.prototype.clone;
Response.prototype.clone = function () { window.clones++; return clone.call(this); };
window.shop = async () => {
  for (let i = 0; i < 3; i++) await (await fetch('/api/orders/1042' + (i === 0 ? '?fresh=1' : ''))).text();
  const chat = await fetch('/api/chat', { method: 'POST', headers: { Authorization: 'Bearer SECRET-auth-2' }, body: '{"q":"hi"}' });
  const r = chat.body.getReader();
  while (!(await r.read()).done);
  await (await fetch('/api/cart')).text();
  await (await fetch('/api/payment', { method: 'POST' })).arrayBuffer();
};
window.one = (path) => fetch(path).then((r) => r.text());
window.sock = () => new Promise((done) => {
  const ws = new WebSocket(location.origin.replace('http', 'ws') + '/api/live');
  ws.onclose = () => done();
});
</script><p>shop`;
/** A server frame of a WebSocket (no mask): text or close. */
const frame = (op: number, payload: Buffer) => Buffer.concat([Buffer.from([0x80 | op, payload.length]), payload]);

type Lab = { url: string };
const test = base.extend<{ lab: Lab }>({
  lab: async ({}, provide) => {
    const lab = { url: '' };
    const server: Server = createServer((req, res) => {
      const path = (req.url ?? '').split('?')[0]!;
      const json = (status: number, body: string, extra: Record<string, string> = {}) => res.writeHead(status, { 'content-type': 'application/json', ...extra }).end(body);
      if (path === '/api/orders/1042') json(200, '{"status":"preparing","token":"SECRET-token-3"}', { 'set-cookie': 'sid=SECRET-cookie-1' });
      else if (path === '/api/cart' || path.startsWith('/api/x')) json(200, '{"items":2}');
      else if (path === '/api/payment') {
        const body = Buffer.alloc(BIG, 'a');
        body.write('{"note":"');
        res.writeHead(402, { 'content-type': 'application/json', 'content-length': String(BIG) }).end(body);
      } else if (path === '/api/chat') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        res.write('data: {"t":"Hel"}\n\n');
        setTimeout(() => res.write(`data: {"t":"lo","jwt":"${JWT}"}\n\n`), 120);
        setTimeout(() => res.end('data: [DONE]\n\n'), 240);
      } else res.writeHead(200, { 'content-type': 'text/html' }).end(SHOP);
    });
    // A WebSocket server for /api/live (#92 AC-12): one message, then a close 1000.
    server.on('upgrade', (req, socket: Duplex) => {
      const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      socket.on('error', () => {});
      socket.on('data', () => {});
      socket.write(frame(1, Buffer.from('hi')));
      setTimeout(() => socket.end(frame(8, Buffer.from([0x03, 0xe8]))), 100);
    });
    await new Promise<void>((done) => server.listen(0, done));
    lab.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await provide(lab);
    server.closeAllConnections();
    server.close();
  },
});

// A stuck step fails within a minute and a half, not the suite's five.
test.describe.configure({ timeout: 90_000 });

const panelUrl = (worker: Worker) => worker.url().replace(/[^/]*$/, 'sidepanel.html');
const tabOf = (worker: Worker, url: string) => worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))!.id!, url);
/** Everything the extension keeps, local and session. */
const allStorage = (worker: Worker) => worker.evaluate(async () => JSON.stringify([await chrome.storage.local.get(null), await chrome.storage.session.get(null)]));
type Saved = { mocks: { name: string; enabled: boolean; sceneId?: string; sequence: { pick: string; after?: string; cues: { type: string; status?: number; kind?: string; steps?: unknown[]; headers?: Record<string, string> }[] } }[]; scenes: { id: string; name: string; enabled: boolean }[] };

async function setup(context: BrowserContext, worker: Worker, lab: Lab, mocks: unknown[] = [{ id: 'old', name: 'old', enabled: true, match: { url: { type: 'contains', value: '/api/old' } }, sequence: { pick: 'order', cues: [{ type: 'response', status: 200 }] } }]) {
  await seed(worker, file(mocks as never));
  const shop = await context.newPage();
  await shop.goto(lab.url + '/shop');
  const panel = await context.newPage();
  await panel.goto(`${panelUrl(worker)}?tab=${await tabOf(worker, lab.url + '/shop')}`);
  await expect(panel.getByRole('switch')).toBeVisible();
  return { shop, panel };
}
/** Runs the shop's calls once its page script is in place (starting a recording may still be reloading the tab). */
async function runShop(shop: Page) {
  await shop.waitForFunction(() => typeof (window as unknown as { shop?: unknown }).shop === 'function');
  await shop.evaluate(() => (window as unknown as { shop(): Promise<void> }).shop());
}
const menuItem = (p: Page) => p.getByRole('button', { name: 'Record this page' });
async function startRecording(p: Page) {
  await p.getByRole('button', { name: 'New mock' }).click();
  await menuItem(p).click();
  await expect(banner(p)).toBeVisible();
}
const banner = (p: Page) => p.getByRole('region', { name: 'Recording' });
const caught = (p: Page) => p.getByRole('list', { name: 'Requests caught so far' });
const picker = (p: Page) => p.getByRole('list', { name: 'Pick requests to mock' });
const pickRowOf = (p: Page, name: string) => picker(p).getByRole('listitem').filter({ has: p.getByRole('checkbox', { name, exact: true }) });
const texts = (l: Locator) => l.allInnerTexts();

async function recordShop(context: BrowserContext, worker: Worker, lab: Lab) {
  const { shop, panel } = await setup(context, worker, lab);
  await startRecording(panel);
  await runShop(shop);
  await expect(caught(panel).getByRole('listitem')).toHaveCount(4);
  await expect(panel.getByText('6 requests', { exact: true })).toBeVisible();
  return { shop, panel };
}

test.describe('AC-9: start from New mock', () => {
  test('"Record this page" starts recording the panel\'s tab; the banner shows on every tab', async ({ context, worker, lab }) => {
    const { panel } = await setup(context, worker, lab);
    await panel.getByRole('button', { name: 'New mock' }).click();
    await expect(menuItem(panel)).toBeEnabled();
    await expect(menuItem(panel)).not.toHaveAttribute('aria-disabled');
    await menuItem(panel).click();
    await expect(banner(panel).locator('strong')).toHaveText(/^Recording 127\.0\.0\.1 · 0:0\d$/);
    await expect(banner(panel).getByRole('button', { name: 'Stop and pick requests' })).toHaveText('Stop');
    await expect(panel.getByRole('heading', { name: 'Caught so far' })).toBeFocused();
    await expect(banner(panel).locator('strong')).toHaveText(/^Recording 127\.0\.0\.1 · 0:0[1-9]$/, { timeout: 4000 });
    for (const t of ['Log', 'Import', 'Mocks']) {
      await panel.getByRole('tab', { name: t }).click();
      await expect(banner(panel)).toBeVisible();
    }
    // The banner sits between the tabs and the tab's content.
    const [tabs, bar, body] = await Promise.all(['[role=tablist]', '.rec-bar', '[role=tabpanel]'].map(async (s) => (await panel.locator(s).boundingBox())!.y));
    expect(tabs! < bar! && bar! < body!).toBe(true);
  });

  test('on a site that is off, or not allowed, it cannot start and says why', async ({ context, worker, lab }) => {
    const { panel } = await setup(context, worker, lab, []);
    await panel.getByRole('switch').click();
    await expect(panel.getByRole('switch')).toHaveAttribute('aria-checked', 'false');
    await panel.getByRole('button', { name: 'New mock' }).click();
    await expect(menuItem(panel)).toHaveAttribute('aria-disabled', 'true');
    await expect(menuItem(panel)).toHaveAccessibleName('Record this page Turn Stubstage on for this site to record it.');
    await menuItem(panel).click({ force: true });
    await expect(banner(panel)).toHaveCount(0);
    // A site Stubstage was not given (the test build lets the panel be told the address).
    const p2 = await context.newPage();
    await p2.goto(`${panelUrl(worker)}?tab=${await tabOf(worker, lab.url + '/shop')}&url=${encodeURIComponent('http://not-allowed.test/')}`);
    await expect(p2.getByRole('button', { name: /Turn on and reload/ })).toBeVisible();
    await p2.getByRole('button', { name: 'New mock' }).click();
    await expect(menuItem(p2)).toHaveAccessibleName('Record this page Stubstage is not on for this site. Turn it on to record it.');
    await menuItem(p2).click({ force: true });
    await expect(banner(p2)).toHaveCount(0);
  });
});

test.describe('AC-10, AC-11: live rows, then the pick view', () => {
  test('rows update live; Stop shows the pick view with everything picked; filter, select all/none, preview, keep and merge', async ({ context, worker, lab }) => {
    const { panel } = await recordShop(context, worker, lab);
    const rows = caught(panel).getByRole('listitem');
    await expect(rows.locator('.ep-path')).toHaveText(['GET /api/orders/1042', 'POST /api/chat', 'GET /api/cart', 'POST /api/payment']);
    await expect(rows.locator('.ep-name')).toHaveText(['3 calls', /^Stream · \d+ steps so far, timing kept$/, '1 call', '1 call · body 2.4 MB, cut at 1 MB']);
    expect(await texts(rows.locator('.ep-chips'))).toEqual(['200', 'Stream', '200', '402']);
    await expect(panel.getByText('The page works as normal while recording. Mocks that are on still answer.')).toBeVisible();
    await expect(panel.getByText('Cookies, sign-in tokens and Authorization headers are removed.')).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Discard' })).toBeVisible();
    for (const s of SECRETS) expect(await panel.content()).not.toContain(s);

    await panel.getByRole('button', { name: 'Stop and pick', exact: true }).click();
    await expect(banner(panel)).toHaveCount(0);
    await expect(panel.getByRole('heading', { name: 'Recorded 127.0.0.1' })).toBeFocused();
    await expect(panel.getByText(/^\d:\d\d · 6 requests · 4 kinds$/)).toBeVisible();
    await expect(picker(panel).locator('.ep-path')).toHaveText(['GET /api/orders/1042', 'POST /api/chat', 'GET /api/cart', 'POST /api/payment']);
    await expect(picker(panel).locator('.ep-name')).toHaveText(['Same call 3 times, becomes a sequence', '3 steps, timing kept', '1 call', 'Body was 2.4 MB, first 1 MB kept']);
    expect(await texts(picker(panel).locator('.ep-chips'))).toEqual(['3 cues', 'Stream', '', 'Cut']);
    for (const c of await picker(panel).getByRole('checkbox').all()) await expect(c).toBeChecked();
    const when = new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'short' }).format(new Date());
    await expect(panel.getByLabel('Save as scene')).toHaveValue(`Checkout, recorded ${when}`);
    await expect(panel.getByRole('button', { name: 'Make 4 mocks' })).toBeEnabled();

    // filter, select none / all (as #23)
    await panel.getByLabel('Filter by path').fill('ORDERS');
    await expect(picker(panel).locator('.ep-path')).toHaveText(['GET /api/orders/1042']);
    await panel.getByRole('button', { name: 'Select none of the shown requests' }).click();
    await panel.getByLabel('Filter by path').fill('');
    await expect(panel.getByRole('button', { name: 'Make 3 mocks' })).toBeEnabled();
    await panel.getByRole('button', { name: 'Select all', exact: true }).click();
    await expect(panel.getByRole('button', { name: 'Make 4 mocks' })).toBeEnabled();
    await panel.getByRole('button', { name: 'Select none', exact: true }).click();
    await expect(panel.getByRole('button', { name: 'Make 0 mocks' })).toBeDisabled();
    await expect(panel.getByRole('button', { name: 'Make 0 mocks' })).toHaveAccessibleDescription('Pick at least one request to make mocks.');
    await panel.getByRole('button', { name: 'Select all', exact: true }).click();
    await expect(panel.getByRole('button', { name: 'Make 4 mocks' })).toBeEnabled();

    // the preview: cues, removed items with keep boxes, merge
    await panel.getByRole('button', { name: 'See the calls of GET /api/orders/1042' }).click();
    await expect(panel.getByRole('button', { name: '‹ Back to the recording' })).toBeFocused();
    await expect(panel.getByText('3 calls · becomes one mock with 3 cues')).toBeVisible();
    await expect(panel.getByRole('list', { name: 'Cues' }).locator('.what')).toHaveText(['1. "status": "preparing", "token": "[removed]"', '2. "status": "preparing", "token": "[removed]"', '3. "status": "preparing", "token": "[removed]"']);
    // (Set-Cookie never reaches a page's fetch, so it is not in a recording.)
    await expect(panel.getByRole('list', { name: 'Removed from this request' }).locator('.ep-path')).toHaveText(['token']);
    await panel.getByRole('checkbox', { name: 'Keep token (response body at token)' }).check();
    await panel.getByRole('button', { name: 'Merge same calls' }).click();
    await expect(panel.getByText('3 calls · becomes one mock with 1 cue')).toBeVisible();
    // AC-14: a ticked original is never shown
    for (const s of SECRETS) expect(await panel.content()).not.toContain(s);
    await panel.getByRole('button', { name: '‹ Back to the recording' }).click();
    await expect(panel.getByRole('button', { name: 'See the calls of GET /api/orders/1042' })).toBeFocused();
    // a stream's preview
    await panel.getByRole('button', { name: 'See the calls of POST /api/chat' }).click();
    await expect(panel.getByRole('list', { name: 'Cues' }).locator('.what')).toHaveText(['1. Stream · 3 steps, timing kept']);
    await expect(panel.getByRole('checkbox', { name: 'Keep Authorization (request header)' })).toBeDisabled();
    await expect(panel.getByText('Request header values are never recorded, and stream headers cannot be kept.')).toBeVisible();
    for (const s of SECRETS) expect(await panel.content()).not.toContain(s);
  });

  test('Back asks, then drops the recording; Cancel keeps it', async ({ context, worker, lab }) => {
    const { panel } = await recordShop(context, worker, lab);
    await panel.getByRole('button', { name: 'Stop and pick', exact: true }).click();
    await expect(picker(panel).getByRole('checkbox')).toHaveCount(4);
    await panel.getByRole('button', { name: 'Back', exact: true }).click();
    const dialog = panel.getByRole('dialog', { name: 'Discard this recording?' });
    await expect(dialog).toContainText('The 6 requests caught are dropped. Nothing is saved.');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(picker(panel).getByRole('checkbox')).toHaveCount(4);
    await panel.getByRole('button', { name: 'Back', exact: true }).click();
    await dialog.getByRole('button', { name: 'Discard' }).click();
    await expect(picker(panel)).toHaveCount(0);
    await expect(panel.getByRole('heading', { name: 'Mocks' })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'New mock' })).toBeFocused();
    expect(panel.workers()).toEqual([]);
  });
});

test.describe('AC-12, AC-14: make mocks; nothing stored before', () => {
  test('creates switched-off mocks in a new enabled scene; only kept items stored; the recording is dropped; nothing in storage or logs before', async ({ context, worker, lab }) => {
    const logs: string[] = [];
    context.on('console', (m) => logs.push(m.text()));
    worker.on('console', (m) => logs.push(m.text()));
    const { panel } = await recordShop(context, worker, lab);
    const before = await stored(worker);
    // While recording: nothing of it is stored (the request log of #15 keeps addresses, as without recording; no body, no secret).
    const NOTHING = /SECRET|eyJ|preparing|items|DONE|"t":/;
    expect(await allStorage(worker)).not.toMatch(NOTHING);
    await panel.getByRole('button', { name: 'Stop and pick', exact: true }).click();
    await panel.getByRole('button', { name: 'See the calls of GET /api/orders/1042' }).click();
    await panel.getByRole('checkbox', { name: 'Keep token (response body at token)' }).check();
    await panel.getByRole('button', { name: 'Merge same calls' }).click();
    await panel.getByRole('button', { name: 'Use this request' }).click();
    // At the pick view, with an item kept: still nothing stored.
    expect(await allStorage(worker)).not.toMatch(NOTHING);
    expect(JSON.stringify(await stored(worker))).toBe(JSON.stringify(before));
    await panel.getByLabel('Save as scene').fill('My checkout');
    await panel.getByRole('button', { name: 'Make 4 mocks' }).click();
    await expect(panel.getByRole('status').filter({ hasText: '4 mocks added to the scene “My checkout”' })).toBeVisible();
    await expect(picker(panel)).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'New mock' })).toBeFocused();
    expect(panel.workers()).toEqual([]);

    const d = (await stored(worker)) as Saved;
    const scene = d.scenes.find((s) => s.name === 'My checkout')!;
    expect(scene.enabled).toBe(true);
    expect(d.mocks.slice(1).map((m) => [m.name, m.enabled, m.sceneId, m.sequence.pick, m.sequence.after])).toEqual([
      ['GET /api/orders/1042', false, scene.id, 'order', 'last'],
      ['POST /api/chat', false, scene.id, 'order', 'last'],
      ['GET /api/cart', false, scene.id, 'order', 'last'],
      ['POST /api/payment', false, scene.id, 'order', 'last'],
    ]);
    expect(d.mocks[1]!.sequence.cues).toHaveLength(1);
    expect((d.mocks[1]!.sequence.cues[0] as { json?: unknown }).json).toEqual({ status: 'preparing', token: 'SECRET-token-3' });
    expect(JSON.stringify(d)).not.toContain('SECRET-cookie-1');
    expect(d.mocks[2]!.sequence.cues[0]).toMatchObject({ type: 'stream', kind: 'fetch' });
    expect(d.mocks[4]!.sequence.cues[0]).toMatchObject({ type: 'response', status: 402 });
    const all = await allStorage(worker);
    for (const s of ['SECRET-auth-2', 'SECRET-cookie-1', JWT]) expect(all).not.toContain(s);
    // Console of the pages, the panel and the worker. (The test build's own message spy in the worker is not a log.)
    const logged = logs.join('\n');
    for (const s of SECRETS) expect(logged).not.toContain(s);
    expect(logged).not.toContain('preparing');
  });

  test('a full storage shows the message, creates nothing and keeps the pick view', async ({ context, worker, lab }) => {
    const { panel } = await recordShop(context, worker, lab);
    const before = JSON.stringify(await stored(worker));
    await panel.getByRole('button', { name: 'Stop and pick', exact: true }).click();
    await expect(picker(panel).getByRole('checkbox')).toHaveCount(4);
    await panel.evaluate(() => {
      chrome.storage.local.set = (() => Promise.reject(new Error('QUOTA_BYTES quota exceeded'))) as never;
    });
    await panel.getByRole('button', { name: 'Make 4 mocks' }).click();
    await expect(panel.getByRole('alert')).toHaveText('Storage is full. Delete some mocks and try again.');
    expect(JSON.stringify(await stored(worker))).toBe(before);
    await expect(picker(panel).getByRole('checkbox')).toHaveCount(4);
  });
});

test.describe('AC-13: nothing caught, and Discard', () => {
  test('Stop with nothing caught says so, with Record again; no pick view', async ({ context, worker, lab }) => {
    const { shop, panel } = await setup(context, worker, lab);
    await startRecording(panel);
    await expect(panel.getByText('Use the page. Each request it makes shows here.')).toBeVisible();
    await banner(panel).getByRole('button', { name: 'Stop and pick requests' }).click();
    await expect(panel.getByText('Nothing was caught. Use the page, then stop.')).toBeVisible();
    await expect(picker(panel)).toHaveCount(0);
    await expect(panel.getByRole('button', { name: /^Make/ })).toHaveCount(0);
    await panel.getByRole('button', { name: 'Record again' }).click();
    await expect(banner(panel)).toBeVisible();
    await shop.evaluate(() => (window as unknown as { one(p: string): Promise<string> }).one('/api/cart'));
    await expect(caught(panel).getByRole('listitem')).toHaveCount(1);
  });

  test('Discard with calls asks first (Confirm), then drops everything', async ({ context, worker, lab }) => {
    const { panel } = await recordShop(context, worker, lab);
    await panel.getByRole('button', { name: 'Discard' }).click();
    const dialog = panel.getByRole('dialog', { name: 'Discard this recording?' });
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await panel.keyboard.press('Escape');
    await expect(banner(panel)).toBeVisible();
    await panel.getByRole('button', { name: 'Discard' }).click();
    await dialog.getByRole('button', { name: 'Discard' }).click();
    await expect(banner(panel)).toHaveCount(0);
    await expect(caught(panel)).toHaveCount(0);
    await expect(panel.getByRole('heading', { name: 'Mocks' })).toBeVisible();
  });
});

test('#259 AC-3: later clicks of the "Discard this recording?" buttons tick and switch nothing', async ({ context, worker, lab }) => {
  const { panel } = await recordShop(context, worker, lab);
  await banner(panel).getByRole('button', { name: 'Stop and pick requests' }).click();
  const tick = picker(panel).getByRole('checkbox').first();
  await expect(tick).toBeChecked();
  const discard = panel.getByRole('button', { name: 'Back', exact: true });
  const dialog = panel.getByRole('dialog', { name: 'Discard this recording?' });
  await discard.click();
  await tripleOver(panel, dialog.getByRole('button', { name: 'Cancel' }), tick);
  await expect(dialog).toHaveCount(0);
  await expect(tick).toBeChecked();
  await expect(discard).toBeFocused();
  await discard.click();
  await tripleOver(panel, dialog.getByRole('button', { name: 'Discard' }), panel.getByRole('tab', { name: 'Log' }));
  await expect(picker(panel)).toHaveCount(0);
  await panel.waitForTimeout(500);
  await expect(panel.getByRole('tab', { name: 'Mocks' })).toHaveAttribute('aria-selected', 'true');
  await expect(panel.getByRole('button', { name: 'New mock' }).first()).toBeFocused();
});

test.describe('AC-14: closing ends it', () => {
  test('closing the panel stops capture in the page', async ({ context, worker, lab }) => {
    const { shop, panel } = await setup(context, worker, lab);
    await startRecording(panel);
    const one = (p: string) => shop.evaluate((x) => (window as unknown as { one(p: string): Promise<string> }).one(x), p);
    await one('/api/x1');
    await expect(caught(panel).getByRole('listitem')).toHaveCount(1);
    expect(await shop.evaluate(() => (window as unknown as { clones: number }).clones)).toBeGreaterThan(0);
    await panel.close();
    // The page may send one more batch; once it finds no panel it stops reading.
    await one('/api/x2');
    await sleep(400);
    const clones = await shop.evaluate(() => (window as unknown as { clones: number }).clones);
    for (let i = 3; i < 6; i++) await one(`/api/x${i}`);
    await sleep(300);
    expect(await shop.evaluate(() => (window as unknown as { clones: number }).clones)).toBe(clones);
  });

  test('closing the recorded tab ends and drops the recording', async ({ context, worker, lab }) => {
    const { shop, panel } = await recordShop(context, worker, lab);
    await shop.close();
    await expect(panel.getByRole('status').filter({ hasText: 'The recorded tab was closed, so the recording was dropped.' })).toBeVisible();
    await expect(banner(panel)).toHaveCount(0);
    await expect(caught(panel)).toHaveCount(0);
    // The note goes at the next move: another tab.
    await panel.getByRole('tab', { name: 'Log' }).click();
    await panel.getByRole('tab', { name: 'Mocks' }).click();
    await expect(panel.getByText('The recorded tab was closed, so the recording was dropped.')).toHaveCount(0);
  });

  test('closing the tab after Stop with nothing caught drops it, no Record again on a gone tab', async ({ context, worker, lab }) => {
    const { shop, panel } = await setup(context, worker, lab);
    await startRecording(panel);
    await banner(panel).getByRole('button', { name: 'Stop and pick requests' }).click();
    await expect(panel.getByRole('button', { name: 'Record again' })).toBeVisible();
    await shop.close();
    await expect(panel.getByText('The recorded tab was closed, so the recording was dropped.')).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Record again' })).toHaveCount(0);
    await expect(banner(panel)).toHaveCount(0);
  });
});

test.describe('AC-15: keyboard, accessibility, 420 px', () => {
  const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
  const axe = async (page: Page, label: string) => {
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      const result = await page.evaluate(() =>
        (globalThis as unknown as { axe: { run(c: unknown, o: unknown): Promise<{ violations: { id: string; nodes: { html: string }[] }[] }> } }).axe.run(document, {
          runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
        }),
      );
      expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`), `${label} ${scheme}`).toEqual([]);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${label}-${scheme}.png`, fullPage: true });
    }
    await page.emulateMedia({ colorScheme: 'light' });
  };
  /** No sideways scroll, and every control at least 44 px high (a checkbox's row too). */
  const fits = async (page: Page, label: string) => {
    const r = await page.evaluate(() => ({
      wide: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      small: [...document.querySelectorAll<HTMLElement>('.panel button, .panel input:not([type=checkbox]), .panel .ep')]
        .filter((e) => e.offsetParent !== null && !e.closest('.sr-only'))
        .filter((e) => e.getBoundingClientRect().height < 44)
        .map((e) => e.outerHTML.slice(0, 80)),
    }));
    expect(r, label).toEqual({ wide: 0, small: [] });
  };

  test('keyboard only: start, stop, pick, preview, make; axe light and dark; fits 420 px', async ({ context, worker, lab }) => {
    await context.addInitScript({ content: AXE });
    const { shop, panel } = await setup(context, worker, lab);
    await panel.setViewportSize({ width: 420, height: 880 });
    // Open "New mock" from the keyboard, Tab to the last way to start, start.
    await panel.getByRole('button', { name: 'New mock' }).focus();
    await panel.keyboard.press('Enter');
    await expect(panel.getByRole('heading', { name: 'What should happen?' })).toBeFocused();
    for (let i = 0; i < 7; i++) await panel.keyboard.press('Tab');
    await expect(menuItem(panel)).toBeFocused();
    await axe(panel, 'record-menu');
    await panel.keyboard.press('Enter');
    await expect(panel.getByRole('heading', { name: 'Caught so far' })).toBeFocused();
    await runShop(shop);
    await expect(caught(panel).getByRole('listitem')).toHaveCount(4);
    await axe(panel, 'record-on');
    await fits(panel, 'on');
    // Tab to "Stop and pick" in the footer.
    for (let i = 0; i < 10 && !(await panel.getByRole('button', { name: 'Stop and pick', exact: true }).evaluate((e) => e === document.activeElement)); i++) await panel.keyboard.press('Tab');
    await expect(panel.getByRole('button', { name: 'Stop and pick', exact: true })).toBeFocused();
    await panel.keyboard.press('Enter');
    await expect(panel.getByRole('heading', { name: 'Recorded 127.0.0.1' })).toBeFocused();
    await expect(picker(panel).getByRole('checkbox')).toHaveCount(4);
    await axe(panel, 'record-pick');
    await fits(panel, 'pick');
    // Into a preview and back, with the keyboard.
    await panel.getByRole('button', { name: 'See the calls of GET /api/orders/1042' }).focus();
    await panel.keyboard.press('Enter');
    await expect(panel.getByRole('button', { name: '‹ Back to the recording' })).toBeFocused();
    await panel.keyboard.press('Tab');
    await panel.keyboard.press('Tab');
    await axe(panel, 'record-preview');
    await panel.getByRole('button', { name: '‹ Back to the recording' }).focus();
    await panel.keyboard.press('Enter');
    // Untick one row with Space; make the mocks with Enter.
    await pickRowOf(panel, 'GET /api/cart').getByRole('checkbox').focus();
    await panel.keyboard.press('Space');
    await panel.getByRole('button', { name: 'Make 3 mocks' }).focus();
    await panel.keyboard.press('Enter');
    await expect(panel.getByRole('status').filter({ hasText: /3 mocks added/ })).toBeVisible();
    // Empty stop view
    await startRecording(panel);
    await banner(panel).getByRole('button', { name: 'Stop and pick requests' }).press('Enter');
    await expect(panel.getByText('Nothing was caught. Use the page, then stop.')).toBeVisible();
    await axe(panel, 'record-empty');
    await fits(panel, 'empty');
  });
});

test.describe('#92 AC-12: a recorded socket keeps one name', () => {
  test('the pick row and the mock it makes both say "WS /api/live"', async ({ context, worker, lab }) => {
    const { shop, panel } = await setup(context, worker, lab);
    await startRecording(panel);
    await shop.evaluate(() => (window as unknown as { sock(): Promise<void> }).sock());
    await expect(caught(panel).getByRole('listitem')).toHaveCount(1);
    await expect(caught(panel).locator('.ep-path')).toHaveText(['WS /api/live']);
    await panel.getByRole('button', { name: 'Stop and pick', exact: true }).click();
    await expect(picker(panel).locator('.ep-path')).toHaveText(['WS /api/live']);
    await expect(picker(panel).getByRole('checkbox')).toHaveAccessibleName(/WS \/api\/live/);
    await panel.getByRole('button', { name: 'Make 1 mock' }).click();
    await expect(panel.getByRole('status').filter({ hasText: '1 mock added' })).toBeVisible();
    const d = (await stored(worker)) as Saved;
    expect(d.mocks.slice(1).map((m) => [m.name, m.sequence.cues[0]!.kind])).toEqual([['WS /api/live', 'websocket']]);
  });
});

for (const [name, stopFirst] of [['Discard', false], ['Back', true]] as const) {
  test(`#263 AC-2: later clicks of ${name} leave the "Discard this recording?" dialog and the recording`, async ({ context, worker, lab }) => {
    const { panel } = await recordShop(context, worker, lab);
    if (stopFirst) await banner(panel).getByRole('button', { name: 'Stop and pick requests' }).click();
    if (stopFirst) await expect(picker(panel)).toBeVisible();
    const dialog = panel.getByRole('dialog', { name: 'Discard this recording?' });
    await tripleOver(panel, panel.getByRole('button', { name, exact: true }), dialog.getByRole('button', { name: 'Discard' }));
    await panel.waitForTimeout(500);
    await expect(dialog).toBeVisible();
    await panel.keyboard.press('Escape');
    await expect(stopFirst ? picker(panel) : banner(panel)).toBeVisible();
  });
}
