import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, seed, type Page, type Worker } from './fixtures';
import { cue, mock, open, reply, test } from './rig';

// #58 UI fixes: the Delete confirm dialog is centered, Settings sections have space between them, the Share problem list is valid for axe.
const require = createRequire(import.meta.url);
const AXE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const extensionId = (worker: Worker) => new URL(worker.url()).host;
// Set SHOTS=<dir> and SHOT_PREFIX=before|after to keep screenshots (evidence).
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${process.env.SHOT_PREFIX ?? 'after'}-${name}.png` });
};

test('AC-1: the Delete confirm dialog is centered, like the stream paste dialog', async ({ context, worker, rig }) => {
  await open(context, worker, rig, [mock('order', '/api/echo', { name: 'Order status', ...cue(reply()) })]);
  const tab = await worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))!.id!, rig.url + '/');
  const p = await context.newPage();
  await p.setViewportSize({ width: 420, height: 920 });
  await p.goto(`${worker.url().replace(/[^/]*$/, 'sidepanel.html')}?tab=${tab}`);
  await p.getByRole('button', { name: 'Delete Order status' }).click();
  const d = p.getByRole('dialog');
  await expect(d).toBeVisible();
  await shot(p, 'confirm-dialog');
  const gaps = await d.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return [r.left, document.documentElement.clientWidth - r.right];
  });
  expect(gaps[0]).toBeGreaterThan(0);
  expect(Math.abs(gaps[0]! - gaps[1]!)).toBeLessThanOrEqual(2);
});

test('AC-2: every Settings section heading has space above it, also a section after the import drop zone', async ({ context, worker }) => {
  await seed(worker, { version: 1, mocks: [], scenes: [] });
  const p = await context.newPage();
  await p.setViewportSize({ width: 900, height: 900 });
  await p.goto(`chrome-extension://${extensionId(worker)}/options.html`);
  await expect(p.locator('.drop')).toBeVisible();
  // Settings has no section after Share yet: add one the way the page will, as the next section of main.
  await p.evaluate(() => {
    const next = document.createElement('section');
    next.innerHTML = '<h2 id="next-title">Next section</h2><p>Content</p>';
    document.querySelector('main')!.append(next);
  });
  const gaps = await p.evaluate(() => {
    const section = (id: string) => document.getElementById(id)!.closest('section')!;
    const top = (el: Element) => el.getBoundingClientRect().top;
    const share = section('share-title');
    const drop = share.querySelector('.drop')!.getBoundingClientRect();
    return {
      afterDrop: top(document.getElementById('next-title')!) - drop.bottom,
      beforeShare: top(document.getElementById('share-title')!) - share.previousElementSibling!.getBoundingClientRect().bottom,
    };
  });
  await p.locator('.drop').scrollIntoViewIfNeeded();
  await shot(p, 'settings-spacing');
  expect(gaps.afterDrop).toBeGreaterThan(0);
  expect(gaps.beforeShare).toBeGreaterThan(0);
  expect(Math.abs(gaps.afterDrop - gaps.beforeShare)).toBeLessThanOrEqual(2);
});

test('AC-3: the import problem list is an alert wrapping a plain list, and axe finds nothing with it visible', async ({ context, worker }) => {
  await context.addInitScript({ content: AXE });
  await seed(worker, { version: 1, mocks: [], scenes: [] });
  const p = await context.newPage();
  await p.goto(`chrome-extension://${extensionId(worker)}/options.html`);
  await p.locator('input[type=file]').setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{"version":1,"mocks":[{}],"scenes":[3]}') });
  const alert = p.getByRole('alert').filter({ has: p.locator('ul > li') });
  await expect(alert).toBeVisible();
  expect(await alert.evaluate((el) => [el.tagName, el.querySelector('ul')!.getAttribute('role'), el.querySelectorAll('ul > li').length > 0])).toEqual(['DIV', null, true]);
  for (const scheme of ['light', 'dark'] as const) {
    await p.emulateMedia({ colorScheme: scheme });
    const result = await p.evaluate(() =>
      (globalThis as unknown as { axe: { run(c: unknown, o: unknown): Promise<{ violations: { id: string; nodes: { html: string }[] }[] }> } }).axe.run(document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
      }),
    );
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`), scheme).toEqual([]);
  }
});
