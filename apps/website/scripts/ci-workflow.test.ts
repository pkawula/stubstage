import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

// 150c (F-07): the CI workflow has a read-only token and only pinned actions. #194: the rules of the npm release workflow.
type Step = { id?: string; uses?: string; run?: string; if?: string; env?: Record<string, string>; with?: Record<string, unknown>; 'working-directory'?: string };
type Job = { if?: string; needs?: string | string[]; outputs?: Record<string, string>; env?: Record<string, string>; permissions?: Record<string, string>; steps: Step[] };
type Workflow = { on: Record<string, unknown>; permissions: Record<string, string>; concurrency?: unknown; jobs: Record<string, Job> };

const folder = fileURLToPath(new URL('../../../.github/workflows/', import.meta.url));
const files = readdirSync(folder);
const read = (file: string) => readFileSync(folder + file, 'utf8');
const workflow = read('ci.yml');
const lines = workflow.split('\n');

describe('.github/workflows/ci.yml (150c AC-11)', () => {
  it('AC-11: top-level permissions are contents: read, and no job sets permissions', () => {
    expect(workflow).toMatch(/^permissions:\n {2}contents: read\n/m);
    expect(lines.filter((l) => /^\s+permissions:/.test(l))).toEqual([]);
    expect(lines.filter((l) => /^permissions:/.test(l))).toHaveLength(1);
  });
});

describe.each(files)('.github/workflows/%s (150c AC-12, #194 AC-7)', (file) => {
  it('every uses: is a full 40-char SHA with the tag in a trailing comment', () => {
    const uses = read(file).split('\n').filter((l) => /\buses:/.test(l) && !/^\s*#/.test(l));
    expect(uses.length).toBeGreaterThan(0);
    for (const l of uses) expect(l, l).toMatch(/uses: [\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+(\.\d+)*$/);
  });
  it('no run: script has a ${{ }} expression', () => {
    const runs = Object.values((parse(read(file)) as Workflow).jobs).flatMap((j) => j.steps.flatMap((s) => s.run ?? []));
    expect(runs.length).toBeGreaterThan(0);
    for (const run of runs) expect(run).not.toContain('${{');
  });
});

describe('.github/workflows/release-npm.yml (#194)', () => {
  const text = read('release-npm.yml');
  const release = parse(text) as Workflow;
  const { check, stage, tag } = release.jobs as { check: Job; stage: Job; tag: Job };
  const at = (part: string) => check.steps.findIndex((s) => (s.run ?? s.uses ?? '').includes(part));

  it('AC-5: starts only for a package change in main or by hand, and only in this repo', () => {
    expect(release.on).toEqual({ push: { branches: ['main'], paths: ['packages/stubstage/package.json'] }, workflow_dispatch: null });
    expect(release.concurrency).toEqual({ group: 'release-npm-${{ github.ref }}', 'cancel-in-progress': false });
    expect(Object.keys(release.jobs)).toEqual(['check', 'stage', 'tag']);
    expect(check.if).toBe("github.repository == 'pkawula/stubstage'");
  });
  it('AC-6: only the staging job gets an identity, only for a new version in main and after the checks', () => {
    expect(release.permissions).toEqual({ contents: 'read' });
    expect(check.permissions).toBeUndefined();
    expect(stage.permissions).toEqual({ contents: 'read', 'id-token': 'write' });
    expect(stage.needs).toBe('check');
    expect(stage.if).toBe("github.repository == 'pkawula/stubstage' && github.ref == 'refs/heads/main' && needs.check.outputs.release == 'true'");
  });
  it('AC-6: the staging job runs no code of the repo; no secrets, no cache', () => {
    expect(stage.steps.map((s) => s.uses?.split('@')[0] ?? s.run)).toEqual([
      'actions/download-artifact',
      'actions/setup-node',
      'npm install --global npm@11.15.0',
      'tar -xzf stubstage-*.tgz',
      'npm stage publish --ignore-scripts',
    ]);
    expect(JSON.stringify([check, stage])).not.toMatch(/_TOKEN|_authToken|github\.token/i);
    expect(text).not.toMatch(/secrets\.|secrets\[/i);
    for (const s of [...check.steps, ...stage.steps, ...tag.steps]) expect(Object.keys(s.with ?? {}).filter((k) => k.includes('cache'))).toEqual([]);
    expect(text).not.toContain('actions/cache');
  });
  it('AC-8, AC-9: the version check runs every time, before anything is installed, and decides', () => {
    const version = check.steps[at('check-release.mjs')];
    expect(version).toMatchObject({ id: 'version', run: 'node packages/stubstage/scripts/check-release.mjs' });
    expect(version?.if).toBeUndefined();
    expect(at('check-release.mjs')).toBeLessThan(at('pnpm install'));
    expect(check.steps[at('actions/checkout')]?.with).toMatchObject({ 'fetch-depth': 0 });
    expect(check.outputs).toEqual({ release: '${{ steps.version.outputs.release }}', tag: '${{ steps.version.outputs.tag }}' });
  });
  it('the tag comes only after staging, from a job that runs no code of the repo; the release is a draft', () => {
    expect(tag.needs).toEqual(['check', 'stage']);
    expect(tag.if).toBeUndefined(); // so it is skipped when staging is
    expect(tag.permissions).toEqual({ contents: 'write' });
    expect(tag.steps.map((s) => s.uses?.split('@')[0])).toEqual(['actions/download-artifact', undefined, undefined]);
    expect(tag.steps[0]?.with).toEqual({ name: 'release-notes' });
    expect(tag.env).toEqual({ GH_TOKEN: '${{ github.token }}', GH_REPO: '${{ github.repository }}', TAG: '${{ needs.check.outputs.tag }}' });
    expect(at('release-notes.mjs')).toBeLessThan(at('pnpm install'));
    expect(tag.steps[2]?.run).toContain('gh release create "$TAG" --draft --verify-tag --latest=false');
    for (const s of tag.steps) expect(s.run ?? '').not.toMatch(/\bnode\b|pnpm|\.mjs/);
  });
  // Runs the real steps with a stand-in for `gh`.
  it.skipIf(process.platform === 'win32').each([
    ['no tag yet: makes it on the staged commit', 1, { tag: '' }, 0, 'sha=abc'],
    ['the tag is there from an earlier try', 1, { tag: 'abc' }, 0, undefined],
    ['the tag is on another commit', 1, { tag: 'zzz' }, 1, undefined],
    ['the tag cannot be read', 1, { fail: '1' }, 1, undefined],
    ['no release yet: makes a draft', 2, { release: '' }, 0, 'release create npm-v0.3.0 --draft'],
    ['the draft is there from an earlier try', 2, { release: 'npm-v0.3.0' }, 0, undefined],
    ['the releases cannot be read', 2, { fail: '1' }, 1, undefined],
  ] as [string, number, Record<string, string>, number, string | undefined][])('tag job: %s', (_, step, state, code, made) => {
    const dir = mkdtempSync(join(tmpdir(), 'stubstage-gh-'));
    try {
      writeFileSync(join(dir, 'gh'), '#!/bin/sh\necho "$*" >> "$DIR/calls"\n[ -z "$fail" ] || exit 1\ncase "$*" in *matching-refs*) printf %s "$tag";; *git/refs*) printf %s "$GITHUB_SHA";; "release list"*) printf %s "$release";; esac\n', { mode: 0o755 });
      const run = spawnSync('bash', ['-e', '-c', tag.steps[step]?.run ?? 'exit 9'], { env: { PATH: `${dir}:${process.env.PATH}`, DIR: dir, GH_REPO: 'o/r', TAG: 'npm-v0.3.0', GITHUB_SHA: 'abc', ...state } });
      expect(run.status).toBe(code);
      const calls = readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n');
      expect(calls).toHaveLength(made ? 2 : 1);
      if (made) expect(calls[1]).toContain(made);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('AC-10: every check is there, in order, and none may be skipped or fail quietly', () => {
    const wanted = ['pnpm install --frozen-lockfile', 'pnpm lint', 'pnpm typecheck', 'git diff --exit-code -- apps/extension/shared/text/messages.generated.ts', 'pnpm test', 'pnpm --filter stubstage exec playwright install --with-deps chromium', 'pnpm check:pack "$OUT"'];
    const runs = check.steps.filter((s) => s.run && !/check-release|release-notes/.test(s.run));
    expect(runs.map((s) => s.run)).toEqual(wanted);
    for (const s of runs) expect(s.if).toBeUndefined();
    expect(text).not.toContain('continue-on-error');
  });
  it('AC-11: the staged package is the tarball that check:pack kept', () => {
    const upload = check.steps[at('actions/upload-artifact')];
    expect(check.steps[at('check:pack')]?.env).toEqual({ OUT: '${{ runner.temp }}/release' });
    expect(upload?.with).toMatchObject({ name: 'stubstage-tarball', path: '${{ runner.temp }}/release/*.tgz', 'if-no-files-found': 'error' });
    expect(stage.steps[0]?.with).toEqual({ name: 'stubstage-tarball' });
    expect(stage.steps.at(-1)?.['working-directory']).toBe('package');
  });
  it('AC-12: npm is one exact version from 11.15.0 on, with a Node that can run it', () => {
    const [, major, minor] = /npm@(\d+)\.(\d+)\.\d+$/.exec(stage.steps[2]?.run ?? '') ?? [];
    expect(Number(major) * 1000 + Number(minor)).toBeGreaterThanOrEqual(11015);
    expect(Number(stage.steps[1]?.with?.['node-version'])).toBeGreaterThanOrEqual(23); // a bare major: 22 could mean less than 22.14
  });
});
