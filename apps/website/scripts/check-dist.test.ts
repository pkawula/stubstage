import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DONATE_URL as SHARED_DONATE_URL } from '@stubstage/core/donate-link';
import { noticesText } from '../../extension/scripts/notices.mjs';
import { headerProblems, headersFileProblems, headersOfRule } from './security-headers.mjs';
import { inlineScriptProblems, ARTICLE_FILES, articleProblems, builtFile, compareProblems, placeholderProblems, clipProblems, CLIP_SLUGS, DOCS_FILES, docsPageProblems, pagefindCodeProblems, pagefindProblems, pageGraph, mp4Info, videoProblems, webmInfo, fontProblems, jsBudgetProblems, jsGraph, pageJsProblems, scriptProblems, socialProblems, webpSize, foreignCssRefs, foreignHtmlRefs, headProblems, seoProblems, storageProblems, wranglerProblems, noticesProblems, anchorProblems, donateProblems, DONATE_URL } from './check-dist.mjs';

const OG = `<meta property="og:title" content="T"><meta property="og:description" content="d"><meta property="og:url" content="https://stubstage.com/x">
<meta property="og:type" content="website"><meta property="og:image" content="https://stubstage.com/og.png"><meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630"><meta property="og:image:alt" content="alt"><meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="https://stubstage.com/og.png">`;
const goodHead = `<html lang="en"><head><meta name="viewport" content="width=device-width"><title>T</title>
<meta name="description" content="d"><link rel="canonical" href="https://stubstage.com/x"><link rel="icon" href="/favicon.svg" type="image/svg+xml">${OG}</head>
<body><nav aria-label="Main"></nav></body></html>`;

describe('check-dist: fonts (AC-2a)', () => {
  it('passes with all three families', () => {
    expect(fontProblems(['figtree-latin-400-normal.a.woff2', 'rubik-latin-800-normal.b.woff2', 'martian-mono-latin-400-normal.c.woff2'])).toEqual([]);
  });
  it('names the missing family', () => {
    expect(fontProblems(['figtree-latin-400-normal.a.woff2', 'rubik-latin-800-normal.b.woff2'])).toEqual(['no martian-mono woff2 file in dist/']);
  });
});

describe('check-dist: third-party hosts (AC-2b)', () => {
  it('flags scripts, styles and images on other hosts, not paths or the own host', () => {
    const html = `<script src="https://cdn.x.com/a.js"></script><link rel="stylesheet" href="//fonts.googleapis.com/css">
      <link rel="canonical" href="https://stubstage.com/"><img src="/a.png"><img src="https://i.x.com/a.png">`;
    expect(foreignHtmlRefs(html)).toEqual([
      '<script src="https://cdn.x.com/a.js">',
      '<link href="//fonts.googleapis.com/css">',
      '<img src="https://i.x.com/a.png">',
    ]);
  });
  it('flags CSS url() and @import on other hosts', () => {
    expect(foreignCssRefs('@font-face{src:url(/_astro/a.woff2)} a{background:url("https://x.com/a.png")} @import "https://y.com/a.css";')).toEqual([
      'url(https://x.com/a.png)',
      '@import https://y.com/a.css',
    ]);
  });
});

describe('check-dist: shared head (AC-3)', () => {
  it('accepts a full head', () => {
    expect(headProblems(goodHead, 'a.html')).toEqual([]);
  });
  it.each([
    ['lang="en"', 'no lang="en"'],
    ['<meta name="viewport" content="width=device-width">', 'no viewport meta'],
    ['<title>T</title>', 'no title'],
    ['<meta name="description" content="d">', 'no meta description'],
    ['<link rel="canonical" href="https://stubstage.com/x">', 'no canonical on https://stubstage.com/'],
    ['<link rel="icon" href="/favicon.svg" type="image/svg+xml">', 'no SVG favicon'],
    ['<nav aria-label="Main"></nav>', 'no nav aria-label="Main"'],
  ])('flags a head without %s', (part, message) => {
    expect(headProblems(goodHead.replace(part, ''), 'a.html')).toEqual([`a.html: ${message}`]);
  });
  it('flags a wrong Donate link and document.cookie', () => {
    expect(headProblems(goodHead + '<a>Donate</a><script>document.cookie="a=b"</script>', 'a.html')).toHaveLength(2);
  });
  it('accepts a Donate link to the donation URL', () => {
    expect(headProblems(goodHead + `<a href="${DONATE_URL}" target="_blank" rel="noopener noreferrer">Donate</a>`, 'a.html')).toEqual([]);
  });
});

describe('check-dist: Donate links (#48 AC-2)', () => {
  const url = 'https://buycoffee.to/stubstage';
  it('has the same URL as the shared constant', () => {
    expect(DONATE_URL).toBe(SHARED_DONATE_URL);
    expect(DONATE_URL).toBe(url);
  });
  it.each([
    `<a href="${url}">Donate</a>`,
    `<a class="x" href='${url}' data-astro-cid-1><span>DONATE</span></a>`,
    `<a href=${url}>donate</a>`,
    '<a href="/privacy">Privacy</a><p>Donate</p><abbr>Donate</abbr>',
    '<a href="/x">Donations are welcome</a>',
  ])('accepts %s', (html) => {
    expect(donateProblems(html, 'a.html')).toEqual([]);
  });
  it.each([
    '<a>Donate</a>',
    `<a data-href="${url}">Donate</a>`,
    '<a href="https://example.com/stubstage">Donate</a>',
    '<a href="https://buycoffee.to/other">Donate</a>',
    `<a href="${url}/">Donate</a>`,
    '<a href="http://buycoffee.to/stubstage">Donate</a>',
    `<a href="${url}?ref=x">Donate</a>`,
    '<a href="/x"><span>Don<b>ate</b></span></a>',
    '<A HREF="/x">\n  please donate\n</A>',
    `<a href="${url}">Donate</a><a href="/x">Donate</a>`,
  ])('flags %s', (html) => {
    expect(donateProblems(html, 'a.html')).toHaveLength(1);
  });
});

describe('check-dist: wrangler config (AC-2c, gh-41 AC-5)', () => {
  const good = {
    name: 'stubstage', main: 'entry.mjs', workers_dev: true, preview_urls: true,
    routes: [{ pattern: 'stubstage.com', custom_domain: true }],
    assets: { not_found_handling: '404-page', run_worker_first: ['/install'] },
    analytics_engine_datasets: [{ binding: 'INSTALLS', dataset: 'stubstage_installs' }],
    vars: { INSTALL_TARGET: '/' },
    kv_namespaces: [], d1_databases: [], r2_buckets: [], durable_objects: { bindings: [] }, queues: { producers: [], consumers: [] },
  };
  it('accepts the expected config', () => expect(wranglerProblems(good)).toEqual([]));
  it('accepts the config without the Analytics Engine dataset (counting off)', () => {
    const off: Record<string, unknown> = { ...good };
    delete off.analytics_engine_datasets;
    expect(wranglerProblems(off)).toEqual([]);
    expect(wranglerProblems({ ...good, analytics_engine_datasets: [] })).toEqual([]);
  });
  it('accepts a Chrome Web Store listing as INSTALL_TARGET', () => {
    expect(wranglerProblems({ ...good, vars: { INSTALL_TARGET: 'https://chromewebstore.google.com/detail/stubstage/abc' } })).toEqual([]);
  });
  it('flags a wrong name, flags and routes', () => {
    expect(wranglerProblems({ ...good, name: 'x' })).toHaveLength(1);
    expect(wranglerProblems({ ...good, workers_dev: false })).toHaveLength(1);
    expect(wranglerProblems({ ...good, preview_urls: undefined })).toHaveLength(1);
    expect(wranglerProblems({ ...good, routes: [] })).toHaveLength(1);
    expect(wranglerProblems({ ...good, routes: [...good.routes, { pattern: 'www.stubstage.com', custom_domain: true }] })).toHaveLength(1);
    expect(wranglerProblems({ ...good, route: 'stubstage.com/*' })).toHaveLength(1);
  });
  it('requires the Worker for /install only, the dataset, the var and the 404 page', () => {
    expect(wranglerProblems({ ...good, assets: { ...good.assets, run_worker_first: true } })).toHaveLength(1);
    expect(wranglerProblems({ ...good, assets: { ...good.assets, run_worker_first: ['/install', '/x'] } })).toHaveLength(1);
    expect(wranglerProblems({ ...good, assets: { run_worker_first: ['/install'] } })).toHaveLength(1);
    expect(wranglerProblems({ ...good, main: undefined })).toHaveLength(1);
    expect(wranglerProblems({ ...good, analytics_engine_datasets: [...good.analytics_engine_datasets, { binding: 'Y', dataset: 'other' }] })).toHaveLength(1);
    expect(wranglerProblems({ ...good, analytics_engine_datasets: [{ binding: 'X', dataset: 'stubstage_installs' }] })).toHaveLength(1);
    expect(wranglerProblems({ ...good, vars: {} })).toHaveLength(1);
    expect(wranglerProblems({ ...good, vars: { INSTALL_TARGET: '/', KEY: 'x' } })).toHaveLength(1);
    expect(wranglerProblems({ ...good, vars: { INSTALL_TARGET: 'https://evil.example/' } })).toHaveLength(1);
  });
  it('forbids KV, D1, R2, Durable Objects, Queues and secrets', () => {
    expect(wranglerProblems({ ...good, kv_namespaces: [{ binding: 'K', id: '1' }] })).toHaveLength(1);
    expect(wranglerProblems({ ...good, d1_databases: [{ binding: 'D' }] })).toHaveLength(1);
    expect(wranglerProblems({ ...good, r2_buckets: [{ binding: 'R' }] })).toHaveLength(1);
    expect(wranglerProblems({ ...good, durable_objects: { bindings: [{ name: 'O' }] } })).toHaveLength(1);
    expect(wranglerProblems({ ...good, queues: { producers: [{ queue: 'q' }], consumers: [] } })).toHaveLength(1);
    expect(wranglerProblems({ ...good, secrets: { required: ['X'] } })).toHaveLength(1);
  });
});

describe('check-dist: no browser storage (gh-41 AC-7)', () => {
  it('flags storage and cookie identifiers', () => {
    expect(storageProblems('var a = 1', 'a.js')).toEqual([]);
    for (const w of ['localStorage', 'sessionStorage', 'indexedDB', 'document.cookie']) expect(storageProblems(`x.${w}.y`, 'a.js')).toEqual([`a.js: uses ${w}`]);
  });
});

describe('check-dist: sitemap and robots (AC-9)', () => {
  const index = '<loc>https://stubstage.com/sitemap-0.xml</loc>';
  const urls = ['', 'playground', 'privacy', 'docs', 'docs/first-mock', 'docs/test-lab', 'docs/sequences', 'docs/streams', 'docs/match-requests', 'docs/record-and-import', 'docs/api-checks', 'docs/ai-scenarios', 'docs/where-keys-are-kept', 'docs/playwright', 'docs/cypress', 'docs/mcp', 'docs/limits', 'compare', 'compare/requestly', 'compare/tweak', 'compare/mokku', 'articles', 'articles/mock-api-response-in-chrome', 'articles/test-polling', 'articles/test-websocket-without-backend', 'articles/test-streaming-ai-reply-that-fails'].map((p) => `<loc>https://stubstage.com/${p}</loc>`).join('');
  const robots = 'User-agent: *\nAllow: /\n\nSitemap: https://stubstage.com/sitemap-index.xml\n';
  it('accepts a good set', () => expect(seoProblems(index, urls, robots)).toEqual([]));
  it('flags a missing page, the 404 page, a blocking robots.txt and a missing sitemap line', () => {
    expect(seoProblems(index, urls.replace('<loc>https://stubstage.com/privacy</loc>', ''), robots)).toEqual(['sitemap: https://stubstage.com/privacy missing']);
    expect(seoProblems(index, urls.replace('<loc>https://stubstage.com/docs/test-lab</loc>', ''), robots)).toEqual(['sitemap: https://stubstage.com/docs/test-lab missing']);
    expect(seoProblems(index, urls.replace('<loc>https://stubstage.com/playground</loc>', ''), robots)).toEqual(['sitemap: https://stubstage.com/playground missing']);
    expect(seoProblems(index, urls.replace('<loc>https://stubstage.com/articles/test-polling</loc>', ''), robots)).toEqual(['sitemap: https://stubstage.com/articles/test-polling missing']);
    expect(seoProblems(index, urls.replace('<loc>https://stubstage.com/articles</loc>', ''), robots)).toEqual(['sitemap: https://stubstage.com/articles missing']);
    expect(seoProblems(index, urls + '<loc>https://stubstage.com/404</loc>', robots)).toHaveLength(1);
    expect(seoProblems(index, urls, 'User-agent: *\nDisallow: /\n')).toHaveLength(2);
    expect(seoProblems(index, urls, 'User-agent: *\nAllow: /\n')).toEqual(['robots.txt does not name the sitemap']);
  });
});

describe('check-dist: Open Graph and Twitter tags (AC-9)', () => {
  it('accepts a full set', () => expect(socialProblems(goodHead, 'a.html')).toEqual([]));
  it.each([
    ['<meta property="og:title" content="T">', 'og:title'],
    ['<meta property="og:description" content="d">', 'og:description'],
    ['<meta property="og:url" content="https://stubstage.com/x">', 'og:url'],
    ['<meta property="og:type" content="website">', 'og:type'],
    ['<meta property="og:image" content="https://stubstage.com/og.png">', 'og:image'],
    ['<meta property="og:image:width" content="1200">', 'og:image:width'],
    ['<meta property="og:image:height" content="630">', 'og:image:height'],
    ['<meta property="og:image:alt" content="alt">', 'og:image:alt'],
    ['<meta name="twitter:card" content="summary_large_image">', 'twitter:card'],
    ['<meta name="twitter:image" content="https://stubstage.com/og.png">', 'twitter:image'],
  ])('flags a page without %s', (part, name) => {
    const problems = socialProblems(goodHead.replace(part, ''), 'a.html');
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(name);
  });
  it('flags an og:url that is not the canonical URL and an og:title that is not the title', () => {
    expect(socialProblems(goodHead.replace('og:url" content="https://stubstage.com/x', 'og:url" content="https://stubstage.com/y'), 'a.html')).toHaveLength(1);
    expect(socialProblems(goodHead.replace('og:title" content="T', 'og:title" content="U'), 'a.html')).toHaveLength(1);
  });
});

describe('check-dist: scripts and autoplay (AC-10)', () => {
  const home = 'Stubstage: decide what your API says next';
  it('wants the home title and exactly one script on the landing page', () => {
    expect(scriptProblems(`<title>${home}</title><script type="module" src="/a.js"></script>`, 'index.html')).toEqual([]);
    expect(scriptProblems(`<title>${home}</title>`, 'index.html')).toHaveLength(1);
    expect(scriptProblems(`<title>${home}</title><script></script><script></script>`, 'index.html')).toHaveLength(1);
    expect(scriptProblems('<title>Other</title><script type="module" src="/a.js"></script>', 'index.html')).toHaveLength(1);
  });
  it('wants the playground title and exactly one module script on /playground', () => {
    const title = 'Playground: try a Stubstage sequence';
    expect(scriptProblems(`<title>${title}</title><script type="module" src="/a.js"></script>`, 'playground.html')).toEqual([]);
    expect(scriptProblems(`<title>${title}</title>`, 'playground.html')).toHaveLength(1);
    expect(scriptProblems(`<title>${title}</title><script src="/a.js"></script>`, 'playground.html')).toHaveLength(1);
    expect(scriptProblems(`<title>${title}</title><script type="module" src="/a.js"></script><script type="module" src="/b.js"></script>`, 'playground.html')).toHaveLength(1);
    expect(scriptProblems('<title>Other</title><script type="module" src="/a.js"></script>', 'playground.html')).toHaveLength(1);
    expect(scriptProblems(`<title>${title}</title><script type="module" src="/a.js"></script>`, 'privacy.html')).toHaveLength(1);
  });
  it('keeps every other page free of scripts', () => {
    expect(scriptProblems('<title>P</title>', 'privacy.html')).toEqual([]);
    expect(scriptProblems('<title>P</title><script src="/a.js"></script>', 'privacy.html')).toHaveLength(1);
  });
  it('flags an autoplay attribute', () => {
    expect(scriptProblems(`<title>${home}</title><script type="module" src="/a.js"></script><video autoplay></video>`, 'index.html')).toHaveLength(1);
  });
});

describe('check-dist: JS budget (AC-10)', () => {
  it('passes under 12 KB gzipped in total and fails over', () => {
    expect(jsBudgetProblems({ 'a.js': 6000, 'b.js': 6000 })).toEqual([]);
    expect(jsBudgetProblems({ 'a.js': 6000, 'b.js': 6289 })).toHaveLength(1);
  });
});

describe('check-dist: per-page JS (gh-38 AC-14)', () => {
  const files: Record<string, string> = {
    '/_astro/home.js': 'import{a}from"./shared.js";a();',
    '/_astro/play.js': 'import{a}from"./shared.js";import"./extra.js";x(import("./lazy.js"));',
    '/_astro/shared.js': 'export const a=1;',
    '/_astro/extra.js': 'export const b=2;',
    '/_astro/lazy.js': 'export const c=3;',
  };
  const read = (p: string) => files[p];
  const page = (src: string) => `<script type="module" src="${src}"></script>`;
  it('follows static and dynamic imports from the entry', () => {
    expect([...jsGraph('/_astro/play.js', read).code.keys()].sort()).toEqual(['/_astro/extra.js', '/_astro/lazy.js', '/_astro/play.js', '/_astro/shared.js']);
    expect([...jsGraph('/_astro/home.js', read).code.keys()].sort()).toEqual(['/_astro/home.js', '/_astro/shared.js']);
  });
  it('accepts small pages and ignores pages without a script entry', () => {
    expect(pageJsProblems(page('/_astro/home.js'), 'index.html', read)).toEqual([]);
    expect(pageJsProblems(page('/_astro/play.js'), 'playground.html', read)).toEqual([]);
    expect(pageJsProblems('<p>x</p>', 'privacy.html', read)).toEqual([]);
  });
  it('flags a chunk that is not in dist', () => {
    expect(pageJsProblems(page('/_astro/gone.js'), 'index.html', read)).toEqual(['index.html: /_astro/gone.js is not in dist/']);
  });
  it('counts the chunks the entry imports: over 12 KB on / and over 16 KB on /playground', () => {
    const noise = (n: number) => Array.from({ length: n }, (_, i) => `${(Math.sin(i) * 1e9).toString(36)}${i}`).join(',');
    const withShared = (n: number): Record<string, string> => ({ ...files, '/_astro/shared.js': `export const a=[${noise(n)}];` });
    const mid = withShared(1300);
    const gzMid = gzipSync(mid['/_astro/shared.js']!).length;
    expect(gzMid).toBeGreaterThan(12 * 1024);
    expect(gzMid).toBeLessThan(16 * 1024);
    expect(pageJsProblems(page('/_astro/home.js'), 'index.html', (p) => mid[p])).toHaveLength(1);
    expect(pageJsProblems(page('/_astro/play.js'), 'playground.html', (p) => mid[p])).toEqual([]);
    const big = withShared(2000);
    expect(gzipSync(big['/_astro/shared.js']!).length).toBeGreaterThan(16 * 1024);
    expect(pageJsProblems(page('/_astro/play.js'), 'playground.html', (p) => big[p])).toHaveLength(1);
  });
  it('flags valibot and re2js code in a chunk', () => {
    for (const bad of ['x["~standard"]', 'x["~run"]', 'class RE2JSException{}', '/* valibot */']) {
      expect(pageJsProblems(page('/_astro/play.js'), 'playground.html', (p) => (p === '/_astro/shared.js' ? bad : files[p]))).toHaveLength(1);
    }
  });
  it('budgets the JS together, per page', () => {
    expect(jsBudgetProblems({ 'a.js': 9000, 'b.js': 6000 }, 16 * 1024)).toEqual([]);
    expect(jsBudgetProblems({ 'a.js': 9000, 'b.js': 7385 }, 16 * 1024)).toHaveLength(1);
  });
});

describe('check-dist: docs pages (gh-39a AC-7, AC-8)', () => {
  const title = 'Test lab: Stubstage docs';
  const inline = (code: string) => `<title>${title}</title><script type="module">${code}</script>`;
  it('wants the docs title and one module script, inline or a file', () => {
    expect(scriptProblems(inline('x()'), 'docs/test-lab.html')).toEqual([]);
    expect(scriptProblems(`<title>${title}</title><script type="module" src="/a.js"></script>`, 'docs/test-lab.html')).toEqual([]);
    expect(scriptProblems(`<title>${title}</title>`, 'docs/test-lab.html')).toHaveLength(1);
    expect(scriptProblems(inline('x()'), 'docs/first-mock.html')).toHaveLength(1);
    expect(scriptProblems('<title>Install Stubstage: docs</title><script type="module">x()</script>', 'docs.html')).toEqual([]);
  });
  it('counts inline code and the chunks it imports against 8 KB gzipped', () => {
    const noise = (n: number) => Array.from({ length: n }, (_, i) => `${(Math.sin(i) * 1e9).toString(36)}${i}`).join(',');
    const read = (p: string) => (p === '/_astro/big.js' ? `export const a=[${noise(900)}];` : undefined);
    expect(gzipSync(read('/_astro/big.js')!).length).toBeGreaterThan(8 * 1024);
    expect(pageJsProblems(inline('x()'), 'docs/test-lab.html', read)).toEqual([]);
    expect(pageJsProblems(inline('import{a}from"/_astro/big.js";a()'), 'docs/test-lab.html', read)).toHaveLength(1);
    expect(pageJsProblems(inline('import("/_astro/gone.js")'), 'docs/test-lab.html', () => undefined)).toEqual([]); // a lazy path built at run time is not followed
    expect([...pageGraph(inline('import{a}from"/_astro/big.js"'), read).code.keys()]).toEqual(['(inline script)', '/_astro/big.js']);
    expect(pageJsProblems(inline('x["~standard"]'), 'docs/test-lab.html', read)).toHaveLength(1);
  });
  const good = '<nav aria-label="Docs"><div class="search" data-search hidden><label for="docs-search">Search the docs</label></div></nav><main data-pagefind-body></main>';
  it('wants data-pagefind-body, the labelled hidden field and no link to the engine', () => {
    expect(docsPageProblems(good, 'd.html')).toEqual([]);
    expect(docsPageProblems(good + '<pre class="example" data-pagefind-ignore><code>{}</code></pre>', 'd.html')).toEqual([]);
    expect(docsPageProblems(good + '<pre class="example"><code>{}</code></pre>', 'd.html')).toHaveLength(1);
    expect(docsPageProblems(good.replace(' data-pagefind-body', ''), 'd.html')).toHaveLength(1);
    expect(docsPageProblems(good.replace('Search the docs', 'Find'), 'd.html')).toHaveLength(1);
    expect(docsPageProblems(good.replace(' hidden', ''), 'd.html')).toHaveLength(1);
    expect(docsPageProblems(good + '<link rel="modulepreload" href="/pagefind/pagefind.js">', 'd.html')).toHaveLength(1);
    expect(docsPageProblems(good + '<script type="module">import("/pagefind/pagefind.js")</script>', 'd.html')).toEqual([]);
  });
  const clip = '<figure data-clip="sequences"><div><img src="/clips/sequences.webp" width="1280" height="720"><video muted loop preload="none" hidden data-clip-video></video><button type="button" data-clip-play hidden>Play</button></div></figure>';
  it('wants a clip as poster + Play with no video files and no autoplay (gh-39b AC-7)', () => {
    expect(docsPageProblems(good + clip, 'd.html')).toEqual([]);
    expect(docsPageProblems(good + clip.replace('<video ', '<video autoplay '), 'd.html').join()).toContain('autoplay');
    expect(docsPageProblems(good + clip.replace(' preload="none"', ''), 'd.html').join()).toContain('preload');
    expect(docsPageProblems(good + clip.replace('<video ', '<video src="/clips/sequences.mp4" '), 'd.html').join()).toContain('before Play');
    expect(docsPageProblems(good + clip.replace('</video>', '<source src="/x.webm"></video>'), 'd.html').join()).toContain('before Play');
    expect(docsPageProblems(good + clip.replace(/<img[^>]*>/, ''), 'd.html').join()).toContain('poster');
    expect(docsPageProblems(good + clip.replace('data-clip-play', ''), 'd.html').join()).toContain('Play button');
  });
  it('lists the fourteen docs pages', () => {
    expect(Object.keys(DOCS_FILES)).toHaveLength(14);
    expect(Object.keys(DOCS_FILES)).toContain('docs/playwright.html');
  });
  it('wants the engine files and none of Pagefind UI, cookie or storage', () => {
    const names = ['pagefind.js', 'pagefind-entry.json', 'pagefind-worker.js', 'wasm.en.pagefind', 'pagefind.en_x.pf_meta'];
    expect(pagefindProblems(names)).toEqual([]);
    expect(pagefindProblems(names.filter((n) => n !== 'pagefind.js'))).toHaveLength(1);
    expect(pagefindProblems([...names, 'pagefind-ui.js'])).toHaveLength(1);
    expect(pagefindCodeProblems('a(document.cookie)', 'pagefind/p.js')).toHaveLength(1);
    expect(pagefindCodeProblems('a(localStorage)', 'pagefind/p.js')).toHaveLength(1);
    expect(pagefindCodeProblems('a(1)', 'pagefind/p.js')).toEqual([]);
  });
});

describe('check-dist: clips (AC-10, gh-37b AC-3)', () => {
  const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
  const manifest = JSON.parse(readFileSync(here('../src/data/clips.json'), 'utf8'));
  const posters = new Map<string, Uint8Array>(CLIP_SLUGS.map((slug) => [slug, readFileSync(here(`../public/clips/${slug}.webp`))]));
  const videos = new Map<string, Uint8Array>(CLIP_SLUGS.flatMap((slug) => ['webm', 'mp4'].map((k) => [`${slug}.${k}`, readFileSync(here(`../public/clips/${slug}.${k}`))] as const)));
  it('the real manifest, posters and videos pass', () => {
    expect(clipProblems(manifest, posters, videos)).toEqual([]);
  });
  it('reads the size of a WebP', () => {
    expect(webpSize(posters.get('ai')!)).toEqual({ width: 1280, height: 720 });
    expect(webpSize(new Uint8Array(40))).toBeNull();
  });
  it('reads the real videos: VP9 and H.264, 1280x720, no audio, moov first, the manifest length', () => {
    for (const c of manifest as { slug: string; seconds: number }[]) {
      const w = webmInfo(videos.get(`${c.slug}.webm`)!)!;
      expect(w.docType).toBe('webm');
      expect(w.tracks).toEqual([{ type: 1, codec: 'V_VP9', width: 1280, height: 720 }]);
      expect(Math.abs(w.seconds - c.seconds)).toBeLessThanOrEqual(0.6);
      const m = mp4Info(videos.get(`${c.slug}.mp4`)!)!;
      expect(m.tracks).toEqual([{ handler: 'vide', codec: 'avc1', width: 1280, height: 720 }]);
      expect(m.moovFirst).toBe(true);
      expect(Math.abs(m.seconds - c.seconds)).toBeLessThanOrEqual(0.6);
    }
  });
  it('flags a missing poster, a wrong size, a heavy file and a bad manifest', () => {
    const without = new Map(posters);
    without.delete('log');
    expect(clipProblems(manifest, without, videos)).toEqual(['clips/log.webp is missing']);
    const small = new Uint8Array(posters.get('ai')!);
    small[26] = 0x40;
    expect(clipProblems(manifest, new Map(posters).set('ai', small), videos)[0]).toContain('want 1280x720');
    const heavy = new Uint8Array(81 * 1024);
    heavy.set(posters.get('ai')!);
    expect(clipProblems(manifest, new Map(posters).set('ai', heavy), videos).some((p) => p.includes('budget'))).toBe(true);
    expect(clipProblems(manifest.slice(1), posters, videos)[0]).toMatch(/^clips.json lists streams/);
    const one = (over: object) => manifest.map((c: object, i: number) => (i ? c : { ...c, ...over }));
    expect(clipProblems(one({ path: 'x' }), posters, videos)).toEqual(['clips.json sequences: no lab path']);
    expect(clipProblems(one({ shows: '' }), posters, videos)).toEqual(['clips.json sequences: no shows']);
    expect(clipProblems(one({ caption: '' }), posters, videos)).toEqual(['clips.json sequences: no caption']);
    expect(clipProblems(one({ seconds: 13 }), posters, videos)).toContain('clips.json sequences: 13 s, want 5 to 12');
  });
  it('flags a missing, heavy, foreign or mislabelled video', () => {
    const [w, m] = [videos.get('log.webm')!, videos.get('log.mp4')!];
    const s = (manifest as { slug: string; seconds: number }[]).find((c) => c.slug === 'log')!.seconds;
    expect(videoProblems('log', s, w, m)).toEqual([]);
    expect(videoProblems('log', s, undefined, m)).toEqual(['clips/log.webm is missing']);
    expect(videoProblems('log', s, m, w)).toEqual(['clips/log.webm is not a WebM file', 'clips/log.mp4 is not an MP4 file']);
    const big = new Uint8Array(1.5 * 1024 * 1024);
    big.set(m);
    expect(videoProblems('log', s, w, big)).toEqual([`clips/log.mp4 is ${big.length} bytes, budget ${1.5 * 1024 * 1024}`]);
    expect(videoProblems('log', s + 2, w, m)).toEqual([expect.stringMatching(/^clips\/log.webm is [\d.]+ s, clips.json says \d+$/), expect.stringMatching(/^clips\/log.mp4 is [\d.]+ s, clips.json says \d+$/)]);
  });
  it('reads a synthetic MP4: an audio track and moov after mdat are flagged', () => {
    const box = (type: string, ...parts: Uint8Array[]) => {
      const body = Buffer.concat(parts);
      const head = Buffer.alloc(8);
      head.writeUInt32BE(8 + body.length);
      head.write(type, 4, 'latin1');
      return Buffer.concat([head, body]);
    };
    const mvhd = Buffer.alloc(100);
    mvhd.writeUInt32BE(1000, 12);
    mvhd.writeUInt32BE(8000, 16);
    const tkhd = (w: number, h: number) => {
      const t = Buffer.alloc(84);
      t.writeUInt32BE(w * 65536, 76);
      t.writeUInt32BE(h * 65536, 80);
      return t;
    };
    const hdlr = (h: string) => Buffer.concat([Buffer.alloc(8), Buffer.from(h, 'latin1'), Buffer.alloc(12)]);
    const stsd = (codec: string) => Buffer.concat([Buffer.alloc(8), Buffer.from([0, 0, 0, 16]), Buffer.from(codec, 'latin1'), Buffer.alloc(8)]);
    const trak = (h: string, codec: string, w: number, ht: number) =>
      box('trak', box('tkhd', tkhd(w, ht)), box('mdia', box('hdlr', hdlr(h)), box('minf', box('stbl', box('stsd', stsd(codec))))));
    const moov = box('moov', box('mvhd', mvhd), trak('vide', 'avc1', 1280, 720), trak('soun', 'mp4a', 0, 0));
    const ftyp = box('ftyp', Buffer.from('isom', 'latin1'));
    const mdat = box('mdat', Buffer.alloc(4));
    expect(mp4Info(Buffer.concat([ftyp, moov, mdat]))).toEqual({ seconds: 8, moovFirst: true, tracks: [{ handler: 'vide', codec: 'avc1', width: 1280, height: 720 }, { handler: 'soun', codec: 'mp4a', width: 0, height: 0 }] });
    expect(videoProblems('x', 8, videos.get('log.webm')!, Buffer.concat([ftyp, mdat, moov])).filter((p) => p.includes('mp4'))).toEqual([
      'clips/x.mp4 has an audio track',
      'clips/x.mp4 has the moov box after the media data (no +faststart)',
    ]);
    expect(mp4Info(Buffer.from('not an mp4 at all'))).toBeNull();
  });
});

describe('check-dist: compare pages and placeholders (gh-40a AC-2, AC-8)', () => {
  const page = '<html><head><title>Stubstage or Tweak? Compared</title></head><body><main><h1>Stubstage or Tweak?</h1></main></body></html>';
  it('accepts a page with its title and no image', () => expect(compareProblems(page, 'compare/tweak.html')).toEqual([]));
  it('flags a wrong title, an image and an embed', () => {
    expect(compareProblems(page.replace('Tweak? Compared', 'Tweak'), 'compare/tweak.html')).toHaveLength(1);
    expect(compareProblems(page.replace('<h1>', '<img src="/a.png"><h1>'), 'compare/tweak.html')).toHaveLength(1);
    expect(compareProblems(page.replace('<h1>', '<iframe src="/a"></iframe><h1>'), 'compare/tweak.html')).toHaveLength(1);
  });
  it('gives a compare page no script, like every page outside the script pages', () => {
    expect(scriptProblems(page, 'compare/tweak.html')).toEqual([]);
    expect(scriptProblems(page.replace('<h1>', '<script>1</script><h1>'), 'compare/tweak.html')).toHaveLength(1);
  });
  it('flags [CHECK, [DATE], [N], TODO and TBD', () => {
    for (const bad of ['[CHECK date]', '[DATE]', '[N] rows', 'TODO', 'TBD']) expect(placeholderProblems(`<p>${bad}</p>`, 'x.html'), bad).toHaveLength(1);
    expect(placeholderProblems(page, 'x.html')).toEqual([]);
  });
});

describe('check-dist: article pages (gh-40b AC-7)', () => {
  const file = 'articles/test-polling.html';
  const built = new Set(['docs/sequences.html', 'articles/mock-api-response-in-chrome.html', 'docs.html']);
  const exists = (f: string) => built.has(f);
  const page = '<html><head><title>How to test polling: Stubstage</title></head><body><main><h1>How to test polling</h1><nav aria-label="Related"><strong>Related</strong><a href="/docs/sequences">Sequences</a><a href="/articles/mock-api-response-in-chrome">Mock</a></nav></main></body></html>';
  it('lists the index and the four articles with their titles', () => {
    expect(Object.keys(ARTICLE_FILES)).toHaveLength(5);
    expect(ARTICLE_FILES['articles.html']).toBe('Articles: Stubstage');
    expect(ARTICLE_FILES[file]).toBe('How to test polling: Stubstage');
  });
  it('maps a site path to its built file', () => {
    expect(builtFile('/docs')).toBe('docs.html');
    expect(builtFile('/docs/streams')).toBe('docs/streams.html');
    expect(builtFile('/articles/test-polling/')).toBe('articles/test-polling.html');
  });
  it('accepts a page with its title and Related links that are built', () => expect(articleProblems(page, file, exists)).toEqual([]));
  it('flags a wrong title, an image, an embed and cookie code', () => {
    expect(articleProblems(page.replace(': Stubstage', ''), file, exists)).toHaveLength(1);
    expect(articleProblems(page.replace('<h1>', '<img src="/a.png"><h1>'), file, exists)).toHaveLength(1);
    expect(articleProblems(page.replace('<h1>', '<iframe src="/a"></iframe><h1>'), file, exists)).toHaveLength(1);
    expect(articleProblems(page.replace('<h1>', '<p>document.cookie</p><h1>'), file, exists)).toHaveLength(1);
  });
  it('flags a Related link that is not a built page, an outside link and a missing list', () => {
    expect(articleProblems(page.replace('/docs/sequences', '/docs/nope'), file, exists)).toEqual([`${file}: Related link /docs/nope is not a page of the build`]);
    expect(articleProblems(page.replace('/docs/sequences', 'https://example.com/x'), file, exists)).toHaveLength(1);
    expect(articleProblems(page.replace(' aria-label="Related"', ''), file, exists)).toEqual([`${file}: no Related list`]);
  });
  it('gives an article page no script, like every page outside the script pages', () => {
    expect(scriptProblems(page, file)).toEqual([]);
    expect(scriptProblems(page.replace('<h1>', '<script>1</script><h1>'), file)).toHaveLength(1);
  });
});

// 150c AC-13: the security headers.
const GOOD_HEADERS = readFileSync(fileURLToPath(new URL('../public/_headers', import.meta.url)), 'utf8')
  .split('\n')
  .filter((l) => !l.startsWith('#'))
  .join('\n');
describe('check-dist: security headers (150c AC-13)', () => {
  it('passes on public/_headers', () => {
    expect(headersFileProblems(GOOD_HEADERS)).toEqual([]);
    const rule = headersOfRule(GOOD_HEADERS)!;
    expect(rule['content-security-policy']).toContain("default-src 'self'");
    expect(rule['x-frame-options']).toBe('DENY');
  });
  it('fails when the file is missing, has no /* rule, or lacks a header or a directive', () => {
    expect(headersFileProblems(undefined).join()).toContain('missing');
    expect(headersFileProblems('/_astro/*\n  Cache-Control: x\n').join()).toContain('no rule for /*');
    for (const header of ['Content-Security-Policy', 'X-Content-Type-Options', 'Referrer-Policy', 'X-Frame-Options']) {
      const without = GOOD_HEADERS.split('\n').filter((l) => !l.trim().startsWith(`${header}:`)).join('\n');
      expect(headersFileProblems(without).join().toLowerCase(), header).toContain(header.toLowerCase());
    }
    for (const part of ["object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'", "style-src 'self' 'unsafe-inline'", "'wasm-unsafe-eval'", 'https://static.cloudflareinsights.com', 'https://cloudflareinsights.com']) {
      expect(headersFileProblems(GOOD_HEADERS.replace(part, '')).length, part).toBeGreaterThan(0);
    }
  });
  it('fails on a wrong plain value, an unsafe script-src, or a rule for another path', () => {
    expect(headersFileProblems(GOOD_HEADERS.replace('DENY', 'SAMEORIGIN')).join()).toContain('x-frame-options');
    expect(headersFileProblems(GOOD_HEADERS.replace("script-src 'self'", "script-src 'unsafe-inline' 'self'")).join()).toContain("'unsafe-inline'");
    expect(headersFileProblems(GOOD_HEADERS.replace(/^\/\*/m, '/docs/*')).join()).toContain('no rule for /*');
  });
  it('headerProblems reads a response the same way', () => {
    const rule = headersOfRule(GOOD_HEADERS)!;
    expect(headerProblems((n) => rule[n] ?? null, 'x')).toEqual([]);
    expect(headerProblems(() => null, 'x').length).toBe(4);
  });
  it('no inline script, inline handler or javascript: link in a page', () => {
    expect(inlineScriptProblems('<script type="module" src="/_astro/a.js"></script><a href="/x">x</a>', 'p')).toEqual([]);
    expect(inlineScriptProblems('<script>alert(1)</script>', 'p').join()).toContain('inline script');
    expect(inlineScriptProblems('<a onclick="x()">x</a>', 'p').join()).toContain('inline event handler');
    expect(inlineScriptProblems('<a href="javascript:x()">x</a>', 'p').join()).toContain('javascript:');
  });
});

describe('check-dist: third-party notices (gh-45b AC-5)', () => {
  const expected = ['@fontsource/figtree', 'pagefind'];
  const notices = (...names: string[]) => noticesText(names.map((name) => ({ name: name.replace('!', ''), version: '1.0.0', license: 'MIT', dir: '', files: name.endsWith('!') ? [] : [{ name: 'LICENSE', text: 'the licence' }] })));
  const good = notices('@fontsource/figtree', 'pagefind');
  const files = ['_astro/figtree-latin-400-normal.a1b.woff2', '_astro/figtree-latin-ext-700-italic.a1b.woff', 'pagefind/pagefind.js'];

  it('passes on a correct build', () => {
    expect(noticesProblems(good, expected, files)).toEqual([]);
  });
  it('fails when the file is missing', () => {
    expect(noticesProblems(undefined, expected, files)).toEqual(['THIRD_PARTY_NOTICES.txt is missing']);
  });
  it('names an expected package without an entry', () => {
    expect(noticesProblems(notices('pagefind'), expected, [])).toEqual(['THIRD_PARTY_NOTICES.txt: no entry for @fontsource/figtree']);
  });
  it('names an entry without a licence text', () => {
    expect(noticesProblems(notices('@fontsource/figtree!', 'pagefind'), expected, [])).toEqual(['THIRD_PARTY_NOTICES.txt: @fontsource/figtree has no licence text']);
  });
  it('names an entry that is not expected', () => {
    expect(noticesProblems(notices('@fontsource/figtree', 'pagefind', 'extra'), expected, [])).toEqual(['THIRD_PARTY_NOTICES.txt: extra is not in scripts/notices-data/expected-packages.json']);
  });
  it('reads fonts and pagefind from the files, not from the expected list', () => {
    expect(noticesProblems('', [], ['_astro/rubik-latin-800-normal.x.ttf', 'pagefind/wasm.en.pagefind', '_astro/mystery.woff2'])).toEqual([
      '_astro/rubik-latin-800-normal.x.ttf: no notices entry for @fontsource/rubik',
      '_astro/mystery.woff2: cannot tell which package this font comes from',
      'pagefind/: no notices entry for pagefind',
    ]);
  });
});

describe('npm-on-site: homepage anchor', () => {
  const home = '<a href="/docs#install-the-npm-package">How to install it</a>';
  it('npm-on-site AC-4: passes when the built Install page has the anchor', () => {
    expect(anchorProblems(home, '<h2 id="install-the-npm-package">Install the npm package</h2>')).toEqual([]);
  });
  it('npm-on-site AC-4: fails when the anchor or the link is missing', () => {
    expect(anchorProblems(home, '<h2 id="other">x</h2>')).toEqual(['docs.html: no id="install-the-npm-package", which index.html links to']);
    expect(anchorProblems('<a href="/docs">x</a>', '')).toEqual(['index.html: no link to /docs#install-the-npm-package']);
  });
});
