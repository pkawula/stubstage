import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page, Worker } from '@playwright/test';
import { offSiteOf, sensitiveHeadersOf, type MockDef } from '@stubstage/core/format';
import { expect, file, launch, registered, seed, test as base, type MockData } from './fixtures';

// Redirects and header changes (issue 12), with local servers and real Chrome rules only.

interface Hit { method: string; host: string; url: string; headers: Record<string, string | string[] | undefined> }
interface Net { a: string; two: string; other: string; hits: Hit[] }
const test = base.extend<{ net: Net }>({
  net: async ({}, provide) => {
    const net: Net = { a: '', two: '', other: '', hits: [] };
    const server = createServer((req, res) => {
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': '*' };
      if (req.url!.startsWith('/api')) {
        net.hits.push({ method: req.method!, host: req.headers.host!.split(':')[0]!, url: req.url!, headers: req.headers });
        if (req.url!.startsWith('/api/302')) res.writeHead(302, { ...cors, location: '/api/after' }).end();
        else res.writeHead(200, { ...cors, 'content-type': 'application/json', 'x-real': '1', 'x-drop': '1' }).end(JSON.stringify({ via: 'real', url: req.url }));
      } else res.writeHead(200, { 'content-type': 'text/html' }).end(req.url === '/first' ? '<!doctype html><script>window.result = fetch("/api/first").then((r) => r.json())</script>' : '<!doctype html><p>page');
    });
    await new Promise<void>((done) => server.listen(0, done));
    const { port } = server.address() as AddressInfo;
    Object.assign(net, { a: `http://127.0.0.1:${port}`, two: `http://two.localhost:${port}`, other: `http://localhost:${port}` });
    await provide(net);
    server.close();
  },
});

type Over = Record<string, unknown>;
const mock = (id: string, value: string, over: Over, match: Over = {}): MockData => ({ id, name: id, enabled: true, match: { url: { type: 'exact', value }, ...match }, ...over });
const set = (name: string, value: string) => ({ op: 'set', name, value });
const rules = (worker: Worker) => worker.evaluate(() => chrome.declarativeNetRequest.getDynamicRules());
/** Saves the mocks and waits until Chrome has their rules. Every destination on another site is confirmed first (gh-55). */
async function use(worker: Worker, mocks: MockData[], count: number, limit = 5000) {
  const confirmed = mocks.flatMap((m) => {
    const d = m as unknown as MockDef;
    return [offSiteOf(d)?.key, sensitiveHeadersOf(d)?.key].flatMap((k) => (k === undefined ? [] : [`${m.id}|${k}`]));
  });
  await worker.evaluate((c) => chrome.storage.local.set({ 'stubstage:confirmed': c }), confirmed);
  await seed(worker, file(mocks));
  await expect.poll(async () => (await rules(worker)).length, { timeout: limit }).toBe(count);
}
const viaFetch = (page: Page, url: string, init?: RequestInit) =>
  page.evaluate(async ([u, i]) => {
    const r = await fetch(u as string, i as RequestInit);
    return { status: r.status, url: r.url, headers: Object.fromEntries(r.headers), body: await r.text() };
  }, [url, init] as const);
const viaXhr = (page: Page, url: string, async_ = true) =>
  page.evaluate(
    ([u, a]) =>
      new Promise<{ url: string; drop: string | null; added: string | null }>((done, fail) => {
        const x = new XMLHttpRequest();
        x.open('GET', u as string, a as boolean);
        const end = () => done({ url: x.responseURL, drop: x.getResponseHeader('x-drop'), added: x.getResponseHeader('x-new') });
        x.onerror = fail;
        if (a) x.onload = end;
        x.send();
        if (!a) end();
      }),
    [url, async_] as const,
  );
async function openPage(context: BrowserContext, url: string) {
  const page = await context.newPage();
  await page.goto(url);
  return page;
}
const panelOf = async (context: BrowserContext, worker: Worker) => openPage(context, worker.url().replace(/[^/]*$/, 'sidepanel.html'));
/** Chrome's own site access controls (chrome://extensions), the same a user has: the test build's sites are required ones otherwise. */
async function siteAccess(context: BrowserContext, worker: Worker) {
  const ui = await openPage(context, 'chrome://extensions');
  const id = worker.url().split('/')[2]!;
  const run = (f: string, ...args: unknown[]) => ui.evaluate(([name, a]) => (chrome as unknown as { developerPrivate: Record<string, (...x: unknown[]) => Promise<void>> }).developerPrivate[name as string]!(...(a as unknown[])), [f, args] as const);
  await run('updateExtensionConfiguration', { extensionId: id, hostAccess: 'ON_SPECIFIC_SITES' });
  return { allow: (o: string) => run('addHostPermission', id, o), remove: (o: string) => run('removeHostPermission', id, o) };
}

test('AC-18: redirect, text replacement and query changes reach the real server, for fetch, async and sync XHR', async ({ context, worker, net }) => {
  await use(worker, [
    mock('r', '/api/redirect', { request: { redirect: `${net.two}/api/target?keep=1` } }),
    mock('p', '/x', { request: { replaceUrl: { find: 'old', with: 'new' } } }, { url: { type: 'contains', value: '/old/' } }),
    mock('q', '/api/query', { request: { query: { set: { a: '9 &', n: '' }, remove: ['z'] } } }),
  ], 6); // with the login rule, for the contains url
  const page = await openPage(context, net.a);
  const sent = async (path: string) => {
    net.hits.length = 0;
    const r = await viaFetch(page, path);
    const x = await viaXhr(page, net.a + path);
    const s = await viaXhr(page, net.a + path, false);
    expect(new Set([r.url, x.url, s.url]).size).toBe(1); // no marker shows
    expect(r.url).not.toContain('#');
    expect(new Set(net.hits.map((h) => h.host + h.url)).size).toBe(1);
    expect(net.hits).toHaveLength(3);
    return net.hits[0]!.host + net.hits[0]!.url;
  };
  expect(await sent('/api/redirect?x=1')).toBe('two.localhost/api/target?keep=1');
  expect(await sent('/api/old/a/old/b')).toBe('127.0.0.1/api/new/a/old/b');
  expect(await sent('/api/golden/old/')).toBe('127.0.0.1/api/gnewen/old/');
  expect(await sent('/api/new/old/')).toBe('127.0.0.1/api/new/new/');
  expect(await sent('/api/query?a=1&b=2&a=3&z=1&z=2')).toBe('127.0.0.1/api/query?b=2&a=9+%26&n=');
  expect(await sent('/api/query')).toBe('127.0.0.1/api/query?a=9+%26&n=');
  expect(await sent('/api/untouched?z=1')).toBe('127.0.0.1/api/untouched?z=1');
  // A server redirect after the change stays as the server says.
  await use(worker, [mock('p', '/api/from', { request: { replaceUrl: { find: 'from', with: '302' } } })], 3);
  expect((await viaFetch(page, '/api/from')).url).toBe(`${net.a}/api/after`);
});

test('AC-18: an address change never follows another one, and its own headers go along', async ({ context, worker, net }) => {
  await use(worker, [
    mock('one', '/api/a', { request: { redirect: `${net.two}/api/b`, headers: [set('authorization', 'Bearer T')] }, response: { headers: [set('x-new', '1')] } }),
    mock('two', '/api/b', { request: { redirect: `${net.a}/api/a`, headers: [set('x-two', '1')] } }),
    mock('rep', `${net.a}/api/rep`, { request: { replaceUrl: { find: '127.0.0.1', with: 'two.localhost' }, headers: [set('x-rep', '1')] } }),
    mock('q', '/api/q', { request: { query: { set: { n: '1' } }, headers: [set('x-q', '1')] } }),
  ], 10);
  const page = await openPage(context, net.a);
  const r = await viaFetch(page, '/api/a');
  expect([net.hits[0]!.host + net.hits[0]!.url, net.hits[0]!.headers.authorization, net.hits[0]!.headers['x-two'], r.headers['x-new']]).toEqual(['two.localhost/api/b', 'Bearer T', undefined, '1']);
  net.hits.length = 0;
  await viaFetch(page, '/api/rep');
  expect([net.hits[0]!.host, net.hits[0]!.headers['x-rep']]).toEqual(['two.localhost', '1']);
  net.hits.length = 0;
  await viaFetch(page, '/api/q');
  expect([net.hits[0]!.url, net.hits[0]!.headers['x-q']]).toEqual(['/api/q?n=1', '1']);
  // The same addresses asked directly are not the mock's: no header there.
  net.hits.length = 0;
  await page.evaluate((u) => fetch(u), `${net.two}/api/other`);
  expect(net.hits[0]!.headers.authorization).toBeUndefined();
});

test('AC-19: header add, set and remove in both directions; a response cue sends nothing; preflights are left alone', async ({ context, worker, net }) => {
  const cookies = { op: 'add', name: 'Cookie', value: 'c=3' };
  await use(worker, [
    mock('h', '/api/h', {
      request: { headers: [set('Authorization', 'Bearer T'), set('X-New', 'n'), { op: 'add', name: 'Accept', value: 'x/y' }, { op: 'remove', name: 'x-gone' }, cookies] },
      response: { headers: [set('x-real', '2'), { op: 'remove', name: 'x-drop' }, { op: 'add', name: 'x-new', value: 'a' }, { op: 'add', name: 'x-new', value: 'b' }, set('content-security-policy', "default-src 'none'")] },
    }),
    mock('c', '/api/cue', { request: { headers: [set('X-New', 'n')] }, sequence: { pick: 'order', after: 'real', cues: [{ type: 'response', status: 201, text: 'cue' }] } }),
  ], 2);
  const page = await openPage(context, net.a);
  await page.evaluate(() => void (document.cookie = 'p=1'));
  const r = await viaFetch(page, '/api/h', { headers: { 'x-gone': '1', 'x-kept': '1' } });
  const h = net.hits[0]!.headers;
  expect([h.authorization, h['x-new'], h.accept, h['x-gone'], h['x-kept'], h.cookie]).toEqual(['Bearer T', 'n', '*/*, x/y', undefined, '1', 'p=1; c=3']);
  expect([r.headers['x-real'], r.headers['x-drop'], r.headers['x-new'], r.headers['content-security-policy']]).toEqual(['2', undefined, 'a, b', "default-src 'none'"]);
  expect(await viaXhr(page, '/api/h')).toMatchObject({ drop: null, added: 'a, b' });
  expect(await viaXhr(page, '/api/h', false)).toMatchObject({ drop: null, added: 'a, b' });
  net.hits.length = 0;
  expect(await viaFetch(page, '/api/cue')).toMatchObject({ status: 201, body: 'cue' });
  expect(net.hits).toEqual([]);
  await viaFetch(page, '/api/cue');
  expect(net.hits[0]!.headers['x-new']).toBe('n');
  // Another allowed host: Chrome's preflight is not the page's request.
  net.hits.length = 0;
  await viaFetch(page, `${net.two}/api/h`, { headers: { 'x-kept': '1' } });
  expect(net.hits.map((x) => [x.method, x.headers['x-new']])).toEqual([['OPTIONS', undefined], ['GET', 'n']]);
});

test('AC-20: saved rules work for the first request after a browser restart, without the worker', async ({ net }, info) => {
  const profile = info.outputPath('profile');
  const first = await launch(profile);
  const worker = first.serviceWorkers()[0] ?? (await first.waitForEvent('serviceworker'));
  await expect.poll(() => registered(worker)).toBe(2);
  await use(worker, [mock('m', '/api/first', { request: { redirect: `${net.a}/api/moved` } })], 2);
  // The worker may not touch the rules after this: only what Chrome kept can work.
  await worker.evaluate(async () => chrome.storage.local.set({ testNoRules: true }));
  await first.close();
  const second = await launch(profile);
  try {
    const page = second.pages()[0] ?? (await second.newPage());
    await page.goto(`${net.a}/first`);
    expect(await page.evaluate(() => (window as unknown as { result: Promise<unknown> }).result)).toEqual({ via: 'real', url: '/api/moved' });
    expect(net.hits.map((h) => h.url)).toEqual(['/api/moved']);
  } finally {
    await second.close();
  }
});

test('AC-20: a live edit works within 1 second; a failed update keeps the old rules, shows an error and is retried', async ({ context, worker, net }) => {
  const head = (v: string) => [mock('m', '/api/x', { request: { headers: [set('x-v', v)] } })];
  await use(worker, head('1'), 1);
  const page = await openPage(context, net.a);
  const value = async () => (await viaFetch(page, '/api/x'), net.hits.at(-1)!.headers['x-v']);
  expect(await value()).toBe('1');
  const at = Date.now();
  await seed(worker, file(head('2')));
  await expect.poll(value, { timeout: 1000, intervals: [50] }).toBe('2');
  console.log(`AC-20: live edit took ${Date.now() - at} ms`);
  const panel = await panelOf(context, worker);
  await worker.evaluate(() => void ((globalThis as unknown as { stubstageNetFaults: number }).stubstageNetFaults = 1));
  await seed(worker, file(head('3')));
  await expect(panel.getByRole('alert')).toContainText('The network rules are not up to date', { timeout: 900 });
  expect(await value()).toBe('2');
  await expect.poll(value, { timeout: 3000 }).toBe('3'); // after 1 second
  await expect(panel.getByRole('alert')).toHaveCount(0);
});

test('AC-21: only fetch and XHR from allowed sites; a mock that cannot be used is skipped and the panel says why', async ({ context, worker, net }) => {
  await use(worker, [
    mock('h', '/api/x', { request: { headers: [set('x-v', '1')] } }, { methods: ['GET'] }),
    mock('skip', '/api/body', { request: { headers: [set('x-v', '1')] }, sequence: { pick: 'order', cues: [{ type: 'response', status: 418 }] } }, { body: { contains: 'x' } }),
    mock('big', '/', { request: { headers: [set('x-v', '1')] } }, { url: { type: 'regex', value: '[a-z]{900}' } }),
    mock('page', '/api/page', { request: { headers: [set('x-v', '1')] } }, { pageUrl: { type: 'wildcard', value: 'http://127.0.0.1*' } }),
    mock('port', '/api/port', { request: { headers: [set('x-v', '1')] } }, { pageUrl: { type: 'wildcard', value: `${net.a}/*` } }),
  ], 2);
  const seen = async (page: Page, path: string, init?: RequestInit) => {
    net.hits.length = 0;
    await viaFetch(page, path, init);
    return net.hits.at(-1)!.headers['x-v'];
  };
  const a = await openPage(context, net.a);
  expect([await seen(a, '/api/x'), await seen(a, '/api/x', { method: 'POST', body: 'x' }), await seen(a, '/api/X'), await seen(a, '/api/x2'), await seen(a, '/api/body', { method: 'POST', body: 'x' })]).toEqual(['1', undefined, undefined, undefined, undefined]);
  expect([await seen(a, '/api/page'), await seen(a, '/api/port')]).toEqual(['1', undefined]);
  net.hits.length = 0;
  await a.evaluate(() => new Promise((done) => { const i = new Image(); i.onerror = done; i.src = '/api/x'; }));
  expect(net.hits.map((h) => h.headers['x-v'])).toEqual([undefined]);
  const two = await openPage(context, net.two);
  expect([await seen(two, '/api/x'), await seen(two, '/api/page')]).toEqual(['1', undefined]);
  const other = await openPage(context, net.other); // not allowed, asks an allowed host
  expect(await seen(other, `${net.a}/api/x`)).toBeUndefined();
  const panel = await panelOf(context, worker);
  const row = (name: string) => panel.getByRole('region', { name: 'Redirects and headers' }).getByRole('listitem').filter({ has: panel.getByText(name, { exact: true }) });
  await expect(row('skip')).toContainText('Skipped: match.body');
  await expect(row('port')).toContainText('Skipped: match.pageUrl');
  await expect(row('big')).toContainText('No rule: Chrome cannot use its address pattern');
  await expect(row('h')).toHaveText('h');
  await expect(panel.getByRole('heading', { name: 'Redirects and headers' })).toBeVisible();
  await expect(panel.getByText('Stubstage cannot always see whether Chrome applied a redirect or header change.').first()).toBeVisible();
  await expect(panel.getByText('Redirects and header changes can also affect requests from workers, live event streams and server redirects. A login header may then reach another site you allowed.')).toBeVisible();
});

/** The GET the server got last, after one request from the page by fetch or XHR. */
async function heard(page: Page, net: Net, how: 'fetch' | 'xhr', url: string) {
  net.hits.length = 0;
  await (how === 'fetch' ? viaFetch(page, url) : viaXhr(page, url));
  return net.hits.filter((h) => h.method === 'GET').at(-1)!;
}

test('AC-21 (R-1): a regex url never acts on a fragment, the page\'s own or a marker; other mocks still do', async ({ context, worker, net }) => {
  const head = (name: string, value = '1') => ({ request: { headers: [set(name, value)] } });
  const regex = (value: string) => ({ url: { type: 'regex', value } });
  await use(worker, [
    mock('frag', '/', head('x-frag'), regex('frag')),
    mock('tilde', '/', head('x-tilde'), regex('~')),
    mock('red', '/api/r', { request: { redirect: `${net.two}/api/r2`, headers: [set('x-red', '1')] } }),
    mock('plain', '/api/p', head('x-plain')),
    mock('live', '/', head('x-live'), regex('/api/live$')),
  ], 11);
  const page = await openPage(context, net.a);
  for (const how of ['fetch', 'xhr'] as const) {
    expect((await heard(page, net, how, '/api/live')).headers['x-live'], how).toBe('1');
    expect((await heard(page, net, how, '/api/frag')).headers['x-frag'], how).toBe('1');
    expect((await heard(page, net, how, '/api/a#frag')).headers['x-frag'], how).toBeUndefined();
    expect((await heard(page, net, how, '/api/a#~')).headers['x-tilde'], how).toBeUndefined();
    const r = await heard(page, net, how, '/api/r');
    expect([r.host + r.url, r.headers['x-red'], r.headers['x-tilde']], how).toEqual(['two.localhost/api/r2', '1', undefined]);
    expect((await heard(page, net, how, '/api/p#f')).headers['x-plain'], how).toBe('1');
    // The nit: the page asks for the marked address itself, without the worker's key.
    expect((await heard(page, net, how, `${net.two}/api/r2#~r2`)).headers['x-red'], how).toBeUndefined();
  }
});

test('AC-21 (R-2): login details in an address: no rule acts; fetch refuses such an address', async ({ context, worker, net }) => {
  await use(worker, [
    mock('w', '/', { request: { headers: [set('x-w', '1')] } }, { url: { type: 'wildcard', value: 'http://two*/api/*' } }),
    mock('c', '/', { request: { headers: [set('x-c', '1')] } }, { url: { type: 'contains', value: 'pw@' } }),
    mock('r', '/', { request: { headers: [set('x-r', '1')] } }, { url: { type: 'regex', value: '^http://two' } }),
  ], 7);
  const page = await openPage(context, net.a);
  const login = net.a.replace('://', '://two.localhost:pw@') + '/api/login';
  const x = await heard(page, net, 'xhr', login);
  expect([x.host, x.headers['x-w'], x.headers['x-c'], x.headers['x-r']]).toEqual(['127.0.0.1', undefined, undefined, undefined]);
  const plain = await heard(page, net, 'xhr', `${net.two}/api/login`);
  expect([plain.headers['x-w'], plain.headers['x-r']]).toEqual(['1', '1']);
  expect((await heard(page, net, 'fetch', `${net.two}/api/login`)).headers['x-w']).toBe('1');
  expect(await page.evaluate((u) => fetch(u).then(() => 'sent', (e: Error) => e.name), login)).toBe('TypeError');
});

test('AC-23: a clash warns on both, the earlier mock wins, different headers combine, and the warning goes', async ({ context, worker, net }) => {
  const a = mock('a', '/api/x', { request: { headers: [set('x-v', 'a'), { op: 'add', name: 'accept', value: 'a/a' }] } });
  const b = mock('b', '/x', { request: { headers: [set('x-v', 'b'), set('x-b', 'b'), { op: 'add', name: 'accept', value: 'b/b' }] } }, { url: { type: 'contains', value: '/api/' } });
  const c = mock('c', '/x', { request: { redirect: `${net.a}/api/c` } }, { url: { type: 'exact', value: '/api/r' } });
  const d = mock('d', '/x', { request: { redirect: `${net.a}/api/d` } }, { url: { type: 'wildcard', value: '/api/r*' } });
  await use(worker, [a, b, c, { ...d, match: { url: { type: 'wildcard', value: '/api/r?*' } } }], 6); // with the login rule, for the contains url
  const page = await openPage(context, net.a);
  await viaFetch(page, '/api/x');
  const h = net.hits[0]!.headers;
  expect([h['x-v'], h['x-b'], h.accept]).toEqual(['a', 'b', '*/*, a/a']);
  await viaFetch(page, '/api/y');
  expect(net.hits[1]!.headers['x-v']).toBe('b');
  await viaFetch(page, '/api/r?x');
  expect(net.hits[2]!.url).toBe('/api/c');
  const panel = await panelOf(context, worker);
  const notes = panel.locator('section').getByRole('note');
  await expect(notes).toHaveCount(4);
  await expect(notes.nth(0)).toContainText('Clashes with "b": both change the request header x-v, the request header accept. This mock is earlier');
  await expect(notes.nth(1)).toContainText('Clashes with "a"');
  await seed(worker, file([a, { ...b, enabled: false }, c]));
  await expect(notes).toHaveCount(0);
});

test('AC-24: a paused or removed site loses its rules at once, also with the worker stopped; other sites keep theirs', async ({ context, worker, net }) => {
  await use(worker, [mock('m', '/api/x', { request: { headers: [set('x-v', '1')] } })], 1);
  const a = await openPage(context, net.a);
  const two = await openPage(context, net.two);
  const seen = async (page: Page) => (await viaFetch(page, '/api/x'), net.hits.at(-1)!.headers['x-v']);
  expect([await seen(a), await seen(two)]).toEqual(['1', '1']);
  await worker.evaluate(() => chrome.storage.local.set({ 'stubstage:off': ['http://127.0.0.1/*'] }));
  await expect.poll(() => seen(a), { timeout: 1000, intervals: [50] }).toBeUndefined();
  expect(await seen(two)).toBe('1');
  await worker.evaluate(() => chrome.storage.local.set({ 'stubstage:off': [] }));
  await expect.poll(() => seen(a), { timeout: 1000, intervals: [50] }).toBe('1');

  const access = await siteAccess(context, worker);
  await access.allow('http://127.0.0.1/*');
  await access.allow('http://two.localhost/*');
  await expect.poll(async () => (await rules(worker))[0]?.condition.initiatorDomains).toEqual(['127.0.0.1', 'two.localhost']);
  expect([await seen(a), await seen(two)]).toEqual(['1', '1']);
  const cdp = await context.newCDPSession(a);
  await cdp.send('ServiceWorker.enable');
  await cdp.send('ServiceWorker.stopAllWorkers');
  await access.remove('http://127.0.0.1/*');
  expect(await seen(a)).toBeUndefined(); // the next request, without reload
  expect(await seen(two)).toBe('1');
  const panel = await panelOf(context, worker);
  await expect.poll(() => panel.evaluate(async () => (await chrome.declarativeNetRequest.getDynamicRules())[0]?.condition.initiatorDomains)).toEqual(['two.localhost']);
});

// Chrome's question cannot be answered here: giving and removing access is covered by the fake API tests and a manual check.
test('AC-25: without access to the target host the rule does nothing, and the panel names the host with an Allow button', async ({ context, worker, net }) => {
  await use(worker, [mock('m', `${net.other}/api/x`, { request: { headers: [set('x-v', '1')] } })], 1);
  const a = await openPage(context, net.a);
  await viaFetch(a, `${net.other}/api/x`);
  expect(net.hits.at(-1)!.headers['x-v']).toBeUndefined();
  const panel = await panelOf(context, worker);
  await expect(panel.getByText('This rule needs access to localhost: Chrome changes a request only when')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Allow localhost' })).toBeVisible();
});

test('AC-26: no network change value is in the page copy, the messages or what the page sees; the log names the mock and claims nothing', async ({ context, worker, net }) => {
  const page = await context.newPage();
  await page.addInitScript(() => {
    const seen: string[] = ((window as unknown as { seen: string[] }).seen = []);
    const dispatch = EventTarget.prototype.dispatchEvent;
    EventTarget.prototype.dispatchEvent = function (e) {
      seen.push(`${e.type} ${String((e as CustomEvent).detail)}`);
      return dispatch.call(this, e);
    };
    const parse = JSON.parse;
    JSON.parse = (t: string, ...r: []) => (seen.push(t), parse(t, ...r));
  });
  await use(worker, [
    mock('net', '/api/x', { request: { headers: [set('X-Secret-H', 'SECRET1')], redirect: `${net.a}/api/SECRET2`, query: { set: { SECRET3: 'SECRET4' }, remove: ['SECRET5'] } }, response: { headers: [set('h', 'SECRET6')] } }),
    mock('rep', '/api/rep', { request: { replaceUrl: { find: 'rep', with: 'SECRET7' } } }),
    mock('plain', '/api/plain', { sequence: { pick: 'order', cues: [{ type: 'response', status: 200, text: 'p' }] } }),
  ], 5);
  await page.goto(net.a);
  await viaFetch(page, '/api/plain');
  await viaFetch(page, '/api/x');
  expect(net.hits[0]!.url).toBe('/api/SECRET2?SECRET3=SECRET4');
  await page.waitForTimeout(300);
  const copy = await worker.evaluate(async () => String((await chrome.storage.local.get('stubstage:live'))['stubstage:live']));
  expect(JSON.parse(copy).map((m: { id: string }) => m.id)).toEqual(['net', 'rep', 'plain']);
  expect(copy).not.toContain('SECRET');
  const saw = await page.evaluate(() => (window as unknown as { seen: string[] }).seen.join('\n'));
  expect(saw.length).toBeGreaterThan(0);
  expect(saw).not.toContain('SECRET');
  expect(await worker.evaluate(() => (globalThis as unknown as { stubstageMessages: string[] }).stubstageMessages.join('\n'))).not.toContain('SECRET');
  const session = await worker.evaluate(async () => JSON.stringify(await chrome.storage.session.get(null)));
  expect(session).toContain('"mockName":"net"');
  expect(session).not.toContain('SECRET');
  const tab = await worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)!.id, `${net.a}/`);
  const panel = await openPage(context, worker.url().replace(/[^/]*$/, `sidepanel.html?tab=${tab}`));
  await panel.getByRole('tab', { name: 'Log' }).click();
  await expect(panel.getByText('Real server (mock "net" chosen)')).toBeVisible();
});
