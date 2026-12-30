import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Page, type Worker } from './fixtures';
import { tripleOver } from './series';

// Issue 33: the preview of what is sent to an AI. No production entry point yet: the test build page opens it.

const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const extensionId = (worker: Worker) => new URL(worker.url()).host;
const SHOP = { pattern: 'http://shop.test/*', host: 'shop.test' };
const OTHER = { pattern: 'http://other.test/*', host: 'other.test' };
const TOKEN = 'sk-live-0123456789abcdef';

const order = {
  id: 'orders',
  name: 'Private order mock',
  enabled: true,
  match: { methods: ['GET'], url: { type: 'param', value: '/api/orders/:id?token=abc' }, headers: { authorization: { equals: `Bearer ${TOKEN}` } } },
  sequence: { pick: 'order', cues: [{ type: 'response', status: 200, headers: { 'set-cookie': 'sid=SECRETCOOKIE' }, json: { id: 7, user: { email: 'ann@shop.test', name: 'Ann' }, ref: TOKEN } }] },
};
const other = { ...order, id: 'other', match: { methods: ['POST'], url: { type: 'exact', value: '/api/users' } }, sequence: { pick: 'order', cues: [{ type: 'response', status: 201, json: { user: { email: 'b@b.test' }, ok: true } }] } };
const empty = { ...order, id: 'empty', match: { methods: ['GET'], url: { type: 'exact', value: '/api/ping' } }, sequence: { pick: 'order', cues: [{ type: 'fault', kind: 'timeout' }] } };

interface Opts {
  mock: unknown;
  site?: { pattern: string; host: string };
  fail?: 'read' | 'save' | 'hang';
  keepOpen?: boolean;
}
type Run = { confirmed: unknown[]; cancelled: number; open: boolean };

/** The test bed with an opener button, and a count of every fetch / XHR the page makes. */
async function bed(context: import('@playwright/test').BrowserContext, worker: Worker): Promise<Page> {
  await context.addInitScript({ content: AXE });
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId(worker)}/testbed.html`);
  await page.waitForFunction(() => 'stubstageAi' in globalThis);
  await page.evaluate(() => {
    const w = window as unknown as { netCalls: number };
    w.netCalls = 0;
    const f = window.fetch;
    window.fetch = (...a: Parameters<typeof fetch>) => (w.netCalls++, f(...a));
    const o = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, ...a: unknown[]) {
      w.netCalls++;
      return (o as (...x: unknown[]) => void).apply(this, a);
    } as typeof o;
  });
  return page;
}
const requests = (page: Page) => {
  const seen: string[] = [];
  page.on('request', (r) => {
    if (['fetch', 'xhr'].includes(r.resourceType())) seen.push(r.url());
  });
  return seen;
};
async function open(page: Page, o: Opts) {
  await page.evaluate((opts) => {
    document.getElementById('opener')?.remove();
    const b = document.createElement('button');
    b.id = 'opener';
    b.textContent = 'Open preview';
    b.onclick = () => void (globalThis as unknown as { stubstageAi: { open(x: unknown): Promise<void> } }).stubstageAi.open({ source: { mock: opts.mock }, site: opts.site, fail: opts.fail, keepOpen: opts.keepOpen });
    document.body.append(b);
  }, o);
  await page.getByRole('button', { name: 'Open preview' }).click();
  await expect(page.getByRole('dialog', { name: 'Check what will be sent' })).toBeVisible();
}
const run = (page: Page) => page.evaluate(() => (globalThis as unknown as { stubstageAi: { run(): Promise<Run> } }).stubstageAi.run());
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Check what will be sent' });
const payloadText = async (page: Page) => (await dialog(page).getByLabel('What will be sent').textContent())!;
const field = (page: Page, path: string) => dialog(page).getByRole('checkbox', { name: new RegExp(`^${path.replace(/[.[\]]/g, '\\$&')} `) });

async function axe(page: Page) {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const result = await page.evaluate(() =>
      (globalThis as unknown as { axe: { run(c: unknown, o: unknown): Promise<{ violations: { id: string; nodes: { html: string }[] }[] }> } }).axe.run(document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
      }),
    );
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`), scheme).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

test.describe('issue 33: the AI preview', () => {
  test('AC-11, AC-12, AC-14, AC-17, AC-18: shows the payload, updates at once, Send hands over what is shown, once; no network', async ({ context, worker }) => {
    const page = await bed(context, worker);
    const seen = requests(page);
    await open(page, { mock: order, site: SHOP });
    const d = dialog(page);
    // AC-17: modal, focus inside on open
    expect(await page.evaluate(() => document.querySelector('dialog')!.matches(':modal'))).toBe(true);
    await expect(d.getByRole('button', { name: 'Cancel' })).toBeFocused();
    // AC-11
    await expect(d.getByText('For GET /api/orders/:id')).toBeVisible();
    const text = await payloadText(page);
    expect(JSON.parse(text)).toEqual({ method: 'GET', path: '/api/orders/:id', cues: [{ type: 'response', status: 200, body: 'object', fields: { id: 'number', ref: 'string', user: 'object', 'user.email': 'string', 'user.name': 'string' } }] });
    for (const s of [TOKEN, 'SECRETCOOKIE', 'ann@shop.test', 'Private order mock', 'abc']) expect(text).not.toContain(s);
    const examples = d.getByRole('checkbox', { name: 'Also send example values from this mock' });
    await expect(examples).not.toBeChecked();
    await expect(d.getByRole('group', { name: 'Fields (names and types)' }).getByRole('checkbox')).toHaveCount(5);
    await expect(field(page, 'user.email')).toBeChecked();
    const counts = d.getByRole('status');
    await expect(counts).toContainText('3 removed (headers, cookies, tokens)');
    await expect(counts).toContainText('0 fields left out');
    await expect(counts).toContainText(/About \d+ tokens/);
    const tokens = async () => Number(/About (\d+) tokens/.exec((await counts.textContent())!)![1]);
    expect(await tokens()).toBe(Math.ceil(Buffer.byteLength(text) / 4));
    await expect(d.getByRole('button', { name: 'Send' })).toBeEnabled();
    // AC-12: examples on
    await examples.check();
    await expect.poll(() => payloadText(page)).toContain('"Ann"');
    expect(await payloadText(page)).not.toContain(TOKEN);
    await expect(counts).toContainText('4 removed (headers, cookies, tokens)');
    // AC-12: leave out a field
    const before = await tokens();
    await field(page, 'user').uncheck();
    await expect(counts).toContainText('1 field left out');
    expect(await payloadText(page)).not.toContain('user');
    expect(await tokens()).toBeLessThan(before);
    await expect(field(page, 'user.email')).toBeDisabled();
    await expect(d.getByText('Left out on shop.test')).toBeVisible();
    await field(page, 'user').check();
    await expect(counts).toContainText('0 fields left out');
    await field(page, 'user.email').uncheck();
    await expect(counts).toContainText('1 field left out');
    // AC-17: every control is a native control reached by Tab, in order
    await field(page, 'id').focus();
    const reached: string[] = [];
    for (let i = 0; i < 9; i++) {
      reached.push(await page.evaluate(() => {
        const a = document.activeElement as HTMLElement;
        return a.closest('dialog') ? `${a.tagName}:${a.getAttribute('aria-label') ?? a.textContent ?? ''}` : 'OUTSIDE';
      }));
      await page.keyboard.press('Tab');
    }
    expect(reached.map((x) => x.split(':')[0])).toEqual(['INPUT', 'INPUT', 'INPUT', 'INPUT', 'INPUT', 'INPUT', 'PRE', 'BUTTON', 'BUTTON']);
    expect(reached.slice(-2)).toEqual(['BUTTON:Cancel', 'BUTTON:Send']);
    await axe(page);
    // AC-14: Send gets exactly the text shown, once
    const shown = await payloadText(page);
    await d.getByRole('button', { name: 'Send' }).focus();
    // two clicks in a row, before the page can redraw
    await page.evaluate(() => {
      const send = [...document.querySelectorAll('dialog button')].find((b) => b.textContent === 'Send') as HTMLButtonElement;
      send.click();
      send.click();
    });
    await expect(d).toHaveCount(0);
    const r = await run(page);
    expect(r.confirmed).toEqual([JSON.parse(shown)]);
    expect(r.cancelled).toBe(0);
    await expect(page.getByRole('button', { name: 'Open preview' })).toBeFocused();
    // AC-18
    expect(seen).toEqual([]);
    expect(await page.evaluate(() => (window as unknown as { netCalls: number }).netCalls)).toBe(0);
  });

  test('AC-14: Send hands over the payload once, even when clicked again while the preview stays open', async ({ context, worker }) => {
    const page = await bed(context, worker);
    await open(page, { mock: order, site: SHOP, keepOpen: true });
    const d = dialog(page);
    await expect(d.getByRole('button', { name: 'Send' })).toBeEnabled();
    await d.getByRole('button', { name: 'Send' }).dblclick();
    await d.getByRole('button', { name: 'Send' }).click();
    await expect(d).toBeVisible();
    await expect.poll(async () => (await run(page)).confirmed.length).toBe(1);
    expect((await run(page)).confirmed).toEqual([JSON.parse(await payloadText(page))]);
  });

  test('#259 AC-3: later clicks of Cancel do not open the preview again', async ({ context, worker }) => {
    const page = await bed(context, worker);
    await open(page, { mock: order, site: SHOP });
    const opener = page.getByRole('button', { name: 'Open preview' });
    await tripleOver(page, dialog(page).getByRole('button', { name: 'Cancel' }), opener);
    await page.waitForTimeout(500);
    await expect(dialog(page)).toHaveCount(0);
    await expect(opener).toBeFocused();
    expect((await run(page)).cancelled).toBe(1);
  });

  test('AC-13: Cancel and Escape cancel in every state; Send never runs', async ({ context, worker }) => {
    const page = await bed(context, worker);
    const seen = requests(page);
    const cases: [string, Opts][] = [
      ['ready', { mock: order, site: SHOP }],
      ['loading', { mock: order, site: SHOP, fail: 'hang' }],
      ['error', { mock: order, site: SHOP, fail: 'read' }],
      ['empty', { mock: empty, site: SHOP }],
    ];
    let n = 0;
    for (const [state, o] of cases) {
      for (const how of ['button', 'escape'] as const) {
        await open(page, o);
        const d = dialog(page);
        if (state === 'loading') await expect(d.getByText('Reading the fields you left out…')).toBeVisible();
        if (state === 'error') await expect(d.getByRole('alert')).toHaveText('Could not read the fields you left out, so nothing can be sent. Cancel and try again.');
        if (state === 'empty') await expect(d.getByText('No body fields. Only the method, the path and the cue types are sent.')).toBeVisible();
        if (state !== 'ready' && state !== 'empty') await expect(d.getByRole('button', { name: 'Send' })).toBeDisabled();
        if (how === 'button') await d.getByRole('button', { name: 'Cancel' }).click();
        else await page.keyboard.press('Escape');
        await expect(d).toHaveCount(0);
        n++;
        expect((await run(page)).cancelled, `${state} ${how}`).toBe(n);
        await expect(page.getByRole('button', { name: 'Open preview' })).toBeFocused();
      }
    }
    expect((await run(page)).confirmed).toEqual([]);
    expect(seen).toEqual([]);
  });

  test('AC-15, AC-16: left out stays per site; a save that fails blocks Send; no site lasts this run only', async ({ context, worker }) => {
    const page = await bed(context, worker);
    await open(page, { mock: order, site: SHOP });
    await field(page, 'user.email').uncheck();
    await expect.poll(() => worker.evaluate(async () => (await chrome.storage.local.get('stubstage:ai-left-out'))['stubstage:ai-left-out'])).toEqual({ 'http://shop.test/*': ['user.email'] });
    await page.keyboard.press('Escape');
    // another mock on the same site: still left out
    await open(page, { mock: other, site: SHOP });
    await expect(field(page, 'user.email')).not.toBeChecked();
    expect(await payloadText(page)).not.toContain('email');
    await expect(dialog(page).getByRole('status')).toContainText('1 field left out');
    await page.keyboard.press('Escape');
    // site B: not left out
    await open(page, { mock: other, site: OTHER });
    await expect(field(page, 'user.email')).toBeChecked();
    expect(await payloadText(page)).toContain('user.email');
    await page.keyboard.press('Escape');
    // the left-out list is not in the page copy
    expect(await worker.evaluate(async () => (await chrome.storage.local.get('stubstage:live'))['stubstage:live'] as string)).not.toContain('ai-left-out');
    // a save that fails
    await open(page, { mock: order, site: SHOP, fail: 'save' });
    await field(page, 'id').uncheck();
    await expect(dialog(page).getByRole('alert')).toHaveText('Could not save the fields you left out: quota. Nothing can be sent. Cancel and try again.');
    await expect(dialog(page).getByRole('button', { name: 'Send' })).toBeDisabled();
    await dialog(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog(page)).toHaveCount(0);
    // no site: this run only, nothing stored
    await open(page, { mock: order });
    await expect(dialog(page).getByText('Stubstage cannot run on this page, so fields you leave out apply to this run only.')).toBeVisible();
    await field(page, 'id').uncheck();
    await expect(dialog(page).getByText('Left out for this run')).toBeVisible();
    await dialog(page).getByRole('button', { name: 'Send' }).click();
    expect((await run(page)).confirmed.at(-1)).not.toHaveProperty('cues.0.fields.id');
    expect(await worker.evaluate(async () => (await chrome.storage.local.get('stubstage:ai-left-out'))['stubstage:ai-left-out'])).toEqual({ 'http://shop.test/*': ['user.email'] });
  });
});
