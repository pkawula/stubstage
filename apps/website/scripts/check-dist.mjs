// @ts-check
// CI check after a build: `node apps/website/scripts/check-dist.mjs` after `pnpm --filter @stubstage/website build`.
// - Fonts are our own woff2 files, and nothing points to a third-party host for scripts, styles, fonts or images (AC-2).
// - Every page has the shared head tags (AC-3).
// - The generated wrangler config: name, workers.dev, previews and the one custom domain (AC-2c).
// - Every page has the Open Graph and Twitter tags, og.png is brand/social.png (AC-9).
// - Scripts (gh-38 AC-14): / and /playground ship one module script each, other pages none; per page, the entry plus every chunk
//   it imports is under 12 KB (/) or 16 KB (/playground) gzipped, with no valibot or re2js code. Six WebP posters of 1280x720 under 80 KB, no autoplay (AC-10).
// - Clips (gh-37b AC-3): each slug has a WebM (VP9) and an MP4 (H.264, moov first) of 1280x720, 5 to 12 s, no audio
//   track, each under 1.5 MB, read from the files themselves (no ffmpeg in CI).
// - Docs (gh-39a AC-7, AC-8): the 14 docs pages (/docs and /docs/*) ship one module script each (inline or a file) under 8 KB gzipped
//   with the chunks it imports; their `main` is the only thing Pagefind indexes; the search engine files are in dist/pagefind, loaded
//   only on the first search input (never linked or preloaded by a page), and Pagefind's own UI files are not shipped.
// - Compare (gh-40a AC-8): /compare and the three /compare/<tool> pages have their titles, no script and no cookie-setting code; no built page holds
//   placeholder text ([CHECK, [DATE], [N], TODO, TBD).
// - Articles (gh-40b AC-7): /articles and the four /articles/<slug> pages have their titles, no script, no cookie-setting code, no image or embed, and every
//   link of their Related list is a page of the build.
// - Security headers (150c F-08): dist/client/_headers has the CSP and the three plain headers for /*; no page has an inline script or an inline event handler (the CSP has no 'unsafe-inline' for scripts).
// - Third-party notices (gh-45b AC-5): THIRD_PARTY_NOTICES.txt has a licence text for exactly the packages of scripts/notices-data/, and for every font and pagefind/.
// - The sitemap lists /, /playground, /privacy, the docs pages, the compare pages and the articles but not the 404 page, robots.txt allows all (AC-5, AC-9).
import { readdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { extname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { headersFileProblems } from './security-headers.mjs';
import { NOTICES_FILE, parseNotices, readExpected } from '../../extension/scripts/notices.mjs';

const root = fileURLToPath(new URL('../dist/client', import.meta.url));
const sourceOfDist = (/** @type {string} */ p) => fileURLToPath(new URL(`../dist/${p}`, import.meta.url));
const TEXT = new Set(['.html', '.css', '.js', '.mjs', '.json', '.svg', '.xml', '.txt']);
const BAD = /fonts\.googleapis|fonts\.gstatic/i;
/** The site's own host: allowed in <link rel="canonical"> only in practice, nothing fetches it. */
const OWN_HOSTS = new Set(['stubstage.com']);
export const OG_IMAGE = 'https://stubstage.com/og.png';
export const HOME_TITLE = 'Stubstage: decide what your API says next';
export const CLIP_SLUGS = ['sequences', 'streams', 'record', 'api-checks', 'log', 'ai'];
export const JS_BUDGET = 12 * 1024;
export const PLAYGROUND_TITLE = 'Playground: try a Stubstage sequence';
export const DOCS_BUDGET = 8 * 1024;
/** The docs pages of this build: their file in dist/client and their title. */
export const DOCS_FILES = {
  'docs.html': 'Install Stubstage: docs',
  'docs/first-mock.html': 'Your first mock: Stubstage docs',
  'docs/test-lab.html': 'Test lab: Stubstage docs',
  'docs/sequences.html': 'Sequences: Stubstage docs',
  'docs/streams.html': 'Streams: Stubstage docs',
  'docs/match-requests.html': 'Match requests: Stubstage docs',
  'docs/record-and-import.html': 'Record and import: Stubstage docs',
  'docs/api-checks.html': 'API checks: Stubstage docs',
  'docs/ai-scenarios.html': 'AI scenarios: Stubstage docs',
  'docs/where-keys-are-kept.html': 'Where keys are kept: Stubstage docs',
  'docs/playwright.html': 'Playwright: Stubstage docs',
  'docs/cypress.html': 'Cypress: Stubstage docs',
  'docs/mcp.html': 'MCP server: Stubstage docs',
  'docs/limits.html': 'Limits: Stubstage docs',
};
/** The comparison pages of this build: their file in dist/client and their title (gh-40a AC-2, AC-7). */
export const COMPARE_FILES = {
  'compare.html': 'Compare Stubstage',
  'compare/requestly.html': 'Stubstage or Requestly? Compared',
  'compare/tweak.html': 'Stubstage or Tweak? Compared',
  'compare/mokku.html': 'Stubstage or Mokku? Compared',
};
/** The article pages of this build: their file in dist/client and their title (gh-40b AC-2, AC-6). */
export const ARTICLE_FILES = {
  'articles.html': 'Articles: Stubstage',
  'articles/mock-api-response-in-chrome.html': 'How to mock an API response in Chrome: Stubstage',
  'articles/test-polling.html': 'How to test polling: Stubstage',
  'articles/test-websocket-without-backend.html': 'How to test a WebSocket without a backend: Stubstage',
  'articles/test-streaming-ai-reply-that-fails.html': 'How to test a streaming AI reply that fails: Stubstage',
};
/** The file of dist/client a site path is built to: `/docs` is docs.html, `/docs/streams` is docs/streams.html. */
export const builtFile = (/** @type {string} */ href) => `${href.replace(/^\/+|\/+$/g, '')}.html`;
/** Text that means a page is not finished (gh-40a AC-8). */
export const PLACEHOLDERS = ['[CHECK', '[DATE]', '[N]', 'TODO', 'TBD'];
/** Problems of unfinished text in a built page or a content source. */
export function placeholderProblems(/** @type {string} */ text, /** @type {string} */ file) {
  return PLACEHOLDERS.filter((p) => text.includes(p)).map((p) => `${file}: has placeholder text "${p}"`);
}
/** Problems in a comparison page's title and links: no script (scriptProblems), no image or embed. */
export function compareProblems(/** @type {string} */ html, /** @type {string} */ file) {
  const problems = [];
  const title = /** @type {Record<string, string>} */ (COMPARE_FILES)[file];
  if (!html.includes(`<title>${title}</title>`)) problems.push(`${file}: title is not "${title}"`);
  if (/<(?:img|picture|video|iframe)\b/i.test(html)) problems.push(`${file}: has an image or embed (no competitor logos or screenshots)`);
  return problems;
}
/**
 * Problems in an article page (gh-40b AC-7): title, no image or embed, no cookie code, and every Related link is a built page.
 * `exists` says whether a file is in dist/client.
 */
export function articleProblems(/** @type {string} */ html, /** @type {string} */ file, /** @type {(file: string) => boolean} */ exists) {
  const problems = [];
  const title = /** @type {Record<string, string>} */ (ARTICLE_FILES)[file];
  if (!html.includes(`<title>${title}</title>`)) problems.push(`${file}: title is not "${title}"`);
  if (/<(?:img|picture|video|iframe)\b/i.test(html)) problems.push(`${file}: has an image or embed`);
  if (/document\.cookie/.test(html)) problems.push(`${file}: touches document.cookie`);
  if (file !== 'articles.html') {
    const related = /<nav\b[^>]*aria-label="Related"[^>]*>([\s\S]*?)<\/nav>/.exec(html)?.[1];
    if (related === undefined) problems.push(`${file}: no Related list`);
    for (const [, href] of (related ?? '').matchAll(/<a\b[^>]*\shref="([^"]*)"/g)) {
      if (!href?.startsWith('/') || !exists(builtFile(href))) problems.push(`${file}: Related link ${href} is not a page of the build`);
    }
  }
  return problems;
}
/** The homepage links to the npm section of the Install page, and the built page has that anchor (npm-on-site AC-4). */
export function anchorProblems(/** @type {string} */ home, /** @type {string} */ install) {
  const id = 'install-the-npm-package';
  if (!home.includes(`href="/docs#${id}"`)) return [`index.html: no link to /docs#${id}`];
  return new RegExp(`\\sid="${id}"`).test(install) ? [] : [`docs.html: no id="${id}", which index.html links to`];
}
/** The pages that ship one module script, with their title and the budget for all their JS together, gzipped (gh-38 AC-14). */
export const SCRIPT_PAGES = {
  'index.html': { title: HOME_TITLE, budget: JS_BUDGET },
  'playground.html': { title: PLAYGROUND_TITLE, budget: 16 * 1024 },
  ...Object.fromEntries(Object.entries(DOCS_FILES).map(([file, title]) => [file, { title, budget: DOCS_BUDGET }])),
};
/** Code that must never reach a browser: the validator (valibot) and the regex engine (re2js). Their minified code keeps these strings. */
export const CLIENT_FORBIDDEN = ['~standard', '~run', 'RE2JS', 'valibot'];
export const POSTER_BUDGET = 80 * 1024;
export const VIDEO_BUDGET = 1.5 * 1024 * 1024;
export const CLIP_MIN_S = 5;
export const CLIP_MAX_S = 12;
export const PROD_ROUTES = [{ pattern: 'stubstage.com', custom_domain: true }];

/** The host of an absolute or protocol-relative http(s) URL, else null (a path, data: and the like). */
function hostOf(/** @type {string} */ ref) {
  const url = ref.trim();
  if (!/^(?:https?:)?\/\//i.test(url)) return null;
  try {
    return new URL(url, 'https://page.invalid').host.toLowerCase();
  } catch {
    return '?';
  }
}

const foreign = (/** @type {string} */ ref) => {
  const host = hostOf(ref);
  return host !== null && !OWN_HOSTS.has(host);
};

/** `<script src>`, `<link href>`, `<img src>` and `<source srcset>` values that point to another host. */
export function foreignHtmlRefs(/** @type {string} */ html) {
  const out = [];
  const attrs = [['script', 'src'], ['link', 'href'], ['img', 'src'], ['img', 'srcset'], ['source', 'srcset'], ['source', 'src'], ['iframe', 'src'], ['video', 'src'], ['video', 'poster'], ['audio', 'src']];
  for (const [tag, attr] of attrs) {
    for (const [t] of html.matchAll(new RegExp(`<${tag}\\b[^>]*>`, 'gi'))) {
      const m = new RegExp(`\\s${attr}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(t);
      if (!m) continue;
      const value = m[1] ?? m[2] ?? m[3] ?? '';
      const refs = attr === 'srcset' ? value.split(',').map((s) => s.trim().split(/\s+/)[0] ?? '') : [value];
      for (const ref of refs) if (foreign(ref)) out.push(`<${tag} ${attr}="${ref}">`);
    }
  }
  return out;
}

/** CSS `url()` and `@import` values that point to another host. */
export function foreignCssRefs(/** @type {string} */ css) {
  const out = [];
  for (const m of css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi)) {
    const ref = m[1] ?? m[2] ?? m[3] ?? '';
    if (foreign(ref)) out.push(`url(${ref})`);
  }
  for (const m of css.matchAll(/@import\s+(?:url\()?\s*["']?([^"')\s;]+)/gi)) {
    if (foreign(m[1] ?? '')) out.push(`@import ${m[1]}`);
  }
  return out;
}

/** The only place a Donate link may go (#48); the same as `DONATE_URL` in packages/core (a test compares them). */
export const DONATE_URL = 'https://buycoffee.to/stubstage';

/** Problems in the links of one page whose text says "Donate" (#48 AC-2). */
export function donateProblems(/** @type {string} */ html, /** @type {string} */ file) {
  const problems = [];
  for (const [, attrs = '', inner = ''] of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    if (!/donate/i.test(inner.replace(/<[^>]*>/g, ''))) continue;
    const href = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    const value = href?.[1] ?? href?.[2] ?? href?.[3];
    if (value !== DONATE_URL) problems.push(`${file}: Donate link goes to ${value ?? 'nowhere'}, not ${DONATE_URL}`);
  }
  return problems;
}

/** Problems in the shared head of one page (AC-3). `file` names the page in messages. */
export function headProblems(/** @type {string} */ html, /** @type {string} */ file) {
  const problems = [];
  if (!/<html\b[^>]*\slang="en"/i.test(html)) problems.push(`${file}: no lang="en"`);
  if (!/<meta\b[^>]*name="viewport"/i.test(html)) problems.push(`${file}: no viewport meta`);
  if (!/<title>[^<]+<\/title>/i.test(html)) problems.push(`${file}: no title`);
  if (!/<meta\b[^>]*name="description"[^>]*content="[^"]+"/i.test(html)) problems.push(`${file}: no meta description`);
  if (!/<link\b[^>]*rel="canonical"[^>]*href="https:\/\/stubstage\.com\/[^"]*"/i.test(html)) problems.push(`${file}: no canonical on https://stubstage.com/`);
  if (!/<link\b[^>]*rel="icon"[^>]*type="image\/svg\+xml"/i.test(html)) problems.push(`${file}: no SVG favicon`);
  if (!/<nav\b[^>]*aria-label="Main"/i.test(html)) problems.push(`${file}: no nav aria-label="Main"`);
  problems.push(...donateProblems(html, file));
  if (/document\.cookie/.test(html)) problems.push(`${file}: touches document.cookie`);
  problems.push(...socialProblems(html, file));
  return problems;
}

/** The content of the first `<meta>` tag that has `key="name"`. */
const metaContent = (/** @type {string} */ html, /** @type {'property' | 'name'} */ key, /** @type {string} */ name) => {
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    if (new RegExp(`\\s${key}="${name}"`).test(tag)) return /\scontent="([^"]*)"/.exec(tag)?.[1];
  }
  return undefined;
};

/** Problems in the Open Graph and Twitter tags of one page (AC-9). */
export function socialProblems(/** @type {string} */ html, /** @type {string} */ file) {
  const problems = [];
  const canonical = /<link\b[^>]*rel="canonical"[^>]*href="([^"]*)"/i.exec(html)?.[1];
  const title = /<title>([^<]*)<\/title>/i.exec(html)?.[1];
  const description = metaContent(html, 'name', 'description');
  /** @type {[string, string, string | undefined][]} */
  const want = [
    ['property', 'og:title', title],
    ['property', 'og:description', description],
    ['property', 'og:url', canonical],
    ['property', 'og:type', 'website'],
    ['property', 'og:image', OG_IMAGE],
    ['property', 'og:image:width', '1200'],
    ['property', 'og:image:height', '630'],
    ['name', 'twitter:card', 'summary_large_image'],
    ['name', 'twitter:image', OG_IMAGE],
  ];
  for (const [key, name, value] of want) {
    if (value === undefined) continue; // the title, description or canonical itself is missing: headProblems says so
    const got = metaContent(html, /** @type {'property' | 'name'} */ (key), name);
    if (got === undefined || got === '' || got !== value) problems.push(`${file}: ${name} is ${JSON.stringify(got)}, want ${JSON.stringify(value)}`);
  }
  if (!metaContent(html, 'property', 'og:image:alt')) problems.push(`${file}: no og:image:alt`);
  return problems;
}

/** Problems in the page titles and scripts: the landing page and the playground ship one module script each, other pages none (gh-38 AC-14). */
export function scriptProblems(/** @type {string} */ html, /** @type {string} */ file) {
  const problems = [];
  const scripts = [...html.matchAll(/<script\b[^>]*>/gi)];
  const page = /** @type {Record<string, {title: string, budget: number}>} */ (SCRIPT_PAGES)[file];
  if (page) {
    if (!new RegExp(`<title>${page.title}</title>`).test(html)) problems.push(`${file}: title is not "${page.title}"`);
    if (scripts.length !== 1) problems.push(`${file}: want one script, found ${scripts.length}`);
    else if (!/\stype="module"/.test(scripts[0]?.[0] ?? '')) problems.push(`${file}: the script is not a module`);
  } else if (scripts.length) {
    problems.push(`${file}: has a script, only ${Object.keys(SCRIPT_PAGES).join(' and ')} may`);
  }
  if (/\sautoplay\b/i.test(html)) problems.push(`${file}: has an autoplay attribute`);
  return problems;
}

/** `/_astro/x.js` and the files it imports (static or dynamic), found in the code. `read` gives a file's code by its URL path. */
export function jsGraph(/** @type {string} */ entry, /** @type {(path: string) => string | undefined} */ read) {
  /** @type {Map<string, string>} */
  const code = new Map();
  const missing = [];
  const queue = [entry];
  while (queue.length) {
    const at = /** @type {string} */ (queue.pop());
    if (code.has(at)) continue;
    const text = read(at);
    if (text === undefined) {
      missing.push(at);
      continue;
    }
    code.set(at, text);
    for (const m of text.matchAll(/(?:\bfrom|\bimport)\s*["']([^"']+\.js)["']|\bimport\(\s*["']([^"']+\.js)["']\s*\)/g)) {
      const spec = m[1] ?? m[2] ?? '';
      queue.push(spec.startsWith('/') ? spec : new URL(spec, `http://x${at}`).pathname);
    }
  }
  return { code, missing };
}

/** The code of a page's one module script, inline or a file, and every file it imports. Empty when the page has no script. */
export function pageGraph(/** @type {string} */ html, /** @type {(path: string) => string | undefined} */ read) {
  const tag = /<script\b([^>]*)>([\s\S]*?)<\/script>/i.exec(html);
  const src = /\ssrc="([^"]+)"/i.exec(tag?.[1] ?? '')?.[1];
  if (src) return jsGraph(src, read);
  /** @type {Map<string, string>} */
  const code = new Map();
  const missing = [];
  if (tag?.[2]) {
    code.set('(inline script)', tag[2]);
    for (const m of tag[2].matchAll(/(?:\bfrom|\bimport)\s*["'](\/[^"']+\.js)["']/g)) {
      const g = jsGraph(m[1] ?? '', read);
      for (const [k, v] of g.code) code.set(k, v);
      missing.push(...g.missing);
    }
  }
  return { code, missing };
}

/** Problems in one page's JS: the entry and every chunk it imports, gzipped, under the page's budget, with no valibot or re2js. */
export function pageJsProblems(/** @type {string} */ html, /** @type {string} */ file, /** @type {(path: string) => string | undefined} */ read) {
  const page = /** @type {Record<string, {title: string, budget: number}>} */ (SCRIPT_PAGES)[file];
  if (!page) return [];
  const { code, missing } = pageGraph(html, read);
  if (!code.size && !missing.length) return [];
  const problems = missing.map((m) => `${file}: ${m} is not in dist/`);
  /** @type {Record<string, number>} */
  const sizes = {};
  for (const [path, text] of code) {
    sizes[path] = gzipSync(text).length;
    const bad = CLIENT_FORBIDDEN.filter((f) => text.includes(f));
    if (bad.length) problems.push(`${file}: ${path} has ${bad.join(', ')} (valibot or re2js code in client JS)`);
  }
  problems.push(...jsBudgetProblems(sizes, page.budget).map((p) => `${file}: ${p}`));
  return problems;
}

/** Problems in the script size: all JS together, gzipped, under the budget (12 KB unless told). `sizes` maps a name to its gzipped bytes. */
export function jsBudgetProblems(/** @type {Record<string, number>} */ sizes, budget = JS_BUDGET) {
  const total = Object.values(sizes).reduce((a, b) => a + b, 0);
  return total > budget ? [`JS is ${total} bytes gzipped, budget ${budget}`] : [];
}

/** Width and height of a WebP file (lossy, lossless or extended), or null. */
export function webpSize(/** @type {Uint8Array} */ b) {
  const str = (/** @type {number} */ at, /** @type {number} */ n) => String.fromCharCode(...b.subarray(at, at + n));
  if (b.length < 30 || str(0, 4) !== 'RIFF' || str(8, 4) !== 'WEBP') return null;
  const chunk = str(12, 4);
  if (chunk === 'VP8 ') return { width: (b[26] | (b[27] << 8)) & 0x3fff, height: (b[28] | (b[29] << 8)) & 0x3fff };
  if (chunk === 'VP8L') {
    const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8X') return { width: (b[24] | (b[25] << 8) | (b[26] << 16)) + 1, height: (b[27] | (b[28] << 8) | (b[29] << 16)) + 1 };
  return null;
}

/** The four-character code at `at`. */
const fourCc = (/** @type {Uint8Array} */ b, /** @type {number} */ at) => String.fromCharCode(...b.subarray(at, at + 4));

/**
 * What an MP4 file holds: its length, its tracks (handler, codec, size) and whether the moov box comes before the
 * media data (+faststart). Null when it is not an MP4 file.
 * @param {Uint8Array} b
 * @returns {{ seconds: number, moovFirst: boolean, tracks: { handler: string, codec: string, width: number, height: number }[] } | null}
 */
export function mp4Info(b) {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  /** @returns {{ type: string, start: number, end: number }[]} */
  const boxes = (/** @type {number} */ from, /** @type {number} */ to) => {
    const out = [];
    for (let at = from; at + 8 <= to; ) {
      let size = view.getUint32(at);
      let head = 8;
      if (size === 1) {
        size = Number(view.getBigUint64(at + 8));
        head = 16;
      } else if (size === 0) size = to - at;
      if (size < head || at + size > to) break;
      out.push({ type: fourCc(b, at + 4), start: at + head, end: at + size });
      at += size;
    }
    return out;
  };
  const top = boxes(0, b.length);
  if (top[0]?.type !== 'ftyp') return null;
  const moov = top.find((x) => x.type === 'moov');
  const mdat = top.findIndex((x) => x.type === 'mdat');
  if (!moov) return null;
  const child = (/** @type {{ start: number, end: number } | undefined} */ box, /** @type {string} */ type) => (box ? boxes(box.start, box.end).find((x) => x.type === type) : undefined);
  const mvhd = child(moov, 'mvhd');
  if (!mvhd) return null;
  const v1 = b[mvhd.start] === 1;
  const timescale = view.getUint32(mvhd.start + (v1 ? 20 : 12));
  const duration = v1 ? Number(view.getBigUint64(mvhd.start + 24)) : view.getUint32(mvhd.start + 16);
  const tracks = boxes(moov.start, moov.end)
    .filter((x) => x.type === 'trak')
    .map((trak) => {
      const tkhd = child(trak, 'tkhd');
      const mdia = child(trak, 'mdia');
      const hdlr = child(mdia, 'hdlr');
      const stsd = child(child(child(mdia, 'minf'), 'stbl'), 'stsd');
      return {
        handler: hdlr ? fourCc(b, hdlr.start + 8) : '',
        codec: stsd ? fourCc(b, stsd.start + 12) : '',
        width: tkhd ? view.getUint32(tkhd.end - 8) / 65536 : 0,
        height: tkhd ? view.getUint32(tkhd.end - 4) / 65536 : 0,
      };
    });
  return { seconds: timescale ? duration / timescale : 0, moovFirst: mdat === -1 || top.indexOf(moov) < mdat, tracks };
}

/**
 * What a WebM file holds: its doc type, length and tracks (type 1 video, 2 audio; codec; size). Null when it is not EBML.
 * @param {Uint8Array} b
 * @returns {{ docType: string, seconds: number, tracks: { type: number, codec: string, width: number, height: number }[] } | null}
 */
export function webmInfo(b) {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  /** A variable-length integer at `at`: its length, its value with the marker bit (ids) and without it (sizes). */
  const vint = (/** @type {number} */ at) => {
    const first = b[at] ?? 0;
    let len = 1;
    while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
    if (len > 8 || at + len > b.length) return null;
    let raw = 0;
    for (let i = 0; i < len; i++) raw = raw * 256 + (b[at + i] ?? 0);
    // The value without the marker bit, built byte by byte (raw loses precision past 2^53 for 8-byte sizes).
    const mask = 0xff >> len;
    let value = first & mask;
    let unknown = value === mask;
    for (let i = 1; i < len; i++) {
      value = value * 256 + (b[at + i] ?? 0);
      unknown &&= b[at + i] === 0xff;
    }
    return { len, raw, value, unknown };
  };
  const uint = (/** @type {number} */ at, /** @type {number} */ n) => {
    let v = 0;
    for (let i = 0; i < n; i++) v = v * 256 + (b[at + i] ?? 0);
    return v;
  };
  /** @type {Record<number, true>} */
  const MASTER = { 0x1a45dfa3: true, 0x18538067: true, 0x1549a966: true, 0x1654ae6b: true, 0xae: true, 0xe0: true };
  const info = { docType: '', seconds: 0, tracks: /** @type {{ type: number, codec: string, width: number, height: number }[]} */ ([]) };
  let scale = 1_000_000;
  let duration = 0;
  /** @type {{ type: number, codec: string, width: number, height: number } | undefined} */
  let track;
  const walk = (/** @type {number} */ from, /** @type {number} */ to) => {
    for (let at = from; at < to; ) {
      const id = vint(at);
      if (!id) return;
      const size = vint(at + id.len);
      if (!size) return;
      const start = at + id.len + size.len;
      const end = size.unknown ? to : Math.min(start + size.value, to);
      if (id.raw === 0xae) {
        track = { type: 0, codec: '', width: 0, height: 0 };
        info.tracks.push(track);
      }
      if (MASTER[id.raw]) walk(start, end);
      else if (id.raw === 0x4282) info.docType = String.fromCharCode(...b.subarray(start, end));
      else if (id.raw === 0x2ad7b1) scale = uint(start, end - start);
      else if (id.raw === 0x4489) duration = end - start === 4 ? view.getFloat32(start) : view.getFloat64(start);
      else if (track && id.raw === 0x83) track.type = uint(start, end - start);
      else if (track && id.raw === 0x86) track.codec = String.fromCharCode(...b.subarray(start, end));
      else if (track && id.raw === 0xb0) track.width = uint(start, end - start);
      else if (track && id.raw === 0xba) track.height = uint(start, end - start);
      else if (id.raw === 0x1f43b675) return; // the first Cluster: the headers are done
      at = end;
    }
  };
  if (uint(0, 4) !== 0x1a45dfa3) return null;
  walk(0, b.length);
  info.seconds = (duration * scale) / 1e9;
  return info;
}

/**
 * Problems in one clip's video files (gh-37b AC-3).
 * @param {string} slug
 * @param {number} seconds  the manifest length
 * @param {Uint8Array | undefined} webm
 * @param {Uint8Array | undefined} mp4
 */
export function videoProblems(slug, seconds, webm, mp4) {
  const problems = [];
  const length = (/** @type {string} */ name, /** @type {number} */ s) => {
    if (!(s >= CLIP_MIN_S && s <= CLIP_MAX_S)) problems.push(`${name} is ${s.toFixed(1)} s, want ${CLIP_MIN_S} to ${CLIP_MAX_S}`);
    else if (Math.abs(s - seconds) > 0.6) problems.push(`${name} is ${s.toFixed(1)} s, clips.json says ${seconds}`);
  };
  for (const [kind, bytes] of /** @type {const} */ ([['webm', webm], ['mp4', mp4]])) {
    const name = `clips/${slug}.${kind}`;
    if (!bytes) {
      problems.push(`${name} is missing`);
      continue;
    }
    if (bytes.length >= VIDEO_BUDGET) problems.push(`${name} is ${bytes.length} bytes, budget ${VIDEO_BUDGET}`);
    if (kind === 'webm') {
      const w = webmInfo(bytes);
      if (!w || w.docType !== 'webm') {
        problems.push(`${name} is not a WebM file`);
        continue;
      }
      const video = w.tracks.filter((t) => t.type === 1);
      if (video.length !== 1 || video[0]?.codec !== 'V_VP9') problems.push(`${name}: want one VP9 video track, found ${w.tracks.map((t) => t.codec).join(', ')}`);
      if (w.tracks.some((t) => t.type === 2)) problems.push(`${name} has an audio track`);
      if (video[0] && (video[0].width !== 1280 || video[0].height !== 720)) problems.push(`${name} is ${video[0].width}x${video[0].height}, want 1280x720`);
      length(name, w.seconds);
    } else {
      const m = mp4Info(bytes);
      if (!m) {
        problems.push(`${name} is not an MP4 file`);
        continue;
      }
      const video = m.tracks.filter((t) => t.handler === 'vide');
      if (video.length !== 1 || video[0]?.codec !== 'avc1') problems.push(`${name}: want one H.264 (avc1) video track, found ${m.tracks.map((t) => t.codec).join(', ')}`);
      if (m.tracks.some((t) => t.handler === 'soun')) problems.push(`${name} has an audio track`);
      if (video[0] && (video[0].width !== 1280 || video[0].height !== 720)) problems.push(`${name} is ${video[0].width}x${video[0].height}, want 1280x720`);
      if (!m.moovFirst) problems.push(`${name} has the moov box after the media data (no +faststart)`);
      length(name, m.seconds);
    }
  }
  return problems;
}

/**
 * Problems in the clip manifest, its posters (AC-10) and its videos (gh-37b AC-3).
 * @param {any} manifest  parsed clips.json
 * @param {Map<string, Uint8Array>} posters  slug -> bytes of public/clips/<slug>.webp
 * @param {Map<string, Uint8Array>} videos  "<slug>.webm" and "<slug>.mp4" -> bytes
 */
export function clipProblems(manifest, posters, videos) {
  const problems = [];
  const list = Array.isArray(manifest) ? manifest : [];
  if (list.map((c) => c.slug).join() !== CLIP_SLUGS.join()) problems.push(`clips.json lists ${list.map((c) => c.slug).join(', ')}, want ${CLIP_SLUGS.join(', ')}`);
  for (const c of list) {
    if (typeof c.shows !== 'string' || !c.shows) problems.push(`clips.json ${c.slug}: no shows`);
    if (typeof c.caption !== 'string' || !c.caption) problems.push(`clips.json ${c.slug}: no caption`);
    if (typeof c.path !== 'string' || !c.path.startsWith('/')) problems.push(`clips.json ${c.slug}: no lab path`);
    if (!(c.seconds >= CLIP_MIN_S && c.seconds <= CLIP_MAX_S)) problems.push(`clips.json ${c.slug}: ${c.seconds} s, want ${CLIP_MIN_S} to ${CLIP_MAX_S}`);
  }
  for (const slug of CLIP_SLUGS) {
    const bytes = posters.get(slug);
    if (!bytes) {
      problems.push(`clips/${slug}.webp is missing`);
    } else {
      const size = webpSize(bytes);
      if (!size) problems.push(`clips/${slug}.webp is not a WebP file`);
      else if (size.width !== 1280 || size.height !== 720) problems.push(`clips/${slug}.webp is ${size.width}x${size.height}, want 1280x720`);
      if (bytes.length >= POSTER_BUDGET) problems.push(`clips/${slug}.webp is ${bytes.length} bytes, budget ${POSTER_BUDGET}`);
    }
    const seconds = list.find((c) => c.slug === slug)?.seconds ?? 0;
    problems.push(...videoProblems(slug, seconds, videos.get(`${slug}.webm`), videos.get(`${slug}.mp4`)));
  }
  return problems;
}

/** Problems in the generated wrangler config (dist/client/wrangler.json). */
export function wranglerProblems(/** @type {any} */ config) {
  const problems = [];
  if (config.name !== 'stubstage') problems.push(`wrangler.json: name is ${config.name}, not stubstage`);
  if (config.workers_dev !== true) problems.push('wrangler.json: workers_dev is not true');
  if (config.preview_urls !== true) problems.push('wrangler.json: preview_urls is not true');
  const routes = config.routes ?? [];
  if (JSON.stringify(routes) !== JSON.stringify(PROD_ROUTES) || config.route) {
    problems.push(`wrangler.json: routes are ${JSON.stringify(routes)}, not the one custom domain stubstage.com`);
  }
  // #41: exactly one Worker route (/install), at most the one Analytics Engine dataset, one var. Nothing else.
  if (JSON.stringify(config.assets?.run_worker_first) !== JSON.stringify(['/install'])) problems.push(`wrangler.json: run_worker_first is ${JSON.stringify(config.assets?.run_worker_first)}, not ["/install"]`);
  if (config.assets?.not_found_handling !== '404-page') problems.push('wrangler.json: not_found_handling is not 404-page');
  if (!config.main) problems.push('wrangler.json: no Worker entry (main)');
  const datasets = config.analytics_engine_datasets ?? [];
  if (datasets.length && JSON.stringify(datasets) !== JSON.stringify([{ binding: 'INSTALLS', dataset: 'stubstage_installs' }])) {
    problems.push(`wrangler.json: analytics_engine_datasets is ${JSON.stringify(config.analytics_engine_datasets)}, not none or INSTALLS / stubstage_installs`);
  }
  const vars = config.vars ?? {};
  if (JSON.stringify(Object.keys(vars)) !== JSON.stringify(['INSTALL_TARGET'])) problems.push(`wrangler.json: vars are ${JSON.stringify(Object.keys(vars))}, not just INSTALL_TARGET`);
  else if (vars.INSTALL_TARGET !== '/' && !/^https:\/\/chromewebstore\.google\.com\/detail\/[^\s@]*$/.test(String(vars.INSTALL_TARGET))) problems.push(`wrangler.json: INSTALL_TARGET is ${JSON.stringify(vars.INSTALL_TARGET)}, not / or a Chrome Web Store listing`);
  for (const key of ['kv_namespaces', 'd1_databases', 'r2_buckets', 'services', 'vectorize', 'hyperdrive', 'send_email', 'secrets_store_secrets', 'ratelimits']) {
    if (Array.isArray(config[key]) && config[key].length) problems.push(`wrangler.json: has ${key} (the site uses none)`);
  }
  if (config.durable_objects?.bindings?.length) problems.push('wrangler.json: has Durable Objects');
  if (config.queues?.producers?.length || config.queues?.consumers?.length) problems.push('wrangler.json: has Queues');
  if (config.secrets) problems.push('wrangler.json: declares secrets');
  return problems;
}

/**
 * Problems in one docs page's search setup (gh-39a AC-7, AC-8): its `main` is what Pagefind indexes, the nav has the search field
 * (hidden until JS runs), and nothing links or preloads the search engine, which loads on the first search input only.
 */
export function docsPageProblems(/** @type {string} */ html, /** @type {string} */ file) {
  const problems = [];
  if (!/<main\b[^>]*\sdata-pagefind-body\b/i.test(html)) problems.push(`${file}: <main> has no data-pagefind-body`);
  if (!/<nav\b[^>]*aria-label="Docs"[^>]*>[\s\S]*?<label\b[^>]*for="docs-search"[^>]*>Search the docs<\/label>/i.test(html)) problems.push(`${file}: no "Search the docs" field in the docs nav`);
  if (!/<div\b[^>]*\sdata-search\b[^>]*\shidden\b/i.test(html) && !/<div\b[^>]*\shidden\b[^>]*\sdata-search\b/i.test(html)) problems.push(`${file}: the search field is not hidden until JS runs`);
  for (const m of html.matchAll(/<pre\b[^>]*>/gi)) if (!/\sdata-pagefind-ignore\b/.test(m[0])) problems.push(`${file}: a <pre> code block is not excluded from the search index (data-pagefind-ignore)`);
  if (/pagefind/i.test(html.replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/data-pagefind-(?:body|ignore)/g, ''))) problems.push(`${file}: the page links or preloads the search engine`);
  if (/\sautoplay\b/i.test(html)) problems.push(`${file}: has an autoplay attribute`);
  for (const m of html.matchAll(/<figure\b[^>]*\sdata-clip=[^>]*>([\s\S]*?)<\/figure>/gi)) {
    const part = m[1] ?? '';
    if (!/<img\b[^>]*\ssrc="\/clips\/[a-z-]+\.webp"/i.test(part)) problems.push(`${file}: a clip has no poster image`);
    const video = /<video\b[^>]*>/i.exec(part)?.[0] ?? '';
    if (!/\spreload="none"/.test(video)) problems.push(`${file}: a clip video has no preload="none"`);
    if (/\ssrc=/.test(video) || /<source\b/i.test(part)) problems.push(`${file}: a clip video has files before Play`);
    if (!/<button\b[^>]*\sdata-clip-play[^>]*>/i.test(part)) problems.push(`${file}: a clip has no Play button`);
  }
  return problems;
}

/** Problems in dist/pagefind: the engine and index are there, Pagefind's own UI is not (gh-39a AC-7). `names` are the files in dist/client/pagefind. */
export function pagefindProblems(/** @type {string[]} */ names) {
  const problems = [];
  for (const want of ['pagefind.js', 'pagefind-entry.json', 'pagefind-worker.js']) if (!names.includes(want)) problems.push(`pagefind/${want} is missing`);
  if (!names.some((n) => n.endsWith('.pagefind') && n.startsWith('wasm'))) problems.push('pagefind/ has no wasm file');
  for (const n of names) if (/ui|highlight/i.test(n)) problems.push(`pagefind/${n}: the Pagefind UI is not used, do not ship it`);
  return problems;
}

/** Problems in the code of a search engine file: no cookie, no storage (gh-39a AC-7). */
export function pagefindCodeProblems(/** @type {string} */ code, /** @type {string} */ name) {
  const bad = ['document.cookie', 'localStorage', 'sessionStorage', 'indexedDB'].filter((w) => code.includes(w));
  return bad.map((w) => `${name}: uses ${w}`);
}

/** Problems in a built HTML or JS file: no browser storage, no cookie code (gh-41 AC-7). */
export function storageProblems(/** @type {string} */ code, /** @type {string} */ name) {
  return ['localStorage', 'sessionStorage', 'indexedDB', 'document.cookie'].filter((w) => code.includes(w)).map((w) => `${name}: uses ${w}`);
}

/** Problems in the font files (AC-2a): a woff2 for each family. */
export function fontProblems(/** @type {string[]} */ woff2Names) {
  return ['figtree', 'rubik', 'martian-mono']
    .filter((family) => !woff2Names.some((n) => n.startsWith(`${family}-`)))
    .map((family) => `no ${family} woff2 file in dist/`);
}

/** Problems in the sitemap and robots.txt (AC-9, AC-5). */
export function seoProblems(/** @type {string} */ index, /** @type {string} */ urls, /** @type {string} */ robots) {
  const problems = [];
  if (!index.includes('<loc>https://stubstage.com/sitemap-')) problems.push('sitemap-index.xml lists no sitemap');
  const locs = [...urls.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  for (const want of ['https://stubstage.com/', 'https://stubstage.com/privacy', 'https://stubstage.com/playground', ...Object.keys(DOCS_FILES).map((f) => `https://stubstage.com/${f.replace(/\.html$/, '')}`), ...Object.keys(COMPARE_FILES).map((f) => `https://stubstage.com/${f.replace(/\.html$/, '')}`), ...Object.keys(ARTICLE_FILES).map((f) => `https://stubstage.com/${f.replace(/\.html$/, '')}`)]) {
    if (!locs.includes(want)) problems.push(`sitemap: ${want} missing`);
  }
  if (locs.some((l) => /404/.test(l ?? ''))) problems.push('sitemap: lists the 404 page');
  if (!/^User-agent: \*$/m.test(robots) || !/^Allow: \/$/m.test(robots) || /^Disallow:\s*\S/m.test(robots)) {
    problems.push('robots.txt does not allow everything');
  }
  if (!/^Sitemap: https:\/\/stubstage\.com\/sitemap-index\.xml$/m.test(robots)) problems.push('robots.txt does not name the sitemap');
  return problems;
}

/**
 * Problems of THIRD_PARTY_NOTICES.txt (gh-45b AC-5). `names` are the files of dist/client: a font file or the pagefind/ folder needs its package's
 * entry, whatever the expected list says. Our fonts come from fontsource: `<family>-<subset>-<weight>-<style>` is `@fontsource/<family>`.
 */
export function noticesProblems(/** @type {string | undefined} */ text, /** @type {readonly string[]} */ expected, /** @type {string[]} */ names) {
  if (text === undefined) return [`${NOTICES_FILE} is missing`];
  const entries = parseNotices(text);
  const listed = new Set(entries.map((e) => e.name));
  const problems = [
    ...expected.filter((name) => !listed.has(name)).map((name) => `${NOTICES_FILE}: no entry for ${name}`),
    ...entries.filter((e) => !e.text).map((e) => `${NOTICES_FILE}: ${e.name} has no licence text`),
    ...[...listed].filter((name) => expected.length && !expected.includes(name)).map((name) => `${NOTICES_FILE}: ${name} is not in scripts/notices-data/expected-packages.json`),
  ];
  for (const file of names.filter((n) => /\.(woff2?|ttf|otf|eot)$/i.test(n))) {
    const family = /^(.+?)-(?:latin|latin-ext|cyrillic|cyrillic-ext|greek|greek-ext|vietnamese|hebrew|arabic)-\d+-(?:normal|italic)\./.exec(file.split('/').pop() ?? '')?.[1];
    if (!family) problems.push(`${file}: cannot tell which package this font comes from`);
    else if (!listed.has(`@fontsource/${family}`)) problems.push(`${file}: no notices entry for @fontsource/${family}`);
  }
  if (names.some((n) => n.startsWith('pagefind/')) && !listed.has('pagefind')) problems.push('pagefind/: no notices entry for pagefind');
  return problems;
}

/** @returns {string[]} */
function walk(/** @type {string} */ dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
}

/** Problems of scripts the CSP (no 'unsafe-inline' in script-src) would block: a script without a file, an inline event handler, a javascript: link. */
export function inlineScriptProblems(/** @type {string} */ html, /** @type {string} */ file) {
  const problems = [];
  if ([...html.matchAll(/<script\b([^>]*)>/gi)].some((m) => !/\ssrc="/i.test(m[1] ?? ''))) problems.push(`${file}: has an inline script (the CSP allows script files only)`);
  if (/<[a-z][^>]*\son[a-z]+\s*=/i.test(html)) problems.push(`${file}: has an inline event handler`);
  if (/href\s*=\s*["']\s*javascript:/i.test(html)) problems.push(`${file}: has a javascript: link`);
  return problems;
}

function main() {
  /** @type {string[]} */
  let files;
  try {
    files = walk(root);
  } catch {
    console.error('check-dist: dist/ not found, run `pnpm --filter @stubstage/website build` first');
    process.exit(1);
  }
  const read = (/** @type {string} */ name) => readFileSync(join(root, name), 'utf8');
  const problems = [];
  for (const file of files) {
    if (!TEXT.has(extname(file))) continue;
    const name = file.slice(root.length + 1);
    const raw = readFileSync(file, 'utf8');
    const match = raw.match(BAD);
    if (match) problems.push(`${name}: ${match[0]}`);
    if (extname(file) === '.html') {
      problems.push(...foreignHtmlRefs(raw).map((r) => `${name}: ${r} (another host)`));
      for (const [, css] of raw.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
        problems.push(...foreignCssRefs(css ?? '').map((r) => `${name}: ${r} (another host)`));
      }
      problems.push(...headProblems(raw, name));
      problems.push(...scriptProblems(raw, name));
      problems.push(...inlineScriptProblems(raw, name));
      problems.push(...placeholderProblems(raw, name));
      if (name in COMPARE_FILES) problems.push(...compareProblems(raw, name));
      if (name in ARTICLE_FILES) problems.push(...articleProblems(raw, name, (f) => files.includes(join(root, f))));
    }
    if (extname(file) === '.html' || extname(file) === '.js') problems.push(...storageProblems(raw, name));
    if (name.startsWith('pagefind/') && extname(file) === '.js') problems.push(...pagefindCodeProblems(raw, name));
    if (extname(file) === '.css') problems.push(...foreignCssRefs(raw).map((r) => `${name}: ${r} (another host)`));
  }
  try {
    problems.push(...anchorProblems(read('index.html'), read('docs.html')));
  } catch {
    // a missing page is reported below
  }
  const readJs = (/** @type {string} */ path) => {
    try {
      return readFileSync(join(root, path), 'utf8');
    } catch {
      return undefined;
    }
  };
  /** @type {string[]} */
  const jsSizes = [];
  for (const page of Object.keys(SCRIPT_PAGES)) {
    let html;
    try {
      html = read(page);
    } catch {
      problems.push(`${page} not found in dist/`);
      continue;
    }
    problems.push(...pageJsProblems(html, page, readJs));
    const graph = pageGraph(html, readJs);
    if (graph.code.size) jsSizes.push(`${page} ${[...graph.code.values()].reduce((a, c) => a + gzipSync(c).length, 0)} B`);
    if (page in DOCS_FILES) problems.push(...docsPageProblems(html, page));
  }
  try {
    const sourceOf = (/** @type {string} */ p) => fileURLToPath(new URL(p, import.meta.url));
    const posters = new Map(CLIP_SLUGS.map((slug) => [slug, readFileSync(join(root, 'clips', `${slug}.webp`))]));
    /** @type {Map<string, Uint8Array>} */
    const videos = new Map();
    for (const slug of CLIP_SLUGS) {
      for (const kind of ['webm', 'mp4']) {
        try {
          videos.set(`${slug}.${kind}`, readFileSync(join(root, 'clips', `${slug}.${kind}`)));
        } catch {
          // reported as missing
        }
      }
    }
    problems.push(...clipProblems(JSON.parse(readFileSync(sourceOf('../src/data/clips.json'), 'utf8')), posters, videos));
    if (!readFileSync(join(root, 'og.png')).equals(readFileSync(sourceOf('../../../brand/social.png')))) problems.push('og.png is not brand/social.png');
  } catch (err) {
    problems.push(`clips or og.png: ${err instanceof Error ? err.message : String(err)}`);
  }
  const pagefindDir = files.filter((f) => f.startsWith(join(root, 'pagefind') + '/') && !f.includes('/pagefind/fragment/') && !f.includes('/pagefind/index/')).map((f) => f.split('/').pop() ?? '');
  problems.push(...pagefindProblems(pagefindDir));
  const woff2 = files.filter((f) => f.endsWith('.woff2')).map((f) => f.split('/').pop() ?? '');
  problems.push(...fontProblems(woff2));
  try {
    problems.push(...wranglerProblems(JSON.parse(readFileSync(sourceOfDist('server/wrangler.json'), 'utf8'))));
  } catch (err) {
    problems.push(`dist/server/wrangler.json: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    problems.push(...headersFileProblems(readFileSync(join(root, '_headers'), 'utf8')));
  } catch {
    problems.push(...headersFileProblems(undefined));
  }
  try {
    problems.push(...seoProblems(read('sitemap-index.xml'), read('sitemap-0.xml'), read('robots.txt')));
  } catch (err) {
    problems.push(`sitemap or robots.txt: ${err instanceof Error ? err.message : String(err)}`);
  }
  let noticesFile;
  try {
    noticesFile = read(NOTICES_FILE);
  } catch {
    // reported as missing
  }
  problems.push(...noticesProblems(noticesFile, readExpected(fileURLToPath(new URL('./notices-data', import.meta.url))), files.map((f) => f.slice(root.length + 1))));
  if (problems.length) {
    console.error('check-dist FAILED:\n' + problems.map((p) => `  ${p}`).join('\n'));
    process.exit(1);
  }
  console.log(`check-dist ok: JS gzipped per page (${jsSizes.join(', ')}), ${woff2.length} woff2 files, no third-party hosts, shared head on every page, Worker config, sitemap and robots, third-party notices`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
