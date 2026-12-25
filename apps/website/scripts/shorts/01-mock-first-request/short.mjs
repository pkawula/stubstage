// Short 01 (#172): the page asks for an endpoint that does not exist yet; make a mock in the side panel's editor, and the same
// page works. The reference short: copy this folder to start another (see .ai/flow/171/short-howto.md).
//
// Lab case basics/fetch-json: Run sends GET /api/sample/greeting; with no mock the server answers 404 (the case fails), and a
// mock that answers 200 with {"greeting":"Hello from Stubstage"} makes it pass. The short shows it as "the endpoint", not as a
// path of the user's app.

const ADDRESS = '/api/sample/greeting';
const BODY = '{"greeting":"Hello from Stubstage"}';

/** @type {import('../../shorts-lib.mjs').Short} */
export default {
  nn: '01',
  slug: 'mock-first-request',
  casePath: '/cases/basics/fetch-json',
  build: 'prod',
  coverAt: 23,
  // `dur` is the slot of the scene in seconds (the end card is 3 s); `caption` is a key of captions/<lang>.json.
  scenes: [
    { id: 'fail', dur: 6, kind: 'rec', caption: 's1' },
    { id: 'create', dur: 12, kind: 'rec', caption: 's2' },
    { id: 'pass', dur: 7, kind: 'rec', caption: 's3' },
    { id: 'end', dur: 3, kind: 'end', caption: 's4' },
  ],
  /** @param {any} ctx */
  flows(ctx) {
    const { compactTable, t, sleep, toLive, runCase, openTab, panelTo, pageTo } = ctx;
    return {
      // No route yet: the real server answers 404 and the case fails.
      fail: {
        setup: async (/** @type {any} */ { page }) => {
          await compactTable(page);
          await toLive(page, 55);
        },
        act: async (/** @type {any} */ { page }) => {
          await sleep(1200);
          const verdict = await runCase(page);
          if (verdict !== 'fail') throw new Error(`without a mock the case should fail, it says "${verdict}"`);
          await pageTo(page.locator('[data-lab-requests]'));
          await sleep(1500);
        },
      },
      // The mock is made in the editor (not imported): New mock, Answer it, address, body, Save.
      create: {
        act: async (/** @type {any} */ { panel, worker }) => {
          await openTab(panel, 'Mocks');
          await sleep(600);
          await panel.getByRole('button', { name: t.rx('common.newMock') }).first().click();
          await panel.getByRole('button', { name: t.start('editor.starts.answer') }).click();
          const editor = panel.getByRole('region', { name: t.rx('editor.label') });
          await editor.waitFor();
          await sleep(500);
          const address = editor.getByLabel(t.rx('common.address'));
          await panelTo(address);
          await address.pressSequentially(ADDRESS, { delay: 45 });
          await sleep(300);
          const body = editor.getByLabel(t.rx('form.bodyJson', { label: t.plain('form.body') }));
          await panelTo(body);
          await body.fill(BODY);
          await sleep(700);
          const save = panel.getByRole('button', { name: t.rx('common.save') });
          await save.click();
          await panel.getByRole('status').filter({ hasText: t.start('editor.saved') }).first().waitFor();
          await panelTo(editor.getByRole('heading').first(), 20);
          const saved = await worker.evaluate(() => chrome.storage.local.get(null));
          if (!JSON.stringify(saved).includes(ADDRESS)) throw new Error('the mock was not saved');
          await sleep(1200);
        },
      },
      // The same page, the same button: now the mock answers.
      pass: {
        act: async (/** @type {any} */ { page }) => {
          await toLive(page, 55);
          await sleep(900);
          const verdict = await runCase(page);
          if (verdict !== 'pass') throw new Error(`with the mock the case should pass, it says "${verdict}"`);
          await pageTo(page.locator('[data-lab-requests]'));
          await sleep(2500);
        },
      },
    };
  },
};
