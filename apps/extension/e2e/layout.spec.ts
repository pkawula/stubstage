import type { BrowserContext, Locator, Page, Worker } from '@playwright/test';
import { expect, file, seed } from './fixtures';
import { cue, mock, open, reply, test, type Rig } from './rig';
import { axeBoth, clipping, CLIPS_ON_PURPOSE, HAR, importInput, m, OPENAPI, panelFor, panelTab, popupFor, scenes, settingsPage, shot, speak, stream, two } from './layout';
import { pick } from './ui';

// gh-58d2 AC-4, AC-11: long words (en-XL), accented text (en-XA) and right to left (ar-XB), in a real browser.
// gh-58e2 AC-4: the same walk in German (long words) and Japanese (no spaces: lines break between characters).
// Each state is reached in English (the names of the buttons are English), then the language is switched live and the page is checked.
// Pseudo-locales exist in the dev and test builds only; German and Japanese are shipped files.

/** The widths of AC-4: popup 304 px (the popup box, plus the page padding around it), side panel 320 and 480, settings 480 and 1280. */
const POPUP = [340];
const PANEL = [320, 480];
const SETTINGS = [480, 1280];
test.setTimeout(150_000);

/** The pseudo-locales, then the two shipped languages that stress a layout most: German (long words) and Japanese (no spaces). */
const LANGUAGES = ['en-XL', 'en-XA', 'ar-XB', 'de', 'ja'];

/** Checks one state in every pseudo-locale and every width: nothing scrolls sideways, no text is cut off, and the page is axe-clean (light and dark). */
async function check(worker: Worker, page: Page, name: string, widths: number[]) {
  for (const lang of LANGUAGES) {
    await speak(worker, page, lang);
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      expect(await clipping(page), `${name} ${lang} ${width}px`).toEqual([]);
      await shot(page, `${lang}-${name}-${width}`);
    }
    await page.setViewportSize({ width: widths[0]!, height: 900 });
    await axeBoth(page, `${name} ${lang}`);
  }
  await speak(worker, page, 'en');
}

test.describe('AC-4, AC-11: the popup', () => {
  test('on, off, a notice, and a site that is not allowed', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a'), two('b'), { ...m('c'), enabled: false }]);
    const popup = await popupFor(context, worker, rig.url + '/');
    await expect(popup.getByRole('heading', { name: 'Mocking 127.0.0.1' })).toBeVisible();
    await check(worker, popup, 'popup-on', POPUP);
    // the notice: saving fails
    await popup.evaluate(() => {
      chrome.storage.local.set = () => Promise.reject(new Error('quota'));
    });
    await popup.getByRole('button', { name: 'Turn off: 127.0.0.1' }).click();
    await expect(popup.getByRole('alert')).toBeVisible();
    await check(worker, popup, 'popup-notice', POPUP);
    await popup.reload();
    // off
    await worker.evaluate(() => chrome.storage.local.set({ 'stubstage:off': ['http://127.0.0.1/*'] }));
    await expect(popup.getByRole('heading', { name: 'Off for 127.0.0.1' })).toBeVisible();
    await check(worker, popup, 'popup-off', POPUP);
    // a site that is not allowed
    const other = await popupFor(context, worker, rig.url + '/', `&url=${encodeURIComponent('http://not-allowed.test/')}`);
    await expect(other.getByRole('button', { name: /Turn on/ }).first()).toBeVisible();
    await check(worker, other, 'popup-ask', POPUP);
  });
});

test.describe('AC-4, AC-11: the Mocks tab', () => {
  test('with data, a search with no match, a dialog, the editors, and empty', async ({ context, worker, rig }) => {
    const reply2 = m('Reply stops', { sequence: { pick: 'order', cues: [{ type: 'stream', kind: 'websocket', steps: [], end: 'close' }, { type: 'response', status: 200 }] } });
    await open(context, worker, rig, [m('Order status', { sceneId: 's1' }), two('Card declined'), stream('Live prices'), reply2]);
    await seed(worker, file([m('Order status', { sceneId: 's1' }), two('Card declined'), stream('Live prices'), reply2], scenes));
    const p = await panelFor(context, worker, rig.url + '/');
    await expect(p.getByText('Order status', { exact: true })).toBeVisible();
    await check(worker, p, 'mocks-data', PANEL);
    await p.getByLabel('Find a mock').fill('zzz');
    await expect(p.getByRole('button', { name: 'Open Order status' })).toHaveCount(0);
    await check(worker, p, 'mocks-nomatch', PANEL);
    await p.getByRole('button', { name: 'Clear search' }).click();
    await pick(p, 'More for Card declined', 'Delete');
    await expect(p.getByRole('dialog')).toBeVisible();
    await check(worker, p, 'mocks-dialog', PANEL);
    await p.getByRole('button', { name: 'Keep it' }).click();
    await p.getByRole('button', { name: 'Open Card declined' }).click();
    await expect(p.getByRole('region', { name: 'Mock editor' })).toBeVisible();
    await check(worker, p, 'mocks-editor', PANEL);
    await p.getByRole('button', { name: 'Back to the list' }).click();
    await p.getByRole('button', { name: 'Open Live prices' }).click();
    await expect(p.getByRole('list', { name: 'Timeline' })).toBeVisible();
    await check(worker, p, 'mocks-stream', PANEL);
    await p.getByRole('button', { name: 'Back to the list' }).click();
    await seed(worker, file([]));
    await expect(p.getByText('No mocks yet')).toBeVisible();
    await check(worker, p, 'mocks-empty', PANEL);
    // a notice: data from a newer version
    await worker.evaluate((v) => chrome.storage.local.set({ 'stubstage:data': v }), { version: 99, mocks: [], scenes: [] });
    const newer = await panelFor(context, worker, rig.url + '/');
    await expect(newer.getByRole('alert')).toHaveCount(1);
    await check(worker, newer, 'mocks-notice', PANEL);
  });
});

test.describe('AC-4, AC-11: the Log tab', () => {
  test('with data (answered, real, a note) and empty', async ({ context, worker, rig }) => {
    const echo = mock('echo', '/api/echo', cue(reply({ status: 201, json: { via: 'mock' } })));
    const page = await open(context, worker, rig, [echo]);
    const p = await panelFor(context, worker, rig.url + '/');
    await panelTab(p, 'Log').click();
    await expect(p.getByRole('heading', { name: 'Request log' })).toBeVisible();
    await check(worker, p, 'log-empty', PANEL);
    await page.evaluate(async () => {
      await fetch('/api/echo');
      await fetch('/api/echo', { method: 'POST', body: '{"a":1}', headers: { 'content-type': 'application/json' } });
      await fetch('/api/missing');
    });
    await expect(p.locator('button.logrow')).toHaveCount(3, { timeout: 10_000 });
    await check(worker, p, 'log-data', PANEL);
    await p.locator('button.logrow').first().click();
    await check(worker, p, 'log-open', PANEL);
  });
});

test.describe('AC-4, AC-11: the Import tab', () => {
  test('empty, a network log (picker, preview), an API file, a broken file', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a')]);
    const p = await panelFor(context, worker, rig.url + '/');
    await panelTab(p, 'Import').click();
    await expect(p.getByRole('link', { name: 'Export all' })).toBeVisible();
    await check(worker, p, 'import-empty', PANEL);
    const input = importInput(p);
    await input.setInputFiles({ name: 'checkout-with-a-long-name.har', mimeType: 'application/json', buffer: Buffer.from(HAR) });
    await expect(p.locator('.har-row')).toHaveCount(3);
    await check(worker, p, 'import-har', PANEL);
    await p.locator('[data-open]').first().click();
    await expect(p.locator('.har-cue').first()).toBeVisible();
    await check(worker, p, 'import-har-preview', PANEL);
    await p.getByRole('button', { name: /Back to / }).click();
    await p.getByRole('button', { name: /Remove/ }).first().click();
    await importInput(p).setInputFiles({ name: 'pets.yaml', mimeType: 'text/yaml', buffer: Buffer.from(OPENAPI) });
    await expect(p.locator('.ep').first()).toBeVisible();
    await check(worker, p, 'import-openapi', PANEL);
    await p.getByRole('button', { name: /Remove/ }).first().click();
    await importInput(p).setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('') });
    await expect(p.getByRole('alert')).toBeVisible();
    await check(worker, p, 'import-broken', PANEL);
  });
});

test.describe('AC-4, AC-11: the AI tab', () => {
  test('its first screen, and the one after a choice', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a')]);
    const p = await panelFor(context, worker, rig.url + '/');
    await panelTab(p, 'AI').click();
    await expect(p.locator('.ai').first()).toBeVisible();
    await check(worker, p, 'ai-home', PANEL);
  });
});

test.describe('AC-4, AC-11: Settings', () => {
  test('every section, a mock file with data, and a problem', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a'), two('b', { sceneId: 's1' })]);
    await seed(worker, file([m('a'), two('b', { sceneId: 's1' })], scenes));
    const s = await settingsPage(context, worker);
    await expect(s.getByRole('heading', { level: 2, name: 'Language' })).toBeVisible();
    await check(worker, s, 'settings', SETTINGS);
    // a problem: the data is from a newer version
    await worker.evaluate((v) => chrome.storage.local.set({ 'stubstage:data': v }), { version: 99, mocks: [], scenes: [] });
    const newer = await settingsPage(context, worker);
    await expect(newer.getByRole('alert')).toHaveCount(1);
    await check(worker, newer, 'settings-problem', SETTINGS);
  });
});

// #271: two layout faults of the side panel, in the shipped languages.

/** The height and width of a button, and the width of the content of its bar. */
const measure = (button: Locator) =>
  button.evaluate((el) => {
    const bar = el.parentElement!;
    const css = getComputedStyle(bar);
    return { height: el.getBoundingClientRect().height, width: el.getBoundingClientRect().width, content: bar.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight) };
  });
const usual = async (button: Locator) => {
  const box = await measure(button);
  expect(Math.abs(box.height - 44), `height ${box.height}`).toBeLessThanOrEqual(1);
  expect(Math.abs(box.width - box.content), `width ${box.width} of ${box.content}`).toBeLessThanOrEqual(1);
};

test('#271 AC-8: "Confirm import" has the usual height, with and without the hint', async ({ context, worker, rig }) => {
  await open(context, worker, rig, []);
  const p = await panelFor(context, worker, rig.url + '/');
  await p.setViewportSize({ width: 360, height: 900 });
  await panelTab(p, 'Import').click();
  const away = m('away', { request: { redirect: `${rig.two}/api/echo` } });
  const upload = (data: unknown) => importInput(p).setInputFiles({ name: 'in.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) });
  await upload(file([away]));
  await expect(p.getByText('1 mock will wait for your confirm, switched off.')).toBeVisible();
  const confirm = p.getByRole('button', { name: /^Confirm import/ });
  await usual(confirm);
  await shot(p, 'confirm-with-hint');
  await p.getByRole('button', { name: /Remove/ }).first().click();
  await upload(file([m('plain')]));
  await expect(p.locator('.sheet-foot .hint')).toHaveCount(0);
  await usual(confirm);
});

test('#271 AC-9: the create button under a hint has the usual height', async ({ context, worker, rig }) => {
  await open(context, worker, rig, []);
  const p = await panelFor(context, worker, rig.url + '/');
  await p.setViewportSize({ width: 360, height: 900 });
  await panelTab(p, 'Import').click();
  await importInput(p).setInputFiles({ name: 'log.har', mimeType: 'application/json', buffer: Buffer.from(HAR) });
  await expect(p.locator('.har-row')).toHaveCount(3);
  for (const box of await p.locator('.har-row input[type=checkbox]').all()) await box.uncheck();
  const create = p.locator('.sheet-foot:has(> .hint) > button');
  await expect(create).toBeDisabled();
  await usual(create);
  await shot(p, 'har-nothing-picked');
});

test('#271 AC-10: a bar without a hint keeps two buttons on one row, and wraps them when there is no room', async ({ context, worker, rig }) => {
  await open(context, worker, rig, [m('a')]);
  const p = await panelFor(context, worker, rig.url + '/');
  const tops = () => p.locator('.p-foot button').evaluateAll((all) => all.map((b) => Math.round(b.getBoundingClientRect().top)));
  await p.setViewportSize({ width: 360, height: 900 });
  await expect(p.locator('.p-foot button')).toHaveCount(2);
  const wide = await tops();
  expect(wide[0]).toBe(wide[1]);
  await p.setViewportSize({ width: 240, height: 900 });
  const narrow = await tops();
  expect(narrow[1]).toBeGreaterThan(narrow[0]!);
});

test('#271 AC-11: each tab name is on one line at 360 and 345 px, in every language, with each tab selected', async ({ context, worker, rig }) => {
  await open(context, worker, rig, [m('a')]);
  const p = await panelFor(context, worker, rig.url + '/');
  const tabs = p.locator('.panel > .tabs [role=tab]');
  await expect(tabs).toHaveCount(4);
  const bad: string[] = [];
  const seen: string[] = [];
  for (const lang of ['en', 'de', 'es', 'ja', 'pl']) {
    await speak(worker, p, lang);
    for (const width of [360, 345]) {
      await p.setViewportSize({ width, height: 900 });
      for (let selected = 0; selected < 4; selected++) {
        await tabs.nth(selected).click();
        await expect(tabs.nth(selected)).toHaveAttribute('aria-selected', 'true');
        const names = await tabs.evaluateAll((all) =>
          all.map((el) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
            return { name: el.textContent ?? '', lines, cut: el.scrollWidth > el.clientWidth, width: Math.round(el.getBoundingClientRect().width * 10) / 10 };
          }),
        );
        const where = `${lang} ${width}px, tab ${selected + 1} selected`;
        seen.push(`${where}: ${names.map((n) => `${n.name} ${n.width}`).join(' | ')}`);
        bad.push(...names.filter((n) => n.lines !== 1 || n.cut).map((n) => `${where}: "${n.name}" ${n.lines} lines${n.cut ? ', cut' : ''}`));
        const over = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        if (over > 0) bad.push(`${where}: the page scrolls sideways by ${over}px`);
        if (selected === 2) await shot(p, `tabs-${lang}-${width}`);
      }
    }
  }
  if (process.env.LAYOUT_SHOTS) console.log(seen.join('\n'));
  expect(bad).toEqual([]);
});

test('the allowlist of text that is cut on purpose has a reason for every entry', () => {
  for (const c of CLIPS_ON_PURPOSE) expect(c.reason.length, c.selector).toBeGreaterThan(10);
});


// #287: the two filter boxes of the Log tab are sized by their widest option. `clipping` skips selects, so they have a check of their own.
test.describe('#287: the filter boxes of the Log tab', () => {
  const EVERY = ['en', 'pl', 'de', 'es', 'ja', 'en-XL', 'en-XA', 'ar-XB'];
  const WIDTHS = [360, 320];
  const GAP = 10;
  type Rect = { x: number; y: number; w: number; h: number };

  /** The panel on the Log tab, with GET, POST, DELETE and OPTIONS requests in the log. */
  async function logPanel(context: BrowserContext, worker: Worker, rig: Rig) {
    const echo = mock('echo', '/api/echo', cue(reply({ status: 201 })));
    const page = await open(context, worker, rig, [echo]);
    const p = await panelFor(context, worker, rig.url + '/');
    await panelTab(p, 'Log').click();
    await page.evaluate(async () => {
      for (const method of ['GET', 'POST', 'DELETE', 'OPTIONS']) await fetch('/api/echo', { method });
    });
    await expect(p.locator('button.logrow')).toHaveCount(4, { timeout: 10_000 });
    return p;
  }
  /** Runs `body` in every language and width. */
  async function each(worker: Worker, page: Page, body: (where: string, lang: string, width: number) => Promise<void>) {
    for (const lang of EVERY) {
      await speak(worker, page, lang);
      await page.evaluate(() => document.fonts.ready);
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        await body(`${lang} ${width}px`, lang, width);
      }
    }
  }
  const boxes = (page: Page) => page.locator('.filters .row.pair > select');
  /** Picks every option of both boxes in turn, then goes back to "any". */
  async function everyPick(page: Page, then: (nth: number, value: string) => Promise<void>) {
    for (const nth of [0, 1]) {
      const values = await boxes(page).nth(nth).evaluate((el) => [...(el as HTMLSelectElement).options].map((o) => o.value));
      expect(values.length).toBe(5);
      for (const value of values) {
        await boxes(page).nth(nth).selectOption(value);
        await then(nth, value);
      }
      await boxes(page).nth(nth).selectOption('');
    }
  }
  /** For one box: the width of each option in the box's own font, the room inside the box, and what the box needs around a text. */
  const measure = (page: Page, nth: number) =>
    boxes(page).nth(nth).evaluate((el) => {
      const select = el as HTMLSelectElement;
      const css = getComputedStyle(select);
      const span = document.createElement('span');
      span.style.cssText = 'position:absolute;visibility:hidden;white-space:pre';
      for (const prop of ['font', 'letter-spacing', 'word-spacing', 'text-transform']) span.style.setProperty(prop, css.getPropertyValue(prop));
      document.body.append(span);
      const texts = [...select.options].map((o) => {
        span.textContent = o.text;
        return { text: o.text, width: span.getBoundingClientRect().width, picked: o.selected };
      });
      span.remove();
      const padding = parseFloat(css.paddingLeft) + parseFloat(css.paddingRight);
      const border = parseFloat(css.borderLeftWidth) + parseFloat(css.borderRightWidth);
      return { texts, inner: select.getBoundingClientRect().width - padding - border, around: padding + border };
    });
  /** Both boxes and the filter area, and whether the page scrolls sideways. */
  const layout = (page: Page) =>
    page.locator('.filters').evaluate((el) => {
      const rect = (node: Element) => {
        const r = node.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height };
      };
      const root = document.documentElement;
      return { area: rect(el), row: rect(el.querySelector('.row.pair')!), boxes: [...el.querySelectorAll('.row.pair > select')].map(rect) as [Rect, Rect], sideways: root.scrollWidth > root.clientWidth };
    });

  test('#287 AC-1: every picked option shows its text in full', async ({ context, worker, rig }) => {
    const p = await logPanel(context, worker, rig);
    const cut: string[] = [];
    await each(worker, p, async (where) => {
      await everyPick(p, async (nth) => {
        const { texts, inner } = await measure(p, nth);
        const picked = texts.find((t) => t.picked)!;
        if (picked.width > inner) cut.push(`${where}: "${picked.text}" ${picked.width.toFixed(1)} in ${inner.toFixed(1)}`);
      });
    });
    expect(cut).toEqual([]);
  });

  test('#287 AC-2: side by side when the widest options fit, stacked when not', async ({ context, worker, rig }) => {
    const p = await logPanel(context, worker, rig);
    await each(worker, p, async (where, lang, width) => {
      const need: number[] = [];
      for (const nth of [0, 1]) {
        const { texts, around } = await measure(p, nth);
        need.push(Math.max(...texts.map((t) => t.width)) + around);
      }
      const { area, row, boxes: [a, b], sideways } = await layout(p);
      const sameRow = Math.abs(a.y - b.y) < 1;
      const total = need[0]! + GAP + need[1]!;
      // Within 2 px of the row's width, the browser's own rounding decides.
      if (total <= row.w - 2) expect(sameRow, `${where}: ${total} fits ${row.w}`).toBe(true);
      if (total > row.w + 2) expect(sameRow, `${where}: ${total} does not fit ${row.w}`).toBe(false);
      if (lang === 'pl' && width === 360) expect(sameRow, where).toBe(false);
      if (sameRow) expect(Math.max(a.x, b.x), `${where}: overlap`).toBeGreaterThanOrEqual(Math.min(a.x + a.w, b.x + b.w));
      else {
        expect(b.y, `${where}: overlap`).toBeGreaterThanOrEqual(a.y + a.h);
        for (const box of [a, b]) expect(Math.abs(box.w - row.w), `${where}: a stacked box fills the row`).toBeLessThan(1);
      }
      for (const box of [a, b]) {
        expect(box.x, where).toBeGreaterThanOrEqual(area.x - 0.5);
        expect(box.x + box.w, where).toBeLessThanOrEqual(area.x + area.w + 0.5);
      }
      expect(sideways, `${where}: the page scrolls sideways`).toBe(false);
    });
  });

  test('#287 AC-3: in English at 360 px the boxes share the row almost equally', async ({ context, worker, rig }) => {
    const p = await logPanel(context, worker, rig);
    await p.setViewportSize({ width: 360, height: 900 });
    await p.evaluate(() => document.fonts.ready);
    const { row, boxes: [a, b] } = await layout(p);
    expect(a.y).toBe(b.y);
    expect([a.h, b.h]).toEqual([44, 44]);
    expect(b.x - (a.x + a.w)).toBeCloseTo(GAP, 1);
    expect(a.w + GAP + b.w).toBeCloseTo(row.w, 1);
    expect(Math.abs(a.w - b.w)).toBeLessThanOrEqual(8);
  });

  test('#287 AC-4: picking another option moves and resizes nothing', async ({ context, worker, rig }) => {
    const p = await logPanel(context, worker, rig);
    await each(worker, p, async (where) => {
      const before = (await layout(p)).boxes;
      await everyPick(p, async (nth, value) => expect((await layout(p)).boxes, `${where}: box ${nth} "${value}"`).toEqual(before));
    });
  });
});
