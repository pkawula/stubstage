import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { BrowserContext } from '@playwright/test';
import { expect, stored, type Page, type Worker } from './fixtures';
import { open, test } from './rig';

// #27 chunk b: "Fill body" in the editor, from the kept API file (AC-11 to AC-15; AC-9 offline).
const require = createRequire(import.meta.url);
const AXE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const SHOTS = process.env.SAMPLE_SHOTS;
const API_KEY = 'stubstage:api';
const base = (worker: Worker) => worker.url().replace(/[^/]*$/, 'sidepanel.html');
const tabOf = (worker: Worker, url: string) => worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))!.id!, url);
async function panel(context: BrowserContext, worker: Worker, url: string): Promise<Page> {
  const page = await context.newPage();
  await page.setViewportSize({ width: 420, height: 920 });
  await page.goto(`${base(worker)}?tab=${await tabOf(worker, url)}`);
  return page;
}
const keep = (worker: Worker, value: unknown) => worker.evaluate(async ([k, v]) => chrome.storage.local.set({ [k as string]: v }), [API_KEY, value] as const);
type Cue = { type: string; status: number; json?: unknown; headers?: Record<string, string>; delay?: number };
type Saved = { mocks: { id: string; name: string; sequence: { cues: Cue[] } }[] };
const data = (worker: Worker) => stored(worker) as Promise<Saved>;

const ORDER = {
  type: 'object',
  required: ['id', 'status', 'total'],
  properties: {
    id: { type: 'integer', minimum: 1, maximum: 99999 },
    status: { enum: ['preparing', 'shipped', 'delivered'] },
    total: { type: 'number', minimum: 0, maximum: 1000 },
    note: { type: ['string', 'null'], maxLength: 30 },
    items: { type: 'array', maxItems: 3, items: { type: 'object', required: ['qty'], properties: { qty: { type: 'integer', minimum: 1, maximum: 9 } } } },
  },
};
const FLAT = { type: 'object', properties: { ok: { type: 'boolean' } } };
const SKU = { type: 'object', required: ['sku'], properties: { sku: { type: 'string', pattern: '^(?=A)[A-Z]{3}$' } } };
const KEPT = {
  name: 'orders-api.yaml',
  format: 'OpenAPI 3.1',
  updated: Date.now(),
  endpoints: [
    { method: 'GET', path: '/api/orders/{id}', responses: [{ status: 200, schema: ORDER }, { status: 404 }] },
    { method: 'GET', path: '/api/flat', responses: [{ status: 200, schema: FLAT }] },
    { method: 'GET', path: '/api/sku', responses: [{ status: 200, schema: SKU }] },
  ],
  notLoaded: 0,
  marks: [],
  newly: [],
};
const mk = (id: string, name: string, value: string, cues: Cue[], type = 'param') => ({ id, name, enabled: true, match: { methods: ['GET'], url: { type, value } }, sequence: { pick: 'order', cues } });
const MOCKS = [
  mk('order', 'Order', '/api/orders/:id', [{ type: 'response', status: 200, json: {}, headers: { 'x-a': '1' }, delay: 250 }, { type: 'response', status: 404, json: {} }]),
  mk('flat', 'Flat', '/api/flat', [{ type: 'response', status: 200, json: {} }], 'exact'),
  mk('sku', 'Sku', '/api/sku', [{ type: 'response', status: 200, json: {} }], 'exact'),
  mk('coupon', 'Coupon', '/api/coupon', [{ type: 'response', status: 200, json: {} }], 'exact'),
];
const editor = (p: Page) => p.getByRole('region', { name: 'Mock editor' });
const cue = (p: Page, n: number) => editor(p).getByRole('region', { name: `Cue ${n}`, exact: true });
const fillBtn = (scope: ReturnType<typeof cue>) => scope.getByRole('button', { name: 'Fill body' });
const body = (scope: ReturnType<typeof cue>) => scope.getByLabel('Body (JSON)');
const bodyOf = async (scope: ReturnType<typeof cue>) => JSON.parse(await body(scope).inputValue()) as Record<string, unknown>;
const item = (p: Page, name: string) => p.getByRole('menuitem', { name: new RegExp(`^${name}\\b`) });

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
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(420);
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.screenshot({ path: `${SHOTS}/${scheme}-${name}.png`, fullPage: true });
    await cue(page, 1).screenshot({ path: `${SHOTS}/${scheme}-${name}-cue.png` });
  }
  await page.emulateMedia({ colorScheme: 'light' });
};

test.describe('AC-11, AC-12: the button, the menu and the seed', () => {
  test('a linked cue with a schema has "Fill body ▾" with five modes and hints; the seed row and the note are below', async ({ context, worker, rig }) => {
    await context.addInitScript({ content: AXE });
    await open(context, worker, rig, MOCKS);
    await keep(worker, KEPT);
    const p = await panel(context, worker, rig.url + '/');
    await p.getByRole('button', { name: 'Open Order' }).click();
    const c1 = cue(p, 1);
    const btn = fillBtn(c1);
    await expect(btn).toHaveText('Fill body▾');
    await expect(btn).toHaveAttribute('aria-expanded', 'false');
    await expect(btn).toHaveAttribute('aria-haspopup', 'menu');
    // the 404 cue has no schema in the file: no button
    await expect(fillBtn(cue(p, 2))).toHaveCount(0);
    await btn.click();
    await expect(btn).toHaveAttribute('aria-expanded', 'true');
    const menu = c1.getByRole('menu', { name: 'Fill body' });
    await expect(menu.getByRole('menuitem')).toHaveText([/^Valid example/, /^Empty values/, /^Each enum value/, /^Smallest and largest/, /^Only required fields/]);
    const hints = [
      ['Valid example', 'Every field filled, passes the check'],
      ['Empty values', 'null where the file allows it'],
      ['Each enum value', 'One cue per status: preparing, shipped, delivered'],
      ['Smallest and largest', 'min and max numbers and lengths'],
      ['Only required fields', 'Leave out every optional field'],
    ] as const;
    for (const [name, hint] of hints) {
      await expect(item(p, name).locator('.fill-hint')).toHaveText(hint);
      await expect(item(p, name)).not.toHaveAttribute('aria-disabled', 'true');
    }
    await expect(item(p, 'Valid example')).toBeFocused();
    // seed row and note under the menu
    const seed = c1.getByLabel('Seed', { exact: true });
    await expect(seed).toHaveValue('1');
    await expect(c1.getByText('Same seed, same data. Works offline, no AI.', { exact: true })).toBeVisible();
    expect((await seed.boundingBox())!.y).toBeGreaterThan((await menu.boundingBox())!.y + (await menu.boundingBox())!.height - 1);
    await c1.getByRole('button', { name: 'New seed' }).click();
    await expect(seed).not.toHaveValue('1');
    expect(Number(await seed.inputValue())).toBeGreaterThanOrEqual(0);
    expect(Number.isInteger(Number(await seed.inputValue()))).toBe(true);
    await seed.fill('42');
    await axe(p, 'fill menu');
    await fits(p);
    await seed.fill('');
    await expect(c1.getByText('The seed must be a whole number from 0 to 4294967295', { exact: true })).toBeVisible();
    await expect(seed).toHaveAttribute('aria-invalid', 'true');
    await expect(item(p, 'Valid example')).toHaveAttribute('aria-disabled', 'true');
    await expect(item(p, 'Valid example').locator('.fill-hint')).toHaveText('Enter a seed below first');
    await seed.fill('42');
    await shot(p, 'fill-menu');
    // the seed starts at 1 each time the editor opens
    await editor(p).getByRole('button', { name: 'Back' }).click();
    await p.getByRole('button', { name: 'Open Order' }).click();
    await fillBtn(cue(p, 1)).click();
    await expect(cue(p, 1).getByLabel('Seed', { exact: true })).toHaveValue('1');
  });

  test('modes with nothing to do are aria-disabled with a reason; no file, not linked: no button', async ({ context, worker, rig }) => {
    await open(context, worker, rig, MOCKS);
    const p = await panel(context, worker, rig.url + '/');
    // no API file
    await p.getByRole('button', { name: 'Open Order' }).click();
    await expect(editor(p).getByRole('button', { name: 'Fill body' })).toHaveCount(0);
    await editor(p).getByRole('button', { name: 'Back' }).click();
    await keep(worker, KEPT);
    // not in the file
    await p.getByRole('button', { name: 'Open Coupon' }).click();
    await expect(editor(p).getByRole('button', { name: 'Fill body' })).toHaveCount(0);
    await editor(p).getByRole('button', { name: 'Back' }).click();
    // no null, no enum
    await p.getByRole('button', { name: 'Open Flat' }).click();
    await fillBtn(cue(p, 1)).click();
    await expect(item(p, 'Empty values')).toHaveAttribute('aria-disabled', 'true');
    await expect(item(p, 'Empty values')).toHaveAccessibleName(/No field in this answer can be null$/);
    await expect(item(p, 'Each enum value')).toHaveAttribute('aria-disabled', 'true');
    await expect(item(p, 'Each enum value')).toHaveAccessibleName(/No field in this answer has a list of values$/);
    await expect(item(p, 'Smallest and largest')).toHaveAttribute('aria-disabled', 'true');
    await expect(item(p, 'Smallest and largest')).toHaveAccessibleName(/No field in this answer has a min or max$/);
    // picking a disabled mode does nothing
    await item(p, 'Empty values').click({ force: true });
    await expect(p.getByRole('menu')).toBeVisible();
    await expect(editor(p).getByText('Unsaved changes')).toHaveCount(0);
    // a cue changed to a status the file has no schema for loses the button
    await cue(p, 1).getByLabel('Status', { exact: true }).fill('500');
    await expect(fillBtn(cue(p, 1))).toHaveCount(0);
  });
});

test.describe('AC-13, AC-14: picking a mode', () => {
  test('a single-body mode fills the cue as JSON; same seed, same data; Save passes the check', async ({ context, worker, rig }) => {
    await context.addInitScript({ content: AXE });
    await open(context, worker, rig, MOCKS);
    await keep(worker, KEPT);
    const p = await panel(context, worker, rig.url + '/');
    await p.getByRole('button', { name: 'Open Order' }).click();
    const c1 = cue(p, 1);
    await fillBtn(c1).click();
    await c1.getByLabel('Seed', { exact: true }).fill('42');
    await item(p, 'Valid example').click();
    await expect(p.getByRole('menu')).toHaveCount(0);
    await expect(fillBtn(c1)).toBeFocused();
    await expect(editor(p).getByText('Unsaved changes')).toBeVisible();
    await expect(c1.getByLabel('Body kind')).toHaveValue('json');
    const first = await bodyOf(c1);
    expect(Object.keys(first).sort()).toEqual(['id', 'items', 'note', 'status', 'total']);
    await shot(p, 'filled');
    // same seed, same body; another seed, another body
    await fillBtn(c1).click();
    await expect(c1.getByLabel('Seed', { exact: true })).toHaveValue('42');
    await item(p, 'Valid example').click();
    expect(await bodyOf(c1)).toEqual(first);
    await fillBtn(c1).click();
    await c1.getByLabel('Seed', { exact: true }).fill('7');
    await item(p, 'Valid example').click();
    expect(await bodyOf(c1)).not.toEqual(first);
    // the other modes
    await fillBtn(c1).click();
    await item(p, 'Empty values').click();
    expect((await bodyOf(c1)).note).toBeNull();
    await fillBtn(c1).click();
    await item(p, 'Only required fields').click();
    expect(Object.keys(await bodyOf(c1)).sort()).toEqual(['id', 'status', 'total']);
    await expect(c1.getByRole('status')).toHaveText('');
    // the JSON view has it too
    await editor(p).getByRole('button', { name: 'Edit as JSON' }).click();
    const all = JSON.parse(await editor(p).getByLabel('Mock as JSON').inputValue()) as Saved['mocks'][number];
    expect(Object.keys(all.sequence.cues[0]!.json as object).sort()).toEqual(['id', 'status', 'total']);
    await editor(p).getByRole('button', { name: 'Edit as form' }).click();
    // Save: no problems against the file, saved
    await editor(p).getByRole('button', { name: 'Save', exact: true }).click();
    await expect(editor(p).getByRole('status').filter({ hasText: /^Saved$/ })).toBeVisible();
    await expect(editor(p).locator('.check-box')).toHaveCount(0);
    const saved = (await data(worker)).mocks[0]!;
    expect(saved.sequence.cues[0]!.json).toEqual(all.sequence.cues[0]!.json);
    expect(saved.sequence.cues).toHaveLength(2);
  });

  test('multi-body modes replace the cue in place, one cue each, keeping status, headers and delay', async ({ context, worker, rig }) => {
    await open(context, worker, rig, MOCKS);
    await keep(worker, KEPT);
    const p = await panel(context, worker, rig.url + '/');
    await p.getByRole('button', { name: 'Open Order' }).click();
    await fillBtn(cue(p, 1)).click();
    await item(p, 'Each enum value').click();
    await expect(editor(p).getByRole('heading', { name: /^Cue \d$/ })).toHaveCount(4);
    for (const [n, status] of [[1, 'preparing'], [2, 'shipped'], [3, 'delivered']] as const) {
      expect((await bodyOf(cue(p, n))).status).toBe(status);
      await expect(cue(p, n).getByLabel('Status', { exact: true })).toHaveValue('200');
    }
    await expect(fillBtn(cue(p, 4))).toHaveCount(0);
    await editor(p).getByRole('button', { name: 'Save', exact: true }).click();
    await expect(editor(p).getByRole('status').filter({ hasText: /^Saved$/ })).toBeVisible();
    const cues = (await data(worker)).mocks[0]!.sequence.cues;
    expect(cues.map((c) => c.status)).toEqual([200, 200, 200, 404]);
    for (const c of cues.slice(0, 3)) {
      expect(c.headers).toEqual({ 'x-a': '1' });
      expect(c.delay).toBe(250);
    }
    // smallest and largest on cue 2: two cues in its place
    await fillBtn(cue(p, 2)).click();
    await item(p, 'Smallest and largest').click();
    await expect(editor(p).getByRole('heading', { name: /^Cue \d$/ })).toHaveCount(5);
    const lo = await bodyOf(cue(p, 2));
    const hi = await bodyOf(cue(p, 3));
    expect(lo.id).toBe(1);
    expect(hi.id).toBe(99999);
    expect((await bodyOf(cue(p, 4))).status).toBe('delivered');
    await editor(p).getByRole('button', { name: 'Save', exact: true }).click();
    await expect(editor(p).getByRole('status').filter({ hasText: /^Saved$/ })).toBeVisible();
    await expect(editor(p).locator('.check-box')).toHaveCount(0);
  });

  test('fields it cannot fill are named in a status line; the body is still filled', async ({ context, worker, rig }) => {
    await context.addInitScript({ content: AXE });
    await open(context, worker, rig, MOCKS);
    await keep(worker, KEPT);
    const p = await panel(context, worker, rig.url + '/');
    await p.getByRole('button', { name: 'Open Sku' }).click();
    const c1 = cue(p, 1);
    await fillBtn(c1).click();
    await item(p, 'Valid example').click();
    await expect(c1.getByRole('status')).toHaveText('Could not fill: sku (pattern)');
    expect(await bodyOf(c1)).toHaveProperty('sku');
    await axe(p, 'unfilled');
    await shot(p, 'unfilled');
  });

  test('the status line goes when the body is edited, and does not move to another cue', async ({ context, worker, rig }) => {
    const two = [mk('sku', 'Sku', '/api/sku', [{ type: 'response', status: 200, json: {} }, { type: 'response', status: 200, json: { sku: 'ABC' } }], 'exact')];
    await open(context, worker, rig, two);
    await keep(worker, KEPT);
    const p = await panel(context, worker, rig.url + '/');
    await p.getByRole('button', { name: 'Open Sku' }).click();
    const c1 = cue(p, 1);
    await fillBtn(c1).click();
    await item(p, 'Valid example').click();
    await expect(c1.getByRole('status')).toHaveText('Could not fill: sku (pattern)');
    // moving the cue down: cue 1 is now the other one, with no status
    await c1.getByRole('button', { name: /down/i }).click();
    await expect(cue(p, 1).getByRole('status')).toHaveText('');
    await expect(cue(p, 2).getByRole('status')).toHaveText('');
    // a body edit clears it
    await fillBtn(cue(p, 1)).click();
    await item(p, 'Valid example').click();
    await expect(cue(p, 1).getByRole('status')).toHaveText('Could not fill: sku (pattern)');
    await body(cue(p, 1)).fill('{"sku":"ABC"}');
    await expect(cue(p, 1).getByRole('status')).toHaveText('');
  });
});

test.describe('AC-15: keyboard', () => {
  test('arrows move, Enter picks, Escape closes and returns focus', async ({ context, worker, rig }) => {
    await open(context, worker, rig, MOCKS);
    await keep(worker, KEPT);
    const p = await panel(context, worker, rig.url + '/');
    await p.getByRole('button', { name: 'Open Order' }).click();
    const c1 = cue(p, 1);
    await fillBtn(c1).focus();
    await p.keyboard.press('Enter');
    await expect(item(p, 'Valid example')).toBeFocused();
    await p.keyboard.press('ArrowDown');
    await expect(item(p, 'Empty values')).toBeFocused();
    await p.keyboard.press('ArrowUp');
    await p.keyboard.press('ArrowUp');
    await expect(item(p, 'Only required fields')).toBeFocused();
    await p.keyboard.press('Home');
    await expect(item(p, 'Valid example')).toBeFocused();
    await p.keyboard.press('End');
    await expect(item(p, 'Only required fields')).toBeFocused();
    // Tab goes on to the seed; Escape there closes too
    await p.keyboard.press('Tab');
    await expect(c1.getByLabel('Seed', { exact: true })).toBeFocused();
    await p.keyboard.press('Escape');
    await expect(p.getByRole('menu')).toHaveCount(0);
    await expect(fillBtn(c1)).toBeFocused();
    await expect(fillBtn(c1)).toHaveAttribute('aria-expanded', 'false');
    // Escape in the menu
    await p.keyboard.press('Space');
    await expect(item(p, 'Valid example')).toBeFocused();
    await p.keyboard.press('Escape');
    await expect(p.getByRole('menu')).toHaveCount(0);
    await expect(fillBtn(c1)).toBeFocused();
    // Enter picks
    await p.keyboard.press('Enter');
    await p.keyboard.press('End');
    await p.keyboard.press('Enter');
    await expect(p.getByRole('menu')).toHaveCount(0);
    await expect(fillBtn(c1)).toBeFocused();
    expect(Object.keys(await bodyOf(c1)).sort()).toEqual(['id', 'status', 'total']);
  });

  test('Tab past New seed closes the menu', async ({ context, worker, rig }) => {
    await open(context, worker, rig, MOCKS);
    await keep(worker, KEPT);
    const p = await panel(context, worker, rig.url + '/');
    await p.getByRole('button', { name: 'Open Order' }).click();
    const c1 = cue(p, 1);
    await fillBtn(c1).focus();
    await p.keyboard.press('Enter');
    await expect(p.getByRole('menu')).toHaveCount(1);
    await c1.getByRole('button', { name: 'New seed' }).focus();
    await p.keyboard.press('Tab');
    await expect(p.getByRole('menu')).toHaveCount(0);
  });
});

test.describe('AC-9: offline', () => {
  test('filling works with the browser offline', async ({ context, worker, rig }) => {
    await open(context, worker, rig, MOCKS);
    await keep(worker, KEPT);
    const p = await panel(context, worker, rig.url + '/');
    await context.setOffline(true);
    try {
      await p.getByRole('button', { name: 'Open Order' }).click();
      const c1 = cue(p, 1);
      await fillBtn(c1).click();
      await item(p, 'Valid example').click();
      expect(Object.keys(await bodyOf(c1)).sort()).toEqual(['id', 'items', 'note', 'status', 'total']);
      await expect(editor(p).getByText('Unsaved changes')).toBeVisible();
    } finally {
      await context.setOffline(false);
    }
  });
});

test.describe('#92 AC-14: menu rows', () => {
  test('every row is 56 px tall in light and dark, its text inside it', async ({ context, worker, rig }) => {
    await open(context, worker, rig, MOCKS);
    await keep(worker, KEPT);
    const p = await panel(context, worker, rig.url + '/');
    for (const name of ['Order', 'Flat']) {
      await p.getByRole('button', { name: `Open ${name}` }).click();
      await fillBtn(cue(p, 1)).click();
      const items = cue(p, 1).getByRole('menu', { name: 'Fill body' }).getByRole('menuitem');
      await expect(items).toHaveCount(5);
      for (const scheme of ['light', 'dark'] as const) {
        await p.emulateMedia({ colorScheme: scheme });
        const rows = await items.evaluateAll((els) =>
          els.map((el) => {
            const box = el.getBoundingClientRect();
            const inside = [...el.children].every((c) => {
              const b = c.getBoundingClientRect();
              return b.height > 0 && b.top >= box.top - 0.5 && b.bottom <= box.bottom + 0.5 && b.right <= box.right + 0.5 && c.scrollWidth <= Math.ceil(b.width) + 1;
            });
            return { height: box.height, inside, fits: el.scrollHeight <= el.clientHeight + 1, lines: [...el.children].map((c) => Math.round(c.getBoundingClientRect().height)) };
          }),
        );
        for (const [i, r] of rows.entries()) {
          expect(Math.abs(r.height - 56), `${name} ${scheme} row ${i}: ${r.height}`).toBeLessThanOrEqual(1);
          expect(r.inside, `${name} ${scheme} row ${i} text inside`).toBe(true);
          expect(r.fits, `${name} ${scheme} row ${i} not clipped`).toBe(true);
        }
      }
      await p.emulateMedia({ colorScheme: 'light' });
      await p.keyboard.press('Escape');
      await p.getByRole('button', { name: 'Back to the list' }).click();
    }
  });
});
