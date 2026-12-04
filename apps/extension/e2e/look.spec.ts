import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { BrowserContext } from '@playwright/test';
import { expect, file, seed, type Page, type Worker } from './fixtures';
import { cue, mock, open, reply, test } from './rig';

// The look (gh-13-14 AC-23) and accessibility (AC-24) of what run A built: the popup, and the colors every page shares.
const require = createRequire(import.meta.url);
const AXE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const extensionId = (worker: Worker) => new URL(worker.url()).host;
const tabOf = (worker: Worker, url: string) => worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))!.id!, url);
const popupFor = async (context: BrowserContext, worker: Worker, url: string, extra = ''): Promise<Page> => {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId(worker)}/popup.html?tab=${await tabOf(worker, url)}${extra}`);
  return popup;
};

const COLORS = {
  light: { bg: '#FFFFFF', sub: '#FBF1F2', line: '#EBD9DD', ink: '#35102C', muted: '#74505F', btn: '#CF1F40', on: '#FFFFFF', cue: '#FFE27A', 'cue-ink': '#35102C', ok: '#14603F', 'ok-bg': '#DDF1E6', bad: '#A5122F', 'bad-bg': '#FBDDE1', code: '#FBF1F2' },
  dark: { bg: '#210A1B', sub: '#301127', line: '#4E2740', ink: '#FFF1EC', muted: '#CDAAB8', btn: '#FF6F85', on: '#2A0A1F', cue: '#FFE27A', 'cue-ink': '#35102C', ok: '#8FE0B5', 'ok-bg': '#163A2E', bad: '#FFA3AF', 'bad-bg': '#551428', code: '#180613' },
};
const rgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${n >> 16}, ${(n >> 8) & 255}, ${n & 255})`;
};
const resolved = (page: Page) =>
  page.evaluate((names) => {
    const out: Record<string, string> = {};
    for (const name of names) {
      const el = document.createElement('i');
      el.style.color = `var(--${name})`;
      document.body.append(el);
      out[name] = getComputedStyle(el).color;
      el.remove();
    }
    return out;
  }, Object.keys(COLORS.light));

test('AC-23: the colors are the design values in light and dark, and follow the system live', async ({ context, worker, rig }) => {
  await open(context, worker, rig, [mock('a', '/api/echo', cue(reply()))]);
  const popup = await popupFor(context, worker, rig.url + '/');
  await expect(popup.getByRole('heading', { name: 'Mocking 127.0.0.1' })).toBeVisible();
  for (const scheme of ['light', 'dark', 'light'] as const) {
    await popup.emulateMedia({ colorScheme: scheme }); // no reload: the page follows the system
    const got = await resolved(popup);
    expect(got, scheme).toEqual(Object.fromEntries(Object.entries(COLORS[scheme]).map(([k, v]) => [k, rgb(v)])));
    expect(await popup.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(rgb(COLORS[scheme].bg));
    expect(await popup.getByRole('button', { name: 'Open panel' }).evaluate((b) => [getComputedStyle(b).backgroundColor, getComputedStyle(b).color])).toEqual([rgb(COLORS[scheme].btn), rgb(COLORS[scheme].on)]);
  }
});

test('AC-23: the logo and the fonts are local files, and no request leaves the extension', async ({ context, worker, rig }) => {
  await open(context, worker, rig, [mock('a', '/api/echo', cue(reply()))]);
  const popup = await context.newPage();
  const urls: string[] = [];
  popup.on('request', (r) => void urls.push(r.url()));
  await popup.goto(`chrome-extension://${extensionId(worker)}/popup.html?tab=${await tabOf(worker, rig.url + '/')}`);
  await expect(popup.getByRole('img', { name: 'Stubstage logo' })).toBeVisible();
  await popup.evaluate(() => document.fonts.ready);
  const loaded = await popup.evaluate(() => [...document.fonts].filter((f) => f.status === 'loaded').map((f) => `${f.family} ${f.weight}`));
  expect(loaded.join()).toMatch(/Figtree/);
  expect(loaded.join()).toMatch(/Rubik/);
  expect(await popup.evaluate(() => getComputedStyle(document.querySelector('h1')!).fontFamily)).toMatch(/Rubik/);
  expect(urls.length).toBeGreaterThan(0);
  expect(urls.filter((u) => !u.startsWith(`chrome-extension://${extensionId(worker)}/`) && !u.startsWith('data:'))).toEqual([]);
});

// axe-core is added as an init script (a script tag would be refused by the extension page policy, and eval is not used).
const axe = async (page: Page, label: string) => {
  const result = await page.evaluate(() =>
    (globalThis as unknown as { axe: { run(c: unknown, o: unknown): Promise<{ violations: { id: string; nodes: { html: string }[] }[] }> } }).axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
    }),
  );
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`), label).toEqual([]);
};

test('AC-24: the popup has no WCAG 2 A or AA problem in any state, light and dark', async ({ context, worker, rig }) => {
  await context.addInitScript({ content: AXE });
  const ordered = mock('Order status', '/api/echo', { sequence: { pick: 'order', cues: [reply({ json: { n: 1 } }), reply({ json: { n: 2 } })] } });
  const page = await open(context, worker, rig, [ordered]);
  const check = async (popup: Page, label: string) => {
    for (const scheme of ['light', 'dark'] as const) {
      await popup.emulateMedia({ colorScheme: scheme });
      await axe(popup, `${label} ${scheme}`);
    }
  };
  // on, with the next cue line
  const on = await popupFor(context, worker, rig.url + '/');
  await expect(on.getByRole('heading', { name: 'Mocking 127.0.0.1' })).toBeVisible();
  await check(on, 'no answer yet');
  await page.evaluate(() => fetch('/api/echo'));
  await expect(on.getByText('Order status plays cue 2 next')).toBeVisible();
  await check(on, 'with the cue line');
  // an error that is announced
  await on.evaluate(() => {
    chrome.storage.local.set = () => Promise.reject(new Error('quota'));
  });
  await on.getByRole('button', { name: 'Turn off: 127.0.0.1' }).click();
  await expect(on.getByRole('alert')).toBeVisible();
  await check(on, 'error');
  // off
  await worker.evaluate(() => chrome.storage.local.set({ 'stubstage:off': ['http://127.0.0.1/*'] }));
  const off = await popupFor(context, worker, rig.url + '/');
  await expect(off.getByRole('heading', { name: 'Off for 127.0.0.1' })).toBeVisible();
  await check(off, 'off');
  // not allowed (the address is named, as a real popup gets it from activeTab)
  const ask = await popupFor(context, worker, rig.url + '/', `&url=${encodeURIComponent('http://not-allowed.test/')}`);
  await expect(ask.getByRole('heading', { name: 'Use Stubstage on not-allowed.test?' })).toBeVisible();
  await check(ask, 'ask');
  // a page where extensions cannot run
  const none = await popupFor(context, worker, rig.url + '/', `&url=${encodeURIComponent('chrome://extensions/')}`);
  await expect(none.getByRole('heading', { name: 'Stubstage cannot run on this page' })).toBeVisible();
  await check(none, 'cannot run');
  await expect(none.getByRole('button', { name: /Turn o/ })).toHaveCount(0);
});

test('AC-24: it works by keyboard with a visible focus, and nothing is cut off at 200% zoom', async ({ context, worker, rig }) => {
  await open(context, worker, rig, [mock('a', '/api/echo', cue(reply()))]);
  const popup = await popupFor(context, worker, rig.url + '/');
  await expect(popup.getByRole('heading', { name: 'Mocking 127.0.0.1' })).toBeVisible();
  await popup.keyboard.press('Tab');
  const first = await popup.evaluate(() => {
    const el = document.activeElement!;
    const s = getComputedStyle(el);
    return { name: el.textContent, width: s.outlineWidth, style: s.outlineStyle };
  });
  expect(first.name).toBe('Turn off');
  expect(first.style).toBe('solid');
  expect(parseFloat(first.width)).toBeGreaterThanOrEqual(2);
  await popup.keyboard.press('Tab');
  expect(await popup.evaluate(() => document.activeElement?.textContent)).toBe('Open panel');
  // Turn off with the keyboard
  await popup.keyboard.press('Shift+Tab');
  await popup.keyboard.press('Enter');
  await expect(popup.getByRole('heading', { name: 'Off for 127.0.0.1' })).toBeVisible();
  // A Chrome popup is sized from its content, up to 800 px wide. So at 200% zoom the popup grows instead of cutting
  // anything off: its content, twice as wide, must still fit in 800 px, and nothing may stick out of the page.
  // (It has a fixed width, because some browsers open the popup tiny and size it from what is inside.)
  for (const width of [800, 40]) {
    await popup.setViewportSize({ width, height: 700 });
    const over = await popup.evaluate(() => ({
      content: document.body.getBoundingClientRect().width,
      cut: [...document.querySelectorAll('button, h1, p, a')].filter((e) => e.getBoundingClientRect().right > document.body.getBoundingClientRect().right + 0.5).map((e) => e.textContent),
    }));
    expect(over.content * 2, `${width}px`).toBeLessThanOrEqual(800);
    expect(over.cut, `${width}px`).toEqual([]);
  }
});

test('AC-23: the other pages share the colors (the side panel and settings use the same file)', async ({ context, worker }) => {
  for (const name of ['sidepanel.html', 'options.html']) {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId(worker)}/${name}`);
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      const got = await resolved(page);
      expect(got.bg, `${name} ${scheme}`).toBe(rgb(COLORS[scheme].bg));
      expect(got.btn, `${name} ${scheme}`).toBe(rgb(COLORS[scheme].btn));
    }
  }
});

test('AC-24: axe finds nothing on the side panel and settings with the shared colors, light and dark', async ({ context, worker }) => {
  await context.addInitScript({ content: AXE });
  await seed(worker, file([]));
  for (const name of ['sidepanel.html', 'options.html']) {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId(worker)}/${name}`);
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await axe(page, `${name} ${scheme}`);
    }
  }
});
