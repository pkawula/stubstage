import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { prepareLab, readIndex, readLock, resolveLab, INDEX_PATH } from './lab-prepare.mjs';

// Logic of lab-prepare.mjs, with the shell commands faked. No browser.
const SHA = 'a'.repeat(40);
const index = (over: object = {}) => ({
  format: 1,
  labVersion: '1.2.3',
  cases: [
    { id: 'a', section: 's', title: 'A', path: '/cases/s/a/', mockFile: '{}', e2e: 'auto' },
    { id: 'b', section: 's', title: 'B', path: '/cases/s/b/', mockFile: '{}', e2e: { manual: 'why' } },
  ],
  ...over,
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'lab-prepare-'));
  const lock = join(root, 'lab.lock.json');
  writeFileSync(lock, JSON.stringify({ repo: 'git@example.com:x/lab.git', commit: SHA }));
  const cache = join(root, 'cache');
  const calls: string[] = [];
  const logs: string[] = [];
  const writeIndex = (dir: string, data: unknown) => {
    mkdirSync(join(dir, INDEX_PATH, '..'), { recursive: true });
    writeFileSync(join(dir, INDEX_PATH), JSON.stringify(data));
  };
  /** Fake shell: clone makes the folder, build writes the index; `fail` names the command that fails. */
  const fake = (fail?: string, data: unknown = index()) => (cmd: string, args: string[], cwd: string) => {
    calls.push(`${cmd} ${args.filter((a) => a !== '--').slice(0, 2).join(' ')}`.trim());
    if (`${cmd} ${args[0]}` === fail) throw new Error(`${cmd} ${args[0]} failed (exit 1)`);
    if (cmd === 'git' && args[0] === 'clone') mkdirSync(args[3]!, { recursive: true });
    if (cmd === 'pnpm' && args[0] === 'build') writeIndex(cwd, data);
  };
  return { root, lock, cache, calls, logs, writeIndex, fake, paths: { lock, cache }, log: (l: string) => logs.push(l) };
}

test('AC-4: lab.lock.json has the repo and a 40-hex commit; .cache is gitignored; test:e2e runs lab-prepare before playwright', () => {
  const lock = readLock();
  expect(lock.repo).toBe('git@github.com:pkawula/stubstage-lab.git');
  expect(lock.commit).toMatch(/^[0-9a-f]{40}$/);
  expect(readFileSync(new URL('../../../.gitignore', import.meta.url), 'utf8').split('\n')).toContain('.cache');
  const script: string = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts['test:e2e'];
  expect(script.indexOf('node e2e/lab-prepare.mjs')).toBeGreaterThan(0);
  expect(script.indexOf('node e2e/lab-prepare.mjs')).toBeLessThan(script.indexOf('playwright test'));
});

test('AC-4: a bad lock is refused', () => {
  const s = setup();
  writeFileSync(s.lock, JSON.stringify({ repo: 'x', commit: 'abc123' }));
  expect(() => readLock(s.lock)).toThrow(/40-character hex/);
});

test('AC-4: a missing folder is cloned, checked out, installed and built, then the summary is printed', () => {
  const s = setup();
  const r = prepareLab({ env: {}, run: s.fake(), log: s.log, paths: s.paths });
  expect(s.calls).toEqual(['git clone git@example.com:x/lab.git', 'git checkout aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'pnpm install --frozen-lockfile', 'pnpm build']);
  expect(r.dir).toBe(join(s.cache, SHA));
  expect(existsSync(join(r.dir, INDEX_PATH))).toBe(true);
  expect(s.logs).toEqual(['lab aaaaaaa v1.2.3, 2 cases (1 manual)']);
});

test('AC-4: install uses --frozen-lockfile --ignore-workspace', () => {
  const s = setup();
  const seen: string[][] = [];
  const run = s.fake();
  prepareLab({ env: {}, run: (c, a, w) => (seen.push([c, ...a]), run(c, a, w)), log: s.log, paths: s.paths });
  expect(seen).toContainEqual(['pnpm', 'install', '--frozen-lockfile', '--ignore-workspace']);
});

test('AC-4: a folder that is already there is left alone', () => {
  const s = setup();
  s.writeIndex(join(s.cache, SHA), index());
  prepareLab({ env: {}, run: s.fake(), log: s.log, paths: s.paths });
  expect(s.calls).toEqual([]);
  expect(s.logs).toEqual(['lab aaaaaaa v1.2.3, 2 cases (1 manual)']);
});

for (const step of ['git clone', 'git checkout', 'pnpm install', 'pnpm build']) {
  test(`AC-5: a failed "${step}" throws with the reason and leaves no ready folder`, () => {
    const s = setup();
    expect(() => prepareLab({ env: {}, run: s.fake(step), log: s.log, paths: s.paths })).toThrow(new RegExp(`${step} failed`));
    expect(existsSync(join(s.cache, SHA))).toBe(false);
  });
}

test('AC-5: an index with format other than 1 is refused with the reason', () => {
  const s = setup();
  expect(() => prepareLab({ env: {}, run: s.fake(undefined, index({ format: 2 })), log: s.log, paths: s.paths })).toThrow(/format 2 is not supported/);
  expect(existsSync(join(s.cache, SHA))).toBe(false);
  s.writeIndex(join(s.root, 'lab'), index({ format: undefined }));
  expect(() => readIndex(join(s.root, 'lab'))).toThrow(/not supported/);
  expect(() => readIndex(join(s.root, 'nowhere'))).toThrow(/no case index/);
});

test('AC-6: STUBSTAGE_LAB_DIR is used instead of the pin, built every run, with the UNPINNED banner every run', () => {
  const s = setup();
  const own = join(s.root, 'own');
  mkdirSync(join(own, 'node_modules'), { recursive: true });
  s.writeIndex(own, index());
  expect(resolveLab({ STUBSTAGE_LAB_DIR: own }, s.paths)).toMatchObject({ dir: own, pinned: false });
  for (let i = 0; i < 2; i++) prepareLab({ env: { STUBSTAGE_LAB_DIR: own }, run: s.fake(), log: s.log, paths: s.paths });
  expect(s.calls).toEqual(['pnpm build', 'pnpm build']);
  expect(s.logs.filter((l) => l === `UNPINNED lab at ${own}`)).toHaveLength(2);
  expect(s.logs.filter((l) => l.startsWith('lab '))).toHaveLength(2);
  expect(existsSync(join(s.cache, SHA))).toBe(false);
  expect(() => prepareLab({ env: { STUBSTAGE_LAB_DIR: join(s.root, 'none') }, run: s.fake(), log: s.log, paths: s.paths })).toThrow(/does not exist/);
});
