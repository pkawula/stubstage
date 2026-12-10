import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { clipProblems, CLIP_SLUGS, fontProblems, jsBudgetProblems, scriptProblems, socialProblems, webpSize, foreignCssRefs, foreignHtmlRefs, headProblems, seoProblems, wranglerProblems } from './check-dist.mjs';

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
  it('flags a Donate link and document.cookie', () => {
    expect(headProblems(goodHead + '<a>Donate</a><script>document.cookie="a=b"</script>', 'a.html')).toHaveLength(2);
  });
});

describe('check-dist: wrangler config (AC-2c)', () => {
  const good = { name: 'stubstage-website', workers_dev: true, preview_urls: true, routes: [{ pattern: 'stubstage.com', custom_domain: true }] };
  it('accepts the expected config', () => expect(wranglerProblems(good)).toEqual([]));
  it('flags a wrong name, flags and routes', () => {
    expect(wranglerProblems({ ...good, name: 'x' })).toHaveLength(1);
    expect(wranglerProblems({ ...good, workers_dev: false })).toHaveLength(1);
    expect(wranglerProblems({ ...good, preview_urls: undefined })).toHaveLength(1);
    expect(wranglerProblems({ ...good, routes: [] })).toHaveLength(1);
    expect(wranglerProblems({ ...good, routes: [...good.routes, { pattern: 'www.stubstage.com', custom_domain: true }] })).toHaveLength(1);
    expect(wranglerProblems({ ...good, route: 'stubstage.com/*' })).toHaveLength(1);
  });
});

describe('check-dist: sitemap and robots (AC-9)', () => {
  const index = '<loc>https://stubstage.com/sitemap-0.xml</loc>';
  const urls = '<loc>https://stubstage.com/</loc><loc>https://stubstage.com/privacy</loc>';
  const robots = 'User-agent: *\nAllow: /\n\nSitemap: https://stubstage.com/sitemap-index.xml\n';
  it('accepts a good set', () => expect(seoProblems(index, urls, robots)).toEqual([]));
  it('flags a missing page, the 404 page, a blocking robots.txt and a missing sitemap line', () => {
    expect(seoProblems(index, '<loc>https://stubstage.com/</loc>', robots)).toHaveLength(1);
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
    expect(scriptProblems('<title>Other</title><script src="/a.js"></script>', 'index.html')).toHaveLength(1);
  });
  it('keeps every other page free of scripts', () => {
    expect(scriptProblems('<title>P</title>', 'privacy.html')).toEqual([]);
    expect(scriptProblems('<title>P</title><script src="/a.js"></script>', 'privacy.html')).toHaveLength(1);
  });
  it('flags an autoplay attribute', () => {
    expect(scriptProblems(`<title>${home}</title><script src="/a.js"></script><video autoplay></video>`, 'index.html')).toHaveLength(1);
  });
});

describe('check-dist: JS budget (AC-10)', () => {
  it('passes under 12 KB gzipped in total and fails over', () => {
    expect(jsBudgetProblems({ 'a.js': 6000, 'b.js': 6000 })).toEqual([]);
    expect(jsBudgetProblems({ 'a.js': 6000, 'b.js': 6289 })).toHaveLength(1);
  });
});

describe('check-dist: clips (AC-10)', () => {
  const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
  const manifest = JSON.parse(readFileSync(here('../src/data/clips.json'), 'utf8'));
  const posters = new Map<string, Uint8Array>(CLIP_SLUGS.map((slug) => [slug, readFileSync(here(`../public/clips/${slug}.webp`))]));
  it('the real manifest and posters pass', () => {
    expect(clipProblems(manifest, posters)).toEqual([]);
    expect(manifest.every((c: { seconds: number }) => c.seconds === 8)).toBe(true);
  });
  it('reads the size of a WebP', () => {
    expect(webpSize(posters.get('ai')!)).toEqual({ width: 1280, height: 720 });
    expect(webpSize(new Uint8Array(40))).toBeNull();
  });
  it('flags a missing poster, a wrong size, a heavy file and a bad manifest', () => {
    const without = new Map(posters);
    without.delete('log');
    expect(clipProblems(manifest, without)).toEqual(['clips/log.webp is missing']);
    const small = new Uint8Array(posters.get('ai')!);
    small[26] = 0x40;
    expect(clipProblems(manifest, new Map(posters).set('ai', small))[0]).toContain('want 1280x720');
    const heavy = new Uint8Array(81 * 1024);
    heavy.set(posters.get('ai')!);
    expect(clipProblems(manifest, new Map(posters).set('ai', heavy)).some((p) => p.includes('budget'))).toBe(true);
    expect(clipProblems(manifest.slice(1), posters)).toHaveLength(1);
    expect(clipProblems(manifest.map((c: object, i: number) => (i ? c : { ...c, seconds: 0 })), posters)).toEqual(['clips.json sequences: no seconds']);
    expect(clipProblems(manifest.map((c: object, i: number) => (i ? c : { ...c, path: 'x' })), posters)).toEqual(['clips.json sequences: no lab path']);
    expect(clipProblems(manifest.map((c: object, i: number) => (i ? c : { ...c, shows: '' })), posters)).toEqual(['clips.json sequences: no shows']);
  });
});
