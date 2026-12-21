// Store images (#145): composes the templates (store-templates/) with captions and captures of the real extension in a plain Chromium.
// No network: the page is served from disk by a route handler (no server to stop), the fonts come from the @fontsource packages.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findOverflows, keysOfTemplate, resolveCaptions, toRgbPng } from './store-assets-lib.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
export const TEMPLATES = join(here, 'store-templates');
const requireExt = createRequire(join(here, '..', 'package.json'));
const ORIGIN = 'http://store.local';
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff' };
const fontsDir = (pkg) => dirname(requireExt.resolve(`@fontsource/${pkg}/package.json`));

/** Maps a request path of the template page to a file: `/fonts/<pkg>/...` is a font package, anything else a template file. */
export function fileFor(pathname) {
  const m = /^\/fonts\/([a-z-]+)\/(.+)$/.exec(pathname);
  const root = m ? fontsDir(m[1]) : TEMPLATES;
  const file = normalize(join(root, m ? m[2] : pathname));
  return file.startsWith(root + sep) ? file : undefined;
}

/** Measures every caption box on the page (run in the browser). */
const measure = () => {
  const art = document.querySelector('.artboard').getBoundingClientRect();
  return [...document.querySelectorAll('[data-key]')].map((el) => {
    // A word wider than its box wraps in the picture (overflow-wrap), so it is measured without that rescue. Japanese may break anywhere.
    const wrap = el.style.overflowWrap;
    if (!el.matches(':lang(ja)')) el.style.overflowWrap = 'normal';
    const r = el.getBoundingClientRect();
    const box = {
      key: el.getAttribute('data-key'),
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      height: r.height,
      lineHeight: parseFloat(getComputedStyle(el).lineHeight),
      maxLines: Number(el.getAttribute('data-max-lines')) || undefined,
      left: r.left - art.left,
      top: r.top - art.top,
      right: r.right - art.left,
      bottom: r.bottom - art.top,
    };
    el.style.overflowWrap = wrap;
    return box;
  });
};

/** Opens a plain headless Chromium for the templates. `close()` is safe to call twice. */
export async function openRenderer() {
  const { chromium } = requireExt('@playwright/test');
  const browser = await chromium.launch({ channel: 'chromium', headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
  let closed = false;
  return {
    browser,
    close: async () => {
      if (closed) return;
      closed = true;
      await browser.close().catch(() => {});
    },
  };
}

/**
 * Renders the images of one language into `{ png }` buffers (24-bit RGB).
 * `captures`: `{ name: PNG buffer }` of the real UI. `overrides`: `{ key: text }` replaces a caption (to try an overflow).
 * Returns `{ images: { name: Buffer }, overflows, missing, errors }`; one image failing does not stop the others.
 */
export async function renderLanguage({ browser, lang, flat, captures, images, overrides = {} }) {
  const out = { images: {}, overflows: [], missing: [], errors: [] };
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1, locale: lang, colorScheme: 'light' });
  const stray = [];
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) {
      stray.push(url.href);
      return route.abort();
    }
    const file = fileFor(decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
    try {
      if (!file) throw new Error('outside');
      const ext = file.slice(file.lastIndexOf('.'));
      return await route.fulfill({ status: 200, contentType: TYPES[ext] ?? 'application/octet-stream', body: readFileSync(file) });
    } catch {
      stray.push(url.href);
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });
  try {
    for (const def of images) {
      const page = await context.newPage();
      try {
        const keys = keysOfTemplate(readFileSync(join(TEMPLATES, def.template), 'utf8'));
        const { values, missing } = resolveCaptions({ flat, keys, overrides });
        if (missing.length > 0) {
          out.missing.push(...missing.map((key) => ({ lang, image: def.name, key })));
          continue;
        }
        await page.setViewportSize({ width: def.width, height: def.height });
        await page.goto(`${ORIGIN}/${def.template}`);
        const wanted = await page.evaluate(() => [...document.querySelectorAll('img[data-capture]')].map((i) => i.getAttribute('data-capture')));
        const lacking = wanted.filter((n) => !captures[n]);
        if (lacking.length > 0) throw new Error(`no capture of the extension for ${lacking.join(', ')}`);
        await page.evaluate(
          async ([language, texts, shots]) => {
            document.documentElement.lang = language;
            for (const el of document.querySelectorAll('[data-key]')) {
              el.textContent = texts[el.getAttribute('data-key')];
              el.lang = language;
            }
            for (const img of document.querySelectorAll('img[data-capture]')) {
              img.src = `data:image/png;base64,${shots[img.getAttribute('data-capture')]}`;
              await img.decode();
            }
            const frame = () => new Promise((r) => requestAnimationFrame(() => r(undefined)));
            await frame();
            await document.fonts.ready;
            await frame();
          },
          [lang, values, Object.fromEntries(wanted.map((n) => [n, captures[n].toString('base64')]))],
        );
        const boxes = await page.evaluate(measure);
        out.overflows.push(...findOverflows({ lang, image: def.name, width: def.width, height: def.height, boxes }));
        const png = await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: def.width, height: def.height } });
        out.images[def.name] = toRgbPng(png);
      } catch (e) {
        out.errors.push(`${lang}/${def.name}: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        await page.close().catch(() => {});
      }
    }
    if (stray.length > 0) out.errors.push(`${lang}: the templates asked for files outside the package (no network at render time): ${[...new Set(stray)].join(', ')}`);
  } finally {
    await context.close().catch(() => {});
  }
  return out;
}
