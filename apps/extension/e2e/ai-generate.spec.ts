import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { BrowserContext } from '@playwright/test';
import { scenesFromPack, type PendingPack } from '@stubstage/core/ai-scenarios';
import { loadMockFile } from '@stubstage/core/format';
import { answersOf, ENDPOINTS, loadFixtures, stepsOf, type ScenarioFixture } from '../shared/ai-scenario-fixtures';
import type { FakeStep } from '../shared/ai/fake';
import { text as ui } from '../shared/text/text';
import { removedBy } from '../shared/text/compose';
import { expect, file, seed, stored, type Page, type Worker } from './fixtures';
import { test } from './rig';

// Issue 34b: the AI tab (AiEmpty, AiHome, AiProgress), a run through the worker port with a fake provider replaying the
// recorded fixtures (no network, no key), the pending pack. The fake is the test build's `scripted` Ollama adapter.
const require = createRequire(import.meta.url);
const AXE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const t = ui.ai.gen;
const AI = 'stubstage:ai';
const API_KEY = 'stubstage:api';
const PENDING = 'stubstage:ai-pending';
const fixtures = loadFixtures();
const named = (name: string): ScenarioFixture => fixtures.find((f) => f.file === name)!.fixture;
const base = (worker: Worker) => worker.url().replace(/[^/]*$/, 'sidepanel.html');
const tabOf = (worker: Worker, url: string) => worker.evaluate(async (u) => (await chrome.tabs.query({})).find((x) => x.url?.startsWith(u))!.id!, url);
const get = (worker: Worker, key: string) => worker.evaluate(async (k) => (await chrome.storage.local.get(k))[k], key);
const put = (worker: Worker, items: Record<string, unknown>) => worker.evaluate((i) => chrome.storage.local.set(i), items);
const steps = (fx: ScenarioFixture, first: Partial<{ waitMs: number }> = {}): FakeStep[] => stepsOf(fx).map((step, i) => ({ ...step, ...(i === 0 ? first : {}) }) as FakeStep);
const kept = (endpoints: unknown[] = [ENDPOINTS.users, ENDPOINTS.feed, ENDPOINTS.events]) => ({ name: 'orders-api.yaml', format: 'OpenAPI 3.1', updated: Date.now(), endpoints, notLoaded: 0, marks: [], newly: [] });
const OLLAMA = { provider: 'ollama', models: { ollama: 'qwen3:30b-a3b' } };

/** The lab page of an allowed site, a connected Ollama (the fake answers), an API file when given, the AI tab open. */
async function aiTab(context: BrowserContext, worker: Worker, rig: { url: string }, o: { api?: unknown; script?: FakeStep[]; prefs?: unknown } = {}): Promise<Page> {
  await context.addInitScript({ content: AXE });
  await seed(worker, file([]));
  const lab = await context.newPage();
  await lab.goto(rig.url + '/');
  await put(worker, { ...('prefs' in o ? (o.prefs === undefined ? {} : { [AI]: o.prefs }) : { [AI]: OLLAMA }), ...(o.api === undefined ? {} : { [API_KEY]: o.api }), ...(o.script ? { testAiScript: { steps: o.script } } : {}) });
  const p = await context.newPage();
  await p.setViewportSize({ width: 420, height: 920 });
  await p.goto(`${base(worker)}?tab=${await tabOf(worker, rig.url + '/')}`);
  await p.getByRole('tab', { name: 'AI' }).click();
  return p;
}
const axe = async (page: Page, label: string) => {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const result = await page.evaluate(() =>
      (globalThis as unknown as { axe: { run(c: unknown, o: unknown): Promise<{ violations: { id: string; nodes: { html: string }[] }[] }> } }).axe.run(document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
      }),
    );
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`), `${label} ${scheme}`).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: 'light' });
};
const calls = async (worker: Worker) => ((await get(worker, 'testAiCalls')) ?? []) as { model: string; seed?: number; system: string; prompt: string }[];
const check = (p: Page) => p.getByRole('button', { name: ui.ai.previewTitle });
const EP = 'GET /api/users/:id';
const review = (p: Page, n: number) => p.getByRole('heading', { name: t.reviewScreen.title({ n, endpoint: EP }) });
const dialog = (p: Page) => p.getByRole('dialog', { name: ui.ai.previewTitle });

test.describe('AC-1: the tab and its gate', () => {
  test('tabs are Mocks, Log, Import, AI; no connection shows the settings screens', async ({ context, worker, rig }) => {
    const p = await aiTab(context, worker, rig, { prefs: undefined, api: kept() });
    await expect(p.getByRole('tab')).toHaveText(['Mocks', 'Log', 'Import', 'AI']);
    await expect(p.getByRole('heading', { name: ui.ai.entryTitle })).toBeVisible();
    await expect(check(p)).toHaveCount(0);
  });

  test('a connection and no API file: AiEmpty; "Go to Import" switches to Import', async ({ context, worker, rig }) => {
    const p = await aiTab(context, worker, rig);
    await expect(p.getByRole('heading', { name: t.emptyTitle })).toBeVisible();
    await expect(p.getByText(t.worksWithText)).toBeVisible();
    await expect(p.getByLabel(ui.ai.connectionLabel)).toContainText('Ollama');
    await axe(p, 'AiEmpty');
    await p.getByRole('button', { name: t.goImport }).click();
    await expect(p.getByRole('tab', { name: 'Import' })).toHaveAttribute('aria-selected', 'true');
  });

  test('a key and no API file: Settings in the connection row opens AI settings with "Forget the key"', async ({ context, worker, rig }) => {
    const p = await aiTab(context, worker, rig, { prefs: { provider: 'openrouter', models: {} } });
    await worker.evaluate(() => chrome.storage.session.set({ 'stubstage:ai-keys': { openrouter: 'sk-or-test-key' } }));
    await expect(p.getByRole('heading', { name: t.emptyTitle })).toBeVisible();
    const row = p.getByLabel(ui.ai.connectionLabel);
    await expect(row).toContainText('OpenRouter');
    await axe(p, 'AiEmpty with Settings');
    await p.getByRole('button', { name: t.goImport }).focus();
    await p.keyboard.press('Shift+Tab');
    await expect(row.getByRole('button', { name: 'Settings' })).toBeFocused();
    await p.keyboard.press('Enter');
    await expect(p.getByRole('button', { name: ui.ai.forget })).toBeVisible();
  });

  for (const [where, api] of [['AiEmpty', undefined], ['AiHome', kept()]] as const) {
    test(`${where}, chosen provider with no key: Settings shows its key entry with the provider selected; Back returns with focus on Settings`, async ({ context, worker, rig }) => {
      const p = await aiTab(context, worker, rig, { ...(api ? { api } : {}), prefs: { provider: 'openrouter', models: {} } });
      const settings = p.getByLabel(ui.ai.connectionLabel).getByRole('button', { name: 'Settings' });
      await expect(p.getByLabel(ui.ai.connectionLabel)).toContainText(ui.ai.connection.needsKey);
      await settings.click();
      await expect(p.getByRole('heading', { name: ui.ai.entryTitle })).toBeVisible();
      await expect(p.getByLabel(ui.ai.provider)).toHaveValue('openrouter');
      await axe(p, `${where} key entry`);
      await p.getByRole('button', { name: ui.ai.back, exact: true }).focus();
      await p.keyboard.press('Enter');
      await expect(p.getByRole('heading', { name: ui.ai.entryTitle })).toHaveCount(0);
      await expect(p.getByLabel(ui.ai.connectionLabel)).toBeVisible();
      await expect(settings).toBeFocused();
    });
  }

  test('an AsyncAPI-only file counts as no API file', async ({ context, worker, rig }) => {
    const asyncOnly = { ...kept([]), asyncapi: { ...kept([]), format: 'AsyncAPI 3', channels: [{ path: '/ws', messages: [{ name: 'hi' }] }] } };
    const p = await aiTab(context, worker, rig, { api: asyncOnly });
    await expect(p.getByRole('heading', { name: t.emptyTitle })).toBeVisible();
  });
});

test.describe('AC-2, AC-3: AiHome', () => {
  test('connection row, endpoints in file order, kinds, count, disabled reasons', async ({ context, worker, rig }) => {
    const p = await aiTab(context, worker, rig, { api: kept() });
    await expect(p.getByRole('heading', { name: t.homeTitle })).toBeVisible();
    await expect(p.getByLabel(ui.ai.connectionLabel)).toContainText('Ollama');
    await expect(p.getByLabel(ui.ai.connectionLabel)).toContainText('qwen3:30b-a3b');
    await expect(p.getByLabel(ui.ai.connectionLabel).getByRole('button', { name: 'Settings' })).toBeVisible();
    const ep = p.getByLabel(t.endpoint, { exact: true });
    await expect(ep.locator('option')).toHaveText(['GET /api/users/:id', 'GET /api/feed', 'POST /api/events']);
    await expect(p.getByText('From orders-api.yaml')).toBeVisible();
    for (const [name, on] of [['Normal reply', true], ['Missing data', true], ['Edge values', true], ['Errors', true], ['Slow reply', false], ['Good, bad, then good', false]] as const) {
      const box = p.getByRole('checkbox', { name });
      await expect(box).toBeEnabled();
      if (on) await expect(box).toBeChecked();
      else await expect(box).not.toBeChecked();
    }
    const streams = p.getByRole('checkbox', { name: /Streams/ });
    await expect(streams).toBeDisabled();
    await expect(p.getByText(t.streamOnly)).toBeVisible();
    await expect(p.getByLabel(t.howMany)).toHaveValue('6');
    await expect(check(p)).toBeEnabled();
    await axe(p, 'AiHome');
    // a stream endpoint enables Streams; it has no error status, so Errors is disabled with a reason
    await ep.selectOption('GET /api/feed');
    await expect(streams).toBeEnabled();
    await expect(p.getByRole('checkbox', { name: 'Errors' })).toBeDisabled();
    await expect(p.getByText(t.noStatus).first()).toBeVisible();
    // a stream-only endpoint offers no plain-reply kinds: they test nothing
    for (const name of ['Normal reply', 'Missing data', 'Edge values', 'Slow reply', 'Good, bad, then good']) await expect(p.getByRole('checkbox', { name })).toBeDisabled();
    await expect(p.getByText(t.plainNeedsJson).first()).toBeVisible();
    await streams.check();
    await expect(check(p)).toBeEnabled();
    await streams.uncheck();
    await expect(check(p)).toBeDisabled();
    await expect(p.getByText(t.noKindHere)).toBeVisible();
    // no kind, then a bad count
    await ep.selectOption('GET /api/users/:id');
    for (const name of ['Normal reply', 'Missing data', 'Edge values', 'Errors']) await p.getByRole('checkbox', { name }).uncheck();
    await expect(check(p)).toBeDisabled();
    await expect(p.getByText(t.noKind)).toBeVisible();
    await p.getByRole('checkbox', { name: 'Normal reply' }).check();
    for (const bad of ['0', '13', '2.5', '']) {
      await p.getByLabel(t.howMany).fill(bad);
      await expect(check(p), bad).toBeDisabled();
      await expect(p.getByRole('alert').filter({ hasText: t.badCount })).toBeVisible();
    }
    await p.getByLabel(t.howMany).fill('12');
    await expect(check(p)).toBeEnabled();
  });

  test('a connection that is not ready: the row says why and the button is off', async ({ context, worker, rig }) => {
    const p = await aiTab(context, worker, rig, { api: kept(), prefs: { provider: 'openai', models: {} } });
    await expect(p.getByLabel(ui.ai.connectionLabel)).toContainText(ui.ai.connection.needsKey);
    await expect(check(p)).toBeDisabled();
    await expect(p.getByText(t.notReady)).toBeVisible();
  });
});

test.describe('AC-4: the preview of a run', () => {
  test('stand-in only, no examples option, removed by kind, tokens with instructions; Cancel makes no call', async ({ context, worker, rig }) => {
    const p = await aiTab(context, worker, rig, { api: kept(), script: steps(named('users-default.json')) });
    await check(p).click();
    const d = dialog(p);
    await expect(d).toBeVisible();
    await expect(d.getByText('To Ollama for GET /api/users/:id')).toBeVisible();
    await expect(d.getByRole('checkbox', { name: ui.ai.examples })).toHaveCount(0);
    await expect(d.getByRole('status')).toContainText(removedBy({ headers: 0, cookies: 0, tokens: 0, other: 0 }));
    const text = (await d.getByRole('status').textContent())!;
    const n = Number(/About ([\d,]+) tokens with instructions/.exec(text)![1]!.replace(/,/g, ''));
    expect(n).toBeGreaterThan(300);
    const payload = JSON.parse((await d.getByLabel(ui.ai.payloadLabel).textContent())!);
    expect(payload).toEqual({ method: 'GET', path: '/api/users/:id', cues: [{ type: 'response', status: 200, body: 'object', fields: expect.any(Object) }, { type: 'response', status: 404, body: 'object', fields: expect.any(Object) }] });
    expect(JSON.stringify(payload)).not.toMatch(/example|Ann|@/);
    await d.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog(p)).toHaveCount(0);
    await expect(check(p)).toBeFocused();
    expect(await calls(worker)).toEqual([]);
  });
});

test.describe('AC-11, AC-13, AC-14, AC-16, AC-17: a run', () => {
  test('progress, then the pending pack; mocks unchanged; provenance; the scenes play with no AI call', async ({ context, worker, rig }) => {
    const fx = named('users-default.json');
    const p = await aiTab(context, worker, rig, { api: kept(), script: steps(fx, { waitMs: 1500 }) });
    const before = await stored(worker);
    await check(p).click();
    await dialog(p).getByRole('button', { name: 'Send to Ollama' }).click();
    await expect(p.getByRole('heading', { name: 'Writing 6 scenarios' })).toBeVisible();
    await expect(p.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');
    await expect(p.getByText('0 of 6 checked · qwen3:30b-a3b')).toBeVisible();
    await expect(p.getByText(t.review)).toBeVisible();
    await expect(p.getByRole('button', { name: t.stop })).toBeVisible();
    await axe(p, 'AiProgress');
    await expect(review(p, 6)).toBeVisible();
    // one run at a time: the form is gone, the review shows
    await expect(check(p)).toHaveCount(0);
    expect(await stored(worker)).toEqual(before);
    const pack = (await get(worker, PENDING)) as PendingPack;
    expect(pack).toMatchObject({ v: 1, provider: 'ollama', model: 'qwen3:30b-a3b', endpoint: 'GET /api/users/:id', apiName: 'orders-api.yaml' });
    expect(pack.packId).toMatch(/^[0-9a-f-]{36}$/);
    expect(pack.promptHash).toMatch(/^[0-9a-f]{64}$/);
    expect(pack.at).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    const [call] = await calls(worker);
    expect(call).toMatchObject({ model: 'qwen3:30b-a3b', seed: pack.seed });
    expect(pack.scenarios).toHaveLength(6);
    await axe(p, 'pending');
    // stays after the panel is opened again
    await p.reload();
    await p.getByRole('tab', { name: 'AI' }).click();
    await expect(review(p, 6)).toBeVisible();

    // AC-16: #35 turns the pack into scenes; they play on the lab page, the AI fake would fail the test if called
    const asked = (await calls(worker)).length;
    await put(worker, { testAiScript: { steps: [{ error: { kind: 'provider' } }] } });
    const made = scenesFromPack(pack, pack.scenarios.map((s) => s.id));
    const loaded = loadMockFile(JSON.stringify(made));
    expect(loaded.ok).toBe(true);
    await seed(worker, made);
    const lab = await context.newPage();
    await lab.goto(rig.url + '/');
    const first = pack.scenarios[0]!.mock.sequence!.cues[0] as { status: number; json?: unknown };
    const got = await lab.evaluate(async () => {
      const r = await fetch('/api/users/7');
      return { status: r.status, body: await r.text() };
    });
    expect(got.status).toBe(first.status);
    if (first.json !== undefined) expect(JSON.parse(got.body)).toEqual(first.json);
    expect((await calls(worker)).length).toBe(asked);
  });

  test('Try again discards the pack (after a confirm) and the form comes back', async ({ context, worker, rig }) => {
    const p = await aiTab(context, worker, rig, { api: kept(), script: steps(named('users-default.json')) });
    await check(p).click();
    await dialog(p).getByRole('button', { name: 'Send to Ollama' }).click();
    await expect(review(p, 6)).toBeVisible();
    await expect(review(p, 6)).toBeFocused();
    await p.getByRole('button', { name: ui.ai.tryAgain }).click();
    await p.getByRole('dialog').getByRole('button', { name: t.reviewScreen.discardYes }).click();
    await expect(check(p)).toBeVisible();
    expect(await get(worker, PENDING)).toBeUndefined();
  });

  test('a retry shows "Try 2 of 3" with the field and the rule', async ({ context, worker, rig }) => {
    const fx = named('made-missing-400-then-ok.json');
    const p = await aiTab(context, worker, rig, { api: kept(), script: [{ reply: fx.replies[0]! }, { reply: fx.replies[1]!, waitMs: 2000 }] });
    await p.getByRole('checkbox', { name: 'Normal reply' }).uncheck();
    await p.getByRole('checkbox', { name: 'Edge values' }).uncheck();
    await p.getByRole('checkbox', { name: 'Errors' }).uncheck();
    await p.getByLabel(t.howMany).fill('1');
    await check(p).click();
    await dialog(p).getByRole('button', { name: 'Send to Ollama' }).click();
    await expect(p.getByText(/Try 2 of 3: /)).toBeVisible();
    await expect(p.locator('.ai-slot').filter({ hasText: 'Checking' })).toBeVisible();
    await expect(review(p, 1)).toBeVisible();
    expect(await calls(worker)).toHaveLength(2);
  });
});

test.describe('AC-12: Stop, errors, closing', () => {
  test('Stop cancels the call through the port; with nothing kept the form returns with its choices', async ({ context, worker, rig }) => {
    const p = await aiTab(context, worker, rig, { api: kept(), script: [{ hang: true }] });
    await p.getByLabel(t.endpoint, { exact: true }).selectOption('GET /api/feed');
    await p.getByRole('checkbox', { name: /Streams/ }).check();
    await p.getByLabel(t.howMany).fill('3');
    await check(p).click();
    await dialog(p).getByRole('button', { name: 'Send to Ollama' }).click();
    await expect(p.getByRole('heading', { name: 'Writing 3 scenarios' })).toBeVisible();
    await expect.poll(async () => (await calls(worker)).length).toBe(1);
    await p.getByRole('button', { name: t.stop }).click();
    await expect(check(p)).toBeVisible();
    await expect(p.getByLabel(t.endpoint, { exact: true })).toHaveValue('GET /api/feed');
    await expect(p.getByRole('checkbox', { name: /Streams/ })).toBeChecked();
    await expect(p.getByLabel(t.howMany)).toHaveValue('3');
    await expect.poll(() => get(worker, 'testAiAborted')).toBe(1);
    expect(await get(worker, PENDING)).toBeUndefined();
    expect(await calls(worker)).toHaveLength(1);
  });

  test('an AI error with nothing kept: the form and the error box', async ({ context, worker, rig }) => {
    const p = await aiTab(context, worker, rig, { api: kept(), script: [{ error: { kind: 'limit', retryAfterS: 20 } }] });
    await check(p).click();
    await dialog(p).getByRole('button', { name: 'Send to Ollama' }).click();
    const box = p.getByRole('alert').filter({ hasText: 'Ollama is limiting requests.' });
    await expect(box).toBeVisible();
    await expect(box).toContainText('Try again in 20 seconds.');
    await expect(check(p)).toBeEnabled();
    expect(await get(worker, PENDING)).toBeUndefined();
  });

  test('Stop with some kept: they go to the pending pack', async ({ context, worker, rig }) => {
    const fx = named('users-default.json');
    const first = fx.replies[0]!;
    const all = answersOf(fx).flatMap((r) => r.scenarios as Record<string, unknown>[]);
    // each slot's last recorded answer (the one the run kept); slot 2 gets an empty name: a retry is in flight (hanging) when Stop is clicked; slot 1 is kept
    const list = [0, 1, 2, 3, 4, 5].map((n) => all.filter((s) => s.slot === n).at(-1)!);
    const bad = { ...first, scenarios: list.map((s, i) => (i === 1 ? { ...s, name: '' } : s)) };
    const p = await aiTab(context, worker, rig, { api: kept(), script: [{ reply: bad }, { hang: true }] });
    await check(p).click();
    await dialog(p).getByRole('button', { name: 'Send to Ollama' }).click();
    await expect(p.getByText(/Try 2 of 3: /)).toBeVisible();
    await p.getByRole('button', { name: t.stop }).click();
    await expect(p.getByRole('heading', { name: /scenarios? for GET/ })).toBeVisible();
    const pack = (await get(worker, PENDING)) as PendingPack;
    expect(pack.scenarios.length).toBeGreaterThan(0);
    expect(pack.scenarios.length).toBeLessThan(6);
  });

  test('closing the panel mid-run cancels and stores nothing', async ({ context, worker, rig }) => {
    const p = await aiTab(context, worker, rig, { api: kept(), script: [{ hang: true }] });
    await check(p).click();
    await dialog(p).getByRole('button', { name: 'Send to Ollama' }).click();
    await expect.poll(async () => (await calls(worker)).length).toBe(1);
    await p.close();
    await expect.poll(() => get(worker, 'testAiAborted')).toBe(1);
    expect(await get(worker, PENDING)).toBeUndefined();
  });

  test('a run goes on while another tab is shown', async ({ context, worker, rig }) => {
    const fx = named('users-default.json');
    const p = await aiTab(context, worker, rig, { api: kept(), script: steps(fx, { waitMs: 1200 }) });
    await check(p).click();
    await dialog(p).getByRole('button', { name: 'Send to Ollama' }).click();
    await p.getByRole('tab', { name: 'Log' }).click();
    await p.getByRole('tab', { name: 'AI' }).click();
    await expect(review(p, 6)).toBeVisible();
    // one call: the recorded retries were for a role outside the enum, which is now put right on this computer (#288)
    expect(await calls(worker)).toHaveLength(1);
  });
});

test.describe('AC-17: no network, no key', () => {
  test('a run touches no key store and no provider host', async ({ context, worker, rig }) => {
    const seen: string[] = [];
    context.on('request', (r) => void seen.push(r.url()));
    const p = await aiTab(context, worker, rig, { api: kept(), script: steps(named('users-default.json')) });
    await check(p).click();
    await dialog(p).getByRole('button', { name: 'Send to Ollama' }).click();
    await expect(review(p, 6)).toBeVisible();
    expect(seen.filter((u) => /anthropic|openai|openrouter|localhost:11434/.test(u))).toEqual([]);
    expect(await worker.evaluate(async () => Object.keys(await chrome.storage.session.get(null)))).not.toContain('stubstage:ai-keys');
  });
});
