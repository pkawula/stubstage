// @ts-check
// The pure parts of `pnpm clips` (scripts/clips.mjs): the clip list, argument parsing, the AI-host guard rules, the frame
// lists, the ffmpeg arguments and the manifest. No I/O here, so vitest covers it (clips-lib.test.ts).

/**
 * @typedef {{ slug: string, name: string, shows: string, caption: string, path: string, build: 'prod' | 'e2e', poster: number }} Clip
 * `poster`: where the poster frame is taken, as a share of the clip length (0 to 1).
 */

/** The six clips, in tab order. `path` is the lab case the clip is recorded on (D-13, D-14). */
/** @type {readonly Clip[]} */
export const CLIPS = [
  { slug: 'sequences', name: 'Sequences', shows: 'Polling gets pending, pending, then done', caption: 'Each poll gets the next cue: pending, pending, then done.', path: '/cases/sequences/time-polling', build: 'prod', poster: 0.8 },
  { slug: 'streams', name: 'Streams', shows: 'A streamed reply that breaks halfway', caption: 'Three chunks arrive, then the stream fails.', path: '/cases/streams/error-after-n', build: 'prod', poster: 0.8 },
  { slug: 'record', name: 'Record', shows: 'Real traffic turned into mocks', caption: 'Record the page, pick requests, save them as mocks.', path: '/cases/basics/fetch-json', build: 'prod', poster: 0.8 },
  { slug: 'api-checks', name: 'API checks', shows: 'A mock that breaks the API file', caption: 'Import your OpenAPI file and see which mocks do not fit.', path: '/lab/api', build: 'prod', poster: 0.8 },
  { slug: 'log', name: 'Log', shows: 'Who answered: mock, cue or real server', caption: 'The log names the mock and cue behind each response.', path: '/cases/sequences/order-after-real', build: 'prod', poster: 0.8 },
  { slug: 'ai', name: 'AI', shows: 'Scenarios written from your API', caption: 'Use your own key, review each scenario, then approve.', path: '/cases/basics/fetch-json', build: 'e2e', poster: 0.8 },
];
export const SLUGS = CLIPS.map((c) => c.slug);

export const WIDTH = 1280;
export const HEIGHT = 720;
export const PAGE_W = 880;
export const PANEL_W = 400;
export const FPS = 30;
export const MIN_S = 5;
export const MAX_S = 12;
/** Each video file must stay under this (AC-3). */
export const VIDEO_BUDGET = 1.5 * 1024 * 1024;
export const POSTER_BUDGET = 80 * 1024;
/** The end of each clip fades back to its first frame, so the loop has no jump. */
export const LOOP_FADE_S = 0.5;
export const HOSTED_LAB = 'https://lab.stubstage.com';
export const MIN_FFMPEG = 6;
export const FFMPEG_HINT = 'pnpm clips needs ffmpeg 6 or newer. Install it (macOS: `brew install ffmpeg`, Debian/Ubuntu: `sudo apt install ffmpeg`) or set FFMPEG_PATH to the binary.';

/**
 * `pnpm clips [--local] [slug...]`. Unknown flags and slugs are errors.
 * @param {string[]} argv
 * @returns {{ ok: true, local: boolean, slugs: string[] } | { ok: false, error: string }}
 */
export function parseArgs(argv) {
  let local = false;
  /** @type {string[]} */
  const slugs = [];
  for (const a of argv) {
    if (a === '--local') local = true;
    else if (a.startsWith('-')) return { ok: false, error: `unknown option ${a}. Usage: pnpm clips [--local] [${SLUGS.join('|')}...]` };
    else if (!SLUGS.includes(a)) return { ok: false, error: `unknown clip "${a}". Clips: ${SLUGS.join(', ')}` };
    else if (!slugs.includes(a)) slugs.push(a);
  }
  return { ok: true, local, slugs: slugs.length ? SLUGS.filter((s) => slugs.includes(s)) : [...SLUGS] };
}

/**
 * The major version from `ffmpeg -version` output, or null when it cannot be read.
 * @param {string} out
 */
export function ffmpegMajor(out) {
  const m = /^ffmpeg version n?(\d+)(?:\.\d+)*/m.exec(out);
  return m ? Number(m[1]) : null;
}

/**
 * Whether ffmpeg can be used, from the result of running `<bin> -version`. `error` is set when it could not start.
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

/**
 * The AI provider hosts, from a built manifest: its optional host permissions without the all-sites patterns.
 * @param {{ optional_host_permissions?: string[] }} manifest
 */
export function aiHostsOf(manifest) {
  return (manifest.optional_host_permissions ?? [])
    .filter((p) => !/^\w+:\/\/\*\//.test(p))
    .map((p) => new URL(p.replace('/*', '/')).host);
}

/** Ollama's local address (the e2e build fakes it; a real call must never happen). */
export const OLLAMA_HOSTS = ['localhost:11434', '127.0.0.1:11434', '[::1]:11434'];

/**
 * Chrome `--host-resolver-rules`: every AI host (and its subdomains) and Ollama go to the local catch-all on `port`.
 * @param {string[]} hosts
 * @param {number} port
 */
export function resolverRules(hosts, port) {
  const to = `127.0.0.1:${port}`;
  return [...hosts.flatMap((h) => [`MAP ${h} ${to}`, `MAP *.${h} ${to}`]), ...OLLAMA_HOSTS.map((h) => `MAP ${h} ${to}`)].join(', ');
}

/**
 * Whether a request URL goes to an AI provider host or to Ollama.
 * @param {string} url
 * @param {string[]} hosts
 */
export function isAiRequest(url, hosts) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (OLLAMA_HOSTS.includes(u.host)) return true;
  return hosts.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
}

/**
 * An ffconcat list that shows each captured frame from its time until the next one, from `t0` to `t1` (seconds).
 * A frame before `t0` is the picture at `t0`; frames after `t1` are dropped. Screencasts send a frame only when the
 * picture changes, so the last one stays on screen until `t1`.
 * @param {{ file: string, ts: number }[]} frames
 * @param {number} t0
 * @param {number} t1
 */
export function concatList(frames, t0, t1) {
  const sorted = [...frames].sort((a, b) => a.ts - b.ts);
  const before = sorted.filter((f) => f.ts <= t0).at(-1);
  const shown = [...(before ? [{ ...before, ts: t0 }] : []), ...sorted.filter((f) => f.ts > t0 && f.ts < t1)];
  if (!shown.length) throw new Error('no frames between the start and the end of the clip');
  const lines = ['ffconcat version 1.0'];
  shown.forEach((f, i) => {
    const end = shown[i + 1]?.ts ?? t1;
    lines.push(`file '${f.file.replace(/'/g, "'\\''")}'`, `duration ${Math.max(end - Math.max(f.ts, t0), 0.001).toFixed(3)}`);
  });
  // The concat demuxer ignores the last duration unless the last file is listed again.
  lines.push(`file '${shown.at(-1)?.file.replace(/'/g, "'\\''")}'`);
  return lines.join('\n') + '\n';
}

/**
 * The master clip: page and panel side by side (880 + 400 = 1280 x 720), constant frame rate, `seconds` long, and the
 * last LOOP_FADE_S fading into the first frame. Lossless-ish H.264, no audio.
 * @param {{ page: string, panel: string, seconds: number, out: string }} o  page and panel are ffconcat lists
 */
export function masterArgs({ page, panel, seconds, out }) {
  const fadeAt = (seconds - LOOP_FADE_S).toFixed(3);
  const holdFrames = Math.round(LOOP_FADE_S * FPS);
  const filter = [
    `[0:v]fps=${FPS},scale=${PAGE_W}:${HEIGHT}:flags=lanczos,setsar=1[p]`,
    `[1:v]fps=${FPS},scale=${PANEL_W}:${HEIGHT}:flags=lanczos,setsar=1[s]`,
    `[p][s]hstack=inputs=2,trim=duration=${seconds.toFixed(3)},setpts=PTS-STARTPTS,split=2[m][f]`,
    `[f]trim=end_frame=1,loop=loop=${holdFrames}:size=1:start=0,setpts=N/${FPS}/TB[first]`,
    `[m][first]xfade=transition=fade:duration=${LOOP_FADE_S}:offset=${fadeAt},format=yuv420p[v]`,
  ].join(';');
  return ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', page, '-f', 'concat', '-safe', '0', '-i', panel, '-filter_complex', filter, '-map', '[v]', '-an', '-c:v', 'libx264', '-preset', 'veryslow', '-crf', '8', '-r', String(FPS), out];
}

/** Trim and scale shared by the web formats. */
const trimScale = (/** @type {{ start?: number, duration: number }} */ t) => ['-ss', (t.start ?? 0).toFixed(3), '-t', t.duration.toFixed(3)];
const SCALE = `scale=${WIDTH}:${HEIGHT}:flags=lanczos,setsar=1,format=yuv420p`;

/**
 * WebM, VP9, no audio.
 * @param {string} master
 * @param {string} out
 * @param {{ start?: number, duration: number }} trim
 */
export function webmArgs(master, out, trim) {
  return ['-y', '-v', 'error', ...trimScale(trim), '-i', master, '-vf', SCALE, '-an', '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '42', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '1', '-pix_fmt', 'yuv420p', '-r', String(FPS), out];
}

/**
 * MP4, H.264 yuv420p, moov atom first (+faststart), no audio.
 * @param {string} master
 * @param {string} out
 * @param {{ start?: number, duration: number }} trim
 */
export function mp4Args(master, out, trim) {
  return ['-y', '-v', 'error', ...trimScale(trim), '-i', master, '-vf', SCALE, '-an', '-c:v', 'libx264', '-preset', 'veryslow', '-crf', '28', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-r', String(FPS), out];
}

/**
 * The poster frame: one frame at `at` seconds, 1280x720, as PNG. Chromium turns it into the WebP poster (Homebrew's
 * ffmpeg has no WebP encoder, Chromium always has one).
 * @param {string} master
 * @param {string} out  a .png file
 * @param {number} at
 */
export function posterArgs(master, out, at) {
  return ['-y', '-v', 'error', '-ss', at.toFixed(3), '-i', master, '-frames:v', '1', '-vf', `scale=${WIDTH}:${HEIGHT}:flags=lanczos,setsar=1`, '-an', '-c:v', 'png', out];
}

/**
 * The manifest entry of a clip after recording: `seconds` is the clip length rounded to whole seconds.
 * @param {Clip} clip
 * @param {number} seconds
 */
export const entryOf = (clip, seconds) => ({ slug: clip.slug, name: clip.name, shows: clip.shows, caption: clip.caption, seconds: Math.round(seconds), path: clip.path });

/**
 * The new clips.json: entries made now replace the old ones, the rest stay, in CLIPS order.
 * @param {any[]} old  the current clips.json
 * @param {Map<string, number>} made  slug -> clip length in seconds
 */
export function buildManifest(old, made) {
  return CLIPS.map((clip) => {
    const seconds = made.get(clip.slug);
    if (seconds !== undefined) return entryOf(clip, seconds);
    const kept = (Array.isArray(old) ? old : []).find((e) => e?.slug === clip.slug);
    // Not re-made: keep its length, but the text and the lab path come from CLIPS.
    return entryOf(clip, kept?.seconds ?? 0);
  });
}

/**
 * Problems in a manifest: the six slugs in order, every field, lengths 5 to 12 s.
 * @param {any} manifest
 */
export function manifestProblems(manifest) {
  const problems = [];
  const list = Array.isArray(manifest) ? manifest : [];
  if (list.map((c) => c?.slug).join() !== SLUGS.join()) problems.push(`clips.json lists ${list.map((c) => c?.slug).join(', ')}, want ${SLUGS.join(', ')}`);
  for (const c of list) {
    for (const k of ['name', 'shows', 'caption']) if (typeof c?.[k] !== 'string' || !c[k]) problems.push(`clips.json ${c?.slug}: no ${k}`);
    if (typeof c?.path !== 'string' || !c.path.startsWith('/')) problems.push(`clips.json ${c?.slug}: no lab path`);
    if (!(c?.seconds >= MIN_S && c.seconds <= MAX_S)) problems.push(`clips.json ${c?.slug}: ${c?.seconds} s, want ${MIN_S} to ${MAX_S}`);
  }
  return problems;
}
