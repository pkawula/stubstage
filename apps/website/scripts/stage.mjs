// Not type-checked (as promo.mjs): Playwright comes from the extension workspace and the browser-side callbacks use
// extension APIs. The parts of `pnpm promo` (#170) and `pnpm shorts` (#171) that start things: the process registry and its
// cleanup, ffmpeg runs, the lab (hosted or local), the AI-host guard, the extension's own texts, the stage (browser with
// the real extension, the lab page and the side panel) and the screencast capture. Nothing here knows a storyboard.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { flatten } from '../../extension/scripts/i18n.mjs';
import { HOSTED_LAB, isAiRequest } from './clips-lib.mjs';
import { messageRegExp } from './promo-lib.mjs';

/** @typedef {{ id: string, section: string, path: string, mockFile: string }} LabCase */
/**
 * Sizes in CSS pixels: the lab page and the side panel, and the device pixel ratio they are captured at.
 * @typedef {{ page: { w: number, h: number }, panel: { w: number, h: number }, scale: number }} Layout
 */

export const WEB = fileURLToPath(new URL('..', import.meta.url));
export const EXT = fileURLToPath(new URL('../../extension/', import.meta.url));
export const BUILDS = { prod: join(EXT, '.output', 'chrome-mv3'), e2e: join(EXT, '.output', 'chrome-mv3-e2e') };
const requireExt = createRequire(join(EXT, 'package.json'));
/** @type {typeof import('@playwright/test')} */
export const { chromium } = requireExt('@playwright/test');
export const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
export const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';
export const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
/** The look of `pnpm promo`: 880 + 400 wide, 720 high, 1.5 device pixels. */
export const PROMO_LAYOUT = { page: { w: 880, h: 720 }, panel: { w: 400, h: 720 }, scale: 1.5 };

let prefix = 'promo';
/** The name of the script in log lines and temp folders. @param {string} name */
export const setPrefix = (name) => void (prefix = name);
export const log = (/** @type {string} */ line) => console.log(`${prefix}: ${line}`);

// ---------------------------------------------------------------------------------------------------------------------
// Everything started here, so it can be stopped on any exit (the same as clips.mjs).

/** @type {Set<import('node:child_process').ChildProcess>} */
export const children = new Set();
/** @type {Set<() => Promise<unknown>>} */
export const closers = new Set();
/** @type {Set<string>} */
export const tmpDirs = new Set();

function killChildren(/** @type {NodeJS.Signals} */ signal) {
  for (const c of children) {
    try {
      if (c.pid && c.exitCode === null) process.kill(-c.pid, signal);
    } catch {
      try {
        c.kill(signal);
      } catch {
        // gone
      }
    }
  }
}

export async function cleanup() {
  for (const close of [...closers].reverse()) await Promise.race([close().catch(() => {}), sleep(10_000)]);
  closers.clear();
  killChildren('SIGTERM');
  await sleep(children.size ? 1500 : 0);
  killChildren('SIGKILL');
  for (const d of tmpDirs) rmSync(d, { recursive: true, force: true });
  tmpDirs.clear();
}

let stopping = false;
/** Whether a stop signal was received (the exit code is then 130). */
export const isStopping = () => stopping;
process.once('exit', () => killChildren('SIGKILL'));
for (const sig of /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP'])) {
  process.on(sig, () => {
    if (stopping) return;
    stopping = true;
    console.error(`${prefix}: ${sig}, stopping`);
    void cleanup().finally(() => process.exit(130));
  });
}

/**
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ cwd?: string, quiet?: boolean }} [o]
 */
export function run(cmd, args, o = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: o.cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NO_COLOR: '1' } });
    children.add(child);
    let out = '';
    child.stdout?.on('data', (d) => ((out += d), o.quiet || process.stdout.write(d)));
    child.stderr?.on('data', (d) => ((out += d), o.quiet || process.stderr.write(d)));
    child.once('error', (e) => (children.delete(child), reject(new Error(`${cmd}: ${e.message}`))));
    child.once('exit', (code) => {
      children.delete(child);
      if (code === 0) resolve(out);
      else reject(new Error(`${cmd} ${args.join(' ')} failed (exit ${code})\n${out.slice(-2000)}`));
    });
  });
}
export const ffmpeg = (/** @type {string[]} */ args) => run(FFMPEG, args, { quiet: true });

/** @returns {Promise<number>} */
export function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(typeof addr === 'object' && addr ? addr.port : 0));
    });
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// The AI guard (as clips.mjs): any request to a real AI host or Ollama aborts the run.

/** @type {string[]} */
export const guardHits = [];
export function guardCheck() {
  if (guardHits.length) throw new Error(`a request reached a real AI provider host, run aborted: ${guardHits.join('; ')}`);
}

export async function startCatchAll() {
  const server = createServer((socket) => {
    guardHits.push(`connection to the AI catch-all from port ${socket.remotePort}`);
    socket.destroy();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  closers.add(() => new Promise((r) => server.close(() => r(undefined))));
  const addr = server.address();
  return typeof addr === 'object' && addr ? addr.port : 0;
}

// ---------------------------------------------------------------------------------------------------------------------
// The lab (as clips.mjs).

/** @returns {Promise<{ base: string, cases: LabCase[] }>} */
export async function hostedLab() {
  const res = await fetch(`${HOSTED_LAB}/lab/cases.json`);
  if (!res.ok) throw new Error(`${HOSTED_LAB}/lab/cases.json: ${res.status}`);
  const index = await res.json();
  if (index?.format !== 1) throw new Error(`${HOSTED_LAB}/lab/cases.json: format ${index?.format} is not supported`);
  log(`hosted lab v${index.labVersion}, ${index.cases.length} cases`);
  return { base: HOSTED_LAB, cases: index.cases };
}

/** @returns {Promise<{ base: string, cases: LabCase[] }>} */
export async function localLab() {
  const { prepareLab } = await import(pathToFileURL(join(EXT, 'e2e', 'lab-prepare.mjs')).href);
  const { dir, index } = prepareLab();
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const state = mkdtempSync(join(tmpdir(), `stubstage-${prefix}-lab-`));
  tmpDirs.add(state);
  const server = spawn('pnpm', ['exec', 'wrangler', 'dev', '--ip', '127.0.0.1', '--port', String(port), '--persist-to', state], {
    cwd: dir,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' },
  });
  children.add(server);
  // A watchdog holds a pipe from this process; it closes however this process ends (even SIGKILL), then stops the group.
  const watchdog = spawn('sh', ['-c', `cat >/dev/null; kill -TERM -${server.pid} 2>/dev/null; sleep 5; kill -KILL -${server.pid} 2>/dev/null`], { detached: true, stdio: ['pipe', 'ignore', 'ignore'] });
  watchdog.unref();
  closers.add(async () => watchdog.kill('SIGKILL'));
  let out = '';
  server.stdout?.on('data', (d) => (out = (out + d).slice(-4000)));
  server.stderr?.on('data', (d) => (out = (out + d).slice(-4000)));
  const deadline = Date.now() + 60_000;
  for (;;) {
    if (server.exitCode !== null) throw new Error(`the lab server stopped at start:\n${out}`);
    try {
      if ((await fetch(`${base}/api/lab/health`)).status === 200) break;
    } catch {
      // not up yet
    }
    if (Date.now() > deadline) throw new Error(`the lab server did not answer ${base}/api/lab/health within 60 s:\n${out}`);
    await sleep(250);
  }
  log(`local lab at ${base}`);
  return { base, cases: index.cases };
}

// ---------------------------------------------------------------------------------------------------------------------
// Texts: the captions and the extension's own language file.

/**
 * The extension's texts of a language, to find UI by what a person reads there. A key that is not there is an error (no
 * fallback to English).
 * @param {string} lang
 */
export function names(lang) {
  const flat = flatten(JSON.parse(readFileSync(join(EXT, 'shared', 'text', 'locales', `${lang}.json`), 'utf8')));
  /** @param {string} key */
  const msg = (key) => {
    const m = flat[key];
    if (typeof m !== 'string') throw new Error(`${lang}.json has no text "${key}"`);
    return m;
  };
  return {
    /** The whole text a message renders to, as a pattern. @param {string} key @param {Record<string, string | number>} [vars] */
    rx: (key, vars) => messageRegExp(msg(key), vars),
    /** Only the start of it. @param {string} key */
    start: (key) => messageRegExp(msg(key), {}, { prefix: true }),
    /** @param {string} key */
    plain: (key) => msg(key),
  };
}

/**
 * @typedef {{
 *   context: import('@playwright/test').BrowserContext,
 *   worker: import('@playwright/test').Worker,
 *   page: import('@playwright/test').Page,
 *   panel: import('@playwright/test').Page,
 *   frames: string,
 *   layout: Layout,
 *   casePath: string,
 * }} Stage
 */

/**
 * A fresh browser with the extension set to `lang`, site access for the lab, the lab case page and the real side panel,
 * sized and scaled as `layout` says (the promo: 880 x 720 and 400 x 720 at 1.5 device pixels).
 * @param {{ build: 'prod' | 'e2e', lang: string, base: string, rules: string, aiHosts: string[], casePath: string, layout?: Layout }} o
 *   `rules` is --host-resolver-rules
 * @returns {Promise<Stage>}
 */
export async function openStage({ build, lang, base, rules, aiHosts, casePath, layout = PROMO_LAYOUT }) {
  const ext = BUILDS[build];
  const profile = mkdtempSync(join(tmpdir(), `stubstage-${prefix}-profile-`));
  tmpDirs.add(profile);
  const frames = mkdtempSync(join(tmpdir(), `stubstage-${prefix}-frames-`));
  tmpDirs.add(frames);
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    viewport: null,
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
    colorScheme: 'light',
    locale: 'en-GB',
    timezoneId: 'Europe/London',
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--window-size=1400,900', '--remote-debugging-port=0', '--hide-scrollbars', `--host-resolver-rules=${rules}`],
  });
  closers.add(() => context.close());
  const guard = (/** @type {import('@playwright/test').Request} */ r) => {
    if (isAiRequest(r.url(), aiHosts)) guardHits.push(`${r.method()} ${r.url()}`);
  };
  context.on('request', guard);
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const id = new URL(worker.url()).host;
  // The language is set before the panel opens (AC-3).
  await worker.evaluate((l) => chrome.storage.local.set({ 'stubstage:lang': l }), lang);
  const origin = `${new URL(base).protocol}//${new URL(base).hostname}/*`;
  const tools = await context.newPage();
  await tools.goto('chrome://extensions/');
  await tools.evaluate(([i, o]) => /** @type {any} */ (globalThis).chrome.developerPrivate.addHostPermission(i, o), [id, origin]);
  await tools.goto(`chrome-extension://${id}/popup.html`);
  const granted = await Promise.race([tools.evaluate((o) => chrome.permissions.request({ origins: [o] }), origin), sleep(10_000).then(() => 'timeout')]);
  if (granted !== true) throw new Error(`site access for ${origin} was not granted (${granted})`);

  const page = context.pages().find((p) => p !== tools) ?? (await context.newPage());
  await page.setViewportSize({ width: layout.page.w, height: layout.page.h });
  await page.goto(`${base}${casePath}/`);
  await page.waitForFunction(() => document.querySelectorAll('astro-island[ssr]').length === 0);
  await page.bringToFront();
  const windowId = await worker.evaluate(async () => (await chrome.tabs.query({ active: true }))[0]?.windowId);
  const opened = await tools.evaluate((w) => chrome.sidePanel.open({ windowId: /** @type {number} */ (w) }).then(() => 'ok', (e) => String(e)), windowId);
  if (opened !== 'ok') throw new Error(`sidePanel.open: ${opened}`);
  await tools.close();
  await page.bringToFront();

  const port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0];
  const cdp = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  closers.add(() => cdp.close());
  /** @type {import('@playwright/test').Page | undefined} */
  let panel;
  for (let i = 0; i < 40 && !panel; i++) {
    panel = cdp.contexts().flatMap((c) => c.pages()).find((p) => p.url().endsWith('/sidepanel.html'));
    if (!panel) await sleep(250);
  }
  if (!panel) throw new Error('the side panel did not open');
  for (const c of cdp.contexts()) c.on('request', guard);
  // AC-3: the panel is in the language of this run, or this language is aborted.
  let htmlLang = '';
  for (let i = 0; i < 40 && htmlLang !== lang; i++) {
    htmlLang = await panel.evaluate(() => document.documentElement.lang).catch(() => '');
    if (htmlLang !== lang) await sleep(250);
  }
  if (htmlLang !== lang) throw new Error(`the side panel is in "${htmlLang}", not "${lang}"`);
  const host = new URL(base).host;
  await panel.getByText(host.replace(/:\d+$/, ''), { exact: false }).first().waitFor();
  await panel.getByRole('switch').waitFor();
  if ((await panel.getByRole('switch').getAttribute('aria-checked')) !== 'true') throw new Error(`Stubstage is not on for ${host} in the panel`);
  /** @param {import('@playwright/test').Page} p @param {{ w: number, h: number }} size */
  const sized = async (p, size) => {
    const s = await p.context().newCDPSession(p);
    await s.send('Emulation.setDeviceMetricsOverride', { width: size.w, height: size.h, deviceScaleFactor: layout.scale, mobile: false, screenWidth: size.w, screenHeight: size.h });
    return s;
  };
  await sized(page, layout.page);
  await sized(panel, layout.panel);
  await sleep(300);
  return { context, worker, page, panel, frames, layout, casePath };
}

const COMPACT = '[data-lab-requests] td:nth-child(2){max-width:70px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;word-break:normal} [data-lab-requests] td,[data-lab-requests] th{padding-top:2px!important;padding-bottom:2px!important}';

/** The lab table wraps the long URL into tall rows (one row fits in the short's window): shorten the URL cell. Display only; lost on navigation. @param {import('@playwright/test').Page} page */
export const compactTable = (page) => page.addStyleTag({ content: COMPACT });

/** @param {import('@playwright/test').Page} page @param {number} [top] */
export async function toLive(page, top = 330) {
  await page.evaluate((t) => {
    const h = document.getElementById('live');
    if (!h) throw new Error('no Live section');
    window.scrollTo(0, h.getBoundingClientRect().top + window.scrollY - t);
  }, top);
  await sleep(300);
}

/** Runs the lab case and waits for its verdict. @param {import('@playwright/test').Page} page */
export async function runCase(page) {
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await page.locator('[data-lab-result]').and(page.locator(':is([data-lab-result="pass"], [data-lab-result="fail"], [data-lab-result="error"])')).waitFor({ timeout: 30_000 });
  return page.locator('[data-lab-result]').getAttribute('data-lab-result');
}

/**
 * Captures the page and the panel at the same time while `act` runs.
 * @param {Stage} stage
 * @param {string} tag  file name prefix of the frames
 * @param {() => Promise<void>} act
 */
export async function capture(stage, tag, act) {
  /** @param {'page' | 'panel'} name */
  const start = async (name) => {
    const p = name === 'page' ? stage.page : stage.panel;
    const s = await p.context().newCDPSession(p);
    const { w: width, h: height } = name === 'page' ? stage.layout.page : stage.layout.panel;
    const scale = stage.layout.scale;
    await s.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false, screenWidth: width, screenHeight: height });
    /** @type {{ file: string, ts: number }[]} */
    const frames = [];
    let n = 0;
    s.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
      const file = join(stage.frames, `${tag}-${name}-${String(n++).padStart(5, '0')}.jpg`);
      writeFileSync(file, Buffer.from(data, 'base64'));
      frames.push({ file, ts: metadata.timestamp ?? Date.now() / 1000 });
      void s.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    });
    await s.send('Page.startScreencast', { format: 'jpeg', quality: 95, everyNthFrame: 1, maxWidth: width * scale, maxHeight: height * scale });
    return { frames, stop: () => s.send('Page.stopScreencast').catch(() => {}) };
  };
  const page = await start('page');
  const panel = await start('panel');
  for (let i = 0; i < 100 && (!page.frames.length || !panel.frames.length); i++) await sleep(50);
  if (!page.frames.length || !panel.frames.length) throw new Error('the screencast sent no frame');
  const t0 = Date.now() / 1000;
  await act();
  const t1 = Date.now() / 1000;
  await sleep(200);
  await Promise.all([page.stop(), panel.stop()]);
  return { page: page.frames, panel: panel.frames, t0, t1 };
}
