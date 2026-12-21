// Not type-checked: Playwright comes from the extension workspace (as in clips.mjs) and the browser-side callbacks use
// extension APIs. The pure parts live in promo-lib.mjs, which is checked and unit-tested.
// `pnpm promo [--local] [lang...]` (#170): records the promo video of the real extension on the Stubstage Lab, once per
// language (en, pl, de, es, ja), and writes apps/website/.promo/promo-<lang>.mp4 and promo-<lang>-thumb.png. Dev only:
// never run in CI.
//
// - One scripted storyboard (promo-lib.mjs SCENES, 45 s) is run per language. The extension's language is set before the
//   side panel opens (`stubstage:lang`), and the panel's <html lang> must match. The lab demo pages stay English.
// - Selectors use names from the extension's own language file (never English text), so they hold in every language.
// - Captions come from promo/captions/<lang>.json and are rendered as PNGs in Chromium (ffmpeg may lack drawtext), then
//   put under the browser area by ffmpeg. Every scene is padded or cut to its slot, so all languages cut at the same time.
// - Same stage as clips.mjs: the lab (hosted, or `--local` pinned), site access (D-15), the real side panel, CDP screencasts,
//   and the AI-host guard. The AI scene uses the test build's scripted Ollama fake; no key is entered.
// - Every Chromium, ffmpeg and wrangler process started here is stopped at the end, also on failure and on Ctrl+C. Files
//   are written under a temp name and renamed when every check passed.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { flatten } from '../../extension/scripts/i18n.mjs';
import { aiHostsOf, concatList, HOSTED_LAB, isAiRequest, resolverRules } from './clips-lib.mjs';
import {
  buildTimeline,
  captionProblems,
  cardSegmentArgs,
  ffmpegCheck,
  finalArgs,
  fitProblems,
  framePage,
  HEIGHT,
  INSTALL_URL,
  messageRegExp,
  outputNames,
  PAGE_W,
  PANEL_W,
  parseArgs,
  recordedSegmentArgs,
  SCALE,
  SCENES,
  SHOT_H,
  tempName,
  thumbArgs,
  thumbProblems,
  timelineDiffs,
  videoProblems,
  WIDTH,
} from './promo-lib.mjs';

/** @typedef {{ id: string, section: string, path: string, mockFile: string }} LabCase */

const WEB = fileURLToPath(new URL('..', import.meta.url));
const EXT = fileURLToPath(new URL('../../extension/', import.meta.url));
const OUT = join(WEB, '.promo');
const PROMO = join(WEB, 'scripts', 'promo');
const BUILDS = { prod: join(EXT, '.output', 'chrome-mv3'), e2e: join(EXT, '.output', 'chrome-mv3-e2e') };
const CASE_PATH = '/cases/basics/fetch-json';
const requireExt = createRequire(join(EXT, 'package.json'));
/** @type {typeof import('@playwright/test')} */
const { chromium } = requireExt('@playwright/test');
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
const log = (/** @type {string} */ line) => console.log(`promo: ${line}`);

// ---------------------------------------------------------------------------------------------------------------------
// Everything started here, so it can be stopped on any exit (the same as clips.mjs).

/** @type {Set<import('node:child_process').ChildProcess>} */
const children = new Set();
/** @type {Set<() => Promise<unknown>>} */
const closers = new Set();
/** @type {Set<string>} */
const tmpDirs = new Set();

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
    console.error(`promo: ${sig}, stopping`);
    void cleanup().finally(() => process.exit(130));
  });
}

/**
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
// The AI guard (as clips.mjs): any request to a real AI host or Ollama aborts the run.

/** @type {string[]} */
const guardHits = [];
function guardCheck() {
  if (guardHits.length) throw new Error(`a request reached a real AI provider host, run aborted: ${guardHits.join('; ')}`);
}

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
// The lab (as clips.mjs).

/** @returns {Promise<{ base: string, cases: LabCase[] }>} */
async function hostedLab() {
  const res = await fetch(`${HOSTED_LAB}/lab/cases.json`);
  if (!res.ok) throw new Error(`${HOSTED_LAB}/lab/cases.json: ${res.status}`);
  const index = await res.json();
  if (index?.format !== 1) throw new Error(`${HOSTED_LAB}/lab/cases.json: format ${index?.format} is not supported`);
  log(`hosted lab v${index.labVersion}, ${index.cases.length} cases`);
  return { base: HOSTED_LAB, cases: index.cases };
}

/** @returns {Promise<{ base: string, cases: LabCase[] }>} */
async function localLab() {
  const { prepareLab } = await import(pathToFileURL(join(EXT, 'e2e', 'lab-prepare.mjs')).href);
  const { dir, index } = prepareLab();
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const state = mkdtempSync(join(tmpdir(), 'stubstage-promo-lab-'));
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

/** @param {string} lang */
const captionFile = (lang) => JSON.parse(readFileSync(join(PROMO, 'captions', `${lang}.json`), 'utf8'));

/**
 * The extension's texts of a language, to find UI by what a person reads there. A key that is not there is an error (no
 * fallback to English).
 * @param {string} lang
 */
function names(lang) {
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

// ---------------------------------------------------------------------------------------------------------------------
// The frames: caption bands and cards, rendered in Chromium.

/**
 * Renders every caption of every language before anything is recorded: fails naming the key when one does not fit.
 * @param {string[]} langs
 * @param {string} work
 * @returns {Promise<Map<string, Map<string, string>>>}  lang -> scene id -> PNG (band for a recorded scene, full frame for a card)
 */
async function renderFrames(langs, work) {
  const en = captionFile('en');
  /** @type {string[]} */
  const problems = [...captionProblems(en, en, 'en')];
  for (const lang of langs) if (lang !== 'en') problems.push(...captionProblems(en, captionFile(lang), lang));
  if (problems.length) throw new Error(`captions:\n  ${problems.join('\n  ')}`);

  const browser = await chromium.launch({ channel: 'chromium', headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
  closers.add(() => browser.close());
  const fonts = ['figtree', 'rubik'].map((f) => pathToFileURL(join(WEB, 'node_modules', '@fontsource', f, '700.css')).href);
  const logo = readFileSync(join(WEB, 'public', 'favicon.svg'), 'utf8');
  /** @type {Map<string, Map<string, string>>} */
  const out = new Map();
  const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
  for (const lang of langs) {
    const file = captionFile(lang);
    /** @type {Map<string, string>} */
    const frames = new Map();
    for (const scene of SCENES) {
      const html = join(work, `frame-${lang}-${scene.id}.html`);
      const hero = scene.id === 'title' ? 'title' : scene.id === 'end' ? 'end' : undefined;
      writeFileSync(html, framePage({ lang, caption: file[scene.caption], hero, logo, fonts, url: INSTALL_URL, free: file['endFree'] }));
      await page.goto(pathToFileURL(html).href);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const m = await page.evaluate(() => {
        const cap = /** @type {HTMLElement} */ (document.getElementById('cap'));
        const band = /** @type {HTMLElement} */ (document.getElementById('band'));
        let fontPx = 56;
        let lines = 0;
        let clipped = false;
        for (const px of [56, 52, 48]) {
          cap.style.fontSize = `${px}px`;
          const lh = parseFloat(getComputedStyle(cap).lineHeight);
          lines = Math.round(cap.getBoundingClientRect().height / lh);
          clipped = cap.scrollWidth > cap.clientWidth + 1 || cap.getBoundingClientRect().height > band.clientHeight - 8;
          fontPx = px;
          if (lines <= 2 && !clipped) break;
        }
        const range = document.createRange();
        range.selectNodeContents(cap);
        const family = getComputedStyle(cap).fontFamily;
        const bitmap = (/** @type {string} */ ch) => {
          const c = document.createElement('canvas');
          c.width = c.height = 80;
          const x = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
          x.font = `700 56px ${family}`;
          x.textBaseline = 'top';
          x.fillText(ch, 4, 4);
          return x.getImageData(0, 0, 80, 80).data.join(',');
        };
        const notdef = bitmap('\u{10FFFE}');
        const blank = bitmap(' ');
        const text = cap.textContent ?? '';
        const missing = [...new Set([...text])].filter((ch) => ch.charCodeAt(0) > 127 && (bitmap(ch) === notdef || bitmap(ch) === blank));
        return { fontPx, lines, clipped, width: range.getBoundingClientRect().width, missing };
      });
      const fit = fitProblems(scene.caption, m);
      if (fit.length) throw new Error(`${lang}: ${fit.join('; ')}`);
      const png = join(work, `frame-${lang}-${scene.id}.png`);
      if (scene.kind === 'card') await page.screenshot({ path: png, clip: { x: 0, y: 0, width: WIDTH, height: HEIGHT } });
      else await page.locator('#band').screenshot({ path: png });
      frames.set(scene.id, png);
    }
    out.set(lang, frames);
  }
  await page.close();
  await browser.close();
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// One browser per build and language.

/**
 * @typedef {{
 *   context: import('@playwright/test').BrowserContext,
 *   worker: import('@playwright/test').Worker,
 *   page: import('@playwright/test').Page,
 *   panel: import('@playwright/test').Page,
 *   frames: string,
 * }} Stage
 */

/**
 * A fresh browser with the extension set to `lang`, site access for the lab, the lab case at 880 x 720 and the real side
 * panel at 400 x 720, both at 1.5 device pixels.
 * @param {'prod' | 'e2e'} build
 * @param {string} lang
 * @param {string} base
 * @param {string} rules  --host-resolver-rules
 * @param {string[]} aiHosts
 * @returns {Promise<Stage>}
 */
async function openStage(build, lang, base, rules, aiHosts) {
  const ext = BUILDS[build];
  const profile = mkdtempSync(join(tmpdir(), 'stubstage-promo-profile-'));
  tmpDirs.add(profile);
  const frames = mkdtempSync(join(tmpdir(), 'stubstage-promo-frames-'));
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
  await page.setViewportSize({ width: PAGE_W, height: SHOT_H });
  await page.goto(`${base}${CASE_PATH}/`);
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
  /** @param {import('@playwright/test').Page} p @param {number} width */
  const sized = async (p, width) => {
    const s = await p.context().newCDPSession(p);
    await s.send('Emulation.setDeviceMetricsOverride', { width, height: SHOT_H, deviceScaleFactor: SCALE, mobile: false, screenWidth: width, screenHeight: SHOT_H });
    return s;
  };
  await sized(page, PAGE_W);
  await sized(panel, PANEL_W);
  await sleep(300);
  return { context, worker, page, panel, frames };
}

/** @param {import('@playwright/test').Page} page @param {number} [top] */
async function toLive(page, top = 330) {
  await page.evaluate((t) => {
    const h = document.getElementById('live');
    if (!h) throw new Error('no Live section');
    window.scrollTo(0, h.getBoundingClientRect().top + window.scrollY - t);
  }, top);
  await sleep(300);
}

/** Runs the lab case and waits for its verdict. @param {import('@playwright/test').Page} page */
async function runCase(page) {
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
async function capture(stage, tag, act) {
  /** @param {'page' | 'panel'} name */
  const start = async (name) => {
    const p = name === 'page' ? stage.page : stage.panel;
    const s = await p.context().newCDPSession(p);
    const width = name === 'page' ? PAGE_W : PANEL_W;
    await s.send('Emulation.setDeviceMetricsOverride', { width, height: SHOT_H, deviceScaleFactor: SCALE, mobile: false, screenWidth: width, screenHeight: SHOT_H });
    /** @type {{ file: string, ts: number }[]} */
    const frames = [];
    let n = 0;
    s.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
      const file = join(stage.frames, `${tag}-${name}-${String(n++).padStart(5, '0')}.jpg`);
      writeFileSync(file, Buffer.from(data, 'base64'));
      frames.push({ file, ts: metadata.timestamp ?? Date.now() / 1000 });
      void s.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    });
    await s.send('Page.startScreencast', { format: 'jpeg', quality: 95, everyNthFrame: 1, maxWidth: width * SCALE, maxHeight: SHOT_H * SCALE });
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
// The scenes. `setup` runs before the capture, `act` is what the scene shows.

const DEMO_MOCKS = readFileSync(join(PROMO, 'demo-mocks.json'), 'utf8');
const SCENE_NAMES = { happy: 'Happy path', error: 'Server error' };

/**
 * @param {string} lang
 * @returns {Record<string, { setup?: (s: Stage) => Promise<void>, act: (s: Stage) => Promise<void> }>}
 */
function flowsFor(lang) {
  const t = names(lang);
  /** @param {import('@playwright/test').Page} panel @param {string} tab */
  const openTab = (panel, tab) => panel.getByRole('tab', { name: t.rx(`panel.tabs.${tab}`) }).click();
  return {
    // The page runs on real traffic: the lab route does not exist, so it fails.
    fail: {
      setup: async ({ page }) => toLive(page),
      act: async ({ page }) => {
        await sleep(1500);
        await runCase(page);
        await sleep(2400);
      },
    },
    // The demo mocks are imported, the mock is listed, the same page now passes.
    mock: {
      act: async ({ page, panel }) => {
        await sleep(500);
        await openTab(panel, 'Import');
        await panel.getByLabel(t.rx('importer.file')).setInputFiles({ name: 'promo-demo.stubstage.json', mimeType: 'application/json', buffer: Buffer.from(DEMO_MOCKS) });
        const confirm = panel.getByRole('button', { name: t.start('importer.confirm') });
        await confirm.waitFor();
        await sleep(900);
        await confirm.click();
        await panel.getByRole('status').filter({ hasText: t.rx('share.imported') }).first().waitFor();
        await sleep(400);
        await openTab(panel, 'Mocks');
        await sleep(1300);
        await runCase(page);
        await sleep(1800);
      },
    },
    // Another scene on: the same page gets another answer.
    switch: {
      act: async ({ page, panel }) => {
        await sleep(900);
        await panel.getByRole('checkbox', { name: t.rx('mocks.sceneOn', { name: SCENE_NAMES.happy }) }).click();
        await sleep(500);
        await panel.getByRole('checkbox', { name: t.rx('mocks.sceneOn', { name: SCENE_NAMES.error }) }).click();
        await sleep(1100);
        await runCase(page);
        await sleep(2500);
      },
    },
    // The log names who answered.
    log: {
      act: async ({ panel }) => {
        await sleep(600);
        await openTab(panel, 'Log');
        await sleep(400);
        await panel.getByLabel(t.rx('log.filter')).pressSequentially('/api/sample', { delay: 50 });
        await sleep(300);
        await panel.evaluate(() => {
          const list = document.querySelector('ul.log');
          if (list) window.scrollTo({ top: list.getBoundingClientRect().top + window.scrollY - 120, behavior: 'smooth' });
        });
        await sleep(3800);
      },
    },
    // Scenarios come from the test build's scripted Ollama fake; no key, no provider.
    ai: {
      setup: async ({ worker, panel }) => {
        const dir = join(EXT, 'shared', 'ai', 'fixtures', 'scenarios');
        const endpoints = JSON.parse(readFileSync(join(dir, 'endpoints.json'), 'utf8'));
        const fixture = JSON.parse(readFileSync(join(dir, 'users-default.json'), 'utf8'));
        /** @type {unknown[]} */
        const steps = fixture.replies.map((/** @type {any} */ r, /** @type {number} */ i) => ('error' in r && !('scenarios' in r) ? { error: r.error } : { reply: r, ...(i === 0 ? { waitMs: 900 } : {}) }));
        const api = { name: 'orders-api.yaml', format: 'OpenAPI 3.1', updated: Date.now(), endpoints: [endpoints.users, endpoints.feed, endpoints.events], notLoaded: 0, marks: [], newly: [] };
        await worker.evaluate((items) => chrome.storage.local.set(items), {
          'stubstage:ai': { provider: 'ollama', models: { ollama: 'qwen3:30b-a3b' } },
          'stubstage:api': api,
          testAiScript: { steps },
        });
        await openTab(panel, 'AI');
        await panel.getByRole('button', { name: t.rx('ai.previewTitle') }).waitFor();
      },
      act: async ({ panel }) => {
        await sleep(600);
        await panel.getByRole('button', { name: t.rx('ai.previewTitle') }).click();
        const dialog = panel.getByRole('dialog', { name: t.rx('ai.previewTitle') });
        await dialog.waitFor();
        await sleep(1200);
        await dialog.getByRole('button', { name: t.rx('ai.sendTo', { provider: t.plain('ai.providers.ollama') }) }).click();
        await panel.getByRole('heading', { name: t.rx('ai.gen.reviewScreen.title') }).waitFor({ timeout: 20_000 });
        await sleep(2400);
      },
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// One language.

/**
 * Records the scenes of one build and writes their segments.
 * @param {{ lang: string, build: 'prod' | 'e2e', ids: string[], lab: { base: string }, rules: string, aiHosts: string[], work: string, bands: Map<string, string>, timeline: ReturnType<typeof buildTimeline>, segments: Map<string, string> }} o
 */
async function recordBuild(o) {
  const flows = flowsFor(o.lang);
  const stage = await openStage(o.build, o.lang, o.lab.base, o.rules, o.aiHosts);
  let current = '';
  try {
    for (const id of o.ids) {
      current = id;
      const flow = flows[id];
      if (!flow) throw new Error(`no flow for ${id}`);
      log(`${o.lang}: recording ${id}`);
      await flow.setup?.(stage);
      guardCheck();
      const tag = `${o.lang}-${id}`;
      const segLen = o.timeline.scenes.find((s) => s.id === id)?.segLen ?? 0;
      const shot = await capture(stage, tag, async () => {
        const began = Date.now();
        await flow.act(stage);
        // Keep recording to the end of the slot (the live page, not a frozen frame); a longer act is cut by the timeline.
        await sleep(segLen * 1000 - (Date.now() - began));
      });
      guardCheck();
      const seconds = Math.round((shot.t1 - shot.t0) * 10) / 10;
      log(`${o.lang}: ${id} ${seconds} s recorded, slot ${segLen} s`);
      const pageList = join(stage.frames, `${tag}-page.ffconcat`);
      const panelList = join(stage.frames, `${tag}-panel.ffconcat`);
      writeFileSync(pageList, concatList(shot.page, shot.t0, shot.t1));
      writeFileSync(panelList, concatList(shot.panel, shot.t0, shot.t1));
      const out = join(o.work, `seg-${tag}.mkv`);
      await ffmpeg(recordedSegmentArgs({ page: pageList, panel: panelList, caption: o.bands.get(id) ?? '', segLen, out }));
      o.segments.set(id, out);
    }
  } catch (e) {
    const dir = mkdtempSync(join(tmpdir(), `stubstage-promo-fail-${o.lang}-${current}-`));
    await stage.page.screenshot({ path: join(dir, 'page.png') }).catch(() => {});
    await stage.panel.screenshot({ path: join(dir, 'panel.png') }).catch(() => {});
    throw new Error(`${o.lang}/${current}: ${e instanceof Error ? e.message : String(e)}\n(screenshots of the failure: ${dir})`);
  } finally {
    await stage.context.close().catch(() => {});
  }
}

/**
 * Makes the video and the thumbnail of one language. Both are written under a temp name, checked, then renamed.
 * @param {string} lang
 * @param {{ lab: { base: string }, rules: string, aiHosts: string[], work: string, frames: Map<string, string> }} c
 */
async function makeVideo(lang, c) {
  const timeline = buildTimeline(SCENES);
  /** @type {Map<string, string>} */
  const segments = new Map();
  for (const build of /** @type {const} */ (['prod', 'e2e'])) {
    const ids = SCENES.filter((s) => s.kind === 'rec' && s.build === build).map((s) => s.id);
    if (ids.length) await recordBuild({ lang, build, ids, lab: c.lab, rules: c.rules, aiHosts: c.aiHosts, work: c.work, bands: c.frames, timeline, segments });
  }
  for (const s of timeline.scenes.filter((x) => SCENES.find((y) => y.id === x.id)?.kind === 'card')) {
    const out = join(c.work, `seg-${lang}-${s.id}.mkv`);
    await ffmpeg(cardSegmentArgs({ frame: c.frames.get(s.id) ?? '', segLen: s.segLen, out }));
    segments.set(s.id, out);
  }
  mkdirSync(OUT, { recursive: true });
  const names = outputNames(lang);
  const finalVideo = join(OUT, names.video);
  const finalThumb = join(OUT, names.thumb);
  const partVideo = tempName(finalVideo);
  const partThumb = tempName(finalThumb);
  try {
    await ffmpeg(finalArgs({ segments: SCENES.map((s) => segments.get(s.id) ?? ''), timeline, out: partVideo }));
    await ffmpeg(thumbArgs(partVideo, partThumb));
    const probe = JSON.parse(await run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', '-f', 'mp4', partVideo], { quiet: true }));
    const problems = [...videoProblems(probe, readFileSync(partVideo)), ...thumbProblems(readFileSync(partThumb))];
    if (problems.length) throw new Error(`${lang}: the output is not right:\n  ${problems.join('\n  ')}`);
    renameSync(partVideo, finalVideo);
    renameSync(partThumb, finalThumb);
    return { lang, video: finalVideo, thumb: finalThumb, seconds: Number(probe.format.duration), timeline };
  } finally {
    rmSync(partVideo, { force: true });
    rmSync(partThumb, { force: true });
  }
}

// ---------------------------------------------------------------------------------------------------------------------

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.ok) {
    console.error(`promo: ${args.error}`);
    process.exitCode = 1;
    return;
  }
  const ff = ffmpegCheck(spawnSync(FFMPEG, ['-version'], { encoding: 'utf8' }));
  if (!ff.ok) throw new Error(ff.error);
  log(`ffmpeg ${ff.major}, languages: ${args.langs.join(', ')}, lab: ${args.local ? 'local (pinned)' : HOSTED_LAB}`);

  const work = mkdtempSync(join(tmpdir(), 'stubstage-promo-work-'));
  tmpDirs.add(work);
  // Captions first: a missing key or a caption that does not fit stops the run before any recording.
  const frames = await renderFrames(args.langs, work);
  log(`captions fit: ${args.langs.join(', ')}`);

  log('building the production extension');
  await run('pnpm', ['exec', 'wxt', 'build'], { cwd: EXT, quiet: true });
  log('building the test extension (for the AI scene)');
  await run('pnpm', ['exec', 'wxt', 'build', '--mode', 'e2e'], { cwd: EXT, quiet: true });
  const aiHosts = aiHostsOf(JSON.parse(readFileSync(join(BUILDS.prod, 'manifest.json'), 'utf8')));
  if (!aiHosts.length) throw new Error('no AI provider hosts in the built manifest');
  const rules = resolverRules(aiHosts, await startCatchAll());
  const lab = args.local ? await localLab() : await hostedLab();
  if (!lab.cases.some((c) => `/cases/${c.section}/${c.id}` === CASE_PATH)) throw new Error(`the lab has no case at ${CASE_PATH}`);

  /** @type {Awaited<ReturnType<typeof makeVideo>>[]} */
  const made = [];
  for (const lang of args.langs) {
    log(`making ${lang} on ${lab.base}${CASE_PATH}`);
    made.push(await makeVideo(lang, { lab, rules, aiHosts, work, frames: frames.get(lang) ?? new Map() }));
    guardCheck();
  }
  const diffs = timelineDiffs(Object.fromEntries(made.map((m) => [m.lang, m.timeline.scenes])));
  if (diffs.length) throw new Error(`the scene times differ:\n  ${diffs.join('\n  ')}`);
  for (const m of made) log(`${m.lang}: ${m.video} (${m.seconds.toFixed(2)} s, ${Math.round(statSync(m.video).size / 1024)} KB), ${m.thumb}`);
}

let code = 0;
try {
  await main();
} catch (e) {
  console.error(`promo: ${e instanceof Error ? e.message : String(e)}`);
  code = 1;
} finally {
  await cleanup();
}
process.exit(stopping ? 130 : code || process.exitCode || 0);
