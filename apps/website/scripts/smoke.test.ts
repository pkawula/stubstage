import { describe, expect, it } from 'vitest';
import { smoke, textOf } from './smoke.mjs';

const layout = (title: string, body: string) =>
  `<html lang="en"><head><title>${title}</title><link rel="canonical" href="https://stubstage.com/x"></head><body><nav aria-label="Main"></nav>${body}</body></html>`;

const PAGES: Record<string, { status: number; body: string; headers?: Record<string, string> }> = {
  '/': { status: 200, body: layout('Home', '<h1>Stubstage</h1><p>Mock any API right in your browser. Set the scene, write the cues, and let your page play them back.</p>') },
  '/privacy': { status: 200, body: layout('Privacy', '<h1>Privacy policy</h1>') },
  '/install': { status: 302, body: '', headers: { location: '/' } },
  '/does-not-exist': {
    status: 404,
    body: layout(
      'Not found',
      `<pre aria-hidden="true">GET  /this-page   <span>404, no mock</span></pre><h1>Nobody mocked this page</h1>
       <p>The page you asked for does not exist. It may have moved.</p>
       <nav aria-label="Where to go"><a href="/">Go home</a><a href="/docs">Read the docs</a><a href="/playground">Try the playground</a></nav>`,
    ),
  },
  '/sitemap-index.xml': { status: 200, body: '<loc>https://stubstage.com/sitemap-0.xml</loc>' },
  '/robots.txt': { status: 200, body: 'Sitemap: https://stubstage.com/sitemap-index.xml' },
};

function fakeFetch(pages: typeof PAGES): typeof fetch {
  return (async (url: string) => {
    const page = pages[new URL(url).pathname] ?? { status: 404, body: 'nope' };
    return new Response(page.body, { status: page.status, headers: page.headers });
  }) as unknown as typeof fetch;
}

const run = (pages: typeof PAGES) => smoke('http://x.test', { fetch: fakeFetch(pages), log: () => {} });

describe('smoke (AC-5..8)', () => {
  it('passes on the expected site', async () => {
    await expect(run(PAGES)).resolves.toBeUndefined();
  });
  it('fails when /install is not a 302 to /', async () => {
    await expect(run({ ...PAGES, '/install': { status: 301, body: '', headers: { location: '/' } } })).rejects.toThrow('/install');
    await expect(run({ ...PAGES, '/install': { status: 302, body: '', headers: { location: '/privacy' } } })).rejects.toThrow('/install');
  });
  it('fails when an unknown path is not a 404', async () => {
    await expect(run({ ...PAGES, '/does-not-exist': { ...PAGES['/does-not-exist']!, status: 200 } })).rejects.toThrow('/does-not-exist');
  });
  it('fails when a response sets a cookie', async () => {
    await expect(run({ ...PAGES, '/': { ...PAGES['/']!, headers: { 'set-cookie': 'a=b' } } })).rejects.toThrow('Set-Cookie');
  });
  it('fails when a page script sets document.cookie', async () => {
    await expect(run({ ...PAGES, '/privacy': { status: 200, body: PAGES['/privacy']!.body + '<script>document.cookie="a=b"</script>' } })).rejects.toThrow('document.cookie');
  });
  it('fails when two pages share a title', async () => {
    await expect(run({ ...PAGES, '/privacy': { status: 200, body: layout('Home', '<h1>Privacy policy</h1>') } })).rejects.toThrow('unique');
  });
  it('fails when the 404 page lacks the heading or a link', async () => {
    const nf = PAGES['/does-not-exist']!;
    await expect(run({ ...PAGES, '/does-not-exist': { ...nf, body: nf.body.replace('Nobody mocked this page', 'Oops') } })).rejects.toThrow('h1');
    await expect(run({ ...PAGES, '/does-not-exist': { ...nf, body: nf.body.replace('/playground', '/play') } })).rejects.toThrow('Try the playground');
  });
});

describe('textOf', () => {
  it('drops tags and scripts, decodes entities, collapses space', () => {
    expect(textOf('<p>a &amp;  b</p><script>x()</script>\n<b>c</b>')).toBe('a & b c');
  });
});
