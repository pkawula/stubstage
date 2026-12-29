import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { contrast } from './lib/contrast';
import { DONATE_URL } from '@stubstage/core/donate-link';
import { requestLanguageUrl } from '@stubstage/core/issue-link';
import { canonicalUrl, isCurrent, DOCS_LAB_URL, DOCS_NPM_URL, DOCS_URL, NPM_URL, FOOTER_LINKS, FOOTER_NOTE, INSTALL_URL, NAV, OG_IMAGE } from './lib/site';
import { textOf } from '../scripts/smoke.mjs';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const read = (p: string) => readFileSync(here(p), 'utf8');
const repo = (p: string) => here(`../../../${p}`);

describe('shared layout (AC-3)', () => {
  it('has the header nav of the design', () => {
    expect(NAV.map((l) => [l.label, l.href])).toEqual([
      ['Playground', '/playground'],
      ['Docs', '/docs'],
      ['Compare', '/compare'],
      ['Lab', 'https://lab.stubstage.com'],
    ]);
  });
  it('has Articles, Privacy and Source code in the footer, an AGPL-3.0 note, and Donate last (D-23, #48)', () => {
    expect(FOOTER_NOTE).toBe('Open source under AGPL-3.0.');
    expect(FOOTER_LINKS.map((l) => [l.label, l.href])).toEqual([
      ['Articles', '/articles'],
      ['Privacy', '/privacy'],
      ['Source code', 'https://github.com/pkawula/stubstage'],
      ['Request a language', requestLanguageUrl()],
      ['Donate', 'https://buycoffee.to/stubstage'],
    ]);
    expect(DONATE_URL).toBe('https://buycoffee.to/stubstage');
    expect(FOOTER_LINKS.filter((l) => l.external).map((l) => l.label)).toEqual(['Request a language', 'Donate']);
    expect(new URL(requestLanguageUrl()).searchParams.get('body')).not.toMatch(/Extension (version|language)/);
  });
  it('has no open-source switch left in the site code', () => {
    expect(read('./lib/site.ts')).not.toMatch(/OPEN_SOURCE|footerNote|footerLinks/);
  });
  it('renders the shared parts in one layout that every page uses', () => {
    const header = read('./components/Header.astro');
    expect(header).toContain('aria-label="Main"');
    expect(header).toContain('min-height: 44px');
    expect(header).toMatch(/href="\/"/);
    const footer = read('./components/Footer.astro');
    expect(footer).toContain('FOOTER_NOTE');
    expect(footer).toContain("target={l.external ? '_blank' : undefined}");
    expect(footer).toContain("rel={l.external ? 'noopener noreferrer' : undefined}");
    expect(footer).toContain('background: var(--velvet)');
    const layout = read('./layouts/Layout.astro');
    for (const part of ['lang="en"', 'name="viewport"', '<title>', 'name="description"', 'rel="canonical"', 'image/svg+xml']) expect(layout).toContain(part);
    for (const page of ['index', 'privacy', '404']) expect(read(`./pages/${page}.astro`)).toContain('<Layout');
  });
  it('marks the nav link of the current page', () => {
    expect(isCurrent('/playground', '/playground')).toBe(true);
    expect(isCurrent('/playground.html', '/playground')).toBe(true);
    expect(isCurrent('/playground/', '/playground')).toBe(true);
    expect(isCurrent('/', '/playground')).toBe(false);
    expect(isCurrent('/playground', 'https://lab.stubstage.com')).toBe(false);
    expect(isCurrent('/docs', '/docs')).toBe(true); // gh-39a AC-1: every docs page marks Docs
    expect(isCurrent('/docs/first-mock.html', '/docs')).toBe(true);
    expect(isCurrent('/docs/test-lab', '/docs')).toBe(true);
    expect(isCurrent('/docsx', '/docs')).toBe(false);
    expect(isCurrent('/docs/first-mock', '/playground')).toBe(false);
    expect(read('./components/Header.astro')).toContain('aria-current');
  });
  it('builds canonical URLs on stubstage.com without .html or trailing slash', () => {
    expect(canonicalUrl('/')).toBe('https://stubstage.com/');
    expect(canonicalUrl('/index')).toBe('https://stubstage.com/');
    expect(canonicalUrl('/privacy.html')).toBe('https://stubstage.com/privacy');
    expect(canonicalUrl('/privacy/')).toBe('https://stubstage.com/privacy');
  });
  it('uses the brand logo mark as the favicon', () => {
    expect(readFileSync(here('../public/favicon.svg'), 'utf8')).toBe(readFileSync(repo('brand/logo-mark.svg'), 'utf8'));
  });
});

describe('brand tokens and fonts (AC-4)', () => {
  const tokens = read('./styles/tokens.css');
  it.each([
    ['velvet', '#35102C'],
    ['curtain', '#E5304F'],
    ['curtain-button', '#CF1F40'],
    ['curtain-button-hover', '#A5122F'],
    ['limelight', '#FFE27A'],
    ['powder', '#FBD9DC'],
    ['ticket', '#FFF1EC'],
  ])('defines --%s once as %s', (name, value) => {
    expect(tokens.match(new RegExp(`--${name}:`, 'g'))).toHaveLength(1);
    expect(tokens).toContain(`--${name}: ${value};`);
  });
  it('keeps hex values out of component styles except white on buttons', () => {
    for (const f of ['components/Header.astro', 'components/Footer.astro', 'pages/404.astro', 'layouts/Layout.astro']) {
      expect(read(`./${f}`).replace(/#fff\b/gi, '')).not.toMatch(/#[0-9a-f]{6}\b/i);
    }
  });
  it('loads the latin subset of the three families at the wanted weights, from fontsource', () => {
    const fonts = read('./styles/fonts.css');
    const imports = [...fonts.matchAll(/@import '([^']+)'/g)].map((m) => m[1]);
    expect(imports).toEqual([
      '@fontsource/rubik/latin-600.css', '@fontsource/rubik/latin-700.css', '@fontsource/rubik/latin-800.css',
      '@fontsource/figtree/latin-400.css', '@fontsource/figtree/latin-500.css', '@fontsource/figtree/latin-600.css', '@fontsource/figtree/latin-700.css',
      '@fontsource/martian-mono/latin-400.css', '@fontsource/martian-mono/latin-500.css',
    ]);
    for (const imp of imports) {
      const css = readFileSync(here(`../node_modules/${imp}`), 'utf8');
      expect(css).toContain('font-display: swap');
      expect(css).not.toMatch(/https?:\/\//);
    }
  });
});

describe('contrast (AC-11)', () => {
  const pairs: [string, string, string][] = [
    ['body text on white', '#35102C', '#FFFFFF'],
    ['link on white', '#CF1F40', '#FFFFFF'],
    ['link hover on white', '#A5122F', '#FFFFFF'],
    ['white on primary button', '#FFFFFF', '#CF1F40'],
    ['white on primary button hover', '#FFFFFF', '#A5122F'],
    ['outline button on white', '#35102C', '#FFFFFF'],
    ['footer text on velvet', '#FFF1EC', '#35102C'],
    ['limelight on velvet', '#FFE27A', '#35102C'],
    ['pre text on velvet', '#FFF1EC', '#35102C'],
    ['footer link hover on velvet', '#FFE27A', '#35102C'],
    ['muted text on white', '#74505F', '#FFFFFF'],
    ['muted text on ticket', '#74505F', '#FFF1EC'],
    ['body text on ticket', '#35102C', '#FFF1EC'],
    ['body text on powder (FAQ, playground)', '#35102C', '#FBD9DC'],
    ['lab link on powder', '#A5122F', '#FBD9DC'],
    ['lab link hover on powder', '#35102C', '#FBD9DC'],
    ['nav link hover on powder', '#A5122F', '#FBD9DC'],
  ];
  it.each(pairs)('%s passes AA (4.5:1)', (_n, fg, bg) => {
    expect(contrast(fg, bg)).toBeGreaterThanOrEqual(4.5);
  });
  it('shows white on the lighter curtain red fails, which is why buttons use #CF1F40', () => {
    expect(contrast('#FFFFFF', '#E5304F')).toBeLessThan(4.5);
  });
  it('shows the default link red fails on powder, so the playground lab link uses the hover red', () => {
    expect(contrast('#CF1F40', '#FBD9DC')).toBeLessThan(4.5);
    expect(read('./styles/playground.css')).toMatch(/\.cta \.lab \{[^}]*color: var\(--curtain-button-hover\)/);
    expect(read('./styles/tokens.css')).toContain('--curtain-button-hover: #A5122F');
    expect(read('./styles/tokens.css')).toContain('--powder: #FBD9DC');
  });
  it('never sets white text on the curtain red', () => {
    for (const f of ['components/Header.astro', 'components/Footer.astro', 'pages/404.astro', 'pages/index.astro', 'pages/privacy.astro']) {
      expect(read(`./${f}`)).not.toMatch(/var\(--curtain\)/);
    }
  });
});

describe('responsive (AC-11)', () => {
  it('wraps the header and nav, and scales the 404 h1 down from 56px', () => {
    const header = read('./components/Header.astro');
    expect(header.match(/flex-wrap: wrap/g)).toHaveLength(2);
    const nf = read('./pages/404.astro');
    expect(nf).toMatch(/h1 \{[^}]*font-size: clamp\(\d+px, \d+vw, 56px\)/);
    expect(nf).toContain('overflow-x: auto');
  });
});

describe('privacy page: counting visits (gh-41 AC-8)', () => {
  const page = () => textOf(/<div class="policy">([\s\S]*?)\n<\/div>\n<\/Layout>/.exec(read('./pages/privacy.astro'))?.[1] ?? '');
  it('names Cloudflare Web Analytics, /install and what is stored, and drops the "later" sentence', () => {
    const t = page();
    expect(t).toContain('Cloudflare Web Analytics');
    expect(t).toContain('/install');
    expect(t).toContain('no cookies');
    expect(t).toContain('no browser storage');
    expect(t).toContain('it does not identify you');
    expect(t).toContain('page views per page, referring sites, countries, browser and device type, and page load speed');
    expect(t).toMatch(/only the time and the page or site the click came from/);
    expect(t).toMatch(/never stores your IP address, your browser details or a cookie/);
    expect(t).not.toContain('If we add visit statistics later');
    expect(t).toMatch(/legitimate interest in running a secure website, counting visits/);
  });
});

describe('privacy page: feedback from the extension (#59 AC-16)', () => {
  const page = () => textOf(/<div class="policy">([\s\S]*?)\n<\/div>\n<\/Layout>/.exec(read('./pages/privacy.astro'))?.[1] ?? '');
  it('section 4 says feedback is a GitHub issue or email you review and send yourself, and the date changed', () => {
    const t = page();
    const s4 = t.slice(t.indexOf('4. When you contact us'), t.indexOf('5. Chrome Web Store'));
    expect(s4).toContain('Feedback from the extension is a GitHub issue or an email that you review and send yourself. Stubstage sends nothing.');
    expect(t).toContain('Last updated: 29 December 2026');
  });
});

describe('README (gh-41 AC-11)', () => {
  const readme = () => read('../README.md');
  it('names the one Worker route, the binding, the var and the Web Analytics step, in the right order', () => {
    const r = readme();
    expect(r).not.toMatch(/no cookies, no Worker code/i);
    expect(r).toContain('one Worker route: /install');
    expect(r).toContain('INSTALLS');
    expect(r).toContain('INSTALL_TARGET');
    expect(r).toContain('Web Analytics');
    expect(r).not.toMatch(/Web Analytics auto-injection[^.]*is off/);
    expect(r).toContain('dist/server/wrangler.json');
    expect(r.indexOf('Enable Analytics Engine')).toBeLessThan(r.indexOf('Deploy `main`'));
    expect(r.indexOf('shows the new text')).toBeLessThan(r.indexOf('Turn on Web Analytics'));
    expect(r).toMatch(/SELECT[\s\S]*blob1[\s\S]*stubstage_installs/);
    expect(r).toMatch(/cache-control: no-store/);
  });
});

describe('config (AC-2, AC-7, AC-9, AC-12)', () => {
  it('wrangler.jsonc has the Worker, previews, one custom domain, 404 handling, the one dataset and no other bindings', () => {
    const w = read('../wrangler.jsonc');
    expect(w).toContain('"name": "stubstage"');
    expect(w).toContain('"workers_dev": true');
    expect(w).toContain('"preview_urls": true');
    expect(w).toContain('"routes": [{ "pattern": "stubstage.com", "custom_domain": true }]');
    expect(w).toContain('"not_found_handling": "404-page"');
    expect(w).toContain('"run_worker_first": ["/install"]');
    expect(w).toContain('"analytics_engine_datasets": [{ "binding": "INSTALLS", "dataset": "stubstage_installs" }]');
    expect(w).not.toMatch(/"(?:kv_namespaces|durable_objects|d1_databases|r2_buckets|queues|services|secrets)"/);
  });
  it('INSTALL_TARGET is the store listing, and the only var (gh-41 AC-4)', () => {
    const w = read('../wrangler.jsonc');
    expect(/"vars":\s*\{([^}]*)\}/.exec(w)?.[1]?.trim()).toBe('"INSTALL_TARGET": "https://chromewebstore.google.com/detail/lcbebgocohhmkefplkbcjjfaghdekncp"');
  });
  it('/install has no rule in public/_redirects: it is the Worker route (gh-41 AC-5)', () => {
    const r = read('../public/_redirects');
    expect(r.split('\n').filter((l) => l.trim() && !l.startsWith('#'))).toEqual([]);
    expect(r).toMatch(/#41/);
    expect(read('../astro.config.mjs')).toMatch(/one on-demand route.*\/install/i);
  });
  it('/install is the one on-demand page and no client code touches storage or cookies', () => {
    const page = read('./pages/install.ts');
    expect(page).toContain('export const prerender = false');
    for (const f of ['./lib/install.ts', './pages/install.ts']) expect(read(f)).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie|set-cookie/i);
  });
  it('no page links /install with prefetch or prerender, and no page has speculation rules (gh-41 AC-6)', () => {
    const files = readdirSync(here('.'), { recursive: true }).map(String).filter((f) => /\.(astro|mdx?|ts)$/.test(f) && !f.endsWith('.test.ts'));
    for (const f of files) {
      const text = read(`./${f}`);
      expect(text, f).not.toMatch(/speculationrules/i);
      expect(text, f).not.toMatch(/rel=["'](?:prefetch|prerender)["']/i);
    }
  });
  it('astro config: site, passthrough image service, sitemap, no sessions', () => {
    const a = read('../astro.config.mjs');
    expect(a).toContain("site: 'https://stubstage.com'");
    expect(a).toContain("imageService: 'passthrough'");
    expect(a).toContain('sitemap(');
    expect(a).toContain('session: false');
  });
  it('robots.txt allows everything and names the sitemap', () => {
    expect(read('../public/robots.txt')).toBe('User-agent: *\nAllow: /\n\nSitemap: https://stubstage.com/sitemap-index.xml\n');
  });
  it('ships no React or Tailwind, and the website uses core only through the ./mock subpath', () => {
    const pkg = JSON.parse(read('../package.json'));
    const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    expect(deps.filter((d) => /react|tailwind/.test(d))).toEqual([]);
    expect(pkg.name).toBe('@stubstage/website');
    expect(pkg.dependencies['@stubstage/core']).toBe('workspace:*');
    const core = JSON.parse(readFileSync(repo('packages/core/package.json'), 'utf8'));
    expect(core.exports['./mock']).toBe('./src/mock.ts');
    for (const f of ['lib/demo.ts', 'scripts/home.ts']) expect(read(`./${f}`)).not.toMatch(/from '@stubstage\/core'/);
    expect(pkg.scripts.typecheck).toBe('astro check');
  });
  it('CI runs on batch pushes and by hand only, with the steps in order', () => {
    const ci = readFileSync(repo('.github/workflows/ci.yml'), 'utf8');
    expect(ci).toMatch(/on:\n {2}push:\n {4}branches: \['batch\/\*\*'\]\n {2}workflow_dispatch:/);
    expect(ci).not.toMatch(/pull_request|main|secrets|playwright|e2e/i);
    expect(ci).toContain('cancel-in-progress: true');
    const steps = [...ci.matchAll(/^ {6}- (?:uses|run): (.+)$/gm)].map((m) => m[1]?.replace(/@[0-9a-f]{40} # v[\d.]+$/, '@pinned'));
    expect(steps).toEqual([
      'actions/checkout@pinned',
      'pnpm/action-setup@pinned',
      'actions/setup-node@pinned',
      'pnpm install --frozen-lockfile',
      'pnpm lint',
      'pnpm typecheck',
      'git diff --exit-code -- apps/extension/shared/text/messages.generated.ts',
      'pnpm test',
      'pnpm --filter @stubstage/website build',
      'node apps/website/scripts/check-dist.mjs',
    ]);
    expect(ci).toContain('node-version-file: .node-version');
    expect(readFileSync(repo('.node-version'), 'utf8').trim()).toBe('22');
  });
  it('root config: vitest includes the website, eslint ignores its build dirs, build:website exists', () => {
    expect(readFileSync(repo('vitest.config.ts'), 'utf8')).toContain('apps/website/**/*.test.ts');
    const lint = readFileSync(repo('eslint.config.js'), 'utf8');
    for (const d of ['dist', '.astro', '.wrangler']) expect(lint).toContain(`**/${d}/**`);
    const root = JSON.parse(readFileSync(repo('package.json'), 'utf8'));
    expect(root.scripts['build:website']).toBe('pnpm --filter @stubstage/website build');
    expect(root.scripts.build).toBe('pnpm --filter @stubstage/extension build');
  });
});

describe('landing page layout and links (AC-2, AC-8, AC-9)', () => {
  it('Layout has optional full-bleed and dark-header props that other pages do not set', () => {
    const layout = read('./layouts/Layout.astro');
    expect(layout).toContain('fullBleed?: boolean');
    expect(layout).toContain('darkHeader?: boolean');
    expect(layout).toMatch(/fullBleed = false, darkHeader = false/);
    for (const page of ['privacy', '404']) expect(read(`./pages/${page}.astro`)).not.toMatch(/fullBleed|darkHeader/);
    expect(read('./pages/index.astro')).toMatch(/fullBleed darkHeader/);
    expect(read('./components/Header.astro')).toContain('color: var(--ticket)');
  });
  it('Layout writes the Open Graph and Twitter tags on every page', () => {
    const layout = read('./layouts/Layout.astro');
    for (const t of ['og:title', 'og:description', 'og:url', 'og:type', 'og:image"', 'og:image:width', 'og:image:height', 'og:image:alt', 'twitter:card', 'twitter:image']) expect(layout).toContain(t);
    expect(OG_IMAGE).toBe('https://stubstage.com/og.png');
    expect(readFileSync(here('../public/og.png')).equals(readFileSync(repo('brand/social.png')))).toBe(true);
  });
  it('docs links come from one const and the home sections use it', () => {
    expect(DOCS_URL).toBe('/docs');
    expect(NAV.find((l) => l.label === 'Docs')?.href).toBe(DOCS_URL);
    expect(read('./components/home/Watch.astro')).toContain('DOCS_URL');
    expect(DOCS_LAB_URL).toBe('/docs/test-lab'); // gh-39a AC-12: "How the lab works" opens the Test lab page
    expect(read('./components/home/Lab.astro')).toContain('DOCS_LAB_URL');
    for (const f of ['Watch', 'Lab']) expect(read(`./components/home/${f}.astro`)).not.toContain('"/docs');
  });
  it('home title and Install links', () => {
    expect(read('./pages/index.astro')).toContain('title="Stubstage: decide what your API says next"');
    for (const f of ['Hero', 'FinalCta']) expect(read(`./components/home/${f}.astro`)).toContain('INSTALL_URL');
    expect(INSTALL_URL).toBe('/install');
  });
  it('white text sits on the darker red only (AC-11)', () => {
    for (const f of ['Hero', 'FinalCta', 'Lab', 'Npm', 'Watch', 'Ai', 'Faq', 'Features', 'Curtains']) {
      const css = read(`./components/home/${f}.astro`).split('<style>')[1] ?? '';
      expect(css).not.toMatch(/var\(--curtain\)[^;]*;[^}]*color: #fff|background: var\(--curtain\)/);
    }
    expect(read('./components/home/FinalCta.astro')).toContain('background: var(--curtain-button)');
  });
});

describe('sticky footer', () => {
  it('makes body a full-height flex column and main grow', () => {
    const css = read('./styles/global.css');
    const body = /\nbody\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(body).toMatch(/min-height:\s*100vh/);
    expect(body).toMatch(/min-height:\s*100dvh/);
    expect(body).toMatch(/display:\s*flex/);
    expect(body).toMatch(/flex-direction:\s*column/);
    expect(css).toMatch(/body > main\s*\{[^}]*flex:\s*1/);
  });
});

describe('privacy page: data that leaves the browser (#149)', () => {
  const html = () => /<div class="policy">([\s\S]*?)\n<\/div>\n<\/Layout>/.exec(read('./pages/privacy.astro'))?.[1] ?? '';
  const page = () => textOf(html());
  const ai = () => {
    const t = page();
    return t.slice(t.indexOf('AI (optional)'), t.indexOf('3. The website'));
  };
  it('AC-1: no "collects nothing" claims, and the In short box is honest', () => {
    const t = page();
    const meta = /description="([^"]*)"/.exec(read('./pages/privacy.astro'))?.[1] ?? '';
    for (const bad of ['collects nothing', 'All of it stays in your browser', 'does not send any of this to us or to anyone else', 'or to anyone else']) {
      expect(t).not.toContain(bad);
      expect(meta).not.toContain(bad);
    }
    const short = t.slice(t.indexOf('In short:'), t.indexOf('This policy covers'));
    expect(short).toMatch(/no account/);
    expect(short).toMatch(/no tracking/);
    expect(short).toMatch(/no server of ours/);
    expect(short).toMatch(/mocks (are kept|stay) on your computer/i);
    expect(short).toMatch(/nothing is sent to us/i);
    expect(short).toMatch(/AI provider if you turn on AI and press Send/);
    expect(short).toMatch(/files you ask it to load/);
    expect(short).toMatch(/redirect/);
  });
  it('AC-2: section 2 has an "AI (optional)" sub-heading that says what is sent', () => {
    expect(html()).toMatch(/<h3>AI \(optional\)<\/h3>/);
    const a = ai();
    expect(a).toMatch(/off until you set it up/);
    expect(a).toMatch(/only runs when you press Send/);
    expect(a).toMatch(/your own key/);
    for (const n of ['Anthropic', 'OpenAI', 'OpenRouter']) expect(a).toContain(n);
    expect(a).toMatch(/sign in with OpenRouter/);
    expect(a).toMatch(/Ollama and Chrome's built-in model run on this computer/);
    expect(a).toMatch(/nothing goes to a provider/);
    expect(a).toMatch(/Setting up AI \(loading the model list, checking a key, signing in with OpenRouter\) sends your key, and no mock data, to the provider you chose/);
    expect(a).toMatch(/the method, the path, field names and types, cue types and statuses/);
    expect(a).toMatch(/matching shapes from your kept API file/);
    expect(a).toMatch(/Headers, cookies and query values are never sent/);
    expect(a).toContain('Also send example values from this mock');
    expect(a).toMatch(/look like tokens are removed/);
    expect(a).toMatch(/note you type for the AI is sent too/);
    expect(a).toMatch(/see exactly what will be sent before it is sent/);
    expect(a).toMatch(/in memory until the browser closes/);
    expect(a).toMatch(/encrypted on your computer with your passphrase/);
    expect(a).toMatch(/never sent to us/);
    expect(a).toMatch(/provider's own privacy policy and terms apply/);
    expect(html()).toContain('href="/docs/ai-scenarios"');
    expect(html()).toContain('href="/docs/where-keys-are-kept"');
  });
  it('AC-3: the data list names recordings, the kept API file and settings', () => {
    const t = page();
    const s2 = t.slice(t.indexOf('2. The extension'), t.indexOf('AI (optional)'));
    expect(s2).toMatch(/Recorded responses/);
    expect(s2).toMatch(/without cookies, sign-in tokens and Authorization headers/);
    expect(s2).toMatch(/Your API file/);
    expect(s2).toMatch(/endpoints and schemas, not the file text/);
    expect(s2).toMatch(/Your settings/);
    expect(s2).toMatch(/Scenarios from AI waiting for review/);
    expect(s2).toMatch(/Ollama address/);
    expect(s2).not.toMatch(/only ways data leaves/);
    expect(s2).toMatch(/only data that leaves your computer is what you choose to send/);
    expect(s2).toMatch(/language, AI provider and model, and fields you left out/);
  });
  it('AC-4: remote files are loaded only after "Load them", without cookies', () => {
    const t = page();
    expect(t).toMatch(/only after you press "Load them"/);
    expect(t).toMatch(/without cookies/);
    expect(t).toMatch(/see your IP address/);
  });
  it('gh-149: sign-in, remote files and redirects are disclosed; section 6 names the AI provider', () => {
    const t = page();
    expect(t).toMatch(/opens OpenRouter's website, which handles the sign-in under its own privacy policy/);
    expect(t).toMatch(/sends requests to the addresses written in the file/);
    expect(t).toMatch(/Stubstage does not send any of this to us\. The only data that leaves your computer is what you choose to send/);
    const s6 = t.slice(t.indexOf('6. Legal basis'), t.indexOf('7. Your rights'));
    expect(s6).toMatch(/We receive no data from the extension/);
    expect(s6).toMatch(/AI provider you choose processes what you send under its own terms/);
    const listing = read('../../../store-screenshots/LISTING.md');
    const du = listing.slice(listing.indexOf('### Data usage'));
    expect(du).toMatch(/Website content/);
    expect(du).toMatch(/Authentication information[^\n]*NOT/);
  });
  it('AC-5: which sites can read the mocks', () => {
    const t = page();
    expect(t).toMatch(/page on a site you allowed can read the mocks that apply to it/);
    expect(t).toMatch(/Mocks without a page address apply to every site you allowed/);
    expect(t).toMatch(/By default, mocks made by Record or HAR import apply only to the site they came from/);
    expect(t).toMatch(/change or clear the page address/);
    expect(t).toMatch(/HAR file with no known site makes mocks for every site you allowed/);
  });
  it('AC-6: dated 29 December 2026', () => {
    expect(page()).toContain('Last updated: 29 December 2026');
  });
  it('AC-7..10: README, MARKETING, LISTING and the home page say the same', () => {
    const readme = read('../../../README.md');
    const priv = readme.slice(readme.indexOf('## Private by design'), readme.indexOf('## Status'));
    expect(priv).not.toMatch(/Mocks stay on your computer; Stubstage has no server\./);
    expect(priv).toMatch(/no server of ours/);
    expect(priv).toMatch(/nothing is sent to us/i);
    expect(priv).toMatch(/AI[^.]*provider you choose/);
    expect(priv).toContain('https://stubstage.com/privacy');
    const status = readme.slice(readme.indexOf('## Status'), readme.indexOf('## Development'));
    expect(status).toContain('[Install it from the Chrome Web Store](https://stubstage.com/install)');
    expect(status).not.toContain('not yet in the Chrome Web Store');
    expect(status).toContain('docs/ROADMAP.md');
    expect(status).not.toMatch(/planned/);
    expect(read('../../../docs/MARKETING.md')).not.toContain('collects nothing');
    const listing = read('../../../store-screenshots/LISTING.md');
    expect(listing).not.toContain('collects nothing');
    expect(listing).not.toContain('nothing is sent to us or to anyone else');
    expect(listing).toMatch(/optional[^\n]*provider/i);
    const home = read('./components/home/Ai.astro');
    expect(home).not.toContain('It stays on your computer');
    expect(home).toContain('It goes only to the provider you chose. We have no server that could receive it.');
  });
});

describe('npm-on-site: homepage section', () => {
  const npm = () => read('./components/home/Npm.astro');
  it('npm-on-site AC-3: its own section between the lab and the questions, with the copy', () => {
    expect(read('./pages/index.astro')).toMatch(/<Lab \/>\s*<Npm \/>\s*<Faq \/>/);
    expect(npm()).toMatch(/<h2 id="npm-title" class="h2">Use your mocks in tests<\/h2>/);
    expect(textOf(npm().split('---')[2]?.split('<style>')[0] ?? '')).toContain('The npm package stubstage plays your mock files in Playwright and Cypress tests, without the extension. It also has a command line, and an MCP server for AI agents. npm install --save-dev stubstage How to install it See it on npm');
    expect(npm()).not.toMatch(/<h3|<script|#[0-9a-f]{3,6}\b|target=|<img/i);
  });
  it('npm-on-site AC-4: it links to npm (same tab) and the Install page section, from constants', () => {
    expect(NPM_URL).toBe('https://www.npmjs.com/package/stubstage');
    expect(DOCS_NPM_URL).toBe('/docs#install-the-npm-package');
    expect(npm()).toContain('<a class="btn btn-primary" href={DOCS_NPM_URL}>How to install it</a>');
    expect(npm()).toContain('<a class="btn btn-outline" href={NPM_URL}>See it on npm</a>');
    expect(npm()).not.toMatch(/"\/docs|npmjs\.com/);
  });
});
