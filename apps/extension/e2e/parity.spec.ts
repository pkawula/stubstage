import type { Frame } from '@playwright/test';
import { openDriver, type Driver, type Mode } from './drivers';
import { expect, type MockData, type Page } from './fixtures';
import { cue, mock, reply, test as rigTest, type Rig } from './rig';

// Issue 161, AC-2: one set of cases (same mocks, page actions and expectations), run with the extension and with the
// headless runner. Covers AC-3 to AC-7 and AC-14.

const test = rigTest.extend<{ mode: Mode; driver: Driver }>({
  mode: ['extension', { option: true }],
  driver: async ({ mode }, provide, info) => {
    const driver = await openDriver(mode, info);
    await provide(driver);
    await driver.close();
  },
});

async function start(driver: Driver, rig: Rig, mocks: MockData[], path = '/', scenes: unknown[] = []): Promise<Page> {
  await driver.load(mocks, scenes);
  const page = await driver.context.newPage();
  await page.goto(rig.url + path);
  return page;
}
const seq = (over: object, ...cues: object[]) => ({ sequence: { pick: 'order', ...over, cues } });
const ids = (n: number) => Array.from({ length: n }, (_, i) => reply({ status: 201 + i }));
const get = (at: Page | Frame, url: string) => at.evaluate(async (u) => (await fetch(u)).status, url);
const xhr = (at: Page | Frame, url: string) =>
  at.evaluate(
    (u) =>
      new Promise<number>((resolve) => {
        const x = new XMLHttpRequest();
        x.open('GET', u);
        x.onloadend = () => resolve(x.status);
        x.send();
      }),
    url,
  );
const many = async (at: Page | Frame, url: string, n: number) => {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(await get(at, url));
  return out;
};
const inner = async (page: Page) => {
  const frame = page.frames().find((f) => f !== page.mainFrame())!;
  await frame.waitForLoadState();
  return frame;
};

interface Shot {
  status: number;
  headers: Record<string, string>;
  bytes: number[];
  ms: number;
  error?: string;
}
/** One request by fetch or XHR: what the page got. `abort` stops it after that many ms. */
const shot = (at: Page, via: 'fetch' | 'xhr', url: string, init: { method?: string; body?: string; headers?: Record<string, string>; abort?: number } = {}): Promise<Shot> =>
  at.evaluate(
    async ([how, u, o]) => {
      const t = performance.now();
      const done = (status: number, headers: [string, string][], bytes: ArrayBuffer, error?: string) => ({
        status,
        headers: Object.fromEntries(headers),
        bytes: [...new Uint8Array(bytes)],
        ms: performance.now() - t,
        ...(error ? { error } : {}),
      });
      if (how === 'fetch') {
        let status = 0;
        let headers: [string, string][] = [];
        const got: number[] = [];
        try {
          const r = await fetch(u, { ...o, ...(o.abort ? { signal: AbortSignal.timeout(o.abort) } : {}) });
          status = r.status;
          headers = [...r.headers];
          const reader = r.body?.getReader();
          for (let x = await reader?.read(); x && !x.done; x = await reader!.read()) got.push(...x.value);
          return done(status, headers, new Uint8Array(got).buffer);
        } catch (e) {
          return done(status, headers, new Uint8Array(got).buffer, (e as Error).name);
        }
      }
      return new Promise<ReturnType<typeof done>>((resolve) => {
        const x = new XMLHttpRequest();
        x.open(o.method ?? 'GET', u);
        x.responseType = 'arraybuffer';
        for (const [k, v] of Object.entries(o.headers ?? {})) x.setRequestHeader(k, v);
        if (o.abort) x.timeout = o.abort;
        let error: string | undefined;
        x.onerror = () => (error = 'TypeError');
        x.ontimeout = () => (error = 'TimeoutError');
        x.onloadend = () => {
          const headers = x.getAllResponseHeaders().split('\r\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trim()] as [string, string]);
          resolve(done(x.status, headers, (x.response as ArrayBuffer) ?? new ArrayBuffer(0), error));
        };
        x.send(o.body ?? null);
      });
    },
    [via, url, init] as const,
  );
const VIAS = ['fetch', 'xhr'] as const;
const text = (s: Shot) => Buffer.from(s.bytes).toString('utf8');

function cases(): void {
  test('AC-3: order with repeat, and after last, loop and real', async ({ driver, rig }) => {
    const cues = [reply({ status: 201, repeat: 2 }), reply({ status: 202 })];
    const page = await start(
      driver,
      rig,
      ['last', 'loop', 'real'].map((after) => mock(after, `/api/echo?${after}`, seq({ after }, ...cues))),
    );
    expect(await many(page, `${rig.url}/api/echo?last`, 5)).toEqual([201, 201, 202, 202, 202]);
    expect(await many(page, `${rig.url}/api/echo?loop`, 5)).toEqual([201, 201, 202, 201, 201]);
    expect(await many(page, `${rig.url}/api/echo?real`, 5)).toEqual([201, 201, 202, 200, 200]);
    expect(rig.hits).toHaveLength(2);
  });

  test('AC-3: by call number, by time and at random (a cue of weight 0 never plays)', async ({ driver, rig }) => {
    const page = await start(driver, rig, [
      mock('call', '/api/echo?call', seq({ pick: 'call' }, reply({ status: 201, calls: { from: 2, to: 3 } }), reply({ status: 202, calls: { from: 5 } }))),
      mock('time', '/api/echo?time', seq({ pick: 'time' }, reply({ status: 201, time: { to: 1500 } }), reply({ status: 202, time: { from: 1501 } }))),
      mock('random', '/api/echo?random', seq({ pick: 'random' }, reply({ status: 201, weight: 0 }), reply({ status: 202, weight: 1 }), reply({ status: 203, weight: 1 }))),
    ]);
    expect(await many(page, `${rig.url}/api/echo?call`, 6)).toEqual([200, 201, 201, 200, 202, 202]);
    expect(await get(page, `${rig.url}/api/echo?time`)).toBe(201);
    await page.waitForTimeout(1700);
    expect(await get(page, `${rig.url}/api/echo?time`)).toBe(202);
    const random = await many(page, `${rig.url}/api/echo?random`, 60);
    expect([...new Set(random)].sort()).toEqual([202, 203]);
  });

  test('AC-3: counterBy path and query key, and fetch and XHR share a counter', async ({ driver, rig }) => {
    const page = await start(driver, rig, [
      mock('by-path', '/api/echo', seq({ counterBy: 'path' }, ...ids(3))),
      mock('by-key', '/api/doc', seq({ counterBy: 'id' }, ...ids(3))),
    ]);
    const u = (path: string) => rig.url + path;
    expect([await get(page, u('/api/echo')), await xhr(page, u('/api/echo')), await get(page, u('/api/echo')), await get(page, u('/api/echo?x=1'))]).toEqual([201, 202, 203, 203]);
    expect([await get(page, u('/api/doc?id=1')), await xhr(page, u('/api/doc?id=2')), await get(page, u('/api/doc?id=1')), await xhr(page, u('/api/doc'))]).toEqual([201, 201, 202, 201]);
    expect(rig.hits).toEqual([]);
  });

  for (const count of ['page', 'tab']) {
    test(`AC-3: three parallel calls each get their own cue (count: ${count})`, async ({ driver, rig }) => {
      const page = await start(driver, rig, [mock('m', '/api/echo', seq({ count }, ...ids(3).map((c, i) => ({ ...c, delay: 30 - i * 10 }))))]);
      const all = await page.evaluate(async (u) => (await Promise.all([fetch(u), fetch(u), fetch(u)])).map((r) => r.status), `${rig.url}/api/echo`);
      expect([...all].sort()).toEqual([201, 202, 203]);
    });
  }

  test('AC-3: a page counter restarts on reload and is separate for each frame', async ({ driver, rig }) => {
    const url = `${rig.url}/api/echo`;
    const page = await start(driver, rig, [mock('m', '/api/echo', seq({}, ...ids(3)))], '/frame');
    const frame = await inner(page);
    expect(await many(page, url, 2)).toEqual([201, 202]);
    expect(await get(frame, url)).toBe(201);
    await page.reload();
    expect(await get(page, url)).toBe(201);
  });

  test('AC-3: a tab counter survives reload, is shared by the frames of the page and differs between pages', async ({ driver, rig }) => {
    const url = `${rig.url}/api/echo`;
    const page = await start(driver, rig, [mock('m', '/api/echo', seq({ count: 'tab' }, ...ids(6)))], '/frame');
    expect(await get(page, url)).toBe(201);
    expect(await get(await inner(page), url)).toBe(202);
    await page.reload();
    expect(await get(page, url)).toBe(203);
    expect(await xhr(page, url)).toBe(204);
    const other = await driver.context.newPage();
    await other.goto(`${rig.url}/`);
    expect(await get(other, url)).toBe(201);
    expect(rig.hits).toEqual([]);
  });

  test('AC-4: status, headers and json, text and base64 bytes', async ({ driver, rig }) => {
    const bodies = [reply({ status: 201, json: { n: 'é' }, headers: { 'x-a': '1' } }), reply({ text: 'héllo' }), reply({ base64: 'AP8B' })];
    const page = await start(driver, rig, [mock('f', '/api/echo?fetch', cue(...bodies)), mock('x', '/api/echo?xhr', cue(...bodies))]);
    for (const via of VIAS) {
      const url = `${rig.url}/api/echo?${via}`;
      const [json, plain, bytes] = [await shot(page, via, url), await shot(page, via, url), await shot(page, via, url)];
      expect([json.status, json.headers['x-a'], json.headers['content-type'], text(json)], via).toEqual([201, '1', 'application/json', '{"n":"é"}']);
      expect([plain.status, text(plain)], via).toEqual([200, 'héllo']);
      expect(bytes.bytes, via).toEqual([0, 255, 1]);
    }
    expect(rig.hits).toEqual([]);
  });

  test('AC-4: a fixed delay never ends early, a min/max delay never before min', async ({ driver, rig }) => {
    const page = await start(driver, rig, [mock('fixed', '/api/echo?fixed', cue(reply({ delay: 300 }))), mock('range', '/api/echo?range', cue(reply({ delay: { min: 200, max: 400 } })))]);
    for (const via of VIAS) {
      for (let i = 0; i < 3; i++) {
        expect((await shot(page, via, `${rig.url}/api/echo?fixed`)).ms, via).toBeGreaterThanOrEqual(299);
        expect((await shot(page, via, `${rig.url}/api/echo?range`)).ms, via).toBeGreaterThanOrEqual(199);
      }
    }
  });

  test('AC-4: network-error, block, timeout and cut-body', async ({ driver, rig }) => {
    const fault = (kind: string, over: object = {}) => ({ type: 'fault', kind, ...over });
    const page = await start(driver, rig, [
      mock('ne', '/api/echo?ne', cue(fault('network-error'))),
      mock('block', '/api/echo?block', cue(fault('block'))),
      mock('timeout', '/api/echo?timeout', cue(fault('timeout'))),
      mock('cut', '/api/echo?cut', cue(fault('cut-body', { bytes: 4, status: 201, text: '0123456789' }))),
      mock('cut-real', '/api/big', cue(fault('cut-body', { bytes: 3 }))),
    ]);
    for (const via of VIAS) {
      for (const kind of ['ne', 'block']) {
        const got = await shot(page, via, `${rig.url}/api/echo?${kind}`);
        expect([got.status, got.error], `${via} ${kind}`).toEqual([0, 'TypeError']);
      }
      const late = await shot(page, via, `${rig.url}/api/echo?timeout`, { abort: 300 });
      expect([late.status, late.error], via).toEqual([0, 'TimeoutError']);
      expect(late.ms).toBeGreaterThanOrEqual(299);
      const cut = await shot(page, via, `${rig.url}/api/echo?cut`);
      const cutReal = await shot(page, via, `${rig.url}/api/big`);
      // The head arrives, then the body ends in a network error. XHR drops status and body then.
      expect([cut.status, text(cut), cut.error], via).toEqual(via === 'fetch' ? [201, '0123', 'TypeError'] : [0, '', 'TypeError']);
      expect([cutReal.status, text(cutReal), cutReal.error], via).toEqual(via === 'fetch' ? [200, '012', 'TypeError'] : [0, '', 'TypeError']);
    }
    expect(rig.hits.map((h) => h.path)).toEqual(['/api/big', '/api/big']);
  });

  test('AC-5: an unmatched request arrives once with the same method, headers and body', async ({ driver, rig }) => {
    const never = mock('never', '/api/echo', { match: { url: { type: 'contains', value: '/api/echo' }, body: { contains: 'NEVER' } }, ...cue(reply({ text: 'mocked' })) });
    const page = await start(driver, rig, [never]);
    for (const via of VIAS) {
      const got = await shot(page, via, `${rig.url}/api/echo`, { method: 'POST', body: `body of ${via}`, headers: { 'x-a': '7', 'content-type': 'text/x-mine' } });
      expect(JSON.parse(text(got)), via).toEqual({ via: 'real', method: 'POST', body: `body of ${via}`, type: 'text/x-mine', a: '7' });
    }
    expect(rig.hits.map((h) => [h.method, h.body, h.headers['x-a']])).toEqual([['POST', 'body of fetch', '7'], ['POST', 'body of xhr', '7']]);
  });

  test('AC-5: response changes alter the real answer, a request body change reaches the server', async ({ driver, rig }) => {
    const change = (id: string, over: object) => mock(id, `/api/doc?${id}`, over);
    const page = await start(driver, rig, [
      change('status', { response: { status: 418 } }),
      change('replace', { response: { body: { type: 'replace', text: 'new' } } }),
      change('patch', { response: { body: { type: 'json-patch', ops: [{ op: 'replace', path: '/b/c', value: 9 }] } } }),
      change('merge', { response: { body: { type: 'merge-patch', patch: { a: null, d: 4 } } } }),
      mock('request', '/api/echo', { request: { body: { type: 'json-patch', ops: [{ op: 'add', path: '/added', value: 1 }] } } }),
    ]);
    for (const via of VIAS) {
      const u = (id: string) => `${rig.url}/api/doc?${id}`;
      const status = await shot(page, via, u('status'));
      expect([status.status, status.headers['x-keep'], text(status)], via).toEqual([418, '1', '{"a":1,"b":{"c":2}}']);
      expect(text(await shot(page, via, u('replace'))), via).toBe('new');
      expect(JSON.parse(text(await shot(page, via, u('patch')))), via).toEqual({ a: 1, b: { c: 9 } });
      expect(JSON.parse(text(await shot(page, via, u('merge')))), via).toEqual({ b: { c: 2 }, d: 4 });
      const sent = await shot(page, via, `${rig.url}/api/echo`, { method: 'POST', body: '{"x":2}', headers: { 'content-type': 'application/json' } });
      expect(JSON.parse(JSON.parse(text(sent)).body), via).toEqual({ x: 2, added: 1 });
    }
  });

  test('AC-5: a patch that cannot be made leaves the body as it is and adds a log note', async ({ driver, rig }) => {
    const ops = [{ op: 'replace', path: '/no/such', value: 1 }];
    const page = await start(driver, rig, [mock('res', '/api/doc', { response: { body: { type: 'json-patch', ops } } }), mock('req', '/api/echo', { request: { body: { type: 'json-patch', ops } } })]);
    for (const via of VIAS) {
      expect(text(await shot(page, via, `${rig.url}/api/doc`)), via).toBe('{"a":1,"b":{"c":2}}');
      const sent = await shot(page, via, `${rig.url}/api/echo`, { method: 'POST', body: '{"x":2}' });
      expect(JSON.parse(text(sent)).body, via).toBe('{"x":2}');
    }
    const log = await driver.log(page, 4);
    expect(log.map((e) => e.notes)).toEqual(['Response', 'Request', 'Response', 'Request'].map((side) => [`${side} body not changed`]));
  });

  test('AC-6: fetch SSE chunks arrive in order with their waits, the first before the last is sent', async ({ driver, rig }) => {
    const steps = [{ do: 'send', text: 'one' }, { do: 'wait', ms: 600 }, { do: 'send', text: 'two' }];
    const page = await start(driver, rig, [mock('s', '/api/chat', cue({ type: 'stream', kind: 'fetch', format: 'sse', steps, end: 'close' }))]);
    const got = await page.evaluate(async (url) => {
      const started = performance.now();
      const res = await fetch(url);
      const reader = res.body!.getReader();
      const chunks: string[] = [];
      const at: number[] = [];
      for (let x = await reader.read(); !x.done; x = await reader.read()) {
        chunks.push(new TextDecoder().decode(x.value));
        at.push(performance.now() - started);
      }
      return { type: res.headers.get('content-type'), chunks, at };
    }, `${rig.url}/api/chat`);
    expect([got.type, got.chunks]).toEqual(['text/event-stream', ['data: one\n\n', 'data: two\n\n']]);
    expect(got.at[0]).toBeLessThan(500);
    expect(got.at[1]! - got.at[0]!).toBeGreaterThanOrEqual(500);
  });

  test('AC-6: EventSource events arrive and it reconnects', async ({ driver, rig }) => {
    const steps = [{ do: 'send', text: 'a', id: '1' }, { do: 'reconnect', ms: 50 }, { do: 'send', text: 'b', event: 'named' }];
    const page = await start(driver, rig, [mock('es', '/api/sse', cue({ type: 'stream', kind: 'eventsource', steps, end: 'never' }))]);
    const got = await page.evaluate(
      (url) =>
        new Promise<string[]>((resolve) => {
          const seen: string[] = [];
          const es = new EventSource(url);
          es.onopen = () => seen.push('open');
          es.onerror = () => seen.push(`error:${es.readyState}`);
          es.onmessage = (e) => seen.push(`message:${e.data}:${e.lastEventId}`);
          es.addEventListener('named', (e) => {
            seen.push(`named:${(e as MessageEvent).data}`);
            es.close();
            resolve(seen);
          });
        }),
      `${rig.url}/api/sse`,
    );
    expect(got).toEqual(['open', 'message:a:1', 'error:0', 'open', 'named:b']);
    expect(rig.hits).toEqual([]);
  });

  test('AC-6: a WebSocket plays open, receive with reply, then close code 4001', async ({ driver, rig }) => {
    const steps = [{ do: 'send', text: 'hello' }, { do: 'receive', match: { equals: 'ping' }, reply: { text: 'pong' } }, { do: 'close', code: 4001, reason: 'bye' }];
    const page = await start(driver, rig, [mock('ws', '/ws', cue({ type: 'stream', kind: 'websocket', steps, end: 'never' }))]);
    const got = await page.evaluate(
      (url) =>
        new Promise<string[]>((resolve) => {
          const seen: string[] = [];
          const ws = new WebSocket(url);
          ws.onopen = () => seen.push('open');
          ws.onmessage = (e) => {
            seen.push(`message:${e.data}`);
            if (e.data === 'hello') ws.send('ping');
          };
          ws.onclose = (e) => resolve([...seen, `close:${e.code}:${e.reason}:${e.wasClean}`]);
        }),
      `${rig.url.replace('http', 'ws')}/ws`,
    );
    expect(got).toEqual(['open', 'message:hello', 'message:pong', 'close:4001:bye:true']);
  });

  test('AC-7: method, URL types, query, headers, body and pageUrl conditions; first match wins; off never plays', async ({ driver, rig }) => {
    const to = (id: string, status: number, match: object, over: object = {}) => mock(id, '', { match, ...cue(reply({ status })), ...over });
    const at = (path: string) => ({ type: 'contains', value: path });
    const page = await start(driver, rig, [
      to('off', 299, { url: at('/api/') }, { enabled: false }),
      to('method', 201, { methods: ['PUT'], url: at('/api/m') }),
      to('exact', 202, { url: { type: 'exact', value: '/api/exact' } }),
      to('wildcard', 203, { url: { type: 'wildcard', value: '/api/w/*/end' } }),
      to('regex', 204, { url: { type: 'regex', value: '/api/r/\\d+$' } }),
      to('param', 205, { url: { type: 'param', value: '/api/p/:id' } }),
      to('query', 206, { url: at('/api/q'), query: { k: { equals: 'v' } } }),
      to('header', 207, { url: at('/api/h'), headers: { 'x-a': { contains: '7' } } }),
      to('body', 208, { url: at('/api/b'), body: { json: { a: 1 } } }),
      to('page-no', 209, { url: at('/api/pu'), pageUrl: { type: 'contains', value: '/other' } }),
      to('page-yes', 210, { url: at('/api/pu'), pageUrl: { type: 'contains', value: '127.0.0.1' } }),
      to('first', 211, { url: at('/api/order') }),
      to('second', 212, { url: at('/api/order') }),
    ]);
    const paths = ['/api/m', '/api/exact', '/api/exact/more', '/api/w/1/end', '/api/w/1', '/api/r/42', '/api/r/x', '/api/p/7', '/api/p/7/8', '/api/q?k=v', '/api/q?k=w', '/api/h', '/api/b', '/api/pu', '/api/order'];
    for (const via of VIAS) {
      const statuses: number[] = [];
      for (const path of paths) statuses.push((await shot(page, via, rig.url + path)).status);
      // 200 (or 404 for no such route) is the real server.
      expect(statuses, via).toEqual([200, 202, 200, 203, 200, 204, 200, 205, 200, 206, 200, 200, 200, 210, 211]);
      expect((await shot(page, via, `${rig.url}/api/m`, { method: 'PUT' })).status, via).toBe(201);
      expect((await shot(page, via, `${rig.url}/api/h`, { headers: { 'x-a': '17' } })).status, via).toBe(207);
      expect((await shot(page, via, `${rig.url}/api/b`, { method: 'POST', body: '{"a":1,"b":2}' })).status, via).toBe(208);
    }
  });

  test('AC-14: the same page actions give these log entries', async ({ driver, rig }) => {
    const scene = { id: 'scene-1', name: 'Checkout fails', enabled: true };
    const page = await start(
      driver,
      rig,
      [
        mock('seq', '/api/echo?seq', { sceneId: scene.id, ...seq({}, reply({ status: 201 }), { type: 'fault', kind: 'network-error' }, { type: 'real' }) }),
        mock('patch', '/api/doc', { response: { body: { type: 'json-patch', ops: [{ op: 'remove', path: '/none' }] } } }),
        mock('ws', '/ws', cue({ type: 'stream', kind: 'websocket', steps: [{ do: 'send', text: 'hi' }, { do: 'close', code: 4001 }], end: 'never' })),
      ],
      '/frame',
      [scene],
    );
    const frame = await inner(page);
    await shot(page, 'fetch', `${rig.url}/api/echo?seq&token=abc`);
    await shot(page, 'xhr', `${rig.url}/api/echo?seq`);
    await shot(page, 'fetch', `${rig.url}/api/echo?seq`);
    await shot(page, 'xhr', `${rig.url}/api/doc`, { method: 'GET' });
    await get(frame, `${rig.url}/api/echo?in-frame`);
    await page.evaluate(() => {
      const x = new XMLHttpRequest();
      x.open('POST', '/api/echo?sync', false);
      x.send('secret body');
    });
    await page.evaluate((url) => new Promise((resolve) => (new WebSocket(url).onclose = resolve)), `${rig.url.replace('http', 'ws')}/ws`);
    const entries = await driver.log(page, 7);
    const plain = JSON.parse(JSON.stringify(entries.map((e) => ({ ...e, time: undefined }))).replaceAll(rig.url, '').replaceAll(rig.url.replace('http', 'ws'), 'ws:')) as unknown;
    const by = (cueNumber: number, cueType: string) => ({ mock: { id: 'seq', name: 'seq', cue: cueNumber, cueType }, scene: { id: scene.id, name: scene.name }, frame: '' });
    expect(plain).toEqual([
      { method: 'GET', url: '/api/echo?seq&token=***', kind: 'fetch', who: 'mock', status: 201, ...by(1, 'response') },
      { method: 'GET', url: '/api/echo?seq', kind: 'xhr', who: 'mock', ...by(2, 'fault') },
      { method: 'GET', url: '/api/echo?seq', kind: 'fetch', who: 'real', mock: { id: 'seq', name: 'seq', cue: 3, cueType: 'real' }, frame: '' },
      { method: 'GET', url: '/api/doc', kind: 'xhr', who: 'real', mock: { id: 'patch', name: 'patch', cueType: 'real' }, frame: '', notes: ['Response body not changed'] },
      { method: 'GET', url: '/api/echo?in-frame', kind: 'fetch', who: 'real', frame: '' },
      { method: 'POST', url: '/api/echo?sync', kind: 'xhr', who: 'real', frame: '' },
      { method: 'GET', url: 'ws:/ws', kind: 'websocket', who: 'mock', mock: { id: 'ws', name: 'ws', cue: 1, cueType: 'stream' }, status: 200, frame: '', notes: ['Step 1: send', 'Step 2: close 4001', 'Ended: close'] },
    ]);
  });
}

for (const mode of ['extension', 'headless'] as const) {
  test.describe(mode, () => {
    test.use({ mode });
    cases();
  });
}
