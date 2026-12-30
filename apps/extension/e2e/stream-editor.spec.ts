import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { BrowserContext } from '@playwright/test';
import { expect, stored, type Page, type Worker } from './fixtures';
import { mock, open, test } from './rig';
import { tripleOver } from './series';
import { savedNote, unfold, unsaved } from './ui';

// Issue 21: the stream editor in the side panel, in a real browser (AC-1 to AC-14).
const require = createRequire(import.meta.url);
const AXE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const base = (worker: Worker) => worker.url().replace(/[^/]*$/, 'sidepanel.html');
const tabOf = (worker: Worker, url: string) => worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))!.id!, url);
const panelFor = async (context: BrowserContext, worker: Worker, url: string) => {
  const page = await context.newPage();
  await page.goto(`${base(worker)}?tab=${await tabOf(worker, url)}`);
  return page;
};
interface Saved { id: string; sequence?: { cues: Record<string, unknown>[] } }
const saved = async (worker: Worker) => ((await stored(worker)) as { mocks: Saved[] } | undefined)?.mocks ?? [];
const editor = (p: Page) => p.getByRole('region', { name: 'Mock editor' });
const rows = (p: Page) => editor(p).getByRole('list', { name: 'Timeline' }).locator('> li');
const stream = (over: object = {}) => ({ type: 'stream', kind: 'fetch', format: 'sse', steps: [{ do: 'send', text: 'a' }], end: 'close', ...over });
const streamMock = (id: string, path: string, ...cues: object[]) => mock(id, path, { sequence: { pick: 'order', cues } });
const openMock = async (p: Page, id: string) => {
  await p.getByRole('button', { name: `Open ${id}` }).click();
  await expect(editor(p)).toBeVisible();
};
/** A saved mock with every part of its form open. */
const openAll = async (p: Page, id: string) => {
  await openMock(p, id);
  await unfold(editor(p));
};
const newStream = async (p: Page) => {
  await p.getByRole('button', { name: 'New mock' }).first().click();
  await p.getByRole('button', { name: 'Stream an answer' }).click();
  await expect(editor(p)).toBeVisible();
};
const addStep = async (p: Page, type?: string) => {
  const n = await rows(p).count();
  await editor(p).getByRole('button', { name: 'Add step' }).click();
  await expect(rows(p)).toHaveCount(n + 1);
  if (type) await rows(p).nth(n).getByLabel(`Step ${n + 1} type`).selectOption({ label: type });
  return rows(p).nth(n);
};

test.describe('AC-1, AC-2, AC-13: Stream an answer and the fields of each kind', () => {
  test('New mock offers Stream an answer; the cue type picker has Stream; no "edit it as JSON" line', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await panelFor(context, worker, rig.url + '/');
    await newStream(p);
    const e = editor(p);
    await expect(e).not.toContainText('Edit it as JSON');
    await expect(e.getByLabel('Cue type')).toHaveValue('stream');
    await expect(e.getByLabel('Cue type').locator('option')).toHaveText(['Answer', 'Fail', 'Real server', 'Stream']);
    await expect(e.getByRole('radio', { name: 'Fetch' })).toBeChecked();
    await expect(rows(p)).toHaveCount(1);
    await e.getByLabel('Address', { exact: true }).fill('/api/chat');
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(async () => (await saved(worker)).length).toBe(1);
    expect((await saved(worker))[0]!.sequence!.cues).toEqual([{ type: 'stream', kind: 'fetch', format: 'sse', steps: [{ do: 'send', text: '' }], end: 'close' }]);
  });

  test('the fields depend on the kind; steps are kept when it changes; an old Answer cue turns into a stream', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [streamMock('s', '/api/s', stream({ status: 201, headers: { a: 'b' } }), { type: 'response', status: 200 })]);
    const p = await panelFor(context, worker, rig.url + '/');
    await openAll(p, 's');
    const c1 = editor(p).getByRole('region', { name: 'Cue 1', exact: true });
    for (const l of ['Format', 'Status']) await expect(c1.getByLabel(l, { exact: true })).toBeVisible();
    await expect(c1.getByRole('group', { name: 'Headers' })).toBeVisible();
    await expect(c1.getByText('Real server too')).toHaveCount(0);
    await expect(c1.getByLabel('Delay', { exact: true })).toBeVisible();
    await c1.getByRole('radio', { name: 'WebSocket' }).check();
    await expect(c1.getByLabel('Format', { exact: true })).toHaveCount(0);
    await expect(c1.getByLabel('Status', { exact: true })).toHaveCount(0);
    await expect(c1.getByRole('group', { name: 'Headers' })).toHaveCount(0);
    await expect(c1.getByRole('checkbox', { name: /Real server too/ })).toBeVisible();
    await c1.getByRole('checkbox', { name: /Real server too/ }).check();
    await expect(rows(p).nth(0).getByLabel('Step 1 type').locator('option')).toHaveText(['Send', 'Wait', 'Receive', 'Close', 'Error']);
    await c1.getByRole('radio', { name: 'EventSource' }).check();
    await expect(c1.getByText('Real server too')).toHaveCount(0);
    await expect(rows(p).nth(0).getByLabel('Step 1 type').locator('option')).toHaveText(['Send', 'Wait', 'Reconnect', 'Close', 'Error']);
    await expect(rows(p).nth(0).getByLabel('Event (step 1)')).toBeVisible();
    await c1.getByRole('radio', { name: 'Fetch' }).check();
    await expect(c1.getByLabel('Format', { exact: true })).toHaveValue('sse');
    await expect(rows(p)).toHaveCount(1);
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(async () => (await saved(worker))[0]!.sequence!.cues[0]).toEqual({ type: 'stream', kind: 'fetch', format: 'sse', steps: [{ do: 'send', text: 'a' }], end: 'close' });
    // the other cue becomes a stream and keeps what every cue has
    const c2 = editor(p).getByRole('region', { name: 'Cue 2', exact: true });
    await c2.getByLabel('Cue type').selectOption({ label: 'Stream' });
    await expect(c2.getByRole('list', { name: 'Timeline' }).locator('> li')).toHaveCount(1);
  });
});

test.describe('AC-3, AC-6, AC-7: the timeline', () => {
  test('rows show number, time, type and data; steps can be added, copied, moved and deleted; focus stays on a row', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [streamMock('s', '/api/s', stream({ steps: [{ do: 'send', text: 'one' }, { do: 'wait', ms: 120 }, { do: 'send', text: 'two', event: 'tok', id: '9', retry: 5 }, { do: 'error' }] }))]);
    const p = await panelFor(context, worker, rig.url + '/');
    await openAll(p, 's');
    await expect(editor(p).getByText('4 steps, 120 ms')).toBeVisible();
    await expect(rows(p).nth(0)).toContainText('at 0 ms');
    await expect(rows(p).nth(2)).toContainText('at 120 ms');
    await expect(rows(p).nth(2).getByLabel('Event (step 3)')).toHaveValue('tok');
    await expect(rows(p).nth(2).getByLabel('Id (step 3)')).toHaveValue('9');
    await expect(rows(p).nth(2).getByLabel('Retry (ms) (step 3)')).toHaveValue('5');
    await expect(rows(p).nth(1).getByLabel('Wait (ms) (step 2)')).toHaveValue('120');
    // fields for SSE only: plain format hides them
    await editor(p).getByLabel('Format', { exact: true }).selectOption({ label: 'Plain text' });
    await expect(rows(p).nth(2).getByLabel('Event (step 3)')).toHaveCount(0);
    await editor(p).getByLabel('Format', { exact: true }).selectOption({ label: 'Event stream (SSE)' });
    // move down keeps focus on the moved step's own button
    await rows(p).nth(0).getByRole('button', { name: 'Move step 1 down' }).click();
    await expect(rows(p).nth(1).getByRole('button', { name: 'Move step 2 down' })).toBeFocused();
    await expect(rows(p).nth(0).getByLabel('Step 1 type')).toHaveValue('wait');
    await expect(rows(p).nth(1)).toContainText('at 120 ms');
    // moved to the top: up is off, so focus goes to the other move button
    await rows(p).nth(1).getByRole('button', { name: 'Move step 2 up' }).click();
    await expect(rows(p).nth(0).getByRole('button', { name: 'Move step 1 down' })).toBeFocused();
    await expect(rows(p).nth(0).getByRole('button', { name: 'Move step 1 up' })).toBeDisabled();
    await expect(rows(p).nth(3).getByRole('button', { name: 'Move step 4 down' })).toBeDisabled();
    // copy: focus goes to the copy
    await rows(p).nth(0).getByRole('button', { name: 'Copy step 1' }).click();
    await expect(rows(p)).toHaveCount(5);
    await expect(rows(p).nth(1).getByLabel('Step 2 type')).toBeFocused();
    // delete: focus goes to the row now in that place
    await rows(p).nth(1).getByRole('button', { name: 'Delete step 2' }).click();
    await expect(rows(p)).toHaveCount(4);
    await expect(rows(p).nth(1).getByLabel('Step 2 type')).toBeFocused();
    // delete the last: focus goes to the new last one
    await rows(p).nth(3).getByRole('button', { name: 'Delete step 4' }).click();
    await expect(rows(p).nth(2).getByLabel('Step 3 type')).toBeFocused();
    // the ending
    await expect(editor(p).getByLabel(/After the last step/)).toHaveValue('close');
    await editor(p).getByLabel(/After the last step/).selectOption({ label: 'Stay open' });
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(async () => (await saved(worker))[0]!.sequence!.cues[0]!.end).toBe('never');
  });

  test('a row keeps its Receive mode when it moves', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [streamMock('s', '/api/s', stream({ kind: 'websocket', format: undefined, steps: [{ do: 'send', text: 'a' }, { do: 'send', text: 'b' }] }))]);
    const p = await panelFor(context, worker, rig.url + '/');
    await openMock(p, 's');
    await rows(p).nth(0).getByLabel('Step 1 type').selectOption({ label: 'Receive' });
    await rows(p).nth(1).getByLabel('Step 2 type').selectOption({ label: 'Receive' });
    await rows(p).nth(0).getByLabel('Match when the message (step 1)').selectOption({ label: 'Contains' });
    await rows(p).nth(0).getByRole('button', { name: 'Move step 1 down' }).click();
    await expect(rows(p).nth(1).getByLabel('Match when the message (step 2)')).toHaveValue('contains');
    await expect(rows(p).nth(0).getByLabel('Match when the message (step 1)')).not.toHaveValue('contains');
  });

  test('step types: receive (match, reply), close (code, reason) for WebSocket; reconnect for EventSource', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [streamMock('s', '/api/s', stream({ kind: 'websocket', format: undefined, steps: [] }), { type: 'stream', kind: 'eventsource', steps: [], end: 'never' })]);
    const p = await panelFor(context, worker, rig.url + '/');
    await openMock(p, 's');
    const c1 = editor(p).getByRole('region', { name: 'Cue 1', exact: true });
    await c1.getByRole('button', { name: 'Add step' }).click();
    const r1 = c1.getByRole('list', { name: 'Timeline' }).locator('> li').nth(0);
    await r1.getByLabel('Step 1 type').selectOption({ label: 'Receive' });
    await r1.getByLabel('Match when the message (step 1)').selectOption({ label: 'Contains' });
    await r1.getByLabel('Pattern (step 1)').fill('ping');
    await r1.getByLabel('Reply as (step 1)').selectOption({ label: 'Base64' });
    await r1.getByLabel('Reply (optional) (step 1)').fill('AAA=');
    await c1.getByRole('button', { name: 'Add step' }).click();
    const r2 = c1.getByRole('list', { name: 'Timeline' }).locator('> li').nth(1);
    await r2.getByLabel('Step 2 type').selectOption({ label: 'Close' });
    await r2.getByLabel('Code (step 2)').fill('4001');
    await r2.getByLabel('Reason (step 2)').fill('bye');
    const c2 = editor(p).getByRole('region', { name: 'Cue 2', exact: true });
    await c2.getByRole('button', { name: 'Add step' }).click();
    const e1 = c2.getByRole('list', { name: 'Timeline' }).locator('> li').nth(0);
    await e1.getByLabel('Step 1 type').selectOption({ label: 'Reconnect' });
    await e1.getByLabel('Reconnect after (ms) (step 1)').fill('250');
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(async () => (await saved(worker))[0]!.sequence!.cues).toEqual([
      { type: 'stream', kind: 'websocket', steps: [{ do: 'receive', match: { contains: 'ping' }, reply: { base64: 'AAA=' } }, { do: 'close', code: 4001, reason: 'bye' }], end: 'close' },
      { type: 'stream', kind: 'eventsource', steps: [{ do: 'reconnect', ms: 250 }], end: 'never' },
    ]);
  });

  test('a step that does not fit the kind shows the loader error beside its row; errors show beside the field and in the summary; nothing is saved', async ({ context, worker, rig }) => {
    const ws = stream({ kind: 'websocket', format: undefined, steps: [{ do: 'receive', match: { regex: 'a+' } }, { do: 'wait', ms: 5 }, { do: 'send', text: 'x' }] });
    await open(context, worker, rig, [streamMock('s', '/api/s', ws)]);
    const p = await panelFor(context, worker, rig.url + '/');
    await openMock(p, 's');
    const e = editor(p);
    await e.getByRole('radio', { name: 'Fetch' }).check();
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(rows(p).nth(0)).toContainText('real and receive apply only to kind websocket');
    await expect(rows(p).nth(1)).not.toContainText('apply only');
    await expect(savedNote(p)).toHaveCount(0);
    expect((await saved(worker))[0]!.sequence!.cues[0]).toEqual(ws);
    await e.getByRole('radio', { name: 'WebSocket' }).check();
    // a bad regex, a negative wait, an empty match
    await rows(p).nth(0).getByLabel('Pattern (step 1)').fill('(');
    await rows(p).nth(1).getByLabel('Wait (ms) (step 2)').fill('-1');
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    const summary = e.getByRole('group', { name: 'These stop the save' });
    await expect(summary).toContainText('Cue 1, step 1 match regex');
    await expect(summary).toContainText('Cue 1, step 2 ms');
    await expect(rows(p).nth(0).getByLabel('Pattern (step 1)')).toHaveAttribute('aria-invalid', 'true');
    await expect(rows(p).nth(1).getByLabel('Wait (ms) (step 2)')).toHaveAttribute('aria-invalid', 'true');
    await rows(p).nth(0).getByLabel('Pattern (step 1)').fill('');
    await expect(rows(p).nth(0)).toContainText('Needs at least one of equals, contains, regex');
    expect((await saved(worker))[0]!.sequence!.cues[0]).toEqual(ws);
    await rows(p).nth(0).getByLabel('Pattern (step 1)').fill('a+');
    await rows(p).nth(1).getByLabel('Wait (ms) (step 2)').fill('5');
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(savedNote(p)).toBeVisible();
  });

  test('#267 AC-10: with no steps, the "ends at once" line shows only for an ending that ends the stream, and follows the choice at once', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [streamMock('s', '/api/s', stream({ kind: 'websocket', format: undefined, steps: [], end: 'never' }))]);
    const p = await panelFor(context, worker, rig.url + '/');
    await openMock(p, 's');
    const line = editor(p).getByText('No steps yet. The stream ends at once');
    const end = editor(p).getByLabel(/After the last step/);
    await expect(end.locator('option:checked')).toHaveText('Stay open');
    await expect(editor(p).getByRole('button', { name: 'Add step' })).toBeVisible();
    await expect(line).toHaveCount(0);
    await end.selectOption({ label: 'Close' });
    await expect(line).toBeVisible();
    await end.selectOption({ label: 'Stay open' });
    await expect(line).toHaveCount(0);
    await end.selectOption({ label: 'Fail' });
    await expect(line).toBeVisible();
  });

  test('an empty timeline says so; 200 steps stay usable: typing updates within 100 ms', async ({ context, worker, rig }) => {
    const many = Array.from({ length: 200 }, (_, i) => ({ do: 'send', text: `m${i}` }));
    await open(context, worker, rig, [streamMock('empty', '/api/e', stream({ steps: [] })), streamMock('many', '/api/m', stream({ steps: many }))]);
    const p = await panelFor(context, worker, rig.url + '/');
    await openMock(p, 'empty');
    await expect(editor(p).getByText('No steps yet. The stream ends at once')).toBeVisible();
    await expect(editor(p).getByRole('button', { name: 'Add step' })).toBeVisible();
    await expect(editor(p).getByRole('button', { name: 'Paste a recorded stream' })).toBeVisible();
    await p.getByRole('button', { name: 'Back to the list' }).click();
    await openMock(p, 'many');
    await expect(rows(p)).toHaveCount(200);
    const ms = await p.evaluate(async () => {
      const box = document.querySelector<HTMLTextAreaElement>('li.step[data-step="199"] textarea')!;
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      const times: number[] = [];
      for (const v of ['a', 'ab', 'abc']) {
        const t0 = performance.now();
        set.call(box, v);
        box.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => requestAnimationFrame(() => r(undefined)));
        times.push(performance.now() - t0);
        if (box.value !== v) throw new Error('value not kept');
      }
      return Math.max(...times);
    });
    expect(ms).toBeLessThan(100);
    await expect(unsaved(p)).toBeVisible();
  });
});

test.describe('AC-8: paste a recorded stream', () => {
  const SSE = 'event: token\ndata: {"t":"Hel"}\n\n: note\ndata: lo\n\n';
  test('replaces the timeline only after the button; counts the steps replaced; focus returns', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [streamMock('s', '/api/s', stream({ format: 'plain', steps: [{ do: 'send', text: 'x' }, { do: 'wait', ms: 5 }] }))]);
    const p = await panelFor(context, worker, rig.url + '/');
    await openMock(p, 's');
    const opener = editor(p).getByRole('button', { name: 'Paste a recorded stream' });
    await opener.click();
    const d = p.getByRole('dialog', { name: 'Paste a recorded stream' });
    await expect(d.getByLabel('Recorded stream')).toBeFocused();
    await d.getByLabel('Recorded stream').fill(SSE);
    await expect(d.getByText('2 steps found')).toBeVisible();
    await expect(d).toContainText('This replaces the 2 steps in the timeline.');
    // nothing changed yet
    await expect(rows(p)).toHaveCount(2);
    await p.keyboard.press('Escape');
    await expect(d).toHaveCount(0);
    await expect(opener).toBeFocused();
    await expect(rows(p)).toHaveCount(2);
    await expect(unsaved(p)).toBeHidden();
    await opener.click();
    await d.getByLabel('Recorded stream').fill(SSE);
    await d.getByRole('button', { name: 'Replace 2 steps' }).click();
    await expect(d).toHaveCount(0);
    await expect(opener).toBeFocused();
    await expect(rows(p)).toHaveCount(2);
    await expect(rows(p).nth(0).getByLabel('Message (step 1)')).toHaveValue('{"t":"Hel"}');
    await expect(rows(p).nth(0).getByLabel('Event (step 1)')).toHaveValue('token');
    await expect(editor(p).getByLabel('Format', { exact: true })).toHaveValue('sse');
  });

  test('text that is nothing readable says so and changes nothing', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [streamMock('s', '/api/s', stream({ kind: 'websocket', format: undefined }))]);
    const p = await panelFor(context, worker, rig.url + '/');
    await openMock(p, 's');
    await editor(p).getByRole('button', { name: 'Paste a recorded stream' }).click();
    const d = p.getByRole('dialog');
    await d.getByLabel('Recorded stream').fill('{ "request": { "method": "GET" }, "response": { "status": 200 } }');
    await expect(d.getByRole('alert')).toContainText('Could not read this as a stream');
    await expect(d.getByRole('button', { name: 'Replace steps' })).toBeDisabled();
    await d.getByLabel('Recorded stream').fill(JSON.stringify({ _webSocketMessages: [{ type: 'send', time: 1, opcode: 1, data: 'ping' }, { type: 'receive', time: 1.5, opcode: 1, data: 'pong' }] }));
    await expect(d.getByText('3 steps found')).toBeVisible();
    await d.getByRole('button', { name: 'Replace 1 step' }).click();
    await expect(rows(p)).toHaveCount(3);
    await expect(rows(p).nth(0).getByLabel('Step 1 type')).toHaveValue('receive');
    await expect(rows(p).nth(1).getByLabel('Wait (ms) (step 2)')).toHaveValue('500');
  });
});

test.describe('AC-9: Play again', () => {
  test('restarts the saved mock in this tab and reloads it; off with a reason while there are unsaved changes', async ({ context, worker, rig }) => {
    const seq = streamMock('s', '/api/seq', stream(), { type: 'response', status: 500 });
    const page = await open(context, worker, rig, [seq], '/one');
    const hit = () => page.evaluate(() => fetch('/api/seq').then((r) => r.headers.get('content-type') ?? String((r.status))));
    const p = await panelFor(context, worker, rig.url + '/one');
    await openMock(p, 's');
    const play = editor(p).getByRole('button', { name: 'Play again' });
    await expect(play).toBeEnabled();
    expect([await hit(), await hit()]).toEqual(['text/event-stream', '500']);
    await editor(p).getByLabel('Name', { exact: true }).fill('renamed');
    await expect(play).toBeDisabled();
    await expect(editor(p).getByText('Play again is off until you save your changes.')).toBeVisible();
    await expect(play).toHaveAccessibleDescription(/off until you save/);
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(play).toBeEnabled();
    const loaded = page.waitForEvent('load');
    await play.click();
    await loaded;
    expect(await hit()).toBe('text/event-stream'); // the counter started again
  });
  test('a new mock cannot play yet', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await panelFor(context, worker, rig.url + '/');
    await newStream(p);
    await expect(editor(p).getByRole('button', { name: 'Play again' })).toBeDisabled();
  });
});

test.describe('AC-10, AC-11, AC-12: a stream built in the form plays like the same JSON, and the log shows the steps', () => {
  test('fetch SSE and WebSocket made only in the form', async ({ context, worker, rig }) => {
    const typed = [
      streamMock('t-sse', '/api/typed', stream({ steps: [{ do: 'send', text: 'Hel', event: 'token' }, { do: 'wait', ms: 50 }, { do: 'send', text: 'lo' }] })),
      streamMock('t-ws', '/typed-ws', { type: 'stream', kind: 'websocket', steps: [{ do: 'send', text: 'hello' }, { do: 'receive', match: { equals: 'ping' }, reply: { text: 'pong' } }, { do: 'close', code: 4001 }], end: 'close' }),
    ];
    const page = await open(context, worker, rig, typed);
    const p = await panelFor(context, worker, rig.url + '/');
    // fetch SSE
    await newStream(p);
    let e = editor(p);
    await e.getByLabel('Name', { exact: true }).fill('form sse');
    await e.getByLabel('Address match').selectOption({ label: 'Contains' });
    await e.getByLabel('Address', { exact: true }).fill('/api/formed');
    await rows(p).nth(0).getByLabel('Message (step 1)').fill('Hel');
    await rows(p).nth(0).getByLabel('Event (step 1)').fill('token');
    const wait = await addStep(p, 'Wait');
    await wait.getByLabel('Wait (ms) (step 2)').fill('50');
    const second = await addStep(p);
    await second.getByLabel('Message (step 3)').fill('lo');
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(async () => (await saved(worker)).length).toBe(3);
    await p.getByRole('button', { name: 'Back to the list' }).click();
    // WebSocket
    await newStream(p);
    e = editor(p);
    await e.getByLabel('Name', { exact: true }).fill('form ws');
    await e.getByLabel('Address match').selectOption({ label: 'Contains' });
    await e.getByLabel('Address', { exact: true }).fill('/formed-ws');
    await e.getByRole('radio', { name: 'WebSocket' }).check();
    await rows(p).nth(0).getByLabel('Message (step 1)').fill('hello');
    const rx = await addStep(p, 'Receive');
    await rx.getByLabel('Pattern (step 2)').fill('ping');
    await rx.getByLabel('Reply (optional) (step 2)').fill('pong');
    const close = await addStep(p, 'Close');
    await close.getByLabel('Code (step 3)').fill('4001');
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(async () => (await saved(worker)).length).toBe(4);
    // what is saved is what the JSON says
    const all = await saved(worker);
    expect(all[2]!.sequence!.cues).toEqual([stream({ steps: [{ do: 'send', text: 'Hel', event: 'token' }, { do: 'wait', ms: 50 }, { do: 'send', text: 'lo' }] })]);
    expect(all[3]!.sequence!.cues).toEqual([{ type: 'stream', kind: 'websocket', steps: [{ do: 'send', text: 'hello' }, { do: 'receive', match: { equals: 'ping' }, reply: { text: 'pong' } }, { do: 'close', code: 4001 }], end: 'close' }]);
    // the page sees the same from either
    const chunks = (path: string) =>
      page.evaluate(async (u) => {
        const r = await fetch(u);
        const out: string[] = [];
        const reader = r.body!.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return out;
          out.push(new TextDecoder().decode(value));
        }
      }, rig.url + path);
    const ws = (path: string) =>
      page.evaluate(
        (url) =>
          new Promise<string[]>((resolve) => {
            const seen: string[] = [];
            const s = new WebSocket(url);
            s.onopen = () => seen.push('open');
            s.onmessage = (ev) => {
              seen.push(`message:${ev.data}`);
              if (ev.data === 'hello') s.send('ping');
            };
            s.onclose = (ev) => (seen.push(`close:${ev.code}`), resolve(seen));
          }),
        rig.url.replace('http', 'ws') + path,
      );
    const want = ['event: token\ndata: Hel\n\n', 'data: lo\n\n'];
    expect(await chunks('/api/typed')).toEqual(want);
    expect(await chunks('/api/formed')).toEqual(want);
    const wantWs = ['open', 'message:hello', 'message:pong', 'close:4001'];
    expect(await ws('/typed-ws')).toEqual(wantWs);
    expect(await ws('/formed-ws')).toEqual(wantWs);
    // the log: steps in play order, never the data
    await p.getByRole('button', { name: 'Back to the list' }).click();
    await p.getByRole('tab', { name: 'Log' }).click();
    const notes = p.getByRole('list', { name: 'Steps played' });
    await expect(notes).toHaveCount(4);
    await expect(notes.nth(0)).toHaveText('Step 1: sendStep 2: received a matchStep 3: close 4001Ended: close');
    await expect(notes.nth(1)).toHaveText('Step 1: sendStep 2: received a matchStep 3: close 4001Ended: close');
    await expect(notes.nth(2)).toHaveText('Step 1: sendStep 3: sendEnded: close');
    await expect(notes.nth(3)).toHaveText('Step 1: sendStep 3: sendEnded: close');
    await expect(notes.first()).toHaveAttribute('aria-live', 'polite');
    await expect(p.getByText('pong')).toHaveCount(0);
    await expect(p.getByText('Hel', { exact: true })).toHaveCount(0);
  });
});

// --- AC-14 ---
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

test.describe('AC-14: accessible, keyboard, narrow', () => {
  const ws = { type: 'stream', kind: 'websocket', real: true, steps: [{ do: 'send', text: 'hi' }, { do: 'receive', match: { regex: 'a+' }, reply: { text: 'r' } }, { do: 'wait', ms: 5 }, { do: 'close', code: 4001, reason: 'bye' }, { do: 'error' }], end: 'error' };
  const es = { type: 'stream', kind: 'eventsource', steps: [{ do: 'send', text: 'x', event: 'e', id: '1', retry: 5 }, { do: 'reconnect', ms: 5 }], end: 'never' };

  test('axe finds nothing in the stream form, the paste dialog or the log notes, light and dark; no sideways scroll at 320 px', async ({ context, worker, rig }) => {
    await context.addInitScript({ content: AXE });
    const page = await open(context, worker, rig, [streamMock('a', '/api/a', stream({ headers: { a: 'b' } })), streamMock('s', '/api/s', ws, es)]);
    await page.evaluate((b) => fetch(`${b}/api/a`).then((r) => r.text()), rig.url);
    const p = await panelFor(context, worker, rig.url + '/');
    await openMock(p, 'a');
    await both(p, 'fetch stream form');
    await p.getByRole('button', { name: 'Back to the list' }).click();
    await openMock(p, 's');
    await both(p, 'stream form');
    await p.setViewportSize({ width: 320, height: 800 });
    const over = () =>
      p.evaluate(() => ({
        page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        cut: [...document.querySelectorAll('button, h2, h3, h4, p, label, input, select, textarea, .chip, li.step')].filter((e) => e.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5).map((e) => `${e.tagName}.${e.className}#${e.id} ${(e.textContent ?? '').slice(0, 30)}`),
      }));
    expect(await over()).toEqual({ page: 0, cut: [] });
    await p.setViewportSize({ width: 400, height: 800 });
    // errors beside rows
    await rows(p).nth(0).getByLabel('Message (step 1)').fill('x');
    await editor(p).getByLabel('Address', { exact: true }).fill('');
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await both(p, 'stream form with errors');
    await editor(p).getByRole('button', { name: 'Paste a recorded stream' }).first().click();
    const d = p.getByRole('dialog');
    await both(p, 'paste dialog empty');
    await d.getByLabel('Recorded stream').fill('data: a\n\ndata: b\n');
    await both(p, 'paste dialog found');
    await d.getByLabel('Recorded stream').fill('{"request":{},"response":{}}');
    await both(p, 'paste dialog bad');
    await p.setViewportSize({ width: 320, height: 800 });
    expect(await over()).toEqual({ page: 0, cut: [] });
    await p.setViewportSize({ width: 400, height: 800 });
    await p.keyboard.press('Escape');
    await p.getByRole('button', { name: 'Back to the list' }).click();
    await p.getByRole('button', { name: 'Discard' }).click();
    await p.getByRole('tab', { name: 'Log' }).click();
    await expect(p.getByRole('list', { name: 'Steps played' })).toBeVisible();
    await both(p, 'log notes');
    await p.setViewportSize({ width: 320, height: 800 });
    expect(await over()).toEqual({ page: 0, cut: [] });
  });

  test('the timeline works by keyboard alone', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [streamMock('s', '/api/s', stream({ steps: [{ do: 'send', text: 'a' }, { do: 'send', text: 'b' }, { do: 'send', text: 'c' }] }))]);
    const p = await panelFor(context, worker, rig.url + '/');
    await openMock(p, 's');
    await rows(p).nth(1).getByLabel('Step 2 type').focus();
    await p.keyboard.press('Tab');
    await expect(rows(p).nth(1).getByRole('button', { name: 'Move step 2 up' })).toBeFocused();
    await p.keyboard.press('Enter');
    await expect(rows(p).nth(0).getByLabel('Message (step 1)')).toHaveValue('b');
    await expect(rows(p).nth(0).getByRole('button', { name: 'Move step 1 down' })).toBeFocused();
    await p.keyboard.press('Tab');
    await p.keyboard.press('Tab');
    await expect(rows(p).nth(0).getByRole('button', { name: 'Delete step 1' })).toBeFocused();
    await p.keyboard.press('Space');
    await expect(rows(p)).toHaveCount(2);
    await expect(rows(p).nth(0).getByLabel('Step 1 type')).toBeFocused();
    await rows(p).nth(0).getByLabel('Step 1 type').selectOption('wait');
    await expect(rows(p).nth(0).getByLabel('Wait (ms) (step 1)')).toBeVisible();
  });
});

test('#259 AC-3: later clicks of the paste dialog buttons press nothing in the timeline', async ({ context, worker, rig }) => {
  await open(context, worker, rig, [streamMock('s', '/api/s', stream({ format: 'plain', steps: [{ do: 'send', text: 'x' }, { do: 'wait', ms: 5 }] }))]);
  const p = await panelFor(context, worker, rig.url + '/');
  await openMock(p, 's');
  const opener = editor(p).getByRole('button', { name: 'Paste a recorded stream' });
  const d = p.getByRole('dialog', { name: 'Paste a recorded stream' });
  const add = editor(p).getByRole('button', { name: 'Add step' });
  await opener.click();
  await tripleOver(p, d.getByRole('button', { name: 'Cancel' }), add);
  await expect(d).toHaveCount(0);
  await expect(rows(p)).toHaveCount(2);
  await expect(opener).toBeFocused();
  await opener.click();
  await d.getByLabel('Recorded stream').fill('data: one\n\ndata: two\n\ndata: three\n\n');
  await tripleOver(p, d.getByRole('button', { name: 'Replace 2 steps' }), add);
  await expect(d).toHaveCount(0);
  await expect(rows(p)).toHaveCount(3);
  await expect(opener).toBeFocused();
});
