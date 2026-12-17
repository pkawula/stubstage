import type { BrowserContext, Page, Worker } from '@playwright/test';
import { expect } from './fixtures';
import { test } from './rig';
import { text } from '../shared/text/text';
import { aiErrors } from '../shared/text/compose';

// Issue 32 fix: the local-model setup screen. Ollama is stubbed inside the worker (its `fetch`), so the real Ollama on this computer is never called.
const t = text.ai;
const l = t.local;
const idOf = (worker: Worker) => new URL(worker.url()).host;
const prefs = (worker: Worker) => worker.evaluate(async () => (await chrome.storage.local.get('stubstage:ai'))['stubstage:ai']);

type Mode = 'off' | 'refused' | 'ok';
/** Every localhost call goes to the stub: `off` nothing answers, `refused` answers only a no-cors ping, `ok` serves one model on `port`. */
async function stub(worker: Worker, mode: Mode, port = 11434) {
  await worker.evaluate(
    ([m, p]) => {
      const g = globalThis as unknown as { stubOllama?: { mode: string; port: number; calls: string[] }; realFetch?: typeof fetch };
      g.realFetch ??= globalThis.fetch;
      g.stubOllama = { mode: m, port: p, calls: g.stubOllama?.calls ?? [] };
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (!/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(url)) return g.realFetch!(input, init);
        const s = g.stubOllama!;
        s.calls.push(`${init?.mode === 'no-cors' ? 'ping ' : ''}${url}`);
        if (s.mode === 'refused') {
          if (init?.mode === 'no-cors') return new Response(null, { status: 200 });
          throw new TypeError('Failed to fetch');
        }
        if (s.mode === 'ok' && new URL(url).port === String(s.port) && url.endsWith('/api/tags')) return new Response(JSON.stringify({ models: [{ name: 'qwen3:30b-a3b' }] }), { status: 200 });
        throw new TypeError('Failed to fetch');
      }) as typeof fetch;
    },
    [mode, port] as const,
  );
}
/** The model-list calls (the pings are left out). */
const calls = (worker: Worker) => worker.evaluate(() => (globalThis as unknown as { stubOllama: { calls: string[] } }).stubOllama.calls.filter((c) => !c.startsWith('ping ')));

async function localScreen(context: BrowserContext, worker: Worker): Promise<Page> {
  await worker.evaluate(() => chrome.storage.local.set({ 'stubstage:ai': { provider: 'ollama', models: {} } }));
  const page = await context.newPage();
  await page.goto(`chrome-extension://${idOf(worker)}/testbed.html?ai`);
  await expect(page.getByRole('heading', { name: text.ai.local.open, exact: true })).toBeVisible();
  return page;
}
const chip = (page: Page) => page.getByRole('status').first();

test('Ollama not running: says so, shows the steps with this extension origin and a copy button for each command', async ({ context, worker }) => {
  await stub(worker, 'off');
  const page = await localScreen(context, worker);
  await expect(chip(page)).toHaveText(l.ollamaState.offline);
  await expect(page.getByText(l.offlineHelp)).toBeVisible();
  const origin = `chrome-extension://${idOf(worker)}`;
  await page.getByRole('tab', { name: l.methods.manual }).click();
  await expect(page.getByRole('tabpanel').getByText(`OLLAMA_ORIGINS="${origin}" ollama serve`)).toBeVisible();
  await expect(page.getByText(l.steps.manQuit.text)).toBeVisible();
  await page.getByRole('tab', { name: l.methods.mac }).click();
  await expect(page.getByText(`launchctl setenv OLLAMA_ORIGINS "${origin}"`)).toBeVisible();
  await expect(page.getByRole('button', { name: l.copyLabel({ what: l.steps.macSet.what! }) })).toBeVisible();
  await page.getByRole('tab', { name: l.methods.linux }).click();
  await expect(page.getByText('sudo systemctl edit ollama.service')).toBeVisible();
  // The first tab is this computer's own system.
  const first = await page.getByRole('tab').first().textContent();
  const os = await page.evaluate(() => ((navigator as unknown as { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform).toLowerCase());
  expect(first).toBe(os.includes('mac') ? l.methods.mac : os.includes('win') ? l.methods.windows : os.includes('linux') ? l.methods.linux : l.methods.manual);
  // Troubleshooting is open with the status.
  await expect(page.getByText(l.troubleHeadings.inUse)).toBeVisible();
  // Check again: Ollama is there now.
  await stub(worker, 'ok');
  await page.getByRole('button', { name: l.checkAgain }).click();
  await expect(chip(page)).toHaveText('Ready');
  await expect(page.getByLabel(t.model, { exact: true })).toBeVisible();
});

test('Ollama running but refusing this extension: a different status, then it works after the user allows it', async ({ context, worker }) => {
  await stub(worker, 'refused');
  const page = await localScreen(context, worker);
  await expect(chip(page)).toHaveText(l.ollamaState.blocked);
  await expect(page.getByText(l.blockedHelp)).toBeVisible();
  expect(await calls(worker)).toEqual(['http://localhost:11434/api/tags']);
  expect(await worker.evaluate(() => (globalThis as unknown as { stubOllama: { calls: string[] } }).stubOllama.calls)).toEqual(['http://localhost:11434/api/tags', 'ping http://localhost:11434/']);
  await stub(worker, 'ok');
  await page.getByRole('button', { name: l.checkAgain }).click();
  await expect(page.getByLabel(t.model, { exact: true })).toBeVisible();
});

test('Ollama address: only this computer, a new port is used, Reset goes back', async ({ context, worker }) => {
  await stub(worker, 'ok', 12345);
  const page = await localScreen(context, worker);
  await expect(chip(page)).toHaveText(l.ollamaState.offline);
  const field = page.getByLabel(l.addressLabel);
  await expect(field).toHaveValue('http://localhost:11434');
  for (const bad of ['http://evil.com', 'http://localhost', 'http://localhost.evil.com:11434', 'https://localhost:11434', 'http://user@localhost:11434']) {
    await field.fill(bad);
    await expect(page.getByRole('button', { name: l.addressSave })).toBeDisabled();
    await expect(page.getByRole('alert').filter({ hasText: l.addressInvalid })).toBeVisible();
    await expect(field).toHaveAttribute('aria-invalid', 'true');
  }
  expect(await prefs(worker)).toEqual({ provider: 'ollama', models: {} });
  expect((await calls(worker)).some((c) => c.includes('evil'))).toBe(false);

  await field.fill('http://127.0.0.1:12345/');
  await expect(page.getByRole('button', { name: l.addressSave })).toBeEnabled();
  await page.getByRole('button', { name: l.addressSave }).click();
  await expect(page.getByLabel(t.model, { exact: true })).toBeVisible();
  expect(await prefs(worker)).toEqual({ provider: 'ollama', models: {}, ollama: 'http://127.0.0.1:12345' });
  expect((await calls(worker)).at(-1)).toBe('http://127.0.0.1:12345/api/tags');
  await expect(field).toHaveValue('http://127.0.0.1:12345');

  await page.getByRole('button', { name: l.addressReset }).click();
  await expect(chip(page)).toHaveText(l.ollamaState.offline);
  expect(await prefs(worker)).toEqual({ provider: 'ollama', models: {} });
  await expect(field).toHaveValue('http://localhost:11434');
  expect((await calls(worker)).at(-1)).toBe('http://localhost:11434/api/tags');
});

test('a stored address that is not this computer is refused by the worker before any call', async ({ context, worker }) => {
  await stub(worker, 'ok');
  await worker.evaluate(() => chrome.storage.local.set({ 'stubstage:ai': { provider: 'ollama', models: {}, ollama: 'http://evil.com' } }));
  const page = await context.newPage();
  await page.goto(`chrome-extension://${idOf(worker)}/testbed.html?ai`);
  await expect(page.getByRole('heading', { name: text.ai.local.open, exact: true })).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: aiErrors.addressInvalid('Ollama').title })).toBeVisible();
  expect(await calls(worker)).toEqual([]);
});
