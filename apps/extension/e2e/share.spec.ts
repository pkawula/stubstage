import { offSiteOf, sensitiveHeadersOf, type MockDef } from '@stubstage/core/format';
import { FULL } from '../../../packages/core/src/share.fixture';
import { expect, seed, stored, test, type Page, type Worker } from './fixtures';

const extensionId = (worker: Worker) => new URL(worker.url()).host;

// The testbed page is an extension page, so its storage calls are the real ones.
test('AC-3: export, import into empty storage and export again gives the same file, for a mock, a scene and everything', async ({ context, worker }) => {
  // gh-55: a mock that sends requests to another site comes in switched off unless its destination is confirmed.
  const confirmed = (FULL() as { mocks: MockDef[] }).mocks.flatMap((m) => {
    return [offSiteOf(m)?.key, sensitiveHeadersOf(m)?.key].flatMap((k) => (k === undefined ? [] : [`${m.id}|${k}`]));
  });
  expect(confirmed.length).toBeGreaterThan(0);
  await seed(worker, FULL());
  const bed: Page = await context.newPage();
  await bed.goto(`chrome-extension://${extensionId(worker)}/testbed.html`);
  await bed.waitForFunction(() => 'stubstageShare' in globalThis);

  const selections = [{ kind: 'mock', id: 'm1' }, { kind: 'scene', id: 's2' }, { kind: 'all' }];
  for (const selection of selections) {
    await seed(worker, FULL());
    // Each import keeps only the confirmations of what it holds, so they are set again.
    await worker.evaluate((c) => chrome.storage.local.set({ 'stubstage:confirmed': c }), confirmed);
    const first = await bed.evaluate(async (sel) => {
      const g = globalThis as unknown as { stubstage: { read(): Promise<{ ok: true; value: unknown }> }; stubstageShare: { exportText(f: unknown, s: unknown): string } };
      return g.stubstageShare.exportText((await g.stubstage.read()).value, sel);
    }, selection);
    expect(first).toContain('"version": 1');

    // Empty storage: no data, no page copy.
    await worker.evaluate(async () => chrome.storage.local.remove(['stubstage:data', 'stubstage:live']));
    expect(await stored(worker)).toBeUndefined();

    const second = await bed.evaluate(async ([text, sel]) => {
      type R = { ok: boolean; value?: unknown; error?: unknown };
      const g = globalThis as unknown as {
        stubstage: { read(): Promise<R>; importFile(base: unknown, incoming: unknown, choices: unknown): Promise<R> };
        stubstageShare: { exportText(f: unknown, s: unknown): string; parseImport(t: string): { ok: boolean; file?: unknown } };
      };
      const parsed = g.stubstageShare.parseImport(text as string);
      if (!parsed.ok) throw new Error('refused');
      const base = (await g.stubstage.read()).value;
      const done = await g.stubstage.importFile(base, parsed.file, {});
      if (!done.ok) throw new Error(JSON.stringify(done.error));
      // Export the same kind of the imported items.
      return g.stubstageShare.exportText((await g.stubstage.read()).value, sel);
    }, [first, selection] as const);
    expect(second).toBe(first);

    // The data in storage came through the real chrome.storage and has its page copy.
    expect(await stored(worker)).toBeDefined();
    expect(await worker.evaluate(async () => 'stubstage:live' in (await chrome.storage.local.get()))).toBe(true);
  }
});
