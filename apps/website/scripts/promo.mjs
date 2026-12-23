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
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { aiHostsOf, concatList, HOSTED_LAB, resolverRules } from './clips-lib.mjs';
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
  outputNames,
  parseArgs,
  recordedSegmentArgs,
  SCENES,
  tempName,
  thumbArgs,
  thumbProblems,
  timelineDiffs,
  videoProblems,
  WIDTH,
} from './promo-lib.mjs';
import {
  BUILDS,
  capture,
  chromium,
  cleanup,
  closers,
  EXT,
  ffmpeg,
  FFMPEG,
  FFPROBE,
  guardCheck,
  hostedLab,
  isStopping,
  localLab,
  log,
  names,
  openStage,
  run,
  runCase,
  setPrefix,
  sleep,
  startCatchAll,
  tmpDirs,
  toLive,
  WEB,
} from './stage.mjs';

/** @typedef {import('./stage.mjs').Stage} Stage */

setPrefix('promo');
const PROMO = join(WEB, 'scripts', 'promo');
const OUT = join(WEB, '.promo');
const CASE_PATH = '/cases/basics/fetch-json';

// ---------------------------------------------------------------------------------------------------------------------
// Texts: the captions.

/** @param {string} lang */
const captionFile = (lang) => JSON.parse(readFileSync(join(PROMO, 'captions', `${lang}.json`), 'utf8'));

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
  const stage = await openStage({ build: o.build, lang: o.lang, base: o.lab.base, rules: o.rules, aiHosts: o.aiHosts, casePath: CASE_PATH });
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
process.exit(isStopping() ? 130 : code || process.exitCode || 0);
