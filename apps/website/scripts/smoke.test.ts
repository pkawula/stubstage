import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import labCases from '../src/data/lab-cases.json';
import { describe, expect, it } from 'vitest';
import { ARTICLE_PAGES, articleIndexProblems, articlePageProblems, COMPARE_PAGES, compareIndexProblems, comparePageProblems, DOCS_MENU, DOCS_PAGES, docsProblems, homeProblems, INSTALL_TARGET, labLinkProblems, playgroundProblems, smoke, textOf, TABS } from './smoke.mjs';

const layout = (title: string, body: string) =>
  `<html lang="en"><head><title>${title}</title><link rel="canonical" href="https://stubstage.com/x"></head><body><nav aria-label="Main"></nav>${body}</body></html>`;

const INTRO = 'Stubstage is a browser extension that answers your app’s requests with the responses you choose. Test the failed payment, the empty list or the late reply without touching the backend.';
const VIDEO = '<img data-clip-poster src="/clips/sequences.webp" width="1280" height="720" alt="Polling gets pending"><video data-clip-video muted loop playsinline preload="none" width="1280" height="720" aria-label="Polling gets pending" hidden></video>';
const NPM = '<section aria-labelledby="npm-title"><h2 id="npm-title">Use your mocks in tests</h2><code>npm install --save-dev stubstage</code><a href="/docs#install-the-npm-package">How to install it</a><a href="https://www.npmjs.com/package/stubstage">See it on npm</a></section>';
const homeBody = () => `<main><h1>Decide what your API says next</h1><p>${INTRO}</p>
<a href="/install">Add to Chrome, free</a>
<div><strong>Your app</strong><code>GET /api/orders/1042</code></div>
<section><h2>Watch it work</h2>
<div role="tablist" aria-label="Features">${TABS.map((t: string, i: number) => `<button type="button" role="tab" id="tab-${i}" aria-selected="${i === 0}" aria-controls="clip-panel" tabindex="${i === 0 ? 0 : -1}">${t}</button>`).join('')}</div>
<div role="tabpanel" id="clip-panel" aria-labelledby="tab-0"><figure>${VIDEO}<figcaption>c <a href="/docs">Read how in the docs</a></figcaption></figure></div></section>
<section><h2>Reproduce it, see it, share it</h2>${'<h3>Card</h3><p>x</p>'.repeat(6)}</section>
<section><h2>Let AI find the cases you missed</h2></section>
<section aria-labelledby="lab-title"><h2 id="lab-title">Try it before you wire it in</h2><ol><li>1</li><li>2</li><li>3</li></ol>
<a href="https://lab.stubstage.com">Open the lab</a><a href="/docs/test-lab">How the lab works</a><strong>Refresh the token after a 401 and try again</strong></section>
${NPM}
<section><h2>Questions people ask first</h2><dl>${'<div><dt>q</dt><dd>a</dd></div>'.repeat(6)}</dl></section>
<section><h2>Break your app before your users do</h2><a href="/install">Add to Chrome, free</a></section></main>`;
const HOME = layout('Home', homeBody());

const PG_INTRO = 'This order page asks the server for a status. Send the request again to play the next cue, or pick a cue yourself. Nothing to install.';
const playgroundBody = () => `<main><h1>Playground</h1><p>${PG_INTRO}</p>
<div><strong>Your app</strong><code>GET /api/orders/1042</code>${[1, 2, 3, 4].map((n) => `<button type="button" data-demo-cue="${n}">c</button>`).join('')}</div>
<section><h2>Mock file</h2><pre tabindex="0" role="region" aria-label="Mock file" data-file>{
  &quot;id&quot;: &quot;playground-order&quot;
}</pre><p>Import it in Stubstage's side panel, Import tab.</p></section>
<p>Want this on your own app?</p><a href="/install">Add to Chrome, free</a><a href="https://lab.stubstage.com">Try more cases in the lab</a></main>`;
const PLAYGROUND = `<html lang="en"><head><title>Playground: try a Stubstage sequence</title><link rel="canonical" href="https://stubstage.com/playground"></head><body><nav aria-label="Main"><a href="/playground" aria-current="page">Playground</a><a href="/docs">Docs</a></nav>${playgroundBody()}</body></html>`;

const CASES = labCases;
type DocsPage = (typeof DOCS_PAGES)[number];
const titleOf = (id: string) => CASES.cases.find((c) => c.path === `/cases/${id}/`)!.title;
const callout = (ids: string[]) =>
  ids.length ? `<aside aria-label="Try it in the lab"><strong>Try it in the lab</strong><p>Each case has a ready mock file and a verdict.</p><ul>${ids.map((id) => `<li><a href="https://lab.stubstage.com/cases/${id}/">${titleOf(id)}</a></li>`).join('')}</ul></aside>` : '';
const apiCallout = '<aside aria-label="Try it in the lab"><strong>Try it in the lab</strong><p>The lab has an API page with an OpenAPI file to import.</p><ul><li><a href="https://lab.stubstage.com/lab/api">Open the lab\'s API page</a></li></ul></aside>';
const docsHtml = (p: DocsPage) =>
  `<html lang="en"><head><title>${p.title}</title><link rel="canonical" href="https://stubstage.com${p.path}"></head><body><header><nav aria-label="Main"><a href="/playground">Playground</a><a href="/docs" aria-current="page">Docs</a></nav></header>
<div class="docs-shell"><details class="docs-menu"><summary>Docs menu</summary><nav aria-label="Docs"><div class="search" data-search hidden><label for="docs-search">Search the docs</label><input id="docs-search" type="search"><p role="status"></p><ul></ul></div>${DOCS_MENU.map(([l, h]) => `<a href="${h}"${h === p.path ? ' aria-current="page"' : ''}>${l}</a>`).join('')}</nav></details>
<main data-pagefind-body><h1>${p.label}</h1><div><h2>Part</h2><h3>Sub</h3>${'api' in p && p.api ? apiCallout : callout(p.cases)}</div></main></div></body></html>`;

const compareNav = '<nav aria-label="Main"><a href="/playground">Playground</a><a href="/docs">Docs</a><a href="/compare" aria-current="page">Compare</a></nav>';
const compareHtml = (c: (typeof COMPARE_PAGES)[number]) =>
  `<html lang="en"><head><title>Stubstage or ${c.tool}? Compared</title><link rel="canonical" href="https://stubstage.com${c.path}"></head><body>${compareNav}<main><div class="compare"><h1>Stubstage or ${c.tool}?</h1>
<p class="intro">Pick ${c.tool} if you need x. Pick Stubstage if you need y.</p>
<div class="scroll" tabindex="0" role="region" aria-label="Stubstage and ${c.product} compared"><table><thead><tr><th scope="col">What you need</th><th scope="col" class="us">Stubstage</th><th scope="col">${c.product}</th></tr></thead><tbody>
<tr><th scope="row">Answers in order</th><td class="us"><a href="/docs/sequences">Built in</a></td><td><a href="https://example.com/a">With a counter script</a></td></tr>
<tr><th scope="row">Live events</th><td class="us"><a href="/docs/streams">Built in</a></td><td>Not documented</td></tr>
</tbody></table></div>
<p class="checked">${c.tool} facts checked on 10 December 2026 from its own pages. “Not documented” means we found no page about it.</p>
<div><a class="btn" href="/install">Add to Chrome, free</a></div></div></main></body></html>`;
const compareIndexHtml = () =>
  `<html lang="en"><head><title>Compare Stubstage</title><link rel="canonical" href="https://stubstage.com/compare"></head><body>${compareNav}<main><div class="index"><h1>Compare Stubstage</h1><p>Intro.</p><ul>${COMPARE_PAGES.map((c) => `<li><a href="${c.path}">Stubstage or ${c.tool}?</a><p>A sourced table of what each does today.</p></li>`).join('')}</ul></div></main></body></html>`;

const articleNav = '<nav aria-label="Main"><a href="/playground">Playground</a><a href="/docs">Docs</a><a href="/compare">Compare</a></nav>';
const articleFooter = '<footer><a href="/articles">Articles</a><a href="/privacy">Privacy</a></footer>';
const articleHtml = (a: (typeof ARTICLE_PAGES)[number]) =>
  `<html lang="en"><head><title>${a.title}: Stubstage</title><link rel="canonical" href="https://stubstage.com${a.path}"></head><body>${articleNav}<main><article class="article"><a class="back" href="/articles">Articles</a><h1>${a.title}</h1>
<p class="meta">Updated <time datetime="2026-12-10">10 December 2026</time> · 3 min read</p>
<div class="prose"><p>Lead.</p><h2>1. First</h2><p>x</p><h2>2. Second</h2><p>y</p>
<aside class="try-lab" aria-label="Try it in the lab"><strong>Try it in the lab</strong><ul><li><a href="https://lab.stubstage.com/cases/basics/fetch-json/">Mock a JSON answer to fetch</a></li></ul></aside></div>
<div class="try-own"><strong>Try this on your own app</strong><a class="btn" href="/install">Add to Chrome, free</a></div>
<nav class="related" aria-label="Related"><strong>Related</strong><a href="/docs/streams">Streams in the docs</a></nav></article></main>${articleFooter}</body></html>`;
const articleIndexHtml = () =>
  `<html lang="en"><head><title>Articles: Stubstage</title><link rel="canonical" href="https://stubstage.com/articles"></head><body>${articleNav}<main><div class="article index"><h1>Articles</h1><p>Intro.</p><ul>${ARTICLE_PAGES.map((a) => `<li><a href="${a.path}">${a.title}</a><p>A short how-to with steps and lab cases.</p><p class="meta">Updated <time datetime="2026-12-10">10 December 2026</time></p></li>`).join('')}</ul></div></main>${articleFooter}</body></html>`;

const PAGES: Record<string, { status: number; body: string; headers?: Record<string, string> }> = {
  '/': { status: 200, body: HOME },
  '/playground': { status: 200, body: PLAYGROUND },
  '/privacy': { status: 200, body: layout('Privacy', '<h1>Privacy policy</h1><p>We count visits with Cloudflare Web Analytics. The Add to Chrome button goes through stubstage.com/install.</p><p>Found a security problem? Write to <a href="mailto:hello@stubstage.com">hello@stubstage.com</a>.</p>') },
  ...Object.fromEntries(DOCS_PAGES.map((p) => [p.path, { status: 200, body: docsHtml(p) }])),
  '/compare': { status: 200, body: compareIndexHtml() },
  ...Object.fromEntries(COMPARE_PAGES.map((c) => [c.path, { status: 200, body: compareHtml(c) }])),
  '/articles': { status: 200, body: articleIndexHtml() },
  ...Object.fromEntries(ARTICLE_PAGES.map((a) => [a.path, { status: 200, body: articleHtml(a) }])),
  '/install': { status: 302, body: '', headers: { location: INSTALL_TARGET, 'cache-control': 'no-store' } },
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
  '/sitemap-0.xml': { status: 200, body: ['/', '/playground', '/compare', '/articles', ...ARTICLE_PAGES.map((a) => a.path), ...COMPARE_PAGES.map((c) => c.path), ...DOCS_PAGES.map((p) => p.path)].map((p) => `<loc>https://stubstage.com${p}</loc>`).join('') },
  '/robots.txt': { status: 200, body: 'Sitemap: https://stubstage.com/sitemap-index.xml' },
};

const SECURITY: Record<string, string> = Object.fromEntries(
  readFileSync(fileURLToPath(new URL('../public/_headers', import.meta.url)), 'utf8')
    .split('\n')
    .filter((l) => /^\s+[A-Za-z-]+:/.test(l))
    .map((l) => [l.slice(0, l.indexOf(':')).trim(), l.slice(l.indexOf(':') + 1).trim()]),
);

function fakeFetch(pages: typeof PAGES): typeof fetch {
  return (async (url: string) => {
    const page = pages[new URL(url).pathname] ?? { status: 404, body: 'nope' };
    return new Response(page.body, { status: page.status, headers: { ...SECURITY, ...page.headers } });
  }) as unknown as typeof fetch;
}

const run = (pages: typeof PAGES) => smoke('http://x.test', { fetch: fakeFetch(pages), log: () => {} });

describe('smoke (AC-5..8)', () => {
  it('passes on the expected site', async () => {
    await expect(run(PAGES)).resolves.toBeUndefined();
  });
  it('fails when the home page lacks the landing copy', async () => {
    await expect(run({ ...PAGES, '/': { status: 200, body: layout('Home', '<h1>Stubstage</h1>') } })).rejects.toThrow('/ failed');
  });
  it('fails when /install is not a 302 to the store listing', async () => {
    await expect(run({ ...PAGES, '/install': { status: 301, body: '', headers: { location: INSTALL_TARGET } } })).rejects.toThrow('want 302');
    for (const location of ['/', '/privacy', 'https://chromewebstore.google.com/detail/other']) {
      await expect(run({ ...PAGES, '/install': { status: 302, body: '', headers: { location } } })).rejects.toThrow(`location is ${location}, want ${INSTALL_TARGET}`);
    }
  });
  it('fails when /install is cacheable, when /privacy lacks the counting text, or a page has speculation rules or a prefetch link', async () => {
    await expect(run({ ...PAGES, '/install': { status: 302, body: '', headers: { location: INSTALL_TARGET } } })).rejects.toThrow('no-store');
    await expect(run({ ...PAGES, '/privacy': { status: 200, body: layout('Privacy', '<h1>Privacy policy</h1>') } })).rejects.toThrow('Cloudflare Web Analytics');
    await expect(run({ ...PAGES, '/privacy': { status: 200, body: PAGES['/privacy']!.body + '<script type="speculationrules">{}</script>' } })).rejects.toThrow('speculation');
    await expect(run({ ...PAGES, '/privacy': { status: 200, body: PAGES['/privacy']!.body + '<link rel="prefetch" href="/install">' } })).rejects.toThrow('prefetch');
  });
  it('fails when an unknown path is not a 404', async () => {
    await expect(run({ ...PAGES, '/does-not-exist': { ...PAGES['/does-not-exist']!, status: 200 } })).rejects.toThrow('/does-not-exist');
  });
  it('fails when /playground is not 200, is broken, or is missing from the sitemap', async () => {
    await expect(run({ ...PAGES, '/playground': { status: 404, body: '' } })).rejects.toThrow('/playground');
    await expect(run({ ...PAGES, '/playground': { status: 200, body: layout('Playground', '<h1>Playground</h1>') } })).rejects.toThrow('/playground failed');
    await expect(run({ ...PAGES, '/sitemap-0.xml': { status: 200, body: '<loc>https://stubstage.com/</loc>' } })).rejects.toThrow('/playground');
  });
  it('fails when a response sets a cookie', async () => {
    await expect(run({ ...PAGES, '/': { ...PAGES['/']!, headers: { 'set-cookie': 'a=b' } } })).rejects.toThrow('Set-Cookie');
  });
  it('fails when a page script sets document.cookie', async () => {
    await expect(run({ ...PAGES, '/privacy': { status: 200, body: PAGES['/privacy']!.body + '<script>document.cookie="a=b"</script>' } })).rejects.toThrow('document.cookie');
  });
  it('fails when two pages share a title', async () => {
    await expect(run({ ...PAGES, '/privacy': { status: 200, body: layout('Home', '<h1>Privacy policy</h1><p>Cloudflare Web Analytics /install security problem <a href="mailto:hello@stubstage.com">m</a></p>') } })).rejects.toThrow('unique');
  });
  it('fails when the 404 page lacks the heading or a link', async () => {
    const nf = PAGES['/does-not-exist']!;
    await expect(run({ ...PAGES, '/does-not-exist': { ...nf, body: nf.body.replace('Nobody mocked this page', 'Oops') } })).rejects.toThrow('h1');
    await expect(run({ ...PAGES, '/does-not-exist': { ...nf, body: nf.body.replace('/playground', '/play') } })).rejects.toThrow('Try the playground');
  });
});

describe('150c AC-10, AC-14: security contact and headers', () => {
  it('fails when /privacy has no security statement or no mailto link', async () => {
    const body = PAGES['/privacy']!.body;
    await expect(run({ ...PAGES, '/privacy': { status: 200, body: body.replace('security problem', 'problem') } })).rejects.toThrow('security problem');
    await expect(run({ ...PAGES, '/privacy': { status: 200, body: body.replace('mailto:', 'https://') } })).rejects.toThrow('mailto:hello@stubstage.com');
  });
  it('fails when a header is missing or weak on /, /docs, /playground, /privacy or the 404 page', async () => {
    for (const path of ['/', '/docs', '/playground', '/privacy', '/does-not-exist']) {
      const page = PAGES[path]!;
      await expect(run({ ...PAGES, [path]: { ...page, headers: { 'Content-Security-Policy': "default-src *" } } }), path).rejects.toThrow(`${path} failed`);
      await expect(run({ ...PAGES, [path]: { ...page, headers: { 'X-Frame-Options': 'SAMEORIGIN' } } }), path).rejects.toThrow('x-frame-options');
    }
  });
});

describe('docs pages (gh-39a AC-1, AC-2, AC-5, AC-7)', () => {
  const first = DOCS_PAGES[1]!;
  const lab = DOCS_PAGES[2]!;
  const problems = (html: string, page: DocsPage = first) => docsProblems(html, page).join();
  it('passes on each page with everything', () => {
    for (const p of DOCS_PAGES) expect(docsProblems(docsHtml(p), p)).toEqual([]);
  });
  it('fails when a docs page is missing or has no h1, a second h1 or a skipped level', async () => {
    await expect(run({ ...PAGES, '/docs/test-lab': { status: 404, body: '' } })).rejects.toThrow('/docs/test-lab');
    await expect(run({ ...PAGES, '/docs': { status: 200, body: docsHtml(DOCS_PAGES[0]!).replace('<h1>Install</h1>', '') } })).rejects.toThrow('/docs failed');
    expect(problems(docsHtml(first) + '<h1>Two</h1>')).toContain('exactly one h1');
    expect(problems(docsHtml(first).replace('<h3>Sub</h3>', '<h4>Sub</h4>'))).toContain('skipped');
    expect(problems(docsHtml(first).replace('<h1>Your first mock</h1>', '<h1>First</h1>'))).toContain('the h1 is "First"');
    expect(problems(docsHtml(first).replace('Your first mock: Stubstage docs', 'First'))).toContain('title is not');
  });
  it('fails when the docs nav lacks a link, is out of order, has no current link or two', () => {
    expect(problems(docsHtml(first).replace('<a href="/docs/limits">Limits</a>', ''))).toContain('14 pages');
    expect(problems(docsHtml(first).replace('>Streams<', '>Stream<'))).toContain('14 pages');
    expect(problems(docsHtml(first).replace(' aria-current="page">Your', '>Your'))).toContain('current link');
    expect(problems(docsHtml(first).replace('<a href="/docs/limits">', '<a href="/docs/limits" aria-current="page">'))).toContain('current link');
  });
  it('fails when the menu is not a closed details, the search is not labelled or hidden, or the header link is not current', () => {
    expect(problems(docsHtml(first).replace('<details class="docs-menu">', '<details class="docs-menu" open>'))).toContain('not closed');
    expect(problems(docsHtml(first).replace('Docs menu', 'Menu'))).toContain('Docs menu');
    expect(problems(docsHtml(first).replace('Search the docs', 'Find'))).toContain('Search the docs');
    expect(problems(docsHtml(first).replace(' hidden>', '>'))).toContain('hidden');
    expect(problems(docsHtml(first).replace('role="status"', ''))).toContain('role="status"');
    expect(problems(docsHtml(first).replace(' data-pagefind-body', ''))).toContain('data-pagefind-body');
    expect(problems(docsHtml(first).replace('<a href="/docs" aria-current="page">', '<a href="/docs">'))).toContain('aria-current');
  });
  it('fails when the lab callout is missing, misworded, links a case that is not in the list or uses another text', () => {
    expect(labLinkProblems(docsHtml(lab), lab.cases, CASES)).toEqual([]);
    expect(labLinkProblems(docsHtml(first).replace(/<aside[\s\S]*<\/aside>/, ''), first.cases, CASES).join()).toContain('no "Try it in the lab" callout');
    expect(labLinkProblems(docsHtml(lab).replace('Try it in the lab</strong>', 'Lab</strong>'), lab.cases, CASES).join()).toContain('heading');
    expect(labLinkProblems(docsHtml(lab).replace('Each case has a ready mock file and a verdict.', 'x'), lab.cases, CASES).join()).toContain('Each case has');
    expect(labLinkProblems(docsHtml(lab).replace('/cases/basics/fetch-json/', '/cases/basics/nope/'), lab.cases, CASES).join()).toContain('not a case in the lab list');
    expect(labLinkProblems(docsHtml(lab).replace('>Mock a JSON answer to fetch<', '>Fetch<'), lab.cases, CASES).join()).toContain('the case title is');
    expect(labLinkProblems(docsHtml(lab).replace('<li><a href="https://lab.stubstage.com/cases/sequences/order-repeat-loop/">Repeat cues in order and loop</a></li>', ''), lab.cases, CASES).join()).toContain('does not link sequences/order-repeat-loop');
    expect(labLinkProblems(docsHtml(lab) + '<a href="https://lab.stubstage.com/cases/basics/fetch-json/">x</a>', lab.cases, CASES).join()).toContain('outside the callout');
  });
  it('API checks wants one callout with the single lab API link, and no case link', () => {
    const api = DOCS_PAGES.find((p) => p.path === '/docs/api-checks')!;
    expect(labLinkProblems(docsHtml(api), [], CASES, true)).toEqual([]);
    expect(labLinkProblems(docsHtml(api).replace(/<aside[\s\S]*<\/aside>/, ''), [], CASES, true).join()).toContain('no "Try it in the lab" callout');
    expect(labLinkProblems(docsHtml(api).replace('/lab/api', '/lab/other'), [], CASES, true).join()).toContain('single link');
    expect(labLinkProblems(docsHtml(api).replace('API page</a></li>', 'API page</a></li><li><a href="https://lab.stubstage.com/lab/api">Again</a></li>'), [], CASES, true).join()).toContain('single link');
    expect(labLinkProblems(docsHtml(api) + '<a href="https://lab.stubstage.com/cases/basics/fetch-json/">x</a>', [], CASES, true).join()).toContain('outside a callout');
    expect(docsProblems(docsHtml(api), api)).toEqual([]);
  });
  it('knows the 14 pages: the eight feature pages are in the list with their callouts', () => {
    expect(DOCS_PAGES.map((p) => p.label)).toEqual(DOCS_MENU.map(([l]) => l));
    expect(DOCS_PAGES.map((p) => p.path)).toEqual(DOCS_MENU.map(([, h]) => h));
    expect(DOCS_PAGES.find((p) => p.path === '/docs/limits')!.cases).toHaveLength(6);
  });
  it('wants no callout on Install', () => {
    const install = DOCS_PAGES[0]!;
    expect(labLinkProblems(docsHtml(install), [], CASES)).toEqual([]);
    expect(labLinkProblems(docsHtml(lab), [], CASES).join()).toContain('none');
  });
  it('fails when a docs page is missing from the sitemap', async () => {
    await expect(run({ ...PAGES, '/sitemap-0.xml': { status: 200, body: '<loc>https://stubstage.com/playground</loc>' } })).rejects.toThrow('/sitemap-0.xml');
  });
});

describe('playground page (gh-38 AC-1)', () => {
  const html = PLAYGROUND;
  it('passes on a page with everything', () => expect(playgroundProblems(html)).toEqual([]));
  it('fails when a part is missing or out of order', () => {
    expect(playgroundProblems(html.replace('Want this on your own app?', 'Q')).join()).toContain('Want this on your own app?');
    expect(playgroundProblems(html.replace(PG_INTRO, 'x')).join()).toContain('Nothing to install');
    expect(playgroundProblems(html.replace('Mock file</h2>', 'XX</h2>')).join()).toContain('Mock file');
    expect(playgroundProblems(html.replace('GET /api/orders/1042', 'GET /x')).join()).toContain('GET /api/orders/1042');
    const swapped = html.replace('Want this on your own app?', 'TMP').replace('Add to Chrome, free', 'Want this on your own app?').replace('TMP', 'Add to Chrome, free');
    expect(playgroundProblems(swapped).join()).toContain('out of order');
  });
  it('fails on the title, headings and cards', () => {
    expect(playgroundProblems(html.replace('Playground: try a Stubstage sequence', 'Playground')).join()).toContain('title');
    expect(playgroundProblems(html + '<h1>Two</h1>').join()).toContain('exactly one h1');
    expect(playgroundProblems(html.replace('<h2>Mock file</h2>', '<h3>Mock file</h3>')).join()).toContain('skipped');
    expect(playgroundProblems(html.replace('data-demo-cue="4"', '')).join()).toContain('4 cue cards');
  });
  it('fails on the file box, links and the current nav link', () => {
    expect(playgroundProblems(html.replace(' tabindex="0"', '')).join()).toContain('tabindex');
    expect(playgroundProblems(html.replace('href="/install"', 'href="/x"')).join()).toContain('/install');
    expect(playgroundProblems(html.replace('https://lab.stubstage.com', 'https://x.com')).join()).toContain('lab');
    expect(playgroundProblems(html.replace(' aria-current="page"', '')).join()).toContain('aria-current');
    expect(playgroundProblems(html.replace('<a href="/docs">', '<a href="/docs" aria-current="page">')).join()).toContain('aria-current');
  });
});

describe('landing page (AC-1, AC-5, AC-8)', () => {
  const body = homeBody();
  const problems = (b: string) => homeProblems(layout('Home', b));
  it('passes on a page with everything', () => expect(problems(body)).toEqual([]));
  it('fails on the old placeholder', () => {
    expect(problems('<h1>Stubstage</h1><p>Mock any API</p>').length).toBeGreaterThan(3);
  });
  it('fails when a section is out of order or missing', () => {
    const swapped = body.replace('Watch it work', 'XX').replace('Reproduce it, see it, share it', 'Watch it work').replace('XX', 'Reproduce it, see it, share it');
    expect(problems(swapped).join()).toContain('out of order');
    expect(problems(body.replace('Questions people ask first', 'Q')).join()).toContain('Questions people ask first');
  });
  it('fails on a second h1, a skipped level or a missing card', () => {
    expect(problems(body + '<h1>Two</h1>').join()).toContain('exactly one h1');
    expect(problems(body.replace('<h2 id="lab-title">', '<h4 id="lab-title">').replace('wire it in</h2>', 'wire it in</h4>')).join()).toContain('skipped');
    expect(problems(body.replace('<h3>Card</h3>', '')).join()).toContain('6 feature cards');
    expect(problems(body.replace('<dt>q</dt>', '')).join()).toContain('dt/dd');
  });
  it('fails when an install link or the autoplay rule is off', () => {
    expect(problems(body.replace('href="/install"', 'href="/x"')).join()).toContain('/install');
    expect(problems(body + '<video autoplay></video>').join()).toContain('autoplay');
  });
  it('fails when the hero is outside <main> (gh-37a D-16)', () => {
    expect(problems(body.replace('<main><h1>Decide what your API says next</h1>', '<h1>Decide what your API says next</h1><main>')).join()).toContain('the h1 is not inside <main>');
  });
  it('fails when the clip video is not muted, looping, inline, sized and labelled like its poster (gh-37b AC-4)', () => {
    for (const attr of [' muted', ' loop', ' playsinline', ' width="1280"', ' height="720"']) {
      expect(problems(body.replace(`<video data-clip-video${VIDEO.split('<video data-clip-video')[1]!.split('>')[0]}>`, (t) => t.replace(attr, ''))).join(), attr).toContain('the clip video');
    }
    expect(problems(body.replace('aria-label="Polling gets pending"', 'aria-label="x"')).join()).toContain('aria-label');
    expect(problems(body.replace('<video data-clip-video', '<video controls data-clip-video')).join()).toContain('controls');
    expect(problems(body.replace(VIDEO, '')).join()).toContain('want one clip video');
  });
  it('fails on broken tabs', () => {
    expect(problems(body.replace('aria-label="Features"', 'aria-label="X"')).join()).toContain('Features');
    expect(problems(body.replace('>Streams<', '>Stream<')).join()).toContain('tabs are not');
    expect(problems(body.replace('aria-selected="true"', 'aria-selected="false"')).join()).toContain('aria-selected');
    expect(problems(body.replace('tabindex="-1"', 'tabindex="0"')).join()).toContain('roving');
    expect(problems(body.replace('role="tabpanel"', 'role="x"')).join()).toContain('tabpanel');
    expect(problems(body.replace('aria-controls="clip-panel"', 'aria-controls="nope"')).join()).toContain('aria-controls');
  });
  it('fails when the lab section or docs links are wrong', () => {
    expect(problems(body.replace('https://lab.stubstage.com', 'https://x.com')).join()).toContain('Open the lab');
    expect(problems(body.replace('<a href="/docs/test-lab">How the lab works', '<a href="/docs">How the lab works')).join()).toContain('How the lab works');
    expect(problems(body.replace('<a href="/docs">Read how', '<a href="/doc">Read how')).join()).toContain('Read how');
    expect(problems(body.replace('<li>3</li>', '')).join()).toContain('3 steps');
    expect(problems(body.replace('Refresh the token after a 401 and try again', 'x')).join()).toContain('sample case');
  });
});

describe('textOf', () => {
  it('drops tags and scripts, decodes entities, collapses space', () => {
    expect(textOf('<p>a &amp;  b</p><script>x()</script>\n<b>c</b>')).toBe('a & b c');
  });
});

describe('compare pages (gh-40a AC-2, AC-3, AC-7)', () => {
  const one = COMPARE_PAGES[0]!;
  const problems = (html: string) => comparePageProblems(html, one).join();
  it('passes on each page and on the index', () => {
    for (const c of COMPARE_PAGES) expect(comparePageProblems(compareHtml(c), c)).toEqual([]);
    expect(compareIndexProblems(compareIndexHtml())).toEqual([]);
  });
  it('fails when a comparison page is missing, has no h1, a second h1 or the wrong title', async () => {
    await expect(run({ ...PAGES, '/compare/tweak': { status: 404, body: '' } })).rejects.toThrow('/compare/tweak');
    await expect(run({ ...PAGES, '/compare': { status: 404, body: '' } })).rejects.toThrow('/compare');
    expect(problems(compareHtml(one).replace('<h1>Stubstage or Requestly?</h1>', ''))).toContain('exactly one h1');
    expect(problems(compareHtml(one) + '<h1>Two</h1>')).toContain('exactly one h1');
    expect(problems(compareHtml(one).replace('<h1>Stubstage or Requestly?</h1>', '<h1>Requestly</h1>'))).toContain('the h1 is');
    expect(problems(compareHtml(one).replace('<h1>Stubstage or Requestly?</h1>', '<h1>Stubstage or Requestly?</h1><h3>Skip</h3>'))).toContain('skipped');
    expect(problems(compareHtml(one).replace('? Compared</title>', '?</title>'))).toContain('title is not');
  });
  it('fails when the header Compare link is not current, or the page has a script', () => {
    expect(problems(compareHtml(one).replace(' aria-current="page"', ''))).toContain('aria-current');
    expect(problems(compareHtml(one) + '<script>1</script>')).toContain('script');
  });
  it('fails when the intro, wrapper, header cells or row header are wrong', () => {
    expect(problems(compareHtml(one).replace('Pick Stubstage if', 'Choose Stubstage if'))).toContain('intro');
    expect(problems(compareHtml(one).replace(' tabindex="0"', ''))).toContain('focusable');
    expect(problems(compareHtml(one).replace('What you need', 'Need'))).toContain('table header');
    expect(problems(compareHtml(one).replace('<th scope="row">Answers', '<th>Answers'))).toContain('scope="row"');
  });
  it('fails when a competitor cell has no source, or "Not documented" is a link; or the Stubstage cell leaves the docs', () => {
    expect(problems(compareHtml(one).replace('<a href="https://example.com/a">With a counter script</a>', 'With a counter script'))).toContain('does not link to its source');
    expect(problems(compareHtml(one).replace('<td>Not documented</td>', '<td><a href="https://example.com/b">Not documented</a></td>'))).toContain('is a link');
    expect(problems(compareHtml(one).replace('href="/docs/sequences"', 'href="https://example.com"'))).toContain('outside the docs');
  });
  it('fails when the checked line or the install button is wrong', () => {
    expect(problems(compareHtml(one).replace('10 December 2026', 'soon'))).toContain('checked line');
    expect(problems(compareHtml(one).replace('href="/install"', 'href="/"'))).toContain('/install');
  });
  it('fails when the index lacks a link or its description', () => {
    expect(compareIndexProblems(compareIndexHtml().replace('<a href="/compare/tweak">Stubstage or Tweak?</a>', '')).join()).toContain('no link "Stubstage or Tweak?"');
    expect(compareIndexProblems(compareIndexHtml().replace('<p>A sourced table of what each does today.</p>', '')).join()).toContain('no description');
    expect(compareIndexProblems(compareIndexHtml().replace('<h1>Compare Stubstage</h1>', '<h1>Compare</h1>')).join()).toContain('the h1 is');
  });
  it('fails when a comparison page is missing from the sitemap', async () => {
    await expect(run({ ...PAGES, '/sitemap-0.xml': { status: 200, body: PAGES['/sitemap-0.xml']!.body.replace('<loc>https://stubstage.com/compare/mokku</loc>', '') } })).rejects.toThrow('/compare/mokku');
  });
});

describe('article pages (gh-40b AC-2, AC-3, AC-6)', () => {
  const one = ARTICLE_PAGES[0]!;
  const problems = (html: string) => articlePageProblems(html, one).join();
  it('passes on each page and on the index', () => {
    for (const a of ARTICLE_PAGES) expect(articlePageProblems(articleHtml(a), a)).toEqual([]);
    expect(articleIndexProblems(articleIndexHtml())).toEqual([]);
  });
  it('fails when an article or the index is missing, or has no h1, a second h1, the wrong h1 or title', async () => {
    await expect(run({ ...PAGES, '/articles/test-polling': { status: 404, body: '' } })).rejects.toThrow('/articles/test-polling');
    await expect(run({ ...PAGES, '/articles': { status: 404, body: '' } })).rejects.toThrow('/articles');
    expect(problems(articleHtml(one).replace(`<h1>${one.title}</h1>`, ''))).toContain('exactly one h1');
    expect(problems(articleHtml(one) + '<h1>Two</h1>')).toContain('exactly one h1');
    expect(problems(articleHtml(one).replace(`<h1>${one.title}</h1>`, '<h1>Other</h1>'))).toContain('the h1 is');
    expect(problems(articleHtml(one).replace(': Stubstage</title>', '</title>'))).toContain('title is not');
  });
  it('fails on a skipped heading, a script, or a current header link', () => {
    expect(problems(articleHtml(one).replace('<h2>1. First</h2>', '<h3>1. First</h3>'))).toContain('skipped');
    expect(problems(articleHtml(one) + '<script>1</script>')).toContain('script');
    expect(problems(articleHtml(one).replace('<a href="/docs">', '<a href="/docs" aria-current="page">'))).toContain('current');
  });
  it('fails when the back link, dated line or numbered steps are wrong', () => {
    expect(problems(articleHtml(one).replace('href="/articles">Articles', 'href="/">Articles'))).toContain('"Articles"');
    expect(problems(articleHtml(one).replace('10 December 2026</time>', '2026-12-10</time>'))).toContain('want "10 December 2026"');
    expect(problems(articleHtml(one).replace(' · 3 min read', ''))).toContain('min read');
    expect(problems(articleHtml(one).replace(' · 3 min read', ' · 0 min read'))).toContain('min read');
    expect(problems(articleHtml(one).replace('<h2>2. Second</h2>', '<h2>Second</h2>'))).toContain('is not step 2');
  });
  it('fails when the lab callout, install box or Related list is missing', () => {
    expect(problems(articleHtml(one).replace('aria-label="Try it in the lab"', ''))).toContain('callout');
    expect(problems(articleHtml(one).replace('https://lab.stubstage.com/cases/basics/fetch-json/', '/x'))).toContain('no lab case');
    expect(problems(articleHtml(one).replace('Try this on your own app', 'Try'))).toContain('own app');
    expect(problems(articleHtml(one).replace('href="/install"', 'href="/"'))).toContain('/install');
    expect(problems(articleHtml(one).replace('aria-label="Related"', ''))).toContain('Related');
    expect(problems(articleHtml(one).replace('<a href="/docs/streams">Streams in the docs</a>', ''))).toContain('no link');
  });
  it('fails when the index lacks a description, a date or the footer link', () => {
    const html = articleIndexHtml();
    expect(articleIndexProblems(html.replace('<a href="/articles/test-polling">How to test polling</a>', '')).join()).toContain('no link');
    expect(articleIndexProblems(html.replaceAll('A short how-to with steps and lab cases.', '')).join()).toContain('no description');
    expect(articleIndexProblems(html.replaceAll(' datetime="2026-12-10"', '')).join()).toContain('no updated date');
    expect(articleIndexProblems(html.replace('<footer><a href="/articles">Articles</a>', '<footer>')).join()).toContain('footer');
    expect(articleIndexProblems(html.replace('<title>Articles: Stubstage</title>', '<title>Articles</title>')).join()).toContain('title is not');
  });
  it('fails when an article or the index is missing from the sitemap', async () => {
    const without = (path: string) => ({ ...PAGES, '/sitemap-0.xml': { status: 200, body: PAGES['/sitemap-0.xml']!.body.replace(`<loc>https://stubstage.com${path}</loc>`, '') } });
    await expect(run(without('/articles/test-polling'))).rejects.toThrow('/articles/test-polling');
    await expect(run(without('/articles'))).rejects.toThrow('/articles');
  });
});

describe('npm-on-site: homepage smoke', () => {
  const problems = (html: string) => homeProblems(html).join();
  it('npm-on-site AC-5: passes with the section', () => {
    expect(homeProblems(HOME)).toEqual([]);
  });
  it('npm-on-site AC-5: fails when the section is missing or out of order', () => {
    expect(problems(HOME.replace(NPM, ''))).toContain('"Use your mocks in tests" is missing or out of order');
    const faq = '<section><h2>Questions people ask first</h2>';
    const moved = HOME.replace(NPM, '').replace('<section><h2>Break your app', `${NPM}<section><h2>Break your app`);
    expect(moved.indexOf(NPM)).toBeGreaterThan(moved.indexOf(faq));
    expect(problems(moved)).toContain('missing or out of order');
  });
  it('npm-on-site AC-5: fails when the section has no npm link, even if the link is elsewhere', () => {
    const link = '<a href="https://www.npmjs.com/package/stubstage">See it on npm</a>';
    expect(problems(HOME.replace(link, ''))).toContain('no "See it on npm" link');
    expect(problems(HOME.replace(link, '').replace('</main>', `${link}</main>`))).toContain('no "See it on npm" link');
  });
});
