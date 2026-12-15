import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Validator } from '@cfworker/json-schema';
import { toJsonSchema } from '@valibot/to-json-schema';
import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { loadMockFile, MAX_ERRORS, MockFileSchema, regexProblem, type MockFile } from './format-entry';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const SCHEMA_PATH = here('../schema/mock-file.v1.schema.json');

function generatedSchema() {
  return toJsonSchema(MockFileSchema, { errorMode: 'ignore' });
}
function schemaValidator() {
  return new Validator(JSON.parse(readFileSync(SCHEMA_PATH, 'utf8')) as object, '7', false);
}

const base = { enabled: true, match: {} };
const full: MockFile = {
  $schema: './mock-file.v1.schema.json',
  version: 1,
  scenes: [
    { id: 's1', name: 'On', enabled: true },
    { id: 's2', name: 'Off', enabled: false },
  ],
  mocks: [
    {
      id: 'm-match',
      name: 'Every match option',
      enabled: true,
      sceneId: 's1',
      match: {
        methods: ['get', 'POST'],
        url: { type: 'regex', value: '^https://a\\.test/api/\\d+$' },
        query: { page: { equals: '1' }, q: { contains: 'x' }, r: { regex: '^a+$' }, p: { present: true }, gone: { absent: true } },
        headers: { 'X-A': { equals: 'b' } },
        body: { equals: 'x', contains: 'y', regex: 'z+', json: { a: [1, 2], b: null } },
        pageUrl: { type: 'wildcard', value: 'https://app.test/*' },
      },
      sequence: {
        pick: 'order',
        after: 'last',
        count: 'page',
        cues: [{ type: 'response', status: 200, headers: { 'X-B': 'c' }, json: { ok: true } }],
      },
    },
    ...(['exact', 'contains', 'wildcard', 'param'] as const).map((type, i) => ({
      id: `m-url-${type}`,
      name: `URL ${type}`,
      enabled: i % 2 === 0,
      match: { url: { type, value: '/api/:id' }, pageUrl: { type, value: '/home' } },
      response: { status: 201 },
    })),
    {
      id: 'm-cues',
      name: 'Every cue',
      ...base,
      sequence: {
        pick: 'random',
        count: 'tab',
        counterBy: 'id',
        cues: [
          { type: 'response', status: 204, text: 'hi', repeat: 2, weight: 3 },
          { type: 'response', status: 200, base64: 'aGk=', calls: { from: 1, to: 3 }, time: { from: 0, to: 500 } },
          { type: 'response', status: 599, delay: 250 },
          { type: 'response', status: 200, delay: { min: 10, max: 5000000 }, calls: { from: 2 }, time: { to: 9 } },
          { type: 'real', delay: 100 },
          { type: 'fault', kind: 'network-error' },
          { type: 'fault', kind: 'timeout' },
          { type: 'fault', kind: 'block' },
          { type: 'fault', kind: 'cut-body', bytes: 10 },
          { type: 'fault', kind: 'cut-body', bytes: 2, status: 200, headers: { 'x-a': '1' }, json: { a: 1 } },
          { type: 'fault', kind: 'cut-body', bytes: 2, text: 'hello' },
          { type: 'fault', kind: 'cut-body', bytes: 2, base64: 'aGk=' },
        ],
      },
    },
    {
      id: 'm-time',
      name: 'Time and call picks',
      ...base,
      sceneId: 's2',
      sequence: { pick: 'time', counterBy: 'path', cues: [{ type: 'real' }] },
    },
    { id: 'm-call', name: 'Call', ...base, sequence: { pick: 'call', after: 'loop', cues: [{ type: 'real' }] } },
    { id: 'm-real', name: 'Real', ...base, sequence: { pick: 'order', after: 'real', cues: [{ type: 'real' }] } },
    {
      id: 'm-streams',
      name: 'Streams',
      ...base,
      sequence: {
        pick: 'order',
        cues: [
          {
            type: 'stream',
            kind: 'fetch',
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
            format: 'sse',
            steps: [
              { do: 'send', text: 'hello', event: 'msg', id: '1', retry: 1000 },
              { do: 'wait', ms: 10 },
              { do: 'send', base64: 'aGk=' },
              { do: 'close' },
            ],
            end: 'never',
          },
          { type: 'stream', kind: 'fetch', format: 'ndjson', steps: [], end: 'close' },
          { type: 'stream', kind: 'fetch', format: 'plain', steps: [{ do: 'error' }], end: 'error' },
          {
            type: 'stream',
            kind: 'eventsource',
            steps: [{ do: 'send', text: 'a', event: 'e' }, { do: 'reconnect', ms: 50 }, { do: 'error' }],
            end: 'close',
          },
          {
            type: 'stream',
            kind: 'websocket',
            real: true,
            steps: [
              { do: 'receive', match: { contains: 'ping' }, reply: { text: 'pong' } },
              { do: 'receive', match: { regex: '^a' }, reply: { base64: 'aGk=' } },
              { do: 'receive', match: { equals: 'x' } },
              { do: 'close', code: 1000, reason: 'bye' },
            ],
            end: 'close',
          },
        ],
      },
    },
    {
      id: 'm-changes',
      name: 'Request and response changes',
      ...base,
      request: {
        body: { type: 'json-patch', ops: [{ op: 'add', path: '/a', value: 1 }, { op: 'move', path: '/b', from: '/a' }, { op: 'remove', path: '/c' }] },
        headers: [{ op: 'add', name: 'X-A', value: '1' }, { op: 'set', name: 'X-B', value: '2' }, { op: 'remove', name: 'X-C' }],
        redirect: 'https://b.test/',
        replaceUrl: { find: 'v1', with: 'v2' },
        query: { set: { a: '1' }, remove: ['b'] },
      },
      response: {
        status: 418,
        body: { type: 'replace', json: { a: 1 } },
        headers: [{ op: 'set', name: 'X-D', value: '1' }],
      },
    },
    { id: 'm-bodies-a', name: 'A', ...base, response: { body: { type: 'replace', text: 'x' } } },
    { id: 'm-bodies-b', name: 'B', ...base, response: { body: { type: 'replace', base64: 'aGk=' } } },
    { id: 'm-bodies-c', name: 'C', ...base, request: { body: { type: 'merge-patch', patch: { a: null } } } },
  ],
};

function clone<T>(x: T): T {
  return structuredClone(x);
}

describe('AC-1 valid file', () => {
  it('loads and keeps the data as is', () => {
    const r = loadMockFile(clone(full));
    expect(r).toEqual({ ok: true, file: full });
  });
  it('loads from JSON text', () => {
    expect(loadMockFile(JSON.stringify(full))).toEqual({ ok: true, file: full });
  });
  it('passes the committed JSON Schema', () => {
    const res = schemaValidator().validate(clone(full));
    expect(res.errors).toEqual([]);
    expect(res.valid).toBe(true);
  });
  it('the JSON Schema also refuses an unknown field and a bad enum', () => {
    const bad = clone(full) as unknown as { mocks: Record<string, unknown>[] };
    bad.mocks[0]!['oops'] = 1;
    expect(schemaValidator().validate(bad).valid).toBe(false);
    const bad2 = clone(full) as unknown as { mocks: { sequence: { pick: string } }[] };
    bad2.mocks[0]!.sequence.pick = 'nope';
    expect(schemaValidator().validate(bad2).valid).toBe(false);
  });
  it('types match the schema', () => {
    const typed: v.InferOutput<typeof MockFileSchema> = full;
    expect(typed.version).toBe(1);
  });
  it('accepts a minimal file', () => {
    expect(loadMockFile({ version: 1, mocks: [], scenes: [] }).ok).toBe(true);
  });
});

function errorsOf(input: unknown) {
  const r = loadMockFile(input);
  if (r.ok) throw new Error('expected a refusal');
  return r.errors;
}
function withMock(mock: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return { version: 1, scenes: [], mocks: [{ id: 'a', name: 'a', enabled: true, match: {}, ...mock }], ...extra };
}
const resp = (c: Record<string, unknown>) => withMock({ sequence: { pick: 'order', cues: [{ type: 'response', status: 200, ...c }] } });

describe('AC-2 broken files', () => {
  const cases: [string, unknown, string, string, unknown][] = [
    ['wrong type', resp({ status: '200' }), 'mocks[0].sequence.cues[0].status', 'WRONG_TYPE', { expected: 'number', received: '"200"' }],
    ['status out of range', resp({ status: 99 }), 'mocks[0].sequence.cues[0].status', 'BAD_VALUE', { expected: '>=200', received: '99' }],
    ['missing field', withMock({ name: undefined }), 'mocks[0].name', 'MISSING_FIELD', {}],
    ['missing cue status', resp({ status: undefined }), 'mocks[0].sequence.cues[0].status', 'MISSING_FIELD', {}],
    ['unknown field', withMock({ oops: 1, sequence: { pick: 'order', cues: [{ type: 'real' }] } }), 'mocks[0].oops', 'UNKNOWN_FIELD', {}],
    ['unknown nested field', resp({ colour: 'red' }), 'mocks[0].sequence.cues[0].colour', 'UNKNOWN_FIELD', {}],
    ['bad enum', withMock({ sequence: { pick: 'sometimes', cues: [{ type: 'real' }] } }), 'mocks[0].sequence.pick', 'WRONG_TYPE', { expected: '("order" | "random" | "call" | "time")', received: '"sometimes"' }],
    ['bad cue type', withMock({ sequence: { pick: 'order', cues: [{ type: 'magic' }] } }), 'mocks[0].sequence.cues[0].type', 'WRONG_TYPE', { expected: '("response" | "stream" | "fault" | "real")', received: '"magic"' }],
    ['no cues', withMock({ sequence: { pick: 'order', cues: [] } }), 'mocks[0].sequence.cues', 'NEEDS_ONE_CUE', {}],
    ['no behaviour', withMock({}), 'mocks[0]', 'NEEDS_BEHAVIOUR', {}],
    ['two body kinds', resp({ json: {}, text: 'x' }), 'mocks[0].sequence.cues[0]', 'ONE_BODY_AT_MOST', {}],
    ['invalid regex', withMock({ match: { url: { type: 'regex', value: '(' } }, response: {} }), 'mocks[0].match.url.value', 'REGEX_UNSUPPORTED', { detail: expect.any(String) }],
    ['lookahead', withMock({ match: { body: { regex: 'a(?=b)' } }, response: {} }), 'mocks[0].match.body.regex', 'REGEX_UNSUPPORTED', { detail: expect.any(String) }],
    ['backreference', withMock({ match: { query: { q: { regex: '(a)\\1' } } }, response: {} }), 'mocks[0].match.query.q.regex', 'REGEX_UNSUPPORTED', { detail: expect.any(String) }],
    ['regex too long', withMock({ match: { headers: { h: { regex: 'a'.repeat(1001) } } }, response: {} }), 'mocks[0].match.headers.h.regex', 'REGEX_TOO_LONG', { max: 1000 }],
    ['missing scene', withMock({ sceneId: 'nope', response: {} }), 'mocks[0].sceneId', 'MISSING_SCENE', { id: 'nope' }],
    ['empty condition', withMock({ match: { query: { q: {} } }, response: {} }), 'mocks[0].match.query.q', 'NEEDS_CONDITION', {}],
    ['cut-body without bytes', withMock({ sequence: { pick: 'order', cues: [{ type: 'fault', kind: 'cut-body' }] } }), 'mocks[0].sequence.cues[0].bytes', 'MISSING_FIELD', {}],
    ['cut-body status without body', withMock({ sequence: { pick: 'order', cues: [{ type: 'fault', kind: 'cut-body', bytes: 1, status: 200 }] } }), 'mocks[0].sequence.cues[0].status', 'STATUS_NEEDS_BODY', {}],
    ['cut-body headers without body', withMock({ sequence: { pick: 'order', cues: [{ type: 'fault', kind: 'cut-body', bytes: 1, headers: { a: 'b' } }] } }), 'mocks[0].sequence.cues[0].headers', 'HEADERS_NEED_BODY', {}],
    ['cut-body two body kinds', withMock({ sequence: { pick: 'order', cues: [{ type: 'fault', kind: 'cut-body', bytes: 1, text: 'a', json: 1 }] } }), 'mocks[0].sequence.cues[0]', 'ONE_BODY_AT_MOST', {}],
    ['fetch without format', withMock({ sequence: { pick: 'order', cues: [{ type: 'stream', kind: 'fetch', steps: [], end: 'close' }] } }), 'mocks[0].sequence.cues[0]', 'FETCH_NEEDS_FORMAT', {}],
    ['delay min above max', resp({ delay: { min: 5, max: 1 } }), 'mocks[0].sequence.cues[0].delay', 'DELAY_MIN_ABOVE_MAX', {}],
    ['mocks not array', { version: 1, mocks: {}, scenes: [] }, 'mocks', 'WRONG_TYPE', { expected: 'Array', received: 'Object' }],
    ['array as file', [], '(file)', 'NOT_AN_OBJECT', {}],
    ['not JSON', '{nope', '(file)', 'SYNTAX', { syntax: 'JSON', detail: expect.any(String) }],
  ];
  it.each(cases)('%s', (_n, input, path, code, params) => {
    const errs = errorsOf(input);
    const hit = errs.find((e) => e.path === path);
    expect(hit, JSON.stringify(errs)).toBeDefined();
    expect(hit).toEqual({ path, code, params });
    expect(hit).not.toHaveProperty('message');
  });

  it('refuses repeated ids', () => {
    const f = { version: 1, scenes: [{ id: 's', name: 'a', enabled: true }, { id: 's', name: 'b', enabled: true }], mocks: [
      { id: 'a', name: 'a', enabled: true, match: {}, response: {} },
      { id: 'a', name: 'b', enabled: true, match: {}, response: {} },
    ] };
    expect(errorsOf(f).map((e) => e.path)).toEqual(['scenes[1].id', 'mocks[1].id']);
  });
  it('lists all errors found, up to 50', () => {
    const two = withMock({ name: 1, enabled: 'x' });
    expect(errorsOf(two).map((e) => e.path)).toEqual(['mocks[0].name', 'mocks[0].enabled']);
    const many = { version: 1, scenes: [], mocks: Array.from({ length: 80 }, () => ({ id: 1 })) };
    expect(errorsOf(many)).toHaveLength(MAX_ERRORS);
  });
  it('nothing loads when one mock is bad', () => {
    const f = clone(full) as unknown as { mocks: Record<string, unknown>[] };
    f.mocks[2]!['enabled'] = 'yes';
    const r = loadMockFile(f);
    expect(r.ok).toBe(false);
    expect('file' in r).toBe(false);
  });
  it('never throws on odd input', () => {
    for (const x of [null, undefined, 5, true, () => 1, { version: 1, mocks: null, scenes: null }]) {
      expect(loadMockFile(x).ok).toBe(false);
    }
  });
  it('refuses data that is not plain JSON', () => {
    expect(errorsOf(resp({ json: () => 1 })).some((e) => e.path === 'mocks[0].sequence.cues[0].json')).toBe(true);
  });
  it('regexProblem accepts a normal pattern', () => {
    expect(regexProblem('^a+b$')).toBeUndefined();
    expect(regexProblem('(a+)+$')).toBeUndefined();
  });
});

describe('AC-3 version', () => {
  it.each([undefined, 'one', 0, -1, 1.5, null])('refuses version %s', (version) => {
    const errs = errorsOf({ version, mocks: [], scenes: [] });
    expect(errs).toHaveLength(1);
    expect(errs[0]!.path).toBe('version');
  });
  it('names both versions for a newer file', () => {
    const [e] = errorsOf({ version: 7, mocks: [{ junk: true }], scenes: [] });
    expect(e).toEqual({ path: 'version', code: 'NEWER_VERSION', params: { version: 7, current: 1 } });
  });
  it('refuses a file with no version as a whole', () => {
    expect(errorsOf({ mocks: [], scenes: [] })[0]).toEqual({ path: 'version', code: 'NO_VERSION', params: {} });
  });
});

describe('AC-4 migrations', () => {
  const V3 = v.strictObject({ version: v.literal(3), items: v.array(v.string()) });
  const steps = {
    1: (d: unknown) => ({ ...(d as object), version: 2, items: [] as string[], log: ['1'] }),
    2: (d: unknown) => {
      return { version: 3, items: [...(d as { log: string[] }).log, '2'] };
    },
  };
  const opts = { currentVersion: 3, migrations: steps, schema: V3 as v.GenericSchema<unknown, unknown> };

  it('runs the steps in order, validates, and leaves the input alone', () => {
    const input = { version: 1, nested: { a: 1 } };
    const frozen = JSON.stringify(input);
    const r = loadMockFile(input, { ...opts, migrations: {
      1: (d) => { (d as Record<string, unknown>)['touched'] = true; return steps[1](d); },
      2: steps[2],
    } });
    expect(r).toEqual({ ok: true, file: { version: 3, items: ['1', '2'] } } as never);
    expect(JSON.stringify(input)).toBe(frozen);
  });
  it('validates the migrated result', () => {
    const r = loadMockFile({ version: 1 }, { ...opts, migrations: { 1: (d) => d, 2: steps[2] } });
    expect(r.ok).toBe(false);
  });
  it('errors on a missing step', () => {
    const [e] = errorsOf2({ version: 1 }, { ...opts, migrations: { 1: steps[1] } });
    expect(e).toEqual({ path: 'version', code: 'NO_MIGRATION', params: { from: 2, to: 3 } });
  });
  it('errors on a failing step', () => {
    const [e] = errorsOf2({ version: 2 }, { ...opts, migrations: { 2: () => { throw new Error('boom'); } } });
    expect(e).toEqual({ path: 'version', code: 'MIGRATION_FAILED', params: { from: 2, to: 3, detail: 'boom' } });
  });
  it('refuses newer than current', () => {
    const [e] = errorsOf2({ version: 4 }, opts);
    expect(e).toEqual({ path: 'version', code: 'NEWER_VERSION', params: { version: 4, current: 3 } });
  });
});

function errorsOf2(input: unknown, o: Parameters<typeof loadMockFile>[1]) {
  const r = loadMockFile(input, o);
  if (r.ok) throw new Error('expected a refusal');
  return r.errors;
}

describe('AC-5 docs example', () => {
  it('loads and equals the example in docs/FORMAT.md', () => {
    const md = readFileSync(here('../../../docs/FORMAT.md'), 'utf8');
    const m = /```json\n([\s\S]*?)\n```/.exec(md);
    expect(m).not.toBeNull();
    const example: unknown = JSON.parse(m![1]!);
    const r = loadMockFile(structuredClone(example));
    expect(r).toEqual({ ok: true, file: example });
    expect(schemaValidator().validate(example as object).valid).toBe(true);
  });
});

describe('AC-6 committed JSON Schema', () => {
  it('equals the schema in code (refresh with UPDATE_SCHEMA=1)', () => {
    const wanted = JSON.stringify(generatedSchema(), null, 2) + '\n';
    if (process.env['UPDATE_SCHEMA'] === '1') writeFileSync(SCHEMA_PATH, wanted);
    expect(existsSync(SCHEMA_PATH)).toBe(true);
    expect(readFileSync(SCHEMA_PATH, 'utf8')).toBe(wanted);
  });
});

describe('AC-24 libraries (source check)', () => {
  // A class method named eval (re2js matcher nodes) is not the global eval: drop method definitions, ignore `.eval(` calls.
  const methodDef = /^\s*eval\([^)]*\)\s*\{\s*$/gm;
  const evalCall = /(?<![.\w$])eval\s*\(|new\s+Function\b|(?<![.\w$])Function\s*\(/;
  const files = [
    'valibot/dist/index.mjs',
    're2js/build/index.js',
    '@cfworker/json-schema/dist/esm/index.js',
  ];
  it.each(files)('%s has no eval or new Function', (rel) => {
    const path = here(`../node_modules/${rel}`);
    expect(existsSync(path), path).toBe(true);
    const hit = evalCall.exec(readFileSync(path, 'utf8').replace(methodDef, ''));
    expect(hit?.[0] ?? null).toBeNull();
  });
});
