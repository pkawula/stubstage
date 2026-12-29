import type { BrowserContext, Page, Worker } from '@playwright/test';
import { expect, file, seed, stored } from './fixtures';
import { open, test, type Rig } from './rig';
import { panelFor } from './layout';

// #227: a GraphQL operation is its own mock, from a recording and from a HAR file. Needs no lab.

interface Saved { mocks: { name: string; enabled: boolean; match: { body?: unknown } }[]; scenes: unknown[] }
const saved = async (worker: Worker) => (await stored(worker)) as Saved;
const picker = (p: Page) => p.getByRole('list', { name: 'Pick requests to mock' });
const shownRows = (p: Page) => picker(p).locator('.ep-path');
const CART = 'POST /api/graphql GetCart';
const USER = 'POST /api/graphql GetUser';

/** The page calls the operations in this order, by fetch and then by XHR; gives what it got. */
const call = (page: Page, ops: (string | null)[]) =>
  page.evaluate(async (names) => {
    const out: unknown[] = [];
    for (const how of ['fetch', 'xhr']) {
      for (const operationName of names) {
        const body = JSON.stringify({ ...(operationName ? { operationName } : {}), query: 'MARK-query', variables: { a: 'MARK-variables' }, extensions: { b: 'MARK-extensions' } });
        if (how === 'fetch') out.push(await (await fetch('/api/graphql', { method: 'POST', body })).json());
        else
          out.push(
            await new Promise((done) => {
              const x = new XMLHttpRequest();
              x.open('POST', '/api/graphql');
              x.onload = () => done(JSON.parse(x.responseText));
              x.send(body);
            }),
          );
      }
    }
    return out;
  }, ops);
const twice = (...ops: (string | null)[]) => [...ops, ...ops].map((op) => ({ op }));

/** Switches every mock on, reloads the page and checks that each call gets its own answer, without the server. */
async function playsBack(worker: Worker, page: Page, rig: Rig) {
  const data = await saved(worker);
  await seed(worker, file(data.mocks.map((m) => ({ ...m, enabled: true })) as never, data.scenes as never));
  await page.reload();
  await expect.poll(async () => {
    const before = rig.hits.length;
    await call(page, ['GetCart']);
    return rig.hits.length - before;
  }).toBe(0);
  const before = rig.hits.length;
  expect(await call(page, ['GetUser', null, 'GetCart'])).toEqual(twice('GetUser', null, 'GetCart'));
  expect(await call(page, ['GetCart', 'GetUser', null])).toEqual(twice('GetCart', 'GetUser', null));
  expect(rig.hits.length).toBe(before);
}

async function opensAsGraphql(context: BrowserContext, worker: Worker, url: string) {
  const panel = await panelFor(context, worker, url);
  await panel.getByRole('button', { name: `Open ${CART}`, exact: true }).click();
  const editor = panel.getByRole('region', { name: 'Mock editor' });
  await expect(editor.getByLabel('Body match', { exact: true }).locator('option:checked')).toHaveText('GraphQL operation');
  await expect(editor.getByLabel('Operation name', { exact: true })).toHaveValue('GetCart');
  await panel.close();
}

/** AC-16, AC-17: one row per operation; the filter finds a name in any case and also still the path. */
async function filters(panel: Page) {
  await expect(shownRows(panel)).toHaveText([CART, USER, 'POST /api/graphql']);
  for (const name of [CART, USER, 'POST /api/graphql']) {
    await expect(picker(panel).getByRole('checkbox', { name, exact: true })).toHaveCount(1);
    await expect(picker(panel).getByRole('button', { name: `See the calls of ${name}`, exact: true })).toHaveCount(1);
  }
  const filter = panel.getByLabel('Filter by path');
  await filter.fill('getuser');
  await expect(shownRows(panel)).toHaveText([USER]);
  await filter.fill('GRAPHQL');
  await expect(shownRows(panel)).toHaveCount(3);
  await filter.fill('');
}

test('AC-14, AC-16, AC-17, AC-18: a recording gives a mock per operation', async ({ context, worker, rig }) => {
  test.setTimeout(90_000);
  const page = await open(context, worker, rig, []);
  const panel = await panelFor(context, worker, rig.url + '/');
  await panel.getByRole('button', { name: 'New mock' }).click();
  await panel.getByRole('button', { name: 'Record this page' }).click();
  await expect(panel.getByRole('region', { name: 'Recording' })).toBeVisible();
  // Starting may reload the tab: call until a request is caught.
  const list = panel.getByRole('list', { name: 'Requests caught so far' });
  await page.waitForLoadState();
  await expect(async () => {
    await call(page, ['GetCart', 'GetUser', null]);
    await expect(list.getByRole('listitem')).toHaveCount(3, { timeout: 2000 });
  }).toPass();
  await expect(list.locator('.ep-path')).toHaveText([CART, USER, 'POST /api/graphql']);
  await panel.getByRole('button', { name: 'Stop and pick', exact: false }).first().click();
  await filters(panel);
  // A recording starts with every row picked.
  await panel.getByRole('button', { name: 'Make 3 mocks' }).click();
  await expect.poll(async () => (await saved(worker)).mocks.map((m) => m.name)).toEqual([CART, USER, 'POST /api/graphql']);
  expect((await saved(worker)).mocks.map((m) => m.match.body)).toEqual([{ json: { operationName: 'GetCart' } }, { json: { operationName: 'GetUser' } }, undefined]);
  expect(JSON.stringify(await saved(worker))).not.toContain('MARK');
  await panel.close();
  await playsBack(worker, page, rig);
  await opensAsGraphql(context, worker, rig.url + '/');
});

test('AC-17, AC-18: a HAR import gives a mock per operation', async ({ context, worker, rig }) => {
  test.setTimeout(90_000);
  const page = await open(context, worker, rig, []);
  const entry = (operationName: string | null, at: number) => ({
    startedDateTime: new Date(Date.UTC(2026, 11, 1, 10, 0, at)).toISOString(),
    request: { method: 'POST', url: `${rig.url}/api/graphql`, headers: [], postData: { mimeType: 'application/json', text: JSON.stringify({ ...(operationName ? { operationName } : {}), query: 'MARK-query' }) } },
    response: { status: 200, statusText: 'OK', headers: [], content: { size: 20, mimeType: 'application/json', text: JSON.stringify({ op: operationName }) } },
  });
  // The plain call comes first: its mock must still not answer the operations.
  const har = JSON.stringify({ log: { version: '1.2', creator: { name: 'WebInspector', version: '1' }, entries: [entry(null, 1), entry('GetCart', 2), entry('GetUser', 3)] } });
  const panel = await panelFor(context, worker, rig.url + '/');
  await panel.getByRole('tab', { name: 'Import' }).click();
  await panel.getByLabel('Import a file (.har, .json, .yaml, .yml)').setInputFiles({ name: 'g.har', mimeType: 'application/json', buffer: Buffer.from(har) });
  await expect(shownRows(panel)).toHaveText(['POST /api/graphql', CART, USER]);
  await panel.getByLabel('Filter by path').fill('getcart');
  await expect(shownRows(panel)).toHaveText([CART]);
  await panel.getByLabel('Filter by path').fill('');
  await panel.getByRole('button', { name: 'Select all', exact: true }).click();
  await panel.getByRole('button', { name: 'Import 3 requests' }).click();
  await expect.poll(async () => (await saved(worker)).mocks.map((m) => m.name)).toEqual([CART, USER, 'POST /api/graphql']);
  expect(JSON.stringify(await saved(worker))).not.toContain('MARK');
  await panel.close();
  await playsBack(worker, page, rig);
});
