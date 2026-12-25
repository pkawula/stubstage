import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ReadBuffer, serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { chromium, expect, test as base, type Browser, type Frame, type Page } from '@playwright/test';
import { stubstage } from 'stubstage/playwright';
import { cue, mock, reply } from './rig';

// Issue 163: `stubstage mcp`, the built server as a child process with real clients on stdio.

const CLI = fileURLToPath(new URL('../../../packages/stubstage/dist/cli.mjs', import.meta.url));
const PLAYWRIGHT_MCP = join(dirname(createRequire(import.meta.url).resolve('@playwright/mcp/package.json')), 'cli.js');
const TOOLS = ['create_mock', 'delete_mock', 'list_mocks', 'open_browser', 'read_log', 'switch_scene', 'update_mock', 'validate_file'];

const FIRST = `<!doctype html><title>first</title><script>window.result = fetch('/api/x').then((r) => r.text());</script>
<button onclick="window.open('/first')">Popup</button><button onclick="window.blank = window.open('about:blank')">Blank</button>`;

interface Site {
  url: string;
  hits: { method: string; url: string; headers: IncomingMessage['headers'] }[];
  /** Ends the answer of `/api/slow-stream`. */
  release: () => void;
}

interface Listed {
  id: string;
  name: string;
  enabled: boolean;
  who: string;
  url: string;
  mock?: string;
}

interface Result {
  ok: boolean;
  id?: string | null;
  live?: boolean;
  opened?: boolean;
  total?: number;
  next?: string;
  warnings?: string[];
  mocks: Listed[];
  entries: Listed[];
  error?: { code: string; message: string; problems?: { path: string; code: string; message: string }[]; total?: number };
}

interface Agent {
  child: ChildProcess;
  name: string;
  client: Client;
  stdout: () => string;
  exit: Promise<number | null>;
  call: (tool: string, args?: Record<string, unknown>) => Promise<Result>;
  /** Joins the open browser as another Playwright client, by its name. */
  join: () => Promise<Browser>;
  page: () => Promise<Page>;
}

interface Kit {
  dir: string;
  /** Path of the default mock file. */
  file: string;
  write: (mocks?: unknown[], scenes?: unknown[], extra?: object) => void;
  read: () => { $schema?: string; mocks: Listed[]; scenes: Listed[] };
  start: (options?: { file?: string; name?: string; args?: string[]; env?: Record<string, string>; cli?: string }) => Promise<Agent>;
  playwrightMcp: (name: string) => Promise<{ call: (tool: string, args?: Record<string, unknown>) => Promise<string> }>;
  /** No browser of the runs is alive, and their profiles and sockets are gone. */
  clean: () => Promise<void>;
}

/** The registry of browsers that can be joined by name. */
const REGISTRY = process.env['PWTEST_SERVER_REGISTRY'] || join(process.platform === 'darwin' ? join(homedir(), 'Library', 'Caches') : process.env['XDG_CACHE_HOME'] || join(homedir(), '.cache'), 'ms-playwright', 'b');
const endpoints = (name: string): string[] =>
  (existsSync(REGISTRY) ? readdirSync(REGISTRY) : []).flatMap((entry) => {
    try {
      const got = JSON.parse(readFileSync(join(REGISTRY, entry), 'utf8')) as { title: string; endpoint: string };
      return got.title === name && existsSync(got.endpoint) ? [got.endpoint] : [];
    } catch {
      return [];
    }
  });

const processes = (dir: string) =>
  execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' })
    .split('\n')
    .filter((l) => l.includes(`${dir}/`) && l.includes('--user-data-dir'));
const leftovers = (dir: string) =>
  readdirSync(dir, { recursive: true })
    .map(String)
    .filter((f) => !f.startsWith('mcp-out') && /(^|\/)stubstage-|playwright_|playwright-artifacts|\.sock$|\.tmp$/.test(f));

/** The client side of stdio over a child of our own, so the test sees its stdout and exit code. */
function transportOf(child: ChildProcess): Transport {
  const buffer = new ReadBuffer();
  const transport: Transport = {
    async start() {
      child.stdout!.on('data', (chunk: Buffer) => {
        buffer.append(chunk);
        for (let got = buffer.readMessage(); got; got = buffer.readMessage()) transport.onmessage?.(got);
      });
      child.on('close', () => transport.onclose?.());
    },
    async send(message: JSONRPCMessage) {
      child.stdin!.write(serializeMessage(message));
    },
    async close() {
      child.stdin!.end();
    },
  };
  return transport;
}

function answer(req: IncomingMessage, res: ServerResponse, site: Site & { waiting: ServerResponse[] }) {
  const path = (req.url ?? '').split('?')[0]!;
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': '*' };
  if (path.startsWith('/api/')) {
    if (req.method !== 'OPTIONS') site.hits.push({ method: req.method!, url: req.url!, headers: req.headers });
    res.writeHead(200, { 'content-type': 'text/plain', 'x-real': '1', ...cors }).end(`real ${path} ${req.headers['x-added'] ?? ''}`.trim());
  } else if (path === '/first') res.writeHead(200, { 'content-type': 'text/html' }).end(FIRST);
  else if (path === '/lazy') res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><div style="height:20000px"></div><iframe loading="lazy" src="/plain"></iframe>');
  else if (path === '/frames') res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><iframe src="/plain"></iframe>');
  else res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>page</title><p>page</p>');
}

/** What the page keeps between two calls of a test. */
type Popup = Window & { written: Window; pending: Promise<string> };

let names = 0;

const test = base.extend<{ site: Site; kit: Kit }>({
  site: async ({}, provide) => {
    const site: Site & { waiting: ServerResponse[] } = { url: '', hits: [], waiting: [], release: () => {} };
    const server: Server = createServer((req, res) => answer(req, res, site));
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    site.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await provide(site);
    server.closeAllConnections();
    server.close();
  },
  kit: async ({}, provide) => {
    // Short: Playwright refuses a long socket path.
    const dir = realpathSync(mkdtempSync('/tmp/ss-'));
    const file = `${dir}/mocks.stubstage.json`;
    const agents: Agent[] = [];
    const browsers: Browser[] = [];
    const clients: Client[] = [];
    const kit: Kit = {
      dir,
      file,
      write(mocks = [mock('m', '/api/', cue(reply({ text: 'mocked' })))], scenes = [], extra = {}) {
        writeFileSync(file, JSON.stringify({ ...extra, version: 1, mocks, scenes }));
      },
      read: () => JSON.parse(readFileSync(file, 'utf8')),
      async start({ file: path = file, name = `t${process.pid}-${++names}`, args = [], env = {}, cli = CLI } = {}) {
        const child = spawn(process.execPath, [cli, 'mcp', path, '--name', name, ...args], { cwd: dir, env: { ...process.env, TMPDIR: dir, ...env } });
        let out = '';
        let err = '';
        child.stdout!.on('data', (d) => void (out += d));
        child.stderr!.on('data', (d) => void (err += d));
        const exit = new Promise<number | null>((done) => child.on('close', done));
        const client = new Client({ name: 'test', version: '1' });
        await client.connect(transportOf(child));
        const agent: Agent = {
          child,
          name,
          client,
          stdout: () => out,
          exit,
          async call(tool, a = {}) {
            const got = await client.callTool({ name: tool, arguments: a }, undefined, { timeout: 60_000 });
            const body = JSON.parse((got.content as { text: string }[])[0]!.text) as Result;
            expect(got.isError === true, `${tool}: ${JSON.stringify(body)} ${err}`).toBe(!body.ok);
            return body;
          },
          async join() {
            expect(endpoints(name)).toHaveLength(1);
            const browser = await chromium.connect(endpoints(name)[0]!);
            browsers.push(browser);
            return browser;
          },
          async page() {
            return (await agent.join()).contexts()[0]!.pages()[0]!;
          },
        };
        agents.push(agent);
        return agent;
      },
      async playwrightMcp(name) {
        const client = new Client({ name: 'test', version: '1' });
        await client.connect(new StdioClientTransport({ command: process.execPath, args: [PLAYWRIGHT_MCP, '--endpoint', name, '--output-dir', `${dir}/mcp-out`], cwd: dir, stderr: 'ignore' }));
        clients.push(client);
        return {
          async call(tool, args = {}) {
            const got = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 60_000 });
            const text = (got.content as { text?: string }[]).map((c) => c.text ?? '').join('\n');
            expect(got.isError ?? false, `${tool}: ${text}`).toBe(false);
            return text;
          },
        };
      },
      async clean() {
        await expect.poll(() => processes(dir)).toEqual([]);
        await expect.poll(() => leftovers(dir)).toEqual([]);
      },
    };
    await provide(kit);
    for (const client of clients) await client.close().catch(() => {});
    for (const browser of browsers) await browser.close().catch(() => {});
    for (const agent of agents) if (agent.child.exitCode === null) agent.child.stdin!.end();
    await Promise.race([Promise.all(agents.map((a) => a.exit)), new Promise((done) => setTimeout(done, 15_000))]);
    for (const agent of agents) agent.child.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  },
});

const get = (on: Page | Frame, url = '/api/x') => on.evaluate(async (u) => (await fetch(u)).text(), url);
const result = (page: Page) => page.evaluate(() => (window as unknown as { result: Promise<string> }).result);
const xhr = (on: Page | Frame, url: string, sync = false) =>
  on.evaluate(
    ([u, s]) =>
      new Promise<string>((done, fail) => {
        const r = new XMLHttpRequest();
        r.open('GET', u as string, !s);
        r.onload = () => done(r.responseText);
        r.onerror = () => fail(new Error('xhr'));
        r.send();
        if (s) done(r.responseText);
      }),
    [url, sync],
  );
const events = (on: Page | Frame, url: string) =>
  on.evaluate(
    (u) =>
      new Promise<string>((done) => {
        const source = new EventSource(u);
        source.onmessage = (e) => (source.close(), done(e.data));
        source.onerror = () => (source.close(), done('error'));
      }),
    url,
  );
const socket = (on: Page | Frame, url: string) =>
  on.evaluate(
    (u) =>
      new Promise<string>((done) => {
        const s = new WebSocket(u.replace(/^http/, 'ws'));
        s.onmessage = (e) => (s.close(), done(e.data as string));
        s.onerror = () => done('error');
      }),
    url,
  );

/** Mocks of all four request types, each answering `word`. */
const stream = (kind: 'eventsource' | 'websocket', word: string) => ({ pick: 'order', cues: [{ type: 'stream', kind, steps: [{ do: 'send', text: word }], end: 'never' }] });
const four = (word: string) => [
  mock('f', '/api/fetch', cue(reply({ text: word }))),
  mock('x', '/api/xhr', cue(reply({ text: word }))),
  { id: 'e', name: 'e', enabled: true, match: { url: { type: 'contains', value: '/api/events' } }, sequence: stream('eventsource', word) },
  { id: 'w', name: 'w', enabled: true, match: { url: { type: 'contains', value: '/api/socket' } }, sequence: stream('websocket', word) },
];
const all = async (on: Page | Frame, site: Site) => [await get(on, '/api/fetch'), await xhr(on, '/api/xhr'), await events(on, '/api/events'), await socket(on, `${site.url}/api/socket`)];
const answered = (word: string) => [word, word, word, word];
const update = async (agent: Agent, ids: string[], word: string) => {
  for (const id of ids) {
    const sequence = id === 'e' ? stream('eventsource', word) : id === 'w' ? stream('websocket', word) : { pick: 'order', cues: [reply({ text: word })] };
    expect(await agent.call('update_mock', { id, sequence })).toMatchObject({ ok: true, live: true });
  }
};

test('AC-1: eight tools, no browser at connect, only MCP messages on stdout, a small tool list', async ({ kit }) => {
  kit.write();
  const agent = await kit.start();
  const { tools } = await agent.client.listTools();
  expect(tools.map((t) => t.name).sort()).toEqual(TOOLS);
  expect(Buffer.byteLength(JSON.stringify({ tools }))).toBeLessThanOrEqual(8000);
  await agent.call('list_mocks');
  await agent.call('list_mocks', { id: 'nope' });
  for (const line of agent.stdout().split('\n').filter(Boolean)) expect(JSON.parse(line)).toMatchObject({ jsonrpc: '2.0' });
  expect(processes(kit.dir)).toEqual([]);
  expect(endpoints(agent.name)).toEqual([]);
});

test('AC-2: wrong arguments are one USAGE line and exit code 2; --help lists mcp', () => {
  const run = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
  for (const args of [['mcp'], ['mcp', 'a', 'b'], ['mcp', 'a', '--log', 'x'], ['mcp', 'a', '--nope'], ['mcp', 'a', '--name', ''], ['mcp', 'a', '--name', 'a b'], ['mcp', 'a', '--name', 'a/b'], ['mcp', 'a', '--name', 'x'.repeat(65)], ['mcp', 'a', '--name']]) {
    const got = run(...args);
    expect(got.status, args.join(' ')).toBe(2);
    expect(got.stdout.trimEnd().split('\n'), args.join(' ')).toHaveLength(1);
    expect(JSON.parse(got.stdout)).toMatchObject({ ok: false, error: { code: 'USAGE' } });
  }
  expect(run('--help').stdout).toContain('stubstage mcp <file> [--name <name>] [--headed]');
});

test('AC-3: a failed call has isError, the codes of the command line and at most 10 problems; the server goes on', async ({ kit }) => {
  kit.write(Array.from({ length: 14 }, (_, i) => ({ id: `m${i}`, name: 'm', enabled: true, match: {}, nope: 1 })));
  const agent = await kit.start();
  const bad = await agent.call('list_mocks');
  expect(bad.error).toMatchObject({ code: 'BAD_FILE', message: expect.stringMatching(new RegExp(`^Cannot load ${kit.file}: \\d+ problems$`)) });
  expect(bad.error!.problems).toHaveLength(10);
  expect(bad.error!.total).toBeGreaterThan(10);
  const cli = JSON.parse(spawnSync(process.execPath, [CLI, 'validate', kit.file], { encoding: 'utf8' }).stdout) as Result;
  expect(bad.error!.problems).toEqual(cli.error!.problems!.slice(0, 10));
  kit.write();
  expect((await agent.call('switch_scene', { scene: 'Nope' })).error).toMatchObject({ code: 'BAD_SCENE', message: expect.stringContaining('Unknown scene "Nope"') });
  expect((await agent.call('delete_mock', { id: 'nope' })).error!.code).toBe('UNKNOWN_ID');
  for (const [tool, args] of [['delete_mock', {}], ['read_log', { limit: 101 }], ['list_mocks', { offset: -1 }], ['switch_scene', {}], ['open_browser', { headed: true }]] as const) {
    expect((await agent.call(tool, args)).error!.code, tool).toBe('USAGE');
  }
  writeFileSync(kit.file, '{');
  expect((await agent.call('list_mocks')).error!.problems).toHaveLength(1);
  expect((await agent.call('list_mocks')).error!.total).toBeUndefined();
  kit.write();
  expect((await agent.call('list_mocks')).ok).toBe(true);
});

for (const how of ['stdin', 'SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  test(`AC-4: ${how} closes the browser, removes its files and exits 0`, async ({ kit }) => {
    kit.write();
    const agent = await kit.start();
    expect(await agent.call('open_browser')).toMatchObject({ ok: true });
    const [endpoint] = endpoints(agent.name);
    expect(processes(kit.dir).length).toBeGreaterThan(0);
    if (how === 'stdin') agent.child.stdin!.end();
    else agent.child.kill(how);
    expect(await agent.exit).toBe(0);
    expect(existsSync(endpoint!)).toBe(false);
    await kit.clean();
  });
}

test('AC-4: a signal while the browser is opening leaves nothing behind', async ({ kit }) => {
  kit.write();
  const agent = await kit.start();
  void agent.call('open_browser').catch(() => {});
  await expect.poll(() => processes(kit.dir).length, { intervals: [10] }).toBeGreaterThan(0);
  agent.child.kill('SIGTERM');
  expect(await agent.exit).toBe(0);
  await kit.clean();
});

test('AC-5: open_browser starts headless Chromium once, with the mocks and their warnings', async ({ site, kit }) => {
  kit.write([mock('m', '/api/', cue(reply({ text: 'mocked' }))), mock('skipped', '/api/a', { ...cue(reply()), request: { headers: [{ op: 'set', name: 'x y', value: '1' }] } })]);
  const agent = await kit.start();
  const first = await agent.call('open_browser');
  expect(first).toEqual({ ok: true, name: agent.name, opened: true, warnings: [expect.stringContaining('Mock "skipped"')] });
  expect(await agent.call('open_browser')).toEqual({ ...first, opened: false });
  const page = await agent.page();
  await page.goto(`${site.url}/first`);
  expect(await result(page)).toBe('mocked');
  expect(await page.evaluate(() => navigator.userAgent)).toContain('Headless');
});

test('AC-5: without Chromium or Playwright it says so, and the other tools work', async ({ kit }) => {
  kit.write();
  mkdirSync(`${kit.dir}/none`);
  const noBrowser = await kit.start({ env: { PLAYWRIGHT_BROWSERS_PATH: `${kit.dir}/none` } });
  expect((await noBrowser.call('open_browser')).error).toEqual({ code: 'NO_BROWSER', message: expect.stringContaining('npx playwright install chromium') });
  expect((await noBrowser.call('list_mocks')).total).toBe(1);
  // With no node_modules to be found.
  copyFileSync(CLI, `${kit.dir}/cli.mjs`);
  const noPlaywright = await kit.start({ cli: `${kit.dir}/cli.mjs` });
  expect((await noPlaywright.call('open_browser')).error).toEqual({ code: 'NO_PLAYWRIGHT', message: expect.stringContaining('npm install --save-dev @playwright/test') });
  expect(await noPlaywright.call('update_mock', { id: 'm', enabled: false })).toMatchObject({ ok: true, live: false });
  expect((await noPlaywright.call('validate_file')).ok).toBe(true);
  await kit.clean();
});

const refOf = (snapshot: string, name: string) => {
  const ref = new RegExp(`button "${name}" \\[ref=([\\w]+)\\]`).exec(snapshot)?.[1];
  expect(ref, snapshot).toBeTruthy();
  return ref!;
};

test('AC-6: a Playwright MCP started first clicks by snapshot ref; page, new tab and popup are mocked', async ({ site, kit }) => {
  kit.write();
  const name = `t${process.pid}-six`;
  const driver = await kit.playwrightMcp(name);
  const agent = await kit.start({ name });
  expect(await agent.call('open_browser')).toMatchObject({ ok: true });
  await driver.call('browser_navigate', { url: `${site.url}/first` });
  const snapshot = await driver.call('browser_snapshot');
  await driver.call('browser_click', { element: 'Popup button', target: refOf(snapshot, 'Popup') });
  await driver.call('browser_tabs', { action: 'new', url: `${site.url}/first` });
  await expect.poll(async () => (await agent.call('read_log')).total).toBe(3);
  expect((await agent.call('read_log')).entries.map((e: { who: string }) => e.who)).toEqual(['mock', 'mock', 'mock']);
  expect(site.hits).toEqual([]);
});

test('AC-7: after browser_close or a kill the server goes on, and the same Playwright MCP joins the next browser', async ({ site, kit }) => {
  kit.write();
  const name = `t${process.pid}-seven`;
  const driver = await kit.playwrightMcp(name);
  const agent = await kit.start({ name });
  for (const how of ['browser_close', 'killed', 'last']) {
    expect(await agent.call('open_browser'), how).toMatchObject({ ok: true, opened: true });
    expect((await agent.call('read_log')).total, how).toBe(0);
    await driver.call('browser_navigate', { url: `${site.url}/first` });
    await expect.poll(async () => (await agent.call('read_log')).total, { message: how }).toBe(1);
    if (how === 'last') break;
    if (how === 'browser_close') await driver.call('browser_close');
    else process.kill(Number(processes(kit.dir).find((l) => !l.includes('--type='))!.trim().split(' ')[0]), 'SIGKILL');
    await expect.poll(() => processes(kit.dir), { message: how }).toEqual([]);
    expect((await agent.call('update_mock', { id: 'm', name: how })).live, how).toBe(false);
    expect((await agent.call('list_mocks')).total).toBe(1);
    expect((await agent.call('read_log')).total, how).toBe(1);
  }
});

test('AC-8: a name in use is refused, also at the same moment; other names run side by side', async ({ site, kit }) => {
  kit.write();
  const first = await kit.start();
  await first.call('open_browser');
  const page = await first.page();
  await page.goto(`${site.url}/first`);
  const second = await kit.start({ name: first.name });
  const refused = await second.call('open_browser');
  expect(refused.error).toEqual({ code: 'NAME_IN_USE', message: expect.stringContaining('--name') });
  expect(refused.error!.message).toContain('--endpoint');
  expect((await second.call('list_mocks')).total).toBe(1);
  expect((await second.call('update_mock', { id: 'm', name: 'n' })).live).toBe(false);
  expect(await get(page)).toBe('mocked');

  const name = `t${process.pid}-race`;
  const pair = [await kit.start({ name }), await kit.start({ name })];
  const got = await Promise.all(pair.map((a) => a.call('open_browser')));
  expect(got.map((g) => g.error?.code ?? 'opened').sort()).toEqual(['NAME_IN_USE', 'opened']);
  expect(endpoints(name)).toHaveLength(1);

  const other = `${kit.dir}/other.stubstage.json`;
  writeFileSync(other, JSON.stringify({ version: 1, mocks: [mock('o', '/api/', cue(reply({ text: 'other' })))], scenes: [] }));
  const beside = await kit.start({ file: other });
  expect((await beside.call('open_browser')).opened).toBe(true);
  const there = await beside.page();
  await there.goto(`${site.url}/first`);
  expect(await result(there)).toBe('other');
  expect(await get(page)).toBe('mocked');
  expect((await beside.call('read_log')).entries.map((e) => e.mock)).toEqual(['o']);
  expect((await first.call('read_log')).total).toBe(3);
});

test('AC-9: after a SIGKILL of the server a new one takes the name within 10 s', async ({ kit }) => {
  kit.write();
  const first = await kit.start();
  await first.call('open_browser');
  first.child.kill('SIGKILL');
  await first.exit;
  const next = await kit.start({ name: first.name });
  const from = Date.now();
  expect((await next.call('open_browser')).opened).toBe(true);
  expect(Date.now() - from).toBeLessThan(10_000);
});

test('AC-10: list_mocks gives scenes and 50 mocks a page without bodies, or one whole mock', async ({ kit }) => {
  const scenes = [{ id: 's', name: 'S', enabled: false }];
  const mocks = Array.from({ length: 60 }, (_, i) => mock(`m${i}`, '/api/', { ...cue(reply({ text: 'secret body' })), ...(i === 0 ? { sceneId: 's' } : {}) }));
  kit.write(mocks, scenes);
  const agent = await kit.start();
  const page = await agent.call('list_mocks');
  const cli = JSON.parse(spawnSync(process.execPath, [CLI, 'list', kit.file], { encoding: 'utf8' }).stdout) as Result;
  expect(page).toEqual({ ok: true, scenes, mocks: cli.mocks.slice(0, 50), total: 60 });
  expect(page.mocks[0]).toMatchObject({ id: 'm0', active: false, sceneId: 's' });
  expect(JSON.stringify(page)).not.toContain('secret body');
  expect((await agent.call('list_mocks', { offset: 50 })).mocks.map((m: { id: string }) => m.id)).toEqual(mocks.slice(50).map((m) => m.id));
  expect(await agent.call('list_mocks', { id: 'm3' })).toEqual({ ok: true, mock: mocks[3] });
});

test('AC-11: create, update and delete change the file and answer with id, live and new warnings only', async ({ kit }) => {
  kit.write();
  const agent = await kit.start();
  const match = { url: { type: 'contains', value: '/api/a' } };
  const sequence = { pick: 'order', cues: [reply({ text: 'a' })] };
  const made = await agent.call('create_mock', { mock: { name: 'A', match, sequence } });
  expect(made).toEqual({ ok: true, id: expect.stringMatching(/^[0-9a-f-]{36}$/), live: false, warnings: [] });
  expect(kit.read().mocks.map((m) => m.id)).toEqual(['m', made.id]);
  expect(kit.read().mocks[1]).toMatchObject({ enabled: true });
  await agent.call('create_mock', { mock: { id: 'b', name: 'B', enabled: false, match, sequence }, before: 'm' });
  expect(kit.read().mocks.map((m) => m.id)).toEqual(['b', 'm', made.id]);
  const warned = await agent.call('create_mock', { mock: { id: 'c', name: 'C', match, request: { headers: [{ op: 'set', name: 'host', value: 'x' }] } } });
  expect(warned.warnings).toEqual([expect.stringContaining('the request header host cannot be changed')]);

  expect(await agent.call('update_mock', { id: 'b', name: 'B2', enabled: true, response: { status: 201 } })).toEqual({ ok: true, id: 'b', live: false, warnings: [] });
  expect(kit.read().mocks[0]).toEqual({ id: 'b', name: 'B2', enabled: true, match, sequence, response: { status: 201 } });
  await agent.call('update_mock', { id: 'b', response: null });
  expect(kit.read().mocks[0]).not.toHaveProperty('response');
  expect(await agent.call('delete_mock', { id: 'b' })).toEqual({ ok: true, id: 'b', live: false, warnings: [] });
  expect(kit.read().mocks.map((m) => m.id)).toEqual(['m', made.id, 'c']);
});

test('AC-12: switch_scene takes an id or exact name, or null for none', async ({ kit }) => {
  const scenes = [{ id: 's1', name: 'Down', enabled: true }, { id: 's2', name: 'Slow', enabled: false }, { id: 's3', name: 'Twin', enabled: false }, { id: 's4', name: 'Twin', enabled: false }];
  kit.write(undefined, scenes);
  const agent = await kit.start();
  const on = () => kit.read().scenes.filter((s) => s.enabled).map((s) => s.id);
  for (const [scene, id] of [['s2', 's2'], ['Down', 's1']] as const) {
    expect(await agent.call('switch_scene', { scene })).toEqual({ ok: true, id, live: false, warnings: [] });
    expect(on()).toEqual([id]);
  }
  expect(await agent.call('switch_scene', { scene: null })).toMatchObject({ ok: true, id: null });
  expect(on()).toEqual([]);
  for (const [scene, message] of [['Nope', 'Unknown scene "Nope"'], ['Twin', 'Several scenes are named "Twin"']] as const) {
    expect((await agent.call('switch_scene', { scene })).error).toEqual({ code: 'BAD_SCENE', message: expect.stringContaining(message) });
  }
  expect(on()).toEqual([]);
});

test('AC-13: a change replaces the file at once in the export format, keeps a link and $schema, and validates', async ({ browser, site, kit }) => {
  const real = `${kit.dir}/real.json`;
  const original = [mock('keep', '/api/keep', cue(reply({ json: { z: 1, a: [2, { y: 3, b: 4 }] } }))), mock('m', '/api/x', cue(reply({ text: 'old' })))];
  const scenes = [{ id: 's', name: 'S', enabled: false }];
  writeFileSync(real, JSON.stringify({ $schema: 'https://stubstage.com/schema.json', version: 1, mocks: original, scenes }));
  symlinkSync(real, kit.file);
  const agent = await kit.start();

  let done = false;
  let reads = 0;
  const reader = (async () => {
    while (!done) {
      JSON.parse(readFileSync(kit.file, 'utf8'));
      reads++;
      await new Promise((next) => setImmediate(next));
    }
  })();
  for (let i = 0; i < 40; i++) await agent.call('update_mock', { id: 'm', sequence: { pick: 'order', cues: [reply({ text: `new ${i} ${'x'.repeat(20_000)}` })] } });
  await agent.call('update_mock', { id: 'm', sequence: { pick: 'order', cues: [reply({ text: 'new' })] } });
  done = true;
  await reader;
  expect(reads).toBeGreaterThan(20);

  expect(lstatSync(kit.file).isSymbolicLink()).toBe(true);
  const text = readFileSync(real, 'utf8');
  const got = JSON.parse(text);
  expect(Object.keys(got)).toEqual(['$schema', 'version', 'mocks', 'scenes']);
  expect(got.$schema).toBe('https://stubstage.com/schema.json');
  expect(got.mocks[0]).toEqual(original[0]);
  expect(got.scenes).toEqual(scenes);
  // The export format: 2 spaces, one final newline, fields in the format's order.
  expect(text).toBe(`${JSON.stringify(got, null, 2)}\n`);
  expect(Object.keys(got.mocks[0])).toEqual(['id', 'name', 'enabled', 'match', 'sequence']);
  expect(spawnSync(process.execPath, [CLI, 'validate', kit.file]).status).toBe(0);
  expect(readdirSync(kit.dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);

  expect(await agent.call('open_browser')).toMatchObject({ ok: true });
  const live = await agent.page();
  const context = await browser.newContext();
  await stubstage(context, { file: kit.file });
  const tested = await context.newPage();
  for (const page of [live, tested]) await page.goto(site.url);
  for (const url of ['/api/keep', '/api/x', '/api/other']) expect(await get(live, url), url).toBe(await get(tested, url));
  await context.close();
});

test('AC-14: a refused change leaves the file byte for byte and the browser as it was', async ({ site, kit }) => {
  kit.write([mock('m', '/api/', cue(reply({ text: 'mocked' })))], [{ id: 's', name: 'S', enabled: false }]);
  const agent = await kit.start();
  expect(await agent.call('open_browser')).toMatchObject({ ok: true });
  const page = await agent.page();
  await page.goto(site.url);
  const before = readFileSync(kit.file);
  const match = { url: { type: 'contains', value: '/api/' } };
  const sequence = { pick: 'order', cues: [reply({ text: 'other' })] };
  const refused: [string, Record<string, unknown>, string][] = [
    ['update_mock', { id: 'nope', name: 'x' }, 'UNKNOWN_ID'],
    ['delete_mock', { id: 'nope' }, 'UNKNOWN_ID'],
    ['create_mock', { mock: { name: 'x', match, sequence }, before: 'nope' }, 'UNKNOWN_ID'],
    ['create_mock', { mock: { id: 'm', name: 'x', match, sequence } }, 'ID_IN_USE'],
    ['create_mock', { mock: { name: 'x', match, sequence, sceneId: 'nope' } }, 'BAD_SCENE'],
    ['update_mock', { id: 'm', sceneId: 'nope' }, 'BAD_SCENE'],
    ['create_mock', { mock: { name: 'x', match } }, 'BAD_MOCK'],
    ['create_mock', { mock: 'x' }, 'BAD_MOCK'],
    ['create_mock', { mock: JSON.parse('{"name":"x","match":{},"__proto__":{"a":1}}') }, 'BAD_MOCK'],
    ['update_mock', { id: 'm', name: null }, 'BAD_MOCK'],
    ['update_mock', { id: 'm', match: { nope: 1 } }, 'BAD_MOCK'],
  ];
  for (const [tool, args, code] of refused) {
    expect((await agent.call(tool, args)).error?.code, `${tool} ${JSON.stringify(args)}`).toBe(code);
    expect(readFileSync(kit.file).equals(before)).toBe(true);
  }
  expect((await agent.call('update_mock', { id: 'm', match: { nope: 1 } })).error!.problems![0]!.path).toContain('mocks[0].match');
  expect(await get(page)).toBe('mocked');

  writeFileSync(kit.file, '{ "version": 1 ');
  expect((await agent.call('update_mock', { id: 'm', enabled: false })).error!.code).toBe('BAD_FILE');
  expect((await agent.call('create_mock', { mock: { name: 'x', match, sequence } })).error!.code).toBe('BAD_FILE');
  expect(readFileSync(kit.file, 'utf8')).toBe('{ "version": 1 ');
  expect(await get(page)).toBe('mocked');
});

test('AC-14: a file that cannot be written is WRITE_FAILED; nothing changes', async ({ site, kit }) => {
  // A path so long that the temporary file beside it cannot be made (this also fails for root).
  const length = (process.platform === 'darwin' ? 1024 : 4096) - 26;
  let folder = kit.dir;
  while (folder.length < length) folder += `/${'d'.repeat(Math.min(200, length - folder.length))}`;
  mkdirSync(folder, { recursive: true });
  const path = `${folder}/m.json`;
  writeFileSync(path, JSON.stringify({ version: 1, mocks: [mock('m', '/api/', cue(reply({ text: 'mocked' })))], scenes: [] }));
  const before = readFileSync(path);
  const agent = await kit.start({ file: path });
  expect(await agent.call('open_browser')).toMatchObject({ ok: true });
  const page = await agent.page();
  await page.goto(site.url);
  expect((await agent.call('delete_mock', { id: 'm' })).error).toEqual({ code: 'WRITE_FAILED', message: expect.stringContaining(path) });
  expect(readFileSync(path).equals(before)).toBe(true);
  expect(await get(page)).toBe('mocked');

  symlinkSync(`${kit.dir}/nothing.json`, `${kit.dir}/dangling.json`);
  for (const [missing, code] of [[`${kit.dir}/missing/m.json`, 'WRITE_FAILED'], [`${kit.dir}/dangling.json`, 'UNREADABLE_FILE']] as const) {
    const other = await kit.start({ file: missing });
    expect((await other.call('create_mock', { mock: mock('n', '/api/', cue(reply())) })).error!.code, missing).toBe(code);
  }
  expect(existsSync(`${kit.dir}/missing`)).toBe(false);
  expect(existsSync(`${kit.dir}/nothing.json`)).toBe(false);
});

test('AC-15: hand edits are kept and go live; parallel changes all end up in the file', async ({ site, kit }) => {
  kit.write();
  const agent = await kit.start();
  kit.write([mock('m', '/api/', cue(reply({ text: 'by hand' })))]);
  expect(await agent.call('open_browser')).toMatchObject({ ok: true });
  const page = await agent.page();
  await page.goto(site.url);
  expect(await get(page)).toBe('by hand');
  kit.write([mock('m', '/api/', cue(reply({ text: 'by hand again' }))), mock('h', '/api/h', cue(reply()))]);
  await agent.call('create_mock', { mock: mock('n', '/api/n', cue(reply())) });
  expect(kit.read().mocks.map((m) => m.id)).toEqual(['m', 'h', 'n']);
  expect(await get(page)).toBe('by hand again');
  const ids = Array.from({ length: 20 }, (_, i) => `p${i}`);
  const got = await Promise.all(ids.map((id) => agent.call('create_mock', { mock: mock(id, `/api/${id}`, cue(reply())) })));
  expect(got.every((g) => g.ok && g.live)).toBe(true);
  expect(kit.read().mocks.map((m) => m.id).sort()).toEqual(['h', 'm', 'n', ...ids].sort());
});

test('AC-16: no file gives empty lists; the first mock creates it; without mocks it is still accepted', async ({ site, kit }) => {
  const agent = await kit.start();
  expect(await agent.call('list_mocks')).toEqual({ ok: true, scenes: [], mocks: [], total: 0 });
  expect(await agent.call('switch_scene', { scene: null })).toMatchObject({ ok: true });
  expect(existsSync(kit.file)).toBe(false);
  expect(await agent.call('open_browser')).toMatchObject({ ok: true, opened: true });
  const page = await agent.page();
  await page.goto(site.url);
  expect(await get(page)).toBe('real /api/x');
  expect(await agent.call('create_mock', { mock: mock('m', '/api/', cue(reply({ text: 'mocked' }))) })).toMatchObject({ ok: true, live: true });
  expect(await get(page)).toBe('mocked');
  expect(await agent.call('delete_mock', { id: 'm' })).toMatchObject({ ok: true, live: true });
  expect(await get(page)).toBe('real /api/x');
  expect(kit.read()).toEqual({ version: 1, mocks: [], scenes: [] });
  expect(await agent.call('list_mocks')).toMatchObject({ ok: true, total: 0 });
  expect(await agent.call('create_mock', { mock: mock('again', '/api/', cue(reply())) })).toMatchObject({ ok: true });
});

test('AC-17: validate_file gives the result of stubstage validate', async ({ kit }) => {
  kit.write();
  const agent = await kit.start();
  const other = `${kit.dir}/bad.json`;
  writeFileSync(other, '{"version":1,"mocks":[{}],"scenes":[]}');
  for (const path of [undefined, other, `${kit.dir}/none.json`]) {
    const got = await agent.call('validate_file', path ? { path } : {});
    expect(got).toEqual(JSON.parse(spawnSync(process.execPath, [CLI, 'validate', path ?? kit.file], { encoding: 'utf8' }).stdout));
  }
});

test('AC-18: every open document and later ones use new mocks at once, for fetch, XHR, EventSource and WebSocket', async ({ site, kit }) => {
  kit.write(four('one'));
  const agent = await kit.start();
  expect(await agent.call('open_browser')).toMatchObject({ ok: true });
  const context = (await agent.join()).contexts()[0]!;
  const tab = context.pages()[0]!;
  await tab.goto(`${site.url}/first`);
  const framed = await context.newPage();
  await framed.goto(`${site.url}/frames`);
  const [popup] = await Promise.all([context.waitForEvent('page'), tab.getByRole('button', { name: 'Popup' }).click()]);
  await popup.waitForLoadState('load');
  // Popups still on about:blank while the mocks change.
  const [blank] = await Promise.all([context.waitForEvent('page'), tab.getByRole('button', { name: 'Blank' }).click()]);
  const [written] = await Promise.all([context.waitForEvent('page'), tab.evaluate(() => void ((window as unknown as Popup).written = window.open('about:blank')!))]);
  const documents = () => [all(tab, site), all(framed.frames()[1]!, site), all(popup, site)];
  for (const got of documents()) expect(await got).toEqual(answered('one'));

  await update(agent, ['f', 'x', 'e', 'w'], 'two');
  for (const got of documents()) expect(await got).toEqual(answered('two'));
  // One gets a page of its own, one is written into by its opener (its address is then the opener's).
  await blank.goto(`${site.url}/plain`);
  expect(await all(blank, site)).toEqual(answered('two'));
  await tab.evaluate(() => (window as unknown as Popup).written.document.write('<p>written'));
  expect(await all(written, site)).toEqual(answered('two'));
  expect(await xhr(tab, '/api/xhr', true)).toBe('two');
  const later = await context.newPage();
  await later.goto(`${site.url}/plain`);
  expect(await all(later, site)).toEqual(answered('two'));
  await tab.reload();
  expect(await all(tab, site)).toEqual(answered('two'));

  // Off and on, delete and create.
  await agent.call('update_mock', { id: 'f', enabled: false });
  expect(await get(tab, '/api/fetch')).toBe('real /api/fetch');
  expect(await get(later, '/api/fetch')).toBe('real /api/fetch');
  await agent.call('update_mock', { id: 'f', enabled: true });
  expect(await get(tab, '/api/fetch')).toBe('two');
  await agent.call('delete_mock', { id: 'x' });
  expect(await xhr(tab, '/api/xhr')).toBe('real /api/xhr');
  await agent.call('create_mock', { mock: mock('n', '/api/xhr', cue(reply({ text: 'created' }))) });
  expect(await xhr(tab, '/api/xhr')).toBe('created');
  expect(await xhr(framed.frames()[1]!, '/api/xhr')).toBe('created');

  // Scenes.
  kit.write([mock('a', '/api/', { ...cue(reply({ text: 'from a' })), sceneId: 'a' }), mock('b', '/api/', { ...cue(reply({ text: 'from b' })), sceneId: 'b' })], [{ id: 'a', name: 'A', enabled: true }, { id: 'b', name: 'B', enabled: false }]);
  for (const [scene, want] of [['a', 'from a'], ['b', 'from b']] as const) {
    await agent.call('switch_scene', { scene });
    for (const on of [tab, framed.frames()[1]!, popup, later]) expect(await get(on), scene).toBe(want);
  }
  await agent.call('switch_scene', { scene: null });
  expect(await get(tab)).toBe('real /api/x');
  const last = await context.newPage();
  await last.goto(`${site.url}/first`);
  expect(await result(last)).toBe('real /api/x');
});

test('AC-19: redirects, query and header changes start and stop live', async ({ site, kit }) => {
  kit.write([]);
  const agent = await kit.start();
  expect(await agent.call('open_browser')).toMatchObject({ ok: true });
  const context = (await agent.join()).contexts()[0]!;
  const page = context.pages()[0]!;
  await page.goto(site.url);
  const [blank] = await Promise.all([context.waitForEvent('page'), page.evaluate(() => void window.open('about:blank'))]);
  const look = async (on: Page) =>
    on.evaluate(async (url) => {
      const r = await fetch(url);
      return `${await r.text()} ${r.headers.get('x-made') ?? '-'}`;
    }, `${site.url}/api/old?q=1`);
  expect(await look(page)).toBe('real /api/old -');

  const match = { url: { type: 'contains', value: '/api/old' } };
  const lastUrl = () => site.hits.at(-1)!.url;
  await agent.call('create_mock', { mock: { id: 'r', name: 'r', match, request: { redirect: `${site.url}/api/new` } } });
  expect(await look(page)).toBe('real /api/new -');
  await blank.goto(site.url);
  expect(await look(blank)).toBe('real /api/new -');
  await agent.call('update_mock', { id: 'r', request: { query: { set: { q: '2' } } } });
  await look(page);
  expect(lastUrl()).toBe('/api/old?q=2');
  await agent.call('update_mock', { id: 'r', request: { headers: [{ op: 'set', name: 'x-added', value: 'yes' }] }, response: { headers: [{ op: 'set', name: 'x-made', value: 'here' }] } });
  expect(await look(page)).toBe('real /api/old yes here');
  const later = await context.newPage();
  await later.goto(site.url);
  expect(await look(later)).toBe('real /api/old yes here');
  expect(await xhr(later, '/api/old')).toBe('real /api/old yes');
  await agent.call('delete_mock', { id: 'r' });
  for (const on of [page, later, blank]) expect(await look(on)).toBe('real /api/old -');
  expect(lastUrl()).toBe('/api/old?q=1');
});

test('AC-20: a stream that began ends as it began; counters of unchanged mocks go on, changed ones start again', async ({ site, kit }) => {
  const slow = { id: 's', name: 's', enabled: true, match: { url: { type: 'contains', value: '/api/stream' } }, sequence: { pick: 'order', cues: [{ type: 'stream', kind: 'fetch', format: 'plain', steps: [{ do: 'send', text: 'a' }, { do: 'wait', ms: 1500 }, { do: 'send', text: 'b' }], end: 'close' }] } };
  const count = (id: string, extra: object = {}) => mock(id, `/api/${id}`, { sequence: { pick: 'order', cues: [reply({ text: '1' }), reply({ text: '2' }), reply({ text: '3' }), reply({ text: '4' })], ...extra } });
  // Written by hand: keys in an order the export does not use.
  const same = { sequence: { cues: [reply({ json: { b: 1, a: 1 } }), reply({ text: '2' }), reply({ text: '3' })], pick: 'order' }, match: { url: { value: '/api/same', type: 'contains' } }, enabled: true, name: 'same', id: 'same' };
  kit.write([slow, same, count('doc'), count('tab', { count: 'tab' }), count('changed'), count('xtab', { count: 'tab' })]);
  const agent = await kit.start();
  expect(await agent.call('open_browser')).toMatchObject({ ok: true, warnings: [] });
  const page = await agent.page();
  await page.goto(site.url);
  for (const id of ['doc', 'tab', 'changed', 'xtab']) expect(await get(page, `/api/${id}`)).toBe('1');
  expect(await get(page, '/api/same')).toContain('"b":1');
  await page.evaluate(() => void ((window as unknown as Popup).pending = fetch('/api/stream').then((r) => r.text())));
  await expect.poll(async () => (await agent.call('read_log', { url: '/api/stream' })).total).toBe(1);

  await agent.call('delete_mock', { id: 's' });
  await agent.call('update_mock', { id: 'changed', name: 'other' });
  await agent.call('update_mock', { id: 'xtab', name: 'other' });
  expect(await page.evaluate(() => (window as unknown as Popup).pending)).toBe('ab');
  expect(await get(page, '/api/stream')).toBe('real /api/stream');
  expect(await get(page, '/api/doc')).toBe('2');
  expect(await get(page, '/api/tab')).toBe('2');
  expect(await get(page, '/api/same')).toBe('2');
  expect(await get(page, '/api/changed')).toBe('1');
  expect(await get(page, '/api/xtab')).toBe('1');
  await page.reload();
  expect(await get(page, '/api/tab')).toBe('3');
});

test('AC-21, AC-22: the log is newest first, filtered and paged without repeats or gaps', async ({ site, kit }) => {
  kit.write([mock('m', '/api/Mocked', cue(reply({ status: 201, text: 'mocked' }))), mock('p', '/api/pass', cue({ type: 'real' }))]);
  const agent = await kit.start();
  const none = await agent.call('read_log');
  expect(none).toEqual({ ok: true, entries: [], total: 0, hint: expect.stringContaining('open_browser') });
  expect(await agent.call('open_browser')).toMatchObject({ ok: true });
  const page = await agent.page();
  await page.goto(site.url);
  const send = async (from: number, to: number) => {
    for (let i = from; i < to; i++) await get(page, `/api/Mocked/${i}`);
  };
  await send(0, 45);
  await expect.poll(async () => (await agent.call('read_log')).total).toBe(45);
  const first = await agent.call('read_log');
  expect(first.entries).toHaveLength(20);
  expect(first.entries[0]!.url).toBe(`${site.url}/api/Mocked/44`);
  await send(45, 50);
  await expect.poll(async () => (await agent.call('read_log')).total).toBe(50);
  const seen = [...first.entries];
  for (let cursor = first.next; cursor !== undefined; ) {
    const got = await agent.call('read_log', { cursor });
    seen.push(...got.entries);
    cursor = got.next;
  }
  expect(seen.map((e) => Number(e.url.split('/').at(-1)))).toEqual(Array.from({ length: 45 }, (_, i) => 44 - i));
  expect((await agent.call('read_log', { limit: 100 })).entries).toHaveLength(50);
  expect((await agent.call('read_log', { limit: 100 })).next).toBeUndefined();

  await get(page, '/api/pass');
  await get(page, '/api/other?token=abc');
  await expect.poll(async () => (await agent.call('read_log')).total).toBe(52);
  expect((await agent.call('read_log', { url: 'API/MOCKED/1' })).total).toBe(11);
  expect((await agent.call('read_log', { status: 201 })).total).toBe(50);
  expect((await agent.call('read_log', { status: 201, url: '/49' })).total).toBe(1);
  expect((await agent.call('read_log', { status: 200 })).total).toBe(0);
  expect((await agent.call('read_log', { unmatched: true })).entries.map((e: { url: string }) => e.url)).toEqual([`${site.url}/api/other?token=***`]);
  expect((await agent.call('read_log', { url: 'abc' })).total).toBe(0);
});

test('AC-23: entries are small and have only what is set; addresses are masked and cut at 200', async ({ site, kit }) => {
  kit.write([mock('00000000-0000-4000-8000-000000000000', '/api/m', cue(reply({ text: 'mocked' })))]);
  const agent = await kit.start();
  expect(await agent.call('open_browser')).toMatchObject({ ok: true });
  const page = await agent.page();
  await page.goto(site.url);
  const long = (n: number) => `${site.url}/api/m${'a'.repeat(n - site.url.length - 6)}`;
  for (let i = 0; i < 25; i++) await get(page, long(100));
  await expect.poll(async () => (await agent.call('read_log')).total).toBe(25);
  const got = await agent.call('read_log');
  expect(got.entries[0]).toEqual({ time: expect.stringMatching(/Z$/), method: 'GET', url: long(100), who: 'mock', status: 200, mock: '00000000-0000-4000-8000-000000000000', cue: 1 });
  expect(Buffer.byteLength(JSON.stringify(got))).toBeLessThanOrEqual(5000);
  await get(page, `/api/real?password=hunter2&x=${'y'.repeat(300)}`);
  await expect.poll(async () => (await agent.call('read_log')).total).toBe(26);
  const entry = (await agent.call('read_log')).entries[0]!;
  expect(Object.keys(entry)).toEqual(['time', 'method', 'url', 'who']);
  expect(entry.url).toHaveLength(200);
  expect(entry.url).toContain('password=***');
  // Past the cut: not part of the kept address.
  expect((await agent.call('read_log', { url: 'y'.repeat(250) })).total).toBe(0);
});

test('AC-18: with an open dialog a change returns in time; the mocks are right once it closes, later changes work', async ({ site, kit }) => {
  kit.write();
  const agent = await kit.start();
  expect(await agent.call('open_browser')).toMatchObject({ ok: true });
  const context = (await agent.join()).contexts()[0]!;
  const page = context.pages()[0]!;
  await page.goto(site.url);
  const other = await context.newPage();
  await other.goto(site.url.replace('127.0.0.1', 'localhost'));
  const shown = page.waitForEvent('dialog');
  await page.evaluate(() => void setTimeout(() => alert('wait')));
  const dialog = await shown;
  const change = async (word: string) => {
    const from = Date.now();
    expect(await agent.call('update_mock', { id: 'm', sequence: { pick: 'order', cues: [reply({ text: word })] } })).toMatchObject({ ok: true, live: true });
    expect(Date.now() - from, word).toBeLessThan(8000);
  };
  await change('two');
  await change('three');
  expect(await get(other)).toBe('three');
  await dialog.accept();
  await expect.poll(() => get(page)).toBe('three');
  await page.reload();
  expect(await get(page)).toBe('three');
  await change('four');
  expect(await get(page)).toBe('four');
  await page.reload();
  expect(await get(page)).toBe('four');
});

test('AC-18: a frame that never loads does not hold a change back', async ({ site, kit }) => {
  kit.write();
  const agent = await kit.start();
  expect(await agent.call('open_browser')).toMatchObject({ ok: true });
  const page = await agent.page();
  await page.goto(`${site.url}/lazy`);
  const from = Date.now();
  expect(await agent.call('update_mock', { id: 'm', name: 'other' })).toMatchObject({ ok: true, live: true });
  expect(Date.now() - from).toBeLessThan(3000);
});

test('page code cannot read mocks of other origins: not by the binding, a window property or what it replaced', async ({ site, kit }) => {
  const here = mock('a', '/api/', cue(reply({ text: 'SECRET-A' })));
  kit.write([{ ...here, match: { url: { type: 'contains', value: '/api/' }, pageUrl: { type: 'wildcard', value: `${site.url}/*` } } }]);
  const agent = await kit.start();
  expect(await agent.call('open_browser')).toMatchObject({ ok: true });
  const page = await agent.page();
  await page.goto(`${site.url}/plain`);
  await page.evaluate(
    (src) =>
      new Promise<void>((done) => {
        const frame = document.createElement('iframe');
        frame.onload = () => done();
        frame.src = src;
        document.body.append(frame);
      }),
    `${site.url.replace('127.0.0.1', 'localhost')}/plain`,
  );
  const foreign = page.frames()[1]!;
  // Everything a hostile script could watch, in its own window and in a blank popup of its own.
  await foreign.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { seen });
    const spy = (w: Window & typeof globalThis) => {
      const note = (x: unknown) => void (typeof x === 'string' && x.includes('SECRET') && seen.push(x));
      const { parse } = w.JSON;
      w.JSON.parse = (text: string) => (note(text), parse(text));
      const push = w.Array.prototype.push;
      w.Array.prototype.push = function (this: unknown[], ...items: unknown[]) {
        items.forEach(note);
        return push.apply(this, items);
      };
      const values = w.Array.prototype[Symbol.iterator];
      w.Array.prototype[Symbol.iterator] = function (this: unknown[]) {
        for (let i = 0; i < this.length; i++) note(this[i]);
        return values.call(this);
      };
    };
    spy(window as Window & typeof globalThis);
    const popup = window.open('about:blank') as Window & typeof globalThis;
    spy(popup);
    Object.assign(window, { popup });
  });
  const probe = () =>
    foreign.evaluate(async () => {
      const w = window as unknown as Record<string, unknown> & { seen: string[]; popup: Window };
      const send = w['__stubstageRunner'] as (...args: unknown[]) => Promise<unknown>;
      const got: unknown[] = [];
      for (const rev of [-1, 0, 0.5, 1e9, 'x', null]) got.push(await send('hello', rev));
      for (const of of [w, w.popup as unknown as Record<string, unknown>]) {
        for (const name of Object.getOwnPropertyNames(of).filter((n) => n.startsWith('__stubstage_'))) {
          const value = of[name];
          got.push(value);
          if (typeof value === 'function') got.push((value as () => unknown)(), Object.getOwnPropertyNames(value).map((k) => k !== 'caller' && k !== 'arguments' && (value as unknown as Record<string, unknown>)[k]));
        }
      }
      return JSON.stringify([got, w.seen]);
    });
  expect(await probe()).not.toContain('SECRET');
  expect(await agent.call('update_mock', { id: 'a', name: 'changed' })).toMatchObject({ ok: true, live: true });
  expect(await probe()).not.toContain('SECRET');
  await foreign.evaluate(() => {
    const { popup } = window as unknown as { popup: Window };
    popup.document.write('<script>fetch("/api/x")</script>');
  });
  await expect.poll(async () => (await agent.call('read_log', { url: '/api/x' })).total).toBe(1);
  expect(await probe()).not.toContain('SECRET');
  expect(await get(foreign)).toBe('real /api/x');
  expect(await get(page)).toBe('SECRET-A');
});

test('AC-5: open_browser on an open browser warns for what it plays now', async ({ kit }) => {
  const skipped = (id: string) => mock(id, '/api/', { ...cue(reply()), request: { headers: [{ op: 'set', name: 'x y', value: '1' }] } });
  kit.write([skipped('first')]);
  const agent = await kit.start();
  expect((await agent.call('open_browser')).warnings).toEqual([expect.stringContaining('Mock "first"')]);
  await agent.call('delete_mock', { id: 'first' });
  expect((await agent.call('open_browser')).warnings).toEqual([]);
  await agent.call('create_mock', { mock: skipped('later') });
  expect((await agent.call('open_browser')).warnings).toEqual([expect.stringContaining('Mock "later"')]);
});

test('AC-20: a mock that was off, or changed only in its network part, counts from the start again', async ({ site, kit }) => {
  const count = (id: string, extra: object = {}) => mock(id, `/api/${id}`, { sequence: { pick: 'order', cues: [reply({ text: '1' }), reply({ text: '2' }), reply({ text: '3' })], ...extra } });
  kit.write([count('doc'), count('tab', { count: 'tab' })]);
  const agent = await kit.start();
  expect(await agent.call('open_browser')).toMatchObject({ ok: true });
  const page = await agent.page();
  await page.goto(site.url);
  const both = async () => [await get(page, '/api/doc'), await get(page, '/api/tab')];
  expect(await both()).toEqual(['1', '1']);
  for (const id of ['doc', 'tab']) {
    await agent.call('update_mock', { id, enabled: false });
    await agent.call('update_mock', { id, enabled: true });
  }
  expect(await both()).toEqual(['1', '1']);
  for (const id of ['doc', 'tab']) await agent.call('update_mock', { id, response: { headers: [{ op: 'set', name: 'x-made', value: 'y' }] } });
  expect(await both()).toEqual(['1', '1']);
});

test('AC-9: a lock left with the id of a process that lives is taken over within 10 s', async ({ kit }) => {
  kit.write();
  const agent = await kit.start();
  const lock = join(dirname(REGISTRY), `stubstage-${agent.name}.lock`);
  mkdirSync(dirname(lock), { recursive: true });
  writeFileSync(lock, String(process.pid));
  utimesSync(lock, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  const from = Date.now();
  expect((await agent.call('open_browser')).opened).toBe(true);
  expect(Date.now() - from).toBeLessThan(10_000);
  expect(existsSync(lock)).toBe(false);
});

test('AC-5: --headed starts a headed Chromium, and closing its last tab closes it', async ({ kit }) => {
  // Linux without a display needs a virtual one.
  const virtual = process.platform === 'linux' && !process.env['DISPLAY'];
  test.skip(virtual && spawnSync('which', ['Xvfb']).status !== 0, 'no display and no Xvfb');
  const xvfb = virtual ? spawn('Xvfb', ['-displayfd', '3', '-nolisten', 'tcp'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] }) : undefined;
  try {
    const env: Record<string, string> = {};
    if (xvfb) env['DISPLAY'] = `:${await new Promise<string>((done) => xvfb.stdio[3]!.once('data', (d) => done(String(d).trim())))}`;
    kit.write();
    const agent = await kit.start({ args: ['--headed'], env });
    expect(await agent.call('open_browser')).toMatchObject({ ok: true, opened: true });
    const page = await agent.page();
    expect(await page.evaluate(() => navigator.userAgent)).not.toContain('Headless');
    await page.close();
    await expect.poll(() => processes(kit.dir)).toEqual([]);
    expect((await agent.call('update_mock', { id: 'm', name: 'n' })).live).toBe(false);
    agent.child.stdin!.end();
    expect(await agent.exit).toBe(0);
    await kit.clean();
  } finally {
    xvfb?.kill();
  }
});
