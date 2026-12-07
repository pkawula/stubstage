import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import type { BrowserContext } from '@playwright/test';
import { expect, test, type Page, type Worker } from './fixtures';
import { readIndex, resolveLab } from './lab-prepare.mjs';

// One test per case of the pinned lab (see lab-prepare.mjs). A new lab case needs no change here, only a new pin.
const lab = resolveLab();
const { cases } = readIndex(lab.dir); // sync: the tests are defined while this file loads. A bad lab fails the run.

const extensionId = (worker: Worker) => new URL(worker.url()).host;

const freePort = () =>
  new Promise<number>((done, fail) => {
    const server = createServer();
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => done(port));
    });
  });

let server: ChildProcess | undefined;
let base = '';
let serverLog = '';

test.beforeAll(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  server = spawn('pnpm', ['exec', 'wrangler', 'dev', '--ip', '127.0.0.1', '--port', String(port)], {
    cwd: lab.dir,
    detached: true, // its own process group, so the stop reaches workerd too
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' },
  });
  const keep = (b: Buffer) => (serverLog = (serverLog + b.toString()).slice(-4000));
  server.stdout?.on('data', keep);
  server.stderr?.on('data', keep);
  let exited = false;
  server.once('exit', () => (exited = true));
  server.once('error', (e) => {
    serverLog += `\n${e.message}`;
    exited = true;
  });
  const deadline = Date.now() + 60_000;
  for (;;) {
    if (exited) throw new Error(`the lab server stopped at start:\n${serverLog}`);
    try {
      if ((await fetch(`${base}/api/lab/health`)).status === 200) break;
    } catch {
      // not up yet
    }
    if (Date.now() > deadline) throw new Error(`the lab server did not answer ${base}/api/lab/health within 60 s:\n${serverLog}`);
    await new Promise((r) => setTimeout(r, 250));
  }
});

test.afterAll(async () => {
  // Stop the whole group even if pnpm itself already exited: workerd may outlive it.
  if (server?.pid) {
    const stopped = server.exitCode === null ? new Promise((done) => server!.once('exit', done)) : Promise.resolve();
    try {
      process.kill(-server.pid, 'SIGTERM');
    } catch {
      // already gone
    }
    await Promise.race([stopped, new Promise((r) => setTimeout(r, 5000))]);
    try {
      process.kill(-server.pid, 'SIGKILL');
    } catch {
      // gone
    }
  }
});

/** What a person reads when a case does not pass: the verdict, the count, each failed check and the error. */
async function report(page: Page, id: string, verdict: string) {
  const root = page.locator(`[data-lab-case="${id}"]`);
  const checks = await root.getAttribute('data-lab-checks');
  const failed = await root.locator('[data-lab-checks-list] li:has([aria-label="fail"])').allInnerTexts();
  const lines = [`lab case ${id}: ${verdict}`, `data-lab-checks: ${checks}`, ...failed.map((t) => `failed check: ${t.replace(/\s+/g, ' ').trim()}`)];
  if (verdict === 'error') {
    const error = await root.locator('[role="alert"]').allInnerTexts();
    lines.push(`error: ${error.join(' ').replace(/\s+/g, ' ').trim() || '(no error text on the page)'}`);
  }
  return lines.join('\n');
}

async function importMock(context: BrowserContext, worker: Worker, mockFile: string) {
  const bed = await context.newPage();
  await bed.goto(`chrome-extension://${extensionId(worker)}/testbed.html`);
  await bed.waitForFunction(() => 'stubstageShare' in globalThis);
  const error = await bed.evaluate(async (text) => {
    type R = { ok: boolean; value?: unknown; error?: unknown };
    const g = globalThis as unknown as {
      stubstage: { read(): Promise<R>; importFile(base: unknown, incoming: unknown, choices: unknown): Promise<R> };
      stubstageShare: { parseImport(t: string): { ok: boolean; file?: unknown; error?: unknown; errors?: unknown } };
    };
    const parsed = g.stubstageShare.parseImport(text);
    if (!parsed.ok) return `parseImport refused the file: ${JSON.stringify(parsed.error ?? parsed.errors ?? parsed)}`;
    const base = (await g.stubstage.read()).value;
    const done = await g.stubstage.importFile(base, parsed.file, {});
    return done.ok ? null : `importFile failed: ${JSON.stringify(done.error)}`;
  }, mockFile);
  if (error) throw new Error(error);
  await bed.close();
}

for (const c of cases) {
  const name = `lab ${c.section}/${c.id}`;
  if (c.e2e !== 'auto') {
    test.skip(`${name} (manual: ${c.e2e.manual})`, () => {});
    continue;
  }
  test(name, async ({ context, worker }) => {
    await importMock(context, worker, c.mockFile);

    const page = await context.newPage();
    await page.goto(`${base}${c.path}`);
    // Run does nothing until the page's island is hydrated.
    await page.waitForFunction(() => document.querySelectorAll('astro-island[ssr]').length === 0);
    const reset = await page.evaluate(async () => (await fetch('/api/lab/reset', { method: 'POST' })).status);
    expect(reset, 'POST /api/lab/reset').toBe(200);

    await page.getByRole('button', { name: 'Run', exact: true }).click();
    const root = page.locator(`[data-lab-case="${c.id}"]`);
    try {
      await expect(root).toHaveAttribute('data-lab-result', /^(pass|fail|error)$/, { timeout: 30_000 });
    } catch (e) {
      const state = await root.getAttribute('data-lab-result').catch(() => 'unreadable');
      throw new Error(`${await report(page, c.id, `no result in 30 s (data-lab-result: ${state})`).catch(() => '')}\n${(e as Error).message}`);
    }
    const verdict = (await root.getAttribute('data-lab-result'))!;
    if (verdict !== 'pass') throw new Error(await report(page, c.id, verdict));
  });
}
