import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { parseLogExport, type LogExport } from '@stubstage/core';
import { chromium, expect, test as base, type Browser, type Page } from '@playwright/test';
import { stubstage } from 'stubstage/playwright';
import { cue, mock, reply } from './rig';

// Issue 164: `stubstage open`, the built command line as a child process with headless Chromium (AC-8 to AC-19).

const CLI = fileURLToPath(new URL('../../../packages/stubstage/dist/cli.mjs', import.meta.url));
const FIRST = `<!doctype html><script>window.result = fetch('/api/x').then((r) => r.text());</script><button onclick="window.open('/first')">Popup</button>`;

interface Site {
  url: string;
  /** Addresses under /api/ that reached the server. */
  hits: string[];
}

interface Run {
  child: ChildProcess;
  lines: () => string[];
  stderr: () => string;
  /** The n-th line of stdout, parsed. */
  line: (n?: number) => Promise<Start>;
  exit: Promise<number | null>;
}

interface Start {
  ok: boolean;
  url: string;
  status: number;
  scene: { id: string; name: string } | null;
  endpoint: string;
  log: string;
  pid: number;
  warnings: string[];
  error: { code: string; message: string };
}

interface Cli {
  /** A folder of the test: working directory and temp folder of the command. */
  dir: string;
  run: (args: string[], env?: Record<string, string>) => Run;
  /** `open mocks.stubstage.json <url> --log log.json`, and the start line. */
  open: (url: string, more?: string[]) => Promise<Run & { start: Start; browser: () => Promise<Browser> }>;
  write: (name: string, mocks?: unknown[], scenes?: unknown[]) => string;
  log: (name?: string) => LogExport;
  /** No browser process of the runs is alive, and their profile, artifacts folder and sockets are gone. */
  clean: () => Promise<void>;
}

const M = [mock('m', '/api/', cue(reply({ text: 'mocked' })))];

const files = (dir: string): string[] => readdirSync(dir, { recursive: true }).map(String);
const processes = (dir: string) =>
  execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' })
    .split('\n')
    .filter((l) => l.includes(dir));

const test = base.extend<{ site: Site; cli: Cli }>({
  site: async ({}, provide) => {
    const site: Site = { url: '', hits: [] };
    const server: Server = createServer((req, res) => {
      const path = req.url ?? '';
      const html = (status: number, body: string) => res.writeHead(status, { 'content-type': 'text/html' }).end(body);
      if (path.startsWith('/api/')) {
        site.hits.push(path);
        res.writeHead(200, { 'content-type': 'text/plain' }).end('real');
      } else if (path === '/first') html(200, FIRST);
      // The image never comes, so the page never fires `load`.
      else if (path === '/never-loaded') html(200, `${FIRST}<img src="/never">`);
      else if (path === '/never') return;
      else if (path === '/moved') res.writeHead(302, { location: '/first?token=secret' }).end();
      else if (path === '/404') html(404, '<p>gone');
      else if (path === '/500') html(500, '<p>broken');
      else if (path === '/404-empty') html(404, '');
      else html(200, '<!doctype html><p>page');
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    site.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await provide(site);
    server.closeAllConnections();
    server.close();
  },
  cli: async ({}, provide) => {
    // Short: Playwright refuses a long socket path.
    const dir = realpathSync(mkdtempSync('/tmp/ss-'));
    const runs: Run[] = [];
    const browsers: Browser[] = [];
    const cli: Cli = {
      dir,
      write(name, mocks = M, scenes = []) {
        writeFileSync(`${dir}/${name}`, JSON.stringify({ version: 1, mocks, scenes }));
        return `${dir}/${name}`;
      },
      run(args, env = {}) {
        const child = spawn(process.execPath, [CLI, ...args], { cwd: dir, env: { ...process.env, TMPDIR: dir, ...env } });
        let out = '';
        let err = '';
        child.stdout.on('data', (d) => void (out += d));
        child.stderr.on('data', (d) => void (err += d));
        const lines = () => out.split('\n').slice(0, -1);
        const run: Run = {
          child,
          lines,
          stderr: () => err,
          exit: new Promise((done) => child.on('close', done)),
          async line(n = 0) {
            await expect.poll(() => (lines().length > n ? 'printed' : `no line yet: ${err}`), { timeout: 45_000 }).toBe('printed');
            return JSON.parse(lines()[n]!) as Start;
          },
        };
        runs.push(run);
        return run;
      },
      async open(url, more = []) {
        if (!existsSync(`${dir}/mocks.stubstage.json`)) cli.write('mocks.stubstage.json');
        const run = cli.run(['open', 'mocks.stubstage.json', url, '--log', 'log.json', ...more]);
        const start = await run.line();
        expect(start, run.stderr()).toMatchObject({ ok: true });
        return {
          ...run,
          start,
          browser: async () => {
            const browser = await chromium.connect(start.endpoint);
            browsers.push(browser);
            return browser;
          },
        };
      },
      log(name = 'log.json') {
        const value = JSON.parse(readFileSync(`${dir}/${name}`, 'utf8')) as unknown;
        const parsed = parseLogExport(value);
        expect(parsed.success).toBe(true);
        return value as LogExport;
      },
      async clean() {
        await expect.poll(() => processes(dir)).toEqual([]);
        await expect.poll(() => files(dir).filter((f) => /(^|\/)stubstage-|playwright_|playwright-artifacts|\.sock$|\.tmp$/.test(f))).toEqual([]);
      },
    };
    await provide(cli);
    for (const browser of browsers) await browser.close().catch(() => {});
    for (const run of runs) if (run.child.exitCode === null) run.child.kill('SIGTERM');
    await Promise.race([Promise.all(runs.map((r) => r.exit)), new Promise((done) => setTimeout(done, 10_000))]);
    for (const run of runs) run.child.kill('SIGKILL');
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  },
});

const result = (page: Page) => page.evaluate(() => (window as unknown as { result: Promise<string> }).result);
const get = (page: Page, url = '/api/x') => page.evaluate(async (u) => (await fetch(u)).text(), url);
const paths = (log: LogExport, site: Site) => log.entries.map((e) => `${e.url.replace(site.url, '')} ${e.who}`);
/** Closes as an agent's `browser_close` does. The reply can be lost with the browser. */
const closeBrowser = (browser: Browser) => browser.contexts()[0]!.close().catch(() => {});

test('AC-8: prints the start line once the HTML is loaded; the page got the mocked answer', async ({ site, cli }) => {
  const run = await cli.open(`${site.url}/never-loaded`);
  expect(run.start).toEqual({
    ok: true,
    url: `${site.url}/never-loaded`,
    status: 200,
    scene: null,
    endpoint: expect.any(String),
    log: `${cli.dir}/log.json`,
    pid: run.child.pid,
    warnings: [],
  });
  const browser = await run.browser();
  expect(browser.contexts()).toHaveLength(1);
  const pages = browser.contexts()[0]!.pages();
  expect(pages).toHaveLength(1);
  expect(await result(pages[0]!)).toBe('mocked');
  expect(await pages[0]!.evaluate(() => navigator.userAgent)).toContain('Headless');
  expect(site.hits).toEqual([]);
  expect(run.child.exitCode).toBeNull();
  expect(run.lines()).toHaveLength(1);
  expect(run.stderr()).toBe('');
});

test('AC-8: the url of the start line is the address after redirects, masked', async ({ site, cli }) => {
  const run = await cli.open(`${site.url}/moved`);
  expect(run.start.url).toContain(`${site.url}/first?token=`);
  expect(run.start.url).not.toContain('secret');
});

const sceneMocks = [mock('a', '/api/', { ...cue(reply({ text: 'from a' })), sceneId: 's1' }), mock('b', '/api/', { ...cue(reply({ text: 'from b' })), sceneId: 's2' })];
const scenes = [{ id: 's1', name: 'Down', enabled: true }, { id: 's2', name: 'Slow', enabled: false }, { id: 's3', name: 'Twin', enabled: false }, { id: 's4', name: 'Twin', enabled: false }];

test('AC-9: --scene takes an id or an exact name; the file is not changed', async ({ site, cli }) => {
  const path = cli.write('mocks.stubstage.json', sceneMocks, scenes);
  const before = readFileSync(path, 'utf8');
  for (const wanted of ['s2', 'Slow']) {
    const run = await cli.open(`${site.url}/first`, ['--scene', wanted]);
    expect(run.start.scene).toEqual({ id: 's2', name: 'Slow' });
    const browser = await run.browser();
    expect(await result(browser.contexts()[0]!.pages()[0]!)).toBe('from b');
    await closeBrowser(browser);
    expect(await run.exit).toBe(0);
  }
  expect(readFileSync(path, 'utf8')).toBe(before);
});

test('AC-9: an unknown scene, or a name of several scenes, is BAD_SCENE with no browser and no log', async ({ site, cli }) => {
  cli.write('mocks.stubstage.json', sceneMocks, scenes);
  for (const [wanted, message] of [['Nope', 'Unknown scene "Nope"'], ['Twin', 'Several scenes are named "Twin"']] as const) {
    // With no browser to be found, only a refusal before the launch gives this code.
    const run = cli.run(['open', 'mocks.stubstage.json', site.url, '--log', 'log.json', '--scene', wanted], { PLAYWRIGHT_BROWSERS_PATH: `${cli.dir}/none` });
    expect(await run.exit).toBe(1);
    expect((await run.line()).error).toEqual({ code: 'BAD_SCENE', message: expect.stringContaining(message) });
    expect(existsSync(`${cli.dir}/log.json`)).toBe(false);
  }
});

test('AC-10: warnings are those of the runner for the same file and scene', async ({ browser, site, cli }) => {
  const path = cli.write(
    'mocks.stubstage.json',
    [
      mock('skipped', '/api/a', { ...cue(reply()), request: { headers: [{ op: 'set', name: 'x y', value: '1' }] } }),
      mock('limited', '/api/b', { ...cue(reply()), response: { headers: [{ op: 'set', name: 'set-cookie', value: 'a=1' }] } }),
    ],
  );
  const context = await browser.newContext();
  const stage = await stubstage(context, { file: path });
  expect(stage.warnings).toHaveLength(2);
  const run = await cli.open(site.url);
  expect(run.start.warnings).toEqual(stage.warnings);
  await context.close();
});

test('AC-11: a second client sees the page; a new tab and a popup are mocked from their first request', async ({ site, cli }) => {
  const run = await cli.open(`${site.url}/first`);
  const browser = await run.browser();
  const context = browser.contexts()[0]!;
  expect(context.pages().map((p) => p.url())).toEqual([`${site.url}/first`]);
  const tab = await context.newPage();
  await tab.goto(`${site.url}/first`);
  expect(await result(tab)).toBe('mocked');
  const [popup] = await Promise.all([context.waitForEvent('page'), tab.getByRole('button', { name: 'Popup' }).click()]);
  await popup.waitForLoadState('domcontentloaded');
  expect(await result(popup)).toBe('mocked');
  await expect.poll(() => paths(cli.log(), site)).toEqual(['/api/x mock', '/api/x mock', '/api/x mock']);
  expect(site.hits).toEqual([]);
});

test('AC-12: a page that answers 404 or 500 still opens, with its status', async ({ site, cli }) => {
  for (const [path, status] of [['/404', 404], ['/500', 500], ['/404-empty', 404]] as const) {
    const run = await cli.open(site.url + path);
    expect(run.start).toMatchObject({ url: site.url + path, status });
    run.child.kill('SIGTERM');
    expect(await run.exit).toBe(0);
  }
});

test('AC-12, AC-19: a refused connection, or a page that does not load in 30 s, is OPEN_FAILED', async ({ site, cli }) => {
  cli.write('mocks.stubstage.json');
  const closed = createServer();
  await new Promise<void>((done) => closed.listen(0, '127.0.0.1', done));
  const refused = `http://127.0.0.1:${(closed.address() as AddressInfo).port}/`;
  await new Promise((done) => closed.close(done));
  for (const [url, reason] of [[refused, 'ERR_CONNECTION_REFUSED'], [`${site.url}/never`, 'Timeout 30000ms']] as const) {
    const run = cli.run(['open', 'mocks.stubstage.json', url, '--log', 'log.json']);
    expect(await run.exit).toBe(3);
    expect(run.lines()).toHaveLength(1);
    expect((await run.line()).error).toEqual({ code: 'OPEN_FAILED', message: expect.stringContaining(`${url}: `) });
    expect((await run.line()).error.message).toContain(reason);
    await cli.clean();
  }
});

test('AC-13, AC-14: with no Chromium it is NO_BROWSER; the log file is there, with no entries, before a browser starts', async ({ site, cli }) => {
  cli.write('mocks.stubstage.json');
  mkdirSync(`${cli.dir}/none`);
  const run = cli.run(['open', 'mocks.stubstage.json', site.url, '--log', 'log.json'], { PLAYWRIGHT_BROWSERS_PATH: `${cli.dir}/none` });
  expect(await run.exit).toBe(3);
  expect((await run.line()).error).toEqual({ code: 'NO_BROWSER', message: expect.stringContaining('npx playwright install chromium') });
  expect(cli.log()).toMatchObject({ format: 'stubstage-log', source: { tool: 'cli' }, entries: [], seen: 0, dropped: 0 });
  await cli.clean();
});

test('AC-14: a request is in the file within a second; every read is whole; no temporary file is left', async ({ site, cli }) => {
  const run = await cli.open(site.url);
  const page = (await run.browser()).contexts()[0]!.pages()[0]!;
  expect(await get(page, '/api/one')).toBe('mocked');
  await expect.poll(() => paths(cli.log(), site), { timeout: 1000, intervals: [50] }).toEqual(['/api/one mock']);

  let done = false;
  const requests = page.evaluate(async () => {
    for (let i = 0; i < 300; i++) {
      await fetch(`/api/${i}`);
      await new Promise((next) => setTimeout(next, 10));
    }
  });
  void requests.then(() => (done = true));
  let reads = 0;
  while (!done) {
    JSON.parse(readFileSync(`${cli.dir}/log.json`, 'utf8'));
    reads++;
    await new Promise((next) => setTimeout(next, 1));
  }
  expect(reads).toBeGreaterThan(100);
  await expect.poll(() => cli.log().entries.length, { timeout: 1000, intervals: [50] }).toBe(301);
  run.child.kill('SIGTERM');
  expect(await run.exit).toBe(0);
  expect(readdirSync(cli.dir).filter((f) => !f.startsWith('pw-')).sort()).toEqual(['log.json', 'mocks.stubstage.json']);
});

test('AC-15: an earlier log or an empty file is replaced; other content is left as it is', async ({ site, cli }) => {
  writeFileSync(`${cli.dir}/log.json`, '');
  for (let i = 0; i < 2; i++) {
    const run = await cli.open(site.url);
    run.child.kill('SIGTERM');
    expect(await run.exit).toBe(0);
    expect(cli.log().entries).toEqual([]);
  }
  writeFileSync(`${cli.dir}/notes.json`, '{ "format": "something else" }');
  writeFileSync(`${cli.dir}/notes.txt`, 'keep me');
  for (const name of ['mocks.stubstage.json', 'notes.json', 'notes.txt']) {
    const before = readFileSync(`${cli.dir}/${name}`);
    const run = cli.run(['open', 'mocks.stubstage.json', site.url, '--log', name], { PLAYWRIGHT_BROWSERS_PATH: `${cli.dir}/none` });
    expect(await run.exit).toBe(3);
    expect((await run.line()).error.code, name).toBe('LOG_FAILED');
    expect(readFileSync(`${cli.dir}/${name}`).equals(before)).toBe(true);
  }
  await cli.clean();
});

test('AC-15: a file of another kind put at the log path during a run is not replaced', async ({ site, cli }) => {
  // Found by a regular write, then by the last one.
  for (const found of ['while open', 'at the end']) {
    rmSync(`${cli.dir}/log.json`, { force: true });
    const run = await cli.open(site.url);
    const browser = await run.browser();
    writeFileSync(`${cli.dir}/log.json`, 'mine');
    if (found === 'while open') await get(browser.contexts()[0]!.pages()[0]!).catch(() => {});
    else run.child.kill('SIGTERM');
    expect(await run.exit, found).toBe(3);
    expect(run.lines()).toHaveLength(2);
    expect((await run.line(1)).error.code).toBe('LOG_FAILED');
    expect(readFileSync(`${cli.dir}/log.json`, 'utf8')).toBe('mine');
    await cli.clean();
  }
});

test('AC-15: a link at the log path stays and its target is written; a link to nothing is refused', async ({ site, cli }) => {
  mkdirSync(`${cli.dir}/real`);
  writeFileSync(`${cli.dir}/real/log.json`, '');
  symlinkSync(`${cli.dir}/real/log.json`, `${cli.dir}/log.json`);
  const run = await cli.open(`${site.url}/first`);
  expect(run.start.log).toBe(`${cli.dir}/log.json`);
  await expect.poll(() => cli.log('real/log.json').entries.length).toBe(1);
  run.child.kill('SIGTERM');
  expect(await run.exit).toBe(0);
  expect(lstatSync(`${cli.dir}/log.json`).isSymbolicLink()).toBe(true);
  expect(cli.log('real/log.json').entries).toHaveLength(1);

  symlinkSync(`${cli.dir}/nothing.json`, `${cli.dir}/dangling.json`);
  const refused = cli.run(['open', 'mocks.stubstage.json', site.url, '--log', 'dangling.json'], { PLAYWRIGHT_BROWSERS_PATH: `${cli.dir}/none` });
  expect(await refused.exit).toBe(3);
  expect((await refused.line()).error.code).toBe('LOG_FAILED');
  expect(lstatSync(`${cli.dir}/dangling.json`).isSymbolicLink()).toBe(true);
  expect(existsSync(`${cli.dir}/nothing.json`)).toBe(false);
});

test('AC-18, AC-19: a frozen browser neither loses the log nor keeps the command alive; a second signal changes nothing', async ({ site, cli }) => {
  test.skip(process.platform === 'win32', 'macOS and Linux');
  const run = await cli.open(`${site.url}/first`);
  await expect.poll(() => cli.log().entries.length).toBe(1);
  const main = processes(cli.dir).find((l) => l.includes('--user-data-dir') && !l.includes('--type='))!;
  const pid = Number(main.trim().split(' ')[0]);
  process.kill(pid, 'SIGSTOP');
  try {
    // With no new request, only a last write brings the file back.
    rmSync(`${cli.dir}/log.json`);
    const from = Date.now();
    run.child.kill('SIGTERM');
    await expect.poll(() => existsSync(`${cli.dir}/log.json`), { timeout: 5000 }).toBe(true);
    expect(run.child.exitCode).toBeNull();
    run.child.kill('SIGTERM');
    run.child.kill('SIGINT');
    expect(await run.exit).toBe(0);
    expect(Date.now() - from).toBeGreaterThan(9000);
    expect(Date.now() - from).toBeLessThan(20_000);
    expect(run.lines()).toHaveLength(1);
    expect(paths(cli.log(), site)).toEqual(['/api/x mock']);
    await cli.clean();
  } finally {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Gone, as it should be.
    }
  }
});

test('AC-16: a log path that cannot be written is LOG_FAILED before a browser starts', async ({ site, cli }) => {
  cli.write('mocks.stubstage.json');
  mkdirSync(`${cli.dir}/folder`);
  mkdirSync(`${cli.dir}/locked`);
  chmodSync(`${cli.dir}/locked`, 0o500);
  writeFileSync(`${cli.dir}/protected.json`, '');
  chmodSync(`${cli.dir}/protected.json`, 0o400);
  for (const name of ['folder', 'missing/log.json', 'locked/log.json', 'protected.json', 'mocks.stubstage.json/log.json']) {
    const run = cli.run(['open', 'mocks.stubstage.json', site.url, '--log', name], { PLAYWRIGHT_BROWSERS_PATH: `${cli.dir}/none` });
    expect(await run.exit).toBe(3);
    expect((await run.line()).error, name).toEqual({ code: 'LOG_FAILED', message: expect.stringContaining(`${cli.dir}/${name}`) });
  }
  expect(existsSync(`${cli.dir}/missing`)).toBe(false);
  expect(readFileSync(`${cli.dir}/protected.json`, 'utf8')).toBe('');
  await cli.clean();
});

test('AC-16, AC-19: when writing fails later, a LOG_FAILED line follows and the browser is closed', async ({ site, cli }) => {
  mkdirSync(`${cli.dir}/logs`);
  cli.write('mocks.stubstage.json');
  const run = cli.run(['open', 'mocks.stubstage.json', site.url, '--log', 'logs/log.json']);
  const start = await run.line();
  const browser = await chromium.connect(start.endpoint);
  chmodSync(`${cli.dir}/logs`, 0o500);
  await get(browser.contexts()[0]!.pages()[0]!).catch(() => {});
  expect(await run.exit).toBe(3);
  chmodSync(`${cli.dir}/logs`, 0o700);
  expect(run.lines()).toHaveLength(2);
  expect((await run.line(1)).error.code).toBe('LOG_FAILED');
  expect(existsSync(start.endpoint)).toBe(false);
  await cli.clean();
});

test('AC-17, AC-19: closing tabs does not end a headless run; a client that closes the browser does, with every request in the log', async ({ site, cli }) => {
  const run = await cli.open(`${site.url}/first`);
  const browser = await run.browser();
  const context = browser.contexts()[0]!;
  await context.pages()[0]!.close();
  await new Promise((done) => setTimeout(done, 1000));
  expect(run.child.exitCode).toBeNull();
  const page = await context.newPage();
  await page.goto(site.url);
  await get(page, '/api/last');
  await closeBrowser(browser);
  expect(await run.exit).toBe(0);
  expect(run.lines()).toHaveLength(1);
  expect(run.stderr()).toBe('');
  expect(paths(cli.log(), site)).toEqual(['/api/x mock', '/api/last mock']);
  expect(existsSync(run.start.endpoint)).toBe(false);
  await cli.clean();
});

test('AC-17, AC-19: a browser that is closed or dies by itself is a normal end', async ({ site, cli }) => {
  for (const how of ['closed', 'killed']) {
    const run = await cli.open(`${site.url}/first`);
    const browser = await run.browser();
    await result(browser.contexts()[0]!.pages()[0]!);
    await expect.poll(() => cli.log().entries.length).toBe(1);
    if (how === 'closed') await (await browser.newBrowserCDPSession()).send('Browser.close').catch(() => {});
    else {
      const main = processes(cli.dir).find((l) => l.includes('--user-data-dir') && !l.includes('--type='))!;
      process.kill(Number(main.trim().split(' ')[0]), 'SIGKILL');
    }
    expect(await run.exit, how).toBe(0);
    expect(run.lines()).toHaveLength(1);
    expect(cli.log().entries).toHaveLength(1);
    await cli.clean();
  }
});

test('AC-17: with --headed, closing the last tab ends the run', async ({ site, cli }) => {
  test.skip(process.platform === 'linux' && !process.env['DISPLAY'], 'a headed browser needs a display');
  const run = await cli.open(`${site.url}/first`, ['--headed']);
  const context = (await run.browser()).contexts()[0]!;
  const second = await context.newPage();
  await context.pages()[0]!.close();
  await new Promise((done) => setTimeout(done, 1000));
  expect(run.child.exitCode).toBeNull();
  await second.close().catch(() => {});
  expect(await run.exit).toBe(0);
  expect(run.lines()).toHaveLength(1);
  await cli.clean();
});

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  test(`AC-18, AC-19: ${signal} closes the browser, writes the log and exits 0`, async ({ site, cli }) => {
    test.skip(process.platform === 'win32', 'macOS and Linux');
    const run = await cli.open(`${site.url}/first`);
    const page = (await run.browser()).contexts()[0]!.pages()[0]!;
    await result(page);
    // Sent right after the request, before the next regular write.
    await get(page, '/api/last');
    run.child.kill(signal);
    expect(await run.exit).toBe(0);
    expect(run.lines()).toHaveLength(1);
    expect(run.stderr()).toBe('');
    expect(paths(cli.log(), site)).toEqual(['/api/x mock', '/api/last mock']);
    expect(existsSync(run.start.endpoint)).toBe(false);
    await cli.clean();
  });

  test(`AC-18, AC-19: ${signal} before the start line is STOPPED`, async ({ site, cli }) => {
    test.skip(process.platform === 'win32', 'macOS and Linux');
    cli.write('mocks.stubstage.json');
    const run = cli.run(['open', 'mocks.stubstage.json', `${site.url}/never`, '--log', 'log.json']);
    await expect.poll(() => processes(cli.dir).filter((l) => l.includes('--user-data-dir')).length).toBeGreaterThan(0);
    run.child.kill(signal);
    expect(await run.exit).toBe(3);
    expect(run.lines()).toHaveLength(1);
    expect((await run.line()).error.code).toBe('STOPPED');
    await cli.clean();
  });
}
