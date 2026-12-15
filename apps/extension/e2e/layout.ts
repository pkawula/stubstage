import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { BrowserContext } from '@playwright/test';
import { expect, stored, type Page, type Worker } from './fixtures';

// gh-58d2: helpers for the long-word and right-to-left layout tests (pseudo-locales en-XL, en-XA and ar-XB, dev and test builds only).
const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
export const LANG = 'stubstage:lang';
export const WITHIN = { timeout: 1000, intervals: [25, 50, 100] };
export const base = (worker: Worker) => worker.url().replace(/[^/]*$/, '');
export const tabOf = (worker: Worker, url: string) => worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))!.id!, url);
export const setLang = (worker: Worker, value: unknown) => worker.evaluate(([k, v]) => (v === undefined ? chrome.storage.local.remove(k as string) : chrome.storage.local.set({ [k as string]: v })), [LANG, value] as const);
export const htmlLang = (page: Page) => page.evaluate(() => document.documentElement.lang);
export const htmlDir = (page: Page) => page.evaluate(() => document.documentElement.dir);
export const savedData = (worker: Worker) => stored(worker);

export const popupFor = async (context: BrowserContext, worker: Worker, url: string, extra = '') => {
  const page = await context.newPage();
  await page.goto(`${base(worker)}popup.html?tab=${await tabOf(worker, url)}${extra}`);
  return page;
};
export const panelFor = async (context: BrowserContext, worker: Worker, url: string, extra = '') => {
  const page = await context.newPage();
  await page.goto(`${base(worker)}sidepanel.html?tab=${await tabOf(worker, url)}${extra}`);
  return page;
};
export const settingsPage = async (context: BrowserContext, worker: Worker) => {
  const page = await context.newPage();
  await page.goto(`${base(worker)}options.html`);
  return page;
};
export const panelTab = (page: Page, name: string) => page.getByRole('tab', { name });

/** Switches the language of every open page, live, and waits until `page` shows it (`lang` and `dir`). */
export async function speak(worker: Worker, page: Page, lang: string) {
  await setLang(worker, lang === 'en' ? 'auto' : lang);
  await expect.poll(() => htmlLang(page), WITHIN).toBe(lang);
}

export async function axe(page: Page) {
  await page.evaluate(AXE);
  const result = await page.evaluate(() =>
    (globalThis as unknown as { axe: { run(c: unknown, o: unknown): Promise<{ violations: { id: string; nodes: { html: string }[] }[] }> } }).axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
    }),
  );
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html.slice(0, 160)).join(' | ')}`)).toEqual([]);
}
export async function axeBoth(page: Page, label: string) {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    try {
      await axe(page);
    } catch (e) {
      throw new Error(`${label} (${scheme}): ${(e as Error).message}`);
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

/**
 * Elements that clip their text on purpose (the text is cut at the box and the box is the whole message), each with the reason.
 * Everything else that clips text is a layout bug (AC-4).
 */
export const CLIPS_ON_PURPOSE: { selector: string; reason: string }[] = [
  { selector: '.sr-only, .sr, .ai-live, .fill-status:empty', reason: 'visually hidden text for screen readers: 1 px box by design' },
];

/** What a page shows that does not fit: a horizontal scroll of the page, or an element that hides its overflow while its text is wider (or taller) than the box. */
export function clipping(page: Page) {
  return page.evaluate((allowed) => {
    const out: string[] = [];
    const root = document.documentElement;
    if (root.scrollWidth > root.clientWidth) out.push(`page scrolls sideways: ${root.scrollWidth} > ${root.clientWidth}`);
    const hides = (v: string) => v === 'hidden' || v === 'clip';
    for (const el of document.body.querySelectorAll<HTMLElement>('*')) {
      if (el.matches('input, textarea, select, option, script, style, svg, svg *')) continue;
      if (!el.getClientRects().length || !(el.textContent ?? '').trim()) continue;
      const css = getComputedStyle(el);
      const x = hides(css.overflowX);
      const y = hides(css.overflowY);
      if (!x && !y) continue;
      const wide = x && el.scrollWidth > el.clientWidth + 1;
      const tall = y && el.scrollHeight > el.clientHeight + 1;
      if (!wide && !tall) continue;
      if (allowed.some((s) => el.matches(s))) continue;
      out.push(`${el.tagName.toLowerCase()}${typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/).join('.') : ''} "${(el.textContent ?? '').trim().slice(0, 40)}" ${el.scrollWidth}x${el.scrollHeight} in ${el.clientWidth}x${el.clientHeight}`);
    }
    return out;
  }, CLIPS_ON_PURPOSE.map((c) => c.selector));
}

/** With `LAYOUT_SHOTS=<folder>` set, every checked state is also saved as a screenshot (for the manual checks). */
export async function shot(page: Page, name: string) {
  const dir = process.env.LAYOUT_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${name.replace(/[^a-zA-Z0-9._-]+/g, '-')}.png`), fullPage: true });
}

export const m = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: id,
  enabled: true,
  match: { methods: ['GET'], url: { type: 'exact', value: `/api/${id}` } },
  sequence: { pick: 'order', cues: [{ type: 'response', status: 200 }] },
  ...over,
});
export const two = (id: string, over: Record<string, unknown> = {}) => m(id, { sequence: { pick: 'order', cues: [{ type: 'response', status: 200 }, { type: 'response', status: 500 }] }, ...over });
export const stream = (id: string, over: Record<string, unknown> = {}) =>
  m(id, { sequence: { pick: 'order', cues: [{ type: 'stream', kind: 'fetch', format: 'sse', steps: [{ do: 'send', text: 'hello' }, { do: 'wait', ms: 200 }, { do: 'send', text: 'again' }], end: 'close' }, { type: 'response', status: 200 }] }, ...over });
export const scenes = [{ id: 's1', name: 'Checkout fails', enabled: true }, { id: 's2', name: 'Chat', enabled: false }];

/** A small HAR: three calls to one path and one to another. */
export const HAR = JSON.stringify({
  log: {
    version: '1.2',
    creator: { name: 'WebInspector', version: '1' },
    entries: [
      ['GET', 'https://shop.test/api/orders/1042', 200, '{"status":"preparing"}'],
      ['GET', 'https://shop.test/api/orders/1042', 503, ''],
      ['GET', 'https://shop.test/api/me', 200, '{"name":"Ann"}'],
      ['POST', 'https://shop.test/api/cart', 201, '{"ok":true}'],
    ].map(([method, url, status, body], i) => ({
      startedDateTime: new Date(Date.UTC(2026, 11, 1, 10, 0, i)).toISOString(),
      request: { method, url, httpVersion: 'HTTP/1.1', headers: [], cookies: [], queryString: [], headersSize: -1, bodySize: 0 },
      response: { status, statusText: 'OK', httpVersion: 'HTTP/1.1', headers: [], cookies: [], content: { size: 10, mimeType: 'application/json', text: body }, redirectURL: '', headersSize: -1, bodySize: -1 },
      cache: {},
      timings: { send: 0, wait: 1, receive: 0 },
      time: 1,
    })),
  },
});
export const OPENAPI = `openapi: 3.1.0
info: { title: Pets API, version: 2.3.0 }
paths:
  /pets:
    get:
      tags: [pets]
      summary: List pets
      responses:
        '200': { description: ok, content: { application/json: { example: [{ id: 1 }] } } }
        '500': { description: boom }
  /pets/{id}:
    get:
      tags: [pets]
      operationId: getPet
      responses:
        '200': { description: ok }
  /health:
    get:
      responses: {}
`;
export const importInput = (page: Page) => page.locator('input[type=file]').first();
