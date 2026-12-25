import type { BrowserContext, Request } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { stored, type Page, type Worker } from './fixtures';
import { expect } from '@playwright/test';
import { bigHar } from './har-big';
import { cue, mock, open, reply, test } from './rig';

// #23 chunk b: a network log in the Import tab (AC-8 to AC-15). Since #28 it opens from the one import screen.
const base = (worker: Worker) => worker.url().replace(/[^/]*$/, 'sidepanel.html');
const tabOf = (worker: Worker, url: string) => worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))!.id!, url);
async function importTab(context: BrowserContext, worker: Worker, url: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`${base(worker)}?tab=${await tabOf(worker, url)}`);
  await page.getByRole('tab', { name: 'Import' }).click();
  return page;
}
type Cue = { type: string; status?: number; json?: unknown; text?: string; headers?: Record<string, string>; repeat?: number; kind?: string };
type Saved = { mocks: { name: string; enabled: boolean; sceneId?: string; match: { methods: string[]; url: { type: string; value: string } }; sequence: { pick: string; after?: string; cues: Cue[] } }[]; scenes: { id: string; name: string; enabled: boolean }[] };
const data = (worker: Worker) => stored(worker) as Promise<Saved>;
/** Everything the extension keeps, local and session. */
const allStorage = (worker: Worker) => worker.evaluate(async () => JSON.stringify([await chrome.storage.local.get(null), await chrome.storage.session.get(null)]));

const JWT = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiI3In0.ZmFrZS1zaWduYXR1cmU';
const SECRETS = ['SECRET-cookie-1', 'SECRET-auth-2', 'SECRET-token-3', JWT];
/** Only in a body of a request that is never picked: shows whether the file itself was stored. */
const MARKER = 'ONLY-IN-THE-HAR-FILE';

type E = { method?: string; url: string; status: number; text?: string; at: number; headers?: [string, string][]; reqHeaders?: [string, string][]; statusText?: string };
const entry = (e: E) => ({
  startedDateTime: new Date(Date.UTC(2026, 11, 1, 10, 0, e.at)).toISOString(),
  request: { method: e.method ?? 'GET', url: e.url, httpVersion: 'HTTP/1.1', headers: (e.reqHeaders ?? []).map(([name, value]) => ({ name, value })), cookies: [], queryString: [], headersSize: -1, bodySize: 0 },
  response: {
    status: e.status,
    statusText: e.statusText ?? 'OK',
    httpVersion: 'HTTP/1.1',
    headers: (e.headers ?? []).map(([name, value]) => ({ name, value })),
    cookies: [],
    content: { size: 10, mimeType: 'application/json', ...(e.text === undefined ? {} : { text: e.text }) },
    redirectURL: '',
    headersSize: -1,
    bodySize: -1,
  },
  cache: {},
  timings: { send: 0, wait: 1, receive: 0 },
  time: 1,
});
const harOf = (entries: E[], creator = 'WebInspector') => JSON.stringify({ log: { version: '1.2', creator: { name: creator, version: '1' }, entries: entries.map(entry) } });
const ORDER = 'https://shop.test/api/orders/1042';
const HAR = harOf([
  { url: `${ORDER}?fresh=1`, status: 200, text: '{"status":"preparing","token":"SECRET-token-3"}', at: 1, headers: [['set-cookie', 'sid=SECRET-cookie-1'], ['x-kind', 'order']], reqHeaders: [['authorization', 'Bearer SECRET-auth-2'], ['cookie', 'sid=SECRET-cookie-1']] },
  { url: ORDER, status: 200, text: '{"status":"preparing","token":"SECRET-token-3"}', at: 2, headers: [['set-cookie', 'sid=SECRET-cookie-1'], ['x-kind', 'order']] },
  { url: ORDER, status: 503, text: '', at: 3, statusText: 'Service Unavailable' },
  { url: ORDER, status: 200, text: '{"status":"shipped"}', at: 4 },
  { url: 'https://shop.test/api/me', status: 200, text: `{"name":"Ann","jwt":"${JWT}"}`, at: 5 },
  { url: 'https://cdn.shop.test/api/stats', status: 200, text: `{"note":"${MARKER}"}`, at: 6 },
  { url: 'https://shop.test/api/ping', status: 0, at: 7 },
  { method: 'POST', url: 'https://shop.test/api/cart', status: 201, text: '{"ok":true}', at: 8 },
]);

const section = (p: Page) => p.getByRole('region', { name: 'Import a file' });
const DROP = 'Drop a HAR, OpenAPI, AsyncAPI or Stubstage file';
type Section = ReturnType<typeof section>;
const card = (s: Section) => s.locator('.file-card');
const input = (s: Section) => s.getByLabel('Import a file (.har, .json, .yaml, .yml)');
async function choose(s: Section, text = HAR, name = 'checkout.har') {
  await input(s).setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(text) });
}
const row = (s: Section, name: string) => s.getByRole('list', { name: 'Pick requests to mock' }).getByRole('listitem').filter({ has: s.page().getByRole('checkbox', { name, exact: true }) });

test.describe('AC-8, AC-10: the section and the picker', () => {
  test('one import screen takes it; a file gives a card and a picker with nothing picked', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    const sections = p.locator('.import-tab > section > h2');
    await expect(sections).toHaveText(['Import a file', 'Export mocks']);
    await expect(input(s)).toHaveAttribute('accept', '.har,.json,.yaml,.yml');
    await expect(s.getByRole('group', { name: DROP })).toBeVisible();
    await choose(s);
    await expect(card(s)).toContainText('checkout.har');
    await expect(card(s)).toContainText(/^checkout\.har\d+ KB · HAR from Chrome · 5 requests$/);
    // host-less METHOD path, in time order, with call count and status chips
    const list = s.getByRole('list', { name: 'Pick requests to mock' });
    await expect(list.getByRole('checkbox')).toHaveCount(5);
    await expect(list.locator('.ep-path')).toHaveText(['GET /api/orders/1042', 'GET /api/me', 'GET /api/stats', 'GET /api/ping', 'POST /api/cart']);
    await expect(row(s, 'GET /api/orders/1042').locator('.ep-name')).toHaveText('4 calls');
    await expect(row(s, 'GET /api/orders/1042').locator('.chip')).toHaveText(['200', '503']);
    await expect(row(s, 'GET /api/ping').locator('.chip')).toHaveText(['Failed']);
    for (const c of await list.getByRole('checkbox').all()) await expect(c).not.toBeChecked();
    await expect(s.getByRole('button', { name: 'Import 0 requests' })).toBeDisabled();
    await expect(s.getByRole('button', { name: 'Import 0 requests' })).toHaveAccessibleDescription('Pick at least one request to import.');
    // the footer sticks to the bottom while the picker is in view
    await list.getByRole('checkbox').first().scrollIntoViewIfNeeded();
    await expect(s.getByRole('button', { name: 'Import 0 requests' })).toBeInViewport();
  });

  test('the filter narrows by path; select all / none applies to the shown rows only', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    await choose(s);
    await s.getByLabel('Filter by path').fill('ORDERS');
    await expect(s.locator('.ep-path')).toHaveText(['GET /api/orders/1042']);
    await s.getByRole('button', { name: 'Select all shown requests' }).click();
    await expect(s.getByRole('button', { name: 'Import 1 request', exact: true })).toBeEnabled();
    await s.getByLabel('Filter by path').fill('/api/c');
    await expect(s.locator('.ep-path')).toHaveText(['POST /api/cart']);
    await s.getByRole('button', { name: 'Select all shown requests' }).click();
    await s.getByLabel('Filter by path').fill('');
    await expect(s.getByRole('checkbox', { name: 'GET /api/orders/1042', exact: true })).toBeChecked();
    await expect(s.getByRole('checkbox', { name: 'POST /api/cart', exact: true })).toBeChecked();
    await expect(s.getByRole('checkbox', { name: 'GET /api/me', exact: true })).not.toBeChecked();
    await expect(s.getByRole('button', { name: 'Import 2 requests' })).toBeEnabled();
    await s.getByRole('button', { name: 'Select all', exact: true }).click();
    await expect(s.getByRole('button', { name: 'Import 5 requests' })).toBeEnabled();
    await s.getByRole('button', { name: 'Select none', exact: true }).click();
    await expect(s.getByRole('button', { name: 'Import 0 requests' })).toBeDisabled();
    await s.getByLabel('Filter by path').fill('nothing-like-this');
    await expect(s.getByText('No request path contains "nothing-like-this".')).toBeVisible();
  });

  test('dropping a file on the drop area reads it; the remove button goes back to the start', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    const area = s.getByRole('group', { name: DROP });
    const dt = await p.evaluateHandle((t) => {
      const d = new DataTransfer();
      d.items.add(new File([t], 'dropped.har', { type: '' }));
      return d;
    }, HAR);
    await area.dispatchEvent('dragover', { dataTransfer: dt });
    await expect(area).toHaveClass(/over/);
    await area.dispatchEvent('drop', { dataTransfer: dt });
    await expect(card(s)).toContainText('dropped.har');
    await s.getByRole('button', { name: 'Remove file' }).click();
    await expect(card(s)).toHaveCount(0);
    await expect(area).toBeVisible();
    // #92 AC-10: focus goes to the control that took the card's place
    await expect(area.getByRole('button', { name: 'Choose file' })).toBeFocused();
  });

  test('the read file stays while another tab is shown', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    await choose(s);
    await s.getByRole('checkbox', { name: 'GET /api/me', exact: true }).check();
    await p.getByRole('tab', { name: 'Mocks' }).click();
    await p.getByRole('tab', { name: 'Import' }).click();
    await expect(s.getByRole('checkbox', { name: 'GET /api/me', exact: true })).toBeChecked();
    await expect(s.getByRole('button', { name: 'Import 1 request', exact: true })).toBeEnabled();
  });
});

test.describe('AC-11: the preview', () => {
  test('shows the cues, the removed items with keep boxes, merge and use', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    await choose(s);
    await s.getByRole('button', { name: 'See the calls of GET /api/orders/1042' }).click();
    const back = s.getByRole('button', { name: '‹ Back to checkout.har' });
    await expect(back).toBeFocused();
    await expect(s.getByRole('heading', { name: 'GET /api/orders/1042' })).toBeVisible();
    await expect(s.getByText('4 calls · becomes one mock with 4 cues')).toBeVisible();
    const cues = s.getByRole('list', { name: 'Cues' }).getByRole('listitem');
    await expect(cues).toHaveCount(4);
    await expect(cues.locator('.what')).toHaveText(['1. "status": "preparing", "token": "[removed]"', '2. "status": "preparing", "token": "[removed]"', '3. Service Unavailable', '4. "status": "shipped"']);
    await expect(cues.locator('.chip')).toHaveText(['200', '200', '503', '200']);
    // removed: request headers (never stored, cannot be kept), the response cookie and the token
    await expect(s.getByRole('heading', { name: 'Removed from this request' })).toBeVisible();
    const removed = s.getByRole('list', { name: 'Removed from this request' });
    await expect(removed.getByRole('checkbox')).toHaveCount(4);
    await expect(s.getByRole('checkbox', { name: 'Keep Authorization (request header)' })).toBeDisabled();
    await expect(s.getByRole('checkbox', { name: 'Keep Set-Cookie (response header)' })).toBeEnabled();
    await expect(s.getByRole('checkbox', { name: 'Keep token (response body at token)' })).toBeEnabled();
    await expect(removed.locator('.chip').first()).toHaveText('Removed');
    // header names shown as browsers write them (display only)
    await expect(removed.locator('.ep-path')).toHaveText(['Cookie', 'Authorization', 'Set-Cookie', 'token']);
    await expect(s.getByText('Tick one to keep it. It is saved in the mock as it is.')).toBeVisible();
    // merge: calls 1 and 2 are the same
    const merge = s.getByRole('button', { name: 'Merge same calls' });
    await expect(merge).toBeEnabled();
    await merge.click();
    await expect(merge).toHaveAttribute('aria-pressed', 'true');
    await expect(s.getByText('4 calls · becomes one mock with 3 cues')).toBeVisible();
    await expect(cues.locator('.chip')).toHaveText(['×2', '200', '503', '200']);
    // both calls hold the same token, so a kept one still merges; the preview never shows it
    await s.getByRole('checkbox', { name: 'Keep token (response body at token)' }).check();
    await expect(cues).toHaveCount(3);
    for (const secret of SECRETS) expect(await p.content()).not.toContain(secret);
    // use: picks it, back to the list, focus on its row
    await s.getByRole('button', { name: 'Use this request' }).click();
    await expect(s.getByRole('checkbox', { name: 'GET /api/orders/1042', exact: true })).toBeChecked();
    await expect(s.getByRole('button', { name: 'See the calls of GET /api/orders/1042' })).toBeFocused();
    await expect(s.getByRole('button', { name: 'Import 1 request', exact: true })).toBeEnabled();
  });

  test('merge is off when no neighbouring calls are the same; Back keeps the list as it was', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    await choose(s);
    await s.getByRole('button', { name: 'See the calls of GET /api/ping' }).click();
    await expect(s.getByRole('list', { name: 'Cues' }).locator('.what')).toHaveText(['1. No answer (network error)']);
    await expect(s.getByRole('list', { name: 'Cues' }).locator('.chip')).toHaveText(['Failed']);
    await expect(s.getByRole('button', { name: 'Merge same calls' })).toBeDisabled();
    await expect(s.getByRole('button', { name: 'Merge same calls' })).toHaveAccessibleDescription('No neighbouring calls are the same.');
    await expect(s.getByText('Nothing was removed from this request.')).toBeVisible();
    await s.getByRole('button', { name: '‹ Back to checkout.har' }).click();
    await expect(s.getByRole('checkbox', { name: 'GET /api/ping', exact: true })).not.toBeChecked();
    await expect(s.getByRole('button', { name: 'See the calls of GET /api/ping' })).toBeFocused();
  });
});

test.describe('AC-12, AC-13: create, and nothing leaves the computer', () => {
  test('creates switched-off mocks in a new scene; only kept items come back; no request, no HAR in storage', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [mock('old', '/api/old', cue(reply()))]);
    const before = await data(worker);
    const sent: string[] = [];
    const watch = (r: Request) => {
      if (!r.url().startsWith('chrome-extension://')) sent.push(r.url());
    };
    context.on('request', watch);
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    await choose(s);
    await s.getByRole('button', { name: 'See the calls of GET /api/orders/1042' }).click();
    await s.getByRole('checkbox', { name: 'Keep Set-Cookie (response header)' }).check();
    await s.getByRole('button', { name: 'Merge same calls' }).click();
    await s.getByRole('button', { name: 'Use this request' }).click();
    await s.getByRole('checkbox', { name: 'GET /api/me', exact: true }).check();
    await s.getByRole('checkbox', { name: 'GET /api/ping', exact: true }).check();
    await s.getByRole('button', { name: 'Import 3 requests' }).click();
    await expect(s.getByRole('status').filter({ hasText: '3 mocks added to the scene “checkout.har”' })).toBeVisible();
    await expect(card(s)).toHaveCount(0);
    await expect(s.getByRole('group', { name: DROP })).toBeVisible();
    context.off('request', watch);

    const d = await data(worker);
    expect(d.mocks[0]).toEqual(before.mocks[0]);
    const scene = d.scenes.find((x) => x.name === 'checkout.har')!;
    expect(scene.enabled).toBe(true);
    expect(d.mocks.slice(1).map((m) => [m.name, m.enabled, m.sceneId, m.match.methods, m.match.url, m.sequence.pick, m.sequence.after])).toEqual([
      ['GET /api/orders/1042', false, scene.id, ['GET'], { type: 'param', value: '/api/orders/1042' }, 'order', 'last'],
      ['GET /api/me', false, scene.id, ['GET'], { type: 'param', value: '/api/me' }, 'order', 'last'],
      ['GET /api/ping', false, scene.id, ['GET'], { type: 'param', value: '/api/ping' }, 'order', 'last'],
    ]);
    const order = d.mocks[1]!.sequence.cues;
    expect(order.map((c) => [c.status, c.repeat])).toEqual([
      [200, 2],
      [503, undefined],
      [200, undefined],
    ]);
    expect(order[0]!.headers).toEqual({ 'set-cookie': 'sid=SECRET-cookie-1', 'x-kind': 'order' });
    expect(order[0]!.json).toEqual({ status: 'preparing', token: '[removed]' });
    expect(d.mocks[3]!.sequence.cues).toEqual([{ type: 'fault', kind: 'network-error' }]);
    // only the kept cookie is stored; not the other secrets, not the file
    const all = await allStorage(worker);
    for (const secret of ['SECRET-auth-2', 'SECRET-token-3', JWT, MARKER]) expect(all).not.toContain(secret);
    expect(sent).toEqual([]);
  });

  test('a full storage shows the message and creates nothing', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [mock('old', '/api/old', cue(reply()))]);
    const before = JSON.stringify(await stored(worker));
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    await choose(s);
    await s.getByRole('checkbox', { name: 'GET /api/me', exact: true }).check();
    await p.evaluate(() => {
      chrome.storage.local.set = (() => Promise.reject(new Error('QUOTA_BYTES quota exceeded'))) as never;
    });
    await s.getByRole('button', { name: 'Import 1 request', exact: true }).click();
    await expect(s.getByRole('alert')).toHaveText('Storage is full. Delete some mocks and try again.');
    expect(JSON.stringify(await stored(worker))).toBe(before);
    // the picker stays, so the user can try again
    await expect(s.getByRole('checkbox', { name: 'GET /api/me', exact: true })).toBeChecked();
  });
});

test.describe('AC-14: broken files', () => {
  for (const [name, text, title, words] of [
    ['not JSON', '{"log": ', 'This file could not be read', /Line 1, column \d+ is not valid JSON/],
    ['no log.entries', '{"log": {}}', 'This is not a HAR file', 'It has no log with entries, so there are no requests to read.'],
    ['no usable entries', harOf([]), 'There are no requests to mock', 'It has no requests Stubstage can mock (only failed or non-HTTP calls, or none at all).'],
  ] as const) {
    test(`${name}: a plain alert, nothing created, another file can be chosen`, async ({ context, worker, rig }) => {
      await open(context, worker, rig, []);
      const p = await importTab(context, worker, rig.url + '/');
      const s = section(p);
      await choose(s, text, 'bad.har');
      const alert = s.getByRole('alert');
      await expect(alert.locator('strong')).toHaveText(title);
      await expect(alert).toContainText(words);
      await expect(alert).not.toContainText('(file)');
      await expect(s.getByRole('button', { name: /^Import \d/ })).toHaveCount(0);
      await expect(input(s)).toHaveValue('');
      await choose(s);
      await expect(s.getByRole('alert')).toHaveCount(0);
      await expect(card(s)).toContainText('checkout.har');
      expect((await data(worker))?.mocks ?? []).toEqual([]);
    });
  }
});

test.describe('AC-9: a 50 MB file', () => {
  test('the panel stays usable while it is read: tabs and a control answer within 200 ms, no long task over 200 ms', async ({ context, worker, rig }, info) => {
    const path = info.outputPath('big.har');
    writeFileSync(path, bigHar(50 * 1024 * 1024));
    await open(context, worker, rig, [mock('a', '/api/a', cue(reply()))]);
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    // Watch the main thread and the reading view from the start of the read (not the panel's own load: no `buffered`).
    await p.evaluate(() => {
      const w = window as unknown as { longest: number; seen: string[] };
      w.longest = 0;
      w.seen = [];
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) w.longest = Math.max(w.longest, e.duration);
      }).observe({ type: 'longtask' });
      new MutationObserver(() => {
        const el = document.querySelector('.progress-text');
        const t = el ? [...el.children].map((c) => c.textContent).join('|') : undefined;
        if (t && w.seen.at(-1) !== t) w.seen.push(t);
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    await input(s).setInputFiles(path);
    // All in the page, without round trips, so it runs while the file is read.
    const r = await p.evaluate(async () => {
      const frame = () => new Promise<void>((done) => requestAnimationFrame(() => setTimeout(done)));
      const timed = async (act: () => void) => {
        const t = performance.now();
        act();
        await frame();
        return performance.now() - t;
      };
      const tab = (name: string) => [...document.querySelectorAll<HTMLElement>('[role=tab]')].find((x) => x.textContent === name)!;
      while (!document.querySelector('[role=progressbar]')) await frame();
      const out: Record<string, number | boolean | string> = {};
      out.toMocks = await timed(() => tab('Mocks').click());
      out.newOpen = await timed(() => document.querySelector<HTMLButtonElement>('button[data-new]')!.click());
      out.opened = !!document.querySelector('.new-mock');
      out.newClose = await timed(() => [...document.querySelectorAll<HTMLButtonElement>('.p-body button, .p-foot button')].find((x) => x.textContent === 'Cancel')!.click());
      out.toImport = await timed(() => tab('Import').click());
      out.stillReading = !!document.querySelector('[role=progressbar]');
      return out;
    });
    expect(r.stillReading).toBe(true);
    expect(r.opened).toBe(true);
    for (const k of ['toMocks', 'newOpen', 'newClose', 'toImport']) expect(r[k], k).toBeLessThan(200);
    // the reading view: card with size and browser, progress, the notes and Stop reading
    await expect(card(s)).toContainText(/big\.har5\d\.\d MB · HAR from Chrome/);
    await expect(s.getByText('Secrets are removed as it reads')).toBeVisible();
    await expect(s.getByText('You can keep using the panel. Mocks stay on while the file is read.')).toBeVisible();
    await expect(s.getByRole('button', { name: 'Stop reading' })).toBeVisible();
    // done
    await expect(s.getByRole('list', { name: 'Pick requests to mock' }).getByRole('checkbox')).toHaveCount(300, { timeout: 120_000 });
    const w = await p.evaluate(() => {
      const x = window as unknown as { longest: number; seen: string[] };
      return { longest: x.longest, seen: x.seen };
    });
    // "N of about M" and the percent moved on during the read
    expect(w.seen.some((t) => /^[1-9][\d,]* of about [\d,]+\|[1-9]\d*%$/.test(t)), w.seen.join(' / ')).toBe(true);
    expect(w.longest).toBeLessThanOrEqual(200);
  });

  test('"Stop reading" ends the worker and the section goes back to its empty state', async ({ context, worker, rig }, info) => {
    const path = info.outputPath('big.har');
    writeFileSync(path, bigHar(50 * 1024 * 1024));
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    const started = p.waitForEvent('worker');
    await input(s).setInputFiles(path);
    const reader = await started;
    const closed = new Promise<void>((done) => reader.once('close', () => done()));
    await s.getByRole('button', { name: 'Stop reading' }).click();
    await closed;
    await expect(card(s)).toHaveCount(0);
    await expect(s.getByRole('group', { name: DROP })).toBeVisible();
    await expect(s.getByRole('progressbar')).toHaveCount(0);
    expect(p.workers()).toEqual([]);
  });
});

test.describe('Design: accessibility', () => {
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
    }
  };

  test('axe finds nothing in the error, picker and preview, light and dark', async ({ context, worker, rig }) => {
    await context.addInitScript({ content: AXE });
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    await choose(s, '{"log": {}}', 'bad.har');
    await expect(s.getByRole('alert')).toBeVisible();
    await axe(p, 'error');
    await choose(s);
    await s.getByRole('checkbox', { name: 'GET /api/me', exact: true }).check();
    await axe(p, 'picker');
    await s.getByRole('button', { name: 'See the calls of GET /api/orders/1042' }).click();
    await s.getByRole('button', { name: 'Merge same calls' }).click();
    await expect(s.getByRole('list', { name: 'Cues' }).getByRole('listitem')).toHaveCount(3);
    await axe(p, 'preview');
  });
});
