// @ts-check
// The pure parts of `pnpm promo` (scripts/promo.mjs, #170): the storyboard and its timeline, argument parsing, caption
// checks, the frame pages, the ffmpeg arguments and the checks of the finished files. No I/O here, so vitest covers it
// (promo-lib.test.ts).
import { parseMessage } from '../../extension/scripts/i18n.mjs';

/** The languages with a promo video, in the order they are made. Pseudo-locales (en-XA, en-XL, ar-XB) are not here. */
export const LOCALES = ['en', 'pl', 'de', 'es', 'ja'];
export const WIDTH = 1920;
export const HEIGHT = 1080;
export const FPS = 30;
/** The caption band at the bottom of every frame. */
export const BAND_H = 200;
export const BROWSER_H = HEIGHT - BAND_H;
export const FADE_S = 0.3;
export const TARGET_S = 45;
export const INSTALL_URL = 'stubstage.com/install';
export const SCALE = 1.5;
export const PAGE_W = 880;
export const PANEL_W = 400;
export const SHOT_H = 720;
export const BG = '#35102C';
export const MIN_FONT_PX = 48;
export const MAX_FONT_PX = 56;
export const MAX_LINES = 2;
export const THUMB_AT = 16.5;
export const MIN_FFMPEG = 6;
export const FFMPEG_HINT = 'pnpm promo needs ffmpeg 6 or newer. Install it (macOS: `brew install ffmpeg`, Debian/Ubuntu: `sudo apt install ffmpeg`) or set FFMPEG_PATH to the binary.';
export const USAGE = `Usage: pnpm promo [--local] [${LOCALES.join('|')}...]`;

/**
 * @typedef {{ id: string, dur: number, kind: 'card' | 'rec', build?: 'prod' | 'e2e', caption: string }} Scene
 * The storyboard: `dur` is the share of the 45 s the scene owns (it is fully on screen from `start` to `start + dur`).
 * `caption` is a key of the caption files.
 */
/** @type {readonly Scene[]} */
export const SCENES = [
  { id: 'title', dur: 4, kind: 'card', caption: 's1' },
  { id: 'fail', dur: 5, kind: 'rec', build: 'prod', caption: 's2' },
  { id: 'mock', dur: 9, kind: 'rec', build: 'prod', caption: 's3' },
  { id: 'switch', dur: 8, kind: 'rec', build: 'prod', caption: 's4' },
  { id: 'log', dur: 7, kind: 'rec', build: 'prod', caption: 's5' },
  { id: 'ai', dur: 7, kind: 'rec', build: 'e2e', caption: 's6' },
  { id: 'end', dur: 5, kind: 'card', caption: 's7' },
];

/** The caption file keys: one per scene, plus the end card's second line. */
export const CAPTION_KEYS = [...SCENES.map((s) => s.caption), 'endFree'];

/**
 * `pnpm promo [--local] [lang...]`. Unknown options and languages are errors.
 * @param {string[]} argv
 * @returns {{ ok: true, local: boolean, langs: string[] } | { ok: false, error: string }}
 */
export function parseArgs(argv) {
  let local = false;
  /** @type {string[]} */
  const langs = [];
  for (const a of argv) {
    if (a === '--local') local = true;
    else if (a.startsWith('-')) return { ok: false, error: `unknown option ${a}. ${USAGE}` };
    else if (!LOCALES.includes(a)) return { ok: false, error: `unknown language "${a}". Languages: ${LOCALES.join(', ')}. ${USAGE}` };
    else if (!langs.includes(a)) langs.push(a);
  }
  return { ok: true, local, langs: langs.length ? LOCALES.filter((l) => langs.includes(l)) : [...LOCALES] };
}

/**
 * The shared timeline. Scene i is fully on screen from `start` to `start + dur`; the crossfade into it runs in the
 * `fade` seconds before `start`, so its segment is `dur + fade` long (the first scene has no fade in). `offset` is the
 * xfade offset of the cut into the scene. The total is the sum of the durations, whatever the fade.
 * @param {readonly { id: string, dur: number }[]} scenes
 * @param {number} [fade]
 */
export function buildTimeline(scenes, fade = FADE_S) {
  let start = 0;
  const list = scenes.map((s, i) => {
    const entry = { id: s.id, start, dur: s.dur, segLen: round(s.dur + (i ? fade : 0)), offset: i ? round(start - fade) : null };
    start += s.dur;
    return entry;
  });
  return { scenes: list, total: round(start), fade };
}

/** @param {number} n */
const round = (n) => Math.round(n * 1000) / 1000;

/**
 * How a recorded scene is fitted to its segment: a short one holds its last frame (`pad`), a long one is cut (`trim`).
 * @param {number} recorded  seconds recorded
 * @param {number} segLen
 */
export function fitSegment(recorded, segLen) {
  return { pad: recorded < segLen ? round(segLen - recorded) : 0, trim: recorded > segLen ? round(recorded - segLen) : 0 };
}

/**
 * The scene start times and lengths of a finished set of videos: each scene's start and length must match across languages
 * to within one frame.
 * @param {Record<string, { id: string, start: number, dur: number }[]>} byLang
 */
export function timelineDiffs(byLang) {
  const langs = Object.keys(byLang);
  const [first, ...rest] = langs;
  /** @type {string[]} */
  const out = [];
  if (!first) return out;
  for (const l of rest) {
    byLang[first]?.forEach((s, i) => {
      const o = byLang[l]?.[i];
      if (!o || o.id !== s.id || Math.abs(o.start - s.start) > 1 / FPS || Math.abs(o.dur - s.dur) > 1 / FPS) out.push(`${l}: scene ${s.id} differs from ${first}`);
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Captions.

/** @param {string} s */
const placeholders = (s) => [...new Set([...s.matchAll(/\{\s*([A-Za-z_][\w]*)/g)].map((m) => m[1]))].sort().join(',');

/**
 * Problems in one language's caption file, against English: keys missing, extra or empty, other placeholders, and the
 * install URL. No fallback to English: a problem here stops the run before recording.
 * @param {Record<string, unknown>} en
 * @param {Record<string, unknown>} file
 * @param {string} lang
 */
export function captionProblems(en, file, lang) {
  /** @type {string[]} */
  const out = [];
  for (const key of CAPTION_KEYS) {
    const v = file?.[key];
    if (typeof v !== 'string' || !v.trim()) {
      out.push(`${lang}.json: "${key}" is missing or empty`);
      continue;
    }
    const e = en?.[key];
    if (typeof e === 'string' && placeholders(e) !== placeholders(v)) out.push(`${lang}.json: "${key}" has other placeholders than en.json`);
  }
  for (const key of Object.keys(file ?? {})) if (!CAPTION_KEYS.includes(key)) out.push(`${lang}.json: "${key}" is not a caption key`);
  const last = file?.['s7'];
  if (typeof last === 'string' && !last.includes(INSTALL_URL)) out.push(`${lang}.json: "s7" must contain ${INSTALL_URL}`);
  return out;
}

/**
 * Problems of a measured caption: more than two lines, a font under 48 px, text that overflows the band, a width of zero or
 * glyphs a font does not have. `m` is what the browser measured.
 * @param {string} key
 * @param {{ lines: number, fontPx: number, clipped: boolean, width: number, missing: string[] }} m
 */
export function fitProblems(key, m) {
  /** @type {string[]} */
  const out = [];
  if (!(m.width > 0)) out.push(`caption "${key}": rendered width is 0`);
  if (m.lines > MAX_LINES) out.push(`caption "${key}": ${m.lines} lines, at most ${MAX_LINES}`);
  if (m.fontPx < MIN_FONT_PX) out.push(`caption "${key}": font ${m.fontPx} px, at least ${MIN_FONT_PX}`);
  if (m.clipped) out.push(`caption "${key}": the text is clipped by the caption band`);
  if (m.missing.length) out.push(`caption "${key}": no glyph for ${m.missing.join(' ')}`);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Names from the extension's own language file, so selectors do not depend on English.

/** @param {string} s */
export const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * @param {import('../../extension/scripts/i18n.mjs').IcuElement[]} ast
 * @param {Record<string, string | number>} vars
 * @returns {string}
 */
function patternOf(ast, vars) {
  return ast
    .map((el) => {
      switch (el.type) {
        case 0:
          return escapeRegExp(el.value ?? '');
        case 7:
          return '[\\d.,]+';
        case 5:
        case 6:
          return `(?:${Object.values(el.options ?? {}).map((o) => patternOf(o.value, vars)).join('|')})`;
        case 1:
        case 2: {
          const name = /** @type {{ value?: string }} */ (el).value ?? '';
          return name in vars ? escapeRegExp(String(vars[name])) : '.+?';
        }
        default:
          return '.+?';
      }
    })
    .join('');
}

/**
 * A regular expression for what an ICU message renders to: `vars` are put in as they are, an argument with no value matches
 * anything, a plural or select any of its branches.
 * @param {string} message
 * @param {Record<string, string | number>} [vars]
 * @param {{ prefix?: boolean }} [o]  match only the start
 */
export function messageRegExp(message, vars = {}, o = {}) {
  const ast = parseMessage(message);
  return new RegExp(`^${patternOf(ast, vars)}${o.prefix ? '' : '$'}`, 'u');
}

// ---------------------------------------------------------------------------------------------------------------------
// The frames (rendered in Chromium; ffmpeg here may have no drawtext or libass).

/** @param {string} s */
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * The HTML of a frame page: a hero area (cards only) over the caption band. `fonts` is a list of stylesheet URLs, `logo`
 * the logo SVG. The band is `#band` (1920 x 200); the caption `#cap` shrinks from 56 px to 48 px to fit two lines.
 * @param {{ lang: string, caption: string, hero?: 'title' | 'end', logo: string, fonts: string[], url?: string, free?: string }} o
 */
export function framePage(o) {
  const hero =
    o.hero === 'title'
      ? `<div class="logo">${o.logo}</div><div class="word">Stubstage</div>`
      : o.hero === 'end'
        ? `<div class="logo small">${o.logo}</div><div class="word">Stubstage</div><div class="url">${esc(o.url ?? INSTALL_URL)}</div><div class="free">${esc(o.free ?? '')}</div>`
        : '';
  return `<!doctype html><html lang="${esc(o.lang)}"><head><meta charset="utf-8">
${o.fonts.map((f) => `<link rel="stylesheet" href="${esc(f)}">`).join('\n')}
<style>
html,body{margin:0;width:${WIDTH}px;height:${HEIGHT}px;background:${BG};overflow:hidden}
body{font-family:Figtree,system-ui,-apple-system,'Hiragino Sans','Hiragino Kaku Gothic ProN','Noto Sans CJK JP','Noto Sans',sans-serif;color:#FFF1EC}
#hero{position:absolute;left:0;top:0;width:${WIDTH}px;height:${BROWSER_H}px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:28px;background:radial-gradient(ellipse at 50% 40%,#5a1b47 0%,${BG} 70%)}
.logo svg{width:260px;height:260px;filter:drop-shadow(0 20px 40px rgba(0,0,0,.4))}.logo.small svg{width:150px;height:150px}
.word{font-family:Rubik,Figtree,sans-serif;font-weight:700;font-size:120px;letter-spacing:-1px}
.url{font-family:Rubik,Figtree,sans-serif;font-weight:700;font-size:92px;color:#FFE27A}
.free{font-weight:700;font-size:60px;color:#FBD9DC}
#band{position:absolute;left:0;top:${BROWSER_H}px;width:${WIDTH}px;height:${BAND_H}px;background:${BG};display:flex;align-items:center;justify-content:center;box-sizing:border-box;padding:0 80px;border-top:4px solid #E5304F}
#cap{font-weight:700;font-size:${MAX_FONT_PX}px;line-height:1.2;text-align:center;max-width:${WIDTH - 160}px;text-wrap:balance;overflow-wrap:anywhere}
</style></head><body>
<div id="hero">${hero}</div>
<div id="band"><div id="cap">${esc(o.caption)}</div></div>
</body></html>`;
}

// ---------------------------------------------------------------------------------------------------------------------
// ffmpeg.

/**
 * The major version from `ffmpeg -version` output, or null.
 * @param {string} out
 */
export function ffmpegMajor(out) {
  const m = /^ffmpeg version n?(\d+)(?:\.\d+)*/m.exec(out);
  return m ? Number(m[1]) : null;
}

/**
 * @param {{ error?: unknown, status: number | null, stdout: string }} run
 * @returns {{ ok: true, major: number } | { ok: false, error: string }}
 */
export function ffmpegCheck(run) {
  if (run.error || run.status !== 0) return { ok: false, error: `ffmpeg not found. ${FFMPEG_HINT}` };
  const major = ffmpegMajor(run.stdout);
  if (major === null) return { ok: false, error: `could not read the ffmpeg version. ${FFMPEG_HINT}` };
  if (major < MIN_FFMPEG) return { ok: false, error: `ffmpeg ${major} is too old. ${FFMPEG_HINT}` };
  return { ok: true, major };
}

/** Intermediate segments: near lossless, so the final encode is the only lossy step. */
const SEG_OUT = ['-an', '-c:v', 'libx264', '-preset', 'fast', '-crf', '10', '-pix_fmt', 'yuv420p', '-r', String(FPS)];

/**
 * A recorded scene as a segment: page and panel side by side, scaled into the area above the caption band (letterboxed on
 * the dark background), the caption band under it; held on its last frame when short, cut when long.
 * @param {{ page: string, panel: string, caption: string, segLen: number, out: string }} o  page and panel are ffconcat lists, caption a PNG
 */
export function recordedSegmentArgs({ page, panel, caption, segLen, out }) {
  const natural = (PAGE_W + PANEL_W) * SCALE; // 1920 px of capture
  const fitH = BROWSER_H;
  const fitW = Math.round(((natural / (SHOT_H * SCALE)) * fitH) / 2) * 2; // keeps the aspect ratio
  const padX = Math.round((WIDTH - fitW) / 2);
  const filter = [
    `[0:v]fps=${FPS},scale=${PAGE_W * SCALE}:${SHOT_H * SCALE}:flags=lanczos,setsar=1[p]`,
    `[1:v]fps=${FPS},scale=${PANEL_W * SCALE}:${SHOT_H * SCALE}:flags=lanczos,setsar=1[s]`,
    `[p][s]hstack=inputs=2,scale=${fitW}:${fitH}:flags=lanczos,pad=${WIDTH}:${fitH}:${padX}:0:color=${BG.replace('#', '0x')},tpad=stop_mode=clone:stop_duration=${segLen.toFixed(3)},trim=duration=${segLen.toFixed(3)},setpts=PTS-STARTPTS[b]`,
    `[2:v]fps=${FPS},scale=${WIDTH}:${BAND_H},setsar=1[c]`,
    `[b][c]vstack=inputs=2,format=yuv420p[v]`,
  ].join(';');
  return ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', page, '-f', 'concat', '-safe', '0', '-i', panel, '-loop', '1', '-framerate', String(FPS), '-t', segLen.toFixed(3), '-i', caption, '-filter_complex', filter, '-map', '[v]', ...SEG_OUT, out];
}

/**
 * A card scene (title, end) as a segment: one full frame PNG held for `segLen`.
 * @param {{ frame: string, segLen: number, out: string }} o
 */
export function cardSegmentArgs({ frame, segLen, out }) {
  return ['-y', '-v', 'error', '-loop', '1', '-framerate', String(FPS), '-t', segLen.toFixed(3), '-i', frame, '-vf', `scale=${WIDTH}:${HEIGHT},setsar=1,format=yuv420p`, ...SEG_OUT, out];
}

/**
 * The final video: the segments chained with crossfades at the timeline's offsets. H.264 yuv420p, 30 fps, +faststart,
 * no audio, exactly the timeline's length. `out` is written as MP4 whatever its name (a temp name, renamed at the end).
 * @param {{ segments: string[], timeline: ReturnType<typeof buildTimeline>, out: string }} o
 */
export function finalArgs({ segments, timeline, out }) {
  const prep = segments.map((_, i) => `[${i}:v]settb=AVTB,fps=${FPS},setsar=1,format=yuv420p[v${i}]`);
  const chain = timeline.scenes.slice(1).map((s, i) => `[${i === 0 ? 'v0' : `x${i}`}][v${i + 1}]xfade=transition=fade:duration=${timeline.fade}:offset=${s.offset}[x${i + 1}]`);
  const last = segments.length > 1 ? `x${segments.length - 1}` : 'v0';
  const filter = [...prep, ...chain, `[${last}]format=yuv420p[v]`].join(';');
  return ['-y', '-v', 'error', ...segments.flatMap((s) => ['-i', s]), '-filter_complex', filter, '-map', '[v]', '-an', '-c:v', 'libx264', '-preset', 'slow', '-crf', '20', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-r', String(FPS), '-t', timeline.total.toFixed(3), '-movflags', '+faststart', '-f', 'mp4', out];
}

/**
 * The thumbnail: one frame of the video at `at` seconds, 1280 x 720, PNG.
 * @param {string} video
 * @param {string} out
 * @param {number} [at]
 */
export function thumbArgs(video, out, at = THUMB_AT) {
  return ['-y', '-v', 'error', '-ss', at.toFixed(3), '-i', video, '-frames:v', '1', '-vf', 'scale=1280:720:flags=lanczos,setsar=1', '-an', '-c:v', 'png', '-update', '1', '-f', 'image2', out];
}

// ---------------------------------------------------------------------------------------------------------------------
// Names and checks of the outputs.

/** @param {string} lang */
export const outputNames = (lang) => ({ video: `promo-${lang}.mp4`, thumb: `promo-${lang}-thumb.png` });

/**
 * The name something is written to first. It is never the final name, and ends in `.part` so no player or upload picks it up.
 * @param {string} finalPath
 */
export const tempName = (finalPath) => `${finalPath}.part`;

/**
 * The top-level boxes of an MP4, from its first bytes: [type, offset] in file order.
 * @param {Uint8Array} bytes
 */
export function topBoxes(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  /** @type {[string, number][]} */
  const out = [];
  let at = 0;
  while (at + 8 <= bytes.length) {
    let size = view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    out.push([type, at]);
    if (size === 1) {
      if (at + 16 > bytes.length) break;
      size = Number(view.getBigUint64(at + 8));
    } else if (size === 0) break;
    if (size < 8) break;
    at += size;
  }
  return out;
}

/**
 * ffprobe's JSON (`-show_format -show_streams`) and the file's first bytes against AC-1.
 * @param {any} probe
 * @param {Uint8Array} bytes
 */
export function videoProblems(probe, bytes) {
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
  if (!(dur >= 30 && dur <= 60)) out.push(`duration ${dur} s, want 30 to 60`);
  else if (Math.abs(dur - TARGET_S) > 0.5) out.push(`duration ${dur} s, want ${TARGET_S} +- 0.5`);
  const boxes = topBoxes(bytes);
  const moov = boxes.find(([t]) => t === 'moov');
  const mdat = boxes.find(([t]) => t === 'mdat');
  if (!moov || !mdat || moov[1] > mdat[1]) out.push('moov is not before mdat (no +faststart)');
  return out;
}

/**
 * A PNG against AC-1: 1280 x 720 (from its IHDR) and under 2 MB.
 * @param {Uint8Array} bytes
 */
export function thumbProblems(bytes) {
  /** @type {string[]} */
  const out = [];
  const sig = [0x89, 0x50, 0x4e, 0x47];
  if (bytes.length < 24 || sig.some((b, i) => bytes[i] !== b)) return ['not a PNG'];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const w = view.getUint32(16);
  const h = view.getUint32(20);
  if (w !== 1280 || h !== 720) out.push(`thumbnail ${w}x${h}, want 1280x720`);
  if (bytes.length >= 2 * 1024 * 1024) out.push(`thumbnail is ${bytes.length} bytes, want under 2 MB`);
  return out;
}
