// Short 03 (#174): a slow API and a request that never answers. Own mock file: /api/slow?ms=0 answers after 3 s, ?ms=50 never
// answers (timeout fault). Lab cases faults/delay (3 s: the row shows "..." and then ~3000 ms) and faults/timeout-abort (the
// page aborts after 1 s). No spinner UI in the lab: the pending row is the visual.

/** @param {import('@playwright/test').Page} page */
const rows = (page) => page.locator('[data-lab-requests] tbody tr:not([data-frames])');

// The lab table wraps the long URL into tall rows; shorten the URL cell (display only).
const COMPACT = '[data-lab-requests] td:nth-child(2){max-width:70px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;word-break:normal} [data-lab-requests] td,[data-lab-requests] th{padding-top:2px!important;padding-bottom:2px!important}';

/** @type {import('../../shorts-lib.mjs').Short} */
export default {
  nn: '03',
  slug: 'slow-api',
  casePath: '/cases/faults/delay',
  extraCasePaths: ['/cases/faults/timeout-abort'],
  build: 'prod',
  coverAt: 6,
  scenes: [
    { id: 'slow', dur: 12, kind: 'rec', caption: 's1' },
    { id: 'abort', dur: 10, kind: 'rec', caption: 's2' },
    { id: 'end', dur: 3, kind: 'end', caption: 's3' },
  ],
  /** @param {any} ctx */
  flows(ctx) {
    const { sleep, toLive, runCase, pageTo, panelTo, importMocks, gotoCase, openTab } = ctx;
    return {
      // The mock waits 3 s: the first row stays pending ("..."), then shows the time.
      slow: {
        setup: async (/** @type {any} */ { page, panel }) => {
          await importMocks(panel, 'slow.stubstage.json');
          await openTab(panel, 'Mocks');
          await sleep(500);
          await panelTo(panel.locator('h3').first(), 60);
          await page.addStyleTag({ content: COMPACT });
          await toLive(page, 55);
        },
        act: async (/** @type {any} */ { page }) => {
          await sleep(1000);
          const done = runCase(page);
          await sleep(800);
          await pageTo(page.locator('[data-lab-requests]'));
          await page.locator('[data-lab-requests] tr[data-pending]').first().waitFor({ timeout: 3000 });
          await sleep(1500);
          await done;
          const ms = Number((await rows(page).first().locator('td:nth-child(4)').innerText()).trim());
          if (!(ms >= 2900 && ms < 6000)) throw new Error(`the slow row should show about 3000 ms, it shows ${ms}`);
          await sleep(2500);
        },
      },
      // The next case: the request never gets an answer, the page gives up after 1 s.
      abort: {
        setup: async (/** @type {any} */ stage) => {
          await gotoCase(stage, '/cases/faults/timeout-abort');
          await stage.page.addStyleTag({ content: COMPACT });
          await toLive(stage.page, 55);
        },
        act: async (/** @type {any} */ { page }) => {
          await sleep(1000);
          const done = runCase(page);
          // the page aborts after 1 s: no scrolling while the row is pending
          await page.locator('[data-lab-requests] tr[data-pending]').first().waitFor({ timeout: 3000 });
          await done;
          await sleep(600);
          await pageTo(page.locator('[data-lab-requests]'));
          const status = (await rows(page).first().locator('td:nth-child(3)').innerText()).trim();
          if (/^2\d\d$/.test(status)) throw new Error(`the request should never be answered, status ${status}`);
          await sleep(3000);
        },
      },
    };
  },
};
