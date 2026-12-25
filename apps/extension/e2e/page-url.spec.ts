import type { BrowserContext, Frame, Page } from '@playwright/test';
import { expect, file, seed, stored, type Worker } from './fixtures';
import { test, type Rig } from './rig';
import { editorMenu } from './ui';

// #150: mocks made from Record and a HAR file work only on the site they came from (AC-6, AC-7, AC-8). Sites A (127.0.0.1) and B (two.localhost) are both allowed.
const BODY = 'RECORDED-BODY-7731';
const panelUrl = (worker: Worker) => worker.url().replace(/[^/]*$/, 'sidepanel.html');
const tabOf = (worker: Worker, url: string) => worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))!.id!, url);
type Saved = { mocks: { id: string; name: string; enabled: boolean; match: { pageUrl?: { type: string; value: string }; url?: { value: string } }; sequence: { cues: Record<string, unknown>[] } }[] };
const saved = async (worker: Worker) => (await stored(worker)) as Saved;
const echo = (page: Page | Frame, url: string) => page.evaluate(async (u) => (await (await fetch(u)).json()) as { via: string }, url);

async function panelFor(context: BrowserContext, worker: Worker, url: string) {
  const panel = await context.newPage();
  await panel.goto(`${panelUrl(worker)}?tab=${await tabOf(worker, url)}`);
  await expect(panel.getByRole('switch')).toBeVisible();
  return panel;
}
/** One frame per site records the mocks it receives (what a hostile page could see). */
const recorder = (target: Page) =>
  target.evaluate(() => {
    const w = window as unknown as { got: string[] };
    w.got = [];
    const parse = JSON.parse;
    JSON.parse = function (text: string, r?: never) {
      w.got.push(String(text));
      return parse(text, r);
    } as typeof JSON.parse;
  });
const got = (target: Page) => target.evaluate(() => (window as unknown as { got: string[] }).got.join('\n'));

/** The mocks made, switched on and with a body that tells them from the real answer; the pages get them live. */
async function switchOn(worker: Worker) {
  const data = await saved(worker);
  expect(data.mocks).toHaveLength(1);
  const mocks = data.mocks.map((m) => ({ ...m, enabled: true, sequence: { pick: 'order', cues: [{ type: 'response', status: 200, json: { via: BODY } }] } }));
  await seed(worker, { ...data, mocks });
}
/** Both sites open with their recorders; the mock is on; A gets the mock's body, B the real answer and no copy of the mock. */
async function expectOnlyA(context: BrowserContext, worker: Worker, rig: Rig, a: Page) {
  const b = await context.newPage();
  await b.goto(rig.two + '/');
  await Promise.all([recorder(a), recorder(b)]);
  await switchOn(worker);
  await expect.poll(() => got(a)).toContain(BODY);
  await expect.poll(async () => (await echo(a, rig.url + '/api/echo')).via).toBe(BODY);
  // B has had the same live change: wait until it surely did, then look.
  await b.waitForTimeout(500);
  expect((await echo(b, rig.two + '/api/echo')).via).toBe('real');
  const copy = await got(b);
  for (const hidden of [BODY, 'GET /api/echo']) expect(copy, hidden).not.toContain(hidden);
}

test.describe('AC-6, AC-8: Record', () => {
  test('mocks made from a recording on A work on A only; the pick screen says where; the page URL is editable', async ({ context, worker, rig }) => {
    await seed(worker, file([]));
    const a = await context.newPage();
    await a.goto(rig.url + '/');
    const panel = await panelFor(context, worker, rig.url + '/');
    await panel.getByRole('button', { name: 'New mock' }).click();
    await panel.getByRole('button', { name: 'Record this page' }).click();
    const caught = panel.getByRole('list', { name: 'Requests caught so far' });
    await expect(panel.getByRole('region', { name: 'Recording' })).toBeVisible();
    // Starting may still reload the tab: call until the call is caught.
    await expect
      .poll(async () => {
        await a.evaluate(() => fetch('/api/echo').then((r) => r.text())).catch(() => {});
        return caught.getByRole('listitem').count();
      })
      .toBe(1);
    await panel.getByRole('button', { name: 'Stop and pick', exact: true }).click();
    await expect(panel.getByText('Mocks will work on pages of 127.0.0.1.')).toBeVisible();
    await panel.getByRole('button', { name: 'Make 1 mock' }).click();
    await expect.poll(async () => (await saved(worker))?.mocks?.length).toBe(1);
    expect((await saved(worker)).mocks[0]!.match).toMatchObject({ url: { value: '/api/echo' }, pageUrl: { type: 'wildcard', value: 'http://127.0.0.1*' } });

    // The mock editor shows the page URL, and it can be cleared.
    await panel.getByRole('button', { name: 'Open GET /api/echo' }).click();
    const editor = panel.getByRole('region', { name: 'Mock editor' });
    await editorMenu(panel, 'Edit as JSON');
    const box = editor.getByLabel('Mock as JSON');
    expect(JSON.parse(await box.inputValue()).match.pageUrl).toEqual({ type: 'wildcard', value: 'http://127.0.0.1*' });
    const edited = JSON.parse(await box.inputValue());
    delete edited.match.pageUrl;
    await box.fill(JSON.stringify(edited, null, 2));
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect.poll(async () => (await saved(worker)).mocks[0]!.match.pageUrl).toBeUndefined();

    // Put the site page URL back and look at the two sites.
    const data = await saved(worker);
    await seed(worker, { ...data, mocks: data.mocks.map((m) => ({ ...m, match: { ...m.match, pageUrl: { type: 'wildcard', value: 'http://127.0.0.1*' } } })) });
    await expectOnlyA(context, worker, rig, a);
  });
});

test.describe('AC-7, AC-8: HAR import', () => {
  const entry = (url: string) => ({
    startedDateTime: new Date(Date.UTC(2026, 11, 1, 10, 0, 1)).toISOString(),
    request: { method: 'GET', url, httpVersion: 'HTTP/1.1', headers: [], cookies: [], queryString: [], headersSize: -1, bodySize: 0 },
    response: { status: 200, statusText: 'OK', httpVersion: 'HTTP/1.1', headers: [], cookies: [], content: { size: 10, mimeType: 'application/json', text: '{"via":"har"}' }, redirectURL: '', headersSize: -1, bodySize: -1 },
    cache: {},
    timings: { send: 0, wait: 1, receive: 0 },
    time: 1,
  });
  const har = (rig: Rig) => JSON.stringify({ log: { version: '1.2', creator: { name: 'WebInspector', version: '1' }, pages: [{ id: 'p', title: rig.url + '/' }], entries: [entry(rig.url + '/api/echo')] } });

  test('mocks made from a HAR file on A work on A only; the pick screen says where', async ({ context, worker, rig }) => {
    await seed(worker, file([]));
    const a = await context.newPage();
    await a.goto(rig.url + '/');
    const panel = await panelFor(context, worker, rig.url + '/');
    await panel.getByRole('tab', { name: 'Import' }).click();
    const s = panel.getByRole('region', { name: 'Import a file' });
    await s.getByLabel('Import a file (.har, .json, .yaml, .yml)').setInputFiles({ name: 'site.har', mimeType: 'application/json', buffer: Buffer.from(har(rig)) });
    await expect(s.getByText('Mocks will work on pages of 127.0.0.1.')).toBeVisible();
    await s.getByRole('checkbox', { name: 'GET /api/echo', exact: true }).check();
    await s.getByRole('button', { name: 'Import 1 request', exact: true }).click();
    await expect.poll(async () => (await saved(worker))?.mocks?.length).toBe(1);
    expect((await saved(worker)).mocks[0]!.match.pageUrl).toEqual({ type: 'wildcard', value: 'http://127.0.0.1*' });
    await expectOnlyA(context, worker, rig, a);
  });
});
