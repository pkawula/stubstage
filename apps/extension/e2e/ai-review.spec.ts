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
import { clickAs, dblclickLeft, tripleOver, watchWrites } from './series';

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

/** The connected model: a retry is off when the pack's model is another one, and a hand-made fixture names none. */
const MODEL = 'qwen3:30b-a3b';
async function packOf(fx: ScenarioFixture): Promise<PendingPack> {
  const endpoint = ENDPOINTS[fx.endpoint]!;
  let n = 0;
  const ask = async (): Promise<AskResult> => askResultOf(fx.replies[Math.min(n++, fx.replies.length - 1)]!);
  const run = await runScenarios(
    { endpoint, kinds: fx.kinds, count: fx.count, model: MODEL, provider: 'ollama', site: 'localhost', apiName: 'orders-api.yaml', payloadText: standInPayload(endpoint).text, text: checkText, words: scenarioWords },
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
    const pack = await packOf(named('made-missing-two-dropped.json'));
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
    const pack = await packOf(named('made-missing-two-dropped.json'));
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
    const pack = await packOf(named('made-missing-two-dropped.json'));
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
  const pack = await packOf(named('made-missing-two-dropped.json'));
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
    const pack = await packOf(named('made-missing-two-dropped.json'));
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

test('#263 AC-2: later clicks of Try again leave the dialog and the pack', async ({ context, worker, rig }) => {
  const pack = await packOf(named('made-missing-two-dropped.json'));
  const p = await reviewTab(context, worker, rig, { pack });
  await tripleOver(p, p.getByRole('button', { name: text.ai.tryAgain }), p.getByRole('dialog').getByRole('button', { name: r.discardYes }));
  await p.waitForTimeout(500);
  await expect(p.getByRole('dialog', { name: r.discardTitle({ n: 2 }) })).toBeVisible();
  expect(await pendingPack(worker)).toEqual(pack);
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

// #252: the open edit of the review is kept over a tab change and a panel close.
const KEPT = 'stubstage:ai-draft';
/** The kept edit, of whichever window. */
const keptEdit = (worker: Worker) => worker.evaluate(async (k) => Object.entries(await chrome.storage.session.get(null)).find(([name]) => name.startsWith(`${k}:`))?.[1] as { packId: string; draft: { id: string } } | undefined, KEPT);
const inLocal = (worker: Worker) => worker.evaluate(async () => JSON.stringify(await chrome.storage.local.get()));
const unsavedChip = (p: Page) => p.getByText(text.editor.unsaved, { exact: true });
const tab = (p: Page, name: 'Mocks' | 'Log' | 'Import' | 'AI') => p.getByRole('tab', { name }).click();
const nameBox = (p: Page) => p.getByLabel(text.common.name, { exact: true });
const editHeading = (p: Page, name: string) => p.getByRole('heading', { name: r.editTitle({ name }) });
const openEdit = (p: Page, name: string) => p.getByRole('button', { name: r.editLabel({ name }) }).click();
/** The panel closed and opened again, on the AI tab. */
const reopen = async (p: Page) => {
  await p.reload();
  await tab(p, 'AI');
};
const twoPacks = async () => {
  const pack = await packOf(named('made-missing-two-dropped.json'));
  return { pack, a: pack.scenarios[0]!, b: pack.scenarios[1]! };
};

test.describe('#252: a kept edit', () => {
  test('#252 AC-1: a name and an answer survive Mocks, Log and Import', async ({ context, worker, rig }) => {
    const { pack, a } = await twoPacks();
    const p = await reviewTab(context, worker, rig, { pack });
    await openEdit(p, a.name);
    await jsonEdit(p, (m) => {
      m.name = 'Edited name';
      bodyOf(m).extra = 'edited answer';
    });
    for (const other of ['Mocks', 'Log', 'Import'] as const) {
      await tab(p, other);
      await tab(p, 'AI');
      await expect(editHeading(p, 'Edited name')).toBeFocused();
      await expect(p.getByLabel(text.editor.asJson)).toHaveValue(/"name": "Edited name"[\s\S]*"extra": "edited answer"/);
      await expect(unsavedChip(p)).toBeVisible();
    }
  });

  test('#252 AC-2, AC-11: it survives a panel close, in the form and as invalid JSON; a clean edit does not; only storage.session holds it', async ({ context, worker, rig }) => {
    const { pack, a } = await twoPacks();
    const p = await reviewTab(context, worker, rig, { pack });
    // clean: stays over a tab change, not over a close
    await openEdit(p, a.name);
    await tab(p, 'Log');
    await tab(p, 'AI');
    await expect(nameBox(p)).toHaveValue(a.name);
    expect(await keptEdit(worker)).toBeUndefined();
    await reopen(p);
    await expect(heading(p, 2)).toBeVisible();
    // changed, in the form
    await openEdit(p, a.name);
    await nameBox(p).fill('Kept over close');
    await expect.poll(async () => (await keptEdit(worker))?.packId).toBe(pack.packId);
    expect(await inLocal(worker)).not.toContain('Kept over close');
    expect(await everything(worker)).not.toContain('Kept over close');
    await reopen(p);
    await expect(nameBox(p)).toHaveValue('Kept over close');
    await expect(unsavedChip(p)).toBeVisible();
    // invalid JSON text
    await p.getByRole('button', { name: text.editor.editAsJson }).click();
    await p.getByLabel(text.editor.asJson).fill('{"half": ');
    await expect.poll(async () => JSON.stringify(await keptEdit(worker))).toContain('half');
    await reopen(p);
    await expect(p.getByLabel(text.editor.asJson)).toHaveValue('{"half": ');
    await expect(unsavedChip(p)).toBeVisible();
    expect(await inLocal(worker)).not.toContain('half');
    // a browser close empties storage.session: the pack stays, the edit does not
    await worker.evaluate(() => chrome.storage.session.clear());
    await reopen(p);
    await expect(heading(p, 2)).toBeVisible();
  });

  test('#252 AC-3, AC-4, AC-12: saved after a reopen it changes only its scenario; Stay keeps it; Discard and Save leave nothing; ticks stay', async ({ context, worker, rig }) => {
    const { pack, a, b } = await twoPacks();
    const p = await reviewTab(context, worker, rig, { pack });
    const before = await everything(worker);
    // Discard
    await openEdit(p, a.name);
    await nameBox(p).fill('Thrown away');
    await reopen(p);
    await p.getByRole('button', { name: r.backToList }).click();
    const dialog = p.getByRole('dialog', { name: text.editor.leaveTitle });
    await dialog.getByRole('button', { name: text.editor.stay }).click();
    await expect(nameBox(p)).toHaveValue('Thrown away');
    expect(await keptEdit(worker)).toBeDefined();
    await p.getByRole('button', { name: r.backToList }).click();
    await dialog.getByRole('button', { name: r.discardYes }).click();
    await expect.poll(() => keptEdit(worker)).toBeUndefined();
    await tab(p, 'Log');
    await tab(p, 'AI');
    await expect(heading(p, 2)).toBeVisible();
    await reopen(p);
    await expect(heading(p, 2)).toBeVisible();
    expect(await pendingPack(worker)).toEqual(pack);
    // Save, with a tick off
    await p.getByRole('checkbox', { name: r.addLabel({ name: b.name }) }).uncheck();
    await openEdit(p, a.name);
    await nameBox(p).fill('Saved later');
    await tab(p, 'Import');
    await tab(p, 'AI');
    await p.getByRole('button', { name: r.save }).click();
    await expect(p.getByRole('button', { name: r.editLabel({ name: 'Saved later' }) })).toBeFocused();
    await expect(p.getByRole('checkbox', { name: r.addLabel({ name: b.name }) })).not.toBeChecked();
    await expect(p.getByRole('checkbox', { name: r.addLabel({ name: 'Saved later' }) })).toBeChecked();
    const saved = await pendingPack(worker);
    expect(saved.scenarios[0]!.name).toBe('Saved later');
    expect(saved.scenarios[1]).toEqual(b);
    expect(await everything(worker)).toBe(before);
    await expect.poll(() => keptEdit(worker)).toBeUndefined();
    await reopen(p);
    await expect(row(p, 'Saved later')).toBeVisible();
    // Save of an edit brought back by a reopen
    await openEdit(p, b.name);
    await nameBox(p).fill('Saved after reopen');
    await reopen(p);
    await p.getByRole('button', { name: r.save }).click();
    await expect(p.getByRole('button', { name: r.editLabel({ name: 'Saved after reopen' }) })).toBeFocused();
    expect((await pendingPack(worker)).scenarios.map((s) => s.name)).toEqual(['Saved later', 'Saved after reopen']);
  });

  test('#252 AC-5, AC-7: another window: a changed pack keeps the edit; a replaced or discarded pack drops it, also from the Log tab', async ({ context, worker, rig }) => {
    const { pack, a } = await twoPacks();
    const p = await reviewTab(context, worker, rig, { pack });
    await openEdit(p, a.name);
    await nameBox(p).fill('Still mine');
    // the same pack changes elsewhere
    await put(worker, { [PENDING]: { ...pack, scenarios: [pack.scenarios[0], { ...pack.scenarios[1]!, name: 'Renamed elsewhere' }] } });
    await expect(nameBox(p)).toHaveValue('Still mine');
    expect(await keptEdit(worker)).toBeDefined();
    // replaced while the editor is open: the same scenario id is in the next pack
    await put(worker, { [PENDING]: { ...pack, packId: 'pack-next' } });
    await expect(heading(p, 2)).toBeVisible();
    await expect.poll(() => keptEdit(worker)).toBeUndefined();
    // discarded while another panel tab shows
    await openEdit(p, a.name);
    await nameBox(p).fill('Gone soon');
    await expect.poll(async () => (await keptEdit(worker))?.packId).toBe('pack-next');
    await tab(p, 'Log');
    await worker.evaluate((k) => chrome.storage.local.remove(k), PENDING);
    await expect.poll(() => keptEdit(worker)).toBeUndefined();
    await tab(p, 'AI');
    await expect(nameBox(p)).toHaveCount(0);
  });

  test('#252 AC-8: a stored value that cannot open shows the list and is removed', async ({ context, worker, rig }) => {
    const { pack } = await twoPacks();
    const p = await reviewTab(context, worker, rig, { pack });
    for (const value of ['x', { draft: {} }, { packId: pack.packId, draft: { id: 's1' } }, { packId: pack.packId, draft: { id: 's99', isNew: false, start: {}, mock: {}, view: 'form' } }]) {
      await worker.evaluate(async ([k, v]) => chrome.storage.session.set({ [`${k as string}:${(await chrome.windows.getCurrent()).id}`]: v }), [KEPT, value] as const);
      await reopen(p);
      await expect(heading(p, 2)).toBeVisible();
      await expect(p.getByRole('alert')).toHaveCount(0);
      await expect.poll(() => keptEdit(worker)).toBeUndefined();
    }
  });

  test('#252 AC-9: the Mocks draft and the review edit keep their own changes', async ({ context, worker, rig }) => {
    const { pack, a } = await twoPacks();
    const p = await reviewTab(context, worker, rig, { pack });
    const draftKept = () => worker.evaluate(async () => Object.keys(await chrome.storage.session.get()).some((k) => k.startsWith('stubstage:draft:')));
    await tab(p, 'Mocks');
    await p.getByRole('button', { name: 'New mock' }).click();
    await p.locator('button.way').filter({ hasText: 'Answer it' }).click();
    await nameBox(p).fill('Mocks draft');
    await tab(p, 'AI');
    await openEdit(p, a.name);
    await nameBox(p).fill('Review edit');
    await tab(p, 'Mocks');
    await expect(nameBox(p)).toHaveValue('Mocks draft');
    await reopen(p);
    await expect(nameBox(p)).toHaveValue('Review edit');
    await tab(p, 'Mocks');
    await expect(nameBox(p)).toHaveValue('Mocks draft');
    // saving the review edit leaves the Mocks draft
    await tab(p, 'AI');
    await p.getByRole('button', { name: r.save }).click();
    await expect.poll(() => keptEdit(worker)).toBeUndefined();
    expect(await draftKept()).toBe(true);
    // discarding the Mocks draft leaves a new review edit
    await openEdit(p, 'Review edit');
    await nameBox(p).fill('Second edit');
    await tab(p, 'Mocks');
    await expect(nameBox(p)).toHaveValue('Mocks draft');
    await p.getByRole('button', { name: 'Cancel' }).click();
    await p.getByRole('dialog').getByRole('button', { name: r.discardYes }).click();
    await expect.poll(draftKept).toBe(false);
    expect(await keptEdit(worker)).toBeDefined();
    await tab(p, 'AI');
    await expect(nameBox(p)).toHaveValue('Second edit');
  });

  test('#252 AC-10: storage refuses the write: it is said, and the edit survives a tab change', async ({ context, worker, rig }) => {
    const { pack, a } = await twoPacks();
    const p = await reviewTab(context, worker, rig, { pack });
    await openEdit(p, a.name);
    await p.evaluate(() => {
      Object.defineProperty(chrome.storage.session, 'set', { configurable: true, value: () => Promise.reject(new Error('quota exceeded')) });
    });
    await nameBox(p).fill('Not kept');
    const alert = p.getByRole('alert').filter({ hasText: 'Your draft could not be kept' });
    await expect(alert).toBeVisible();
    await tab(p, 'Log');
    await tab(p, 'AI');
    await expect(nameBox(p)).toHaveValue('Not kept');
    await expect(alert).toBeVisible();
  });
});

test('#252 with #247: invalid JSON in a Body box, as the only change, survives Log and a panel close and stops Save', async ({ context, worker, rig }) => {
  const { pack, a } = await twoPacks();
  const p = await reviewTab(context, worker, rig, { pack });
  await openEdit(p, a.name);
  const body = p.getByLabel('Body (JSON)', { exact: true });
  const kept = async () => JSON.stringify(await keptEdit(worker)) ?? '';
  const broken = async () => {
    await expect(body).toHaveValue('{"id":');
    await expect(body).toHaveAccessibleDescription(/^Not valid JSON/);
    await expect(unsavedChip(p)).toBeVisible();
  };
  // a fix the API file accepts: the answer as it was, one string changed
  const fixed = JSON.parse(await body.inputValue()) as Record<string, unknown>;
  const key = Object.keys(fixed).find((k) => typeof fixed[k] === 'string')!;
  fixed[key] = 'fixed by hand';
  await body.fill('{"id":');
  await broken();
  await tab(p, 'Log');
  await tab(p, 'AI');
  await broken();
  await expect.poll(kept).toContain('Not valid JSON');
  await reopen(p);
  await broken();
  // refused: the broken box takes the focus and the pack is as it was
  await p.getByRole('button', { name: r.save }).click();
  await expect(body).toBeFocused();
  await broken();
  expect(await pendingPack(worker)).toEqual(pack);
  await body.fill(JSON.stringify(fixed));
  await p.getByRole('button', { name: r.save }).click();
  await expect(p.getByRole('button', { name: r.editLabel({ name: a.name }) })).toBeFocused();
  const saved = await pendingPack(worker);
  expect(JSON.stringify(saved.scenarios[0])).toContain('fixed by hand');
  expect(saved.scenarios.slice(1)).toEqual(pack.scenarios.slice(1));
  await expect.poll(() => keptEdit(worker)).toBeUndefined();
  expect(await worker.evaluate(async () => JSON.stringify(await chrome.storage.session.get()))).not.toMatch(/ai-draft|stubstage:draft|Not valid JSON|fixed by hand/);
});

test.describe('issue 259: a double click on a dialog button', () => {
  const leave = (p: Page) => p.getByRole('dialog', { name: text.editor.leaveTitle });
  const noteDialog = (p: Page) => p.getByRole('dialog', { name: r.noteLabel });
  const preview = (p: Page) => p.getByRole('dialog', { name: text.ai.previewTitle });
  const editButton = (p: Page, name: string) => p.getByRole('button', { name: r.editLabel({ name }) });
  /** Time for a click that should do nothing to show what it did. */
  const settle = (p: Page) => p.waitForTimeout(500);
  const renamed = async (context: BrowserContext, worker: Worker, rig: { url: string }) => {
    const { pack, a } = await twoPacks();
    const p = await reviewTab(context, worker, rig, { pack });
    await openEdit(p, a.name);
    await nameBox(p).fill('Changed name');
    await p.getByRole('button', { name: r.backToList }).click();
    await expect(leave(p)).toBeVisible();
    return { p, pack, a };
  };
  /** Counts the writes of the pack; `hold`: they wait for `__release()`. */
  const watchSaves = (p: Page, hold: boolean) =>
    p.evaluate(
      ([key, held]) => {
        const w = window as unknown as { saves: number; __release: () => void };
        const real = chrome.storage.local.set.bind(chrome.storage.local);
        const gate = new Promise<void>((resolve) => (w.__release = resolve));
        w.saves = 0;
        Object.defineProperty(chrome.storage.local, 'set', {
          configurable: true,
          value: async (items: Record<string, unknown>) => {
            if (key in items) {
              w.saves++;
              if (held) await gate;
            }
            return real(items);
          },
        });
      },
      [PENDING, hold] as const,
    );
  const saves = (p: Page) => p.evaluate(() => (window as unknown as { saves: number }).saves);
  const release = (p: Page) => p.evaluate(() => (window as unknown as { __release(): void }).__release());

  test('#259 AC-1: a double click on Discard leaves the list, with focus on Edit and the pack unchanged', async ({ context, worker, rig }) => {
    const { p, pack, a } = await renamed(context, worker, rig);
    await leave(p).getByRole('button', { name: r.discardYes }).dblclick();
    await expect(heading(p, 2)).toBeVisible();
    await settle(p);
    await expect(p.getByRole('dialog')).toHaveCount(0);
    await expect(editButton(p, a.name)).toBeFocused();
    expect(await pendingPack(worker)).toEqual(pack);
  });

  test('#259 AC-2: a double click on Save saves once', async ({ context, worker, rig }) => {
    const { p } = await renamed(context, worker, rig);
    await watchSaves(p, false);
    await leave(p).getByRole('button', { name: text.common.save }).dblclick();
    await expect(heading(p, 2)).toBeVisible();
    await settle(p);
    await expect(p.getByRole('dialog')).toHaveCount(0);
    await expect(editButton(p, 'Changed name')).toBeFocused();
    expect(await saves(p)).toBe(1);
    expect((await pendingPack(worker)).scenarios[0]!.name).toBe('Changed name');
  });

  test('#259 AC-2: a slow save, the second click before the list shows', async ({ context, worker, rig }) => {
    const { p } = await renamed(context, worker, rig);
    await watchSaves(p, true);
    await tripleOver(p, leave(p).getByRole('button', { name: text.common.save }), p.getByRole('button', { name: r.backToList }));
    await settle(p);
    await expect(p.getByRole('dialog')).toHaveCount(0);
    await release(p);
    await expect(heading(p, 2)).toBeVisible();
    await expect(editButton(p, 'Changed name')).toBeFocused();
    expect(await saves(p)).toBe(1);
  });

  test('#259 AC-2: a slow save, the second click only after the list shows', async ({ context, worker, rig }) => {
    const { p } = await renamed(context, worker, rig);
    await watchSaves(p, true);
    await clickAs(p, leave(p).getByRole('button', { name: text.common.save }), 1);
    await expect(leave(p)).toHaveCount(0);
    await release(p);
    await expect(heading(p, 2)).toBeVisible();
    await clickAs(p, p.getByRole('button', { name: text.ai.tryAgain }), 2, 3);
    await settle(p);
    await expect(p.getByRole('dialog')).toHaveCount(0);
    await expect(editButton(p, 'Changed name')).toBeFocused();
    expect(await saves(p)).toBe(1);
  });

  test('#259 AC-3: the note: later clicks of a Cancel press nothing below it', async ({ context, worker, rig }) => {
    const { pack, a } = await twoPacks();
    const p = await reviewTab(context, worker, rig, { pack });
    const retry = p.getByRole('button', { name: r.retry({ n: 2 }) });
    await retry.click();
    await tripleOver(p, noteDialog(p).getByRole('button', { name: text.common.cancel }), editButton(p, a.name));
    await settle(p);
    await expect(heading(p, 2)).toBeVisible();
    await expect(p.getByRole('dialog')).toHaveCount(0);
    await expect(retry).toBeFocused();
  });

  test('#259 AC-3: a confirm: later clicks of a Discard leave the form below as one click does', async ({ context, worker, rig }) => {
    const { pack } = await twoPacks();
    const p = await reviewTab(context, worker, rig, { pack, api: kept([ENDPOINTS.feed, ENDPOINTS.users]) });
    await p.getByRole('button', { name: text.ai.tryAgain }).click();
    await clickAs(p, p.getByRole('dialog').getByRole('button', { name: r.discardYes }), 1);
    await expect(p.getByRole('heading', { name: t.homeTitle })).toBeVisible();
    const focused = () => p.evaluate(() => document.activeElement?.outerHTML);
    const after = await focused();
    await clickAs(p, p.getByRole('checkbox', { name: 'Normal reply' }), 2, 3);
    await expect(p.getByRole('checkbox', { name: 'Normal reply' })).not.toBeChecked();
    await clickAs(p, p.getByLabel(t.endpoint, { exact: true }), 2);
    expect(await focused()).toBe(after);
    await expect(p.getByLabel(t.endpoint, { exact: true })).toHaveValue(EP);
  });

  test('#259 AC-4: Continue and Send, each double-clicked, with the later click over Send and Stop', async ({ context, worker, rig }) => {
    const { pack } = await twoPacks();
    const p = await reviewTab(context, worker, rig, { pack, script: [{ hang: true }] });
    await p.getByRole('button', { name: r.retry({ n: 2 }) }).click();
    const send = preview(p).getByRole('button', { name: 'Send to Ollama' });
    await clickAs(p, noteDialog(p).getByRole('button', { name: r.noteContinue }), 1);
    await expect(send).toBeEnabled();
    await clickAs(p, send, 2, 3);
    await settle(p);
    await expect(preview(p)).toBeVisible();
    expect(await get(worker, 'testAiCalls')).toBeUndefined();

    await clickAs(p, send, 1);
    const stop = p.getByRole('button', { name: t.stop });
    await clickAs(p, stop, 2, 3);
    await expect.poll(async () => ((await get(worker, 'testAiCalls')) as unknown[] | undefined)?.length).toBe(1);
    await settle(p);
    await expect(stop).toBeVisible();
    expect(await get(worker, 'testAiAborted')).toBeUndefined();
  });

  test('#259 AC-4: a real double click on Continue keeps "What will be sent" open', async ({ context, worker, rig }) => {
    const { pack } = await twoPacks();
    const p = await reviewTab(context, worker, rig, { pack, script: [{ hang: true }] });
    await p.getByRole('button', { name: r.retry({ n: 2 }) }).click();
    await noteDialog(p).getByRole('button', { name: r.noteContinue }).dblclick();
    await settle(p);
    await expect(preview(p)).toBeVisible();
    expect(await get(worker, 'testAiCalls')).toBeUndefined();
  });
});

test.describe('issue 260: a double click on Save', () => {
  const saveButton = (p: Page) => p.getByRole('button', { name: r.save, exact: true });
  const box = (p: Page) => p.locator('.check-box');
  const anyway = (p: Page) => box(p).getByRole('button', { name: text.check.saveAnyway });
  const editButton = (p: Page, name: string) => p.getByRole('button', { name: r.editLabel({ name }) });
  const feedback = (p: Page) => p.getByRole('heading', { name: text.feedback.title });
  /** Time for a click that should do nothing to show what it did. */
  const settle = (p: Page) => p.waitForTimeout(500);
  /** The first scenario open in the editor, changed in the JSON view. */
  const editing = async (context: BrowserContext, worker: Worker, rig: { url: string }, change: (mock: Record<string, unknown>) => void, size = { width: 420, height: 920 }) => {
    const pack = await packOf(named('users-default.json'));
    const a = pack.scenarios[0]!;
    const p = await reviewTab(context, worker, rig, { pack });
    await p.setViewportSize(size);
    await openEdit(p, a.name);
    await jsonEdit(p, change);
    return { p, pack, a };
  };
  const noName = (m: Record<string, unknown>) => delete bodyOf(m).name;
  const rename = (m: Record<string, unknown>) => (m.name = 'Changed name');
  const stopped = async (p: Page, worker: Worker, pack: PendingPack) => {
    await expect(anyway(p)).toBeVisible();
    await settle(p);
    await expect(box(p)).toBeFocused();
    await expect(feedback(p)).toHaveCount(0);
    expect(await pendingPack(worker)).toEqual(pack);
  };
  const listShows = async (p: Page, n: number, name: string) => {
    await expect(heading(p, n)).toBeVisible();
    await settle(p);
    await expect(p.getByRole('dialog')).toHaveCount(0);
    await expect(feedback(p)).toHaveCount(0);
    await expect(editButton(p, name)).toBeFocused();
  };

  test('#260 AC-1: a double click on Save with a problem shows the box and saves nothing', async ({ context, worker, rig }) => {
    const { p, pack } = await editing(context, worker, rig, noName);
    await saveButton(p).dblclick();
    await stopped(p, worker, pack);
  });

  test('#260 AC-1: the left of Save in a small panel does not open Send feedback', async ({ context, worker, rig }) => {
    const { p, pack } = await editing(context, worker, rig, noName, { width: 360, height: 600 });
    await dblclickLeft(saveButton(p));
    await stopped(p, worker, pack);
  });

  test('#260 AC-6: a double and a triple click on Save without problems save once and press nothing in the list', async ({ context, worker, rig }) => {
    const { p, pack } = await editing(context, worker, rig, rename);
    const writes = await watchWrites(p, PENDING, true);
    await clickAs(p, saveButton(p), 1, 2, 3);
    await writes.release();
    await expect(heading(p, pack.scenarios.length)).toBeVisible();
    await clickAs(p, p.getByRole('button', { name: text.ai.tryAgain }), 2, 3);
    await listShows(p, pack.scenarios.length, 'Changed name');
    expect(await writes.count()).toBe(1);
  });

  test('#260 AC-8: a separate click on Save while the save runs writes nothing', async ({ context, worker, rig }) => {
    const { p, pack } = await editing(context, worker, rig, rename);
    const writes = await watchWrites(p, PENDING, true);
    await clickAs(p, saveButton(p), 1);
    await clickAs(p, saveButton(p), 1);
    await settle(p);
    await writes.release();
    await listShows(p, pack.scenarios.length, 'Changed name');
    expect(await writes.count()).toBe(1);
  });

  for (const kept of [false, true]) {
    const which = kept ? '"Save" with the problem kept on purpose' : '"Save anyway"';
    const open = async (context: BrowserContext, worker: Worker, rig: { url: string }) => {
      const at = await editing(context, worker, rig, noName);
      await saveButton(at.p).click();
      await expect(anyway(at.p)).toBeVisible();
      if (kept) await box(at.p).getByRole('button', { name: text.check.keepOnPurpose }).click();
      return { ...at, button: kept ? box(at.p).getByRole('button', { name: text.common.save, exact: true }) : anyway(at.p) };
    };

    test(`#260 AC-7: a double click on ${which} saves once and leaves the list`, async ({ context, worker, rig }) => {
      const { p, pack, a, button } = await open(context, worker, rig);
      const writes = await watchWrites(p, PENDING);
      await button.dblclick();
      await listShows(p, pack.scenarios.length, a.name);
      expect(await writes.count()).toBe(1);
    });

    test(`#260 AC-7: later clicks of ${which} press nothing in the list`, async ({ context, worker, rig }) => {
      const { p, pack, a, button } = await open(context, worker, rig);
      const writes = await watchWrites(p, PENDING);
      await clickAs(p, button, 1);
      await expect(heading(p, pack.scenarios.length)).toBeVisible();
      await clickAs(p, p.getByRole('button', { name: text.ai.tryAgain }), 2, 3);
      await listShows(p, pack.scenarios.length, a.name);
      expect(await writes.count()).toBe(1);
    });
  }
});
