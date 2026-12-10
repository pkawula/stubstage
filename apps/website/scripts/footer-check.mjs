// @ts-check
// Sticky-footer check in a real browser: on the short 404 page the footer's bottom edge is the viewport bottom.
// Playwright comes from the extension workspace (already in the lockfile); no new dependency here.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const VIEWPORTS = [
  { width: 1280, height: 1000 },
  { width: 360, height: 800 },
];

/**
 * @param {string} baseUrl
 * @param {{ shotDir?: string, tag?: string }} [opts] screenshots go to shotDir as 404-<w>x<h>-<tag>.png
 */
export async function checkFooter(baseUrl, opts = {}) {
  const req = createRequire(fileURLToPath(new URL('../../extension/package.json', import.meta.url)));
  const { chromium } = req('@playwright/test');
  const browser = await chromium.launch();
  try {
    if (opts.shotDir) mkdirSync(opts.shotDir, { recursive: true });
    /** @type {string[]} */
    const errors = [];
    for (const vp of VIEWPORTS) {
      const page = await browser.newPage({ viewport: vp });
      await page.goto(new URL('/does-not-exist', baseUrl).href);
      const m = await page.evaluate(() => ({
        bottom: document.querySelector('body > footer')?.getBoundingClientRect().bottom ?? -1,
        vh: window.innerHeight,
        scrollH: document.documentElement.scrollHeight,
      }));
      if (opts.shotDir) await page.screenshot({ path: `${opts.shotDir}/404-${vp.width}x${vp.height}-${opts.tag ?? 'after'}.png` });
      await page.close();
      // Short page: footer bottom is the viewport bottom. Long page: it is the document bottom.
      const want = Math.max(m.vh, m.scrollH);
      if (Math.abs(m.bottom - want) > 0.5) errors.push(`footer check: 404 at ${vp.width}x${vp.height}: footer bottom ${m.bottom}, want ${want}`);
    }
    if (errors.length) throw new Error(errors.join('\n'));
  } finally {
    await browser.close();
  }
}
