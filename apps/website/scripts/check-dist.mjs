// @ts-check
// CI check after a build: `node apps/website/scripts/check-dist.mjs` after `pnpm --filter @stubstage/website build`.
// - Fonts are our own woff2 files, and nothing points to a third-party host for scripts, styles, fonts or images (AC-2).
// - Every page has the shared head tags (AC-3).
// - The generated wrangler config: name, workers.dev, previews and the one custom domain (AC-2c).
// - Every page has the Open Graph and Twitter tags, og.png is brand/social.png (AC-9).
// - Landing budgets: one script under 12 KB gzipped, six WebP posters of 1280x720 under 80 KB, no autoplay (AC-10).
// - The sitemap lists / and /privacy but not the 404 page, robots.txt allows all (AC-5, AC-9).
import { readdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { extname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../dist/client', import.meta.url));
const TEXT = new Set(['.html', '.css', '.js', '.mjs', '.json', '.svg', '.xml', '.txt']);
const BAD = /fonts\.googleapis|fonts\.gstatic/i;
/** The site's own host: allowed in <link rel="canonical"> only in practice, nothing fetches it. */
const OWN_HOSTS = new Set(['stubstage.com']);
export const OG_IMAGE = 'https://stubstage.com/og.png';
export const HOME_TITLE = 'Stubstage: decide what your API says next';
export const CLIP_SLUGS = ['sequences', 'streams', 'record', 'api-checks', 'log', 'ai'];
export const JS_BUDGET = 12 * 1024;
export const POSTER_BUDGET = 80 * 1024;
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
  if (/Donate/i.test(html)) problems.push(`${file}: has a Donate link`);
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

/** Problems in the landing page title and scripts. Other pages ship no script at all (AC-10). */
export function scriptProblems(/** @type {string} */ html, /** @type {string} */ file) {
  const problems = [];
  const scripts = [...html.matchAll(/<script\b[^>]*>/gi)];
  if (file === 'index.html') {
    if (!new RegExp(`<title>${HOME_TITLE}</title>`).test(html)) problems.push(`${file}: title is not "${HOME_TITLE}"`);
    if (scripts.length !== 1) problems.push(`${file}: want one script, found ${scripts.length}`);
  } else if (scripts.length) {
    problems.push(`${file}: has a script, only the landing page may`);
  }
  if (/\sautoplay\b/i.test(html)) problems.push(`${file}: has an autoplay attribute`);
  return problems;
}

/** Problems in the script size: all JS together, gzipped, under 12 KB. `sizes` maps a name to its gzipped bytes. */
export function jsBudgetProblems(/** @type {Record<string, number>} */ sizes) {
  const total = Object.values(sizes).reduce((a, b) => a + b, 0);
  return total > JS_BUDGET ? [`JS is ${total} bytes gzipped, budget ${JS_BUDGET}`] : [];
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

/**
 * Problems in the clip manifest and its placeholder posters (AC-10).
 * @param {any} manifest  parsed clips.json
 * @param {Map<string, Uint8Array>} posters  slug -> bytes of public/clips/<slug>.webp
 */
export function clipProblems(manifest, posters) {
  const problems = [];
  const list = Array.isArray(manifest) ? manifest : [];
  if (list.map((c) => c.slug).join() !== CLIP_SLUGS.join()) problems.push(`clips.json lists ${list.map((c) => c.slug).join(', ')}, want ${CLIP_SLUGS.join(', ')}`);
  for (const c of list) {
    if (typeof c.shows !== 'string' || !c.shows) problems.push(`clips.json ${c.slug}: no shows`);
    if (typeof c.path !== 'string' || !c.path.startsWith('/')) problems.push(`clips.json ${c.slug}: no lab path`);
    if (!(c.seconds > 0)) problems.push(`clips.json ${c.slug}: no seconds`);
  }
  for (const slug of CLIP_SLUGS) {
    const bytes = posters.get(slug);
    if (!bytes) {
      problems.push(`clips/${slug}.webp is missing`);
      continue;
    }
    const size = webpSize(bytes);
    if (!size) problems.push(`clips/${slug}.webp is not a WebP file`);
    else if (size.width !== 1280 || size.height !== 720) problems.push(`clips/${slug}.webp is ${size.width}x${size.height}, want 1280x720`);
    if (bytes.length >= POSTER_BUDGET) problems.push(`clips/${slug}.webp is ${bytes.length} bytes, budget ${POSTER_BUDGET}`);
  }
  return problems;
}

/** Problems in the generated wrangler config (dist/client/wrangler.json). */
export function wranglerProblems(/** @type {any} */ config) {
  const problems = [];
  if (config.name !== 'stubstage-website') problems.push(`wrangler.json: name is ${config.name}, not stubstage-website`);
  if (config.workers_dev !== true) problems.push('wrangler.json: workers_dev is not true');
  if (config.preview_urls !== true) problems.push('wrangler.json: preview_urls is not true');
  const routes = config.routes ?? [];
  if (JSON.stringify(routes) !== JSON.stringify(PROD_ROUTES) || config.route) {
    problems.push(`wrangler.json: routes are ${JSON.stringify(routes)}, not the one custom domain stubstage.com`);
  }
  return problems;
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
  for (const want of ['https://stubstage.com/', 'https://stubstage.com/privacy']) {
    if (!locs.includes(want)) problems.push(`sitemap: ${want} missing`);
  }
  if (locs.some((l) => /404/.test(l ?? ''))) problems.push('sitemap: lists the 404 page');
  if (!/^User-agent: \*$/m.test(robots) || !/^Allow: \/$/m.test(robots) || /^Disallow:\s*\S/m.test(robots)) {
    problems.push('robots.txt does not allow everything');
  }
  if (!/^Sitemap: https:\/\/stubstage\.com\/sitemap-index\.xml$/m.test(robots)) problems.push('robots.txt does not name the sitemap');
  return problems;
}

/** @returns {string[]} */
function walk(/** @type {string} */ dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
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
    }
    if (extname(file) === '.css') problems.push(...foreignCssRefs(raw).map((r) => `${name}: ${r} (another host)`));
  }
  /** @type {Record<string, number>} */
  const js = {};
  for (const f of files.filter((f) => extname(f) === '.js')) js[f.slice(root.length + 1)] = gzipSync(readFileSync(f)).length;
  problems.push(...jsBudgetProblems(js));
  try {
    const sourceOf = (/** @type {string} */ p) => fileURLToPath(new URL(p, import.meta.url));
    const posters = new Map(CLIP_SLUGS.map((slug) => [slug, readFileSync(join(root, 'clips', `${slug}.webp`))]));
    problems.push(...clipProblems(JSON.parse(readFileSync(sourceOf('../src/data/clips.json'), 'utf8')), posters));
    if (!readFileSync(join(root, 'og.png')).equals(readFileSync(sourceOf('../../../brand/social.png')))) problems.push('og.png is not brand/social.png');
  } catch (err) {
    problems.push(`clips or og.png: ${err instanceof Error ? err.message : String(err)}`);
  }
  const woff2 = files.filter((f) => f.endsWith('.woff2')).map((f) => f.split('/').pop() ?? '');
  problems.push(...fontProblems(woff2));
  try {
    problems.push(...wranglerProblems(JSON.parse(read('wrangler.json'))));
  } catch (err) {
    problems.push(`dist/client/wrangler.json: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    problems.push(...seoProblems(read('sitemap-index.xml'), read('sitemap-0.xml'), read('robots.txt')));
  } catch (err) {
    problems.push(`sitemap or robots.txt: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (problems.length) {
    console.error('check-dist FAILED:\n' + problems.map((p) => `  ${p}`).join('\n'));
    process.exit(1);
  }
  console.log(`check-dist ok: ${woff2.length} woff2 files, no third-party hosts, shared head on every page, Worker config, sitemap and robots`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
