import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseNotices } from '../../../apps/extension/scripts/notices.mjs';
import { bundle, packageNotices } from '../scripts/bundle.mjs';
import { checkInMain, checkNotOnNpm, checkRelease, checkVersion } from '../scripts/check-release.mjs';

// Issue 194: the release checks and the third-party notices.
describe('check-release', () => {
  it('AC-8: accepts the tag of the package version', () => {
    expect(() => checkVersion('npm-v0.2.0', '0.2.0')).not.toThrow();
  });
  it.each([
    ['npm-v0.2.1', '0.2.0'],
    ['npm-v0.2', '0.2.0'],
    ['npm-v0.2.0-beta.1', '0.2.0'],
    ['npm-v0.2.0-beta.1', '0.2.0-beta.1'],
    ['npm-v0.2.0+1', '0.2.0+1'],
    ['npm-v00.2.0', '00.2.0'],
    ['v0.2.0', '0.2.0'],
    ['npm-v0.2.0\n', '0.2.0'],
    ['', '0.2.0'],
  ])('AC-8: refuses tag %j with version %j and names both', (tag, version) => {
    expect(() => checkVersion(tag, version)).toThrow(`tag "${tag}"`);
    expect(() => checkVersion(tag, version)).toThrow(`package version "${version}"`);
  });
  it('AC-8: the script itself fails', () => {
    const script = fileURLToPath(new URL('../scripts/check-release.mjs', import.meta.url));
    expect(() => execFileSync('node', [script, 'npm-v99.0.0'], { stdio: 'pipe' })).toThrow('tag "npm-v99.0.0" does not match');
  });

  it('AC-9: refuses a commit that is not in main, and a repo where it cannot tell; a release runs every check', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'stubstage-main-'));
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, stdio: 'pipe' });
    const release = (status: number) => checkRelease('npm-v0.2.0', { version: '0.2.0', cwd: dir, get: async () => new Response(null, { status }) });
    try {
      git('init', '-q');
      git('commit', '-q', '--allow-empty', '-m', 'one');
      expect(() => checkInMain(dir)).toThrow('cannot tell');
      git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      expect(() => checkInMain(dir)).not.toThrow();
      await expect(release(404)).resolves.toBeUndefined();
      await expect(release(200)).rejects.toThrow('already on npm');
      git('commit', '-q', '--allow-empty', '-m', 'two');
      expect(() => checkInMain(dir)).toThrow('the tagged commit is not in main');
      await expect(release(404)).rejects.toThrow('not in main');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('AC-9: goes on only when the registry says "not found"', async () => {
    const answer = (status: number) => async (url: unknown) => {
      expect(url).toBe('https://registry.npmjs.org/stubstage/0.2.0');
      return new Response(null, { status });
    };
    await expect(checkNotOnNpm('0.2.0', answer(404))).resolves.toBeUndefined();
    await expect(checkNotOnNpm('0.2.0', answer(200))).rejects.toThrow('stubstage 0.2.0 is already on npm');
    for (const status of [401, 429, 500, 503]) await expect(checkNotOnNpm('0.2.0', answer(status))).rejects.toThrow(`answered ${status}`);
    await expect(checkNotOnNpm('0.2.0', () => Promise.reject(new Error('offline')))).rejects.toThrow('cannot reach the npm registry: offline');
  });
});

/** Everything bundled: the MCP SDK and what it needs came with issue 163. */
const BUNDLED = ['@modelcontextprotocol/sdk', 'ajv', 'ajv-formats', 'esbuild', 'fast-deep-equal', 'fast-uri', 'json-schema-traverse', 're2js', 'valibot', 'zod', 'zod-to-json-schema'];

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
    expect(() => packageNotices(ids, [...BUNDLED, 'yaml'])).toThrow('remove: yaml');
  });
  it('fails, naming the package, when a licence text is missing', () => {
    // This one ships no licence file.
    const bare = fileURLToPath(new URL('../../core/node_modules/@cfworker/json-schema/package.json', import.meta.url));
    const { name } = JSON.parse(readFileSync(bare, 'utf8')) as { name: string };
    expect(() => packageNotices(new Set([...ids, bare]), [...BUNDLED, name])).toThrow(`${name}@4.1.7: no licence file`);
  });
});
