import { readFileSync } from 'node:fs';
import { requestLanguageUrl, translationProblemUrl } from '@stubstage/core/issue-link';
import { createRequire } from 'node:module';
import type { BrowserContext } from '@playwright/test';
import { badge, call, expect, file, launch, seed, title, type Page, type Worker } from './fixtures';
import { englishOf } from './english';
import { mock, open, test } from './rig';

// gh-58c2: the language setting, the browser default and the live switch, in a real browser. The pseudo-locale (en-XA) is the second language.
const POLISH = JSON.parse(readFileSync(new URL('../shared/text/locales/pl.json', import.meta.url), 'utf8')) as { popup: { mocking: string }; options: { title: string } };
const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const LANG = 'stubstage:lang';
const PSEUDO = 'en-XA';
const WITHIN = { timeout: 1000, intervals: [25, 50, 100] };
const base = (worker: Worker) => worker.url().replace(/[^/]*$/, '');
const tabOf = (worker: Worker, url: string) => worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))!.id!, url);
const setLang = (worker: Worker, value: unknown) => worker.evaluate(([k, v]) => (v === undefined ? chrome.storage.local.remove(k as string) : chrome.storage.local.set({ [k as string]: v })), [LANG, value] as const);
const storedLang = (worker: Worker) => worker.evaluate(async (k) => (await chrome.storage.local.get(k))[k], LANG);
const htmlLang = (page: Page) => page.evaluate(() => document.documentElement.lang);

const popupFor = async (context: BrowserContext, worker: Worker, url: string, extra = '') => {
  const page = await context.newPage();
  await page.goto(`${base(worker)}popup.html?tab=${await tabOf(worker, url)}${extra}`);
  return page;
};
const panelFor = async (context: BrowserContext, worker: Worker, url: string) => {
  const page = await context.newPage();
  await page.goto(`${base(worker)}sidepanel.html?tab=${await tabOf(worker, url)}`);
  return page;
};
const settings = async (context: BrowserContext, worker: Worker) => {
  const page = await context.newPage();
  await page.goto(`${base(worker)}options.html`);
  return page;
};

/** Every text a person can read on the page: text nodes, and the labels, titles, placeholders and alt texts. */
const readable = (page: Page) =>
  page.evaluate(() => {
    const out = new Set<string>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement;
      if (!el || /^(SCRIPT|STYLE|NOSCRIPT)$/.test(el.tagName)) continue;
      const text = n.textContent!.replace(/\s+/g, ' ').trim();
      if (text && (el.tagName === 'OPTION' || el.getClientRects().length > 0)) out.add(text);
    }
    for (const el of document.querySelectorAll('[aria-label],[title],[placeholder],[alt]'))
      for (const a of ['aria-label', 'title', 'placeholder', 'alt']) {
        const v = el.getAttribute(a)?.replace(/\s+/g, ' ').trim();
        if (v) out.add(v);
      }
    return [...out];
  });
/** English text of an `en.json` message still on the page (AC-5). */
const staleEnglish = async (page: Page) => (await readable(page)).flatMap((t) => (englishOf(t).length ? [`${t}  <-  ${englishOf(t).join(', ')}`] : []));

async function axe(page: Page) {
  await page.evaluate(AXE);
  const result = await page.evaluate(() =>
    (globalThis as unknown as { axe: { run(c: unknown, o: unknown): Promise<{ violations: { id: string; nodes: { html: string }[] }[] }> } }).axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
    }),
  );
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`)).toEqual([]);
}

const m = (id: string) => mock(id, `/api/${id}`, { sequence: { pick: 'order', cues: [{ type: 'response', status: 200, json: {} }, { type: 'response', status: 500, json: {} }] } });

test.describe('the browser is Chromium with the en-US locale (AC-11)', () => {
  test('pages see en-US, and with nothing stored the extension speaks English', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a')]);
    const popup = await popupFor(context, worker, rig.url + '/');
    expect(await popup.evaluate(() => navigator.languages)).toEqual(['en-US']);
    expect(await worker.evaluate(() => navigator.languages)).toEqual(['en-US']);
    await expect(popup.getByRole('button', { name: 'Open panel' })).toBeVisible();
    expect(await htmlLang(popup)).toBe('en');
    expect(await storedLang(worker)).toBeUndefined();
  });
});

test.describe('the browser is Chromium with the pl-PL locale (gh-58e2 AC-5)', () => {
  test('with nothing stored the popup and settings are in Polish (not English), and a stored English choice still wins', async ({ rig }) => {
    const context = await launch('', 'pl-PL');
    try {
      const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
      await expect.poll(() => worker.evaluate(async () => 'stubstage:live' in (await chrome.storage.local.get()))).toBe(true);
      await open(context, worker, rig, [m('a')]);
      expect(await storedLang(worker)).toBeUndefined();
      const popup = await popupFor(context, worker, rig.url + '/');
      expect(await popup.evaluate(() => navigator.languages)).toEqual(['pl-PL']);
      await expect(popup.getByRole('heading', { name: POLISH.popup.mocking.replace('{host}', '127.0.0.1') })).toBeVisible();
      expect(await htmlLang(popup)).toBe('pl');
      const page = await context.newPage();
      await page.goto(`${base(worker)}options.html`);
      await expect(page.getByRole('heading', { name: POLISH.options.title, exact: true })).toBeVisible();
      expect(await htmlLang(page)).toBe('pl');
      await setLang(worker, 'en');
      await expect.poll(() => htmlLang(page), WITHIN).toBe('en');
      await expect(page.getByRole('heading', { name: 'Allowed sites' })).toBeVisible();
    } finally {
      await context.close();
    }
  });
});

test.describe('the picker (AC-2)', () => {
  test('shows a labelled Language select: browser language first, then each language in its own name; the choice is stored and survives a reload', async ({ context, worker }) => {
    const page = await settings(context, worker);
    const select = page.getByLabel('Language', { exact: true });
    await expect(select).toBeVisible();
    const options = await select.locator('option').allTextContents();
    expect(options[0]).toBe('Browser language (English)');
    // gh-58e2 AC-2, AC-3: English, then pl, de, es, ja in their own names (machine-translated until a person reviewed them), then the three pseudo-locales of the dev and test builds (ar-XB, en-XA, en-XL)
    const status = await page.evaluate(async () => (await fetch('/i18n/status.json')).json() as Promise<Record<string, string>>);
    const named = (tag: string, name: string) => (status[tag] === 'reviewed' ? name : `${name} (machine-translated)`);
    expect(options.slice(1, 6)).toEqual(['English', named('pl', 'polski'), named('de', 'Deutsch'), named('es', 'español'), named('ja', '日本語')]);
    expect(options.slice(6)).toHaveLength(3);
    for (const o of options.slice(6)) expect(o).toMatch(/\S/);
    expect(await select.locator('option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value))).toEqual(['auto', 'en', 'pl', 'de', 'es', 'ja', 'ar-XB', PSEUDO, 'en-XL']);
    await expect(select).toHaveValue('auto');

    await select.selectOption(PSEUDO);
    await expect.poll(() => storedLang(worker), WITHIN).toBe(PSEUDO);
    await expect.poll(() => htmlLang(page), WITHIN).toBe(PSEUDO);
    await page.reload();
    await expect(page.locator('select')).toHaveValue(PSEUDO);
    expect(await htmlLang(page)).toBe(PSEUDO);
    await page.locator('select').selectOption('auto');
    await expect.poll(() => storedLang(worker), WITHIN).toBe('auto');
    await expect.poll(() => htmlLang(page), WITHIN).toBe('en');
  });

  test('is keyboard-operable and axe-clean, in both languages and both colour schemes', async ({ context, worker }) => {
    const page = await settings(context, worker);
    const select = page.getByLabel('Language', { exact: true });
    // The label is tied to the select (Playwright found it by label). it takes focus, and typing a letter picks a language without a mouse.
    await select.focus();
    await expect(select).toBeFocused();
    await page.keyboard.type('Eng');
    await expect.poll(() => storedLang(worker), WITHIN).toBe('en');
    await expect(select).toHaveValue('en');
    for (const lang of ['auto', PSEUDO]) {
      await select.selectOption(lang);
      await expect.poll(() => htmlLang(page), WITHIN).toBe(lang === 'auto' ? 'en' : PSEUDO);
      for (const scheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await axe(page);
      }
    }
  });

  test('a stored tag with no file, or a broken value, counts as the browser language', async ({ context, worker }) => {
    for (const value of ['xx', 42, { a: 1 }, '']) {
      await setLang(worker, value);
      const page = await settings(context, worker);
      await expect(page.getByRole('heading', { name: 'Allowed sites' })).toBeVisible();
      expect(await htmlLang(page)).toBe('en');
      await expect(page.getByLabel('Language', { exact: true })).toHaveValue('auto');
      await page.close();
    }
  });
});

// 58e AC-12: the picker says when a language is machine-translated. Production ships English only, so the test serves a made-up
// language xx (machine) and yy (reviewed) through the extension's own asset requests.
test.describe('machine-translated label (58e AC-12)', () => {
  const NOTE = 'This language was machine-translated and has not been reviewed by a person yet.';
  test('a machine language reads "<name> (machine-translated)" and, while active, shows a note; reviewed and English show neither', async ({ context, worker }) => {
    await context.route(/\/i18n\/languages\.json$/, (route) => route.fulfill({ json: ['en', 'xx', 'yy'] }));
    await context.route(/\/i18n\/status\.json$/, (route) => route.fulfill({ json: { xx: 'machine', yy: 'reviewed' } }));
    await context.route(/\/i18n\/(xx|yy)\.json$/, (route) => route.fulfill({ json: {} }));
    const page = await settings(context, worker);
    const select = page.getByLabel('Language', { exact: true });
    await expect(select).toBeVisible();
    expect(await select.locator('option').allTextContents()).toEqual(['Browser language (English)', 'English', 'xx (machine-translated)', 'yy']);
    await expect(page.getByText(NOTE)).toHaveCount(0);
    await select.selectOption('xx');
    await expect(page.getByText(NOTE)).toBeVisible(WITHIN);
    await expect(select).toHaveAccessibleDescription(NOTE);
    await select.selectOption('yy');
    await expect.poll(() => htmlLang(page), WITHIN).toBe('yy');
    await expect(page.getByText(NOTE)).toHaveCount(0);
    await select.selectOption('xx');
    await expect(page.getByText(NOTE)).toBeVisible(WITHIN);
    await select.selectOption('en');
    await expect(page.getByText(NOTE)).toHaveCount(0);
    // (no axe here: xx and yy are not real language tags, so axe's valid-lang rule would flag the made-up options)
  });
});

test.describe('the live switch (AC-4, AC-5, AC-8)', () => {
  test('popup, side panel and settings follow a language change within 1 s, without a reload, and no English is left behind', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a'), m('b')]);
    const popup = await popupFor(context, worker, rig.url + '/');
    const panel = await panelFor(context, worker, rig.url + '/');
    const options = await settings(context, worker);
    // the popup of a site that is not allowed asks (Chrome shows a test no address of such a site, so the address is named)
    const popupOther = await popupFor(context, worker, rig.url + '/', `&url=${encodeURIComponent('http://not-allowed.test/')}`);
    await expect(popupOther.getByRole('heading', { name: 'Use Stubstage on not-allowed.test?' })).toBeVisible();
    for (const p of [popup, panel, options, popupOther]) await p.evaluate(() => ((window as unknown as { marker: number }).marker = 1));
    await expect(popup.getByRole('heading', { name: 'Mocking 127.0.0.1' })).toBeVisible();
    await expect(popup.getByText('2 mocks on. 0 requests answered since the page loaded.')).toBeVisible();
    await expect(panel.getByRole('tab', { name: 'Mocks' })).toBeVisible();

    // The change is made in the settings picker.
    await options.getByLabel('Language', { exact: true }).selectOption(PSEUDO);
    for (const p of [popup, panel, options, popupOther]) await expect.poll(() => htmlLang(p), WITHIN).toBe(PSEUDO);
    await expect(popup.getByRole('button', { name: 'Open panel' })).toHaveCount(0, WITHIN);
    // no reload happened
    for (const p of [popup, panel, options, popupOther]) expect(await p.evaluate(() => (window as unknown as { marker?: number }).marker)).toBe(1);

    // AC-8: the heading is pseudo, the host is real, the plural has the right form with its number.
    const heading = await popup.getByRole('heading', { level: 1 }).textContent();
    expect(heading).toContain('127.0.0.1');
    expect(heading).toMatch(/[áéíóúñ]/);
    expect(heading).not.toContain('Mocking');
    await expect(popup.getByText(/^2 ṁóçķš óñ~+\. 0 ŕéɋúéšťš~+ áñšŵéŕéď/)).toBeVisible();

    // AC-5: nothing in English is left, in the popups, in each top tab of the panel, and in settings.
    expect(await staleEnglish(popup)).toEqual([]);
    expect(await staleEnglish(popupOther)).toEqual([]);
    expect(await staleEnglish(options)).toEqual([]);
    for (const [i, name] of [/^Ṁ/, /^Ĺ/, /^Íṁ/, /^Á/].entries()) {
      await panel.getByRole('tab').nth(i).click();
      await expect(panel.getByRole('tab').nth(i)).toHaveAttribute('aria-selected', 'true');
      await expect(panel.getByRole('tab').nth(i)).toHaveText(name);
      expect(await staleEnglish(panel), `tab ${i}`).toEqual([]);
    }
    // the editors, with their lists of options
    await panel.getByRole('tab').first().click();
    for (const start of [0, 2, 5]) {
      await panel.getByRole('button', { name: /^Ñéŵ ṁóçķ/ }).first().click();
      await panel.getByRole('menuitem').nth(start).click();
      const editor = panel.getByRole('region', { name: /^Ṁóçķ éďíťóŕ/ });
      await expect(editor).toBeVisible();
      expect(await staleEnglish(panel), `editor ${start}`).toEqual([]);
      await editor.getByRole('button', { name: /^Çáñçéĺ/ }).click();
      await expect(editor).toHaveCount(0);
    }

    // back to English, live
    await options.locator('select').selectOption('auto');
    for (const p of [popup, panel, options]) await expect.poll(() => htmlLang(p), WITHIN).toBe('en');
    await expect(popup.getByRole('button', { name: 'Open panel' })).toBeVisible(WITHIN);
    await expect(popup.getByRole('heading', { name: 'Mocking 127.0.0.1' })).toBeVisible();
    await expect(panel.getByRole('tab').first()).toHaveText('Mocks');
  });

  test('a direct storage write switches every open page too, and the side panel keeps its state (tab, scroll, unsaved draft)', async ({ context, worker, rig }) => {
    await open(context, worker, rig, Array.from({ length: 30 }, (_, i) => m(`mock${String(i).padStart(2, '0')}`)));
    const panel = await panelFor(context, worker, rig.url + '/');
    const popup = await popupFor(context, worker, rig.url + '/');
    await expect(panel.getByText('mock29').first()).toBeAttached();

    // scroll in the list
    const scrolled = await panel.evaluate(() => {
      const scroller = [...document.querySelectorAll<HTMLElement>('*')].find((e) => e.scrollHeight > e.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(e).overflowY)) ?? (document.scrollingElement as HTMLElement);
      if (scroller.scrollHeight <= scroller.clientHeight) return -1;
      scroller.scrollTop = 300;
      (window as unknown as { scroller: HTMLElement }).scroller = scroller;
      return scroller.scrollTop;
    });
    expect(scrolled).toBeGreaterThan(0);
    await setLang(worker, PSEUDO);
    await expect.poll(() => htmlLang(panel), WITHIN).toBe(PSEUDO);
    await expect.poll(() => htmlLang(popup), WITHIN).toBe(PSEUDO);
    expect(await panel.evaluate(() => (window as unknown as { scroller: HTMLElement }).scroller.scrollTop)).toBe(scrolled);
    await setLang(worker, 'auto');
    await expect.poll(() => htmlLang(panel), WITHIN).toBe('en');

    // an open tab and an unsaved draft
    await panel.getByRole('button', { name: 'New mock' }).first().click();
    await panel.getByRole('menuitem', { name: 'Answer it' }).click();
    await panel.getByLabel('Address', { exact: true }).fill('/api/draft-text');
    await panel.getByRole('tab', { name: 'Log' }).click();
    await setLang(worker, PSEUDO);
    await expect.poll(() => htmlLang(panel), WITHIN).toBe(PSEUDO);
    await expect(panel.getByRole('tab').nth(1)).toHaveAttribute('aria-selected', 'true');
    await panel.getByRole('tab').first().click();
    await expect(panel.locator('input[value="/api/draft-text"]')).toBeVisible();
    // the draft is still being edited, in the new language, and its field still has the text
    await setLang(worker, 'auto');
    await expect.poll(() => htmlLang(panel), WITHIN).toBe('en');
    await expect(panel.locator('input[value="/api/draft-text"]')).toBeVisible();
    await expect(panel.getByLabel('Address', { exact: true })).toHaveValue('/api/draft-text');
  });

  test('a popup opened with the pseudo-locale already stored paints pseudo first, never English', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a'), m('b')]);
    await setLang(worker, PSEUDO);
    const popup = await context.newPage();
    await popup.addInitScript(() => {
      const seen: string[] = [];
      (window as unknown as { seen: string[] }).seen = seen;
      new MutationObserver(() => {
        const t = document.getElementById('root')?.innerText ?? '';
        if (t && seen[seen.length - 1] !== t) seen.push(t);
      }).observe(document, { childList: true, subtree: true, characterData: true });
    });
    await popup.goto(`${base(worker)}popup.html?tab=${await tabOf(worker, rig.url + '/')}`);
    await expect(popup.getByRole('heading', { level: 1 })).toContainText('127.0.0.1');
    await popup.waitForTimeout(300);
    const seen = await popup.evaluate(() => (window as unknown as { seen: string[] }).seen);
    expect(seen.length).toBeGreaterThan(0);
    for (const text of seen) expect(text, text).not.toMatch(/Open panel|Settings|Mocking|Turn off/);
    expect(seen[0]).toMatch(/[áéíóú]/);
    expect(await htmlLang(popup)).toBe(PSEUDO);
  });
});

test.describe('the toolbar (AC-7)', () => {
  test('every open tab gets its title in the new language at once; the badge text stays; titles keep the stored language after a worker restart', async ({ context, worker, rig }) => {
    const first = await open(context, worker, rig, [m('a')]);
    const second = await context.newPage();
    await second.goto(rig.url + '/second');
    const urls = [rig.url + '/', rig.url + '/second'];
    for (const u of urls) await expect.poll(() => title(worker, u), WITHIN).toBe('Stubstage');
    const badges = await Promise.all(urls.map((u) => badge(worker, u)));

    await setLang(worker, PSEUDO);
    for (const u of urls) await expect.poll(() => title(worker, u), WITHIN).toBe('Šťúƀšťáĝé~~~');
    expect(await Promise.all(urls.map((u) => badge(worker, u)))).toEqual(badges);

    // After a restart of the worker, the next title is made in the stored language (the worker has no memory of the language it had).
    const page = first;
    const ext = await settings(context, worker);
    await worker.evaluate(() => ((globalThis as unknown as { before: number }).before = 1));
    const cdp = await context.newCDPSession(ext);
    await cdp.send('ServiceWorker.enable');
    await cdp.send('ServiceWorker.stopAllWorkers');
    await ext.evaluate(() => chrome.runtime.sendMessage({ type: 'wake' })); // a message wakes the worker
    await page.reload();
    // a new worker: what the old one held in memory is gone
    await expect.poll(() => worker.evaluate(() => (globalThis as unknown as { before?: number }).before).catch(() => 'starting'), { timeout: 10_000 }).toBeUndefined();
    await expect.poll(() => worker.evaluate(async () => 'stubstage:live' in (await chrome.storage.local.get())), { timeout: 10_000 }).toBe(true);
    await call(page, '/api/a');
    await expect.poll(() => title(worker, urls[0]!), { timeout: 5000 }).toMatch(/[áéíóú]/);
    expect(await title(worker, urls[0]!)).not.toMatch(/answered/);
    expect(await storedLang(worker)).toBe(PSEUDO);
    await setLang(worker, 'auto');
    for (const u of urls) await expect.poll(() => title(worker, u), { timeout: 5000 }).not.toMatch(/[áéíóú]/);
  });
});

test.describe('nothing is stored by pages that only read (AC-1)', () => {
  test('a stored language with a file wins over the browser; removing it follows the browser again', async ({ context, worker }) => {
    await seed(worker, file([]));
    await setLang(worker, PSEUDO);
    const page = await settings(context, worker);
    await expect.poll(() => htmlLang(page), WITHIN).toBe(PSEUDO);
    await setLang(worker, undefined);
    await expect.poll(() => htmlLang(page), WITHIN).toBe('en');
  });
});

// 58d AC-6, AC-7: the page titles follow the language.
test.describe('page titles (58d AC-6, AC-7)', () => {
  const BRAND_XA = /^Šťúƀšťáĝé~+$/;
  const SETTINGS_XA = /^Šťúƀšťáĝé šéťťíñĝš~+$/;
  const title = (page: Page) => page.evaluate(() => document.title);

  test('English: the product title in popup and side panel, "Stubstage settings" in settings', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a')]);
    const popup = await popupFor(context, worker, rig.url + '/');
    const panel = await panelFor(context, worker, rig.url + '/');
    const options = await settings(context, worker);
    await expect.poll(() => title(popup), WITHIN).toBe('Stubstage');
    await expect.poll(() => title(panel), WITHIN).toBe('Stubstage');
    await expect.poll(() => title(options), WITHIN).toBe('Stubstage settings');
  });

  test('a stored language is in the title before the first paint: no __MSG_ token, no English settings title, no stale language', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a')]);
    await setLang(worker, PSEUDO);
    // record every title the document has from its start, and what it is when the first content is drawn
    await context.addInitScript(() => {
      const seen: string[] = [];
      (window as unknown as { titles: string[] }).titles = seen;
      new MutationObserver(() => seen.push(document.title)).observe(document, { subtree: true, childList: true, characterData: true });
    });
    const options = await settings(context, worker);
    await expect(options.getByRole('heading', { level: 1 })).toBeVisible();
    expect(await title(options)).toMatch(SETTINGS_XA);
    const seen = await options.evaluate(() => (window as unknown as { titles: string[] }).titles);
    for (const t of seen) expect(t === 'Stubstage' || SETTINGS_XA.test(t), t).toBe(true);
    const popup = await popupFor(context, worker, rig.url + '/');
    await expect(popup.getByRole('heading', { level: 1 })).toBeVisible();
    expect(await title(popup)).toMatch(BRAND_XA);
    const panel = await panelFor(context, worker, rig.url + '/');
    await expect(panel.getByRole('tab').first()).toBeVisible();
    expect(await title(panel)).toMatch(BRAND_XA);
  });

  test('the picker and a direct storage write change every open title within 1 s, without a reload', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a')]);
    const popup = await popupFor(context, worker, rig.url + '/');
    const panel = await panelFor(context, worker, rig.url + '/');
    const options = await settings(context, worker);
    await expect.poll(() => title(options), WITHIN).toBe('Stubstage settings');
    await options.getByLabel('Language', { exact: true }).selectOption(PSEUDO);
    await expect.poll(() => title(options), WITHIN).toMatch(SETTINGS_XA);
    await expect.poll(() => title(popup), WITHIN).toMatch(BRAND_XA);
    await expect.poll(() => title(panel), WITHIN).toMatch(BRAND_XA);
    await setLang(worker, 'auto');
    await expect.poll(() => title(options), WITHIN).toBe('Stubstage settings');
    await expect.poll(() => title(popup), WITHIN).toBe('Stubstage');
    await expect.poll(() => title(panel), WITHIN).toBe('Stubstage');
    await setLang(worker, PSEUDO);
    await expect.poll(() => title(options), WITHIN).toMatch(SETTINGS_XA);
  });
});

// gh-58f AC-7, AC-8, AC-9: "Request a language" and "Report a translation problem" open a prefilled GitHub issue in a new tab.
test.describe('request a language, report a translation problem (gh-58f)', () => {
  const localeText = (tag: string) => JSON.parse(readFileSync(new URL(`../shared/text/locales/${tag}.json`, import.meta.url), 'utf8')) as { options: { languageRequest?: string; languageReport?: string; languageOpensGithub?: string } };
  const EN = localeText('en').options;
  const versionOf = (worker: Worker) => worker.evaluate(() => chrome.runtime.getManifest().version);

  test('AC-7: the link under the picker carries the version and the UI language and opens a new tab safely', async ({ context, worker }) => {
    const page = await settings(context, worker);
    const link = page.getByRole('link', { name: /^Request a language/ });
    await expect(link).toBeVisible();
    const version = await versionOf(worker);
    await expect(link).toHaveAttribute('href', requestLanguageUrl({ version, uiLanguage: 'en' }));
    await expect(link).toHaveAttribute('target', '_blank');
    expect(((await link.getAttribute('rel')) ?? '').split(/\s+/)).toEqual(expect.arrayContaining(['noopener', 'noreferrer']));
    // below the select
    const select = await page.getByLabel('Language', { exact: true }).boundingBox();
    expect((await link.boundingBox())!.y).toBeGreaterThan(select!.y + select!.height - 1);
    await setLang(worker, 'ja');
    await expect(page.locator(`a[href="${requestLanguageUrl({ version, uiLanguage: 'ja' })}"]`)).toBeVisible(WITHIN);
    await expect(page.locator('a[href^="https://github.com/pkawula/stubstage/issues/new"]')).toHaveCount(2); // request + report (ja is machine-translated)
    await axe(page);
  });

  test('AC-8: the report link is there for a machine-translated language, with its tag and version, and absent for English', async ({ context, worker }) => {
    const page = await settings(context, worker);
    const version = await versionOf(worker);
    const report = page.locator(`a[href="${translationProblemUrl({ language: 'pl', version })}"]`);
    await expect(report).toHaveCount(0);
    await page.locator('select').selectOption('pl');
    await expect(report).toBeVisible(WITHIN);
    await expect(report).toHaveAttribute('target', '_blank');
    expect(((await report.getAttribute('rel')) ?? '').split(/\s+/)).toEqual(expect.arrayContaining(['noopener', 'noreferrer']));
    // the note alone still describes the select (the link is not part of it)
    await expect(page.locator('select')).toHaveAccessibleDescription(await page.locator('#language-note').innerText());
    await page.locator('select').selectOption('en');
    await expect(page.locator('a[href*="Translation+problem"]')).toHaveCount(0);
  });

  for (const tag of ['en', 'pl', 'de', 'es', 'ja']) {
    test(`AC-9: in ${tag} both link texts are there, translated, and say they open GitHub in a new tab`, async ({ context, worker }) => {
      const page = await settings(context, worker);
      await setLang(worker, tag);
      await expect.poll(() => htmlLang(page), WITHIN).toBe(tag);
      const want = localeText(tag).options;
      const links = page.locator('a[href^="https://github.com/pkawula/stubstage/issues/new"]');
      await expect(links).toHaveCount(tag === 'en' ? 1 : 2, WITHIN);
      const texts = await links.allTextContents();
      const names = await links.evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''));
      for (const t of texts) expect(t.trim()).toMatch(/\S/);
      if (tag !== 'en') {
        // translated: neither text is the English one
        for (const t of texts) expect([EN.languageRequest, EN.languageReport]).not.toContain(t.trim());
        expect(texts.map((t) => t.trim()).sort()).toEqual([want.languageReport, want.languageRequest].sort());
      } else {
        expect(texts.map((t) => t.trim())).toEqual([EN.languageRequest]);
      }
      // accessible name: the text plus the translated "opens GitHub in a new tab"
      for (const n of names) expect(n).toContain(want.languageOpensGithub ?? '\0');
      if (tag !== 'en') expect(want.languageOpensGithub).not.toBe(EN.languageOpensGithub);
    });
  }
});
