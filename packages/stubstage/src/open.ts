import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { BrowserContext, Page, Response } from '@playwright/test';
import { maskUrl } from '@stubstage/core';
import type { Stage, StubstageOptions } from '../types/playwright.cjs';
import { CliError } from './cli-error';
import { loadStage } from './load';
import { writeLog } from './log-file';
import { createLogStore } from './log-store';

export interface Runner {
  /** `stubstage` of `stubstage/playwright`. */
  stubstage: (target: BrowserContext, options: StubstageOptions) => Promise<Stage>;
  version: string;
  /** The built page engine, for `mcp`. */
  pageScript?: string;
  /** Writes one result to stdout. */
  print: (line: string) => void;
}

export interface OpenOptions {
  path: string;
  url: string;
  log: string;
  scene: string | undefined;
  headed: boolean;
}

/** How long the page may take to load. */
const LOAD = 30_000;
/** How often the log file is brought up to date: a request is in it within a second. */
const EVERY = 250;
/** How long the browser may take to close. */
export const CLOSE = 10_000;
export const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/** Why a run is over. */
type End = { signal: NodeJS.Signals } | { closed: true } | { error: Error };

const firstLine = (e: unknown) => (e as Error).message.split('\n', 1)[0]!;

export async function playwright(command = 'open') {
  try {
    return await import('@playwright/test');
  } catch (e) {
    if (!['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
    throw new CliError(3, 'NO_PLAYWRIGHT', `${command} needs Playwright. Install it: npm install --save-dev @playwright/test`);
  }
}

/** Playwright's reason, without its prefix and the address it repeats. Any other address is masked as in the log. */
export const reasonOf = (e: unknown) =>
  firstLine(e)
    .replace(/^page\.goto: /, '')
    .replace(/ at https?:\/\/\S+$/, '')
    .replace(/https?:\/\/[^\s"]+/g, (address) => maskUrl(address));

/** A browser with a temporary profile, and `remove` for its files once it has closed. */
export async function launch(headed: boolean, command?: string): Promise<{ context: BrowserContext; remove: () => Promise<void> }> {
  const { chromium } = await playwright(command);
  // Our own folder: Playwright leaves the ones it makes behind when no browser starts.
  const temp = await mkdtemp(join(tmpdir(), 'stubstage-'));
  const remove = () => rm(temp, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  try {
    // The default context of a persistent launch: a client that joins sees only this one. Signals are handled here:
    // Playwright's own handlers would end the process before the last write of the log.
    const context = await chromium.launchPersistentContext(join(temp, 'profile'), { artifactsDir: temp, headless: !headed, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
    return { context, remove };
  } catch (e) {
    await remove();
    if (!(e as Error).message.includes("Executable doesn't exist")) throw e;
    throw new CliError(3, 'NO_BROWSER', 'No Chromium for Playwright. Install it: npx playwright install chromium');
  }
}

/** Loads the page. An error status with an empty body makes Chromium fail the load, though the server did answer. */
async function load(page: Page, url: string): Promise<{ url: string; status: number }> {
  let answer: Response | undefined;
  const seen = (r: Response) => {
    if (r.request().isNavigationRequest() && r.frame() === page.mainFrame()) answer = r;
  };
  page.on('response', seen);
  try {
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: LOAD });
    return { url: page.url(), status: response!.status() };
  } catch (e) {
    if (answer && firstLine(e).includes('ERR_HTTP_RESPONSE_CODE_FAILURE')) return { url: answer.url(), status: answer.status() };
    throw new CliError(3, 'OPEN_FAILED', `Cannot open ${maskUrl(url)}: ${reasonOf(e)}`);
  } finally {
    page.off('response', seen);
  }
}

/** Opens the url with the mocks and goes on until the browser closes or a signal arrives. */
export async function open(options: OpenOptions, { stubstage, version, print }: Runner): Promise<void> {
  let over: End | undefined;
  let finish!: (end: End) => void;
  const ended = new Promise<End>((done) => (finish = (end) => done((over ??= end))));
  // They stay until the process ends, so a second signal does not cut the clean-up short.
  for (const signal of SIGNALS) process.on(signal, () => finish({ signal }));

  const file = resolve(options.path);
  const log = resolve(options.log);
  const logFailed = (e: unknown) => new CliError(3, 'LOG_FAILED', `Cannot write the log to ${log}: ${firstLine(e)}`);
  /** Stops a run that is over before the page is open. */
  const check = () => {
    if (!over) return;
    if ('signal' in over) throw new CliError(3, 'STOPPED', `Stopped by ${over.signal} before the page was open`);
    if ('error' in over) throw logFailed(over.error);
    throw new CliError(3, 'OPEN_FAILED', `Cannot open ${maskUrl(options.url)}: the browser was closed`);
  };

  // Refused before a browser starts: the file, the scene, Playwright and the log path.
  const loaded = await loadStage(file, options.scene);
  await playwright();
  check();
  try {
    await writeLog(log, createLogStore().export(loaded.file, { version }));
  } catch (e) {
    throw logFailed(e);
  }
  check();

  const { context, remove } = await launch(options.headed);
  let stage: Stage | undefined;
  let timer: NodeJS.Timeout | undefined;
  let writing = Promise.resolve();
  let stopped = false;
  let saved = JSON.stringify([0, []]);
  const save = async (last = false) => {
    const now = await stage!.log();
    const text = JSON.stringify([now.seen, now.entries]);
    if (!last && text === saved) return;
    await writeLog(log, now);
    saved = text;
  };
  const later = () => {
    timer = setTimeout(() => {
      writing = save().then(
        () => void (stopped || later()),
        (error: Error) => finish({ error }),
      );
    }, EVERY);
  };
  let started = false;
  let failed: unknown;
  try {
    context.on('close', () => finish({ closed: true }));
    check();
    stage = await stubstage(context, { file, ...(options.scene === undefined ? {} : { scene: options.scene }) });
    later();
    // A headed browser with no tab left is one the user has closed; a headless one goes on for its clients.
    const watch = (page: Page) => void page.on('close', () => void (options.headed && context.pages().length === 0 && context.close().catch(() => {})));
    context.on('page', watch);
    const page = context.pages()[0] ?? (await context.newPage());
    context.pages().forEach(watch);
    check();
    const loading = load(page, options.url);
    // When the run is over first, closing the browser makes the load fail later: that is expected.
    loading.catch(() => {});
    const got = await Promise.race([loading, ended.then(() => undefined)]);
    check();
    const { endpoint } = await context.browser()!.bind(`stubstage-${process.pid}`);
    check();
    const scene = options.scene === undefined ? undefined : loaded.file.scenes.find((s) => s.enabled)!;
    print(
      JSON.stringify({
        ok: true,
        url: maskUrl(got!.url),
        status: got!.status,
        scene: scene ? { id: scene.id, name: scene.name } : null,
        endpoint,
        log,
        pid: process.pid,
        warnings: stage.warnings,
      }),
    );
    started = true;
    await ended;
  } catch (e) {
    failed = e;
  }
  stopped = true;
  clearTimeout(timer);
  await writing;
  const lastWrite = async () => {
    try {
      if (stage) await save(true);
    } catch (e) {
      failed ??= logFailed(e);
    }
  };
  // Before the close too: a hung browser must not lose the log.
  await lastWrite();
  let limit: NodeJS.Timeout | undefined;
  const hung = await Promise.race([context.close().then(() => false, () => false), new Promise<boolean>((done) => (limit = setTimeout(done, CLOSE, true)))]);
  clearTimeout(limit);
  // A browser that did not close has not taken its socket away.
  if (hung) await context.browser()?.unbind().catch(() => {});
  await remove();
  await lastWrite();
  if (failed) throw failed;
  // A write that failed while the page was open.
  if (started && over && 'error' in over) throw logFailed(over.error);
}
