import { describe, expect, it } from 'vitest';
import type { MockDef, MockFile } from '@stubstage/core/format';
import { readOpenApi, type OpenApiFile } from '@stubstage/core/openapi';
import { cardView, isMarked, keptSize, markOf, MAX_API_BYTES, parseKept, pruneMarks, verdictOf, type KeptApi } from './api-check';
import { checksOf, keptFrom } from './api-keep';
import { listView } from './panel-view';
import { en } from './text/en';

// Issue 26 chunk b: the kept API file as data, the row labels and the card (AC-10 to AC-12, AC-15, AC-17).

const apiText = (statusEnum: string[]) => `openapi: 3.1.0
info: { title: Orders, version: '1' }
paths:
  /api/orders/{id}:
    get:
      responses:
        '200':
          description: ok
          content:
            application/json:
              schema:
                type: object
                properties:
                  status: { enum: [${statusEnum.join(', ')}] }
                  total: { type: number }
  /api/cart:
    get:
      responses:
        '200': { description: ok, content: { application/json: { schema: { type: object } } } }
`;
const read = (text: string): OpenApiFile => {
  const r = readOpenApi(text);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.file;
};
const order = (id: string, json: unknown, url = '/api/orders/:id'): MockDef => ({
  id,
  name: id,
  enabled: true,
  match: { methods: ['GET'], url: { type: 'param', value: url } },
  sequence: { pick: 'order', cues: [{ type: 'response', status: 200, json }] },
});
const good = order('good', { status: 'shipped', total: 5 });
const lost = order('lost', { status: 'lost', total: 5 });
const twoBad = order('two', { status: 'lost', total: '49.90' });
const missing = order('missing', {}, '/api/coupon');
const loose: MockDef = { id: 'loose', name: 'loose', enabled: true, match: { url: { type: 'contains', value: '/api' } }, sequence: { pick: 'order', cues: [{ type: 'response', status: 200 }] } };
const file = read(apiText(['preparing', 'shipped', 'delivered']));
const NOW = Date.UTC(2026, 11, 8, 12);

describe('keptFrom (AC-10, AC-15)', () => {
  it('keeps derived endpoints only, with name, format and time', () => {
    const kept = keptFrom('orders.yaml', file, NOW, []);
    expect(kept).toMatchObject({ name: 'orders.yaml', format: 'OpenAPI 3.1', updated: NOW, notLoaded: 0, marks: [], newly: [] });
    expect(kept.endpoints.map((e) => `${e.method} ${e.path}`)).toEqual(['GET /api/orders/{id}', 'GET /api/cart']);
    expect(JSON.stringify(kept)).not.toContain('openapi: 3.1.0');
  });
  it('a replace keeps the marks and notes the mocks it made stop matching', () => {
    const mark = markOf(lost, { cue: 0, field: 'status' });
    const old = { ...keptFrom('a.yaml', file, NOW - 1000, [good, lost]), marks: [mark] };
    const next = keptFrom('b.yaml', read(apiText(['preparing', 'delivered'])), NOW, [good, lost], old);
    expect(next.marks).toEqual([mark]);
    // "good" sent "shipped", which the new file does not allow; "lost" was already off (and marked).
    expect(next.newly).toEqual(['good']);
  });
  it('counts the parts on other sites that were not loaded', () => {
    const remote = read(`openapi: 3.0.0
info: { title: R, version: '1' }
paths:
  /r:
    get:
      responses:
        '200': { description: ok, content: { application/json: { schema: { $ref: 'https://remote.test/a.json#/T' } } } }
        '201': { description: ok, content: { application/json: { schema: { $ref: 'https://other.test/b.json#/T' } } } }
`);
    expect(keptFrom('r.yaml', remote, NOW, []).notLoaded).toBe(2);
  });
});

describe('parseKept', () => {
  it('reads what keptFrom made, and drops broken marks', () => {
    const kept = keptFrom('orders.yaml', file, NOW, []);
    expect(parseKept(structuredClone(kept))).toEqual(kept);
    expect(parseKept({ ...kept, marks: [{ mock: 'a', status: 200, field: 'x' }, { mock: 1 }] })!.marks).toEqual([{ mock: 'a', status: 200, field: 'x' }]);
  });
  it('anything else is no API file', () => {
    for (const bad of [undefined, null, 'x', [], {}, { name: 'a', updated: 1, endpoints: [{ method: 'GET' }] }]) expect(parseKept(bad)).toBeUndefined();
  });
});

describe('row labels (AC-12)', () => {
  const endpoints = keptFrom('orders.yaml', file, NOW, []).endpoints;
  const checks = checksOf([good, lost, twoBad, missing, loose], endpoints);
  it('Doesn\'t match, On purpose, Not in API file, and nothing for Not checked or a clean mock', () => {
    expect(verdictOf(lost, checks.get('lost'), [])).toBe('bad');
    expect(verdictOf(lost, checks.get('lost'), [markOf(lost, { cue: 0, field: 'status' })])).toBe('purpose');
    // only one of two problems marked: still does not match
    expect(verdictOf(twoBad, checks.get('two'), [markOf(twoBad, { cue: 0, field: 'status' })])).toBe('bad');
    expect(verdictOf(missing, checks.get('missing'), [])).toBe('missing');
    expect(verdictOf(loose, checks.get('loose'), [])).toBe('none');
    expect(verdictOf(good, checks.get('good'), [])).toBe('ok');
  });
  it('the list shows one chip per row and the note when an On purpose chip shows', () => {
    const data: MockFile = { version: 1, mocks: [good, lost, missing, loose], scenes: [] };
    const plain = listView(data, '', []);
    expect(plain.groups[0]!.rows.map((r) => r.check)).toEqual([undefined, undefined, undefined, undefined]);
    expect(plain.onPurpose).toBe(false);
    const marks = [markOf(lost, { cue: 0, field: 'status' })];
    const view = listView(data, '', [], { checks, marks });
    expect(view.groups[0]!.rows.map((r) => r.check?.text)).toEqual([undefined, en.check.chipPurpose, en.check.chipMissing, undefined]);
    expect(view.onPurpose).toBe(true);
    const bad = listView(data, '', [], { checks, marks: [] });
    expect(bad.groups[0]!.rows[1]!.check).toEqual({ text: "Doesn't match", kind: 'bad' });
    expect(bad.onPurpose).toBe(false);
  });
});

describe('the card (AC-11)', () => {
  it('names the file, the time and how many mocks no longer match', () => {
    const kept = keptFrom('orders.yaml', file, NOW - 2 * 60_000, []);
    const checks = checksOf([good, lost, twoBad], kept.endpoints);
    expect(cardView(kept, [good, lost, twoBad], checks, NOW)).toEqual({ title: 'API file: orders.yaml', line: 'Updated 2 minutes ago. 2 mocks no longer match it.', changed: 0 });
    expect(cardView(kept, [good], checks, NOW).line).toBe('Updated 2 minutes ago. All checked mocks match it.');
    expect(cardView(kept, [good, lost], checks, NOW).line).toBe('Updated 2 minutes ago. 1 mock no longer matches it.');
    expect(cardView({ ...kept, updated: NOW }, [good], checks, NOW).line).toMatch(/^Updated just now\./);
    expect(cardView({ ...kept, updated: NOW - 3 * 3600_000 }, [good], checks, NOW).line).toMatch(/^Updated 3 hours ago\./);
  });
  it('"Changed" counts the mocks the last replace broke while they still do not match', () => {
    const kept: KeptApi = { ...keptFrom('orders.yaml', file, NOW, []), newly: ['lost', 'good'] };
    const checks = checksOf([good, lost], kept.endpoints);
    expect(cardView(kept, [good, lost], checks, NOW).changed).toBe(1);
    expect(cardView({ ...kept, marks: [markOf(lost, { cue: 0, field: 'status' })] }, [good, lost], checks, NOW).changed).toBe(0);
  });
  it('says how many parts were not loaded', () => {
    const kept = { ...keptFrom('orders.yaml', file, NOW, []), notLoaded: 3 };
    expect(cardView(kept, [], new Map(), NOW).notLoaded).toBe('3 parts on other sites were not loaded, so they are not checked.');
  });
});

describe('marks (D3)', () => {
  it('mock id + cue status + field', () => {
    const multi: MockDef = { ...lost, sequence: { pick: 'order', cues: [{ type: 'response', status: 200, json: {} }, { type: 'response', status: 404 }] } };
    expect(markOf(multi, { cue: 1, field: 'status' })).toEqual({ mock: 'lost', status: 404, field: 'status' });
    expect(isMarked([{ mock: 'lost', status: 404, field: 'status' }], multi, { cue: 1, field: 'status' })).toBe(true);
    expect(isMarked([{ mock: 'lost', status: 404, field: 'status' }], multi, { cue: 0, field: 'status' })).toBe(false);
  });
  it('marks of deleted mocks are dropped (AC-17)', () => {
    expect(pruneMarks([{ mock: 'a', status: 200, field: 'x' }, { mock: 'b', status: 200, field: 'x' }], new Set(['b']))).toEqual([{ mock: 'b', status: 200, field: 'x' }]);
  });
  it('size is measured in bytes of the stored JSON', () => {
    const kept = keptFrom('ü.yaml', file, NOW, []);
    expect(keptSize(kept)).toBe(new TextEncoder().encode(JSON.stringify(kept)).length);
    expect(MAX_API_BYTES).toBe(4 * 1024 * 1024);
  });
});
