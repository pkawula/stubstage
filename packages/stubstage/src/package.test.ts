import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Issue 161 AC-20, issue 194 AC-1 and AC-12.
const root = fileURLToPath(new URL('../../../', import.meta.url));
const json = (p: string) => JSON.parse(readFileSync(root + p, 'utf8')) as { name: string; private?: boolean; scripts?: Record<string, string> };
const workspaces = ['apps', 'packages'].flatMap((d) => readdirSync(root + d).filter((n) => existsSync(`${root}${d}/${n}/package.json`)).map((n) => `${d}/${n}/package.json`));

describe('package names', () => {
  it('the package is stubstage; the root is @stubstage/root; no other has the name', () => {
    expect(json('packages/stubstage/package.json')).toMatchObject({ name: 'stubstage' });
    expect(json('package.json')).toMatchObject({ name: '@stubstage/root', private: true });
    expect(workspaces.filter((p) => json(p).name === 'stubstage')).toEqual(['packages/stubstage/package.json']);
  });
  it('AC-1: the package is ready for npm', () => {
    const pkg = json('packages/stubstage/package.json');
    expect(pkg).toMatchObject({
      version: expect.stringMatching(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/),
      license: 'AGPL-3.0-only',
      repository: { type: 'git', url: 'git+https://github.com/pkawula/stubstage.git', directory: 'packages/stubstage' },
      homepage: 'https://stubstage.com/docs/playwright',
      bugs: 'https://github.com/pkawula/stubstage/issues',
      publishConfig: { access: 'public' },
    });
    expect(pkg).not.toHaveProperty('private');
  });
  it('AC-12: no script publishes, no workflow publishes directly, and only release-npm.yml stages', () => {
    for (const p of ['package.json', ...workspaces]) expect(Object.values(json(p).scripts ?? {}).join('\n'), p).not.toMatch(/\bpublish\b/);
    const staging = readdirSync(`${root}.github/workflows`).filter((f) => {
      const text = readFileSync(`${root}.github/workflows/${f}`, 'utf8');
      expect(text.replaceAll('npm stage publish', ''), f).not.toMatch(/\b(npm|pnpm)\b.*\bpublish\b/);
      return text.includes('npm stage publish');
    });
    expect(staging).toEqual(['release-npm.yml']);
  });
});
