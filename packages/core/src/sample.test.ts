import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkText } from '../../../apps/extension/shared/text/compose';
import { apiEndpoints, checkMock, type ApiEndpoint } from './check';
import type { MockDef } from './format';
import { readOpenApi, toMockFile } from './openapi';
import { sample, type SampleMode } from './sample';

type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const MODES: SampleMode[] = ['valid', 'empty', 'enum', 'minmax', 'required'];

const mockFor = (json: unknown): MockDef =>
  ({ id: 'm', name: 'm', enabled: true, match: { methods: ['GET'], url: { type: 'param', value: '/x' } }, sequence: { pick: 'call', cues: [{ type: 'response', status: 200, json }] } }) as unknown as MockDef;
/** The problems #26 finds in `body` against `schema` (the body is checked as a response of GET /x). */
const problems = (schema: Obj, body: unknown) => {
  const eps: ApiEndpoint[] = [{ method: 'GET', path: '/x', responses: [{ status: 200, schema }] }];
  const r = checkMock(mockFor(body), eps, checkText);
  expect(r.state).toBe('checked');
  return r.problems.map((p) => `${p.field}: ${p.message}`);
};
const passes = (schema: Obj, mode: SampleMode, seed = 1) => {
  const r = sample(schema, mode, seed);
  expect(r.available, `${mode} available`).toBe(true);
  expect(r.bodies.length).toBeGreaterThan(0);
  for (const b of r.bodies) expect(problems(schema, b), `${mode} seed ${seed}: ${JSON.stringify(b).slice(0, 300)}`).toEqual([]);
  return r;
};

const SHOP: Obj = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  required: ['id', 'name', 'createdAt', 'kind'],
  properties: {
    id: { type: 'string', format: 'uuid' },
    name: { type: 'string', minLength: 3, maxLength: 20 },
    createdAt: { type: 'string', format: 'date-time' },
    day: { type: 'string', format: 'date' },
    at: { type: 'string', format: 'time' },
    email: { type: 'string', format: 'email' },
    site: { type: 'string', format: 'uri' },
    host: { type: 'string', format: 'hostname' },
    ip4: { type: 'string', format: 'ipv4' },
    ip6: { type: 'string', format: 'ipv6' },
    qty: { type: 'integer', minimum: 1, maximum: 10 },
    price: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 100, multipleOf: 0.05 },
    rate: { type: 'number', minimum: 0, maximum: 1 },
    step: { type: 'integer', multipleOf: 5, minimum: 10, maximum: 50 },
    stock: { type: 'integer', exclusiveMinimum: 3 },
    state: { enum: ['new', 'paid', 'shipped'] },
    kind: { const: 'order' },
    tags: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 4, uniqueItems: true },
    flags: { type: 'array', items: { type: 'boolean' }, uniqueItems: true, minItems: 1, maxItems: 2 },
    note: { type: ['string', 'null'] },
    address: { $ref: '#/$defs/Address' },
    pet: { oneOf: [{ $ref: '#/$defs/Cat' }, { $ref: '#/$defs/Dog' }] },
    extra: { anyOf: [{ type: 'string' }, { type: 'integer' }] },
    merged: { allOf: [{ $ref: '#/$defs/Base' }, { type: 'object', required: ['n'], properties: { n: { type: 'integer', minimum: 0 } } }] },
    strict: { type: 'object', properties: { a: { type: 'string' } }, additionalProperties: false },
    lines: { type: 'array', items: { $ref: '#/$defs/Line' } },
  },
  $defs: {
    Address: { type: 'object', required: ['city'], properties: { city: { type: 'string' }, zip: { type: 'string' } } },
    Cat: { type: 'object', required: ['kind', 'lives'], properties: { kind: { const: 'cat' }, lives: { type: 'integer', minimum: 1, maximum: 9 } }, additionalProperties: false },
    Dog: { type: 'object', required: ['kind'], properties: { kind: { const: 'dog' }, bark: { type: 'boolean' } }, additionalProperties: false },
    Base: { type: 'object', required: ['label'], properties: { label: { type: 'string', minLength: 1 }, weight: { type: 'number', minimum: 0 } } },
    Line: { type: 'object', required: ['price'], properties: { price: { type: 'number', minimum: 0 }, unit: { enum: ['kg', 'pcs'] } } },
  },
};
// The #26 fixture (check.test.ts): required, enum, pattern, closed items.
const ORDER: Obj = {
  type: 'object',
  required: ['id', 'total'],
  properties: {
    id: { type: 'integer' },
    total: { type: 'number', minimum: 0 },
    status: { enum: ['preparing', 'shipped', 'delivered'] },
    items: { type: 'array', items: { type: 'object', required: ['price'], properties: { price: { type: 'number' }, sku: { type: 'string', pattern: '^[A-Z]+$' } }, additionalProperties: false } },
  },
};

describe('AC-1 valid', () => {
  it('fills every property of every fixture and passes the check, for many seeds', () => {
    for (let seed = 1; seed <= 30; seed++) {
      const body = passes(SHOP, 'valid', seed).bodies[0] as Obj;
      expect(Object.keys(body).sort()).toEqual(Object.keys(SHOP.properties).sort());
      passes(ORDER, 'valid', seed);
    }
  });
  it('honors format, const, enum, bounds, uniqueness and closed objects', () => {
    const b = sample(SHOP, 'valid', 7).bodies[0] as Obj;
    expect(b.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(b.createdAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/);
    expect(b.email).toMatch(/^[^@\s]+@[^@\s]+$/);
    expect(b.kind).toBe('order');
    expect(['new', 'paid', 'shipped']).toContain(b.state);
    expect(b.qty).toBeGreaterThanOrEqual(1);
    expect(b.qty).toBeLessThanOrEqual(10);
    expect(Number.isInteger(b.step / 5)).toBe(true);
    expect(b.price).toBeGreaterThan(0);
    expect(b.price).toBeLessThan(100);
    expect(b.stock).toBeGreaterThan(3);
    expect(new Set(b.tags).size).toBe(b.tags.length);
    expect(b.name.length).toBeGreaterThanOrEqual(3);
    expect(b.name.length).toBeLessThanOrEqual(20);
    expect(Object.keys(b.strict)).toEqual(['a']);
    expect(b.merged).toHaveProperty('label');
    expect(b.merged).toHaveProperty('n');
    expect(b.pet.kind === 'cat' ? 'lives' in b.pet : 'lives' in b.pet === false).toBe(true);
    expect(b.note === null || typeof b.note === 'string').toBe(true);
  });
  it('picks exactly one oneOf branch and any anyOf branch', () => {
    const kinds = new Set<string>();
    for (let seed = 1; seed <= 40; seed++) kinds.add((sample(SHOP, 'valid', seed).bodies[0] as Obj).pet.kind);
    expect([...kinds].sort()).toEqual(['cat', 'dog']);
  });
  it('does not use default or examples for non-pattern fields', () => {
    const s = { type: 'object', required: ['a'], properties: { a: { type: 'integer', minimum: 1, maximum: 1000, default: 5, examples: [6] } } };
    const seen = new Set<unknown>();
    for (let seed = 1; seed <= 10; seed++) seen.add((sample(s, 'valid', seed).bodies[0] as Obj).a);
    expect(seen.size).toBeGreaterThan(1);
  });
  it('handles a root that is an array, scalar or type array', () => {
    for (const s of [{ type: 'array', items: { type: 'integer' } }, { type: 'string', format: 'email' }, { type: ['integer', 'null'] }, { type: 'boolean' }, { enum: [1, 2] }, { const: 3 }]) {
      for (const m of MODES) {
        const r = sample(s, m, 3);
        for (const b of r.bodies) expect(problems(s, b)).toEqual([]);
      }
    }
  });
  it('tuples and tight number grids', () => {
    const s = { type: 'array', prefixItems: [{ type: 'string' }, { type: 'integer' }], items: false, minItems: 2, maxItems: 2 };
    expect(sample(s, 'valid', 1).bodies[0]).toEqual([expect.any(String), expect.any(Number)]);
    passes(s, 'valid');
    passes({ type: 'number', minimum: 0.07, maximum: 0.07 }, 'valid');
    passes({ type: 'number', multipleOf: 0.01, minimum: 0.01, maximum: 0.09 }, 'minmax');
  });
});

describe('AC-2 empty', () => {
  it('sets every nullable field to null and passes', () => {
    const s: Obj = {
      type: 'object',
      required: ['a'],
      properties: { a: { type: ['string', 'null'] }, b: { anyOf: [{ type: 'integer' }, { type: 'null' }] }, c: { type: 'integer' }, d: { const: null }, n: { type: 'object', properties: { x: { type: ['integer', 'null'] }, y: { type: 'string' } } } },
    };
    const r = passes(s, 'empty');
    const body = r.bodies[0] as Obj;
    expect(body).toMatchObject({ a: null, b: null, d: null });
    expect(typeof body.c).toBe('number');
    expect(body.n.x).toBeNull();
    expect(typeof body.n.y).toBe('string');
  });
  it('is unavailable when nothing is nullable', () => {
    const r = sample(ORDER, 'empty', 1);
    expect(r.available).toBe(false);
    expect(r.bodies).toEqual([]);
  });
  it('nullable shop fixture passes', () => {
    for (let seed = 1; seed <= 10; seed++) passes(SHOP, 'empty', seed);
  });
});

describe('AC-3 enum', () => {
  it('one body per value of the first enum field, others as valid', () => {
    const r = passes(SHOP, 'enum', 4);
    expect(r.field).toBe('state');
    expect(r.values).toEqual(['new', 'paid', 'shipped']);
    expect(r.bodies.map((b) => (b as Obj).state)).toEqual(['new', 'paid', 'shipped']);
    const rest = r.bodies.map((b) => ({ ...(b as Obj), state: undefined }));
    expect(rest[1]).toEqual(rest[0]);
    expect(rest[2]).toEqual(rest[0]);
  });
  it('first in depth-first document order, also inside arrays', () => {
    const r = passes({ type: 'object', required: ['list', 'top'], properties: { list: { type: 'array', minItems: 1, items: { type: 'object', required: ['u'], properties: { u: { enum: ['a', 'b'] } } } }, top: { enum: [1, 2, 3] } } }, 'enum');
    expect(r.field).toBe('list[0].u');
    expect(r.bodies.map((b) => (b as Obj).list[0].u)).toEqual(['a', 'b']);
  });
  it('at most 20 bodies and unavailable without an enum', () => {
    const many = { type: 'object', required: ['e'], properties: { e: { enum: Array.from({ length: 30 }, (_, i) => `v${i}`) } } };
    const r = passes(many, 'enum');
    expect(r.bodies).toHaveLength(20);
    expect(sample({ type: 'object', properties: { a: { type: 'string' } } }, 'enum', 1)).toMatchObject({ available: false, bodies: [] });
  });
});

describe('AC-4 minmax', () => {
  it('smallest and largest, both pass', () => {
    const r = passes(SHOP, 'minmax');
    expect(r.bodies).toHaveLength(2);
    const [lo, hi] = r.bodies as Obj[];
    expect(lo!.qty).toBe(1);
    expect(hi!.qty).toBe(10);
    expect(lo!.rate).toBe(0);
    expect(hi!.rate).toBe(1);
    expect(lo!.step).toBe(10);
    expect(hi!.step).toBe(50);
    expect(lo!.price).toBe(0.05);
    expect(hi!.price).toBe(99.95);
    expect(lo!.stock).toBe(4);
    expect(lo!.name).toHaveLength(3);
    expect(hi!.name).toHaveLength(20);
    expect(lo!.tags).toHaveLength(2);
    expect(hi!.tags).toHaveLength(4);
    expect(lo!.merged.n).toBe(0);
  });
  it('unbounded sides use the valid value; caps 10,000 chars and 100 items', () => {
    const s: Obj = { type: 'object', required: ['n', 's', 'l'], properties: { n: { type: 'integer', minimum: 5 }, s: { type: 'string', minLength: 0, maxLength: 100_000 }, l: { type: 'array', items: { type: 'integer' }, minItems: 0, maxItems: 1000 } } };
    const valid = sample(s, 'valid', 9).bodies[0] as Obj;
    const [lo, hi] = passes(s, 'minmax', 9).bodies as Obj[];
    expect(hi!.s).toHaveLength(10_000);
    expect(hi!.l).toHaveLength(100);
    expect(lo!.s).toHaveLength(0);
    expect(lo!.l).toEqual([]);
    expect(lo!.n).toBe(5);
    expect(hi!.n).toBe(valid.n);
  });
});

describe('#92 AC-4 minmax with nothing to bound', () => {
  it('two equal bodies: not available', () => {
    for (const s of [
      { type: 'object', properties: { ok: { type: 'boolean' }, name: { type: 'string' }, n: { type: 'integer' }, l: { type: 'array', items: { type: 'string' } } } },
      { type: 'string', format: 'email' },
      { type: 'object', properties: { n: { type: 'integer', minimum: 3, maximum: 3 } } },
    ]) {
      const r = sample(s, 'minmax', 5);
      expect(r.available, JSON.stringify(s)).toBe(false);
      expect(r.bodies).toEqual([]);
      expect(r.unfilled, JSON.stringify(s)).toEqual([]);
    }
  });
  it('#92 AC-15 N-1: a schema that makes the generator throw is not available, and says so in unfilled (unlike no bounds)', () => {
    const bad = {
      get type(): string {
        throw new Error('boom');
      },
    };
    const r = sample(bad, 'minmax', 5);
    expect(r).toEqual({ available: false, bodies: [], unfilled: [{ path: 'body', reason: 'impossible' }] });
  });
  it('a schema with a bound still gives two different bodies', () => {
    for (const s of [SHOP, { type: 'object', required: ['t'], properties: { t: { type: 'array', items: { type: 'integer' }, maxItems: 4 } } }, { type: 'object', required: ['s'], properties: { s: { type: 'string', minLength: 2 } } }]) {
      const r = passes(s, 'minmax', 5);
      expect(r.bodies).toHaveLength(2);
      expect(r.bodies[0]).not.toEqual(r.bodies[1]);
    }
  });
});

describe('AC-5 required', () => {
  it('only required properties at every level', () => {
    const r = passes(SHOP, 'required');
    const b = r.bodies[0] as Obj;
    expect(Object.keys(b).sort()).toEqual(['createdAt', 'id', 'kind', 'name']);
    const o = passes({ type: 'object', required: ['a'], properties: { a: { type: 'object', required: ['b'], properties: { b: { type: 'integer' }, c: { type: 'integer' } } }, z: { type: 'string' } } }, 'required').bodies[0];
    expect(o).toEqual({ a: { b: expect.any(Number) } });
    const arr = sample(ORDER, 'required', 1).bodies[0] as Obj;
    expect(Object.keys(arr).sort()).toEqual(['id', 'total']);
  });
});

describe('AC-6 seeds', () => {
  it('same schema + mode + seed gives equal output; seeds 1 and 2 differ', () => {
    for (const m of MODES) {
      expect(sample(SHOP, m, 5)).toEqual(sample(SHOP, m, 5));
      expect(sample(SHOP, m, 0)).toEqual(sample(SHOP, m, 0));
    }
    expect(sample(SHOP, 'valid', 1).bodies).not.toEqual(sample(SHOP, 'valid', 2).bodies);
    expect(sample(SHOP, 'valid', 4294967295).bodies).not.toEqual(sample(SHOP, 'valid', 1).bodies);
  });
  it('does not change the schema', () => {
    const copy = JSON.stringify(SHOP);
    for (const m of MODES) sample(SHOP, m, 3);
    expect(JSON.stringify(SHOP)).toBe(copy);
  });
});

describe('AC-7 pattern', () => {
  const field = (p: Obj): Obj => ({ type: 'object', required: ['sku'], properties: { sku: { type: 'string', ...p } } });
  it('uses examples, then default, then enum when they match', () => {
    expect(sample(field({ pattern: '^[A-Z]+$', examples: ['bad', 'ABC'] }), 'valid', 1).bodies[0]).toEqual({ sku: 'ABC' });
    expect(sample(field({ pattern: '^[A-Z]+$', default: 'XY' }), 'valid', 1).bodies[0]).toEqual({ sku: 'XY' });
    expect(sample(field({ pattern: '^[A-Z]+$', default: 'xy', enum: ['QQ', 'zz'] }), 'valid', 1).bodies[0]).toEqual({ sku: 'QQ' });
  });
  it.each([
    ['^[A-Z]{2}-\\d{4}$'],
    ['^(foo|bar)-[a-f0-9]{3,5}$'],
    ['^\\w+@\\w+\\.com$'],
    ['^(?:ab)+c?$'],
    ['^[^0-9\\s]{3}$'],
    ['^\\+?\\d{1,3}( \\d{2,3}){1,3}$'],
    ['abc.\\.x*y+z?'],
    ['^a{2,}b{0,2}$'],
    ['^[a-z0-9_-]+$'],
    ['^\\S{4}\\D$'],
  ])('generates a match for %s', (pattern) => {
    for (let seed = 1; seed <= 12; seed++) {
      const r = sample(field({ pattern }), 'valid', seed);
      expect(r.unfilled).toEqual([]);
      const v = (r.bodies[0] as Obj).sku as string;
      expect(new RegExp(pattern, 'u').test(v), `${pattern} vs ${v}`).toBe(true);
      expect(problems(field({ pattern }), r.bodies[0])).toEqual([]);
    }
  });
  it('respects length bounds with a pattern, or reports it', () => {
    const r = sample(field({ pattern: '^[a-z]+$', minLength: 4, maxLength: 6 }), 'valid', 2);
    const v = (r.bodies[0] as Obj).sku as string;
    expect(r.unfilled).toEqual([]);
    expect(v.length).toBeGreaterThanOrEqual(4);
    expect(v.length).toBeLessThanOrEqual(6);
  });
  it('does not use RegExp to generate', () => {
    const real = globalThis.RegExp;
    globalThis.RegExp = new Proxy(real, {
      construct() {
        throw new Error('RegExp used');
      },
      apply() {
        throw new Error('RegExp used');
      },
    });
    try {
      const r = sample(field({ pattern: '^[A-Z]{2}-\\d{4}$' }), 'valid', 1);
      expect(r.unfilled).toEqual([]);
      expect((r.bodies[0] as Obj).sku).toHaveLength(7);
    } finally {
      globalThis.RegExp = real;
    }
  });
  it('lists fields it cannot fill and never throws', () => {
    const s: Obj = { type: 'object', required: ['items'], properties: { items: { type: 'array', minItems: 1, maxItems: 1, items: { type: 'object', required: ['sku'], properties: { sku: { type: 'string', pattern: '^(?=.*\\d)(?=.*[a-z]).{8}$' } } } } } };
    const r = sample(s, 'valid', 1);
    expect(r.unfilled).toEqual([{ path: 'items[0].sku', reason: 'pattern' }]);
    expect(typeof (r.bodies[0] as Obj).items[0].sku).toBe('string');
    for (const pattern of ['(', '[', '*', '(?<n>a)\\k<n>', '\\1(a)', '\\p{L}+', 'a{3,1}', '(a{1000}){1000}', '^(a+)+$'.repeat(40), '\\', '[z-a]', '(?i)x']) {
      for (const m of MODES) expect(() => sample(field({ pattern }), m, 1)).not.toThrow();
    }
    expect(sample(field({ pattern: '(' }), 'valid', 1).unfilled).toEqual([{ path: 'sku', reason: 'pattern' }]);
    expect(sample(field({ pattern: '^(?!x)a$' }), 'valid', 1).unfilled.map((u) => u.reason)).toEqual(['pattern']);
  });
});

describe('AC-8 limits', () => {
  const depthOf = (x: unknown): number => (typeof x === 'object' && x !== null ? 1 + Math.max(0, ...Object.values(x).map(depthOf)) : 0);
  const count = (x: unknown): number => (typeof x === 'object' && x !== null ? 1 + Object.values(x).reduce((n: number, v) => n + count(v), 0) : 1);
  it('self-reference: optional recursion stops early, required recursion is unfilled', () => {
    const tree: Obj = { $ref: '#/$defs/T', $defs: { T: { type: 'object', required: ['v'], properties: { v: { type: 'integer' }, kids: { type: 'array', items: { $ref: '#/$defs/T' } }, parent: { $ref: '#/$defs/T' } } } } };
    for (const m of MODES) {
      const r = sample(tree, m, 1);
      for (const b of r.bodies) expect(count(b)).toBeLessThanOrEqual(2000);
      if (m === 'valid') expect(r.unfilled).toEqual([]);
    }
    const chain: Obj = { $ref: '#/$defs/N', $defs: { N: { type: 'object', required: ['next'], properties: { next: { $ref: '#/$defs/N' } } } } };
    const r = sample(chain, 'valid', 1);
    expect(r.unfilled.length).toBeGreaterThan(0);
    expect(r.unfilled[0]!.reason).toBe('depth');
    expect(depthOf(r.bodies[0])).toBeLessThanOrEqual(10);
  });
  it('empty parts, skipped remote refs, true and false never throw', () => {
    const s: Obj = { type: 'object', required: ['a', 'b', 'c', 'd'], properties: { a: {}, b: true, c: false, d: { $ref: 'https://x.test/p.json#/Pet' }, e: { $ref: '#/$defs/Missing' }, f: { allOf: [{}, { type: 'string' }] } } };
    for (const m of MODES) expect(() => sample(s, m, 1)).not.toThrow();
    const r = sample(s, 'valid', 1);
    const b = r.bodies[0] as Obj;
    expect(b.a).toEqual({});
    expect(b.b).toEqual({});
    expect(b.d).toEqual({});
    expect(typeof b.f).toBe('string');
    expect(r.unfilled.map((u) => u.path)).toEqual(['c']);
    expect(() => sample(true, 'valid', 1)).not.toThrow();
    expect(sample(false, 'valid', 1).unfilled).toHaveLength(1);
    expect(() => sample(null, 'valid', 1)).not.toThrow();
    expect(() => sample({ allOf: [{ $ref: '#' }] }, 'valid', 1)).not.toThrow();
    expect(() => sample({ type: 'object', properties: { a: { $ref: '#/properties/a' } }, required: ['a'] }, 'valid', 1)).not.toThrow();
  });
  it('a wide, deep schema stays within the node budget', () => {
    const level = (n: number): Obj => (n === 0 ? { type: 'string' } : { type: 'array', minItems: 5, maxItems: 5, items: level(n - 1) });
    const r = sample(level(7), 'valid', 1);
    expect(count(r.bodies[0])).toBeLessThanOrEqual(2100);
  });
  it('100 endpoints, all modes, in under 200 ms', () => {
    const schemas = Array.from({ length: 100 }, (_, i) => ({ ...SHOP, title: `s${i}` }));
    // The fastest of three runs: a slow moment of the CI machine is not a slow sampler.
    const times = [1, 2, 3].map(() => {
      const t = performance.now();
      for (const s of schemas) for (const m of MODES) sample(s, m, 1);
      return performance.now() - t;
    });
    expect(Math.min(...times)).toBeLessThan(200);
  });
});

describe('AC-9 offline', () => {
  it('does no I/O: fetch stubbed to throw, no network or random APIs in the source', () => {
    const real = globalThis.fetch;
    globalThis.fetch = (() => {
      throw new Error('network');
    }) as typeof fetch;
    try {
      for (const m of MODES) expect(() => sample(SHOP, m, 1)).not.toThrow();
    } finally {
      globalThis.fetch = real;
    }
    const src = readFileSync(new URL('./sample.ts', import.meta.url), 'utf8').replace(/\/\/.*$/gm, '');
    expect(src).not.toMatch(/\bfetch\b|XMLHttpRequest|WebSocket|\bbrowser\.|\bchrome\.|Math\.random|crypto\.|Date\.now|new Date\b|\bimport\(/);
  });
});

describe('AC-10 no new dependency', () => {
  it('exports ./sample, keeps dependencies, imports no validator', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as Obj;
    expect(pkg.exports['./sample']).toBe('./src/sample.ts');
    expect(Object.keys(pkg.dependencies).sort()).toEqual(['@cfworker/json-schema', 're2js', 'valibot', 'yaml']);
    const src = readFileSync(new URL('./sample.ts', import.meta.url), 'utf8');
    const imports = [...src.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
    for (const i of imports) expect(i, i).not.toMatch(/check|@cfworker|valibot|re2js|yaml/);
    const read = readFileSync(new URL('./openapi-read.ts', import.meta.url), 'utf8');
    expect(read).not.toMatch(/from '\.\/check'|@cfworker/);
  });
});

describe('AC-17 import uses the generator', () => {
  const doc = JSON.stringify({
    openapi: '3.1.0',
    info: { title: 'Shop', version: '1' },
    paths: {
      '/orders/{id}': {
        get: { responses: { '200': { description: '', content: { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } } }, '404': { description: '', content: { 'application/json': { schema: { type: 'object', required: ['message'], properties: { message: { type: 'string' } } } } } } } },
      },
      '/orders': {
        get: { responses: { '200': { description: '', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/Order' } }, example: [{ id: 100, total: 2, email: 'a@b.co' }] } } } } },
      },
    },
    components: { schemas: { Order: { type: 'object', required: ['id', 'total', 'email'], properties: { id: { type: 'integer', minimum: 100 }, total: { type: 'number', minimum: 0, maximum: 5 }, email: { type: 'string', format: 'email' }, state: { enum: ['a', 'b'] } } } } },
  });
  const file = () => {
    const r = readOpenApi(doc);
    if (!r.ok) throw new Error('bad');
    return r.file;
  };
  it('a response without example gets valid seed 1; examples stay', () => {
    const f = file();
    const get = f.endpoints.find((e) => e.id === 'GET /orders/{id}')!;
    const ok = get.responses.find((r) => r.status === 200)!;
    expect(ok.sample).toBe(true);
    expect(ok.body).toEqual(sample(ok.schema, 'valid', 1).bodies[0]);
    expect(ok.body).toHaveProperty('state');
    const list = f.endpoints.find((e) => e.id === 'GET /orders')!.responses[0]!;
    expect(list).toMatchObject({ sample: false, body: [{ id: 100, total: 2, email: 'a@b.co' }] });
  });
  it('imported mocks pass the check', () => {
    const f = file();
    const mocks = toMockFile(f, f.endpoints.map((e) => e.id)).mocks;
    const eps = apiEndpoints(f);
    expect(mocks.length).toBe(2);
    for (const m of mocks) {
      const r = checkMock(m, eps, checkText);
      expect(r.state).toBe('checked');
      expect(r.problems).toEqual([]);
    }
  });
});
