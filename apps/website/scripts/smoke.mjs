// @ts-check
// Smoke check of the production build served by `wrangler dev` (AC-5..8): `pnpm --filter @stubstage/website smoke`.
// Starts `wrangler dev` on a free port, checks the pages, then stops it (also on failure). Node built-ins only.
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkFooter } from './footer-check.mjs';

/** Visible text of an HTML string: tags dropped, common entities decoded, whitespace collapsed. */
export function textOf(/** @type {string} */ html) {
  return html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&copy;/g, '©')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

export const TABS = ['Sequences', 'Streams', 'Record', 'API checks', 'Log', 'AI'];
const INTRO = 'Stubstage is a browser extension that answers your app’s requests with the responses you choose. Test the failed payment, the empty list or the late reply without touching the backend.';
/** The landing page's text, in page order (AC-1). */
const HOME_ORDER = [
  'Decide what your API says next', INTRO, 'Add to Chrome, free', 'Your app', 'GET /api/orders/1042',
  'Watch it work', 'Reproduce it, see it, share it', 'Let AI find the cases you missed', 'Try it before you wire it in',
  'Refresh the token after a 401 and try again', 'Questions people ask first', 'Break your app before your users do', 'Add to Chrome, free',
];

const attr = (/** @type {string} */ tag, /** @type {string} */ name) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
const linkTo = (/** @type {string} */ html, /** @type {string} */ label, /** @type {string} */ href) =>
  [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].some((m) => attr(m[1] ?? '', 'href') === href && textOf(m[2] ?? '') === label);

/** Problems in the landing page HTML: AC-1 (copy, order, headings), AC-5 (tabs), AC-8 (lab). */
export function homeProblems(/** @type {string} */ html) {
  const problems = [];
  const text = textOf(html);
  // AC-1: copy in order.
  let at = 0;
  for (const part of HOME_ORDER) {
    const found = text.indexOf(part, at);
    if (found < 0) {
      problems.push(`text "${part}" is missing or out of order`);
      break;
    }
    at = found + part.length;
  }
  const levels = [...html.matchAll(/<h([1-6])\b/g)].map((m) => Number(m[1]));
  if (levels.filter((l) => l === 1).length !== 1) problems.push(`want exactly one h1, found ${levels.filter((l) => l === 1).length}`);
  if (levels[0] !== 1) problems.push('the first heading is not the h1');
  if (levels.some((l, i) => i > 0 && l > (levels[i - 1] ?? 0) + 1)) problems.push(`a heading level is skipped: h${levels.join(' h')}`);
  if (levels.filter((l) => l === 3).length !== 6) problems.push('want 6 feature cards (h3)');
  if ([...html.matchAll(/<dt\b/g)].length !== 6 || [...html.matchAll(/<dd\b/g)].length !== 6) problems.push('want 6 dt/dd pairs');
  const install = [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].filter((m) => attr(m[1] ?? '', 'href') === '/install' && textOf(m[2] ?? '') === 'Add to Chrome, free');
  if (install.length !== 2) problems.push(`want 2 "Add to Chrome, free" links to /install, found ${install.length}`);
  if (/\sautoplay\b/i.test(html)) problems.push('has an autoplay attribute');
  // gh-37a D-16: the hero is inside the main landmark.
  const main = /<main\b[^>]*>([\s\S]*)<\/main>/.exec(html)?.[1] ?? '';
  if (!/<h1\b/.test(main)) problems.push('the h1 is not inside <main>');
  if (!/data-demo\b/.test(main) && /data-demo\b/.test(html)) problems.push('the hero demo is not inside <main>');
  // gh-37b AC-4: one muted, looping, inline clip video with a fixed size, labelled like its poster, no controls.
  const videos = [...html.matchAll(/<video\b[^>]*>/g)].map((m) => m[0]);
  if (videos.length !== 1) problems.push(`want one clip video, found ${videos.length}`);
  for (const v of videos) {
    for (const a of ['muted', 'loop', 'playsinline']) if (!new RegExp(`\\s${a}\\b`).test(v)) problems.push(`the clip video is not ${a}`);
    if (attr(v, 'width') !== '1280' || attr(v, 'height') !== '720') problems.push('the clip video has no width 1280 and height 720');
    if (/\scontrols\b/.test(v)) problems.push('the clip video has controls');
    const alt = attr(/<img\b[^>]*data-clip-poster[^>]*>/.exec(html)?.[0] ?? '', 'alt');
    if (!attr(v, 'aria-label') || attr(v, 'aria-label') !== alt) problems.push('the clip video aria-label is not the clip text');
  }
  // AC-5: tabs.
  const list = /<div\b[^>]*role="tablist"[^>]*>([\s\S]*?)<\/div>/.exec(html);
  if (!list || attr(list[0], 'aria-label') !== 'Features') problems.push('no tablist labelled "Features"');
  const tabs = [...(list?.[1] ?? '').matchAll(/<button\b([^>]*role="tab"[^>]*)>([\s\S]*?)<\/button>/g)];
  if (tabs.map((t) => textOf(t[2] ?? '')).join('|') !== TABS.join('|')) problems.push(`tabs are not ${TABS.join(', ')}`);
  if (tabs.filter((t) => attr(t[1] ?? '', 'aria-selected') === 'true').length !== 1) problems.push('want exactly one aria-selected tab');
  if (tabs.map((t) => attr(t[1] ?? '', 'tabindex')).join() !== '0,-1,-1,-1,-1,-1') problems.push('tabindex is not roving (0 on the first tab, -1 on the rest)');
  const panels = [...html.matchAll(/<div\b[^>]*role="tabpanel"[^>]*>/g)];
  const panelId = attr(panels[0]?.[0] ?? '', 'id');
  if (panels.length !== 1 || !panelId) problems.push('want exactly one tabpanel with an id');
  if (tabs.some((t) => attr(t[1] ?? '', 'aria-controls') !== panelId)) problems.push('a tab has no aria-controls to the tabpanel');
  // AC-8: lab.
  if (!linkTo(html, 'Open the lab', 'https://lab.stubstage.com')) problems.push('no "Open the lab" link to https://lab.stubstage.com');
  if (!linkTo(html, 'How the lab works', '/docs')) problems.push('no "How the lab works" link to /docs');
  if (!linkTo(html, 'Read how in the docs', '/docs')) problems.push('no "Read how in the docs" link to /docs');
  const lab = /<section\b[^>]*aria-labelledby="lab-title"[^>]*>([\s\S]*?)<\/section>/.exec(html)?.[1] ?? '';
  if ([...(/<ol\b[^>]*>([\s\S]*?)<\/ol>/.exec(lab)?.[1] ?? '').matchAll(/<li\b/g)].length !== 3) problems.push('the lab section has no 3 steps');
  if (!textOf(lab).includes('Refresh the token after a 401 and try again')) problems.push('the lab section has no sample case card');
  return problems;
}

const PLAYGROUND_TITLE = 'Playground: try a Stubstage sequence';
const PLAYGROUND_INTRO = 'This order page asks the server for a status. Send the request again to play the next cue, or pick a cue yourself. Nothing to install.';
/** The playground's text, in page order (gh-38 AC-1). */
const PLAYGROUND_ORDER = [
  'Playground', PLAYGROUND_INTRO, 'Your app', 'GET /api/orders/1042', 'Mock file', '"playground-order"', 'Want this on your own app?', 'Add to Chrome, free', 'Try more cases in the lab',
];

/** Problems in the playground HTML: copy in order, 4 cards, the file, links, headings, title, current nav link (gh-38 AC-1). */
export function playgroundProblems(/** @type {string} */ html) {
  const problems = [];
  const text = textOf(html);
  let at = 0;
  for (const part of PLAYGROUND_ORDER) {
    const found = text.indexOf(part, at);
    if (found < 0) {
      problems.push(`text "${part}" is missing or out of order`);
      break;
    }
    at = found + part.length;
  }
  if (/<title>([^<]+)<\/title>/.exec(html)?.[1] !== PLAYGROUND_TITLE) problems.push(`title is not "${PLAYGROUND_TITLE}"`);
  const levels = [...html.matchAll(/<h([1-6])\b/g)].map((m) => Number(m[1]));
  if (levels.filter((l) => l === 1).length !== 1) problems.push(`want exactly one h1, found ${levels.filter((l) => l === 1).length}`);
  if (levels[0] !== 1) problems.push('the first heading is not the h1');
  if (levels.some((l, i) => i > 0 && l > (levels[i - 1] ?? 0) + 1)) problems.push(`a heading level is skipped: h${levels.join(' h')}`);
  if (!/<h1\b[^>]*>\s*Playground\s*<\/h1>/.test(html)) problems.push('no h1 "Playground"');
  if ([...html.matchAll(/<button\b[^>]*\sdata-demo-cue=/g)].length !== 4) problems.push('want 4 cue cards');
  if (!/<pre\b[^>]*\stabindex="0"[^>]*\sdata-file/.test(html) && !/<pre\b[^>]*\sdata-file[^>]*\stabindex="0"/.test(html)) problems.push('the mock file <pre> is not focusable (tabindex="0")');
  if (!linkTo(html, 'Add to Chrome, free', '/install')) problems.push('no "Add to Chrome, free" link to /install');
  if (!linkTo(html, 'Try more cases in the lab', 'https://lab.stubstage.com')) problems.push('no "Try more cases in the lab" link to https://lab.stubstage.com');
  const nav = /<nav\b[^>]*aria-label="Main"[^>]*>([\s\S]*?)<\/nav>/.exec(html)?.[1] ?? '';
  const current = [...nav.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].filter((m) => attr(m[1] ?? '', 'aria-current') === 'page');
  if (current.length !== 1 || textOf(current[0]?.[2] ?? '') !== 'Playground') problems.push('the header "Playground" link is not the one aria-current="page"');
  return problems;
}

/** The Set-Cookie lines of a response. */
const cookiesOf = (/** @type {Response} */ res) => res.headers.getSetCookie();

/**
 * Checks AC-5..8 and the playground (gh-38 AC-1) against a running site. Throws on the first failed step.
 * @param {string} baseUrl
 * @param {{ fetch?: typeof fetch, log?: (line: string) => void }} [opts]
 */
export async function smoke(baseUrl, opts = {}) {
  const doFetch = opts.fetch ?? globalThis.fetch;
  const log = opts.log ?? ((line) => console.log(line));
  const base = new URL(baseUrl);
  const get = (/** @type {string} */ path) => doFetch(new URL(path, base).href, { redirect: 'manual' });
  const fail = (/** @type {string} */ step, /** @type {string} */ message) => {
    throw new Error(`${step} failed: ${message}`);
  };
  const bodies = new Map();

  /** One request: the status, no Set-Cookie, and no script that sets document.cookie. */
  const page = async (/** @type {string} */ path, /** @type {number} */ status) => {
    const res = await get(path);
    if (res.status !== status) fail(path, `status ${res.status}, want ${status}`);
    if (cookiesOf(res).length) fail(path, `Set-Cookie: ${cookiesOf(res).join(' | ')}`);
    const body = await res.text();
    if (/document\.cookie/.test(body)) fail(path, 'a script touches document.cookie');
    bodies.set(path, body);
    return { res, body };
  };

  // AC-1, AC-5, AC-8: home.
  const home = await page('/', 200);
  const homeProblem = homeProblems(home.body);
  if (homeProblem.length) fail('/', homeProblem.join('; '));
  log('ok / is 200 with the landing page: copy, headings, tabs, lab');

  // gh-38 AC-1: playground.
  const playground = await page('/playground', 200);
  const playgroundProblem = playgroundProblems(playground.body);
  if (playgroundProblem.length) fail('/playground', playgroundProblem.join('; '));
  log('ok /playground is 200 with the demo, the mock file and the links');

  // AC-6: privacy.
  const privacy = await page('/privacy', 200);
  if (!/<h1[^>]*>\s*Privacy policy\s*<\/h1>/.test(privacy.body)) fail('/privacy', 'no h1 "Privacy policy"');
  log('ok /privacy is 200');

  // AC-7: install redirect.
  const install = await get('/install');
  if (install.status !== 302) fail('/install', `status ${install.status}, want 302`);
  const target = new URL(install.headers.get('location') ?? '', base);
  if (target.pathname !== '/') fail('/install', `location is ${install.headers.get('location')}, want /`);
  if (cookiesOf(install).length) fail('/install', 'Set-Cookie on the redirect');
  log('ok /install is a 302 to /');

  // AC-5: 404 page.
  const nf = await page('/does-not-exist', 404);
  const nfText = textOf(nf.body);
  if (!/<pre[^>]*aria-hidden="true"[^>]*>/.test(nf.body) || !/GET\s+\/this-page\s+404, no mock/.test(nfText)) fail('/does-not-exist', 'no dark pre "GET  /this-page   404, no mock"');
  if (!/<h1[^>]*>\s*Nobody mocked this page\s*<\/h1>/.test(nf.body)) fail('/does-not-exist', 'no h1 "Nobody mocked this page"');
  if (!nfText.includes('The page you asked for does not exist. It may have moved.')) fail('/does-not-exist', 'text is missing');
  const nav = /<nav\b[^>]*aria-label="Where to go"[^>]*>([\s\S]*?)<\/nav>/.exec(nf.body)?.[1] ?? '';
  for (const [href, label] of [['/', 'Go home'], ['/docs', 'Read the docs'], ['/playground', 'Try the playground']]) {
    if (!new RegExp(`<a\\b[^>]*href="${href}"[^>]*>\\s*${label}\\s*</a>`).test(nav)) fail('/does-not-exist', `no "${label}" link to ${href}`);
  }
  log('ok /does-not-exist is a 404 with the NotFound page');

  // Shared layout on every page (AC-3), unique titles.
  const titles = new Set();
  for (const [path, body] of bodies) {
    const title = /<title>([^<]+)<\/title>/.exec(body)?.[1];
    if (!title) fail(path, 'no title');
    if (titles.has(title)) fail(path, `title "${title}" is not unique`);
    titles.add(title);
    if (!/<html\b[^>]*lang="en"/.test(body)) fail(path, 'no lang="en"');
    if (!/<link\b[^>]*rel="canonical"[^>]*href="https:\/\/stubstage\.com\//.test(body)) fail(path, 'no canonical');
    if (!/<nav\b[^>]*aria-label="Main"/.test(body)) fail(path, 'no header nav');
  }
  log('ok every page has the shared layout and a unique title');

  // AC-9: sitemap and robots.
  const index = await page('/sitemap-index.xml', 200);
  if (!index.body.includes('https://stubstage.com/sitemap-')) fail('/sitemap-index.xml', 'lists no sitemap');
  const urls = await page('/sitemap-0.xml', 200);
  if (!urls.body.includes('<loc>https://stubstage.com/playground</loc>')) fail('/sitemap-0.xml', 'does not list /playground');
  const robots = await page('/robots.txt', 200);
  if (!robots.body.includes('Sitemap: https://stubstage.com/sitemap-index.xml')) fail('/robots.txt', 'does not name the sitemap');
  log('ok sitemap-index.xml and robots.txt');
}

/** A free TCP port. */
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

async function main() {
  const cwd = fileURLToPath(new URL('..', import.meta.url));
  const port = await freePort();
  const wrangler = spawn('pnpm', ['exec', 'wrangler', 'dev', '--port', String(port), '--ip', '127.0.0.1'], {
    cwd,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' },
  });
  let output = '';
  wrangler.stdout?.on('data', (d) => (output += d));
  wrangler.stderr?.on('data', (d) => (output += d));
  const stop = () => {
    try {
      if (wrangler.pid) process.kill(-wrangler.pid, 'SIGTERM');
    } catch {
      /* already gone */
    }
  };
  process.on('SIGINT', () => (stop(), process.exit(130)));
  process.on('SIGTERM', () => (stop(), process.exit(143)));
  let code = 0;
  try {
    const base = `http://127.0.0.1:${port}`;
    let up = false;
    for (let i = 0; i < 120 && !up; i++) {
      if (wrangler.exitCode !== null) throw new Error(`wrangler dev exited early:\n${output}`);
      try {
        up = (await fetch(`${base}/robots.txt`)).ok;
      } catch {
        await new Promise((r) => setTimeout(r, 500));
      }
    }
    if (!up) throw new Error(`wrangler dev did not start:\n${output}`);
    await smoke(base);
    await checkFooter(base, process.env.FOOTER_SHOT_DIR ? { shotDir: process.env.FOOTER_SHOT_DIR, tag: process.env.FOOTER_SHOT_TAG } : {});
    console.log('ok footer sits at the bottom on the 404 page and /playground');
    console.log('smoke ok');
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    code = 1;
  } finally {
    stop();
  }
  process.exit(code);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
