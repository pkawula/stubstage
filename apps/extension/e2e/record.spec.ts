import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import type { RecordedCall } from '@stubstage/core';
import { expect, file, seed, test as base, type Page, type Worker } from './fixtures';

// Issue 22b: page capture for "Record this page" in a real browser. AC-5 (off: nothing read), AC-6 (on: real calls only,
// the page sees the same with and without recording), AC-7 (no request header values or bodies leave the page script),
// AC-8 (the secret channel; a reload, a navigation and a frame are still recorded).
const SECRET = 'SeCrEt-VaLuE-42';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A server frame of a WebSocket (no mask): text, binary or close. */
const frame = (op: number, payload: Buffer) => Buffer.concat([Buffer.from([0x80 | op, payload.length]), payload]);

// The page's calls. It watches its own built-ins: `clone` of a Response and listeners added to a socket or an XHR (it only
// uses `on…` handlers itself), so it can tell whether the page script read anything.
const LAB = `<!doctype html><script>
const counts = { clone: 0, listen: 0 };
const clone = Response.prototype.clone;
Response.prototype.clone = function () { counts.clone++; return clone.call(this); };
const listen = EventTarget.prototype.addEventListener;
EventTarget.prototype.addEventListener = function (type, ...rest) {
  if (this instanceof WebSocket || (this instanceof XMLHttpRequest && type !== 'loadstart')) counts.listen++;
  return listen.call(this, type, ...rest);
};
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const head = (r) => [r.status, r.type, r.headers.get('content-type'), r.headers.get('x-real')];
window.run = async () => {
  const out = {};
  const t0 = performance.now();
  const at = () => Math.round(performance.now() - t0);
  const json = await fetch('/api/json');
  out.json = [...head(json), await json.text()];
  // A body the page never reads.
  const unread = await fetch('/api/unread');
  out.unread = head(unread);
  const bin = await fetch('/api/bin');
  out.bin = [...head(bin), hex(await bin.arrayBuffer())];
  out.mocked = await (await fetch('/api/mocked')).text();
  // A streamed answer, read chunk by chunk with the time each came.
  const sse = await fetch('/api/sse');
  const reader = sse.body.getReader();
  const chunks = [];
  for (;;) { const r = await reader.read(); if (r.done) break; chunks.push([new TextDecoder().decode(r.value), at()]); }
  out.sse = [...head(sse), chunks];
  out.xhr = await new Promise((done) => {
    const x = new XMLHttpRequest();
    x.open('GET', '/api/xhr');
    x.onload = () => done([x.status, x.getResponseHeader('x-real'), x.responseText]);
    x.send();
  });
  out.es = await new Promise((done) => {
    const seen = [];
    const es = new EventSource('/api/es');
    es.onopen = () => seen.push(['open', at()]);
    es.addEventListener('price', (e) => seen.push(['price', e.data, at()]));
    es.onmessage = (e) => {
      seen.push(['message', e.data, e.lastEventId, at()]);
      if (e.data === 'e2') { es.close(); done(seen); }
    };
  });
  out.ws = await new Promise((done) => {
    const seen = [];
    const ws = new WebSocket(location.origin.replace('http', 'ws') + '/ws');
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => seen.push(['open', at()]);
    ws.onmessage = (e) => seen.push(['message', typeof e.data === 'string' ? e.data : hex(e.data), at()]);
    ws.onclose = (e) => { seen.push(['close', e.code, e.reason, e.wasClean, at()]); done(seen); };
  });
  return { out, counts: { ...counts } };
};
</script><p>lab`;

const test = base.extend<{ lab: { url: string; hits: string[] } }>({
  lab: async ({}, provide) => {
    const lab = { url: '', hits: [] as string[] };
    const server: Server = createServer((req, res) => {
      const path = (req.url ?? '').split('?')[0]!;
      lab.hits.push(req.url ?? '');
      const send = (type: string, body: string | Buffer, extra: Record<string, string> = {}) => res.writeHead(200, { 'content-type': type, 'x-real': '1', ...extra }).end(body);
      if (path === '/api/json' || path === '/api/xhr') send('application/json', `{"real":"${path}"}`);
      else if (path === '/api/unread') send('text/plain', 'unread body '.repeat(2000));
      else if (path === '/api/bin') send('application/octet-stream', Buffer.from([0, 255, 1, 128]));
      else if (path === '/api/mocked') send('text/plain', 'real answer');
      else if (path === '/api/secret') send('text/plain', 'fine');
      else if (path === '/api/sse') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'x-real': '1', 'cache-control': 'no-cache' });
        res.write('data: {"n":1}\n\n');
        setTimeout(() => res.write('data: {"n":2}\n\n'), 200);
        setTimeout(() => res.end('data: {"n":3}\n\n'), 400);
      } else if (path === '/api/es') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        res.write('retry: 100000\nid: 1\ndata: e1\n\n');
        setTimeout(() => res.write('event: price\ndata: p1\n\n'), 150);
        setTimeout(() => res.write('data: e2\n\n'), 300);
      } else if (path === '/framed') send('text/html', '<!doctype html><iframe src="/inner"></iframe><p>framed');
      else if (path === '/inner') send('text/html', '<!doctype html><script>fetch("/api/json?frame=1")</script><p>inner');
      else if (path === '/load') send('text/html', '<!doctype html><script>fetch("/api/json?load=1")</script><p>load');
      else send('text/html', LAB);
    });
    // A WebSocket server for /ws: hello, three bytes, then a close 4001.
    server.on('upgrade', (req, socket: Duplex) => {
      const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      socket.on('error', () => {});
      socket.on('data', () => {});
      socket.write(frame(1, Buffer.from('hello')));
      setTimeout(() => socket.write(frame(2, Buffer.from([1, 2, 3]))), 150);
      setTimeout(() => socket.end(frame(8, Buffer.concat([Buffer.from([0x0f, 0xa1]), Buffer.from('bye')]))), 300);
    });
    await new Promise<void>((done) => server.listen(0, done));
    lab.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await provide(lab);
    server.closeAllConnections();
    server.close();
  },
});

const extensionId = (worker: Worker) => new URL(worker.url()).host;
const tabOf = (worker: Worker, url: string) => worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))!.id!, url);
type Bed = Page;
/** The test bed acts as the panel: it records a tab with the panel's own code. */
async function bedOf(context: import('@playwright/test').BrowserContext, worker: Worker): Promise<Bed> {
  const bed = await context.newPage();
  await bed.goto(`chrome-extension://${extensionId(worker)}/testbed.html`);
  await bed.waitForFunction(() => 'stubstageRecord' in globalThis);
  return bed;
}
const start = (bed: Bed, tab: number) => bed.evaluate((t) => void ((globalThis as unknown as { rec: unknown }).rec = (globalThis as unknown as { stubstageRecord: (t: number) => unknown }).stubstageRecord(t)), tab);
const recorded = (bed: Bed) => bed.evaluate(() => (globalThis as unknown as { rec: { calls(): RecordedCall[] } }).rec.calls());
const stop = (bed: Bed) => bed.evaluate(() => (globalThis as unknown as { rec: { stop(): RecordedCall[] } }).rec.stop());
const mocked = { id: 'mocked', name: 'mocked', enabled: true, match: { url: { type: 'contains', value: '/api/mocked' } }, sequence: { pick: 'order', cues: [{ type: 'response', status: 200, text: 'mock answer' }] } };

type Run = { out: Record<string, unknown>; counts: { clone: number; listen: number } };
const run = (page: Page) => page.evaluate(() => (window as unknown as { run: () => Promise<Run> }).run());
const pathOf = (c: RecordedCall) => new URL(c.url).pathname;

test('AC-5, AC-6: the page sees the same with and without recording; only real calls are caught, with stream timing', async ({ context, worker, lab }) => {
  test.setTimeout(60_000);
  await seed(worker, file([mocked]));
  const bed = await bedOf(context, worker);
  // Recording off: no panel records this tab.
  const plain = await context.newPage();
  await plain.goto(lab.url + '/lab?off');
  const off = await run(plain);
  // Recording on: the panel starts, the tab reloads (as a page load is recorded) and does the same.
  const page = await context.newPage();
  await page.goto(lab.url + '/lab?on');
  await start(bed, await tabOf(worker, lab.url + '/lab?on'));
  await page.reload();
  const on = await run(page);

  // AC-5: off, the page script cloned nothing and added no listener; on, it did (the page's watch works).
  expect(off.counts).toEqual({ clone: 0, listen: 0 });
  expect(on.counts.clone).toBeGreaterThan(0);
  expect(on.counts.listen).toBeGreaterThan(0);

  // AC-6: same status, headers, bytes and events; times (the last number of each event) within 80 ms.
  const timesOf = (o: unknown): number[] => JSON.stringify(o).match(/\d+(?=\])/g)!.map(Number);
  const noTimes = (o: unknown) => JSON.stringify(o).replace(/,\d+\]/g, ']');
  for (const key of ['json', 'unread', 'bin', 'mocked', 'xhr']) expect(on.out[key], key).toEqual(off.out[key]);
  for (const key of ['sse', 'es', 'ws']) {
    expect(noTimes(on.out[key]), key).toBe(noTimes(off.out[key]));
    timesOf(on.out[key]).forEach((t, i) => expect(Math.abs(t - timesOf(off.out[key])[i]!), `${key} time ${i}`).toBeLessThan(80));
  }
  expect(off.out.mocked).toBe('mock answer');
  expect((off.out.ws as unknown[]).at(-1)).toEqual(['close', 4001, 'bye', true, expect.any(Number)]);

  // The recording: the real calls of the page, none mocked.
  await expect.poll(async () => (await recorded(bed)).filter((c) => c.kind === 'websocket' && c.stream?.end !== 'never').length).toBe(1);
  const calls = await stop(bed);
  const byPath = (p: string) => calls.filter((c) => pathOf(c) === p);
  expect(byPath('/api/mocked')).toEqual([]);
  expect(byPath('/api/json')[0]).toMatchObject({ kind: 'fetch', method: 'GET', status: 200, body: { text: '{"real":"/api/json"}' } });
  expect(byPath('/api/json')[0]!.headers).toContainEqual(['x-real', '1']);
  expect(byPath('/api/unread')[0]!.body).toEqual({ text: 'unread body '.repeat(2000) });
  expect(byPath('/api/bin')[0]!.body).toEqual({ base64: 'AP8BgA==' });
  expect(byPath('/api/xhr')[0]).toMatchObject({ kind: 'xhr', status: 200, body: { text: '{"real":"/api/xhr"}' } });
  const sse = byPath('/api/sse')[0]!;
  expect(sse.stream!.end).toBe('close');
  expect(sse.stream!.parts.map((p) => p.text).join('')).toBe('data: {"n":1}\n\ndata: {"n":2}\n\ndata: {"n":3}\n\n');
  const gaps = sse.stream!.parts.map((p) => p.at - sse.stream!.start);
  expect(gaps.at(-1)! - gaps[0]!).toBeGreaterThan(300);
  const es = byPath('/api/es')[0]!;
  expect(es).toMatchObject({ kind: 'eventsource', status: 200 });
  expect(es.stream!.parts.map((p) => [p.text, p.event, p.id])).toEqual([['e1', 'message', '1'], ['p1', 'price', '1'], ['e2', 'message', '1']]);
  expect(es.stream!.end).toBe('never'); // the page closed it
  const ws = calls.find((c) => c.kind === 'websocket')!;
  expect(ws).toMatchObject({ status: 101, stream: { end: 'close', code: 4001, reason: 'bye' } });
  expect(ws.stream!.parts.map((p) => p.text ?? p.base64)).toEqual(['hello', 'AQID']);
  // Nothing is in the worker's storage.
  expect(await worker.evaluate(async () => JSON.stringify([await chrome.storage.local.get(null), await chrome.storage.session.get(null)]))).not.toContain('unread body');
});

test('AC-7: request header values and request bodies never leave the page script; only sign-in header names do', async ({ context, worker, lab }) => {
  await seed(worker, file([]));
  const bed = await bedOf(context, worker);
  await bed.evaluate(() => {
    // Every message that reaches an extension page.
    const seen: unknown[] = [];
    (globalThis as unknown as { seen: unknown[] }).seen = seen;
    chrome.runtime.onMessage.addListener((m) => void seen.push(m));
  });
  const page = await context.newPage();
  await page.goto(lab.url + '/lab');
  await start(bed, await tabOf(worker, lab.url + '/lab'));
  await page.reload();
  await page.evaluate(async (secret) => {
    await (await fetch('/api/secret', { method: 'POST', headers: { Authorization: `Bearer ${secret}`, 'x-api-key': secret }, body: JSON.stringify({ password: secret }) })).text();
    await (await fetch(new Request('/api/secret?x=1', { method: 'PUT', headers: { authorization: secret, 'x-api-key': secret }, body: new Blob([secret]) }))).text();
    await new Promise((done) => {
      const x = new XMLHttpRequest();
      x.open('POST', '/api/secret?x=2');
      x.setRequestHeader('Authorization', secret);
      x.setRequestHeader('x-token', secret);
      x.onloadend = done;
      x.send(new URLSearchParams({ token: secret }));
    });
  }, SECRET);
  await expect.poll(async () => (await recorded(bed)).length).toBe(3);
  const calls = await recorded(bed);
  expect(calls.map((c) => c.requestHeaderNames)).toEqual([['authorization'], ['authorization'], ['authorization']]);
  expect(calls.map((c) => (c.body as { text: string }).text)).toEqual(['fine', 'fine', 'fine']);
  const leaving = JSON.stringify(await bed.evaluate(() => (globalThis as unknown as { seen: unknown[] }).seen));
  expect(leaving).toContain('"recorded"');
  expect(leaving).not.toContain(SECRET);
  expect(leaving).not.toMatch(/x-api-key|x-token/);
  expect(await worker.evaluate(() => (globalThis as unknown as { stubstageMessages: string[] }).stubstageMessages.join('\n'))).not.toContain(SECRET);
});

test('AC-8: a page without the secret cannot add calls; a reload, a navigation and a frame are recorded; stop ends it', async ({ context, worker, lab }) => {
  await seed(worker, file([]));
  const bed = await bedOf(context, worker);
  const page = await context.newPage();
  await page.goto(lab.url + '/lab');
  await start(bed, await tabOf(worker, lab.url + '/lab'));
  // Forged recording messages on guessed and public names.
  await page.evaluate(() => {
    const item = JSON.stringify({ op: 'call', id: 99, call: { kind: 'fetch', method: 'GET', url: 'https://evil.test/forged', start: 1, status: 200, headers: [], requestHeaderNames: [] } });
    for (const name of ['stubstage:record', `stubstage:${'0'.repeat(32)}:record`, 'stubstage:recording']) document.dispatchEvent(new CustomEvent(name, { detail: item }));
    document.dispatchEvent(new CustomEvent('stubstage:secret', { detail: 'f'.repeat(32) }));
    document.dispatchEvent(new CustomEvent(`stubstage:${'f'.repeat(32)}:record`, { detail: item }));
  });
  // Recording reached this page while it was open (no reload).
  await expect.poll(async () => {
    await page.evaluate(() => fetch('/api/json?live=1').then((r) => r.text()));
    return (await recorded(bed)).some((c) => c.url.endsWith('live=1'));
  }).toBe(true);
  const seen = async (search: string) => (await recorded(bed)).some((c) => new URL(c.url).search === search);
  await page.goto(lab.url + '/load'); // a navigation of the same tab: its first call is caught
  await expect.poll(() => seen('?load=1')).toBe(true);
  await page.goto(lab.url + '/framed'); // a frame's own call
  await expect.poll(() => seen('?frame=1')).toBe(true);
  await sleep(300);
  expect((await recorded(bed)).filter((c) => c.url.includes('evil.test'))).toEqual([]);
  const count = (await stop(bed)).length;
  // Stopped: the page is told at once, and a reload is not recorded either.
  await page.evaluate(() => fetch('/api/json?after=1').then((r) => r.text()));
  await page.reload();
  await sleep(300);
  expect((await recorded(bed)).length).toBe(count);
  // Another tab is never recorded.
  const other = await context.newPage();
  await other.goto(lab.url + '/load');
  await sleep(300);
  expect((await recorded(bed)).length).toBe(count);
});

// #227: of a GraphQL request body, only the operation name leaves the page script.
test('#227 AC-14: a recorded call holds the operation name and no other part of the body', async ({ context, worker, lab }) => {
  await seed(worker, file([]));
  const bed = await bedOf(context, worker);
  const page = await context.newPage();
  await page.goto(lab.url + '/lab');
  await start(bed, await tabOf(worker, lab.url + '/lab'));
  await page.reload();
  await page.evaluate(async () => {
    const body = JSON.stringify({ operationName: 'GetCart', query: 'MARK-query', variables: { a: 'MARK-variables' }, extensions: { b: 'MARK-extensions' } });
    await (await fetch('/api/json', { method: 'POST', body })).text();
    await (await fetch(new Request('/api/json', { method: 'POST', body: new Blob([body], { type: 'application/json' }) }))).text();
    await new Promise((done) => {
      const x = new XMLHttpRequest();
      x.open('POST', '/api/xhr');
      x.onload = done;
      x.send(new TextEncoder().encode(body));
    });
  });
  await expect.poll(async () => (await recorded(bed)).length).toBe(3);
  const calls = await stop(bed);
  expect(calls.map((c) => c.operationName)).toEqual(['GetCart', 'GetCart', 'GetCart']);
  expect(JSON.stringify(calls)).not.toContain('MARK');
});
