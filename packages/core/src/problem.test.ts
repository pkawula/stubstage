import { describe, expect, it } from 'vitest';
import * as v from 'valibot';
import * as formatEntry from './format-entry';
import * as detectEntry from './detect';
import * as harEntry from './har';
import { loadMockFile, parseImport, type LoadError } from './format-entry';
import { readOpenApi } from './openapi';
import { readAsyncApi } from './asyncapi';
import { readHar, readRecording } from './har';
import { detectImport } from './detect';

// AC-1: every refusal is a path, a code and values. No English sentence travels with it.
const refusals = (): LoadError[] => {
  const out: LoadError[] = [];
  const take = (r: { ok: boolean; errors?: LoadError[] }) => {
    if (r.ok) throw new Error('expected a refusal');
    out.push(...r.errors!);
  };
  take(loadMockFile('{nope'));
  take(loadMockFile({ version: 7, mocks: [], scenes: [] }));
  take(loadMockFile({ version: 1, scenes: [], mocks: [{ id: 'a', name: 'a', enabled: true, match: {}, sequence: { pick: 'order', cues: [] } }] }));
  take(parseImport(''));
  take(readOpenApi('{"paths":{}}'));
  take(readOpenApi('{"openapi":"3.0.0","info":{},"paths":{}}'));
  take(readAsyncApi('{"asyncapi":"1.0.0","channels":{}}'));
  take(readHar('{"log":{}}'));
  take(readRecording(null as never));
  const d = detectImport('{"a": 1,\n "b": }');
  if (d.kind !== 'invalid') throw new Error('expected invalid');
  out.push(d.error);
  return out;
};

describe('problems carry a code and values, no English (AC-1)', () => {
  it('has path, code and params and nothing else', () => {
    const all = refusals();
    expect(all.length).toBeGreaterThan(8);
    for (const e of all) {
      expect(Object.keys(e).sort(), JSON.stringify(e)).toEqual(['code', 'params', 'path']);
      expect(e.code).toMatch(/^[A-Z][A-Z0-9_]+$/);
    }
  });
  it('detect results have no message', () => {
    for (const t of ['hello', 'Order:\n  type: object\n', 'paths:\n  /a: {}\n', '{"a": 1,\n "b": }']) expect(detectImport(t)).not.toHaveProperty('message');
  });
});

// AC-6: the sentences are not in core any more.
describe('core exports no UI sentences (AC-6)', () => {
  it('the constants are gone', () => {
    const all = { ...formatEntry, ...detectEntry, ...harEntry } as Record<string, unknown>;
    for (const name of ['EXPORT_WARNING', 'TOO_BIG_MESSAGE', 'HAR_TOO_BIG_MESSAGE', 'UNKNOWN_MESSAGE', 'NOTHING_TO_IMPORT', 'NOT_HAR_MESSAGE', 'RECORDING_UNREADABLE', 'TOO_DEEP']) {
      expect(all[name], name).toBeUndefined();
    }
  });
});

// AC-5: valibot issues with no custom message map by type; the rest keep valibot's own words as `detail`.
describe('valibot issues without a custom message', () => {
  const schema = (s: v.GenericSchema) => ({ currentVersion: 1, schema: v.strictObject({ version: v.literal(1), x: s }) as v.GenericSchema<unknown, unknown> });
  const errs = (x: unknown, s: v.GenericSchema) => {
    const r = loadMockFile({ version: 1, x }, schema(s));
    if (r.ok) throw new Error('expected a refusal');
    return r.errors;
  };
  it('maps type, value, length, integer and finite issues', () => {
    expect(errs('a', v.number())).toEqual([{ path: 'x', code: 'WRONG_TYPE', params: { expected: 'number', received: '"a"' } }]);
    expect(errs(1, v.pipe(v.number(), v.minValue(5)))).toEqual([{ path: 'x', code: 'BAD_VALUE', params: { expected: '>=5', received: '1' } }]);
    expect(errs('', v.pipe(v.string(), v.minLength(1)))).toEqual([{ path: 'x', code: 'BAD_LENGTH', params: { expected: '>=1', received: '0' } }]);
    expect(errs(1.5, v.pipe(v.number(), v.integer()))).toEqual([{ path: 'x', code: 'NOT_INTEGER', params: { received: '1.5' } }]);
    expect(errs(Infinity, v.pipe(v.number(), v.finite()))).toEqual([{ path: 'x', code: 'NOT_FINITE', params: { received: 'Infinity' } }]);
  });
  it('anything else gets a fallback code with valibot words as detail', () => {
    expect(errs('nope', v.pipe(v.string(), v.email()))).toEqual([{ path: 'x', code: 'INVALID', params: { detail: 'Invalid email: Received "nope"' } }]);
  });
});
