import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { testMock, type MockDef } from '@stubstage/core';
import { expect, file, seed, test as base, type MockData, type Page } from './fixtures';

// Run A of issues 7-11 in a real browser: the fetch engine (AC-1 to 6 and 19 to 26, fetch half).

interface Hit { method: string; path: string; headers: Record<string, string | string[] | undefined>; body: string; at: number }
interface Rig { url: string; other: string; hits: Hit[] }

const DOC = '{"a":1,"b":{"c":2}}';

const test = base.extend<{ rig: Rig }>({
  rig: async ({}, provide) => {
    const rig: Rig = { url: '', other: '', hits: [] };
    const server: Server = createServer((req, res) => {
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const body = Buffer.concat(chunks).toString('utf8');
        const path = (req.url ?? '').split('?')[0]!;
        if (path.startsWith('/api/')) rig.hits.push({ method: req.method!, path, headers: req.headers, body, at: Date.now() });
        if (path === '/api/echo') {
          res.setHeader('content-type', 'application/json').end(JSON.stringify({ via: 'real', method: req.method, body, type: req.headers['content-type'] ?? null, a: req.headers['x-a'] ?? null }));
        } else if (path === '/api/doc') {
          const zipped = gzipSync(DOC);
          res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip', 'content-length': zipped.length, 'x-keep': '1', 'access-control-allow-origin': '*' }).end(zipped);
        } else if (path === '/api/big') {
          res.setHeader('content-type', 'text/plain').end('0123456789');
        } else if (path === '/frame') {
          res.setHeader('content-type', 'text/html').end('<!doctype html><iframe src="/blank"></iframe>');
        } else {
          res.setHeader('content-type', 'text/html').end('<!doctype html><p>page');
        }
      })();
    });
    await new Promise<void>((done) => server.listen(0, done));
    const { port } = server.address() as AddressInfo;
    rig.url = `http://127.0.0.1:${port}`; // allowed in the test build
    rig.other = `http://localhost:${port}`; // not allowed: the extension does nothing there
    await provide(rig);
    server.close();
  },
});

const mock = (id: string, path: string, over: Partial<MockDef> | Record<string, unknown> = {}): MockData => ({
  id,
  name: id,
  enabled: true,
  match: { url: { type: 'contains', value: path } },
  ...over,
});
const cue = (...cues: object[]): Record<string, unknown> => ({ sequence: { pick: 'order', cues } });
const reply = (over: object = {}) => ({ type: 'response', status: 200, ...over });

async function open(context: import('@playwright/test').BrowserContext, worker: import('@playwright/test').Worker, rig: Rig, mocks: MockData[], path = '/'): Promise<Page> {
  await seed(worker, file(mocks));
  const page = await context.newPage();
  await page.goto(rig.url + path);
  return page;
}

test('AC-1: json, text and base64 cues give status, headers, exact bytes and a normal Response', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [
    mock('a', '/api/echo', cue(reply({ status: 201, json: { n: 'é' }, headers: { 'x-a': '1' } }), reply({ text: 'héllo' }), reply({ base64: 'AP8B' }), reply({ status: 204, json: 1 }), reply({ status: 205 }), reply({ status: 304 }))),
  ]);
  const out = await page.evaluate(async (url) => {
    const bytes = async (r: Response) => [...new Uint8Array(await r.arrayBuffer())];
    const first = await fetch(url);
    const clone = first.clone();
    const reader = first.body!.getReader();
    const streamed: number[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      streamed.push(...value);
    }
    const head = [first.status, first.ok, first.url, first.headers.get('x-a'), first.headers.get('content-type')];
    const text = await fetch(url);
    const bin = await fetch(url);
    const empty = [];
    for (let i = 0; i < 3; i++) {
      const r = await fetch(url);
      empty.push([r.status, r.body === null, await r.text()]);
    }
    return { head, streamed, clone: await clone.json(), text: await bytes(text), bin: await bytes(bin), empty };
  }, `${rig.url}/api/echo`);
  expect(out.head).toEqual([201, true, `${rig.url}/api/echo`, '1', 'application/json']);
  expect(out.clone).toEqual({ n: 'é' });
  expect(out.streamed).toEqual([...Buffer.from('{"n":"é"}')]);
  expect(out.text).toEqual([...Buffer.from('héllo')]);
  expect(out.bin).toEqual([0, 255, 1]);
  expect(out.empty).toEqual([[204, true, ''], [205, true, ''], [304, true, '']]);
  expect(rig.hits).toEqual([]);
});

test('AC-2: a string, a URL and a Request (with and without init) are answered, in the page and in a frame', async ({ context, worker, rig }) => {
  const put = mock('put', '/api/echo', { match: { methods: ['PUT'], url: { type: 'contains', value: '/api/echo' } }, ...cue(reply({ text: 'mocked' })) });
  const page = await open(context, worker, rig, [put], '/frame');
  await expect.poll(() => page.frames().length).toBe(2);
  const run = (target: import('@playwright/test').Frame, base: string) =>
    target.evaluate(async (u) => {
      const text = async (p: Promise<Response>) => (await p).text();
      return [
        await text(fetch(u, { method: 'PUT' })),
        await text(fetch(new URL(u), { method: 'PUT' })),
        await text(fetch(new Request(u, { method: 'PUT' }))),
        await text(fetch(new Request(u, { method: 'POST' }), { method: 'PUT' })), // init overrides the Request
        JSON.parse(await text(fetch(new Request(u, { method: 'PUT' }), { method: 'POST' }))).via, // init overrides the Request
      ];
    }, `${base}/api/echo`);
  expect(await run(page.mainFrame(), rig.url)).toEqual(['mocked', 'mocked', 'mocked', 'mocked', 'real']);
  expect(await run(page.frames()[1]!, rig.url)).toEqual(['mocked', 'mocked', 'mocked', 'mocked', 'real']);
  expect(rig.hits.map((h) => h.method)).toEqual(['POST', 'POST']);
});

test('AC-4: no match gives the server the same method, headers and body once, and the page the same result or error', async ({ context, worker, rig }) => {
  // A body condition that never matches makes the engine read bodies: it must still change nothing.
  const never = mock('never', '/api/echo', { match: { url: { type: 'contains', value: '/api/echo' }, body: { contains: 'NEVER' } }, ...cue(reply({ text: 'mocked' })) });
  const mocked = await open(context, worker, rig, [never]);
  const plain = await context.newPage();
  await plain.goto(rig.other);
  const probe = (page: Page, base: string) =>
    page.evaluate(async (u) => {
      const shot = async (init: RequestInit) => {
        try {
          const r = await fetch(u, init);
          return { status: r.status, json: await r.json() };
        } catch (e) {
          return { error: String(e) };
        }
      };
      const stream = () => new ReadableStream<Uint8Array>({ start: (c) => (c.enqueue(new TextEncoder().encode('chunk')), c.close()) });
      return [
        await shot({ method: 'POST', body: 'text body', headers: { 'x-a': '7', 'content-type': 'text/x-mine' } }),
        await shot({ method: 'PUT', body: new Blob(['blob body']) }),
        await shot({ method: 'POST', body: stream(), duplex: 'half' } as RequestInit),
        await shot({}),
      ];
    }, `${base}/api/echo`);
  const withIt = await probe(mocked, rig.url);
  const hitsWith = rig.hits.splice(0);
  const without = await probe(plain, rig.other);
  const hitsWithout = rig.hits.splice(0);
  expect(withIt).toEqual(without);
  const pick = (hits: Hit[]) => hits.map((h) => [h.method, h.body, h.headers['x-a'], h.headers['content-type']]);
  expect(pick(hitsWith)).toEqual(pick(hitsWithout));
  expect(hitsWith.length).toBeGreaterThanOrEqual(3); // each reached the server once
  expect(hitsWith.filter((h) => h.body === 'text body')).toHaveLength(1);
});

test('AC-5: a body condition matches live exactly as the test API says, for every body kind', async ({ context, worker, rig }) => {
  const conditions = [{ contains: 'a' }, { equals: '{"a":1,"n":"héllo"}' }, { equals: 'a=1&b=%C3%A9' }, { json: { a: 1 } }, { regex: '^a=1' }, { contains: 'zzz' }];
  const shapes: [string, string | undefined][] = [
    ['string', '{"a":1,"n":"héllo"}'],
    ['params', 'a=1&b=%C3%A9'],
    ['blob', '{"a":1,"n":"héllo"}'],
    ['buffer', '{"a":1,"n":"héllo"}'],
    ['typed', '{"a":1,"n":"héllo"}'],
    ['request', '{"a":1,"n":"héllo"}'],
    ['formdata', undefined],
    ['stream', undefined],
  ];
  const mocks = conditions.map((body, i) => mock(`c${i}`, '/api/echo', { match: { url: { type: 'contains', value: '/api/echo' }, body }, ...cue(reply({ text: `mocked-${i}` })) }));
  const page = await open(context, worker, rig, mocks);
  const data = file(mocks);
  for (const [shape, text] of shapes) {
    const live: string[] = await page.evaluate(
      async ([u, shape, n]) => {
        const json = '{"a":1,"n":"héllo"}';
        const out: string[] = [];
        for (let i = 0; i < (n as number); i++) {
          const body = (): BodyInit | null => {
            switch (shape) {
              case 'string': return json;
              case 'params': return new URLSearchParams({ a: '1', b: 'é' });
              case 'blob': return new Blob([json]);
              case 'buffer': return new TextEncoder().encode(json).buffer as ArrayBuffer;
              case 'typed': return new TextEncoder().encode(json);
              case 'formdata': return new FormData();
              case 'stream': return new ReadableStream<Uint8Array>({ start: (c) => (c.enqueue(new TextEncoder().encode(json)), c.close()) });
              default: return null;
            }
          };
          // Only mock i can answer: each call is matched against all six conditions, the first that holds wins.
          const init = { method: 'POST', body: body(), duplex: 'half' } as RequestInit;
          try {
            const r = shape === 'request' ? await fetch(new Request(u as string, { method: 'POST', body: json })) : await fetch(u as string, init);
            out.push(r.headers.get('x-real') === null && (await r.clone().text()).startsWith('mocked-') ? await r.text() : 'real');
          } catch {
            out.push('error');
          }
        }
        return out;
      },
      [`${rig.url}/api/echo`, shape, 1] as const,
    );
    // The first mock whose condition holds answers: compute that with the test API.
    const expected = mocks.findIndex((m) => testMock(data as never, m.id, { method: 'POST', url: `${rig.url}/api/echo`, ...(text === undefined ? {} : { body: text }) })?.matched);
    const want = expected === -1 ? ['real'] : [`mocked-${expected}`];
    expect(live[0] === 'error' ? 'real' : live[0], shape).toBe(want[0]);
  }
});

test('AC-6: a response change keeps url and other headers, drops stale ones, patches or leaves the body', async ({ context, worker, rig }) => {
  const patch = mock('p', '/api/doc', { response: { status: 201, body: { type: 'merge-patch', patch: { a: null, b: { d: 3 } } } } });
  const page = await open(context, worker, rig, [patch]);
  const r = await page.evaluate(async (u) => {
    const res = await fetch(u);
    return { status: res.status, url: res.url, redirected: res.redirected, body: await res.json(), keep: res.headers.get('x-keep'), type: res.headers.get('content-type'), length: res.headers.get('content-length'), enc: res.headers.get('content-encoding') };
  }, `${rig.url}/api/doc`);
  expect(r).toEqual({ status: 201, url: `${rig.url}/api/doc`, redirected: false, body: { b: { c: 2, d: 3 } }, keep: '1', type: 'application/json', length: null, enc: null });

  // A failing patch leaves the body as it is.
  await seed(worker, file([mock('bad', '/api/doc', { response: { status: 202, body: { type: 'json-patch', ops: [{ op: 'test', path: '/a', value: 99 }] } } })]));
  await page.reload();
  expect(await page.evaluate(async (u) => { const res = await fetch(u); return [res.status, await res.json()]; }, `${rig.url}/api/doc`)).toEqual([202, { a: 1, b: { c: 2 } }]);
});

test('AC-6: opaque responses and real failures are left unchanged', async ({ context, worker, rig }) => {
  const change = mock('c', '/api/', { response: { status: 500, body: { type: 'replace', text: 'x' } } });
  const page = await open(context, worker, rig, [change]);
  const out = await page.evaluate(async ([cross, dead]) => {
    const opaque = await fetch(cross!, { mode: 'no-cors' });
    const failure = await fetch(dead!).then(() => 'resolved', (e: Error) => `${e.name}: ${e.message}`);
    return { opaque: [opaque.type, opaque.status], failure };
  }, [`${rig.other}/api/doc`, 'http://127.0.0.1:9/api/dead']);
  expect(out.opaque).toEqual(['opaque', 0]);
  expect(out.failure).toBe('TypeError: Failed to fetch');
});

test('AC-19: a fixed delay plays no earlier than the delay, also for a real cue (the server is called after it)', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [
    mock('d', '/api/echo', cue(reply({ text: 'fast', delay: 400 }), { type: 'real', delay: 400 }, reply({ text: 'ranged', delay: { min: 200, max: 400 } }))),
  ]);
  const started = Date.now();
  const timings = await page.evaluate(async (u) => {
    const out: number[] = [];
    for (let i = 0; i < 3; i++) {
      const t = performance.now();
      await (await fetch(u)).text();
      out.push(performance.now() - t);
    }
    return out;
  }, `${rig.url}/api/echo`);
  expect(timings[0]!).toBeGreaterThanOrEqual(399);
  expect(timings[1]!).toBeGreaterThanOrEqual(399);
  expect(timings[2]!).toBeGreaterThanOrEqual(199);
  expect(timings[2]!).toBeLessThan(1500);
  expect(rig.hits).toHaveLength(1);
  expect(rig.hits[0]!.at - started).toBeGreaterThanOrEqual(400 + 399 - 100); // the server was called after the first delay and the real cue's own delay
});

test('AC-21: an abort during a delay ends the request at once and the server is never called', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [mock('d', '/api/echo', cue({ type: 'real', delay: 1500 }))]);
  const out = await page.evaluate(async (u) => {
    const control = new AbortController();
    const t = performance.now();
    setTimeout(() => control.abort(), 100);
    const name = await fetch(u, { signal: control.signal }).then(() => 'resolved', (e: Error) => e.name);
    return [name, performance.now() - t];
  }, `${rig.url}/api/echo`);
  expect(out[0]).toBe('AbortError');
  expect(out[1] as number).toBeLessThan(1000);
  await page.waitForTimeout(1800);
  expect(rig.hits).toEqual([]);
});

test('AC-22: network-error and block reject with TypeError: Failed to fetch and never reach the server', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [mock('n', '/api/echo', cue({ type: 'fault', kind: 'network-error' }, { type: 'fault', kind: 'block' }))]);
  const out = await page.evaluate(async (u) => {
    const one = () => fetch(u).then(() => 'resolved', (e: Error) => `${e.name}: ${e.message}`);
    return [await one(), await one()];
  }, `${rig.url}/api/echo`);
  expect(out).toEqual(['TypeError: Failed to fetch', 'TypeError: Failed to fetch']);
  expect(rig.hits).toEqual([]);
});

test('AC-23: a timeout fault never answers until the page aborts', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [mock('t', '/api/echo', cue({ type: 'fault', kind: 'timeout' }))]);
  const out = await page.evaluate(async (u) => {
    const control = new AbortController();
    let state = 'pending';
    const run = fetch(u, { signal: control.signal }).then(() => (state = 'resolved'), (e: Error) => (state = e.name));
    await new Promise((r) => setTimeout(r, 1500));
    const before = state;
    control.abort();
    await run;
    return [before, state];
  }, `${rig.url}/api/echo`);
  expect(out).toEqual(['pending', 'AbortError']);
  expect(rig.hits).toEqual([]);
});

test('AC-24: cut-body gives N bytes then a TypeError, with its own body or by cutting the real response', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [
    mock('own', '/api/echo', cue({ type: 'fault', kind: 'cut-body', bytes: 3, text: 'hello', status: 206, headers: { 'x-a': '1' } }, { type: 'fault', kind: 'cut-body', bytes: 50, json: { a: 1 } })),
    mock('real', '/api/big', cue({ type: 'fault', kind: 'cut-body', bytes: 4 })),
  ]);
  const drain = (u: string) =>
    page.evaluate(async (url) => {
      const res = await fetch(url);
      const reader = res.body!.getReader();
      const bytes: number[] = [];
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return { status: res.status, a: res.headers.get('x-a'), bytes, error: null };
          bytes.push(...value);
        }
      } catch (e) {
        return { status: res.status, a: res.headers.get('x-a'), bytes, error: (e as Error).name };
      }
    }, u);
  expect(await drain(`${rig.url}/api/echo`)).toEqual({ status: 206, a: '1', bytes: [...Buffer.from('hel')], error: 'TypeError' });
  expect(await drain(`${rig.url}/api/echo`)).toEqual({ status: 200, a: null, bytes: [...Buffer.from('{"a":1}')], error: 'TypeError' });
  expect(rig.hits).toEqual([]);
  expect(await drain(`${rig.url}/api/big`)).toMatchObject({ status: 200, bytes: [...Buffer.from('0123')], error: 'TypeError' });
  expect(rig.hits.map((h) => h.path)).toEqual(['/api/big']);
});

test('AC-25 and AC-26: the server gets the changed request body; content type, headers and method are kept; failures send it unchanged', async ({ context, worker, rig }) => {
  const mocks = [
    mock('json', '/api/echo', { match: { url: { type: 'contains', value: '/api/echo' }, headers: { 'x-case': { equals: 'json' } } }, request: { body: { type: 'replace', json: { z: 1 } } } }),
    mock('patch', '/api/echo', { match: { url: { type: 'contains', value: '/api/echo' }, headers: { 'x-case': { equals: 'patch' } } }, request: { body: { type: 'json-patch', ops: [{ op: 'replace', path: '/a', value: 2 }] } } }),
    mock('merge', '/api/echo', { match: { url: { type: 'contains', value: '/api/echo' }, headers: { 'x-case': { equals: 'merge' } } }, request: { body: { type: 'merge-patch', patch: { a: null, n: 1 } } } }),
    mock('orig', '/api/echo', { match: { url: { type: 'contains', value: '/api/echo' }, headers: { 'x-case': { equals: 'cond' } }, body: { equals: 'original' } }, request: { body: { type: 'replace', text: 'changed' } } }),
  ];
  const page = await open(context, worker, rig, mocks);
  const shot = (init: RequestInit) =>
    page.evaluate(async ([u, init]) => (await fetch(u as string, init as RequestInit)).json(), [`${rig.url}/api/echo`, init] as const);
  const echoed = async (init: RequestInit) => {
    const r = (await shot(init)) as { method: string; body: string; type: string | null; a: string | null };
    return r;
  };
  expect(await echoed({ method: 'POST', body: 'old', headers: { 'x-case': 'json', 'x-a': '5' } })).toMatchObject({ method: 'POST', body: '{"z":1}', type: 'application/json', a: '5' });
  expect(await echoed({ method: 'PUT', body: 'old', headers: { 'x-case': 'json', 'content-type': 'text/x-mine' } })).toMatchObject({ method: 'PUT', body: '{"z":1}', type: 'text/x-mine' });
  expect(await echoed({ method: 'POST', body: '{"a":1}', headers: { 'x-case': 'patch', 'content-type': 'application/vnd.x+json' } })).toMatchObject({ body: '{"a":2}', type: 'application/vnd.x+json' });
  expect(await echoed({ method: 'POST', body: '{"a":1,"b":2}', headers: { 'x-case': 'merge', 'content-type': 'application/json' } })).toMatchObject({ body: '{"b":2,"n":1}' });
  // Failures: not JSON, and GET (no body).
  expect(await echoed({ method: 'POST', body: 'not json', headers: { 'x-case': 'patch' } })).toMatchObject({ body: 'not json' });
  expect(await echoed({ method: 'GET', headers: { 'x-case': 'json' } })).toMatchObject({ method: 'GET', body: '' });
  // Body conditions see the original body, not the changed one.
  expect(await echoed({ method: 'POST', body: 'original', headers: { 'x-case': 'cond' } })).toMatchObject({ body: 'changed' });
  expect(await echoed({ method: 'POST', body: 'changed', headers: { 'x-case': 'cond' } })).toMatchObject({ body: 'changed' }); // not matched: sent as it came
  expect(rig.hits).toHaveLength(8);
  // The real server saw each request once.
  expect(rig.hits.map((h) => h.body)).toEqual(['{"z":1}', '{"z":1}', '{"a":2}', '{"b":2,"n":1}', 'not json', '', 'changed', 'changed']);
});

// An aborted request that already went to the server with a changed body keeps its abort.
test('AC-26: abort still works on a request whose body was changed', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [mock('r', '/api/echo', { request: { body: { type: 'replace', text: 'x' } } })]);
  const name = await page.evaluate(async (u) => {
    const control = new AbortController();
    const run = fetch(u, { method: 'POST', body: 'o', signal: control.signal }).then(() => 'resolved', (e: Error) => e.name);
    control.abort();
    return run;
  }, `${rig.url}/api/echo`);
  expect(name).toBe('AbortError');
});
