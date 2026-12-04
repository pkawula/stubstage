import type { BrowserContext } from '@playwright/test';
import { badge, expect, file, launch, registered, seed, title, type Page, type Worker } from './fixtures';
import { cue, mock, open, reply, test } from './rig';

// Popup, badge, on/off (gh-13-14 run A). The popup is opened as a tab of its own, aimed at the page by `?tab=` (test build).
const OFF = 'stubstage:off';
const extensionId = (worker: Worker) => new URL(worker.url()).host;
const tabOf = (worker: Worker, url: string) => worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))!.id!, url);
const popupFor = async (context: BrowserContext, worker: Worker, url: string): Promise<Page> => {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId(worker)}/popup.html?tab=${await tabOf(worker, url)}`);
  return popup;
};
const say = (page: Page, path = '/api/echo') => page.evaluate(async (p) => ((await (await fetch(p)).json()) as { via: string; n?: number; error?: string }), path);
/** Calls until the mock that answers is the one that gives `n` (a changed mock reaches the page a moment after it is saved). */
const until = (page: Page, n: number) => expect.poll(async () => (await say(page)).n, { timeout: 5000 }).toBe(n);
const m = (id: string, ...n: number[]) => mock(id, '/api/echo', cue(...n.map((x) => reply({ json: { via: 'mock', n: x } }))));
const off = (worker: Worker) => worker.evaluate(async (k) => (await chrome.storage.local.get(k))[k], OFF);
const setOff = (worker: Worker, value: unknown) => worker.evaluate(([k, v]) => chrome.storage.local.set({ [k as string]: v }), [OFF, value] as const);
const stats = (worker: Worker, tab: number) => worker.evaluate(async (k) => (await chrome.storage.session.get(k))[k] as { answered: number; missed: number } | undefined, `stubstage:stats:${tab}`);
const WITHIN = { timeout: 1000, intervals: [25, 50, 100] };

test('AC-1: the popup of an allowed site that is on shows the host, mocks on, answered requests, Turn off and Open panel', async ({ context, worker, rig }) => {
  const elsewhere = mock('elsewhere', '/api/echo', { ...cue(reply()), match: { url: { type: 'contains', value: '/api/echo' }, pageUrl: { type: 'exact', value: 'http://not-this-site.test/' } } });
  const page = await open(context, worker, rig, [m('a', 1, 2), m('b', 1), { ...m('disabled', 1), enabled: false }, elsewhere]);
  const popup = await popupFor(context, worker, rig.url + '/');
  await expect(popup.getByRole('heading', { name: 'Mocking 127.0.0.1' })).toBeVisible();
  await expect(popup.getByText('2 mocks on. 0 requests answered since the page loaded.')).toBeVisible();
  await expect(popup.getByRole('button', { name: 'Turn off: 127.0.0.1' })).toBeVisible();
  await expect(popup.getByRole('button', { name: 'Open panel' })).toBeVisible();
  // the count follows the page load: answered requests show without reopening the popup
  for (let i = 0; i < 3; i++) await say(page);
  await expect(popup.getByText('2 mocks on. 3 requests answered since the page loaded.')).toBeVisible();
  await page.reload();
  await expect(popup.getByText('2 mocks on. 0 requests answered since the page loaded.')).toBeVisible();
  // with none on
  await seed(worker, file([{ ...m('x', 1), enabled: false }]));
  await expect(popup.getByText(/^No mocks on\. /)).toBeVisible();
});

test('AC-2: Turn off gives the site no mocks in every tab and frame within 1 second, keeps other sites, and Turn on brings them back', async ({ context, worker, rig }) => {
  const tab = mock('tab', '/api/missing', { sequence: { pick: 'order', count: 'tab', cues: [1, 2, 3, 4, 5, 6].map((n) => reply({ json: { via: 'mock', n } })) } });
  const a = await open(context, worker, rig, [m('a', 1, 2, 3, 4), tab], '/frame');
  const b = await context.newPage();
  await b.goto(rig.url + '/');
  const c = await context.newPage();
  await c.goto(rig.two + '/');
  const frame = a.frames().find((f) => f !== a.mainFrame())!;
  await frame.waitForLoadState();
  expect((await say(a)).n).toBe(1);
  expect((await say(a, '/api/missing')).n).toBe(1);
  expect((await say(c)).n).toBe(1);

  const popup = await popupFor(context, worker, rig.url + '/frame');
  rig.hits.length = 0;
  await popup.getByRole('button', { name: 'Turn off: 127.0.0.1' }).click();
  // pages and frames of the site, in all tabs, go to the real server within 1 second, with no reload
  await expect.poll(async () => (await say(a)).via, WITHIN).toBe('real');
  await expect.poll(async () => (await frame.evaluate(async () => (await (await fetch('/api/echo')).json()).via)), WITHIN).toBe('real');
  await expect.poll(async () => (await say(b)).via, WITHIN).toBe('real');
  expect((await say(a, '/api/missing') as { error?: string }).error).toBe('nope'); // the real server answered
  // another site does not change (its page counter goes on)
  expect((await say(c)).n).toBe(2);
  // no `!`, and no badge: the hover text says off
  await expect.poll(() => title(worker, rig.url + '/frame')).toContain('off');
  expect(await badge(worker, rig.url + '/frame')).toBe('');
  expect(await badge(worker, rig.url + '/')).toBe('');
  expect(await off(worker)).toEqual(['http://127.0.0.1/*']);
  await expect(popup.getByRole('heading', { name: 'Off for 127.0.0.1' })).toBeVisible();
  // it stays off after a reload
  await a.reload();
  expect((await say(a)).via).toBe('real');
  expect(await badge(worker, rig.url + '/frame')).toBe('');

  // Turn on: mocks are back within 1 second; the page counter starts again, the tab counter goes on
  await popup.getByRole('button', { name: 'Turn on: 127.0.0.1' }).click();
  await expect.poll(async () => (await say(a)).via, WITHIN).toBe('mock');
  expect((await say(a)).n).toBe(2);
  expect((await say(a, '/api/missing')).n).toBe(2);
  await expect(popup.getByRole('heading', { name: 'Mocking 127.0.0.1' })).toBeVisible();
  expect(await off(worker)).toEqual([]);
});

test('AC-2: a request already answered is not affected by Turn off', async ({ context, worker, rig }) => {
  const slow = mock('slow', '/api/echo', cue(reply({ json: { via: 'mock', n: 1 }, delay: 600 })));
  const page = await open(context, worker, rig, [slow]);
  const popup = await popupFor(context, worker, rig.url + '/');
  const pending = say(page);
  await new Promise((r) => setTimeout(r, 100));
  await popup.getByRole('button', { name: 'Turn off: 127.0.0.1' }).click();
  expect((await pending).via).toBe('mock'); // chosen before the switch: it plays
  await expect.poll(async () => (await say(page)).via, WITHIN).toBe('real');
});

test('AC-2: off survives a browser restart, and other sites stay as they were', async ({ rig }, info) => {
  const profile = info.outputPath('profile');
  const first = await launch(profile);
  const w1 = first.serviceWorkers()[0] ?? (await first.waitForEvent('serviceworker'));
  await expect.poll(() => registered(w1)).toBe(2);
  await seed(w1, file([m('a', 1, 2)]));
  const page = await first.newPage();
  await page.goto(rig.url + '/');
  const popup = await popupFor(first, w1, rig.url + '/');
  await popup.getByRole('button', { name: 'Turn off: 127.0.0.1' }).click();
  await expect.poll(() => off(w1)).toEqual(['http://127.0.0.1/*']);
  await first.close();

  const second = await launch(profile);
  try {
    const w2 = second.serviceWorkers()[0] ?? (await second.waitForEvent('serviceworker'));
    await expect.poll(() => registered(w2)).toBe(2);
    const p1 = await second.newPage();
    await p1.goto(rig.url + '/');
    expect((await say(p1)).via).toBe('real');
    const p2 = await second.newPage();
    await p2.goto(rig.two + '/');
    expect((await say(p2)).via).toBe('mock');
    const again = await popupFor(second, w2, rig.url + '/');
    await expect(again.getByRole('heading', { name: 'Off for 127.0.0.1' })).toBeVisible();
  } finally {
    await second.close();
  }
});

test('AC-3: a frame follows its own site, only the off list is stored, and a broken list counts as empty', async ({ context, worker, rig }) => {
  await seed(worker, file([m('a', 1, 2, 3, 4, 5, 6)]));
  const outer = await context.newPage();
  await outer.goto(rig.url + '/');
  await outer.evaluate(async (src) => {
    const f = document.createElement('iframe');
    f.src = src;
    document.body.append(f);
    await new Promise((r) => (f.onload = r));
  }, rig.two + '/blank');
  const inner = outer.frames().find((f) => f.url().startsWith(rig.two))!;
  const viaFrame = () => inner.evaluate(async () => (await (await fetch('/api/echo')).json()).via);
  await setOff(worker, ['http://127.0.0.1/*']);
  await expect.poll(async () => (await say(outer)).via, WITHIN).toBe('real');
  expect(await viaFrame()).toBe('mock'); // the frame's site is not off
  await setOff(worker, ['http://two.localhost/*']);
  await expect.poll(async () => (await say(outer)).via, WITHIN).toBe('mock');
  await expect.poll(viaFrame, WITHIN).toBe('real');
  // a port does not matter, a scheme does (the list holds sites)
  await setOff(worker, ['https://127.0.0.1/*']);
  await expect.poll(async () => (await say(outer)).via, WITHIN).toBe('mock');
  // only the off list is stored: no list of allowed sites
  await setOff(worker, ['http://127.0.0.1/*']);
  const keys = await worker.evaluate(async () => Object.keys(await chrome.storage.local.get()));
  expect(keys.filter((k) => /allow|grant|site/i.test(k))).toEqual([]);
  // a missing, broken or unreadable list counts as empty
  for (const bad of ['garbage', 5, { a: 1 }, [1, null, 'x'], '[']) {
    await setOff(worker, bad);
    const page = await context.newPage();
    await page.goto(rig.url + '/');
    expect((await say(page)).via, JSON.stringify(bad)).toBe('mock');
    await page.close();
  }
  await worker.evaluate((k) => chrome.storage.local.remove(k), OFF);
  const gone = await context.newPage();
  await gone.goto(rig.url + '/');
  expect((await say(gone)).via).toBe('mock');
  // the page cannot reach extension storage, or the off list
  expect(await gone.evaluate(() => typeof (globalThis as { chrome?: { storage?: unknown } }).chrome?.storage)).toBe('undefined');
});

test('AC-3: if saving fails the old state stays and an error shows', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [m('a', 1, 2, 3)]);
  const popup = await popupFor(context, worker, rig.url + '/');
  await expect(popup.getByRole('heading', { name: 'Mocking 127.0.0.1' })).toBeVisible();
  await popup.evaluate(() => {
    chrome.storage.local.set = () => Promise.reject(new Error('quota'));
  });
  await popup.getByRole('button', { name: 'Turn off: 127.0.0.1' }).click();
  await expect(popup.getByRole('alert')).toHaveText('Could not save: quota');
  await expect(popup.getByRole('heading', { name: 'Mocking 127.0.0.1' })).toBeVisible();
  expect(await off(worker)).toBeUndefined();
  expect((await say(page)).via).toBe('mock');
});

test('AC-4: the next cue of the latest answer, for order and call, and no line for random or time or until the next answer', async ({ context, worker, rig }) => {
  const ordered = mock('Order status', '/api/echo', { sequence: { pick: 'order', after: 'real', cues: [reply({ json: { via: 'mock', n: 1 } }), reply({ json: { via: 'mock', n: 2 } })] } });
  const page = await open(context, worker, rig, [ordered]);
  const popup = await popupFor(context, worker, rig.url + '/');
  await expect(popup.getByText('0 requests answered since the page loaded.')).toBeVisible();
  await expect(popup.getByText(/plays cue|real server next/)).toHaveCount(0); // before the first answer
  await say(page);
  await expect(popup.getByText('Order status plays cue 2 next')).toBeVisible();
  await say(page);
  await expect(popup.getByText('Order status goes to the real server next')).toBeVisible();
  // a restart (this tab) takes the line away until the next answer
  const tab = await tabOf(worker, rig.url + '/');
  await worker.evaluate((id) => (globalThis as unknown as { stubstageRestart(t: number): Promise<void> }).stubstageRestart(id), tab);
  await expect(popup.getByText(/plays cue|real server next/)).toHaveCount(0);
  await say(page);
  await expect(popup.getByText('Order status plays cue 2 next')).toBeVisible();
  // an edit
  await seed(worker, file([{ ...ordered, sequence: { pick: 'order', after: 'real', cues: [reply({ json: { via: 'mock', n: 11 } }), reply({ json: { via: 'mock', n: 12 } })] } }]));
  await expect(popup.getByText(/plays cue|real server next/)).toHaveCount(0);
  await until(page, 11);
  await expect(popup.getByText('Order status plays cue 2 next')).toBeVisible();
  // switched off and on again (the site)
  await popup.getByRole('button', { name: 'Turn off: 127.0.0.1' }).click();
  await popup.getByRole('button', { name: 'Turn on: 127.0.0.1' }).click();
  await expect(popup.getByRole('heading', { name: 'Mocking 127.0.0.1' })).toBeVisible();
  await expect(popup.getByText(/plays cue|real server next/)).toHaveCount(0);
  await until(page, 11); // the mocks come back and start again
  await expect(popup.getByText('Order status plays cue 2 next')).toBeVisible();
  // a reload
  await page.reload();
  await expect(popup.getByText(/plays cue|real server next/)).toHaveCount(0);
  // call
  const byCall = mock('By call', '/api/echo', { sequence: { pick: 'call', cues: [reply({ calls: { from: 1, to: 1 }, json: { n: 100 } }), reply({ calls: { from: 2, to: 2 }, json: { n: 101 } })] } });
  await seed(worker, file([byCall]));
  await until(page, 100);
  await expect(popup.getByText('By call plays cue 2 next')).toBeVisible();
  // random and time: no line
  const random = mock('Random', '/api/echo', { sequence: { pick: 'random', cues: [reply({ json: { n: 200 } })] } });
  await seed(worker, file([random]));
  await until(page, 200);
  await expect(popup.getByText(/plays cue|real server next/)).toHaveCount(0);
  const timed = mock('Timed', '/api/echo', { sequence: { pick: 'time', cues: [reply({ time: { from: 0 }, json: { n: 300 } })] } });
  await seed(worker, file([timed]));
  await until(page, 300);
  await expect(popup.getByText(/plays cue|real server next/)).toHaveCount(0);
});

test('AC-8: the badge counts answered requests (999+ above 999, empty at 0), per tab, across frames, parallel requests, a worker stop and dropped log entries', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [m('a', 1)], '/frame');
  const frame = page.frames().find((f) => f !== page.mainFrame())!;
  await frame.waitForLoadState();
  const other = await context.newPage();
  await other.goto(rig.url + '/');
  expect(await badge(worker, rig.url + '/frame')).toBe('');
  // parallel requests in the page and in a frame
  await Promise.all([
    page.evaluate(() => Promise.all(Array.from({ length: 50 }, () => fetch('/api/echo')))),
    frame.evaluate(() => Promise.all(Array.from({ length: 50 }, () => fetch('/api/echo')))),
  ]);
  await expect.poll(() => badge(worker, rig.url + '/frame')).toBe('100');
  expect(await badge(worker, rig.url + '/')).toBe(''); // another tab has its own count
  expect(await title(worker, rig.url + '/frame')).toContain('100 requests answered');
  // a worker stop keeps the count
  const cdp = await context.newCDPSession(page);
  await cdp.send('ServiceWorker.enable');
  await cdp.send('ServiceWorker.stopAllWorkers');
  for (let i = 0; i < 5; i++) await say(page);
  await expect.poll(() => badge(worker, rig.url + '/frame'), { timeout: 15_000 }).toBe('105');
  // pushState is not a page load
  await page.evaluate(() => history.pushState({}, '', '/pushed'));
  await say(page, '/api/echo');
  await expect.poll(() => badge(context.serviceWorkers().at(-1)!, rig.url + '/pushed')).toBe('106');
  // more than the log keeps: the count does not depend on its limits
  await page.evaluate(async () => {
    for (let i = 0; i < 900; i++) await fetch('/api/echo');
  });
  await expect.poll(() => badge(context.serviceWorkers().at(-1)!, rig.url + '/pushed')).toBe('999+');
  const tab = await tabOf(context.serviceWorkers().at(-1)!, rig.url + '/pushed');
  const log = await context.serviceWorkers().at(-1)!.evaluate(async (k) => ((await chrome.storage.session.get(k))[k] as { seen: number; dropped: number }), `stubstage:log:${tab}`);
  expect(log.dropped).toBeGreaterThan(0);
  expect((await stats(context.serviceWorkers().at(-1)!, tab))!.answered).toBe(1006);
  // a reload resets
  await page.reload();
  await expect.poll(() => badge(context.serviceWorkers().at(-1)!, rig.url + '/')).toBe('');
});

test('AC-8: exactly 999 shows 999', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [m('a', 1)]);
  await page.evaluate(async () => {
    for (let i = 0; i < 999; i++) await fetch('/api/echo');
  });
  await expect.poll(() => badge(worker, rig.url + '/')).toBe('999');
  await say(page);
  await expect.poll(() => badge(worker, rig.url + '/')).toBe('999+');
});

test('AC-8: any missed request shows `!` instead, the hover text gives both facts, and a reload starts again', async ({ context, worker, rig }) => {
  await seed(worker, file([m('a', 1)]));
  await worker.evaluate(() => chrome.storage.local.set({ testDelayMs: 1000 }));
  const page = await context.newPage();
  await page.goto(rig.url + '/');
  expect((await say(page)).via).toBe('real'); // the mocks were not there yet
  await expect.poll(() => badge(worker, rig.url + '/')).toBe('!');
  await expect.poll(() => say(page).then((r) => r.via), { timeout: 5000 }).toBe('mock');
  await expect.poll(() => title(worker, rig.url + '/')).toMatch(/not mocked.*1 request answered|not mocked.*[1-9]\d* requests answered/);
  expect(await badge(worker, rig.url + '/')).toBe('!');
  await worker.evaluate(() => chrome.storage.local.set({ testDelayMs: 0 }));
  await page.reload();
  expect((await say(page)).via).toBe('mock');
  await expect.poll(() => badge(worker, rig.url + '/')).toBe('1');
});

test('AC-8: an off site shows no badge, and the count comes back when it is on again', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [m('a', 1)]);
  for (let i = 0; i < 3; i++) await say(page);
  await expect.poll(() => badge(worker, rig.url + '/')).toBe('3');
  await setOff(worker, ['http://127.0.0.1/*']);
  await expect.poll(() => badge(worker, rig.url + '/')).toBe('');
  expect(await title(worker, rig.url + '/')).toContain('off');
  await setOff(worker, []);
  await expect.poll(() => badge(worker, rig.url + '/')).toBe('3');
});


test('the popup keeps its own width when the browser opens it tiny (some browsers size the popup from its content)', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [m('a', 1)]);
  const popup = await popupFor(context, worker, rig.url + '/');
  await popup.setViewportSize({ width: 40, height: 400 });
  await expect(popup.locator('.popup')).toBeVisible();
  const box = await popup.locator('.popup').boundingBox();
  expect(box!.width).toBe(304);
  await page.close();
});
