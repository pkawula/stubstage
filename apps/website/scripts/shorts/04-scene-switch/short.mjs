// Short 04 (#175): one page, three answers. An own mock file has three scenes (happy path, empty list, server error) for
// the same address on lab case basics/fetch-json. Each scene is switched with one click and the page is run again.
// Weak visual: the difference is only status, size and body in the table.

const SCENES = { happy: 'Happy path', empty: 'Empty list', error: 'Server error' };

/** @param {import('@playwright/test').Page} page */
const first = (page) => page.locator('[data-lab-requests] tbody tr:not([data-frames])').first();

// The lab table wraps the long URL into tall rows; shorten the URL cell (display only).
const COMPACT = '[data-lab-requests] td:nth-child(2){max-width:70px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;word-break:normal} [data-lab-requests] td,[data-lab-requests] th{padding-top:2px!important;padding-bottom:2px!important}';

/** @type {import('../../shorts-lib.mjs').Short} */
export default {
  nn: '04',
  slug: 'scene-switch',
  casePath: '/cases/basics/fetch-json',
  build: 'prod',
  coverAt: 16,
  scenes: [
    { id: 'happy', dur: 8, kind: 'rec', caption: 's1' },
    { id: 'empty', dur: 7, kind: 'rec', caption: 's2' },
    { id: 'error', dur: 7, kind: 'rec', caption: 's3' },
    { id: 'end', dur: 3, kind: 'end', caption: 's4' },
  ],
  /** @param {any} ctx */
  flows(ctx) {
    const { t, sleep, toLive, runCase, openTab, pageTo, panelTo, importMocks } = ctx;
    /** @param {any} stage @param {string|null} from @param {string} to @param {string} status @param {string} size */
    const step = async ({ page, panel }, from, to, status, size) => {
      await sleep(600);
      const box = (/** @type {string} */ name) => panel.getByRole('checkbox', { name: t.rx('mocks.sceneOn', { name }) });
      await panelTo(box(to), 70);
      if (from) await box(from).click();
      await sleep(400);
      await box(to).click();
      await sleep(900);
      await toLive(page, 55);
      await runCase(page);
      await pageTo(page.locator('[data-lab-requests]'));
      const cells = await first(page).locator('td').allInnerTexts();
      if (cells[2].trim() !== status || cells[4].trim() !== size) throw new Error(`scene ${to}: expected ${status} / ${size} bytes, got ${cells[2]} / ${cells[4]}`);
      await sleep(1800);
    };
    return {
      // Scene "Happy path" is on: 200 with the greeting.
      happy: {
        setup: async (/** @type {any} */ { page, panel }) => {
          await importMocks(panel, 'scenes.stubstage.json');
          await openTab(panel, 'Mocks');
          await sleep(500);
          await panelTo(panel.locator('h3').first(), 60);
          await page.addStyleTag({ content: COMPACT });
          await toLive(page, 55);
        },
        act: async (/** @type {any} */ { page, panel }) => {
          await sleep(1000);
          await runCase(page);
          await pageTo(page.locator('[data-lab-requests]'));
          const cells = await first(page).locator('td').allInnerTexts();
          if (cells[2].trim() !== '200' || cells[4].trim() === '0') throw new Error(`happy scene should answer 200 with a body, got ${cells[2]} / ${cells[4]}`);
          await sleep(2000);
          await panelTo(panel.getByRole('checkbox', { name: t.rx('mocks.sceneOn', { name: SCENES.happy }) }), 70);
          await sleep(1500);
        },
      },
      // One click: the empty list answers 200 with 2 bytes.
      empty: { act: async (/** @type {any} */ stage) => step(stage, SCENES.happy, SCENES.empty, '200', '2') },
      // One click: the server error answers 500.
      error: { act: async (/** @type {any} */ stage) => step(stage, SCENES.empty, SCENES.error, '500', '33') },
    };
  },
};
