// `pnpm store:assets [--langs en,de] [--images promo-small] [--out dir] [--skip-build] [--caption lang:key=text]` (#145): writes
// store-assets/<lang>/ for en, pl, de, es, ja: screenshot-1..5.png (1280x800), promo-small.png (440x280), promo-marquee.png (1400x560) and listing.md.
// The real extension UI is captured in each language (store-capture.mjs) and composed into the templates (store-templates/, store-render.mjs).
// Dev only, never run in CI. Exit 1 if a language misses keys, a caption overflows (it names language, image and key; the rest still renders),
// an image has the wrong size or format, or English text is left in a non-English capture. Every browser and build process started here is
// stopped at the end, also on failure and on Ctrl+C.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { flatten, localesDir } from './i18n.mjs';
import { IMAGES, keysOfTemplate, parseArgs, pngProblems, unknownCaptionKeys, uploadChecklist } from './store-assets-lib.mjs';
import { startCapture, removeDir } from './store-capture.mjs';
import { openRenderer, renderLanguage } from './store-render.mjs';
import { LANGS, runListing } from './store-listing-lib.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const EXT = join(here, '..');
const ROOT = join(here, '..', '..', '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (line) => console.log(`store:assets: ${line}`);

// ---------------------------------------------------------------------------------------------------------------------
// Everything started here, so it can be stopped on any exit.

const children = new Set();
const closers = new Set();
const tmpDirs = new Set();

/** Stops child process groups now (sync: also works from an `exit` handler). */
function killChildren(signal) {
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
  for (const close of [...closers].reverse()) await Promise.race([Promise.resolve().then(close).catch(() => {}), sleep(10_000)]);
  closers.clear();
  killChildren('SIGTERM');
  await sleep(children.size ? 1000 : 0);
  killChildren('SIGKILL');
  for (const d of tmpDirs) removeDir(d);
  tmpDirs.clear();
}

let stopping = false;
process.once('exit', () => {
  killChildren('SIGKILL');
  for (const d of tmpDirs) removeDir(d);
});
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    if (stopping) return;
    stopping = true;
    console.error(`store:assets: ${sig}, stopping`);
    void cleanup().finally(() => process.exit(130));
  });
}

/** Runs a command in its own process group, tracked so it is stopped on exit. */
const run = (cmd, args, cwd) =>
  new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NO_COLOR: '1' } });
    children.add(child);
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.once('error', (e) => (children.delete(child), reject(new Error(`${cmd}: ${e.message}`))));
    child.once('exit', (code) => {
      children.delete(child);
      if (code === 0) resolve(out);
      else reject(new Error(`${cmd} ${args.join(' ')} failed (exit ${code})\n${out.slice(-2000)}`));
    });
  });

// ---------------------------------------------------------------------------------------------------------------------

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const langs = opts.langs ?? [...LANGS];
  const unknown = langs.filter((l) => !LANGS.includes(l));
  if (unknown.length > 0) throw new Error(`unknown language ${unknown.join(', ')} (have ${LANGS.join(', ')})`);
  const images = opts.images ? IMAGES.filter((i) => opts.images.includes(i.name)) : IMAGES;
  if (images.length === 0) throw new Error(`no such image: ${opts.images?.join(', ')}`);
  const known = IMAGES.flatMap((i) => keysOfTemplate(readFileSync(join(here, 'store-templates', i.template), 'utf8')));
  const wrong = unknownCaptionKeys(opts.captions, known);
  if (wrong.length > 0) throw new Error(`--caption names a key that no template uses: ${wrong.join(', ')}`);
  const out = opts.out ?? join(ROOT, 'store-assets');
  const problems = [];

  // The texts. A language that misses keys is reported (with no English fallback) and skipped; the others go on.
  const listing = runListing({ langs, locales: localesDir, state: join(here, 'i18n-data', 'state'), out });
  for (const w of listing.warnings) console.warn(`warning: ${w}`);
  const bad = new Set(listing.errors.map((e) => e.split(':')[0]));
  for (const e of listing.errors) problems.push(e);
  const ready = langs.filter((l) => !bad.has(l));

  if (ready.length > 0) {
    if (!opts.skipBuild) {
      log('building the extension (test build)');
      await run('node', ['scripts/i18n.mjs', 'compile'], EXT);
      await run('pnpm', ['exec', 'wxt', 'build', '--mode', 'e2e'], EXT);
    }
    const renderer = await openRenderer();
    closers.add(() => renderer.close());
    const capture = await startCapture({ register: (c) => closers.add(c), tmp: (d) => tmpDirs.add(d) });
    for (const lang of ready) {
      const flat = flatten(JSON.parse(readFileSync(join(localesDir, `${lang}.json`), 'utf8')));
      log(`${lang}: capturing the extension`);
      const { shots, stale } = await capture.captureLanguage(lang, flat);
      for (const s of stale) problems.push(`${lang}: English text left in the extension UI: ${s}`);
      const captures = Object.fromEntries(Object.entries(shots).map(([k, v]) => [k, Buffer.from(v)]));
      log(`${lang}: rendering ${images.length} images`);
      const r = await renderLanguage({ browser: renderer.browser, lang, flat, captures, images, overrides: opts.captions[lang] });
      mkdirSync(join(out, lang), { recursive: true });
      for (const def of images) {
        const file = join(out, lang, `${def.name}.png`);
        const png = r.images[def.name];
        if (!png) {
          rmSync(file, { force: true });
          continue;
        }
        const bad2 = pngProblems(png, def.width, def.height);
        if (bad2.length > 0) problems.push(`${lang}/${def.name}.png: ${bad2.join('; ')}`);
        writeFileSync(file, png);
      }
      for (const o of r.overflows) problems.push(`${o.lang}/${o.image}: caption ${o.key} overflows: ${o.reason}`);
      for (const m of r.missing) problems.push(`${m.lang}/${m.image}: missing key ${m.key}`);
      problems.push(...r.errors);
    }
  }

  for (const p of problems) console.error(`error: ${p}`);
  log(problems.length === 0 ? `done: ${ready.length} languages in ${out}` : `${problems.length} problem${problems.length === 1 ? '' : 's'}`);
  console.log(uploadChecklist(ready, 'store-assets'));
  return problems.length === 0 ? 0 : 1;
}

let code = 1;
try {
  code = await main();
} catch (e) {
  console.error(`error: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  await cleanup();
}
process.exit(code);
