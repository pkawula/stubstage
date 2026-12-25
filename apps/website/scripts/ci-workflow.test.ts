import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

// 150c (F-07): the CI workflow has a read-only token and only pinned actions. #194, #216, #217: the rules of the release workflows.
type Step = { id?: string; name?: string; uses?: string; run?: string; if?: string; env?: Record<string, string>; with?: Record<string, unknown>; 'working-directory'?: string };
type Job = { 'timeout-minutes'?: number; if?: string; needs?: string | string[]; outputs?: Record<string, string>; env?: Record<string, string>; permissions?: Record<string, string>; steps: Step[] };
type Workflow = { on: Record<string, unknown>; permissions: Record<string, string>; concurrency?: unknown; jobs: Record<string, Job> };

const folder = fileURLToPath(new URL('../../../.github/workflows/', import.meta.url));
const files = readdirSync(folder);
const read = (file: string) => readFileSync(folder + file, 'utf8');
const workflow = read('ci.yml');
const lines = workflow.split('\n');
const workflowOfCi = workflow;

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

describe('.github/workflows/release-extension.yml (#216)', () => {
  const text = read('release-extension.yml');
  const workflow = parse(text) as Workflow;
  const { check, release } = workflow.jobs as { check: Job; release: Job };
  const at = (part: string) => check.steps.findIndex((s) => (s.run ?? s.uses ?? '').includes(part));
  const step = (name: string) => [...check.steps, ...release.steps].find((s) => s.name === name)?.run ?? 'exit 9';

  it('AC-4: starts only for an extension version file change in main or by hand, and only in this repo', () => {
    expect(workflow.on).toEqual({ push: { branches: ['main'], paths: ['apps/extension/package.json'] }, workflow_dispatch: null });
    expect(workflow.concurrency).toEqual({ group: 'release-extension-${{ github.ref }}', 'cancel-in-progress': false });
    expect(Object.keys(workflow.jobs)).toEqual(['check', 'release']);
    expect(check.if).toBe("github.repository == 'pkawula/stubstage'");
  });
  it('AC-5: only the release job can write, only for a new version in main; it runs no code of the repo', () => {
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(check.permissions).toBeUndefined();
    expect(release.permissions).toEqual({ contents: 'write' });
    expect(release.needs).toBe('check');
    expect(release.if).toBe("github.repository == 'pkawula/stubstage' && github.ref == 'refs/heads/main' && needs.check.outputs.release == 'true'");
    expect(release.steps.map((s) => s.uses?.split('@')[0])).toEqual(['actions/download-artifact', 'actions/download-artifact', undefined, undefined]);
    for (const s of release.steps) expect(s.run ?? '').not.toMatch(/\bnode\b|pnpm|npm |\.mjs/);
    expect(release.env).toEqual({ GH_TOKEN: '${{ github.token }}', GH_REPO: '${{ github.repository }}', TAG: '${{ needs.check.outputs.tag }}' });
    expect(JSON.stringify(check)).not.toMatch(/_TOKEN|_authToken|github\.token/i);
    expect(text).not.toMatch(/secrets\.|secrets\[|actions\/cache|continue-on-error/i);
    for (const s of [...check.steps, ...release.steps]) expect(Object.keys(s.with ?? {}).filter((k) => k.includes('cache'))).toEqual([]);
    expect(check.steps[at('actions/checkout')]?.with).toMatchObject({ 'fetch-depth': 0, 'persist-credentials': false });
  });
  it('AC-1, AC-10: the version check and the notes run for the extension, before anything is installed', () => {
    expect(check.steps[at('check-release.mjs')]).toMatchObject({ id: 'version', run: 'node packages/stubstage/scripts/check-release.mjs extension' });
    expect(check.steps[at('release-notes.mjs')]?.run).toBe('node packages/stubstage/scripts/release-notes.mjs "$NOTES" extension');
    expect(at('release-notes.mjs')).toBeLessThan(at('pnpm install'));
    expect(check.outputs).toEqual({ release: '${{ steps.version.outputs.release }}', tag: '${{ steps.version.outputs.tag }}' });
  });
  it('AC-6: every check is there, in order, and none may be skipped', () => {
    const wanted = ['pnpm install --frozen-lockfile', 'pnpm lint', 'pnpm typecheck', 'git diff --exit-code -- apps/extension/shared/text/messages.generated.ts', 'pnpm test', 'pnpm --filter @stubstage/extension zip'];
    const runs = check.steps.filter((s) => s.run && !s.name && !/check-release|release-notes/.test(s.run));
    expect(runs.map((s) => s.run)).toEqual(wanted);
    for (const s of check.steps) expect(s.if).toBeUndefined();
    expect(at('extension zip')).toBeLessThan(check.steps.findIndex((s) => s.name === 'Keep the one zip'));
  });
  it('AC-7: the checked zip is what the release job gets', () => {
    const keep = check.steps.find((s) => s.name === 'Keep the one zip');
    expect(keep?.env).toEqual({ OUT: '${{ runner.temp }}/release', TAG: '${{ steps.version.outputs.tag }}' });
    const uploads = check.steps.filter((s) => s.uses?.startsWith('actions/upload-artifact'));
    expect(uploads.map((s) => s.with)).toEqual([
      { name: 'extension-zip', path: '${{ runner.temp }}/release/*.zip', 'if-no-files-found': 'error' },
      { name: 'release-notes', path: '${{ runner.temp }}/notes.md', 'if-no-files-found': 'error' },
    ]);
    expect(release.steps.slice(0, 2).map((s) => s.with)).toEqual([{ name: 'extension-zip' }, { name: 'release-notes' }]);
  });
  // Runs the real step. The stand-in `unzip` prints the file: each "zip" here holds only its manifest.
  it.skipIf(process.platform === 'win32').each([
    ['one zip with the released version', { 'a-0.0.6-chrome.zip': '0.0.6' }, 0, ''],
    ['no zip', {}, 1, 'found 0'],
    ['two zips', { 'a.zip': '0.0.6', 'b.zip': '0.0.6' }, 1, 'found 2'],
    ['another version in the manifest', { 'a.zip': '0.0.5' }, 1, 'version 0.0.5'],
  ] as [string, Record<string, string>, number, string][])('AC-7: %s', (_, zips, code, said) => {
    const dir = mkdtempSync(join(tmpdir(), 'stubstage-zip-'));
    try {
      const output = join(dir, 'apps/extension/.output');
      mkdirSync(output, { recursive: true });
      for (const [name, version] of Object.entries(zips)) writeFileSync(join(output, name), JSON.stringify({ version }));
      writeFileSync(join(dir, 'unzip'), '#!/bin/sh\n[ "$1 $3" = "-p manifest.json" ] && cat "$2"\n', { mode: 0o755 });
      const run = spawnSync('bash', ['-e', '-c', step('Keep the one zip')], { cwd: dir, encoding: 'utf8', env: { PATH: `${dir}:${process.env.PATH}`, OUT: join(dir, 'out'), TAG: 'v0.0.6' } });
      expect(run.status, run.stdout + run.stderr).toBe(code);
      expect(run.stdout).toContain(said);
      expect(existsSync(join(dir, 'out')) ? readdirSync(join(dir, 'out')) : []).toEqual(code ? [] : Object.keys(zips));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // Runs the real release steps in order, as GitHub does, with a stand-in for `gh` that answers through the real `--jq` filter.
  const ZIP = 'stubstageextension-0.0.6-chrome.zip';
  const ref = (sha: string) => JSON.stringify([{ ref: 'refs/tags/v0.0.6', object: { sha } }]);
  const listed = (isDraft: boolean) => JSON.stringify([{ tagName: 'v0.0.6', isDraft }]);
  const assets = (...found: [string, string][]) => JSON.stringify({ assets: found.map(([name, state]) => ({ name, state })) });
  const run = (state: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), 'stubstage-gh-'));
    try {
      writeFileSync(join(dir, ZIP), 'zip');
      writeFileSync(join(dir, 'gh'), `#!/bin/sh
echo "$*" >> "$DIR/calls"
case "$*" in "$fail"*) exit 1;; esac
q=; prev=; for a; do [ "$prev" != --jq ] || q=$a; prev=$a; done
case "$*" in
  *matching-refs*) json=$refs;;
  *git/refs*) json="{\\"object\\":{\\"sha\\":\\"$GITHUB_SHA\\"}}";;
  "release list"*) json=$releases;;
  "release view"*) json=$view;;
  *) exit 0;;
esac
printf %s "$json" | jq -r "$q"
`, { mode: 0o755 });
      const env = { PATH: `${dir}:${process.env.PATH}`, DIR: dir, GH_REPO: 'o/r', TAG: 'v0.0.6', GITHUB_SHA: 'abc', fail: 'never', refs: '[]', releases: '[]', view: assets(), ...state };
      let status: number | null = 0;
      for (const s of release.steps.filter((s) => s.run)) {
        status = spawnSync('bash', ['-e', '-c', s.run ?? ''], { cwd: dir, env }).status;
        if (status !== 0) break;
      }
      const calls = readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n');
      const changes = calls.filter((c) => /^release (create|upload|edit|delete)|git\/refs -f/.test(c));
      return { status, changes };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const create = `release create v0.0.6 ${ZIP} --draft --verify-tag --title stubstage 0.0.6 (extension) --notes-file notes.md`;

  it.skipIf(process.platform === 'win32')('AC-8: tags the commit and drafts the release with the notes and the zip, never published', () => {
    expect(run({})).toEqual({ status: 0, changes: ['api repos/o/r/git/refs -f ref=refs/tags/v0.0.6 -f sha=abc --jq .object.sha', create] });
    expect(JSON.stringify(release)).not.toMatch(/release edit|--draft=false|--latest/);
  });
  it.skipIf(process.platform === 'win32').each([
    ['tag on this commit, no release: the draft is made', { refs: ref('abc') }, 0, [create]],
    ['draft without the zip: the zip is added, the notes stay', { refs: ref('abc'), releases: listed(true) }, 0, [`release upload v0.0.6 ${ZIP} --clobber`]],
    ['draft with a half-uploaded zip: it is replaced', { refs: ref('abc'), releases: listed(true), view: assets([ZIP, 'starter']) }, 0, [`release upload v0.0.6 ${ZIP} --clobber`]],
    ['draft with the zip: nothing changes', { refs: ref('abc'), releases: listed(true), view: assets([ZIP, 'uploaded']) }, 0, []],
    ['published release: nothing changes', { refs: ref('abc'), releases: listed(false) }, 0, []],
    ['tag on another commit: fails', { refs: ref('zzz') }, 1, []],
    ['the tag cannot be read: fails', { fail: 'api' }, 1, []],
    ['the releases cannot be read: fails', { refs: ref('abc'), fail: 'release list' }, 1, []],
    ['the draft cannot be read: fails', { refs: ref('abc'), releases: listed(true), fail: 'release view' }, 1, []],
  ] as [string, Record<string, string>, number, string[]][])('AC-9: %s', (_, state, status, changes) => {
    expect(run(state)).toEqual({ status, changes });
  });
});

describe('.github/workflows/release-website.yml (#217)', () => {
  const text = read('release-website.yml');
  const workflow = parse(text) as Workflow;
  const { check, wait, release } = workflow.jobs as { check: Job; wait: Job; release: Job };
  const at = (part: string) => check.steps.findIndex((s) => (s.run ?? s.uses ?? '').includes(part));
  const onMain = "github.repository == 'pkawula/stubstage' && github.ref == 'refs/heads/main' && needs.check.outputs.release == 'true'";
  const all = [...check.steps, ...wait.steps, ...release.steps];

  it('AC-1: starts only for a website package change in main or by hand, only in this repo, and runs of one ref queue', () => {
    expect(workflow.on).toEqual({ push: { branches: ['main'], paths: ['apps/website/package.json'] }, workflow_dispatch: null });
    expect(workflow.concurrency).toEqual({ group: 'release-website-${{ github.ref }}', 'cancel-in-progress': false });
    expect(Object.keys(workflow.jobs)).toEqual(['check', 'wait', 'release']);
    expect(check.if).toBe("github.repository == 'pkawula/stubstage'");
  });
  it('AC-2: waiting, the tag and the release happen only for a new version in main, after the checks', () => {
    expect(wait.needs).toBe('check');
    expect(wait.if).toBe(onMain);
    expect(release.needs).toEqual(['check', 'wait']);
    expect(release.if).toBe(onMain);
  });
  it('AC-3, AC-13: the version check and the notes run for the website, before anything is installed', () => {
    expect(check.steps[at('check-release.mjs')]).toMatchObject({ id: 'version', run: 'node packages/stubstage/scripts/check-release.mjs website' });
    expect(check.steps[at('release-notes.mjs')]?.run).toBe('node packages/stubstage/scripts/release-notes.mjs "$NOTES" website');
    expect(at('release-notes.mjs')).toBeLessThan(at('pnpm install'));
    expect(check.steps[at('actions/checkout')]?.with).toMatchObject({ 'fetch-depth': 0 });
    expect(check.outputs).toEqual({ release: '${{ steps.version.outputs.release }}', tag: '${{ steps.version.outputs.tag }}' });
  });
  it('AC-5: every check of ci.yml is there, in order, and none may be skipped or fail quietly', () => {
    const ci = (parse(workflowOfCi) as Workflow).jobs.ci?.steps.flatMap((s) => s.run ?? []);
    expect(check.steps.flatMap((s) => (s.run && !/check-release|release-notes/.test(s.run) ? s.run : []))).toEqual(ci);
    for (const s of check.steps) expect(s.if).toBeUndefined();
    expect(text).not.toContain('continue-on-error');
  });
  it('AC-6: the wait job runs the polling script for this commit and outlasts its 30 minutes', () => {
    const step = wait.steps.at(-1);
    expect(step?.run).toBe('node apps/website/scripts/wait-cloudflare.mjs');
    expect(step?.env).toEqual({ GH_TOKEN: '${{ github.token }}' });
    expect(wait['timeout-minutes']).toBeGreaterThan(30);
    expect(wait.steps.map((s) => s.uses?.split('@')[0] ?? s.run)).toEqual(['actions/checkout', 'actions/setup-node', 'node apps/website/scripts/wait-cloudflare.mjs']);
    expect(wait.steps[0]?.with).toEqual({ 'persist-credentials': false });
  });
  it('AC-18: read-only by default; only the wait job reads checks, only the release job writes and it runs no code of the repo', () => {
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(check.permissions).toBeUndefined();
    expect(wait.permissions).toEqual({ contents: 'read', checks: 'read' });
    expect(release.permissions).toEqual({ contents: 'write' });
    expect(release.steps.map((s) => s.uses?.split('@')[0])).toEqual(['actions/download-artifact', undefined, undefined]);
    for (const s of release.steps) expect(s.run ?? '').not.toMatch(/\bnode\b|pnpm|npm |\.mjs/);
    expect(release.env).toEqual({ GH_TOKEN: '${{ github.token }}', GH_REPO: '${{ github.repository }}', TAG: '${{ needs.check.outputs.tag }}' });
    expect(JSON.stringify(check)).not.toMatch(/_TOKEN|_authToken|github\.token/i);
    expect(text).not.toMatch(/secrets\.|secrets\[|actions\/cache|cloudflare_api/i);
    for (const s of all) expect(Object.keys(s.with ?? {}).filter((k) => k.includes('cache'))).toEqual([]);
    expect(check.steps[at('actions/checkout')]?.with).toMatchObject({ 'persist-credentials': false });
  });

  // Runs the real release steps in order, as GitHub does, with a stand-in for `gh` that answers through the real `--jq` filter.
  const ref = (sha: string) => JSON.stringify([{ ref: 'refs/tags/website-v0.1.0', object: { sha } }]);
  const listed = JSON.stringify([{ tagName: 'website-v0.1.0' }]);
  const run = (state: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), 'stubstage-gh-'));
    try {
      writeFileSync(join(dir, 'gh'), `#!/bin/sh
echo "$*" >> "$DIR/calls"
case "$*" in "$fail"*) exit 1;; esac
q=; prev=; for a; do [ "$prev" != --jq ] || q=$a; prev=$a; done
case "$*" in
  *matching-refs*) json=$refs;;
  *git/refs*) json="{\\"object\\":{\\"sha\\":\\"$GITHUB_SHA\\"}}";;
  "release list"*) json=$releases;;
  *) exit 0;;
esac
printf %s "$json" | jq -r "$q"
`, { mode: 0o755 });
      const env = { PATH: `${dir}:${process.env.PATH}`, DIR: dir, GH_REPO: 'o/r', TAG: 'website-v0.1.0', GITHUB_SHA: 'abc', fail: 'never', refs: '[]', releases: '[]', ...state };
      let status: number | null = 0;
      for (const s of release.steps.filter((s) => s.run)) {
        status = spawnSync('bash', ['-e', '-c', s.run ?? ''], { cwd: dir, env }).status;
        if (status !== 0) break;
      }
      const calls = readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n');
      return { status, changes: calls.filter((c) => /^release (create|upload|edit|delete)|git\/refs -f/.test(c)) };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const tag = 'api repos/o/r/git/refs -f ref=refs/tags/website-v0.1.0 -f sha=abc --jq .object.sha';
  const create = 'release create website-v0.1.0 --verify-tag --latest=false --title stubstage.com 0.1.0 --notes-file notes.md';

  it.skipIf(process.platform === 'win32').each([
    ['AC-10: tags the commit and publishes the release, never a draft, a prerelease or Latest', {}, 0, [tag, create]],
    ['AC-11: tag on this commit, no release: the release is published', { refs: ref('abc') }, 0, [create]],
    ['AC-11: both exist: nothing changes', { refs: ref('abc'), releases: listed }, 0, []],
    ['AC-12: tag on another commit: fails', { refs: ref('zzz') }, 1, []],
    ['AC-12: the tag cannot be read: fails', { fail: 'api' }, 1, []],
    ['AC-12: the releases cannot be read: fails', { refs: ref('abc'), fail: 'release list' }, 1, []],
  ] as [string, Record<string, string>, number, string[]][])('%s', (_, state, status, changes) => {
    expect(run(state)).toEqual({ status, changes });
  });
});
