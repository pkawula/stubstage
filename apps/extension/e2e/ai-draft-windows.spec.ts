import type { BrowserContext, Worker } from '@playwright/test';
import { runScenarios, standInPayload, type AskResult, type PendingPack } from '@stubstage/core/ai-scenarios';
import { askResultOf, ENDPOINTS, loadFixtures } from '../shared/ai-scenario-fixtures';
import { checkText, scenarioWords } from '../shared/text/compose';
import { text } from '../shared/text/text';
import { expect, file, seed, type Page } from './fixtures';
import { base, tabOf } from './layout';
import { test, type Rig } from './rig';
import { unsaved } from './ui';

// #286: each browser window keeps its own unsaved edit of the AI review. The panel is a tab inside each window. Needs no lab.

const r = text.ai.gen.reviewScreen;
const nameBox = (p: Page) => p.getByLabel(text.common.name, { exact: true });
const editButton = (p: Page, name: string) => p.getByRole('button', { name: r.editLabel({ name }) });
const openEdit = (p: Page, name: string) => editButton(p, name).click();
const save = (p: Page) => p.locator('.bar:not(.check-foot)').getByRole('button', { name: r.save }).click();
const back = (p: Page) => p.getByRole('button', { name: r.backToList }).click();
const discard = async (p: Page) => {
  await back(p);
  await p.getByRole('dialog').getByRole('button', { name: r.discardYes }).click();
};
const panelTab = (p: Page, name: 'Mocks' | 'Log' | 'AI') => p.getByRole('tab', { name }).click();
const said = (p: Page) => p.getByRole('alert').filter({ hasText: r.gone });
const keptItems = (p: Page) => p.locator('.check-box .check-item').filter({ hasText: text.check.keptOnPurpose });

async function packOf(): Promise<PendingPack> {
  const fx = loadFixtures().find((f) => f.file === 'made-missing-two-dropped.json')!.fixture;
  const endpoint = ENDPOINTS[fx.endpoint]!;
  let n = 0;
  const run = await runScenarios(
    { endpoint, kinds: fx.kinds, count: fx.count, model: fx.model, provider: 'ollama', site: 'localhost', apiName: 'orders-api.yaml', payloadText: standInPayload(endpoint).text, text: checkText, words: scenarioWords },
    { ask: async (): Promise<AskResult> => askResultOf(fx.replies[Math.min(n++, fx.replies.length - 1)]!), now: () => new Date('2026-12-09T12:00:00Z'), uuid: () => 'pack-e2e', seed: () => 7 },
  );
  return run.pack;
}
const putPack = (worker: Worker, pack: PendingPack) => worker.evaluate((p) => chrome.storage.local.set({ 'stubstage:ai-pending': p }), pack);
const pendingNames = async (worker: Worker) => worker.evaluate(async () => ((await chrome.storage.local.get('stubstage:ai-pending'))['stubstage:ai-pending'] as { scenarios: { name: string }[] }).scenarios.map((s) => s.name));
/** Every kept edit of the review: key -> the name in it. */
const edits = (worker: Worker) =>
  worker.evaluate(async () =>
    Object.fromEntries(Object.entries(await chrome.storage.session.get(null)).flatMap(([k, v]) => (k.startsWith('stubstage:ai-draft') ? [[k, (v as { draft: { mock: { name: string } } }).draft.mock.name]] : []))),
  );
const key = (win: number) => `stubstage:ai-draft:${win}`;
const names = async (worker: Worker) => Object.values(await edits(worker)).sort();

/** A browser window with a web page, so it stays open while its panel is closed. */
const newWindow = (worker: Worker, rig: Rig) => worker.evaluate(async (url) => (await chrome.windows.create({ url, focused: true }))!.id!, `${rig.url}/`);
/** The panel of a window, as a tab in it. */
async function panelIn(context: BrowserContext, worker: Worker, rig: Rig, win: number): Promise<Page> {
  const url = `${base(worker)}sidepanel.html?tab=${await tabOf(worker, `${rig.url}/`)}&w=${win}`;
  const made = context.waitForEvent('page', (p) => p.url() === url);
  await worker.evaluate(([windowId, u]) => chrome.tabs.create({ windowId: windowId as number, url: u as string }), [win, url] as const);
  const page = await made;
  await page.setViewportSize({ width: 420, height: 920 });
  await expect(page.getByRole('switch')).toBeVisible();
  await panelTab(page, 'AI');
  return page;
}
async function reopen(context: BrowserContext, worker: Worker, rig: Rig, win: number, p: Page) {
  await p.waitForTimeout(300);
  await p.close();
  return panelIn(context, worker, rig, win);
}
async function setup(context: BrowserContext, worker: Worker, rig: Rig) {
  const pack = await packOf();
  await seed(worker, file([]));
  const site = await context.newPage();
  await site.goto(rig.url + '/');
  await worker.evaluate((values) => chrome.storage.local.set(values), {
    'stubstage:ai': { provider: 'ollama', models: { ollama: 'qwen3:30b-a3b' } },
    'stubstage:api': { name: 'orders-api.yaml', format: 'OpenAPI 3.1', updated: Date.now(), endpoints: [ENDPOINTS.users], notLoaded: 0, marks: [], newly: [] },
    'stubstage:ai-pending': pack,
  });
  return { pack, a: pack.scenarios[0]!, b: pack.scenarios[1]! };
}
async function panel(context: BrowserContext, worker: Worker, rig: Rig) {
  const win = await newWindow(worker, rig);
  return { win, p: await panelIn(context, worker, rig, win) };
}
/** A window whose panel holds an unsaved name in this scenario. */
async function changed(context: BrowserContext, worker: Worker, rig: Rig, scenario: string, name: string) {
  const w = await panel(context, worker, rig);
  await openEdit(w.p, scenario);
  await nameBox(w.p).fill(name);
  await expect.poll(() => names(worker)).toContain(name);
  return w;
}
const shows = async (p: Page, name: string) => {
  await expect(nameBox(p)).toHaveValue(name);
  await expect(unsaved(p)).toBeVisible();
};

test('#286 AC-1 AC-4: another window shows the list, and opening and leaving a scenario there keeps the edit', async ({ context, worker, rig }) => {
  const { b: second } = await setup(context, worker, rig);
  const scenario = (await packOf()).scenarios[0]!.name;
  const a = await changed(context, worker, rig, scenario, 'mine');
  const b = await panel(context, worker, rig);
  await expect(editButton(b.p, second.name)).toBeVisible();
  await expect(nameBox(b.p)).toHaveCount(0);
  for (const step of [() => openEdit(b.p, second.name), () => back(b.p)]) {
    await step();
    await b.p.waitForTimeout(300);
    expect(await names(worker)).toEqual(['mine']);
    a.p = await reopen(context, worker, rig, a.win, a.p);
    await shows(a.p, 'mine');
  }
});

test('#286 AC-2: each window shows its own; Discard and Save in one leave the other', async ({ context, worker, rig }) => {
  const s = await setup(context, worker, rig);
  const a = await changed(context, worker, rig, s.a.name, 'mine a');
  const b = await changed(context, worker, rig, s.b.name, 'mine b');
  a.p = await reopen(context, worker, rig, a.win, a.p);
  b.p = await reopen(context, worker, rig, b.win, b.p);
  await shows(a.p, 'mine a');
  await shows(b.p, 'mine b');
  await discard(b.p);
  await expect.poll(() => edits(worker)).toEqual({ [key(a.win)]: 'mine a' });
  await openEdit(b.p, s.b.name);
  await nameBox(b.p).fill('saved b');
  await save(b.p);
  await expect(editButton(b.p, 'saved b')).toBeVisible();
  await expect.poll(() => edits(worker)).toEqual({ [key(a.win)]: 'mine a' });
  a.p = await reopen(context, worker, rig, a.win, a.p);
  await shows(a.p, 'mine a');
  await save(a.p);
  await expect.poll(() => edits(worker)).toEqual({});
  expect(await pendingNames(worker)).toEqual(['mine a', 'saved b']);
});

test('#286 AC-3: a choice as the only change stays when another window opens and leaves a scenario', async ({ context, worker, rig }) => {
  const s = await setup(context, worker, rig);
  let a = await panel(context, worker, rig);
  await openEdit(a.p, s.a.name);
  await keptItems(a.p).getByRole('button', { name: text.check.undo }).click();
  await expect(keptItems(a.p)).toHaveCount(0);
  await expect(unsaved(a.p)).toBeVisible();
  const b = await panel(context, worker, rig);
  await openEdit(b.p, s.b.name);
  await back(b.p);
  await b.p.waitForTimeout(300);
  a = { win: a.win, p: await reopen(context, worker, rig, a.win, a.p) };
  await expect(unsaved(a.p)).toBeVisible();
  await expect(nameBox(a.p)).toHaveValue(s.a.name);
  await expect(keptItems(a.p)).toHaveCount(0);
});

for (const end of ['Save', 'Discard'] as const) {
  test(`#286 AC-5: a closed window's edit moves to the next panel opened, and after ${end} does not come back`, async ({ context, worker, rig }) => {
    const s = await setup(context, worker, rig);
    const winB = await newWindow(worker, rig);
    const a = await changed(context, worker, rig, s.a.name, 'mine');
    await worker.evaluate((id) => chrome.windows.remove(id), a.win);
    let b = await panelIn(context, worker, rig, winB);
    await shows(b, 'mine');
    await expect.poll(() => edits(worker)).toEqual({ [key(winB)]: 'mine' });
    b = await reopen(context, worker, rig, winB, b);
    await shows(b, 'mine');
    if (end === 'Save') await save(b);
    else await discard(b);
    await expect.poll(() => edits(worker)).toEqual({});
    b = await reopen(context, worker, rig, winB, b);
    await expect(editButton(b, end === 'Save' ? 'mine' : s.a.name)).toBeVisible();
    await expect(nameBox(b)).toHaveCount(0);
  });
}

test("#286 AC-5: an own edit comes first; the closed window's stays for a later opening", async ({ context, worker, rig }) => {
  const s = await setup(context, worker, rig);
  const a = await changed(context, worker, rig, s.a.name, 'mine a');
  const b = await changed(context, worker, rig, s.b.name, 'mine b');
  await worker.evaluate((id) => chrome.windows.remove(id), a.win);
  b.p = await reopen(context, worker, rig, b.win, b.p);
  await shows(b.p, 'mine b');
  expect(await names(worker)).toEqual(['mine a', 'mine b']);
  const c = await panel(context, worker, rig);
  await shows(c.p, 'mine a');
  await expect.poll(() => edits(worker)).toEqual({ [key(c.win)]: 'mine a', [key(b.win)]: 'mine b' });
});

test('#286 AC-7: another window saves another scenario, and scenarios are added: the edit stays and can be saved', async ({ context, worker, rig }) => {
  const s = await setup(context, worker, rig);
  const a = await changed(context, worker, rig, s.a.name, 'mine a');
  const b = await panel(context, worker, rig);
  await openEdit(b.p, s.b.name);
  await nameBox(b.p).fill('saved b');
  await save(b.p);
  await expect(editButton(b.p, 'saved b')).toBeVisible();
  const now = (await worker.evaluate(async () => (await chrome.storage.local.get('stubstage:ai-pending'))['stubstage:ai-pending'])) as PendingPack;
  await putPack(worker, { ...now, scenarios: [...now.scenarios, { ...s.a, id: 's-added', name: 'Added later' }] });
  await shows(a.p, 'mine a');
  a.p = await reopen(context, worker, rig, a.win, a.p);
  await shows(a.p, 'mine a');
  await save(a.p);
  await expect.poll(() => pendingNames(worker)).toEqual(['mine a', 'saved b', 'Added later']);
  await expect(said(a.p)).toHaveCount(0);
});

test('#286 AC-8: a second save of a scenario another window saved is refused', async ({ context, worker, rig }) => {
  const s = await setup(context, worker, rig);
  const a = await changed(context, worker, rig, s.a.name, 'from A');
  const b = await changed(context, worker, rig, s.a.name, 'from B');
  await save(a.p);
  await expect(editButton(a.p, 'from A')).toBeVisible();
  await save(b.p);
  await expect(b.p.getByRole('alert').filter({ hasText: text.editor.conflict({ deleted: false }) })).toBeVisible();
  await shows(b.p, 'from B');
  expect(await pendingNames(worker)).toEqual(['from A', s.b.name]);
  await expect.poll(() => names(worker)).toEqual(['from B']);
  await discard(b.p);
  await openEdit(b.p, 'from A');
  await nameBox(b.p).fill('B again');
  await save(b.p);
  await expect.poll(() => pendingNames(worker)).toEqual(['B again', s.b.name]);
});

for (const how of ['Add', 'Try again', 'a new pack'] as const) {
  test(`#286 AC-9: another window ends the pack (${how}): the panel with an unsaved edit says so, others do not`, async ({ context, worker, rig }) => {
    const s = await setup(context, worker, rig);
    const a = await changed(context, worker, rig, s.a.name, 'mine');
    await panelTab(a.p, 'Log');
    const b = await panel(context, worker, rig);
    await expect(editButton(b.p, s.a.name)).toBeVisible();
    if (how === 'Add') await b.p.getByRole('button', { name: r.add({ n: 2 }) }).click();
    else if (how === 'Try again') {
      await b.p.getByRole('button', { name: text.ai.tryAgain }).click();
      await b.p.getByRole('dialog').getByRole('button', { name: r.discardYes }).click();
    } else await putPack(worker, { ...s.pack, packId: 'pack-next' });
    await expect(said(a.p)).toBeVisible();
    await expect.poll(() => edits(worker)).toEqual({});
    await b.p.waitForTimeout(300);
    await expect(said(b.p)).toHaveCount(0);
  });
}

test('#286 AC-9: a panel closed when the pack ended says so at the next opening, once', async ({ context, worker, rig }) => {
  const s = await setup(context, worker, rig);
  let a = await changed(context, worker, rig, s.a.name, 'mine');
  await a.p.waitForTimeout(300);
  await a.p.close();
  await putPack(worker, { ...s.pack, packId: 'pack-next' });
  a = { win: a.win, p: await panelIn(context, worker, rig, a.win) };
  await expect(said(a.p)).toBeVisible();
  await expect(editButton(a.p, s.a.name)).toBeVisible();
  await expect.poll(() => edits(worker)).toEqual({});
  a.p = await reopen(context, worker, rig, a.win, a.p);
  await expect(editButton(a.p, s.a.name)).toBeVisible();
  await a.p.waitForTimeout(300);
  await expect(said(a.p)).toHaveCount(0);
});
