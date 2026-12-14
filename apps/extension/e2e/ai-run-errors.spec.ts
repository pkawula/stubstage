import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { BrowserContext } from '@playwright/test';
import { runScenarios, standInPayload, type PendingPack } from '@stubstage/core/ai-scenarios';
import { answersOf, askResultOf, ENDPOINTS, loadFixtures, stepsOf, type ScenarioFixture } from '../shared/ai-scenario-fixtures';
import type { FakeStep } from '../shared/ai/fake';
import { text } from '../shared/text/text';
import { checkText, scenarioWords } from '../shared/text/compose';
import { expect, file, seed, stored, type Page, type Worker } from './fixtures';
import { test } from './rig';

// Issue 109: a provider error does not end the whole run. Failed slots in progress and review, "Retry F" with a note, the merge.
// The fake provider (test build) plays `made` fixtures with error steps; no network, no key.
const require = createRequire(import.meta.url);
const AXE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const t = text.ai.gen;
const r = t.reviewScreen;
const AI = 'stubstage:ai';
const API_KEY = 'stubstage:api';
const PENDING = 'stubstage:ai-pending';
const EP = 'GET /api/users/:id';
const fixtures = loadFixtures();
const named = (name: string): ScenarioFixture => fixtures.find((f) => f.file === name)!.fixture;
const base = (worker: Worker) => worker.url().replace(/[^/]*$/, 'sidepanel.html');
const tabOf = (worker: Worker, url: string) => worker.evaluate(async (u) => (await chrome.tabs.query({})).find((x) => x.url?.startsWith(u))!.id!, url);
const get = (worker: Worker, key: string) => worker.evaluate(async (k) => (await chrome.storage.local.get(k))[k], key);
const put = (worker: Worker, items: Record<string, unknown>) => worker.evaluate((i) => chrome.storage.local.set(i), items);
const kept = (endpoints: unknown[] = [ENDPOINTS.users]) => ({ name: 'orders-api.yaml', format: 'OpenAPI 3.1', updated: Date.now(), endpoints, notLoaded: 0, marks: [], newly: [] });
const OLLAMA = { provider: 'ollama', models: { ollama: 'qwen3:30b-a3b' } };
const calls = async (worker: Worker) => ((await get(worker, 'testAiCalls')) ?? []) as { prompt: string; system: string }[];
const pendingPack = async (worker: Worker) => (await get(worker, PENDING)) as PendingPack;
const everything = async (worker: Worker) => JSON.stringify([await stored(worker), await get(worker, API_KEY)]);

/** The pack a run of the fixture leaves (no model: the fixture's steps are answered by the same core run). */
async function packOf(fx: ScenarioFixture): Promise<PendingPack> {
  const endpoint = ENDPOINTS[fx.endpoint]!;
  let n = 0;
  const run = await runScenarios(
    { endpoint, kinds: fx.kinds, count: fx.count, model: 'qwen3:30b-a3b', provider: 'ollama', site: 'localhost', apiName: 'orders-api.yaml', payloadText: standInPayload(endpoint).text, text: checkText, words: scenarioWords },
    { ask: async () => askResultOf(fx.replies[Math.min(n++, fx.replies.length - 1)]!), now: () => new Date('2026-12-10T12:00:00Z'), uuid: () => 'pack-109', seed: () => 7 },
  );
  return run.pack;
}

async function tab(context: BrowserContext, worker: Worker, rig: { url: string }, o: { pack?: PendingPack; api?: unknown; script?: FakeStep[]; prefs?: unknown } = {}): Promise<Page> {
  await context.addInitScript({ content: AXE });
  await seed(worker, file([]));
  const lab = await context.newPage();
  await lab.goto(rig.url + '/');
  await put(worker, { [AI]: o.prefs ?? OLLAMA, ...('api' in o ? (o.api === undefined ? {} : { [API_KEY]: o.api }) : { [API_KEY]: kept() }), ...(o.pack ? { [PENDING]: o.pack } : {}), ...(o.script ? { testAiScript: { steps: o.script } } : {}) });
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
const check = (p: Page) => p.getByRole('button', { name: text.ai.previewTitle });
const preview = (p: Page) => p.getByRole('dialog', { name: text.ai.previewTitle });
const heading = (p: Page, n: number) => p.getByRole('heading', { name: r.title({ n, endpoint: EP }) });
const notWritten = (p: Page) => p.locator('details').filter({ hasText: /Not written/ });
const retryButton = (p: Page, n: number) => p.getByRole('button', { name: r.retry({ n }) });
const noteDialog = (p: Page) => p.getByRole('dialog', { name: r.noteLabel });
/** Normal + Errors, 2 or 4 slots: what the `made` fixtures were written for. */
async function formFor(p: Page, count: number) {
  for (const name of ['Missing data', 'Edge values']) await p.getByRole('checkbox', { name }).uncheck();
  await p.getByLabel(t.howMany).fill(String(count));
}
const send = async (p: Page) => {
  await check(p).click();
  await preview(p).getByRole('button', { name: 'Send to Ollama' }).click();
};

test.describe('AC-7, AC-8, AC-9, AC-16: failed slots', () => {
  test('a slot failing 3x shows "Failed" with its reason in progress; Stop fails the rest as "Stopped"; Review lists them under Not written', async ({ context, worker, rig }) => {
    const out = { error: { kind: 'output' } } as const;
    const p = await tab(context, worker, rig, { script: [out, out, out, { hang: true }] });
    await formFor(p, 2);
    await send(p);
    const row = p.locator('.ai-slot').filter({ hasText: 'Failed' });
    await expect(row).toContainText(text.ai.gen.chip.failed);
    await expect(row).toContainText(t.failReason.output);
    await expect(p.locator('.ai-live')).toHaveAttribute('aria-live', 'polite');
    await expect(p.getByText(t.checked({ k: 1, n: 2, model: 'qwen3:30b-a3b' }))).toBeVisible();
    await p.getByRole('button', { name: t.stop }).click();
    await expect(heading(p, 0)).toBeVisible();
    const list = notWritten(p);
    await expect(list.getByText(r.notWritten({ n: 2 }))).toBeVisible();
    const first = list.getByRole('listitem').filter({ hasText: 'Normal reply' });
    await expect(first.getByText(text.ai.gen.chip.failed)).toBeVisible();
    await expect(first).toContainText(t.failReason.output);
    const second = list.getByRole('listitem').filter({ hasText: 'Errors' });
    await expect(second).toContainText(t.failReason.stopped);
    for (const li of [first, second]) {
      await expect(li.getByRole('checkbox')).toHaveCount(0);
      await expect(li.getByRole('button')).toHaveCount(0);
    }
    await expect(retryButton(p, 2)).toBeEnabled();
    await expect(p.getByRole('button', { name: r.add({ n: 0 }) })).toBeDisabled();
    await expect(p.getByRole('alert').filter({ hasText: 'is limiting requests' })).toHaveCount(0);
    const pack = await pendingPack(worker);
    expect(pack.failed).toEqual([{ slot: 0, kind: 'normal', reason: 'output' }, { slot: 1, kind: 'error', reason: 'stopped' }]);
    await axe(p, 'Not written');
  });

  test('`provider` 500 mid-run: the kept one stays, the failed one is listed, no error box', async ({ context, worker, rig }) => {
    const p = await tab(context, worker, rig, { script: stepsOf(named('made-provider-500-mid-run.json')) });
    await formFor(p, 2);
    await send(p);
    await expect(heading(p, 1)).toBeVisible();
    await expect(notWritten(p).getByText(r.notWritten({ n: 1 }))).toBeVisible();
    await expect(notWritten(p)).toContainText('Ollama had a problem');
    await expect(p.locator('.ai-error')).toHaveCount(0);
    await expect(retryButton(p, 1)).toBeEnabled();
    // the batch call, then the retry and the third try of the failing slot
    expect(await calls(worker)).toHaveLength(3);
  });

  test('`limit` after 2 kept: Review opens with the error box above the list, the rest failed with that reason; Retry stays on', async ({ context, worker, rig }) => {
    const p = await tab(context, worker, rig, { script: stepsOf(named('made-limit-after-two-kept.json')) });
    await formFor(p, 4);
    await send(p);
    await expect(heading(p, 2)).toBeVisible();
    const box = p.getByRole('alert').filter({ hasText: 'Ollama is limiting requests.' });
    await expect(box).toBeVisible();
    await expect(box).toContainText('Try again in 20 seconds.');
    const boxY = (await box.boundingBox())!.y;
    const listY = (await p.getByRole('checkbox', { name: /^Add / }).first().boundingBox())!.y;
    expect(boxY).toBeLessThan(listY);
    await expect(notWritten(p).getByText(r.notWritten({ n: 2 }))).toBeVisible();
    await expect(notWritten(p)).toContainText('Ollama is limiting requests.');
    await expect(retryButton(p, 2)).toBeEnabled();
    expect(await calls(worker)).toHaveLength(2);
    await axe(p, 'limit review');
  });

  test('a run error with nothing kept, dropped or failed before it: back to the form with its choices and the error box', async ({ context, worker, rig }) => {
    const p = await tab(context, worker, rig, { script: [{ error: { kind: 'output' } }, { error: { kind: 'credit' } }] });
    await formFor(p, 2);
    await send(p);
    await expect(p.getByRole('alert').filter({ hasText: 'no credit left' })).toBeVisible();
    await expect(check(p)).toBeVisible();
    await expect(p.getByLabel(t.howMany)).toHaveValue('2');
    expect(await get(worker, PENDING)).toBeUndefined();
  });

  test('a slot that failed on a slot error before the run error keeps the pack', async ({ context, worker, rig }) => {
    const out = { error: { kind: 'output' } } as const;
    const p = await tab(context, worker, rig, { script: [out, out, out, { error: { kind: 'credit' } }] });
    await formFor(p, 2);
    await send(p);
    await expect(heading(p, 0)).toBeVisible();
    await expect(p.getByRole('alert').filter({ hasText: 'no credit left' })).toBeVisible();
    expect((await pendingPack(worker)).failed).toEqual([{ slot: 0, kind: 'normal', reason: 'output' }, { slot: 1, kind: 'error', reason: 'credit' }]);
  });

  test('Stop with nothing kept or failed before: back to the form; the call was cancelled', async ({ context, worker, rig }) => {
    const p = await tab(context, worker, rig, { script: [{ hang: true }] });
    await formFor(p, 2);
    await send(p);
    await expect.poll(async () => (await calls(worker)).length).toBe(1);
    await p.getByRole('button', { name: t.stop }).click();
    await expect(check(p)).toBeVisible();
    await expect.poll(() => get(worker, 'testAiAborted')).toBe(1);
    expect(await get(worker, PENDING)).toBeUndefined();
  });
});

test.describe('AC-9, AC-10: the Retry button', () => {
  test('hidden when nothing is open', async ({ context, worker, rig }) => {
    const done = await packOf(named('made-batch-output-then-ok.json'));
    expect(done.failed).toBeUndefined();
    const p = await tab(context, worker, rig, { pack: done });
    await expect(p.getByRole('heading', { name: r.title({ n: 2, endpoint: EP }) })).toBeVisible();
    await expect(p.getByRole('button', { name: /^Retry/ })).toHaveCount(0);
    await expect(p.getByText(/Not written/)).toHaveCount(0);
  });

  test('off with the reason after a model change or a replaced API file', async ({ context, worker, rig }) => {
    const failed = await packOf(named('made-output-three-times.json'));
    const q = await tab(context, worker, rig, { pack: failed, prefs: { provider: 'ollama', models: { ollama: 'llama3' } } });
    await expect(retryButton(q, 2)).toBeDisabled();
    await expect(q.getByText(r.retryWhy.modelChanged)).toBeVisible();
    await put(worker, { [AI]: OLLAMA, [API_KEY]: kept([ENDPOINTS.feed]) });
    await expect(retryButton(q, 2)).toBeDisabled();
    await expect(q.getByText(r.retryWhy.endpointGone)).toBeVisible();
    await put(worker, { [API_KEY]: kept() });
    await expect(retryButton(q, 2)).toBeEnabled();
  });
});

test.describe('AC-11, AC-12, AC-13, AC-14, AC-15: a retry round', () => {
  test('the note step, the preview with the note, Cancel at either step leaves the pack as it was; the round merges and keeps the note out of storage', async ({ context, worker, rig }) => {
    const pack = await packOf(named('made-output-three-times.json'));
    const p = await tab(context, worker, rig, { pack, script: stepsOf(named('made-retry-after-failed.json')) });
    const before = JSON.stringify(await pendingPack(worker));
    const mocksBefore = await everything(worker);
    await retryButton(p, 2).click();
    const dialog = noteDialog(p);
    const field = dialog.getByLabel(r.noteHint);
    await expect(field).toBeFocused();
    // live counter and the limit
    await field.fill('x'.repeat(500));
    await expect(dialog.getByText(r.noteCount({ n: 500, max: 500 }))).toBeVisible();
    await expect(dialog.getByRole('button', { name: r.noteContinue })).toBeEnabled();
    await field.fill('x'.repeat(501));
    await expect(dialog.getByText(r.noteCount({ n: 501, max: 500 }))).toBeVisible();
    await expect(dialog.getByRole('alert')).toHaveText(r.noteTooLong({ max: 500 }));
    await expect(dialog.getByRole('button', { name: r.noteContinue })).toBeDisabled();
    await axe(p, 'note step');
    // Cancel (and Escape) at the note step
    await dialog.getByRole('button', { name: text.common.cancel }).click();
    await expect(dialog).toHaveCount(0);
    await expect(retryButton(p, 2)).toBeFocused();
    expect(JSON.stringify(await pendingPack(worker))).toBe(before);
    await retryButton(p, 2).click();
    await p.keyboard.press('Escape');
    await expect(noteDialog(p)).toHaveCount(0);
    // the preview shows the note inside "What will be sent" and counts it in the estimate
    const note = 'shorter bodies';
    await retryButton(p, 2).click();
    await noteDialog(p).getByLabel(r.noteHint).fill(`  ${note} `);
    await noteDialog(p).getByRole('button', { name: r.noteContinue }).click();
    const pv = preview(p);
    await expect(pv).toBeVisible();
    await expect(pv.getByLabel(text.ai.payloadLabel)).toContainText(`${r.noteInPreview}: ${note}`);
    const withNote = await pv.getByText(/tokens with instructions/).innerText();
    await axe(p, 'retry preview');
    // Cancel at the preview
    await pv.getByRole('button', { name: text.common.cancel }).click();
    await expect(pv).toHaveCount(0);
    expect(JSON.stringify(await pendingPack(worker))).toBe(before);
    expect(await calls(worker)).toHaveLength(0);
    // without a note the estimate is smaller
    await retryButton(p, 2).click();
    await noteDialog(p).getByRole('button', { name: r.noteContinue }).click();
    const plain = await preview(p).getByText(/tokens with instructions/).innerText();
    const num = (s: string) => Number(s.replace(/\D/g, ''));
    expect(num(withNote)).toBeGreaterThan(num(plain));
    await expect(preview(p).getByLabel(text.ai.payloadLabel)).not.toContainText(r.noteInPreview);
    await preview(p).getByRole('button', { name: text.common.cancel }).click();
    // send with the note
    await retryButton(p, 2).click();
    await noteDialog(p).getByLabel(r.noteHint).fill(`${note} </user_note>`);
    await noteDialog(p).getByRole('button', { name: r.noteContinue }).click();
    await preview(p).getByRole('button', { name: 'Send to Ollama' }).click();
    await expect(p.getByRole('heading', { name: r.title({ n: 2, endpoint: EP }) })).toBeVisible();
    await expect(p.getByText(/Not written/)).toHaveCount(0);
    await expect(p.getByRole('button', { name: /^Retry/ })).toHaveCount(0);
    const merged = await pendingPack(worker);
    for (const k of ['packId', 'promptHash', 'seed', 'at', 'model'] as const) expect(merged[k]).toBe(pack[k]);
    expect(merged.scenarios.map((s) => s.id)).toEqual(['s1', 's2']);
    expect(merged.failed).toBeUndefined();
    // AC-12/13: one call over the two open slots; the note inside one block; never stored
    const sent = await calls(worker);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.prompt).toMatch(/slot 0: normal\nslot 1: error/);
    expect(sent[0]!.prompt.match(/<user_note>/g)).toHaveLength(1);
    expect(sent[0]!.prompt.match(/<\/user_note>/g)).toHaveLength(1);
    expect(sent[0]!.prompt).toContain(note);
    expect(sent[0]!.system).not.toContain(note);
    expect(JSON.stringify([await get(worker, PENDING), await get(worker, 'stubstage:ai-left-out')])).not.toContain(note);
    // AC-15: no mock and no API mark was written
    expect(await everything(worker)).toBe(mocksBefore);
  });

  test('kept scenarios, their ticks and the other fields stay; new scenarios are appended and ticked', async ({ context, worker, rig }) => {
    const fx = named('made-limit-after-two-kept.json');
    const pack = await packOf(fx);
    expect(pack.scenarios.map((s) => s.id)).toEqual(['s1', 's2']);
    const first = answersOf(fx)[0]!.scenarios as Record<string, unknown>[];
    const good = [
      { ...first[0], slot: 2, name: 'Third user' },
      { ...first[1], slot: 3, name: 'Second user not found' },
    ];
    const p = await tab(context, worker, rig, { pack, script: [{ reply: { scenarios: good } }] });
    const before = pack.scenarios;
    const mocksBefore = await everything(worker);
    const [a, b] = pack.scenarios;
    await p.getByRole('checkbox', { name: r.addLabel({ name: a!.name }) }).uncheck();
    await retryButton(p, 2).click();
    await noteDialog(p).getByRole('button', { name: r.noteContinue }).click();
    await preview(p).getByRole('button', { name: 'Send to Ollama' }).click();
    await expect(p.getByRole('heading', { name: r.title({ n: 4, endpoint: EP }) })).toBeVisible();
    const merged = await pendingPack(worker);
    expect(merged.scenarios.slice(0, 2)).toEqual(before);
    expect(merged.scenarios.map((s) => s.id)).toEqual(['s1', 's2', 's3', 's4']);
    expect(new Set(merged.scenarios.map((s) => s.name)).size).toBe(4);
    expect(merged.failed).toBeUndefined();
    expect(merged.packId).toBe(pack.packId);
    await expect(p.getByRole('checkbox', { name: r.addLabel({ name: a!.name }) })).not.toBeChecked();
    await expect(p.getByRole('checkbox', { name: r.addLabel({ name: b!.name }) })).toBeChecked();
    await expect(p.getByRole('checkbox', { name: r.addLabel({ name: 'Third user' }) })).toBeChecked();
    await expect(p.getByRole('button', { name: r.add({ n: 3 }) })).toBeEnabled();
    expect(await everything(worker)).toBe(mocksBefore);
    // no call carried a note: none was given
    expect((await calls(worker))[0]!.prompt).not.toContain('<user_note>');
  });

  test('Stop mid-round merges what was finished: the open slots end "Stopped"', async ({ context, worker, rig }) => {
    const pack = await packOf(named('made-output-three-times.json'));
    const p = await tab(context, worker, rig, { pack, script: [{ hang: true }] });
    await retryButton(p, 2).click();
    await noteDialog(p).getByRole('button', { name: r.noteContinue }).click();
    await preview(p).getByRole('button', { name: 'Send to Ollama' }).click();
    await expect(p.getByRole('heading', { name: 'Writing 2 scenarios' })).toBeVisible();
    await expect.poll(async () => (await calls(worker)).length).toBe(1);
    await p.getByRole('button', { name: t.stop }).click();
    await expect(heading(p, 0)).toBeVisible();
    await expect.poll(() => get(worker, 'testAiAborted')).toBe(1);
    const merged = await pendingPack(worker);
    expect(merged.packId).toBe(pack.packId);
    expect(merged.failed).toEqual([{ slot: 0, kind: 'normal', reason: 'stopped' }, { slot: 1, kind: 'error', reason: 'stopped' }]);
    await expect(notWritten(p)).toContainText(t.failReason.stopped);
    await expect(retryButton(p, 2)).toBeEnabled();
  });

  test('closing the panel mid-round leaves the pack as it was', async ({ context, worker, rig }) => {
    const pack = await packOf(named('made-output-three-times.json'));
    const p = await tab(context, worker, rig, { pack, script: [{ hang: true }] });
    const before = JSON.stringify(await pendingPack(worker));
    await retryButton(p, 2).click();
    await noteDialog(p).getByRole('button', { name: r.noteContinue }).click();
    await preview(p).getByRole('button', { name: 'Send to Ollama' }).click();
    await expect.poll(async () => (await calls(worker)).length).toBe(1);
    await p.close();
    await expect.poll(() => get(worker, 'testAiAborted')).toBe(1);
    expect(JSON.stringify(await pendingPack(worker))).toBe(before);
  });

  test('a run error in a round: Review shows the error box above the list and the open slots stay open', async ({ context, worker, rig }) => {
    const pack = await packOf(named('made-output-three-times.json'));
    const p = await tab(context, worker, rig, { pack, script: [{ error: { kind: 'limit', retryAfterS: 3 } }] });
    await retryButton(p, 2).click();
    await noteDialog(p).getByRole('button', { name: r.noteContinue }).click();
    await preview(p).getByRole('button', { name: 'Send to Ollama' }).click();
    await expect(p.getByRole('alert').filter({ hasText: 'Ollama is limiting requests.' })).toBeVisible();
    await expect(notWritten(p)).toContainText('Ollama is limiting requests.');
    await expect(retryButton(p, 2)).toBeEnabled();
    expect((await pendingPack(worker)).packId).toBe(pack.packId);
  });
});
