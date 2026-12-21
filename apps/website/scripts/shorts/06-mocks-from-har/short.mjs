// Short 06 (#177): a HAR file from the browser's Network panel becomes mocks. The committed products.har has three recorded
// calls of the lab's GET /api/products (offset 0, 20, 40); the import turns them into one mock with three cues, and the lab
// case data/pagination passes because "Answered by" says mock. The lab serves the page, so there is no offline replay here:
// the short shows the answers coming from the mock, not the network going away.

const MOCK = 'GET /api/products';

/** @type {import('../../shorts-lib.mjs').Short} */
export default {
  nn: '06',
  slug: 'mocks-from-har',
  casePath: '/cases/data/pagination',
  build: 'prod',
  coverAt: 17,
  scenes: [
    { id: 'file', dur: 7, kind: 'rec', caption: 's1' },
    { id: 'pick', dur: 8, kind: 'rec', caption: 's2' },
    { id: 'run', dur: 8, kind: 'rec', caption: 's3' },
    { id: 'end', dur: 3, kind: 'end', caption: 's4' },
  ],
  /** @param {any} ctx */
  flows(ctx) {
    const { compactTable, t, sleep, toLive, runCase, openTab, panelTo, pageTo } = ctx;
    return {
      // The HAR is chosen on the Import tab: the picker lists the recorded request.
      file: {
        setup: async (/** @type {any} */ { page }) => {
          await compactTable(page);
          await toLive(page, 55);
        },
        act: async (/** @type {any} */ { panel }) => {
          await sleep(700);
          await openTab(panel, 'Import');
          await sleep(900);
          await panel.getByLabel(t.rx('importer.file')).setInputFiles(new URL('./products.har', import.meta.url).pathname);
          const list = panel.getByRole('list', { name: t.rx('har.pickTitle') });
          await list.waitFor();
          await panelTo(list, 120);
          await sleep(2500);
        },
      },
      // Pick the request, import it: the mock is listed.
      pick: {
        act: async (/** @type {any} */ { panel, worker }) => {
          const list = panel.getByRole('list', { name: t.rx('har.pickTitle') });
          await list.getByRole('checkbox').first().check();
          await sleep(900);
          const create = panel.getByRole('button', { name: t.rx('har.create', { n: 1 }) });
          await panelTo(create, 150);
          await sleep(600);
          await create.click();
          await panel.getByRole('status').filter({ hasText: t.start('openapi.created') }).first().waitFor();
          await sleep(500);
          await openTab(panel, 'Mocks');
          await sleep(600);
          // The imported mock starts switched off (its scene is on): switch the mock on.
          const mock = panel.getByRole('checkbox', { name: t.rx('mocks.use', { name: MOCK }) });
          await panelTo(mock, 150);
          await sleep(300);
          await mock.click();
          for (let i = 0; i < 40 && !(await mock.isChecked()); i++) await sleep(100);
          if (!(await mock.isChecked())) throw new Error('the mock did not switch on');
          await sleep(900);
          const saved = JSON.stringify(await worker.evaluate(() => chrome.storage.local.get(null)));
          if (!saved.includes('/api/products')) throw new Error('the HAR mock was not saved');
          await sleep(400);
        },
      },
      // Run: all three pages come from the mock.
      run: {
        act: async (/** @type {any} */ { page }) => {
          await toLive(page, 55);
          await sleep(900);
          const verdict = await runCase(page);
          if (verdict !== 'pass') throw new Error(`with the HAR mock the case should pass, it says "${verdict}": ${(await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(-1500)}`);
          await pageTo(page.locator('[data-lab-requests]'));
          const rows = await page.locator('[data-lab-requests]').innerText();
          if (!/mock/i.test(rows)) throw new Error('no row says it was answered by a mock');
          await sleep(3000);
        },
      },
    };
  },
};
