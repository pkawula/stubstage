import type { BrowserContext } from '@playwright/test';
import { expect, type Page, type Worker } from './fixtures';
import { cue, mock, open, reply, test } from './rig';

// #269: the side panel starts at the top with a mock open. Chrome opens the real side panel from a width of 0, which a
// panel page in a tab can only imitate with a very narrow viewport.
const WIDE = { width: 360, height: 700 };
const long = (id: string) => mock(id, `/api/${id}`, { sequence: { pick: 'order', cues: [200, 500, 404, 201].map((status) => ({ type: 'response', status, json: { cue: status } })) } });
const editor = (p: Page) => p.getByRole('region', { name: 'Mock editor' });
const heading = (p: Page, name: string) => editor(p).getByRole('heading', { name, exact: true });
const address = (p: Page) => editor(p).getByLabel('Address', { exact: true });
const top = (p: Page) => p.evaluate(() => document.scrollingElement!.scrollTop);
const urlOf = async (worker: Worker, url: string) => {
  const tab = await worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))!.id!, url);
  return `${worker.url().replace(/[^/]*$/, 'sidepanel.html')}?tab=${tab}`;
};
const panel = async (context: BrowserContext, worker: Worker, url: string, size = WIDE) => {
  const page = await context.newPage();
  await page.setViewportSize(size);
  await page.goto(await urlOf(worker, url));
  return page;
};

/** A mock opened, changed and left in a panel that is then closed: the unsaved work a new panel brings back. */
async function leaveUnsaved(context: BrowserContext, worker: Worker, url: string) {
  const p = await panel(context, worker, url);
  await p.locator('[data-open="long"]').click();
  await address(p).fill('/api/changed');
  const kept = () => worker.evaluate(async () => JSON.stringify(await chrome.storage.session.get(null)));
  await expect.poll(kept).toContain('/api/changed');
  await p.close();
}

async function expectAtTop(p: Page, name: string) {
  await expect(heading(p, name)).toBeFocused();
  await expect.poll(() => top(p)).toBe(0);
  await expect(p.getByRole('tab', { name: 'Mocks' })).toBeInViewport();
  await expect(heading(p, name)).toBeInViewport();
}

test('#269 AC-3: a restored unsaved mock has focus on its heading and keeps the change', async ({ context, worker, rig }) => {
  await open(context, worker, rig, [long('long')]);
  await leaveUnsaved(context, worker, rig.url + '/');
  const p = await panel(context, worker, rig.url + '/');
  await expectAtTop(p, 'long');
  await expect(address(p)).toHaveValue('/api/changed');
});

// Short list: it scrolls so little that the heading is already in view, so focus alone would not scroll up to the header.
// Long list: the heading is far above, so focus without a scroll of its own would leave the editor in the middle.
for (const [list, count] of [['short', 3], ['long', 30]] as const) {
  for (const way of ['mouse', 'keyboard'] as const) {
    test(`#269 AC-4: the last mock of a ${list} list, opened by ${way}, starts at the top with focus on the heading`, async ({ context, worker, rig }) => {
      const ids = Array.from({ length: count }, (_, i) => `m${i}`);
      await open(context, worker, rig, [...ids.map((id) => mock(id, `/api/${id}`, cue(reply()))), long('last')]);
      const p = await panel(context, worker, rig.url + '/');
      const row = p.locator('[data-open="last"]');
      await expect(row).toBeVisible();
      await p.evaluate(() => scrollTo(0, document.scrollingElement!.scrollHeight));
      expect(await top(p)).toBeGreaterThan(0);
      if (way === 'mouse') await row.click();
      else {
        await row.focus();
        await p.keyboard.press('Enter');
      }
      await expectAtTop(p, 'last');
    });
  }
}

test('#269 AC-5: a restored mock in a panel that starts very narrow and grows to 360 px is at the top', async ({ context, worker, rig }) => {
  await open(context, worker, rig, [long('long')]);
  await leaveUnsaved(context, worker, rig.url + '/');
  // Chrome's panel is about 800 px high at width 0; at 1 px the text is shorter, so only a low viewport puts the heading
  // out of view, as in the real panel.
  const p = await panel(context, worker, rig.url + '/', { width: 1, height: 400 });
  await expect(heading(p, 'long')).toBeFocused();
  expect(await p.evaluate(() => innerWidth)).toBeLessThan(20);
  await p.setViewportSize(WIDE);
  await expectAtTop(p, 'long');
  await expect(address(p)).toHaveValue('/api/changed');
});

test('#269 AC-6: scrolling down, then changing a field or the width, does not send the panel back to the top', async ({ context, worker, rig }) => {
  await open(context, worker, rig, [long('long')]);
  const p = await panel(context, worker, rig.url + '/');
  await p.locator('[data-open="long"]').click();
  await expectAtTop(p, 'long');
  await p.mouse.move(180, 350);
  await p.mouse.wheel(0, 500);
  await expect.poll(() => top(p)).toBeGreaterThan(300);
  // A text box already in view, so typing in it needs no scroll of its own.
  const before = await p.evaluate(() => {
    const box = [...document.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>('.form textarea, .form input[type="text"], .form input:not([type])')].find((e) => {
      const r = e.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= innerHeight;
    })!;
    box.focus({ preventScroll: true });
    return document.scrollingElement!.scrollTop;
  });
  await p.keyboard.type('1');
  await expect(p.getByText('Unsaved', { exact: true })).toBeVisible();
  expect(Math.abs((await top(p)) - before)).toBeLessThan(100);
  await p.setViewportSize({ width: 420, height: 700 });
  await p.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  expect(await top(p)).toBeGreaterThan(200);
});
