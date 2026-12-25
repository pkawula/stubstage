import { readFileSync } from 'node:fs';
import { parseImport, type MockFile } from '@stubstage/core/format';
import { describe, expect, it } from 'vitest';
import { examples, fences, prose, readGuide } from '../scripts/guide.mjs';

// Issue 196: the agent guide that ships in the package.
const root = new URL('../../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');
const guide = readGuide();
const front = /^---\n([\s\S]*?)\n---\n/.exec(guide);
const body = guide.slice(front?.[0].length ?? 0);

/** Code that looks like JSON but is not in a `json` block. */
function strayJson(text: string): string[] {
  const blocks = fences(text).filter((b) => b.lang !== 'json' && /^[{[]/.test(b.body.trim()));
  const inline = [...prose(text).matchAll(/`+([^`\n]+)`+/g)].map((m) => m[1]!.trim()).filter((c) => /^[{[]/.test(c) || /^"[^"]+"\s*:/.test(c));
  return [...blocks.map((b) => b.body.slice(0, 40)), ...inline];
}

const files = fences(guide)
  .filter((b) => b.lang === 'json')
  .map((b) => parseImport(b.body));

describe('agent guide', () => {
  it('AC-1: front matter has only name and description; the body is plain Markdown that stands alone', () => {
    const fields = Object.fromEntries(front![1]!.split('\n').map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trim()]));
    expect(Object.keys(fields)).toEqual(['name', 'description']);
    expect(fields['name']).toBe('stubstage');
    const description = fields['description']!;
    expect(description.length).toBeLessThanOrEqual(1024);
    // Plain YAML scalar: a ": " would break it.
    expect(description).not.toContain(': ');
    for (const word of ['Stubstage mock file', 'mock API answers', 'Playwright test', 'Use when']) expect(description).toContain(word);
    expect(body.trimStart()).toMatch(/^# .*Stubstage/);
    expect(body).not.toContain('$ARGUMENTS');
    expect(body).not.toMatch(/!`/);
    expect(prose(body).replace(/`[^`\n]*`/g, '')).not.toMatch(/(^|\s)@\S|\[\[|<\/?[a-z]/im);
    for (const m of body.matchAll(/\]\(([^)]*)\)|^\[[^\]]+\]:\s*(\S+)/gm)) expect(m[1] ?? m[2]).toMatch(/^https:\/\//);
  });

  it('AC-2: at most 200 lines and 10,000 bytes', () => {
    expect(guide.replace(/\n$/, '').split('\n').length).toBeLessThanOrEqual(200);
    expect(Buffer.byteLength(guide)).toBeLessThanOrEqual(10_000);
  });

  it('AC-3: every json block is a whole mock file, and there is no other JSON', () => {
    expect(files.length).toBeGreaterThan(0);
    for (const r of files) expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(strayJson(guide)).toEqual([]);
    // Every fence is at the start of its line, so none is skipped.
    expect(prose(guide)).not.toMatch(/```|~~~\n/);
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
  it('AC-7: names validate, list, open and mcp, and no command that does not exist', () => {
    for (const command of ['validate', 'list', 'open']) expect(guide).toContain(`npx stubstage ${command} `);
    for (const part of ['--log', '--scene', '--headed', '--endpoint', 'Exit codes', '`ok`', '`url`', '`status`', '`scene`', '`endpoint`', '`log`', '`pid`', '`warnings`', 'browser_close']) expect(guide, part).toContain(part);
    expect(guide).toContain('Check a file you wrote or edited with `npx stubstage validate');
    // Issue 163: the MCP server exists now.
    expect(guide).toContain('npx stubstage mcp ');
    expect(guide).not.toMatch(/\bstubstage\s+(run|log)\b/i);
  });

  // Issue 164 AC-21.
  it.each([['packages/stubstage/README.md'], ['apps/website/src/content/docs/playwright.mdx']])('%s has a section on the command line', (path) => {
    const section = /^## Command line\n[\s\S]*?(?=^## )/m.exec(read(path))?.[0] ?? '';
    for (const part of ['npx stubstage validate ', 'npx stubstage list ', 'npx stubstage open ', '--log', '--scene', '--headed', '--endpoint', 'gives control of the browser', '`browser_close`', 'only in', 'left as it is']) expect(section, part).toContain(part);
    if (path.endsWith('.md')) {
      const lines = fences(section).filter((b) => b.lang === 'json').map((b) => JSON.parse(b.body) as { ok: boolean });
      expect(lines).toHaveLength(4);
      for (const code of ['| 0 |', '| 1 |', '| 2 |', '| 3 |']) expect(section).toContain(code);
    } else {
      expect(section).toContain('needs version 0.2.0 or newer');
      expect(section).toContain('https://github.com/pkawula/stubstage/blob/main/packages/stubstage/README.md#command-line');
      expect(fences(section)).toEqual([]);
    }
  });

  it.each([['apps/website/src/content/docs/playwright.mdx'], ['packages/stubstage/README.md']])('AC-9: %s links the guide in a section on AI agents', (path) => {
    const text = read(path);
    const section = /^## [^\n]*AI agents[^\n]*\n[\s\S]*?(?=^## |(?![\s\S]))/m.exec(text)?.[0] ?? '';
    const inPackage = 'node_modules/stubstage/skills/stubstage/SKILL.md';
    expect(section).toContain('(https://github.com/pkawula/stubstage/blob/main/packages/stubstage/skills/stubstage/SKILL.md)');
    expect(section).toContain(inPackage);
    expect(section).toContain('mkdir -p .claude/skills && ln -s ../../node_modules/stubstage/skills/stubstage .claude/skills/stubstage\n');
    const blocks = fences(section);
    expect(section).toContain('AGENTS.md');
    const line = blocks.find((b) => b.lang === 'md')?.body.trim() ?? '';
    expect(line.split('\n')).toHaveLength(1);
    expect(line).toContain(inPackage);
    expect(section).toContain('Windows');
    expect(section.split('\n').length).toBeLessThanOrEqual(20);
    expect(blocks.map((b) => b.lang)).toEqual(['sh', 'md']);
  });
});
