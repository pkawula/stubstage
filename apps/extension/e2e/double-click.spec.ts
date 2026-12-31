import type { BrowserContext } from '@playwright/test';
import { expect, file, seed, stored, type Page, type Worker } from './fixtures';
import { cue, mock, open, reply, test, type Rig } from './rig';
import { clickAs, clickHere, doubleAt, tripleOver } from './series';
import { more, openMore, pick, unfold } from './ui';

// #263, #264: the second click of a double click presses nothing that appeared in the place of the first.
const MOCK_IDS = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6'];
const six = () => MOCK_IDS.map((id) => mock(id, `/api/${id}`, cue(reply())));
const API_KEY = 'stubstage:api';
type Saved = { mocks: { id: string; name: string; enabled: boolean }[]; scenes: { id: string; enabled: boolean }[] };
const data = async (worker: Worker) => (await stored(worker)) as Saved;
const ids = async (worker: Worker) => (await data(worker)).mocks.map((m) => m.id);
/** Time for a click that should do nothing to show what it did. */
const settle = (p: Page) => p.waitForTimeout(500);

/** The panel at 360 x 825, for a tab of an allowed page. */
async function panel(context: BrowserContext, worker: Worker, rig: Rig, mocks = six(), scenes: unknown[] = []): Promise<Page> {
  await open(context, worker, rig, []);
  await seed(worker, file(mocks, scenes));
  const tab = await worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))!.id!, rig.url);
  const p = await context.newPage();
  await p.setViewportSize({ width: 360, height: 825 });
  await p.goto(`${worker.url().replace(/[^/]*$/, 'sidepanel.html')}?tab=${tab}`);
  await expect(p.getByRole('button', { name: 'New mock' })).toBeEnabled();
  return p;
}
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true });
const item = (p: Page, name: string) => p.getByRole('menuitem', { name, exact: true });
const editor = (p: Page) => p.getByRole('region', { name: 'Mock editor' });
const ways = (p: Page) => p.getByRole('heading', { name: 'What should happen?' });
const openMock = async (p: Page, name: string) => {
  await button(p, `Open ${name}`).click();
  await expect(editor(p)).toBeVisible();
};
/** Records the messages the panel sends. */
const watchMessages = (p: Page) =>
  p.evaluate(() => {
    const w = window as unknown as { sent: string[] };
    const real = chrome.runtime.sendMessage.bind(chrome.runtime);
    w.sent = [];
    Object.defineProperty(chrome.runtime, 'sendMessage', { configurable: true, value: (m: { type: string }) => (w.sent.push(m.type), real(m)) });
  });
const sent = (p: Page) => p.evaluate(() => (window as unknown as { sent: string[] }).sent);

test('#263 AC-1: a double click on Delete in the menu of each of six rows only asks', async ({ context, worker, rig }) => {
  const p = await panel(context, worker, rig);
  for (const id of MOCK_IDS) {
    await openMore(p, `More for ${id}`);
    await doubleAt(p, item(p, 'Delete'));
    await settle(p);
    await expect(p.getByRole('dialog', { name: `Delete “${id}”?` })).toBeVisible();
    expect(await ids(worker)).toEqual(MOCK_IDS);
    await p.keyboard.press('Escape');
    await expect(p.getByRole('dialog')).toHaveCount(0);
  }
});

test('#263 AC-3: a separate click on Delete mock deletes that mock only', async ({ context, worker, rig }) => {
  const p = await panel(context, worker, rig);
  await openMore(p, 'More for m3');
  await doubleAt(p, item(p, 'Delete'));
  await clickAs(p, button(p, 'Delete mock'), 1);
  await expect.poll(() => ids(worker)).toEqual(MOCK_IDS.filter((id) => id !== 'm3'));
});

test('#263 AC-2: later clicks of the scene menu Delete leave the dialog and the scene', async ({ context, worker, rig }) => {
  const p = await panel(context, worker, rig, [], [{ id: 's', name: 'Scene', enabled: true }]);
  await openMore(p, 'More for scene Scene');
  await tripleOver(p, item(p, 'Delete'), button(p, 'Delete scene'));
  await settle(p);
  await expect(p.getByRole('dialog')).toBeVisible();
  expect((await data(worker)).scenes).toHaveLength(1);
});

test('#263 AC-2: later clicks of Remove on the kept API file leave the dialog and the file', async ({ context, worker, rig }) => {
  await worker.evaluate((k) => chrome.storage.local.set({ [k]: { name: 'orders-api.yaml', format: 'OpenAPI 3.1', updated: Date.now(), endpoints: [], notLoaded: 0, marks: [], newly: [] } }), API_KEY);
  const p = await panel(context, worker, rig);
  await tripleOver(p, button(p, 'Remove'), p.getByRole('dialog').getByRole('button', { name: 'Remove' }));
  await settle(p);
  await expect(p.getByRole('dialog', { name: 'Remove orders-api.yaml?' })).toBeVisible();
  expect(await worker.evaluate(async (k) => (await chrome.storage.local.get(k))[k], API_KEY)).toBeDefined();
});

test('#264 AC-4, AC-8: a double click on Back to the list restarts no counter; a separate click there does', async ({ context, worker, rig }) => {
  const p = await panel(context, worker, rig);
  await openMock(p, 'm1');
  await watchMessages(p);
  await doubleAt(p, button(p, 'Back to the list'));
  await settle(p);
  await expect(editor(p)).toHaveCount(0);
  expect(await sent(p)).not.toContain('restart');
  await expect(p.getByText(/from cue 1 again/i)).toHaveCount(0);
  await clickHere(p);
  await expect.poll(() => sent(p)).toContain('restart');
  await expect(p.getByText(/from cue 1 again/i)).toBeVisible();
});

test('#264 AC-4: a double click on Cancel of "What should happen?" restarts no counter', async ({ context, worker, rig }) => {
  const p = await panel(context, worker, rig);
  await button(p, 'New mock').click();
  await expect(ways(p)).toBeVisible();
  await watchMessages(p);
  // The bottom edge of Cancel, at the left, is where "Start all from cue 1" of the list shows.
  await doubleAt(p, button(p, 'Cancel'), 0.1, 0.95);
  await settle(p);
  await expect(ways(p)).toHaveCount(0);
  expect(await sent(p)).not.toContain('restart');
  await expect(p.getByText(/from cue 1 again/i)).toHaveCount(0);
});

test('#264 AC-5: a double click on Add adds one scene and opens no editor', async ({ context, worker, rig }) => {
  // One mock: nothing scrolls, so its row moves into the place of Add.
  const p = await panel(context, worker, rig, six().slice(0, 1));
  await button(p, 'Add scene').click();
  await p.getByLabel('New scene name').fill('Checkout');
  await doubleAt(p, button(p, 'Add'));
  await settle(p);
  await expect(editor(p)).toHaveCount(0);
  expect((await data(worker)).scenes).toHaveLength(1);
});

test('#264 AC-6, AC-8: a double click on New mock in an empty list opens no editor; a separate click there does', async ({ context, worker, rig }) => {
  const p = await panel(context, worker, rig, []);
  await doubleAt(p, p.locator('.empty').getByRole('button', { name: 'New mock' }));
  await settle(p);
  await expect(ways(p)).toBeVisible();
  await expect(editor(p)).toHaveCount(0);
  await clickHere(p);
  await expect(editor(p)).toBeVisible();
});

test('#264 AC-7: a double click on Show mocks after an import opens no editor', async ({ context, worker, rig }) => {
  const p = await panel(context, worker, rig);
  await p.getByRole('tab', { name: 'Import' }).click();
  const imported = file([mock('new', '/api/new', cue(reply()))]);
  await p.getByRole('region', { name: 'Import a file' }).locator('input[type=file]').setInputFiles({ name: 'mocks.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(imported)) });
  await p.getByRole('button', { name: 'Confirm import' }).click();
  await doubleAt(p, button(p, 'Show mocks'));
  await settle(p);
  await expect(button(p, 'Open m1')).toBeVisible();
  await expect(editor(p)).toHaveCount(0);
});

const paste = async (p: Page, text: string) => {
  await p.getByRole('tab', { name: 'Import' }).click();
  await button(p, 'Paste text').click();
  await p.getByLabel('File text').fill(text);
};

test('#263 AC-9: a double click on Read text with unreadable text shows the error and opens no file chooser', async ({ context, worker, rig }) => {
  const p = await panel(context, worker, rig);
  await paste(p, '{"broken":');
  let choosers = 0;
  p.on('filechooser', () => choosers++);
  // The later click goes to the button by name: the panel may move it, and React keeps its element.
  await clickAs(p, button(p, 'Read text'), 1);
  await clickAs(p, button(p, 'Choose a file instead'), 2);
  await settle(p);
  await expect(button(p, 'Choose a file instead')).toBeVisible();
  expect(choosers).toBe(0);
});

test('#263 AC-9: a double click on the first header Delete removes one header', async ({ context, worker, rig }) => {
  const headers = { 'x-a': '1', 'x-b': '2', 'x-c': '3' };
  const p = await panel(context, worker, rig, [mock('h', '/api/h', cue(reply({ headers })))]);
  await openMock(p, 'h');
  await unfold(editor(p));
  await doubleAt(p, button(p, 'Delete header 1'));
  await settle(p);
  await expect(editor(p).getByLabel(/^Header \d+ name$/)).toHaveCount(2);
  await expect(editor(p).getByLabel('Header 1 name')).toHaveValue('x-b');
});

const REMOTE = `openapi: 3.0.0
info: { title: Remote, version: '1' }
paths:
  /api/cart:
    get:
      responses:
        '200': { description: ok, content: { application/json: { schema: { $ref: 'https://remote.test/a.json#/Cart' } } } }
`;
test('#263 D-5: a later click after Load them does not press Import', async ({ context, worker, rig }) => {
  await context.route('https://remote.test/**', (r) => r.fulfill({ status: 404, body: 'no', headers: { 'access-control-allow-origin': '*' } }));
  const p = await panel(context, worker, rig, []);
  await paste(p, REMOTE);
  await button(p, 'Read text').click();
  await clickAs(p, button(p, 'Load them'), 1);
  await clickAs(p, p.getByRole('button', { name: /^Import \d endpoint/ }), 2);
  await settle(p);
  expect((await data(worker)).mocks).toEqual([]);
});

test('#263 D-5: a later click on Undo after Keep on purpose keeps the problem', async ({ context, worker, rig }) => {
  const endpoints = [{ method: 'GET', path: '/api/cart', responses: [{ status: 200, schema: { type: 'object', required: ['id'], properties: { id: { type: 'integer' } } } }] }];
  await worker.evaluate(([k, v]) => chrome.storage.local.set({ [k as string]: v }), [API_KEY, { name: 'orders-api.yaml', format: 'OpenAPI 3.1', updated: Date.now(), endpoints, notLoaded: 0, marks: [], newly: [] }] as const);
  const cart = { id: 'cart', name: 'cart', enabled: true, match: { methods: ['GET'], url: { type: 'exact', value: '/api/cart' } }, ...cue(reply({ json: {} })) };
  const p = await panel(context, worker, rig, [cart]);
  await openMock(p, 'cart');
  await clickAs(p, button(p, 'Keep on purpose'), 1);
  await clickAs(p, button(p, 'Undo'), 2);
  await settle(p);
  await expect(button(p, 'Undo')).toBeVisible();
  await expect(button(p, 'Keep on purpose')).toHaveCount(0);
});

test('#263 AC-10: a control that stays in place takes both clicks', async ({ context, worker, rig }) => {
  const scene = { id: 's', name: 'Scene', enabled: true };
  const p = await panel(context, worker, rig, [mock('a', '/api/a', { ...cue(reply()), sceneId: 's' })], [scene]);
  const revision = () => p.evaluate(async () => JSON.stringify((await chrome.storage.local.get('stubstage:data'))['stubstage:data']));
  const before = await revision();
  await doubleAt(p, p.getByRole('switch', { name: 'Scene Scene' }));
  await settle(p);
  expect(await revision()).toBe(before);
  await doubleAt(p, p.getByRole('checkbox', { name: 'Use a' }));
  await settle(p);
  expect(await revision()).toBe(before);
  await doubleAt(p, more(p, 'More for a'));
  await expect(p.getByRole('menu')).toHaveCount(0);
  await openMock(p, 'a');
  const fold = editor(p).locator('.fold-head').first();
  const expanded = await fold.getAttribute('aria-expanded');
  await doubleAt(p, fold);
  await expect(fold).toHaveAttribute('aria-expanded', expanded!);
  await unfold(editor(p));
  // The mouse goes back onto the button between the clicks: it moved down when the first one added a row.
  for (const [name, rows] of [['Add header', editor(p).getByLabel(/^Header \d+ name$/)], ['Add cue', editor(p).getByRole('region', { name: /^Cue \d+$/ })]] as const) {
    const had = await rows.count();
    await clickAs(p, button(p, name), 1);
    await clickAs(p, button(p, name), 2);
    await expect(rows).toHaveCount(had + 2);
  }
});

test('#263 AC-11: a double click on a word in a text field selects it', async ({ context, worker, rig }) => {
  const p = await panel(context, worker, rig);
  await openMock(p, 'm1');
  const name = editor(p).getByLabel('Name', { exact: true });
  await name.fill('alpha beta');
  await name.dblclick({ position: { x: 20, y: 10 } });
  expect(await name.evaluate((el: HTMLInputElement) => el.value.slice(el.selectionStart!, el.selectionEnd!).trim())).toBe('alpha');
});

test('#263 AC-12: by keyboard: Delete focuses Keep it, Escape goes back to the menu button, Enter on Delete mock deletes', async ({ context, worker, rig }) => {
  const p = await panel(context, worker, rig);
  const ask = async () => {
    await more(p, 'More for m2').focus();
    await p.keyboard.press('Enter');
    await item(p, 'Delete').focus();
    await p.keyboard.press('Enter');
    await expect(button(p, 'Keep it')).toBeFocused();
  };
  await ask();
  await p.keyboard.press('Escape');
  await expect(more(p, 'More for m2')).toBeFocused();
  await ask();
  await p.keyboard.press('Tab');
  await expect(button(p, 'Delete mock')).toBeFocused();
  await p.keyboard.press('Enter');
  await expect.poll(() => ids(worker)).toEqual(MOCK_IDS.filter((id) => id !== 'm2'));
});

test('#263 AC-12: after a dropped click focus is where one click leaves it', async ({ context, worker, rig }) => {
  const p = await panel(context, worker, rig);
  await openMore(p, 'More for m2');
  await doubleAt(p, item(p, 'Delete'));
  await expect(button(p, 'Keep it')).toBeFocused();
  await p.keyboard.press('Escape');
  await expect(more(p, 'More for m2')).toBeFocused();
  await pick(p, 'More for m2', 'Delete');
  await expect(button(p, 'Keep it')).toBeFocused();
});
