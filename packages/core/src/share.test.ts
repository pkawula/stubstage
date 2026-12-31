import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadMockFile, type MockFile } from './format-entry';
import { FULL } from './share.fixture';
import {
  choicesFor,
  exportText,
  FIELD_ORDERS,
  keyOf,
  MAX_IMPORT_BYTES,
  NO_SCENE_NOTE,
  parseImport,
  planImport,
  previewImport,
  tooBig,
} from './share';

const loaded = (data: unknown): MockFile => {
  const r = loadMockFile(data);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.file;
};
const FILE = () => loaded(FULL());
const mini = (mocks: { id: string; name?: string; enabled?: boolean; sceneId?: string; extra?: object }[], scenes: { id: string; name?: string; enabled?: boolean }[] = []): MockFile =>
  loaded({
    version: 1,
    scenes: scenes.map((s) => ({ id: s.id, name: s.name ?? `Scene ${s.id}`, enabled: s.enabled ?? true })),
    mocks: mocks.map((m) => ({ id: m.id, name: m.name ?? `Mock ${m.id}`, enabled: m.enabled ?? true, ...(m.sceneId ? { sceneId: m.sceneId } : {}), match: { url: { type: 'exact', value: `/${m.id}` } }, response: { status: 200 }, ...m.extra })),
  });
const parsed = (text: string): MockFile => {
  const r = parseImport(text);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.file;
};
const ids = (f: MockFile) => f.mocks.map((m) => m.id);

describe('AC-1: export holds the right items', () => {
  it('the fixture is valid and covers every format feature', () => {
    expect(loadMockFile(FULL()).ok).toBe(true);
  });

  it('one mock brings its scene; a mock without a scene brings none', () => {
    const out = parsed(exportText(FILE(), { kind: 'mock', id: 'm1' })!);
    expect(ids(out)).toEqual(['m1']);
    expect(out.scenes.map((s) => s.id)).toEqual(['s1']);
    expect(parsed(exportText(FILE(), { kind: 'mock', id: 'm2' })!).scenes).toEqual([]);
  });

  it('one scene brings its mocks, all brings everything, in the saved order and with on/off state', () => {
    const f = FILE();
    const scene = parsed(exportText(f, { kind: 'scene', id: 's2' })!);
    expect(ids(scene)).toEqual(['m3']);
    expect(scene.scenes).toEqual([{ id: 's2', name: 'Other', enabled: true }]);
    const all = parsed(exportText(f)!);
    expect(ids(all)).toEqual(['m1', 'm2', 'm3']);
    expect(all.scenes.map((s) => [s.id, s.enabled])).toEqual([['s1', false], ['s2', true]]);
    expect(all.mocks.map((m) => m.enabled)).toEqual([true, false, true]);
  });

  it('is valid format v1 without $schema, and a missing id gives nothing', () => {
    const text = exportText(FILE())!;
    expect(JSON.parse(text)).not.toHaveProperty('$schema');
    expect(JSON.parse(text).version).toBe(1);
    expect(exportText(FILE(), { kind: 'mock', id: 'nope' })).toBeUndefined();
    expect(exportText(FILE(), { kind: 'scene', id: 'nope' })).toBeUndefined();
  });
});

describe('AC-2: exports are equal byte for byte', () => {
  const reversed = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(reversed); // order of an array never changes
    if (typeof x === 'object' && x !== null) return Object.fromEntries(Object.entries(x).reverse().map(([k, v]) => [k, reversed(v)]));
    return x;
  };

  it('equal data in another key order gives the same text', () => {
    expect(exportText(loaded(reversed(FULL())))).toBe(exportText(FILE()));
  });

  it('is UTF-8 with 2-space indent, LF and exactly one final newline', () => {
    const text = exportText(FILE())!;
    expect(text.endsWith('}\n')).toBe(true);
    expect(text.endsWith('\n\n')).toBe(false);
    expect(text).not.toContain('\r');
    expect(text.split('\n')[1]).toMatch(/^ {2}"version"/);
    expect(text).toBe(`${JSON.stringify(JSON.parse(text), null, 2)}\n`);
    const b = new TextEncoder().encode(exportText(mini([{ id: 'a', name: 'zażółć 😀' }]))!);
    expect(new TextDecoder('utf-8', { fatal: true }).decode(b)).toContain('zażółć 😀');
  });

  it('writes format fields in the order of format.ts', () => {
    const out = JSON.parse(exportText(FILE())!);
    expect(Object.keys(out)).toEqual(['version', 'mocks', 'scenes']);
    expect(Object.keys(out.scenes[0])).toEqual(['id', 'name', 'enabled']);
    const m = out.mocks[0];
    expect(Object.keys(m)).toEqual(['id', 'name', 'enabled', 'sceneId', 'match', 'sequence', 'request', 'response']);
    expect(Object.keys(m.match)).toEqual(['methods', 'url', 'query', 'headers', 'body', 'pageUrl']);
    expect(Object.keys(m.match.url)).toEqual(['type', 'value']);
    expect(Object.keys(m.match.body)).toEqual(['equals', 'contains', 'regex', 'json']);
    expect(Object.keys(m.sequence)).toEqual(['pick', 'after', 'count', 'counterBy', 'cues']);
    expect(Object.keys(m.sequence.cues[0])).toEqual(['repeat', 'weight', 'calls', 'time', 'delay', 'type', 'status', 'headers', 'json']);
    expect(Object.keys(m.sequence.cues[0].delay)).toEqual(['min', 'max']);
    expect(Object.keys(m.sequence.cues[3])).toEqual(['type', 'kind', 'status', 'headers', 'format', 'steps', 'end']);
    expect(Object.keys(m.sequence.cues[3].steps[0])).toEqual(['do', 'text', 'event', 'id', 'retry']);
    expect(Object.keys(m.sequence.cues[5])).toEqual(['type', 'kind', 'real', 'steps', 'end']);
    expect(Object.keys(m.sequence.cues[5].steps[0])).toEqual(['do', 'match', 'reply']);
    expect(Object.keys(m.sequence.cues[5].steps[0].match)).toEqual(['equals', 'contains', 'regex']);
    expect(Object.keys(m.sequence.cues[9])).toEqual(['type', 'kind', 'bytes', 'status', 'headers', 'json']);
    expect(Object.keys(m.request)).toEqual(['body', 'headers', 'redirect', 'replaceUrl', 'query']);
    expect(Object.keys(m.request.body)).toEqual(['type', 'ops']);
    expect(Object.keys(m.request.body.ops[0])).toEqual(['op', 'path', 'value']);
    expect(Object.keys(m.request.headers[0])).toEqual(['op', 'name', 'value']);
    expect(Object.keys(m.response)).toEqual(['status', 'body', 'headers']);
  });

  it('sorts free data by key and never reorders arrays', () => {
    const m = JSON.parse(exportText(FILE())!).mocks[0];
    expect(Object.keys(m.match.headers)).toEqual(['Alpha', 'Zed']);
    expect(Object.keys(m.match.query)).toEqual(['aa', 'zz']);
    expect(Object.keys(m.match.body.json)).toEqual(['a', 'b']);
    expect(Object.keys(m.sequence.cues[0].headers)).toEqual(['X-A', 'X-Z']);
    expect(Object.keys(m.sequence.cues[0].json)).toEqual(['a', 'b']);
    expect(Object.keys(m.sequence.cues[0].json.a[0])).toEqual(['x', 'y']);
    expect(Object.keys(m.request.query.set)).toEqual(['alpha', 'zed']);
    expect(Object.keys(m.request.body.ops[0].value)).toEqual(['a', 'b']);
    expect(Object.keys(m.response.body.patch)).toEqual(['a', 'z']);
    expect(Object.keys(m.response.body.patch.a)).toEqual(['b', 'y']);
    // arrays keep their order
    expect(m.match.methods).toEqual(['POST', 'GET']);
    expect(m.request.query.remove).toEqual(['z', 'a']);
    expect(m.response.headers.map((h: { name: string }) => h.name)).toEqual(['X-B', 'X-A']);
    expect(m.sequence.cues[0].json.a).toEqual([{ x: 2, y: 1 }]);
    expect(m.response.body.patch.a.y).toEqual([3, { c: 2, d: 1 }]);
  });

  it('field orders agree with the committed JSON Schema', () => {
    const schema = JSON.parse(readFileSync(new URL('../schema/mock-file.v1.schema.json', import.meta.url), 'utf8'));
    const lists: string[][] = [];
    const walk = (x: unknown) => {
      if (typeof x !== 'object' || x === null) return;
      const props = (x as { properties?: Record<string, unknown> }).properties;
      if (props && !Array.isArray(props)) lists.push(Object.keys(props));
      for (const v of Object.values(x)) walk(v);
    };
    walk(schema);
    expect(lists.length).toBeGreaterThan(20);
    const ours = Object.values(FIELD_ORDERS) as unknown as string[][];
    for (const p of lists) {
      const fits = ours.some((o) => p.every((k) => o.includes(k)) && o.filter((k) => p.includes(k)).join() === p.join());
      expect(fits, `no field order matches ${p.join(',')}`).toBe(true);
    }
  });

  it('a __proto__ key in stored data is written as plain data, not as a prototype', () => {
    const data = JSON.parse('{"version":1,"scenes":[],"mocks":[{"id":"a","name":"a","enabled":true,"match":{},"response":{"status":200,"body":{"type":"merge-patch","patch":{"__proto__":{"x":1},"b":1}}}}]}');
    const text = exportText(data)!;
    expect(text).toContain('"__proto__"');
    expect(({} as { x?: number }).x).toBeUndefined();
  });
});

describe('AC-4: preview', () => {
  const saved = () => mini([{ id: 'a' }, { id: 'b' }, { id: 'c' }], [{ id: 's' }]);

  it('lists every mock and scene as new, same or different by id, with its on/off state', () => {
    const incoming = mini([{ id: 'a' }, { id: 'b', name: 'Changed' }, { id: 'n', enabled: false }], [{ id: 's' }, { id: 't', enabled: false }]);
    const p = previewImport(saved(), incoming);
    expect(p.mocks.map((m) => [m.id, m.status, m.enabled])).toEqual([['a', 'same', true], ['b', 'different', true], ['n', 'new', false]]);
    expect(p.scenes.map((s) => [s.id, s.status, s.enabled])).toEqual([['s', 'same', true], ['t', 'new', false]]);
    expect(p.mocks[1]).toMatchObject({ name: 'Changed', key: 'mock:b', kind: 'mock' });
  });

  it('a changed on/off state counts as different', () => {
    expect(previewImport(saved(), mini([{ id: 'a', enabled: false }])).mocks[0]?.status).toBe('different');
  });

  it('shows network changes by name and target address, never header values', () => {
    const incoming = mini([
      {
        id: 'n',
        extra: {
          request: { headers: [{ op: 'set', name: 'Authorization', value: 'SECRET-REQ' }], redirect: 'https://api.example.com/v2', replaceUrl: { find: 'a', with: 'SECRET-WITH' }, query: { set: { q: 'SECRET-Q' }, remove: ['old'] } },
          response: { headers: [{ op: 'add', name: 'X-Out', value: 'SECRET-RES' }, { op: 'remove', name: 'X-Gone' }] },
        },
      },
    ]);
    const p = previewImport(saved(), incoming);
    expect(p.mocks[0]?.networkChanges).toEqual([
      'request.headers: set Authorization (security header: check)',
      'request.redirect: https://api.example.com/v2',
      'request.replaceUrl',
      'request.query: set q, remove old',
      'response.headers: add X-Out, remove X-Gone',
    ]);
    const shown = JSON.stringify(p);
    for (const secret of ['SECRET-REQ', 'SECRET-WITH', 'SECRET-Q', 'SECRET-RES']) expect(shown).not.toContain(secret);
  });

  it('#280 AC-5: gives the same changes as parts, in the order of the text, with no values', () => {
    const incoming = mini([
      {
        id: 'n',
        extra: {
          request: { headers: [{ op: 'set', name: 'Authorization', value: 'SECRET-REQ' }, { op: 'remove', name: 'X-A' }], redirect: 'https://api.example.com/v2', replaceUrl: { find: 'a', with: 'SECRET-WITH' }, query: { set: { z: 'SECRET-Z', q: 'SECRET-Q' }, remove: ['old'] } },
          response: { headers: [{ op: 'add', name: 'Set-Cookie', value: 'SECRET-RES' }] },
        },
      },
      { id: 'none' },
    ]);
    const [p, none] = previewImport(saved(), incoming).mocks;
    expect(p?.networkParts).toEqual([
      { field: 'request.headers', changes: [{ op: 'set', name: 'Authorization', sensitive: true }, { op: 'remove', name: 'X-A', sensitive: false }] },
      { field: 'request.redirect', address: 'https://api.example.com/v2' },
      { field: 'request.replaceUrl' },
      { field: 'request.query', changes: [{ op: 'set', name: 'q', sensitive: false }, { op: 'set', name: 'z', sensitive: false }, { op: 'remove', name: 'old', sensitive: false }] },
      { field: 'response.headers', changes: [{ op: 'add', name: 'Set-Cookie', sensitive: true }] },
    ]);
    expect(p?.networkChanges).toHaveLength(5);
    expect(JSON.stringify(p)).not.toContain('SECRET');
    expect(none?.networkParts).toEqual([]);
  });

  it('does not change the data it is given', () => {
    const current = saved();
    const before = JSON.stringify(current);
    const incoming = mini([{ id: 'a', name: 'X' }]);
    previewImport(current, incoming);
    expect(JSON.stringify(current)).toBe(before);
  });
});

describe('AC-5: choices', () => {
  let n = 0;
  const newId = () => `copy-${++n}`;
  const saved = () => mini([{ id: 'a' }, { id: 'b' }, { id: 'c' }], [{ id: 's' }, { id: 'u' }]);

  it('offers the right choices, with the default first', () => {
    expect(choicesFor('new')).toEqual(['add', 'skip']);
    expect(choicesFor('same')).toEqual(['skip']);
    expect(choicesFor('different')).toEqual(['skip', 'replace', 'copy']);
  });

  it('defaults: add new, skip same, skip different', () => {
    const incoming = mini([{ id: 'a' }, { id: 'b', name: 'Changed' }, { id: 'n' }]);
    const plan = planImport(saved(), incoming, {}, newId);
    expect(ids(plan.file)).toEqual(['a', 'b', 'c', 'n']);
    expect(plan.file.mocks[1]?.name).toBe('Mock b');
    expect(plan.counts).toEqual({ added: 1, replaced: 0, copied: 0, skipped: 2 });
  });

  it('a same item cannot be added or replaced; a wrong choice falls back to the default', () => {
    const incoming = mini([{ id: 'a' }, { id: 'n' }]);
    const plan = planImport(saved(), incoming, { 'mock:a': 'copy', 'mock:n': 'replace' }, newId);
    expect(ids(plan.file)).toEqual(['a', 'b', 'c', 'n']);
  });

  it('replace keeps the position; new items go last in file order', () => {
    const incoming = mini([{ id: 'x' }, { id: 'c', name: 'C2' }, { id: 'a', name: 'A2' }, { id: 'y' }]);
    const plan = planImport(saved(), incoming, { 'mock:a': 'replace', 'mock:c': 'replace' }, newId);
    expect(plan.file.mocks.map((m) => [m.id, m.name])).toEqual([['a', 'A2'], ['b', 'Mock b'], ['c', 'C2'], ['x', 'Mock x'], ['y', 'Mock y']]);
  });

  it('#275 AC-2: the plan says which mock became which copy', () => {
    const incoming = mini([{ id: 'a', name: 'A2' }, { id: 'b', name: 'B2' }, { id: 'c', name: 'C2' }, { id: 'n' }]);
    const plan = planImport(saved(), incoming, { 'mock:a': 'copy', 'mock:b': 'copy', 'mock:c': 'replace' }, newId);
    const [first, second] = ids(plan.file).slice(-3);
    expect(plan.copies).toEqual([{ id: first, from: 'a' }, { id: second, from: 'b' }]);
  });

  it('copy adds a new id at the end and leaves the original', () => {
    const incoming = mini([{ id: 'b', name: 'B2' }]);
    const plan = planImport(saved(), incoming, { 'mock:b': 'copy' }, newId);
    expect(plan.file.mocks.map((m) => [m.id, m.name])).toEqual([['a', 'Mock a'], ['b', 'Mock b'], ['c', 'Mock c'], [expect.stringMatching(/^copy-/), 'B2 (copy)']]);
  });

  it('skipping a new item leaves it out', () => {
    expect(ids(planImport(saved(), mini([{ id: 'n' }]), { 'mock:n': 'skip' }, newId).file)).toEqual(['a', 'b', 'c']);
  });

  it('mocks follow a copied scene to its new id', () => {
    const incoming = mini([{ id: 'n', sceneId: 's' }], [{ id: 's', name: 'S changed' }]);
    const plan = planImport(saved(), incoming, { 'scene:s': 'copy' }, newId);
    const copy = plan.file.scenes.at(-1)!;
    expect(copy).toMatchObject({ name: 'S changed (copy)' });
    expect(copy.id).not.toBe('s');
    expect(plan.file.mocks.at(-1)).toMatchObject({ id: 'n', sceneId: copy.id });
    expect(plan.file.scenes.map((s) => s.id).slice(0, 2)).toEqual(['s', 'u']);
  });

  it('a replaced scene keeps its place and its mocks stay with it', () => {
    const incoming = mini([{ id: 'n', sceneId: 's' }], [{ id: 's', name: 'S2', enabled: false }]);
    const plan = planImport(saved(), incoming, { 'scene:s': 'replace' }, newId);
    expect(plan.file.scenes).toEqual([{ id: 's', name: 'S2', enabled: false }, { id: 'u', name: 'Scene u', enabled: true }]);
    expect(plan.file.mocks.at(-1)?.sceneId).toBe('s');
  });

  it('a mock whose scene is skipped and exists stays in that scene', () => {
    const incoming = mini([{ id: 'n', sceneId: 's' }], [{ id: 's', name: 'S2' }]);
    const plan = planImport(saved(), incoming, {}, newId);
    expect(plan.file.mocks.at(-1)?.sceneId).toBe('s');
    expect(plan.file.scenes.find((s) => s.id === 's')?.name).toBe('Scene s');
  });

  it('a mock whose scene is skipped and does not exist is added without a scene, with a note', () => {
    const incoming = mini([{ id: 'n', sceneId: 't' }, { id: 'k', sceneId: 't' }], [{ id: 't' }]);
    const plan = planImport(saved(), incoming, { 'scene:t': 'skip', 'mock:k': 'skip' }, newId);
    expect(plan.file.mocks.at(-1)).toMatchObject({ id: 'n' });
    expect(plan.file.mocks.at(-1)).not.toHaveProperty('sceneId');
    expect(plan.notes).toEqual({ 'mock:n': NO_SCENE_NOTE });
    expect(loadMockFile(plan.file).ok).toBe(true);
  });

  it('keyOf names items', () => {
    expect(keyOf('mock', 'x')).toBe('mock:x');
    expect(keyOf('scene', 'x')).toBe('scene:x');
  });
});

describe('AC-6: files that are refused', () => {
  const errors = (text: string) => {
    const r = parseImport(text);
    if (r.ok) throw new Error('should be refused');
    return r.errors;
  };

  it('not JSON', () => {
    expect(errors('{nope')[0]).toMatchObject({ path: '(file)' });
    expect(errors('{nope')[0]).toMatchObject({ code: 'SYNTAX', params: { syntax: 'JSON', detail: expect.any(String) } });
  });

  it('invalid, with paths', () => {
    const bad = { version: 1, scenes: [], mocks: [{ id: 'a', name: 'a', enabled: true, match: {}, response: { status: 99 } }] };
    expect(errors(JSON.stringify(bad))[0]?.path).toBe('mocks[0].response.status');
  });

  it('newer version', () => {
    expect(errors('{"version":2,"mocks":[],"scenes":[]}')[0]).toEqual({ path: 'version', code: 'NEWER_VERSION', params: { version: 2, current: 1 } });
  });

  it('over 10 MB', () => {
    expect(tooBig(MAX_IMPORT_BYTES)).toBe(false);
    expect(tooBig(MAX_IMPORT_BYTES + 1)).toBe(true);
    expect(errors(' '.repeat(MAX_IMPORT_BYTES) + 'x')[0]).toEqual({ path: '(file)', code: 'TOO_BIG', params: { mb: 10 } });
    // below it in characters, above it in UTF-8 bytes
    expect(errors(`"${'ż'.repeat(MAX_IMPORT_BYTES / 2)}"`)[0]).toEqual({ path: '(file)', code: 'TOO_BIG', params: { mb: 10 } });
  });

  it('a __proto__ key anywhere, with its path', () => {
    const text = '{"version":1,"scenes":[],"mocks":[{"id":"a","name":"a","enabled":true,"match":{},"response":{"status":200,"body":{"type":"merge-patch","patch":{"x":{"__proto__":{"y":1}}}}}}]}';
    const e = errors(text);
    expect(e).toEqual([{ path: 'mocks[0].response.body.patch.x.__proto__', code: 'PROTO_KEY', params: {} }]);
    expect(errors('{"__proto__":{},"version":1,"mocks":[],"scenes":[]}')[0]?.path).toBe('__proto__');
  });

  it('shows at most 50 errors', () => {
    const mocks = Array.from({ length: 80 }, (_, i) => ({ id: `m${i}`, name: 'x', enabled: true, match: {}, response: { status: 1 } }));
    expect(errors(JSON.stringify({ version: 1, scenes: [], mocks }))).toHaveLength(50);
  });

  it('an empty file says Nothing to import', () => {
    expect(errors('')).toEqual([{ path: '(file)', code: 'NOTHING_TO_IMPORT', params: {} }]);
    expect(errors(' \n\t ')[0]?.code).toBe('NOTHING_TO_IMPORT');
    expect(errors('{"version":1,"mocks":[],"scenes":[]}')[0]?.code).toBe('NOTHING_TO_IMPORT');
  });

  it('very deep data is refused, not a crash', () => {
    const r = parseImport(`{"version":1,"scenes":[],"mocks":[{"id":"a","name":"a","enabled":true,"match":{},"response":{"status":200,"body":{"type":"merge-patch","patch":${'['.repeat(200_000)}${']'.repeat(200_000)}}}}]}`);
    expect(r.ok).toBe(false);
  });

  it('accepts a good file, with a $schema and a byte order mark', () => {
    const text = `﻿${exportText(FILE())!.replace('{', '{"$schema":"x",')}`;
    expect(ids(parsed(text))).toEqual(['m1', 'm2', 'm3']);
  });

  it('an export parses back to the same data', () => {
    const f = FILE();
    expect(exportText(parsed(exportText(f)!))).toBe(exportText(f));
  });
});
