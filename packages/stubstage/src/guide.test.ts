import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { parseImport, type MockFile } from '@stubstage/core/format';
import { describe, expect, it } from 'vitest';
import { examples, fences, LIMITS, prose, readExamples, readGuide, SKILL_DIR } from '../scripts/guide.mjs';
import { HELP } from './commands';

// Issue 196: the agent guide that ships in the package.
const root = new URL('../../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');
const guide = readGuide('SKILL.md');
const playwright = readGuide('playwright.md');
const cli = readGuide('cli.md');
const mockFile = readGuide('mock-file.md');
const mcp = readGuide('mcp.md');
const names = Object.keys(LIMITS) as (keyof typeof LIMITS)[];
const all = names.map((name) => readGuide(name));
const folder = new URL(`packages/stubstage/${SKILL_DIR}/`, root);
const front = /^---\n([\s\S]*?)\n---\n/.exec(guide);
const body = guide.slice(front?.[0].length ?? 0);
const bodies = [body, ...names.filter((n) => n !== 'SKILL.md').map((n) => readGuide(n))];

/** Code that looks like JSON but is not in a `json` block. */
function strayJson(text: string): string[] {
  const blocks = fences(text).filter((b) => b.lang !== 'json' && /^[{[]/.test(b.body.trim()));
  const inline = [...prose(text).matchAll(/`+([^`\n]+)`+/g)].map((m) => m[1]!.trim()).filter((c) => /^[{[]/.test(c) || /^"[^"]+"\s*:/.test(c));
  return [...blocks.map((b) => b.body.slice(0, 40)), ...inline];
}

const parsed = (text: string) =>
  fences(text)
    .filter((b) => b.lang === 'json')
    .map((b) => parseImport(b.body));
const files = all.flatMap(parsed);

/** The text under a `##` heading, up to the next one. */
const part = (text: string, heading: string) => new RegExp(`^## ${heading}\\n[\\s\\S]*?(?=^## |(?![\\s\\S]))`, 'm').exec(text)?.[0] ?? '';

describe('agent guide', () => {
  it('AC-1: front matter has only name and description; the body is plain Markdown that stands alone', () => {
    const fields = Object.fromEntries(front![1]!.split('\n').map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trim()]));
    expect(Object.keys(fields)).toEqual(['name', 'description']);
    expect(fields['name']).toBe('stubstage');
    const description = fields['description']!;
    expect(description.length).toBeLessThanOrEqual(1024);
    // Plain YAML scalar: a ": " would break it.
    expect(description).not.toContain(': ');
    for (const word of ['Stubstage mock file', 'mock API answers', 'Playwright test', 'QA of a page', 'Stubstage MCP server', 'Use when']) expect(description).toContain(word);
    expect(body.trimStart()).toMatch(/^# .*Stubstage/);
  });

  it('239 AC-6: every skill file is plain Markdown that starts with a title; only SKILL.md has front matter', () => {
    for (const text of bodies) {
      expect(text.trimStart()).toMatch(/^# /);
      expect(text).not.toContain('$ARGUMENTS');
      expect(text).not.toMatch(/!`/);
      expect(prose(text).replace(/`[^`\n]*`/g, '')).not.toMatch(/(^|\s)@\S|\[\[|<\/?[a-z]/im);
      for (const m of text.matchAll(/\]\(([^)]*)\)|^\[[^\]]+\]:\s*(\S+)/gm)) expect(m[1] ?? m[2]).toMatch(/^https:\/\//);
    }
  });

  it('239 AC-1: SKILL.md has the start of the guide and says when to read each other file', () => {
    expect(guide).toContain('The `stubstage` package plays a mock file');
    expect(guide).toContain('npm install --save-dev stubstage @playwright/test\nnpx playwright install chromium\n');
    expect(guide).toMatch(/^Which one\b.*test.*`open`.*MCP.*$/m);
    for (const name of names.filter((n) => n !== 'SKILL.md')) expect(guide, name).toMatch(new RegExp(`^- \`${name.replace('.', '\\.')}\`: .*\\b([Ww]hen|[Bb]efore)\\b`, 'm'));
    expect(fences(guide).map((b) => b.lang)).toEqual(['sh']);
    expect(guide).not.toMatch(/^#+ (QA with|Import|Mock file|match|sequence|Scenes|Log|Gaps|More)\b/m);
  });

  it('#233 AC-18: the skill shows cy.stubstage, its limits and the version, and SKILL.md names the file', () => {
    const cypress = readGuide('cypress.md');
    for (const part of ["import 'stubstage/cypress';", 'cy.stubstage(', '0.5.0 or newer', 'Cypress 16', '## Limits', 'cy.intercept', 'not applied', 'Iframes', '`<head>`']) expect(cypress, part).toContain(part);
    expect(guide).toMatch(/^- `cypress\.md`: /m);
  });

  it('239 AC-4: every skill file named in the text is in the folder', () => {
    // A name after "/" is part of a web address.
    const named = all.flatMap((text) => [...text.matchAll(/(?<![/\w.-])[\w-]+\.md\b/g)].map((m) => m[0]));
    expect(named.length).toBeGreaterThan(0);
    for (const name of named) expect(existsSync(new URL(name, folder)), name).toBe(true);
  });

  it('165 AC-1: has the QA flow for a test, for open and for MCP, and says when to use which', () => {
    expect(guide).toMatch(/^Which one\b.*test.*`open`.*MCP.*$/m);
    const flows = [part(playwright, 'QA with a test'), part(cli, 'QA with `open`'), part(mcp, 'QA flow')];
    for (const flow of flows) for (const step of ['Mock', 'Run', 'Read the log', 'Assert']) expect(flow, step).toMatch(new RegExp(`^\\d\\. ${step}\\b`, 'm'));
    expect(flows[0]).toContain('npx playwright test');
    expect(flows[1]).toContain('--log log.json');
    expect(flows[2]).toContain('`read_log`');
  });

  it('165 AC-2: the MCP part has the setup, the order, the tools, live changes, the log, the version and the fallback', () => {
    for (const agent of ['claude', 'codex']) {
      expect(mcp).toContain(`${agent} mcp add stubstage -- npx stubstage mcp mocks.stubstage.json --name stubstage\n`);
      expect(mcp).toContain(`${agent} mcp add playwright -- npx @playwright/mcp@latest --endpoint stubstage\n`);
    }
    const inSource = [...read('packages/stubstage/src/mcp.ts').matchAll(/\btool\(\s*'([a-z_]+)'/g)].map((m) => m[1]);
    expect(inSource).toHaveLength(8);
    expect([...part(mcp, 'Tools').matchAll(/^\| `([a-z_]+)` \|/gm)].map((m) => m[1])).toEqual(inSource);
    for (const text of [
      '`open_browser` before the first `browser_navigate`',
      'again after `browser_close`',
      'written to the mock file',
      'without a reload',
      'newest first',
      'Only mocked answers have a `status`',
      '`unmatched`',
      'not in the network list of Playwright MCP',
      'needs version 0.3.0 or newer',
      'Unknown command',
      'update the package',
      'MCP tools are not available',
      'a test or the command line',
    ]) expect(mcp, text).toContain(text);
  });

  it('239 AC-2: every .md file of the folder is within its own limit, and SKILL.md has at most 200 lines', () => {
    const inFolder = readdirSync(folder).filter((f) => f.endsWith('.md'));
    expect(inFolder.sort()).toEqual([...names].sort());
    for (const name of names) expect(Buffer.byteLength(readGuide(name)), name).toBeLessThanOrEqual(LIMITS[name]);
    expect(guide.replace(/\n$/, '').split('\n').length).toBeLessThanOrEqual(200);
  });

  it('165 AC-3: names mcp.md and when to read it; mcp.md is at most 5,000 bytes', () => {
    expect(guide).toMatch(/[Rr]ead `mcp\.md`.*\b(before|when)\b/);
    expect(Buffer.byteLength(mcp)).toBeLessThanOrEqual(5_000);
  });

  it('AC-3: every json block is a whole mock file, and there is no other JSON', () => {
    expect(files.length).toBeGreaterThan(0);
    for (const text of all) {
      for (const r of parsed(text)) expect(r.ok, JSON.stringify(r)).toBe(true);
      expect(strayJson(text)).toEqual([]);
      // Every fence is at the start of its line, so none is skipped.
      expect(prose(text)).not.toMatch(/```|~~~\n/);
    }
  });

  it('AC-3: catches unmarked and inline JSON, and finds nothing without blocks', () => {
    expect(strayJson('```\n{ "a": 1 }\n```\n')).toHaveLength(1);
    expect(strayJson('```js\n[1]\n```\n')).toHaveLength(1);
    expect(strayJson('Use `{"mocks": []}` or `"a": 1`.')).toHaveLength(2);
    expect(fences('no blocks')).toEqual([]);
  });

  it('239 AC-5: the examples together show every kind of answer and two scenes', () => {
    const examplesOfAll: MockFile[] = files.flatMap((r) => (r.ok ? [r.file] : []));
    const mocks = examplesOfAll.flatMap((f) => f.mocks);
    const cues = mocks.flatMap((m) => m.sequence?.cues ?? []);
    expect(cues.some((c) => c.type === 'response' && c.json !== undefined)).toBe(true);
    expect(cues.some((c) => c.type === 'response' && c.status >= 500)).toBe(true);
    expect(mocks.some((m) => (m.sequence?.cues.length ?? 0) >= 2)).toBe(true);
    expect(cues.some((c) => c.delay !== undefined)).toBe(true);
    expect(cues.some((c) => c.type === 'fault')).toBe(true);
    expect(examplesOfAll.some((f) => f.scenes.filter((s) => f.mocks.some((m) => m.sceneId === s.id)).length >= 2)).toBe(true);
  });

  it('AC-5: has one full test and the mock file it names (run by check:pack)', () => {
    const { file, mocks, snippets } = examples(readExamples());
    expect(file).toMatch(/\.stubstage\.json$/);
    expect(parseImport(mocks).ok).toBe(true);
    expect(snippets).toHaveLength(1);
    // The test and its mock file are in two files: neither is enough alone.
    expect(() => examples(playwright)).toThrow('no json block');
    expect(() => examples(mockFile)).toThrow('one full ts example');
  });

  // Issue 164 AC-22.
  it('AC-7: names validate, list, import, open and mcp, and no command that does not exist', () => {
    for (const command of ['validate', 'list', 'import', 'open']) expect(cli).toContain(`npx stubstage ${command} `);
    for (const part of ['--log', '--scene', '--headed', '--endpoint', 'Exit codes', '`ok`', '`url`', '`status`', '`scene`', '`endpoint`', '`log`', '`pid`', '`warnings`', 'browser_close']) expect(cli, part).toContain(part);
    expect(cli).toContain('Check a file you wrote or edited with `npx stubstage validate');
    // Issue 163: the MCP server exists now.
    expect(cli).toContain('npx stubstage mcp ');
    for (const text of all) {
      expect(text).not.toMatch(/\bstubstage\s+(run|log)\b/i);
      for (const m of text.matchAll(/\bnpx stubstage (\S+?)(?=[\s`])/g)) expect(['validate', 'list', 'import', 'open', 'mcp', '--help']).toContain(m[1]);
    }
  });

  it('165 AC-4: the MCP part says nothing about HAR or OpenAPI import, and the guide has the rule for writing mocks', () => {
    // Issue 197: the command line has `import`, the MCP server has no such tool.
    expect(mcp).not.toMatch(/OpenAPI|\bimports?\b[^.\n]*\bHAR\b|\bHAR\b[^.\n]*\bimports?\b/i);
    expect(mockFile).toContain('Copy the shape of a real answer you can see');
    expect(mockFile).toContain('one scene for each test case');
  });

  // Issue 164 AC-21.
  it.each([['packages/stubstage/README.md'], ['apps/website/src/content/docs/playwright.mdx']])('%s has a section on the command line', (path) => {
    const section = /^## Command line\n[\s\S]*?(?=^## )/m.exec(read(path))?.[0] ?? '';
    for (const part of ['npx stubstage validate ', 'npx stubstage list ', 'npx stubstage import ', 'npx stubstage open ', '--log', '--scene', '--headed', '--endpoint', 'gives control of the browser', '`browser_close`', 'only in', 'left as it is']) expect(section, part).toContain(part);
    if (path.endsWith('.md')) {
      const lines = fences(section).filter((b) => b.lang === 'json').map((b) => JSON.parse(b.body) as { ok: boolean });
      expect(lines).toHaveLength(5);
      expect(lines.filter((l) => 'added' in l)).toHaveLength(1);
      for (const code of ['BAD_ONLY', 'WRITE_FAILED']) expect(section).toMatch(new RegExp(`^\\| \\d \\|.*\`${code}\``, 'm'));
      for (const code of ['| 0 |', '| 1 |', '| 2 |', '| 3 |']) expect(section).toContain(code);
    } else {
      expect(section).toContain('needs version 0.2.0 or newer');
      expect(section).toContain('https://github.com/pkawula/stubstage/blob/main/packages/stubstage/README.md#command-line');
      expect(fences(section)).toEqual([]);
    }
  });

  it.each<[string, string]>([
    ['--help', HELP.replace(/\s+/g, ' ')],
    ['README.md', part(read('packages/stubstage/README.md'), 'Command line')],
    ['playwright.mdx', part(read('apps/website/src/content/docs/playwright.mdx'), 'Command line')],
    ['record-and-import.mdx', read('apps/website/src/content/docs/record-and-import.mdx').split('### From the command line')[1]?.split('\n## ')[0] ?? ''],
    ['cli.md', cli],
  ])('197 AC-16: %s covers import', (name, text) => {
    for (const has of [/stubstage import /, /--only/, /--on\b(?!ly)/, /\boff\b/, /[Ss]ecrets[^.]* removed/, /[Nn]othing is downloaded/, /only on the (recorded )?site/, /first[^.]* win\b/]) expect(text, String(has)).toMatch(has);
    if (name !== '--help') expect(text).toContain('0.4.0 or newer');
  });

  it.each([['apps/website/src/content/docs/playwright.mdx'], ['packages/stubstage/README.md']])('AC-9: %s links the guide in a section on AI agents', (path) => {
    const text = read(path);
    const section = /^## [^\n]*AI agents[^\n]*\n[\s\S]*?(?=^## |(?![\s\S]))/m.exec(text)?.[0] ?? '';
    const inPackage = 'node_modules/stubstage/skills/stubstage/SKILL.md';
    expect(section).toContain('(https://github.com/pkawula/stubstage/blob/main/packages/stubstage/skills/stubstage/SKILL.md)');
    expect(section).toContain(inPackage);
    // Issue 165 AC-7: the `skills` CLI instead of a link by hand.
    const blocks = fences(section);
    const commands = blocks.find((b) => b.lang === 'sh')?.body ?? '';
    expect(commands).toMatch(/^npx skills sync\b/m);
    expect(commands).toMatch(/^npx skills add pkawula\/stubstage\b/m);
    for (const word of ['recommended', 'installed version', '`main`', 'ahead of npm']) expect(section, word).toContain(word);
    expect(section).not.toMatch(/ln -s|symlink/);
    expect(section).toContain('AGENTS.md');
    const line = blocks.find((b) => b.lang === 'md')?.body.trim() ?? '';
    expect(line).toBe(`To mock API answers in Playwright tests with Stubstage, read \`${inPackage}\` first.`);
    expect(section.split('\n').length).toBeLessThanOrEqual(20);
    expect(blocks.map((b) => b.lang)).toEqual(['sh', 'md']);
  });

  it('239 AC-8: the path to SKILL.md in the README and the docs leads to the guide', () => {
    const inPackage = `node_modules/stubstage/${SKILL_DIR}/SKILL.md`;
    for (const path of ['apps/website/src/content/docs/playwright.mdx', 'packages/stubstage/README.md']) expect(read(path), path).toContain(`read \`${inPackage}\` first.`);
    expect(existsSync(new URL('SKILL.md', folder))).toBe(true);
  });

  it('165 AC-7: the README says which version has mcp', () => {
    const readme = read('packages/stubstage/README.md');
    expect(readme).toContain('`mcp` needs version 0.3.0 or newer.');
    expect(readme).not.toContain('not in version 0.1.0');
  });
});
