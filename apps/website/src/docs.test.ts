import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { exportText, parseImport } from '@stubstage/core/format';
import labCases from './data/lab-cases.json';
import clips from './data/clips.json';
import lock from '../../extension/e2e/lab.lock.json';
import { DOCS_PAGES, docsHref, docsTitle, exampleText, labCase, labCaseUrl, pick, uiPatterns } from './lib/docs';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const EXAMPLES = here('./docs-examples');
const PAGES = here('./content/docs');
const ARTICLES = here('./content/articles');
const mdx = () => readdirSync(PAGES).filter((f) => f.endsWith('.mdx')).map((f) => ({ file: f, text: readFileSync(join(PAGES, f), 'utf8') }));
/** The MDX of the articles (gh-40b AC-1): the docs checks on examples, labels, lab links and claims run on them too. */
const articles = () => readdirSync(ARTICLES).filter((f) => f.endsWith('.mdx')).map((f) => ({ file: `articles/${f}`, text: readFileSync(join(ARTICLES, f), 'utf8') }));
const everyPage = () => [...mdx(), ...articles()];

/** Fenced or inline JSON in MDX text that looks like a mock file or a part of one: it must come from `<Example>` instead. */
export function strayJson(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/^(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)^\1/gm)) {
    const body = (m[3] ?? '').trim();
    if (/^(json|jsonc|json5)\b/i.test((m[2] ?? '').trim()) || /^[{[]/.test(body)) out.push(`fenced block: ${body.slice(0, 40)}`);
  }
  const rest = text.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1/gm, '');
  for (const m of rest.matchAll(/`([^`\n]+)`/g)) {
    const code = (m[1] ?? '').trim();
    if (/^[{[]/.test(code) || /^"[^"]+"\s*:/.test(code)) out.push(`inline code: ${code.slice(0, 40)}`);
  }
  return out;
}

/** The `<Example file path>` uses in MDX text. */
export const exampleUses = (text: string) =>
  [...text.matchAll(/<Example\b([^>]*?)\/?>/g)].map((m) => ({ file: /\sfile="([^"]*)"/.exec(m[1] ?? '')?.[1] ?? '', path: /\spath="([^"]*)"/.exec(m[1] ?? '')?.[1] }));

/** The text of every `<Ui>…</Ui>`. */
export const uiTexts = (text: string) => [...text.matchAll(/<Ui>([\s\S]*?)<\/Ui>/g)].map((m) => (m[1] ?? '').trim());

/** Runs of two or more tab names written as `<Ui>A</Ui>, <Ui>B</Ui> and <Ui>C</Ui>`. */
export function tabRuns(text: string): string[][] {
  const names = new Set(['Mocks', 'Log', 'Import', 'AI']);
  const runs: string[][] = [];
  for (const m of text.matchAll(/<Ui>[^<]*<\/Ui>(?:(?:, | and | or )<Ui>[^<]*<\/Ui>)+/g)) {
    const items = uiTexts(m[0]);
    if (items.length > 1 && items.every((t) => names.has(t))) runs.push(items);
  }
  return runs;
}

/** The case ids of every `<TryInLab cases={[…]}>`. */
export const tryCases = (text: string) =>
  [...text.matchAll(/<TryInLab\b[^>]*\bcases=\{\[([^\]]*)\]\}/g)].flatMap((m) => [...(m[1] ?? '').matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1] as string));

/** True when the page has the API callout: `<TryInLab api />`. */
export const tryApi = (text: string) => /<TryInLab\b[^>]*\bapi\b/.test(text);

/** The slugs of every `<Clip slug="…" />`. */
export const clipSlugs = (text: string) => [...text.matchAll(/<Clip\b[^>]*\bslug="([^"]*)"/g)].map((m) => m[1] as string);

/** Lab URLs written in MDX text outside `<TryInLab>`. Only the lab home and its API page are allowed. */
export function strayLabLinks(text: string): string[] {
  const ok = new Set(['https://lab.stubstage.com/', 'https://lab.stubstage.com', 'https://lab.stubstage.com/lab/api']);
  return [...text.matchAll(/https?:\/\/(?:[a-z0-9-]+\.)?lab\.stubstage\.com[^\s)"'>\]]*/g)].map((m) => m[0]).filter((u) => !ok.has(u));
}

describe('docs menu (AC-2)', () => {
  it('needs no ::details-content (Chrome 131+); the script opens it from 768 px', () => {
    expect(readFileSync(here('./styles/docs.css'), 'utf8')).not.toContain('details-content');
    expect(readFileSync(here('./scripts/docs.ts'), 'utf8')).toContain('menu.open = wide.matches');
  });
  it('lists the 14 pages in design order, Install at /docs', () => {
    expect(DOCS_PAGES.map((p) => p.label)).toEqual([
      'Install', 'Your first mock', 'Test lab', 'Sequences', 'Streams', 'Match requests', 'Record and import', 'API checks', 'AI scenarios', 'Where keys are kept', 'Playwright', 'Cypress', 'MCP server', 'Limits',
    ]);
    expect(DOCS_PAGES.map((p) => docsHref(p.slug)).slice(0, 3)).toEqual(['/docs', '/docs/first-mock', '/docs/test-lab']);
  });
  it('titles read "<Label>: Stubstage docs", Install "Install Stubstage: docs" (AC-1)', () => {
    expect(docsTitle('Test lab')).toBe('Test lab: Stubstage docs');
    expect(docsTitle('Install')).toBe('Install Stubstage: docs');
  });
  it('each MDX page is a menu page: title is the label, order follows the menu, no h1 and no skipped heading level in the body', () => {
    const pages = mdx();
    expect(pages.map((p) => p.file).sort()).toEqual(DOCS_PAGES.map((p) => `${p.slug || 'install'}.mdx`).sort());
    for (const { file, text } of pages) {
      const title = /^title: (.+)$/m.exec(text)?.[1];
      const at = DOCS_PAGES.findIndex((p) => p.label === title);
      expect(at, `${file} title ${title}`).toBeGreaterThanOrEqual(0);
      expect(Number(/^order: (\d+)$/m.exec(text)?.[1]), file).toBe(at + 1);
      expect(/^description: .{20,}$/m.test(text), `${file} description`).toBe(true);
      const body = text.replace(/^---[\s\S]*?^---/m, '').replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1/gm, '');
      const levels = [...body.matchAll(/^(#{1,6}) /gm)].map((m) => (m[1] ?? '').length);
      expect(levels.includes(1), `${file} has an h1 in the body`).toBe(false);
      expect(levels.every((l, i) => l <= (levels[i - 1] ?? 1) + 1), `${file} skips a heading level`).toBe(true);
    }
  });
});

describe('docs examples (AC-3)', () => {
  const files = readdirSync(EXAMPLES).filter((f) => f.endsWith('.stubstage.json'));
  it('has example files', () => expect(files.length).toBeGreaterThan(0));
  for (const f of files) {
    it(`${f} imports and is exactly what Stubstage exports`, () => {
      const text = readFileSync(join(EXAMPLES, f), 'utf8');
      const r = parseImport(text);
      expect(r.ok, JSON.stringify(r)).toBe(true);
      if (r.ok) expect(text).toBe(exportText(r.file));
    });
  }
  it('every <Example> in the docs and the articles resolves to a file and a path', () => {
    for (const { file, text } of everyPage()) {
      for (const use of exampleUses(text)) {
        const raw = readFileSync(join(EXAMPLES, `${use.file}.stubstage.json`), 'utf8');
        expect(exampleText(raw, use.path), `${file}: <Example file="${use.file}" path="${use.path}">`).toBeTypeOf('string');
      }
    }
  });
  it('no docs page or article has JSON of its own: mock files and parts come from <Example>', () => {
    for (const { file, text } of everyPage()) expect(strayJson(text), file).toEqual([]);
  });
  it('catches a stray block, a stray fragment and a path that does not resolve', () => {
    expect(strayJson('Text\n\n```json\n{ "version": 1 }\n```\n')).toHaveLength(1);
    expect(strayJson('```\n[1]\n```')).toHaveLength(1);
    expect(strayJson('Use `{"mocks": []}` here')).toHaveLength(1);
    expect(strayJson('Use `"sceneId": "x"` here')).toHaveLength(1);
    expect(strayJson('A `match` field and ```sh\nls\n``` ')).toEqual([]);
    expect(exampleText('{"a":[{"b":1}]}\n', 'a[0].b')).toBe('1');
    expect(exampleText('{"a":[]}\n', 'a[0]')).toBeUndefined();
    expect(exampleText('{"a":1}\n', 'b')).toBeUndefined();
    expect(pick({ a: { b: [5] } }, 'a.b[0]')).toBe(5);
    expect(exampleUses('<Example file="x" path="a.b" />\n<Example file="y"/>')).toEqual([{ file: 'x', path: 'a.b' }, { file: 'y', path: undefined }]);
  });
});

describe('docs labels (AC-4)', () => {
  const source = readFileSync(here('../../extension/shared/text/locales/en.json'), 'utf8');
  const patterns = uiPatterns(source);
  const known = (t: string) => patterns.some((p) => p.test(t));
  it('every <Ui> text is a string the extension shows', () => {
    const all = everyPage().flatMap(({ file, text }) => uiTexts(text).map((t) => ({ file, t })));
    expect(all.length).toBeGreaterThan(5);
    for (const { file, t } of all) expect(known(t), `${file}: <Ui>${t}</Ui> is not in en.json`).toBe(true);
  });
  it('any list of tabs in the docs is the real tab list of the side panel, in order, with the right count', () => {
    const tabs = Object.keys((JSON.parse(source) as { panel: { tabs: Record<string, string> } }).panel.tabs);
    expect(tabs).toEqual(['Mocks', 'Log', 'Import', 'AI']);
    const words = ['two', 'three', 'four', 'five', 'six'];
    let lists = 0;
    for (const { file, text } of everyPage()) {
      for (const run of tabRuns(text)) {
        lists++;
        expect(run, `${file}: tab list`).toEqual(tabs);
      }
      for (const m of text.matchAll(/\b(two|three|four|five|six|\d+) tabs\b/gi)) {
        const n = words.indexOf((m[1] ?? '').toLowerCase()) + 2 || Number(m[1]);
        expect(n, `${file}: "${m[0]}"`).toBe(tabs.length);
      }
    }
    expect(lists).toBeGreaterThan(0);
    expect(tabRuns('has <Ui>Mocks</Ui>, <Ui>Log</Ui> and <Ui>Import</Ui>.')).toEqual([['Mocks', 'Log', 'Import']]);
    expect(tabRuns('Press <Ui>Save</Ui>, then <Ui>Log</Ui>.')).toEqual([]);
  });
  it('matches templates by their fixed part, and refuses a word the extension does not show', () => {
    expect(known('Allow lab.stubstage.com')).toBe(true);
    expect(known('Turn on and reload')).toBe(true);
    expect(known('Press the big red button')).toBe(false);
    expect(known('Allow')).toBe(false);
  });
});

describe('docs lab links (AC-5)', () => {
  const table: Record<string, string[]> = {
    'first-mock.mdx': ['basics/fetch-json'],
    'test-lab.mdx': ['basics/fetch-json', 'sequences/order-repeat-loop'],
    'sequences.mdx': ['sequences/order-repeat-loop', 'sequences/time-polling', 'sequences/random-weight', 'sequences/order-after-real', 'faults/delay', 'faults/network-error'],
    'streams.mdx': ['streams/assistant-sse', 'streams/error-after-n', 'streams/order-status-events', 'streams/chat-scripted-reply'],
    'match-requests.mdx': ['basics/url-match', 'basics/query-header-conditions', 'basics/body-condition', 'data/graphql-by-operation'],
    'record-and-import.mdx': ['basics/fetch-json'],
    'limits.mdx': ['limits/web-worker-fetch', 'limits/service-worker-fetch', 'limits/html-page', 'limits/blank-iframe-fetch', 'limits/hidden-tab-timers', 'cookies/mock-set-cookie'],
  };
  const noCallout = ['install.mdx', 'ai-scenarios.mdx', 'where-keys-are-kept.mdx', 'playwright.mdx', 'mcp.mdx'];
  it('the lab list is pinned to the lab commit of the e2e lock', () => {
    expect(labCases.commit).toBe(lock.commit);
    expect(labCases.cases.length).toBeGreaterThan(0);
  });
  it('each page in the table has a callout with its cases, and Install has none', () => {
    const pages = new Map(mdx().map((p) => [p.file, p.text]));
    for (const [file, cases] of Object.entries(table)) expect(tryCases(pages.get(file) ?? ''), file).toEqual(cases);
    for (const file of noCallout) expect(pages.get(file)).toBeDefined();
    for (const file of noCallout) expect(tryCases(pages.get(file) ?? ''), file).toEqual([]);
    for (const file of noCallout) expect(pages.get(file)?.includes('<TryInLab'), file).toBe(false);
  });
  it('API checks has one callout with the single link to the lab API page, and no case links', () => {
    const text = mdx().find((p) => p.file === 'api-checks.mdx')?.text ?? '';
    expect(tryApi(text)).toBe(true);
    expect(tryCases(text)).toEqual([]);
    expect([...text.matchAll(/<TryInLab\b/g)]).toHaveLength(1);
    expect(tryApi('<TryInLab cases={[\'a/b\']} />')).toBe(false);
    for (const { file, text: other } of mdx()) if (file !== 'api-checks.mdx') expect(tryApi(other), file).toBe(false);
  });
  it('every case a callout names is in the lab list, with a title and the case URL', () => {
    for (const { file, text } of everyPage()) {
      for (const id of tryCases(text)) {
        const c = labCase(labCases, id);
        expect(c, `${file}: ${id}`).toBeDefined();
        expect(c?.title.length).toBeGreaterThan(0);
        expect(labCaseUrl(id)).toBe(`https://lab.stubstage.com${c?.path}`);
      }
    }
  });
  it('no page links a lab case outside <TryInLab>', () => {
    for (const { file, text } of everyPage()) expect(strayLabLinks(text), file).toEqual([]);
    expect(strayLabLinks('[x](https://lab.stubstage.com/cases/basics/fetch-json/)')).toHaveLength(1);
    expect(strayLabLinks('[x](https://lab.stubstage.com/) [y](https://lab.stubstage.com/lab/api)')).toEqual([]);
  });
});

describe('docs clips (AC-7)', () => {
  const table: Record<string, string> = {
    'sequences.mdx': 'sequences',
    'streams.mdx': 'streams',
    'record-and-import.mdx': 'record',
    'api-checks.mdx': 'api-checks',
    'ai-scenarios.mdx': 'ai',
    'first-mock.mdx': 'log',
  };
  it('each feature page embeds its landing clip once, and every embed is a clips.json entry', () => {
    for (const { file, text } of mdx()) {
      const slugs = clipSlugs(text);
      expect(slugs, file).toEqual(table[file] ? [table[file]] : []);
      for (const s of slugs) expect(clips.some((c) => c.slug === s), `${file}: ${s}`).toBe(true);
    }
    expect(clipSlugs('<Clip slug="a" /> <Clip slug="b"/>')).toEqual(['a', 'b']);
  });
  it('nothing in the docs autoplays; the video loads nothing before Play and the script reuses the landing player rules', () => {
    const clip = readFileSync(here('./components/docs/Clip.astro'), 'utf8');
    const script = readFileSync(here('./scripts/docs.ts'), 'utf8');
    for (const [name, text] of [['Clip.astro', clip], ['docs.ts', script], ...mdx().map((p) => [p.file, p.text])] as const) expect(/autoplay/i.test(text), name).toBe(false);
    expect(clip).toContain('preload="none"');
    expect(clip).not.toMatch(/<source\b/);
    expect(clip).toMatch(/data-clip-play[^>]*\shidden|\shidden[^>]*data-clip-play/);
    expect(script).toContain("from '../lib/player'");
    expect(script).toContain('reducedMotion: true');
  });
});

describe('docs content (AC-5, AC-6)', () => {
  const page = (file: string) => mdx().find((p) => p.file === file)?.text ?? '';
  it('Sequences keeps the design text word for word', () => {
    const text = page('sequences.mdx');
    for (const line of [
      'A sequence is an ordered list of responses for one endpoint. Each response in the list is called a cue. The first request gets cue 1, the next gets cue 2, and so on.',
      '## What happens after the last cue',
      '| Mode | What you get |',
      '| Stay on last | The last cue repeats. |',
      '| Loop | Starts again at cue 1. |',
      '| Real server | Later requests go to your real server. |',
      'Cues can also be picked at random (you set the odds), by call number, or by time since the first request.',
      '## Example file',
      'Reloading the page starts the sequence again. You can also count per browser tab.',
    ]) expect(text, line).toContain(line);
  });
  it('Limits states every known limit (ARCHITECTURE Known limits) and what to do instead', () => {
    const text = page('limits.mdx').toLowerCase();
    for (const word of ['web worker', 'service worker', 'websocketstream', 'socket.io', 'html page', 'about:blank', 'set-cookie', 'cors', 'hidden tab', 'reload', 'devtools', 'chrome 116', 'hosted mock server', 'instead']) expect(text, word).toContain(word);
    expect(text).toContain('there is no limit on the number of mocks.');
    expect(text).toContain('storage is full');
  });
  it('AI scenarios follows the real review flow (button order, discard confirm, retry note)', () => {
    const text = page('ai-scenarios.mdx');
    expect(text.indexOf('<Ui>Try again</Ui>')).toBeLessThan(text.indexOf('<Ui>Add 3 scenarios</Ui>'));
    for (const line of ['Each scenario becomes its own scene. Only the first starts on.', 'Nothing is added until you review it.', '<Ui>Cancel</Ui> and <Ui>Discard</Ui>', 'Discard these 6 scenarios?', 'appears below those lists, above <Ui>Try again</Ui> and the add button', '<Ui>Retry 2 slots</Ui>', '<Ui>Note for the AI</Ui>']) expect(text, line).toContain(line);
  });
  it('Playwright shows the API, page and context, scenes and the log, and how to install it from npm (gh-161 AC-21)', () => {
    const text = page('playwright.mdx');
    for (const part of ["import { stubstage } from 'stubstage/playwright';", 'await stubstage(page, {', 'await stubstage(context, {', 'scene:', 'await stage.log()', 'stage.warnings', 'npm install --save-dev stubstage @playwright/test']) expect(text, part).toContain(part);
    expect(text).not.toContain('not on npm yet');
    expect(docsTitle('Playwright')).toBe('Playwright: Stubstage docs');
  });
  it('Playwright lists every gap, and Limits links to it (gh-161 AC-22)', () => {
    const text = page('playwright.mdx').toLowerCase();
    for (const gap of ['redirects', 'header changes', 'web workers', 'shared workers', 'service workers', 'html page', 'page.setcontent', 'about:blank', 'popups', 'already open', "page.on('request')", 'waitforresponse', 'traces', 'har', 'set-cookie', 'cors', 'init scripts', 'page.clock', 'only chromium is tested']) expect(text, gap).toContain(gap);
    expect(page('limits.mdx')).toContain('](/docs/playwright)');
    expect(text).not.toContain('what is not applied');
    expect(text).toContain('work as in the side panel');
  });
  it('#233 AC-16: Cypress has the install, an example, scenes, the log, warnings, versions and limits; Playwright and Limits link to it', () => {
    const text = page('cypress.mdx');
    for (const part of ['npm install --save-dev stubstage cypress', "import 'stubstage/cypress';", "cy.stubstage('mocks.stubstage.json')", 'cy.visit(', 'scene:', "invoke('log')", 'stage.warnings', 'stubstage 0.5.0 or newer', 'Cypress 16', '## Limits', 'cy.intercept', 'cy.wait', 'cy.origin', 'Iframes', 'other tabs', '`<head>`', 'Redirects, address, query and header changes', 'component tests', 'Electron and Chromium', 'workers', 'HTML page', 'images', 'scripts', '`beforeEach`', '`before`', '`experimentalCspAllowList`']) expect(text, part).toContain(part);
    for (const other of ['playwright.mdx', 'limits.mdx']) expect(page(other), other).toContain('](/docs/cypress)');
    expect(docsTitle('Cypress')).toBe('Cypress: Stubstage docs');
    expect(DOCS_PAGES.findIndex((p) => p.label === 'Cypress')).toBe(DOCS_PAGES.findIndex((p) => p.label === 'Playwright') + 1);
  });
  it('MCP server has the setup of both agents, the tools and the limits, and Playwright links to it (gh-163 AC-26)', () => {
    const text = page('mcp.mdx');
    for (const part of ['claude mcp add stubstage -- npx stubstage mcp', 'codex mcp add stubstage -- npx stubstage mcp', '--name stubstage', '--endpoint stubstage', 'open_browser', 'list_mocks', 'create_mock', 'update_mock', 'delete_mock', 'switch_scene', 'read_log', 'validate_file', '## Two agents at once', 'NAME_IN_USE', '## A closed browser', '## Limits', 'write the change to the mock file', 'gives control of the browser', 'Only mocked answers have a `status`', '`mcp` needs version 0.3.0 or newer.', '](/docs/playwright#for-ai-agents)']) expect(text, part).toContain(part);
    expect(page('playwright.mdx')).toContain('](/docs/mcp)');
    expect(page('playwright.mdx')).toContain('\n## For AI agents\n');
    expect(text).not.toContain('not in version 0.1.0');
  });
  it('Where keys are kept covers the six rules in plain words', () => {
    const text = page('where-keys-are-kept.mdx').toLowerCase();
    for (const word of ['until the browser closes', 'passphrase', 'aes-gcm', 'pbkdf2', '600,000', 'last 4 characters', 'sync', 'anthropic', 'openai', 'openrouter', 'ollama', 'spending limit', 'never receives']) expect(text, word).toContain(word);
  });
  it('no page claims what MARKETING.md forbids', () => {
    for (const { file, text } of everyPage()) {
      expect(/every browser|all browsers|works in firefox|hosted mock server (?:that|which|for)/i.test(text.replace(/no hosted mock server/gi, '')), file).toBe(false);
    }
    // gh-40a AC-4: the compare data is held to the same list (the Stubstage side; a competitor's "Firefox" is not a Stubstage claim).
    const COMPARE = here('./content/compare');
    for (const file of readdirSync(COMPARE)) {
      const text = readFileSync(join(COMPARE, file), 'utf8');
      expect(/every browser|all browsers|works in firefox|hosted mock server (?:that|which|for)/i.test(text), file).toBe(false);
      for (const m of text.matchAll(/stubstage: \{([^}]*)\}/g)) expect(/firefox|safari|edge|chromium|hosted/i.test(m[1] ?? ''), `${file}: ${m[1]}`).toBe(false);
    }
  });
});

describe('npm-on-site: Install page', () => {
  const text = () => readFileSync(join(PAGES, 'install.mdx'), 'utf8');
  const section = () => /^## Install the npm package\n[\s\S]*?(?=^## )/m.exec(text())?.[0] ?? '';
  it('npm-on-site AC-1: the section sits between "Allow a site" and "Next", with the copy; the extension steps stay', () => {
    expect([...text().matchAll(/^## (.+)$/gm)].map((m) => m[1])).toEqual(['Add it to Chrome', 'Pin the icon', 'Allow a site', 'Install the npm package', 'Next']);
    expect(section().trim()).toBe(`## Install the npm package

The npm package [\`stubstage\`](https://www.npmjs.com/package/stubstage) plays your mock files without the extension. It needs Node 22 or newer. In your project folder, run:

\`\`\`bash
npm install --save-dev stubstage
\`\`\`

Then open the page for what you want to do. It says what else to install.

- [Playwright](/docs/playwright): use a mock file in Playwright tests.
- [Cypress](/docs/cypress): use a mock file in Cypress end-to-end tests. Needs stubstage 0.5.0 or newer.
- [Command line](/docs/playwright#command-line): check a mock file, fill it from a HAR or OpenAPI file, or open a page with it.
- [MCP server](/docs/mcp): let an AI agent change mocks in an open browser and read the log.`);
    expect(text()).toContain('1. Select [Add to Chrome, free](/install).');
    expect(text()).toContain('3. Press <Ui>Turn on and reload</Ui>.');
  });
  it('npm-on-site AC-2: the section links to npm, Playwright, Cypress, the command line and MCP', () => {
    expect([...section().matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1])).toEqual([
      'https://www.npmjs.com/package/stubstage', '/docs/playwright', '/docs/cypress', '/docs/playwright#command-line', '/docs/mcp',
    ]);
    expect(readFileSync(join(PAGES, 'playwright.mdx'), 'utf8')).toMatch(/^## Command line$/m);
  });
});
