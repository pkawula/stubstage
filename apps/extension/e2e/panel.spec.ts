import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { BrowserContext } from '@playwright/test';
import { expect, file, seed, stored, type Page, type Worker } from './fixtures';
import { cue, mock, open, reply, test } from './rig';
import { clickAs, watchWrites } from './series';
import { LOG_MENU, more, openMore, pick } from './ui';

// gh-13-14 run B: the side panel frame, mock list, scenes and files, in a real browser (AC-9 to AC-15, AC-23, AC-24).
// The panel is an extension page opened as a tab: the test build lets the address name the tab (`?tab=`) or the window (`?window=`) it follows.
const require = createRequire(import.meta.url);
const AXE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const base = (worker: Worker) => worker.url().replace(/[^/]*$/, 'sidepanel.html');
const tabOf = (worker: Worker, url: string) => worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))!.id!, url);
const windowOf = (worker: Worker, tab: number) => worker.evaluate(async (t) => (await chrome.tabs.get(t)).windowId, tab);

async function panel(context: BrowserContext, worker: Worker, query: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`${base(worker)}?${query}`);
  return page;
}
const panelFor = async (context: BrowserContext, worker: Worker, url: string) => panel(context, worker, `tab=${await tabOf(worker, url)}`);
const tab = (page: Page, name: string) => page.getByRole('tab', { name });
const data = (worker: Worker) => stored(worker) as Promise<{ mocks: { id: string; name: string; enabled: boolean; sceneId?: string }[]; scenes: { id: string; name: string; enabled: boolean }[] }>;
const ids = async (worker: Worker) => (await data(worker)).mocks.map((m) => m.id);

/** A window with one tab (a test page is a tab of the default window; this makes another one). */
async function windowWith(context: BrowserContext, worker: Worker, url: string) {
  const made = context.waitForEvent('page');
  const id = await worker.evaluate(async (u) => (await chrome.windows.create({ url: u, focused: true }))!.id!, url);
  const page = await made;
  await page.waitForLoadState();
  return { id, page, tab: await tabOf(worker, url) };
}

/** Saves the data, then opens a page of the allowed site. */
async function visit(context: BrowserContext, worker: Worker, rig: { url: string }, data: unknown): Promise<Page> {
  await seed(worker, data);
  const page = await context.newPage();
  await page.goto(rig.url + '/');
  return page;
}

const m = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: id,
  enabled: true,
  match: { methods: ['GET'], url: { type: 'exact', value: `/api/${id}` } },
  sequence: { pick: 'order', cues: [{ type: 'response', status: 200 }] },
  ...over,
});
const two = (id: string, over: Record<string, unknown> = {}) =>
  m(id, { sequence: { pick: 'order', cues: [{ type: 'response', status: 200 }, { type: 'response', status: 500 }] }, ...over });

test.describe('AC-9: the header', () => {
  test('shows the site and its switch; the switch changes the off list; follows the off list live', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a')]);
    const p = await panelFor(context, worker, rig.url + '/');
    const on = p.getByRole('switch', { name: 'Mocking is on for 127.0.0.1' });
    await expect(on).toBeVisible();
    await expect(p.getByText('127.0.0.1', { exact: true })).toBeVisible();
    await on.click();
    await expect(p.getByRole('switch', { name: 'Mocking is off for 127.0.0.1' })).toBeVisible();
    expect(await worker.evaluate(async () => (await chrome.storage.local.get('stubstage:off'))['stubstage:off'])).toEqual(['http://127.0.0.1/*']);
    // changed elsewhere (the popup, another panel): within 1 second
    await worker.evaluate(() => chrome.storage.local.set({ 'stubstage:off': [] }));
    await expect(p.getByRole('switch', { name: 'Mocking is on for 127.0.0.1' })).toBeVisible({ timeout: 1000 });
    await expect(p.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
  });

  test('follows the user: tab change, another page, other windows each with their own tab, within 1 second', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a')]);
    const first = await tabOf(worker, rig.url + '/');
    const win = await windowOf(worker, first);
    const other = await worker.evaluate(async ([w, u]) => (await chrome.tabs.create({ windowId: w as number, url: u as string, active: false })).id!, [win, rig.two + '/'] as const);
    await expect.poll(() => worker.evaluate(async (t) => (await chrome.tabs.get(t)).status, other)).toBe('complete');
    await worker.evaluate((t) => chrome.tabs.update(t, { active: true }), first);
    const viewer = await windowWith(context, worker, `${base(worker)}?window=${win}`);
    const p = viewer.page;
    await expect(p.getByText('127.0.0.1', { exact: true })).toBeVisible();
    // the user changes tab
    await worker.evaluate((t) => chrome.tabs.update(t, { active: true }), other);
    await expect(p.getByText('two.localhost', { exact: true })).toBeVisible({ timeout: 1000 });
    // goes to another page of another site (not allowed: Chrome hides the address)
    await worker.evaluate(([t, u]) => chrome.tabs.update(t as number, { url: u as string }), [other, rig.other + '/x'] as const);
    await expect(p.getByText('Click the Stubstage icon to use this page')).toBeVisible({ timeout: 2000 });
    await worker.evaluate(([t, u]) => chrome.tabs.update(t as number, { url: u as string }), [other, rig.url + '/y'] as const);
    await expect(p.getByText('127.0.0.1', { exact: true })).toBeVisible({ timeout: 2000 });
    // another window with its own tab: a second panel follows that window, the first one does not move
    const second = await windowWith(context, worker, rig.two + '/z');
    const q = (await windowWith(context, worker, `${base(worker)}?window=${second.id}`)).page;
    await expect(q.getByText('two.localhost', { exact: true })).toBeVisible();
    await expect(p.getByText('127.0.0.1', { exact: true })).toBeVisible();
    await worker.evaluate((t) => chrome.tabs.update(t, { active: true }), first);
    await expect(p.getByText('127.0.0.1', { exact: true })).toBeVisible();
    await expect(q.getByText('two.localhost', { exact: true })).toBeVisible();
  });

  test('a site that is not allowed, a page that cannot be used, and a hidden address each say so', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a')]);
    const t = await tabOf(worker, rig.url + '/');
    const ask = await panel(context, worker, `tab=${t}&url=${encodeURIComponent('http://not-allowed.test/')}`);
    await expect(ask.getByText('not-allowed.test', { exact: true })).toBeVisible();
    await expect(ask.getByRole('button', { name: 'Turn on and reload: not-allowed.test' })).toHaveText('Turn on and reload');
    await expect(ask.getByRole('switch')).toHaveCount(0);
    const none = await panel(context, worker, `tab=${t}&url=${encodeURIComponent('chrome://extensions/')}`);
    await expect(none.getByText('Stubstage cannot run on this page')).toBeVisible();
    await expect(none.getByRole('switch')).toHaveCount(0);
    // a real tab of a site that is not allowed: Chrome does not tell the panel its address
    const before = await worker.evaluate(async () => (await chrome.tabs.query({})).map((x) => x.id!));
    const hidden = await context.newPage();
    await hidden.goto(rig.other + '/');
    const id = await worker.evaluate(async (known) => (await chrome.tabs.query({})).find((x) => !known.includes(x.id!))!.id!, before);
    expect(await worker.evaluate(async (i) => (await chrome.tabs.get(i)).url, id)).toBeUndefined();
    const viaId = await panel(context, worker, `tab=${id}`);
    await expect(viaId.getByText('Click the Stubstage icon to use this page')).toBeVisible();
  });

  test('the list and the log of the panel come from the tab it follows', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a')]);
    const p = await panelFor(context, worker, rig.url + '/');
    await expect(tab(p, 'Mocks')).toHaveAttribute('aria-selected', 'true');
    // #34: the AI tab is on.
    await expect(p.getByRole('tab')).toHaveText(['Mocks', 'Log', 'Import', 'AI']);
    await expect(p.getByText(/Record page|Send it elsewhere|Change headers/)).toHaveCount(0);
  });
});

test.describe('AC-10 and AC-11: the mock list', () => {
  const scenes = [{ id: 's1', name: 'Checkout fails', enabled: true }, { id: 's2', name: 'Chat', enabled: false }];
  const list = [
    m('Order status', { sceneId: 's1', match: { methods: ['GET'], url: { type: 'exact', value: '/api/orders/:id' } }, sequence: { pick: 'order', cues: [1, 2, 3, 4].map((status) => ({ type: 'response', status: 200 + status })) } }),
    m('Card declined', { sceneId: 's1', match: { methods: ['POST'], url: { type: 'exact', value: '/api/payment' } }, sequence: { pick: 'order', cues: [{ type: 'response', status: 402 }] } }),
    m('Empty cart', { enabled: false, match: { url: { type: 'contains', value: '/api/cart' } } }),
    m('Reply stops', { sceneId: 's2', sequence: { pick: 'order', cues: [{ type: 'stream', kind: 'websocket', steps: [], end: 'close' }] } }),
    m('Slow one', { match: { methods: ['GET', 'PUT'], url: { type: 'exact', value: '/api/slow' } }, sequence: { pick: 'order', cues: [{ type: 'real' }] } }),
  ];

  test('lists all mocks in scene groups then No scene with name, method, address, box and chip; shows changes made elsewhere within 1 second', async ({ context, worker, rig }) => {
    await visit(context, worker, rig, file(list, scenes));
    const p = await panelFor(context, worker, rig.url + '/');
    await expect(p.getByRole('heading', { level: 3 })).toHaveText(['Checkout fails', 'Chat', 'No scene']);
    const row = (name: string) => p.getByRole('listitem').filter({ has: p.getByText(name, { exact: true }) }).first();
    await expect(row('Order status')).toContainText('GET /api/orders/:id');
    await expect(row('Order status')).toContainText('4 cues');
    await expect(row('Card declined')).toContainText('POST /api/payment');
    await expect(row('Card declined')).toContainText('402');
    await expect(row('Empty cart')).toContainText('Any method /api/cart');
    await expect(row('Empty cart')).toContainText('200');
    await expect(row('Slow one')).toContainText('GET, PUT /api/slow');
    await expect(row('Slow one')).toContainText('Real server');
    await expect(p.getByRole('checkbox', { name: 'Use Order status' })).toBeChecked();
    await expect(p.getByRole('checkbox', { name: 'Use Empty cart' })).not.toBeChecked();
    await expect(p.getByText('Earlier mocks win')).toBeVisible();
    await expect(p.getByText(/^#\d/)).toHaveCount(0); // the list is in the order the mocks answer: no numbers to read
    // another page (or the worker) changes the data
    await seed(worker, file([...list, m('New one')], scenes));
    await expect(p.getByText('New one', { exact: true })).toBeVisible({ timeout: 1000 });
    await seed(worker, file(list.slice(1), scenes));
    await expect(p.getByText('Order status', { exact: true })).toHaveCount(0, { timeout: 1000 });
  });

  test('switch, copy, delete (asks first, focus returns), move within the group; no Not supported yet chip; Scene is off', async ({ context, worker, rig }) => {
    await visit(context, worker, rig, file(list, scenes));
    const p = await panelFor(context, worker, rig.url + '/');
    await expect(p.getByText('Order status', { exact: true })).toBeVisible();
    await expect(p.getByText('Not supported yet')).toHaveCount(0); // every stream kind plays now
    await expect(p.getByText('Scene is off')).toHaveCount(1); // Reply stops is on in a scene that is off
    // switch
    await p.getByRole('checkbox', { name: 'Use Empty cart' }).click();
    await expect.poll(async () => (await data(worker)).mocks.find((x) => x.id === 'Empty cart')!.enabled).toBe(true);
    await p.getByRole('checkbox', { name: 'Use Empty cart' }).click();
    await expect.poll(async () => (await data(worker)).mocks.find((x) => x.id === 'Empty cart')!.enabled).toBe(false);
    // copy: a new mock right after the original, same scene
    await pick(p, 'More for Card declined', 'Copy');
    await expect.poll(async () => (await data(worker)).mocks.map((x) => x.name)).toEqual(['Order status', 'Card declined', 'Card declined (copy)', 'Empty cart', 'Reply stops', 'Slow one']);
    expect((await data(worker)).mocks[2]!.sceneId).toBe('s1');
    // move inside the group: down twice goes to the end of the group, up twice comes back
    await pick(p, 'More for Order status', 'Move down');
    await expect.poll(async () => (await data(worker)).mocks.slice(0, 3).map((x) => x.name)).toEqual(['Card declined', 'Order status', 'Card declined (copy)']);
    await pick(p, 'More for Order status', 'Move down');
    await expect.poll(async () => (await data(worker)).mocks.slice(0, 3).map((x) => x.name)).toEqual(['Card declined', 'Card declined (copy)', 'Order status']);
    await openMore(p, 'More for Order status');
    await expect(p.getByRole('menuitem', { name: 'Move down' })).toBeDisabled();
    await p.keyboard.press('Escape');
    await expect(more(p, 'More for Order status')).toBeFocused();
    await pick(p, 'More for Order status', 'Move up');
    await pick(p, 'More for Order status', 'Move up');
    await expect.poll(async () => (await data(worker)).mocks[0]!.name).toBe('Order status');
    await openMore(p, 'More for Order status');
    await expect(p.getByRole('menuitem', { name: 'Move up' })).toBeDisabled();
    await p.keyboard.press('Escape');
    // delete asks first: "Keep it" and Escape keep it and give focus back
    const del = more(p, 'More for Slow one');
    const ask = () => pick(p, 'More for Slow one', 'Delete');
    await ask();
    const dialog = p.getByRole('dialog', { name: 'Delete “Slow one”?' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Keep it' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(del).toBeFocused();
    await ask();
    await p.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(del).toBeFocused();
    expect(await ids(worker)).toContain('Slow one');
    await ask();
    await dialog.getByRole('button', { name: 'Delete mock' }).click();
    await expect.poll(() => ids(worker)).not.toContain('Slow one');
    await expect(p.getByText('Slow one', { exact: true })).toHaveCount(0);
    await expect(p.getByRole('status').filter({ hasText: 'Deleted “Slow one”' })).toBeVisible();
    await expect(p.getByRole('button', { name: 'Open Empty cart' })).toBeFocused(); // the row next to it, not the top of the page
  });
});

test.describe('AC-12: scenes', () => {
  test('add, rename, switch, move and delete (asks first, mocks stay); keyboard works', async ({ context, worker, rig }) => {
    await visit(context, worker, rig, file([m('a', { sceneId: 's1' }), m('b')], [{ id: 's1', name: 'One', enabled: true }]));
    const p = await panelFor(context, worker, rig.url + '/');
    await expect(p.getByRole('heading', { level: 3 })).toHaveText(['One', 'No scene']);
    // add
    await p.getByRole('button', { name: 'Add scene' }).click();
    await expect(p.getByLabel('New scene name')).toBeFocused();
    await p.keyboard.type('Two');
    await p.keyboard.press('Enter');
    await expect.poll(async () => (await data(worker)).scenes.map((s) => s.name)).toEqual(['One', 'Two']);
    await expect(p.getByRole('heading', { level: 3 })).toHaveText(['One', 'Two', 'No scene']);
    await expect(p.getByText('No mocks in this scene')).toBeVisible();
    // rename
    await pick(p, 'More for scene Two', 'Rename');
    await p.getByLabel('Scene name').fill('Second');
    await p.getByRole('button', { name: 'Save' }).click();
    await expect.poll(async () => (await data(worker)).scenes.map((s) => s.name)).toEqual(['One', 'Second']);
    // switch off: its on mocks are marked
    await p.getByRole('switch', { name: 'Scene One on' }).click();
    await expect.poll(async () => (await data(worker)).scenes[0]!.enabled).toBe(false);
    await expect(p.getByText('Scene is off')).toBeVisible();
    await p.getByRole('switch', { name: 'Scene One on' }).click();
    await expect(p.getByText('Scene is off')).toHaveCount(0);
    // move
    await pick(p, 'More for scene Second', 'Move up');
    await expect.poll(async () => (await data(worker)).scenes.map((s) => s.name)).toEqual(['Second', 'One']);
    await expect(p.getByRole('heading', { level: 3 })).toHaveText(['Second', 'One', 'No scene']);
    // delete: asks first; the mocks stay
    await pick(p, 'More for scene One', 'Delete');
    await p.getByRole('dialog').getByRole('button', { name: 'Keep it' }).click();
    expect((await data(worker)).scenes).toHaveLength(2);
    await pick(p, 'More for scene One', 'Delete');
    await p.getByRole('dialog').getByRole('button', { name: 'Delete scene' }).click();
    await expect.poll(async () => (await data(worker)).scenes.map((s) => s.name)).toEqual(['Second']);
    const after = await data(worker);
    expect(after.mocks.map((x) => [x.id, x.sceneId])).toEqual([['a', undefined], ['b', undefined]]);
    await expect(p.getByRole('heading', { level: 3 })).toHaveText(['Second', 'No scene']);
  });
});

test.describe('#265: a scene name saves once', () => {
  const forms = [
    { form: 'Add scene', ac: 'AC-1', field: 'New scene name', submit: 'Add', names: ['One', 'Two'] },
    { form: 'Rename', ac: 'AC-2', field: 'Scene name', submit: 'Save', names: ['Two'] },
  ] as const;
  type Form = (typeof forms)[number];
  async function typed(context: BrowserContext, worker: Worker, rig: { url: string }, { form, field }: Form) {
    await visit(context, worker, rig, file([m('a', { sceneId: 's1' })], [{ id: 's1', name: 'One', enabled: true }]));
    const p = await panelFor(context, worker, rig.url + '/');
    if (form === 'Rename') await pick(p, 'More for scene One', 'Rename');
    else await p.getByRole('button', { name: 'Add scene' }).click();
    await p.getByLabel(field, { exact: true }).fill('Two');
    return p;
  }
  const sceneNames = async (worker: Worker) => (await data(worker)).scenes.map((s) => s.name);
  /** The form closed, the name is stored once, and nothing wrote again or failed after it. */
  async function savedOnce(p: Page, worker: Worker, { field, names }: Form, writes: { count(): Promise<number> }) {
    await expect(p.getByLabel(field, { exact: true })).toHaveCount(0);
    await expect.poll(() => sceneNames(worker)).toEqual(names);
    await p.waitForTimeout(300); // a second write would follow the first at once
    expect(await writes.count()).toBe(1);
    expect(await sceneNames(worker)).toEqual(names);
    await expect(p.getByText('Not saved')).toHaveCount(0);
  }

  for (const f of forms) {
    test(`#265 ${f.ac}: ${f.form}: Enter again while the save runs writes once`, async ({ context, worker, rig }) => {
      const p = await typed(context, worker, rig, f);
      const writes = await watchWrites(p, 'stubstage:data', true);
      await p.keyboard.press('Enter');
      await expect.poll(writes.count).toBe(1);
      await p.keyboard.press('Enter');
      await writes.release();
      await savedOnce(p, worker, f, writes);
    });

    test(`#265 AC-3: ${f.form}: a double click on ${f.submit} writes once`, async ({ context, worker, rig }) => {
      const p = await typed(context, worker, rig, f);
      const writes = await watchWrites(p, 'stubstage:data', true);
      await p.getByRole('button', { name: f.submit, exact: true }).dblclick();
      await expect.poll(writes.count).toBe(1);
      await writes.release();
      await savedOnce(p, worker, f, writes);
    });

    test(`#265 AC-3: ${f.form}: the second click of a series presses nothing that shows after the form closed`, async ({ context, worker, rig }) => {
      const p = await typed(context, worker, rig, f);
      const writes = await watchWrites(p, 'stubstage:data');
      await clickAs(p, p.getByRole('button', { name: f.submit, exact: true }), 1);
      await expect(p.getByLabel(f.field, { exact: true })).toHaveCount(0);
      // Add: the button that opens the form again. Rename: the scene switch.
      await clickAs(p, f.form === 'Rename' ? p.getByRole('switch', { name: 'Scene Two on' }) : p.getByRole('button', { name: 'Add scene' }), 2);
      await savedOnce(p, worker, f, writes);
    });

    test(`#265 AC-4: ${f.form}: a failed save keeps the form and the name, and the next submit saves`, async ({ context, worker, rig }) => {
      const p = await typed(context, worker, rig, f);
      const writes = await watchWrites(p, 'stubstage:data', true);
      await p.keyboard.press('Enter');
      await expect.poll(writes.count).toBe(1);
      await writes.release(true);
      await expect(p.getByText('Not saved')).toBeVisible();
      await expect(p.getByLabel(f.field, { exact: true })).toHaveValue('Two');
      expect(await sceneNames(worker)).toEqual(['One']);
      await p.getByLabel(f.field, { exact: true }).press('Enter');
      await expect(p.getByLabel(f.field, { exact: true })).toHaveCount(0);
      await expect.poll(() => sceneNames(worker)).toEqual(f.names);
      expect(await writes.count()).toBe(2);
    });
  }

  test('#265 AC-5: adding the same name again later makes a second scene', async ({ context, worker, rig }) => {
    await visit(context, worker, rig, file([m('a')]));
    const p = await panelFor(context, worker, rig.url + '/');
    for (const n of [1, 2]) {
      await p.getByRole('button', { name: 'Add scene' }).click();
      await p.getByLabel('New scene name').fill('A');
      await p.keyboard.press('Enter');
      await expect.poll(() => sceneNames(worker)).toEqual(Array<string>(n).fill('A'));
      await expect(p.getByLabel('New scene name')).toHaveCount(0);
    }
  });
});

test.describe('#276: focus returns after a scene name form closes', () => {
  const forms = [
    { form: 'Add scene', field: 'New scene name', submit: 'Add', back: 'Add scene', names: ['One', 'Two'] },
    { form: 'Rename', field: 'Scene name', submit: 'Save', back: 'More for scene One', names: ['Two'] },
  ] as const;
  const [add, rename] = forms;
  type Form = (typeof forms)[number];
  const one = () => file([m('a', { sceneId: 's1' })], [{ id: 's1', name: 'One', enabled: true }]);
  const sceneNames = async (worker: Worker) => (await data(worker)).scenes.map((s) => s.name);
  const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true });
  const nameBox = (p: Page, { field }: Form) => p.getByLabel(field, { exact: true });
  /** The form is open with the name "Two" typed in it. */
  async function typed(context: BrowserContext, worker: Worker, rig: { url: string }, f: Form, saved: unknown = one()) {
    await visit(context, worker, rig, saved);
    const p = await panelFor(context, worker, rig.url + '/');
    if (f.form === 'Rename') await pick(p, 'More for scene One', 'Rename');
    else await button(p, 'Add scene').click();
    await nameBox(p, f).fill('Two');
    return p;
  }
  /** From now on a frame comes before the render that follows a save, as it does now and then on its own. */
  const earlyFrame = (p: Page) =>
    p.evaluate(() => {
      window.requestAnimationFrame = (run) => {
        queueMicrotask(() => run(performance.now()));
        return 0;
      };
    });

  for (const by of ['Enter', 'Save'] as const) {
    test(`#276 AC-1: Rename saved with ${by}: focus is on the "…" button of the scene`, async ({ context, worker, rig }) => {
      const p = await typed(context, worker, rig, rename);
      await earlyFrame(p);
      if (by === 'Enter') await p.keyboard.press('Enter');
      else await button(p, by).click();
      await expect(nameBox(p, rename)).toHaveCount(0);
      await expect(button(p, 'More for scene Two')).toBeFocused();
    });
  }

  for (const { by, empty } of [{ by: 'Enter', empty: false }, { by: 'Add', empty: true }] as const) {
    test(`#276 AC-2: Add scene saved with ${by}${empty ? ' from the empty state' : ''}: focus is on Add scene`, async ({ context, worker, rig }) => {
      const p = await typed(context, worker, rig, add, empty ? file([]) : one());
      await earlyFrame(p);
      if (by === 'Enter') await p.keyboard.press('Enter');
      else await button(p, by).click();
      await expect(nameBox(p, add)).toHaveCount(0);
      await expect(button(p, 'Add scene')).toBeFocused();
    });
  }

  for (const f of forms) {
    test(`#276 AC-3: ${f.form}: Cancel by keyboard saves nothing and returns focus`, async ({ context, worker, rig }) => {
      const p = await typed(context, worker, rig, f);
      const writes = await watchWrites(p, 'stubstage:data');
      await p.keyboard.press('Tab');
      await p.keyboard.press('Tab');
      await expect(button(p, 'Cancel')).toBeFocused();
      await p.keyboard.press('Enter');
      await expect(nameBox(p, f)).toHaveCount(0);
      await expect(button(p, f.back)).toBeFocused();
      expect(await writes.count()).toBe(0);
      expect(await sceneNames(worker)).toEqual(['One']);
    });

    test(`#276 AC-4: ${f.form}: a save that ends while the user types in the search leaves focus there`, async ({ context, worker, rig }) => {
      const p = await typed(context, worker, rig, f);
      const writes = await watchWrites(p, 'stubstage:data', true);
      await p.keyboard.press('Enter');
      await expect.poll(writes.count).toBe(1);
      const search = p.getByLabel('Find a mock');
      await search.click();
      await p.keyboard.type('a');
      await writes.release();
      await expect(nameBox(p, f)).toHaveCount(0);
      await p.keyboard.type('p');
      await expect(search).toHaveValue('ap');
      await expect(search).toBeFocused();
    });

    for (const by of ['Enter', f.submit]) {
      test(`#276 AC-5: ${f.form}: a save by ${by} that failed leaves focus in the form`, async ({ context, worker, rig }) => {
        const p = await typed(context, worker, rig, f);
        const writes = await watchWrites(p, 'stubstage:data', true);
        if (by === 'Enter') await p.keyboard.press('Enter');
        else await button(p, by).click();
        await expect.poll(writes.count).toBe(1);
        await writes.release(true);
        await expect(p.getByText('Not saved')).toBeVisible();
        await expect(by === 'Enter' ? nameBox(p, f) : button(p, by)).toBeFocused();
      });
    }
  }
});

test.describe('#273: moves follow the visible list', () => {
  test('#273 AC-6: with a search, Move up goes above the previous visible mock', async ({ context, worker, rig }) => {
    await visit(context, worker, rig, file([m('aa1'), m('bb'), m('aa2'), m('aa3')]));
    const p = await panelFor(context, worker, rig.url + '/');
    await p.getByLabel('Find a mock').fill('aa');
    await pick(p, 'More for aa2', 'Move up');
    await expect(p.locator('li.mock .mock-open')).toHaveText(['aa2', 'aa1', 'aa3']);
    expect(await ids(worker)).toEqual(['aa2', 'aa1', 'bb', 'aa3']);
    await expect(p.getByLabel('Find a mock')).toHaveValue('aa');
  });

  test('#273 AC-9: with a search that hides a scene, Move up goes above the previous visible scene', async ({ context, worker, rig }) => {
    const scenes = ['S1', 'S2', 'S3'].map((id) => ({ id, name: id, enabled: true }));
    await visit(context, worker, rig, file([m('aa1', { sceneId: 'S1' }), m('bb', { sceneId: 'S2' }), m('aa3', { sceneId: 'S3' })], scenes));
    const p = await panelFor(context, worker, rig.url + '/');
    await p.getByLabel('Find a mock').fill('aa');
    await expect(p.getByRole('heading', { level: 3 })).toHaveText(['S1', 'S3']);
    await openMore(p, 'More for scene S1');
    await expect(p.getByRole('menuitem', { name: 'Move up' })).toBeDisabled();
    await p.keyboard.press('Escape');
    await openMore(p, 'More for scene S3');
    await expect(p.getByRole('menuitem', { name: 'Move down' })).toBeDisabled();
    await p.getByRole('menuitem', { name: 'Move up' }).click();
    await expect(p.getByRole('heading', { level: 3 })).toHaveText(['S3', 'S1']);
    expect((await data(worker)).scenes.map((s) => s.name)).toEqual(['S3', 'S1', 'S2']);
  });
});

test.describe('AC-13: search and empty states', () => {
  test('finds by name, method or address in any case; empty states; 500 mocks answer a search within 200 ms', async ({ context, worker, rig }) => {
    const many = Array.from({ length: 500 }, (_, i) => m(`Mock ${i}`, { match: { methods: [i % 2 ? 'POST' : 'GET'], url: { type: 'exact', value: `/api/item/${i}` } } }));
    await open(context, worker, rig, many);
    const p = await panelFor(context, worker, rig.url + '/');
    await expect(p.getByText('Mock 499', { exact: true })).toBeVisible();
    const rows = p.locator('li.mock');
    await expect(rows).toHaveCount(500);
    const timed = (value: string) =>
      p.evaluate(async (v) => {
        const input = document.getElementById('find') as HTMLInputElement;
        const started = performance.now();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, v);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return [performance.now() - started, document.querySelectorAll('li.mock').length] as const;
      }, value);
    for (const [q, count] of [['MOCK 49', 11], ['post', 250], ['/API/item/12', 11], ['zzz', 0], ['', 500]] as const) {
      const [ms, n] = await timed(q);
      console.log(`AC-13 search "${q}": ${n} rows in ${ms.toFixed(0)} ms`);
      expect(n).toBe(count);
      expect(ms).toBeLessThan(200);
    }
  });

  test('"No mocks yet" with New mock, and "No mocks fit the search" with a clear button', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await panelFor(context, worker, rig.url + '/');
    await expect(p.getByText('No mocks yet')).toBeVisible();
    await expect(p.getByRole('button', { name: 'New mock' })).toBeVisible();
    await seed(worker, file([m('alpha'), m('beta')]));
    await expect(p.getByText('No mocks yet')).toHaveCount(0, { timeout: 1000 });
    await p.getByLabel('Find a mock').fill('nothing like it');
    await expect(p.getByText('No mocks fit the search')).toBeVisible();
    await p.getByRole('button', { name: 'Clear search' }).click();
    await expect(p.getByLabel('Find a mock')).toHaveValue('');
    await expect(p.locator('li.mock')).toHaveCount(2);
    await p.getByLabel('Find a mock').fill('BETA');
    await expect(p.locator('li.mock')).toHaveCount(1);
  });
});

test.describe('AC-14: messages for loading, failures, broken and newer data', () => {
  const guard = (patch: string) => `(() => { const l = chrome.storage.local; ${patch} })();`;

  test('loading shows a message', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a')]);
    const t = await tabOf(worker, rig.url + '/');
    const p = await context.newPage();
    await p.addInitScript(guard(`const g = l.get.bind(l); l.get = (...a) => new Promise((r) => setTimeout(r, 1500)).then(() => g(...a));`));
    await p.goto(`${base(worker)}?tab=${t}`);
    await expect(p.getByRole('status')).toContainText('Loading mocks');
    await expect(p.getByText('a', { exact: true })).toBeVisible({ timeout: 5000 });
  });

  test('a read failure says so', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a')]);
    const t = await tabOf(worker, rig.url + '/');
    const p = await context.newPage();
    await p.addInitScript(guard(`const g = l.get.bind(l); l.get = (k, ...a) => (k === 'stubstage:data' ? Promise.reject(new Error('disk gone')) : g(k, ...a));`));
    await p.goto(`${base(worker)}?tab=${t}`);
    await expect(p.getByRole('alert').filter({ hasText: 'Could not read storage: disk gone' })).toBeVisible();
  });

  for (const [name, error, text] of [
    ['full storage', 'QUOTA_BYTES quota exceeded', 'Not saved: storage is full'],
    ['a failed save', 'disk on fire', 'Not saved'],
  ] as const) {
    test(`${name} says so, and the old data stays`, async ({ context, worker, rig }) => {
      await open(context, worker, rig, [m('a')]);
      const p = await panelFor(context, worker, rig.url + '/');
      await expect(p.getByRole('checkbox', { name: 'Use a' })).toBeChecked();
      const before = JSON.stringify(await stored(worker));
      await p.evaluate((e) => {
        chrome.storage.local.set = (() => Promise.reject(new Error(e))) as never;
      }, error);
      await p.getByRole('checkbox', { name: 'Use a' }).click();
      await expect(p.getByRole('alert')).toContainText(text);
      expect(JSON.stringify(await stored(worker))).toBe(before);
      // a new panel starts without the message
      await p.reload();
      await expect(p.getByRole('alert')).toHaveCount(0);
    });
  }

  for (const [name, saved, text] of [
    ['broken', { version: 1, mocks: 'nope', scenes: [] }, 'Stored data is broken'],
    ['newer', { version: 99, mocks: [], scenes: [] }, 'saved by a newer Stubstage'],
  ] as const) {
    test(`${name} data says so, turns every save control off and stays byte for byte`, async ({ context, worker, rig }) => {
      await open(context, worker, rig, [m('a')]);
      await worker.evaluate((v) => chrome.storage.local.set({ 'stubstage:data': v }), saved);
      // the worker drops the page copy of data it cannot use; the saved data itself must not change
      await expect.poll(() => worker.evaluate(async () => 'stubstage:live' in (await chrome.storage.local.get()))).toBe(false);
      const before = await worker.evaluate(async () => JSON.stringify((await chrome.storage.local.get('stubstage:data'))['stubstage:data']));
      const p = await panelFor(context, worker, rig.url + '/');
      await expect(p.getByRole('alert')).toContainText(text);
      await expect(p.getByRole('button', { name: 'New mock' })).toBeDisabled();
      await expect(p.getByRole('button', { name: 'Add scene' })).toBeDisabled();
      await expect(p.getByRole('checkbox')).toHaveCount(0);
      await tab(p, 'Import').click();
      await expect(p.getByLabel('Import a file (.har, .json, .yaml, .yml)')).toBeDisabled();
      await expect(p.getByRole('alert')).toContainText(text);
      // an import file cannot be pushed in either
      await p.getByLabel('Import a file (.har, .json, .yaml, .yml)').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file([m('z')]))) }, { timeout: 500 }).catch(() => {});
      await p.waitForTimeout(300);
      expect(await worker.evaluate(async () => JSON.stringify((await chrome.storage.local.get('stubstage:data'))['stubstage:data']))).toBe(before);
    });
  }
});

test.describe('AC-15: log, import and restart', () => {
  test('the Log tab has the log of the followed tab (filter, details, Create mock, help)', async ({ context, worker, rig }) => {
    const page = await open(context, worker, rig, [mock('echo', '/api/echo', cue(reply({ status: 201, json: { via: 'mock' } })))], '/log');
    const p = await panelFor(context, worker, rig.url + '/log');
    await tab(p, 'Log').click();
    await expect(p.getByText('No requests yet')).toBeVisible();
    await page.evaluate((b) => fetch(`${b}/api/echo?x=1`), rig.url);
    const rows = p.getByRole('list', { name: 'Requests' }).getByRole('listitem');
    await expect(rows).toHaveCount(1, { timeout: 1000 });
    await expect(p.getByRole('status')).toContainText('1 request');
    await rows.first().getByRole('button').click();
    await expect(p.getByRole('region', { name: 'Details' })).toContainText('Mocked status');
    await pick(p, LOG_MENU, 'Clear');
    await expect(p.getByText('No requests yet')).toBeVisible();
  });

  test('the Import tab exports and imports Stubstage files; other files are refused', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a')]);
    const p = await panelFor(context, worker, rig.url + '/');
    await tab(p, 'Import').click();
    await expect(p.getByRole('link', { name: 'Export all' })).toBeVisible();
    await expect(p.getByRole('link', { name: 'Export mock a' })).toBeVisible();
    const incoming = file([m('b', { name: 'From a file' })]);
    await p.getByLabel('Import a file (.har, .json, .yaml, .yml)').setInputFiles({ name: 'in.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(incoming)) });
    await expect(p.getByRole('heading', { name: 'Preview' })).toBeVisible();
    await p.getByRole('button', { name: 'Confirm import' }).click();
    await expect(p.getByRole('status')).toContainText('1 added');
    expect((await data(worker)).mocks.map((x) => x.name)).toEqual(['a', 'From a file']);
    // files that are not Stubstage, API or HAR files (or have nothing in them) are refused: an alert, nothing imported
    for (const [name, text] of [
      ['x.json', '{"hello":"world"}'],
      ['x.har', '{"log":{"entries":[]}}'],
    ] as const) {
      await p.getByLabel('Import a file (.har, .json, .yaml, .yml)').setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(text) });
      await expect(p.getByRole('alert')).toBeVisible();
      await expect(p.getByRole('alert')).not.toContainText(/\(file\)|Error:/);
      await expect(p.getByRole('button', { name: /^Confirm import|^Import \d/ })).toHaveCount(0);
      expect((await data(worker)).mocks).toHaveLength(2);
    }
  });

  test('"Start all from cue 1" restarts the counters of the current tab only', async ({ context, worker, rig }) => {
    const counted = mock('c', '/api/count', { sequence: { pick: 'order', count: 'tab', cues: [reply({ status: 201 }), reply({ status: 202 }), reply({ status: 203 })] } });
    const a = await open(context, worker, rig, [counted], '/a');
    const b = await context.newPage();
    await b.goto(rig.url + '/b');
    const call = (page: Page) => page.evaluate(async (u) => (await fetch(`${u}/api/count`)).status, rig.url);
    expect([await call(a), await call(a), await call(b)]).toEqual([201, 202, 201]);
    const p = await panelFor(context, worker, rig.url + '/a');
    await p.getByRole('button', { name: 'Start all from cue 1' }).click();
    await expect(p.getByRole('status').filter({ hasText: 'from cue 1 again in this tab' })).toBeVisible();
    await expect.poll(() => call(a)).toBe(201);
    expect(await call(b)).toBe(202); // the other tab went on
  });
});

// --- AC-23 and AC-24 for the panel ---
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

test.describe('AC-23 and AC-24: the panel looks right and is accessible', () => {
  const scenes = [{ id: 's1', name: 'Checkout fails', enabled: false }];
  const mocks = [m('Order status', { sceneId: 's1' }), two('Card declined'), m('Reply stops', { sequence: { pick: 'order', cues: [{ type: 'stream', kind: 'websocket', steps: [], end: 'close' }, { type: 'response', status: 200 }] } })];

  test('axe finds nothing in any state of the panel, light and dark', async ({ context, worker, rig }) => {
    await context.addInitScript({ content: AXE });
    await visit(context, worker, rig, file(mocks, scenes));
    const url = rig.url + '/';
    const t = await tabOf(worker, url);
    const p = await panelFor(context, worker, url);
    await expect(p.getByText('Order status', { exact: true })).toBeVisible();
    await both(p, 'mocks');
    await pick(p, 'More for Card declined', 'Delete');
    await expect(p.getByRole('dialog')).toBeVisible();
    await both(p, 'dialog');
    await p.getByRole('button', { name: 'Keep it' }).click();
    await p.getByRole('button', { name: 'Add scene' }).click();
    await both(p, 'add scene');
    await p.getByRole('button', { name: 'Cancel' }).click();
    await p.getByLabel('Find a mock').fill('zzz');
    await both(p, 'no match');
    await p.getByRole('button', { name: 'Open Order status' }).waitFor({ state: 'detached' });
    await p.getByRole('button', { name: 'Clear search' }).click();
    await p.getByRole('button', { name: 'Open Order status' }).click();
    await both(p, 'opened');
    await p.getByRole('button', { name: 'Back to the list' }).click();
    await tab(p, 'Log').click();
    await expect(p.getByRole('heading', { name: 'Request log' })).toBeVisible();
    await both(p, 'log');
    await tab(p, 'Import').click();
    await expect(p.getByRole('link', { name: 'Export all' })).toBeVisible();
    await both(p, 'import');
    // header states
    for (const [label, query, text] of [
      ['ask', `tab=${t}&url=${encodeURIComponent('http://not-allowed.test/')}`, 'Turn on and reload'],
      ['cannot run', `tab=${t}&url=${encodeURIComponent('chrome://extensions/')}`, 'Stubstage cannot run on this page'],
    ] as const) {
      const h = await panel(context, worker, query);
      await expect(h.getByText(text).first()).toBeVisible();
      await both(h, label);
    }
    await worker.evaluate(() => chrome.storage.local.set({ 'stubstage:off': ['http://127.0.0.1/*'] }));
    const off = await panelFor(context, worker, url);
    await expect(off.getByRole('switch', { name: 'Mocking is off for 127.0.0.1' })).toBeVisible();
    await both(off, 'off');
    await worker.evaluate(() => chrome.storage.local.set({ 'stubstage:off': [] }));
    // problems
    await worker.evaluate((v) => chrome.storage.local.set({ 'stubstage:data': v }), { version: 99, mocks: [], scenes: [] });
    const newer = await panelFor(context, worker, url);
    await expect(newer.getByRole('alert')).toHaveCount(1);
    await both(newer, 'newer data');
    await seed(worker, file([]));
    const empty = await panelFor(context, worker, url);
    await expect(empty.getByText('No mocks yet')).toBeVisible();
    await both(empty, 'empty');
  });

  test('the panel colors follow the system live', async ({ context, worker, rig }) => {
    await visit(context, worker, rig, file(mocks, scenes));
    const p = await panelFor(context, worker, rig.url + '/');
    await expect(p.getByText('Card declined', { exact: true })).toBeVisible();
    const paint = () => p.evaluate(() => [getComputedStyle(document.body).backgroundColor, getComputedStyle(document.querySelector('.p-foot button:last-child')!).backgroundColor, getComputedStyle(document.querySelector('[role=tab][aria-selected=true]')!).borderBottomColor]);
    await p.emulateMedia({ colorScheme: 'light' });
    expect(await paint()).toEqual(['rgb(255, 255, 255)', 'rgb(207, 31, 64)', 'rgb(207, 31, 64)']);
    await p.emulateMedia({ colorScheme: 'dark' });
    expect(await paint()).toEqual(['rgb(33, 10, 27)', 'rgb(255, 111, 133)', 'rgb(255, 111, 133)']);
  });

  test('keyboard: tabs by arrows, a visible focus on every control, and nothing is cut off at 320 px and 200% zoom', async ({ context, worker, rig }) => {
    await visit(context, worker, rig, file(mocks, scenes));
    const p = await panelFor(context, worker, rig.url + '/');
    await expect(p.getByText('Card declined', { exact: true })).toBeVisible();
    await tab(p, 'Mocks').focus();
    await p.keyboard.press('ArrowRight');
    await expect(tab(p, 'Log')).toBeFocused();
    await expect(tab(p, 'Log')).toHaveAttribute('aria-selected', 'true');
    await p.keyboard.press('End');
    await expect(tab(p, 'AI')).toBeFocused();
    await p.keyboard.press('Home');
    await expect(tab(p, 'Mocks')).toHaveAttribute('aria-selected', 'true');
    // every control shows a focus outline
    const bad = await p.evaluate(async () => {
      const out: string[] = [];
      const els = [...document.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select, a[href], [tabindex="0"]')];
      for (const el of els) {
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
        cut: [...document.querySelectorAll('button, h2, h3, p, label, input, .chip')].filter((e) => e.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5).map((e) => (e.textContent ?? '').slice(0, 30)),
      }));
      expect(over, `${width}px`).toEqual({ page: 0, cut: [] });
    }
  });
});
