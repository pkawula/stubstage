import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { pageMocks, parseImport, type LoadError } from '@stubstage/core/format';
import { wordsOf } from '../../../apps/extension/shared/problem-text';
import { loadStage, words } from './load';

// AC-8, AC-9, AC-10, AC-18.
const dir = mkdtempSync(join(tmpdir(), 'stubstage-load-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const write = (data: unknown) => {
  const path = join(dir, `${n++}.stubstage.json`);
  writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data));
  return path;
};
const mock = (id: string, over: object = {}) => ({
  id,
  name: `name of ${id}`,
  enabled: true,
  match: { url: { type: 'contains', value: `/${id}` } },
  sequence: { pick: 'order', cues: [{ type: 'response', status: 200, text: id }] },
  ...over,
});
const file = (mocks: unknown[], scenes: unknown[] = []) => ({ version: 1, mocks, scenes });
const scene = (id: string, name: string, enabled: boolean) => ({ id, name, enabled });
const scened = file(
  [mock('a', { sceneId: 's1' }), mock('b', { sceneId: 's2' }), mock('free'), mock('off', { enabled: false }), mock('off-in-s1', { sceneId: 's1', enabled: false })],
  [scene('s1', 'Checkout fails', false), scene('s2', 'Slow', true)],
);
const ids = async (path: string, name?: string) => (await loadStage(path, name)).mocks.map((m) => m.id);
const failure = (path: string, name?: string) => loadStage(path, name).then(() => expect.fail('did not reject'), (e: Error) => e.message);

describe('scenes (AC-8)', () => {
  it('without a scene the on and off states are used as saved', async () => {
    expect(await ids(write(scened))).toEqual(['b', 'free']);
  });
  it('a named scene is on and all others off; mocks without a scene and each enabled stay; the file is not changed', async () => {
    const path = write(scened);
    const before = readFileSync(path, 'utf8');
    expect(await ids(path, 's1')).toEqual(['a', 'free']);
    expect((await loadStage(path, 's1')).file.scenes.map((s) => s.enabled)).toEqual([true, false]);
    expect(readFileSync(path, 'utf8')).toBe(before);
  });
});

describe('scene argument (AC-9)', () => {
  it('matches an id first, then an exact name', async () => {
    const path = write(file([mock('a', { sceneId: 's1' }), mock('b', { sceneId: 's2' })], [scene('s1', 's2', false), scene('s2', 'Other', false)]));
    expect(await ids(path, 's2')).toEqual(['b']);
    expect(await ids(path, 'Other')).toEqual(['b']);
  });
  it('an unknown scene is named, with the scenes of the file', async () => {
    const message = await failure(write(scened), 'slow');
    expect(message).toContain('"slow"');
    expect(message).toContain('"Checkout fails" (id s1)');
    expect(message).toContain('"Slow" (id s2)');
    expect(await failure(write(file([mock('a')])), 'x')).toMatch(/"x".*no scenes/s);
  });
  it('a name of several scenes asks for an id', async () => {
    const message = await failure(write(file([mock('a')], [scene('s1', 'Same', true), scene('s2', 'Same', true)])), 'Same');
    expect(message).toMatch(/"Same".*s1.*s2/s);
    expect(message).toContain('id');
  });
});

describe('bad files (AC-10)', () => {
  it('a missing or unreadable file says its absolute path', async () => {
    const gone = join(dir, 'gone.json');
    expect(await failure(relative(process.cwd(), gone))).toContain(`Cannot read ${gone}`);
    expect(await failure(dir)).toContain(`Cannot read ${dir}`);
  });
  const cases: [string, unknown, string][] = [
    ['bad JSON', '{"version":1,', '(file): Not valid JSON'],
    ['an invalid file', file([mock('a'), mock('b'), mock('c', { sequence: { pick: 'order', cues: [{ type: 'response', status: 'x' }] } })]), 'mocks[2].sequence.cues[0].status: Invalid type'],
    ['a newer version', { version: 9, mocks: [], scenes: [] }, 'version: This file is version 9'],
    ['over 10 MB', `{"version":1,"mocks":[],"scenes":[]}${' '.repeat(10 * 1024 * 1024)}`, '(file): The file is larger than 10 MB'],
    ['a __proto__ key', '{"version":1,"mocks":[],"scenes":[],"__proto__":{}}', '__proto__: A __proto__ key is not allowed'],
    ['nothing in it', file([]), '(file): Nothing to import'],
    ['an empty file', '', '(file): Nothing to import'],
  ];
  it.each(cases)('%s', async (_, data, line) => {
    const path = write(data);
    const message = await failure(path);
    expect(message).toContain(path);
    expect(message).toContain(line);
  });
  it('lists every problem with the words of the panel', async () => {
    const data = JSON.stringify(file([mock('a', { extra: 1 }), mock('a', { sceneId: 'no' })]));
    const result = parseImport(data);
    if (result.ok) return expect.fail('expected problems');
    expect(result.errors.length).toBeGreaterThan(1);
    const message = await failure(write(data));
    for (const e of result.errors) expect(message).toContain(`${e.path}: ${wordsOf(e)}`);
  });
  it('has the panel text for every code a load can give', () => {
    const params = { version: 9, current: 1, from: 1, to: 2, detail: 'd', id: 'i', expected: 'e', received: 'r', max: 5, syntax: 'JSON', line: 1, col: 2, mb: 10 };
    const codes = ['NOT_AN_OBJECT', 'NO_VERSION', 'BAD_VERSION', 'NEWER_VERSION', 'NOT_COPYABLE', 'NO_MIGRATION', 'MIGRATION_FAILED', 'UNKNOWN_FIELD', 'MISSING_FIELD', 'REPEATED_ID', 'MISSING_SCENE', 'WRONG_TYPE', 'BAD_VALUE', 'BAD_LENGTH', 'NOT_INTEGER', 'NOT_FINITE', 'INVALID', 'NOT_PLAIN_JSON', 'MUST_NOT_BE_EMPTY', 'RANGE_NEEDS_END', 'RANGE_FROM_ABOVE_TO', 'NEEDS_CONDITION', 'PRESENT_AND_ABSENT', 'NEEDS_BODY_CONDITION', 'NEEDS_RECEIVE_MATCH', 'DELAY_MIN_ABOVE_MAX', 'ONE_BODY_AT_MOST', 'ONE_BODY_EXACT', 'ONE_PAYLOAD_EXACT', 'FETCH_ONLY_FIELDS', 'FETCH_NEEDS_FORMAT', 'WEBSOCKET_ONLY', 'EVENTSOURCE_ONLY', 'STATUS_NEEDS_BODY', 'HEADERS_NEED_BODY', 'NEEDS_ONE_CUE', 'HEADER_OP_VALUE', 'NEEDS_BEHAVIOUR', 'REGEX_TOO_LONG', 'REGEX_UNSUPPORTED', 'SYNTAX', 'TOO_DEEP', 'NOTHING_TO_IMPORT', 'TOO_BIG', 'PROTO_KEY'];
    for (const code of codes) {
      const error = { path: 'p', code, params } as unknown as LoadError;
      expect(words(error), code).toBe(wordsOf(error));
    }
  });
  it('accepts a file whose mocks are all off, with nothing to mock', async () => {
    expect((await loadStage(write(file([mock('a', { enabled: false })])))).mocks).toEqual([]);
  });
});

describe('warnings (AC-18)', () => {
  const headers = [{ op: 'set', name: 'x-a', value: 'secret-value' }];
  const net = [
    mock('rh', { request: { headers } }),
    mock('rd', { sequence: undefined, request: { redirect: 'http://other.test/x' } }),
    mock('ru', { sequence: undefined, request: { replaceUrl: { find: '/ru', with: '/b' } } }),
    mock('rq', { request: { query: { set: { a: '1' } } } }),
    mock('res', { response: { headers, status: 201 } }),
  ];
  const skipped = { request: { headers }, match: { body: { contains: 'x' } } };
  it('has none for network changes that can be made', async () => {
    expect((await loadStage(write(file(net)))).warnings).toEqual([]);
  });
  it('has one line per active mock that is skipped as a whole, with the reason and no values', async () => {
    const path = write(file([...net, mock('no', skipped), mock('off', { ...skipped, enabled: false }), mock('off-scene', { ...skipped, sceneId: 's' })], [scene('s', 'S', false)]));
    const { warnings } = await loadStage(path);
    expect(warnings).toEqual(['Mock "name of no": skipped as a whole, as in the panel: match.body: network changes can only use methods, url and page URL conditions']);
    expect((await loadStage(path, 's')).warnings).toHaveLength(2);
  });
  it('plays the other parts exactly when the panel does', async () => {
    const path = write(file([...net, mock('plain')]));
    const parsed = parseImport(readFileSync(path, 'utf8'));
    if (!parsed.ok) return expect.fail(JSON.stringify(parsed.errors));
    expect((await loadStage(path)).mocks).toEqual(pageMocks(parsed.file));
  });
  it('is empty without such mocks', async () => {
    expect((await loadStage(write(file([mock('plain')])))).warnings).toEqual([]);
  });
  it('has a line for a WebSocket mock that is skipped, and none for one that plays', async () => {
    const socket = { type: 'stream', kind: 'websocket', steps: [], end: 'never' };
    const ws = (id: string, cues: unknown[], over: object = {}) => mock(id, { sequence: { pick: 'order', cues }, ...over });
    const { mocks, warnings } = await loadStage(write(file([ws('good', [socket]), ws('mixed', [socket, { type: 'response', status: 200 }]), ws('changed', [socket], { request: { headers } }), ws('off', [socket], { enabled: false, request: { headers } })])));
    expect(warnings).toEqual([
      'Mock "name of mixed": skipped as a whole, as in the panel: sequence.cues[1] type "response": not for a WebSocket mock',
      'Mock "name of changed": skipped as a whole, as in the panel: request and response changes: not for a WebSocket mock',
    ]);
    expect(mocks.map((m) => m.id)).toEqual(['good']);
  });
});
