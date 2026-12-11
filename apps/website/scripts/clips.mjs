// Not type-checked: Playwright comes from the extension workspace (as in footer-check.mjs) and the browser-side callbacks
// use extension APIs. The pure parts live in clips-lib.mjs, which is checked and unit-tested.
// `pnpm clips [--local] [slug...]` (gh-37b): records the landing page clips of the real extension on the Stubstage Lab,
// then writes apps/website/public/clips/<slug>.{webm,mp4,webp} and src/data/clips.json. Dev only: never run in CI.
//
// - The five feature clips load the production build (.output/chrome-mv3). The AI clip loads the test build
//   (.output/chrome-mv3-e2e) with its scripted Ollama fake (`testAiScript`); no key is entered.
// - Each clip runs in a fresh headless Chromium. Site access for the lab is granted with Chrome's developer API and a
//   permission request (D-15), the real side panel is opened with `sidePanel.open`, and the page (880 px) and the
//   panel (400 px) are captured with CDP screencasts at the same time, then placed side by side by ffmpeg.
// - Guard: the AI provider hosts (from the built manifest) and Ollama's address are mapped to a local catch-all. Any
//   connection to it, or any page request to those hosts, aborts the run with a non-zero exit.
// - Hosted lab by default (https://lab.stubstage.com); `--local` prepares the pinned lab (lab-prepare.mjs) and runs it
//   with `wrangler dev`. Every Chromium, ffmpeg and wrangler process started here is stopped at the end, also on failure
//   and on Ctrl+C.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  aiHostsOf,
  buildManifest,
  CLIPS,
  concatList,
  ffmpegCheck,
  HEIGHT,
  HOSTED_LAB,
  isAiRequest,
  manifestProblems,
  masterArgs,
  MAX_S,
  MIN_S,
  mp4Args,
  PAGE_W,
  PANEL_W,
  parseArgs,
  POSTER_BUDGET,
  posterArgs,
  resolverRules,
  VIDEO_BUDGET,
  webmArgs,
} from './clips-lib.mjs';

/** @typedef {import('./clips-lib.mjs').Clip} Clip */
/** @typedef {{ id: string, section: string, path: string, mockFile: string }} LabCase */

const WEB = fileURLToPath(new URL('..', import.meta.url));
const EXT = fileURLToPath(new URL('../../extension/', import.meta.url));
const OUT = join(WEB, 'public', 'clips');
const MANIFEST = join(WEB, 'src', 'data', 'clips.json');
const BUILDS = { prod: join(EXT, '.output', 'chrome-mv3'), e2e: join(EXT, '.output', 'chrome-mv3-e2e') };
const requireExt = createRequire(join(EXT, 'package.json'));
/** @type {typeof import('@playwright/test')} */
const { chromium } = requireExt('@playwright/test');
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
const log = (/** @type {string} */ line) => console.log(`clips: ${line}`);

// ---------------------------------------------------------------------------------------------------------------------
// Everything started here, so it can be stopped on any exit.

/** @type {Set<import('node:child_process').ChildProcess>} */
const children = new Set();
/** @type {Set<() => Promise<unknown>>} */
const closers = new Set();
/** @type {Set<string>} */
const tmpDirs = new Set();

/** Stops child process groups now (sync: also works from an `exit` handler). */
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

async function cleanup() {
  for (const close of [...closers].reverse()) await Promise.race([close().catch(() => {}), sleep(10_000)]);
  closers.clear();
  killChildren('SIGTERM');
  await sleep(children.size ? 1500 : 0);
  killChildren('SIGKILL');
  for (const d of tmpDirs) rmSync(d, { recursive: true, force: true });
  tmpDirs.clear();
}

let stopping = false;
process.once('exit', () => killChildren('SIGKILL'));
for (const sig of /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP'])) {
  process.on(sig, () => {
    if (stopping) return;
    stopping = true;
    console.error(`clips: ${sig}, stopping`);
    void cleanup().finally(() => process.exit(130));
  });
}

/**
 * Runs a command in its own process group, tracked so it is stopped on exit. Resolves with its output, rejects on failure.
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ cwd?: string, quiet?: boolean }} [o]
 */
function run(cmd, args, o = {}) {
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

const ffmpeg = (/** @type {string[]} */ args) => run(FFMPEG, args, { quiet: true });

/** @returns {Promise<number>} */
function freePort() {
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
// The AI guard.

/** @type {string[]} */
const guardHits = [];
function guardCheck() {
  if (guardHits.length) throw new Error(`a request reached a real AI provider host, run aborted: ${guardHits.join('; ')}`);
}

/** The catch-all for AI hosts: every connection is a hit, and is closed at once. */
async function startCatchAll() {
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
// The lab.

/**
 * The hosted lab's case index (the same file the local lab builds, lab/cases.json).
 * @returns {Promise<{ base: string, cases: LabCase[] }>}
 */
async function hostedLab() {
  const res = await fetch(`${HOSTED_LAB}/lab/cases.json`);
  if (!res.ok) throw new Error(`${HOSTED_LAB}/lab/cases.json: ${res.status}`);
  const index = await res.json();
  if (index?.format !== 1) throw new Error(`${HOSTED_LAB}/lab/cases.json: format ${index?.format} is not supported`);
  log(`hosted lab v${index.labVersion}, ${index.cases.length} cases`);
  return { base: HOSTED_LAB, cases: index.cases };
}

/**
 * The pinned lab, prepared as `pnpm test:e2e` does, run with `wrangler dev` on a free port (as e2e/lab.spec.ts).
 * @returns {Promise<{ base: string, cases: LabCase[] }>}
 */
async function localLab() {
  const { prepareLab } = await import(pathToFileURL(join(EXT, 'e2e', 'lab-prepare.mjs')).href);
  const { dir, index } = prepareLab();
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const state = mkdtempSync(join(tmpdir(), 'stubstage-clips-lab-'));
  tmpDirs.add(state);
  const server = spawn('pnpm', ['exec', 'wrangler', 'dev', '--ip', '127.0.0.1', '--port', String(port), '--persist-to', state], {
    cwd: dir,
    detached: true, // its own process group, so the stop reaches workerd too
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

/** @param {LabCase[]} cases @param {string} path */
function caseAt(cases, path) {
  const c = cases.find((x) => `/cases/${x.section}/${x.id}` === path.replace(/\/$/, ''));
  if (!c) throw new Error(`the lab has no case at ${path}`);
  return c;
}

// ---------------------------------------------------------------------------------------------------------------------
// One browser per clip.

/**
 * @typedef {{
 *   context: import('@playwright/test').BrowserContext,
 *   worker: import('@playwright/test').Worker,
 *   page: import('@playwright/test').Page,
 *   panel: import('@playwright/test').Page,
 *   frames: string,
 *   pageCdp: import('@playwright/test').CDPSession,
 *   panelCdp: import('@playwright/test').CDPSession,
 * }} Stage
 */

/**
 * A fresh browser with the extension, site access for the lab, the lab page at 880 x 720 and the real side panel at
 * 400 x 720.
 * @param {Clip} clip
 * @param {string} base
 * @param {string} rules  --host-resolver-rules
 * @param {string[]} aiHosts
 * @returns {Promise<Stage>}
 */
async function openStage(clip, base, rules, aiHosts) {
  const ext = BUILDS[clip.build];
  const profile = mkdtempSync(join(tmpdir(), 'stubstage-clips-profile-'));
  tmpDirs.add(profile);
  const frames = mkdtempSync(join(tmpdir(), 'stubstage-clips-frames-'));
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
    args: [
      `--disable-extensions-except=${ext}`,
      `--load-extension=${ext}`,
      '--window-size=1400,900',
      '--remote-debugging-port=0',
      '--hide-scrollbars',
      `--host-resolver-rules=${rules}`,
    ],
  });
  closers.add(() => context.close());
  const guard = (/** @type {import('@playwright/test').Request} */ r) => {
    if (isAiRequest(r.url(), aiHosts)) guardHits.push(`${r.method()} ${r.url()}`);
  };
  context.on('request', guard);
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const id = new URL(worker.url()).host;
  // Site access for the lab: Chrome's developer API marks the site as granted by the person, then the extension's own
  // permission request (the one its "Turn on" button makes) goes through without Chrome's question (D-15).
  const origin = `${new URL(base).protocol}//${new URL(base).hostname}/*`;
  const tools = await context.newPage();
  await tools.goto('chrome://extensions/');
  await tools.evaluate(([i, o]) => /** @type {any} */ (globalThis).chrome.developerPrivate.addHostPermission(i, o), [id, origin]);
  await tools.goto(`chrome-extension://${id}/popup.html`);
  const granted = await Promise.race([tools.evaluate((o) => chrome.permissions.request({ origins: [o] }), origin), sleep(10_000).then(() => 'timeout')]);
  if (granted !== true) throw new Error(`site access for ${origin} was not granted (${granted})`);

  const page = context.pages().find((p) => p !== tools) ?? (await context.newPage());
  await page.setViewportSize({ width: PAGE_W, height: HEIGHT });
  await page.goto(`${base}${clip.path}/`);
  await page.waitForFunction(() => document.querySelectorAll('astro-island[ssr]').length === 0);
  await page.bringToFront();
  const windowId = await worker.evaluate(async () => (await chrome.tabs.query({ active: true }))[0]?.windowId);
  const opened = await tools.evaluate((w) => chrome.sidePanel.open({ windowId: /** @type {number} */ (w) }).then(() => 'ok', (e) => String(e)), windowId);
  if (opened !== 'ok') throw new Error(`sidePanel.open: ${opened}`);
  await tools.close();
  await page.bringToFront();

  // Playwright does not list the side panel of a launched browser; a second connection over CDP does.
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
  const host = new URL(base).host;
  await panel.getByText(host.replace(/:\d+$/, ''), { exact: false }).first().waitFor();
  await panel.getByRole('switch').waitFor();
  if ((await panel.getByRole('switch').getAttribute('aria-checked')) !== 'true') throw new Error(`Stubstage is not on for ${host} in the panel`);
  // The capture sizes: 880 x 720 page, 400 x 720 panel. Opening the panel resized the tab, and the real panel is
  // narrower, so both are set on the CDP sessions that capture (they keep them while attached).
  /** @param {import('@playwright/test').Page} p @param {number} width */
  const sized = async (p, width) => {
    const s = await p.context().newCDPSession(p);
    await s.send('Emulation.setDeviceMetricsOverride', { width, height: HEIGHT, deviceScaleFactor: 1, mobile: false, screenWidth: width, screenHeight: HEIGHT });
    return s;
  };
  const pageCdp = await sized(page, PAGE_W);
  const panelCdp = await sized(panel, PANEL_W);
  await sleep(300);
  return { context, worker, page, panel, frames, pageCdp, panelCdp };
}

/** Scrolls the lab page so the Live section (Run and the request table) sits `top` px below the window top. */
async function toLive(/** @type {import('@playwright/test').Page} */ page, top = 76) {
  await page.evaluate((t) => {
    const h = document.getElementById('live');
    if (!h) throw new Error('no Live section');
    window.scrollTo(0, h.getBoundingClientRect().top + window.scrollY - t);
  }, top);
  await sleep(300);
}

/** Scrolls a page smoothly by `dy` px and waits for it to settle. */
async function scrollBy(/** @type {import('@playwright/test').Page} */ page, /** @type {number} */ dy) {
  await page.evaluate((y) => window.scrollBy({ top: y, behavior: 'smooth' }), dy);
  await sleep(700);
}

/** The Log tab, filtered by typing, scrolled so the request rows show. */
async function showLog(/** @type {import('@playwright/test').Page} */ panel, /** @type {string} */ filter) {
  await panel.getByRole('tab', { name: 'Log' }).click();
  await sleep(400);
  await panel.getByLabel('Filter', { exact: true }).pressSequentially(filter, { delay: 60 });
  await sleep(300);
  await panel.evaluate(() => {
    const list = document.querySelector('ul.log');
    if (list) window.scrollTo({ top: list.getBoundingClientRect().top + window.scrollY - 120, behavior: 'smooth' });
  });
  await sleep(700);
}

/** Runs the lab case and waits for its verdict. */
async function runCase(/** @type {import('@playwright/test').Page} */ page) {
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await page.locator('[data-lab-result]').and(page.locator(':is([data-lab-result="pass"], [data-lab-result="fail"], [data-lab-result="error"])')).waitFor({ timeout: 30_000 });
  return page.locator('[data-lab-result]').getAttribute('data-lab-result');
}

/**
 * Imports a file in the panel's Import tab as a person does: choose the file, then confirm.
 * @param {import('@playwright/test').Page} panel
 * @param {string} name
 * @param {string} text
 * @param {number} [pause]  ms to show the preview before confirming
 */
async function importFile(panel, name, text, pause = 0) {
  await panel.getByRole('tab', { name: 'Import' }).click();
  await panel.getByLabel('Import a file (.har, .json, .yaml, .yml)').setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(text) });
  const confirm = panel.getByRole('button', { name: /^Confirm import/ });
  await confirm.waitFor();
  await sleep(pause);
  await confirm.click();
  await panel.getByRole('status').filter({ hasText: /Imported|Added|Created/ }).first().waitFor();
}

/**
 * Captures the page and the panel at the same time while `act` runs, then returns the frame lists.
 * @param {Stage} stage
 * @param {() => Promise<void>} act
 */
async function capture(stage, act) {
  /** @param {string} name */
  const start = async (name) => {
    const p = name === 'page' ? stage.page : stage.panel;
    const s = await p.context().newCDPSession(p);
    const width = name === 'page' ? PAGE_W : PANEL_W;
    await s.send('Emulation.setDeviceMetricsOverride', { width, height: HEIGHT, deviceScaleFactor: 1, mobile: false, screenWidth: width, screenHeight: HEIGHT });
    /** @type {{ file: string, ts: number }[]} */
    const frames = [];
    let n = 0;
    s.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
      const file = join(stage.frames, `${name}-${String(n++).padStart(5, '0')}.jpg`);
      writeFileSync(file, Buffer.from(data, 'base64'));
      frames.push({ file, ts: metadata.timestamp ?? Date.now() / 1000 });
      if (process.env.CLIPS_DEBUG) console.log(name, metadata.deviceWidth, metadata.deviceHeight, metadata.offsetTop, metadata.pageScaleFactor);
      void s.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    });
    await s.send('Page.startScreencast', { format: 'jpeg', quality: 95, everyNthFrame: 1 });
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

// ---------------------------------------------------------------------------------------------------------------------
// The clips. Each `setup` runs before the capture, `act` is what the clip shows.

/** @type {Record<string, { setup?: (s: Stage, lab: LabCtx) => Promise<void>, act: (s: Stage, lab: LabCtx) => Promise<void> }>} */
const FLOWS = {
  // A mock file is imported; three polls get pending, pending, then done.
  sequences: {
    setup: async ({ page, panel }) => {
      await toLive(page);
      await panel.getByRole('tab', { name: 'Import' }).click();
    },
    act: async ({ page, panel }, lab) => {
      await sleep(700);
      await importFile(panel, `${lab.case.id}.stubstage.json`, lab.case.mockFile, 1100);
      await sleep(700);
      await runCase(page);
      await scrollBy(page, 470);
      await showLog(panel, '/api/echo');
      await sleep(2400);
    },
  },
  // Three chunks arrive, then the stream fails.
  streams: {
    setup: async ({ page, panel }, lab) => {
      await importFile(panel, `${lab.case.id}.stubstage.json`, lab.case.mockFile);
      await panel.getByRole('tab', { name: 'Mocks' }).click();
      await toLive(page);
    },
    act: async ({ page, panel }) => {
      await sleep(1000);
      await runCase(page);
      await scrollBy(page, 120);
      await showLog(panel, '/api/stream');
      await sleep(2800);
    },
  },
  // Recording, picking requests, saving them as mocks.
  record: {
    // The case expects a mock, so its checks fail on real traffic: they stay below the fold.
    setup: async ({ page }) => toLive(page, 330),
    act: async ({ page, panel }) => {
      await sleep(800);
      await panel.getByRole('button', { name: 'New mock' }).click();
      await sleep(600);
      await panel.getByRole('menuitem', { name: 'Record this page' }).click();
      await sleep(900);
      await runCase(page);
      await sleep(1100);
      await panel.getByRole('button', { name: 'Stop and pick', exact: true }).click();
      const picker = panel.getByRole('list', { name: 'Pick requests to mock' });
      await picker.waitFor();
      await sleep(1000);
      // Keep only the case's own request.
      await panel.getByRole('button', { name: 'Select none', exact: true }).click();
      await sleep(400);
      await picker.getByRole('listitem').filter({ hasText: '/api/sample/greeting' }).getByRole('checkbox').check();
      await sleep(900);
      await panel.getByRole('button', { name: /^Make 1 mock$/ }).click();
      await panel.getByRole('status').filter({ hasText: /^Created 1 mock/ }).waitFor();
      await sleep(2000);
    },
  },
  // An OpenAPI file is imported and a mock that does not fit is flagged.
  'api-checks': {
    setup: async ({ panel }) => {
      await importFile(panel, 'shop-mocks.stubstage.json', SHOP_MOCKS);
      await panel.getByRole('tab', { name: 'Mocks' }).click();
    },
    act: async ({ panel }, lab) => {
      await sleep(900);
      await panel.getByRole('tab', { name: 'Import' }).click();
      await sleep(500);
      await panel.getByLabel('Import a file (.har, .json, .yaml, .yml)').setInputFiles({ name: 'stubstage-lab-api.json', mimeType: 'application/json', buffer: Buffer.from(lab.openapi) });
      const keep = panel.getByRole('button', { name: 'Keep file for checks' });
      await panel.getByRole('checkbox', { name: 'Check my mocks against this file' }).waitFor();
      await sleep(1200);
      await panel.getByRole('button', { name: 'Select none', exact: true }).click();
      await sleep(500);
      await keep.click();
      await panel.getByRole('status').filter({ hasText: 'Mocks are now checked against' }).waitFor();
      await sleep(900);
      await panel.getByRole('tab', { name: 'Mocks' }).click();
      await panel.locator('.chip', { hasText: /^Doesn't match$/ }).first().waitFor();
      await sleep(3000);
    },
  },
  // The log names the mock and cue, then the real server.
  log: {
    setup: async ({ page, panel }, lab) => {
      await importFile(panel, `${lab.case.id}.stubstage.json`, lab.case.mockFile);
      await panel.getByRole('tab', { name: 'Mocks' }).click();
      await toLive(page);
    },
    act: async ({ page, panel }) => {
      await sleep(1000);
      await runCase(page);
      await scrollBy(page, 230);
      await showLog(panel, '/api/echo');
      await sleep(3000);
    },
  },
  // Scenarios come from the test build's scripted Ollama fake; no key, no provider (AC-2).
  ai: {
    setup: async ({ worker, panel }) => {
      const dir = join(EXT, 'shared', 'ai', 'fixtures', 'scenarios');
      const endpoints = JSON.parse(readFileSync(join(dir, 'endpoints.json'), 'utf8'));
      const fixture = JSON.parse(readFileSync(join(dir, 'users-default.json'), 'utf8'));
      /** @type {unknown[]} */
      const steps = fixture.replies.map((/** @type {any} */ r, /** @type {number} */ i) => ('error' in r && !('scenarios' in r) ? { error: r.error } : { reply: r, ...(i === 0 ? { waitMs: 1600 } : {}) }));
      const api = { name: 'orders-api.yaml', format: 'OpenAPI 3.1', updated: Date.now(), endpoints: [endpoints.users, endpoints.feed, endpoints.events], notLoaded: 0, marks: [], newly: [] };
      await worker.evaluate((items) => chrome.storage.local.set(items), {
        'stubstage:ai': { provider: 'ollama', models: { ollama: 'qwen3:30b-a3b' } },
        'stubstage:api': api,
        testAiScript: { steps },
      });
      await panel.getByRole('tab', { name: 'AI' }).click();
      await panel.getByRole('button', { name: 'Check what will be sent' }).waitFor();
    },
    act: async ({ panel }) => {
      await sleep(1000);
      await panel.getByRole('button', { name: 'Check what will be sent' }).click();
      const dialog = panel.getByRole('dialog', { name: 'Check what will be sent' });
      await dialog.waitFor();
      await sleep(1500);
      await dialog.getByRole('button', { name: 'Send to Ollama' }).click();
      await panel.getByRole('heading', { name: /^Writing \d+ scenarios$/ }).waitFor();
      await panel.getByRole('heading', { name: /^\d+ scenarios for GET / }).waitFor({ timeout: 20_000 });
      await sleep(3000);
    },
  },
};

/** @typedef {{ base: string, case: LabCase, openapi: string }} LabCtx */

/**
 * The API checks clip: a mock written for the lab's own API (GET /api/orders/{id}) whose body does not fit it (the
 * total is text, required fields are missing). No lab case mocks an endpoint the lab's OpenAPI file describes with a
 * URL the check can link (contains URLs are not checked), so the clip brings this one.
 */
const SHOP_MOCKS = JSON.stringify({
  version: 1,
  scenes: [],
  mocks: [
    {
      id: 'order-1042',
      name: 'Order 1042, shipped',
      enabled: true,
      match: { methods: ['GET'], url: { type: 'param', value: '/api/orders/:id' } },
      sequence: { pick: 'order', cues: [{ type: 'response', status: 200, json: { id: 1042, status: 'shipped', totalCents: '49.90' } }] },
    },
  ],
});

/**
 * Records one clip and writes its three files. Returns its length in seconds.
 * @param {Clip} clip
 * @param {{ base: string, cases: LabCase[] }} lab
 * @param {string} rules
 * @param {string[]} aiHosts
 * @param {string} work
 */
async function makeClip(clip, lab, rules, aiHosts, work) {
  const flow = FLOWS[clip.slug];
  if (!flow) throw new Error(`no flow for ${clip.slug}`);
  const labCtx = { base: lab.base, case: clip.path.startsWith('/cases/') ? caseAt(lab.cases, clip.path) : { id: '', section: '', path: clip.path, mockFile: '' }, openapi: clip.slug === 'api-checks' ? await (await fetch(`${lab.base}/api/openapi.json`)).text() : '' };
  const stage = await openStage(clip, lab.base, rules, aiHosts);
  /** @type {Awaited<ReturnType<typeof capture>>} */
  let shot;
  try {
    if (process.env.CLIPS_GUARD_SELFTEST) {
      // Dev check of the guard: the worker and the panel try Ollama and the AI hosts; the run must abort.
      const urls = ['http://localhost:11434/api/tags', 'http://127.0.0.1:11434/api/tags', ...aiHosts.map((h) => `https://${h}/`)];
      await stage.worker.evaluate((u) => Promise.all(u.map((x) => fetch(x).catch(() => null))), urls);
      await sleep(500);
      log(`guard self-test: ${guardHits.length} hit(s): ${guardHits.join('; ')}`);
    }
    await flow.setup?.(stage, labCtx);
    guardCheck();
    shot = await capture(stage, () => flow.act(stage, labCtx));
    guardCheck();
  } catch (e) {
    const dir = mkdtempSync(join(tmpdir(), `stubstage-clips-fail-${clip.slug}-`));
    await stage.page.screenshot({ path: join(dir, 'page.png') }).catch(() => {});
    await stage.panel.screenshot({ path: join(dir, 'panel.png') }).catch(() => {});
    throw new Error(`${clip.slug}: ${e instanceof Error ? e.message : String(e)}\n(screenshots of the failure: ${dir})`);
  }
  const seconds = Math.round((shot.t1 - shot.t0) * 10) / 10;
  if (seconds < MIN_S || seconds > MAX_S) throw new Error(`${clip.slug}: the clip is ${seconds} s, want ${MIN_S} to ${MAX_S}`);
  const pageList = join(stage.frames, 'page.ffconcat');
  const panelList = join(stage.frames, 'panel.ffconcat');
  writeFileSync(pageList, concatList(shot.page, shot.t0, shot.t1));
  writeFileSync(panelList, concatList(shot.panel, shot.t0, shot.t1));
  const master = join(work, `${clip.slug}.mkv`);
  await ffmpeg(masterArgs({ page: pageList, panel: panelList, seconds, out: master }));
  // The browser is not needed any more.
  await closeStage(stage);

  const trim = { start: 0, duration: seconds };
  const files = { webm: join(OUT, `${clip.slug}.webm`), mp4: join(OUT, `${clip.slug}.mp4`), webp: join(OUT, `${clip.slug}.webp`) };
  await ffmpeg(webmArgs(master, files.webm, trim));
  await ffmpeg(mp4Args(master, files.mp4, trim));
  const png = join(work, `${clip.slug}.png`);
  await ffmpeg(posterArgs(master, png, seconds * clip.poster));
  for (let quality = 0.8; ; quality -= 0.08) {
    writeFileSync(files.webp, await toWebp(png, quality));
    if (statSync(files.webp).size < POSTER_BUDGET || quality < 0.3) break;
  }
  for (const [kind, file] of Object.entries(files)) {
    const size = statSync(file).size;
    const budget = kind === 'webp' ? POSTER_BUDGET : VIDEO_BUDGET;
    if (size >= budget) throw new Error(`${clip.slug}.${kind} is ${size} bytes, budget ${budget}`);
  }
  log(`${clip.slug}: ${seconds} s, webm ${kb(files.webm)}, mp4 ${kb(files.mp4)}, webp ${kb(files.webp)}`);
  return seconds;
}
const kb = (/** @type {string} */ f) => `${Math.round(statSync(f).size / 1024)} KB`;

/** @type {Promise<import('@playwright/test').Browser> | undefined} */
let encoder;
/**
 * A PNG as lossy WebP, encoded by Chromium's canvas (libwebp). `quality` is 0 to 1.
 * @param {string} png
 * @param {number} quality
 */
async function toWebp(png, quality) {
  encoder ??= chromium.launch({ channel: 'chromium', headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false }).then((b) => (closers.add(() => b.close()), b));
  const page = await (await encoder).newPage();
  try {
    const b64 = await page.evaluate(
      async ([data, q]) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
        const blob = await canvas.convertToBlob({ type: 'image/webp', quality: /** @type {number} */ (q) });
        if (blob.type !== 'image/webp') throw new Error(`Chromium made ${blob.type}, not WebP`);
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return btoa(bin);
      },
      /** @type {const} */ ([readFileSync(png).toString('base64'), quality]),
    );
    return Buffer.from(b64, 'base64');
  } finally {
    await page.close();
  }
}

/** @param {Stage} stage */
async function closeStage(stage) {
  await stage.context.close().catch(() => {});
}

// ---------------------------------------------------------------------------------------------------------------------

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.ok) throw new Error(args.error);
  const ff = ffmpegCheck(spawnSync(FFMPEG, ['-version'], { encoding: 'utf8' }));
  if (!ff.ok) throw new Error(ff.error);
  log(`ffmpeg ${ff.major}, clips: ${args.slugs.join(', ')}, lab: ${args.local ? 'local (pinned)' : HOSTED_LAB}`);
  const clips = CLIPS.filter((c) => args.slugs.includes(c.slug));

  if (clips.some((c) => c.build === 'prod')) {
    log('building the production extension');
    await run('pnpm', ['exec', 'wxt', 'build'], { cwd: EXT, quiet: true });
  }
  if (clips.some((c) => c.build === 'e2e')) {
    log('building the test extension (for the AI clip)');
    await run('pnpm', ['exec', 'wxt', 'build', '--mode', 'e2e'], { cwd: EXT, quiet: true });
  }
  const aiHosts = aiHostsOf(JSON.parse(readFileSync(join(BUILDS.prod, 'manifest.json'), 'utf8')));
  if (!aiHosts.length) throw new Error('no AI provider hosts in the built manifest');
  const rules = resolverRules(aiHosts, await startCatchAll());
  const lab = args.local ? await localLab() : await hostedLab();

  const work = mkdtempSync(join(tmpdir(), 'stubstage-clips-work-'));
  tmpDirs.add(work);
  mkdirSync(OUT, { recursive: true });
  /** @type {Map<string, number>} */
  const made = new Map();
  for (const clip of clips) {
    log(`recording ${clip.slug} (${clip.build === 'prod' ? 'production' : 'test'} build) on ${lab.base}${clip.path}`);
    made.set(clip.slug, await makeClip(clip, lab, rules, aiHosts, work));
    guardCheck();
  }
  const manifest = buildManifest(JSON.parse(readFileSync(MANIFEST, 'utf8')), made);
  const line = (/** @type {Record<string, unknown>} */ e) => `  { ${Object.entries(e).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(', ')} }`;
  writeFileSync(MANIFEST, `[\n${manifest.map(line).join(',\n')}\n]\n`);
  const problems = manifestProblems(manifest);
  if (problems.length) throw new Error(`clips.json:\n  ${problems.join('\n  ')}`);
  log(`wrote ${clips.length} clip(s) to ${OUT} and ${MANIFEST}`);
}

let code = 0;
try {
  await main();
} catch (e) {
  console.error(`clips: ${e instanceof Error ? e.message : String(e)}`);
  code = 1;
} finally {
  await cleanup();
}
process.exit(stopping ? 130 : code);
