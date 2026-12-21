// Not type-checked: Playwright comes from the extension workspace (as in promo.mjs) and the browser-side callbacks use
// extension APIs. The pure parts live in shorts-lib.mjs, the browser and process parts shared with `pnpm promo` in stage.mjs.
// `pnpm shorts [--local] [nn...] [lang...]` (#171): records vertical YouTube Shorts of the real extension on the Stubstage
// Lab, one per folder apps/website/scripts/shorts/<nn>-<slug>/, once per language (en, pl, de, es, ja), and writes
// apps/website/.promo/shorts/short-<nn>-<lang>.mp4, -cover.png and .txt (title, hashtags, install link). Dev only: never run
// in CI. How to add one: .ai/flow/171/short-howto.md.
//
// - Each short is a folder with short.mjs (scenes and flows) and captions/<lang>.json. Folders are found by their name; there
//   is no list to edit. Everything is checked before the first recording (shapes, lengths, captions, fit, safe zone).
// - The extension's language is set before the panel opens, and the panel's <html lang> must match. Selectors use names from
//   the extension's own language file, never English text.
// - Captions are rendered in Chromium as PNGs and put on top of the recording by ffmpeg (no drawtext).
// - One short failing does not stop the others: the run goes on, prints a summary and exits non-zero. Files are written under
//   a temp name and renamed when every check passed. Everything started here is stopped at the end, also on Ctrl+C.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { aiHostsOf, concatList, HOSTED_LAB, resolverRules } from './clips-lib.mjs';
import {
  allCaptionProblems,
  buildTimeline,
  cardSegmentArgs,
  coverArgs,
  coverProblems,
  discoveryProblems,
  ffmpegCheck,
  finalArgs,
  fitProblems,
  framePage,
  HEIGHT,
  INSTALL_URL,
  lengthOf,
  loadShorts,
  missingCasePaths,
  MAX_FONT_PX,
  MIN_FONT_PX,
  outputNames,
  parseArgs,
  recordedSegmentArgs,
  STAGE_LAYOUT,
  summary,
  tempName,
  TOP_H,
  uploadText,
  videoProblems,
  WIDTH,
} from './shorts-lib.mjs';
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
  compactTable,
  WEB,
} from './stage.mjs';

/** @typedef {import('./stage.mjs').Stage} Stage */
/** @typedef {import('./shorts-lib.mjs').Short} Short */
/** @typedef {import('./shorts-lib.mjs').Entry} Entry */

setPrefix('shorts');
const ROOT = join(WEB, 'scripts', 'shorts');
const OUT = join(WEB, '.promo', 'shorts');

// ---------------------------------------------------------------------------------------------------------------------
// The frames: the top band (brand strip and caption) and the end card, rendered in Chromium.

/**
 * Renders every caption of every short and language before anything is recorded: fails naming short, language and key when
 * one does not fit or leaves the safe zone.
 * @param {Entry[]} entries
 * @param {string[]} langs
 * @param {string} work
 * @returns {Promise<Map<string, string>>}  `<nn>/<lang>/<scene id>` -> PNG (top band for a recorded scene, full frame for the end card)
 */
async function renderFrames(entries, langs, work) {
  const browser = await chromium.launch({ channel: 'chromium', headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
  closers.add(() => browser.close());
  const fonts = ['figtree', 'rubik'].map((f) => pathToFileURL(join(WEB, 'node_modules', '@fontsource', f, '700.css')).href);
  const logo = readFileSync(join(WEB, 'public', 'favicon.svg'), 'utf8');
  /** @type {Map<string, string>} */
  const out = new Map();
  /** @type {string[]} */
  const problems = [];
  const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
  for (const { short, captions } of entries) {
    for (const lang of langs) {
      const file = /** @type {Record<string, any>} */ (captions[lang]);
      for (const scene of short.scenes) {
        const where = `short ${short.nn} ${lang} "${scene.caption}"`;
        const end = scene.kind === 'end';
        const html = join(work, `frame-${short.nn}-${lang}-${scene.id}.html`);
        writeFileSync(html, framePage({ lang, caption: file[scene.caption], end, logo, fonts, url: INSTALL_URL, free: file['endFree'] }));
        await page.goto(pathToFileURL(html).href);
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        const m = await page.evaluate(
          ([maxPx, minPx]) => {
            const cap = /** @type {HTMLElement} */ (document.getElementById('cap'));
            const band = /** @type {HTMLElement} */ (document.getElementById('band'));
            let fontPx = /** @type {number} */ (maxPx);
            let lines = 0;
            let clipped = false;
            for (let px = /** @type {number} */ (maxPx); px >= /** @type {number} */ (minPx); px -= 4) {
              cap.style.fontSize = `${px}px`;
              const lh = parseFloat(getComputedStyle(cap).lineHeight);
              lines = Math.round(cap.getBoundingClientRect().height / lh);
              clipped = cap.scrollWidth > cap.clientWidth + 1 || cap.getBoundingClientRect().height > band.clientHeight - 8;
              fontPx = px;
              if (lines <= 3 && !clipped) break;
            }
            const range = document.createRange();
            range.selectNodeContents(cap);
            const r = range.getBoundingClientRect();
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
            // The end card's URL: shrunk until it fits the safe width, then measured.
            const urlEl = document.getElementById('url');
            let url = null;
            if (urlEl) {
              const hero = /** @type {HTMLElement} */ (document.getElementById('hero'));
              let upx = 72;
              urlEl.style.fontSize = `${upx}px`;
              while (urlEl.scrollWidth > hero.clientWidth && upx > 40) urlEl.style.fontSize = `${(upx -= 2)}px`;
              const ur = urlEl.getBoundingClientRect();
              const hr = hero.getBoundingClientRect();
              const all = [hr.left, hr.top, hr.right, hr.bottom];
              url = { box: { x: ur.left, y: ur.top, w: ur.width, h: ur.height }, hero: { x: all[0], y: all[1], w: all[2] - all[0], h: all[3] - all[1] }, clipped: urlEl.scrollWidth > hero.clientWidth + 1 };
            }
            return { fontPx, lines, clipped, width: r.width, missing, box: { x: r.left, y: r.top, w: r.width, h: r.height }, url };
          },
          [MAX_FONT_PX, MIN_FONT_PX],
        );
        problems.push(...fitProblems(where, m));
        if (m.url) problems.push(...fitProblems(`${where} (the URL box)`, { lines: 1, fontPx: MIN_FONT_PX, clipped: m.url.clipped, width: m.url.box.w, missing: [], box: m.url.box }, { lines: false }));
        const png = join(work, `frame-${short.nn}-${lang}-${scene.id}.png`);
        if (end) await page.screenshot({ path: png, clip: { x: 0, y: 0, width: WIDTH, height: HEIGHT } });
        else await page.screenshot({ path: png, clip: { x: 0, y: 0, width: WIDTH, height: TOP_H } });
        out.set(`${short.nn}/${lang}/${scene.id}`, png);
      }
    }
  }
  await page.close();
  await browser.close();
  if (problems.length) throw new Error(`captions do not fit:\n  ${problems.join('\n  ')}`);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// The helpers a short's flows get (`ctx`).

/**
 * @param {{ lang: string, base: string, dir: string }} o
 */
function makeCtx({ lang, base, dir }) {
  const t = names(lang);
  return {
    lang,
    base,
    t,
    sleep,
    toLive,
    compactTable,
    runCase,
    /** Clicks a panel tab by its name in the extension's language. @param {import('@playwright/test').Page} panel @param {string} tab  Mocks, Log, Import, ... */
    openTab: (panel, tab) => panel.getByRole('tab', { name: t.rx(`panel.tabs.${tab}`) }).click(),
    /**
     * Scrolls the panel smoothly so `target` is near its top: the panel is a 250 px window. @param {import('@playwright/test').Locator} target @param {number} [offset]  CSS px from the top
     */
    panelTo: async (target, offset = 70) => {
      await target.evaluate((el, off) => window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - off, behavior: 'smooth' }), offset);
      await sleep(700);
    },
    /**
     * Scrolls the lab page smoothly so `target` is near its top (below the lab's sticky bar). @param {import('@playwright/test').Locator} target @param {number} [offset]  CSS px from the top
     */
    pageTo: async (target, offset = 62) => {
      await target.evaluate((el, off) => window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - off, behavior: 'smooth' }), offset);
      await sleep(700);
    },
    /** Opens another lab case on the same stage. @param {Stage} stage @param {string} path  /cases/<section>/<id> */
    gotoCase: async (stage, path) => {
      await stage.page.goto(`${base}${path}/`);
      await stage.page.waitForFunction(() => document.querySelectorAll('astro-island[ssr]').length === 0);
      await sleep(300);
    },
    /**
     * Imports a mock file of the short's folder through the panel's Import tab and waits for "imported".
     * @param {import('@playwright/test').Page} panel
     * @param {string} file  relative to the short's folder
     */
    importMocks: async (panel, file) => {
      await panel.getByRole('tab', { name: t.rx('panel.tabs.Import') }).click();
      await panel.getByLabel(t.rx('importer.file')).setInputFiles({ name: basename(file), mimeType: 'application/json', buffer: readFileSync(join(dir, file)) });
      const confirm = panel.getByRole('button', { name: t.start('importer.confirm') });
      await confirm.waitFor();
      await sleep(500);
      await confirm.click();
      await panel.getByRole('status').filter({ hasText: t.rx('share.imported') }).first().waitFor();
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// One short in one language.

/**
 * @param {{ entry: Entry, lang: string, lab: { base: string }, rules: string, aiHosts: string[], work: string, frames: Map<string, string> }} c
 */
async function makeShort({ entry, lang, lab, rules, aiHosts, work, frames }) {
  const { short, dir } = entry;
  const timeline = buildTimeline(short.scenes);
  const flows = short.flows(makeCtx({ lang, base: lab.base, dir }));
  /** @type {Map<string, string>} */
  const segments = new Map();
  log(`${short.nn}/${lang}: recording on ${lab.base}${short.casePath}`);
  const stage = await openStage({ build: short.build, lang, base: lab.base, rules, aiHosts, casePath: short.casePath, layout: STAGE_LAYOUT });
  let current = '';
  try {
    for (const scene of short.scenes.filter((s) => s.kind === 'rec')) {
      current = scene.id;
      const flow = flows[scene.id];
      if (!flow) throw new Error(`no flow for scene "${scene.id}"`);
      await flow.setup?.(stage);
      guardCheck();
      const tag = `${short.nn}-${lang}-${scene.id}`;
      const segLen = timeline.scenes.find((s) => s.id === scene.id)?.segLen ?? 0;
      const shot = await capture(stage, tag, async () => {
        const began = Date.now();
        await flow.act(stage);
        // Keep recording to the end of the slot (the live page, not a frozen frame); a longer act is cut by the timeline.
        await sleep(segLen * 1000 - (Date.now() - began));
      });
      guardCheck();
      log(`${short.nn}/${lang}: ${scene.id} ${(shot.t1 - shot.t0).toFixed(1)} s recorded, slot ${segLen} s`);
      const pageList = join(stage.frames, `${tag}-page.ffconcat`);
      const panelList = join(stage.frames, `${tag}-panel.ffconcat`);
      writeFileSync(pageList, concatList(shot.page, shot.t0, shot.t1));
      writeFileSync(panelList, concatList(shot.panel, shot.t0, shot.t1));
      const out = join(work, `seg-${tag}.mkv`);
      await ffmpeg(recordedSegmentArgs({ top: frames.get(`${short.nn}/${lang}/${scene.id}`) ?? '', page: pageList, panel: panelList, segLen, out }));
      segments.set(scene.id, out);
    }
  } catch (e) {
    const fail = mkdtempSync(join(tmpdir(), `stubstage-shorts-fail-${short.nn}-${lang}-${current}-`));
    await stage.page.screenshot({ path: join(fail, 'page.png') }).catch(() => {});
    await stage.panel.screenshot({ path: join(fail, 'panel.png') }).catch(() => {});
    throw new Error(`${e instanceof Error ? e.message : String(e)}\n(screenshots of the failure: ${fail})`);
  } finally {
    await stage.context.close().catch(() => {});
  }
  for (const s of timeline.scenes.filter((x) => short.scenes.find((y) => y.id === x.id)?.kind === 'end')) {
    const out = join(work, `seg-${short.nn}-${lang}-${s.id}.mkv`);
    await ffmpeg(cardSegmentArgs({ frame: frames.get(`${short.nn}/${lang}/${s.id}`) ?? '', segLen: s.segLen, out }));
    segments.set(s.id, out);
  }

  mkdirSync(OUT, { recursive: true });
  const n = outputNames(short.nn, lang);
  const final = { video: join(OUT, n.video), cover: join(OUT, n.cover), text: join(OUT, n.text) };
  const part = { video: tempName(final.video), cover: tempName(final.cover), text: tempName(final.text) };
  try {
    await ffmpeg(finalArgs({ segments: short.scenes.map((s) => segments.get(s.id) ?? ''), timeline, out: part.video }));
    await ffmpeg(coverArgs(part.video, part.cover, short.coverAt));
    const file = JSON.parse(readFileSync(join(dir, 'captions', `${lang}.json`), 'utf8'));
    writeFileSync(part.text, uploadText(file));
    const probe = JSON.parse(await run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', '-f', 'mp4', part.video], { quiet: true }));
    const problems = [...videoProblems(probe, readFileSync(part.video), lengthOf(short)), ...coverProblems(readFileSync(part.cover))];
    if (problems.length) throw new Error(`the output is not right:\n  ${problems.join('\n  ')}`);
    renameSync(part.video, final.video);
    renameSync(part.cover, final.cover);
    renameSync(part.text, final.text);
    return { ...final, seconds: Number(probe.format.duration) };
  } finally {
    for (const p of Object.values(part)) rmSync(p, { force: true });
  }
}

// ---------------------------------------------------------------------------------------------------------------------

async function main() {
  const { entries, problems: loadProblems } = await loadShorts(ROOT);
  const stopEarly = [...loadProblems, ...discoveryProblems(entries)];
  if (stopEarly.length) throw new Error(`the shorts are not right:\n  ${stopEarly.join('\n  ')}`);
  const args = parseArgs(process.argv.slice(2), entries.map((e) => e.short.nn));
  if (!args.ok) {
    console.error(`shorts: ${args.error}`);
    process.exitCode = 1;
    return;
  }
  const chosen = entries.filter((e) => args.nns.includes(e.short.nn));
  const ff = ffmpegCheck(spawnSync(FFMPEG, ['-version'], { encoding: 'utf8' }));
  if (!ff.ok) throw new Error(ff.error);
  log(`ffmpeg ${ff.major}, shorts: ${args.nns.join(', ')}, languages: ${args.langs.join(', ')}, lab: ${args.local ? 'local (pinned)' : HOSTED_LAB}`);
  const captionIssues = allCaptionProblems(chosen, args.langs);
  if (captionIssues.length) throw new Error(`captions:\n  ${captionIssues.join('\n  ')}`);

  const work = mkdtempSync(join(tmpdir(), 'stubstage-shorts-work-'));
  tmpDirs.add(work);
  // Captions first: a caption that does not fit stops the run before any recording.
  const frames = await renderFrames(chosen, args.langs, work);
  log(`captions fit: ${chosen.length} short(s) x ${args.langs.join(', ')}`);

  for (const build of /** @type {const} */ (['prod', 'e2e'])) {
    if (!chosen.some((e) => e.short.build === build)) continue;
    log(`building the ${build === 'prod' ? 'production' : 'test'} extension`);
    await run('node', ['scripts/i18n.mjs', 'compile'], { cwd: EXT, quiet: true });
    await run('pnpm', ['exec', 'wxt', 'build', ...(build === 'e2e' ? ['--mode', 'e2e'] : [])], { cwd: EXT, quiet: true });
  }
  const aiHosts = aiHostsOf(JSON.parse(readFileSync(join(BUILDS.prod, 'manifest.json'), 'utf8')));
  if (!aiHosts.length) throw new Error('no AI provider hosts in the built manifest');
  const rules = resolverRules(aiHosts, await startCatchAll());
  const lab = args.local ? await localLab() : await hostedLab();
  const labPaths = new Set(lab.cases.map((c) => `/cases/${c.section}/${c.id}`));

  /** @type {{ nn: string, lang: string, ok: boolean }[]} */
  const results = [];
  for (const entry of chosen) {
    const { short } = entry;
    const missing = missingCasePaths(short, labPaths);
    for (const lang of args.langs) {
      if (isStopping()) return;
      if (missing.length) {
        console.error(`shorts: ${short.nn}/${lang}: the lab has no case at ${missing.join(', ')}`);
        results.push({ nn: short.nn, lang, ok: false });
        continue;
      }
      try {
        const made = await makeShort({ entry, lang, lab, rules, aiHosts, work, frames });
        guardCheck();
        log(`${short.nn}/${lang}: ${made.video} (${made.seconds.toFixed(2)} s, ${Math.round(statSync(made.video).size / 1024)} KB), ${made.cover}, ${made.text}`);
        results.push({ nn: short.nn, lang, ok: true });
      } catch (e) {
        console.error(`shorts: ${short.nn}/${lang} failed: ${e instanceof Error ? e.message : String(e)}`);
        results.push({ nn: short.nn, lang, ok: false });
        // A request that reached a real AI host stops the whole run, not only this short.
        if (e instanceof Error && e.message.includes('real AI provider host')) break;
      }
    }
  }
  const s = summary(results);
  console.log(`shorts: summary\n  ${s.lines.join('\n  ')}`);
  if (!s.ok) process.exitCode = 1;
}

let code = 0;
try {
  await main();
} catch (e) {
  console.error(`shorts: ${e instanceof Error ? e.message : String(e)}`);
  code = 1;
} finally {
  await cleanup();
}
process.exit(isStopping() ? 130 : code || process.exitCode || 0);
