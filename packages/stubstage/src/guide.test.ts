import { readFileSync } from 'node:fs';
import { parseImport, type MockFile } from '@stubstage/core/format';
import { describe, expect, it } from 'vitest';
import { examples, fences, prose, readGuide, readMcpGuide } from '../scripts/guide.mjs';
import { HELP } from './commands';

// Issue 196: the agent guide that ships in the package.
const root = new URL('../../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');
const guide = readGuide();
const mcp = readMcpGuide();
const both = [guide, mcp];
const front = /^---\n([\s\S]*?)\n---\n/.exec(guide);
const body = guide.slice(front?.[0].length ?? 0);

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
const files = parsed(guide);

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
    expect(body).not.toContain('$ARGUMENTS');
    expect(body).not.toMatch(/!`/);
    expect(prose(body).replace(/`[^`\n]*`/g, '')).not.toMatch(/(^|\s)@\S|\[\[|<\/?[a-z]/im);
    for (const m of body.matchAll(/\]\(([^)]*)\)|^\[[^\]]+\]:\s*(\S+)/gm)) expect(m[1] ?? m[2]).toMatch(/^https:\/\//);
  });

  it('165 AC-1: has the QA flow for a test, for open and for MCP, and says when to use which', () => {
    expect(guide).toMatch(/^Which one\b.*test.*`open`.*MCP.*$/m);
    const flows = [part(guide, 'QA with a test'), part(guide, 'QA with `open`'), part(mcp, 'QA flow')];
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

  it('AC-2: at most 200 lines and 10,000 bytes', () => {
    expect(guide.replace(/\n$/, '').split('\n').length).toBeLessThanOrEqual(200);
    expect(Buffer.byteLength(guide)).toBeLessThanOrEqual(10_000);
  });

  it('165 AC-3: names mcp.md and when to read it; mcp.md is at most 5,000 bytes', () => {
    expect(guide).toMatch(/[Rr]ead `mcp\.md`.*\b(before|when)\b/);
    expect(Buffer.byteLength(mcp)).toBeLessThanOrEqual(5_000);
  });

  it('AC-3: every json block is a whole mock file, and there is no other JSON', () => {
    expect(files.length).toBeGreaterThan(0);
    for (const text of both) {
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

  it('AC-4: the examples together show every kind of answer and two scenes', () => {
    const all: MockFile[] = files.flatMap((r) => (r.ok ? [r.file] : []));
    const mocks = all.flatMap((f) => f.mocks);
    const cues = mocks.flatMap((m) => m.sequence?.cues ?? []);
    expect(cues.some((c) => c.type === 'response' && c.json !== undefined)).toBe(true);
    expect(cues.some((c) => c.type === 'response' && c.status >= 500)).toBe(true);
    expect(mocks.some((m) => (m.sequence?.cues.length ?? 0) >= 2)).toBe(true);
    expect(cues.some((c) => c.delay !== undefined)).toBe(true);
    expect(cues.some((c) => c.type === 'fault')).toBe(true);
    expect(all.some((f) => f.scenes.filter((s) => f.mocks.some((m) => m.sceneId === s.id)).length >= 2)).toBe(true);
  });

  it('AC-5: has one full test and the mock file it names (run by check:pack)', () => {
    const { file, mocks } = examples(guide);
    expect(file).toMatch(/\.stubstage\.json$/);
    expect(parseImport(mocks).ok).toBe(true);
  });

  // Issue 164 AC-22.
  it('AC-7: names validate, list, import, open and mcp, and no command that does not exist', () => {
    for (const command of ['validate', 'list', 'import', 'open']) expect(guide).toContain(`npx stubstage ${command} `);
    for (const part of ['--log', '--scene', '--headed', '--endpoint', 'Exit codes', '`ok`', '`url`', '`status`', '`scene`', '`endpoint`', '`log`', '`pid`', '`warnings`', 'browser_close']) expect(guide, part).toContain(part);
    expect(guide).toContain('Check a file you wrote or edited with `npx stubstage validate');
    // Issue 163: the MCP server exists now.
    expect(guide).toContain('npx stubstage mcp ');
    for (const text of both) {
      expect(text).not.toMatch(/\bstubstage\s+(run|log)\b/i);
      for (const m of text.matchAll(/\bnpx stubstage (\S+?)(?=[\s`])/g)) expect(['validate', 'list', 'import', 'open', 'mcp', '--help']).toContain(m[1]);
    }
  });

  it('165 AC-4: the MCP part says nothing about HAR or OpenAPI import, and the guide has the rule for writing mocks', () => {
    // Issue 197: the command line has `import`, the MCP server has no such tool.
    expect(mcp).not.toMatch(/OpenAPI|\bimports?\b[^.\n]*\bHAR\b|\bHAR\b[^.\n]*\bimports?\b/i);
    expect(guide).toContain('Copy the shape of a real answer you can see');
    expect(guide).toContain('one scene for each test case');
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
    ['SKILL.md', guide],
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

  it('165 AC-7: the README says which version has mcp', () => {
    const readme = read('packages/stubstage/README.md');
    expect(readme).toContain('`mcp` needs version 0.3.0 or newer.');
    expect(readme).not.toContain('not in version 0.1.0');
  });
});
