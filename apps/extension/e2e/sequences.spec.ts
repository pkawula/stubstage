import type { Page, Worker } from '@playwright/test';
import { expect, file, seed } from './fixtures';
import { cue, mock, open, reply, test, type Rig } from './rig';

// Run C of issues 7-11 in a real browser: sequences and counters (AC-16, 17, 18).

const seq = (over: object, ...cues: object[]) => ({ sequence: { pick: 'order', ...over, cues } });
const ids = (n: number) => Array.from({ length: n }, (_, i) => reply({ status: 201 + i }));
const get = (page: Page, url: string) => page.evaluate(async (u) => (await fetch(u)).status, url);
const xhr = (page: Page, url: string) =>
  page.evaluate(
    (u) =>
      new Promise<number>((resolve) => {
        const x = new XMLHttpRequest();
        x.open('GET', u);
        x.onloadend = () => resolve(x.status);
        x.send();
      }),
    url,
  );
const tabId = (worker: Worker, url: string) =>
  worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)!.id!, url);
const restart = (worker: Worker, id: number, mock?: string) =>
  worker.evaluate(([t, m]) => (globalThis as unknown as { stubstageRestart(t: number, m?: string): Promise<void> }).stubstageRestart(t as number, m as string | undefined), [id, mock]);
const sessionKeys = (worker: Worker) => worker.evaluate(async () => Object.keys(await chrome.storage.session.get(null)));
const api = (rig: Rig, path = '/api/echo') => `${rig.url}${path}`;

test('AC-16: counterBy gives each path and each query value its own counter, shared by fetch and XHR', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [
    mock('by-path', '/api/echo', seq({ counterBy: 'path' }, ...ids(3))),
    mock('by-key', '/api/doc', seq({ counterBy: 'id' }, ...ids(3))),
  ]);
  expect([await get(page, api(rig)), await xhr(page, api(rig)), await get(page, api(rig)), await get(page, api(rig, '/api/echo?x=1'))]).toEqual([201, 202, 203, 203]);
  expect([await get(page, api(rig, '/api/doc?id=1')), await xhr(page, api(rig, '/api/doc?id=2')), await get(page, api(rig, '/api/doc?id=1')), await xhr(page, api(rig, '/api/doc')), await get(page, api(rig, '/api/doc?other=1'))]).toEqual([201, 201, 202, 201, 202]);
  expect(rig.hits).toEqual([]);
});

for (const count of ['page', 'tab']) {
  test(`AC-16: three parallel calls each get their own cue (count: ${count})`, async ({ context, worker, rig }) => {
    const page = await open(context, worker, rig, [mock('m', '/api/echo', seq({ count }, ...ids(3).map((c, i) => ({ ...c, delay: 30 - i * 10 }))))]);
    const all = await page.evaluate(async (u) => (await Promise.all([fetch(u), fetch(u), fetch(u)])).map((r) => r.status), api(rig));
    expect([...all].sort()).toEqual([201, 202, 203]);
  });
}

test('AC-17: a page counter restarts on reload and each frame counts alone', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [mock('m', '/api/echo', seq({}, ...ids(3)))], '/frame');
  const frame = page.frames().find((f) => f !== page.mainFrame())!;
  await frame.waitForLoadState();
  expect([await get(page, api(rig)), await get(page, api(rig))]).toEqual([201, 202]);
  expect(await frame.evaluate(async (u) => (await fetch(u)).status, api(rig))).toBe(201);
  await page.reload();
  expect(await get(page, api(rig))).toBe(201);
});

test('AC-17: a tab counter survives reload and a worker stop, is shared by frames, differs per tab and goes when the tab closes', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [mock('m', '/api/echo', seq({ count: 'tab' }, ...ids(6)))], '/frame');
  const frame = page.frames().find((f) => f !== page.mainFrame())!;
  await frame.waitForLoadState();
  expect(await get(page, api(rig))).toBe(201);
  expect(await frame.evaluate(async (u) => (await fetch(u)).status, api(rig))).toBe(202);
  await page.reload();
  expect(await get(page, api(rig))).toBe(203);
  // Stop the service worker: the counter is in session storage, not in the worker.
  await worker.evaluate(() => void ((globalThis as unknown as { marker: number }).marker = 1));
  const cdp = await context.newCDPSession(page);
  await cdp.send('ServiceWorker.enable');
  await cdp.send('ServiceWorker.stopAllWorkers');
  expect(await get(page, api(rig))).toBe(204);
  const alive = await Promise.all(context.serviceWorkers().map((w) => w.evaluate(() => (globalThis as unknown as { marker?: number }).marker).catch(() => undefined)));
  expect(alive).not.toContain(1); // the worker that had the marker is gone
  const other = await context.newPage();
  await other.goto(rig.url + '/');
  expect(await get(other, api(rig))).toBe(201);
  const id = await tabId(worker, rig.url + '/frame');
  expect(await sessionKeys(worker)).toContain(`stubstage:tab:${id}`);
  await page.close();
  await expect.poll(() => sessionKeys(worker)).not.toContain(`stubstage:tab:${id}`);
});

test('AC-17: an edited, removed or switched-off mock starts again, an unchanged one does not (page and tab)', async ({ context, worker, rig }) => {
  for (const count of ['page', 'tab']) {
    const keep = mock('keep', '/api/doc', seq({ count }, ...ids(4)));
    const m = mock('m', '/api/echo', seq({ count }, ...ids(4)));
    const page = await open(context, worker, rig, [m, keep]);
    expect([await get(page, api(rig)), await get(page, api(rig)), await get(page, api(rig, '/api/doc'))]).toEqual([201, 202, 201]);
    await seed(worker, file([m, { ...keep, name: 'renamed' }]));
    await expect.poll(() => get(page, api(rig, '/api/doc'))).toBe(201); // edited: starts again
    await seed(worker, file([m, { ...keep, name: 'renamed' }]));
    expect(await get(page, api(rig))).toBe(203); // unchanged: goes on
    await seed(worker, file([{ ...m, enabled: false }, keep]));
    await seed(worker, file([m, keep]));
    await expect.poll(() => get(page, api(rig))).toBe(201); // switched off and on: starts again
    await seed(worker, file([keep]));
    await seed(worker, file([m, keep]));
    expect(await get(page, api(rig))).toBe(201); // removed and added: starts again
    await page.close();
  }
});

test('AC-17: a tab counter that does not answer sends the request to the real server within 1 s and shows !, and later calls still work', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [mock('m', '/api/echo', seq({ count: 'tab' }, ...ids(4)))]);
  expect(await get(page, api(rig))).toBe(201);
  await worker.evaluate(() => {
    const area = chrome.storage.session as unknown as { get: unknown; kept?: unknown };
    area.kept = area.get;
    area.get = (() => new Promise(() => {})) as never;
  });
  const t0 = Date.now();
  const status = await page.evaluate(async (u) => (await fetch(u)).status, api(rig));
  // The worker gives up a hung read after 400 ms (so it cannot block later calls); the page's own limit is 1 s.
  expect([status, Date.now() - t0 >= 300, Date.now() - t0 < 1000, rig.hits.length]).toEqual([200, true, true, 1]);
  await expect.poll(async () => worker.evaluate(async (u) => chrome.action.getBadgeText({ tabId: (await chrome.tabs.query({})).find((t) => t.url === u)!.id! }), rig.url + '/')).toBe('!');
  // The hung read does not block the calls after it, and the call that gave up took no number.
  await worker.evaluate(() => {
    const area = chrome.storage.session as unknown as { get: unknown; kept: unknown };
    area.get = area.kept;
  });
  expect(await get(page, api(rig))).toBe(202);
  expect(await get(page, api(rig))).toBe(203);
});

test('AC-18: restart starts one mock or all of one tab again in all frames, without reload', async ({ context, worker, rig }) => {
  const mocks = [mock('a', '/api/echo', seq({ count: 'tab' }, ...ids(4))), mock('b', '/api/doc', seq({}, ...ids(4)))];
  const page = await open(context, worker, rig, mocks, '/frame');
  const frame = page.frames().find((f) => f !== page.mainFrame())!;
  await frame.waitForLoadState();
  const other = await context.newPage();
  await other.goto(rig.url + '/');
  const inFrame = (u: string) => frame.evaluate(async (x) => (await fetch(x)).status, u);
  await page.evaluate((u) => void ((window as unknown as { first: Promise<Response> }).first = fetch(u)), api(rig));
  expect([await get(page, api(rig, '/api/doc')), await inFrame(api(rig, '/api/doc')), await get(other, api(rig)), await get(other, api(rig, '/api/doc'))]).toEqual([201, 201, 201, 201]);
  const id = await tabId(worker, rig.url + '/frame');
  await restart(worker, id, 'b');
  expect([await get(page, api(rig, '/api/doc')), await inFrame(api(rig, '/api/doc')), await get(page, api(rig))]).toEqual([201, 201, 202]);
  await restart(worker, id);
  expect([await get(page, api(rig)), await inFrame(api(rig)), await get(other, api(rig)), await get(other, api(rig, '/api/doc'))]).toEqual([201, 202, 202, 202]);
  expect(await page.evaluate(async () => (await (window as unknown as { first: Promise<Response> }).first).status)).toBe(201);
});

test('AC-12: a sync XHR skips a mock with a tab counter without a !', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [mock('tab', '/api/echo', seq({ count: 'tab' }, ...ids(2))), mock('next', '/api/echo', cue(reply({ status: 209 })))]);
  const status = await page.evaluate((u) => {
    const x = new XMLHttpRequest();
    x.open('GET', u, false);
    x.send();
    return x.status;
  }, api(rig));
  expect(status).toBe(209);
  expect(await get(page, api(rig))).toBe(201);
});
