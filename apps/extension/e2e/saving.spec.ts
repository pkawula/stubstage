import { API, badge, call, cueMock, expect, file, launch, proofMock, registered, result, seed, stored, test, type MockData, type Page, type Worker } from './fixtures';

const extensionId = (worker: Worker) => new URL(worker.url()).host;

async function openBed(context: import('@playwright/test').BrowserContext, worker: Worker): Promise<Page> {
  const bed = await context.newPage();
  await bed.goto(`chrome-extension://${extensionId(worker)}/testbed.html`);
  await bed.waitForFunction(() => 'stubstage' in globalThis);
  return bed;
}
type Api = Record<string, (...args: unknown[]) => Promise<{ ok: boolean; error?: { type: string; message: string } }>>;
const run = (bed: Page, method: string, ...args: unknown[]) =>
  bed.evaluate(([m, a]) => (globalThis as unknown as { stubstage: Api }).stubstage[m as string]!(...(a as unknown[])), [method, args] as const);

// What the bridge has sent to this page: asking again makes it send the current mocks.
/** What the page script is sent: the page records its `JSON.parse` input while the data is saved again (a fresh delivery). */
const received = async (page: Page, worker: Worker) => {
  await page.evaluate(() => {
    const w = window as unknown as { got: string[] };
    w.got = [];
    const parse = JSON.parse;
    JSON.parse = function (text: string, r?: never) {
      w.got.push(String(text));
      return parse(text, r);
    } as typeof JSON.parse;
  });
  await worker.evaluate(async () => {
    const key = 'stubstage:live';
    const live = (await chrome.storage.local.get(key))[key] as string;
    await chrome.storage.local.set({ [key]: live + ' ' }); // same mocks again: the bridge sends them again
  });
  await expect.poll(() => page.evaluate(() => (window as unknown as { got: string[] }).got.length)).toBeGreaterThan(0);
  return page.evaluate(() => (window as unknown as { got: string[] }).got.join('\n'));
};

const A = cueMock('a', '/api/a', 201, 202, 203);
const B = cueMock('b', '/api/b', 301, 302, 303);

test('AC-8: a mock that is off, or in a scene that is off, is not used and its data never reaches the page', async ({ context, worker, site }) => {
  const off = { ...cueMock('off', '/api/off', 418), enabled: false };
  const scened = { ...cueMock('scened', '/api/scened', 419), sceneId: 's' };
  await seed(worker, file([off, scened, A], [{ id: 's', name: 'S', enabled: false }]));
  const page = await context.newPage();
  await page.goto(site.url);
  expect(await call(page, '/api/off')).toBe(200); // real server
  expect(await call(page, '/api/scened')).toBe(200);
  expect(await call(page, '/api/a')).toBe(201);
  const sent = await received(page, worker);
  expect(sent).toContain('"a"');
  expect(sent).not.toContain('418');
  expect(sent).not.toContain('419');

  const bed = await openBed(context, worker);
  const data = (await stored(worker)) as { mocks: MockData[]; scenes: { id: string; name: string; enabled: boolean }[] };
  await run(bed, 'updateScene', data.scenes[0], { ...data.scenes[0], enabled: true });
  await expect.poll(() => call(page, '/api/scened'), { timeout: 1000 }).toBe(419);
  await run(bed, 'updateMock', data.mocks[0], { ...data.mocks[0], enabled: true });
  await expect.poll(() => call(page, '/api/off'), { timeout: 1000 }).toBe(418);
});

test('AC-9: saved data and working mocks survive a service worker restart', async ({ context, worker, site }) => {
  await seed(worker, file([proofMock()]));
  const before = await stored(worker);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const versions: { versionId: string; runningStatus: string }[] = [];
  cdp.on('ServiceWorker.workerVersionUpdated', (e) => versions.push(...(e as { versions: typeof versions }).versions));
  await cdp.send('ServiceWorker.enable');
  await expect.poll(() => versions.length).toBeGreaterThan(0);
  for (const v of versions) await cdp.send('ServiceWorker.stopWorker', { versionId: v.versionId });
  // Mocks work with the worker stopped: the page script and bridge need only storage.
  await page.goto(site.url);
  expect(await result(page)).toEqual([[200, 1], [503, 2]]);
  expect(site.apiHits).toBe(0);
  // Wake the worker from an extension page; it starts again and sees the same data.
  const bed = await openBed(context, worker);
  await bed.evaluate(() => chrome.runtime.sendMessage({ type: 'wake' }));
  await expect.poll(() => versions.at(-1)?.runningStatus, { timeout: 10_000 }).toBe('running');
  expect(versions.map((v) => v.runningStatus).join()).toMatch(/stopped.*running$/); // it stopped, then started again
  const again = context.serviceWorkers().at(-1)!;
  expect(await stored(again)).toEqual(before);
  expect(((await run(bed, 'read')) as unknown as { ok: boolean }).ok).toBe(true);
  await page.reload();
  expect(await result(page)).toEqual([[200, 1], [503, 2]]);
});

test('AC-9: saved data survives a browser restart and mocks work', async ({ site }, info) => {
  const profile = info.outputPath('profile');
  const first = await launch(profile);
  const worker = first.serviceWorkers()[0] ?? (await first.waitForEvent('serviceworker'));
  await expect.poll(() => registered(worker)).toBe(2);
  await seed(worker, file([proofMock(), A], [{ id: 's', name: 'S', enabled: true }]));
  const before = await stored(worker);
  await first.close();
  const second = await launch(profile);
  try {
    const again = second.serviceWorkers()[0] ?? (await second.waitForEvent('serviceworker'));
    expect(await stored(again)).toEqual(before);
    await expect.poll(() => registered(again)).toBe(2);
    const page = await second.newPage();
    await page.goto(site.url);
    expect(await result(page)).toEqual([[200, 1], [503, 2]]);
    expect(await call(page, '/api/a')).toBe(201);
  } finally {
    await second.close();
  }
});

test('AC-10: an open page uses changes within 1 second, keeps cue positions of unchanged mocks, restarts the others', async ({ context, worker, site }) => {
  await seed(worker, file([A, B]));
  const page = await context.newPage();
  await page.goto(site.url);
  expect([await call(page, '/api/a'), await call(page, '/api/a'), await call(page, '/api/b'), await call(page, '/api/b')]).toEqual([201, 202, 301, 302]);
  const answered = await page.evaluate(async () => {
    const r = await fetch('/api/a');
    return { r: (window as unknown as { held: Response }).held = r, status: r.status };
  });
  expect(answered.status).toBe(203);

  const bed = await openBed(context, worker);
  const started = Date.now();

  // A new mock is used within a second, without a reload.
  expect((await run(bed, 'createMock', cueMock('c', '/api/c', 401, 402))).ok).toBe(true);
  await expect.poll(() => call(page, '/api/c'), { timeout: 1000 }).toBe(401);
  expect(Date.now() - started).toBeLessThan(2500);

  // Editing B restarts B; A is unchanged and keeps its place (it stays on its last cue, 203).
  expect((await run(bed, 'updateMock', B, { ...B, name: 'B edited' })).ok).toBe(true);
  await expect.poll(() => call(page, '/api/b'), { timeout: 1000 }).toBe(301);
  expect(await call(page, '/api/b')).toBe(302);
  expect(await call(page, '/api/a')).toBe(203);
  // An answered request is unaffected.
  expect(await page.evaluate(async () => (await (window as unknown as { held: Response }).held.json()).cue)).toBe(203);

  // Removed and re-added restarts at cue 1.
  const c = cueMock('c', '/api/c', 401, 402);
  expect(await call(page, '/api/c')).toBe(402);
  await run(bed, 'deleteMock', 'c');
  await expect.poll(() => call(page, '/api/c'), { timeout: 1000 }).toBe(200); // real server
  await run(bed, 'createMock', c);
  await expect.poll(() => call(page, '/api/c'), { timeout: 1000 }).toBe(401);

  // A scene switched off removes its mocks from the page, on restarts them.
  await run(bed, 'createScene', { id: 's', name: 'S', enabled: true });
  const cur = (await stored(worker)) as { mocks: MockData[] };
  await run(bed, 'updateMock', cur.mocks.find((m) => m.id === 'c'), { ...c, sceneId: 's' });
  await expect.poll(() => call(page, '/api/c'), { timeout: 1000 }).toBe(401);
  await run(bed, 'updateScene', { id: 's', name: 'S', enabled: true }, { id: 's', name: 'S', enabled: false });
  await expect.poll(() => call(page, '/api/c'), { timeout: 1000 }).toBe(200);
});

test('AC-11: two panels changing different items both keep their change; an outdated edit is refused', async ({ context, worker }) => {
  await seed(worker, file([A, B], [{ id: 's', name: 'S', enabled: true }]));
  const one = await openBed(context, worker);
  const two = await openBed(context, worker);
  const [r1, r2, r3, r4] = await Promise.all([
    run(one, 'updateMock', A, { ...A, name: 'A from panel 1' }),
    run(two, 'updateMock', B, { ...B, name: 'B from panel 2' }),
    run(one, 'createMock', cueMock('x', '/api/x', 200)),
    run(two, 'updateScene', { id: 's', name: 'S', enabled: true }, { id: 's', name: 'S2', enabled: true }),
  ]);
  expect([r1, r2, r3, r4].map((r) => r?.ok)).toEqual([true, true, true, true]);
  const saved = (await stored(worker)) as { mocks: MockData[]; scenes: { name: string }[] };
  expect(saved.mocks.map((m) => m.name)).toEqual(['A from panel 1', 'B from panel 2', 'x']);
  expect(saved.scenes[0]?.name).toBe('S2');

  // Panel 2 still holds the old copy of A.
  const stale = await run(two, 'updateMock', A, { ...A, name: 'A from panel 2' });
  expect(stale.ok).toBe(false);
  expect(stale.error?.type).toBe('conflict');
  expect(stale.error?.message).toContain('changed elsewhere');
  expect(((await stored(worker)) as { mocks: MockData[] }).mocks[0]?.name).toBe('A from panel 1');
});

test('AC-13: broken or newer stored data gives the page no mocks, shows the warning and is never overwritten', async ({ context, worker, site }) => {
  for (const bad of [{ version: 1, mocks: [{ id: 'x' }], scenes: [] }, { version: 2, mocks: [], scenes: [] }]) {
    await seed(worker, bad);
    const page = await context.newPage();
    const started = Date.now();
    await page.goto(site.url);
    expect(await result(page)).toEqual([[200, 'real'], [200, 'real']]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    await expect.poll(() => badge(worker, site.url)).toBe('!');
    const bed = await openBed(context, worker);
    const refused = await run(bed, 'createMock', proofMock());
    expect(refused.ok).toBe(false);
    expect(['broken', 'newer-version']).toContain(refused.error?.type);
    expect(await stored(worker)).toEqual(bad);
    await page.close();
    await bed.close();
  }
});

test('AC-19: page URL is the address of the frame that makes the request', async ({ context, worker, site }) => {
  const inFrame = { ...cueMock('f', API, 201), match: { pageUrl: { type: 'exact', value: '/inner' }, url: { type: 'exact', value: API } } };
  await seed(worker, file([{ ...inFrame, sequence: { pick: 'order', cues: [{ type: 'response', status: 200, json: { cue: 'inner' } }] } }]));
  const page = await context.newPage();
  await page.goto(site.url + 'framed');
  const frame = page.frames().find((f) => f.url().endsWith('/inner'))!;
  await frame.waitForFunction(() => 'result' in window);
  expect(await frame.evaluate(() => (window as unknown as { result: Promise<unknown> }).result)).toBe('inner');
  // The top page has another address, so the same request is not mocked there.
  expect(await result(page)).toBe('real');
});

test('data written without a page copy gets one from the worker and then works', async ({ context, worker, site }) => {
  await worker.evaluate(async (data) => {
    await chrome.storage.local.remove('stubstage:live');
    await chrome.storage.local.set({ 'stubstage:data': data });
  }, file([proofMock()]));
  await expect.poll(() => worker.evaluate(async () => 'stubstage:live' in (await chrome.storage.local.get()))).toBe(true);
  const page = await context.newPage();
  await page.goto(site.url);
  expect(await result(page)).toEqual([[200, 1], [503, 2]]);
});
