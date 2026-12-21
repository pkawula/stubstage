// Short 09 (#180): the access token expired. A mock answers the first call with 401; the page refreshes its token and retries.
//
// Lab case auth/refresh-retry: login (real), GET /api/auth/me (mock: 401 expired, first call of the run), POST /api/auth/refresh
// (real), GET /api/auth/me again (real, 200). The lab has no login screen: the request table filling in is the story.

/** @type {import('../../shorts-lib.mjs').Short} */
export default {
  nn: '09',
  slug: 'expired-token',
  casePath: '/cases/auth/refresh-retry',
  build: 'prod',
  coverAt: 14,
  scenes: [
    { id: 'import', dur: 6, kind: 'rec', caption: 's1' },
    { id: 'run', dur: 11, kind: 'rec', caption: 's2' },
    { id: 'result', dur: 5, kind: 'rec', caption: 's3' },
    { id: 'end', dur: 3, kind: 'end', caption: 's4' },
  ],
  /** @param {any} ctx */
  flows(ctx) {
    const { compactTable, sleep, toLive, runCase, openTab, importMocks, pageTo, panelTo } = ctx;
    /** @param {any} page */
    const rows = (page) => page.locator('[data-lab-requests] tbody tr');
    return {
      // The mock file: the first /api/auth/me of a run is 401 expired.
      import: {
        setup: async (/** @type {any} */ { page }) => {
          await compactTable(page);
          await toLive(page, 55);
        },
        act: async (/** @type {any} */ { panel }) => {
          await sleep(900);
          await importMocks(panel, 'mocks.json');
          await openTab(panel, 'Mocks');
          const mock = panel.getByText(/The first \/api\/auth\/me/).first();
          await mock.waitFor();
          await panelTo(mock, 120);
          await sleep(1500);
        },
      },
      // Run: login 200, me 401 (mock), refresh 200, me 200.
      run: {
        act: async (/** @type {any} */ { page }) => {
          await sleep(700);
          const verdict = await runCase(page);
          if (verdict !== 'pass') throw new Error(`the case should pass, it says "${verdict}"`);
          const cells = await rows(page).evaluateAll((trs) => trs.map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent ?? '')));
          const status = cells.map((c) => c[2]);
          if (status.join(',') !== '200,401,200,200') throw new Error(`expected 200,401,200,200 in the table, got ${status.join(',')}`);
          if (!cells[1][5]?.includes('mock')) throw new Error('the 401 should be answered by the mock');
          await pageTo(rows(page).nth(1), 45);
          await sleep(2200);
          await pageTo(rows(page).nth(2), 45);
          await sleep(1500);
        },
      },
      // Down the rows: the retry with the new token is 200.
      result: {
        act: async (/** @type {any} */ { page }) => {
          await pageTo(rows(page).nth(3), 45);
          await sleep(3500);
        },
      },
    };
  },
};
