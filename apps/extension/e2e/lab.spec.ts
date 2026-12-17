import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { BrowserContext } from '@playwright/test';
import { offSiteOf, sensitiveHeadersOf, type MockDef } from '@stubstage/core/format';
import { expect, test, type Page, type Worker } from './fixtures';
import { readIndex, resolveLab } from './lab-prepare.mjs';

// One test per case of the pinned lab (see lab-prepare.mjs). A new lab case needs no change here, only a new pin.
const lab = resolveLab();
const { cases } = readIndex(lab.dir); // sync: the tests are defined while this file loads. A bad lab fails the run.

// Cases known to fail for a reason outside the e2e harness: `<section>/<id>` -> reason and issue. Only exceptions are
// listed; every other case in the index gets a test with no change here.
const KNOWN_FAILURES: Record<string, string> = {
};
const stale = Object.keys(KNOWN_FAILURES).filter((k) => !cases.some((c) => `${c.section}/${c.id}` === k));
if (stale.length) throw new Error(`KNOWN_FAILURES in lab.spec.ts lists cases that are not in the lab index: ${stale.join(', ')}. Remove them.`);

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
let watchdog: ChildProcess | undefined;
/** Stops the lab server's process group now (sync, so it also works from an `exit` handler). */
const killGroup = (signal: NodeJS.Signals) => {
  try {
    if (server?.pid) process.kill(-server.pid, signal);
  } catch {
    // already gone
  }
};
let state = '';
let base = '';
let serverLog = '';

test.beforeAll(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  // Fresh Durable Object state per run: the lab counts new sandboxes per IP (10/min) and per day (300) and keeps the
  // count in its state, so a reused state would refuse the run after a few runs. Every test starts a sandbox from the
  // same IP, so the local-only NEW_SANDBOX_LIMIT var lifts the per-IP limit (stubstage-lab#38).
  state = mkdtempSync(join(tmpdir(), 'stubstage-lab-state-'));
  server = spawn('pnpm', ['exec', 'wrangler', 'dev', '--ip', '127.0.0.1', '--port', String(port), '--persist-to', state, '--var', 'NEW_SANDBOX_LIMIT:100000'], {
    cwd: lab.dir,
    detached: true, // its own process group, so the stop reaches workerd too
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' },
  });
  // An interrupted run skips afterAll: stop the group when this worker exits or is told to stop. A watchdog also
  // holds a pipe from this worker; the pipe closes however the worker ends (even SIGKILL), and then it stops the group.
  process.once('exit', () => killGroup('SIGKILL'));
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(sig, () => (killGroup('SIGTERM'), process.exit(1)));
  watchdog = spawn('sh', ['-c', `cat >/dev/null; kill -TERM -${server.pid} 2>/dev/null; sleep 5; kill -KILL -${server.pid} 2>/dev/null`], { detached: true, stdio: ['pipe', 'ignore', 'ignore'] });
  watchdog.unref();
  (watchdog.stdin as unknown as { unref?: () => void }).unref?.();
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
  try {
    if (watchdog?.pid) process.kill(watchdog.pid, 'SIGKILL');
  } catch {
    // gone
  }
  if (state) rmSync(state, { recursive: true, force: true });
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
  // Import switches a mock off when it may send requests to another site, or cannot tell (a `contains` url with `replaceUrl`)
  // until the person confirms where it goes (gh-55). The rig confirms the mocks the file has switched on, as a person would.
  const wanted = (JSON.parse(mockFile) as { mocks: MockDef[] }).mocks.filter((m) => m.enabled).flatMap((m) => {
    const keys = [offSiteOf(m)?.key, sensitiveHeadersOf(m)?.key].filter((k): k is string => k !== undefined);
    return keys.length === 0 ? [] : [{ id: m.id, keys }];
  });
  const bed = await context.newPage();
  await bed.goto(`chrome-extension://${extensionId(worker)}/testbed.html`);
  await bed.waitForFunction(() => 'stubstageShare' in globalThis);
  const error = await bed.evaluate(async ({ text, confirm }) => {
    type R = { ok: boolean; value?: unknown; error?: unknown };
    const g = globalThis as unknown as {
      stubstage: { read(): Promise<R>; importFile(base: unknown, incoming: unknown, choices: unknown): Promise<R>; confirm(id: string, keys: string[]): Promise<R> };
      stubstageShare: { parseImport(t: string): { ok: boolean; file?: unknown; error?: unknown; errors?: unknown } };
    };
    const parsed = g.stubstageShare.parseImport(text);
    if (!parsed.ok) return `parseImport refused the file: ${JSON.stringify(parsed.error ?? parsed.errors ?? parsed)}`;
    const base = (await g.stubstage.read()).value;
    const done = await g.stubstage.importFile(base, parsed.file, {});
    if (!done.ok) return `importFile failed: ${JSON.stringify(done.error)}`;
    for (const { id, keys } of confirm) {
      const sure = await g.stubstage.confirm(id, keys);
      if (!sure.ok) return `confirm of ${id} failed: ${JSON.stringify(sure.error)}`;
    }
    return null;
  }, { text: mockFile, confirm: wanted });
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
    test.fixme(`${c.section}/${c.id}` in KNOWN_FAILURES, KNOWN_FAILURES[`${c.section}/${c.id}`]);
    await importMock(context, worker, c.mockFile);

    const page = await context.newPage();
    // No page.route here: while any route is active Playwright answers the browser's CORS preflights itself and lets
    // refused requests through (cors/cors-preflight).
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
