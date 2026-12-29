// @ts-check
// Smoke check of the production build served by `wrangler dev` (AC-5..8): `pnpm --filter @stubstage/website smoke`.
// Starts `wrangler dev` on a free port, checks the pages, then stops it (also on failure). Node built-ins only.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkDocs, checkFooter } from './footer-check.mjs';
import { headerProblems } from './security-headers.mjs';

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
  'Refresh the token after a 401 and try again',
  'Use your mocks in tests', 'npm install --save-dev stubstage', 'Questions people ask first', 'Break your app before your users do', 'Add to Chrome, free',
];

export const attr = (/** @type {string} */ tag, /** @type {string} */ name) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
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
  if (!linkTo(html, 'How the lab works', '/docs/test-lab')) problems.push('no "How the lab works" link to /docs/test-lab');
  if (!linkTo(html, 'Read how in the docs', '/docs')) problems.push('no "Read how in the docs" link to /docs');
  const lab = /<section\b[^>]*aria-labelledby="lab-title"[^>]*>([\s\S]*?)<\/section>/.exec(html)?.[1] ?? '';
  if ([...(/<ol\b[^>]*>([\s\S]*?)<\/ol>/.exec(lab)?.[1] ?? '').matchAll(/<li\b/g)].length !== 3) problems.push('the lab section has no 3 steps');
  if (!textOf(lab).includes('Refresh the token after a 401 and try again')) problems.push('the lab section has no sample case card');
  // npm-on-site AC-5: the npm section links to the package.
  const npm = /<section\b[^>]*aria-labelledby="npm-title"[^>]*>([\s\S]*?)<\/section>/.exec(html)?.[1] ?? '';
  if (!linkTo(npm, 'See it on npm', 'https://www.npmjs.com/package/stubstage')) problems.push('no "See it on npm" link to the npm package in the npm section');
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

/** The docs menu in design order, with each page's path (gh-39a AC-2). */
export const DOCS_MENU = [
  ['Install', '/docs'], ['Your first mock', '/docs/first-mock'], ['Test lab', '/docs/test-lab'], ['Sequences', '/docs/sequences'], ['Streams', '/docs/streams'],
  ['Match requests', '/docs/match-requests'], ['Record and import', '/docs/record-and-import'], ['API checks', '/docs/api-checks'], ['AI scenarios', '/docs/ai-scenarios'],
  ['Where keys are kept', '/docs/where-keys-are-kept'], ['Playwright', '/docs/playwright'], ['Cypress', '/docs/cypress'], ['MCP server', '/docs/mcp'], ['Limits', '/docs/limits'],
];
/** The docs pages of gh-39a: path, menu label, title and the lab cases its callout lists (none for Install). */
export const DOCS_PAGES = [
  { path: '/docs', label: 'Install', title: 'Install Stubstage: docs', cases: /** @type {string[]} */ ([]) },
  { path: '/docs/first-mock', label: 'Your first mock', title: 'Your first mock: Stubstage docs', cases: ['basics/fetch-json'] },
  { path: '/docs/test-lab', label: 'Test lab', title: 'Test lab: Stubstage docs', cases: ['basics/fetch-json', 'sequences/order-repeat-loop'] },
  // gh-39b: the eight feature pages.
  { path: '/docs/sequences', label: 'Sequences', title: 'Sequences: Stubstage docs', cases: ['sequences/order-repeat-loop', 'sequences/time-polling', 'sequences/random-weight', 'sequences/order-after-real', 'faults/delay', 'faults/network-error'] },
  { path: '/docs/streams', label: 'Streams', title: 'Streams: Stubstage docs', cases: ['streams/assistant-sse', 'streams/error-after-n', 'streams/order-status-events', 'streams/chat-scripted-reply'] },
  { path: '/docs/match-requests', label: 'Match requests', title: 'Match requests: Stubstage docs', cases: ['basics/url-match', 'basics/query-header-conditions', 'basics/body-condition', 'data/graphql-by-operation'] },
  { path: '/docs/record-and-import', label: 'Record and import', title: 'Record and import: Stubstage docs', cases: ['basics/fetch-json'] },
  { path: '/docs/api-checks', label: 'API checks', title: 'API checks: Stubstage docs', cases: /** @type {string[]} */ ([]), api: true },
  { path: '/docs/ai-scenarios', label: 'AI scenarios', title: 'AI scenarios: Stubstage docs', cases: /** @type {string[]} */ ([]) },
  { path: '/docs/where-keys-are-kept', label: 'Where keys are kept', title: 'Where keys are kept: Stubstage docs', cases: /** @type {string[]} */ ([]) },
  { path: '/docs/playwright', label: 'Playwright', title: 'Playwright: Stubstage docs', cases: /** @type {string[]} */ ([]) },
  { path: '/docs/cypress', label: 'Cypress', title: 'Cypress: Stubstage docs', cases: /** @type {string[]} */ ([]) },
  { path: '/docs/mcp', label: 'MCP server', title: 'MCP server: Stubstage docs', cases: /** @type {string[]} */ ([]) },
  { path: '/docs/limits', label: 'Limits', title: 'Limits: Stubstage docs', cases: ['limits/web-worker-fetch', 'limits/service-worker-fetch', 'limits/html-page', 'limits/blank-iframe-fetch', 'limits/hidden-tab-timers', 'cookies/mock-set-cookie'] },
];
/** The one link of the API checks callout (gh-39b AC-4). */
export const LAB_API_URL = 'https://lab.stubstage.com/lab/api';
const LAB_CASES = JSON.parse(readFileSync(new URL('../src/data/lab-cases.json', import.meta.url), 'utf8'));

/** Problems in the lab callout of a docs page: heading, line, and links that are real lab cases with the case title as text (gh-39a AC-5). */
export function labLinkProblems(/** @type {string} */ html, /** @type {string[]} */ want, /** @type {{ cases: { path: string, title: string }[] }} */ list = LAB_CASES, /** @type {boolean} */ api = false) {
  const problems = [];
  if (api) {
    const only = /<aside\b[^>]*aria-label="Try it in the lab"[^>]*>([\s\S]*?)<\/aside>/.exec(html)?.[1];
    if (only === undefined) return ['no "Try it in the lab" callout'];
    if (!/<strong\b[^>]*>\s*Try it in the lab\s*<\/strong>/.test(only)) problems.push('the callout has no heading "Try it in the lab"');
    const hrefs = [...only.matchAll(/<a\b([^>]*)>/g)].map((m) => attr(m[1] ?? '', 'href'));
    if (hrefs.length !== 1 || hrefs[0] !== LAB_API_URL) problems.push(`the callout must have the single link ${LAB_API_URL}, found ${hrefs.join(', ') || 'none'}`);
    if ([...html.matchAll(/<a\b([^>]*)>/g)].some((m) => /^https?:\/\/(?:[a-z0-9-]+\.)?lab\.stubstage\.com\/cases\//.test(attr(m[1] ?? '', 'href') ?? ''))) problems.push('links a lab case outside a callout');
    return problems;
  }
  const aside = /<aside\b[^>]*aria-label="Try it in the lab"[^>]*>([\s\S]*?)<\/aside>/.exec(html)?.[1];
  const links = [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].filter((m) => /^https?:\/\/(?:[a-z0-9-]+\.)?lab\.stubstage\.com\/cases\//.test(attr(m[1] ?? '', 'href') ?? ''));
  if (!want.length) {
    if (aside !== undefined) problems.push('has a "Try it in the lab" callout, this page has none');
    if (links.length) problems.push('links a lab case outside a callout');
    return problems;
  }
  if (aside === undefined) return ['no "Try it in the lab" callout'];
  if (!/<strong\b[^>]*>\s*Try it in the lab\s*<\/strong>/.test(aside)) problems.push('the callout has no heading "Try it in the lab"');
  if (!textOf(aside).includes('Each case has a ready mock file and a verdict.')) problems.push('the callout has no line "Each case has a ready mock file and a verdict."');
  const inAside = [...aside.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)];
  if (inAside.length !== links.length) problems.push('a lab case link is outside the callout');
  for (const m of inAside) {
    const href = attr(m[1] ?? '', 'href') ?? '';
    const c = list.cases.find((x) => `https://lab.stubstage.com${x.path}` === href);
    if (!c) problems.push(`${href} is not a case in the lab list`);
    else if (textOf(m[2] ?? '') !== c.title) problems.push(`${href} reads "${textOf(m[2] ?? '')}", the case title is "${c.title}"`);
  }
  const hrefs = inAside.map((m) => attr(m[1] ?? '', 'href'));
  for (const id of want) if (!hrefs.includes(`https://lab.stubstage.com/cases/${id}/`)) problems.push(`the callout does not link ${id}`);
  return problems;
}

/** Problems in one docs page: title, headings, the docs nav (11 links in order, one current), the closed menu on small screens, search field, lab callout (gh-39a AC-1, AC-2, AC-5, AC-7). */
export function docsProblems(/** @type {string} */ html, /** @type {{ path: string, label: string, title: string, cases: string[], api?: boolean }} */ page) {
  const problems = [];
  if (/<title>([^<]+)<\/title>/.exec(html)?.[1] !== page.title) problems.push(`title is not "${page.title}"`);
  const levels = [...html.matchAll(/<h([1-6])\b/g)].map((m) => Number(m[1]));
  if (levels.filter((l) => l === 1).length !== 1) problems.push(`want exactly one h1, found ${levels.filter((l) => l === 1).length}`);
  if (levels[0] !== 1) problems.push('the first heading is not the h1');
  if (levels.some((l, i) => i > 0 && l > (levels[i - 1] ?? 0) + 1)) problems.push(`a heading level is skipped: h${levels.join(' h')}`);
  const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1] ?? '';
  if (textOf(h1) !== page.label) problems.push(`the h1 is "${textOf(h1)}", want "${page.label}"`);
  if (!/<main\b[^>]*>[\s\S]*<h1\b/.test(html)) problems.push('the h1 is not inside <main>');
  const nav = /<nav\b[^>]*aria-label="Docs"[^>]*>([\s\S]*?)<\/nav>/.exec(html)?.[1] ?? '';
  const links = [...nav.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)];
  if (links.map((m) => `${textOf(m[2] ?? '')}|${attr(m[1] ?? '', 'href')}`).join() !== DOCS_MENU.map(([l, h]) => `${l}|${h}`).join()) problems.push('the docs nav does not list the 14 pages in order');
  const current = links.filter((m) => attr(m[1] ?? '', 'aria-current') === 'page');
  if (current.length !== 1 || textOf(current[0]?.[2] ?? '') !== page.label) problems.push(`the docs nav's current link is not "${page.label}" alone`);
  const details = /<details\b([^>]*)>\s*<summary\b[^>]*>([\s\S]*?)<\/summary>[\s\S]*?<nav\b[^>]*aria-label="Docs"/.exec(html);
  if (!details || textOf(details[2] ?? '') !== 'Docs menu') problems.push('the docs nav is not in a <details> "Docs menu"');
  else if (/\sopen\b/.test(details[1] ?? '')) problems.push('the "Docs menu" <details> is not closed');
  if (!/<label\b[^>]*for="docs-search"[^>]*>\s*Search the docs\s*<\/label>\s*<input\b[^>]*id="docs-search"/.test(nav)) problems.push('no labelled "Search the docs" field at the top of the docs nav');
  if (!/<[^>]*data-search\b[^>]*\shidden\b|<[^>]*\shidden\b[^>]*data-search\b/.test(nav)) problems.push('the search field is not hidden without JS');
  if (!/role="status"/.test(nav)) problems.push('no role="status" result count');
  if (!/<main\b[^>]*\sdata-pagefind-body\b/.test(html)) problems.push('<main> has no data-pagefind-body');
  const header = /<nav\b[^>]*aria-label="Main"[^>]*>([\s\S]*?)<\/nav>/.exec(html)?.[1] ?? '';
  const cur = [...header.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].filter((m) => attr(m[1] ?? '', 'aria-current') === 'page');
  if (cur.length !== 1 || textOf(cur[0]?.[2] ?? '') !== 'Docs') problems.push('the header "Docs" link is not the one aria-current="page"');
  problems.push(...labLinkProblems(html, page.cases, LAB_CASES, page.api === true));
  return problems;
}

/** The comparison pages (gh-40a AC-2, AC-3): path, tool, the product in the third column and the title. */
export const COMPARE_PAGES = [
  { path: '/compare/requestly', tool: 'Requestly', product: 'Requestly HTTP Interceptor' },
  { path: '/compare/tweak', tool: 'Tweak', product: 'Tweak' },
  { path: '/compare/mokku', tool: 'Mokku', product: 'Mokku' },
];

/** Problems that every page of /compare shares: one h1, no skipped heading, the header "Compare" is the one current link. */
function compareShellProblems(/** @type {string} */ html, /** @type {string} */ h1) {
  const problems = [];
  const levels = [...html.matchAll(/<h([1-6])\b/g)].map((m) => Number(m[1]));
  if (levels.filter((l) => l === 1).length !== 1) problems.push('want exactly one h1');
  if (levels[0] !== 1) problems.push('the first heading is not the h1');
  if (levels.some((l, i) => i > 0 && l > (levels[i - 1] ?? 0) + 1)) problems.push(`a heading level is skipped: h${levels.join(' h')}`);
  const heading = /<h1\b[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1];
  if (textOf(heading ?? '') !== h1) problems.push(`the h1 is "${textOf(heading ?? '')}", want "${h1}"`);
  const header = /<nav\b[^>]*aria-label="Main"[^>]*>([\s\S]*?)<\/nav>/.exec(html)?.[1] ?? '';
  const cur = [...header.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].filter((m) => attr(m[1] ?? '', 'aria-current') === 'page');
  if (cur.length !== 1 || textOf(cur[0]?.[2] ?? '') !== 'Compare') problems.push('the header "Compare" link is not the one aria-current="page"');
  if (/<script\b/i.test(html)) problems.push('the page has a script');
  return problems;
}

/** Problems in one comparison page (gh-40a AC-2, AC-3): h1, title, intro, table with row headers, links, checked line, install button. */
export function comparePageProblems(/** @type {string} */ html, /** @type {{ path: string, tool: string, product: string }} */ page) {
  const problems = compareShellProblems(html, `Stubstage or ${page.tool}?`);
  if (!html.includes(`<title>Stubstage or ${page.tool}? Compared</title>`)) problems.push(`title is not "Stubstage or ${page.tool}? Compared"`);
  const main = /<main\b[^>]*>([\s\S]*?)<\/main>/.exec(html)?.[1] ?? '';
  const intro = textOf(/<p\b[^>]*class="intro"[^>]*>([\s\S]*?)<\/p>/.exec(main)?.[1] ?? '');
  if (!intro.startsWith(`Pick ${page.tool} if `) || !intro.includes(' Pick Stubstage if ')) problems.push(`the intro is not "Pick ${page.tool} if … Pick Stubstage if …"`);
  const wrap = /<div\b([^>]*)>\s*<table\b/.exec(main)?.[1] ?? '';
  if (attr(wrap, 'tabindex') !== '0' || attr(wrap, 'role') !== 'region' || !attr(wrap, 'aria-label')) problems.push('the table wrapper is not a focusable, labelled region');
  const heads = [...(/<thead\b[^>]*>([\s\S]*?)<\/thead>/.exec(main)?.[1] ?? '').matchAll(/<th\b([^>]*)>([\s\S]*?)<\/th>/g)];
  if (heads.map((m) => textOf(m[2] ?? '')).join('|') !== `What you need|Stubstage|${page.product}`) problems.push('the table header is not "What you need | Stubstage | <product>"');
  const rows = [...(/<tbody\b[^>]*>([\s\S]*?)<\/tbody>/.exec(main)?.[1] ?? '').matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)];
  if (!rows.length) problems.push('the table has no rows');
  for (const [, body] of rows) {
    const th = /<th\b([^>]*)>([\s\S]*?)<\/th>/.exec(body ?? '');
    const tds = [...(body ?? '').matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1] ?? '');
    const need = textOf(th?.[2] ?? '');
    if (!th || attr(th[1] ?? '', 'scope') !== 'row') problems.push(`row "${need}" has no th scope="row"`);
    if (tds.length !== 2) problems.push(`row "${need}" has ${tds.length} cells, want 2`);
    const them = tds[1] ?? '';
    const link = /<a\b([^>]*)>/.exec(them);
    if (textOf(them) === 'Not documented') {
      if (link) problems.push(`row "${need}": "Not documented" is a link`);
    } else if (!link || !/^https:\/\//.test(attr(link[1] ?? '', 'href') ?? '')) problems.push(`row "${need}": the competitor cell does not link to its source`);
    const us = /<a\b([^>]*)>/.exec(tds[0] ?? '');
    if (us && !/^\/docs(\/|$)/.test(attr(us[1] ?? '', 'href') ?? '') && attr(us[1] ?? '', 'href') !== 'https://github.com/pkawula/stubstage') problems.push(`row "${need}": the Stubstage cell links outside the docs and the repo`);
  }
  const line = textOf(/<p\b[^>]*class="checked"[^>]*>([\s\S]*?)<\/p>/.exec(main)?.[1] ?? '');
  if (!new RegExp(`^${page.tool} facts checked on \\d{1,2} [A-Z][a-z]+ \\d{4} from its own pages\\. (Prices are in US dollars, billed yearly\\. )?“Not documented” means we found no page about it\\.$`).test(line)) problems.push(`the checked line is "${line}"`);
  if (!new RegExp(`<a\\b[^>]*href="/install"[^>]*>\\s*Add to Chrome, free\\s*</a>`).test(main)) problems.push('no "Add to Chrome, free" link to /install');
  return problems;
}

/** Problems in the /compare index (gh-40a AC-7): h1, title, one link per comparison with its description. */
export function compareIndexProblems(/** @type {string} */ html) {
  const problems = compareShellProblems(html, 'Compare Stubstage');
  if (!html.includes('<title>Compare Stubstage</title>')) problems.push('title is not "Compare Stubstage"');
  const main = /<main\b[^>]*>([\s\S]*?)<\/main>/.exec(html)?.[1] ?? '';
  for (const p of COMPARE_PAGES) {
    const item = [...main.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g)].map((m) => m[1] ?? '').find((li) => new RegExp(`<a\\b[^>]*href="${p.path}"[^>]*>\\s*Stubstage or ${p.tool}\\?\\s*</a>`).test(li));
    if (!item) problems.push(`no link "Stubstage or ${p.tool}?" to ${p.path}`);
    else if (textOf(item.replace(/<a\b[\s\S]*?<\/a>/, '')).length < 20) problems.push(`the link to ${p.path} has no description`);
  }
  return problems;
}

/** The articles (gh-40b AC-2): path and title. */
export const ARTICLE_PAGES = [
  { path: '/articles/mock-api-response-in-chrome', title: 'How to mock an API response in Chrome' },
  { path: '/articles/test-polling', title: 'How to test polling' },
  { path: '/articles/test-websocket-without-backend', title: 'How to test a WebSocket without a backend' },
  { path: '/articles/test-streaming-ai-reply-that-fails', title: 'How to test a streaming AI reply that fails' },
];

/** Problems every article page and the index share: one h1 that is the first heading, no skipped level, no script, no current link in the header. */
function articleShellProblems(/** @type {string} */ html, /** @type {string} */ h1) {
  const problems = [];
  const levels = [...html.matchAll(/<h([1-6])\b/g)].map((m) => Number(m[1]));
  if (levels.filter((l) => l === 1).length !== 1) problems.push('want exactly one h1');
  if (levels[0] !== 1) problems.push('the first heading is not the h1');
  if (levels.some((l, i) => i > 0 && l > (levels[i - 1] ?? 0) + 1)) problems.push(`a heading level is skipped: h${levels.join(' h')}`);
  const heading = /<h1\b[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1];
  if (textOf(heading ?? '') !== h1) problems.push(`the h1 is "${textOf(heading ?? '')}", want "${h1}"`);
  const header = /<nav\b[^>]*aria-label="Main"[^>]*>([\s\S]*?)<\/nav>/.exec(html)?.[1] ?? '';
  if (/\saria-current="page"/.test(header)) problems.push('a header link is marked current (articles are not in the header)');
  if (/<script\b/i.test(html)) problems.push('the page has a script');
  return problems;
}

/** Problems in one article page (gh-40b AC-2, AC-3): title, back link, dated line, numbered steps, lab callout, install box, Related. */
export function articlePageProblems(/** @type {string} */ html, /** @type {{ path: string, title: string }} */ page) {
  const problems = articleShellProblems(html, page.title);
  if (!html.includes(`<title>${page.title}: Stubstage</title>`)) problems.push(`title is not "${page.title}: Stubstage"`);
  const main = /<main\b[^>]*>([\s\S]*?)<\/main>/.exec(html)?.[1] ?? '';
  const back = [...main.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)][0];
  if (!back || attr(back[1] ?? '', 'href') !== '/articles' || textOf(back[2] ?? '') !== 'Articles') problems.push('the first link is not "Articles" to /articles');
  const meta = /<p\b[^>]*class="meta"[^>]*>([\s\S]*?)<\/p>/.exec(main)?.[1] ?? '';
  const time = /<time\b([^>]*)>([\s\S]*?)<\/time>/.exec(meta);
  const iso = attr(time?.[1] ?? '', 'datetime') ?? '';
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const [y, m, d] = iso.split('-').map(Number);
  const want = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${d} ${MONTHS[(m ?? 1) - 1]} ${y}` : '';
  if (!want || textOf(time?.[2] ?? '') !== want) problems.push(`the <time datetime="${iso}"> text is "${textOf(time?.[2] ?? '')}", want "${want}"`);
  if (!/^Updated .+ · [1-9]\d* min read$/.test(textOf(meta))) problems.push(`the dated line is "${textOf(meta)}", want "Updated <date> · <N> min read"`);
  const h2 = [...main.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/g)].map((x) => textOf(x[1] ?? ''));
  if (h2.length < 2) problems.push('want at least two numbered h2 steps');
  h2.forEach((t, i) => {
    if (!t.startsWith(`${i + 1}. `)) problems.push(`h2 "${t}" is not step ${i + 1}`);
  });
  const aside = /<aside\b[^>]*aria-label="Try it in the lab"[^>]*>([\s\S]*?)<\/aside>/.exec(main)?.[1] ?? '';
  if (!aside) problems.push('no "Try it in the lab" callout');
  else if (![...aside.matchAll(/<a\b[^>]*href="https:\/\/lab\.stubstage\.com\/cases\/[^"]+"/g)].length) problems.push('the lab callout links no lab case');
  if (!textOf(main).includes('Try this on your own app')) problems.push('no "Try this on your own app" box');
  if (!/<a\b[^>]*href="\/install"[^>]*>\s*Add to Chrome, free\s*<\/a>/.test(main)) problems.push('no "Add to Chrome, free" link to /install');
  const related = /<nav\b[^>]*aria-label="Related"[^>]*>([\s\S]*?)<\/nav>/.exec(main)?.[1] ?? '';
  if (!related) problems.push('no <nav aria-label="Related">');
  else if (![...related.matchAll(/<a\b[^>]*href="\/[^"]*"/g)].length) problems.push('the Related list has no link');
  return problems;
}

/** Problems in the /articles index (gh-40b AC-6): h1, title, one link per article with its description and date. */
export function articleIndexProblems(/** @type {string} */ html) {
  const problems = articleShellProblems(html, 'Articles');
  if (!html.includes('<title>Articles: Stubstage</title>')) problems.push('title is not "Articles: Stubstage"');
  const main = /<main\b[^>]*>([\s\S]*?)<\/main>/.exec(html)?.[1] ?? '';
  for (const p of ARTICLE_PAGES) {
    const item = [...main.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g)].map((m) => m[1] ?? '').find((li) => new RegExp(`<a\\b[^>]*href="${p.path}"[^>]*>\\s*${p.title}\\s*</a>`).test(li));
    if (!item) problems.push(`no link "${p.title}" to ${p.path}`);
    else {
      if (textOf(item.replace(/<a\b[\s\S]*?<\/a>/, '').replace(/<time\b[\s\S]*?<\/time>/, '')).length < 20) problems.push(`the link to ${p.path} has no description`);
      if (!/<time\b[^>]*datetime="\d{4}-\d{2}-\d{2}"/.test(item)) problems.push(`the link to ${p.path} has no updated date`);
    }
  }
  const footer = /<footer\b[^>]*>([\s\S]*?)<\/footer>/.exec(html)?.[1] ?? '';
  if (!/<a\b[^>]*href="\/articles"[^>]*>\s*Articles\s*<\/a>/.test(footer)) problems.push('the footer has no "Articles" link to /articles');
  return problems;
}

/** Pages whose security headers the smoke check reads (the 404 page is `/does-not-exist`). */
export const HEADER_PATHS = ['/', '/docs', '/playground', '/privacy', '/does-not-exist'];

/** Where /install must go: INSTALL_TARGET in wrangler.jsonc (its value is pinned in src/site.test.ts). */
export const INSTALL_TARGET = /"INSTALL_TARGET":\s*"([^"]+)"/.exec(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'))?.[1] ?? '';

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
    if (/speculationrules/i.test(body)) fail(path, 'has speculation rules (a prefetch of /install would be counted as a click)');
    if (/<link\b[^>]*rel=["']?(?:prefetch|prerender)/i.test(body)) fail(path, 'has a rel=prefetch/prerender link');
    bodies.set(path, body);
    // 150c AC-14: the security headers (`_headers`) on these pages.
    if (HEADER_PATHS.includes(path)) {
      const problem = headerProblems((n) => res.headers.get(n), path);
      if (problem.length) fail(path, problem.join('; '));
    }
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

  // gh-39a AC-1, AC-2, AC-5, AC-7: docs.
  for (const d of DOCS_PAGES) {
    const doc = await page(d.path, 200);
    const problem = docsProblems(doc.body, d);
    if (problem.length) fail(d.path, problem.join('; '));
    log(`ok ${d.path} is 200 with the docs shell, the menu and search`);
  }

  // gh-40a AC-2, AC-3, AC-7: compare.
  const compareIndex = await page('/compare', 200);
  const compareIndexProblem = compareIndexProblems(compareIndex.body);
  if (compareIndexProblem.length) fail('/compare', compareIndexProblem.join('; '));
  log('ok /compare is 200 with one link per comparison');
  for (const c of COMPARE_PAGES) {
    const cmp = await page(c.path, 200);
    const problem = comparePageProblems(cmp.body, c);
    if (problem.length) fail(c.path, problem.join('; '));
    log(`ok ${c.path} is 200 with the table, its sources and the checked line`);
  }

  // gh-40b AC-2, AC-3, AC-6: articles.
  const articleIndex = await page('/articles', 200);
  const articleIndexProblem = articleIndexProblems(articleIndex.body);
  if (articleIndexProblem.length) fail('/articles', articleIndexProblem.join('; '));
  log('ok /articles is 200 with one link per article');
  for (const a of ARTICLE_PAGES) {
    const art = await page(a.path, 200);
    const problem = articlePageProblems(art.body, a);
    if (problem.length) fail(a.path, problem.join('; '));
    log(`ok ${a.path} is 200 with its steps, lab callout and related links`);
  }

  // AC-6: privacy.
  const privacy = await page('/privacy', 200);
  if (!/<h1[^>]*>\s*Privacy policy\s*<\/h1>/.test(privacy.body)) fail('/privacy', 'no h1 "Privacy policy"');
  if (!textOf(privacy.body).includes('Cloudflare Web Analytics') || !textOf(privacy.body).includes('/install')) fail('/privacy', 'does not name Cloudflare Web Analytics and /install');
  log('ok /privacy is 200 and names the visit counting');
  // 150c AC-10: a private way to report a vulnerability, a mail link that works while the repo is private.
  if (!textOf(privacy.body).includes('security problem') || !/<a\b[^>]*href="mailto:hello@stubstage\.com"/.test(privacy.body)) fail('/privacy', 'no "security problem" statement with a mailto:hello@stubstage.com link');
  log('ok /privacy has the security contact');

  // AC-7: install redirect.
  const install = await get('/install');
  if (install.status !== 302) fail('/install', `status ${install.status}, want 302`);
  const location = install.headers.get('location');
  if (!INSTALL_TARGET || location !== INSTALL_TARGET) fail('/install', `location is ${location}, want ${INSTALL_TARGET || 'INSTALL_TARGET, which is missing in wrangler.jsonc'}`);
  if (cookiesOf(install).length) fail('/install', 'Set-Cookie on the redirect');
  if (install.headers.get('cache-control') !== 'no-store') fail('/install', `cache-control is ${install.headers.get('cache-control')}, want no-store`);
  log('ok /install is a 302 to INSTALL_TARGET with no-store and no cookie (not counted: host is not stubstage.com)');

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
  for (const p of ['/playground', '/compare', '/articles', ...ARTICLE_PAGES.map((a) => a.path), ...COMPARE_PAGES.map((c) => c.path), ...DOCS_PAGES.map((d) => d.path)]) {
    if (!urls.body.includes(`<loc>https://stubstage.com${p}</loc>`)) fail('/sitemap-0.xml', `does not list ${p}`);
  }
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
    await checkDocs(base, process.env.FOOTER_SHOT_DIR ? { shotDir: process.env.FOOTER_SHOT_DIR } : {});
    console.log('ok footer sits at the bottom on the 404 page, /playground and the docs pages; docs menu is 44 px links, nothing scrolls sideways');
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
