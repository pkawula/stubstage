import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { parseImport, type LoadError } from '@stubstage/core/format';
import { afterAll, describe, expect, it } from 'vitest';
import { run } from './commands';
import { words } from './load';
import { reasonOf } from './open';

// Issue 164: the command line, `validate`, `list` and the arguments (AC-1 to AC-6, AC-20).
const dir = mkdtempSync(join(tmpdir(), 'stubstage-cli-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const write = (data: unknown) => {
  const path = join(dir, `${n++}.stubstage.json`);
  writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data));
  return path;
};

async function cli(...argv: string[]) {
  const lines: string[] = [];
  const code = await run(argv, { stubstage: () => Promise.reject(new Error('not used here')), version: '0.0.0', print: (line) => void lines.push(line) });
  return { code, out: lines.join('\n') };
}
/** The exit code and the one JSON line. */
async function result(...argv: string[]) {
  const { code, out } = await cli(...argv);
  expect(out.split('\n')).toHaveLength(1);
  const line = JSON.parse(out) as Record<string, unknown> & { ok: boolean; error: { code: string; message: string; problems?: unknown[] } };
  return Object.assign(line, { code });
}

const cue = { pick: 'order', cues: [{ type: 'response', status: 200, text: 'x' }] };
const mock = (id: string, over: object = {}) => ({ id, name: `name of ${id}`, enabled: true, match: { url: { type: 'contains', value: `/${id}` } }, sequence: cue, ...over });
const scene = (id: string, name: string, enabled: boolean) => ({ id, name, enabled });
const file = (mocks: unknown[], scenes: unknown[] = []) => ({ version: 1, mocks, scenes });
const good = write(file([mock('a')]));

describe('usage (AC-1)', () => {
  const log = join(dir, 'never.json');
  it.each<[string[], RegExp]>([
    [[], /No command/],
    [['run', good], /Unknown command "run"/],
    [['validate', good, '--wat'], /--wat/],
    [['validate'], /validate needs <file>/],
    [['list', good, 'more'], /Extra argument "more"/],
    [['open', good, '--log', log], /open needs <url>/],
    [['open', good, 'http://a.test', 'more', '--log', log], /Extra argument "more"/],
    [['validate', good, '--log', log], /validate has no option --log/],
    [['list', good, '--scene', 'x'], /list has no option --scene/],
    [['list', good, '--headed'], /list has no option --headed/],
    [['open', good, 'http://a.test'], /open needs --log/],
    [['open', good, 'http://a.test', '--log'], /--log/],
    [['open', good, 'http://a.test', '--log='], /open needs --log/],
    [['open', good, 'localhost:3000', '--log', log], /http:\/\/ or https:\/\/.*"localhost:3000"/],
    [['open', good, 'file:///x', '--log', log], /http:\/\//],
    [['open', good, 'http://', '--log', log], /http:\/\//],
    [['toString'], /Unknown command/],
  ])('%j is refused', async (argv, message) => {
    const before = readdirSync(dir);
    const got = await result(...argv);
    expect(got).toMatchObject({ code: 2, ok: false, error: { code: 'USAGE', message: expect.stringMatching(message) } });
    expect(got.error).not.toHaveProperty('problems');
    expect(readdirSync(dir)).toEqual(before);
  });
});

describe('--help (AC-2)', () => {
  it('names the commands, the options and the exit codes, as plain text', async () => {
    const { code, out } = await cli('--help');
    expect(code).toBe(0);
    for (const part of ['stubstage validate <file>', 'stubstage list <file>', 'stubstage open <file> <url> --log <path>', '--scene', '--headed', 'Exit codes', '  0  ', '  1  ', '  2  ', '  3  ']) expect(out, part).toContain(part);
  });
});

/** A mock the panel skips as a whole. */
const skipped = (id: string, over: object = {}) => mock(id, { request: { headers: [{ op: 'set', name: 'x y', value: '1' }] }, ...over });

describe('validate (AC-3)', () => {
  it('prints the absolute path and no warnings for a good file, from a relative path', async () => {
    expect(await result('validate', relative(process.cwd(), good))).toEqual({ code: 0, ok: true, file: good, warnings: [] });
  });
  it('warns for each mock skipped as a whole, also off or in a scene that is off', async () => {
    const path = write(file([skipped('on'), skipped('off', { enabled: false }), skipped('dark', { sceneId: 's' }), mock('fine')], [scene('s', 'S', false)]));
    const got = await result('validate', path);
    expect(got.code).toBe(0);
    expect((got['warnings'] as string[]).map((w) => /^Mock "name of (\w+)": skipped as a whole, as in the panel: ./.exec(w)?.[1])).toEqual(['on', 'off', 'dark']);
  });
});

describe('a bad file (AC-4)', () => {
  const several = JSON.stringify(file([mock('a', { sequence: { pick: 'order', cues: [{ type: 'response', status: 'x' }] } }), mock('b', { extra: 1 })]));
  it.each([
    ['several problems', several],
    ['bad JSON', '{ nope'],
    ['an empty file', ''],
    ['a newer version', JSON.stringify({ version: 99, mocks: [], scenes: [] })],
  ])('all three commands report every problem of %s', async (_, text) => {
    const path = write(text);
    const parsed = parseImport(text) as { ok: false; errors: LoadError[] };
    const problems = parsed.errors.map((e) => ({ path: e.path, code: e.code, message: words(e) }));
    const message = `Cannot load ${path}: ${problems.length} problem${problems.length === 1 ? '' : 's'}`;
    for (const argv of [['validate', path], ['list', path], ['open', path, 'http://a.test', '--log', join(dir, 'never.json')]]) {
      expect(await result(...argv)).toEqual({ code: 1, ok: false, error: { code: 'BAD_FILE', message, problems } });
    }
  });
  it('a file over 10 MB', async () => {
    const got = await result('validate', write(' '.repeat(10 * 1024 * 1024 + 1)));
    expect(got).toMatchObject({ code: 1, error: { code: 'BAD_FILE', problems: [{ path: '(file)', code: 'TOO_BIG' }] } });
  });
});

describe('a file that cannot be read (AC-5)', () => {
  const folder = join(dir, 'folder');
  mkdirSync(folder);
  it.each([join(dir, 'missing.json'), folder])('%s', async (path) => {
    for (const argv of [['validate', path], ['list', path], ['open', path, 'http://a.test', '--log', join(dir, 'never.json')]]) {
      expect(await result(...argv)).toMatchObject({ code: 1, error: { code: 'UNREADABLE_FILE', message: expect.stringContaining(path) } });
    }
  });
});

describe('list (AC-6)', () => {
  it('lists scenes and mocks in file order, with whether each is active', async () => {
    const path = write(
      file(
        [mock('on'), mock('off', { enabled: false }), mock('lit', { sceneId: 's1' }), mock('dark', { sceneId: 's2' }), { id: 'bare', name: 'bare', enabled: true, match: {}, sequence: cue }, mock('get', { match: { methods: ['GET'], url: { type: 'exact', value: '/api/cart' } } })],
        [scene('s1', 'Down', true), scene('s2', 'Up', false)],
      ),
    );
    const before = readFileSync(path, 'utf8');
    const url = (id: string) => ({ type: 'contains', value: `/${id}` });
    const row = (id: string, over: object) => ({ id, name: `name of ${id}`, enabled: true, active: true, ...over });
    expect(await result('list', path)).toStrictEqual({
      code: 0,
      ok: true,
      file: path,
      scenes: [scene('s1', 'Down', true), scene('s2', 'Up', false)],
      mocks: [
        row('on', { url: url('on') }),
        row('off', { enabled: false, active: false, url: url('off') }),
        row('lit', { sceneId: 's1', url: url('lit') }),
        row('dark', { active: false, sceneId: 's2', url: url('dark') }),
        { id: 'bare', name: 'bare', enabled: true, active: true },
        row('get', { methods: ['GET'], url: { type: 'exact', value: '/api/cart' } }),
      ],
    });
    expect(readFileSync(path, 'utf8')).toBe(before);
  });
});

describe('the reason of OPEN_FAILED (AC-12)', () => {
  it('masks every address in it, and leaves out the one it repeats at the end', () => {
    const reason = reasonOf(new Error('page.goto: Navigation to "http://a.test/?token=one" is interrupted by another navigation to "http://b.test/in?token=two"\nCall log:'));
    expect(reason).toContain('interrupted by another navigation to "http://b.test/in?token=');
    expect(reason).not.toMatch(/token=(one|two)/);
    expect(reasonOf(new Error('page.goto: net::ERR_CONNECTION_REFUSED at http://a.test/?token=one'))).toBe('net::ERR_CONNECTION_REFUSED');
  });
});

describe('the package (AC-20)', () => {
  it('has the stubstage command and no dependencies of its own', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as Record<string, unknown>;
    expect(pkg['bin']).toEqual({ stubstage: 'dist/cli.mjs' });
    expect(pkg['dependencies']).toBeUndefined();
    expect(Object.keys(pkg['peerDependencies'] as object)).toEqual(['@playwright/test', 'cypress']);
  });
});
