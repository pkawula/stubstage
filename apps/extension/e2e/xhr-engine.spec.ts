import { testMock } from '@stubstage/core';
import { badge, expect, file, seed, type Page } from './fixtures';
import { cue, mock, open, reply, test, type Rig } from './rig';

// Run B of issues 7-11 in a real browser: the XHR engine (AC-8 to 12, and the XHR half of AC-5, 6 and 19 to 26).

interface Out {
  log: string[];
  status: number;
  statusText: string;
  readyState: number;
  url: string;
  text: string | null;
  headers: string;
  seen: string[];
}
interface Opts { method?: string; body?: unknown; responseType?: XMLHttpRequestResponseType; headers?: Record<string, string>; timeout?: number; abortAfter?: number; sync?: boolean }
type Call = (url: string, opts?: Opts) => Promise<Out>;
declare global {
  interface Window { __x: Call }
}

/** Defines `window.__x(url, opts)`: one XHR, resolved at loadend with the event log (repeated progress events collapsed). */
const helper = () => {
  window.__x = (url, o = {}) =>
    new Promise((resolve) => {
      const x = new XMLHttpRequest();
      x.open(o.method ?? 'GET', url);
      const log: string[] = [];
      const seen: string[] = [];
      const add = (t: string) => {
        if (!(t.endsWith('progress') && log.at(-1) === t)) log.push(t);
      };
      for (const t of ['readystatechange', 'loadstart', 'progress', 'load', 'loadend', 'error', 'abort', 'timeout']) {
        x.addEventListener(t, () => {
          add(t === 'readystatechange' ? `rsc${x.readyState}` : t);
          if (t === 'readystatechange' && !x.responseType) seen.push(`${x.readyState}:${x.status}:${x.responseText}`);
        });
        x.upload.addEventListener(t, () => add(`up:${t}`));
      }
      if (o.responseType) x.responseType = o.responseType;
      if (o.timeout) x.timeout = o.timeout;
      for (const [k, v] of Object.entries(o.headers ?? {})) x.setRequestHeader(k, v);
      x.addEventListener('loadend', () => {
        const type = x.responseType;
        resolve({
          log,
          seen,
          status: x.status,
          statusText: x.statusText,
          readyState: x.readyState,
          url: x.responseURL,
          headers: x.getAllResponseHeaders(),
          text: type === '' || type === 'text' ? x.responseText : type === 'json' ? JSON.stringify(x.response) : type === 'arraybuffer' ? new TextDecoder().decode(x.response as ArrayBuffer) : String(x.response),
        });
      });
      x.send(o.body as XMLHttpRequestBodyInit);
      if (o.abortAfter !== undefined) setTimeout(() => x.abort(), o.abortAfter);
    });
};

async function ready(page: Page): Promise<Page> {
  await page.evaluate(helper);
  return page;
}
const x = (page: Page, url: string, opts: Opts = {}) => page.evaluate(([u, o]) => window.__x(u, o), [url, opts] as const);
const echo = (rig: Rig) => `${rig.url}/api/echo`;

test('AC-8: every responseType, status, headers, handlers, reuse, instanceof and subclassing work on a mocked XHR', async ({ context, worker, rig }) => {
  const page = await ready(
    await open(context, worker, rig, [
      mock('a', '/api/echo', cue(...Array.from({ length: 6 }, () => reply({ status: 201, json: { n: 'é' }, headers: { 'x-a': '1', 'x-a2': 'b', 'set-cookie': 'a=b' } })))),
      mock('xml', '/api/xml', cue(reply({ text: '<root><a>1</a></root>', headers: { 'content-type': 'text/xml' } }), reply({ text: '<p>hi</p>', headers: { 'content-type': 'text/html' } }))),
    ]),
  );
  const text = await x(page, echo(rig));
  expect([text.status, text.statusText, text.readyState, text.url, text.text]).toEqual([201, 'Created', 4, echo(rig), '{"n":"é"}']);
  expect(text.headers).toBe('content-type: application/json\r\nx-a: 1\r\nx-a2: b\r\n');
  expect((await x(page, echo(rig), { responseType: 'json' })).text).toBe('{"n":"é"}');
  expect((await x(page, echo(rig), { responseType: 'arraybuffer' })).text).toBe('{"n":"é"}');
  expect((await x(page, echo(rig), { responseType: 'blob' })).text).toBe('[object Blob]');
  const more = await page.evaluate(async ([u, xml]) => {
    const wait = (r: XMLHttpRequest) => new Promise((done) => r.addEventListener('loadend', done));
    const r = new XMLHttpRequest();
    const order: string[] = [];
    r.onload = () => order.push('onload:' + r.responseText);
    r.addEventListener('load', () => order.push('listener'));
    r.onreadystatechange = () => order.push('rsc' + r.readyState);
    r.open('GET', u!);
    r.send();
    await wait(r);
    const first = [r.getResponseHeader('X-A'), r.getResponseHeader('set-cookie'), r.getResponseHeader('nope')];
    // reuse
    r.open('GET', u!);
    const reopened = r.readyState;
    r.responseType = 'json';
    r.send();
    await wait(r);
    // responseXML and the document type
    const d = new XMLHttpRequest();
    d.open('GET', xml!);
    d.send();
    await wait(d);
    const doc = new XMLHttpRequest();
    doc.open('GET', xml!);
    doc.responseType = 'document';
    doc.send();
    await wait(doc);
    class Mine extends XMLHttpRequest {}
    const m = new Mine();
    return {
      order,
      first,
      reopened,
      reused: r.response,
      xml: d.responseXML?.documentElement.nodeName,
      html: (doc.response as Document | null)?.body?.textContent ?? null,
      kinds: [r instanceof XMLHttpRequest, m instanceof XMLHttpRequest, XMLHttpRequest.DONE, r.DONE, String(r)],
    };
  }, [echo(rig), `${rig.url}/api/xml`] as const);
  expect(more.order.slice(0, 7)).toEqual(['rsc1', 'rsc2', 'rsc3', 'rsc4', 'onload:{"n":"é"}', 'listener', 'rsc1']);
  expect(more.first).toEqual(['1', null, null]);
  expect(more.reopened).toBe(1);
  expect(more.reused).toEqual({ n: 'é' });
  expect([more.xml, more.html]).toEqual(['root', 'hi']);
  expect(more.kinds).toEqual([true, true, 4, 4, '[object XMLHttpRequest]']);
  expect(rig.hits).toEqual([]);
});

test('AC-9: the event order is the same with and without a mock (success, abort, timeout; with and without a body)', async ({ context, worker, rig }) => {
  const mocked = await ready(
    await open(context, worker, rig, [
      mock('ok', '/api/echo', cue(reply({ text: 'hello world' }))),
      mock('hang', '/api/hang', cue({ type: 'fault', kind: 'timeout' })),
    ]),
  );
  const plain = await context.newPage();
  await plain.goto(rig.other);
  await ready(plain);
  const cases: [string, string, Opts][] = [
    ['success', '/api/echo', {}],
    ['success body', '/api/echo', { method: 'POST', body: 'data' }],
    ['abort', '/api/hang', { abortAfter: 150 }],
    ['abort body', '/api/hang', { method: 'POST', body: 'data', abortAfter: 150 }],
    ['timeout', '/api/hang', { timeout: 150 }],
    ['timeout body', '/api/hang', { method: 'POST', body: 'data', timeout: 150 }],
  ];
  for (const [name, path, opts] of cases) {
    const a = await x(mocked, rig.url + path, opts);
    const b = await x(plain, rig.other + path, opts);
    expect(a.log, name).toEqual(b.log);
    expect(a.log.length, name).toBeGreaterThan(3);
  }
});

test('AC-10: axios and jQuery work on a mocked XHR (success, 4xx, timeout, cancel, POST)', async ({ context, worker, rig }) => {
  const mocks = [
    mock('get', '/api/echo', { match: { methods: ['GET'], url: { type: 'contains', value: '/api/echo' } }, ...cue(reply({ json: { via: 'mock' } })) }),
    mock('post', '/api/echo', { match: { methods: ['POST'], url: { type: 'contains', value: '/api/echo' } }, ...cue(reply({ status: 201, json: { created: true } })) }),
    mock('404', '/api/missing', cue(reply({ status: 404, json: { error: 'mocked' } }))),
    mock('hang', '/api/hang', cue({ type: 'fault', kind: 'timeout' })),
    mock('err', '/api/err', cue({ type: 'fault', kind: 'network-error' })),
  ];
  const axiosPage = await open(context, worker, rig, mocks, '/axios');
  const a = await axiosPage.evaluate(async (base) => {
    const axios = (window as unknown as { axios: typeof import('axios').default }).axios;
    const fail = async (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string; response?: { status: number; data: unknown } }) => [e.code, e.response?.status, e.response?.data]);
    const control = new AbortController();
    const cancelled = fail(axios.get(`${base}/api/hang`, { signal: control.signal }));
    setTimeout(() => control.abort(), 100);
    return {
      get: (await axios.get(`${base}/api/echo`)).data,
      post: (await axios.post(`${base}/api/echo`, { a: 1 })).status,
      e404: await fail(axios.get(`${base}/api/missing`)),
      timeout: await fail(axios.get(`${base}/api/hang`, { timeout: 150 })),
      network: await fail(axios.get(`${base}/api/err`)),
      cancelled: await cancelled,
    };
  }, rig.url);
  expect(a).toEqual({ get: { via: 'mock' }, post: 201, e404: ['ERR_BAD_REQUEST', 404, { error: 'mocked' }], timeout: ['ECONNABORTED', undefined, undefined], network: ['ERR_NETWORK', undefined, undefined], cancelled: ['ERR_CANCELED', undefined, undefined] });

  const jqPage = await open(context, worker, rig, mocks, '/jquery');
  const j = await jqPage.evaluate(async (base) => {
    interface Jq extends Promise<unknown> { always(f: (a: unknown, status: string, third: unknown) => void): void; abort(): void }
    const $ = (window as unknown as { jQuery: { ajax(o: unknown): Jq; getJSON(u: string): Promise<unknown>; post(u: string, d: unknown): Jq } }).jQuery;
    const done = (r: Jq) => new Promise<unknown>((res) => void r.always((_a, status, third) => res([status, typeof third === 'string' ? third : (third as { status?: number }).status])));
    const aborting = $.ajax({ url: `${base}/api/hang` });
    setTimeout(() => aborting.abort(), 100);
    return {
      get: await $.getJSON(`${base}/api/echo`),
      post: await done($.post(`${base}/api/echo`, { a: 1 })),
      e404: await done($.ajax({ url: `${base}/api/missing`, dataType: 'json' })),
      timeout: await done($.ajax({ url: `${base}/api/hang`, timeout: 150 })),
      network: await done($.ajax({ url: `${base}/api/err` })),
      aborted: await done(aborting),
    };
  }, rig.url);
  expect(j.get).toEqual({ via: 'mock' });
  expect(j.post).toEqual(['success', 201]);
  expect(j.e404).toEqual(['error', 'Not Found']);
  expect(j.timeout).toEqual(['timeout', 'timeout']);
  expect(j.network).toEqual(['error', '']);
  expect(j.aborted).toEqual(['abort', 'abort']);
  expect(rig.hits).toEqual([]);
});

test('AC-11: an XHR before the mocks arrive follows the 300 ms rule; with no match the real XHR runs unchanged', async ({ context, worker, rig }) => {
  await seed(worker, file([mock('m', '/api/echo', cue(reply({ json: { via: 'mock' } })))]));
  // Mocks in time: the first request, sent as the page starts, is mocked.
  const early = await context.newPage();
  await early.goto(`${rig.url}/xhr-first-async`);
  expect(await early.evaluate(() => (window as unknown as { result: Promise<unknown> }).result)).toEqual({ via: 'mock' });
  expect(rig.hits).toEqual([]);
  await early.close();

  // Mocks late: after 300 ms it goes to the real server and shows the !.
  await worker.evaluate(() => chrome.storage.local.set({ testDelayMs: 1500 }));
  const late = await context.newPage();
  const started = Date.now();
  await late.goto(`${rig.url}/xhr-first-async`);
  expect(await late.evaluate(() => (window as unknown as { result: Promise<{ via: string }> }).result)).toMatchObject({ via: 'real' });
  expect(Date.now() - started).toBeGreaterThanOrEqual(250);
  expect(rig.hits).toHaveLength(1);
  await expect.poll(() => badge(worker, `${rig.url}/xhr-first-async`)).toBe('!');
  await worker.evaluate(() => chrome.storage.local.set({ testDelayMs: 0 }));

  // No match: same headers, body, timeout and events as without the extension.
  rig.hits.length = 0;
  const never = await ready(await open(context, worker, rig, [mock('never', '/api/echo', { match: { url: { type: 'contains', value: '/api/echo' }, body: { contains: 'NEVER' } }, ...cue(reply({ text: 'mocked' })) })]));
  const plain = await context.newPage();
  await plain.goto(rig.other);
  await ready(plain);
  for (const opts of [{ method: 'POST', body: 'text body', headers: { 'x-a': '7', 'content-type': 'text/x-mine' } }, { method: 'PUT', body: 'x' }, {}] as Opts[]) {
    const a = await x(never, echo(rig), opts);
    const hitsA = rig.hits.splice(0);
    const b = await x(plain, `${rig.other}/api/echo`, opts);
    const hitsB = rig.hits.splice(0);
    expect(a.log).toEqual(b.log);
    expect(a.text).toBe(b.text);
    expect(hitsA.map((h) => [h.method, h.body, h.headers['x-a'], h.headers['content-type']])).toEqual(hitsB.map((h) => [h.method, h.body, h.headers['x-a'], h.headers['content-type']]));
    expect(hitsA).toHaveLength(1);
  }
  const t1 = await x(never, `${rig.url}/api/slow`, { timeout: 100 });
  const t2 = await x(plain, `${rig.other}/api/slow`, { timeout: 100 });
  expect(t1.log).toEqual(t2.log);
  expect(t1.log).toContain('timeout');
});

test('AC-12: sync XHR is answered when no wait is needed, skips mocks that must wait, and goes to the real server at once before the mocks arrive', async ({ context, worker, rig }) => {
  const mocks = [
    mock('slow', '/api/echo', { match: { url: { type: 'contains', value: '/api/echo' }, headers: { 'x-n': { equals: '1' } } }, ...cue(reply({ text: 'slow', delay: 300 })) }),
    mock('hang', '/api/echo', { match: { url: { type: 'contains', value: '/api/echo' }, headers: { 'x-n': { equals: '1' } } }, ...cue({ type: 'fault', kind: 'timeout' }) }),
    mock('blob', '/api/echo', { match: { url: { type: 'contains', value: '/api/echo' }, body: { contains: 'blobby' } }, ...cue(reply({ text: 'blob-mock' })) }),
    mock('fast', '/api/echo', { match: { url: { type: 'contains', value: '/api/echo' }, headers: { 'x-n': { regex: '^[12]$' } } }, ...cue(reply({ text: 'fast' })) }),
    mock('only-slow', '/api/doc', cue(reply({ text: 'slow doc', delay: 300 }))),
  ];
  const page = await open(context, worker, rig, mocks);
  const sync = (p: Page, u: string, n: string, body?: unknown) =>
    p.evaluate(
      ([url, n, kind]) => {
        const r = new XMLHttpRequest();
        r.open(kind ? 'POST' : 'GET', url!, false);
        r.setRequestHeader('x-n', n!);
        r.send(kind === 'blob' ? new Blob(['blobby']) : kind === 'text' ? 'blobby' : null);
        return [r.status, r.responseText.startsWith('{') ? 'real' : r.responseText];
      },
      [u, n, body as string | undefined] as const,
    );
  expect(await sync(page, echo(rig), '2')).toEqual([200, 'fast']);
  expect(await sync(page, echo(rig), '1')).toEqual([200, 'fast']); // slow and hang skipped, fast answers
  expect(await sync(page, echo(rig), '3', 'text')).toEqual([200, 'blob-mock']);
  expect(await sync(page, echo(rig), '3', 'blob')).toEqual([200, 'real']); // a Blob cannot be read: skipped, none left
  expect(rig.hits).toHaveLength(1);
  expect(await sync(page, `${rig.url}/api/doc`, '1')).toEqual([200, expect.any(String)]);
  expect(rig.hits).toHaveLength(2);
  expect(await badge(worker, rig.url + '/')).toBe('');

  // Before the mocks arrive: the real server, at once, and the !.
  await worker.evaluate(() => chrome.storage.local.set({ testDelayMs: 1500 }));
  rig.hits.length = 0;
  const first = await context.newPage();
  await first.goto(`${rig.url}/xhr-first-sync`);
  expect(await first.evaluate(() => (window as unknown as { result: { via: string } }).result)).toMatchObject({ via: 'real' });
  expect(rig.hits).toHaveLength(1);
  await expect.poll(() => badge(worker, `${rig.url}/xhr-first-sync`)).toBe('!');
});

test('AC-5 (XHR): a body condition matches live as the test API says, for every body kind', async ({ context, worker, rig }) => {
  const conditions = [{ contains: 'a' }, { equals: '{"a":1,"n":"héllo"}' }, { equals: 'a=1&b=%C3%A9' }, { json: { a: 1 } }, { contains: 'zzz' }];
  const mocks = conditions.map((body, i) => mock(`c${i}`, '/api/echo', { match: { url: { type: 'contains', value: '/api/echo' }, body }, ...cue(reply({ text: `mocked-${i}` })) }));
  const page = await open(context, worker, rig, mocks);
  const data = file(mocks);
  const shapes: [string, string | undefined][] = [['string', '{"a":1,"n":"héllo"}'], ['params', 'a=1&b=%C3%A9'], ['blob', '{"a":1,"n":"héllo"}'], ['buffer', '{"a":1,"n":"héllo"}'], ['typed', '{"a":1,"n":"héllo"}'], ['formdata', undefined]];
  for (const [shape, text] of shapes) {
    const live = await page.evaluate(
      ([u, shape]) =>
        new Promise<string>((resolve) => {
          const json = '{"a":1,"n":"héllo"}';
          const body: Record<string, () => XMLHttpRequestBodyInit> = {
            string: () => json,
            params: () => new URLSearchParams({ a: '1', b: 'é' }),
            blob: () => new Blob([json]),
            buffer: () => new TextEncoder().encode(json).buffer as ArrayBuffer,
            typed: () => new TextEncoder().encode(json),
            formdata: () => new FormData(),
          };
          const r = new XMLHttpRequest();
          r.open('POST', u!);
          r.onload = () => resolve(r.responseText.startsWith('mocked-') ? r.responseText : 'real');
          r.send(body[shape!]!());
        }),
      [echo(rig), shape] as const,
    );
    const expected = mocks.findIndex((m) => testMock(data as never, m.id, { method: 'POST', url: echo(rig), ...(text === undefined ? {} : { body: text }) })?.matched);
    expect(live, shape).toBe(expected === -1 ? 'real' : `mocked-${expected}`);
  }
});

test('AC-6 and AC-25/26 (XHR): response and request changes on the real server', async ({ context, worker, rig }) => {
  const page = await ready(
    await open(context, worker, rig, [
      mock('resp', '/api/doc', { response: { status: 201, body: { type: 'merge-patch', patch: { a: null, b: { d: 3 } } } }, ...cue({ type: 'real' }) }),
      mock('bad', '/api/big', { response: { status: 202, body: { type: 'json-patch', ops: [{ op: 'test', path: '/a', value: 1 }] } }, ...cue({ type: 'real' }) }),
      mock('json', '/api/echo', { match: { url: { type: 'contains', value: '/api/echo' }, headers: { 'x-case': { equals: 'json' } } }, request: { body: { type: 'replace', json: { z: 1 } } }, ...cue({ type: 'real' }) }),
      mock('patch', '/api/echo', { match: { url: { type: 'contains', value: '/api/echo' }, headers: { 'x-case': { equals: 'patch' } } }, request: { body: { type: 'merge-patch', patch: { b: 2 } } }, ...cue({ type: 'real' }) }),
      mock('orig', '/api/echo', { match: { url: { type: 'contains', value: '/api/echo' }, body: { equals: 'old' } }, request: { body: { type: 'replace', text: 'new' } }, ...cue({ type: 'real' }) }),
    ]),
  );
  const doc = await x(page, `${rig.url}/api/doc`);
  expect([doc.status, doc.text]).toEqual([201, '{"b":{"c":2,"d":3}}']);
  expect(doc.headers).toContain('x-keep: 1');
  expect(doc.headers).not.toContain('content-length');
  const big = await x(page, `${rig.url}/api/big`);
  expect([big.status, big.text]).toEqual([202, '0123456789']); // the patch failed: not JSON, body unchanged
  const seen = async (opts: Opts) => JSON.parse((await x(page, echo(rig), opts)).text!) as { method: string; body: string; type: string | null; a: string | null };
  expect(await seen({ method: 'POST', body: 'old', headers: { 'x-case': 'json', 'x-a': '1' } })).toMatchObject({ method: 'POST', body: '{"z":1}', type: 'application/json', a: '1' });
  expect(await seen({ method: 'PUT', body: 'old', headers: { 'x-case': 'json', 'content-type': 'text/x-mine' } })).toMatchObject({ method: 'PUT', body: '{"z":1}', type: 'text/x-mine' });
  expect(await seen({ method: 'POST', body: '{"a":1}', headers: { 'x-case': 'patch', 'content-type': 'application/x-mine' } })).toMatchObject({ body: '{"a":1,"b":2}', type: 'application/x-mine' });
  expect(await seen({ method: 'POST', body: 'not json', headers: { 'x-case': 'patch' } })).toMatchObject({ body: 'not json' });
  expect(await seen({ method: 'GET', headers: { 'x-case': 'json' } })).toMatchObject({ method: 'GET', body: '' });
  expect(await seen({ method: 'POST', body: 'old' })).toMatchObject({ body: 'new' }); // the condition saw the original body
});

test('AC-19 to 23 (XHR): delays, abort and timeout in a delay, network-error, block, timeout', async ({ context, worker, rig }) => {
  const page = await ready(
    await open(context, worker, rig, [
      mock('d', '/api/doc', cue(reply({ text: 'late', delay: 400 }), reply({ text: 'ranged', delay: { min: 200, max: 400 } }), { type: 'real', delay: 400 })),
      mock('real', '/api/echo', cue({ type: 'real', delay: 1500 })),
      mock('n', '/api/err', cue({ type: 'fault', kind: 'network-error' }, { type: 'fault', kind: 'block' })),
      mock('t', '/api/hang', cue({ type: 'fault', kind: 'timeout' })),
    ]),
  );
  const timed = async (url: string, opts: Opts = {}) => {
    const t = Date.now();
    const out = await x(page, url, opts);
    return [Date.now() - t, out] as const;
  };
  const [t1, a] = await timed(`${rig.url}/api/doc`);
  expect([a.text, t1 >= 380]).toEqual(['late', true]);
  const [t2, b] = await timed(`${rig.url}/api/doc`);
  expect([b.text, t2 >= 180]).toEqual(['ranged', true]);
  rig.hits.length = 0;
  const [t3, c] = await timed(`${rig.url}/api/doc`);
  expect([t3 >= 380, c.status, rig.hits.length]).toEqual([true, 200, 1]);

  rig.hits.length = 0;
  const abort = await x(page, echo(rig), { abortAfter: 200 });
  const timeout = await x(page, echo(rig), { timeout: 200 });
  await page.waitForTimeout(1800);
  expect(abort.log).toEqual(['loadstart', 'rsc4', 'up:abort', 'up:loadend', 'abort', 'loadend']);
  expect(timeout.log).toEqual(['loadstart', 'rsc4', 'up:timeout', 'up:loadend', 'timeout', 'loadend']);
  expect(rig.hits).toEqual([]);

  for (let i = 0; i < 2; i++) {
    const e = await x(page, `${rig.url}/api/err`);
    expect([e.log, e.status, e.readyState]).toEqual([['loadstart', 'rsc4', 'up:error', 'up:loadend', 'error', 'loadend'], 0, 4]);
  }
  expect((await x(page, `${rig.url}/api/hang`, { timeout: 300 })).log).toEqual(['loadstart', 'rsc4', 'up:timeout', 'up:loadend', 'timeout', 'loadend']);
  expect((await x(page, `${rig.url}/api/hang`, { abortAfter: 300 })).log).toEqual(['loadstart', 'rsc4', 'up:abort', 'up:loadend', 'abort', 'loadend']);
  expect(rig.hits).toEqual([]);
});

test('AC-24 (XHR): cut-body gives N bytes then an error; without a body the real response is cut', async ({ context, worker, rig }) => {
  const page = await ready(
    await open(context, worker, rig, [
      mock('own', '/api/echo', cue({ type: 'fault', kind: 'cut-body', bytes: 3, text: 'hello', status: 206 }, { type: 'fault', kind: 'cut-body', bytes: 50, json: { a: 1 } })),
      mock('real', '/api/big', cue({ type: 'fault', kind: 'cut-body', bytes: 4 })),
    ]),
  );
  const a = await x(page, echo(rig));
  expect(a.seen).toEqual(['2:206:', '3:206:hel', '4:0:']);
  expect(a.log.at(-3)).toBe('rsc4');
  expect(a.log.slice(-2)).toEqual(['error', 'loadend']);
  expect((await x(page, echo(rig))).seen).toEqual(['2:200:', '3:200:{"a":1}', '4:0:']);
  expect(rig.hits).toEqual([]);
  expect((await x(page, `${rig.url}/api/big`)).seen).toEqual(['2:200:', '3:200:0123', '4:0:']);
  expect(rig.hits).toHaveLength(1);
});
