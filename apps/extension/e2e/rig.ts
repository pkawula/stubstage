import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import type { MockDef } from '@stubstage/core';
import { file, seed, test as base, type MockData, type Page } from './fixtures';

// The local server and helpers shared by the browser tests of the fetch and XHR engines.
// The packages are dev dependencies of this app, so they sit in its node_modules.
const lib = (pkg: string, file: string) => fileURLToPath(new URL(`../node_modules/${pkg}/${file}`, import.meta.url));
const LIBS: Record<string, string> = { '/lib/axios.js': lib('axios', 'dist/axios.js'), '/lib/jquery.js': lib('jquery', 'dist/jquery.js'), '/lib/socket.io.js': lib('socket.io-client', 'dist/socket.io.js') };

export interface Hit { method: string; host: string; url: string; path: string; headers: Record<string, string | string[] | undefined>; body: string; at: number }
export interface Rig { url: string; other: string; two: string; hits: Hit[] }

export const DOC = '{"a":1,"b":{"c":2}}';

export const test = base.extend<{ rig: Rig }>({
  rig: async ({}, provide) => {
    const rig: Rig = { url: '', other: '', two: '', hits: [] };
    const server: Server = createServer((req, res) => {
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const body = Buffer.concat(chunks).toString('utf8');
        const path = (req.url ?? '').split('?')[0]!;
        if (path.startsWith('/api/')) rig.hits.push({ method: req.method!, host: req.headers.host!.split(':')[0]!, url: req.url!, path, headers: req.headers, body, at: Date.now() });
        if (path === '/api/graphql') {
          // Each operation its own answer; nothing else of the request comes back.
          const op = body ? ((JSON.parse(body) as { operationName?: string }).operationName ?? null) : null;
          res.setHeader('content-type', 'application/json').end(JSON.stringify({ op }));
        } else if (path === '/api/echo') {
          res.setHeader('content-type', 'application/json').end(JSON.stringify({ via: 'real', method: req.method, body, type: req.headers['content-type'] ?? null, a: req.headers['x-a'] ?? null }));
        } else if (path === '/api/doc') {
          const zipped = gzipSync(DOC);
          res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip', 'content-length': zipped.length, 'x-keep': '1', 'access-control-allow-origin': '*' }).end(zipped);
        } else if (path.startsWith('/api/net/')) {
          // Any site may ask, and read every header. `closed` allows nobody; `302` goes on to `after`; `stream` sends its end later.
          const cors = path.endsWith('/closed') ? {} : { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
          if (path.endsWith('/302')) return void res.writeHead(302, { ...cors, location: '/api/net/after' }).end();
          res.writeHead(200, { ...cors, 'content-type': 'text/plain', 'x-real': '1', 'x-drop': '1' });
          if (!path.endsWith('/stream')) return void res.end(`real ${body}`);
          res.write('one');
          setTimeout(() => res.end('two'), 800);
        } else if (path === '/api/big') {
          res.setHeader('content-type', 'text/plain').end('0123456789');
        } else if (path === '/api/sse') {
          // A real event stream: one event, then it ends (the browser reconnects, sending Last-Event-ID).
          const last = req.headers['last-event-id'];
          res.writeHead(200, { 'content-type': 'text/event-stream', 'access-control-allow-origin': '*' });
          res.end(`retry: 50\nid: ${last ? '2' : '1'}\ndata: real ${last ?? 'first'}\n\n`);
        } else if (path === '/api/hang') {
          // never answers
        } else if (path === '/api/slow') {
          setTimeout(() => res.setHeader('content-type', 'application/json').end('{"slow":true}'), 600);
        } else if (path === '/api/missing') {
          res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"nope"}');
        } else if (path === '/api/xml') {
          res.setHeader('content-type', 'text/xml').end('<root><a>1</a></root>');
        } else if (LIBS[path]) {
          res.setHeader('content-type', 'text/javascript').end(readFileSync(LIBS[path]!));
        } else if (path === '/socketio') {
          res.setHeader('content-type', 'text/html').end('<!doctype html><script src="/lib/socket.io.js"></script><p>socket.io');
        } else if (path === '/axios' || path === '/jquery') {
          res.setHeader('content-type', 'text/html').end(`<!doctype html><script src="/lib/${path.slice(1)}.js"></script><p>${path}`);
        } else if (path === '/xhr-first-async' || path === '/xhr-first-sync') {
          // The first thing this page does is an XHR (the mocks may not have arrived yet).
          const sync = path.endsWith('-sync');
          res.setHeader('content-type', 'text/html').end(`<!doctype html><script>
const x = new XMLHttpRequest();
x.open('GET', '/api/echo', ${!sync});
window.result = ${sync ? "(x.send(), JSON.parse(x.responseText))" : "new Promise((r) => { x.onload = () => r(JSON.parse(x.responseText)); x.send(); })"};
</script>`);
        } else if (path === '/frame-two') {
          res.setHeader('content-type', 'text/html').end(`<!doctype html><iframe src="${rig.two}/blank"></iframe>`);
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
    rig.two = `http://two.localhost:${port}`; // a second allowed site in the test build
    await provide(rig);
    server.close();
  },
});

export const mock = (id: string, path: string, over: Partial<MockDef> | Record<string, unknown> = {}): MockData => ({
  id,
  name: id,
  enabled: true,
  match: { url: { type: 'contains', value: path } },
  ...over,
});
export const cue = (...cues: object[]): Record<string, unknown> => ({ sequence: { pick: 'order', cues } });
export const reply = (over: object = {}) => ({ type: 'response', status: 200, ...over });

export async function open(context: import('@playwright/test').BrowserContext, worker: import('@playwright/test').Worker, rig: Rig, mocks: MockData[], path = '/'): Promise<Page> {
  await seed(worker, file(mocks));
  const page = await context.newPage();
  await page.goto(rig.url + path);
  return page;
}

