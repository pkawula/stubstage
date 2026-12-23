import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// AC-20.
const root = fileURLToPath(new URL('../../../', import.meta.url));
const json = (p: string) => JSON.parse(readFileSync(root + p, 'utf8')) as { name: string; private?: boolean; scripts?: Record<string, string> };
const workspaces = ['apps', 'packages'].flatMap((d) => readdirSync(root + d).filter((n) => existsSync(`${root}${d}/${n}/package.json`)).map((n) => `${d}/${n}/package.json`));

describe('package names', () => {
  it('the package is stubstage and private; the root is @stubstage/root; no other has the name', () => {
    expect(json('packages/stubstage/package.json')).toMatchObject({ name: 'stubstage', private: true });
    expect(json('package.json')).toMatchObject({ name: '@stubstage/root', private: true });
    expect(workspaces.filter((p) => json(p).name === 'stubstage')).toEqual(['packages/stubstage/package.json']);
  });
  it('adds no LICENSE, publish script or publish workflow', () => {
    for (const dir of ['', 'packages/stubstage/']) expect(existsSync(`${root}${dir}LICENSE`)).toBe(false);
    for (const p of ['package.json', ...workspaces]) expect(Object.values(json(p).scripts ?? {}).join('\n'), p).not.toMatch(/\bpublish\b/);
    for (const f of readdirSync(`${root}.github/workflows`)) expect(readFileSync(`${root}.github/workflows/${f}`, 'utf8'), f).not.toMatch(/(npm|pnpm) publish/);
  });
});
