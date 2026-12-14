import { describe, expect, it } from 'vitest';
import { checkMock, type ApiEndpoint } from '@stubstage/core/check';
import type { MockDef } from '@stubstage/core/format';
import { applyFill, fillItems, fillSchema, newSeed, parseSeed, unfilledText } from './sample-fill';
import type { J } from './editor';
import { text } from './text/text';
import { checkText } from './text/compose';

// Issue 27 chunk b: what the "Fill body" menu offers and what a pick does to the draft (AC-11 to AC-14).

const ORDER = {
  type: 'object',
  required: ['id', 'status'],
  properties: {
    id: { type: 'integer', minimum: 1, maximum: 99999 },
    status: { enum: ['preparing', 'shipped', 'delivered'] },
    total: { type: 'number', minimum: 0, maximum: 1000 },
    note: { type: ['string', 'null'], maxLength: 40 },
  },
};
const PLAIN = { type: 'object', properties: { ok: { type: 'boolean' } } };
const SKU = { type: 'object', required: ['sku'], properties: { sku: { type: 'string', pattern: '^(?=x)[A-Z]{3}$' } } };
const ENDPOINTS: ApiEndpoint[] = [
  { method: 'GET', path: '/api/orders/{id}', responses: [{ status: 200, schema: ORDER }, { status: 404 }], ranges: [{ status: 500, schema: PLAIN }] },
  { method: 'GET', path: '/api/sku', responses: [{ status: 200, schema: SKU }] },
];
const mock = (cues: J[], url = '/api/orders/:id', type = 'param'): J => ({ id: 'm', name: 'Order', enabled: true, match: { methods: ['GET'], url: { type, value: url } }, sequence: { pick: 'order', cues } });
const resp = (status: number, extra: J = {}): J => ({ type: 'response', status, json: {}, ...extra });

describe('fillSchema: the schema of a cue (AC-11)', () => {
  it('finds the schema of a linked response cue by status, range or not at all', () => {
    const m = mock([resp(200), resp(503), resp(404), { type: 'fault', kind: 'timeout' }]);
    expect(fillSchema(m, ENDPOINTS, 0)).toBe(ORDER);
    expect(fillSchema(m, ENDPOINTS, 1)).toBe(PLAIN);
    expect(fillSchema(m, ENDPOINTS, 2)).toBeUndefined();
    expect(fillSchema(m, ENDPOINTS, 3)).toBeUndefined();
    expect(fillSchema(m, ENDPOINTS, 9)).toBeUndefined();
  });
  it('no file, not linked, or a broken draft: nothing', () => {
    expect(fillSchema(mock([resp(200)]), [], 0)).toBeUndefined();
    expect(fillSchema(mock([resp(200)], '/api/other', 'exact'), ENDPOINTS, 0)).toBeUndefined();
    expect(fillSchema(mock([resp(200)], '/api', 'contains'), ENDPOINTS, 0)).toBeUndefined();
    expect(fillSchema({ match: { url: { type: 'param', value: 5 }, methods: 'GET' }, sequence: { cues: [resp(200)] } }, ENDPOINTS, 0)).toBeUndefined();
    expect(fillSchema({ sequence: 3 } as unknown as J, ENDPOINTS, 0)).toBeUndefined();
  });
});

describe('fillItems: the five modes and their hints (AC-11)', () => {
  it('lists the five modes in order with the hints of the design', () => {
    const items = fillItems(ORDER, 1);
    expect(items.map((i) => i.label)).toEqual(['Valid example', 'Empty values', 'Each enum value', 'Smallest and largest', 'Only required fields']);
    expect(items.map((i) => i.hint)).toEqual([
      'Every field filled, passes the check',
      'null where the file allows it',
      'One cue per status: preparing, shipped, delivered',
      'min and max numbers and lengths',
      'Leave out every optional field',
    ]);
    expect(items.every((i) => !i.disabled)).toBe(true);
  });
  it('modes with nothing to do are disabled with a reason', () => {
    const items = fillItems(PLAIN, 1);
    expect(items.map((i) => i.disabled ?? false)).toEqual([false, true, true, true, false]);
    expect(items[1]!.hint).toBe(text.sample.noNull);
    expect(items[2]!.hint).toBe(text.sample.noEnum);
    expect(items[3]!.hint).toBe(text.sample.noBounds);
    expect(text.sample.noBounds).toBe('No field in this answer has a min or max');
  });
  it('#92 AC-15 N-1: when the generator fails, Smallest and largest says there is nothing to fill, not that there are no bounds', () => {
    const bad = {
      get type(): string {
        throw new Error('boom');
      },
    };
    const items = fillItems(bad, 1);
    expect(items[3]!.disabled).toBe(true);
    expect(items[3]!.hint).toBe(text.sample.none);
  });
  it('a long list of values is cut in the hint', () => {
    const many = { type: 'object', properties: { size: { enum: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 1] } } };
    expect(fillItems(many, 1)[2]!.hint).toBe('One cue per size: a, b, c, d, e, f and 3 more');
  });
  it('the same seed gives the same items; seeds differ', () => {
    expect(fillItems(ORDER, 42)).toEqual(fillItems(ORDER, 42));
    expect(fillItems(ORDER, 1)[0]!.result.bodies).not.toEqual(fillItems(ORDER, 2)[0]!.result.bodies);
  });
});

describe('applyFill: the draft after a pick (AC-13)', () => {
  it('one body: the cue gets a json body, other cues and parts stay', () => {
    const m = mock([resp(200, { json: undefined, text: 'old', headers: { a: 'b' } }), resp(404)]);
    const items = fillItems(ORDER, 1);
    const next = applyFill(m, 0, items[0]!.result.bodies);
    const cues = (next.sequence as { cues: J[] }).cues;
    expect(cues).toHaveLength(2);
    expect(cues[0]).toEqual({ type: 'response', status: 200, headers: { a: 'b' }, json: items[0]!.result.bodies[0] });
    expect(cues[1]).toEqual(resp(404));
    expect(next.name).toBe('Order');
  });
  it('several bodies: the cue is replaced in place by one cue each, with its status, headers and delay', () => {
    const first = resp(200, { headers: { x: '1' }, delay: 300, base64: 'AA==', json: undefined });
    const m = mock([resp(201), first, resp(404)]);
    const item = fillItems(ORDER, 1)[2]!;
    const cues = (applyFill(m, 1, item.result.bodies).sequence as { cues: J[] }).cues;
    expect(cues).toHaveLength(5);
    expect(cues[0]).toEqual(resp(201));
    expect(cues[4]).toEqual(resp(404));
    expect(cues.slice(1, 4).map((c) => (c.json as { status: string }).status)).toEqual(['preparing', 'shipped', 'delivered']);
    for (const c of cues.slice(1, 4)) expect({ ...c, json: undefined }).toEqual({ type: 'response', status: 200, headers: { x: '1' }, delay: 300, json: undefined });
  });
  it('pick call: each copy gets its own call, from the cue first call; the last keeps the cue end', () => {
    const m = mock([resp(200, { calls: { from: 2, to: 9 } })]);
    (m.sequence as J).pick = 'call';
    const cues = (applyFill(m, 0, [{ a: 1 }, { a: 2 }, { a: 3 }]).sequence as { cues: J[] }).cues;
    expect(cues.map((c) => c.calls)).toEqual([{ from: 2, to: 2 }, { from: 3, to: 3 }, { from: 4, to: 9 }]);
    const none = (applyFill({ ...m, sequence: { pick: 'call', cues: [resp(200)] } }, 0, [1, 2]).sequence as { cues: J[] }).cues;
    expect(none.map((c) => c.calls)).toEqual([{ from: 1, to: 1 }, { from: 2 }]);
  });
  it('pick time: each copy gets a second, from the cue start; the last is open-ended unless the cue had an end', () => {
    const m = { ...mock([resp(200)]), sequence: { pick: 'time', cues: [resp(200)] } };
    const cues = (applyFill(m, 0, [1, 2, 3]).sequence as { cues: J[] }).cues;
    expect(cues.map((c) => c.time)).toEqual([{ from: 0, to: 999 }, { from: 1000, to: 1999 }, { from: 2000 }]);
  });
  it('pick order or random: the copies keep the cue fields as they were', () => {
    for (const pick of ['order', 'random']) {
      const m = { ...mock([resp(200)]), sequence: { pick, cues: [resp(200, { calls: { from: 2 }, weight: 3 })] } };
      const cues = (applyFill(m, 0, [1, 2]).sequence as { cues: J[] }).cues;
      for (const c of cues) expect(c).toMatchObject({ calls: { from: 2 }, weight: 3 });
    }
  });
  it('every mode fills bodies that pass the #26 check', () => {
    for (const [i, item] of fillItems(ORDER, 7).entries()) {
      const next = applyFill(mock([resp(200)]), 0, item.result.bodies) as unknown as MockDef;
      expect(checkMock(next, ENDPOINTS, checkText).problems, `${i}`).toEqual([]);
    }
  });
  it('a cue that is not there leaves the mock as it is', () => {
    const m = mock([resp(200)]);
    expect(applyFill(m, 3, [{}])).toBe(m);
    expect(applyFill(m, 0, [])).toBe(m);
  });
});

describe('unfilledText and the seed (AC-12, AC-14)', () => {
  it('names each field it could not fill', () => {
    expect(unfilledText([])).toBeUndefined();
    expect(unfilledText([{ path: 'items[0].sku', reason: 'pattern' }])).toBe('Could not fill: items[0].sku (pattern)');
    expect(unfilledText([{ path: 'a', reason: 'pattern' }, { path: 'b.c', reason: 'depth' }])).toBe('Could not fill: a (pattern), b.c (too deep)');
    const r = fillItems(SKU, 1)[0]!.result;
    expect(unfilledText(r.unfilled)).toBe('Could not fill: sku (pattern)');
    expect(r.bodies[0]).toHaveProperty('sku');
  });
  it('reads a seed: whole numbers 0..2^32-1 only', () => {
    expect(parseSeed('42')).toBe(42);
    expect(parseSeed(' 0 ')).toBe(0);
    expect(parseSeed('4294967295')).toBe(4294967295);
    for (const bad of ['', '-1', '1.5', '4294967296', 'abc', '1e3']) expect(parseSeed(bad), bad).toBeUndefined();
  });
  it('a new seed is a whole number in range, and not always the same', () => {
    const seeds = Array.from({ length: 20 }, () => newSeed());
    for (const s of seeds) expect(Number.isInteger(s) && s >= 0 && s <= 4294967295).toBe(true);
    expect(new Set(seeds).size).toBeGreaterThan(1);
  });
});
