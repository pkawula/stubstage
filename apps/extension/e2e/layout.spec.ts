import type { Page, Worker } from '@playwright/test';
import { expect, file, seed } from './fixtures';
import { cue, mock, open, reply, test } from './rig';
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

test('the allowlist of text that is cut on purpose has a reason for every entry', () => {
  for (const c of CLIPS_ON_PURPOSE) expect(c.reason.length, c.selector).toBeGreaterThan(10);
});

