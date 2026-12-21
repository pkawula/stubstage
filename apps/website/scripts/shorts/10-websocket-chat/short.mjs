// Short 10 (#181): a live chat over WebSocket; a mock plays the support agent: hello, typing, then the reply.
//
// Lab case streams/chat-scripted-reply: the page opens its WebSocket /api/chat and sends "hi"; the imported mock sends hello, answers typing and
// then "Mocked reply". The lab has no chat UI: the expanded row of the request table (one line per frame) is the chat.

/** @type {import('../../shorts-lib.mjs').Short} */
export default {
  nn: '10',
  slug: 'websocket-chat',
  casePath: '/cases/streams/chat-scripted-reply',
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
          const mock = panel.getByText(/Chat socket/).first();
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
          if (verdict !== 'pass') throw new Error(`the chat case should pass, it says "${verdict}"`);
          const text = await page.locator('[data-lab-requests] tr[data-frames]').innerText();
          if (!/hello/.test(text) || !/typing/.test(text) || !/Mocked reply/.test(text)) throw new Error(`the expanded frames do not show the mocked chat: ${text}`);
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
