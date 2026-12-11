import { describe, expect, it } from 'vitest';
import { fontProblems, foreignCssRefs, foreignHtmlRefs, headProblems, seoProblems, wranglerProblems } from './check-dist.mjs';

const goodHead = `<html lang="en"><head><meta name="viewport" content="width=device-width"><title>T</title>
<meta name="description" content="d"><link rel="canonical" href="https://stubstage.com/x"><link rel="icon" href="/favicon.svg" type="image/svg+xml"></head>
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
