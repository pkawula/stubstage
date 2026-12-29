import type { BrowserContext, Locator, Worker } from '@playwright/test';
import { expect, file, seed, stored, type Page } from './fixtures';
import { panelFor } from './layout';
import { cue, mock, open, reply, test, type Rig } from './rig';
import { pick, savedNote, unfold, unsaved } from './ui';

// #235: text that is not JSON keeps its error and stops the save, whatever else changes in the form. Needs no lab.

const BAD = '{"id":';
const BAD2 = '[1,';
type Obj = Record<string, unknown>;
interface Saved { id: string; name: string; enabled: boolean; match: Obj; sequence?: { cues: Obj[] }; request?: Obj; response?: Obj }
const saved = async (worker: Worker) => ((await stored(worker)) as { mocks: Saved[] }).mocks;
const bodies = async (worker: Worker) => (await saved(worker))[0]!.sequence!.cues.map((c) => c.json);

const editor = (p: Page) => p.getByRole('region', { name: 'Mock editor' });
const cueAt = (p: Page, n: number) => editor(p).getByRole('region', { name: `Cue ${n}`, exact: true });
const body = (p: Page, n: number) => cueAt(p, n).getByLabel('Body (JSON)', { exact: true });
const sent = (p: Page) => editor(p).getByRole('region', { name: 'Change what is sent', exact: true });
const answered = (p: Page) => editor(p).getByRole('region', { name: 'Change the answer', exact: true });
const address = (p: Page) => editor(p).getByLabel('Address match', { exact: true });
const addCue = (p: Page) => editor(p).getByRole('button', { name: 'Add cue', exact: true }).click();
const menu = (p: Page, n: number, item: 'Copy' | 'Move up' | 'Move down' | 'Delete') => pick(p, `More for Cue ${n}`, item);
const save = (p: Page) => p.getByRole('button', { name: 'Save', exact: true }).click();
const errorTexts = (p: Page) => editor(p).getByText(/Not valid JSON/);

const one = (over: Obj = {}) => mock('g', '/api/echo', { ...cue(reply({ json: { via: 'g' } })), ...over });
const many = (...values: unknown[]) => mock('g', '/api/echo', cue(...values.map((json) => reply({ json }))));

async function editing(context: BrowserContext, worker: Worker, rig: Rig, m: ReturnType<typeof mock>) {
  await open(context, worker, rig, [m]);
  const p = await panelFor(context, worker, rig.url + '/');
  await p.getByRole('button', { name: 'Open g' }).click();
  await expect(editor(p)).toBeVisible();
  return p;
}

async function broken(field: Locator, text = BAD) {
  await expect(field).toHaveValue(text);
  await expect(field).toHaveAccessibleDescription(/^Not valid JSON/);
}
async function breakIt(field: Locator, text = BAD) {
  await field.fill(text);
  await broken(field, text);
}
/** A save is refused: the broken box takes the focus and nothing is stored. */
async function refused(p: Page, worker: Worker, field: Locator) {
  const before = await stored(worker);
  await address(p).focus();
  await save(p);
  await expect(field).toBeFocused();
  expect(await stored(worker)).toEqual(before);
}

test('#235 AC-1 AC-2: the error stays over another change; a fix is stored', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, one());
  await breakIt(body(p, 1));
  for (const change of [() => address(p).selectOption('exact'), () => addCue(p)]) {
    await change();
    await broken(body(p, 1));
    await refused(p, worker, body(p, 1));
    expect(await bodies(worker)).toEqual([{ via: 'g' }]);
  }
  await body(p, 1).fill('{"id":2}');
  await expect(errorTexts(p)).toHaveCount(0);
  await save(p);
  await expect(savedNote(p)).toBeVisible();
  expect(await bodies(worker)).toEqual([{ id: 2 }, {}]);
});

test('#235 AC-3: a box of a cue stays broken when an unrelated part changes', async ({ context, worker, rig }) => {
  const m = mock('g', '/api/echo', cue(reply({ json: { n: 1 } }), { type: 'fault', kind: 'cut-body', bytes: 5, json: { n: 2 } }, reply({ json: { n: 3 } })));
  const p = await editing(context, worker, rig, m);
  for (const [n, last] of [[1, 3], [2, 4]] as const) {
    await breakIt(body(p, n));
    await unfold(cueAt(p, n));
    const changes = [
      () => address(p).selectOption(n === 1 ? 'exact' : 'contains'),
      () => addCue(p),
      () => cueAt(p, last).getByLabel('Cue type', { exact: true }).selectOption({ label: 'Real server' }),
      () => cueAt(p, n).getByLabel('Delay', { exact: true }).selectOption('fixed'),
    ];
    for (const change of changes) {
      await change();
      await broken(body(p, n));
      await refused(p, worker, body(p, n));
    }
    await body(p, n).fill(`{"n":${n}}`);
    await expect(errorTexts(p)).toHaveCount(0);
  }
});

test('#235 AC-3 AC-9: a box of a change stays broken over unrelated parts, and goes with its type', async ({ context, worker, rig }) => {
  // Another change on each side keeps its section there when the body change is "No change".
  const m = mock('g', '/api/echo', { request: { query: { set: { a: '1' } }, body: { type: 'replace', json: { a: 1 } } }, response: { status: 201, body: { type: 'replace', json: { b: 1 } } } });
  const p = await editing(context, worker, rig, m);
  await unfold(editor(p));
  const sides = [
    [sent(p), 'Request body', answered(p), 'Answer body'],
    [answered(p), 'Answer body', sent(p), 'Request body'],
  ] as const;
  for (const [here, type, there, otherType] of sides) {
    for (const [value, label] of [['replace', 'New body (JSON)'], ['json-patch', 'Operations (JSON list)'], ['merge-patch', 'Patch (JSON)']] as const) {
      await here.getByLabel(type, { exact: true }).selectOption(value);
      if (value === 'replace') await here.getByLabel('New body kind', { exact: true }).selectOption('json');
      const field = here.getByLabel(label, { exact: true });
      await breakIt(field);
      for (const change of [() => address(p).selectOption('exact'), () => address(p).selectOption('contains'), () => there.getByLabel(otherType, { exact: true }).selectOption('merge-patch')]) {
        await change();
        await broken(field);
        await refused(p, worker, field);
      }
      await there.getByLabel(otherType, { exact: true }).selectOption('none');
      // AC-9: the box goes with its type; back again it is fresh.
      await here.getByLabel(type, { exact: true }).selectOption('none');
      await expect(errorTexts(p)).toHaveCount(0);
      await here.getByLabel(type, { exact: true }).selectOption(value);
      if (value === 'replace') await here.getByLabel('New body kind', { exact: true }).selectOption('json');
      await expect(field).not.toHaveValue(BAD);
      await expect(errorTexts(p)).toHaveCount(0);
    }
  }
  // "Add cues" is an unrelated change too.
  await sent(p).getByLabel('Request body', { exact: true }).selectOption('merge-patch');
  const patch = sent(p).getByLabel('Patch (JSON)', { exact: true });
  await breakIt(patch);
  await editor(p).getByRole('button', { name: 'Add cues', exact: true }).click();
  await broken(patch);
  // A new "Body kind" is a new box.
  await sent(p).getByLabel('Request body', { exact: true }).selectOption('replace');
  await sent(p).getByLabel('New body kind', { exact: true }).selectOption('json');
  await breakIt(sent(p).getByLabel('New body (JSON)', { exact: true }));
  await sent(p).getByLabel('New body kind', { exact: true }).selectOption('text');
  await expect(errorTexts(p)).toHaveCount(0);
  await sent(p).getByLabel('New body kind', { exact: true }).selectOption('json');
  await expect(errorTexts(p)).toHaveCount(0);
  await save(p);
  await expect(savedNote(p)).toBeVisible();
});

test('#235 AC-4: the error moves with its cue through delete and move', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, many({ n: 1 }, { n: 2 }, { n: 3 }));
  const is = async (at: number, others: string[]) => {
    await broken(body(p, at));
    await expect(errorTexts(p)).toHaveCount(1);
    let k = 0;
    for (let n = 1; n <= others.length + 1; n++) if (n !== at) await expect(body(p, n)).toHaveValue(`{\n  "n": ${others[k++]}\n}`);
    await refused(p, worker, body(p, at));
  };
  await breakIt(body(p, 2));
  await menu(p, 2, 'Move up');
  await is(1, ['1', '3']);
  await menu(p, 1, 'Move down');
  await is(2, ['1', '3']);
  await menu(p, 2, 'Move down');
  await is(3, ['1', '3']);
  await menu(p, 2, 'Move down'); // a neighbour moves past it
  await is(2, ['1', '3']);
  await menu(p, 1, 'Move down');
  await is(1, ['1', '3']);
  await menu(p, 2, 'Delete');
  await is(1, ['3']);
});

test('#235 AC-5: the error goes with its deleted cue, also with equal bodies', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, many(7, 7, 7));
  await breakIt(body(p, 2));
  await menu(p, 2, 'Delete');
  await expect(errorTexts(p)).toHaveCount(0);
  await expect(body(p, 2)).toHaveValue('7');
  await save(p);
  await expect(savedNote(p)).toBeVisible();
  expect(await bodies(worker)).toEqual([7, 7]);
});

test('#235 AC-6: a copy before moves the error; a copy of the broken cue has the last valid body', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, many({ n: 1 }, { n: 2 }));
  await breakIt(body(p, 2));
  await menu(p, 1, 'Copy');
  await broken(body(p, 3));
  await expect(errorTexts(p)).toHaveCount(1);
  await menu(p, 3, 'Copy');
  await broken(body(p, 3));
  await expect(body(p, 4)).toHaveValue('{\n  "n": 2\n}');
  await expect(errorTexts(p)).toHaveCount(1);
});

for (const [name, value] of [['null', null], ['a number', 7], ['a string', 'x']] as const) {
  test(`#235 AC-7: with equal bodies (${name}) invalid text never stays without its error`, async ({ context, worker, rig }) => {
    const p = await editing(context, worker, rig, many(value, value, value));
    const shown = JSON.stringify(value);
    await breakIt(body(p, 2));
    await menu(p, 1, 'Delete');
    await broken(body(p, 1));
    await expect(body(p, 2)).toHaveValue(shown);
    await expect(errorTexts(p)).toHaveCount(1);
    await menu(p, 1, 'Move down');
    await broken(body(p, 2));
    await expect(body(p, 1)).toHaveValue(shown);
    await expect(errorTexts(p)).toHaveCount(1);
    await menu(p, 2, 'Delete');
    await expect(body(p, 1)).toHaveValue(shown);
    await expect(errorTexts(p)).toHaveCount(0);
    await save(p);
    await expect(savedNote(p)).toBeVisible();
    expect(await bodies(worker)).toEqual([value]);
  });
}

test('#235 AC-8 AC-11: two broken cues keep their own text and error, listed by their number now', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, many({ n: 1 }, { n: 2 }, { n: 3 }));
  const list = editor(p).getByRole('group', { name: 'These stop the save' }).getByRole('listitem');
  await breakIt(body(p, 1));
  await breakIt(body(p, 2), BAD2);
  await menu(p, 1, 'Move down');
  await broken(body(p, 1), BAD2);
  await broken(body(p, 2));
  await menu(p, 2, 'Move down');
  await broken(body(p, 1), BAD2);
  await broken(body(p, 3));
  await save(p);
  await expect(list).toHaveText([/^Cue 3 /, /^Cue 1 /]);
  await menu(p, 2, 'Delete');
  await broken(body(p, 1), BAD2);
  await broken(body(p, 2));
  await expect(list).toHaveText([/^Cue 2 /, /^Cue 1 /]);
  await menu(p, 1, 'Delete');
  await broken(body(p, 1));
  await expect(errorTexts(p)).toHaveCount(1);
});

test('#235 AC-9: a box that goes takes its error along; other errors stay', async ({ context, worker, rig }) => {
  const m = mock('g', '/api/echo', cue(reply({ json: { n: 1 } }), { type: 'fault', kind: 'cut-body', bytes: 5, json: { n: 2 } }, reply({ json: { n: 3 } })));
  const p = await editing(context, worker, rig, m);
  const kind = (n: number, label: string, value: string) => cueAt(p, n).getByLabel(label, { exact: true }).selectOption(value);
  await breakIt(body(p, 3), BAD2);
  const cases = [
    [1, () => kind(1, 'Cue type', 'real'), () => kind(1, 'Cue type', 'response')],
    [1, () => kind(1, 'Body kind', 'text'), () => kind(1, 'Body kind', 'json')],
    [2, () => kind(2, 'Failure', 'timeout'), () => kind(2, 'Failure', 'cut-body')],
  ] as const;
  for (const [n, gone, back] of cases) {
    if (!(await body(p, n).isVisible())) await kind(n, 'Body kind', 'json');
    await breakIt(body(p, n));
    await gone();
    await expect(errorTexts(p)).toHaveCount(1);
    await broken(body(p, 3), BAD2);
    await back();
    await expect(errorTexts(p)).toHaveCount(1);
  }
  await unfold(editor(p));
  await editor(p).getByRole('button', { name: 'Remove all cues', exact: true }).click();
  await expect(errorTexts(p)).toHaveCount(0);
  await editor(p).getByRole('button', { name: 'Add cues', exact: true }).click();
  await expect(body(p, 1)).toHaveValue('{}');
  await expect(errorTexts(p)).toHaveCount(0);
  await save(p);
  await expect(savedNote(p)).toBeVisible();
});

// --- AC-10: Fill body and API fixes, with a kept API file ---
const keep = (worker: Worker, endpoints: unknown[]) =>
  worker.evaluate(async (value) => chrome.storage.local.set({ 'stubstage:api': value }), { name: 'api.yaml', format: 'OpenAPI 3.1', updated: Date.now(), endpoints, notLoaded: 0, marks: [], newly: [] });
const api = (schema: object) => [{ method: 'GET', path: '/api/echo', responses: [{ status: 200, schema }] }];
const got = (...values: unknown[]) => ({ ...many(...values), match: { methods: ['GET'], url: { type: 'exact', value: '/api/echo' } } });
const fill = async (p: Page, n: number, item: RegExp) => {
  await cueAt(p, n).getByRole('button', { name: 'Fill body' }).click();
  await p.getByRole('menuitem', { name: item }).click();
};

test('#235 AC-10: Fill body shows the filled body without an error; errors of later cues follow', async ({ context, worker, rig }) => {
  await open(context, worker, rig, [got({ s: 'a' }, { s: 'b' })]);
  await keep(worker, api({ type: 'object', required: ['s'], properties: { s: { enum: ['a', 'b', 'c'] } } }));
  const p = await panelFor(context, worker, rig.url + '/');
  await p.getByRole('button', { name: 'Open g' }).click();
  await breakIt(body(p, 1));
  await breakIt(body(p, 2), BAD2);
  await fill(p, 1, /^Each enum value/);
  await broken(body(p, 4), BAD2);
  await expect(errorTexts(p)).toHaveCount(1);
  await expect(body(p, 1)).toHaveValue('{\n  "s": "a"\n}');
  await fill(p, 4, /^Valid example/);
  await expect(errorTexts(p)).toHaveCount(0);
  await expect(body(p, 4)).not.toHaveValue(BAD2);
});

test('#235 AC-10: Fill body with the same value as before clears the error too', async ({ context, worker, rig }) => {
  await open(context, worker, rig, [got(null)]);
  await keep(worker, api({ type: 'null' }));
  const p = await panelFor(context, worker, rig.url + '/');
  await p.getByRole('button', { name: 'Open g' }).click();
  await breakIt(body(p, 1));
  await fill(p, 1, /^Valid example/);
  await expect(errorTexts(p)).toHaveCount(0);
  await expect(body(p, 1)).toHaveValue('null');
});

const TOTAL = { type: 'object', properties: { total: { type: 'number' } } };

test('#235 AC-10: a fix of the API check that rewrites a broken body drops its error', async ({ context, worker, rig }) => {
  await open(context, worker, rig, [got({ total: '49.90' })]);
  await keep(worker, api(TOTAL));
  const p = await panelFor(context, worker, rig.url + '/');
  await p.getByRole('button', { name: 'Open g' }).click();
  await breakIt(body(p, 1));
  await editor(p).getByRole('button', { name: 'Use 49.9' }).click();
  await expect(errorTexts(p)).toHaveCount(0);
  await expect(body(p, 1)).toHaveValue('{\n  "total": 49.9\n}');
});

test('#235 AC-10: a fix that rewrites no body keeps the error of the cue now at that number', async ({ context, worker, rig }) => {
  const m = { ...got(), ...cue(reply({ json: { total: '49.90' } }), { type: 'fault', kind: 'cut-body', bytes: 5, json: { n: 2 } }) };
  await open(context, worker, rig, [m]);
  await keep(worker, api(TOTAL));
  const p = await panelFor(context, worker, rig.url + '/');
  await p.getByRole('button', { name: 'Open g' }).click();
  const use = editor(p).getByRole('button', { name: 'Use 49.9' });
  await expect(use).toBeVisible();
  // The other cue takes number 1: the check box follows its own cue to number 2 (#248).
  await menu(p, 2, 'Move up');
  await breakIt(body(p, 1));
  await use.click();
  await broken(body(p, 1));
  await refused(p, worker, body(p, 1));
});

test('#235 AC-13: cues are added, copied, moved, deleted and retyped as before', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, many({ n: 1 }, { n: 2 }));
  await body(p, 1).fill('{"n":10}');
  await menu(p, 1, 'Copy');
  await addCue(p);
  await menu(p, 3, 'Move up');
  await menu(p, 1, 'Delete');
  await cueAt(p, 3).getByLabel('Cue type', { exact: true }).selectOption('real');
  await save(p);
  await expect(savedNote(p)).toBeVisible();
  expect((await saved(worker))[0]!.sequence!.cues).toEqual([reply({ json: { n: 2 } }), reply({ json: { n: 10 } }), { type: 'real' }]);
});

// --- AC-14: the other ways to save ---
const away = (rig: Rig) => ({ ...one(), request: { redirect: `${rig.other}/api/echo` } });
const confirmed = (worker: Worker) => worker.evaluate(async () => (await chrome.storage.local.get('stubstage:confirmed'))['stubstage:confirmed'] ?? []);
const confirmButton = (p: Page) => editor(p).getByRole('button', { name: /^Save and confirm/ });

for (const also of ['the only edit', 'one of two edits'] as const) {
  test(`#235 AC-14: Save and confirm refuses a broken box that is ${also}`, async ({ context, worker, rig }) => {
    const p = await editing(context, worker, rig, away(rig));
    if (also === 'one of two edits') await editor(p).getByLabel('Name', { exact: true }).fill('g2');
    const before = await stored(worker);
    await breakIt(body(p, 1));
    await expect(confirmButton(p)).toBeDisabled();
    await expect(editor(p)).toContainText('Save and confirm needs these fixed first:');
    await expect(editor(p).locator('.warn li')).toHaveText([/^Cue 1 json: Not valid JSON/]);
    await broken(body(p, 1));
    expect(await stored(worker)).toEqual(before);
    expect(await confirmed(worker)).toEqual([]);
    await body(p, 1).fill('{"via":"ok"}');
    await editor(p).getByRole('button', { name: /confirm/i }).click();
    await expect.poll(() => confirmed(worker)).toHaveLength(1);
    expect(await bodies(worker)).toEqual([{ via: 'ok' }]);
  });
}

test('#235 AC-14: Save anyway after Save and confirm refuses a broken box', async ({ context, worker, rig }) => {
  await open(context, worker, rig, [{ ...got({ total: 'x' }), request: { redirect: `${rig.other}/api/echo` } }]);
  await keep(worker, api(TOTAL));
  const p = await panelFor(context, worker, rig.url + '/');
  await p.getByRole('button', { name: 'Open g' }).click();
  await editor(p).getByLabel('Name', { exact: true }).fill('g2');
  await confirmButton(p).click();
  const anyway = editor(p).getByRole('button', { name: 'Save anyway' });
  await expect(anyway).toBeVisible();
  const before = await stored(worker);
  await breakIt(body(p, 1));
  await anyway.click();
  await expect(body(p, 1)).toBeFocused();
  await broken(body(p, 1));
  expect(await stored(worker)).toEqual(before);
  expect(await confirmed(worker)).toEqual([]);
});

for (const also of ['the only edit', 'one of two edits'] as const) {
  test(`#235 AC-14: Save as a new mock refuses a broken box that is ${also}`, async ({ context, worker, rig }) => {
    const p = await editing(context, worker, rig, one());
    if (also === 'one of two edits') await editor(p).getByLabel('Name', { exact: true }).fill('mine');
    await breakIt(body(p, 1));
    await seed(worker, file([{ ...one(), name: 'theirs' }]));
    const asNew = editor(p).getByRole('button', { name: 'Save as a new mock' });
    await expect(asNew).toBeVisible();
    await asNew.click();
    await expect(body(p, 1)).toBeFocused();
    await broken(body(p, 1));
    expect((await saved(worker)).map((m) => m.name)).toEqual(['theirs']);
    await body(p, 1).fill('{"via":"ok"}');
    await asNew.click();
    await expect.poll(async () => (await saved(worker)).length).toBe(2);
    await expect(unsaved(p)).toBeHidden();
  });
}
