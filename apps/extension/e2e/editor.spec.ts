import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { BrowserContext } from '@playwright/test';
import { expect, file, seed, stored, type Page, type Worker } from './fixtures';
import { mock, open, test } from './rig';
import { clickAs, tripleOver, watchWrites } from './series';
import { editorMenu, openMore, pick, savedNote, startMock, unfold, unsaved } from './ui';

// gh-13-14 run C: new mock and the editor, in a real browser (AC-16 to AC-22, and AC-23, AC-24 for them).
const require = createRequire(import.meta.url);
const AXE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const base = (worker: Worker) => worker.url().replace(/[^/]*$/, 'sidepanel.html');
const tabOf = (worker: Worker, url: string) => worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))!.id!, url);
const panelFor = async (context: BrowserContext, worker: Worker, url: string) => {
  const page = await context.newPage();
  await page.goto(`${base(worker)}?tab=${await tabOf(worker, url)}`);
  return page;
};
interface Saved { id: string; name: string; enabled: boolean; sceneId?: string; match: Record<string, unknown>; sequence?: { pick: string; cues: Record<string, unknown>[] }; request?: unknown; response?: unknown }
const saved = async (worker: Worker) => ((await stored(worker)) as { mocks: Saved[]; scenes: unknown[] } | undefined) ?? { mocks: [], scenes: [] };
const windowOf = (worker: Worker, tab: number) => worker.evaluate(async (t) => (await chrome.tabs.get(t)).windowId, tab);
/** A window with one tab (the panel as a tab of its own window, following the tabs of another window). */
async function windowWith(context: BrowserContext, worker: Worker, url: string) {
  const made = context.waitForEvent('page');
  await worker.evaluate(async (u) => (await chrome.windows.create({ url: u, focused: true }))!.id!, url);
  const page = await made;
  await page.waitForLoadState();
  return page;
}
const editor = (p: Page) => p.getByRole('region', { name: 'Mock editor' });
const cueOf = (p: Page, n: number) => editor(p).getByRole('region', { name: `Cue ${n}`, exact: true });
const m = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: id,
  enabled: true,
  match: { methods: ['GET'], url: { type: 'exact', value: `/api/${id}` } },
  sequence: { pick: 'order', cues: [{ type: 'response', status: 200 }, { type: 'response', status: 500 }] },
  ...over,
});
const newMock = startMock;
const address = (p: Page, value: string) => editor(p).getByLabel('Address', { exact: true }).fill(value);

test.describe('AC-16: New mock', () => {
  test('is a screen with six ways to start, each with what it does, and Record; Escape and Cancel go back and give focus back', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await panelFor(context, worker, rig.url + '/');
    const button = p.getByRole('button', { name: 'New mock' });
    await button.click();
    await expect(p.getByRole('heading', { name: 'What should happen?' })).toBeFocused();
    const ways = p.locator('button.way');
    await expect(ways.locator('strong')).toHaveText(['Answer it', 'Answer in order', 'Stream an answer', 'Slow it down', 'Make it fail', 'Change what is sent', 'Record this page']);
    for (const way of await ways.all()) await expect(way).toHaveAccessibleName(/^(Answer it|Answer in order|Stream an answer|Slow it down|Make it fail|Change what is sent|Record this page) \S+ \S+/);
    await expect(p.getByLabel('Find a mock')).toHaveCount(0); // it has the panel to itself
    await p.keyboard.press('Escape');
    await expect(ways).toHaveCount(0);
    await expect(button).toBeFocused();
    await button.click();
    await p.getByRole('button', { name: 'Cancel' }).click();
    await expect(ways).toHaveCount(0);
    await expect(button).toBeFocused();
  });

  const SHAPES: [string, (s: Saved) => void][] = [
    ['Answer it', (s) => expect(s.sequence?.cues).toEqual([{ type: 'response', status: 200, json: {} }])],
    ['Answer in order', (s) => expect(s.sequence?.cues.map((c) => c.status)).toEqual([200, 500])],
    ['Stream an answer', (s) => expect(s.sequence?.cues).toEqual([{ type: 'stream', kind: 'fetch', format: 'sse', steps: [{ do: 'send', text: '' }], end: 'close' }])],
    ['Slow it down', (s) => expect(s.sequence?.cues[0]).toMatchObject({ type: 'response', delay: 2000 })],
    ['Make it fail', (s) => expect(s.sequence?.cues).toEqual([{ type: 'fault', kind: 'network-error' }])],
    ['Change what is sent', (s) => (expect(s.request).toEqual({ body: { type: 'replace', text: '' } }), expect(s.sequence).toBeUndefined())],
  ];
  for (const [label, check] of SHAPES) {
    test(`${label}: opens a starting mock that is valid once the address is filled; Cancel saves nothing`, async ({ context, worker, rig }) => {
      await open(context, worker, rig, []);
      const p = await panelFor(context, worker, rig.url + '/');
      await newMock(p, label);
      await expect(editor(p).getByRole('heading', { name: 'New mock' })).toBeFocused();
      // Cancel: nothing is saved, no question (nothing changed)
      await p.getByRole('button', { name: 'Cancel' }).click();
      expect((await saved(worker)).mocks).toEqual([]);
      await expect(p.getByText('No mocks yet')).toBeVisible();
      await expect(p.getByRole('button', { name: 'New mock' })).toBeFocused();
      // again: an empty address is refused, then it is valid
      await newMock(p, label);
      await p.getByRole('button', { name: 'Save' }).click();
      const box = editor(p).getByLabel('Address', { exact: true });
      await expect(box).toBeFocused(); // the message is beside the field, and the cursor is in it
      await expect(box).toHaveAccessibleDescription(/Fill in the address/);
      await expect(p.getByRole('group', { name: 'These stop the save' })).toHaveCount(0);
      await expect(savedNote(p)).toHaveCount(0);
      expect((await saved(worker)).mocks).toEqual([]);
      await address(p, '/api/start');
      await p.getByRole('button', { name: 'Save' }).click();
      await expect(savedNote(p)).toBeVisible();
      const all = (await saved(worker)).mocks;
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({ name: 'New mock', enabled: true, match: { url: { type: 'exact', value: '/api/start' } } });
      check(all[0]!);
    });
  }
});

test.describe('AC-17: the form', () => {
  const scenes = [{ id: 's1', name: 'Checkout', enabled: true }];

  test('edits name, scene, methods, address, pick and cues with every field, and hides what does not apply', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    await seed(worker, file([], scenes));
    const p = await panelFor(context, worker, rig.url + '/');
    await newMock(p, 'Answer in order');
    const e = editor(p);
    await e.getByLabel('Name', { exact: true }).fill('Orders');
    await e.getByLabel('Scene', { exact: true }).selectOption({ label: 'Checkout' });
    await e.getByRole('button', { name: 'Methods' }).click();
    await e.getByRole('checkbox', { name: 'POST' }).check();
    await e.getByRole('button', { name: 'Methods' }).click();
    await expect(e.getByRole('checkbox', { name: 'POST' })).toBeHidden();
    await expect(e.getByRole('button', { name: 'Methods' })).toContainText('GET, POST');
    await unfold(e);
    await e.getByLabel('Address match').selectOption({ label: 'Contains' });
    await address(p, '/api/orders');
    // order: repeat and after apply; call numbers do not
    await expect(e.getByLabel('After the last cue')).toBeVisible();
    await expect(e.getByLabel('Repeat')).toHaveCount(2);
    await expect(e.getByLabel('Calls from')).toHaveCount(0);
    await e.getByLabel('Pick a cue').selectOption({ label: 'By call number' });
    await expect(e.getByLabel('After the last cue')).toHaveCount(0);
    await expect(e.getByLabel('Repeat')).toHaveCount(0);
    await expect(e.getByLabel('Weight')).toHaveCount(0);
    await expect(e.getByLabel('Calls from')).toHaveCount(2);
    await e.getByLabel('Pick a cue').selectOption({ label: 'At random' });
    await expect(e.getByLabel('Weight')).toHaveCount(2);
    await expect(e.getByLabel('Calls from')).toHaveCount(0);
    await e.getByLabel('Pick a cue').selectOption({ label: 'By time since the first call' });
    await expect(e.getByLabel('Time (ms) from')).toHaveCount(2);
    await e.getByLabel('Pick a cue').selectOption({ label: 'By call number' });
    await e.getByLabel('Count calls').selectOption({ label: 'Per browser tab' });
    await e.getByLabel('Count separately by').fill('id');
    // cue 1: status, calls, delay, a header and a text body
    const c1 = cueOf(p, 1);
    await c1.getByLabel('Status', { exact: true }).fill('201');
    await c1.getByLabel('Calls from').fill('1');
    await c1.getByLabel('Calls to').fill('1');
    await c1.getByLabel('Delay', { exact: true }).selectOption({ label: 'Fixed (ms)' });
    await c1.getByLabel('Delay in ms').fill('50');
    await c1.getByRole('button', { name: 'Add header' }).click();
    await c1.getByLabel('Header 1 name').fill('x-a');
    await c1.getByLabel('Header 1 value').fill('1');
    await c1.getByLabel('Body kind').selectOption({ label: 'Text' });
    await c1.getByLabel('Body (text)').fill('hello');
    // cue 2 becomes a cut-body failure with a text body
    const c2 = cueOf(p, 2);
    await c2.getByLabel('Calls from').fill('2');
    await c2.getByLabel('Cue type').selectOption({ label: 'Fail' });
    await expect(c2.getByLabel('Bytes to send')).toHaveCount(0);
    await unfold(e);
    await c2.getByLabel('Failure').selectOption({ label: 'Cut the body short' });
    await c2.getByLabel('Bytes to send').fill('5');
    await c2.getByLabel('Status', { exact: true }).fill('200');
    await c2.getByLabel('Body kind').selectOption({ label: 'Text' });
    await c2.getByLabel('Body (text)').fill('abcdefghij');
    // add, copy, delete and move cues
    await e.getByRole('button', { name: 'Add cue' }).click();
    await expect(cueOf(p, 3)).toBeVisible();
    await pick(p, 'More for Cue 3', 'Copy');
    await expect(cueOf(p, 4)).toBeVisible();
    await pick(p, 'More for Cue 4', 'Delete');
    await expect(cueOf(p, 4)).toHaveCount(0);
    await pick(p, 'More for Cue 3', 'Move up');
    await expect(cueOf(p, 2).getByLabel('Status', { exact: true })).toHaveValue('200');
    await expect(cueOf(p, 3).getByLabel('Failure')).toHaveValue('cut-body');
    await openMore(p, 'More for Cue 1');
    await expect(p.getByRole('menuitem', { name: 'Move up' })).toBeDisabled();
    await p.keyboard.press('Escape');
    await p.getByRole('button', { name: 'Save' }).click();
    await expect(savedNote(p)).toBeVisible();
    const [s] = (await saved(worker)).mocks;
    expect(s).toMatchObject({
      name: 'Orders',
      enabled: true,
      sceneId: 's1',
      match: { methods: ['GET', 'POST'], url: { type: 'contains', value: '/api/orders' } },
      sequence: {
        pick: 'call',
        count: 'tab',
        counterBy: 'id',
        cues: [
          { type: 'response', status: 201, delay: 50, calls: { from: 1, to: 1 }, headers: { 'x-a': '1' }, text: 'hello' },
          { type: 'response', status: 200, json: {} },
          { type: 'fault', kind: 'cut-body', bytes: 5, status: 200, text: 'abcdefghij', calls: { from: 2 } },
        ],
      },
    });
  });

  test('the last cue cannot be deleted; repeat, a random delay, after and the real server go to the file', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await panelFor(context, worker, rig.url + '/');
    await newMock(p, 'Answer it');
    const e = editor(p);
    await address(p, '/api/x');
    await openMore(p, 'More for Cue 1');
    await expect(p.getByRole('menuitem', { name: 'Delete' })).toBeDisabled();
    await p.keyboard.press('Escape');
    await unfold(e);
    await e.getByLabel('Repeat').fill('3');
    await e.getByLabel('Delay', { exact: true }).selectOption({ label: 'Random between (ms)' });
    await e.getByLabel('Delay from (ms)').fill('10');
    await e.getByLabel('Delay to (ms)').fill('20');
    await e.getByLabel('After the last cue').selectOption({ label: 'Start again' });
    await e.getByLabel('Cue type').selectOption({ label: 'Real server' });
    await expect(e.getByLabel('Status', { exact: true })).toHaveCount(0);
    await p.getByRole('button', { name: 'Save' }).click();
    await expect(savedNote(p)).toBeVisible();
    expect((await saved(worker)).mocks[0]!.sequence).toEqual({ pick: 'order', after: 'loop', cues: [{ type: 'real', repeat: 3, delay: { min: 10, max: 20 } }] });
  });

  test('changes to the request body and to the answer: replace, JSON Patch and Merge Patch; bad JSON stays in its box and blocks the save', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await panelFor(context, worker, rig.url + '/');
    await newMock(p, 'Change what is sent');
    const e = editor(p);
    await expect(e.getByRole('heading', { name: 'Cue 1' })).toHaveCount(0);
    await expect(e.getByRole('button', { name: 'Add cues' })).toBeVisible();
    await address(p, '/api/send');
    await e.getByLabel('Request body', { exact: true }).selectOption({ label: 'JSON Patch' });
    await e.getByLabel('Operations (JSON list)').fill('[{"op":"add","path":"/a",');
    await expect(e.getByText(/Not valid JSON/)).toBeVisible();
    await expect(e.getByLabel('Operations (JSON list)')).toHaveValue('[{"op":"add","path":"/a",');
    await p.getByRole('button', { name: 'Save' }).click();
    await expect(e.getByLabel('Operations (JSON list)')).toBeFocused();
    await expect(savedNote(p)).toHaveCount(0);
    expect((await saved(worker)).mocks).toEqual([]);
    await e.getByLabel('Operations (JSON list)').fill('[{"op":"add","path":"/a","value":1}]');
    await expect(e.getByText(/Not valid JSON/)).toHaveCount(0);
    await e.getByRole('button', { name: 'Change the real answer' }).click();
    await e.getByLabel('New status').fill('404');
    await e.getByLabel('Answer body', { exact: true }).selectOption({ label: 'Merge Patch' });
    await e.getByLabel('Patch (JSON)').fill('{"x":true}');
    await p.getByRole('button', { name: 'Save' }).click();
    await expect(savedNote(p)).toBeVisible();
    const [s] = (await saved(worker)).mocks;
    expect(s!.request).toEqual({ body: { type: 'json-patch', ops: [{ op: 'add', path: '/a', value: 1 }] } });
    expect(s!.response).toEqual({ status: 404, body: { type: 'merge-patch', patch: { x: true } } });
    // replace with a text body
    await e.getByLabel('Request body', { exact: true }).selectOption({ label: 'Replace it' });
    await e.getByLabel('New body kind').selectOption({ label: 'Text' });
    await e.getByLabel('New body (text)').fill('hi');
    await p.getByRole('button', { name: 'Save' }).click();
    await expect.poll(async () => (await saved(worker)).mocks[0]!.request).toEqual({ body: { type: 'replace', text: 'hi' } });
  });

  test('redirect, address, query and header changes are only in the JSON view; nothing shows them as a form', async ({ context, worker, rig }) => {
    const net = {
      id: 'net',
      name: 'net',
      enabled: true,
      match: { methods: ['GET'], url: { type: 'exact', value: '/api/net' } },
      request: { redirect: 'https://other.test/x', headers: [{ op: 'set', name: 'x-a', value: '1' }] },
      response: { headers: [{ op: 'remove', name: 'x-b' }] },
    };
    await open(context, worker, rig, [net]);
    const p = await panelFor(context, worker, rig.url + '/');
    await p.getByRole('button', { name: 'Open net' }).click();
    const e = editor(p);
    await expect(e.getByText('Other changes to the request are edited as JSON.')).toBeVisible();
    await expect(e.getByText('Header changes are edited as JSON.')).toBeVisible();
    await expect(e.getByText(/Send it elsewhere|Change headers|redirect/i)).toHaveCount(0);
    await e.getByLabel('Name', { exact: true }).fill('Net renamed');
    await p.getByRole('button', { name: 'Save', exact: true }).click(); // gh-55: the warning adds "Save and confirm"
    await expect.poll(async () => (await saved(worker)).mocks[0]!.name).toBe('Net renamed');
    const [s] = (await saved(worker)).mocks;
    expect(s!.request).toEqual({ redirect: 'https://other.test/x', headers: [{ op: 'set', name: 'x-a', value: '1' }] });
    expect(s!.response).toEqual({ headers: [{ op: 'remove', name: 'x-b' }] });
  });

  test('a stream cue has its own form (gh-21), and the cue next to it saves as before', async ({ context, worker, rig }) => {
    const stream = { type: 'stream', kind: 'websocket', steps: [], end: 'close' };
    await open(context, worker, rig, [m('s', { sequence: { pick: 'order', cues: [stream, { type: 'response', status: 200 }] } })]);
    const p = await panelFor(context, worker, rig.url + '/');
    await p.getByRole('button', { name: 'Open s' }).click();
    await expect(cueOf(p, 1)).not.toContainText('Edit it as JSON');
    await expect(cueOf(p, 1).getByRole('radio', { name: 'WebSocket' })).toBeChecked();
    await cueOf(p, 2).getByLabel('Status', { exact: true }).fill('201');
    await p.getByRole('button', { name: 'Save' }).click();
    await expect.poll(async () => (await saved(worker)).mocks[0]!.sequence!.cues[1]!.status).toBe(201);
    expect((await saved(worker)).mocks[0]!.sequence!.cues[0]).toEqual(stream);
  });
});

test.describe('AC-18: Edit as JSON', () => {
  const rich = m('rich', {
    match: {
      methods: ['GET'],
      url: { type: 'exact', value: '/api/rich' },
      query: { page: { equals: '1' } },
      headers: { 'x-t': { present: true } },
      body: { contains: 'q' },
      pageUrl: { type: 'contains', value: '127.0.0.1' },
    },
  });

  test('edits the whole mock; form and back change nothing; the parts the form does not show are kept', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [rich]);
    const p = await panelFor(context, worker, rig.url + '/');
    await p.getByRole('button', { name: 'Open rich' }).click();
    const e = editor(p);
    await editorMenu(p, 'Edit as JSON');
    const box = e.getByLabel('Mock as JSON');
    const before = await box.inputValue();
    expect(JSON.parse(before)).toEqual(rich);
    expect(before).toContain('"query"');
    await expect(unsaved(p)).toBeHidden();
    await editorMenu(p, 'Edit as form');
    await expect(e.getByLabel('Name', { exact: true })).toHaveValue('rich');
    await editorMenu(p, 'Edit as JSON');
    expect(await box.inputValue()).toBe(before);
    await expect(unsaved(p)).toBeHidden();
    // an edit in the JSON shows in the form; a form edit shows in the JSON
    await box.fill(before.replace('"name": "rich"', '"name": "from json"'));
    await expect(unsaved(p)).toBeVisible();
    await editorMenu(p, 'Edit as form');
    await expect(e.getByLabel('Name', { exact: true })).toHaveValue('from json');
    await cueOf(p, 1).getByLabel('Status', { exact: true }).fill('202');
    await editorMenu(p, 'Edit as JSON');
    expect(JSON.parse(await box.inputValue()).sequence.cues[0].status).toBe(202);
    await editorMenu(p, 'Edit as form');
    await p.getByRole('button', { name: 'Save' }).click();
    await expect.poll(async () => (await saved(worker)).mocks[0]!.name).toBe('from json');
    const [s] = (await saved(worker)).mocks;
    expect(s!.match).toEqual(rich.match);
    expect(s!.sequence!.cues[0]!.status).toBe(202);
  });

  test('bad JSON stays in the box with its error; the form refuses until it is fixed; nothing is saved', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [rich]);
    const p = await panelFor(context, worker, rig.url + '/');
    await p.getByRole('button', { name: 'Open rich' }).click();
    const e = editor(p);
    await editorMenu(p, 'Edit as JSON');
    const box = e.getByLabel('Mock as JSON');
    await box.fill('{"id": "rich", ');
    await expect(e.getByText(/Not valid JSON/)).toBeVisible();
    await expect(box).toHaveValue('{"id": "rich", ');
    await editorMenu(p, 'Edit as form');
    await expect(e.getByText('The form cannot show this mock yet')).toBeVisible();
    await expect(e.getByLabel('Mock as JSON')).toBeVisible();
    await p.getByRole('button', { name: 'Save' }).click();
    await expect(p.getByRole('group', { name: 'These stop the save' })).toContainText('Not valid JSON');
    await expect(box).toBeVisible();
    expect(await saved(worker)).toMatchObject({ mocks: [rich] });
    // valid JSON, but not a valid mock: the loader's error, with its path
    await box.fill(JSON.stringify({ ...rich, extra: 1 }));
    await p.getByRole('button', { name: 'Save' }).click();
    await expect(p.getByRole('group', { name: 'These stop the save' })).toContainText('extra: Unknown field');
    await editorMenu(p, 'Edit as form');
    await expect(e.getByText('The form cannot show this mock yet')).toBeVisible();
    // an id that changed is refused
    await box.fill(JSON.stringify({ ...rich, id: 'other' }));
    await p.getByRole('button', { name: 'Save' }).click();
    await expect(p.getByRole('group', { name: 'These stop the save' })).toContainText('The id of a mock cannot change');
    expect(await saved(worker)).toMatchObject({ mocks: [rich] });
  });
});

test.describe('AC-19: save checks with the loader', () => {
  test('errors show beside their field and in a summary, the first field gets focus; a saved mock works on the open page within 1 second', async ({ context, worker, rig }) => {
    const page = await open(context, worker, rig, []);
    const p = await panelFor(context, worker, rig.url + '/');
    await newMock(p, 'Answer it');
    const e = editor(p);
    await e.getByLabel('Name', { exact: true }).fill('Echo');
    await e.getByLabel('Address match').selectOption({ label: 'Regex' });
    await address(p, '(?=a)');
    await cueOf(p, 1).getByLabel('Status', { exact: true }).fill('99');
    await p.getByRole('button', { name: 'Save' }).click();
    const summary = p.getByRole('group', { name: 'These stop the save' });
    await expect(e.getByLabel('Address', { exact: true })).toBeFocused();
    await expect(summary).toContainText('Address:');
    await expect(summary).toContainText('Cue 1 status:');
    // beside the fields
    await expect(e.getByLabel('Address', { exact: true })).toHaveAttribute('aria-invalid', 'true');
    await expect(e.getByLabel('Address', { exact: true })).not.toHaveAccessibleDescription('');
    await expect(cueOf(p, 1).getByLabel('Status', { exact: true })).toHaveAttribute('aria-invalid', 'true');
    expect((await saved(worker)).mocks).toEqual([]);
    // fixed: the errors go and the save works
    await e.getByLabel('Address match').selectOption({ label: 'Exactly' });
    await address(p, '/api/echo');
    await cueOf(p, 1).getByLabel('Status', { exact: true }).fill('207');
    await expect(summary).toHaveCount(0);
    const t0 = Date.now();
    await p.getByRole('button', { name: 'Save' }).click();
    await expect(savedNote(p)).toBeVisible();
    await expect.poll(() => page.evaluate((b) => fetch(`${b}/api/echo`).then((r) => r.status), rig.url), { timeout: 1000 }).toBe(207);
    expect(Date.now() - t0).toBeLessThan(2500);
    expect((await saved(worker)).mocks).toHaveLength(1);
  });

  test('an empty box for a required number is an error at its field, not a crash', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a')]);
    const p = await panelFor(context, worker, rig.url + '/');
    await p.getByRole('button', { name: 'Open a' }).click();
    await cueOf(p, 1).getByLabel('Status', { exact: true }).fill('');
    await p.getByRole('button', { name: 'Save' }).click();
    await expect(cueOf(p, 1).getByLabel('Status', { exact: true })).toHaveAttribute('aria-invalid', 'true');
    expect(((await saved(worker)).mocks[0]!.sequence!.cues[0] as { status: number }).status).toBe(200);
  });
});

test.describe('AC-20: drafts', () => {
  const draftKey = (worker: Worker) => worker.evaluate(async () => ({ session: Object.keys(await chrome.storage.session.get()).some((k) => k.startsWith('stubstage:draft:')), local: Object.keys(await chrome.storage.local.get()).some((k) => k.startsWith('stubstage:draft')) }));

  test('shows Unsaved; leaving asks save, discard or stay; the draft is only in storage.session', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a')]);
    const p = await panelFor(context, worker, rig.url + '/');
    await p.getByRole('button', { name: 'Open a' }).click();
    await expect(unsaved(p)).toBeHidden();
    await editor(p).getByLabel('Name', { exact: true }).fill('a2');
    await expect(unsaved(p)).toBeVisible();
    await expect.poll(() => draftKey(worker)).toEqual({ session: true, local: false });
    // Stay
    await p.getByRole('button', { name: 'Back to the list' }).click();
    const dialog = p.getByRole('dialog');
    await expect(dialog.getByRole('button')).toHaveText(['Stay', 'Discard', 'Save']);
    await expect(dialog.getByRole('button', { name: 'Stay' })).toBeFocused();
    await p.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(p.getByRole('button', { name: 'Back to the list' })).toBeFocused();
    await expect(editor(p)).toBeVisible();
    // Discard
    await p.getByRole('button', { name: 'Back to the list' }).click();
    await dialog.getByRole('button', { name: 'Discard' }).click();
    await expect(editor(p)).toHaveCount(0);
    await expect(p.getByRole('button', { name: 'Open a' })).toBeFocused();
    expect((await saved(worker)).mocks[0]!.name).toBe('a');
    await expect.poll(() => draftKey(worker)).toEqual({ session: false, local: false });
    // Save
    await p.getByRole('button', { name: 'Open a' }).click();
    await editor(p).getByLabel('Name', { exact: true }).fill('a3');
    await p.getByRole('button', { name: 'Back to the list' }).click();
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(editor(p)).toHaveCount(0);
    expect((await saved(worker)).mocks[0]!.name).toBe('a3');
    await expect(p.getByRole('button', { name: 'Open a3' })).toBeFocused();
  });

  test('a draft stays through a panel tab or browser tab change, and comes back after the panel is closed and opened again', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a')]);
    const first = await tabOf(worker, rig.url + '/');
    const win = await windowOf(worker, first);
    const other = await worker.evaluate(async ([w, u]) => (await chrome.tabs.create({ windowId: w as number, url: u as string, active: false })).id!, [win, rig.two + '/'] as const);
    await expect.poll(() => worker.evaluate(async (t) => (await chrome.tabs.get(t)).status, other)).toBe('complete');
    await worker.evaluate((t) => chrome.tabs.update(t, { active: true }), first);
    const viewer = `${base(worker)}?window=${win}`;
    const p = await windowWith(context, worker, viewer);
    await expect(p.getByText('127.0.0.1', { exact: true })).toBeVisible();
    await newMock(p, 'Answer it');
    await editor(p).getByLabel('Name', { exact: true }).fill('Draft one');
    await address(p, '/api/draft');
    await p.getByRole('tab', { name: 'Log' }).click();
    await p.getByRole('tab', { name: 'Mocks' }).click();
    await expect(editor(p).getByLabel('Name', { exact: true })).toHaveValue('Draft one');
    // the browser tab changes: the panel follows it and the draft stays
    await worker.evaluate((t) => chrome.tabs.update(t, { active: true }), other);
    await expect(p.getByText('two.localhost', { exact: true })).toBeVisible({ timeout: 2000 });
    await expect(editor(p).getByLabel('Name', { exact: true })).toHaveValue('Draft one');
    await expect(unsaved(p)).toBeVisible();
    await expect.poll(() => draftKey(worker)).toEqual({ session: true, local: false });
    // close and reopen
    await p.close();
    const again = await windowWith(context, worker, viewer);
    await expect(editor(again).getByLabel('Name', { exact: true })).toHaveValue('Draft one');
    await expect(editor(again).getByLabel('Address', { exact: true })).toHaveValue('/api/draft');
    await expect(unsaved(again)).toBeVisible();
    expect((await saved(worker)).mocks.map((x) => x.id)).toEqual(['a']);
    await again.getByRole('button', { name: 'Save' }).click();
    await expect(savedNote(again)).toBeVisible();
    expect((await saved(worker)).mocks.map((x) => x.name)).toEqual(['a', 'Draft one']);
    await expect.poll(() => draftKey(worker)).toEqual({ session: false, local: false });
  });

  test('a draft in the JSON view comes back in the JSON view, bad JSON included', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a')]);
    const url = rig.url + '/';
    const p = await panelFor(context, worker, url);
    await p.getByRole('button', { name: 'Open a' }).click();
    await editorMenu(p, 'Edit as JSON');
    await editor(p).getByLabel('Mock as JSON').fill('{"half": ');
    await expect.poll(() => draftKey(worker)).toEqual({ session: true, local: false });
    await p.close();
    const again = await panelFor(context, worker, url);
    await expect(editor(again).getByLabel('Mock as JSON')).toHaveValue('{"half": ');
    await expect(unsaved(again)).toBeVisible();
  });

  test('says so when a draft cannot be kept', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a')]);
    const p = await panelFor(context, worker, rig.url + '/');
    await p.getByRole('button', { name: 'Open a' }).click();
    await p.evaluate(() => {
      Object.defineProperty(chrome.storage.session, 'set', { configurable: true, value: () => Promise.reject(new Error('quota exceeded')) });
    });
    await editor(p).getByLabel('Name', { exact: true }).fill('x');
    await expect(p.getByRole('alert').filter({ hasText: 'Your draft could not be kept' })).toBeVisible();
    await expect(editor(p)).toBeVisible();
  });
});

test.describe('AC-21: changed or deleted elsewhere', () => {
  const change = (worker: Worker, id: string, name: string) =>
    worker.evaluate(
      async ([i, n]) => {
        const s = (globalThis as unknown as { stubstage: { read(): Promise<{ ok: boolean; value: { mocks: { id: string; name: string }[] } }>; updateMock(a: unknown, b: unknown): Promise<unknown> } }).stubstage;
        const base = (await s.read()).value.mocks.find((x) => x.id === i)!;
        await s.updateMock(base, { ...base, name: n });
      },
      [id, name],
    );

  test('a mock changed elsewhere: nothing is overwritten; Load the saved one, or Save as a new mock', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a'), m('b')]);
    const p = await panelFor(context, worker, rig.url + '/');
    await p.getByRole('button', { name: 'Open a' }).click();
    await editor(p).getByLabel('Name', { exact: true }).fill('my draft');
    await change(worker, 'a', 'theirs');
    const banner = p.getByRole('alert').filter({ hasText: 'This mock changed elsewhere' });
    await expect(banner).toBeVisible({ timeout: 1000 });
    await expect(banner.getByRole('button', { name: 'Load the saved one' })).toBeVisible();
    await expect(banner.getByRole('button', { name: 'Save as a new mock' })).toBeVisible();
    await expect(p.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
    await expect(editor(p).getByLabel('Name', { exact: true })).toHaveValue('my draft');
    expect((await saved(worker)).mocks.map((x) => x.name)).toEqual(['theirs', 'b']);
    // Save as a new mock: the draft is kept as its own mock; theirs stays
    await banner.getByRole('button', { name: 'Save as a new mock' }).click();
    await expect.poll(async () => (await saved(worker)).mocks.map((x) => x.name)).toEqual(['theirs', 'b', 'my draft']);
    expect((await saved(worker)).mocks[2]!.id).not.toBe('a');
    await expect(banner).toHaveCount(0);
    await expect(unsaved(p)).toBeHidden();
  });

  test('Load the saved one replaces the draft with what is saved', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a')]);
    const p = await panelFor(context, worker, rig.url + '/');
    await p.getByRole('button', { name: 'Open a' }).click();
    await editor(p).getByLabel('Name', { exact: true }).fill('my draft');
    await change(worker, 'a', 'theirs');
    await p.getByRole('button', { name: 'Load the saved one' }).click();
    await expect(editor(p).getByLabel('Name', { exact: true })).toHaveValue('theirs');
    await expect(unsaved(p)).toBeHidden();
    await expect(p.getByRole('alert').filter({ hasText: 'elsewhere' })).toHaveCount(0);
    await editor(p).getByLabel('Name', { exact: true }).fill('mine again');
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(async () => (await saved(worker)).mocks.map((x) => x.name)).toEqual(['mine again']);
  });

  test('the banner never shows after the editor\'s own Save or Save as a new mock', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a')]);
    const p = await panelFor(context, worker, rig.url + '/');
    // watch every change of the page for an alert that says elsewhere
    await p.evaluate(() => {
      const w = window as unknown as { seen: number };
      w.seen = 0;
      new MutationObserver(() => {
        if ([...document.querySelectorAll('[role=alert]')].some((a) => /elsewhere/.test(a.textContent ?? ''))) w.seen++;
      }).observe(document.body, { childList: true, subtree: true, characterData: true });
    });
    await newMock(p, 'Answer it');
    await address(p, '/api/own');
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(savedNote(p)).toBeVisible();
    await editor(p).getByLabel('Name', { exact: true }).fill('second');
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(async () => (await saved(worker)).mocks.map((x) => x.name)).toEqual(['a', 'second']);
    await expect(unsaved(p)).toBeHidden();
    await p.waitForTimeout(300);
    expect(await p.evaluate(() => (window as unknown as { seen: number }).seen)).toBe(0);
    // a conflict, then Save as a new mock: the banner shows once for the conflict and not again
    await worker.evaluate(async () => {
      const s = (globalThis as unknown as { stubstage: { read(): Promise<{ value: { mocks: { id: string; name: string }[] } }>; updateMock(a: unknown, b: unknown): Promise<unknown> } }).stubstage;
      const base = (await s.read()).value.mocks[1]!;
      await s.updateMock(base, { ...base, name: 'theirs' });
    });
    await editor(p).getByLabel('Name', { exact: true }).fill('mine');
    await expect(p.getByRole('alert').filter({ hasText: 'changed elsewhere' })).toBeVisible();
    const before = await p.evaluate(() => (window as unknown as { seen: number }).seen);
    await p.getByRole('button', { name: 'Save as a new mock' }).click();
    await expect(p.getByRole('alert').filter({ hasText: 'elsewhere' })).toHaveCount(0);
    await expect.poll(async () => (await saved(worker)).mocks.map((x) => x.name)).toEqual(['a', 'theirs', 'mine']);
    await p.waitForTimeout(500);
    const after = await p.evaluate(() => (window as unknown as { seen: number }).seen);
    expect(after - before).toBeLessThanOrEqual(0);
    expect(before).toBeGreaterThan(0); // the real conflict did show it
  });

  test('a mock deleted elsewhere: no Load the saved one; Save as a new mock still works', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a'), m('b')]);
    const p = await panelFor(context, worker, rig.url + '/');
    await p.getByRole('button', { name: 'Open a' }).click();
    await editor(p).getByLabel('Name', { exact: true }).fill('my draft');
    await worker.evaluate(() => (globalThis as unknown as { stubstage: { deleteMock(id: string): Promise<unknown> } }).stubstage.deleteMock('a'));
    const banner = p.getByRole('alert').filter({ hasText: 'This mock was deleted elsewhere' });
    await expect(banner).toBeVisible({ timeout: 1000 });
    await expect(p.getByRole('button', { name: 'Load the saved one' })).toHaveCount(0);
    await expect(p.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
    expect((await saved(worker)).mocks.map((x) => x.id)).toEqual(['b']);
    await banner.getByRole('button', { name: 'Save as a new mock' }).click();
    await expect.poll(async () => (await saved(worker)).mocks.map((x) => x.name)).toEqual(['b', 'my draft']);
  });
});

test.describe('AC-22: Start from cue 1, Last played, Create mock', () => {
  const seq = mock('seq', '/api/seq', { sequence: { pick: 'order', cues: [201, 202, 203].map((status) => ({ type: 'response', status })) } });
  const hit = (page: Page, b: string) => page.evaluate((u) => fetch(`${u}/api/seq`).then((r) => r.status), b);

  test('marks the cue that last answered in this tab; Start from cue 1 restarts this mock in this tab only', async ({ context, worker, rig }) => {
    const one = await open(context, worker, rig, [seq], '/one');
    const two = await context.newPage();
    await two.goto(rig.url + '/two');
    const p = await panelFor(context, worker, rig.url + '/one');
    await p.getByRole('button', { name: 'Open seq' }).click();
    await expect(editor(p).getByText('Last played')).toHaveCount(0);
    expect([await hit(one, rig.url), await hit(one, rig.url)]).toEqual([201, 202]);
    expect([await hit(two, rig.url), await hit(two, rig.url)]).toEqual([201, 202]);
    await expect(cueOf(p, 2).getByText('Last played')).toBeVisible();
    await expect(editor(p).getByText('Last played')).toHaveCount(1);
    expect(await hit(one, rig.url)).toBe(203);
    await expect(cueOf(p, 3).getByText('Last played')).toBeVisible();
    await editorMenu(p, 'Start from cue 1');
    await expect(editor(p).getByText('Last played')).toHaveCount(0);
    await expect(p.getByRole('status').filter({ hasText: 'starts from cue 1 again' })).toBeVisible();
    expect(await hit(one, rig.url)).toBe(201);
    expect(await hit(two, rig.url)).toBe(203); // the other tab went on
    await expect(cueOf(p, 1).getByText('Last played')).toBeVisible();
  });

  test('the mark goes on reload and on an edit', async ({ context, worker, rig }) => {
    const one = await open(context, worker, rig, [seq], '/one');
    const p = await panelFor(context, worker, rig.url + '/one');
    await p.getByRole('button', { name: 'Open seq' }).click();
    await hit(one, rig.url);
    await expect(cueOf(p, 1).getByText('Last played')).toBeVisible();
    await one.reload();
    await expect(editor(p).getByText('Last played')).toHaveCount(0);
    await hit(one, rig.url);
    await expect(cueOf(p, 1).getByText('Last played')).toBeVisible();
    await editor(p).getByLabel('Name', { exact: true }).fill('renamed');
    await expect(editor(p).getByText('Last played')).toHaveCount(0); // unsaved changes: the cues may have moved
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(savedNote(p)).toBeVisible();
    await expect(editor(p).getByText('Last played')).toHaveCount(0);
  });

  test('Mock this request in the log opens the new mock in the editor', async ({ context, worker, rig }) => {
    const page = await open(context, worker, rig, [], '/log');
    await page.evaluate((b) => fetch(`${b}/api/doc?x=1`).catch(() => {}), rig.url);
    const p = await panelFor(context, worker, rig.url + '/log');
    await p.getByRole('tab', { name: 'Log' }).click();
    const row = p.getByRole('list', { name: 'Requests' }).getByRole('listitem').first();
    await row.getByRole('button').click();
    await p.getByRole('button', { name: 'Mock this request' }).click();
    await expect(p.getByRole('tab', { name: 'Mocks' })).toHaveAttribute('aria-selected', 'true');
    await expect(editor(p).getByLabel('Name', { exact: true })).toHaveValue(/GET .*\/api\/doc/);
    await expect(editor(p).getByLabel('Address', { exact: true })).toHaveValue(`${rig.url}/api/doc`);
    expect((await saved(worker)).mocks).toHaveLength(1);
    await expect(unsaved(p)).toBeHidden();
  });
});

// --- AC-23 and AC-24 for the editor ---
const axe = async (page: Page, label: string) => {
  const result = await page.evaluate(() =>
    (globalThis as unknown as { axe: { run(c: unknown, o: unknown): Promise<{ violations: { id: string; nodes: { html: string }[] }[] }> } }).axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
    }),
  );
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`), label).toEqual([]);
};
const both = async (page: Page, label: string) => {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await axe(page, `${label} ${scheme}`);
  }
};

test.describe('AC-23 and AC-24: the editor looks right and is accessible', () => {
  test('axe finds nothing in any state of the editor, light and dark', async ({ context, worker, rig }) => {
    await context.addInitScript({ content: AXE });
    const rich = m('rich', { match: { methods: ['GET'], url: { type: 'exact', value: '/api/rich' }, query: { a: { present: true } } }, sequence: { pick: 'call', cues: [{ type: 'response', status: 200, calls: { from: 1 }, headers: { a: 'b' }, json: { a: 1 }, delay: { min: 1, max: 2 } }, { type: 'fault', kind: 'cut-body', bytes: 3, text: 'abc' }, { type: 'real' }, { type: 'stream', kind: 'websocket', steps: [], end: 'close' }] }, request: { body: { type: 'merge-patch', patch: { a: 1 } } }, response: { status: 200, body: { type: 'replace', text: 'x' } } });
    await open(context, worker, rig, [rich]);
    const p = await panelFor(context, worker, rig.url + '/');
    await expect(p.getByText('rich', { exact: true })).toBeVisible();
    await p.getByRole('button', { name: 'New mock' }).last().click();
    await both(p, 'new mock');
    await p.keyboard.press('Escape');
    await p.getByRole('button', { name: 'Open rich' }).click();
    await expect(editor(p)).toBeVisible();
    await both(p, 'form of a rich mock');
    await p.getByLabel('Name', { exact: true }).fill('x');
    await both(p, 'unsaved');
    await p.getByRole('button', { name: 'Back to the list' }).click();
    await expect(p.getByRole('dialog')).toBeVisible();
    await both(p, 'leave dialog');
    await p.getByRole('button', { name: 'Stay' }).click();
    await address(p, '');
    await editorMenu(p, 'Edit as JSON');
    await both(p, 'json');
    await editor(p).getByLabel('Mock as JSON').fill('{');
    await both(p, 'bad json');
    await editorMenu(p, 'Edit as form');
    await both(p, 'blocked');
    await editor(p).getByLabel('Mock as JSON').fill(JSON.stringify({ ...rich, name: 'x', match: { url: { type: 'exact', value: '' } } }));
    await p.getByRole('button', { name: 'Save' }).click();
    await both(p, 'errors summary');
    await editorMenu(p, 'Edit as form');
    await p.getByRole('button', { name: 'Save' }).click();
    await both(p, 'errors beside fields');
    await worker.evaluate(() => (globalThis as unknown as { stubstage: { deleteMock(id: string): Promise<unknown> } }).stubstage.deleteMock('rich'));
    await expect(p.getByText('This mock was deleted elsewhere')).toBeVisible();
    await both(p, 'conflict');
  });

  test('keyboard: the editor works by keyboard, every control shows a focus outline, and nothing is cut off at 320 px and 160 px', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a')]);
    const p = await panelFor(context, worker, rig.url + '/');
    await p.getByRole('button', { name: 'Open a' }).focus();
    await p.keyboard.press('Enter');
    await expect(editor(p).getByRole('heading', { name: 'a', exact: true })).toBeFocused();
    // everything open, so every control is looked at
    await editor(p).getByRole('button', { name: 'Methods' }).click();
    await unfold(editor(p));
    await p.keyboard.press('Tab'); // back to the keyboard: focus shows its outline again
    const bad = await p.evaluate(() => {
      const out: string[] = [];
      for (const el of document.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select, textarea, [tabindex="0"]')) {
        el.focus();
        const s = getComputedStyle(el);
        if (s.outlineStyle === 'none' || parseFloat(s.outlineWidth) < 2) out.push(el.outerHTML.slice(0, 60));
      }
      return out;
    });
    expect(bad).toEqual([]);
    for (const width of [320, 160]) {
      await p.setViewportSize({ width, height: 800 });
      const over = await p.evaluate(() => ({
        page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        cut: [...document.querySelectorAll('button, h2, h3, h4, p, label, input, select, textarea, .chip')].filter((e) => e.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5).map((e) => (e.textContent ?? e.tagName).slice(0, 30)),
      }));
      expect(over, `${width}px`).toEqual({ page: 0, cut: [] });
    }
    await p.setViewportSize({ width: 400, height: 800 });
    // keyboard only: edit and save with Space, Enter and typing
    await editor(p).getByLabel('Name', { exact: true }).focus();
    await p.keyboard.press('End');
    await p.keyboard.type('!');
    await p.getByRole('button', { name: 'Save', exact: true }).focus();
    await p.keyboard.press('Enter');
    await expect.poll(async () => (await saved(worker)).mocks[0]!.name).toBe('a!');
    await p.getByRole('button', { name: 'Back to the list' }).focus();
    await p.keyboard.press('Enter');
    await expect(p.getByRole('button', { name: 'Open a!' })).toBeFocused();
  });

  test('the editor follows the system colors live: the Last played mark is the limelight, text areas use the code color', async ({ context, worker, rig }) => {
    const seq = mock('seq', '/api/seq', { sequence: { pick: 'order', cues: [{ type: 'response', status: 201 }, { type: 'response', status: 202 }] } });
    const page = await open(context, worker, rig, [seq], '/one');
    await page.evaluate((b) => fetch(`${b}/api/seq`), rig.url);
    const p = await panelFor(context, worker, rig.url + '/one');
    await p.getByRole('button', { name: 'Open seq' }).click();
    await expect(cueOf(p, 1).getByText('Last played')).toBeVisible();
    const chip = () => cueOf(p, 1).getByText('Last played').evaluate((c) => getComputedStyle(c).backgroundColor);
    const box = () => p.evaluate(() => getComputedStyle(document.querySelector('textarea.box')!).backgroundColor);
    await p.emulateMedia({ colorScheme: 'light' });
    expect(await chip()).toBe('rgb(255, 226, 122)');
    await p.emulateMedia({ colorScheme: 'dark' });
    expect(await chip()).toBe('rgb(255, 226, 122)');
    await editorMenu(p, 'Edit as JSON');
    expect(await box()).toBe('rgb(24, 6, 19)');
    await p.emulateMedia({ colorScheme: 'light' });
    expect(await box()).toBe('rgb(251, 241, 242)');
  });
});

// #167: typing in the JSON editor must not move the panel, and select-all stays in the textarea.
test.describe('#167: JSON editor scroll and select-all', () => {
  const long = m('long', { sequence: { pick: 'order', cues: Array.from({ length: 120 }, (_, i) => ({ type: 'response', status: 200 + (i % 50) })) } });
  const WIDTHS = [320, 420];
  type Input = 'keyboard' | 'agent';
  /** Opens the long mock as JSON in a narrow panel, with the textarea taller than the panel so the page itself scrolls. */
  async function setup(context: BrowserContext, worker: Worker, rig: { url: string }, width: number, tall: boolean) {
    await open(context, worker, rig as never, [long]);
    const p = await panelFor(context, worker, rig.url + '/');
    await p.setViewportSize({ width, height: 800 });
    await p.getByRole('button', { name: 'Open long' }).click();
    await expect(editor(p)).toBeVisible();
    await editorMenu(p, 'Edit as JSON');
    const box = p.locator('#json-box');
    await expect(box).toBeVisible();
    if (tall) await box.evaluate((e) => { e.style.height = '1600px'; });
    return { p, box };
  }
  /** Puts the caret at a line of the text and scrolls the page so that line is on screen. */
  async function caretAt(p: Page, where: 'start' | 'middle' | 'end') {
    await p.locator('#json-box').evaluate((e: HTMLTextAreaElement, w) => {
      e.focus();
      const lines = e.value.split('\n');
      const n = w === 'start' ? 1 : w === 'middle' ? Math.floor(lines.length / 2) : lines.length - 1;
      const pos = lines.slice(0, n).join('\n').length + (n > 0 ? 1 : 0);
      e.setSelectionRange(pos, pos);
      const lh = parseFloat(getComputedStyle(e).lineHeight);
      // The box scrolls to the line; when the box is taller than the panel, the page scrolls so the caret line is on screen.
      e.scrollTop = Math.max(0, n * lh - e.clientHeight / 2);
      if (e.style.height !== '') window.scrollTo(0, Math.max(0, e.getBoundingClientRect().top + window.scrollY + n * lh - e.scrollTop - 300));
    }, where);
  }
  const scrollTop = (p: Page) => p.evaluate(() => document.scrollingElement!.scrollTop);
  const boxTop = (p: Page) => p.locator('#json-box').evaluate((e) => e.getBoundingClientRect().top);

  for (const width of WIDTHS) {
    for (const tall of [true, false]) {
      for (const input of ['keyboard', 'agent'] as Input[]) {
        test(`AC-2/3/6: typing does not move the panel (${width}px, ${tall ? 'page scrolls' : 'box scrolls'}, ${input})`, async ({ context, worker, rig }) => {
          const { p, box } = await setup(context, worker, rig, width, tall);
          for (const where of ['start', 'middle', 'end'] as const) {
            // An agent clicks in first (Playwright scrolls the box into view for it), then the caret goes to the spot.
            if (input === 'agent') await box.click({ position: { x: 20, y: 5 } });
            await caretAt(p, where);
            const before = { s: await scrollTop(p), t: await boxTop(p) };
            // Characters, then Enter and Backspace; the JSON goes invalid and valid again as it goes.
            for (const step of ['x', 'Enter', 'Backspace', 'Backspace'] as const) {
              if (step.length === 1) await (input === 'agent' ? p.keyboard.insertText(step) : p.keyboard.type(step));
              else await p.keyboard.press(step);
              if (step === 'x') await expect(unsaved(p)).toBeVisible();
              // At the very end Enter moves the caret below what is on screen, and the browser follows it (allowed).
              if (where === 'end' && step !== 'x') {
                // The caret is at the foot of the page, under the Save bar: the browser may follow it there (allowed). Only focus is kept.
                await expect(box).toBeFocused();
                continue;
              }
              expect(await scrollTop(p), `${where} ${step} scroll`).toBe(before.s);
              expect(Math.abs((await boxTop(p)) - before.t), `${where} ${step} box top`).toBeLessThanOrEqual(1);
              await expect(box).toBeFocused();
            }
          }
        });
      }
    }

    test(`AC-4: select-all in the box selects only its text (${width}px)`, async ({ context, worker, rig }) => {
      const { p, box } = await setup(context, worker, rig, width, false);
      await box.click();
      await p.keyboard.press('ControlOrMeta+A');
      const r = await p.evaluate(() => {
        const e = document.querySelector<HTMLTextAreaElement>('#json-box')!;
        const sel = window.getSelection()!;
        const outside = [...document.body.querySelectorAll('*')].filter((n) => n !== e && !e.contains(n) && sel.containsNode(n, true) && !n.contains(e)).map((n) => n.tagName);
        return { s: e.selectionStart, e: e.selectionEnd, len: e.value.length, outside };
      });
      expect(r.s).toBe(0);
      expect(r.e).toBe(r.len);
      expect(r.outside).toEqual([]);
    });

    test(`AC-5: an agent clicks in, selects all and types new JSON (${width}px)`, async ({ context, worker, rig }) => {
      const { p, box } = await setup(context, worker, rig, width, false);
      const next = JSON.stringify({ ...long, name: 'agent' }, null, 2);
      await box.click();
      await p.keyboard.press('ControlOrMeta+A');
      await p.keyboard.insertText(next);
      await expect(box).toHaveValue(next);
      await expect(unsaved(p)).toBeVisible();
      const outside = await p.evaluate(() => {
        const e = document.querySelector('#json-box')!;
        const sel = window.getSelection()!;
        return [...document.body.querySelectorAll('*')].filter((n) => n !== e && !e.contains(n) && sel.containsNode(n, true) && !n.contains(e)).map((n) => n.tagName);
      });
      expect(outside).toEqual([]);
    });
  }

  for (const width of WIDTHS) {
    test(`AC-3: the off-site warning and the JSON error coming and going do not move the box (${width}px)`, async ({ context, worker, rig }) => {
      const { p, box } = await setup(context, worker, rig, width, false);
      const text = await box.inputValue();
      const away = JSON.stringify({ ...long, request: { redirect: `${(rig as unknown as { two: string }).two}/api/x` } }, null, 2);
      const top0 = await boxTop(p);
      const scroll0 = await scrollTop(p);
      for (const next of [away, '{', text, away.replace('/api/x', '/api/y'), text]) {
        await box.fill(next);
        await expect(box).toBeFocused();
        expect(Math.abs((await boxTop(p)) - top0), next.slice(0, 20)).toBeLessThanOrEqual(1);
        expect(await scrollTop(p)).toBe(scroll0);
      }
      await box.fill(away);
      await expect(editor(p).locator('#editor-warn')).toBeVisible();
      expect(Math.abs((await boxTop(p)) - top0)).toBeLessThanOrEqual(1);
    });
  }

  for (const width of [320, 160]) {
    test(`no sideways overflow in the JSON view with the off-site warning and the JSON error showing (${width}px)`, async ({ context, worker, rig }) => {
      const { p, box } = await setup(context, worker, rig, width, false);
      const away = JSON.stringify({ ...long, request: { redirect: `${(rig as unknown as { two: string }).two}/api/x` } }, null, 2);
      await box.fill(away);
      await expect(editor(p).locator('#editor-warn')).toBeVisible();
      await box.fill(away.replace(/\}\s*$/, ''));
      await expect(editor(p).locator('#editor-warn')).toBeVisible();
      await expect(editor(p).locator('#json-err')).toBeVisible();
      const over = await p.evaluate(() => ({
        page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        cut: [...document.querySelectorAll('button, h2, h3, h4, p, label, textarea, li, #json-err, #editor-warn')].filter((e) => e.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5).map((e) => (e.textContent ?? e.tagName).slice(0, 30)),
      }));
      expect(over, `${width}px`).toEqual({ page: 0, cut: [] });
    });
  }

  test('AC-7: outside a text field select-all still selects the page, and the box stays resizable', async ({ context, worker, rig }) => {
    const { p, box } = await setup(context, worker, rig, 420, false);
    await p.evaluate(() => (document.activeElement as HTMLElement).blur());
    await p.keyboard.press('ControlOrMeta+A');
    expect((await p.evaluate(() => window.getSelection()!.toString())).length).toBeGreaterThan(0);
    expect(await box.evaluate((e) => getComputedStyle(e).resize)).toBe('vertical');
  });
});

test.describe('issue 259: the leave dialog and a double click', () => {
  /** The mock "a" with a changed name, and the leave dialog open over it. */
  const leaving = async (context: BrowserContext, worker: Worker, rig: Parameters<typeof open>[2]) => {
    await open(context, worker, rig, [m('a')]);
    const p = await panelFor(context, worker, rig.url + '/');
    await p.getByRole('button', { name: 'Open a' }).click();
    await editor(p).getByLabel('Name', { exact: true }).fill('a2');
    await p.getByRole('button', { name: 'Back to the list' }).click();
    const dialog = p.getByRole('dialog');
    await expect(dialog).toBeVisible();
    return { p, dialog, name: editor(p).getByLabel('Name', { exact: true }) };
  };
  const enabled = async (worker: Worker) => ((await saved(worker)).mocks[0] as unknown as { enabled: boolean }).enabled;

  test('#259 AC-3: later clicks of Stay do not move focus to a field', async ({ context, worker, rig }) => {
    const { p, dialog, name } = await leaving(context, worker, rig);
    await tripleOver(p, dialog.getByRole('button', { name: 'Stay' }), name);
    await expect(dialog).toHaveCount(0);
    await expect(p.getByRole('button', { name: 'Back to the list' })).toBeFocused();
  });

  test('#259 AC-3, AC-5: later clicks of Discard touch no mock; a separate click or double click then works at once', async ({ context, worker, rig }) => {
    const { p, dialog } = await leaving(context, worker, rig);
    const onOff = p.getByRole('list').getByRole('switch').or(p.getByRole('list').getByRole('checkbox')).first();
    await clickAs(p, dialog.getByRole('button', { name: 'Discard' }), 1);
    await clickAs(p, onOff, 2, 3);
    await clickAs(p, p.getByRole('button', { name: 'Open a' }), 2);
    await p.waitForTimeout(500);
    await expect(editor(p)).toHaveCount(0);
    await expect(p.getByRole('button', { name: 'Open a' })).toBeFocused();
    expect(await enabled(worker)).not.toBe(false);
    // a new series: both its clicks count
    await clickAs(p, onOff, 1);
    await expect.poll(() => enabled(worker)).toBe(false);
    await clickAs(p, onOff, 2);
    await expect.poll(() => enabled(worker)).not.toBe(false);
    await clickAs(p, p.getByRole('button', { name: 'Open a' }), 1);
    await expect(editor(p)).toBeVisible();
  });

  test('#259 AC-6: Escape and Enter on a dialog button act as before, and the next key or click works', async ({ context, worker, rig }) => {
    const { p, dialog, name } = await leaving(context, worker, rig);
    const back = p.getByRole('button', { name: 'Back to the list' });
    await p.keyboard.press('Escape');
    await expect(back).toBeFocused();
    await p.keyboard.press('Enter');
    await dialog.getByRole('button', { name: 'Stay' }).press('Space');
    await expect(back).toBeFocused();
    // Enter after a double click that closed the dialog
    await back.click();
    await dialog.getByRole('button', { name: 'Stay' }).dblclick();
    await expect(dialog).toHaveCount(0);
    await back.press('Enter');
    await dialog.getByRole('button', { name: 'Discard' }).press('Enter');
    await expect(p.getByRole('button', { name: 'Open a' })).toBeFocused();
    await p.keyboard.press('Enter');
    await expect(name).toHaveValue('a');
  });

  test('#259 AC-7: a refused save keeps the typed text; a separate click on Save tries again', async ({ context, worker, rig }) => {
    const { p, dialog, name } = await leaving(context, worker, rig);
    const before = await stored(worker);
    await worker.evaluate(() => chrome.storage.local.set({ 'stubstage:data': { version: 99, mocks: [], scenes: [] } }));
    await dialog.getByRole('button', { name: 'Save' }).dblclick();
    await expect(p.getByRole('alert').filter({ hasText: 'Not saved' })).toBeVisible();
    await expect(dialog).toHaveCount(0);
    await expect(name).toHaveValue('a2');
    await worker.evaluate((d) => chrome.storage.local.set({ 'stubstage:data': d }), before);
    await editor(p).getByRole('button', { name: 'Save' }).click();
    await expect.poll(async () => (await saved(worker)).mocks[0]!.name).toBe('a2');
  });
});

test.describe('issue 260: a double click on Save', () => {
  const DATA = 'stubstage:data';
  const save = (p: Page) => editor(p).getByRole('button', { name: 'Save', exact: true });
  const back = (p: Page) => p.getByRole('button', { name: 'Back to the list' });
  const field = (p: Page, label: string) => editor(p).getByLabel(label, { exact: true });
  const notSaved = (p: Page) => p.getByRole('alert').filter({ hasText: 'Not saved' });
  /** Time for a click that should do nothing to show what it did. */
  const settle = (p: Page) => p.waitForTimeout(500);
  const names = async (worker: Worker) => (await saved(worker)).mocks.map((x) => x.name);
  /** The mock "a" (or a new mock) with a changed name, open in the editor. */
  const editing = async (context: BrowserContext, worker: Worker, rig: Parameters<typeof open>[2], isNew = false) => {
    await open(context, worker, rig, isNew ? [] : [m('a')]);
    const p = await panelFor(context, worker, rig.url + '/');
    if (isNew) {
      await newMock(p, 'Answer in order');
      await address(p, '/api/new');
    } else await p.getByRole('button', { name: 'Open a' }).click();
    await field(p, 'Name').fill('a2');
    return p;
  };

  test('#260 AC-5: later clicks of a refused Save leave focus on the field with the mistake', async ({ context, worker, rig }) => {
    const p = await editing(context, worker, rig);
    await address(p, '');
    await clickAs(p, save(p), 1);
    await expect(field(p, 'Address')).toBeFocused();
    await clickAs(p, field(p, 'Name'), 2);
    await clickAs(p, back(p), 3);
    await settle(p);
    await expect(p.getByRole('dialog')).toHaveCount(0);
    await expect(field(p, 'Address')).toBeFocused();
    expect(await names(worker)).toEqual(['a']);
  });

  test('#260 AC-5: later clicks of a refused Save leave focus on the list of mistakes', async ({ context, worker, rig }) => {
    const p = await editing(context, worker, rig);
    await editorMenu(p, 'Edit as JSON');
    await p.getByLabel('Mock as JSON', { exact: true }).fill('{"half": ');
    await clickAs(p, save(p), 1);
    const summary = editor(p).getByRole('group').filter({ has: p.getByRole('heading', { level: 3 }) });
    await expect(summary).toBeFocused();
    await clickAs(p, p.getByLabel('Mock as JSON', { exact: true }), 2);
    await clickAs(p, back(p), 3);
    await settle(p);
    await expect(p.getByRole('dialog')).toHaveCount(0);
    await expect(summary).toBeFocused();
    expect(await names(worker)).toEqual(['a']);
  });

  for (const isNew of [false, true]) {
    const which = isNew ? 'a new mock' : 'a saved mock';
    const after = ['a2'];

    test(`#260 AC-6: a double click on Save of ${which} acts once`, async ({ context, worker, rig }) => {
      const p = await editing(context, worker, rig, isNew);
      const writes = await watchWrites(p, DATA);
      await save(p).dblclick();
      await expect(savedNote(p)).toBeVisible();
      await settle(p);
      await expect(notSaved(p)).toHaveCount(0);
      expect(await names(worker)).toEqual(after);
      expect(await writes.count()).toBe(1);
    });

    test(`#260 AC-6: a triple click on Save of ${which} during a slow write acts once`, async ({ context, worker, rig }) => {
      const p = await editing(context, worker, rig, isNew);
      const writes = await watchWrites(p, DATA, true);
      await clickAs(p, save(p), 1, 2, 3);
      await settle(p);
      await writes.release();
      await expect(savedNote(p)).toBeVisible();
      await settle(p);
      await expect(notSaved(p)).toHaveCount(0);
      expect(await names(worker)).toEqual(after);
      expect(await writes.count()).toBe(1);
    });

    test(`#260 AC-8: a separate click on Save of ${which} while it saves writes nothing, and typed text stays`, async ({ context, worker, rig }) => {
      const p = await editing(context, worker, rig, isNew);
      const writes = await watchWrites(p, DATA, true);
      await clickAs(p, save(p), 1);
      await field(p, 'Name').fill('a3');
      await clickAs(p, save(p), 1);
      await settle(p);
      await writes.release();
      await expect(savedNote(p)).toBeVisible();
      await settle(p);
      await expect(notSaved(p)).toHaveCount(0);
      expect(await writes.count()).toBe(1);
      await expect(field(p, 'Name')).toHaveValue('a3');
      await expect(unsaved(p)).toBeVisible();
      await clickAs(p, save(p), 1);
      await expect.poll(() => names(worker)).toEqual(['a3']);
    });
  }

  test('#260 AC-8: after a failed save a separate click on Save tries again', async ({ context, worker, rig }) => {
    const p = await editing(context, worker, rig);
    const writes = await watchWrites(p, DATA, true);
    await clickAs(p, save(p), 1);
    await writes.release(true);
    await expect(notSaved(p)).toBeVisible();
    await clickAs(p, save(p), 1);
    await expect.poll(() => names(worker)).toEqual(['a2']);
  });
});
