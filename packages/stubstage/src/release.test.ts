import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseNotices } from '../../../apps/extension/scripts/notices.mjs';
import { bundle, packageNotices } from '../scripts/bundle.mjs';
import { checkInMain, checkRelease, checkVersion, isOnNpm } from '../scripts/check-release.mjs';
import { notes, readTitle, titlesSinceLastRelease } from '../scripts/release-notes.mjs';

// Issue 194: the release checks, the release notes and the third-party notices.
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd, stdio: 'pipe' });

describe('check-release', () => {
  it('AC-8: accepts a plain version', () => {
    expect(() => checkVersion('0.2.0')).not.toThrow();
  });
  it.each(['0.2', '0.2.0-beta.1', '0.2.0+1', '00.2.0', 'v0.2.0', '0.2.0\n', ''])('AC-8: refuses version %j and names it', (version) => {
    expect(() => checkVersion(version)).toThrow(`package version "${version}"`);
  });
  it('AC-8: the script itself never releases outside the workflow, and tells the workflow so', () => {
    const script = fileURLToPath(new URL('../scripts/check-release.mjs', import.meta.url));
    const dir = mkdtempSync(join(tmpdir(), 'stubstage-output-'));
    try {
      execFileSync('node', [script], { stdio: 'pipe', env: { ...process.env, GITHUB_REF: 'refs/heads/other', GITHUB_OUTPUT: join(dir, 'out') } });
      expect(readFileSync(join(dir, 'out'), 'utf8')).toMatch(/^release=false\ntag=npm-v\d+\.\d+\.\d+\n$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('AC-9: releases only a commit of main, with a version that is not on npm and has no tag', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'stubstage-main-'));
    const release = (status: number, ref = 'refs/heads/main') => checkRelease({ version: '0.2.0', ref, cwd: dir, get: async () => new Response(null, { status }) });
    try {
      git(dir, 'init', '-q');
      git(dir, 'commit', '-q', '--allow-empty', '-m', 'one');
      expect(() => checkInMain(dir)).toThrow('cannot tell');
      git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
      expect(await release(404)).toMatchObject({ release: true, tag: 'npm-v0.2.0' });
      expect(await release(200)).toMatchObject({ release: false, why: expect.stringContaining('already on npm') });
      await expect(release(500)).rejects.toThrow('answered 500');
      for (const ref of ['refs/heads/other', 'refs/tags/npm-v0.2.0', '']) expect(await release(404, ref), ref).toMatchObject({ release: false });
      git(dir, 'commit', '-q', '--allow-empty', '-m', 'two');
      await expect(release(404)).rejects.toThrow('the commit is not in main');
      git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
      git(dir, 'tag', 'npm-v0.2.0', 'HEAD~1');
      expect(await release(404)).toMatchObject({ release: false, why: expect.stringContaining('staged before') });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('AC-9: goes on only when the registry gives a clear answer', async () => {
    const answer = (status: number) => async (url: unknown) => {
      expect(url).toBe('https://registry.npmjs.org/stubstage/0.2.0');
      return new Response(null, { status });
    };
    expect(await isOnNpm('0.2.0', answer(404))).toBe(false);
    expect(await isOnNpm('0.2.0', answer(200))).toBe(true);
    for (const status of [401, 429, 500, 503]) await expect(isOnNpm('0.2.0', answer(status))).rejects.toThrow(`answered ${status}`);
    await expect(isOnNpm('0.2.0', () => Promise.reject(new Error('offline')))).rejects.toThrow('cannot reach the npm registry: offline');
  });
});

describe('release notes', () => {
  it('sorts the changes into sections and leaves out what users do not see', () => {
    const text = notes('0.3.0', ['fix(core,headless): skip bad mocks (#1)', 'feat(headless): an MCP server (#2)', 'feat(headless)!: a new option name', 'docs(headless): guide', 'chore(release): x', 'feat(website,extension): donation links', 'fix(extension): popup', 'Merge main into batch']);
    expect(text).toContain('## Breaking changes\n\n- A new option name\n\n## New\n\n- An MCP server (#2)\n\n## Fixed\n\n- Skip bad mocks (#1)\n\n## Install');
    expect(text).toContain('npm install --save-dev stubstage@0.3.0 @playwright/test');
    for (const part of ['guide', 'donation', 'popup', 'Merge', 'undefined']) expect(text).not.toContain(part);
  });
  it('says so when nothing changed for users', () => {
    expect(notes('0.3.0', ['chore(release): x'])).toMatch(/^No changes for users of the package\.\n/);
  });
  it('a name in a title notifies nobody', () => {
    expect(readTitle('fix: work with @playwright/test')?.text).toBe('Work with @\u200bplaywright/test');
  });
  it('reads the commits since the newest release, of the package and core only', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stubstage-notes-'));
    const commit = (file: string, title: string) => {
      mkdirSync(join(dir, file, '..'), { recursive: true });
      writeFileSync(join(dir, file), title);
      git(dir, 'add', '.');
      git(dir, 'commit', '-q', '-m', title);
    };
    try {
      git(dir, 'init', '-q');
      commit('packages/stubstage/a', 'feat: old');
      expect(() => titlesSinceLastRelease(dir)).toThrow('no npm-v* tag');
      git(dir, 'tag', 'npm-v0.9.0');
      commit('packages/stubstage/a', 'feat: older');
      git(dir, 'tag', 'npm-v0.10.0');
      git(dir, 'tag', 'v9.0.0');
      commit('packages/stubstage/a', 'feat: one');
      commit('apps/website/a', 'feat: site');
      commit('packages/core/a', 'fix: two');
      expect(titlesSinceLastRelease(dir)).toEqual(['feat: one', 'fix: two']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** Everything bundled: the MCP SDK and what it needs came with issue 163, `yaml` (OpenAPI files) with issue 197. */
const BUNDLED = ['@modelcontextprotocol/sdk', 'ajv', 'ajv-formats', 'esbuild', 'fast-deep-equal', 'fast-uri', 'json-schema-traverse', 're2js', 'valibot', 'yaml', 'zod', 'zod-to-json-schema'];

describe('third-party notices (AC-3)', () => {
  const out = mkdtempSync(join(tmpdir(), 'stubstage-bundle-'));
  let ids: Set<string>;
  beforeAll(async () => {
    ids = await bundle(out);
  });
  afterAll(() => rmSync(out, { recursive: true, force: true }));

  it('lists the bundled packages with their licence texts', () => {
    const entries = parseNotices(packageNotices(ids));
    expect(entries.map((e) => e.name)).toEqual(BUNDLED);
    // The second wording is that of ISC.
    for (const e of entries) expect(e.text, e.name).toMatch(/permission is hereby granted|redistribution and use|permission to use, copy, modify/i);
  });
  it('fails, naming the package, when the list differs', () => {
    expect(() => packageNotices(ids, BUNDLED.filter((n) => n !== 'valibot'))).toThrow('add: valibot');
    expect(() => packageNotices(ids, [...BUNDLED, 'left-pad'])).toThrow('remove: left-pad');
  });
  it('fails, naming the package, when a licence text is missing', () => {
    // This one ships no licence file.
    const bare = fileURLToPath(new URL('../../core/node_modules/@cfworker/json-schema/package.json', import.meta.url));
    const { name } = JSON.parse(readFileSync(bare, 'utf8')) as { name: string };
    expect(() => packageNotices(new Set([...ids, bare]), [...BUNDLED, name])).toThrow(`${name}@4.1.7: no licence file`);
  });
});
