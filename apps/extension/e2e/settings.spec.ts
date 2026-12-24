import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { BrowserContext } from '@playwright/test';
import { expect, file, seed, test, type Page, type Worker } from './fixtures';
import { cue, mock, reply } from './rig';

// The settings page look (#107).
const require = createRequire(import.meta.url);
const AXE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const idOf = (worker: Worker) => new URL(worker.url()).host;
// Only the hosts in the test build's manifest can be granted this way.
const SITES = ['http://127.0.0.1/*', 'http://two.localhost/*'];

async function siteAccess(context: BrowserContext, worker: Worker) {
  const ui = await context.newPage();
  await ui.goto('chrome://extensions');
  const id = idOf(worker);
  const run = (f: string, ...args: unknown[]) => ui.evaluate(([name, a]) => (chrome as unknown as { developerPrivate: Record<string, (...x: unknown[]) => Promise<void>> }).developerPrivate[name as string]!(...(a as unknown[])), [f, args] as const);
  await run('updateExtensionConfiguration', { extensionId: id, hostAccess: 'ON_SPECIFIC_SITES' });
  return { allow: (o: string) => run('addHostPermission', id, o), remove: (o: string) => run('removeHostPermission', id, o) };
}
const grantedOrigins = (worker: Worker) => worker.evaluate(async () => (await chrome.permissions.getAll()).origins ?? []);

async function settings(context: BrowserContext, worker: Worker, sites: string[] = []) {
  const access = await siteAccess(context, worker); // the test build's own sites are required ones: this makes them optional, so none are granted
  for (const s of sites) await access.allow(s);
  await expect.poll(() => grantedOrigins(worker)).toEqual(sites);
  const page = await context.newPage();
  await page.goto(`chrome-extension://${idOf(worker)}/options.html`);
  return Object.assign(page, { access });
}
/** Chrome removes a granted required site only through its own site access controls, so the page's remove goes there. */
const viaChromeUi = (page: Page & { access: { remove(o: string): Promise<void> } }) =>
  page
    .exposeFunction('chromeRemove', (o: string) => page.access.remove(o))
    .then(() => page.evaluate(() => {
      (browser as unknown as { permissions: { remove: (p: { origins: string[] }) => Promise<boolean> } }).permissions.remove = async (p) => {
        for (const o of p.origins) await (globalThis as unknown as { chromeRemove(o: string): Promise<void> }).chromeRemove(o);
        return true;
      };
    }));
const IMPORT = JSON.stringify(file([mock('a', '/api/changed', cue(reply()))]));
const removeButtons = (page: Page) => page.locator('.sites').getByRole('button');
const focusedName = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.className ?? '');

test('AC-1, AC-6: header, two sections in order, and the empty state with no list', async ({ context, worker }) => {
  const page = await settings(context, worker);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Stubstage settings');
  await expect(page.locator('main > header').getByRole('img', { name: 'Stubstage logo' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2 })).toHaveText(['Allowed sites', 'Share mocks', 'Language']);
  const empty = page.locator('.empty');
  await expect(empty.getByRole('heading', { name: 'No sites allowed yet' })).toBeVisible();
  await expect(empty).toContainText('Open a site and turn Stubstage on from the toolbar button.');
  await expect(page.locator('ul.sites')).toHaveCount(0);
  await expect(page.locator('ul:empty')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Remove/ })).toHaveCount(0);
});

test('AC-2, AC-3, AC-4: rows, remove button, notice and focus moves', async ({ context, worker }) => {
  const page = await settings(context, worker, SITES);
  await viaChromeUi(page);
  const rows = page.locator('.sites li');
  await expect(rows).toHaveCount(2);
  expect(await page.locator('.sites').evaluate((e) => getComputedStyle(e).listStyleType)).toBe('none');
  await expect(rows.nth(0).locator('.host')).toHaveText('127.0.0.1');
  await expect(rows.nth(0).locator('.chip')).toHaveText('http');
  await expect(rows.nth(1).locator('.host')).toHaveText('two.localhost');
  const b = rows.nth(0).getByRole('button', { name: 'Remove 127.0.0.1 (http)' });
  await expect(b).toHaveText('Remove');
  await expect(b).toHaveClass(/secondary/);
  await expect(b).toHaveClass(/small/);
  const box = (await b.boundingBox())!;
  const rowBox = (await rows.nth(0).boundingBox())!;
  expect(Math.abs(rowBox.x + rowBox.width - (box.x + box.width))).toBeLessThan(2);
  const bg = (e: Element) => getComputedStyle(e).backgroundColor;
  expect(await b.evaluate(bg)).not.toBe(await page.evaluate(() => { const i = document.createElement('i'); i.style.color = 'var(--btn)'; document.body.append(i); return getComputedStyle(i).color; }));
  expect(await page.locator('.notice').filter({ hasText: 'Reload open pages' }).count()).toBe(0);

  // The first row: focus goes to the next row's button.
  await b.click();
  await expect(rows).toHaveCount(1);
  const note = page.getByRole('status').filter({ hasText: 'Reload open pages to stop mocking' });
  await expect(note).toHaveClass(/notice/);
  await expect.poll(() => focusedName(page)).toBe('Remove two.localhost (http)');
  // No rows left: the empty state.
  await page.getByRole('button', { name: 'Remove two.localhost (http)' }).click();
  await expect(page.locator('.empty')).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.activeElement?.className)).toBe('empty');
});

test('AC-4: removing the last row moves focus to the previous row', async ({ context, worker }) => {
  const page = await settings(context, worker, SITES);
  await viaChromeUi(page);
  await page.getByRole('button', { name: 'Remove two.localhost (http)' }).click();
  await expect(page.locator('.sites li')).toHaveCount(1);
  await expect.poll(() => focusedName(page)).toBe('Remove 127.0.0.1 (http)');
});

test('AC-2: wide grants show their label without a chip, in the order listGrants gives', async ({ context, worker }) => {
  const page = await settings(context, worker, SITES);
  // Chrome grants cannot be wide here, so the answer of permissions.getAll gets two wide grants; a change of grants reloads the list.
  await page.evaluate(() => {
    const p = (browser as unknown as { permissions: { getAll: () => Promise<{ origins?: string[] }> } }).permissions;
    const real = p.getAll.bind(p);
    p.getAll = async () => ({ ...(await real()), origins: [...((await real()).origins ?? []), '*://*.wide.example.org/*', '<all_urls>'] });
  });
  await page.access.remove(SITES[1]!);
  await expect(page.locator('.sites li')).toHaveCount(3);
  const rows = page.locator('.sites li');
  await expect(rows.locator('.host')).toHaveText(['All sites', '*://*.wide.example.org/*', '127.0.0.1']);
  await expect(rows.nth(0).locator('.chip')).toHaveCount(0);
  await expect(rows.nth(1).locator('.chip')).toHaveCount(0);
  await expect(rows.nth(2).locator('.chip')).toHaveText('http');
});

test('AC-5: a failed remove shows a bad alert, keeps the row and focus', async ({ context, worker }) => {
  const page = await settings(context, worker, SITES);
  await page.evaluate(() => {
    (browser as unknown as { permissions: { remove: () => Promise<boolean> } }).permissions.remove = () => Promise.reject(new Error('boom'));
  });
  const b = page.getByRole('button', { name: 'Remove two.localhost (http)' });
  await b.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.notice.bad[role=alert]')).toHaveText('two.localhost (http): boom');
  await expect(removeButtons(page)).toHaveCount(2);
  await expect(b).toBeFocused();
});

test('AC-7, AC-11: export links look like buttons, import uses DropFile, tab order and focus ring', async ({ context, worker }) => {
  await seed(worker, file([mock('a', '/api/one', cue(reply())), mock('b', '/api/two', cue(reply()))]));
  const page = await settings(context, worker, SITES);
  await expect(page.locator('p.notice').filter({ hasText: /./ }).first()).toBeVisible();
  const all = page.getByRole('link', { name: 'Export all' });
  await expect(all).toHaveAttribute('href', /^blob:/);
  await expect(all).toHaveAttribute('download', /.+/);
  const style = await all.evaluate((e) => ({ h: e.getBoundingClientRect().height, d: getComputedStyle(e).textDecorationLine }));
  expect(style.h).toBeGreaterThanOrEqual(44);
  expect(style.d).toBe('none');
  await expect(page.getByRole('button', { name: 'Choose file' })).toHaveClass(/secondary/);
  await expect(page.locator('.drop')).toBeVisible();
  await expect(page.locator('input[type=file]')).toHaveClass(/sr-only/);

  const links = await page.locator('a[download]').count();
  const expected = [...SITES.map(() => 'button.small'), ...Array(links).fill('a[download]'), 'button.secondary'];
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (const sel of expected) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate((s) => document.activeElement?.matches(s), sel), sel).toBe(true);
    const o = await page.evaluate(() => { const s = getComputedStyle(document.activeElement!); return [s.outlineStyle, parseFloat(s.outlineWidth)] as const; });
    expect(o[0]).toBe('solid');
    expect(o[1]).toBeGreaterThanOrEqual(2);
  }
  // Import preview: choices and Import/Cancel are reached next.
  const text = IMPORT;
  await page.locator('input[type=file]').setInputFiles({ name: 'a.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  // The file input itself is a button named "Import a mock file": wait for the preview's own Cancel.
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeVisible();
  await page.getByRole('button', { name: 'Choose file' }).focus();
  const order: string[] = [];
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('Tab');
    order.push(await page.evaluate(() => document.activeElement?.tagName.toLowerCase() + ':' + (document.activeElement?.textContent ?? '')));
  }
  expect(order.map((o) => o.split(':')[0])).toEqual(['select', 'button', 'button']);
  expect(order.at(-1)).toBe('button:Cancel');
  expect(order.at(-2)).toMatch(/^button:(Import|Confirm)/);
});

test('AC-8: content is at most 640px wide and centered; nothing overflows at 320px', async ({ context, worker }) => {
  const page = await settings(context, worker, SITES);
  await page.setViewportSize({ width: 1600, height: 900 });
  const m = await page.locator('main').boundingBox();
  expect(m!.width).toBeLessThanOrEqual(640);
  expect(Math.abs(m!.x - (1600 - (m!.x + m!.width)))).toBeLessThan(2);
  await page.setViewportSize({ width: 320, height: 800 });
  const over = await page.evaluate(() => ({
    page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    cut: [...document.querySelectorAll('button, h1, h2, p, a')].filter((e) => e.getBoundingClientRect().right > document.body.getBoundingClientRect().right + 0.5).map((e) => e.textContent),
  }));
  expect(over.page).toBeLessThanOrEqual(0);
  expect(over.cut).toEqual([]);
  expect(await page.evaluate(() => getComputedStyle(document.body).paddingLeft)).toBe('18px');
});

test('AC-9: fonts come from the theme', async ({ context, worker }) => {
  const page = await settings(context, worker);
  // The page draws once its language is loaded.
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const f = await page.evaluate(() => {
    const v = (n: string) => { const i = document.createElement('i'); i.style.fontFamily = `var(${n})`; document.body.append(i); const r = getComputedStyle(i).fontFamily; i.remove(); return r; };
    return { body: getComputedStyle(document.body).fontFamily, h1: getComputedStyle(document.querySelector('h1')!).fontFamily, font: v('--font'), display: v('--display') };
  });
  expect(f.body).toBe(f.font);
  expect(f.h1).toBe(f.display);
});

test('AC-10: axe finds nothing on settings empty, with sites, and with an import preview, light and dark', async ({ context, worker }) => {
  await context.addInitScript({ content: AXE });
  const run = async (page: Page, label: string) => {
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      const r = await page.evaluate(() => (globalThis as unknown as { axe: { run(): Promise<{ violations: { id: string; nodes: { html: string }[] }[] }> } }).axe.run());
      expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`), `${label} ${scheme}`).toEqual([]);
    }
  };
  await seed(worker, file([mock('a', '/api/one', cue(reply()))]));
  const empty = await settings(context, worker);
  await run(empty, 'empty');
  const page = await settings(context, worker, SITES);
  await expect(removeButtons(page)).toHaveCount(2);
  await run(page, 'sites');
  const text = IMPORT;
  await page.locator('input[type=file]').setInputFiles({ name: 'a.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  // The file input itself is a button named "Import a mock file": wait for the preview's own Cancel.
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeVisible();
  await run(page, 'preview');
});

const locale = (tag: string) => (JSON.parse(readFileSync(new URL(`../shared/text/locales/${tag}.json`, import.meta.url), 'utf8')) as { options: { donate: string; donateOpens: string } }).options;

test('#48 AC-3: a Donate link is the last item, after Language, with no heading', async ({ context, worker }) => {
  const page = await settings(context, worker);
  const link = page.getByRole('link', { name: 'Donate (opens buycoffee.to in a new tab)', exact: true });
  await expect(link).toHaveText('Donate');
  await expect(link).toHaveAttribute('href', 'https://buycoffee.to/stubstage');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(page.locator('select')).toBeVisible();
  expect(await link.evaluate((e) => e.closest('main > *') === document.querySelector('main')!.lastElementChild)).toBe(true);
  await expect(page.getByRole('heading', { level: 2 })).toHaveText(['Allowed sites', 'Share mocks', 'Language']);
});

test('#48 AC-4: the Donate link text and hint follow the language', async ({ context, worker }) => {
  const page = await settings(context, worker);
  for (const tag of ['en', 'pl', 'de', 'es', 'ja']) {
    await worker.evaluate((t) => chrome.storage.local.set({ 'stubstage:lang': t }), tag);
    const { donate, donateOpens } = locale(tag);
    await expect(page.getByRole('link', { name: `${donate} ${donateOpens}`, exact: true })).toHaveText(donate);
  }
});
