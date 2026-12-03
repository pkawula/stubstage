import { badge, expect, file, launch, proofMock, registered, result, seed, test, title, API } from './fixtures';

test('mocks the first request in every one of 101 loads (the first, then 100 reloads)', async ({ context, worker, site }) => {
  await seed(worker, file([proofMock()]));
  const page = await context.newPage();
  await page.goto(site.url);
  const results = [await result(page)];
  // Two requests were answered by mocks in each load: the badge says 2 (never `!`), and a reload starts the count again.
  await expect.poll(() => badge(worker, site.url)).toBe('2');
  const badges = [await badge(worker, site.url)];
  for (let i = 0; i < 100; i++) {
    await page.reload();
    results.push(await result(page));
    await expect.poll(() => badge(worker, site.url)).toBe('2');
    badges.push(await badge(worker, site.url));
  }
  expect(results).toEqual(Array(101).fill([[200, 1], [503, 2]]));
  expect(badges).toEqual(Array(101).fill('2'));
  expect(site.apiHits).toBe(0);
});

test('lets requests through and shows a warning when mocks are late', async ({ context, worker, site }) => {
  await seed(worker, file([proofMock()]));
  await worker.evaluate(() => chrome.storage.local.set({ testDelayMs: 1000 }));
  const page = await context.newPage();
  await page.goto(site.url);
  expect(await result(page)).toEqual([[200, 'real'], [200, 'real']]);
  expect(site.apiHits).toBe(2);
  await expect.poll(() => badge(worker, site.url)).toBe('!');
  expect(await title(worker, site.url)).toContain('not mocked');

  // Once the mocks arrive, later requests are mocked.
  await expect.poll(() => page.evaluate(async (u) => (await fetch(u)).json(), API)).toHaveProperty('cue', 2);

  await worker.evaluate(() => chrome.storage.local.set({ testDelayMs: 0 }));
  await page.reload();
  expect(await result(page)).toEqual([[200, 1], [503, 2]]);
  await expect.poll(() => badge(worker, site.url)).toBe('2'); // the `!` is gone: a reload starts the count again
});

for (const fault of ['unreadable', 'garbage'] as const) {
  test(`lets requests through and shows a warning when storage is ${fault === 'unreadable' ? 'unreadable' : 'read but the bridge sends bad data'}`, async ({ context, worker, site }) => {
    await seed(worker, file([proofMock()]));
  await worker.evaluate((f) => chrome.storage.local.set({ testFault: f }), fault);
    const page = await context.newPage();
    const started = Date.now();
    await page.goto(site.url);
    expect(await result(page)).toEqual([[200, 'real'], [200, 'real']]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(250); // waited for the 300 ms limit (allowing for timer skew)
    expect(site.apiHits).toBe(2);
    await expect.poll(() => badge(worker, site.url)).toBe('!');
  });
}

test('leaves fetch alone on a site without access', async ({ context, worker, site }) => {
  const page = await context.newPage();
  await page.goto(site.otherUrl);
  expect(await page.evaluate(() => Function.prototype.toString.call(window.fetch))).toContain('[native code]');
  expect(await result(page)).toEqual([[200, 'real'], [200, 'real']]);
  expect(site.apiHits).toBe(2);
  expect(await worker.evaluate(async () => (await chrome.permissions.getAll()).origins)).not.toContain('http://localhost/*');
});

// Known gap (AC-13, strict proof deferred to issue 44, an installed unlisted build): Chrome drops persisted registrations whenever an unpacked extension is loaded, and an
// unpacked load is the only way to run the extension here. So this test cannot prove that the saved
// registration alone serves the first page; it proves the whole restart path (saved or startup re-registration).
test('mocks the first request on the first page after the browser restarts', async ({ site }, info) => {
  const profile = info.outputPath('profile');
  const first = await launch(profile);
  const worker = first.serviceWorkers()[0] ?? (await first.waitForEvent('serviceworker'));
  await expect.poll(() => registered(worker)).toBe(2);
  await seed(worker, file([proofMock()]));
  await first.close();

  const second = await launch(profile);
  try {
    const again = second.serviceWorkers()[0] ?? (await second.waitForEvent('serviceworker'));
    await expect.poll(() => registered(again)).toBe(2);
    const page = await second.newPage();
    await page.goto(site.url);
    expect(await result(page)).toEqual([[200, 1], [503, 2]]);
    expect(site.apiHits).toBe(0);
  } finally {
    await second.close();
  }
});

// AC-14: nothing is stored on a fresh install, so no request is mocked.
test('a fresh install has no mocks and lets requests through without a warning', async ({ context, worker, site }) => {
  await expect.poll(() => worker.evaluate(async () => 'stubstage:live' in (await chrome.storage.local.get()))).toBe(true);
  // No data; the only thing stored is the empty page copy.
  expect(await worker.evaluate(() => chrome.storage.local.get())).toEqual({ 'stubstage:live': '[]' });
  const page = await context.newPage();
  await page.goto(site.url);
  expect(await result(page)).toEqual([[200, 'real'], [200, 'real']]);
  expect(site.apiHits).toBe(2);
  expect(await badge(worker, site.url)).toBe('');
});
