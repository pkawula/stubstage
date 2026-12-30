import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import type { Page, Worker } from '@playwright/test';
import { badge, expect, file, seed, stored } from './fixtures';
import { cue, mock, open, reply, test } from './rig';
import { LOG_MENU, more, openMore, pick } from './ui';

// Issue 15 (run B): the request log, in a real browser (AC-9 to AC-17).

interface Entry {
  k: string;
  time: number;
  method: string;
  url: string;
  origin: string;
  kind: 'fetch' | 'xhr';
  who: 'mock' | 'real' | 'missed' | 'aborted';
  mockId?: string;
  mockName?: string;
  cue?: number;
  cueType?: string;
  status?: number;
  reason?: string;
  notes?: string[];
}
interface Rec { seen: number; dropped: number; entries: Entry[] }

const tabOf = (worker: Worker, url: string) => worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))!.id!, url);
const recordOf = (worker: Worker, tab: number): Promise<Rec> =>
  worker.evaluate(async (k) => ((await chrome.storage.session.get(k))[k] as Rec | undefined) ?? { seen: 0, dropped: 0, entries: [] }, `stubstage:log:${tab}`);
const waitSeen = async (worker: Worker, tab: number, seen: number): Promise<Rec> => {
  await expect.poll(async () => (await recordOf(worker, tab)).seen, { timeout: 15_000 }).toBe(seen);
  return recordOf(worker, tab);
};
const extensionId = (worker: Worker) => new URL(worker.url()).host;
const messages = async (worker: Worker) => worker.evaluate(() => (globalThis as unknown as { stubstageMessages: string[] }).stubstageMessages);
const marks = (page: Page) => page.evaluate(() => performance.getEntriesByType('mark').map((m) => m.name));

/** One request of each kind against `base`: fetch, async XHR and sync XHR. */
const send = (page: Page, base: string, path: string) =>
  page.evaluate(
    async ([b, p]) => {
      const url = `${b}${p}`;
      const out: number[] = [];
      out.push((await fetch(url)).status);
      out.push(
        await new Promise<number>((resolve) => {
          const x = new XMLHttpRequest();
          x.open('GET', url);
          x.onloadend = () => resolve(x.status);
          x.send();
        }),
      );
      const s = new XMLHttpRequest();
      s.open('GET', url, false);
      s.send();
      out.push(s.status);
      return out;
    },
    [base, path] as const,
  );

const echo = (id = 'm') => mock(id, '/api/echo', cue(reply({ status: 201, json: { via: 'mock' } })));

test.describe('AC-9: one entry for each request', () => {
  test('fetch, async XHR and sync XHR: mocked, real, and with no mocks at all', async ({ context, worker, rig }) => {
    const page = await open(context, worker, rig, [echo()]);
    const tab = await tabOf(worker, rig.url + '/');
    expect(await send(page, rig.url, '/api/echo')).toEqual([201, 201, 201]);
    expect(await send(page, rig.url, '/api/doc')).toEqual([200, 200, 200]);
    const rec = await waitSeen(worker, tab, 6);
    expect(rec.entries.map((e) => [e.kind, e.method, e.url.replace(rig.url, ''), e.who, e.mockId ?? null, e.cue ?? null, e.status ?? null])).toEqual([
      ['fetch', 'GET', '/api/echo', 'mock', 'm', 1, 201],
      ['xhr', 'GET', '/api/echo', 'mock', 'm', 1, 201],
      ['xhr', 'GET', '/api/echo', 'mock', 'm', 1, 201],
      ['fetch', 'GET', '/api/doc', 'real', null, null, null],
      ['xhr', 'GET', '/api/doc', 'real', null, null, null],
      ['xhr', 'GET', '/api/doc', 'real', null, null, null],
    ]);
    expect(rec.entries.every((e) => e.origin === rig.url)).toBe(true);
    // No mocks at all: the engine does nothing to the request, and each request still has one entry.
    await seed(worker, file([]));
    const empty = await context.newPage();
    await empty.goto(rig.url + '/empty');
    const tab2 = await tabOf(worker, rig.url + '/empty');
    expect(await send(empty, rig.url, '/api/doc')).toEqual([200, 200, 200]);
    const none = await waitSeen(worker, tab2, 3);
    expect(none.entries.map((e) => [e.kind, e.who])).toEqual([['fetch', 'real'], ['xhr', 'real'], ['xhr', 'real']]);
  });

  test('frames, also a frame of another allowed site, and parallel calls', async ({ context, worker, rig }) => {
    const page = await open(context, worker, rig, [echo()], '/frame');
    const tab = await tabOf(worker, rig.url + '/frame');
    await page.evaluate(async (two) => {
      const frame = document.createElement('iframe');
      frame.src = `${two}/blank`;
      document.body.append(frame);
      await new Promise((r) => (frame.onload = r));
    }, rig.two);
    const frames = page.frames().filter((f) => f !== page.mainFrame());
    expect(frames).toHaveLength(2);
    for (const f of frames) await f.waitForLoadState();
    const second = frames.find((f) => f.url().startsWith(rig.two))!;
    expect(await second.evaluate(async (u) => (await fetch(u)).status, `${rig.url}/api/echo`)).toBe(201);
    const first = frames.find((f) => f !== second)!;
    expect(await first.evaluate(async (u) => (await fetch(u)).status, `${rig.url}/api/echo`)).toBe(201);
    const many = await page.evaluate(async (u) => (await Promise.all(Array.from({ length: 40 }, (_, i) => fetch(`${u}/api/doc?i=${i}`)))).length, rig.url);
    expect(many).toBe(40);
    const rec = await waitSeen(worker, tab, 42);
    expect(rec.entries.filter((e) => e.url.includes('/api/echo')).map((e) => e.origin).sort()).toEqual([rig.two, rig.url].sort());
    expect(new Set(rec.entries.filter((e) => e.url.includes('/api/doc')).map((e) => e.url)).size).toBe(40);
    expect(rec.entries.filter((e) => e.url.includes('/api/doc')).every((e) => e.who === 'real')).toBe(true);
    expect(rec.dropped).toBe(0);
  });

  test('missed (the mocks came late), aborted before a choice, and a note that comes later', async ({ context, worker, rig }) => {
    await seed(worker, file([echo(), mock('patch', '/api/patch', { ...cue({ type: 'real' }), request: { body: { type: 'json-patch', ops: [{ op: 'replace', path: '/a', value: 1 }] } } })]));
    await worker.evaluate(() => chrome.storage.local.set({ testDelayMs: 1500 }));
    const page = await context.newPage();
    await page.goto(rig.url + '/late');
    const tab = await tabOf(worker, rig.url + '/late');
    const late = await page.evaluate(async (b) => {
      const ctl = new AbortController();
      const aborted = fetch(`${b}/api/echo`, { signal: ctl.signal }).then(() => 'done', (e: Error) => e.name);
      ctl.abort();
      const real = (await fetch(`${b}/api/echo`)).status; // waits 300 ms, then the real server answers
      const s = new XMLHttpRequest();
      s.open('GET', `${b}/api/echo`, false);
      s.send();
      return [await aborted, real, s.status];
    }, rig.url);
    expect(late).toEqual(['AbortError', 200, 200]);
    const rec = await waitSeen(worker, tab, 3);
    expect(rec.entries.map((e) => [e.kind, e.who, e.reason ?? null])).toEqual([
      ['fetch', 'aborted', null],
      ['fetch', 'missed', 'The mocks had not arrived in time'],
      ['xhr', 'missed', 'A sync request cannot wait for the mocks'],
    ]);
    expect(await badge(worker, rig.url + '/late')).toBe('!');
    // A note for the same entry: the body is not JSON, so the change is not made.
    await worker.evaluate(() => chrome.storage.local.remove('testDelayMs'));
    const ok = await context.newPage();
    await ok.goto(rig.url + '/ok');
    const tab2 = await tabOf(worker, rig.url + '/ok');
    await ok.evaluate((b) => fetch(`${b}/api/patch`, { method: 'POST', body: 'not json: top-secret-body' }).then((r) => r.status), rig.url);
    const noted = await waitSeen(worker, tab2, 1);
    await expect.poll(async () => (await recordOf(worker, tab2)).entries[0]?.notes).toEqual(['Request body not changed']);
    expect(noted.entries).toHaveLength(1);
    expect(JSON.stringify(await recordOf(worker, tab2))).not.toContain('top-secret-body');
  });
});

test('AC-10 and AC-11: only the allowed fields, no headers, bodies or secrets; addresses masked before they leave the page', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [mock('m', '/api/echo', cue(reply({ status: 202, json: { token: 'body-secret-1' }, headers: { 'x-secret': 'header-secret-1' } })))]);
  const tab = await tabOf(worker, rig.url + '/');
  await page.evaluate(async (b) => {
    await fetch(`${b}/api/echo?token=query-secret-1&Api_Key=query-secret-2&q=ok#frag-secret-1`, { method: 'POST', headers: { authorization: 'Bearer header-secret-2', cookie: 'a=b' }, body: 'body-secret-2' });
    await fetch(`${b}/api/doc?session=query-secret-3&n=1`, { headers: { 'x-api-key': 'header-secret-3' } });
    const x = new XMLHttpRequest();
    x.open('GET', `${b.replace('//', '//user:pass-secret-1@')}/api/doc?sig=query-secret-4`);
    x.send();
    await new Promise((r) => (x.onloadend = r));
  }, rig.url);
  const rec = await waitSeen(worker, tab, 3);
  expect(rec.entries.map((e) => e.url.replace(rig.url, ''))).toEqual(['/api/echo?token=***&Api_Key=***&q=ok', '/api/doc?session=***&n=1', '/api/doc?sig=***']);
  const text = JSON.stringify(rec);
  expect(text).not.toMatch(/secret-\d|Bearer|cookie|frag-secret|pass-secret/);
  const allowed = new Set(['k', 'time', 'method', 'url', 'origin', 'kind', 'who', 'mockId', 'mockName', 'cue', 'cueType', 'status', 'reason', 'next', 'notes']);
  for (const e of rec.entries) expect(Object.keys(e).every((k) => allowed.has(k)), JSON.stringify(e)).toBe(true);
  expect(rec.entries[0]).toMatchObject({ who: 'mock', status: 202, method: 'POST' });
  expect(rec.entries[1]).not.toHaveProperty('status'); // a real request has no status
  // What the bridge sent to the worker was already masked.
  expect((await messages(worker)).join('\n')).not.toMatch(/query-secret|frag-secret|pass-secret|header-secret|body-secret/);
});

test.describe('AC-12: where the log lives', () => {
  test('only in session storage; survives a reload and a worker stop; goes on Clear and tab close; content scripts cannot read it', async ({ context, worker, rig }) => {
    const page = await open(context, worker, rig, [echo()]);
    const tab = await tabOf(worker, rig.url + '/');
    await send(page, rig.url, '/api/echo');
    await waitSeen(worker, tab, 3);
    expect(await worker.evaluate(async () => Object.keys(await chrome.storage.local.get(null)).filter((k) => k.includes('log')))).toEqual([]);
    expect(Object.keys(await worker.evaluate(async () => chrome.storage.session.get(null)))).toContain(`stubstage:log:${tab}`);
    // a reload keeps it and goes on
    await page.reload();
    await send(page, rig.url, '/api/echo');
    expect((await waitSeen(worker, tab, 6)).entries).toHaveLength(6);
    // a worker stop keeps it, and the new worker goes on
    const cdp = await context.newCDPSession(page);
    await cdp.send('ServiceWorker.enable');
    await cdp.send('ServiceWorker.stopAllWorkers');
    expect((await send(page, rig.url, '/api/echo')).length).toBe(3);
    await expect.poll(async () => (await recordOf(context.serviceWorkers().at(-1)!, tab)).seen, { timeout: 15_000 }).toBe(9);
    const live = context.serviceWorkers().at(-1)!;
    expect((await recordOf(live, tab)).entries).toHaveLength(9);
    // the bridge is a content script: it cannot read session storage
    const seen = await marks(page);
    expect(seen).toContain('ss-session-closed');
    expect(seen).not.toContain('ss-session-readable');
    // Clear (from an extension page) empties it
    const bed = await context.newPage();
    await bed.goto(`chrome-extension://${extensionId(live)}/sidepanel.html?tab=${tab}`);
    await bed.getByRole('tab', { name: 'Log' }).click();
    await pick(bed, LOG_MENU, 'Clear');
    await expect.poll(async () => (await recordOf(live, tab)).seen).toBe(0);
    await expect(bed.getByText('No requests yet')).toBeVisible();
    // new requests count again; closing the tab removes the log
    await send(page, rig.url, '/api/echo');
    await waitSeen(live, tab, 3);
    await page.close();
    await expect.poll(async () => Object.keys(await live.evaluate(async () => chrome.storage.session.get(null))).filter((k) => k.startsWith('stubstage:log:'))).toEqual([]);
  });
});

test.describe('AC-13: limits', () => {
  test('newest 1,000 entries of a tab, seen and dropped counted, and tab counters still work at the limit', async ({ context, worker, rig }) => {
    const counted = mock('c', '/api/count', { sequence: { pick: 'order', count: 'tab', cues: [reply({ status: 201 }), reply({ status: 202 }), reply({ status: 203 })] } });
    const page = await open(context, worker, rig, [echo(), counted]);
    const tab = await tabOf(worker, rig.url + '/');
    await page.evaluate(async (b) => {
      for (let i = 0; i < 1200; i += 100) await Promise.all(Array.from({ length: 100 }, (_, j) => fetch(`${b}/api/echo?i=${i + j}`)));
    }, rig.url);
    const rec = await waitSeen(worker, tab, 1200);
    expect([rec.entries.length, rec.dropped]).toEqual([1000, 200]);
    const statuses = await page.evaluate(async (b) => [(await fetch(`${b}/api/count`)).status, (await fetch(`${b}/api/count`)).status, (await fetch(`${b}/api/count`)).status], rig.url);
    expect(statuses).toEqual([201, 202, 203]);
    const after = await waitSeen(worker, tab, 1203);
    expect(after.entries).toHaveLength(1000);
    expect(after.entries.at(-1)).toMatchObject({ mockId: 'c', cue: 3, status: 203 });
  });
});

/** Runs `count` requests (mocked answers or real ones) in batches of 100 and returns the ms they took. */
const burst = async (page: Page, url: string, count: number) => {
  await page.bringToFront(); // a hidden tab runs slower: both pages must be in front when measured
  return page.evaluate(
    async ([u, n]) => {
      const started = performance.now();
      for (let i = 0; i < (n as number); i += 100) await Promise.all(Array.from({ length: 100 }, () => fetch(u as string).then((r) => r.arrayBuffer())));
      return performance.now() - started;
    },
    [url, count] as const,
  );
};
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

test.describe('AC-14: 10,000 requests', () => {
  test.setTimeout(600_000);
  for (const kind of ['real', 'mocked'] as const) {
    test(`${kind} requests: each counted once, time added by the log within its limit over 5 runs, no log task over 50 ms, at most 200 rows`, async ({ context, worker, rig }) => {
      await seed(worker, file([mock('m', '/api/echo', cue(reply({ status: 200, text: 'ok' })))]));
      const off = await context.newPage();
      await off.addInitScript(() => void ((window as unknown as { __ssLogOff: boolean }).__ssLogOff = true));
      await off.goto(rig.url + '/off');
      const on = await context.newPage();
      await on.goto(rig.url + '/on');
      const tab = await tabOf(worker, rig.url + '/on');
      const url = kind === 'mocked' ? `${rig.url}/api/echo` : `${rig.url}/plain`;
      await burst(on, url, 500); // warm up both
      await burst(off, url, 500);
      let seen = 500;
      await waitSeen(worker, tab, seen);
      const ons: number[] = [];
      const offs: number[] = [];
      for (let run = 0; run < 5; run++) {
        // alternate, so a slow moment of the machine hits both
        const first = run % 2 === 0 ? on : off;
        const second = run % 2 === 0 ? off : on;
        const a = await burst(first, url, 10_000);
        const b = await burst(second, url, 10_000);
        (first === on ? ons : offs).push(a);
        (second === on ? ons : offs).push(b);
        seen += 10_000;
        const rec = await waitSeen(worker, tab, seen);
        // each request is counted once, in the log or as dropped
        expect(rec.entries.length + rec.dropped).toBe(rec.seen);
        expect(rec.entries.length).toBe(1000);
      }
      const ratio = median(ons) / median(offs);
      const stats = await worker.evaluate(() => (globalThis as unknown as { stubstageLogStats: { tasks: number; maxMs: number } }).stubstageLogStats);
      console.log(`AC-14 ${kind}: median on ${median(ons).toFixed(0)} ms, off ${median(offs).toFixed(0)} ms, ratio ${ratio.toFixed(3)}; log tasks ${stats.tasks}, longest ${stats.maxMs.toFixed(1)} ms; runs on ${ons.map((x) => x.toFixed(0))} off ${offs.map((x) => x.toFixed(0))}`);
      // Amendment 1: an answer made inside the page takes about 7 µs, so a ratio says little; the cost per request is limited instead.
      if (kind === 'real') expect(ratio).toBeLessThanOrEqual(1.1);
      else expect((median(ons) - median(offs)) / 10_000).toBeLessThanOrEqual(0.01);
      expect(stats.maxMs).toBeLessThan(50);
      // the panel draws at most 200 rows of the 1,000 entries
      const bed = await context.newPage();
      await bed.goto(`chrome-extension://${extensionId(worker)}/sidepanel.html?tab=${tab}`);
      await bed.getByRole('tab', { name: 'Log' }).click();
      await expect(bed.getByRole('list', { name: 'Requests' }).getByRole('listitem').first()).toBeVisible();
      expect(await bed.getByRole('list', { name: 'Requests' }).getByRole('listitem').count()).toBe(200);
      await expect(bed.getByRole('status')).toContainText(`${seen} requests, ${seen - 1000} dropped`);
    });
  }
});

/** Dispatches an event on the page's document, as a hostile page would. */
const forge = (page: Page, name: string, detail: string) => page.evaluate(([n, d]) => document.dispatchEvent(new CustomEvent(n!, { detail: d })), [name, detail] as const);
const secretOf = async (page: Page) => (await marks(page)).find((n) => n.startsWith('ss-secret:'))!.slice('ss-secret:'.length);

test.describe('AC-15: forged messages and a failing worker', () => {
  test('forged or badly shaped entries are ignored; tab, frame and origin come from the sender', async ({ context, worker, rig }) => {
    const page = await open(context, worker, rig, [echo()], '/forged');
    const tab = await tabOf(worker, rig.url + '/forged');
    const secret = await secretOf(page);
    const good = { n: 900, time: 1, method: 'GET', url: 'https://good.test/x', kind: 'fetch', who: 'real' };
    const before = JSON.stringify(await recordOf(worker, tab));
    // wrong or old names: the bridge does not listen
    await forge(page, 'stubstage:log', JSON.stringify(good));
    await forge(page, `stubstage:${'0'.repeat(32)}:log`, JSON.stringify(good));
    // right name, bad shape: headers, bodies, extra keys, a tab id, an origin, __proto__, not JSON, too big, wrong types
    const bad = [
      { ...good, headers: { a: 'b' } }, { ...good, body: 'x' }, { ...good, tabId: 99 }, { ...good, origin: 'http://evil.test' }, { ...good, frameId: 5 }, { ...good, who: 'nobody' }, { ...good, url: 5 }, { ...good, url: `https://a.test/${'x'.repeat(2100)}` },
      { ...good, n: -1 }, { ...good, status: 99 }, { ...good, kind: 'beacon' },
    ];
    for (const b of bad) await forge(page, `stubstage:${secret}:log`, JSON.stringify(b));
    await forge(page, `stubstage:${secret}:log`, '{"n":1,"__proto__":{"x":1}}');
    await forge(page, `stubstage:${secret}:log`, 'not json');
    await forge(page, `stubstage:${secret}:log`, JSON.stringify(Array.from({ length: 3 }, () => good)));
    await forge(page, `stubstage:${secret}:log`, JSON.stringify({ ...good, url: 'x'.repeat(5000) }));
    await page.waitForTimeout(600);
    expect(JSON.stringify(await recordOf(worker, tab))).toBe(before);
    // Even a well-formed entry from the page (it knows the secret) lands in its own tab, with the frame's origin from the sender.
    await forge(page, `stubstage:${secret}:log`, JSON.stringify(good));
    const rec = await waitSeen(worker, tab, 1);
    expect(rec.entries[0]).toMatchObject({ url: 'https://good.test/x', origin: rig.url });
    const others = await worker.evaluate(async (t) => Object.keys(await chrome.storage.session.get(null)).filter((k) => k.startsWith('stubstage:log:') && k !== `stubstage:log:${t}`), tab);
    expect(others).toEqual([]);
  });

  for (const fault of ['throw', 'hang'] as const) {
    test(`a worker that ${fault === 'throw' ? 'fails' : 'never answers'} on the log changes no request, and tab counters still work`, async ({ context, worker, rig }) => {
      const counted = mock('c', '/api/count', { sequence: { pick: 'order', count: 'tab', cues: [reply({ status: 201 }), reply({ status: 202 }), reply({ status: 203 })] } });
      await worker.evaluate((f) => void ((globalThis as unknown as { stubstageLogFault: string }).stubstageLogFault = f), fault);
      const page = await open(context, worker, rig, [echo(), counted]);
      const started = Date.now();
      const out = await page.evaluate(async (b) => {
        const r = [(await fetch(`${b}/api/echo`)).status, (await fetch(`${b}/api/doc`)).status, (await fetch(`${b}/api/count`)).status, (await fetch(`${b}/api/count`)).status];
        const x = new XMLHttpRequest();
        x.open('GET', `${b}/api/echo`, false);
        x.send();
        return [...r, x.status];
      }, rig.url);
      expect(out).toEqual([201, 200, 201, 202, 201]);
      expect(Date.now() - started).toBeLessThan(3000);
      await page.waitForTimeout(400);
      const tab = await tabOf(worker, rig.url + '/');
      expect((await recordOf(worker, tab)).seen).toBe(0); // the log got nothing, and nothing else suffered
      expect(await badge(worker, rig.url + '/')).toBe('');
      await worker.evaluate(() => void delete (globalThis as unknown as { stubstageLogFault?: string }).stubstageLogFault);
    });
  }
});

/** Shows entries in the panel's page, as a tab. */
const panel = async (context: import('@playwright/test').BrowserContext, worker: Worker, tab: number) => {
  const bed = await context.newPage();
  await bed.goto(`chrome-extension://${extensionId(worker)}/sidepanel.html?tab=${tab}`);
  await bed.getByRole('tab', { name: 'Log' }).click();
  return bed;
};
const rows = (bed: Page) => bed.getByRole('list', { name: 'Requests' }).getByRole('listitem');

test.describe('AC-16 and AC-17: the side panel', () => {
  test('lists live, newest first; filters by text, method and who; details; missed warning with a count; empty states; keyboard', async ({ context, worker, rig }) => {
    const page = await open(context, worker, rig, [echo()], '/panel');
    const tab = await tabOf(worker, rig.url + '/panel');
    const bed = await panel(context, worker, tab);
    await expect(bed.getByText('No requests yet')).toBeVisible();
    // live: a request shows within 1 second
    await page.evaluate((b) => fetch(`${b}/api/echo?first=1`), rig.url);
    await expect(rows(bed)).toHaveCount(1, { timeout: 1000 });
    await page.evaluate(async (b) => {
      await fetch(`${b}/api/doc?second=1`, { method: 'POST', body: 'x' }).catch(() => {});
      await fetch(`${b}/api/echo?third=1`);
    }, rig.url);
    await expect(rows(bed)).toHaveCount(3, { timeout: 1000 });
    await expect(rows(bed).nth(0)).toContainText('third=1');
    await expect(rows(bed).nth(2)).toContainText('first=1');
    await expect(bed.getByRole('status')).toContainText('3 requests');
    // filters
    await bed.getByLabel('Find a request').fill('SECOND');
    await expect(rows(bed)).toHaveCount(1);
    await expect(rows(bed).first()).toContainText('POST');
    await bed.getByLabel('Find a request').fill('no such request');
    await expect(rows(bed)).toHaveCount(0);
    await expect(bed.getByText('No requests fit the filter')).toBeVisible();
    await bed.getByLabel('Find a request').fill('');
    await bed.getByLabel('Method').selectOption('POST');
    await expect(rows(bed)).toHaveCount(1);
    await bed.getByLabel('Method').selectOption('');
    await bed.getByLabel('Answered by').selectOption('mock');
    await expect(rows(bed)).toHaveCount(2);
    await bed.getByLabel('Answered by').selectOption('');
    // details by click
    await rows(bed).nth(0).getByRole('button').click();
    const details = bed.getByRole('region', { name: 'Details' });
    await expect(details).toContainText('Mocked status');
    await expect(details).toContainText('201');
    await expect(details).toContainText('Cue');
    await expect(details).not.toContainText(/headers|body/i);
    // keyboard only: Tab to a row button and open it with Enter, Space closes it
    await rows(bed).nth(2).getByRole('button').focus();
    await bed.keyboard.press('Enter');
    await expect(details).toContainText('first=1');
    await bed.keyboard.press('Space');
    await expect(details).toHaveCount(0);
    // keyboard reaches the menu, the filter, the selects and the rows in order
    await more(bed, LOG_MENU).focus();
    await bed.keyboard.press('Tab');
    await expect(bed.getByLabel('Find a request')).toBeFocused();
    await bed.getByLabel('Find a request').focus();
    await bed.keyboard.type('echo');
    await expect(rows(bed)).toHaveCount(2);
    await bed.keyboard.press('Tab');
    expect(await bed.evaluate(() => document.activeElement?.tagName)).toBe('SELECT');
    await bed.keyboard.press('Tab');
    expect(await bed.evaluate(() => document.activeElement?.tagName)).toBe('SELECT');
    await bed.keyboard.press('Tab');
    await expect(rows(bed).nth(0).getByRole('button')).toBeFocused();
  });

  test('a missed request has a warning with the reason, and a count', async ({ context, worker, rig }) => {
    await seed(worker, file([echo()]));
    await worker.evaluate(() => chrome.storage.local.set({ testDelayMs: 1500 }));
    const page = await context.newPage();
    await page.goto(rig.url + '/missed');
    const tab = await tabOf(worker, rig.url + '/missed');
    await page.evaluate((b) => fetch(`${b}/api/echo`).then((r) => r.status), rig.url);
    await waitSeen(worker, tab, 1);
    const bed = await panel(context, worker, tab);
    await expect(rows(bed).first()).toContainText('Not mocked: The mocks had not arrived in time');
    await expect(bed.getByRole('status')).toContainText('1 missed');
    await bed.getByLabel('Answered by').selectOption('missed');
    await expect(rows(bed)).toHaveCount(1);
  });

  test('Mock this request saves one switched-off mock with that method, exact host and path and an empty 200 text answer; errors are shown; help says what is kept', async ({ context, worker, rig }) => {
    const page = await open(context, worker, rig, [], '/create');
    const tab = await tabOf(worker, rig.url + '/create');
    await page.evaluate((b) => fetch(`${b}/api/doc?token=secret-1&x=2`, { method: 'PUT', body: 'x' }).catch(() => {}), rig.url);
    await waitSeen(worker, tab, 1);
    const bed = await panel(context, worker, tab);
    await rows(bed).first().getByRole('button').click();
    await bed.getByRole('button', { name: 'Mock this request' }).click();
    // The new mock opens in the editor (gh-13-14 AC-22).
    await expect(bed.getByRole('region', { name: 'Mock editor' })).toBeVisible();
    const data = (await stored(worker)) as { mocks: { enabled: boolean; match: unknown; sequence: unknown }[] };
    expect(data.mocks).toHaveLength(1);
    expect(data.mocks[0]).toMatchObject({
      enabled: false,
      match: { methods: ['PUT'], url: { type: 'exact', value: `${rig.url}/api/doc` } },
      sequence: { pick: 'order', cues: [{ type: 'response', status: 200, text: '' }] },
    });
    // Its errors are shown: stored data that is newer than this version is never written over.
    await worker.evaluate(() => chrome.storage.local.set({ 'stubstage:data': { version: 99, mocks: [], scenes: [] } }));
    await bed.getByRole('button', { name: 'Back to the list' }).click();
    await bed.getByRole('tab', { name: 'Log' }).click();
    await rows(bed).first().getByRole('button').click();
    await bed.getByRole('button', { name: 'Mock this request' }).click();
    await expect(bed.getByRole('alert')).toBeVisible();
    // help
    await bed.getByText('Help', { exact: true }).click();
    await expect(bed.getByText('Mocked requests do not show in DevTools Network')).toBeVisible();
    await expect(bed.getByText(/never keeps headers, bodies or response data/)).toBeVisible();
    await expect(bed.getByText(/Secrets in the path, or under other names, are not hidden/)).toBeVisible();
  });

  /** Picks POST on a log that has one POST request. */
  const pickPost = async (bed: Page) => {
    await expect(rows(bed)).toHaveCount(1);
    await bed.getByLabel('Method').selectOption('POST');
    await expect(rows(bed)).toHaveCount(1);
  };

  test('#266 AC-1, AC-2: a picked method stays shown after Clear and a request of another method, until "Any method" is picked', async ({ context, worker, rig }) => {
    const page = await open(context, worker, rig, [], '/m266');
    const tab = await tabOf(worker, rig.url + '/m266');
    await page.evaluate((b) => fetch(`${b}/api/echo?post=1`, { method: 'POST', body: 'x' }), rig.url);
    await waitSeen(worker, tab, 1);
    const bed = await panel(context, worker, tab);
    const box = bed.getByLabel('Method');
    await pickPost(bed);
    await pick(bed, LOG_MENU, 'Clear');
    await expect(bed.getByText('No requests yet')).toBeVisible();
    await expect(box).toHaveValue('POST');
    await expect(box.locator('option:checked')).toHaveText('POST');
    await page.evaluate((b) => fetch(`${b}/api/echo?get=1`), rig.url);
    await expect(bed.getByText('No requests fit the filter')).toBeVisible();
    await expect(box).toHaveValue('POST');
    await expect(box.locator('option:checked')).toHaveText('POST');
    await expect(rows(bed)).toHaveCount(0);
    await box.selectOption({ label: 'Any method' });
    await expect(rows(bed)).toHaveCount(1);
    await expect(rows(bed).first()).toContainText('get=1');
    await expect(box.locator('option:checked')).toHaveText('Any method');
    await expect(box.locator('option')).toHaveText(['Any method', 'GET']);
  });

  test('#266 AC-3: a picked method stays shown when the panel follows a tab whose log does not have it', async ({ context, worker, rig }) => {
    await seed(worker, file([]));
    /** The page of the tab `make` opens. */
    const opened = async <T,>(make: () => Promise<T>) => {
      const event = context.waitForEvent('page');
      const made = await make();
      const page = await event;
      await page.waitForLoadState();
      return { page, made };
    };
    const first = await opened(() => worker.evaluate(async (u) => (await chrome.windows.create({ url: u, focused: true }))!.id!, `${rig.url}/first266`));
    const win = first.made;
    const second = await opened(() => worker.evaluate(async ([w, u]) => (await chrome.tabs.create({ windowId: w as number, url: u as string, active: false })).id!, [win, `${rig.url}/second266`] as const));
    const tabA = await tabOf(worker, rig.url + '/first266');
    await first.page.evaluate((b) => fetch(`${b}/api/echo?post=1`, { method: 'POST', body: 'x' }), rig.url);
    await waitSeen(worker, tabA, 1);
    await second.page.evaluate((b) => fetch(`${b}/api/echo?get=1`), rig.url);
    await waitSeen(worker, second.made, 1);
    await worker.evaluate((t) => chrome.tabs.update(t, { active: true }), tabA);
    // The panel is in a window of its own, so it does not become the tab it follows.
    const { page: bed } = await opened(() => worker.evaluate(async (u) => void (await chrome.windows.create({ url: u })), `chrome-extension://${extensionId(worker)}/sidepanel.html?window=${win}`));
    await bed.getByRole('tab', { name: 'Log' }).click();
    const box = bed.getByLabel('Method');
    await pickPost(bed);
    await worker.evaluate((t) => chrome.tabs.update(t, { active: true }), second.made);
    await expect(bed.getByText('No requests fit the filter')).toBeVisible();
    await expect(box).toHaveValue('POST');
    await expect(box.locator('option:checked')).toHaveText('POST');
    await expect(rows(bed)).toHaveCount(0);
    await box.selectOption({ label: 'Any method' });
    await expect(rows(bed)).toHaveCount(1);
    await expect(rows(bed).first()).toContainText('get=1');
  });
});

// Issue 166: Copy as JSON and Export JSON.
test.describe('issue 166: the log as JSON', () => {
  interface Out {
    format: string;
    version: number;
    exportedAt: string;
    source: { tool: string; version: string; page?: string };
    seen: number;
    dropped: number;
    filter: Record<string, string> | null;
    entries: { time: string; method: string; url: string; kind: string; who: string; status?: number; mock?: { id: string; name?: string; cue?: number; cueType?: string }; scene?: { id: string; name: string }; reason?: string; frame?: string }[];
  }
  const withScene = (m: ReturnType<typeof echo>) => ({ ...m, sceneId: 'sc', name: 'Echo mock' });
  // Chrome grants no clipboard permission to an extension page in a test: the page's writeText is replaced by one that keeps the text.
  const spy = (bed: Page) =>
    bed.evaluate(() => {
      const w = window as unknown as { copied?: string };
      navigator.clipboard.writeText = (t: string) => ((w.copied = t), Promise.resolve());
    });
  const clipboard = (bed: Page) => bed.evaluate(() => (window as unknown as { copied?: string }).copied ?? '');

  /** A tab with one missed, one mocked (in a scene) and one real request. */
  const setup = async (context: import('@playwright/test').BrowserContext, worker: Worker, rig: { url: string }, path: string) => {
    await seed(worker, { ...file([withScene(echo())]), scenes: [{ id: 'sc', name: 'Scene A', enabled: true }] } as never);
    await worker.evaluate(() => chrome.storage.local.set({ testDelayMs: 1500 }));
    const page = await context.newPage();
    await page.goto(rig.url + path);
    const tab = await tabOf(worker, rig.url + path);
    await page.evaluate((b) => fetch(`${b}/api/echo?missed=1`).then((r) => r.status), rig.url);
    await waitSeen(worker, tab, 1);
    await worker.evaluate(() => chrome.storage.local.remove('testDelayMs'));
    await page.reload();
    await page.evaluate(async (b) => {
      await fetch(`${b}/api/echo?mocked=1`);
      await fetch(`${b}/api/doc?real=1`, { method: 'POST', body: 'x' });
    }, rig.url);
    const rec = await waitSeen(worker, tab, 3);
    return { tab, rec };
  };

  test('AC-4, AC-6: Copy puts pretty JSON of the stored log on the clipboard; filtered, even past 200 rows; a polite status', async ({ context, worker, rig }) => {
    const { tab, rec } = await setup(context, worker, rig, '/copy166');
    const bed = await panel(context, worker, tab);
    await spy(bed);
    await pick(bed, LOG_MENU, 'Copy as JSON');
    await expect(bed.getByRole('status').filter({ hasText: 'entries copied' })).toContainText('3 entries copied');
    const text = await clipboard(bed);
    expect(text).toBe(JSON.stringify(JSON.parse(text), null, 2));
    const out = JSON.parse(text) as Out;
    expect(out).toMatchObject({ format: 'stubstage-log', version: 1, seen: 3, dropped: 0, filter: null, source: { tool: 'extension', page: `${rig.url}/copy166` } });
    expect(out.source.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(out.entries.map((e) => [e.time, e.method, e.url, e.who, e.status ?? null, e.mock?.id ?? null, e.scene?.name ?? null])).toEqual(
      rec.entries.map((e) => [new Date(e.time).toISOString(), e.method, e.url, e.who, e.status ?? null, e.mockId ?? null, e.mockId ? 'Scene A' : null]),
    );
    expect(out.entries.map((e) => e.who)).toEqual(['missed', 'mock', 'real']);
    expect(out.entries[0]!.reason).toBeTruthy();
    expect(JSON.stringify(out)).not.toContain('"k"');

    // A filter: only what fits, and the filter is recorded.
    await bed.getByLabel('Answered by').selectOption('mock');
    await pick(bed, LOG_MENU, 'Copy as JSON');
    await expect(bed.getByRole('status').filter({ hasText: 'copied' })).toContainText('1 entry copied');
    const one = JSON.parse(await clipboard(bed)) as Out;
    expect(one.filter).toEqual({ who: 'mock' });
    expect(one.entries.map((e) => e.who)).toEqual(['mock']);

    // More than 200 entries fit: all are copied, oldest first.
    await worker.evaluate(
      async ([k, base]) => {
        const old = ((await chrome.storage.session.get(k))[k] as { seen: number; dropped: number; entries: object[] });
        const extra = Array.from({ length: 250 }, (_, i) => ({ k: `x${i}`, time: 1000 + i, method: 'GET', url: `https://bulk.test/${i}`, origin: base, kind: 'fetch', who: 'real' }));
        await chrome.storage.session.set({ [k]: { seen: old.seen + 250, dropped: 0, entries: [...extra, ...old.entries] } });
      },
      [`stubstage:log:${tab}`, rig.url] as const,
    );
    await bed.getByLabel('Answered by').selectOption('real');
    await bed.getByLabel('Find a request').fill('bulk.test');
    await expect(rows(bed)).toHaveCount(200);
    await pick(bed, LOG_MENU, 'Copy as JSON');
    await expect(bed.getByRole('status').filter({ hasText: 'copied' })).toContainText('250 entries copied');
    const many = JSON.parse(await clipboard(bed)) as Out;
    expect(many.entries).toHaveLength(250);
    expect(many.entries[0]!.url).toBe('https://bulk.test/0');
    expect(many.entries[249]!.url).toBe('https://bulk.test/249');
    expect(many.filter).toEqual({ text: 'bulk.test', who: 'real' });
  });

  test('AC-5: Export JSON downloads stubstage-log-<time>.json with what Copy gives', async ({ context, worker, rig }) => {
    const { tab } = await setup(context, worker, rig, '/export166');
    const bed = await panel(context, worker, tab);
    await spy(bed);
    await pick(bed, LOG_MENU, 'Copy as JSON');
    const copied = JSON.parse(await clipboard(bed)) as Out;
    const [download] = await Promise.all([bed.waitForEvent('download'), pick(bed, LOG_MENU, 'Export JSON')]);
    expect(download.suggestedFilename()).toMatch(/^stubstage-log-\d{8}-\d{6}\.json$/);
    const path = await download.path();
    const fs = await import('node:fs/promises');
    const saved = JSON.parse(await fs.readFile(path, 'utf8')) as Out;
    expect({ ...saved, exportedAt: '' }).toEqual({ ...copied, exportedAt: '' });
  });

  test('AC-8: Copy and Export are off when the log is empty or nothing fits', async ({ context, worker, rig }) => {
    const page = await open(context, worker, rig, [echo()], '/empty166');
    const tab = await tabOf(worker, rig.url + '/empty166');
    const bed = await panel(context, worker, tab);
    const usable = async (yes: boolean) => {
      await openMore(bed, LOG_MENU);
      for (const name of ['Copy as JSON', 'Export JSON']) await (yes ? expect(bed.getByRole('menuitem', { name })).toBeEnabled() : expect(bed.getByRole('menuitem', { name })).toBeDisabled());
      await bed.keyboard.press('Escape');
    };
    await usable(false);
    await page.evaluate((b) => fetch(`${b}/api/echo`), rig.url);
    await expect(rows(bed)).toHaveCount(1);
    await usable(true);
    await bed.getByLabel('Find a request').fill('no such request');
    await usable(false);
  });

  test('AC-9: a failing clipboard gives an alert and nothing else changes', async ({ context, worker, rig }) => {
    const page = await open(context, worker, rig, [echo()], '/fail166');
    const tab = await tabOf(worker, rig.url + '/fail166');
    await page.evaluate((b) => fetch(`${b}/api/echo`), rig.url);
    await waitSeen(worker, tab, 1);
    const bed = await panel(context, worker, tab);
    await bed.evaluate(() => void (navigator.clipboard.writeText = () => Promise.reject(new Error('denied'))));
    await pick(bed, LOG_MENU, 'Copy as JSON');
    await expect(bed.getByRole('alert')).toContainText('Copying failed');
    await expect(rows(bed)).toHaveCount(1);
    await openMore(bed, LOG_MENU);
    await expect(bed.getByRole('menuitem', { name: 'Copy as JSON' })).toBeEnabled();
  });
});

test.describe('issue 251: one double click makes one mock', () => {
  type Ctx = import('@playwright/test').BrowserContext;
  const count = async (worker: Worker) => ((await stored(worker)) as { mocks: unknown[] }).mocks.length;
  const button = (bed: Page) => bed.getByRole('button', { name: 'Mock this request' });
  const made = (bed: Page) => bed.getByRole('status').filter({ hasText: 'switched off' });
  /** Time for a save that should not happen to show in the store. */
  const settle = (bed: Page) => bed.waitForTimeout(500);

  /** The panel on the Log with one request open. `dirty`: the saved mock "Kept" has unsaved changes in the editor. */
  const opened = async (context: Ctx, worker: Worker, rig: Parameters<typeof open>[2], dirty: boolean) => {
    const page = await open(context, worker, rig, dirty ? [{ ...echo(), name: 'Kept' }] : [], '/d251');
    const tab = await tabOf(worker, rig.url + '/d251');
    await page.evaluate((b) => fetch(`${b}/api/doc`).then((r) => r.status), rig.url);
    await waitSeen(worker, tab, 1);
    const bed = await panel(context, worker, tab);
    if (dirty) {
      await bed.getByRole('tab', { name: 'Mocks' }).click();
      await bed.getByRole('button', { name: 'Open Kept' }).click();
      await bed.getByRole('region', { name: 'Mock editor' }).getByLabel('Name', { exact: true }).fill('Kept changed');
      await bed.getByRole('tab', { name: 'Log' }).click();
    }
    await rows(bed).first().getByRole('button').click();
    return bed;
  };

  test('#251 AC-1: a double click with no unsaved changes stores one mock and opens it', async ({ context, worker, rig }) => {
    const bed = await opened(context, worker, rig, false);
    await button(bed).dblclick();
    await expect(bed.getByRole('tab', { name: 'Mocks' })).toHaveAttribute('aria-selected', 'true');
    await expect(bed.getByRole('region', { name: 'Mock editor' })).toBeVisible();
    await settle(bed);
    expect(await count(worker)).toBe(1);
  });

  test('#251 AC-2: with unsaved changes, a second click of a double or triple click after the save is done makes no mock', async ({ context, worker, rig }) => {
    const bed = await opened(context, worker, rig, true);
    await button(bed).click();
    await expect(made(bed)).toBeVisible();
    expect(await count(worker)).toBe(2);
    await button(bed).hover();
    for (const clickCount of [2, 3]) {
      await bed.mouse.down({ clickCount });
      await bed.mouse.up({ clickCount });
    }
    await settle(bed);
    expect(await count(worker)).toBe(2);
    await expect(bed.getByRole('tab', { name: 'Log' })).toHaveAttribute('aria-selected', 'true');
    await expect(made(bed)).toBeVisible();
    await bed.getByRole('tab', { name: 'Mocks' }).click();
    await expect(bed.getByRole('region', { name: 'Mock editor' }).getByLabel('Name', { exact: true })).toHaveValue('Kept changed');
  });

  test('#251 AC-3: a held Enter makes one mock; a new press makes another', async ({ context, worker, rig }) => {
    const bed = await opened(context, worker, rig, true);
    await button(bed).focus();
    await bed.keyboard.down('Enter');
    await expect.poll(() => count(worker)).toBe(2);
    // the key stays down: these are repeats, sent after the save is done
    await bed.keyboard.down('Enter');
    await bed.keyboard.down('Enter');
    await settle(bed);
    expect(await count(worker)).toBe(2);
    await bed.keyboard.up('Enter');
    await bed.keyboard.press('Enter');
    await expect.poll(() => count(worker)).toBe(3);
    await expect(button(bed)).toBeFocused();
  });

  test('#251 AC-4: after a refused save a separate click saves again', async ({ context, worker, rig }) => {
    const bed = await opened(context, worker, rig, false);
    await worker.evaluate(() => chrome.storage.local.set({ 'stubstage:data': { version: 99, mocks: [], scenes: [] } }));
    await button(bed).click();
    await expect(bed.getByRole('alert')).toBeVisible();
    await seed(worker, file([]));
    await button(bed).click();
    await expect(bed.getByRole('region', { name: 'Mock editor' })).toBeVisible();
    expect(await count(worker)).toBe(1);
  });

  test('#251 AC-4: after a save that throws a separate click saves again', async ({ context, worker, rig }) => {
    const bed = await opened(context, worker, rig, false);
    await bed.evaluate(() => {
      const real = navigator.locks.request;
      navigator.locks.request = (() => {
        navigator.locks.request = real;
        (window as unknown as { threw: boolean }).threw = true;
        return Promise.reject(new Error('no lock'));
      }) as typeof real;
    });
    await button(bed).click();
    await expect.poll(() => bed.evaluate(() => (window as unknown as { threw?: boolean }).threw)).toBe(true);
    expect(await count(worker)).toBe(0);
    await button(bed).click();
    await expect(bed.getByRole('region', { name: 'Mock editor' })).toBeVisible();
    expect(await count(worker)).toBe(1);
  });

  test('#251 AC-5: a later single click on the same request makes a second mock', async ({ context, worker, rig }) => {
    const bed = await opened(context, worker, rig, true);
    await button(bed).click();
    await expect.poll(() => count(worker)).toBe(2);
    await expect(made(bed)).toBeVisible();
    await button(bed).click();
    await expect.poll(() => count(worker)).toBe(3);
  });

  test('#251 AC-5: a separate click while the save still runs is ignored', async ({ context, worker, rig }) => {
    const bed = await opened(context, worker, rig, true);
    await bed.evaluate(() => {
      const real = navigator.locks.request.bind(navigator.locks) as (...a: unknown[]) => Promise<unknown>;
      const gate = new Promise<void>((resolve) => ((window as unknown as { go: () => void }).go = resolve));
      navigator.locks.request = ((...a: unknown[]) => gate.then(() => real(...a))) as typeof navigator.locks.request;
    });
    await button(bed).click();
    await button(bed).click();
    await bed.evaluate(() => (window as unknown as { go: () => void }).go());
    await expect.poll(() => count(worker)).toBe(2);
    await settle(bed);
    expect(await count(worker)).toBe(2);
  });

  test('#251 AC-6: one click, one Enter and one Space each make one mock', async ({ context, worker, rig }) => {
    const bed = await opened(context, worker, rig, true);
    await button(bed).click();
    await expect.poll(() => count(worker)).toBe(2);
    await button(bed).press('Enter');
    await expect.poll(() => count(worker)).toBe(3);
    await button(bed).press('Space');
    await expect.poll(() => count(worker)).toBe(4);
    await settle(bed);
    expect(await count(worker)).toBe(4);
  });
});

/** A real server for one socket or event stream address. It counts what reaches it. */
const liveServer = async () => {
  const hits: string[] = [];
  const open: Socket[] = [];
  const server = createServer((req, res) => {
    hits.push(req.url!);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'access-control-allow-origin': '*' }).write(': real\n\n');
  });
  server.on('upgrade', (req, socket: Socket) => {
    hits.push(req.url!);
    open.push(socket);
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  });
  await new Promise<void>((done) => server.listen(0, done));
  return {
    host: `127.0.0.1:${(server.address() as AddressInfo).port}`,
    hits,
    close: () => {
      for (const s of open) s.destroy();
      server.closeAllConnections();
      server.close();
    },
  };
};

/** Opens a WebSocket or an EventSource in the page, and gives what it saw after `ms`. */
const listen = (page: Page, kind: 'websocket' | 'eventsource', url: string, ms: number) =>
  page.evaluate(
    async ([k, u, ms]) => {
      const c = k === 'websocket' ? new WebSocket(u) : new EventSource(u);
      const seen: string[] = [];
      for (const type of ['open', 'message', 'error', 'close']) c.addEventListener(type, () => seen.push(type));
      await new Promise((r) => setTimeout(r, ms));
      const state = c.readyState;
      seen.push('end');
      c.close();
      return { seen: seen.slice(0, seen.indexOf('end')), state };
    },
    [kind, url, ms] as const,
  );

for (const [first, second, kind, label, scheme] of [
  ['AC-5', 'AC-7', 'websocket', 'WebSocket', 'ws'],
  ['AC-6', 'AC-8', 'eventsource', 'EventSource', 'http'],
] as const) {
  test(`#267 ${first} and ${second}: Mock this request on a ${label} saves a switched-off Stream mock that stays open, and switched on it answers the same address`, async ({ context, worker, rig }) => {
    const live = await liveServer();
    try {
      const address = `${scheme}://${live.host}/live`;
      const page = await open(context, worker, rig, [], '/live');
      const tab = await tabOf(worker, rig.url + '/live');
      expect((await listen(page, kind, `${address}?token=secret-1&q=1`, 300)).seen).toEqual(['open']);
      await waitSeen(worker, tab, 1);
      const bed = await panel(context, worker, tab);
      await rows(bed).first().getByRole('button').click();
      await bed.getByRole('button', { name: 'Mock this request' }).click();
      const editor = bed.getByRole('region', { name: 'Mock editor' });
      await expect(editor).toBeVisible();
      await expect(editor.getByLabel('Cue type')).toHaveValue('stream');
      await expect(editor.getByRole('radio', { name: label, exact: true })).toBeChecked();
      await expect(editor.getByLabel(/After the last step/).locator('option:checked')).toHaveText('Stay open');
      await expect(editor.getByRole('button', { name: 'Add step' })).toBeVisible();
      // AC-10: it stays open, so the editor must not say the stream ends at once.
      await expect(editor.getByText('No steps yet')).toHaveCount(0);
      await expect(bed.getByText('Not saved')).toHaveCount(0);
      const data = (await stored(worker)) as { mocks: { id: string; enabled: boolean; match: unknown; sequence: unknown }[] };
      expect(data.mocks).toHaveLength(1);
      expect(data.mocks[0]).toMatchObject({ enabled: false, match: { methods: ['GET'], url: { type: 'exact', value: address } } });
      expect(data.mocks[0]!.sequence).toEqual({ pick: 'order', cues: [{ type: 'stream', kind, steps: [], end: 'never' }] });

      // Switched on, the same address (also with another query) is answered inside the page.
      await bed.getByRole('button', { name: 'Back to the list' }).click();
      await bed.getByRole('list').getByRole('checkbox').first().click();
      await expect.poll(async () => ((await stored(worker)) as typeof data).mocks[0]!.enabled).toBe(true);
      await page.reload();
      await page.bringToFront();
      const hits = live.hits.length;
      // A WebSocket is watched for 1 s after it opens; an EventSource past its 3 s retry time.
      const out = await listen(page, kind, `${address}?other=2`, kind === 'websocket' ? 1500 : 4000);
      expect(out).toEqual({ seen: ['open'], state: 1 });
      expect(live.hits).toHaveLength(hits);
      const rec = await waitSeen(worker, tab, 2);
      expect(rec.entries.at(-1)).toMatchObject({ who: 'mock', mockId: data.mocks[0]!.id, cue: 1, cueType: 'stream' });
      await bed.bringToFront();
      await bed.getByRole('tab', { name: 'Log' }).click();
      await expect(rows(bed).first()).toContainText(`Mock "GET ${live.host}/live"`);
    } finally {
      live.close();
    }
  });
}
