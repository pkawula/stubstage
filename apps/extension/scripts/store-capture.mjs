// Store images (#145): captures of the real extension (side panel, popup, settings) in each language, with demo mocks.
// Loads the test build (.output/chrome-mv3-e2e, as the e2e tests do: it allows 127.0.0.1 and takes the tab in the address) in a
// fresh Chromium with a profile of its own, never the owner's. Everything it starts is stopped through `register`.
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
export const EXTENSION = join(here, '..', '.output', 'chrome-mv3-e2e');
const requireExt = createRequire(join(here, '..', 'package.json'));
const LANG = 'stubstage:lang';
const DATA = 'stubstage:data';
/** The real UI is captured at twice the size, so the templates can scale it down sharply. */
export const SCALE = 2;
const DEMO_PORT = 18145;

/** The demo mocks: names from the `listing.demo.*` keys, paths and bodies English. The first one answers in order: success, error, success. */
export function demoData(flat) {
  const one = (id, name, method, path, cues) => ({
    id,
    name,
    enabled: true,
    match: { methods: [method], url: { type: 'exact', value: path } },
    sequence: { pick: 'order', cues },
  });
  return {
    version: 1,
    scenes: [],
    mocks: [
      one('checkout', flat['listing.demo.checkoutFails'], 'POST', '/api/checkout', [
        { type: 'response', status: 200, json: { ok: true } },
        { type: 'response', status: 500, json: { error: 'payment_failed' } },
        { type: 'response', status: 200, json: { ok: true } },
      ]),
      one('cart', flat['listing.demo.emptyCart'], 'GET', '/api/cart', [{ type: 'response', status: 200, json: { items: [] } }]),
      one('search', flat['listing.demo.slowSearch'], 'GET', '/api/search', [{ type: 'response', status: 200, json: { results: [] }, delay: 2000 }]),
      one('limit', flat['listing.demo.rateLimited'], 'GET', '/api/products', [{ type: 'response', status: 429, json: { error: 'too_many_requests' } }]),
      one('login', flat['listing.demo.loginExpired'], 'GET', '/api/me', [{ type: 'response', status: 401, json: { error: 'session_expired' } }]),
    ],
  };
}

/** Every text a person can read on the page (as e2e/language.spec.ts `readable`). */
const readable = (page) =>
  page.evaluate(() => {
    const out = new Set();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement;
      if (!el || /^(SCRIPT|STYLE|NOSCRIPT)$/.test(el.tagName)) continue;
      const text = n.textContent.replace(/\s+/g, ' ').trim();
      if (text && (el.tagName === 'OPTION' || el.getClientRects().length > 0)) out.add(text);
    }
    for (const el of document.querySelectorAll('[aria-label],[title],[placeholder],[alt]'))
      for (const a of ['aria-label', 'title', 'placeholder', 'alt']) {
        const v = el.getAttribute(a)?.replace(/\s+/g, ' ').trim();
        if (v) out.add(v);
      }
    return [...out];
  });

/**
 * Starts the browser and the demo site. `register(close)` is told how to stop each; `tmp(dir)` how to remove a folder.
 * @returns {Promise<{ captureLanguage(lang: string, flat: Record<string, string>): Promise<{ shots: Record<string, Buffer>, stale: string[] }> }>}
 */
export async function startCapture({ register, tmp }) {
  const { chromium } = requireExt('@playwright/test');
  // The demo site: a page, and real answers for the demo paths (the mocks answer instead).
  const server = createServer((req, res) => {
    if (req.url?.startsWith('/api/')) res.setHeader('content-type', 'application/json').end('{"real":true}');
    else res.setHeader('content-type', 'text/html').end('<!doctype html><title>Demo shop</title><p>Demo shop');
  });
  register(() => new Promise((done) => (server.closeAllConnections(), server.close(() => done(undefined)))));
  // A fixed port, so the address in the log shot is the same on every run (any free port if it is taken).
  const listen = (port) => new Promise((done, fail) => (server.once('error', fail), server.listen(port, '127.0.0.1', () => (server.off('error', fail), done(undefined)))));
  await listen(DEMO_PORT).catch(() => listen(0));
  const site = `http://127.0.0.1:${server.address().port}`;

  const profile = mkdtempSync(join(tmpdir(), 'stubstage-store-profile-'));
  tmp(profile);
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    locale: 'en-US',
    timezoneId: 'Europe/London',
    colorScheme: 'light',
    deviceScaleFactor: SCALE,
    viewport: { width: 420, height: 800 },
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
    args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`, '--hide-scrollbars'],
  });
  register(() => context.close());
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const base = worker.url().replace(/[^/]*$/, '');
  const live = async () => worker.evaluate(async () => 'stubstage:live' in (await chrome.storage.local.get()));
  for (let i = 0; i < 100 && !(await live()); i++) await new Promise((r) => setTimeout(r, 100));
  if (!(await live())) throw new Error('the extension did not start');
  const { englishOf, messagePattern } = await import('../e2e/english.ts');

  /** A page of the extension, sized, then given a moment to settle after `ready`. */
  const open = async (url, width, height, ready) => {
    const page = await context.newPage();
    await page.setViewportSize({ width, height });
    await page.goto(url);
    await ready(page);
    await page.evaluate(() => document.fonts.ready);
    return page;
  };
  const still = (page) => page.waitForTimeout(300);

  return {
    async captureLanguage(lang, flat) {
      const shots = {};
      const stale = [];
      await worker.evaluate(([k, v]) => chrome.storage.local.set({ [k]: v }), [LANG, lang]);
      await worker.evaluate(async ([key, value]) => {
        await chrome.storage.local.set({ [key]: value });
        await globalThis.stubstage.syncLive();
      }, [DATA, demoData(flat)]);

      // The demo page makes a few requests, so the log has rows (the mocks answer them, the real server answers one).
      const demo = await context.newPage();
      await demo.goto(`${site}/`);
      await demo.evaluate(async () => {
        const call = (path, method = 'GET') => fetch(path, { method }).then((r) => r.status);
        await call('/api/cart');
        await call('/api/checkout', 'POST');
        await call('/api/checkout', 'POST');
        await call('/api/me');
        await call('/api/products');
        await call('/api/real');
      });
      const tab = await worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u)).id, `${site}/`);
      // English left on the page: text that is a message of en.json and is not what any message of this language renders to
      // (a translation can equal the English: "Import", "Status", "JSON").
      const own = Object.values(flat).map((m) => messagePattern(m));
      const check = async (name, page) =>
        stale.push(...(await readable(page)).flatMap((t) => (lang !== 'en' && englishOf(t).length && !own.some((p) => p.test(t)) ? [`${name}: ${t} <- ${englishOf(t).join(', ')}`] : [])));

      const panel = await open(`${base}sidepanel.html?tab=${tab}`, 420, 800, (p) => p.locator('[data-open="checkout"]').waitFor());
      await still(panel);
      shots['panel-mocks'] = await panel.screenshot({ type: 'png', animations: 'disabled', caret: 'hide' });
      await check('panel-mocks', panel);

      await panel.locator('[data-open="checkout"]').click();
      await panel.locator('section.editor').waitFor();
      // The cues are below the fold of the form: bring them to the top.
      await panel.locator('#f-cues-h').first().evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'instant' }));
      await still(panel);
      shots['panel-cues'] = await panel.screenshot({ type: 'png', animations: 'disabled', caret: 'hide' });
      await check('panel-cues', panel);
      await panel.close();

      const log = await open(`${base}sidepanel.html?tab=${tab}`, 420, 800, (p) => p.locator('[data-open="checkout"]').waitFor());
      await log.locator('#tab-Log').click();
      await log.locator('.logrow').first().waitFor();
      await log.locator('ul.log').evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'instant' }));
      await still(log);
      shots['panel-log'] = await log.screenshot({ type: 'png', animations: 'disabled', caret: 'hide' });
      await check('panel-log', log);
      await log.close();

      const popup = await open(`${base}popup.html?tab=${tab}`, 340, 340, (p) => p.locator('.popup').waitFor());
      await still(popup);
      shots.popup = await popup.screenshot({ type: 'png', animations: 'disabled', caret: 'hide' });
      await check('popup', popup);
      await popup.close();

      const settings = await open(`${base}options.html`, 440, 600, (p) => p.locator('main.settings').waitFor());
      // The language picker is the point of this shot: bring it into the middle.
      await settings.locator('main.settings select').first().evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await still(settings);
      shots.settings = await settings.screenshot({ type: 'png', animations: 'disabled', caret: 'hide' });
      await check('settings', settings);
      await settings.close();

      await demo.close();
      return { shots, stale };
    },
  };
}
export const removeDir = (d) => rmSync(d, { recursive: true, force: true });
