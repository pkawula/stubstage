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

/** The Set-Cookie lines of a response. */
const cookiesOf = (/** @type {Response} */ res) => res.headers.getSetCookie();

/**
 * Checks AC-5..8 against a running site. Throws on the first failed step.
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

  // AC-6: home.
  const home = await page('/', 200);
  if (!/<h1[^>]*>\s*Stubstage\s*<\/h1>/.test(home.body)) fail('/', 'no h1 "Stubstage"');
  if (!textOf(home.body).includes('Mock any API right in your browser. Set the scene, write the cues, and let your page play them back.')) {
    fail('/', 'the coming-soon sentence is missing');
  }
  log('ok / is 200 with the placeholder home');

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
    console.log('ok 404 footer sits at the viewport bottom');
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
