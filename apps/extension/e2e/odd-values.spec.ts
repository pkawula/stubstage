import type { BrowserContext, Worker } from '@playwright/test';
import { runScenarios, standInPayload, type AskResult } from '@stubstage/core/ai-scenarios';
import { askResultOf, ENDPOINTS, loadFixtures } from '../shared/ai-scenario-fixtures';
import { checkText, scenarioWords } from '../shared/text/compose';
import { text } from '../shared/text/text';
import { expect, file, seed, stored, type Page } from './fixtures';
import { panelFor } from './layout';
import { cue, mock, open, reply, test, type Rig } from './rig';
import { editorMenu, savedNote, unsaved } from './ui';

// #253: valid JSON that the mock format refuses never blanks the panel. Needs no lab.

type Obj = Record<string, unknown>;
type Mock = Obj & { match: Obj; sequence: Obj & { cues: unknown[] } };

const editor = (p: Page) => p.getByRole('region', { name: 'Mock editor' });
const area = (p: Page) => editor(p).getByLabel(text.editor.asJson);
const box = (p: Page) => editor(p).locator('.check-box');
const items = (p: Page) => box(p).locator('.check-item');
const use = (p: Page, v: string) => box(p).getByRole('button', { name: `Use ${v}`, exact: true });
const boxButton = (p: Page, name: string) => box(p).locator('.check-foot').getByRole('button', { name, exact: true });
const save = (p: Page) => editor(p).locator('.bar:not(.check-foot)').getByRole('button', { name: 'Save', exact: true }).click();
const stops = (p: Page) => editor(p).getByRole('group', { name: text.editor.stopsSave });
const confirmed = (worker: Worker) => worker.evaluate(async () => (await chrome.storage.local.get('stubstage:confirmed'))['stubstage:confirmed'] ?? []);

/** A mock the API file checks. */
const echo = (...cues: object[]) => ({ ...mock('g', '/api/echo', cue(...cues)), match: { methods: ['GET'], url: { type: 'exact', value: '/api/echo' } } });
const one = () => echo(reply({ json: { total: 1 } }));
/** Types the draft's JSON with one change. */
async function typed(p: Page, change: (m: Mock) => void): Promise<string> {
  const m = JSON.parse(await area(p).inputValue()) as Mock;
  change(m);
  const value = JSON.stringify(m, null, 2);
  await area(p).fill(value);
  return value;
}

const SCHEMA = { type: 'object', properties: { total: { type: 'number' }, id: { type: 'number' } } };
const keep = (worker: Worker, response: Obj = { schema: SCHEMA }) =>
  worker.evaluate(async (value) => chrome.storage.local.set({ 'stubstage:api': value }), {
    name: 'api.yaml', format: 'OpenAPI 3.1', updated: Date.now(), notLoaded: 0, marks: [], newly: [],
    endpoints: [{ method: 'GET', path: '/api/echo', responses: [{ status: 200, ...response }] }],
  });

async function editing(context: BrowserContext, worker: Worker, rig: Rig, m: Obj, api?: Obj): Promise<Page> {
  await open(context, worker, rig, [m as unknown as ReturnType<typeof mock>]);
  if (api) await keep(worker, api);
  const p = await panelFor(context, worker, rig.url + '/');
  await p.getByRole('button', { name: 'Open g' }).click();
  await expect(editor(p)).toBeVisible();
  return p;
}

/** Save is refused: the list names `field`, and nothing is stored. */
async function refused(p: Page, worker: Worker, field: RegExp) {
  const before = await stored(worker);
  await save(p);
  await expect(stops(p).getByRole('listitem').filter({ hasText: field }).first()).toBeVisible();
  expect(await stored(worker)).toEqual(before);
}

for (const api of [undefined, { schema: SCHEMA }]) {
  for (const [odd, field] of [[null, /^Cue 2: /], [5, /^Cue 2: /], ['x', /^Cue 2: /], [[], /^Cue 2 type: /]] as const) {
    test(`#253 AC-1 AC-2: a cue of ${JSON.stringify(odd)} keeps the editor and Save names it (${api ? 'with' : 'without'} an API file)`, async ({ context, worker, rig }) => {
      const p = await editing(context, worker, rig, one(), api);
      await editorMenu(p, 'Edit as JSON');
      const value = await typed(p, (m) => void m.sequence.cues.push(odd));
      await expect(area(p)).toHaveValue(value);
      await expect(unsaved(p)).toBeVisible();
      await refused(p, worker, field);
      await expect(area(p)).toHaveValue(value);
    });
  }
}

for (const end of ['Save', 'Discard'] as const) {
  test(`#253 AC-3 AC-4: after a reload the draft with a null cue opens again, then ${end}`, async ({ context, worker, rig }) => {
    const p = await editing(context, worker, rig, one());
    await editorMenu(p, 'Edit as JSON');
    const value = await typed(p, (m) => void m.sequence.cues.push(null));
    await expect.poll(() => worker.evaluate(async () => JSON.stringify(Object.entries(await chrome.storage.session.get(null)).find(([k]) => k.startsWith('stubstage:draft:'))?.[1] ?? ''))).toContain('null');
    // The stored shape of a JSON view draft: no `bad` (#247 adds it only for a broken box of the form).
    expect(await worker.evaluate(async () => Object.keys(Object.entries(await chrome.storage.session.get(null)).find(([k]) => k.startsWith('stubstage:draft:'))![1] as object).sort())).toEqual(['id', 'isNew', 'mock', 'start', 'text', 'view']);
    const before = await stored(worker);
    await p.reload();
    await expect(area(p)).toHaveValue(value);
    if (end === 'Save') {
      await typed(p, (m) => {
        m.sequence.cues.pop();
        m.name = 'h';
      });
      await save(p);
      await expect(savedNote(p)).toBeVisible();
      expect(((await stored(worker)) as { mocks: { name: string }[] }).mocks[0]!.name).toBe('h');
    } else {
      await editor(p).getByRole('button', { name: text.ai.back, exact: true }).click();
      await p.getByRole('dialog').getByRole('button', { name: 'Discard' }).click();
      await expect(p.getByRole('button', { name: 'Open g' })).toBeVisible();
      expect(await stored(worker)).toEqual(before);
    }
  });
}

test('#253 AC-3: a stuck draft in the shape from before the update (no `bad`), put in storage.session before the panel opens, opens', async ({ context, worker, rig }) => {
  const m = one();
  await open(context, worker, rig, [m]);
  const { sequence } = m as unknown as Mock;
  const odd = { ...m, sequence: { ...sequence, cues: [...sequence.cues, null] } };
  const value = JSON.stringify(odd, null, 2);
  await worker.evaluate(async (draft) => chrome.storage.session.set({ [`stubstage:draft:${(await chrome.windows.getCurrent()).id}`]: draft }), { id: 'g', isNew: false, start: m, mock: odd, view: 'json', text: value } as object);
  const p = await panelFor(context, worker, rig.url + '/');
  await expect(area(p)).toHaveValue(value);
});

const full = () => ({
  ...one(),
  match: { methods: ['GET'], url: { type: 'exact', value: '/api/echo' }, headers: {} },
  request: { headers: [] },
  response: { headers: [] },
});
const STREAM = { type: 'stream', kind: 'fetch', format: 'sse', steps: [{ do: 'send', text: 'a' }], end: 'close' };
const set = (path: (string | number)[], value: unknown) => (m: Obj) => {
  let at = m as Record<string | number, unknown>;
  for (const key of path.slice(0, -1)) at = at[key] as Record<string | number, unknown>;
  at[path.at(-1)!] = value;
};
const WHERE: [(string | number)[], RegExp][] = [
  [['sequence'], /^sequence/],
  [['match'], /^match/],
  [['request'], /^request/],
  [['response'], /^response/],
  [['sequence', 'cues'], /^sequence cues/],
  [['match', 'headers'], /^match headers/],
  [['sequence', 'cues', 0, 'headers'], /^Cue 1 headers/],
  [['request', 'headers'], /^request headers/],
  [['response', 'headers'], /^response headers/],
];

test('#253 AC-5: an odd value anywhere the editor reads keeps it, and Save names the field', async ({ context, worker, rig }) => {
  test.setTimeout(120_000);
  const p = await editing(context, worker, rig, full());
  await editorMenu(p, 'Edit as JSON');
  const good = await area(p).inputValue();
  const cases: [(string | number)[], unknown, RegExp][] = [
    ...WHERE.flatMap(([path, field]) => [null, 5, 'x'].map((v): [(string | number)[], unknown, RegExp] => [path, v, field])),
    [['sequence'], [], /^sequence/],
    [['sequence', 'cues'], [], /^sequence cues/],
    [['sequence', 'cues', 0], { ...STREAM, steps: [STREAM.steps[0], null] }, /^Cue 1, step 2/],
  ];
  for (const [path, value, field] of cases) {
    await test.step(`${path.join('.')} = ${JSON.stringify(value)}`, async () => {
      await area(p).fill(good);
      await typed(p, set(path, value));
      await refused(p, worker, field);
    });
  }
});

test('#253 AC-6: an id that cannot become text on a mock with a redirect', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, { ...one(), request: { redirect: `${rig.other}/api/echo` } });
  await editorMenu(p, 'Edit as JSON');
  await typed(p, (m) => void (m.id = { toString: null }));
  await expect(area(p)).toBeVisible();
  await refused(p, worker, /^id: /);
});

const STREAMS = { schema: SCHEMA, stream: { format: 'sse', itemSchema: { type: 'object', properties: { data: { type: 'string' } } } } };
const ODD_PARTS: [string, (m: Mock) => void][] = [
  ['a null cue', (m) => void m.sequence.cues.push(null)],
  ['a null stream step', (m) => void m.sequence.cues.push({ ...STREAM, steps: [null] })],
  ['match.methods [null]', (m) => void (m.match.methods = [null])],
  ['match.url.value 5', (m) => void (m.match.url = { type: 'exact', value: 5 })],
];
for (const [name, change] of ODD_PARTS) {
  test(`#253 AC-7: Use fixes the text and drops that problem only, with ${name}`, async ({ context, worker, rig }) => {
    const p = await editing(context, worker, rig, echo(reply({ json: { total: '1.5', id: '2.5' } })), STREAMS);
    await expect(items(p)).toHaveCount(2);
    await editorMenu(p, 'Edit as JSON');
    await typed(p, change);
    await expect(items(p)).toHaveCount(2);
    const before = JSON.parse(await area(p).inputValue()) as Mock;
    await use(p, '1.5').click();
    await expect(items(p)).toHaveCount(1);
    await expect(use(p, '2.5')).toBeVisible();
    (before.sequence.cues[0] as Obj).json = { total: 1.5, id: '2.5' };
    expect(JSON.parse(await area(p).inputValue())).toEqual(before);
    await use(p, '2.5').click();
    await expect(box(p)).toHaveCount(0);
  });
}

const away = (rig: Rig) => ({ ...echo(reply({ json: { total: 'x' } })), request: { redirect: `${rig.other}/api/echo` } });
const BROKEN: [string, (p: Page) => Promise<unknown>, RegExp][] = [
  ['a null cue', (p) => typed(p, (m) => void m.sequence.cues.push(null)), /^Cue 2: /],
  ['text that is not JSON', (p) => area(p).fill('{"id":'), /Not valid JSON/],
];
for (const [name, broke, field] of BROKEN) {
  for (const button of ['Save', 'Save anyway'] as const) {
    test(`#253 AC-8: the box's ${button} after Save and confirm refuses ${name}`, async ({ context, worker, rig }) => {
      const p = await editing(context, worker, rig, away(rig), { schema: SCHEMA });
      await editorMenu(p, 'Edit as JSON');
      await typed(p, (m) => void (m.name = 'h'));
      await editor(p).getByRole('button', { name: /^Save and confirm/ }).click();
      if (button === 'Save') await box(p).getByRole('button', { name: 'Keep on purpose' }).click();
      await expect(boxButton(p, button)).toBeVisible();
      const before = await stored(worker);
      await broke(p);
      const value = await area(p).inputValue();
      await boxButton(p, button).click();
      await expect(stops(p).getByRole('listitem').filter({ hasText: field })).toBeVisible();
      const listed = await stops(p).getByRole('listitem').allInnerTexts();
      expect(await stored(worker)).toEqual(before);
      expect(await confirmed(worker)).toEqual([]);
      await expect(area(p)).toHaveValue(value);
      // The same list as Save.
      if (button === 'Save') await box(p).getByRole('button', { name: 'Cancel', exact: true }).click();
      else await boxButton(p, 'Cancel').click();
      await save(p);
      await expect(stops(p).getByRole('listitem')).toHaveText(listed);
    });
  }
}

test('#253 AC-9: a null cue in the editor of the AI review', async ({ context, worker, rig }) => {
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
  const pending = () => worker.evaluate(async () => (await chrome.storage.local.get('stubstage:ai-pending'))['stubstage:ai-pending']);
  const before = await pending();
  await p.getByRole('button', { name: text.editor.editAsJson }).click();
  const area = p.getByLabel(text.editor.asJson);
  const m = JSON.parse(await area.inputValue()) as Mock;
  m.sequence.cues.push(null);
  const value = JSON.stringify(m, null, 2);
  await area.fill(value);
  await expect(area).toHaveValue(value);
  await p.getByRole('button', { name: text.ai.gen.reviewScreen.save }).click();
  await expect(p.getByRole('group', { name: text.editor.stopsSave }).getByRole('listitem').filter({ hasText: /^Cue 2: / })).toBeVisible();
  expect(await pending()).toEqual(before);
});

test('#253 AC-10: Play again shows for a mock with a stream cue, also next to a null cue', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, mock('g', '/api/echo', cue(STREAM)));
  const again = editor(p).getByRole('button', { name: text.editor.playAgain });
  await expect(again).toBeVisible();
  await editorMenu(p, 'Edit as JSON');
  await typed(p, (m) => void m.sequence.cues.unshift(null));
  await expect(again).toBeVisible();
});
