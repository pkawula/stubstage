// Short 08 (#179): the Log tab says which mock answered each request. The lab case basics/fetch-json runs with the case's own
// mock file (copied here, never fetched), then the Log tab lists the request as answered by the mock, the Filter narrows it by
// text, and "Copy as JSON" copies the entries with a toast. The filter is text only (no "by mock" control is used).

/** @type {import('../../shorts-lib.mjs').Short} */
export default {
  nn: '08',
  slug: 'log-copy-json',
  casePath: '/cases/basics/fetch-json',
  build: 'prod',
  coverAt: 15,
  scenes: [
    { id: 'run', dur: 6, kind: 'rec', caption: 's1' },
    { id: 'log', dur: 7, kind: 'rec', caption: 's2' },
    { id: 'filter', dur: 5, kind: 'rec', caption: 's3' },
    { id: 'copy', dur: 6, kind: 'rec', caption: 's4' },
    { id: 'end', dur: 3, kind: 'end', caption: 's5' },
  ],
  /** @param {any} ctx */
  flows(ctx) {
    const { compactTable, t, sleep, toLive, runCase, openTab, importMocks, pageTo, panelTo } = ctx;
    return {
      // The case's mock file is imported off camera; the page runs and the table shows the mock answering.
      run: {
        setup: async (/** @type {any} */ { page, panel }) => {
          await importMocks(panel, 'fetch-json.stubstage.json');
          await openTab(panel, 'Mocks');
          await compactTable(page);
          await toLive(page, 55);
        },
        act: async (/** @type {any} */ { page }) => {
          await sleep(1000);
          const verdict = await runCase(page);
          if (verdict !== 'pass') throw new Error(`with the mock the case should pass, it says "${verdict}"`);
          await pageTo(page.locator('[data-lab-requests]'));
          await sleep(2000);
        },
      },
      // The Log tab: who answered.
      log: {
        act: async (/** @type {any} */ { panel }) => {
          await sleep(500);
          await openTab(panel, 'Log');
          await panel.locator('ul.log').first().waitFor();
          await sleep(500);
          await panel.evaluate(() => {
            const row = document.querySelector('ul.log li[data-who="mock"]') ?? document.querySelector('ul.log');
            if (row) window.scrollTo({ top: row.getBoundingClientRect().top + window.scrollY - 110, behavior: 'smooth' });
          });
          await sleep(4500);
        },
      },
      // Filter by text.
      filter: {
        act: async (/** @type {any} */ { panel }) => {
          await panel.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
          await sleep(700);
          await panel.getByLabel(t.rx('log.filter')).pressSequentially('greeting', { delay: 70 });
          await sleep(500);
          await panel.evaluate(() => {
            const list = document.querySelector('ul.log');
            if (list) window.scrollTo({ top: list.getBoundingClientRect().top + window.scrollY - 120, behavior: 'smooth' });
          });
          await sleep(2200);
        },
      },
      // Copy as JSON: the toast says how many entries were copied.
      copy: {
        act: async (/** @type {any} */ { panel, context }) => {
          await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
          await sleep(600);
          const more = panel.getByRole('button', { name: t.rx('log.more') });
          await panelTo(more, 20);
          await more.click();
          const copy = panel.getByRole('menuitem', { name: t.rx('log.copyJson') });
          await copy.waitFor();
          await sleep(800);
          await copy.click();
          const copied = new RegExp([1, 2, 3, 4, 5].map((n) => t.rx('log.jsonCopied', { n }).source).join('|'), 'u');
          const toast = panel.getByRole('status').filter({ hasText: copied }).first();
          await toast.waitFor();
          await sleep(2500);
        },
      },
    };
  },
};
