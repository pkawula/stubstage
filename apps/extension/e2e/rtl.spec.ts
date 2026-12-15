import type { Page } from '@playwright/test';
import { expect } from './fixtures';
import { mock, open, test } from './rig';
import { base, clipping, CLIPS_ON_PURPOSE, HAR, htmlDir, htmlLang, importInput, m, panelFor, panelTab, popupFor, setLang, settingsPage, speak, stream, tabOf, WITHIN } from './layout';

// gh-58d2: the direction of the page, and the mirrored layout (pseudo-locale ar-XB, dev and test builds only).
test.setTimeout(90_000);

const box = (page: Page, selector: string, nth = 0) =>
  page.locator(selector).nth(nth).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width };
  });
const style = (page: Page, selector: string, props: string[], nth = 0) =>
  page.locator(selector).nth(nth).evaluate((el, ps) => {
    const css = getComputedStyle(el);
    return Object.fromEntries(ps.map((p) => [p, css.getPropertyValue(p)]));
  }, props);
const centre = (b: { left: number; right: number }) => (b.left + b.right) / 2;

test.describe('AC-6, AC-13: the direction of the page', () => {
  test('English is ltr; ar-XB is rtl on every open page within 1 s, no reload, and the unsaved draft stays', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a')]);
    const popup = await popupFor(context, worker, rig.url + '/');
    const panel = await panelFor(context, worker, rig.url + '/');
    const settings = await settingsPage(context, worker);
    const pages = [popup, panel, settings];
    await expect(panel.getByRole('button', { name: 'Open a' })).toBeVisible();
    for (const p of pages) {
      expect(await htmlDir(p)).toBe('ltr');
      expect(await p.evaluate(() => document.documentElement.outerHTML.slice(0, 40))).toContain('dir="ltr"');
    }
    // an unsaved draft
    await panel.getByRole('button', { name: 'New mock' }).first().click();
    await panel.getByRole('menuitem', { name: 'Stream an answer' }).click();
    let address = panel.getByLabel('Address', { exact: true });
    await address.fill('/api/draft-text');
    const id = await address.evaluate((el) => el.id);
    address = panel.locator(`#${id}`);
    const reloads = await panel.evaluate(() => performance.getEntriesByType('navigation').length);
    await setLang(worker, 'ar-XB');
    for (const p of pages) {
      await expect.poll(() => htmlLang(p), WITHIN).toBe('ar-XB');
      await expect.poll(() => htmlDir(p), WITHIN).toBe('rtl');
    }
    await expect(address).toHaveValue('/api/draft-text');
    expect(await panel.evaluate(() => getComputedStyle(document.body).direction)).toBe('rtl');
    expect(await panel.evaluate(() => performance.getEntriesByType('navigation').length)).toBe(reloads);
    await setLang(worker, 'en-XL');
    for (const p of pages) await expect.poll(() => htmlDir(p), WITHIN).toBe('ltr');
    await setLang(worker, 'ar-XB');
    for (const p of pages) await expect.poll(() => htmlDir(p), WITHIN).toBe('rtl');
    await setLang(worker, 'auto');
    for (const p of pages) {
      await expect.poll(() => htmlDir(p), WITHIN).toBe('ltr');
      await expect.poll(() => htmlLang(p), WITHIN).toBe('en');
    }
    await expect(address).toHaveValue('/api/draft-text');
  });

  test('a popup opened with ar-XB stored has dir=rtl on its first painted frame (nothing is drawn before it)', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a')]);
    await setLang(worker, 'ar-XB');
    const popup = await context.newPage();
    await popup.addInitScript(() => {
      const seen: string[] = [];
      (window as unknown as { seen: string[] }).seen = seen;
      new MutationObserver(() => {
        const root = document.getElementById('root');
        if (root && root.childElementCount > 0) seen.push(`${document.documentElement.dir}/${document.documentElement.lang}`);
      }).observe(document, { childList: true, subtree: true });
    });
    await popup.goto(`${base(worker)}popup.html?tab=${await tabOf(worker, rig.url + '/')}`);
    await expect(popup.getByRole('heading', { level: 1 })).toContainText('127.0.0.1');
    const seen = await popup.evaluate(() => (window as unknown as { seen: string[] }).seen);
    expect(seen.length).toBeGreaterThan(0);
    expect([...new Set(seen)]).toEqual(['rtl/ar-XB']);
  });
});

test.describe('AC-7: ar-XB mirrors the layout at 320 px, English does not', () => {
  test('the Mocks tab: row head, header switch, select, timeline', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('Order status'), stream('Live prices')]);
    const p = await panelFor(context, worker, rig.url + '/');
    await p.setViewportSize({ width: 320, height: 900 });
    await expect(p.getByRole('button', { name: 'Open Order status' })).toBeVisible();
    const head = async () => {
      const title = await box(p, '.mock-top .grow');
      const chips = await box(p, '.mock-top .chips');
      const knob = await box(p, '.switch.on .knob');
      const track = await box(p, '.switch.on .track');
      return { titleFirst: centre(title) > centre(chips), knobAtEnd: centre(knob) > centre(track) };
    };
    expect(await head()).toEqual({ titleFirst: false, knobAtEnd: true }); // LTR: title on the left, chips on the right; knob "on" on the right
    await speak(worker, p, 'ar-XB');
    expect(await head()).toEqual({ titleFirst: true, knobAtEnd: false });

    // the editor: a select and the timeline of a stream
    await speak(worker, p, 'en');
    await p.getByRole('button', { name: 'Open Live prices' }).click();
    await expect(p.getByRole('list', { name: 'Timeline' })).toBeVisible();
    const select = () => style(p, 'select', ['padding-left', 'padding-right', 'background-position']);
    const when = async () => {
      const w = await box(p, 'li.step .when');
      const what = await box(p, 'li.step .what');
      const css = await style(p, 'li.step .when', ['border-left-style', 'border-right-style', 'border-left-width', 'border-right-width']);
      return { whenFirst: centre(w) < centre(what), css };
    };
    const ltrSelect = await select();
    expect(parseFloat(ltrSelect['padding-right']!)).toBeGreaterThanOrEqual(32);
    expect(ltrSelect['background-position']).toMatch(/^calc\(100% - 12px\)/);
    expect(await when()).toEqual({ whenFirst: true, css: { 'border-left-style': 'none', 'border-right-style': 'dashed', 'border-left-width': '0px', 'border-right-width': '2px' } });
    await speak(worker, p, 'ar-XB');
    const rtlSelect = await select();
    expect(parseFloat(rtlSelect['padding-left']!)).toBeGreaterThanOrEqual(32);
    expect(parseFloat(rtlSelect['padding-right']!)).toBeLessThan(20);
    expect(rtlSelect['background-position']).toMatch(/^12px/);
    const mirrored = await when();
    expect(mirrored.whenFirst).toBe(false);
    expect(mirrored.css).toEqual({ 'border-left-style': 'dashed', 'border-right-style': 'none', 'border-left-width': '2px', 'border-right-width': '0px' });
    // the chevron of the select is drawn at the left edge: its box and its padding both say so
    const sel = await box(p, 'select');
    const text = await p.locator('select').first().evaluate((el) => el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft));
    expect(text).toBeGreaterThan(sel.left + 30);
  });

  test('the Log tab: row text starts on the right, the notes border is on the right', async ({ context, worker, rig }) => {
    const live = mock('live', '/api/live', { sequence: { pick: 'order', cues: [{ type: 'stream', kind: 'fetch', format: 'sse', steps: [{ do: 'send', text: 'a' }, { do: 'send', text: 'b' }], end: 'close' }] } });
    const page = await open(context, worker, rig, [live]);
    const p = await panelFor(context, worker, rig.url + '/');
    await p.setViewportSize({ width: 320, height: 900 });
    await panelTab(p, 'Log').click();
    await page.evaluate(async () => {
      await (await fetch('/api/live')).text();
    });
    await expect(p.locator('button.logrow')).toHaveCount(1, { timeout: 10_000 });
    await expect(p.locator('.log .notes')).toBeVisible({ timeout: 10_000 });
    const rowStart = async () => {
      const row = await box(p, 'button.logrow');
      const first = await box(p, 'button.logrow > *');
      return { startsRight: first.right > row.right - 40, startsLeft: first.left < row.left + 40 };
    };
    expect(await rowStart()).toMatchObject({ startsLeft: true });
    expect(await style(p, '.log .notes', ['border-left-width', 'border-right-width'])).toEqual({ 'border-left-width': '2px', 'border-right-width': '0px' });
    await speak(worker, p, 'ar-XB');
    expect(await rowStart()).toMatchObject({ startsRight: true, startsLeft: false });
    expect(await style(p, '.log .notes', ['border-left-width', 'border-right-width'])).toEqual({ 'border-left-width': '0px', 'border-right-width': '2px' });
  });

  test('the Import tab: open button and chevron, chips', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a')]);
    const p = await panelFor(context, worker, rig.url + '/');
    await p.setViewportSize({ width: 320, height: 900 });
    await panelTab(p, 'Import').click();
    await importInput(p).setInputFiles({ name: 'checkout.har', mimeType: 'application/json', buffer: Buffer.from(HAR) });
    await expect(p.locator('.har-row')).toHaveCount(3);
    const row = async () => {
      const r = await box(p, '.har-row');
      const open = await box(p, '.har-row [data-open]');
      const chips = await box(p, '.har-row .ep-chips');
      const ep = await box(p, '.har-row .ep');
      return { openAtEnd: centre(open) > centre(r), chipsAtEnd: centre(chips) > centre(ep), chevron: (await style(p, '.har-row svg.chev', ['transform']))['transform'] };
    };
    expect(await row()).toEqual({ openAtEnd: true, chipsAtEnd: true, chevron: 'none' });
    await speak(worker, p, 'ar-XB');
    expect(await row()).toEqual({ openAtEnd: false, chipsAtEnd: false, chevron: 'matrix(-1, 0, 0, 1, 0, 0)' });
  });
});

test.describe('AC-9: code-like content keeps its own direction in ar-XB', () => {
  test('a log URL, the excerpt, a HAR row path, the back button, code fields', async ({ context, worker, rig }) => {
    const echo = mock('echo', '/api/echo', { sequence: { pick: 'order', cues: [{ type: 'response', status: 200, json: { a: 1 } }] } });
    const page = await open(context, worker, rig, [echo]);
    const p = await panelFor(context, worker, rig.url + '/');
    await p.setViewportSize({ width: 320, height: 900 });
    await speak(worker, p, 'ar-XB');
    const dir = (selector: string, nth = 0) => p.locator(selector).nth(nth).evaluate((el) => getComputedStyle(el).direction);
    // a log row URL
    await panelTab(p, 'Log').click();
    await page.evaluate(() => fetch('/api/echo').then((r) => r.text()));
    await expect(p.locator('button.logrow .mono').first()).toBeVisible({ timeout: 10_000 });
    expect(await dir('button.logrow .mono')).toBe('ltr');
    expect(await dir('button.logrow')).toBe('rtl');
    // the import: a HAR row, the back button, the file name in the sentence
    await panelTab(p, 'Import').click();
    await importInput(p).setInputFiles({ name: 'checkout.har', mimeType: 'application/json', buffer: Buffer.from(HAR) });
    await expect(p.locator('.har-row')).toHaveCount(3);
    expect(await dir('.har-row .ep-path')).toBe('ltr');
    expect(await p.locator('.har-row .ep-path').first().textContent()).toMatch(/^(GET|POST) \//);
    await p.locator('.har-row [data-open]').first().click();
    const back = p.locator('button.back');
    await expect(back).toBeVisible();
    expect(await back.textContent()).toContain('⁨checkout.har⁩');
    expect(await dir('h3.har-title')).toBe('ltr');
    expect(await dir('.har-cue .what.mono')).toBe('ltr');
    await back.click();
    // a file with a broken line: the excerpt keeps its numbers on the left of the text
    await p.getByRole('button', { name: /\S/ }).filter({ has: p.locator('svg') }).first().isVisible();
    await importInput(p).setInputFiles({ name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{\n  "a": 1,\n  "b": ,\n  "c": 3\n}') });
    await expect(p.locator('.excerpt')).toBeVisible();
    expect(await dir('.excerpt')).toBe('ltr');
    const n = await box(p, '.excerpt .ex-n');
    const t = await box(p, '.excerpt .ex-text');
    expect(n.right).toBeLessThanOrEqual(t.left + 1);
    // code fields in the editor
    await speak(worker, p, 'en');
    await panelTab(p, 'Mocks').click();
    await p.locator('button[data-open]').first().click();
    await expect(p.getByRole('region', { name: 'Mock editor' })).toBeVisible();
    for (const field of await p.locator('textarea.box, input[type=text]').all()) {
      const name = await field.evaluate((el) => `${el.tagName} ${el.id}`);
      const attr = await field.getAttribute('dir');
      expect(['ltr', 'auto'], name).toContain(attr);
    }
    await expect(p.locator('input[dir=auto]')).toHaveCount(1); // the mock name
    expect(await p.getByLabel('Address', { exact: true }).getAttribute('dir')).toBe('ltr');
    expect(await p.getByLabel('Name', { exact: true }).getAttribute('dir')).toBe('auto');
  });
});

test.describe('AC-10: the arrow keys of the tab list follow the reading direction', () => {
  test('ar-XB: ArrowLeft is next, ArrowRight is previous; English is unchanged; focus order is visual order', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a')]);
    const p = await panelFor(context, worker, rig.url + '/');
    const tab = (name: string) => p.getByRole('tab', { name });
    await expect(tab('Mocks')).toBeVisible();
    await tab('Mocks').focus();
    await p.keyboard.press('ArrowRight');
    await expect(tab('Log')).toBeFocused();
    await p.keyboard.press('ArrowLeft');
    await expect(tab('Mocks')).toBeFocused();
    await speak(worker, p, 'ar-XB');
    const names = await p.getByRole('tab').allTextContents();
    expect(names).toHaveLength(4);
    await p.getByRole('tab').nth(0).focus();
    await p.keyboard.press('ArrowLeft');
    await expect(p.getByRole('tab').nth(1)).toBeFocused();
    await expect(p.getByRole('tab').nth(1)).toHaveAttribute('aria-selected', 'true');
    await p.keyboard.press('ArrowLeft');
    await expect(p.getByRole('tab').nth(2)).toBeFocused();
    await p.keyboard.press('ArrowRight');
    await expect(p.getByRole('tab').nth(1)).toBeFocused();
    await p.keyboard.press('ArrowRight');
    await p.keyboard.press('ArrowRight'); // wraps to the last
    await expect(p.getByRole('tab').nth(3)).toBeFocused();
    // the next tab in the DOM is the next one to the left: no `order` and no `row-reverse` to make it so
    const xs = await p.getByRole('tab').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().left));
    expect([...xs].sort((a, b) => b - a)).toEqual(xs);
    for (const [label, page] of [['panel', p], ['popup', await popupFor(context, worker, rig.url + '/')], ['settings', await settingsPage(context, worker)]] as const) {
      await speak(worker, page, 'ar-XB');
      await page.waitForTimeout(100);
      const hacks = await page.evaluate(() =>
        [...document.querySelectorAll('*')].filter((e) => { const c = getComputedStyle(e); return c.order !== '0' || c.flexDirection.endsWith('reverse'); }).map((e) => e.tagName + '.' + e.className),
      );
      expect(hacks, label).toEqual([]);
    }
  });
});

test('the detector of clipped text catches a cut-off word and lets the allowlisted ones through', async ({ context, worker }) => {
  const p = await settingsPage(context, worker);
  await expect(p.getByRole('heading', { level: 2, name: 'Language' })).toBeVisible();
  expect(await clipping(p)).toEqual([]);
  await p.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', '<p id="cut" style="width:30px;overflow:hidden;white-space:nowrap">Averyveryverylongword</p><p class="sr-only">hidden for screen readers</p>');
  });
  const found = await clipping(p);
  expect(found).toHaveLength(1);
  expect(found[0]).toContain('Averyvery');
  expect(CLIPS_ON_PURPOSE.map((c) => c.selector).join()).toContain('.sr-only');
});
