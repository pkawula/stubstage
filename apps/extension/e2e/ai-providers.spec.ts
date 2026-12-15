import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { BrowserContext, Page, Worker } from '@playwright/test';
import { expect } from './fixtures';
import { cue, mock, open, reply, test } from './rig';
import { text } from '../shared/text/text';

// Issue 30b: AI providers wired to the worker, their optional host grants, and the AI settings model and access parts.
const t = text.ai;
const KEY = 'sk-proj-SENTINEL30-9f8e7d6c5b4a3210';
const KEY2 = 'sk-ant-SENTINEL30B-0a1b2c3d4e5f6789';
const HOSTS = ['https://api.anthropic.com/*', 'https://api.openai.com/*', 'https://openrouter.ai/*'];
const idOf = (worker: Worker) => new URL(worker.url()).host;
const prefs = (worker: Worker) => worker.evaluate(async () => (await chrome.storage.local.get('stubstage:ai'))['stubstage:ai']);

/** The AI screens on the test build page; `chrome.permissions.request` answers what the test says (Chrome's question cannot be answered by a test). */
async function aiScreens(context: BrowserContext, worker: Worker): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${idOf(worker)}/testbed.html?ai`);
  await expect(page.getByRole('heading', { name: t.entryTitle })).toBeVisible();
  await page.evaluate(() => {
    const w = window as unknown as { asked: string[][]; answer: boolean };
    w.asked = [];
    w.answer = false;
    Object.defineProperty(chrome.permissions, 'request', { configurable: true, value: (p: { origins: string[] }) => (w.asked.push(p.origins), Promise.resolve(w.answer)) });
  });
  return page;
}
const answer = (page: Page, yes: boolean) => page.evaluate((y) => void ((window as unknown as { answer: boolean }).answer = y), yes);
const asked = (page: Page) => page.evaluate(() => (window as unknown as { asked: string[][] }).asked);
const section = (page: Page) => page.locator('section.ai');
const button = (page: Page, name: string) => section(page).getByRole('button', { name, exact: true });
const enterKey = async (page: Page, provider: string, key: string) => {
  await page.getByLabel(t.provider).selectOption(provider);
  await page.getByLabel(t.key, { exact: true }).fill(key);
  await button(page, t.useKey).click();
};

test('AC-7: the built manifests have the provider hosts as optional only, no new permission, no CSP', () => {
  let seen = 0;
  for (const dir of ['chrome-mv3', 'chrome-mv3-e2e']) {
    const path = fileURLToPath(new URL(`../.output/${dir}/manifest.json`, import.meta.url));
    if (!existsSync(path)) continue;
    seen++;
    const m = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown> & { optional_host_permissions: string[]; host_permissions?: string[]; permissions: string[] };
    for (const h of HOSTS) {
      expect(m.optional_host_permissions, dir).toContain(h);
      expect(m.host_permissions ?? [], dir).not.toContain(h);
    }
    expect(m.permissions).toEqual(['storage', 'scripting', 'sidePanel', 'activeTab', 'declarativeNetRequestWithHostAccess', 'offscreen']); // offscreen: Chrome-only (#32b D-13)
    if (dir === 'chrome-mv3') expect(JSON.stringify([m.host_permissions ?? [], m.optional_host_permissions]), dir).not.toContain('localhost'); // the e2e build adds test hosts
    expect('content_security_policy' in m, dir).toBe(false);
  }
  expect(seen).toBeGreaterThan(0);
});

test('AC-6: an AI port from a content script or a web page gets nothing; our own page gets noAccess without the grant, and never the key', async ({ context, worker, rig }) => {
  const consoleText: string[] = [];
  worker.on('console', (m) => consoleText.push(m.text()));
  context.on('console', (m) => consoleText.push(m.text()));
  const lab = await open(context, worker, rig, [mock('m', '/api/echo', cue(reply({ json: { via: 'mock' } })))]);
  await expect.poll(() => lab.evaluate(() => document.documentElement.getAttribute('data-stubstage-state'))).toBe('on');
  const page = await aiScreens(context, worker);
  await enterKey(page, 'openai', KEY);
  await expect(page.getByRole('heading', { name: t.title, exact: true })).toBeVisible();

  // Port from a content script (the bridge's isolated world of the lab page).
  const tabId = await worker.evaluate(async (url) => (await chrome.tabs.query({})).find((tab) => tab.url?.startsWith(url))!.id!, rig.url);
  const fromScript = await worker.evaluate(
    async (tab) =>
      (
        await chrome.scripting.executeScript({
          target: { tabId: tab },
          world: 'ISOLATED',
          func: () =>
            new Promise<{ got: unknown[]; closed: boolean }>((done) => {
              const got: unknown[] = [];
              const port = chrome.runtime.connect({ name: 'stubstage:ai' });
              port.onMessage.addListener((m) => void got.push(m));
              port.onDisconnect.addListener(() => done({ got, closed: true }));
              port.postMessage({ type: 'models', provider: 'openai' });
              setTimeout(() => done({ got, closed: false }), 2000);
            }),
        })
      )[0]!.result,
    tabId,
  );
  expect(fromScript).toEqual({ got: [], closed: true });

  // Port from a web page (the lab origin may connect from outside): no one listens.
  const fromWeb = await lab.evaluate(
    (id) =>
      new Promise<unknown[]>((done) => {
        const got: unknown[] = [];
        const port = chrome.runtime.connect(id, { name: 'stubstage:ai' });
        port.onMessage.addListener((m) => void got.push(m));
        port.onDisconnect.addListener(() => {
          void chrome.runtime.lastError;
          done(got);
        });
        port.postMessage({ type: 'generate', provider: 'openai', request: { model: 'x', system: '', prompt: 'p', schema: {}, schemaName: 's' } });
        setTimeout(() => done(got), 2000);
      }),
    idOf(worker),
  );
  expect(fromWeb).toEqual([]);

  // Our own page, no grant: noAccess, before any call.
  const own = await page.evaluate(
    () =>
      new Promise<unknown[]>((done) => {
        const got: unknown[] = [];
        const port = chrome.runtime.connect({ name: 'stubstage:ai' });
        port.onMessage.addListener((m) => void got.push(m));
        port.onDisconnect.addListener(() => done(got));
        port.postMessage({ type: 'models', provider: 'openai' });
      }),
  );
  expect(own).toEqual([{ type: 'error', error: { kind: 'noAccess' } }]);
  expect(JSON.stringify([fromScript, fromWeb, own])).not.toContain('SENTINEL');
  expect(consoleText.join('\n')).not.toContain('SENTINEL');
});

test('AC-8, AC-10, AC-12, AC-17: access is asked for the chosen provider only, refusing keeps the previous choice, Allow access asks again, the AiHome row', async ({ context, worker }) => {
  const page = await aiScreens(context, worker);
  // OpenAI, refused, nothing chosen before: OpenAI shows, waiting for access; nothing is stored.
  await enterKey(page, 'openai', KEY);
  await expect(section(page).getByRole('alert').filter({ hasText: t.accessRefused({ name: 'OpenAI' }) })).toBeVisible();
  expect(await asked(page)).toEqual([['https://api.openai.com/*']]);
  await expect(page.locator('.ai-row').first()).toContainText('OpenAI');
  await expect(section(page).getByText(t.needsAccessLine({ name: 'OpenAI' }))).toBeVisible();
  expect(await prefs(worker)).toBeUndefined();
  // AC-12: no list (no access): the suggested model, no list error.
  await expect(page.getByLabel(t.model)).toHaveValue('gpt-5-mini');
  await expect(section(page).getByText(t.listFailed)).toHaveCount(0);

  // AC-10: "Allow access" asks again, straight from the click; granted makes it the chosen provider.
  await answer(page, true);
  await button(page, t.allowAccess).click();
  await expect.poll(() => prefs(worker)).toEqual({ provider: 'openai', models: {} });
  expect(await asked(page)).toEqual([['https://api.openai.com/*'], ['https://api.openai.com/*']]);
  // AC-17: the AiHome connection row (test build page only): provider, model, state.
  const home = page.getByLabel(t.connectionLabel);
  await expect(home).toContainText('OpenAI');
  await expect(home).toContainText('gpt-5-mini');
  await expect(home).toContainText(t.connection.needsAccess); // the test stub did not really grant it

  // Another provider, refused: the previous choice (OpenAI) stays and the note says why; the Anthropic key is kept.
  await answer(page, false);
  await button(page, t.anotherProvider).click();
  await enterKey(page, 'anthropic', KEY2);
  await expect(section(page).getByRole('alert').filter({ hasText: t.accessKept({ name: 'Anthropic', prev: 'OpenAI' }) })).toBeVisible();
  await expect(page.locator('.ai-row').last()).toContainText('OpenAI');
  expect((await asked(page)).at(-1)).toEqual(['https://api.anthropic.com/*']);
  expect(await prefs(worker)).toEqual({ provider: 'openai', models: {} });
  expect(Object.keys((await worker.evaluate(() => chrome.storage.session.get('stubstage:ai-keys')))['stubstage:ai-keys'] as object).sort()).toEqual(['anthropic', 'openai']);
  // Only the chosen providers' hosts were ever asked for.
  expect((await asked(page)).flat().every((h) => h === 'https://api.openai.com/*' || h === 'https://api.anthropic.com/*')).toBe(true);

  // The page never holds the keys.
  expect(await page.content()).not.toContain('SENTINEL30');

  // AC-9: "Forget the key" removes the provider: the choice goes.
  await button(page, t.forget).click();
  await expect.poll(() => prefs(worker)).toEqual({ models: {} });
});

test('AC-12: a remembered pick is restored on reopen (no list: it stays selected) and is never exported', async ({ context, worker }) => {
  await worker.evaluate(() => chrome.storage.local.set({ 'stubstage:ai': { provider: 'openrouter', models: { openrouter: 'some/old-model' } } }));
  const page = await aiScreens(context, worker);
  await enterKey(page, 'openrouter', KEY);
  // No grant here: no list is asked; the remembered pick stays selected.
  await expect(page.getByLabel(t.model)).toHaveValue('some/old-model');
  await page.reload();
  await expect(page.getByRole('heading', { name: t.title, exact: true })).toBeVisible();
  await expect(page.getByLabel(t.model)).toHaveValue('some/old-model');
  // Nothing about the pick is in an export.
  const bed = await context.newPage();
  await bed.goto(`chrome-extension://${idOf(worker)}/testbed.html`);
  const exported = await bed.evaluate(async () => {
    const g = globalThis as unknown as { stubstage: { read(): Promise<{ ok: boolean; value: unknown }> }; stubstageShare: { exportText(f: unknown): string } };
    const r = await g.stubstage.read();
    return g.stubstageShare.exportText(r.value);
  });
  expect(exported).not.toContain('old-model');
  expect(exported).not.toContain('stubstage:ai');
});
