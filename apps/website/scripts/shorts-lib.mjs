// @ts-check
// The pure parts of `pnpm shorts` (scripts/shorts.mjs, #171): the vertical layout and the shorts safe zone, discovery and
// its checks, argument parsing, caption checks, the frame pages, the ffmpeg arguments and the checks of the finished files.
// The only I/O is `loadShorts` (reads the shorts folders), so vitest covers it with fixture folders (shorts-lib.test.ts).
// What `pnpm promo` already has (timeline, ffmpeg check, final encode, message patterns) is reused from promo-lib.mjs.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildTimeline, FPS, INSTALL_URL, LOCALES, topBoxes } from './promo-lib.mjs';

export { buildTimeline, ffmpegCheck, finalArgs, INSTALL_URL, LOCALES, messageRegExp, tempName } from './promo-lib.mjs';

export const WIDTH = 1080;
export const HEIGHT = 1920;
export const BG = '#35102C';
/** One short is 15 to 40 s (target 20 to 30); the end card is 3 s. */
export const MIN_S = 15;
export const MAX_S = 40;
export const END_S = 3;
/** The length of a video may differ from the sum of its scenes by this much. */
export const LENGTH_TOLERANCE_S = 0.5;
export const MIN_FONT_PX = 48;
export const MAX_FONT_PX = 56;
export const MAX_LINES = 3;
export const COVER_MAX_BYTES = 2 * 1024 * 1024;
export const TITLE_MAX = 100;
export const HASHTAGS = 3;
export const USAGE = `Usage: pnpm shorts [--local] [nn...] [${LOCALES.join('|')}...]   (nn: the two-digit number of a short)`;

/**
 * The shorts safe zone, in frame pixels: YouTube's interface covers the right ~120 px and the bottom ~420 px, the top ~250 px
 * is the header. Captions and the end card's URL must lie inside.
 */
export const SAFE = { x0: 60, x1: 960, y0: 250, y1: 1500 };

/**
 * The frame, top to bottom, in frame pixels: the brand strip, the caption band, the lab page, the side panel, and a plain
 * pad under it (the bottom ~420 px are covered by YouTube's own buttons, so the panel ends at the safe zone's bottom). The page
 * and the panel are recorded at CSS width 540 and 2 device pixels, so they fill the full width.
 */
export const FRAME = { scale: 2, brandH: 200, capY: 200, capH: 320, pageY: 520, pageH: 480, panelY: 1000, panelH: 500 };
/** The size and scale the stage records at (CSS pixels): what `openStage` takes as `layout`. */
export const STAGE_LAYOUT = {
  page: { w: WIDTH / FRAME.scale, h: FRAME.pageH / FRAME.scale },
  panel: { w: WIDTH / FRAME.scale, h: FRAME.panelH / FRAME.scale },
  scale: FRAME.scale,
};
/** The height of the PNG with the brand strip and the caption band that goes on top of the recording. */
export const TOP_H = FRAME.pageY;

/** @typedef {{ id: string, dur: number, kind: 'rec' | 'end', caption: string }} ShortScene */
/**
 * @typedef {{
 *   nn: string, slug: string, casePath: string, extraCasePaths?: string[], build: 'prod' | 'e2e', coverAt: number,
 *   scenes: ShortScene[], flows: (ctx: any) => Record<string, { setup?: (stage: any) => Promise<void>, act: (stage: any) => Promise<void> }>,
 * }} Short
 */
/** @typedef {{ dir: string, name: string, short: Short, captions: Record<string, Record<string, unknown> | undefined> }} Entry */

/** The caption file keys of a short: each scene's caption, the end card's free line, and the upload text. */
/** @param {Pick<Short, 'scenes'>} short */
export const captionKeys = (short) => [...new Set(short.scenes.map((s) => s.caption)), 'endFree', 'title', 'hashtags'];
/** The key that must hold the install URL: the end scene's caption. @param {Pick<Short, 'scenes'>} short */
export const endKey = (short) => short.scenes[short.scenes.length - 1]?.caption ?? '';
const TEXT_ONLY = ['title', 'hashtags'];

// ---------------------------------------------------------------------------------------------------------------------
// Arguments.

/**
 * `pnpm shorts [--local] [nn...] [lang...]`. Unknown options, numbers and languages are errors; a pseudo-locale is not a
 * language here.
 * @param {string[]} argv
 * @param {string[]} nns  the numbers of the discovered shorts
 * @returns {{ ok: true, local: boolean, nns: string[], langs: string[] } | { ok: false, error: string }}
 */
export function parseArgs(argv, nns) {
  let local = false;
  /** @type {string[]} */
  const wantNn = [];
  /** @type {string[]} */
  const wantLang = [];
  for (const a of argv) {
    if (a === '--local') local = true;
    else if (a.startsWith('-')) return { ok: false, error: `unknown option ${a}. ${USAGE}` };
    else if (/^\d+$/.test(a)) {
      if (!nns.includes(a)) return { ok: false, error: `unknown short "${a}". Shorts: ${nns.join(', ') || 'none found'}. ${USAGE}` };
      if (!wantNn.includes(a)) wantNn.push(a);
    } else if (!LOCALES.includes(a)) return { ok: false, error: `unknown language "${a}". Languages: ${LOCALES.join(', ')}. ${USAGE}` };
    else if (!wantLang.includes(a)) wantLang.push(a);
  }
  return {
    ok: true,
    local,
    nns: wantNn.length ? nns.filter((n) => wantNn.includes(n)) : [...nns],
    langs: wantLang.length ? LOCALES.filter((l) => wantLang.includes(l)) : [...LOCALES],
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Discovery.

/**
 * The shorts found under `root`: every folder `<nn>-<slug>` with a `short.mjs`, with its `captions/<lang>.json` files. Sorted
 * by folder name. Problems that stop the run before recording (a short that does not load, a caption file that is not
 * JSON) are in `problems`; the checks of the contents are `discoveryProblems` and `captionProblems`.
 * @param {string} root
 * @returns {Promise<{ entries: Entry[], problems: string[] }>}
 */
export async function loadShorts(root) {
  /** @type {Entry[]} */
  const entries = [];
  /** @type {string[]} */
  const problems = [];
  const dirs = existsSync(root) ? readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && /^[0-9]{2}-.+/.test(d.name)).map((d) => d.name).sort() : [];
  for (const name of dirs) {
    const dir = join(root, name);
    const file = join(dir, 'short.mjs');
    if (!existsSync(file)) continue;
    /** @type {Short} */
    let short;
    try {
      short = (await import(/* @vite-ignore */ pathToFileURL(file).href)).default;
    } catch (e) {
      problems.push(`${name}: short.mjs does not load: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    /** @type {Entry['captions']} */
    const captions = {};
    for (const lang of LOCALES) {
      const f = join(dir, 'captions', `${lang}.json`);
      if (!existsSync(f)) continue;
      try {
        captions[lang] = JSON.parse(readFileSync(f, 'utf8'));
      } catch (e) {
        problems.push(`${name}: captions/${lang}.json is not JSON: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    entries.push({ dir, name, short, captions });
  }
  return { entries, problems };
}

/** The total length of a short in seconds. @param {Pick<Short, 'scenes'>} short */
export const lengthOf = (short) => buildTimeline(short.scenes).total;

/**
 * What stops the run before recording, over all shorts: two folders with one number; a folder name that differs from
 * `<nn>-<slug>`; a length outside 15 to 40 s; a first scene that is not recorded; a last scene that is not the end card; a
 * scene caption key that English does not have; a short that is not shaped as the contract says.
 * @param {{ name: string, short: Short, captions: Entry['captions'] }[]} entries
 */
export function discoveryProblems(entries) {
  /** @type {string[]} */
  const out = [];
  /** @type {Map<string, string>} */
  const seen = new Map();
  for (const { name, short, captions } of entries) {
    const at = (/** @type {string} */ msg) => out.push(`${name}: ${msg}`);
    if (!short || typeof short !== 'object') {
      at('short.mjs has no default export');
      continue;
    }
    const nn = String(short.nn ?? '');
    if (!/^[0-9]{2}$/.test(nn)) at(`nn "${nn}" is not two digits`);
    const first = seen.get(nn);
    if (first !== undefined) at(`nn ${nn} is also the number of ${first}`);
    else seen.set(nn, name);
    if (name !== `${short.nn}-${short.slug}`) at(`the folder name differs from "${short.nn}-${short.slug}" (nn and slug)`);
    if (typeof short.casePath !== 'string' || !/^\/cases\/[\w-]+\/[\w-]+$/.test(short.casePath)) at(`casePath "${short.casePath}" is not /cases/<section>/<id>`);
    for (const p of short.extraCasePaths ?? []) if (!/^\/cases\/[\w-]+\/[\w-]+$/.test(p)) at(`extraCasePaths "${p}" is not /cases/<section>/<id>`);
    if (short.build !== 'prod' && short.build !== 'e2e') at(`build "${short.build}" is not prod or e2e`);
    if (typeof short.flows !== 'function') at('flows is not a function');
    const scenes = Array.isArray(short.scenes) ? short.scenes : [];
    if (!scenes.length) {
      at('no scenes');
      continue;
    }
    const ids = new Set();
    for (const s of scenes) {
      if (!s || typeof s.id !== 'string' || !s.id) at('a scene has no id');
      else if (ids.has(s.id)) at(`scene id "${s.id}" is used twice`);
      else ids.add(s.id);
      if (!(typeof s.dur === 'number' && s.dur > 0)) at(`scene "${s?.id}" has no positive dur`);
      if (s?.kind !== 'rec' && s?.kind !== 'end') at(`scene "${s?.id}" kind is not rec or end`);
    }
    if (scenes[0]?.kind !== 'rec') at('the first scene must be recorded (kind rec): no title card');
    if (scenes[scenes.length - 1]?.kind !== 'end') at('the last scene must be the end card (kind end)');
    if (scenes.slice(0, -1).some((s) => s.kind === 'end')) at('only the last scene may be the end card');
    const total = lengthOf({ scenes });
    if (!(total >= MIN_S && total <= MAX_S)) at(`the length is ${total} s, want ${MIN_S} to ${MAX_S}`);
    if (!(typeof short.coverAt === 'number' && short.coverAt >= 0 && short.coverAt < total)) at(`coverAt ${short.coverAt} is not inside the ${total} s`);
    const en = captions?.en;
    if (!en) at('captions/en.json is missing');
    else for (const s of scenes) if (typeof en[s.caption] !== 'string') at(`scene "${s.id}": caption key "${s.caption}" is not in captions/en.json`);
  }
  return out;
}

/**
 * The case paths of a short that the lab does not have (the lab's index lists them as `/cases/<section>/<id>`).
 * @param {Pick<Short, 'casePath' | 'extraCasePaths'>} short
 * @param {Iterable<string>} labPaths
 */
export function missingCasePaths(short, labPaths) {
  const have = new Set(labPaths);
  return [short.casePath, ...(short.extraCasePaths ?? [])].filter((p) => !have.has(p));
}

// ---------------------------------------------------------------------------------------------------------------------
// Captions.

/** @param {string} s */
const placeholders = (s) => [...new Set([...s.matchAll(/\{\s*([A-Za-z_][\w]*)/g)].map((m) => m[1]))].sort().join(',');

/**
 * Problems in one language's caption file of one short, against English: keys missing, extra or empty, other
 * placeholders, an end caption without the install URL, hashtags that are not exactly three `#tags`, a title over 100
 * characters. No fallback to English: a problem stops the run before recording.
 * @param {Pick<Short, 'scenes'>} short
 * @param {Record<string, unknown> | undefined} en
 * @param {Record<string, unknown> | undefined} file
 * @param {string} where  "<short> <lang>"
 */
export function captionProblems(short, en, file, where) {
  /** @type {string[]} */
  const out = [];
  if (!file) return [`${where}: captions/${where.split(' ').pop()}.json is missing`];
  const keys = captionKeys(short);
  for (const key of keys) {
    const v = file[key];
    if (key === 'hashtags') {
      if (!Array.isArray(v) || v.length !== HASHTAGS || !v.every((h) => typeof h === 'string' && /^#[^\s#]+$/.test(h))) out.push(`${where}: "hashtags" must be exactly ${HASHTAGS} tags like "#tag"`);
      continue;
    }
    if (typeof v !== 'string' || !v.trim()) {
      out.push(`${where}: "${key}" is missing or empty`);
      continue;
    }
    const e = en?.[key];
    if (!TEXT_ONLY.includes(key) && typeof e === 'string' && placeholders(e) !== placeholders(v)) out.push(`${where}: "${key}" has other placeholders than en`);
  }
  for (const key of Object.keys(file)) if (!keys.includes(key)) out.push(`${where}: "${key}" is not a caption key`);
  const end = file[endKey(short)];
  if (typeof end === 'string' && !end.includes(INSTALL_URL)) out.push(`${where}: "${endKey(short)}" must contain ${INSTALL_URL}`);
  const title = file['title'];
  if (typeof title === 'string' && title.length > TITLE_MAX) out.push(`${where}: "title" is ${title.length} characters, at most ${TITLE_MAX}`);
  return out;
}

/**
 * All caption problems of the shorts to make, for the languages to make.
 * @param {Pick<Entry, 'name' | 'short' | 'captions'>[]} entries
 * @param {string[]} langs
 */
export function allCaptionProblems(entries, langs) {
  /** @type {string[]} */
  const out = [];
  for (const e of entries) for (const lang of ['en', ...langs.filter((l) => l !== 'en')]) out.push(...captionProblems(e.short, e.captions.en, e.captions[lang], `${e.name} ${lang}`));
  return out;
}

/**
 * Problems of a measured caption (or the end card's URL box): more than three lines, a font under 48 px, text that overflows
 * its box, a width of zero, glyphs a font does not have, or a bounding box outside the safe zone. `m` is what the browser
 * measured; `box` is in frame pixels.
 * @param {string} where
 * @param {{ lines: number, fontPx: number, clipped: boolean, width: number, missing: string[], box: { x: number, y: number, w: number, h: number } }} m
 * @param {{ lines?: boolean }} [o]  `lines: false` skips the line and font checks (the URL box)
 */
export function fitProblems(where, m, o = {}) {
  /** @type {string[]} */
  const out = [];
  if (!(m.width > 0)) out.push(`${where}: rendered width is 0`);
  if (o.lines !== false) {
    if (m.lines > MAX_LINES) out.push(`${where}: ${m.lines} lines, at most ${MAX_LINES}`);
    if (m.fontPx < MIN_FONT_PX) out.push(`${where}: font ${m.fontPx} px, at least ${MIN_FONT_PX}`);
  }
  if (m.clipped) out.push(`${where}: the text is clipped`);
  if (m.missing.length) out.push(`${where}: no glyph for ${m.missing.join(' ')}`);
  const { x, y, w, h } = m.box;
  if (x < SAFE.x0 || y < SAFE.y0 || x + w > SAFE.x1 || y + h > SAFE.y1) out.push(`${where}: the text box x ${Math.round(x)}..${Math.round(x + w)}, y ${Math.round(y)}..${Math.round(y + h)} is outside the safe zone x ${SAFE.x0}..${SAFE.x1}, y ${SAFE.y0}..${SAFE.y1}`);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// The frames (rendered in Chromium; ffmpeg here may have no drawtext or libass).

/** @param {string} s */
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * The HTML of a frame page, 1080 x 1920: the brand strip, the caption band (`#band`, caption `#cap`, which shrinks from 56 px
 * to 48 px to fit three lines) and, for the end card, a hero below with the logo, the URL (`#url`) and the free line. The text
 * sits in the safe zone (x 60 to 960). `fonts` is a list of stylesheet URLs, `logo` the logo SVG.
 * @param {{ lang: string, caption: string, end?: boolean, logo: string, fonts: string[], url?: string, free?: string }} o
 */
export function framePage(o) {
  const { brandH, capY, capH } = FRAME;
  const hero = o.end
    ? `<div id="hero"><div class="logo">${o.logo}</div><div class="word">Stubstage</div><div id="url">${esc(o.url ?? INSTALL_URL)}</div><div class="free">${esc(o.free ?? '')}</div></div>`
    : '';
  return `<!doctype html><html lang="${esc(o.lang)}"><head><meta charset="utf-8">
${o.fonts.map((f) => `<link rel="stylesheet" href="${esc(f)}">`).join('\n')}
<style>
html,body{margin:0;width:${WIDTH}px;height:${HEIGHT}px;background:${BG};overflow:hidden}
body{font-family:Figtree,system-ui,-apple-system,'Hiragino Sans','Hiragino Kaku Gothic ProN','Noto Sans CJK JP','Noto Sans',sans-serif;color:#FFF1EC}
#brand{position:absolute;left:0;top:0;width:${WIDTH}px;height:${brandH}px;display:flex;align-items:center;gap:22px;box-sizing:border-box;padding:0 ${WIDTH - SAFE.x1}px 0 ${SAFE.x0}px;background:#2a0c23}
#brand .logo svg{width:84px;height:84px}
#brand .word{font-family:Rubik,Figtree,sans-serif;font-weight:700;font-size:64px;letter-spacing:-1px}
#band{position:absolute;left:0;top:${capY}px;width:${WIDTH}px;height:${capH}px;background:${BG};display:flex;align-items:center;justify-content:center;box-sizing:border-box;padding:0 ${WIDTH - SAFE.x1}px 0 ${SAFE.x0}px;border-top:6px solid #E5304F}
#cap{font-weight:700;font-size:${MAX_FONT_PX}px;line-height:1.2;text-align:center;width:${SAFE.x1 - SAFE.x0}px;text-wrap:balance;overflow-wrap:anywhere}
#cap:lang(ja){word-break:auto-phrase}
#hero{position:absolute;left:${SAFE.x0}px;top:${FRAME.pageY}px;width:${SAFE.x1 - SAFE.x0}px;height:${SAFE.y1 - FRAME.pageY - 60}px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:36px}
#hero .logo svg{width:220px;height:220px;filter:drop-shadow(0 20px 40px rgba(0,0,0,.4))}
#hero .word{font-family:Rubik,Figtree,sans-serif;font-weight:700;font-size:110px;letter-spacing:-1px}
#url{font-family:Rubik,Figtree,sans-serif;font-weight:700;font-size:72px;color:#FFE27A;white-space:nowrap}
#hero .free{font-weight:700;font-size:56px;color:#FBD9DC;text-align:center}
</style></head><body>
<div id="brand"><div class="logo">${o.logo}</div><div class="word">Stubstage</div></div>
<div id="band"><div id="cap">${esc(o.caption)}</div></div>
${hero}
</body></html>`;
}

// ---------------------------------------------------------------------------------------------------------------------
// ffmpeg.

/** Intermediate segments: near lossless, so the final encode is the only lossy step. */
const SEG_OUT = ['-an', '-c:v', 'libx264', '-preset', 'fast', '-crf', '10', '-pix_fmt', 'yuv420p', '-r', String(FPS)];

/**
 * A recorded scene as a segment: the top PNG (brand strip and caption), the lab page and the side panel stacked, 1080 x 1920;
 * held on its last frame when short, cut when long.
 * @param {{ top: string, page: string, panel: string, segLen: number, out: string }} o  page and panel are ffconcat lists, top a PNG
 */
export function recordedSegmentArgs({ top, page, panel, segLen, out }) {
  const d = segLen.toFixed(3);
  const hold = (/** @type {string} */ i, /** @type {number} */ h, /** @type {string} */ name) =>
    `[${i}:v]fps=${FPS},scale=${WIDTH}:${h}:flags=lanczos,setsar=1,tpad=stop_mode=clone:stop_duration=${d},trim=duration=${d},setpts=PTS-STARTPTS[${name}]`;
  const filter = [
    hold('0', FRAME.pageH, 'p'),
    hold('1', FRAME.panelH, 's'),
    `[2:v]fps=${FPS},scale=${WIDTH}:${TOP_H},setsar=1[t]`,
    `[t][p][s]vstack=inputs=3,scale=out_range=tv:flags=lanczos,pad=${WIDTH}:${HEIGHT}:0:0:color=${BG.replace('#', '0x')},format=yuv420p[v]`,
  ].join(';');
  return ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', page, '-f', 'concat', '-safe', '0', '-i', panel, '-loop', '1', '-framerate', String(FPS), '-t', d, '-i', top, '-filter_complex', filter, '-map', '[v]', ...SEG_OUT, out];
}

/**
 * The end card as a segment: one full frame PNG held for `segLen`.
 * @param {{ frame: string, segLen: number, out: string }} o
 */
export function cardSegmentArgs({ frame, segLen, out }) {
  return ['-y', '-v', 'error', '-loop', '1', '-framerate', String(FPS), '-t', segLen.toFixed(3), '-i', frame, '-vf', `scale=${WIDTH}:${HEIGHT},setsar=1,format=yuv420p`, ...SEG_OUT, out];
}

/**
 * The cover: one frame of the video at `at` seconds, full size, PNG.
 * @param {string} video
 * @param {string} out
 * @param {number} at
 */
export function coverArgs(video, out, at) {
  return ['-y', '-v', 'error', '-ss', at.toFixed(3), '-i', video, '-frames:v', '1', '-vf', `scale=${WIDTH}:${HEIGHT}:flags=lanczos,setsar=1`, '-an', '-c:v', 'png', '-update', '1', '-f', 'image2', out];
}

// ---------------------------------------------------------------------------------------------------------------------
// Names and checks of the outputs.

/**
 * @param {string} nn
 * @param {string} lang
 */
export const outputNames = (nn, lang) => ({ video: `short-${nn}-${lang}.mp4`, cover: `short-${nn}-${lang}-cover.png`, text: `short-${nn}-${lang}.txt` });

/**
 * The upload text of a short: title, three hashtags, the install link.
 * @param {{ title: string, hashtags: string[] }} file
 */
export const uploadText = (file) => `${file.title}\n\n${file.hashtags.join(' ')}\n\nhttps://${INSTALL_URL}\n`;

/**
 * ffprobe's JSON (`-show_format -show_streams`) and the file's first bytes against AC-1: 1080 x 1920, H.264, yuv420p, 30 fps,
 * no audio, +faststart, as long as the scenes add up to.
 * @param {any} probe
 * @param {Uint8Array} bytes
 * @param {number} seconds  the sum of the scene durations
 */
export function videoProblems(probe, bytes, seconds) {
  /** @type {string[]} */
  const out = [];
  const streams = Array.isArray(probe?.streams) ? probe.streams : [];
  const v = streams.find((/** @type {any} */ s) => s.codec_type === 'video');
  if (!v) return ['no video stream'];
  if (v.width !== WIDTH || v.height !== HEIGHT) out.push(`size ${v.width}x${v.height}, want ${WIDTH}x${HEIGHT}`);
  if (v.codec_name !== 'h264') out.push(`codec ${v.codec_name}, want h264`);
  if (v.pix_fmt !== 'yuv420p') out.push(`pixel format ${v.pix_fmt}, want yuv420p`);
  const [n, d] = String(v.r_frame_rate ?? '').split('/').map(Number);
  if (!n || (n ?? 0) / (d || 1) !== FPS) out.push(`frame rate ${v.r_frame_rate}, want ${FPS}`);
  if (streams.some((/** @type {any} */ s) => s.codec_type === 'audio')) out.push('has an audio track');
  const dur = Number(probe?.format?.duration);
  if (!(Math.abs(dur - seconds) <= LENGTH_TOLERANCE_S)) out.push(`duration ${dur} s, want ${seconds} +- ${LENGTH_TOLERANCE_S}`);
  const boxes = topBoxes(bytes);
  const moov = boxes.find(([t]) => t === 'moov');
  const mdat = boxes.find(([t]) => t === 'mdat');
  if (!moov || !mdat || moov[1] > mdat[1]) out.push('moov is not before mdat (no +faststart)');
  return out;
}

/**
 * A PNG against AC-1: 1080 x 1920 (from its IHDR) and under 2 MB.
 * @param {Uint8Array} bytes
 */
export function coverProblems(bytes) {
  /** @type {string[]} */
  const out = [];
  const sig = [0x89, 0x50, 0x4e, 0x47];
  if (bytes.length < 24 || sig.some((b, i) => bytes[i] !== b)) return ['not a PNG'];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const w = view.getUint32(16);
  const h = view.getUint32(20);
  if (w !== WIDTH || h !== HEIGHT) out.push(`cover ${w}x${h}, want ${WIDTH}x${HEIGHT}`);
  if (bytes.length >= COVER_MAX_BYTES) out.push(`cover is ${bytes.length} bytes, want under 2 MB`);
  return out;
}

/**
 * The summary of a run, one line per short and language, and whether all went well.
 * @param {{ nn: string, lang: string, ok: boolean }[]} results
 */
export function summary(results) {
  return { lines: results.map((r) => `${r.nn}/${r.lang}: ${r.ok ? 'ok' : 'failed'}`), ok: results.every((r) => r.ok) };
}
