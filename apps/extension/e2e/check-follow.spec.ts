import type { BrowserContext, Worker } from '@playwright/test';
import { runScenarios, standInPayload, type AskResult, type PendingPack } from '@stubstage/core/ai-scenarios';
import { askResultOf, ENDPOINTS, loadFixtures } from '../shared/ai-scenario-fixtures';
import { checkText, scenarioWords } from '../shared/text/compose';
import { text } from '../shared/text/text';
import { expect, file, seed, stored, type Page } from './fixtures';
import { panelFor } from './layout';
import { cue, mock, open, reply, test, type Rig } from './rig';
import { editorMenu, pick, savedNote, unfold } from './ui';

// #248: the problems of the API check box stay with their cues. Needs no lab.

type Obj = Record<string, unknown>;
interface Saved { mocks: { enabled: boolean; sequence: { cues: Obj[] } }[] }
const cuesSaved = async (worker: Worker) => ((await stored(worker)) as Saved).mocks[0]!.sequence.cues;
const marks = (worker: Worker) => worker.evaluate(async () => ((await chrome.storage.local.get('stubstage:api'))['stubstage:api'] as { marks: unknown[] }).marks);

const editor = (p: Page) => p.getByRole('region', { name: 'Mock editor' });
const cueAt = (p: Page, n: number) => editor(p).getByRole('region', { name: `Cue ${n}`, exact: true });
const body = (p: Page, n: number) => cueAt(p, n).getByLabel('Body (JSON)', { exact: true });
const menu = (p: Page, n: number, item: 'Copy' | 'Move up' | 'Move down' | 'Delete') => pick(p, `More for Cue ${n}`, item);
const addCue = (p: Page) => editor(p).getByRole('button', { name: 'Add cue', exact: true }).click();
const box = (p: Page) => editor(p).locator('.check-box');
const items = (p: Page) => box(p).locator('.check-item');
const use = (p: Page, v: string) => box(p).getByRole('button', { name: `Use ${v}`, exact: true });
const save = (p: Page) => editor(p).locator('.bar:not(.check-foot)').getByRole('button', { name: 'Save', exact: true }).click();
const boxButton = (p: Page, name: string) => box(p).locator('.check-foot').getByRole('button', { name, exact: true });

const SCHEMA = { type: 'object', properties: { total: { type: 'number' }, id: { type: 'number' } } };
/** `n` breaks the API file: the box offers "Use n". `ok` cues do not. */
const badCue = (n: string, over: Obj = {}) => reply({ json: { total: n }, ...over });
const fine = (n: number) => reply({ json: { total: n } });
const fixed = (n: number, over: Obj = {}) => reply({ json: { total: n }, ...over });
const echo = (...cues: object[]) => ({ ...mock('g', '/api/echo', cue(...cues)), match: { methods: ['GET'], url: { type: 'exact', value: '/api/echo' } } });
const keep = (worker: Worker, schema: object = SCHEMA) =>
  worker.evaluate(async (value) => chrome.storage.local.set({ 'stubstage:api': value }), {
    name: 'api.yaml', format: 'OpenAPI 3.1', updated: Date.now(), notLoaded: 0, marks: [], newly: [],
    endpoints: [{ method: 'GET', path: '/api/echo', responses: [{ status: 200, schema }] }],
  });

async function editing(context: BrowserContext, worker: Worker, rig: Rig, m: Record<string, unknown>, schema?: object): Promise<Page> {
  await open(context, worker, rig, [m as ReturnType<typeof mock>]);
  await keep(worker, schema);
  const p = await panelFor(context, worker, rig.url + '/');
  await p.getByRole('button', { name: 'Open g' }).click();
  await expect(box(p)).toBeVisible();
  return p;
}
const jsonCues = async (p: Page, change: (cues: Obj[]) => Obj[]) => {
  const area = editor(p).getByLabel(text.editor.asJson);
  const m = JSON.parse(await area.inputValue()) as { sequence: { cues: Obj[] } };
  m.sequence.cues = change(m.sequence.cues);
  await area.fill(JSON.stringify(m, null, 2));
};

test('#248 AC-1: after a move, up or down, Use changes only the cue of the problem', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, echo(badCue('1.5'), fine(2)));
  await menu(p, 1, 'Move down');
  await use(p, '1.5').click();
  await expect(body(p, 1)).toHaveValue('{\n  "total": 2\n}');
  await expect(body(p, 2)).toHaveValue('{\n  "total": 1.5\n}');
  await save(p);
  await expect(savedNote(p)).toBeVisible();
  expect(await cuesSaved(worker)).toEqual([fine(2), fixed(1.5)]);
});

test('#248 AC-1: moving the other cue past the bad one', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, echo(badCue('1.5'), fine(2)));
  await menu(p, 2, 'Move up');
  await use(p, '1.5').click();
  await save(p);
  await expect(savedNote(p)).toBeVisible();
  expect(await cuesSaved(worker)).toEqual([fine(2), fixed(1.5)]);
});

test('#248 AC-2: a copy or delete before the bad cue and a cue added at the end', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, echo(fine(1), fine(2), badCue('3.5')));
  await menu(p, 1, 'Copy');
  await menu(p, 3, 'Delete');
  await menu(p, 1, 'Delete');
  await addCue(p);
  await use(p, '3.5').click();
  await save(p);
  await expect(savedNote(p)).toBeVisible();
  expect(await cuesSaved(worker)).toEqual([fine(1), fixed(3.5), reply({ json: {} })]);
});

test('#248 AC-3: a copy leaves the problem with the original; the next check lists the copy', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, echo(badCue('1.5')));
  await menu(p, 1, 'Copy');
  await expect(items(p)).toHaveCount(1);
  await use(p, '1.5').click();
  await expect(body(p, 1)).toHaveValue('{\n  "total": 1.5\n}');
  await expect(body(p, 2)).toHaveValue('{\n  "total": "1.5"\n}');
  await expect(items(p)).toHaveCount(1);
  await use(p, '1.5').click();
  await expect(body(p, 2)).toHaveValue('{\n  "total": 1.5\n}');
});

test('#248 AC-4: a deleted cue takes its problems; Remove all cues takes all and Add cues brings none back', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, echo(badCue('1.5'), badCue('2.5')));
  await expect(box(p)).toContainText('2 problems');
  await menu(p, 1, 'Delete');
  await expect(box(p)).toContainText('1 problem');
  await expect(items(p)).toHaveCount(1);
  await expect(use(p, '1.5')).toHaveCount(0);
  await use(p, '2.5').click();
  await expect(body(p, 1)).toHaveValue('{\n  "total": 2.5\n}');
  await editor(p).getByRole('button', { name: 'Back', exact: true }).click();
  await p.getByRole('dialog').getByRole('button', { name: /^Discard/ }).click();
  await p.getByRole('button', { name: 'Open g' }).click();
  await expect(items(p)).toHaveCount(2);
  await unfold(editor(p));
  await editor(p).getByRole('button', { name: 'Remove all cues', exact: true }).click();
  await expect(box(p)).toHaveCount(0);
  await editor(p).getByRole('button', { name: 'Add cues', exact: true }).click();
  await expect(body(p, 1)).toHaveValue('{}');
  await expect(box(p)).toHaveCount(0);
});

test('#248 AC-5: equal cues keep their own problem over a delete and a move', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, echo(badCue('1.5'), badCue('1.5'), badCue('1.5')));
  await menu(p, 2, 'Delete');
  await expect(items(p)).toHaveCount(2);
  await menu(p, 1, 'Move down');
  await use(p, '1.5').first().click();
  // The fix checks again: the other cue is still listed.
  await expect(items(p)).toHaveCount(1);
  await expect(body(p, 1)).toHaveValue('{\n  "total": "1.5"\n}');
  await expect(body(p, 2)).toHaveValue('{\n  "total": 1.5\n}');
});

test('#248 AC-6: moves, copies and deletes in a row, also after a fix', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, echo(badCue('1.5'), badCue('2.5'), reply({ json: { id: '3.5' } })));
  await menu(p, 3, 'Move up');
  await use(p, '2.5').click();
  await menu(p, 1, 'Copy');
  await menu(p, 4, 'Move up');
  await menu(p, 2, 'Delete');
  await menu(p, 1, 'Move down');
  await use(p, '3.5').click();
  await menu(p, 2, 'Move down');
  await use(p, '1.5').click();
  await save(p);
  await expect(savedNote(p)).toBeVisible();
  expect(await cuesSaved(worker)).toEqual([fixed(2.5), reply({ json: { id: 3.5 } }), fixed(1.5)]);
});

test('#248 AC-7: another cue type drops its problems; another body kind drops the body ones, not the status one', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, echo(badCue('1.5'), badCue('2.5'), badCue('3.5', { status: 500 })));
  await expect(items(p)).toHaveCount(3);
  const type = cueAt(p, 1).getByLabel('Cue type', { exact: true });
  await type.selectOption('real');
  await expect(items(p)).toHaveCount(2);
  await type.selectOption('response');
  await expect(items(p)).toHaveCount(2);
  for (const n of [2, 3]) {
    await unfold(cueAt(p, n));
    await cueAt(p, n).getByLabel('Body kind', { exact: true }).selectOption('text');
  }
  await expect(items(p)).toHaveCount(1);
  await expect(box(p).locator('.check-field')).toHaveText(['status']);
  await cueAt(p, 2).getByLabel('Body kind', { exact: true }).selectOption('json');
  await expect(items(p)).toHaveCount(1);
});

test('#248 AC-8: an edit in place keeps the problem; Use works on the body as it is now', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, echo(badCue('1.5'), fine(2)));
  await body(p, 1).fill('{"total":"1.5","id":7}');
  await unfold(cueAt(p, 1));
  await cueAt(p, 1).getByLabel('Status', { exact: true }).fill('201');
  await expect(items(p)).toHaveCount(1);
  await use(p, '1.5').click();
  await expect(body(p, 1)).toHaveValue('{\n  "total": 1.5,\n  "id": 7\n}');
});

test('#248 AC-9: after a move, a fix clears only the error of the body it writes', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, echo(badCue('1.5'), fine(2)));
  await body(p, 2).fill('{"id":');
  await menu(p, 1, 'Move down');
  await use(p, '1.5').click();
  await expect(body(p, 1)).toHaveValue('{"id":');
  await body(p, 2).fill('[1,');
  await expect(editor(p).getByText(/Not valid JSON/)).toHaveCount(2);
});

test('#248 AC-9: a fix of the cue whose own text is broken replaces that text', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, echo(badCue('1.5'), fine(2)));
  await body(p, 1).fill('{"id":');
  await menu(p, 1, 'Move down');
  await use(p, '1.5').click();
  await expect(body(p, 2)).toHaveValue('{\n  "total": 1.5\n}');
  await expect(editor(p).getByText(/Not valid JSON/)).toHaveCount(0);
});

test('#248 AC-10: in the JSON view, problems follow moved, added and deleted cues and stay over an edit in place', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, echo(badCue('1.5'), badCue('2.5'), badCue('3.5')));
  await editorMenu(p, 'Edit as JSON');
  await jsonCues(p, ([a, , c]) => [fine(9), c!, a!]);
  await expect(items(p)).toHaveCount(2);
  await jsonCues(p, ([n, c, a]) => [n!, c!, { ...a!, delay: 5 }]);
  await expect(items(p)).toHaveCount(2);
  await use(p, '1.5').click();
  await use(p, '3.5').click();
  await save(p);
  await expect(savedNote(p)).toBeVisible();
  expect(await cuesSaved(worker)).toEqual([fine(9), fixed(3.5), fixed(1.5, { delay: 5 })]);
});

test('#248 AC-11: a cue moved and edited at once leaves the box; text that is not JSON changes nothing', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, echo(badCue('1.5'), badCue('2.5')));
  await editorMenu(p, 'Edit as JSON');
  await editor(p).getByLabel(text.editor.asJson).fill('{"sequence":');
  await expect(items(p)).toHaveCount(2);
  // Back to valid: the same text again, then one paste that moves the first cue and edits it.
  await editor(p).getByLabel(text.editor.asJson).fill(JSON.stringify(echo(badCue('1.5'), badCue('2.5'))));
  await jsonCues(p, ([a, b]) => [b!, { ...a!, delay: 5 }]);
  await expect(items(p)).toHaveCount(1);
  await expect(use(p, '2.5')).toBeVisible();
  await save(p);
  await expect(box(p).locator('.check-item')).toHaveCount(2);
});

test('#248 AC-12: Load the saved version follows the cues', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, echo(badCue('1.5'), badCue('2.5')));
  await editor(p).getByLabel('Name', { exact: true }).fill('mine');
  await worker.evaluate(async (next) => {
    const data = (await chrome.storage.local.get('stubstage:data'))['stubstage:data'] as { mocks: { sequence: { cues: unknown[] } }[] };
    data.mocks[0]!.sequence.cues = next;
    await chrome.storage.local.set({ 'stubstage:data': data });
  }, [badCue('2.5'), fine(9)] as object[]);
  await editor(p).getByRole('button', { name: text.editor.loadSaved }).click();
  await expect(items(p)).toHaveCount(1);
  await use(p, '2.5').click();
  await expect(body(p, 1)).toHaveValue('{\n  "total": 2.5\n}');
  await expect(body(p, 2)).toHaveValue('{\n  "total": 9\n}');
});

test('#248 AC-13: Keep on purpose after a swap marks the status of its cue; Undo after another move removes it', async ({ context, worker, rig }) => {
  const m = echo(badCue('1.5'), badCue('2.5', { status: 500 }));
  await open(context, worker, rig, [m as ReturnType<typeof mock>]);
  await keep(worker);
  await worker.evaluate(async (schema) => {
    const api = (await chrome.storage.local.get('stubstage:api'))['stubstage:api'] as { endpoints: { responses: object[] }[] };
    api.endpoints[0]!.responses.push({ status: 500, schema });
    await chrome.storage.local.set({ 'stubstage:api': api });
  }, SCHEMA);
  const p = await panelFor(context, worker, rig.url + '/');
  await p.getByRole('button', { name: 'Open g' }).click();
  await menu(p, 1, 'Move down');
  const of500 = items(p).filter({ hasText: '"2.5"' });
  await of500.getByRole('button', { name: 'Keep on purpose' }).click();
  await expect(of500).toContainText('Kept on purpose');
  await menu(p, 1, 'Move down');
  await expect(of500).toContainText('Kept on purpose');
  await save(p);
  // The other problem is open: the box shows again, and Save anyway stores the mark.
  await boxButton(p, 'Save anyway').click();
  await expect(savedNote(p)).toBeVisible();
  expect(await marks(worker)).toEqual([{ mock: 'g', status: 500, field: 'total' }]);
  await menu(p, 2, 'Move up');
  await of500.getByRole('button', { name: 'Undo' }).click();
  await save(p);
  await boxButton(p, 'Save anyway').click();
  await expect.poll(() => marks(worker)).toEqual([]);
});

test('#248 AC-14, AC-18: the box closes with its last problem, the buttons return, and a cue change never focuses it', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, echo(badCue('1.5'), fine(2)));
  await menu(p, 1, 'Move down');
  await expect(box(p)).not.toBeFocused();
  await save(p);
  await expect(box(p)).toBeFocused();
  await addCue(p);
  await expect(box(p)).not.toBeFocused();
  await menu(p, 1, 'Move down');
  await expect(box(p)).not.toBeFocused();
  await menu(p, 1, 'Delete');
  await expect(box(p)).toHaveCount(0);
  await expect(editor(p).getByRole('button', { name: 'Back', exact: true })).toBeVisible();
  await save(p);
  await expect(savedNote(p)).toBeVisible();
  expect(await cuesSaved(worker)).toEqual([fine(2), reply({ json: {} })]);
});

test('#248 AC-15: the box of Save follows the cues; Save anyway stores the order as it is', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, echo(badCue('1.5'), badCue('2.5'), badCue('3.5')));
  await save(p);
  await menu(p, 1, 'Move down');
  await menu(p, 3, 'Delete');
  await expect(items(p)).toHaveCount(2);
  await use(p, '1.5').click();
  await boxButton(p, 'Save anyway').click();
  await expect(savedNote(p)).toBeVisible();
  expect(await cuesSaved(worker)).toEqual([badCue('2.5'), fixed(1.5)]);
});

test('#248 AC-15: the box of Save and confirm follows the cues; Save anyway there also confirms', async ({ context, worker, rig }) => {
  const m = { ...echo(badCue('1.5'), badCue('2.5')), request: { replaceUrl: { find: 'echo', with: 'e' } } };
  const p = await editing(context, worker, rig, m);
  await editor(p).getByLabel('Name', { exact: true }).fill('h');
  await editor(p).getByRole('button', { name: /^Save and confirm/ }).click();
  await menu(p, 1, 'Delete');
  await expect(items(p)).toHaveCount(1);
  await expect(use(p, '2.5')).toBeVisible();
  await boxButton(p, 'Save anyway').click();
  await expect.poll(() => cuesSaved(worker)).toEqual([badCue('2.5')]);
  const confirmed = await worker.evaluate(async () => (await chrome.storage.local.get('stubstage:confirmed'))['stubstage:confirmed']);
  expect(confirmed).toEqual([expect.stringMatching(/^g\|unknown:/)]);
});

const REQUIRES_ID = { ...SCHEMA, required: ['id'] };
const whole = (total: unknown) => reply({ json: { total, id: 1 } });

for (const from of ['Save', 'Save and confirm'] as const) {
  test(`#248 AC-16: with all kept on purpose, the box's Save lists a new problem first (from ${from})`, async ({ context, worker, rig }) => {
    const m = { ...echo(whole('1.5')), ...(from === 'Save' ? {} : { request: { replaceUrl: { find: 'echo', with: 'e' } } }) };
    const p = await editing(context, worker, rig, m, REQUIRES_ID);
    await editor(p).getByLabel('Name', { exact: true }).fill('h');
    if (from === 'Save') await save(p);
    else await editor(p).getByRole('button', { name: /^Save and confirm/ }).click();
    await box(p).getByRole('button', { name: 'Keep on purpose' }).click();
    await addCue(p);
    await boxButton(p, 'Save').click();
    await expect(items(p)).toHaveCount(2);
    await expect(boxButton(p, 'Save anyway')).toBeVisible();
    expect(await cuesSaved(worker)).toHaveLength(1);
    // No new problem left: it saves.
    await menu(p, 2, 'Delete');
    await boxButton(p, 'Save').click();
    await expect.poll(async () => ((await stored(worker)) as { mocks: { name: string }[] }).mocks[0]!.name).toBe('h');
    if (from !== 'Save') expect(await worker.evaluate(async () => (await chrome.storage.local.get('stubstage:confirmed'))['stubstage:confirmed'])).toHaveLength(1);
  });
}

test('#248 AC-17: in the editor of the AI review the box follows the cues; Save scenario stores them in the pack only', async ({ context, worker, rig }) => {
  const fx = loadFixtures().find((f) => f.file === 'users-default.json')!.fixture;
  let n = 0;
  const endpoint = ENDPOINTS[fx.endpoint]!;
  const { pack } = await runScenarios(
    { endpoint, kinds: fx.kinds, count: fx.count, model: fx.model, provider: 'ollama', site: 'localhost', apiName: 'orders-api.yaml', payloadText: standInPayload(endpoint).text, text: checkText, words: scenarioWords },
    { ask: async (): Promise<AskResult> => askResultOf(fx.replies[Math.min(n++, fx.replies.length - 1)]!), now: () => new Date('2026-12-09T12:00:00Z'), uuid: () => 'pack-e2e', seed: () => 7 },
  );
  await seed(worker, file([]));
  const lab = await context.newPage();
  await lab.goto(rig.url + '/');
  await worker.evaluate((items) => chrome.storage.local.set(items), {
    'stubstage:ai': { provider: 'ollama', models: { ollama: 'qwen3:30b-a3b' } },
    'stubstage:api': { name: 'orders-api.yaml', format: 'OpenAPI 3.1', updated: Date.now(), endpoints: [ENDPOINTS.users], notLoaded: 0, marks: [], newly: [] },
    'stubstage:ai-pending': pack,
  });
  const p = await panelFor(context, worker, rig.url + '/');
  await p.getByRole('tab', { name: 'AI' }).click();
  const scenario = pack.scenarios.find((s) => !s.breaks && s.kind === 'normal')!;
  await p.getByRole('button', { name: text.ai.gen.reviewScreen.editLabel({ name: scenario.name }) }).click();
  const before = await stored(worker);
  await p.getByRole('button', { name: text.editor.editAsJson }).click();
  let good: Obj = {};
  await jsonCues(p, ([first]) => {
    good = first!.json as Obj;
    return [7, 9].map((name) => ({ ...first!, json: { ...good, name } }));
  });
  await p.getByRole('button', { name: text.editor.editAsForm }).click();
  await p.getByRole('button', { name: text.ai.gen.reviewScreen.save }).click();
  await expect(items(p)).toHaveCount(2);
  await menu(p, 1, 'Move down');
  await use(p, '"7"').click();
  await menu(p, 1, 'Delete');
  await expect(box(p)).toHaveCount(0);
  await p.getByRole('button', { name: text.ai.gen.reviewScreen.save }).first().click();
  await expect.poll(async () => {
    const kept = (await worker.evaluate(async () => (await chrome.storage.local.get('stubstage:ai-pending'))['stubstage:ai-pending'])) as PendingPack;
    const edited = kept.scenarios.find((s) => s.id === scenario.id) as unknown as Obj;
    return JSON.stringify(edited).includes('"name":"7"');
  }).toBe(true);
  expect(await stored(worker)).toEqual(before);
});
