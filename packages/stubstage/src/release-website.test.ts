import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkTagRelease } from '../scripts/check-release.mjs';
import { PRODUCTS } from '../scripts/products.mjs';
import { notes, titlesSinceLastRelease } from '../scripts/release-notes.mjs';

// Issue 217: versions and GitHub releases for the website.
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd, stdio: 'pipe' });
const product = PRODUCTS.website;

describe('website release check', () => {
  let dir: string;
  const check = (version = '0.1.0', ref = 'refs/heads/main') => checkTagRelease({ version, ref, cwd: dir, product });
  const commit = (title: string) => {
    git(dir, 'commit', '-q', '--allow-empty', '-m', title);
    git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  };
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'stubstage-web-'));
    git(dir, 'init', '-q');
    commit('one');
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('AC-10: a version in main without a tag is released as website-vX.Y.Z', () => {
    git(dir, 'tag', 'v0.1.0');
    git(dir, 'tag', 'npm-v0.1.0');
    expect(check()).toMatchObject({ release: true, tag: 'website-v0.1.0' });
  });
  it('AC-11: a tag on this commit, lightweight or annotated, lets the run finish the release', () => {
    git(dir, 'tag', 'website-v0.2.0');
    git(dir, 'tag', '-a', 'website-v0.3.0', '-m', 'x');
    for (const version of ['0.2.0', '0.3.0']) expect(check(version)).toMatchObject({ release: true, why: expect.stringContaining('on this commit') });
  });
  it('AC-4: a tag on another commit releases nothing, and it says why', () => {
    git(dir, 'tag', 'website-v0.4.0');
    commit('two');
    expect(check('0.4.0')).toMatchObject({ release: false, why: expect.stringContaining('the tag website-v0.4.0 exists') });
  });
  it('AC-2: another ref is checks only', () => {
    for (const ref of ['refs/heads/other', 'refs/tags/website-v0.1.0', '']) expect(check('0.5.0', ref), ref).toMatchObject({ release: false, why: expect.stringContaining('checks only') });
  });
  it('AC-3: fails in main on a version that is not plain X.Y.Z, or a commit that is not in origin/main', () => {
    expect(() => check('0.5.0-beta.1')).toThrow('package version "0.5.0-beta.1"');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'not pushed');
    expect(() => check('0.5.0')).toThrow('the commit is not in main');
  });
  it('AC-2: the script reads the website version and writes the outputs', () => {
    const script = fileURLToPath(new URL('../scripts/check-release.mjs', import.meta.url));
    const out = join(dir, 'out');
    const run = spawnSync('node', [script, 'website'], { encoding: 'utf8', env: { ...process.env, GITHUB_REF: 'refs/heads/other', GITHUB_OUTPUT: out } });
    const { version } = JSON.parse(readFileSync(new URL('../../../apps/website/package.json', import.meta.url), 'utf8')) as { version: string };
    expect(run.status).toBe(0);
    expect(readFileSync(out, 'utf8')).toBe(`release=false\ntag=website-v${version}\n`);
  });
});

describe('website release notes', () => {
  const titles = (run: (commit: (file: string, title: string) => void, dir: string) => void) => {
    const dir = mkdtempSync(join(tmpdir(), 'stubstage-web-notes-'));
    const commit = (file: string, title: string) => {
      mkdirSync(join(dir, file, '..'), { recursive: true });
      writeFileSync(join(dir, file), title);
      git(dir, 'add', '.');
      git(dir, 'commit', '-q', '-m', title);
    };
    try {
      git(dir, 'init', '-q');
      run(commit, dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('AC-13: reads the commits since the highest earlier website-v tag of HEAD, of the website, core and brand only', () => {
    titles((commit, dir) => {
      commit('apps/website/a', 'feat: old');
      git(dir, 'tag', 'website-v0.9.0');
      commit('apps/website/a', 'feat: older');
      git(dir, 'tag', 'website-v0.10.0');
      git(dir, 'checkout', '-q', '-b', 'side');
      commit('apps/website/side', 'feat: side');
      git(dir, 'tag', 'website-v1.0.0');
      git(dir, 'checkout', '-q', '-');
      commit('apps/website/a', 'feat: one');
      git(dir, 'tag', 'npm-v9.0.0');
      git(dir, 'tag', 'v9.0.0');
      commit('apps/extension/a', 'feat: extension');
      commit('packages/stubstage/a', 'feat: package');
      commit('packages/core/a', 'fix: two');
      commit('brand/a', 'perf: three');
      const wanted = ['feat: one', 'fix: two', 'perf: three'];
      expect(titlesSinceLastRelease(dir, product, '0.11.0')).toEqual(wanted);
      // AC-11: a re-run after the tag was made does not start from that tag.
      git(dir, 'tag', 'website-v0.11.0');
      expect(titlesSinceLastRelease(dir, product, '0.11.0')).toEqual(wanted);
    });
  });
  it('AC-16: without an earlier tag says it is the first versioned release and lists no commits', () => {
    titles((commit, dir) => {
      commit('apps/website/a', 'feat: old');
      for (const own of [false, true]) {
        if (own) git(dir, 'tag', 'website-v0.1.0');
        const found = titlesSinceLastRelease(dir, product, '0.1.0');
        expect(notes('0.1.0', found, product)).toBe('This is the first versioned release of the website.\n\n[stubstage.com](https://stubstage.com)\n');
      }
    });
  });
  it('AC-13, AC-14: same sections as npm; leaves out titles for npm or the extension only', () => {
    const text = notes('0.2.0', ['feat(headless): an MCP server', 'fix(extension): popup', 'fix(headless,extension): both', 'feat(website): a page', 'fix(core): skip bad mocks', 'fix: work with @playwright/test', 'feat(website,extension)!: new links', 'perf(website): faster', 'docs(website): x'], product);
    expect(text).toBe('## Breaking changes\n\n- New links\n\n## New\n\n- A page\n\n## Fixed\n\n- Skip bad mocks\n- Work with @\u200bplaywright/test\n\n## Faster\n\n- Faster\n\n[stubstage.com](https://stubstage.com)\n');
  });
  it('AC-15: says so when nothing changed for visitors', () => {
    expect(notes('0.2.0', ['chore(release): x'], product)).toBe('No changes for visitors.\n\n[stubstage.com](https://stubstage.com)\n');
  });
  it('AC-17: npm and the extension still fail without an earlier tag', () => {
    titles((commit, dir) => {
      commit('packages/core/a', 'feat: old');
      expect(() => titlesSinceLastRelease(dir, PRODUCTS.npm, '1.0.0')).toThrow('no npm-v* tag');
      expect(() => titlesSinceLastRelease(dir, PRODUCTS.extension, '1.0.0')).toThrow('no v* tag');
    });
  });
});
