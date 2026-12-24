import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

// 150c (F-07): the CI workflow has a read-only token and only pinned actions. #194: the rules of the npm release workflow.
type Step = { uses?: string; run?: string; if?: string; env?: Record<string, string>; with?: Record<string, unknown>; 'working-directory'?: string };
type Job = { if?: string; needs?: string; permissions?: Record<string, string>; steps: Step[] };
type Workflow = { on: Record<string, unknown>; permissions: Record<string, string>; jobs: Record<string, Job> };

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
  const { check, stage } = release.jobs as { check: Job; stage: Job };
  const at = (part: string) => check.steps.findIndex((s) => (s.run ?? s.uses ?? '').includes(part));

  it('AC-5: starts only for an npm-v* tag or by hand, and only in this repo', () => {
    expect(release.on).toEqual({ push: { tags: ['npm-v*'] }, workflow_dispatch: null });
    expect(Object.keys(release.jobs)).toEqual(['check', 'stage']);
    expect(check.if).toBe("github.repository == 'pkawula/stubstage'");
  });
  it('AC-6: only the staging job gets an identity, only for a tag and after the checks', () => {
    expect(release.permissions).toEqual({ contents: 'read' });
    expect(check.permissions).toBeUndefined();
    expect(stage.permissions).toEqual({ contents: 'read', 'id-token': 'write' });
    expect(stage.needs).toBe('check');
    expect(stage.if).toBe("github.repository == 'pkawula/stubstage' && github.event_name == 'push' && github.ref_type == 'tag'");
  });
  it('AC-6: the staging job runs no code of the repo; no secrets, no cache', () => {
    expect(stage.steps.map((s) => s.uses?.split('@')[0] ?? s.run)).toEqual([
      'actions/download-artifact',
      'actions/setup-node',
      'npm install --global npm@11.15.0',
      'tar -xzf stubstage-*.tgz',
      'npm stage publish --ignore-scripts',
    ]);
    expect(text).not.toMatch(/secrets\.|secrets\[|_TOKEN|_authToken|github\.token/i);
    for (const s of [...check.steps, ...stage.steps]) expect(Object.keys(s.with ?? {}).filter((k) => k.includes('cache'))).toEqual([]);
    expect(text).not.toContain('actions/cache');
  });
  it('AC-8, AC-9: the tag check runs for every tag push, before anything is installed', () => {
    const tag = check.steps[at('check-release.mjs')];
    expect(tag).toMatchObject({ if: "github.event_name == 'push'", run: 'node packages/stubstage/scripts/check-release.mjs "$TAG"', env: { TAG: '${{ github.ref_name }}' } });
    expect(at('check-release.mjs')).toBeLessThan(at('pnpm install'));
    expect(check.steps[at('actions/checkout')]?.with).toMatchObject({ 'fetch-depth': 0 });
  });
  it('AC-10: every check is there, in order, and none may be skipped or fail quietly', () => {
    const wanted = ['pnpm install --frozen-lockfile', 'pnpm lint', 'pnpm typecheck', 'git diff --exit-code -- apps/extension/shared/text/messages.generated.ts', 'pnpm test', 'pnpm --filter stubstage exec playwright install --with-deps chromium', 'pnpm check:pack "$OUT"'];
    const runs = check.steps.filter((s) => s.run && !s.run.includes('check-release'));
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
