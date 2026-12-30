import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { BrowserContext } from '@playwright/test';
import { runScenarios, standInPayload, type AskResult, type PendingPack } from '@stubstage/core/ai-scenarios';
import { askResultOf, ENDPOINTS, loadFixtures, type ScenarioFixture } from '../shared/ai-scenario-fixtures';
import type { FakeStep } from '../shared/ai/fake';
import { text } from '../shared/text/text';
import { checkText, scenarioWords } from '../shared/text/compose';
import { expect, file, seed, stored, type Page, type Worker } from './fixtures';
import { test } from './rig';

// Issue 35: the review of a pending pack (AiDropped), the edit of one scenario (AiEdit), Add, Try again, a changed API file.
// Packs are built from the #34 recorded fixtures; the one run goes through the #34 fake provider. No network, no key.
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

async function packOf(fx: ScenarioFixture): Promise<PendingPack> {
  const endpoint = ENDPOINTS[fx.endpoint]!;
  let n = 0;
  const ask = async (): Promise<AskResult> => askResultOf(fx.replies[Math.min(n++, fx.replies.length - 1)]!);
  const run = await runScenarios(
    { endpoint, kinds: fx.kinds, count: fx.count, model: fx.model, provider: 'ollama', site: 'localhost', apiName: 'orders-api.yaml', payloadText: standInPayload(endpoint).text, text: checkText, words: scenarioWords },
    { ask, now: () => new Date('2026-12-09T12:00:00Z'), uuid: () => 'pack-e2e', seed: () => 7 },
  );
  return run.pack;
}

/** The AI tab of an allowed lab page with a connection, the API file and a pending pack (none when `pack` is undefined). */
async function reviewTab(context: BrowserContext, worker: Worker, rig: { url: string }, o: { pack?: PendingPack; api?: unknown; script?: FakeStep[] } = {}): Promise<Page> {
  await context.addInitScript({ content: AXE });
  await seed(worker, file([]));
  const lab = await context.newPage();
  await lab.goto(rig.url + '/');
  await put(worker, { [AI]: OLLAMA, ...('api' in o ? (o.api === undefined ? {} : { [API_KEY]: o.api }) : { [API_KEY]: kept() }), ...(o.pack ? { [PENDING]: o.pack } : {}), ...(o.script ? { testAiScript: { steps: o.script } } : {}) });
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
const heading = (p: Page, n: number) => p.getByRole('heading', { name: r.title({ n, endpoint: EP }) });
const row = (p: Page, name: string) => p.getByRole('listitem').filter({ has: p.getByRole('checkbox', { name: r.addLabel({ name }) }) });
const pendingPack = async (worker: Worker) => (await get(worker, PENDING)) as PendingPack;
const everything = async (worker: Worker) => JSON.stringify([await stored(worker), await get(worker, API_KEY)]);
const jsonEdit = async (p: Page, change: (mock: Record<string, unknown>) => void) => {
  await p.getByRole('button', { name: text.editor.editAsJson }).click();
  const box = p.getByLabel(text.editor.asJson);
  const mock = JSON.parse(await box.inputValue()) as Record<string, unknown>;
  change(mock);
  await box.fill(JSON.stringify(mock, null, 2));
};
type Body = Record<string, unknown>;
const bodyOf = (mock: Record<string, unknown>) => ((mock.sequence as { cues: { json: Body }[] }).cues[0]!.json);

test.describe('AC-1, AC-3, AC-10, AC-13, AC-14: Review and Dropped', () => {
  test('rows, chips, dropped disclosure, footer; again after reload; nothing written; keyboard order; axe', async ({ context, worker, rig }) => {
    const seen: string[] = [];
    context.on('request', (q) => void seen.push(q.url()));
    const pack = await packOf(named('users-missing.json'));
    expect(pack.scenarios).toHaveLength(2);
    expect(pack.dropped).toHaveLength(2);
    const p = await reviewTab(context, worker, rig, { pack });
    const before = await everything(worker);
    await expect(heading(p, 2)).toBeVisible();
    const [a, b] = pack.scenarios;
    for (const s of [a!, b!]) {
      const rw = row(p, s.name);
      await expect(rw.getByRole('checkbox', { name: r.addLabel({ name: s.name }) })).toBeChecked();
      await expect(rw.getByText(s.name, { exact: true })).toBeVisible();
      await expect(rw.getByText(text.ai.gen.chip.broken)).toBeVisible();
      await expect(rw.getByRole('button', { name: r.editLabel({ name: s.name }) })).toHaveText(r.edit);
    }
    const dropped = p.locator('details');
    await expect(dropped).toHaveJSProperty('open', true);
    await expect(dropped.getByText(r.dropped({ n: 2 }))).toBeVisible();
    for (const d of pack.dropped) {
      const entry = dropped.getByRole('listitem').filter({ hasText: d.name });
      await expect(entry.getByText(text.ai.gen.chip.dropped)).toBeVisible();
      await expect(entry.locator('.mono')).toHaveText(d.field);
      await expect(entry).toContainText(r.stillWrong);
      await expect(entry.getByRole('checkbox')).toHaveCount(0);
      await expect(entry.getByRole('button')).toHaveCount(0);
    }
    await expect(p.getByText(r.note)).toBeVisible();
    await expect(p.getByRole('button', { name: text.ai.tryAgain })).toBeEnabled();
    await expect(p.getByRole('button', { name: r.add({ n: 2 }) })).toBeEnabled();
    await axe(p, 'AiDropped');
    // the disclosure toggles with the keyboard
    await dropped.locator('summary').focus();
    await p.keyboard.press('Enter');
    await expect(dropped).toHaveJSProperty('open', false);
    await p.keyboard.press('Space');
    await expect(dropped).toHaveJSProperty('open', true);
    // tab order: rows, Dropped, Try again, Add
    await p.getByRole('checkbox', { name: r.addLabel({ name: a!.name }) }).focus();
    for (const name of [r.editLabel({ name: a!.name }), r.addLabel({ name: b!.name }), r.editLabel({ name: b!.name })]) {
      await p.keyboard.press('Tab');
      await expect(p.getByRole(name.startsWith('Edit') ? 'button' : 'checkbox', { name })).toBeFocused();
    }
    await p.keyboard.press('Tab');
    await expect(dropped.locator('summary')).toBeFocused();
    // #109: the dropped slots can be asked again
    await p.keyboard.press('Tab');
    await expect(p.getByRole('button', { name: r.retry({ n: 2 }) })).toBeFocused();
    await p.keyboard.press('Tab');
    await expect(p.getByRole('button', { name: text.ai.tryAgain })).toBeFocused();
    await p.keyboard.press('Tab');
    await expect(p.getByRole('button', { name: r.add({ n: 2 }) })).toBeFocused();
    // untick: the count follows; zero disables Add
    await p.getByRole('checkbox', { name: r.addLabel({ name: a!.name }) }).uncheck();
    await expect(p.getByRole('button', { name: r.add({ n: 1 }) })).toBeEnabled();
    await p.getByRole('checkbox', { name: r.addLabel({ name: b!.name }) }).uncheck();
    await expect(p.getByRole('button', { name: r.add({ n: 0 }) })).toBeDisabled();
    // the pack stays after the panel is closed and opened again
    await p.reload();
    await p.getByRole('tab', { name: 'AI' }).click();
    await expect(heading(p, 2)).toBeVisible();
    await expect(p.getByRole('button', { name: r.add({ n: 2 }) })).toBeVisible();
    expect(await everything(worker)).toBe(before);
    expect(await pendingPack(worker)).toEqual(pack);
    expect(seen.filter((u) => /anthropic|openai|openrouter|localhost:11434/.test(u))).toEqual([]);
  });

  test('a pack with nothing kept: "No scenarios to add", Dropped shows, Add is off, Try again works with no confirm', async ({ context, worker, rig }) => {
    const pack = await packOf(named('made-missing-400.json'));
    const p = await reviewTab(context, worker, rig, { pack });
    await expect(p.getByRole('heading', { name: r.title({ n: 0, endpoint: EP }) })).toBeVisible();
    await expect(p.locator('details')).toContainText(r.dropped({ n: 1 }));
    await expect(p.getByRole('button', { name: r.add({ n: 0 }) })).toBeDisabled();
    await p.getByRole('button', { name: text.ai.tryAgain }).click();
    await expect(p.getByRole('dialog')).toHaveCount(0);
    await expect(p.getByRole('heading', { name: t.homeTitle })).toBeVisible();
    expect(await get(worker, PENDING)).toBeUndefined();
  });
});

test.describe('AC-5, AC-6, AC-7: Edit', () => {
  test('a broken scenario opens with its problem kept on purpose; fixing it makes it valid; focus returns to Edit', async ({ context, worker, rig }) => {
    const pack = await packOf(named('users-missing.json'));
    const s = pack.scenarios[0]!;
    const p = await reviewTab(context, worker, rig, { pack });
    const before = await everything(worker);
    await p.getByRole('button', { name: r.editLabel({ name: s.name }) }).click();
    await expect(p.getByRole('button', { name: r.backToList })).toBeVisible();
    await expect(p.getByLabel(text.common.name)).toHaveValue(s.name);
    await expect(p.getByText(text.check.checkedAgainst({ name: 'orders-api.yaml' }))).toBeVisible();
    await expect(p.getByText(text.ai.gen.chip.broken, { exact: true })).toBeVisible();
    const box = p.getByRole('group').filter({ hasText: r.requiredNote });
    await expect(box).toContainText(`${s.breaks!.field} ${r.required}`);
    await expect(box).toContainText(text.check.keptOnPurpose);
    await expect(p.getByRole('button', { name: r.save })).toBeVisible();
    await expect(p.getByRole('button', { name: 'Cancel' })).toBeVisible();
    await expect(p.getByRole('button', { name: 'Save and confirm' })).toHaveCount(0);
    await expect(p.getByLabel(text.common.scene)).toHaveCount(0);
    await axe(p, 'AiEdit');
    // fix: put the missing field back, rename
    await jsonEdit(p, (m) => {
      const body = bodyOf(m);
      body[s.breaks!.field] = s.breaks!.field === 'role' ? 'admin' : 'x@y.z';
      m.name = 'Fixed user';
    });
    await p.getByRole('button', { name: r.save }).click();
    await expect(heading(p, 2)).toBeVisible();
    await expect(p.getByRole('button', { name: r.editLabel({ name: 'Fixed user' }) })).toBeFocused();
    await expect(row(p, 'Fixed user').getByText(text.ai.gen.chip.kept)).toBeVisible();
    const saved = await pendingPack(worker);
    expect(saved.scenarios[0]).toMatchObject({ id: s.id, name: 'Fixed user' });
    expect(saved.scenarios[0]!.breaks).toBeUndefined();
    expect(saved.scenarios[1]).toEqual(pack.scenarios[1]);
    expect(await everything(worker)).toBe(before);
    // survives the panel being closed
    await p.reload();
    await p.getByRole('tab', { name: 'AI' }).click();
    await expect(row(p, 'Fixed user').getByText(text.ai.gen.chip.kept)).toBeVisible();
  });

  test('a problem left open asks "Save anyway", then the chip reads "Doesn\'t match"; a kept-on-purpose one reads "Breaks on purpose"', async ({ context, worker, rig }) => {
    const pack = await packOf(named('users-default.json'));
    const [first, second] = pack.scenarios.filter((x) => !x.breaks && x.kind === 'normal');
    const p = await reviewTab(context, worker, rig, { pack });
    const before = await everything(worker);
    // open problem
    await p.getByRole('button', { name: r.editLabel({ name: first!.name }) }).click();
    await jsonEdit(p, (m) => void delete bodyOf(m).name);
    await p.getByRole('button', { name: r.save }).click();
    const check = p.getByRole('alert').filter({ hasText: text.check.saveAnyway });
    await expect(check).toBeVisible();
    await expect(check).toContainText('name');
    await check.getByRole('button', { name: text.check.saveAnyway }).click();
    await expect(heading(p, pack.scenarios.length)).toBeVisible();
    await expect(row(p, first!.name).getByText(text.check.chipBad)).toBeVisible();
    await expect(row(p, first!.name).getByRole('checkbox')).toBeChecked();
    expect((await pendingPack(worker)).scenarios.find((x) => x.id === first!.id)!.edit).toMatchObject({ marked: [], open: [{ field: 'name' }] });
    // kept on purpose
    if (second) {
      await p.getByRole('button', { name: r.editLabel({ name: second.name }) }).click();
      await jsonEdit(p, (m) => void delete bodyOf(m).email);
      await p.getByRole('button', { name: r.save }).click();
      await p.getByRole('alert').getByRole('button', { name: text.check.keepOnPurpose }).click();
      await p.getByRole('alert').getByRole('button', { name: text.common.save, exact: true }).click();
      await expect(row(p, second.name).getByText(text.ai.gen.chip.broken)).toBeVisible();
    }
    expect(await everything(worker)).toBe(before);
    await axe(p, 'AiDropped after edits');
  });

  test('Cancel and Back with unsaved changes ask; Discard drops the draft and leaves the pack; a clean Back does not ask', async ({ context, worker, rig }) => {
    const pack = await packOf(named('users-missing.json'));
    const s = pack.scenarios[0]!;
    const p = await reviewTab(context, worker, rig, { pack });
    await p.getByRole('button', { name: r.editLabel({ name: s.name }) }).click();
    await p.getByRole('button', { name: r.backToList }).click();
    await expect(p.getByRole('dialog')).toHaveCount(0);
    await expect(heading(p, 2)).toBeVisible();
    await expect(p.getByRole('button', { name: r.editLabel({ name: s.name }) })).toBeFocused();
    for (const leave of [r.backToList, 'Cancel']) {
      await p.getByRole('button', { name: r.editLabel({ name: s.name }) }).click();
      await p.getByLabel(text.common.name).fill('Something else');
      await p.getByRole('button', { name: leave }).click();
      const d = p.getByRole('dialog', { name: text.editor.leaveTitle });
      await expect(d).toBeVisible();
      await d.getByRole('button', { name: text.ai.gen.reviewScreen.discardYes }).click();
      await expect(heading(p, 2)).toBeVisible();
      await expect(row(p, s.name)).toBeVisible();
      expect(await pendingPack(worker)).toEqual(pack);
    }
    // editor validation still blocks a save
    await p.getByRole('button', { name: r.editLabel({ name: s.name }) }).click();
    await p.getByLabel(text.common.name).fill('');
    await p.getByRole('button', { name: r.save }).click();
    await expect(p.getByText(r.nameNeeded)).toBeVisible();
    await expect(p.getByLabel(text.common.name)).toBeFocused();
    await expect(p.getByLabel(text.common.name)).toHaveAttribute('aria-invalid', 'true');
    expect(await pendingPack(worker)).toEqual(pack);
  });
});

test('#247 AC-6: invalid text in a scenario makes Back and Cancel ask', async ({ context, worker, rig }) => {
  const pack = await packOf(named('users-missing.json'));
  const s = pack.scenarios[0]!;
  const p = await reviewTab(context, worker, rig, { pack });
  await p.getByRole('button', { name: r.editLabel({ name: s.name }) }).click();
  const box = p.getByLabel('Body (JSON)', { exact: true });
  await box.fill('{"id":');
  for (const leave of [r.backToList, 'Cancel']) {
    await p.getByRole('button', { name: leave }).click();
    const d = p.getByRole('dialog', { name: text.editor.leaveTitle });
    await d.getByRole('button', { name: text.editor.stay }).click();
    await expect(box).toHaveValue('{"id":');
  }
  await p.getByRole('button', { name: r.save }).click();
  await expect(box).toBeFocused();
  expect(await pendingPack(worker)).toEqual(pack);
});

test.describe('AC-8, AC-9, AC-14: Add', () => {
  test('a run on the fake provider, review, untick one, Add: scenes and marks in one write, Mocks tab, focus, announcement; the scenes play', async ({ context, worker, rig }) => {
    const fx = named('users-default.json');
    const script: FakeStep[] = fx.replies.map((reply) => ({ reply }));
    const p = await reviewTab(context, worker, rig, { script });
    await p.getByRole('button', { name: text.ai.previewTitle }).click();
    await p.getByRole('dialog', { name: text.ai.previewTitle }).getByRole('button', { name: 'Send to Ollama' }).click();
    await expect(heading(p, 6)).toBeVisible();
    const pack = await pendingPack(worker);
    const before = await stored(worker);
    expect(before).toEqual(file([]));
    await p.getByRole('checkbox', { name: r.addLabel({ name: pack.scenarios[1]!.name }) }).uncheck();
    await expect(p.getByRole('button', { name: r.add({ n: 5 }) })).toBeVisible();
    await p.getByRole('button', { name: r.add({ n: 5 }) }).click();
    await expect(p.getByRole('tab', { name: 'Mocks' })).toHaveAttribute('aria-selected', 'true');
    await expect(p.getByRole('status').filter({ hasText: r.added({ n: 5 }) })).toHaveCount(1);
    const data = (await stored(worker)) as { scenes: { id: string; name: string; enabled: boolean }[]; mocks: { id: string; sceneId: string }[] };
    const want = pack.scenarios.filter((x) => x.id !== pack.scenarios[1]!.id);
    expect(data.scenes.map((x) => x.name)).toEqual(want.map((x) => `${EP} · ${x.name}`));
    expect(data.scenes.map((x) => x.enabled)).toEqual([true, false, false, false, false]);
    const marks = ((await get(worker, API_KEY)) as { marks: { mock: string; field: string }[] }).marks;
    expect(marks.map((x) => x.field).sort()).toEqual(want.filter((x) => x.breaks).map((x) => x.breaks!.field).sort());
    expect(marks.every((x) => data.mocks.some((m) => m.id === x.mock))).toBe(true);
    expect(await get(worker, PENDING)).toBeUndefined();
    await expect(p.getByRole('button', { name: text.mocks.openLabel({ name: want[0]!.name }) })).toBeFocused();
    await expect(p.getByText(text.check.chipPurpose).first()).toBeVisible();
    // the first scene plays on the lab page, with no AI call
    const lab = await context.newPage();
    await lab.goto(rig.url + '/');
    const first = want[0]!.mock.sequence!.cues[0] as { status: number };
    expect(await lab.evaluate(async () => (await fetch('/api/users/7')).status)).toBe(first.status);
  });

  test('a write that fails shows an alert; nothing is added; the pack and the ticks stay', async ({ context, worker, rig }) => {
    const pack = await packOf(named('users-default.json'));
    const p = await reviewTab(context, worker, rig, { pack });
    await put(worker, { 'stubstage:data': { version: 1, mocks: 'broken', scenes: [] } });
    await p.getByRole('checkbox', { name: r.addLabel({ name: pack.scenarios[0]!.name }) }).uncheck();
    await p.getByRole('button', { name: r.add({ n: 5 }) }).click();
    await expect(p.getByRole('alert').filter({ hasText: /./ })).toBeVisible();
    await expect(p.getByRole('tab', { name: 'AI' })).toHaveAttribute('aria-selected', 'true');
    await expect(p.getByRole('button', { name: r.add({ n: 5 }) })).toBeEnabled();
    await expect(p.getByRole('checkbox', { name: r.addLabel({ name: pack.scenarios[0]!.name }) })).not.toBeChecked();
    expect(await pendingPack(worker)).toEqual(pack);
    expect(await stored(worker)).toEqual({ version: 1, mocks: 'broken', scenes: [] });
    expect(((await get(worker, API_KEY)) as { marks: unknown[] }).marks).toEqual([]);
  });
});

test.describe('AC-11: Try again', () => {
  test('a confirm names N; Cancel keeps the review; Discard opens the form with the endpoint, kinds and count; no call', async ({ context, worker, rig }) => {
    const pack = await packOf(named('users-missing.json'));
    const p = await reviewTab(context, worker, rig, { pack, api: kept([ENDPOINTS.feed, ENDPOINTS.users]) });
    await p.getByRole('button', { name: text.ai.tryAgain }).click();
    const d = p.getByRole('dialog', { name: r.discardTitle({ n: 2 }) });
    await expect(d).toBeVisible();
    await d.getByRole('button', { name: 'Cancel' }).click();
    await expect(heading(p, 2)).toBeVisible();
    await expect(p.getByRole('button', { name: text.ai.tryAgain })).toBeFocused();
    expect(await pendingPack(worker)).toEqual(pack);
    await p.getByRole('button', { name: text.ai.tryAgain }).click();
    await p.getByRole('dialog').getByRole('button', { name: r.discardYes }).click();
    await expect(p.getByRole('heading', { name: t.homeTitle })).toBeVisible();
    await expect(p.getByLabel(t.endpoint, { exact: true })).toHaveValue(EP);
    await expect(p.getByRole('checkbox', { name: 'Missing data' })).toBeChecked();
    await expect(p.getByRole('checkbox', { name: 'Normal reply' })).not.toBeChecked();
    await expect(p.getByLabel(t.howMany)).toHaveValue('4');
    expect(await get(worker, PENDING)).toBeUndefined();
    expect(await get(worker, 'testAiCalls')).toBeUndefined();
    await expect(p.getByRole('dialog')).toHaveCount(0);
  });
});

test.describe('AC-12: the API file changed', () => {
  test('a replaced file that no longer agrees: "Doesn\'t match" and unticked; Add counts the ticked ones', async ({ context, worker, rig }) => {
    const pack = await packOf(named('users-default.json'));
    const users = ENDPOINTS.users as { responses: { status: number; schema?: Record<string, unknown> }[] };
    const looser = { ...users, responses: users.responses.map((x) => (x.status === 200 ? { ...x, schema: { ...x.schema, required: ['id', 'email', 'role'] } } : x)) };
    const p = await reviewTab(context, worker, rig, { pack, api: kept([looser]) });
    const bad = pack.scenarios.filter((s) => s.breaks?.field === 'name');
    expect(bad.length).toBeGreaterThan(0);
    for (const s of bad) {
      await expect(row(p, s.name).getByText(text.check.chipBad)).toBeVisible();
      await expect(row(p, s.name).getByRole('checkbox')).not.toBeChecked();
    }
    await expect(p.getByRole('button', { name: r.add({ n: pack.scenarios.length - bad.length }) })).toBeVisible();
    await axe(p, 'AiDropped, file changed');
  });

  test('no API file: "Not checked", Edit saves without a check, Add still works', async ({ context, worker, rig }) => {
    const pack = await packOf(named('users-default.json'));
    const p = await reviewTab(context, worker, rig, { pack, api: undefined });
    const s = pack.scenarios[0]!;
    await expect(p.getByText(r.chipNotChecked)).toHaveCount(pack.scenarios.length);
    await p.getByRole('button', { name: r.editLabel({ name: s.name }) }).click();
    await expect(p.getByText(text.check.checkedAgainst({ name: 'orders-api.yaml' }))).toHaveCount(0);
    await p.getByLabel(text.common.name).fill('Renamed');
    await p.getByRole('button', { name: r.save }).click();
    await expect(row(p, 'Renamed')).toBeVisible();
    await p.getByRole('button', { name: r.add({ n: 6 }) }).click();
    await expect(p.getByRole('tab', { name: 'Mocks' })).toHaveAttribute('aria-selected', 'true');
    const data = (await stored(worker)) as { scenes: { name: string }[] };
    expect(data.scenes).toHaveLength(6);
    expect(data.scenes[0]!.name).toBe(`${EP} · Renamed`);
    expect(await get(worker, API_KEY)).toBeUndefined();
  });
});
