import type { Page } from '@playwright/test';
import { expect, file, seed, stored } from './fixtures';
import { axeBoth, clipping, HAR, importInput, m, panelFor, panelTab, scenes, stream, two } from './layout';
import { cue, mock, open, reply, test } from './rig';
import { editorMenu, LOG_MENU, more, openMore, pick, savedNote, startMock, unfold, unsaved } from './ui';

// #211: what the panel says and shows: a save is confirmed where you look, and every screen has room to be read.
const mocks = async (worker: Parameters<typeof stored>[0]) => ((await stored(worker)) as { mocks: { id: string; name: string; enabled: boolean }[] }).mocks;
const editor = (p: Page) => p.getByRole('region', { name: 'Mock editor' });
const save = (p: Page) => p.getByRole('button', { name: 'Save', exact: true });
/** On screen and not under the footer. */
const inView = (p: Page, selector: string) =>
  p.locator(selector).evaluate((el) => {
    const r = el.getBoundingClientRect();
    const on = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth && !!on && el.contains(on);
  });
/** Counts how often a text is put into a live region, as a screen reader would hear it. */
const listen = (p: Page, start: string) =>
  p.evaluate((s) => {
    const w = window as unknown as { heard: number };
    w.heard = 0;
    new MutationObserver((list) => {
      for (const x of list) for (const n of x.addedNodes) if ((n.textContent ?? '').startsWith(s) && (n as Element).closest?.('[aria-live], [role=status], [role=alert]')) w.heard++;
    }).observe(document.body, { childList: true, subtree: true });
  }, start);
const heard = (p: Page) => p.evaluate(() => (window as unknown as { heard: number }).heard);

test.describe('#211: a save says it worked', () => {
  for (const at of ['top', 'middle', 'bottom'] as const) {
    test(`the message is on screen with the form scrolled to the ${at}, is said once, and focus stays`, async ({ context, worker, rig }) => {
      await open(context, worker, rig, [two('Order status')]);
      const p = await panelFor(context, worker, rig.url + '/');
      await p.setViewportSize({ width: 380, height: 640 });
      await p.getByRole('button', { name: 'Open Order status' }).click();
      await editor(p).getByLabel('Name', { exact: true }).fill('Order late');
      await p.evaluate((where) => window.scrollTo(0, where === 'top' ? 0 : where === 'middle' ? document.body.scrollHeight / 2 : document.body.scrollHeight), at);
      const y = await p.evaluate(() => scrollY);
      if (at !== 'top') expect(y).toBeGreaterThan(100);
      await listen(p, 'Saved “');
      await save(p).focus();
      await p.keyboard.press('Enter');
      await expect(savedNote(p)).toHaveText(/^Saved “Order late”\s*It answers from the next request$/);
      expect(await inView(p, '.toast')).toBe(true);
      expect(await p.evaluate(() => scrollY)).toBe(y);
      await expect(save(p)).toBeFocused();
      await expect(unsaved(p)).toBeHidden();
      expect(await heard(p)).toBe(1);
      // it goes by itself
      await expect(savedNote(p)).toHaveCount(0, { timeout: 8000 });
    });
  }

  test('a new mock, "Save as a new mock" and a mock that is off each say so; the close button closes it', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a', { enabled: false })]);
    const p = await panelFor(context, worker, rig.url + '/');
    await startMock(p, 'Answer it');
    await editor(p).getByLabel('Address', { exact: true }).fill('/api/x');
    await save(p).click();
    await expect(savedNote(p)).toContainText('Saved “New mock”');
    await p.getByRole('button', { name: 'Close message' }).click();
    await expect(savedNote(p)).toHaveCount(0);
    await p.getByRole('button', { name: 'Back to the list' }).click();
    await p.getByRole('button', { name: 'Open a', exact: true }).click();
    await editor(p).getByLabel('Name', { exact: true }).fill('b');
    await save(p).click();
    await expect(savedNote(p)).toContainText('It is off, so it does not answer yet');
    await editor(p).getByLabel('Name', { exact: true }).fill('mine');
    await worker.evaluate(() => (globalThis as unknown as { stubstage: { deleteMock(id: string): Promise<unknown> } }).stubstage.deleteMock('a'));
    await p.getByRole('button', { name: 'Save as a new mock' }).click();
    await expect(p.getByRole('status').filter({ hasText: /^Saved .*“mine”/ })).toBeVisible();
  });

  test('a save that fails is never shown as saved: it says why, stays, and the next good save replaces it', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [two('a')]);
    const p = await panelFor(context, worker, rig.url + '/');
    await p.setViewportSize({ width: 380, height: 640 });
    await p.getByRole('button', { name: 'Open a' }).click();
    await editor(p).getByLabel('Name', { exact: true }).fill('b');
    await p.evaluate(() => {
      const l = chrome.storage.local as unknown as { set: unknown; kept: unknown };
      l.kept = l.set;
      l.set = () => Promise.reject(new Error('QUOTA_BYTES quota exceeded'));
    });
    await p.evaluate(() => scrollTo(0, document.body.scrollHeight));
    await save(p).click();
    const bad = p.getByRole('alert').filter({ hasText: 'Not saved: storage is full' });
    await expect(bad).toContainText('Delete some mocks, then save again');
    expect(await inView(p, '.toast')).toBe(true);
    await expect(savedNote(p)).toHaveCount(0);
    await expect(unsaved(p)).toHaveCount(1);
    // at the end of the form, the last part is not under the message
    await p.evaluate(() => scrollTo(0, document.body.scrollHeight));
    const edges = await p.evaluate(() => ({ last: [...document.querySelectorAll('.fold')].at(-1)!.getBoundingClientRect().bottom, box: document.querySelector('.toast')!.getBoundingClientRect().top }));
    expect(edges.last).toBeLessThanOrEqual(edges.box);
    await p.waitForTimeout(5500); // longer than a good message stays
    await expect(bad).toBeVisible();
    expect((await mocks(worker))[0]!.name).toBe('a');
    await p.evaluate(() => {
      const l = chrome.storage.local as unknown as { set: unknown; kept: unknown };
      l.set = l.kept;
    });
    await save(p).click();
    await expect(savedNote(p)).toContainText('Saved “b”');
    await expect(bad).toHaveCount(0);
  });
});

test.describe('#211: the form shows what matters first', () => {
  test('a closed part says what it holds, and opens by itself on a mistake in it', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a')]);
    const p = await panelFor(context, worker, rig.url + '/');
    await p.getByRole('button', { name: 'Open a' }).click();
    const part = editor(p).getByRole('button', { name: /^Delay, repeat and headers/ });
    await expect(part).toHaveAttribute('aria-expanded', 'false');
    await expect(part).toContainText('No delay · No extra headers');
    const repeat = editor(p).getByLabel('Repeat');
    await expect(repeat).toBeHidden();
    await part.click();
    await repeat.fill('3');
    await part.click();
    await expect(repeat).toBeHidden();
    await expect(part).toContainText('Repeat 3');
    await part.click();
    await repeat.fill('-1');
    await part.click();
    await save(p).click();
    await expect(part).toHaveAttribute('aria-expanded', 'true');
    await expect(repeat).toBeFocused();
    await expect(repeat).toHaveAttribute('aria-invalid', 'true');
  });

  test('each stream kind says what it is for', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [stream('live')]);
    const p = await panelFor(context, worker, rig.url + '/');
    await p.getByRole('button', { name: 'Open live' }).click();
    const kinds = editor(p).getByRole('radio');
    await expect(kinds).toHaveCount(3);
    for (const [name, words] of [['Fetch', /\w+ \w+/], ['EventSource', 'Live events from the server'], ['WebSocket', 'Messages both ways']] as const) await expect(editor(p).locator('label').filter({ has: p.getByRole('radio', { name }) })).toContainText(words);
  });
});

test.describe('#211: the list', () => {
  test('a click anywhere on a row opens the mock; its box does not', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [m('a')]);
    const p = await panelFor(context, worker, rig.url + '/');
    await p.getByRole('checkbox', { name: 'Use a' }).click();
    await expect(editor(p)).toHaveCount(0);
    const spot = (await p.locator('.mock-top .chips').boundingBox())!;
    await p.mouse.click(spot.x + spot.width / 2, spot.y + spot.height / 2);
    await expect(editor(p)).toBeVisible();
  });

  test('the place of a mock is written only when the list is not in the order mocks answer', async ({ context, worker, rig }) => {
    const list = [m('late', { sceneId: 's2' }), m('early', { sceneId: 's1' })];
    await open(context, worker, rig, list);
    await seed(worker, file(list, scenes));
    const p = await panelFor(context, worker, rig.url + '/');
    await expect(p.locator('li.mock .pri')).toHaveText([/#2/, /#1/]);
    await seed(worker, file([...list].reverse(), scenes));
    await expect(p.locator('li.mock .pri')).toHaveCount(0);
  });

  test('the "…" menu works by keyboard, and stays on screen in the last row', async ({ context, worker, rig }) => {
    await open(context, worker, rig, Array.from({ length: 12 }, (_, i) => m(`Mock ${i}`)));
    const p = await panelFor(context, worker, rig.url + '/');
    await p.setViewportSize({ width: 320, height: 600 });
    await more(p, 'More for Mock 11').focus();
    await p.keyboard.press('Enter');
    const items = p.getByRole('menuitem');
    await expect(items.first()).toBeFocused();
    await p.keyboard.press('ArrowUp');
    await expect(items.last()).toBeFocused();
    await p.keyboard.press('Home');
    await expect(items.first()).toBeFocused();
    expect(await p.getByRole('menu').evaluate((e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth; })).toBe(true);
    await p.keyboard.press('Escape');
    await expect(more(p, 'More for Mock 11')).toBeFocused();
    // a message that is showing never covers an open menu
    await pick(p, 'More for Mock 11', 'Copy');
    await expect(p.locator('.toast.on')).toBeVisible();
    await openMore(p, 'More for Mock 11');
    for (const item of await items.all()) expect(await item.evaluate((e) => { const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); })).toBe(true);
  });
});

test('#211: the details of a request open under it, with one thing to do', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [mock('echo', '/api/echo', cue(reply({ status: 201 })))]);
  const p = await panelFor(context, worker, rig.url + '/');
  await panelTab(p, 'Log').click();
  await page.evaluate(async () => { await fetch('/api/echo'); await fetch('/api/none'); });
  const rows = p.getByRole('list', { name: 'Requests' }).getByRole('listitem');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1)).toContainText('GET /api/echo'); // the page's own site is not repeated
  await expect(rows.nth(1).locator('.chip')).toContainText('echo');
  await expect(rows.nth(0).locator('.chip')).toHaveText('Real server');
  await rows.nth(1).getByRole('button').click();
  await expect(rows.nth(1).getByRole('region', { name: 'Details' })).toContainText('Mocked status');
  await expect(rows.nth(1).getByRole('button', { name: 'Mock this request' })).toBeVisible();
});

test('#211: after an import, "Turn it on" turns on what was added and "Show mocks" goes to it', async ({ context, worker, rig }) => {
  await open(context, worker, rig, [m('mine', { enabled: false })]);
  const p = await panelFor(context, worker, rig.url + '/');
  await panelTab(p, 'Import').click();
  await importInput(p).setInputFiles({ name: 'shop.har', mimeType: 'application/json', buffer: Buffer.from(HAR) });
  await p.locator('.har-row input[type=checkbox]').first().check();
  await p.locator('.har-row input[type=checkbox]').nth(1).check();
  await p.getByRole('button', { name: /^Import \d requests/ }).click();
  const done = p.locator('.notice.done');
  await expect(done).toContainText('They are off, so your page has not changed yet.');
  await done.getByRole('button', { name: 'Turn them on' }).click();
  await expect(done).toContainText('They are on and answer from the next request.');
  await expect(done).toBeFocused();
  const all = await mocks(worker);
  expect(all.length).toBeGreaterThan(1);
  expect(all.map((x) => x.enabled)).toEqual(all.map((x) => x.id !== 'mine')); // only what was added
  await done.getByRole('button', { name: 'Show mocks' }).click();
  await expect(p.getByRole('button', { name: `Open ${all[1]!.name}` })).toBeFocused();
});

test('#211: every new screen passes axe in light and dark, and cuts nothing at 320 px and 160 px', async ({ context, worker, rig }) => {
  const list = [m('Order status', { sceneId: 's1' }), two('Card declined'), stream('Live prices')];
  await open(context, worker, rig, list);
  await seed(worker, file(list, scenes));
  const p = await panelFor(context, worker, rig.url + '/');
  const check = async (label: string) => {
    await axeBoth(p, label);
    for (const width of [320, 160]) {
      await p.setViewportSize({ width, height: 800 });
      expect(await clipping(p), `${label} ${width}px`).toEqual([]);
    }
    await p.setViewportSize({ width: 380, height: 700 });
  };
  await p.setViewportSize({ width: 380, height: 700 });
  await check('list');
  await openMore(p, 'More for Card declined');
  await check('row menu');
  await p.keyboard.press('Escape');
  await p.getByRole('button', { name: 'New mock' }).click();
  await check('new mock');
  await p.getByRole('button', { name: 'Cancel' }).click();
  await p.getByRole('button', { name: 'Open Card declined' }).click();
  await editor(p).getByRole('button', { name: 'Methods' }).click();
  await unfold(editor(p));
  await check('form, all open');
  await save(p).click();
  await expect(savedNote(p)).toBeVisible();
  await p.locator('.toast').hover(); // it waits while the mouse is on it
  await axeBoth(p, 'saved');
  await editorMenu(p, 'Edit as JSON');
  await p.getByRole('button', { name: 'Back to the list' }).click();
  await pick(p, 'More for Card declined', 'Delete');
  await check('delete');
  await p.getByRole('button', { name: 'Keep it' }).click();
  await panelTab(p, 'Log').click();
  await openMore(p, LOG_MENU);
  await check('log menu');
});
