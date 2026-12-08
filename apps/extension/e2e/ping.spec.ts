import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Page, Worker } from '@playwright/test';
import { expect } from './fixtures';
import { cue, mock, open, reply, test } from './rig';

// gh-68: a lab origin can ask "is Stubstage here?" and gets the version, nothing else; other origins cannot ask at all.
const VERSION = (JSON.parse(readFileSync(fileURLToPath(new URL('../.output/chrome-mv3-e2e/manifest.json', import.meta.url)), 'utf8')) as { version: string }).version;
const idOf = (worker: Worker) => new URL(worker.url()).host;
const NONE = '__none__';

const ping = (page: Page, id: string, message: unknown) =>
  page.evaluate(
    ([i, m]) =>
      new Promise((done) => {
        const msg = m === '__undefined__' ? undefined : m;
        chrome.runtime.sendMessage(i as string, msg, (r: unknown) => {
          void chrome.runtime.lastError; // read it: no answer sets it
          done(r === undefined ? '__none__' : r);
        });
      }),
    [id, message] as const,
  );
const snapshot = (worker: Worker) =>
  worker.evaluate(async () => ({
    local: await chrome.storage.local.get(),
    session: await chrome.storage.session.get(),
    messages: [...(globalThis as unknown as { stubstageMessages: string[] }).stubstageMessages],
    badges: await Promise.all((await chrome.tabs.query({})).map(async (t) => [t.id, await chrome.action.getBadgeText({ tabId: t.id! })])),
  }));

test('AC-2, AC-6: a lab origin gets exactly { version }; the internal message path is not touched', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, []);
  const before = await snapshot(worker);
  const r = await ping(page, idOf(worker), { type: 'ping' });
  expect(r).toEqual({ version: VERSION });
  expect(Object.keys(r as object)).toEqual(['version']);
  expect((await snapshot(worker)).messages).toEqual(before.messages);
  const two = await context.newPage();
  await two.goto(rig.two + '/');
  expect(await ping(two, idOf(worker), { type: 'ping' })).toEqual({ version: VERSION });
});

test('AC-3: off site and stored mocks do not change the reply', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [mock('secret', '/api/echo', cue(reply({ json: { via: 'mock' } })))]);
  await worker.evaluate(() => chrome.storage.local.set({ 'stubstage:off': ['http://127.0.0.1/*'] }));
  expect(await ping(page, idOf(worker), { type: 'ping' })).toEqual({ version: VERSION });
  await worker.evaluate(() => chrome.storage.local.set({ 'stubstage:off': [] }));
  expect(await ping(page, idOf(worker), { type: 'ping' })).toEqual({ version: VERSION });
});

test('AC-4: anything but the exact ping gets no reply and changes nothing', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [mock('m', '/api/echo', cue(reply({ json: { via: 'mock' } })))]);
  await expect.poll(() => page.evaluate(() => document.documentElement.getAttribute('data-stubstage-state'))).toBe('on');
  const before = await snapshot(worker);
  const id = idOf(worker);
  const bad: unknown[] = [
    { type: 'ping', x: 1 }, { type: 'log', items: [] }, { type: 'restart' }, { type: 'clearLog' }, { type: 'tick' }, { type: 'missed' }, 'ping', null, '__undefined__', 5, ['ping'], {},
    { type: 'x'.repeat(5000) }, { type: 'ping', pad: 'x'.repeat(5000) },
  ];
  for (const m of bad) expect(await ping(page, id, m), JSON.stringify(m)?.slice(0, 60)).toBe(NONE);
  // an own "__proto__" key
  expect(
    await page.evaluate(
      (i) => new Promise((done) => chrome.runtime.sendMessage(i, JSON.parse('{"type":"ping","__proto__":{"a":1}}'), (r) => (void chrome.runtime.lastError, done(r === undefined ? '__none__' : r)))),
      id,
    ),
  ).toBe(NONE);
  // connect: no messages, nothing changes
  const got = await page.evaluate(
    (i) =>
      new Promise((done) => {
        const msgs: unknown[] = [];
        const port = chrome.runtime.connect(i);
        port.onMessage.addListener((m) => msgs.push(m));
        port.onDisconnect.addListener(() => (void chrome.runtime.lastError, done(msgs)));
        port.postMessage({ type: 'ping' });
        setTimeout(() => done(msgs), 800);
      }),
    id,
  );
  expect(got).toEqual([]);
  await page.waitForTimeout(300);
  expect(await snapshot(worker)).toEqual(before);
});

test('AC-5: a page on an origin not listed cannot reach the extension', async ({ context, worker, rig }) => {
  await worker.evaluate(() => 1);
  const page = await context.newPage();
  await page.goto(rig.other + '/');
  expect(await page.evaluate(() => typeof (window as unknown as { chrome?: { runtime?: { sendMessage?: unknown } } }).chrome?.runtime?.sendMessage)).toBe('undefined');
});
