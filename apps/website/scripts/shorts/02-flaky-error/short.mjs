// Short 02 (#173): reproduce a flaky error on demand. An own mock answers 200, 200, 500 by call number, so the third call of
// the page fails every time. Lab case sequences/call-ranges (its own mock file differs: A/B cues). The case's verdict
// fails with this mock; the short shows the request table and keeps the verdict out of view.

/** Status cells of the request table, in row order. @param {import('@playwright/test').Page} page */
const statuses = (page) => page.locator('[data-lab-requests] tbody tr:not([data-frames]) td:nth-child(3)').allInnerTexts();

/** @param {import('@playwright/test').Page} page @param {string[]} want */
async function expectStatuses(page, want) {
  const got = (await statuses(page)).map((s) => s.trim());
  if (JSON.stringify(got.slice(0, want.length)) !== JSON.stringify(want)) throw new Error(`the table should start with ${want.join(', ')}, it has ${got.join(', ')}`);
}

// The lab table wraps the long URL into tall rows; in a 240 px window only one row would show. Shorten the URL cell (display only).
const COMPACT = '[data-lab-requests] td:nth-child(2){max-width:70px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;word-break:normal} [data-lab-requests] td,[data-lab-requests] th{padding-top:2px!important;padding-bottom:2px!important}';

/** @type {import('../../shorts-lib.mjs').Short} */
export default {
  nn: '02',
  slug: 'flaky-error',
  casePath: '/cases/sequences/call-ranges',
  build: 'prod',
  coverAt: 17,
  scenes: [
    { id: 'mock', dur: 9, kind: 'rec', caption: 's1' },
    { id: 'run', dur: 9, kind: 'rec', caption: 's2' },
    { id: 'again', dur: 6, kind: 'rec', caption: 's3' },
    { id: 'end', dur: 3, kind: 'end', caption: 's4' },
  ],
  /** @param {any} ctx */
  flows(ctx) {
    const { sleep, toLive, runCase, openTab, pageTo, panelTo, importMocks } = ctx;
    const run = async (/** @type {any} */ page) => {
      await toLive(page, 55);
      await sleep(700);
      await runCase(page); // the verdict is not asserted nor shown: the table is
      await pageTo(page.locator('[data-lab-requests]'));
      await expectStatuses(page, ['200', '200', '500', '500']);
    };
    return {
      // One mock: calls 1-2 answer 200, call 3 answers 500.
      mock: {
        setup: async (/** @type {any} */ { page }) => {
          await page.addStyleTag({ content: COMPACT });
          await toLive(page, 55);
        },
        act: async (/** @type {any} */ { panel }) => {
          await sleep(1200);
          await importMocks(panel, 'flaky.stubstage.json');
          await sleep(600);
          await openTab(panel, 'Mocks');
          await sleep(700);
          await panelTo(panel.locator('h3').first(), 60);
          await sleep(1800);
        },
      },
      // Run: the table fills with 200, 200, 500.
      run: {
        act: async (/** @type {any} */ { page }) => {
          await run(page);
          await sleep(3500);
        },
      },
      // Again: the same three answers, every time.
      again: {
        act: async (/** @type {any} */ { page }) => {
          await run(page);
          await sleep(2500);
        },
      },
    };
  },
};
