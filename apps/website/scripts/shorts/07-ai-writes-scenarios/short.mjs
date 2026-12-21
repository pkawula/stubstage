// Short 07 (#178): the AI tab writes scenarios for an endpoint. Recorded on the test build, whose AI provider is a scripted
// fake of a local Ollama (no key, no network); the runner's AI-host guard aborts any real AI request. The short shows the
// preview of what is sent, then the review screen with the scenarios. Captions never say a key is typed.
import { readFileSync } from 'node:fs';

const FIXTURES = new URL('../../../../extension/shared/ai/fixtures/scenarios/', import.meta.url);
const fixture = (/** @type {string} */ name) => JSON.parse(readFileSync(new URL(name, FIXTURES), 'utf8'));

/** @type {import('../../shorts-lib.mjs').Short} */
export default {
  nn: '07',
  slug: 'ai-writes-scenarios',
  casePath: '/cases/basics/fetch-json',
  build: 'e2e',
  coverAt: 20,
  scenes: [
    { id: 'tab', dur: 6, kind: 'rec', caption: 's1' },
    { id: 'preview', dur: 9, kind: 'rec', caption: 's2' },
    { id: 'review', dur: 8, kind: 'rec', caption: 's3' },
    { id: 'end', dur: 3, kind: 'end', caption: 's4' },
  ],
  /** @param {any} ctx */
  flows(ctx) {
    const { t, sleep, openTab } = ctx;
    const previewButton = (/** @type {any} */ panel) => panel.getByRole('button', { name: t.rx('ai.previewTitle') });
    return {
      // The AI tab, an API already loaded, a model chosen. Set up off camera; nothing is typed.
      tab: {
        setup: async (/** @type {any} */ { worker, panel }) => {
          const endpoints = fixture('endpoints.json');
          const users = fixture('users-default.json');
          /** @type {unknown[]} */
          const steps = users.replies.map((/** @type {any} */ r, /** @type {number} */ i) => ('error' in r && !('scenarios' in r) ? { error: r.error } : { reply: r, ...(i === 0 ? { waitMs: 900 } : {}) }));
          const apiName = 'orders-api.yaml';
          const api = { name: apiName, format: 'OpenAPI 3.1', updated: Date.now(), endpoints: [endpoints.users, endpoints.feed, endpoints.events], notLoaded: 0, marks: [], newly: [] };
          await worker.evaluate((items) => chrome.storage.local.set(items), {
            'stubstage:ai': { provider: 'ollama', models: { ollama: 'qwen3:30b-a3b' } },
            'stubstage:api': api,
            testAiScript: { steps },
          });
          await openTab(panel, 'AI');
          await previewButton(panel).waitFor();
        },
        act: async (/** @type {any} */ { panel }) => {
          await sleep(1500);
          await panel.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
          await sleep(3500);
        },
      },
      // "Check what will be sent": the dialog lists the fields, names and types only.
      preview: {
        act: async (/** @type {any} */ { panel }) => {
          await sleep(500);
          await previewButton(panel).click();
          const dialog = panel.getByRole('dialog', { name: t.rx('ai.previewTitle') });
          await dialog.waitFor();
          await sleep(3000);
          await dialog.evaluate((/** @type {HTMLElement} */ el) => el.scrollTo({ top: el.scrollHeight / 2, behavior: 'smooth' })).catch(() => {});
          await sleep(3000);
        },
      },
      // Send: the scenarios come back on the review screen.
      review: {
        act: async (/** @type {any} */ { panel }) => {
          const dialog = panel.getByRole('dialog', { name: t.rx('ai.previewTitle') });
          await dialog.getByRole('button', { name: t.rx('ai.sendTo', { provider: t.plain('ai.providers.ollama') }) }).click();
          const heading = panel.getByRole('heading', { name: t.rx('ai.gen.reviewScreen.title') });
          await heading.waitFor({ timeout: 20_000 });
          await sleep(500);
          await sleep(1500);
          await panel.evaluate(() => window.scrollBy({ top: 110, behavior: 'smooth' }));
          await sleep(3500);
        },
      },
    };
  },
};
