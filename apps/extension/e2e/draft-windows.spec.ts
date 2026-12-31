import type { BrowserContext, Worker } from '@playwright/test';
import { text } from '../shared/text/text';
import { expect, stored, type Page } from './fixtures';
import { base, tabOf } from './layout';
import { cue, mock, open, reply, test, type Rig } from './rig';
import { savedNote, unsaved } from './ui';

// #282: each browser window keeps its own unsaved mock. The panel is a tab inside each window. Needs no lab.

const editor = (p: Page) => p.getByRole('region', { name: 'Mock editor' });
const nameBox = (p: Page) => editor(p).getByLabel(text.common.name, { exact: true });
const save = (p: Page) => editor(p).locator('.bar:not(.check-foot)').getByRole('button', { name: 'Save', exact: true }).click();
const back = (p: Page) => editor(p).getByRole('button', { name: 'Back to the list' }).click();
const openMock = (p: Page, id: string) => p.getByRole('button', { name: `Open ${id}` }).click();
const listed = (p: Page, name = 'a') => expect(p.getByRole('button', { name: `Open ${name}` })).toBeVisible();
/** Every kept draft: key -> the name typed in it. */
const drafts = (worker: Worker) =>
  worker.evaluate(async () =>
    Object.fromEntries(Object.entries(await chrome.storage.session.get(null)).flatMap(([k, v]) => (k.startsWith('stubstage:draft') ? [[k, (v as { mock: { name: string } }).mock.name]] : []))),
  );
const key = (id: number) => `stubstage:draft:${id}`;
const names = async (worker: Worker) => ((await stored(worker)) as { mocks: { name: string }[] }).mocks.map((m) => m.name);

/** A browser window with a web page, so it stays open while its panel is closed. */
const newWindow = (worker: Worker, rig: Rig) => worker.evaluate(async (url) => (await chrome.windows.create({ url, focused: true }))!.id!, `${rig.url}/`);
/** The panel of a window, as a tab in it. */
async function panelIn(context: BrowserContext, worker: Worker, rig: Rig, win: number): Promise<Page> {
  const url = `${base(worker)}sidepanel.html?tab=${await tabOf(worker, `${rig.url}/`)}&w=${win}`;
  const made = context.waitForEvent('page', (p) => p.url() === url);
  await worker.evaluate(([windowId, u]) => chrome.tabs.create({ windowId: windowId as number, url: u as string }), [win, url] as const);
  const page = await made;
  await expect(page.getByRole('switch')).toBeVisible();
  return page;
}
async function reopen(context: BrowserContext, worker: Worker, rig: Rig, win: number, p: Page) {
  await p.waitForTimeout(300);
  await p.close();
  return panelIn(context, worker, rig, win);
}
async function setup(context: BrowserContext, worker: Worker, rig: Rig) {
  await open(context, worker, rig, [mock('a', '/api/a', cue(reply())), mock('b', '/api/b', cue(reply()))]);
}
/** A window whose panel holds an unsaved name in this mock. */
async function changed(context: BrowserContext, worker: Worker, rig: Rig, id: string, name: string) {
  const win = await newWindow(worker, rig);
  const p = await panelIn(context, worker, rig, win);
  await openMock(p, id);
  await nameBox(p).fill(name);
  await expect.poll(async () => (await drafts(worker))[key(win)]).toBe(name);
  return { win, p };
}
const shows = async (p: Page, name: string) => {
  await expect(nameBox(p)).toHaveValue(name);
  await expect(unsaved(p)).toBeVisible();
};

test('#282 AC-1 AC-4: another window shows the list, and opening and leaving a mock there keeps the change', async ({ context, worker, rig }) => {
  await setup(context, worker, rig);
  const a = await changed(context, worker, rig, 'a', 'mine');
  const winB = await newWindow(worker, rig);
  const b = await panelIn(context, worker, rig, winB);
  await listed(b);
  await expect(editor(b)).toHaveCount(0);
  await openMock(b, 'b');
  await b.waitForTimeout(300);
  expect(await drafts(worker)).toEqual({ [key(a.win)]: 'mine' });
  a.p = await reopen(context, worker, rig, a.win, a.p);
  await shows(a.p, 'mine');
  await back(b);
  await b.waitForTimeout(300);
  expect(await drafts(worker)).toEqual({ [key(a.win)]: 'mine' });
  a.p = await reopen(context, worker, rig, a.win, a.p);
  await shows(a.p, 'mine');
});

test('#282 AC-2 AC-3 AC-10: each window shows its own; Discard and Save in one leave the other', async ({ context, worker, rig }) => {
  await setup(context, worker, rig);
  const a = await changed(context, worker, rig, 'a', 'mine a');
  const b = await changed(context, worker, rig, 'b', 'mine b');
  a.p = await reopen(context, worker, rig, a.win, a.p);
  b.p = await reopen(context, worker, rig, b.win, b.p);
  await shows(a.p, 'mine a');
  await shows(b.p, 'mine b');
  await back(b.p);
  await b.p.getByRole('dialog').getByRole('button', { name: 'Discard' }).click();
  await listed(b.p);
  await expect.poll(() => drafts(worker)).toEqual({ [key(a.win)]: 'mine a' });
  await openMock(b.p, 'b');
  await nameBox(b.p).fill('saved b');
  await save(b.p);
  await expect(savedNote(b.p)).toBeVisible();
  await expect.poll(() => drafts(worker)).toEqual({ [key(a.win)]: 'mine a' });
  a.p = await reopen(context, worker, rig, a.win, a.p);
  await shows(a.p, 'mine a');
  await save(a.p);
  await expect.poll(() => drafts(worker)).toEqual({});
});

for (const end of ['Save', 'Discard'] as const) {
  test(`#282 AC-5 AC-10: a closed window's change moves to the next panel opened, and after ${end} does not come back`, async ({ context, worker, rig }) => {
    await setup(context, worker, rig);
    const winB = await newWindow(worker, rig);
    const a = await changed(context, worker, rig, 'a', 'mine');
    await worker.evaluate((id) => chrome.windows.remove(id), a.win);
    let b = await panelIn(context, worker, rig, winB);
    await shows(b, 'mine');
    await expect.poll(() => drafts(worker)).toEqual({ [key(winB)]: 'mine' });
    b = await reopen(context, worker, rig, winB, b);
    await shows(b, 'mine');
    if (end === 'Save') {
      await save(b);
      await expect(savedNote(b)).toBeVisible();
    } else {
      await back(b);
      await b.getByRole('dialog').getByRole('button', { name: 'Discard' }).click();
      await listed(b);
    }
    await expect.poll(() => drafts(worker)).toEqual({});
    b = await reopen(context, worker, rig, winB, b);
    await listed(b, end === 'Save' ? 'mine' : 'a');
    await expect(editor(b)).toHaveCount(0);
  });
}

test("#282 AC-6: an own change comes first; the closed window's is shown at a later opening", async ({ context, worker, rig }) => {
  await setup(context, worker, rig);
  const a = await changed(context, worker, rig, 'a', 'mine a');
  const b = await changed(context, worker, rig, 'b', 'mine b');
  await worker.evaluate((id) => chrome.windows.remove(id), a.win);
  b.p = await reopen(context, worker, rig, b.win, b.p);
  await shows(b.p, 'mine b');
  expect(await drafts(worker)).toEqual({ [key(a.win)]: 'mine a', [key(b.win)]: 'mine b' });
  const winC = await newWindow(worker, rig);
  const c = await panelIn(context, worker, rig, winC);
  await shows(c, 'mine a');
  await expect.poll(() => drafts(worker)).toEqual({ [key(winC)]: 'mine a', [key(b.win)]: 'mine b' });
});

test('#282 AC-8: A saves the mock B changed: B says so, keeps its change and cannot overwrite', async ({ context, worker, rig }) => {
  await setup(context, worker, rig);
  const a = await changed(context, worker, rig, 'a', 'from A');
  const b = await changed(context, worker, rig, 'a', 'from B');
  await save(a.p);
  await expect(savedNote(a.p)).toBeVisible();
  await b.p.bringToFront();
  await expect(editor(b.p)).toContainText('This mock changed elsewhere');
  await shows(b.p, 'from B');
  const own = editor(b.p).locator('.bar:not(.check-foot)').getByRole('button', { name: 'Save', exact: true });
  if ((await own.count()) && (await own.isEnabled())) await own.click();
  await b.p.waitForTimeout(500);
  expect(await names(worker)).toEqual(['from A', 'b']);
});
