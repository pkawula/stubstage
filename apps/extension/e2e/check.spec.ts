import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { BrowserContext } from '@playwright/test';
import { expect, stored, type Page, type Worker } from './fixtures';
import { open, test } from './rig';
import { clickAs, dblclickLeft, tripleOver, watchWrites } from './series';
import { pick, savedNote, unsaved } from './ui';

// #26 chunk b: mocks checked against the kept API file, in the panel (AC-10 to AC-17).
const require = createRequire(import.meta.url);
const AXE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const API_KEY = 'stubstage:api';
const base = (worker: Worker) => worker.url().replace(/[^/]*$/, 'sidepanel.html');
const tabOf = (worker: Worker, url: string) => worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))!.id!, url);
async function panel(context: BrowserContext, worker: Worker, url: string): Promise<Page> {
  const page = await context.newPage();
  await page.setViewportSize({ width: 420, height: 920 });
  await page.goto(`${base(worker)}?tab=${await tabOf(worker, url)}`);
  return page;
}
type Kept = { name: string; format: string; updated: number; endpoints: { method: string; path: string }[]; notLoaded: number; marks: { mock: string; status: number; field: string }[]; newly: string[] };
const keptOf = (worker: Worker) => worker.evaluate(async (k) => (await chrome.storage.local.get(k))[k], API_KEY) as Promise<Kept | undefined>;
const keep = (worker: Worker, value: unknown) => worker.evaluate(async ([k, v]) => chrome.storage.local.set({ [k as string]: v }), [API_KEY, value] as const);
type Saved = { mocks: { id: string; name: string; sequence: { cues: { status: number; json?: unknown }[] } }[] };
const data = (worker: Worker) => stored(worker) as Promise<Saved>;

const ORDER = { type: 'object', properties: { id: { type: 'integer' }, status: { enum: ['preparing', 'shipped', 'delivered'] }, total: { type: 'number' } } };
const KEPT = (over: Partial<Kept> = {}) => ({
  name: 'orders-api.yaml',
  format: 'OpenAPI 3.1',
  updated: Date.now(),
  endpoints: [
    { method: 'GET', path: '/api/orders/{id}', responses: [{ status: 200, schema: ORDER, example: { id: 1, status: 'shipped', total: 5 } }] },
    { method: 'GET', path: '/api/cart', responses: [{ status: 200, schema: { type: 'object' } }] },
  ],
  notLoaded: 0,
  marks: [],
  newly: [],
  ...over,
});
const API = (statuses = 'preparing, shipped, delivered', cart = '{ type: object }') => `openapi: 3.1.0
info: { title: Orders, version: '1' }
paths:
  /api/orders/{id}:
    get:
      responses:
        '200':
          description: ok
          content:
            application/json:
              schema:
                type: object
                properties:
                  id: { type: integer }
                  status: { enum: [${statuses}] }
                  total: { type: number }
              example: { id: 1, status: shipped, total: 5 }
  /api/cart:
    get:
      responses:
        '200': { description: ok, content: { application/json: { schema: ${cart} } } }
`;
const REMOTE = `openapi: 3.0.0
info: { title: Remote, version: '1' }
paths:
  /api/cart:
    get:
      responses:
        '200': { description: ok, content: { application/json: { schema: { $ref: 'https://remote.test/a.json#/Cart' } } } }
`;
const mk = (id: string, name: string, method: string, type: string, value: string, json: unknown) => ({
  id,
  name,
  enabled: true,
  match: { methods: [method], url: { type, value } },
  sequence: { pick: 'order', cues: [{ type: 'response', status: 200, json }] },
});
const MOCKS = [
  mk('order', 'Order status', 'GET', 'param', '/api/orders/:id', { id: 1042, status: 'lost', total: '49.90' }),
  mk('cart', 'Empty cart', 'GET', 'exact', '/api/cart', {}),
  mk('coupon', 'Old coupon', 'POST', 'exact', '/api/coupon', {}),
  { ...mk('loose', 'Anything', 'GET', 'contains', '/api', {}), match: { url: { type: 'contains', value: '/api' } } },
];
const row = (p: Page, name: string) => p.locator('li.mock').filter({ has: p.getByRole('button', { name: `Open ${name}`, exact: true }) });
const card = (p: Page) => p.getByRole('region', { name: /^API file: / });
const editor = (p: Page) => p.getByRole('region', { name: 'Mock editor' });
const CHIPS = /^(Doesn't match|On purpose|Not in API file)$/;
const NOTE = '“On purpose” mocks are not flagged, but keep their label so you remember they differ from the real API.';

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
  await page.emulateMedia({ colorScheme: 'light' });
};
/** Nothing sticks out of the 420 px panel. */
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(420);

test.describe('AC-10: the import keeps the file', () => {
  test('the empty Import screen says it, the checkbox is on above the footer, and 0 endpoints keeps the file only', async ({ context, worker, rig }) => {
    await context.addInitScript({ content: AXE });
    await open(context, worker, rig, MOCKS);
    const p = await panel(context, worker, rig.url + '/');
    await p.getByRole('tab', { name: 'Import' }).click();
    await expect(p.getByText('JSON or YAML. Pick endpoints, then check mocks against it', { exact: true })).toBeVisible();
    await p.getByLabel('Import a file (.har, .json, .yaml, .yml)').setInputFiles({ name: 'orders-api.yaml', mimeType: 'text/yaml', buffer: Buffer.from(API()) });
    const check = p.getByRole('checkbox', { name: 'Check my mocks against this file' });
    await expect(check).toBeChecked();
    const foot = p.locator('.sheet-foot');
    expect((await check.boundingBox())!.y).toBeLessThan((await foot.boundingBox())!.y);
    await axe(p, 'picker');
    await fits(p);
    await p.getByRole('button', { name: 'Select none', exact: true }).click();
    const keepOnly = p.getByRole('button', { name: 'Keep file for checks' });
    await expect(keepOnly).toBeEnabled();
    await keepOnly.click();
    await expect(p.getByRole('status').filter({ hasText: 'Mocks are now checked against orders-api.yaml.' })).toBeVisible();
    const kept = (await keptOf(worker))!;
    expect(kept).toMatchObject({ name: 'orders-api.yaml', format: 'OpenAPI 3.1', notLoaded: 0, marks: [], newly: [] });
    expect(kept.endpoints.map((e) => `${e.method} ${e.path}`)).toEqual(['GET /api/orders/{id}', 'GET /api/cart']);
    expect(JSON.stringify(kept)).not.toContain('openapi: 3.1.0');
    expect((await data(worker)).mocks).toHaveLength(MOCKS.length);
    // the list shows the card and the labels at once
    await p.getByRole('tab', { name: 'Mocks' }).click();
    await expect(card(p)).toContainText('API file: orders-api.yaml');
  });

  test('importing endpoints with it on replaces the kept file; with it off nothing is kept', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    await keep(worker, KEPT({ name: 'old.yaml' }));
    const p = await panel(context, worker, rig.url + '/');
    await p.getByRole('tab', { name: 'Import' }).click();
    const input = p.getByLabel('Import a file (.har, .json, .yaml, .yml)');
    await input.setInputFiles({ name: 'new.yaml', mimeType: 'text/yaml', buffer: Buffer.from(API()) });
    await p.getByRole('button', { name: 'Import 2 endpoints' }).click();
    await expect(p.getByRole('status').filter({ hasText: '2 mocks added' })).toContainText('Mocks are now checked against new.yaml.');
    expect((await keptOf(worker))!.name).toBe('new.yaml');
    await input.setInputFiles({ name: 'third.yaml', mimeType: 'text/yaml', buffer: Buffer.from(API()) });
    await p.getByRole('checkbox', { name: 'Check my mocks against this file' }).uncheck();
    await expect(p.getByRole('button', { name: 'Import 2 endpoints' })).toBeEnabled();
    await p.getByRole('button', { name: 'Select none', exact: true }).click();
    await expect(p.getByRole('button', { name: 'Import 0 endpoints' })).toBeDisabled();
    await p.getByRole('button', { name: 'Select all', exact: true }).click();
    await p.getByRole('button', { name: 'Import 2 endpoints' }).click();
    await expect(p.getByRole('status').filter({ hasText: '2 mocks added' })).not.toContainText('checked against');
    expect((await keptOf(worker))!.name).toBe('new.yaml');
  });
});

test.describe('AC-11, AC-12: the card and the labels', () => {
  test('no API file: no card, no labels', async ({ context, worker, rig }) => {
    await open(context, worker, rig, MOCKS);
    const p = await panel(context, worker, rig.url + '/');
    await expect(row(p, 'Order status')).toBeVisible();
    await expect(card(p)).toHaveCount(0);
    await expect(p.locator('.chip', { hasText: CHIPS })).toHaveCount(0);
  });

  test('the card counts the mocks that no longer match; one label per row; the note shows with "On purpose"', async ({ context, worker, rig }) => {
    await context.addInitScript({ content: AXE });
    await open(context, worker, rig, MOCKS);
    await keep(worker, KEPT({ updated: Date.now() - 2 * 60_000 }));
    const p = await panel(context, worker, rig.url + '/');
    await expect(card(p)).toContainText('API file: orders-api.yaml');
    await expect(card(p)).toContainText('Updated 2 minutes ago. 1 mock no longer matches it.');
    await expect(card(p).getByText('Changed', { exact: true })).toHaveCount(0);
    await expect(card(p).getByRole('button', { name: 'Replace file' })).toBeVisible();
    await expect(card(p).getByRole('button', { name: 'Remove' })).toBeVisible();
    await expect(row(p, 'Order status').locator('.chip', { hasText: CHIPS })).toHaveText(["Doesn't match"]);
    await expect(row(p, 'Empty cart').locator('.chip', { hasText: CHIPS })).toHaveCount(0);
    await expect(row(p, 'Old coupon').locator('.chip', { hasText: CHIPS })).toHaveText(['Not in API file']);
    await expect(row(p, 'Anything').locator('.chip', { hasText: CHIPS })).toHaveCount(0);
    await expect(p.getByText(NOTE)).toHaveCount(0);
    await axe(p, 'list');
    await fits(p);
    // both problems kept on purpose
    await keep(worker, KEPT({ marks: [{ mock: 'order', status: 200, field: 'status' }, { mock: 'order', status: 200, field: 'total' }] }));
    await expect(row(p, 'Order status').locator('.chip', { hasText: CHIPS })).toHaveText(['On purpose']);
    await expect(p.getByText(NOTE)).toBeVisible();
    await expect(card(p)).toContainText('Updated just now. All checked mocks match it.');
    // "Changed" while the last replace made a mock stop matching
    await keep(worker, KEPT({ newly: ['order'] }));
    await expect(card(p).getByText('Changed', { exact: true })).toBeVisible();
    await axe(p, 'list changed');
  });
});

test.describe('AC-13, AC-14: the editor', () => {
  test('Save with problems: the box names each field; Cancel keeps the draft; a fix and a mark, then Save', async ({ context, worker, rig }) => {
    await context.addInitScript({ content: AXE });
    await open(context, worker, rig, MOCKS);
    await keep(worker, KEPT());
    const p = await panel(context, worker, rig.url + '/');
    await p.getByRole('button', { name: 'Open Order status' }).click();
    const e = editor(p);
    // opened with problems: the box shows, without Cancel / Save anyway
    const opened = e.getByRole('group', { name: 'Checked against orders-api.yaml' });
    await expect(opened).toContainText('2 problems');
    await expect(opened.getByRole('button', { name: 'Save anyway' })).toHaveCount(0);
    await e.getByLabel('Name', { exact: true }).fill('Order status 2');
    await e.getByRole('button', { name: 'Save', exact: true }).click();
    const box = e.getByRole('alert');
    await expect(box).toContainText('Checked against orders-api.yaml');
    await expect(box).toContainText('2 problems');
    await expect(box.locator('.check-item')).toHaveText([/^status must be one of preparing, shipped, delivered\s*This mock sends “lost”\. The real API never does\./, /^total must be a number\s*This mock sends text: "49\.90"\./]);
    await expect(box.locator('.check-field')).toHaveText(['status', 'total']);
    await expect(box).toBeFocused();
    await axe(p, 'editor box');
    await fits(p);
    // nothing was saved
    expect((await data(worker)).mocks[0]!.name).toBe('Order status');
    await box.getByRole('button', { name: 'Cancel' }).click();
    await expect(e.getByRole('alert')).toHaveCount(0);
    await expect(e.getByLabel('Name', { exact: true })).toHaveValue('Order status 2');
    await expect(e.getByRole('button', { name: 'Save', exact: true })).toBeFocused();
    // again, then fix total and keep status on purpose
    await e.getByRole('button', { name: 'Save', exact: true }).click();
    await box.getByRole('button', { name: 'Use 49.9' }).click();
    await expect(box).toContainText('1 problem');
    await expect(box.locator('.check-item')).toHaveCount(1);
    await box.getByRole('button', { name: 'Keep on purpose' }).click();
    await expect(box).toContainText('Kept on purpose');
    await expect(box.getByRole('button', { name: 'Keep on purpose' })).toHaveCount(0);
    await box.getByRole('button', { name: 'Undo' }).click();
    await expect(box.getByRole('button', { name: 'Keep on purpose' })).toBeVisible();
    // marks are kept with the mock on save only
    await box.getByRole('button', { name: 'Keep on purpose' }).click();
    expect((await keptOf(worker))!.marks).toEqual([]);
    await expect(box).toContainText('No problems left');
    await axe(p, 'editor box kept');
    await box.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(savedNote(p)).toBeVisible();
    const saved = (await data(worker)).mocks[0]!;
    expect(saved.name).toBe('Order status 2');
    expect(saved.sequence.cues[0]!.json).toEqual({ id: 1042, status: 'lost', total: 49.9 });
    expect((await keptOf(worker))!.marks).toEqual([{ mock: 'order', status: 200, field: 'status' }]);
    await e.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(row(p, 'Order status 2').locator('.chip', { hasText: CHIPS })).toHaveText(['On purpose']);
  });

  test('Save anyway saves as it is; an enum fix uses the example; a mock with no problems saves as today', async ({ context, worker, rig }) => {
    await open(context, worker, rig, MOCKS);
    await keep(worker, KEPT());
    const p = await panel(context, worker, rig.url + '/');
    await p.getByRole('button', { name: 'Open Order status' }).click();
    const e = editor(p);
    await e.getByRole('button', { name: 'Save', exact: true }).click();
    const box = e.getByRole('alert');
    await box.getByRole('button', { name: 'Use “shipped”' }).click();
    await expect(box.locator('.check-item')).toHaveCount(1);
    await box.getByRole('button', { name: 'Save anyway' }).click();
    await expect(e.getByRole('alert')).toHaveCount(0);
    await expect(e.getByRole('group', { name: 'Checked against orders-api.yaml' })).toContainText('1 problem');
    expect((await data(worker)).mocks[0]!.sequence.cues[0]!.json).toEqual({ id: 1042, status: 'shipped', total: '49.90' });
    expect((await keptOf(worker))!.marks).toEqual([]);
    await e.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(row(p, 'Order status').locator('.chip', { hasText: CHIPS })).toHaveText(["Doesn't match"]);
    // a mock with no problems: no box, saved
    await p.getByRole('button', { name: 'Open Empty cart' }).click();
    await e.getByLabel('Name', { exact: true }).fill('Cart');
    await e.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(savedNote(p)).toContainText('Saved “Cart”');
    await expect(e.locator('.check-box')).toHaveCount(0);
    expect((await data(worker)).mocks[1]!.name).toBe('Cart');
  });
});

test.describe('AC-13, AC-14: the editor, with Save and confirm and Back', () => {
  test('"Save and confirm" runs the check like Save; Save anyway there also confirms', async ({ context, worker, rig }) => {
    const away = { ...MOCKS[0]!, request: { replaceUrl: { find: 'orders', with: 'o' } } };
    await open(context, worker, rig, [away]);
    await keep(worker, KEPT());
    const p = await panel(context, worker, rig.url + '/');
    await p.getByRole('button', { name: 'Open Order status' }).click();
    const e = editor(p);
    await e.getByLabel('Name', { exact: true }).fill('Order status 2');
    await e.getByRole('button', { name: 'Save and confirm an unknown site for mock Order status 2' }).click();
    const box = e.getByRole('alert');
    await expect(box).toContainText('2 problems');
    await expect(box).toBeFocused();
    expect((await data(worker)).mocks[0]!.name).toBe('Order status');
    await box.getByRole('button', { name: 'Save anyway' }).click();
    await expect(e.getByRole('alert')).toHaveCount(0);
    await expect(e.getByRole('group', { name: 'Checked against orders-api.yaml' })).toContainText('2 problems');
    expect((await data(worker)).mocks[0]!.name).toBe('Order status 2');
    const confirmed = await worker.evaluate(async () => (await chrome.storage.local.get('stubstage:confirmed'))['stubstage:confirmed']);
    expect(confirmed).toEqual([expect.stringMatching(/^order\|unknown:/)]);
  });

  test('a "Keep on purpose" not saved yet is an unsaved change: Back asks', async ({ context, worker, rig }) => {
    await open(context, worker, rig, MOCKS);
    await keep(worker, KEPT());
    const p = await panel(context, worker, rig.url + '/');
    await p.getByRole('button', { name: 'Open Order status' }).click();
    const e = editor(p);
    const opened = e.getByRole('group', { name: 'Checked against orders-api.yaml' });
    await opened.getByRole('button', { name: 'Keep on purpose' }).first().click();
    await expect(unsaved(p)).toBeVisible();
    await e.getByRole('button', { name: 'Back', exact: true }).click();
    const leave = p.getByRole('dialog', { name: 'Leave with unsaved changes?' });
    await expect(leave).toBeVisible();
    await leave.getByRole('button', { name: 'Discard' }).click();
    await expect(editor(p)).toHaveCount(0);
    expect((await keptOf(worker))!.marks).toEqual([]);
    // kept, then undone: nothing left unsaved, Back leaves at once
    await p.getByRole('button', { name: 'Open Order status' }).click();
    await opened.getByRole('button', { name: 'Keep on purpose' }).first().click();
    await opened.getByRole('button', { name: 'Undo' }).click();
    await expect(unsaved(p)).toBeHidden();
    await e.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(p.getByRole('dialog')).toHaveCount(0);
    await expect(editor(p)).toHaveCount(0);
  });
});

test.describe('AC-15, AC-16, AC-17: replace, remove, delete, storage', () => {
  test('Replace file opens a picker; a changed file updates the labels, keeps marks and shows "Changed"', async ({ context, worker, rig }) => {
    await open(context, worker, rig, MOCKS);
    await keep(worker, KEPT({ marks: [{ mock: 'order', status: 200, field: 'status' }] }));
    const p = await panel(context, worker, rig.url + '/');
    await expect(card(p)).toContainText('1 mock no longer matches it.');
    const chooser = p.waitForEvent('filechooser');
    await card(p).getByRole('button', { name: 'Replace file' }).click();
    // the cart now needs items: "Empty cart" stops matching
    await (await chooser).setFiles({ name: 'orders-v2.yaml', mimeType: 'text/yaml', buffer: Buffer.from(API(undefined, '{ type: object, required: [items] }')) });
    await expect(card(p)).toContainText('API file: orders-v2.yaml');
    await expect(card(p)).toContainText('2 mocks no longer match it.');
    await expect(card(p).getByText('Changed', { exact: true })).toBeVisible();
    await expect(row(p, 'Empty cart').locator('.chip', { hasText: CHIPS })).toHaveText(["Doesn't match"]);
    const kept = (await keptOf(worker))!;
    expect(kept.marks).toEqual([{ mock: 'order', status: 200, field: 'status' }]);
    expect(kept.newly).toEqual(['cart']);
    // remote parts are not loaded
    const chooser2 = p.waitForEvent('filechooser');
    await card(p).getByRole('button', { name: 'Replace file' }).click();
    await (await chooser2).setFiles({ name: 'remote.yaml', mimeType: 'text/yaml', buffer: Buffer.from(REMOTE) });
    await expect(card(p)).toContainText('1 part on another site was not loaded, so it is not checked.');
  });

  test('an unreadable file shows the import error and keeps the old file; full storage keeps it too', async ({ context, worker, rig }) => {
    await open(context, worker, rig, MOCKS);
    await keep(worker, KEPT());
    const p = await panel(context, worker, rig.url + '/');
    const input = p.getByLabel('Replace the API file (.json, .yaml, .yml)');
    await input.setInputFiles({ name: 'broken.yaml', mimeType: 'text/yaml', buffer: Buffer.from('openapi: 3.0.0\ninfo:\n  title: Broken\npaths:\n  /orders:\n\t  get:\n      responses: {}\n') });
    await expect(p.getByRole('alert')).toContainText('Line 6, column 1 is not valid YAML');
    expect((await keptOf(worker))!.name).toBe('orders-api.yaml');
    await expect(card(p)).toContainText('API file: orders-api.yaml');
    await p.evaluate(() => {
      chrome.storage.local.set = () => Promise.reject(new Error('QUOTA_BYTES quota exceeded'));
    });
    await input.setInputFiles({ name: 'new.yaml', mimeType: 'text/yaml', buffer: Buffer.from(API()) });
    await expect(p.getByRole('alert')).toHaveText('Storage is full. Delete some mocks and try again.');
    expect((await keptOf(worker))!.name).toBe('orders-api.yaml');
  });

  test('Remove asks first, then deletes the file and marks; mocks stay', async ({ context, worker, rig }) => {
    await open(context, worker, rig, MOCKS);
    await keep(worker, KEPT({ marks: [{ mock: 'order', status: 200, field: 'status' }] }));
    const p = await panel(context, worker, rig.url + '/');
    const before = await data(worker);
    await card(p).getByRole('button', { name: 'Remove' }).click();
    const dialog = p.getByRole('dialog', { name: 'Remove orders-api.yaml?' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(card(p)).toBeVisible();
    await card(p).getByRole('button', { name: 'Remove' }).click();
    await p.keyboard.press('Tab');
    await p.keyboard.press('Enter');
    await expect(card(p)).toHaveCount(0);
    await expect(p.locator('.chip', { hasText: CHIPS })).toHaveCount(0);
    await expect(p.getByRole('heading', { name: 'Mocks', level: 2 })).toBeFocused();
    expect(await keptOf(worker)).toBeUndefined();
    expect(await data(worker)).toEqual(before);
  });

  test('deleting a mock drops its marks', async ({ context, worker, rig }) => {
    await open(context, worker, rig, MOCKS);
    await keep(worker, KEPT({ marks: [{ mock: 'order', status: 200, field: 'status' }, { mock: 'cart', status: 200, field: 'x' }] }));
    const p = await panel(context, worker, rig.url + '/');
    await pick(p, 'More for Order status', 'Delete');
    await p.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await expect(row(p, 'Order status')).toHaveCount(0);
    expect((await keptOf(worker))!.marks).toEqual([{ mock: 'cart', status: 200, field: 'x' }]);
  });

  test('the card works by keyboard', async ({ context, worker, rig }) => {
    await open(context, worker, rig, MOCKS);
    await keep(worker, KEPT());
    const p = await panel(context, worker, rig.url + '/');
    await card(p).getByRole('button', { name: 'Replace file' }).focus();
    await p.keyboard.press('Tab');
    await expect(card(p).getByRole('button', { name: 'Remove' })).toBeFocused();
    await p.keyboard.press('Enter');
    await expect(p.getByRole('dialog', { name: 'Remove orders-api.yaml?' })).toBeVisible();
    await p.keyboard.press('Escape');
    await expect(card(p).getByRole('button', { name: 'Remove' })).toBeFocused();
  });
});

test.describe('issue 260: a double click on Save', () => {
  const DATA = 'stubstage:data';
  const away = { ...MOCKS[0]!, request: { replaceUrl: { find: 'orders', with: 'o' } } };
  const saveButton = (p: Page) => editor(p).getByRole('button', { name: 'Save', exact: true });
  const confirmButton = (p: Page) => editor(p).getByRole('button', { name: /^Save and confirm/ });
  const box = (p: Page) => editor(p).getByRole('alert');
  const anyway = (p: Page) => box(p).getByRole('button', { name: 'Save anyway' });
  const opened = (p: Page) => editor(p).getByRole('group', { name: 'Checked against orders-api.yaml' });
  const feedback = (p: Page) => p.getByRole('heading', { name: 'Send feedback' });
  const confirmed = (worker: Worker) => worker.evaluate(async () => (await chrome.storage.local.get('stubstage:confirmed'))['stubstage:confirmed']);
  const nameOf = async (worker: Worker) => (await data(worker)).mocks[0]!.name;
  /** Time for a click that should do nothing to show what it did. */
  const settle = (p: Page) => p.waitForTimeout(500);
  /** The mock "Order status" open with a changed name, checked against the kept file. */
  const renamed = async (context: BrowserContext, worker: Worker, rig: Parameters<typeof open>[2], mock: unknown = MOCKS[0]) => {
    await open(context, worker, rig, [mock] as typeof MOCKS);
    await keep(worker, KEPT());
    const p = await panel(context, worker, rig.url + '/');
    await p.getByRole('button', { name: 'Open Order status' }).click();
    await editor(p).getByLabel('Name', { exact: true }).fill('Order status 2');
    await expect(opened(p)).toBeVisible();
    return p;
  };
  const stopped = async (p: Page, worker: Worker) => {
    await expect(anyway(p)).toBeVisible();
    await settle(p);
    await expect(box(p)).toBeFocused();
    await expect(feedback(p)).toHaveCount(0);
    expect(await nameOf(worker)).toBe('Order status');
  };

  test('#260 AC-2: a double click on the left of Save shows the box, saves nothing and opens nothing', async ({ context, worker, rig }) => {
    const p = await renamed(context, worker, rig);
    await dblclickLeft(saveButton(p));
    await stopped(p, worker);
  });

  test('#260 AC-2: later clicks of Save over Save anyway do not press it', async ({ context, worker, rig }) => {
    const p = await renamed(context, worker, rig);
    await tripleOver(p, saveButton(p), anyway(p));
    await stopped(p, worker);
  });

  test('#260 AC-3: later clicks of Save and confirm over Save anyway save and confirm nothing', async ({ context, worker, rig }) => {
    const p = await renamed(context, worker, rig, away);
    await clickAs(p, confirmButton(p), 1);
    await clickAs(p, anyway(p), 2, 3);
    await stopped(p, worker);
    expect(await confirmed(worker)).toBeUndefined();
  });

  for (const clicks of ['click', 'dblclick'] as const) {
    test(`#260 AC-4: a separate click on Save anyway saves at once after a ${clicks} on Save`, async ({ context, worker, rig }) => {
      const p = await renamed(context, worker, rig);
      await saveButton(p)[clicks]();
      await clickAs(p, anyway(p), 1);
      await expect.poll(() => nameOf(worker)).toBe('Order status 2');
    });
  }

  for (const key of ['Enter', 'Space']) {
    test(`#260 AC-4: ${key} on Save and then on Save anyway saves`, async ({ context, worker, rig }) => {
      const p = await renamed(context, worker, rig);
      await saveButton(p).press(key);
      await anyway(p).press(key);
      await expect.poll(() => nameOf(worker)).toBe('Order status 2');
    });
  }

  for (const kept of [false, true]) {
    const which = kept ? '"Save" with every problem kept on purpose' : '"Save anyway"';
    const boxOpen = async (context: BrowserContext, worker: Worker, rig: Parameters<typeof open>[2]) => {
      const p = await renamed(context, worker, rig);
      await saveButton(p).click();
      await expect(anyway(p)).toBeVisible();
      if (kept) for (const left of [1, 0]) {
        await box(p).getByRole('button', { name: 'Keep on purpose' }).first().click();
        await expect(box(p).getByRole('button', { name: 'Keep on purpose' })).toHaveCount(left);
      }
      return { p, button: kept ? box(p).getByRole('button', { name: 'Save', exact: true }) : anyway(p) };
    };
    const once = async (p: Page, worker: Worker, writes: { count(): Promise<number> }) => {
      await settle(p);
      await expect(editor(p)).toBeVisible();
      await expect(box(p)).toHaveCount(0);
      await expect(p.getByRole('dialog')).toHaveCount(0);
      await expect(feedback(p)).toHaveCount(0);
      expect(await nameOf(worker)).toBe('Order status 2');
      expect(await writes.count()).toBe(1);
    };

    test(`#260 AC-7: a double click on ${which} saves once`, async ({ context, worker, rig }) => {
      const { p, button } = await boxOpen(context, worker, rig);
      const writes = await watchWrites(p, DATA);
      await button.dblclick();
      await expect(opened(p)).toBeVisible();
      await once(p, worker, writes);
    });

    test(`#260 AC-7: later clicks of ${which} do not press the Save or Back that comes back`, async ({ context, worker, rig }) => {
      const { p, button } = await boxOpen(context, worker, rig);
      const writes = await watchWrites(p, DATA);
      await clickAs(p, button, 1);
      await expect(opened(p)).toBeVisible();
      await clickAs(p, saveButton(p), 2);
      await clickAs(p, editor(p).getByRole('button', { name: 'Back', exact: true }), 3);
      await once(p, worker, writes);
    });
  }

  test('#260 AC-8: while Save and confirm runs, a separate click on Save writes nothing', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [away]);
    const p = await panel(context, worker, rig.url + '/');
    await p.getByRole('button', { name: 'Open Order status' }).click();
    await editor(p).getByLabel('Name', { exact: true }).fill('Order status 2');
    const writes = await watchWrites(p, DATA, true);
    await clickAs(p, confirmButton(p), 1);
    await clickAs(p, saveButton(p), 1);
    await settle(p);
    await writes.release();
    await expect.poll(() => nameOf(worker)).toBe('Order status 2');
    await settle(p);
    await expect(p.getByRole('alert').filter({ hasText: 'Not saved' })).toHaveCount(0);
    expect(await writes.count()).toBe(1);
  });
});
