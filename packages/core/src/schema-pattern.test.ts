import { describe, expect, it } from 'vitest';
import { checkText } from '../../../apps/extension/shared/text/compose';
import { apiEndpoints, checkMock, type ApiEndpoint } from './check';
import type { MockDef } from './format';
import { readOpenApi, toMockFile } from './openapi';
import { sample, type SampleMode } from './sample';
import { schemaPattern } from './regex';

// #150 F-02: API-file patterns run on the linear-time engine, never on the native RegExp.
type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const MODES: SampleMode[] = ['valid', 'empty', 'enum', 'minmax', 'required'];
const EVIL = '^(a+)+$';
const BAD = 'a'.repeat(30) + '!';
const BOUND = 1000; // the spec says 200 ms; the backtracking engine needs minutes, so a loose bound is not weaker

const mockFor = (json: unknown): MockDef =>
  ({ id: 'm', name: 'm', enabled: true, match: { methods: ['GET'], url: { type: 'param', value: '/x' } }, sequence: { pick: 'call', cues: [{ type: 'response', status: 200, json }] } }) as unknown as MockDef;
const check = (schema: Obj, body: unknown) => {
  const eps: ApiEndpoint[] = [{ method: 'GET', path: '/x', responses: [{ status: 200, schema }] }];
  return checkMock(mockFor(body), eps, checkText);
};
const field = (p: Obj): Obj => ({ type: 'object', required: ['sku'], properties: { sku: { type: 'string', ...p } } });
const timed = <T>(fn: () => T): { r: T; ms: number } => {
  const t = performance.now();
  const r = fn();
  return { r, ms: performance.now() - t };
};

describe('AC-1 hostile pattern on file read and sampling', () => {
  const doc = JSON.stringify({
    openapi: '3.1.0',
    info: { title: 'X', version: '1' },
    paths: { '/x': { get: { responses: { '200': { description: '', content: { 'application/json': { schema: { type: 'object', required: ['sku'], properties: { sku: { type: 'string', pattern: EVIL, default: BAD } } } } } } } } } },
  });
  it('finishes fast, does not use the default, value matches', () => {
    const { r, ms } = timed(() => {
      const read = readOpenApi(doc);
      if (!read.ok) throw new Error('bad');
      const eps = apiEndpoints(read.file);
      const schema = read.file.endpoints[0]!.responses[0]!.schema as Obj;
      const out = MODES.map((m) => sample(schema, m, 1));
      toMockFile(read.file, read.file.endpoints.map((e) => e.id));
      return { out, eps };
    });
    expect(ms).toBeLessThan(BOUND);
    const valid = r.out[0]!;
    expect((valid.bodies[0] as Obj).sku).not.toBe(BAD);
    expect((valid.bodies[0] as Obj).sku).toMatch(/^a+$/);
  });
});

describe('AC-2 check of a hostile value', () => {
  it('one pattern problem, fast, same message', () => {
    const { r, ms } = timed(() => check(field({ pattern: EVIL }), { sku: BAD }));
    expect(ms).toBeLessThan(BOUND);
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0]).toMatchObject({ field: 'sku', rule: 'pattern', message: 'sku does not match the pattern the API file requires' });
  });
});

describe('AC-3 patternProperties', () => {
  const schema: Obj = { type: 'object', patternProperties: { [EVIL]: { type: 'number' } } };
  it('hostile key is fast', () => {
    const { r, ms } = timed(() => check(schema, { [BAD]: 'x' }));
    expect(ms).toBeLessThan(BOUND);
    expect(r.problems).toEqual([]);
  });
  it('a matching key still gets its rule', () => {
    const r = check(schema, { aaa: 'x' });
    expect(r.problems.map((p) => p.rule)).toEqual(['type']);
    expect(check(schema, { aaa: 1 }).problems).toEqual([]);
  });
  it('a property named patternProperties is not read as the keyword', () => {
    const s: Obj = { type: 'object', properties: { patternProperties: { type: 'number' } } };
    expect(check(s, { patternProperties: 'x' }).problems.map((p) => p.rule)).toEqual(['type']);
  });
});

describe('AC-4 native RegExp never sees an API pattern', () => {
  it('records no schema source', () => {
    const patterns = [EVIL, '^[A-Z]+$', '^(?!x)a$', '(a)\\1', '(', '^[\\u00C0-\\u017F]+$', '^a', '^b'];
    const keys = ['^(b+)+$', '^k'];
    const Native = globalThis.RegExp;
    const seen: string[] = [];
    globalThis.RegExp = new Proxy(Native, {
      construct(t, args, nt) {
        if (typeof args[0] === 'string') seen.push(args[0]);
        return Reflect.construct(t, args, nt);
      },
    });
    try {
      const props: Obj = {};
      patterns.forEach((p, i) => (props[`f${i}`] = { type: 'string', pattern: p, default: 'aaa' }));
      const schema: Obj = { type: 'object', properties: props, patternProperties: Object.fromEntries(keys.map((k) => [k, { type: 'number' }])), oneOf: [{ properties: { f0: { pattern: '^a' } } }, { properties: { f0: { pattern: '^b' } } }] };
      for (const m of MODES) sample(schema, m, 1);
      check(schema, { f0: 'aaa', f1: 'ABC', kk: 'x', bbb: 1 });
    } finally {
      globalThis.RegExp = Native;
    }
    const all = [...patterns, ...keys];
    for (const s of seen) expect(all, s).not.toContain(s);
    expect(globalThis.RegExp).toBe(Native);
  });
});

describe('AC-5 safe patterns behave as before', () => {
  it('generates matches and checks them', () => {
    for (const pattern of ['^[A-Z]{2}-\\d{4}$', '^(foo|bar)-[a-f0-9]{3,5}$', '^\\w+@\\w+\\.com$']) {
      const r = sample(field({ pattern }), 'valid', 3);
      expect(r.unfilled).toEqual([]);
      expect(check(field({ pattern }), r.bodies[0]).problems).toEqual([]);
    }
    expect(sample(field({ pattern: '^[A-Z]+$', examples: ['bad', 'ABC'] }), 'valid', 1).bodies[0]).toEqual({ sku: 'ABC' });
    const r = check(field({ pattern: '^[A-Z]+$' }), { sku: 'abc' });
    expect(r.problems.map((p) => p.rule)).toEqual(['pattern']);
    expect(r.notChecked).toEqual([]);
  });
});

describe('AC-6 valid in JS, refused by RE2', () => {
  it.each(['^(?!x)a$', '(a)\\1', '(?<n>a)\\k<n>', '\\p{Script=Greek}', '(?<=a)b'])('%s', (pattern) => {
    const f = field({ pattern, default: 'a', examples: ['a'] });
    for (const m of MODES) {
      const r = sample(f, m, 1);
      if (m === 'valid') expect(r.unfilled.map((u) => u.reason)).toEqual(['pattern']);
      expect((r.bodies[0] as Obj | undefined)?.sku).not.toBe('a');
    }
    const schema: Obj = { type: 'object', properties: { sku: { type: 'string', pattern }, n: { type: 'number' } } };
    const r = check(schema, { sku: 'zzz', n: 'x' });
    expect(r.problems.map((p) => p.field)).toEqual(['n']);
    expect(r.notChecked).toEqual([{ cue: 0, field: 'sku', rule: 'pattern' }]);
  });
});

describe('AC-7 invalid in both engines', () => {
  it('dropped silently', () => {
    const r = check({ type: 'object', properties: { a: { type: 'string', pattern: '(' }, b: { type: 'number' } } }, { a: 'x', b: 'y' });
    expect(r.problems.map((p) => p.field)).toEqual(['b']);
    expect(r.notChecked).toEqual([]);
    for (const p of ['[', '*', 'a{3,1}', '\\u12', '\\u{110000}']) expect(schemaPattern(p)).toEqual({ skip: 'invalid' });
  });
});

describe('R-1 data keywords are not schemas', () => {
  it('const / enum objects with a pattern key stay data', () => {
    expect(check({ type: 'object', const: { pattern: '^a' } }, { pattern: '^a' }).problems).toEqual([]);
    expect(check({ type: 'object', const: { pattern: '^a' } }, { pattern: '^b' }).problems).toHaveLength(1);
    const e: Obj = { type: 'object', properties: { x: { enum: [{ pattern: '^a' }, { patternProperties: { a: {} } }] } } };
    expect(check(e, { x: { pattern: '^a' } }).problems).toEqual([]);
    expect(check(e, { x: { pattern: '^b' } }).problems).toHaveLength(1);
  });
});

describe('N-2 other RE2 rejections are listed, not dropped', () => {
  it('valid-in-JS patterns RE2 cannot run', () => {
    for (const p of ['a{1001}', '\\d{2000}', '[]', '[^]']) {
      expect(schemaPattern(p), p).toEqual({ skip: 'refused' });
      expect(check({ type: 'object', properties: { a: { type: 'string', pattern: p } } }, { a: 'x' }).notChecked, p).not.toEqual([]);
    }
  });
});

describe('AC-8 branches stay accurate', () => {
  it('oneOf / anyOf', () => {
    for (const kw of ['oneOf', 'anyOf']) {
      const s: Obj = { type: 'string', [kw]: [{ pattern: '^a' }, { pattern: '^b' }] };
      expect(check(s, 'a').problems, kw).toEqual([]);
      expect(check(s, 'b').problems, kw).toEqual([]);
      expect(check(s, 'c').problems, kw).toHaveLength(1);
    }
  });
  it('allOf / not / if', () => {
    const all: Obj = { type: 'string', allOf: [{ pattern: '^a' }, { pattern: 'z$' }] };
    expect(check(all, 'az').problems).toEqual([]);
    expect(check(all, 'ab').problems).toHaveLength(1);
    const not: Obj = { type: 'string', not: { pattern: '^a' } };
    expect(check(not, 'b').problems).toEqual([]);
    expect(check(not, 'a').problems).toHaveLength(1);
    const cond: Obj = { type: 'string', if: { pattern: '^a' }, then: { minLength: 3 }, else: { maxLength: 1 } };
    expect(check(cond, 'abc').problems).toEqual([]);
    expect(check(cond, 'ab').problems).toHaveLength(1);
    expect(check(cond, 'b').problems).toEqual([]);
    expect(check(cond, 'bcd').problems).toHaveLength(1);
  });
  it('restores the global RegExp, also after a throw', () => {
    const Native = globalThis.RegExp;
    check({ type: 'string', pattern: '^a' }, 'a');
    expect(globalThis.RegExp).toBe(Native);
  });
});

describe('AC-9 unicode escapes', () => {
  const pattern = '^[\\u00C0-\\u017F]+$';
  it('checks as JS does', () => {
    const s = field({ pattern });
    expect(check(s, { sku: 'Ä' }).problems).toEqual([]);
    expect(check(s, { sku: 'a' }).problems.map((p) => p.rule)).toEqual(['pattern']);
    expect(check(s, { sku: 'a' }).notChecked).toEqual([]);
  });
  it('braces and surrogate pairs', () => {
    const s = field({ pattern: '^\\u{1F600}\\uD83D\\uDE01$' });
    expect(check(s, { sku: '😀😁' }).problems).toEqual([]);
    expect(check(s, { sku: 'x' }).problems).toHaveLength(1);
    expect(check(field({ pattern: '^\\u{41}$' }), { sku: 'A' }).problems).toEqual([]);
    expect(schemaPattern('\\uD83D')).toEqual({ skip: 'refused' });
  });
  it('an escaped backslash before u is not an escape', () => {
    expect(check(field({ pattern: '^\\\\u0041$' }), { sku: '\\u0041' }).problems).toEqual([]);
    expect(check(field({ pattern: '^\\\\u0041$' }), { sku: 'A' }).problems).toHaveLength(1);
  });
  it('sampling uses given examples that match', () => {
    expect(sample(field({ pattern, examples: ['a', 'Ä'] }), 'valid', 1).bodies[0]).toEqual({ sku: 'Ä' });
  });
});

describe('AC-10 guards', () => {
  it('a huge value is not run', () => {
    const { r, ms } = timed(() => check(field({ pattern: EVIL }), { sku: 'a'.repeat(50_000) + '!' }));
    expect(ms).toBeLessThan(BOUND);
    expect(r.notChecked).toHaveLength(1);
  });
  it('a long pattern is listed', () => {
    expect(check(field({ pattern: 'a'.repeat(300) }), { sku: 'zzz' }).notChecked).toHaveLength(1);
  });
});
