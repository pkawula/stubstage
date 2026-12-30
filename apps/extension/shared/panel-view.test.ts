import { describe, expect, it } from 'vitest';
import type { MockDef, MockFile } from '@stubstage/core/format';
import { chipOf, headerView, listView, problemOf } from './panel-view';
import { text } from './text/text';

const mock = (id: string, over: Partial<MockDef> = {}): MockDef => ({
  id,
  name: id,
  enabled: true,
  match: { methods: ['GET'], url: { type: 'exact', value: `/api/${id}` } },
  sequence: { pick: 'order', cues: [{ type: 'response', status: 200 }] },
  ...over,
});
const file = (mocks: MockDef[], scenes: MockFile['scenes'] = []): MockFile => ({ version: 1, mocks, scenes });
const names = (f: MockFile, q = '') => listView(f, q).groups.map((g) => [g.name, g.rows.map((r) => r.id)]);

describe('chipOf', () => {
  it('says the status, the number of cues, or the type', () => {
    expect(chipOf(mock('a'))).toEqual({ text: '200', kind: 'ok' });
    expect(chipOf(mock('a', { sequence: { pick: 'order', cues: [{ type: 'response', status: 402 }] } }))).toEqual({ text: '402', kind: 'bad' });
    expect(chipOf(mock('a', { sequence: { pick: 'order', cues: [{ type: 'real' }, { type: 'real' }, { type: 'real' }, { type: 'real' }] } }))).toEqual({ text: '4 cues', kind: 'cue' });
    expect(chipOf(mock('a', { sequence: { pick: 'order', cues: [{ type: 'fault', kind: 'timeout' }] } })).text).toBe('Timeout');
    expect(chipOf(mock('a', { sequence: { pick: 'order', cues: [{ type: 'real' }] } })).text).toBe('Real server');
    expect(chipOf(mock('a', { sequence: undefined, request: { redirect: 'http://x/' } })).text).toBe('Changes');
    expect(chipOf(mock('a', { sequence: { pick: 'order', cues: [{ type: 'stream', kind: 'websocket', steps: [], end: 'close' }] } })).text).toBe('Stream');
  });
});

describe('listView', () => {
  it('says when the groups are not in the order mocks answer (#211)', () => {
    const two = [{ id: 's1', name: 'One', enabled: true }, { id: 's2', name: 'Two', enabled: true }];
    const at = (...scenes: string[]) => listView({ version: 1, scenes: two, mocks: scenes.map((sceneId, i) => ({ id: `m${i}`, name: `m${i}`, enabled: true, sceneId, match: { url: { type: 'exact', value: '/' } }, sequence: { pick: 'order', cues: [{ type: 'response', status: 200 }] } })) } as MockFile, '').mixed;
    expect(at('s1', 's1', 's2')).toBe(false);
    expect(at('s1', 's2', 's1')).toBe(true);
    expect(at('s2', 's1')).toBe(true);
  });
  const f = file(
    [mock('a', { sceneId: 's2' }), mock('b'), mock('c', { sceneId: 's1' }), mock('d', { sceneId: 's2' }), mock('e', { sceneId: 's2' })],
    [{ id: 's1', name: 'One', enabled: true }, { id: 's2', name: 'Two', enabled: false }],
  );
  it('groups by scene in scene order, then No scene, keeping file order', () => {
    expect(names(f)).toEqual([['One', ['c']], ['Two', ['a', 'd', 'e']], ['No scene', ['b']]]);
  });
  it('gives the priority number from the whole file', () => {
    expect(listView(f, '').groups[1]!.rows.map((r) => r.priority)).toEqual([1, 4, 5]);
  });
  it('moves inside the group: up and down go to the neighbour in the group, nothing at the ends', () => {
    const rows = listView(f, '').groups[1]!.rows;
    expect([rows[0]!.up, rows[0]!.down]).toEqual([undefined, 3]);
    expect([rows[1]!.up, rows[1]!.down]).toEqual([0, 4]);
    expect([rows[2]!.up, rows[2]!.down]).toEqual([3, undefined]);
  });
  it('moves scenes in the scene list', () => {
    const [one, two] = listView(f, '').groups;
    expect([one!.sceneUp, one!.sceneDown, two!.sceneUp, two!.sceneDown]).toEqual([undefined, 1, 0, undefined]);
  });
  it('marks a mock that is on in a scene that is off, and one that is not built yet', () => {
    const g = listView(f, '').groups[1]!;
    expect(g.rows.every((r) => r.sceneOff)).toBe(true);
    const off = file([mock('a', { enabled: false, sceneId: 's' })], [{ id: 's', name: 'S', enabled: false }]);
    expect(listView(off, '').groups[0]!.rows[0]!.sceneOff).toBe(false);
    const stream = file([mock('a', { sequence: { pick: 'order', cues: [{ type: 'stream', kind: 'future', steps: [], end: 'close' }] as never } })]);
    expect(listView(stream, '').groups[0]!.rows[0]!.unsupported).toBe(true);
    const socket = file([mock('a', { sequence: { pick: 'order', cues: [{ type: 'stream', kind: 'websocket', steps: [], end: 'close' }] } })]);
    expect(listView(socket, '').groups[0]!.rows[0]!.unsupported).toBe(false);
    expect(listView(f, '').groups[0]!.rows[0]!.unsupported).toBe(false);
  });
  it('searches name, method and address in any case, and hides groups without a hit', () => {
    const g = file([mock('Alpha'), mock('beta', { match: { methods: ['POST'], url: { type: 'contains', value: '/Pay/ments' } } })]);
    expect(names(g, 'ALPHA')).toEqual([['No scene', ['Alpha']]]);
    expect(names(g, 'post')).toEqual([['No scene', ['beta']]]);
    expect(names(g, 'pay/MENTS')).toEqual([['No scene', ['beta']]]);
    expect(listView(g, 'zzz')).toMatchObject({ state: 'nomatch', groups: [], shown: 0, total: 2 });
    expect(listView(g, '  ').state).toBe('list');
  });
  it('keeps a scene without mocks, says empty only when there is nothing', () => {
    expect(listView(file([], []), '').state).toBe('empty');
    const v = listView(file([], [{ id: 's', name: 'S', enabled: true }]), '');
    expect(v.state).toBe('list');
    expect(v.groups[0]!.size).toBe(0);
  });
  const search = file([mock('aa1'), mock('bb'), mock('aa2'), mock('aa3')]);
  const moves = (f: MockFile, q: string) => listView(f, q).groups.flatMap((g) => g.rows.map((r) => [r.id, r.up, r.down]));
  it('#273 AC-6: up goes above the previous visible mock', () => {
    expect(moves(search, 'aa')[1]).toEqual(['aa2', 0, 3]);
  });
  it('#273 AC-7: down goes below the next visible mock', () => {
    expect(moves(search, 'aa')[0]).toEqual(['aa1', undefined, 2]);
  });
  it('#273 AC-8: the first and last visible mock of a group have no further move, and a move stays in the group', () => {
    expect(moves(search, 'aa')[2]).toEqual(['aa3', 2, undefined]);
    expect(moves(search, 'aa2')).toEqual([['aa2', undefined, undefined]]);
    expect(moves(f, '/api/e')).toEqual([['e', undefined, undefined]]);
    const two = file([mock('x1', { sceneId: 's1' }), mock('n'), mock('x2', { sceneId: 's2' }), mock('x3', { sceneId: 's1' })], f.scenes);
    expect(moves(two, 'x')).toEqual([['x1', undefined, 3], ['x3', 0, undefined], ['x2', undefined, undefined]]);
  });
  it('#273 AC-9: a scene moves past the next visible scene; the first and last visible have no further move', () => {
    const scenes = ['S1', 'S2', 'S3'].map((id) => ({ id, name: id, enabled: true }));
    const three = file([mock('aa1', { sceneId: 'S1' }), mock('bb', { sceneId: 'S2' }), mock('aa3', { sceneId: 'S3' }), mock('aa4')], scenes);
    const at = (q: string) => listView(three, q).groups.filter((g) => g.scene).map((g) => [g.name, g.sceneUp, g.sceneDown]);
    expect(at('aa')).toEqual([['S1', undefined, 2], ['S3', 0, undefined]]);
    expect(at('bb')).toEqual([['S2', undefined, undefined]]);
  });
  it('#273 AC-10: a search of only spaces keeps every move target', () => {
    const all = (q: string) => listView(f, q).groups.map((g) => [g.sceneUp, g.sceneDown, g.rows.map((r) => [r.up, r.down])]);
    expect(all('  ')).toEqual(all(''));
  });
  it('stays quick with 500 mocks', () => {
    const big = file(Array.from({ length: 500 }, (_, i) => mock(`m${i}`)));
    const t = performance.now();
    expect(listView(big, 'm49').shown).toBe(11);
    expect(performance.now() - t).toBeLessThan(100);
  });
});

describe('headerView', () => {
  const site = { pattern: 'http://shop.test/*', host: 'shop.test' };
  it('shows the switch for an allowed site, on or off', () => {
    expect(headerView({ kind: 'allowed', site, off: false }).switch).toEqual({ on: true, text: 'On', label: 'Mocking is on for shop.test' });
    expect(headerView({ kind: 'wider', site, off: true }).switch).toEqual({ on: false, text: 'Off', label: 'Mocking is off for shop.test' });
  });
  it('asks to turn on a site that is not allowed', () => {
    expect(headerView({ kind: 'allow', site, off: false })).toMatchObject({ host: 'shop.test', allow: { text: 'Turn on and reload' } });
  });
  it('says so for a page that cannot be used or whose address is hidden', () => {
    expect(headerView({ kind: 'unsupported' }).text).toBe(text.site.cannotRun);
    expect(headerView({ kind: 'none' }).text).toBe(text.site.cannotRun);
    expect(headerView({ kind: 'hidden' }).text).toBe(text.header.hidden);
    expect(text.header.hidden).toBe('Click the Stubstage icon to use this page');
  });
  it('carries an error', () => {
    expect(headerView({ kind: 'allowed', site, off: false }, 'x').error).toBe('x');
  });
});

describe('problemOf', () => {
  it('locks saving for broken and newer data only', () => {
    expect(problemOf({ type: 'newer-version', message: 'm', errors: [] })).toEqual({ text: text.panel.newerData, locked: true });
    expect(problemOf({ type: 'broken', message: 'Stored data is broken: x', errors: [] })).toMatchObject({ locked: true });
    for (const type of ['read-failed', 'write-failed', 'storage-full', 'conflict'] as const) expect(problemOf({ type, message: 'plain' })).toEqual({ text: 'plain', locked: false });
  });
});

describe('gh-18 fetch stream cues', () => {
  it('a mock with only kind fetch stream cues is not "Not supported yet", and keeps the Stream chip', () => {
    const m = mock('a', { sequence: { pick: 'order', cues: [{ type: 'stream', kind: 'fetch', format: 'sse', steps: [], end: 'close' }] } });
    expect(chipOf(m).text).toBe('Stream');
    expect(listView(file([m]), '').groups[0]!.rows[0]!.unsupported).toBe(false);
  });
});

describe('gh-20 websocket mocks', () => {
  it('a websocket mock with a response cue shows "Not supported yet"; a plain one does not', () => {
    const bad = mock('a', { sequence: { pick: 'order', cues: [{ type: 'stream', kind: 'websocket', steps: [], end: 'close' }, { type: 'response', status: 200 }] } });
    expect(listView(file([bad]), '').groups[0]!.rows[0]!.unsupported).toBe(true);
  });
});
