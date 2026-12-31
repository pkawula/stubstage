import type { BrowserContext, Worker } from '@playwright/test';
import { runScenarios, standInPayload, type AskResult, type PendingPack } from '@stubstage/core/ai-scenarios';
import { askResultOf, ENDPOINTS, loadFixtures } from '../shared/ai-scenario-fixtures';
import { AI_DRAFT_PREFIX, DRAFT_PREFIX, draftKey } from '../shared/keys';
import { newStreamCue } from '../shared/stream-editor';
import { checkText, scenarioWords } from '../shared/text/compose';
import { text } from '../shared/text/text';
import { expect, file, seed, stored, type Page } from './fixtures';
import { HAR, importInput, panelFor, panelTab } from './layout';
import { cue, mock, open, reply, test, type Rig } from './rig';
import { editorMenu, pick, savedNote, startMock, unsaved } from './ui';

// #254, #257: the Keep on purpose and Undo not saved yet survive "Save as a new mock", a tab change and a panel close. Needs no lab.

type Obj = Record<string, unknown>;
interface Saved { id: string; name: string; sequence: { cues: Obj[] } }
const mocksOf = async (worker: Worker) => ((await stored(worker)) as { mocks: Saved[] }).mocks;
const marks = (worker: Worker) => worker.evaluate(async () => ((await chrome.storage.local.get('stubstage:api'))['stubstage:api'] as { marks: { mock: string; status: number; field: string }[] }).marks);
const setMarks = (worker: Worker, list: object[]) =>
  worker.evaluate(async (next) => {
    const api = (await chrome.storage.local.get('stubstage:api'))['stubstage:api'] as { marks: object[] };
    await chrome.storage.local.set({ 'stubstage:api': { ...api, marks: next } });
  }, list);
const confirmed = (worker: Worker) => worker.evaluate(async () => (await chrome.storage.local.get('stubstage:confirmed'))['stubstage:confirmed']);
/** The kept value under `key`; `DRAFT_PREFIX`: the Mocks draft, of whichever window. */
const inSession = (worker: Worker, key = DRAFT_PREFIX) => worker.evaluate(async (k) => Object.entries(await chrome.storage.session.get(null)).find(([name]) => name.startsWith(k))?.[1], key);
const mark = (field: string, id = 'g', status = 200) => ({ mock: id, status, field });

const editor = (p: Page) => p.getByRole('region', { name: 'Mock editor' });
const nameBox = (p: Page) => editor(p).getByLabel(text.common.name, { exact: true });
const cueAt = (p: Page, n: number) => editor(p).getByRole('region', { name: `Cue ${n}`, exact: true });
const body = (p: Page, n: number) => cueAt(p, n).getByLabel('Body (JSON)', { exact: true });
const menu = (p: Page, n: number, item: 'Copy' | 'Move up' | 'Move down' | 'Delete') => pick(p, `More for Cue ${n}`, item);
const box = (p: Page) => editor(p).locator('.check-box');
const items = (p: Page) => box(p).locator('.check-item');
/** The listed problem of a field. */
const item = (p: Page, field: string) => items(p).filter({ has: p.locator('.check-field', { hasText: new RegExp(`^${field}$`) }) });
const keepBtn = (p: Page, field: string) => item(p, field).getByRole('button', { name: text.check.keepOnPurpose });
const undoBtn = (p: Page, field: string) => item(p, field).getByRole('button', { name: text.check.undo });
const isKept = (p: Page, field: string) => expect(undoBtn(p, field)).toBeVisible();
const isOpen = (p: Page, field: string) => expect(keepBtn(p, field)).toBeVisible();
const foot = (p: Page) => box(p).locator('.check-foot');
const boxButton = (p: Page, name: string) => foot(p).getByRole('button', { name, exact: true });
const save = (p: Page) => editor(p).locator('.bar:not(.check-foot)').getByRole('button', { name: 'Save', exact: true }).click();
const back = (p: Page) => editor(p).getByRole('button', { name: 'Back', exact: true }).click();
const saveAsNew = (p: Page) => editor(p).getByRole('button', { name: text.editor.saveAsNew }).click();

const SCHEMA = { type: 'object', properties: { total: { type: 'number' }, id: { type: 'number' } } };
const one = (json: object = { total: '1.5' }, over: Obj = {}) => ({ ...mock('g', '/api/echo', cue(reply({ json }))), match: { methods: ['GET'], url: { type: 'exact', value: '/api/echo' } }, ...over });
const two = () => one({ total: '1.5', id: '2.5' });
const keepApi = (worker: Worker, list: object[] = [], statuses = [200]) =>
  worker.evaluate(async (value) => chrome.storage.local.set({ 'stubstage:api': value }), {
    name: 'api.yaml', format: 'OpenAPI 3.1', updated: Date.now(), notLoaded: 0, marks: list, newly: [],
    endpoints: [{ method: 'GET', path: '/api/echo', responses: statuses.map((status) => ({ status, schema: SCHEMA })) }],
  });

const panel = (context: BrowserContext, worker: Worker, rig: Rig) => panelFor(context, worker, rig.url + '/');
async function editing(context: BrowserContext, worker: Worker, rig: Rig, m: Obj = one(), list: object[] = [], statuses = [200]): Promise<Page> {
  await open(context, worker, rig, [m as ReturnType<typeof mock>]);
  await keepApi(worker, list, statuses);
  const p = await panel(context, worker, rig);
  await p.getByRole('button', { name: 'Open g' }).click();
  await expect(box(p)).toBeVisible();
  return p;
}
async function away(p: Page, name: string) {
  await panelTab(p, name).click();
  await panelTab(p, 'Mocks').click();
}
/** The panel closed and opened again (the draft is written by then). */
async function reopen(context: BrowserContext, worker: Worker, rig: Rig, p: Page) {
  await p.waitForTimeout(300);
  await p.close();
  return panel(context, worker, rig);
}
/** The mock changed by another tool, so the editor offers "Save as a new mock". */
async function theirs(worker: Worker, p: Page, at = 0) {
  await worker.evaluate(async (i) => {
    const data = (await chrome.storage.local.get('stubstage:data'))['stubstage:data'] as { mocks: { name: string }[] };
    data.mocks[i]!.name = 'theirs';
    await chrome.storage.local.set({ 'stubstage:data': data });
  }, at);
  await expect(editor(p).getByRole('button', { name: text.editor.saveAsNew })).toBeVisible();
}
/** Writes wait for their lock until the returned call lets them go. */
async function holdWrites(p: Page) {
  await p.evaluate(() => {
    const real = navigator.locks.request.bind(navigator.locks) as (...a: unknown[]) => Promise<unknown>;
    const gate = new Promise<void>((resolve) => Object.assign(window, { letGo: resolve }));
    navigator.locks.request = ((...a: unknown[]) => gate.then(() => real(...a))) as typeof navigator.locks.request;
  });
  return () => p.evaluate(() => (window as unknown as { letGo(): void }).letGo());
}
const added = async (worker: Worker) => {
  await expect.poll(async () => (await mocksOf(worker)).length).toBeGreaterThan(1);
  return (await mocksOf(worker)).find((m) => m.id !== 'g')!;
};
const refuseWrite = (p: Page, areaName: 'local' | 'session') =>
  p.evaluate((a) => {
    Object.defineProperty(chrome.storage[a as 'local'], 'set', { configurable: true, value: () => Promise.reject(new Error('quota exceeded')) });
  }, areaName);

test('#254 AC-1 AC-3: Keep on purpose after "Save as a new mock" is stored for the new mock by one Save', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig);
  await nameBox(p).fill('mine');
  await theirs(worker, p);
  await saveAsNew(p);
  const fresh = await added(worker);
  await keepBtn(p, 'total').click();
  await isKept(p, 'total');
  await save(p);
  await expect.poll(() => marks(worker)).toEqual([mark('total', fresh.id)]);
  await expect(foot(p)).toHaveCount(0);
  await expect(unsaved(p)).toBeHidden();
});

test('#254: a double click on "Save as a new mock" makes one mock', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig);
  await nameBox(p).fill('mine');
  const offer = editor(p).getByRole('button', { name: text.editor.saveAsNew });
  const ways = [() => offer.dblclick(), async () => { await offer.press('Enter'); await p.keyboard.press('Enter'); }];
  for (const [i, twice] of ways.entries()) {
    await theirs(worker, p, i);
    const letGo = await holdWrites(p);
    await twice();
    await letGo();
    await expect(offer).toHaveCount(0);
    // A second write would have waited for the same lock, so it is done by now.
    await p.waitForTimeout(500);
    expect(await mocksOf(worker)).toHaveLength(i + 2);
    await nameBox(p).fill(`mine ${i}`);
  }
});

test('#254 AC-2: Keep on purpose, Undo and a fix are off while "Save as a new mock" writes', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, two(), [mark('total')]);
  await theirs(worker, p);
  // The write waits for its lock until the test lets it go.
  await p.evaluate(() => {
    const real = navigator.locks.request.bind(navigator.locks) as (...a: unknown[]) => Promise<unknown>;
    const gate = new Promise<void>((resolve) => Object.assign(window, { letGo: resolve }));
    navigator.locks.request = ((...a: unknown[]) => gate.then(() => real(...a))) as typeof navigator.locks.request;
  });
  const choices = [undoBtn(p, 'total'), keepBtn(p, 'id'), box(p).getByRole('button', { name: 'Use 2.5', exact: true })];
  await saveAsNew(p);
  for (const b of choices) await expect(b).toBeDisabled();
  await p.evaluate(() => (window as unknown as { letGo(): void }).letGo());
  await added(worker);
  for (const b of choices) await expect(b).toBeEnabled();
});

test('#254 AC-2 AC-3: Keep on purpose before "Save as a new mock" is stored by that click', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig);
  await nameBox(p).fill('mine');
  await keepBtn(p, 'total').click();
  await theirs(worker, p);
  await saveAsNew(p);
  const fresh = await added(worker);
  await expect.poll(() => marks(worker)).toEqual([mark('total', fresh.id)]);
  await isKept(p, 'total');
  await expect(unsaved(p)).toBeHidden();
  await expect.poll(() => inSession(worker)).toBeUndefined();
  await nameBox(p).fill('again');
  await save(p);
  await expect.poll(async () => (await mocksOf(worker)).map((m) => m.name)).toEqual(['theirs', 'again']);
  await expect(foot(p)).toHaveCount(0);
});

for (const order of ['before', 'after'] as const) {
  test(`#254 AC-3: with the old mock deleted elsewhere, no mark with its id is stored (Keep ${order})`, async ({ context, worker, rig }) => {
    const p = await editing(context, worker, rig);
    await nameBox(p).fill('mine');
    if (order === 'before') await keepBtn(p, 'total').click();
    await seed(worker, file([]));
    await saveAsNew(p);
    await expect.poll(async () => (await mocksOf(worker)).length).toBe(1);
    const fresh = (await mocksOf(worker))[0]!;
    if (order === 'after') {
      await keepBtn(p, 'total').click();
      await save(p);
    }
    await expect.poll(() => marks(worker)).toEqual([mark('total', fresh.id)]);
  });
}

test('#254 AC-4: the new mock gets the stored mark too; the old mock keeps its own only', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, two(), [mark('total')]);
  await keepBtn(p, 'id').click();
  await nameBox(p).fill('mine');
  await theirs(worker, p);
  await saveAsNew(p);
  const fresh = await added(worker);
  await expect.poll(() => marks(worker)).toEqual([mark('total'), mark('total', fresh.id), mark('id', fresh.id)]);
});

test('#254 AC-4: an Undo before "Save as a new mock" leaves the mark with the old mock only', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, two(), [mark('total')]);
  await undoBtn(p, 'total').click();
  await theirs(worker, p);
  await saveAsNew(p);
  await added(worker);
  await isOpen(p, 'total');
  await expect(unsaved(p)).toBeHidden();
  expect(await marks(worker)).toEqual([mark('total')]);
});

test('#254 AC-5: the box is about the new mock: no Cancel / Save anyway, a fix acts on it, none without problems', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig);
  await nameBox(p).fill('mine');
  await save(p);
  await expect(foot(p)).toBeVisible();
  await theirs(worker, p);
  await saveAsNew(p);
  const fresh = await added(worker);
  await expect(items(p)).toHaveCount(1);
  await expect(foot(p)).toHaveCount(0);
  await box(p).getByRole('button', { name: 'Use 1.5', exact: true }).click();
  await save(p);
  await expect.poll(async () => (await mocksOf(worker)).map((m) => m.sequence.cues[0]!.json)).toEqual([{ total: '1.5' }, { total: 1.5 }]);
  expect((await mocksOf(worker))[1]!.id).toBe(fresh.id);
  await expect(box(p)).toHaveCount(0);
});

test('#254 AC-5: no box when what was saved has no problem', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig);
  await body(p, 1).fill('{"total":1}');
  await theirs(worker, p);
  await saveAsNew(p);
  await added(worker);
  await expect(box(p)).toHaveCount(0);
});

test('#254 AC-6: a refused or failed "Save as a new mock" stores nothing and keeps the choices', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, two(), [mark('total')]);
  await keepBtn(p, 'id').click();
  await theirs(worker, p);
  const before = await stored(worker);
  const nothing = async () => {
    expect(await stored(worker)).toEqual(before);
    expect(await marks(worker)).toEqual([mark('total')]);
    await isKept(p, 'id');
    await expect(unsaved(p)).toBeVisible();
  };
  await body(p, 1).fill('{"total":');
  await saveAsNew(p);
  await nothing();
  await body(p, 1).fill('{"total":"1.5","id":"2.5"}');
  await nameBox(p).fill('x');
  const address = editor(p).getByLabel(text.common.address, { exact: true });
  await address.fill('');
  await saveAsNew(p);
  await nothing();
  await address.fill('/api/echo');
  await refuseWrite(p, 'local');
  await saveAsNew(p);
  await expect(p.getByRole('alert').filter({ hasText: text.panel.notSavedFull }).first()).toBeVisible();
  await nothing();
});

test('#257 AC-7: a name change and Keep on purpose come back after Log, Import and AI; Save stores both', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig);
  await nameBox(p).fill('mine');
  await keepBtn(p, 'total').click();
  for (const tab of ['Log', 'Import', 'AI']) {
    await away(p, tab);
    await isKept(p, 'total');
  }
  await save(p);
  await expect(savedNote(p)).toBeVisible();
  expect((await mocksOf(worker))[0]!.name).toBe('mine');
  expect(await marks(worker)).toEqual([mark('total')]);
});

test('#257 AC-8: they come back after the panel is closed and opened', async ({ context, worker, rig }) => {
  let p = await editing(context, worker, rig);
  await nameBox(p).fill('mine');
  await keepBtn(p, 'total').click();
  p = await reopen(context, worker, rig, p);
  await expect(nameBox(p)).toHaveValue('mine');
  await isKept(p, 'total');
  await save(p);
  await expect(savedNote(p)).toBeVisible();
  expect((await mocksOf(worker))[0]!.name).toBe('mine');
  expect(await marks(worker)).toEqual([mark('total')]);
});

test('#257 AC-9: Undo of a stored mark comes back; Save stops at it and Save anyway removes the mark', async ({ context, worker, rig }) => {
  let p = await editing(context, worker, rig, one(), [mark('total')]);
  await undoBtn(p, 'total').click();
  await away(p, 'Log');
  await isOpen(p, 'total');
  p = await reopen(context, worker, rig, p);
  await isOpen(p, 'total');
  await expect(unsaved(p)).toBeVisible();
  await save(p);
  await expect(foot(p)).toBeVisible();
  expect(await marks(worker)).toEqual([mark('total')]);
  await boxButton(p, 'Save anyway').click();
  await expect.poll(() => marks(worker)).toEqual([]);
  await expect(unsaved(p)).toBeHidden();
});

test('#257 AC-11: a new mock with a choice shows the box again, and Save stores it', async ({ context, worker, rig }) => {
  await open(context, worker, rig, []);
  await keepApi(worker);
  let p = await panel(context, worker, rig);
  await startMock(p, 'Answer it');
  await editor(p).getByLabel(text.common.address, { exact: true }).fill('/api/echo');
  await body(p, 1).fill('{"total":"1.5"}');
  // Without a choice there is no box after coming back.
  await save(p);
  await expect(foot(p)).toBeVisible();
  await away(p, 'Log');
  await expect(editor(p)).toBeVisible();
  await expect(box(p)).toHaveCount(0);
  await save(p);
  await keepBtn(p, 'total').click();
  await away(p, 'Log');
  await isKept(p, 'total');
  p = await reopen(context, worker, rig, p);
  await isKept(p, 'total');
  await save(p);
  await expect.poll(async () => (await mocksOf(worker)).length).toBe(1);
  expect(await marks(worker)).toEqual([mark('total', (await mocksOf(worker))[0]!.id)]);
});

test('#257 AC-12: after coming back a choice follows its cue, in the form and the JSON view; Save stores the status of its cue', async ({ context, worker, rig }) => {
  const m = one(undefined, cue(reply({ json: { total: '1.5' } }), reply({ status: 500, json: { total: '2.5' } })));
  const p = await editing(context, worker, rig, m, [], [200, 500]);
  const of500 = items(p).filter({ hasText: '"2.5"' });
  await of500.getByRole('button', { name: text.check.keepOnPurpose }).click();
  await away(p, 'Log');
  await expect(of500).toContainText(text.check.keptOnPurpose);
  await menu(p, 2, 'Move up');
  await menu(p, 1, 'Copy');
  await menu(p, 2, 'Delete');
  await expect(of500).toContainText(text.check.keptOnPurpose);
  // Undo after a move removes that choice; Keep again brings it back.
  await of500.getByRole('button', { name: text.check.undo }).click();
  await expect.poll(async () => JSON.stringify(await inSession(worker))).not.toContain('"choices"');
  await of500.getByRole('button', { name: text.check.keepOnPurpose }).click();
  await editorMenu(p, 'Edit as JSON');
  const area = editor(p).getByLabel(text.editor.asJson);
  const json = JSON.parse(await area.inputValue()) as { sequence: { cues: Obj[] } };
  json.sequence.cues.reverse();
  await area.fill(JSON.stringify(json, null, 2));
  await expect(of500).toContainText(text.check.keptOnPurpose);
  await away(p, 'Import');
  await expect(of500).toContainText(text.check.keptOnPurpose);
  await save(p);
  // The other problem is open: Save anyway leaves it open (AC-13).
  await boxButton(p, 'Save anyway').click();
  await expect.poll(() => marks(worker)).toEqual([mark('total', 'g', 500)]);
});

test('#257 AC-13: Save and confirm stores the choices too', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, { ...two(), request: { replaceUrl: { find: 'echo', with: 'e' } } });
  await keepBtn(p, 'id').click();
  await away(p, 'Log');
  await isKept(p, 'id');
  await editor(p).getByRole('button', { name: /^Save and confirm/ }).click();
  await expect(foot(p)).toBeVisible();
  await boxButton(p, 'Save anyway').click();
  await expect.poll(() => marks(worker)).toEqual([mark('id')]);
  expect(await confirmed(worker)).toHaveLength(1);
  await isOpen(p, 'total');
  await expect(unsaved(p)).toBeHidden();
  await expect.poll(() => inSession(worker)).toBeUndefined();
});

test('#257 AC-14: a choice alone is unsaved: chip, session, Play again, Last played, Back, Log and Show mocks', async ({ context, worker, rig }) => {
  const m = one(undefined, cue(reply({ json: { total: '1.5' } }), newStreamCue() as object));
  await open(context, worker, rig, [m as ReturnType<typeof mock>]);
  await keepApi(worker);
  const site = context.pages().find((x) => x.url().startsWith(rig.url))!;
  await site.evaluate(() => fetch('/api/echo').then((r) => r.text()));
  await site.evaluate(() => fetch('/api/doc').then((r) => r.text()));
  const p = await panel(context, worker, rig);
  await p.getByRole('button', { name: 'Open g' }).click();
  const playAgain = editor(p).getByRole('button', { name: text.editor.playAgain });
  const played = editor(p).getByText(text.form.lastPlayed);
  await expect(played).toBeVisible();
  await expect(playAgain).toBeEnabled();
  await expect(unsaved(p)).toBeHidden();
  await keepBtn(p, 'total').click();
  await expect(unsaved(p)).toBeVisible();
  await expect(playAgain).toBeDisabled();
  await expect(played).toHaveCount(0);
  await expect.poll(async () => JSON.stringify(await inSession(worker))).toContain('"choices"');
  await back(p);
  await p.getByRole('dialog').getByRole('button', { name: text.editor.stay }).click();

  await panelTab(p, 'Log').click();
  const request = p.getByRole('list', { name: 'Requests' }).getByRole('listitem').filter({ hasText: '/api/doc' });
  await request.getByRole('button').click();
  await p.getByRole('button', { name: 'Mock this request' }).click();
  await expect.poll(async () => (await mocksOf(worker)).length).toBe(2);
  await expect(panelTab(p, 'Log')).toHaveAttribute('aria-selected', 'true');
  await panelTab(p, 'Mocks').click();
  await expect(nameBox(p)).toHaveValue('g');
  await isKept(p, 'total');

  await panelTab(p, 'Import').click();
  await importInput(p).setInputFiles({ name: 'shop.har', mimeType: 'application/json', buffer: Buffer.from(HAR) });
  await p.locator('.har-row input[type=checkbox]').first().check();
  await p.getByRole('button', { name: /^Import \d requests?/ }).click();
  await p.locator('.notice.done').getByRole('button', { name: 'Show mocks' }).click();
  await expect(nameBox(p)).toHaveValue('g');
  await isKept(p, 'total');
});

test('#257 AC-15: Keep then Undo, and Undo then Keep of a stored mark, leave nothing unsaved', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, two(), [mark('total')]);
  for (const [first, second, field] of [[keepBtn, undoBtn, 'id'], [undoBtn, keepBtn, 'total']] as const) {
    await first(p, field).click();
    await expect(unsaved(p)).toBeVisible();
    await expect.poll(async () => (await inSession(worker)) !== undefined).toBe(true);
    await second(p, field).click();
    await expect(unsaved(p)).toBeHidden();
    await expect.poll(() => inSession(worker)).toBeUndefined();
  }
  await back(p);
  await expect(p.getByRole('dialog')).toHaveCount(0);
  await expect(editor(p)).toHaveCount(0);
});

test('#257 AC-16: a failed save keeps the choices; after Save or Discard none is left', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, two());
  await keepBtn(p, 'total').click();
  await back(p);
  await p.getByRole('dialog').getByRole('button', { name: /^Discard/ }).click();
  await p.getByRole('button', { name: 'Open g' }).click();
  await isOpen(p, 'total');
  await expect(unsaved(p)).toBeHidden();
  await keepBtn(p, 'total').click();
  await keepBtn(p, 'id').click();
  await refuseWrite(p, 'local');
  await save(p);
  await expect(p.getByRole('alert').filter({ hasText: text.panel.notSavedFull }).first()).toBeVisible();
  await away(p, 'Log');
  await isKept(p, 'total');
  await isKept(p, 'id');
  const q = await reopen(context, worker, rig, p);
  await save(q);
  await expect(savedNote(q)).toBeVisible();
  await expect.poll(() => inSession(worker)).toBeUndefined();
  await back(q);
  await q.getByRole('button', { name: 'Open g' }).click();
  await isKept(q, 'total');
  await expect(unsaved(q)).toBeHidden();
});

const keptDraft = (mockNow: Obj, start: Obj, over: Obj = {}) => ({ id: 'g', isNew: false, start, mock: mockNow, view: 'form', ...over });
/** Put before the panel opens, under the window its tab will be in. */
const setDraft = async (worker: Worker, value: unknown) => {
  const win = await worker.evaluate(async () => (await chrome.windows.getCurrent()).id!);
  await worker.evaluate(([k, v]) => chrome.storage.session.set({ [k as string]: v }), [draftKey(win), value] as const);
};

test('#257 AC-17: a draft of an older version opens with the stored marks and is not changed', async ({ context, worker, rig }) => {
  await open(context, worker, rig, [two() as ReturnType<typeof mock>]);
  await keepApi(worker, [mark('total')]);
  const old = keptDraft({ ...two(), name: 'mine' }, two());
  await setDraft(worker, old);
  const p = await panel(context, worker, rig);
  await expect(nameBox(p)).toHaveValue('mine');
  await isKept(p, 'total');
  await isOpen(p, 'id');
  await p.waitForTimeout(300);
  expect(await inSession(worker)).toEqual(old);
});

test('#257 AC-19: with a value the check cannot read, the editor opens and the choice shows once the mock is valid', async ({ context, worker, rig }) => {
  await open(context, worker, rig, [one() as ReturnType<typeof mock>]);
  await keepApi(worker);
  const now = one(undefined, { sequence: { pick: 'order', cues: [reply({ json: { total: '1.5' } }), null] } });
  await setDraft(worker, keptDraft(now, one(), { view: 'json', text: JSON.stringify(now), choices: [{ ...mark('total'), keep: true }] }));
  const p = await panel(context, worker, rig);
  await expect(unsaved(p)).toBeVisible();
  await editor(p).getByLabel(text.editor.asJson).fill(JSON.stringify(one()));
  await isKept(p, 'total');
  await save(p);
  await expect.poll(() => marks(worker)).toEqual([mark('total')]);
});

test('#257 AC-20: storage refuses the draft: it is said, and the choice survives a tab change', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig);
  await refuseWrite(p, 'session');
  await keepBtn(p, 'total').click();
  const alert = p.getByRole('alert').filter({ hasText: 'Your draft could not be kept' });
  await expect(alert).toBeVisible();
  await away(p, 'Log');
  await isKept(p, 'total');
  await expect(alert).toBeVisible();
});

test('#257 AC-21: the API file loads after the draft: nothing is lost, also by a Save before it loads', async ({ context, worker, rig }) => {
  await open(context, worker, rig, [two() as ReturnType<typeof mock>]);
  await keepApi(worker, [mark('id')]);
  await setDraft(worker, keptDraft(two(), two(), { choices: [{ ...mark('total'), keep: true }] }));
  const p = await panel(context, worker, rig);
  await p.addInitScript(() => {
    const real = chrome.storage.local.get.bind(chrome.storage.local) as (k: unknown) => Promise<unknown>;
    Object.defineProperty(chrome.storage.local, 'get', { configurable: true, value: async (k: unknown) => (k === 'stubstage:api' && (await new Promise((r) => setTimeout(r, 3000))), real(k)) });
  });
  await p.reload();
  await expect(unsaved(p)).toBeVisible();
  await expect(box(p)).toHaveCount(0);
  await isKept(p, 'total');
  await expect(unsaved(p)).toBeVisible();
  await p.reload();
  await expect(unsaved(p)).toBeVisible();
  await save(p);
  await expect.poll(() => marks(worker), { timeout: 20_000 }).toEqual([mark('id'), mark('total')]);
});

test('#257 AC-22: marks changed elsewhere stay; only the chosen problems change', async ({ context, worker, rig }) => {
  const p = await editing(context, worker, rig, two());
  await keepBtn(p, 'total').click();
  await setMarks(worker, [mark('id')]);
  await isKept(p, 'id');
  await save(p);
  await expect.poll(() => marks(worker)).toEqual([mark('id'), mark('total')]);
  await undoBtn(p, 'total').click();
  await setMarks(worker, [mark('total')]);
  await isOpen(p, 'id');
  await save(p);
  await boxButton(p, 'Save anyway').click();
  await expect.poll(() => marks(worker)).toEqual([]);
});

// --- the AI review (AC-10, and AC-14 for Add) ---
const r = text.ai.gen.reviewScreen;
async function packOf() {
  const fx = loadFixtures().find((f) => f.file === 'made-missing-two-dropped.json')!.fixture;
  const endpoint = ENDPOINTS[fx.endpoint]!;
  let n = 0;
  return (
    await runScenarios(
      { endpoint, kinds: fx.kinds, count: fx.count, model: fx.model, provider: 'ollama', site: 'localhost', apiName: 'orders-api.yaml', payloadText: standInPayload(endpoint).text, text: checkText, words: scenarioWords },
      { ask: async (): Promise<AskResult> => askResultOf(fx.replies[Math.min(n++, fx.replies.length - 1)]!), now: () => new Date('2026-12-09T12:00:00Z'), uuid: () => 'pack-e2e', seed: () => 7 },
    )
  ).pack;
}
const pendingPack = (worker: Worker) => worker.evaluate(async () => (await chrome.storage.local.get('stubstage:ai-pending'))['stubstage:ai-pending']) as Promise<PendingPack>;
const untouched = async (worker: Worker) => JSON.stringify([await stored(worker), await worker.evaluate(async () => (await chrome.storage.local.get('stubstage:api'))['stubstage:api'])]);

async function review(context: BrowserContext, worker: Worker, rig: Rig) {
  const pack = await packOf();
  await seed(worker, file([]));
  const site = await context.newPage();
  await site.goto(rig.url + '/');
  await worker.evaluate((values) => chrome.storage.local.set(values), {
    'stubstage:ai': { provider: 'ollama', models: { ollama: 'qwen3:30b-a3b' } },
    'stubstage:api': { name: 'orders-api.yaml', format: 'OpenAPI 3.1', updated: Date.now(), endpoints: [ENDPOINTS.users], notLoaded: 0, marks: [], newly: [] },
    'stubstage:ai-pending': pack,
  });
  const p = await panel(context, worker, rig);
  await panelTab(p, 'AI').click();
  return { p, pack, a: pack.scenarios[0]! };
}
const openScenario = (p: Page, name: string) => p.getByRole('button', { name: r.editLabel({ name }) }).click();
const saveScenario = (p: Page) => p.locator('.bar:not(.check-foot)').getByRole('button', { name: r.save }).click();
const comeBack = async (p: Page, how: 'tab' | 'reopen') => {
  if (how === 'tab') await panelTab(p, 'Log').click();
  else {
    await p.waitForTimeout(300);
    await p.reload();
  }
  await panelTab(p, 'AI').click();
};
const keptItems = (p: Page) => items(p).filter({ hasText: text.check.keptOnPurpose });

for (const how of ['tab', 'reopen'] as const) {
  test(`#257 AC-10: in the AI review, Keep on purpose comes back (${how}); Save scenario writes the pack only`, async ({ context, worker, rig }) => {
    const { p, a } = await review(context, worker, rig);
    await openScenario(p, a.name);
    await expect(keptItems(p)).toHaveCount(1);
    const before = await untouched(worker);
    await p.getByRole('button', { name: text.editor.editAsJson }).click();
    const area = p.getByLabel(text.editor.asJson);
    const m = JSON.parse(await area.inputValue()) as { name: string; sequence: { cues: { json: Obj }[] } };
    m.name = 'Edited';
    m.sequence.cues[0]!.json.name = 7;
    await area.fill(JSON.stringify(m, null, 2));
    await saveScenario(p);
    await keepBtn(p, 'name').click();
    await comeBack(p, how);
    await isKept(p, 'name');
    await saveScenario(p);
    await expect.poll(async () => (await pendingPack(worker)).scenarios[0]!.name).toBe('Edited');
    expect((await pendingPack(worker)).scenarios[0]!.edit?.open).toEqual([]);
    expect((await pendingPack(worker)).scenarios[0]!.edit?.marked.map((x) => x.field)).toContain('name');
    expect(await untouched(worker)).toBe(before);
  });

  test(`#257 AC-10: in the AI review, Undo of a stored mark comes back (${how}); Save anyway removes it`, async ({ context, worker, rig }) => {
    const { p, a } = await review(context, worker, rig);
    await openScenario(p, a.name);
    const before = await untouched(worker);
    await keptItems(p).getByRole('button', { name: text.check.undo }).click();
    await expect(unsaved(p)).toBeVisible();
    await comeBack(p, how);
    await expect(items(p)).toHaveCount(1);
    await expect(keptItems(p)).toHaveCount(0);
    await saveScenario(p);
    await expect(foot(p)).toBeVisible();
    await boxButton(p, 'Save anyway').click();
    await expect.poll(async () => (await pendingPack(worker)).scenarios[0]!.edit?.marked).toEqual([]);
    expect((await pendingPack(worker)).scenarios[0]!.edit?.open).toHaveLength(1);
    await expect.poll(() => inSession(worker, AI_DRAFT_PREFIX)).toBeUndefined();
    expect(await untouched(worker)).toBe(before);
    await openScenario(p, a.name);
    await expect(keptItems(p)).toHaveCount(0);
    await expect(unsaved(p)).toBeHidden();
  });
}

test('#257 AC-14: Add in the AI review leaves a Mocks draft whose only change is a choice', async ({ context, worker, rig }) => {
  const { p, pack } = await review(context, worker, rig);
  // The first API file must have set the ticks before it is changed.
  await expect(p.getByRole('button', { name: r.add({ n: pack.scenarios.length }) })).toBeVisible();
  await expect(p.getByText(r.chipNotChecked, { exact: true })).toHaveCount(0);
  await seed(worker, file([one() as ReturnType<typeof mock>]));
  await keepApi(worker);
  await panelTab(p, 'Mocks').click();
  await p.getByRole('button', { name: 'Open g' }).click();
  await keepBtn(p, 'total').click();
  await panelTab(p, 'AI').click();
  await p.getByRole('button', { name: r.add({ n: pack.scenarios.length }) }).click();
  await expect(nameBox(p)).toHaveValue('g');
  await isKept(p, 'total');
});

test('#268 AC-1: Copy of a mock kept on purpose is "On purpose" and the card count stays', async ({ context, worker, rig }) => {
  await open(context, worker, rig, [one() as ReturnType<typeof mock>]);
  await keepApi(worker, [mark('total')]);
  const p = await panel(context, worker, rig);
  const card = p.getByRole('region', { name: /^API file: / });
  const rows = p.getByRole('listitem').filter({ has: p.getByRole('button', { name: /^Open g/ }) });
  await expect(card).toContainText(text.check.failing({ n: 0 }));
  await expect(rows.getByText(text.check.chipPurpose, { exact: true })).toHaveCount(1);
  await pick(p, text.common.more({ name: 'g' }), text.common.copy);
  const copy = await added(worker);
  await expect(rows).toHaveCount(2);
  await expect(rows.getByText(text.check.chipPurpose, { exact: true })).toHaveCount(2);
  await expect(card).toContainText(text.check.failing({ n: 0 }));
  expect(await marks(worker)).toEqual([mark('total'), mark('total', copy.id)]);
});

test('#275 AC-1: a mock imported as a copy is "On purpose" and the card count stays', async ({ context, worker, rig }) => {
  await open(context, worker, rig, [one() as ReturnType<typeof mock>]);
  await keepApi(worker, [mark('total')]);
  const p = await panel(context, worker, rig);
  const card = p.getByRole('region', { name: /^API file: / });
  const rows = p.getByRole('listitem').filter({ has: p.getByRole('button', { name: /^Open g/ }) });
  await expect(card).toContainText(text.check.failing({ n: 0 }));
  await panelTab(p, 'Import').click();
  await importInput(p).setInputFiles({ name: 'mocks.stubstage.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file([one(undefined, { name: 'g2' })]))) });
  await p.getByLabel(text.share.choice({ kind: 'mock', name: 'g2' })).selectOption('copy');
  await p.getByRole('button', { name: text.offsite.importButton({ n: 0 }) }).click();
  const copy = await added(worker);
  await panelTab(p, 'Mocks').click();
  await expect(rows).toHaveCount(2);
  await expect(rows.getByText(text.check.chipPurpose, { exact: true })).toHaveCount(2);
  await expect(card).toContainText(text.check.failing({ n: 0 }));
  expect(await marks(worker)).toEqual([mark('total'), mark('total', copy.id)]);
});
