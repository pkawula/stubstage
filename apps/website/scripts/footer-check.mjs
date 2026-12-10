// @ts-check
// Sticky-footer check in a real browser: on the short 404 page the footer's bottom edge is the viewport bottom; on a long page (/playground)
// it is the document bottom (gh-38 AC-12). The three docs pages too (gh-39a AC-9), and /compare and /compare/mokku (gh-40a AC-7), /articles and /articles/test-polling (gh-40b AC-6), with `checkDocs` for the menu and search in a browser.
// Playwright comes from the extension workspace (already in the lockfile); no new dependency here.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PATHS = [
  { path: '/does-not-exist', name: '404' },
  { path: '/playground', name: 'playground' },
  { path: '/docs', name: 'docs' },
  { path: '/docs/first-mock', name: 'docs-first-mock' },
  { path: '/docs/test-lab', name: 'docs-test-lab' },
  { path: '/docs/limits', name: 'docs-limits' },
  { path: '/docs/where-keys-are-kept', name: 'docs-keys' },
  { path: '/compare', name: 'compare' },
  { path: '/compare/mokku', name: 'compare-mokku' },
  { path: '/articles', name: 'articles' },
  { path: '/articles/test-polling', name: 'article-test-polling' },
];
const VIEWPORTS = [
  { width: 1280, height: 1000 },
  { width: 360, height: 800 },
];

/**
 * @param {string} baseUrl
 * @param {{ shotDir?: string, tag?: string }} [opts] screenshots go to shotDir as <page>-<w>x<h>-<tag>.png
 */
export async function checkFooter(baseUrl, opts = {}) {
  const req = createRequire(fileURLToPath(new URL('../../extension/package.json', import.meta.url)));
  const { chromium } = req('@playwright/test');
  const browser = await chromium.launch();
  try {
    if (opts.shotDir) mkdirSync(opts.shotDir, { recursive: true });
    /** @type {string[]} */
    const errors = [];
    for (const { path, name } of PATHS) {
      for (const vp of VIEWPORTS) {
        const page = await browser.newPage({ viewport: vp });
        await page.goto(new URL(path, baseUrl).href);
        const m = await page.evaluate(() => ({
          bottom: document.querySelector('body > footer')?.getBoundingClientRect().bottom ?? -1,
          vh: window.innerHeight,
          scrollH: document.documentElement.scrollHeight,
        }));
        if (opts.shotDir) await page.screenshot({ path: `${opts.shotDir}/${name}-${vp.width}x${vp.height}-${opts.tag ?? 'after'}.png` });
        await page.close();
        // Short page: footer bottom is the viewport bottom. Long page: it is the document bottom.
        const want = Math.max(m.vh, m.scrollH);
        if (Math.abs(m.bottom - want) > 0.5) errors.push(`footer check: ${name} at ${vp.width}x${vp.height}: footer bottom ${m.bottom}, want ${want}`);
      }
    }
    if (errors.length) throw new Error(errors.join('\n'));
  } finally {
    await browser.close();
  }
}

/** Playwright's chromium from the extension workspace. */
function chromiumLauncher() {
  const req = createRequire(fileURLToPath(new URL('../../extension/package.json', import.meta.url)));
  return req('@playwright/test').chromium;
}

/**
 * The docs menu and search in a real browser (gh-39a AC-2, AC-7). At 1280 the menu is a side column of links 44 px tall or more, the
 * current one marked; at 360 it is a closed "Docs menu" above the page that opens, and nothing scrolls sideways. Typing in the search
 * field loads the engine from this site only, lists a matching page with a count, and Esc clears it. No cookie, no storage.
 * @param {string} baseUrl
 * @param {{ shotDir?: string }} [opts]
 */
export async function checkDocs(baseUrl, opts = {}) {
  const browser = await chromiumLauncher().launch();
  try {
    /** @type {string[]} */
    const errors = [];
    const host = new URL(baseUrl).host;
    for (const path of ['/docs', '/docs/first-mock', '/docs/test-lab']) {
      const wide = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
      await wide.goto(new URL(path, baseUrl).href);
      const d = await wide.evaluate(() => {
        const links = [...document.querySelectorAll('nav[aria-label="Docs"] > a')];
        const main = document.querySelector('main')?.getBoundingClientRect();
        const nav = document.querySelector('nav[aria-label="Docs"]')?.getBoundingClientRect();
        const cur = document.querySelector('nav[aria-label="Docs"] a[aria-current="page"]');
        return {
          heights: links.map((a) => a.getBoundingClientRect().height),
          visible: links.every((a) => a.getBoundingClientRect().width > 0),
          side: !!main && !!nav && nav.right <= main.left + 1 && Math.abs(nav.top - main.top) < 60,
          bg: cur ? getComputedStyle(cur).backgroundColor : '',
          weight: cur ? getComputedStyle(cur).fontWeight : '',
        };
      });
      if (d.heights.length !== 11) errors.push(`${path} 1280: ${d.heights.length} docs links, want 11`);
      if (d.heights.some((/** @type {number} */ h) => h < 44)) errors.push(`${path} 1280: a docs link is under 44 px tall`);
      if (!d.visible || !d.side) errors.push(`${path} 1280: the docs menu is not a visible side column`);
      if (d.bg !== 'rgb(255, 226, 122)' || Number(d.weight) < 700) errors.push(`${path} 1280: the current link is not #FFE27A and bold (${d.bg}, ${d.weight})`);
      await wide.close();
      const narrow = await browser.newPage({ viewport: { width: 360, height: 800 } });
      await narrow.goto(new URL(path, baseUrl).href);
      const n = await narrow.evaluate(() => {
        const details = document.querySelector('details.docs-menu');
        const navVisible = document.querySelector('nav[aria-label="Docs"]')?.checkVisibility() ?? false;
        const main = document.querySelector('main')?.getBoundingClientRect();
        const sum = details?.getBoundingClientRect();
        return { open: details?.hasAttribute('open'), navVisible, above: !!sum && !!main && sum.bottom <= main.top + 1, sideways: document.documentElement.scrollWidth > window.innerWidth };
      });
      if (n.open || n.navVisible) errors.push(`${path} 360: the docs menu is not closed`);
      if (!n.above) errors.push(`${path} 360: the docs menu is not above the page`);
      if (n.sideways) errors.push(`${path} 360: the page scrolls sideways`);
      await narrow.click('details.docs-menu > summary');
      const opened = await narrow.evaluate(() => document.querySelector('nav[aria-label="Docs"]')?.checkVisibility() ?? false);
      if (!opened) errors.push(`${path} 360: Docs menu does not open`);
      if (opts.shotDir) await narrow.screenshot({ path: `${opts.shotDir}/${path.replace(/\//g, '-').slice(1)}-menu-open-360.png` });
      await narrow.close();
    }
    // Search: lazy engine, own host only, no cookie or storage.
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
    const page = await ctx.newPage();
    /** @type {string[]} */
    const urls = [];
    page.on('request', (/** @type {any} */ r) => urls.push(r.url()));
    await page.goto(new URL('/docs', baseUrl).href);
    await page.waitForSelector('[data-search]:not([hidden])');
    if (urls.some((u) => u.includes('/pagefind/'))) errors.push('search: the engine loaded before anyone typed');
    await page.fill('#docs-search', 'm');
    if (urls.some((u) => u.includes('/pagefind/'))) errors.push('search: one character loaded the engine');
    await page.fill('#docs-search', 'lab');
    await page.waitForFunction(() => /result/.test(document.querySelector('[data-search-count]')?.textContent ?? ''), null, { timeout: 8000 }).catch(() => errors.push('search: no result count for "lab"'));
    const found = await page.evaluate(() => ({
      count: document.querySelector('[data-search-count]')?.textContent ?? '',
      status: document.querySelector('[data-search-count]')?.getAttribute('role'),
      links: [...document.querySelectorAll('[data-search-results] a')].map((a) => ({ href: a.getAttribute('href'), title: a.querySelector('b')?.textContent, excerpt: a.querySelector('span')?.textContent })),
    }));
    if (found.status !== 'status') errors.push('search: the count has no role="status"');
    if (!found.links.length || found.links.some((/** @type {any} */ l) => !l.href?.startsWith('/docs') || !l.title || !l.excerpt)) errors.push(`search: results for "lab" are wrong: ${JSON.stringify(found.links)}`);
    if (!/^\d+ results?$/.test(found.count)) errors.push(`search: count is "${found.count}"`);
    await page.keyboard.press('Tab');
    const tabbed = await page.evaluate(() => !!document.activeElement?.closest('[data-search-results]'));
    if (!tabbed) errors.push('search: results are not reachable by Tab');
    await page.fill('#docs-search', 'zzzqqq');
    await page.waitForFunction(() => /No results/.test(document.querySelector('[data-search-count]')?.textContent ?? ''), null, { timeout: 8000 }).catch(() => errors.push('search: no "No results" line'));
    const none = await page.evaluate(() => document.querySelector('[data-search-count]')?.textContent);
    if (none !== 'No results for “zzzqqq”') errors.push(`search: empty line is "${none}"`);
    if (opts.shotDir) await page.screenshot({ path: `${opts.shotDir}/docs-search-1280.png` });
    await page.focus('#docs-search');
    await page.keyboard.press('Escape');
    const cleared = await page.evaluate(() => ({ v: document.querySelector('input')?.value, n: document.querySelectorAll('[data-search-results] li').length, c: document.querySelector('[data-search-count]')?.textContent }));
    if (cleared.v !== '' || cleared.n !== 0 || cleared.c !== '') errors.push(`search: Esc did not clear (${JSON.stringify(cleared)})`);
    const foreign = urls.filter((u) => new URL(u).host !== host);
    if (foreign.length) errors.push(`search: requests to another host: ${foreign.join(', ')}`);
    if (!urls.some((u) => u.includes('/pagefind/pagefind.js'))) errors.push('search: the engine never loaded');
    const stored = await page.evaluate(() => ({ ls: localStorage.length, ss: sessionStorage.length, cookie: document.cookie }));
    if (stored.ls || stored.ss || stored.cookie) errors.push(`search: storage or cookie used: ${JSON.stringify(stored)}`);
    if ((await ctx.cookies()).length) errors.push('search: the browser holds a cookie');
    await ctx.close();
    if (errors.length) throw new Error(errors.join('\n'));
  } finally {
    await browser.close();
  }
}
