import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { en } from '../../../apps/extension/shared/text/en';
import { apiEndpoints, applyFix, checkMock, checkMocks, linkMock, type ApiEndpoint } from './check';
import { readOpenApi } from './openapi';
import type { MockDef } from './format';

const text = en.check;
type Obj = Record<string, unknown>;

const ep = (method: string, path: string, responses: Obj[] = [], extra: Obj = {}): ApiEndpoint =>
  ({ method, path, responses: responses.map((r) => ({ status: 200, ...r })), ...extra }) as ApiEndpoint;
const mock = (over: Obj = {}, cues: unknown[] = [{ type: 'response', status: 200, json: {} }]): MockDef =>
  ({
    id: 'm1',
    name: 'm',
    enabled: true,
    match: { methods: ['GET'], url: { type: 'param', value: '/orders/:id' } },
    sequence: { pick: 'call', cues },
    ...over,
  }) as unknown as MockDef;
const withMatch = (m: Obj): MockDef => mock({ match: m });
const order: Obj = {
  type: 'object',
  required: ['id', 'total'],
  properties: {
    id: { type: 'integer' },
    total: { type: 'number', minimum: 0 },
    status: { enum: ['preparing', 'shipped', 'delivered'] },
    items: { type: 'array', items: { type: 'object', required: ['price'], properties: { price: { type: 'number' }, sku: { type: 'string', pattern: '^[A-Z]+$' } }, additionalProperties: false } },
  },
};
const endpoints = [ep('GET', '/v1/orders/{id}', [{ status: 200, schema: order, example: { id: 1, total: 5, status: 'shipped' } }, { status: 404 }]), ep('GET', '/v1/orders/mine', [{ status: 200 }]), ep('POST', '/v1/orders', [{ status: 201 }])];
const url = (value: string, type = 'param') => ({ methods: ['GET'], url: { type, value } });
const run = (m: MockDef, eps = endpoints) => checkMock(m, eps, text);
const ok = (json: unknown, status = 200) => mock({ match: url('/v1/orders/:id') }, [{ type: 'response', status, json }]);

describe('AC-1 linking', () => {
  it('matches segment by segment, any method case, origin and query ignored', () => {
    expect(linkMock(withMatch(url('/v1/orders/:id')), endpoints)?.path).toBe('/v1/orders/{id}');
    expect(linkMock(withMatch({ methods: ['get'], url: { type: 'exact', value: 'https://api.test/v1/orders/42?x=1' } }), endpoints)?.path).toBe('/v1/orders/{id}');
    expect(linkMock(withMatch({ methods: ['post'], url: { type: 'param', value: '/v1/orders' } }), endpoints)?.method).toBe('POST');
  });
  it('most literal segments wins', () => {
    expect(linkMock(withMatch(url('/v1/orders/mine')), endpoints)?.path).toBe('/v1/orders/mine');
    expect(linkMock(withMatch(url('/v1/orders/mine')), [...endpoints].reverse())?.path).toBe('/v1/orders/mine');
  });
  it('literals must be equal and segments non-empty', () => {
    expect(linkMock(withMatch(url('/v1/users/:id')), endpoints)).toBeUndefined();
    expect(linkMock(withMatch(url('/v1/orders/')), endpoints)).toBeUndefined();
    expect(linkMock(withMatch(url('/v1/orders/1/x')), endpoints)).toBeUndefined();
  });
});

describe('AC-2 not checked', () => {
  const states = (m: MockDef) => run(m).state;
  it.each([
    ['no url', mock({ match: { methods: ['GET'] } })],
    ['contains', withMatch(url('/orders', 'contains'))],
    ['wildcard', withMatch(url('/v1/orders/*', 'wildcard'))],
    ['regex', withMatch(url('orders', 'regex'))],
    ['no methods', withMatch({ url: { type: 'param', value: '/v1/orders/:id' } })],
    ['empty methods', withMatch({ methods: [], url: { type: 'param', value: '/v1/orders/:id' } })],
    ['no sequence', mock({ match: url('/v1/orders/:id'), sequence: undefined, response: { status: 200 } })],
    ['no response cues', mock({ match: url('/v1/orders/:id') }, [{ type: 'real' }])],
  ])('%s', (_n, m) => {
    const r = run(m);
    expect(r.state).toBe('not-checked');
    expect(r.problems).toEqual([]);
    expect(r.endpoint).toBeUndefined();
    expect(states(m)).toBe('not-checked');
  });
});

describe('AC-3 not in API file', () => {
  it('no endpoint for method + path', () => {
    expect(run(withMatch(url('/v1/users/:id'))).state).toBe('not-in-api');
    expect(run(withMatch({ methods: ['DELETE'], url: { type: 'param', value: '/v1/orders/:id' } })).state).toBe('not-in-api');
  });
});

describe('AC-4 what is checked', () => {
  it('unlisted status is a problem on status; listed status passes', () => {
    const r = run(ok({}, 500));
    expect(r.state).toBe('checked');
    expect(r.problems).toMatchObject([{ field: 'status', rule: 'status' }]);
    expect(run(ok({ id: 1, total: 1 }, 200)).problems).toEqual([]);
    expect(run(ok({}, 404)).problems).toEqual([]);
  });
  it('default response accepts other statuses and validates by its schema', () => {
    const eps = [ep('GET', '/v1/orders/{id}', [{ status: 200 }], { default: { schema: { type: 'object', required: ['error'] } } })];
    expect(run(ok({ error: 'x' }, 500), eps).problems).toEqual([]);
    expect(run(ok({}, 500), eps).problems).toMatchObject([{ field: 'error', rule: 'required' }]);
  });
  it('text, base64, stream, fault, real cues are not checked', () => {
    const m = mock({ match: url('/v1/orders/:id') }, [{ type: 'response', status: 200, text: 'nope' }, { type: 'response', status: 200, base64: 'AA==' }, { type: 'real' }, { type: 'fault', kind: 'network' }, { type: 'stream', status: 200 }]);
    expect(run(m).problems).toEqual([]);
  });
  it('a response with no schema is not checked', () => {
    expect(run(ok('anything', 404)).problems).toEqual([]);
  });
});

describe('AC-5 fields', () => {
  const r = run(ok({ id: 1, total: -1, status: 'lost', items: [{ price: 'x', extra: 1 }, {}] }));
  const by = (field: string) => r.problems.filter((p) => p.field === field);
  it('names each bad field once per rule, readable path, no parent duplicates', () => {
    expect(r.problems.map((p) => `${p.field}:${p.rule}`).sort()).toEqual(['items[0].extra:extra', 'items[0].price:type', 'items[1].price:required', 'status:enum', 'total:min']);
    expect(by('items')).toEqual([]);
  });
  it('root is body; status shown only with several cues', () => {
    expect(run(ok('x')).problems[0]).toMatchObject({ field: 'body', rule: 'type' });
    expect(r.problems.every((p) => p.status === undefined)).toBe(true);
    const m = mock({ match: url('/v1/orders/:id') }, [{ type: 'response', status: 200, json: { id: 1 } }, { type: 'response', status: 200, json: { id: 'a', total: 1 } }]);
    expect(run(m).problems).toMatchObject([
      { cue: 0, status: 200, field: 'total', rule: 'required' },
      { cue: 1, status: 200, field: 'id', rule: 'type' },
    ]);
  });
  it('repeated rule on one field is named once', () => {
    const eps = [ep('GET', '/v1/orders/{id}', [{ status: 200, schema: { type: 'object', properties: { a: { type: 'number', allOf: [{ type: 'string' }] } } } }])];
    expect(run(ok({ a: true }), eps).problems.filter((p) => p.field === 'a' && p.rule === 'type')).toHaveLength(1);
  });
});

describe('AC-6 messages', () => {
  const one = (schema: Obj, json: unknown) => {
    const r = run(ok(json), [ep('GET', '/v1/orders/{id}', [{ status: 200, schema }])]);
    expect(r.problems.length).toBeGreaterThan(0);
    return r.problems[0]!;
  };
  it('type with detail', () => {
    expect(one({ type: 'object', properties: { total: { type: 'number' } } }, { total: '49.90' })).toMatchObject({ message: 'must be a number', detail: 'This mock sends text: "49.90".' });
  });
  it('enum', () => {
    expect(one(order, { id: 1, total: 1, status: 'lost' })).toMatchObject({ message: 'must be one of preparing, shipped, delivered', detail: 'This mock sends “lost”. The real API never does.' });
  });
  it('required and extra', () => {
    expect(one({ type: 'object', required: ['id'] }, {})).toMatchObject({ field: 'id', message: 'is missing' });
    expect(one({ type: 'object', additionalProperties: false }, { z: 1 })).toMatchObject({ field: 'z', message: 'is not in the API file' });
  });
  it.each([
    ['min', { type: 'number', minimum: 3 }, 1, 'must be at least 3'],
    ['exclusive min', { type: 'number', exclusiveMinimum: 3 }, 3, 'must be more than 3'],
    ['max', { type: 'number', maximum: 3 }, 9, 'must be at most 3'],
    ['exclusive max', { type: 'number', exclusiveMaximum: 3 }, 3, 'must be less than 3'],
    ['minLength', { type: 'string', minLength: 3 }, 'a', 'must be at least 3 characters long'],
    ['maxLength', { type: 'string', maxLength: 1 }, 'abc', 'must be at most 1 character long'],
    ['minItems', { type: 'array', minItems: 2 }, [1], 'must have at least 2 items'],
    ['maxItems', { type: 'array', maxItems: 1 }, [1, 2], 'must have at most 1 item'],
    ['pattern', { type: 'string', pattern: '^a' }, 'b', 'does not match the pattern the API file requires'],
    ['format', { type: 'string', format: 'email' }, 'b', 'must be a valid email'],
    ['const', { const: 3 }, 4, 'must be 3'],
    ['null', { type: 'string' }, null, 'must not be null'],
    ['oneOf', { oneOf: [{ type: 'string' }, { type: 'number' }] }, true, 'matches none of the allowed shapes'],
    ['anyOf', { anyOf: [{ type: 'string' }, { type: 'number' }] }, true, 'matches none of the allowed shapes'],
    ['fallback', { type: 'array', uniqueItems: true }, [1, 1], 'breaks the rule “uniqueItems” in the API file'],
  ])('%s', (_n, schema, json, message) => {
    expect(one(schema, json)).toMatchObject({ field: 'body', message });
  });
  it('oneOf drops branch errors', () => {
    const r = run(ok(true), [ep('GET', '/v1/orders/{id}', [{ status: 200, schema: { oneOf: [{ type: 'string' }, { type: 'number' }] } }])]);
    expect(r.problems).toHaveLength(1);
  });
});

describe('AC-7 fixes', () => {
  const fixOf = (schema: Obj, json: unknown, example?: unknown) => run(ok(json), [ep('GET', '/v1/orders/{id}', [{ status: 200, schema, example }])]).problems[0]!;
  it('enum: example if allowed, else first', () => {
    expect(fixOf(order, { id: 1, total: 1, status: 'lost' }, { status: 'delivered' }).fix).toEqual({ label: 'Use “delivered”', path: ['status'], value: 'delivered' });
    expect(fixOf(order, { id: 1, total: 1, status: 'lost' }, { status: 'nope' }).fix?.value).toBe('preparing');
    expect(fixOf(order, { id: 1, total: 1, status: 'lost' }).fix?.value).toBe('preparing');
  });
  it('numeric string and number as string', () => {
    const s = { type: 'object', properties: { a: { type: 'number' }, b: { type: 'string' }, c: { type: 'number' } } };
    const r = run(ok({ a: '49.90', b: 49.9, c: 'abc' }), [ep('GET', '/v1/orders/{id}', [{ status: 200, schema: s }])]);
    const f = (field: string) => r.problems.find((p) => p.field === field)?.fix;
    expect(f('a')).toEqual({ label: 'Use 49.9', path: ['a'], value: 49.9 });
    expect(f('b')).toEqual({ label: 'Use "49.9"', path: ['b'], value: '49.9' });
    expect(f('c')).toBeUndefined();
  });
  it('other problems have no fix; applyFix sets by path without mutating', () => {
    expect(fixOf(order, { id: 1 }).fix).toBeUndefined();
    const body = { items: [{ a: 1 }, { a: 2 }], k: 1 };
    const out = applyFix(body, { path: ['items', 1, 'a'], value: 9 });
    expect(out).toEqual({ items: [{ a: 1 }, { a: 9 }], k: 1 });
    expect(body.items[1]).toEqual({ a: 2 });
    expect(applyFix(body, { path: [], value: 3 })).toBe(3);
  });
});

describe('AC-8 never throws', () => {
  const eps = (schema: Obj) => [ep('GET', '/v1/orders/{id}', [{ status: 200, schema }])];
  it('invalid pattern passes, the rest is checked', () => {
    const r = run(ok({ a: 'x', b: 'y' }), eps({ type: 'object', properties: { a: { type: 'string', pattern: '(' }, b: { type: 'number' } } }));
    expect(r.problems.map((p) => p.field)).toEqual(['b']);
    expect(r.notChecked).toEqual([]);
  });
  it('empty parts from skipped remote refs and unresolved refs pass', () => {
    const r = run(ok({ a: 1, b: 1 }), eps({ type: 'object', properties: { a: {}, b: { $ref: '#/$defs/Missing' }, c: { $ref: 'other.json#/X' } }, required: ['z'] }));
    expect(r.problems.map((p) => p.field)).toEqual(['z']);
  });
  it('long pattern is skipped and listed; rest checked', () => {
    const long = 'a'.repeat(300);
    const r = run(ok({ a: 'zzz', b: 'x' }), eps({ type: 'object', properties: { a: { type: 'string', pattern: long }, b: { type: 'number' } } }));
    expect(r.problems.map((p) => p.field)).toEqual(['b']);
    expect(r.notChecked).toEqual([{ cue: 0, field: 'a', rule: 'pattern' }]);
    expect(text.notCheckedPattern).toBe('not checked: pattern');
  });
  it('long value skips pattern, listed; other rules still run', () => {
    const big = 'x'.repeat(10_001);
    const r = run(ok({ items: [{ price: 1, sku: big }, { price: 'no' }] }), eps(order));
    expect(r.notChecked).toEqual([{ cue: 0, field: 'items[0].sku', rule: 'pattern' }]);
    expect(r.problems.map((p) => p.field).sort()).toEqual(['id', 'items[1].price', 'total']);
  });
  it('short value with a normal pattern is still checked', () => {
    const r = run(ok({ id: 1, total: 1, items: [{ price: 1, sku: 'abc' }] }), eps(order));
    expect(r.problems.map((p) => p.rule)).toEqual(['pattern']);
  });
  it('a slow pattern on a huge value is not run', () => {
    const t = Date.now();
    const r = run(ok({ items: [{ price: 1, sku: 'a'.repeat(50_000) + '!' }] }), eps({ type: 'object', properties: { items: { type: 'array', items: { type: 'object', properties: { sku: { type: 'string', pattern: '^(a+)+$' } } } } } }));
    expect(Date.now() - t).toBeLessThan(1000);
    expect(r.notChecked).toHaveLength(1);
  });
});

describe('with a real file', () => {
  it('reads default responses and links the lab-style endpoints', () => {
    const doc = JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'T', version: '1' },
      servers: [{ url: 'https://x.test/v1' }],
      paths: { '/orders/{id}': { get: { responses: { '200': { description: 'ok', content: { 'application/json': { schema: order, example: { id: 1, total: 2, status: 'shipped' } } } }, default: { description: 'err', content: { 'application/json': { schema: { type: 'object', required: ['message'] } } } } } } } },
    });
    const r = readOpenApi(doc);
    if (!r.ok) throw new Error('read');
    const eps = apiEndpoints(r.file);
    expect(eps[0]).toMatchObject({ method: 'GET', path: '/v1/orders/{id}' });
    expect(eps[0]!.default?.schema).toBeDefined();
    expect(JSON.parse(JSON.stringify(eps))).toEqual(eps);
    expect(run(ok({ id: 1, total: 2, status: 'lost' }), eps).problems[0]?.fix?.value).toBe('shipped');
    expect(run(ok({}, 500), eps).problems[0]).toMatchObject({ field: 'message', rule: 'required' });
  });
});

describe('AC-9 speed', () => {
  it('200 mocks against 100 endpoints in under 300 ms', () => {
    const schema = (i: number): Obj => ({ type: 'object', required: ['id', 'name'], properties: { id: { type: 'integer' }, name: { type: 'string', minLength: 1 }, tags: { type: 'array', items: { type: 'string' } }, kind: { enum: ['a', 'b', `k${i}`] }, nested: { type: 'object', properties: { n: { type: 'number' } } } } });
    const eps = Array.from({ length: 100 }, (_, i) => ep('GET', `/v1/r${i}/{id}`, [{ status: 200, schema: schema(i) }, { status: 404 }]));
    const mocks = Array.from({ length: 200 }, (_, i) => ({ ...mock({ match: url(`/v1/r${i % 100}/:id`) }, [{ type: 'response', status: 200, json: { id: i, name: i % 3 ? 'ok' : '', tags: ['a', 'b'], kind: 'a', nested: { n: i } } }]), id: `m${i}` }));
    checkMocks(mocks, eps, text); // warm-up: JIT and first validators
    const fresh = eps.map((e) => ({ ...e, responses: e.responses.map((r) => (r.schema ? { ...r, schema: JSON.parse(JSON.stringify(r.schema)) } : r)) }));
    const best = Math.min(
      ...[0, 1, 2].map(() => {
        const t = performance.now();
        checkMocks(mocks, fresh, text);
        return performance.now() - t;
      }),
    );
    expect(checkMocks(mocks, eps, text).filter((c) => c.problems.length > 0)).toHaveLength(67);
    expect(best).toBeLessThan(300);
  });
});

describe('subpath', () => {
  it('check is its own entry, not in the main export', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { exports: Record<string, string>; dependencies: Record<string, string> };
    expect(pkg.exports['./check']).toBe('./src/check.ts');
    expect(pkg.dependencies['@cfworker/json-schema']).toBe('4.1.7');
    expect(readFileSync(new URL('./index.ts', import.meta.url), 'utf8')).not.toMatch(/check|cfworker/);
  });
});

const resp = (schema: Obj) => ({ description: 'r', content: { 'application/json': { schema } } });
const fileEps = (doc: Obj) => {
  const r = readOpenApi(JSON.stringify(doc));
  if (!r.ok) throw new Error('read');
  return apiEndpoints(r.file);
};
const base = { info: { title: 'T', version: '1' } };
const mk = (status: number, json: unknown) => mock({ match: url('/things') }, [{ type: 'response', status, json }]);
const thing = { type: 'object', required: ['id'], properties: { id: { type: 'integer' } } };

describe('range statuses (2XX)', () => {
  const eps = (responses: Obj) => fileEps({ ...base, openapi: '3.0.3', paths: { '/things': { get: { responses } } } });

  it('2XX covers 201 and 204, other classes are still flagged', () => {
    const e = eps({ '2XX': resp(thing) });
    expect(run(mk(201, { id: 1 }), e).problems).toEqual([]);
    expect(run(mk(204, { id: 1 }), e).problems).toEqual([]);
    expect(run(mk(404, { id: 1 }), e).problems[0]).toMatchObject({ field: 'status', rule: 'status' });
  });
  it('4XX and 5XX cover their class', () => {
    const e = eps({ '200': resp(thing), '4XX': resp(thing), '5xx': resp(thing) });
    expect(run(mk(404, { id: 1 }), e).problems).toEqual([]);
    expect(run(mk(503, { id: 1 }), e).problems).toEqual([]);
    expect(run(mk(302, { id: 1 }), e).problems[0]?.rule).toBe('status');
  });
  it('exact beats range', () => {
    const e = eps({ '201': resp({ type: 'object', required: ['made'] }), '2XX': resp(thing) });
    expect(run(mk(201, { id: 1 }), e).problems[0]).toMatchObject({ field: 'made', rule: 'required' });
    expect(run(mk(202, { id: 1 }), e).problems).toEqual([]);
  });
  it('range schema validates the body', () => {
    const e = eps({ '2XX': resp(thing) });
    expect(run(mk(201, {}), e).problems[0]).toMatchObject({ field: 'id', rule: 'required' });
  });
  it('2XX and 200 both present: 200 exact, 2XX for the rest; reader output unchanged', () => {
    const e = eps({ '200': resp({ type: 'object', required: ['a'] }), '2XX': resp(thing) });
    expect(run(mk(200, {}), e).problems[0]).toMatchObject({ field: 'a' });
    expect(run(mk(201, {}), e).problems[0]).toMatchObject({ field: 'id' });
    const r = readOpenApi(JSON.stringify({ ...base, openapi: '3.0.3', paths: { '/things': { get: { responses: { '200': resp(thing), '2XX': resp(thing) } } } } }));
    if (!r.ok) throw new Error('read');
    expect(r.file.endpoints[0]!.statuses).toEqual([200]);
  });
  it('exact beats range beats default', () => {
    const e = eps({ '2XX': resp(thing), default: resp({ type: 'object', required: ['message'] }) });
    expect(run(mk(201, {}), e).problems[0]).toMatchObject({ field: 'id' });
    expect(run(mk(500, {}), e).problems[0]).toMatchObject({ field: 'message' });
  });
});

describe('additionalProperties: false from real 3.0 / 2.0 files', () => {
  const schema = {
    type: 'object',
    additionalProperties: false,
    properties: { id: { type: 'integer' }, inner: { type: 'object', additionalProperties: false, properties: { a: { type: 'string' } } }, list: { type: 'array', items: { type: 'object', additionalProperties: false } }, maybe: { type: 'object', nullable: true, additionalProperties: false, properties: { z: { type: 'string' } } }, ref: { $ref: '#/components/schemas/Ref' } },
  };
  const ref = { type: 'object', additionalProperties: false, properties: { r: { type: 'string' } } };
  const o3 = { ...base, openapi: '3.0.3', paths: { '/things': { get: { responses: { '200': resp(schema) } } } }, components: { schemas: { Ref: ref } } };
  const s2 = { swagger: '2.0', ...base, produces: ['application/json'], paths: { '/things': { get: { responses: { '200': { description: 'r', schema: { ...schema, properties: { ...schema.properties, ref: { $ref: '#/definitions/Ref' } } } } } } } }, definitions: { Ref: ref } };
  for (const [name, doc] of [['OpenAPI 3.0', o3], ['Swagger 2.0', s2]] as const) {
    it(`${name}: extra fields are reported at every closed object`, () => {
      const e = fileEps(doc);
      expect(run(mk(200, { id: 1, x: 1 }), e).problems).toEqual([expect.objectContaining({ field: 'x', rule: 'extra' })]);
      expect(run(mk(200, { inner: { a: 'a', b: 1 } }), e).problems).toEqual([expect.objectContaining({ field: 'inner.b', rule: 'extra' })]);
      expect(run(mk(200, { list: [{ q: 1 }] }), e).problems).toEqual([expect.objectContaining({ field: 'list[0].q', rule: 'extra' })]);
      expect(run(mk(200, { ref: { r: 'a', s: 1 } }), e).problems).toEqual([expect.objectContaining({ field: 'ref.s', rule: 'extra' })]);
      expect(run(mk(200, { id: 1, inner: { a: 'a' } }), e).problems).toEqual([]);
    });
  }
  it('nullable object keeps its closed shape', () => {
    const e = fileEps(o3);
    expect(run(mk(200, { maybe: { z: 'a', y: 1 } }), e).problems).toEqual([expect.objectContaining({ field: 'maybe.y', rule: 'extra' })]);
    expect(run(mk(200, { maybe: null }), e).problems).toEqual([]);
  });
  it('reader schema output is unchanged ({} where the file said false)', () => {
    const r = readOpenApi(JSON.stringify(o3));
    if (!r.ok) throw new Error('read');
    expect(r.file.endpoints[0]!.responses[0]!.schema).toMatchObject({ additionalProperties: {} });
  });
  it('3.1 keeps false in the schema itself', () => {
    const e = fileEps({ ...o3, openapi: '3.1.0' });
    expect(run(mk(200, { x: 1 }), e).problems).toEqual([expect.objectContaining({ field: 'x', rule: 'extra' })]);
  });
});
