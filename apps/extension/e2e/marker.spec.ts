import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Frame, Page } from '@playwright/test';
import { expect } from './fixtures';
import { cue, mock, open, reply, test } from './rig';

// gh-66: an allowed site can see that Stubstage runs (version) and whether the site is on or off. Nothing else, nowhere else.
const VERSION = (JSON.parse(readFileSync(fileURLToPath(new URL('../.output/chrome-mv3-e2e/manifest.json', import.meta.url)), 'utf8')) as { version: string }).version;
const OFF = 'stubstage:off';

// Runs in the page before its own scripts: records what the page sees at DOMContentLoaded and on each ready event.
const WATCH = `(() => {
  const s = (window.__seen = { early: null, state: null, ready: 0, atReady: null, detail: 'none', trusted: null });
  const read = () => [document.documentElement.getAttribute('data-stubstage'), document.documentElement.getAttribute('data-stubstage-state')];
  document.addEventListener('DOMContentLoaded', () => { s.early = read(); });
  window.addEventListener('stubstage:ready', (e) => { s.ready++; s.atReady = read(); s.detail = 'detail' in e ? String(e.detail) : 'none'; s.trusted = e.constructor.name; });
})()`;
const seen = (t: Page | Frame) => t.evaluate(() => (window as unknown as { __seen: { early: string[]; ready: number; atReady: string[]; detail: string; trusted: string } }).__seen);
const attrs = (t: Page | Frame) => t.evaluate(() => [document.documentElement.getAttribute('data-stubstage'), document.documentElement.getAttribute('data-stubstage-state')]);
const state = (t: Page | Frame) => t.evaluate(() => document.documentElement.getAttribute('data-stubstage-state'));
const setOff = (worker: import('@playwright/test').Worker, list: unknown) => worker.evaluate(([k, v]) => chrome.storage.local.set({ [k as string]: v }), [OFF, list]);

test('AC-1, AC-3, AC-5, AC-7: allowed page, in every frame: version before DOMContentLoaded, state on, one plain ready event, nothing else', async ({ context, worker, rig }) => {
  await context.addInitScript(WATCH);
  const page = await open(context, worker, rig, [mock('m', '/api/echo', cue(reply({ json: { via: 'mock' } })))], '/frame');
  const frame = page.frames().find((f) => f !== page.mainFrame())!;
  await frame.waitForLoadState();
  for (const t of [page, frame]) {
    await expect.poll(() => state(t)).toBe('on');
    const s = await seen(t);
    expect(s.early?.[0]).toBe(VERSION);
    expect(s.ready).toBe(1);
    expect(s.atReady).toEqual([VERSION, 'on']);
    expect(s.detail).toBe('none');
    expect(s.trusted).toBe('Event');
    const names = await t.evaluate(() => [...document.documentElement.attributes].map((a) => a.name));
    expect(names.filter((n) => n.startsWith('data-'))).toEqual(['data-stubstage', 'data-stubstage-state']);
  }
});

test('AC-2: a site that is not allowed has no attribute and no event', async ({ context, worker, rig }) => {
  await context.addInitScript(WATCH);
  await worker.evaluate(() => 1); // the extension is up and has registered its scripts
  const page = await context.newPage();
  await page.goto(rig.other + '/');
  await page.waitForTimeout(500);
  expect(await attrs(page)).toEqual([null, null]);
  expect((await seen(page)).ready).toBe(0);
});

test('AC-3, AC-4, AC-5: off list decides the state; changes follow without reload; other sites change nothing; ready fires once', async ({ context, worker, rig }) => {
  await context.addInitScript(WATCH);
  await setOff(worker, ['http://127.0.0.1/*']);
  const page = await open(context, worker, rig, [], '/frame');
  const frame = page.frames().find((f) => f !== page.mainFrame())!;
  await frame.waitForLoadState();
  await expect.poll(() => state(page)).toBe('off');
  await expect.poll(() => state(frame)).toBe('off');
  // a frame's own site: this one is on while the page is off
  await setOff(worker, ['http://two.localhost/*']);
  await expect.poll(() => state(page)).toBe('on');
  await setOff(worker, ['http://two.localhost/*', 'http://other.test/*']);
  await page.waitForTimeout(300);
  expect(await state(page)).toBe('on');
  await setOff(worker, ['http://127.0.0.1/*', 'http://two.localhost/*']);
  await expect.poll(() => state(page)).toBe('off');
  await setOff(worker, []);
  await expect.poll(() => state(page)).toBe('on');
  expect((await seen(page)).ready).toBe(1);
  expect((await seen(frame)).ready).toBe(1);
});

for (const fault of ['unreadable', 'garbage'] as const) {
  test(`AC-3, AC-5: ${fault} storage still gives on and one ready`, async ({ context, worker, rig }) => {
    await context.addInitScript(WATCH);
    await worker.evaluate((f) => chrome.storage.local.set({ testFault: f }), fault);
    const page = await context.newPage();
    await page.goto(rig.url + '/');
    await expect.poll(() => state(page)).toBe('on');
    expect((await seen(page)).ready).toBe(1);
  });
}

test('AC-3: a broken off list and no usable mocks still give on', async ({ context, worker, rig }) => {
  await worker.evaluate(() => chrome.storage.local.set({ 'stubstage:off': 'junk', 'stubstage:live': 'junk' }));
  const page = await context.newPage();
  await page.goto(rig.url + '/');
  await expect.poll(() => state(page)).toBe('on');
});

test('AC-3: no state before the first read; the read is slow', async ({ context, worker, rig }) => {
  await context.addInitScript(WATCH);
  await worker.evaluate(() => chrome.storage.local.set({ testDelayMs: 600 }));
  const page = await context.newPage();
  await page.goto(rig.url + '/', { waitUntil: 'commit' });
  await page.waitForLoadState('domcontentloaded');
  const s = await seen(page);
  expect(s.ready).toBe(0);
  expect(await attrs(page)).toEqual([VERSION, null]);
  await expect.poll(() => state(page)).toBe('on');
  expect((await seen(page)).ready).toBe(1);
});

test('AC-6: a page that sets, removes or fakes the marker changes nothing for the extension', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [mock('m', '/api/echo', cue(reply({ json: { via: 'mock' } })))]);
  await expect.poll(() => state(page)).toBe('on');
  const via = () => page.evaluate(async () => (await (await fetch('/api/echo')).json()).via);
  expect(await via()).toBe('mock');
  await page.evaluate(() => {
    const h = document.documentElement;
    h.setAttribute('data-stubstage', 'evil');
    h.setAttribute('data-stubstage-state', 'off');
    window.dispatchEvent(new Event('stubstage:ready'));
  });
  expect(await via()).toBe('mock');
  await page.evaluate(() => {
    document.documentElement.removeAttribute('data-stubstage');
    document.documentElement.removeAttribute('data-stubstage-state');
    window.dispatchEvent(new Event('stubstage:ready'));
  });
  expect(await via()).toBe('mock');
  // the next state change still works, and the off list is as the user left it
  await setOff(worker, ['http://127.0.0.1/*']);
  await expect.poll(() => state(page)).toBe('off');
  await expect.poll(via).toBe('real');
  await setOff(worker, []);
  await expect.poll(() => state(page)).toBe('on');
  await expect.poll(via).toBe('mock');
});

test('AC-7: the stored data stays out of the page marker', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [mock('secretname', '/api/echo', cue(reply({ json: { via: 'mock' } })))]);
  await expect.poll(() => state(page)).toBe('on');
  const html = await page.evaluate(() => document.documentElement.outerHTML.split('>')[0]);
  expect(html).toBe(`<html data-stubstage="${VERSION}" data-stubstage-state="on"`);
});
