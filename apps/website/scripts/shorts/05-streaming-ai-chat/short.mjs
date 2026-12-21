// Short 05 (#176): the AI chat streams its reply (server-sent events); a mock plays the stream, chunk by chunk, 150 ms apart.
//
// Lab case streams/assistant-sse: Run sends POST /api/assistant; the imported mock answers with three `delta` events and
// [DONE]. The lab has no chat UI: the expanded row of the request table (one line per chunk) is the "typing".

/** @type {import('../../shorts-lib.mjs').Short} */
export default {
  nn: '05',
  slug: 'streaming-ai-chat',
  casePath: '/cases/streams/assistant-sse',
  build: 'prod',
  coverAt: 12,
  scenes: [
    { id: 'import', dur: 6, kind: 'rec', caption: 's1' },
    { id: 'stream', dur: 9, kind: 'rec', caption: 's2' },
    { id: 'hold', dur: 6, kind: 'rec', caption: 's3' },
    { id: 'end', dur: 3, kind: 'end', caption: 's4' },
  ],
  /** @param {any} ctx */
  flows(ctx) {
    const { t, sleep, toLive, runCase, openTab, importMocks, pageTo, panelTo } = ctx;
    return {
      // Load the mock file (the chat's stream) in the side panel.
      import: {
        setup: async (/** @type {any} */ { page }) => toLive(page, 55),
        act: async (/** @type {any} */ { panel }) => {
          await sleep(900);
          await importMocks(panel, 'mocks.json');
          await openTab(panel, 'Mocks');
          const mock = panel.getByText(/Stream \/api\/assistant/).first();
          await mock.waitFor();
          await panelTo(mock, 120);
          await sleep(1500);
        },
      },
      // Run, open the row while it streams: the chunks come in one by one.
      stream: {
        act: async (/** @type {any} */ { page }) => {
          await sleep(600);
          const result = runCase(page);
          const row = page.locator('[data-lab-requests] tbody tr[aria-expanded]').first();
          await row.waitFor({ timeout: 10_000 });
          await row.click();
          await pageTo(page.locator('[data-lab-requests] tr[data-frames]'), 70);
          const verdict = await result;
          if (verdict !== 'pass') throw new Error(`the stream case should pass, it says "${verdict}"`);
          const text = await page.locator('[data-lab-requests] tr[data-frames]').innerText();
          if (!/Mocked/.test(text) || !/\[DONE\]/.test(text)) throw new Error(`the expanded frames do not show the mocked stream: ${text}`);
          await sleep(1200);
        },
      },
      hold: {
        act: async (/** @type {any} */ { panel }) => {
          await openTab(panel, 'Log');
          await sleep(500);
          await panelTo(panel.getByRole('list', { name: t.rx('log.requests') }), 90);
          await sleep(3800);
        },
      },
    };
  },
};
