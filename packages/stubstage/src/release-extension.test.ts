import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkTagRelease } from '../scripts/check-release.mjs';
import { PRODUCTS } from '../scripts/products.mjs';
import { notes, titlesSinceLastRelease } from '../scripts/release-notes.mjs';

// Issue 216: GitHub releases for the extension.
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd, stdio: 'pipe' });
const product = PRODUCTS.extension;

describe('extension release check', () => {
  let dir: string;
  const check = (version = '0.0.6', ref = 'refs/heads/main') => checkTagRelease({ version, ref, cwd: dir, product });
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'stubstage-ext-'));
    git(dir, 'init', '-q');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'one');
    git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('AC-1: a version in main without a tag is released as vX.Y.Z', () => {
    expect(check()).toMatchObject({ release: true, tag: 'v0.0.6' });
  });
  it('AC-2: npm-v and website-v tags of that version do not count', () => {
    git(dir, 'tag', 'npm-v0.0.6');
    git(dir, 'tag', 'website-v0.0.6');
    expect(check()).toMatchObject({ release: true });
  });
  it('AC-2: a version with a tag, on any commit, is not released, and it says why', () => {
    git(dir, 'tag', 'v0.0.7');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'two');
    git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    expect(check('0.0.7')).toMatchObject({ release: false, tag: 'v0.0.7', why: expect.stringContaining('the tag v0.0.7 exists') });
  });
  it('AC-3: another ref is checks only', () => {
    for (const ref of ['refs/heads/other', 'refs/tags/v0.0.6', '']) expect(check('0.0.6', ref), ref).toMatchObject({ release: false, why: expect.stringContaining('checks only') });
  });
  it('AC-3: fails in main on a version that is not plain X.Y.Z', () => {
    expect(() => check('0.0.6-beta.1')).toThrow('package version "0.0.6-beta.1"');
  });
  it('AC-3: fails in main on a commit that is not in origin/main', () => {
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'not pushed');
    expect(() => check()).toThrow('the commit is not in main');
  });
  it('AC-1, AC-2: the script reads the extension version and writes the outputs, exit 0', () => {
    const script = fileURLToPath(new URL('../scripts/check-release.mjs', import.meta.url));
    const out = join(dir, 'out');
    const run = spawnSync('node', [script, 'extension'], { encoding: 'utf8', env: { ...process.env, GITHUB_REF: 'refs/heads/other', GITHUB_OUTPUT: out } });
    const { version } = JSON.parse(readFileSync(new URL('../../../apps/extension/package.json', import.meta.url), 'utf8')) as { version: string };
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('checks only');
    expect(readFileSync(out, 'utf8')).toBe(`release=false\ntag=v${version}\n`);
  });
  it('an unknown product fails', () => {
    const script = fileURLToPath(new URL('../scripts/check-release.mjs', import.meta.url));
    const run = spawnSync('node', [script, 'nothing'], { encoding: 'utf8' });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('unknown product "nothing"');
  });
});

describe('extension release notes', () => {
  it('AC-10: leaves out titles for npm or the website only; sections and names as for npm', () => {
    const text = notes('0.0.6', ['feat(headless): an MCP server', 'feat(website): a page', 'fix(headless,website): both', 'feat(website,extension): donation links', 'fix(core): skip bad mocks', 'fix: work with @playwright/test', 'feat(extension)!: new format', 'perf(extension): faster', 'chore(extension): x'], product);
    expect(text).toContain('## Breaking changes\n\n- New format\n\n## New\n\n- Donation links\n\n## Fixed\n\n- Skip bad mocks\n- Work with @\u200bplaywright/test\n\n## Faster\n\n- Faster\n\n');
    for (const part of ['MCP', 'A page', 'Both', 'chore']) expect(text).not.toContain(part);
  });
  it('AC-11: no npm install text, a link to the install page', () => {
    const text = notes('0.0.6', ['fix: popup'], product);
    expect(text).toContain('https://stubstage.com/install');
    for (const part of ['npm', 'bash', 'playwright']) expect(text).not.toContain(part);
  });
  it('AC-11: says so when nothing changed for users', () => {
    expect(notes('0.0.6', ['chore(release): x'], product)).toMatch(/^No changes for users of the extension\.\n/);
  });
  it('AC-10, AC-11: reads the commits since the newest v tag of HEAD, of the extension and core only', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stubstage-ext-notes-'));
    const commit = (file: string, title: string) => {
      mkdirSync(join(dir, file, '..'), { recursive: true });
      writeFileSync(join(dir, file), title);
      git(dir, 'add', '.');
      git(dir, 'commit', '-q', '-m', title);
    };
    try {
      git(dir, 'init', '-q');
      commit('apps/extension/a', 'feat: old');
      git(dir, 'tag', 'npm-v9.0.0');
      git(dir, 'tag', 'website-v9.0.0');
      expect(() => titlesSinceLastRelease(dir, product)).toThrow('no v* tag');
      git(dir, 'tag', 'v0.0.9');
      commit('apps/extension/a', 'feat: older');
      git(dir, 'tag', 'v0.0.10');
      git(dir, 'tag', 'vnext');
      // A newer version that HEAD does not have.
      git(dir, 'checkout', '-q', '-b', 'side');
      commit('apps/extension/side', 'feat: side');
      git(dir, 'tag', 'v1.0.0');
      git(dir, 'checkout', '-q', '-');
      commit('apps/extension/a', 'feat: one');
      git(dir, 'tag', 'npm-v9.1.0');
      git(dir, 'tag', 'website-v9.1.0');
      commit('apps/website/a', 'feat: site');
      commit('packages/stubstage/a', 'feat: package');
      commit('packages/core/a', 'fix: two');
      expect(titlesSinceLastRelease(dir, product)).toEqual(['feat: one', 'fix: two']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
