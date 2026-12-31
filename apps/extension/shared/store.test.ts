import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { MockDef, SceneDef } from '@stubstage/core/format';
import { createStore, DATA_KEY, LIVE_KEY, type StoreApi } from './store';
import { API_KEY } from './keys';
import { cardView, verdictOf, type KeptApi } from './api-check';
import { checksOf } from './api-keep';
import { text } from './text/text';

const mock = (id: string, over: Partial<MockDef> = {}): MockDef => ({
  id,
  name: `Mock ${id}`,
  enabled: true,
  match: { url: { type: 'exact', value: `/${id}` } },
  sequence: { pick: 'order', cues: [{ type: 'response', status: 200, json: { id } }] },
  ...over,
});
const scene = (id: string, enabled = true): SceneDef => ({ id, name: `Scene ${id}`, enabled });

/** Fake storage that copies values like the real one and can be made to fail. */
function fake(initial?: unknown) {
  const data = new Map<string, unknown>(initial === undefined ? [] : [[DATA_KEY, structuredClone(initial)]]);
  const state = { failWith: undefined as Error | undefined, writes: 0 };
  let n = 0;
  const api: StoreApi = {
    storage: {
      get: async (key) => Object.fromEntries([key].flat().filter((k) => data.has(k)).map((k) => [k, structuredClone(data.get(k))])),
      remove: async (key) => void data.delete(key),
      set: async (items) => {
        if (state.failWith) throw state.failWith;
        state.writes++;
        for (const [k, v] of Object.entries(items)) data.set(k, structuredClone(v));
      },
    },
    newId: () => `new-${++n}`,
  };
  return { data, state, api, store: createStore(api) };
}

const must = async <T>(p: Promise<{ ok: true; value: T } | { ok: false; error: unknown }>): Promise<T> => {
  const r = await p;
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.value;
};
const ids = async (s: ReturnType<typeof fake>['store']) => (await must(s.read())).mocks.map((m) => m.id);

describe('saving (AC-7)', () => {
  it('reads empty storage as no mocks and no scenes', async () => {
    const { store } = fake();
    expect(await must(store.read())).toEqual({ version: 1, mocks: [], scenes: [] });
  });

  it('creates, edits and deletes, and a fresh read shows it', async () => {
    const { store } = fake();
    await must(store.createMock(mock('a')));
    await must(store.createMock(mock('b')));
    await must(store.createMock(mock('c'), 0));
    expect(await ids(store)).toEqual(['c', 'a', 'b']);
    await must(store.updateMock(mock('a'), mock('a', { name: 'Renamed', enabled: false })));
    expect((await must(store.read())).mocks.find((m) => m.id === 'a')).toMatchObject({ name: 'Renamed', enabled: false });
    await must(store.deleteMock('c'));
    expect(await ids(store)).toEqual(['a', 'b']);
  });

  it('copies right after the original with a new id and the same scene', async () => {
    const { store } = fake();
    await must(store.createScene(scene('s')));
    await must(store.createMock(mock('a', { sceneId: 's' })));
    await must(store.createMock(mock('b')));
    const copy = await must(store.copyMock('a'));
    expect(copy.id).not.toBe('a');
    expect(copy.sceneId).toBe('s');
    expect(await ids(store)).toEqual(['a', copy.id, 'b']);
  });

  it('reorders mocks and scenes', async () => {
    const { store } = fake();
    for (const id of ['a', 'b', 'c']) await must(store.createMock(mock(id)));
    for (const id of ['x', 'y']) await must(store.createScene(scene(id)));
    await must(store.moveMock('c', 0));
    await must(store.moveScene('y', 0));
    expect(await ids(store)).toEqual(['c', 'a', 'b']);
    expect((await must(store.read())).scenes.map((s) => s.id)).toEqual(['y', 'x']);
  });

  it('keeps the mocks of a deleted scene, without a scene', async () => {
    const { store } = fake();
    await must(store.createScene(scene('s')));
    await must(store.createMock(mock('a', { sceneId: 's' })));
    await must(store.deleteScene('s'));
    const file = await must(store.read());
    expect(file.scenes).toEqual([]);
    expect(file.mocks).toHaveLength(1);
    expect(file.mocks[0]).not.toHaveProperty('sceneId');
  });

  it('refuses changes that would make the file invalid, and unknown items', async () => {
    const { store, state } = fake();
    expect((await store.createMock(mock('a', { sceneId: 'nope' }))).ok).toBe(false);
    expect(state.writes).toBe(0);
    expect(await store.deleteMock('x')).toMatchObject({ ok: false, error: { type: 'not-found' } });
    await must(store.createMock(mock('a')));
    expect(await store.createMock(mock('a'))).toMatchObject({ ok: false, error: { type: 'invalid' } });
  });

  it('refuses an edit based on an outdated copy and keeps the newer one', async () => {
    const { store } = fake();
    await must(store.createMock(mock('a')));
    await must(store.updateMock(mock('a'), mock('a', { name: 'Panel 1' })));
    const stale = await store.updateMock(mock('a'), mock('a', { name: 'Panel 2' }));
    expect(stale).toMatchObject({ ok: false, error: { type: 'conflict', message: expect.stringContaining('changed elsewhere') } });
    expect((await must(store.read())).mocks[0]?.name).toBe('Panel 1');
  });

  it('keeps both changes when two saves run at the same time on different items', async () => {
    const { store } = fake();
    await must(store.createMock(mock('a')));
    await must(store.createMock(mock('b')));
    const results = await Promise.all([
      store.updateMock(mock('a'), mock('a', { name: 'A2' })),
      store.updateMock(mock('b'), mock('b', { name: 'B2' })),
      store.createMock(mock('c')),
    ]);
    expect(results.every((r) => r.ok)).toBe(true);
    const file = await must(store.read());
    expect(file.mocks.map((m) => m.name)).toEqual(['A2', 'B2', 'Mock c']);
  });

  it('gh-121 AC-7: without Web Locks or api.lock, two saves at once on different items keep both; an injected api.lock still wins', async () => {
    const real = globalThis.navigator;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
    try {
      const { store, api } = fake();
      await must(store.createMock(mock('a')));
      await must(store.createMock(mock('b')));
      const results = await Promise.all([store.updateMock(mock('a'), mock('a', { name: 'A2' })), store.updateMock(mock('b'), mock('b', { name: 'B2' }))]);
      expect(results.every((r) => r.ok)).toBe(true);
      expect((await must(store.read())).mocks.map((m) => m.name)).toEqual(['A2', 'B2']);
      let used = 0;
      const injected = createStore({ ...api, lock: (fn) => (used++, fn()) });
      await must(injected.updateMock(mock('a', { name: 'A2' }), mock('a', { name: 'A3' })));
      expect(used).toBe(1);
    } finally {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: real });
    }
  });
});

describe('switching on what was just added (#211)', () => {
  it('switches on the named mocks in one write, leaves the others, and skips one that is gone', async () => {
    const { store, state } = fake({ version: 1, scenes: [], mocks: ['a', 'b', 'c'].map((id) => mock(id, { enabled: false })) });
    await store.read();
    const before = state.writes;
    expect(await store.enableMocks(['a', 'c', 'gone'])).toMatchObject({ ok: true });
    expect(state.writes - before).toBeLessThanOrEqual(2); // the data and its page copy
    const r = await store.read();
    expect(r.ok && r.value.mocks.map((m) => [m.id, m.enabled])).toEqual([['a', true], ['b', false], ['c', true]]);
  });
});

describe('what the page gets (AC-8)', () => {
  it('leaves out mocks that are off and mocks in scenes that are off, and brings them back when on', async () => {
    const { store, data } = fake();
    await must(store.createScene(scene('s')));
    await must(store.createMock(mock('on')));
    await must(store.createMock(mock('off', { enabled: false })));
    await must(store.createMock(mock('scened', { sceneId: 's' })));
    const sent = () => data.get(LIVE_KEY) as string;
    expect((JSON.parse(sent()) as MockDef[]).map((m) => m.id)).toEqual(['on', 'scened']);
    await must(store.updateScene(scene('s'), scene('s', false)));
    expect((JSON.parse(sent()) as MockDef[]).map((m) => m.id)).toEqual(['on']);
    expect(sent()).not.toContain('scened');
    expect(sent()).not.toContain('"off"');
    await must(store.updateMock(mock('off', { enabled: false }), mock('off')));
    await must(store.updateScene(scene('s', false), scene('s')));
    expect((JSON.parse(sent()) as MockDef[]).map((m) => m.id)).toEqual(['on', 'off', 'scened']);
  });
});

describe('page copy (AC-25)', () => {
  it('is written in the same call as the data, with only the active mocks', async () => {
    const { store, state, data } = fake();
    await must(store.createScene(scene('s', false)));
    expect(state.writes).toBe(1);
    await must(store.createMock(mock('a')));
    await must(store.createMock(mock('b', { sceneId: 's' })));
    expect(state.writes).toBe(3);
    expect((JSON.parse(data.get(LIVE_KEY) as string) as MockDef[]).map((m) => m.id)).toEqual(['a']);
  });

  it('is untouched when a save fails', async () => {
    const { store, state, data } = fake();
    await must(store.createMock(mock('a')));
    const before = data.get(LIVE_KEY);
    state.failWith = new Error('QUOTA_BYTES quota exceeded');
    await store.createMock(mock('b'));
    expect(data.get(LIVE_KEY)).toBe(before);
  });

  it('is made by syncLive for fresh installs and for data saved before the copy existed', async () => {
    const fresh = fake();
    await must(fresh.store.syncLive());
    expect(fresh.data.get(LIVE_KEY)).toBe('[]');
    const old = fake({ version: 1, mocks: [mock('a'), mock('b', { enabled: false })], scenes: [] });
    expect(old.data.has(LIVE_KEY)).toBe(false);
    await must(old.store.syncLive());
    expect((JSON.parse(old.data.get(LIVE_KEY) as string) as MockDef[]).map((m) => m.id)).toEqual(['a']);
    const writes = old.state.writes;
    await must(old.store.syncLive());
    expect(old.state.writes).toBe(writes); // already right: nothing written
  });

  it('is removed by syncLive when the stored data is broken or newer, and the data is left alone', async () => {
    for (const bad of [{ version: 1, mocks: [{ id: 'x' }], scenes: [] }, { version: 2, mocks: [], scenes: [] }]) {
      const { store, data } = fake(bad);
      data.set(LIVE_KEY, '[]');
      expect((await store.syncLive()).ok).toBe(false);
      expect(data.has(LIVE_KEY)).toBe(false);
      expect(data.get(DATA_KEY)).toEqual(bad);
    }
  });
});

describe('write failures (AC-12)', () => {
  it('returns a storage-full error and keeps the old data', async () => {
    const { store, state, data } = fake();
    await must(store.createMock(mock('a')));
    const before = structuredClone(data.get(DATA_KEY));
    state.failWith = new Error('QUOTA_BYTES quota exceeded');
    expect(await store.createMock(mock('b'))).toEqual({ ok: false, error: { type: 'storage-full', message: text.store.full } });
    expect(text.store.full).toBe('Storage is full. Delete some mocks and try again.');
    expect(data.get(DATA_KEY)).toEqual(before);
  });

  it('returns an error for any other write failure', async () => {
    const { store, state } = fake();
    state.failWith = new Error('disk on fire');
    expect(await store.createMock(mock('b'))).toMatchObject({ ok: false, error: { type: 'write-failed', message: expect.stringContaining('disk on fire') } });
  });

  it('returns an error when storage cannot be read', async () => {
    const store = createStore({ storage: { get: async () => Promise.reject(new Error('nope')), set: async () => {}, remove: async () => {} } });
    expect(await store.read()).toMatchObject({ ok: false, error: { type: 'read-failed' } });
  });
});

describe('broken or newer data (AC-13)', () => {
  for (const [name, stored, type] of [
    ['broken', { version: 1, mocks: [{ id: 'x' }], scenes: [] }, 'broken'],
    ['not a file', 'text', 'broken'],
    ['newer', { version: 2, mocks: [], scenes: [] }, 'newer-version'],
  ] as const) {
    it(`returns the error, refuses writes, and sends the page nothing: ${name}`, async () => {
      const { store, data, state } = fake(stored);
      expect(await store.read()).toMatchObject({ ok: false, error: { type } });
      expect(await store.createMock(mock('a'))).toMatchObject({ ok: false, error: { type } });
      expect(await store.deleteScene('s')).toMatchObject({ ok: false, error: { type } });
      expect(state.writes).toBe(0);
      expect(data.get(DATA_KEY)).toEqual(stored);
      await store.syncLive();
      expect(data.has(LIVE_KEY)).toBe(false);
    });
  }

  it('names both versions for a newer file', async () => {
    const { store } = fake({ version: 2, mocks: [], scenes: [] });
    const r = await store.read();
    expect(!r.ok && r.error.message).toMatch(/version 2.*up to version 1.*Update Stubstage/);
  });
});

describe('fresh install (AC-14)', () => {
  it('has no proof mocks left in the code', () => {
    const word = 'PROOF' + '_MOCKS';
    const root = fileURLToPath(new URL('../../..', import.meta.url));
    const scan = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        if (['node_modules', '.output', '.wxt', 'brand', 'docs', '.git', '.ai'].includes(name)) return [];
        const p = join(dir, name);
        if (statSync(p).isDirectory()) return scan(p);
        return /\.(ts|tsx|js|json|md)$/.test(name) && readFileSync(p, 'utf8').includes(word) ? [p] : [];
      });
    expect(scan(root)).toEqual([]);
  });
});

describe('the kept API file (issue 26, AC-10, AC-14 to AC-17)', () => {
  const kept = (over: Partial<KeptApi> = {}): KeptApi => ({ name: 'orders.yaml', format: 'OpenAPI 3.1', updated: 1, endpoints: [{ method: 'GET', path: '/a', responses: [{ status: 200 }] }], notLoaded: 0, marks: [], newly: [], ...over });
  const mark = (m: string, field = 'status') => ({ mock: m, status: 200, field });

  it('keeps, replaces and removes it under its own key; the mock file is not touched', async () => {
    const { store, data } = fake({ version: 1, mocks: [mock('a')], scenes: [] });
    const before = structuredClone(data.get(DATA_KEY));
    expect(await store.readApi()).toBeUndefined();
    await must(store.keepApi(kept()));
    expect(data.get(API_KEY)).toEqual(kept());
    await must(store.keepApi(kept({ name: 'v2.yaml', marks: [mark('a')] })));
    expect(await store.readApi()).toMatchObject({ name: 'v2.yaml', marks: [mark('a')] });
    await must(store.removeApi());
    expect(data.has(API_KEY)).toBe(false);
    expect(data.get(DATA_KEY)).toEqual(before);
  });

  it('a kept file drops marks of mocks that no longer exist', async () => {
    const { store } = fake({ version: 1, mocks: [mock('a')], scenes: [] });
    expect((await must(store.keepApi(kept({ marks: [mark('a'), mark('gone')] })))).marks).toEqual([mark('a')]);
  });

  it('a replace takes the marks stored under the lock, so a mark saved meanwhile is kept', async () => {
    const { store, data } = fake({ version: 1, mocks: [mock('a'), mock('b')], scenes: [] });
    await must(store.keepApi(kept({ marks: [mark('a')] })));
    // Another panel saves a mark while this one replaces the file; the replace is queued behind it.
    const save = store.updateMock(mock('a'), mock('a', { name: 'A' }), [mark('a'), mark('a', 'total')]);
    const replace = store.keepApi((old) => kept({ name: 'v2.yaml', marks: old?.marks ?? [] }));
    await must(save);
    await must(replace);
    expect(data.get(API_KEY)).toMatchObject({ name: 'v2.yaml', marks: [mark('a'), mark('a', 'total')] });
  });

  it('a replace given a function sees the saved mocks, or undefined when they cannot be read', async () => {
    const { store, data } = fake({ version: 1, mocks: [mock('a')], scenes: [] });
    let seen: readonly MockDef[] | undefined;
    await must(store.keepApi((_, mocks) => ((seen = mocks), kept())));
    expect(seen?.map((m) => m.id)).toEqual(['a']);
    data.set(DATA_KEY, 'broken');
    await must(store.keepApi((_, mocks) => ((seen = mocks), kept())));
    expect(seen).toBeUndefined();
  });

  it('over 4 MB: a plain error and nothing is kept (AC-17)', async () => {
    const { store, data, state } = fake();
    const huge = kept({ endpoints: [{ method: 'GET', path: '/a', responses: [{ status: 200, schema: { description: 'x'.repeat(4 * 1024 * 1024) } }] }] });
    const r = await store.keepApi(huge);
    expect(r).toEqual({ ok: false, error: { type: 'too-big', message: text.check.tooBig } });
    expect(state.writes).toBe(0);
    expect(data.has(API_KEY)).toBe(false);
  });

  it('full storage: a plain error and nothing is kept (AC-17)', async () => {
    const { store, data, state } = fake();
    await must(store.keepApi(kept()));
    state.failWith = new Error('QUOTA_BYTES quota exceeded');
    expect(await store.keepApi(kept({ name: 'new.yaml' }))).toEqual({ ok: false, error: { type: 'storage-full', message: text.store.full } });
    expect(data.get(API_KEY)).toEqual(kept());
  });

  it('a save writes the mock and its marks in one write (AC-14)', async () => {
    const { store, data, state } = fake({ version: 1, mocks: [mock('a'), mock('b')], scenes: [] });
    await must(store.keepApi(kept({ marks: [mark('b')] })));
    const writes = state.writes;
    await must(store.updateMock(mock('a'), mock('a', { name: 'A' }), [mark('a'), mark('a', 'total')]));
    expect(state.writes).toBe(writes + 1);
    expect((data.get(API_KEY) as KeptApi).marks).toEqual([mark('b'), mark('a'), mark('a', 'total')]);
    // an undo: the save gives the marks left
    await must(store.updateMock(mock('a', { name: 'A' }), mock('a', { name: 'A2' }), [mark('a', 'total')]));
    expect((data.get(API_KEY) as KeptApi).marks).toEqual([mark('b'), mark('a', 'total')]);
    // a new mock
    await must(store.createMock(mock('c'), undefined, [mark('c')]));
    expect((data.get(API_KEY) as KeptApi).marks).toContainEqual(mark('c'));
  });

  it('deleting a mock drops its marks in the same write (AC-17)', async () => {
    const { store, data } = fake({ version: 1, mocks: [mock('a'), mock('b')], scenes: [] });
    await must(store.keepApi(kept({ marks: [mark('a'), mark('b')] })));
    await must(store.deleteMock('a'));
    expect((data.get(API_KEY) as KeptApi).marks).toEqual([mark('b')]);
  });

  it('without an API file, saves never write the key (and marks given are ignored)', async () => {
    const { store, data } = fake({ version: 1, mocks: [mock('a')], scenes: [] });
    await must(store.updateMock(mock('a'), mock('a', { name: 'A' }), [mark('a')]));
    await must(store.deleteMock('a'));
    expect(data.has(API_KEY)).toBe(false);
  });

  it('an unusable stored value counts as no API file and is not written over by a save', async () => {
    const { store, data } = fake({ version: 1, mocks: [mock('a')], scenes: [] });
    data.set(API_KEY, 'broken');
    expect(await store.readApi()).toBeUndefined();
    await must(store.deleteMock('a'));
    expect(data.get(API_KEY)).toBe('broken');
  });
});

describe('one kept file per kind (issue 25, AC-15)', () => {
  const open = (over: Partial<KeptApi> = {}): KeptApi => ({ name: 'orders.yaml', format: 'OpenAPI 3.1', updated: 1, endpoints: [{ method: 'GET', path: '/a', responses: [{ status: 200 }] }], notLoaded: 0, marks: [], newly: [], ...over });
  const async = (over: Partial<KeptApi> = {}): KeptApi => ({ name: 'live.yaml', format: 'AsyncAPI 3.0.0', updated: 2, endpoints: [], channels: [{ path: '/live', messages: [{ name: 'tick', schema: { type: 'object' } }] }], notLoaded: 0, marks: [], newly: [], ...over });
  const ws = (id: string): MockDef => mock(id, { match: { url: { type: 'param', value: '/live' } }, sequence: { pick: 'call', cues: [{ type: 'stream', kind: 'websocket', steps: [{ do: 'send', text: '{}' }], end: 'never' }] } });
  const mark = (m: string, field = 'steps[0]') => ({ mock: m, status: 0, field });

  it('OpenAPI and AsyncAPI files coexist; replace and remove act per kind; the OpenAPI value stays where issue 26 put it', async () => {
    const { store, data } = fake({ version: 1, mocks: [mock('a'), ws('w')], scenes: [] });
    await must(store.keepApi(open()));
    await must(store.keepApi(async(), 'asyncapi'));
    expect(data.get(API_KEY)).toEqual({ ...open(), asyncapi: async() });
    expect(await store.readApi()).toEqual(open());
    expect(await store.readApi('asyncapi')).toEqual(async());
    // replace one kind: the other stays
    await must(store.keepApi(async({ name: 'v2.yaml' }), 'asyncapi'));
    await must(store.keepApi(open({ name: 'o2.yaml' })));
    expect(await store.readApi()).toMatchObject({ name: 'o2.yaml' });
    expect(await store.readApi('asyncapi')).toMatchObject({ name: 'v2.yaml' });
    // remove one kind: the other stays
    await must(store.removeApi());
    expect(await store.readApi()).toBeUndefined();
    expect(data.get(API_KEY)).toEqual({ asyncapi: async({ name: 'v2.yaml' }) });
    await must(store.keepApi(open()));
    await must(store.removeApi('asyncapi'));
    expect(data.get(API_KEY)).toEqual(open());
    await must(store.removeApi());
    expect(data.has(API_KEY)).toBe(false);
  });

  it('marks of a saved mock go to the file of its kind; deletes prune both', async () => {
    const { store, data } = fake({ version: 1, mocks: [mock('a'), ws('w')], scenes: [] });
    await must(store.keepApi(open({ marks: [{ mock: 'a', status: 200, field: 'x' }] })));
    await must(store.keepApi(async(), 'asyncapi'));
    await must(store.updateMock(ws('w'), { ...ws('w'), name: 'W' }, [mark('w')]));
    const value = data.get(API_KEY) as KeptApi & { asyncapi: KeptApi };
    expect(value.asyncapi.marks).toEqual([mark('w')]);
    expect(value.marks).toEqual([{ mock: 'a', status: 200, field: 'x' }]);
    await must(store.deleteMock('w'));
    await must(store.deleteMock('a'));
    const after = data.get(API_KEY) as KeptApi & { asyncapi: KeptApi };
    expect(after.asyncapi.marks).toEqual([]);
    expect(after.marks).toEqual([]);
  });

  it('a corrupt asyncapi value is kept as it is by OpenAPI writes', async () => {
    const corrupt = { name: 'x', channels: 'not a list' };
    const { store, data } = fake({ version: 1, mocks: [mock('a'), mock('b')], scenes: [] });
    data.set(API_KEY, { asyncapi: corrupt });
    expect(await store.readApi('asyncapi')).toBeUndefined();
    await must(store.keepApi(open({ marks: [{ mock: 'b', status: 200, field: 'x' }] })));
    expect(data.get(API_KEY)).toEqual({ ...open({ marks: [{ mock: 'b', status: 200, field: 'x' }] }), asyncapi: corrupt });
    // a marks write (delete prunes OpenAPI marks)
    await must(store.deleteMock('b'));
    expect(data.get(API_KEY)).toEqual({ ...open(), asyncapi: corrupt });
    await must(store.removeApi());
    expect(data.get(API_KEY)).toEqual({ asyncapi: corrupt });
  });
});

describe('generated scenes (#34 AC-15)', () => {
  const generated = { packId: 'p1', model: 'qwen3:30b-a3b', promptHash: 'b'.repeat(64), seed: 5, at: '2026-12-09T12:00:00.000Z' };
  it('rename, on/off and move keep generated, and a fresh read still has it', async () => {
    const { store } = fake();
    const a: SceneDef = { ...scene('a'), generated };
    await must(store.createScene(a));
    await must(store.createScene(scene('b')));
    await must(store.updateScene(a, { ...a, name: 'Renamed' }));
    await must(store.updateScene({ ...a, name: 'Renamed' }, { ...a, name: 'Renamed', enabled: false }));
    await must(store.moveScene('a', 1));
    const file = await must(store.read());
    expect(file.scenes.map((s) => s.id)).toEqual(['b', 'a']);
    expect(file.scenes[1]).toEqual({ ...a, name: 'Renamed', enabled: false });
  });
});

describe('a copy keeps the "Keep on purpose" choices (#268)', () => {
  const open = (marks: KeptApi['marks']): KeptApi => ({ name: 'orders.yaml', format: 'OpenAPI 3.1', updated: 1, endpoints: [{ method: 'GET', path: '/a', responses: [{ status: 200 }] }], notLoaded: 0, marks, newly: [] });
  const async = (marks: KeptApi['marks']): KeptApi => ({ name: 'live.yaml', format: 'AsyncAPI 3.0.0', updated: 2, endpoints: [], channels: [{ path: '/live', messages: [{ name: 'tick', schema: { type: 'object' } }] }], notLoaded: 0, marks, newly: [] });
  const ws = (id: string): MockDef => mock(id, { match: { url: { type: 'param', value: '/live' } }, sequence: { pick: 'call', cues: [{ type: 'stream', kind: 'websocket', steps: [{ do: 'send', text: '{}' }], end: 'never' }] } });
  const mark = (m: string, field = 'total', status = 200) => ({ mock: m, status, field });
  const marksOf = (data: Map<string, unknown>) => (data.get(API_KEY) as KeptApi).marks;

  const api: KeptApi = { ...open([mark('a')]), endpoints: [{ method: 'GET', path: '/a', responses: [{ status: 200, schema: { type: 'object', properties: { total: { type: 'number' }, id: { type: 'number' } } } }] }] };
  const replying = (json: object) => mock('a', { match: { methods: ['GET'], url: { type: 'exact', value: '/a' } }, sequence: { pick: 'order', cues: [{ type: 'response', status: 200, json }] } });
  /** Copies the mock and reads back its verdict, the copy's and the card line. */
  async function copied(a: MockDef) {
    const { store } = fake({ version: 1, mocks: [a], scenes: [] });
    await must(store.keepApi(api));
    const card = async () => cardView((await store.readApi())!, (await must(store.read())).mocks, checksOf((await must(store.read())).mocks, api.endpoints), 1).line;
    const before = await card();
    const copy = await must(store.copyMock('a'));
    const marks = (await store.readApi())!.marks;
    const verdict = (m: MockDef) => verdictOf(m, checksOf([m], api.endpoints).get(m.id), marks);
    return { before, after: await card(), original: verdict(a), copy: verdict(copy), own: marks.filter((m) => m.mock === copy.id), id: copy.id };
  }

  it('#268 AC-1: the copy is "On purpose" and the count of mocks that do not match stays', async () => {
    const r = await copied(replying({ total: '1.5' }));
    expect(r.copy).toBe('purpose');
    expect(r.after).toBe(r.before);
  });

  it('#268 AC-2: the copy has the same marks under its own id, the others are unchanged', async () => {
    const { store, data, state } = fake({ version: 1, mocks: [mock('a'), mock('b')], scenes: [] });
    await must(store.keepApi(open([mark('a'), mark('b'), mark('a', 'id', 404)])));
    const writes = state.writes;
    const copy = await must(store.copyMock('a'));
    expect(state.writes).toBe(writes + 1);
    expect(marksOf(data)).toEqual([mark('a'), mark('b'), mark('a', 'id', 404), mark(copy.id), mark(copy.id, 'id', 404)]);
  });

  it('#268 AC-2: a mark saved meanwhile in another panel is copied too', async () => {
    const { store, data } = fake({ version: 1, mocks: [mock('a')], scenes: [] });
    await must(store.keepApi(open([mark('a')])));
    const save = store.updateMock(mock('a'), mock('a'), [mark('a'), mark('a', 'id')]);
    const copying = store.copyMock('a');
    await must(save);
    const copy = await must(copying);
    expect(marksOf(data)).toContainEqual(mark(copy.id, 'id'));
  });

  it('#268 AC-3: only the kept problems are kept in the copy, which does not match like the original', async () => {
    const r = await copied(replying({ total: '1.5', id: '2' }));
    expect(r.own).toEqual([mark(r.id)]);
    expect([r.original, r.copy]).toEqual(['bad', 'bad']);
  });

  it.each(['original', 'copy'])('#268 AC-4: an Undo in the %s takes the mark from that mock only', async (which) => {
    const { store, data } = fake({ version: 1, mocks: [mock('a')], scenes: [] });
    await must(store.keepApi(open([mark('a')])));
    const copy = await must(store.copyMock('a'));
    const [undone, other] = which === 'copy' ? [copy, mock('a')] : [mock('a'), copy];
    await must(store.updateMock(undone, undone, []));
    expect(marksOf(data)).toEqual([mark(other.id)]);
  });

  it.each(['original', 'copy'])('#268 AC-4: deleting the %s leaves the marks of the other', async (which) => {
    const { store, data } = fake({ version: 1, mocks: [mock('a')], scenes: [] });
    await must(store.keepApi(open([mark('a')])));
    const copy = await must(store.copyMock('a'));
    const [gone, other] = which === 'copy' ? [copy.id, 'a'] : ['a', copy.id];
    await must(store.deleteMock(gone));
    expect(marksOf(data)).toEqual([mark(other)]);
  });

  it.each(['a', 'w'])('#268 AC-5: with both files kept, a copy of %s gets its marks in that file only', async (id) => {
    const { store, data } = fake({ version: 1, mocks: [mock('a'), ws('w')], scenes: [] });
    const files = { openapi: [mark('a')], asyncapi: [mark('w', 'steps[0]', 0)] };
    await must(store.keepApi(open(files.openapi)));
    await must(store.keepApi(async(files.asyncapi), 'asyncapi'));
    const copy = await must(store.copyMock(id));
    const value = data.get(API_KEY) as KeptApi & { asyncapi: KeptApi };
    expect(value.marks).toEqual(id === 'a' ? [...files.openapi, mark(copy.id)] : files.openapi);
    expect(value.asyncapi.marks).toEqual(id === 'w' ? [...files.asyncapi, mark(copy.id, 'steps[0]', 0)] : files.asyncapi);
  });

  it('#268 AC-6: with no API file or no marks, the copy is made and the API file value is not written', async () => {
    const { store, data } = fake({ version: 1, mocks: [mock('a'), mock('b')], scenes: [] });
    const first = await must(store.copyMock('a'));
    expect(data.has(API_KEY)).toBe(false);
    await must(store.keepApi(open([mark('b')])));
    const before = data.get(API_KEY);
    const second = await must(store.copyMock('a'));
    // The fake copies values on set, so the same object means no write.
    expect(data.get(API_KEY)).toBe(before);
    expect(await ids(store)).toEqual(['a', second.id, first.id, 'b']);
  });

  it('#268 AC-7: a failed write stores neither the copy nor its marks', async () => {
    const { store, data, state } = fake({ version: 1, mocks: [mock('a')], scenes: [] });
    await must(store.keepApi(open([mark('a')])));
    state.failWith = new Error('QUOTA_BYTES quota exceeded');
    expect(await store.copyMock('a')).toEqual({ ok: false, error: { type: 'storage-full', message: text.store.full } });
    expect(await ids(store)).toEqual(['a']);
    expect(marksOf(data)).toEqual([mark('a')]);
  });

  describe('a mock imported as a copy (#275)', () => {
    const fileOf = (mocks: MockDef[]) => ({ version: 1 as const, mocks, scenes: [] });
    const renamed = (m: MockDef): MockDef => ({ ...m, name: `${m.name} v2` });
    /** Saves `saved`, keeps both API files with these marks, imports `incoming` with "copy" for each. */
    async function imported(saved: MockDef[], incoming: MockDef[], marks: KeptApi['marks'], socketMarks: KeptApi['marks'] = []) {
      const f = fake(fileOf(saved));
      await must(f.store.keepApi(open(marks)));
      await must(f.store.keepApi(async(socketMarks), 'asyncapi'));
      const writes = f.state.writes;
      const { ids: copies } = await must(f.store.importFile(fileOf(saved), fileOf(incoming), Object.fromEntries(incoming.map((m) => [`mock:${m.id}`, 'copy' as const]))));
      const value = f.data.get(API_KEY) as KeptApi & { asyncapi: KeptApi };
      return { copies, writes: f.state.writes - writes, marks: value.marks, socketMarks: value.asyncapi.marks, store: f.store };
    }

    it('#275 AC-1: the copy is "On purpose" and the count of mocks that do not match stays', async () => {
      const api: KeptApi = { ...open([mark('a')]), endpoints: [{ method: 'GET', path: '/a', responses: [{ status: 200, schema: { type: 'object', properties: { total: { type: 'number' } } } }] }] };
      const a = mock('a', { match: { methods: ['GET'], url: { type: 'exact', value: '/a' } }, sequence: { pick: 'order', cues: [{ type: 'response', status: 200, json: { total: '1.5' } }] } });
      const { store } = fake(fileOf([a]));
      await must(store.keepApi(api));
      await must(store.importFile(fileOf([a]), fileOf([renamed(a)]), { 'mock:a': 'copy' }));
      const { mocks } = await must(store.read());
      const marks = (await store.readApi())!.marks;
      const checks = checksOf(mocks, api.endpoints);
      expect(mocks.map((m) => verdictOf(m, checks.get(m.id), marks))).toEqual(['purpose', 'purpose']);
      expect(cardView((await store.readApi())!, mocks, checks, 1).line).toBe(cardView(api, [a], checksOf([a], api.endpoints), 1).line);
    });

    it('#275 AC-2: each copy gets the marks of its mock under its own id, in the same write', async () => {
      const saved = [mock('a'), mock('b'), mock('c')];
      const before = [mark('a'), mark('c'), mark('b', 'id', 404)];
      const r = await imported(saved, [renamed(saved[0]!), renamed(saved[1]!)], before);
      expect(r.writes).toBe(1);
      expect(r.marks).toEqual([...before, mark(r.copies[0]!), mark(r.copies[1]!, 'id', 404)]);
    });

    it('#275 AC-3: a problem that was not kept in the saved mock stays open in the copy', async () => {
      const api: KeptApi = { ...open([mark('a')]), endpoints: [{ method: 'GET', path: '/a', responses: [{ status: 200, schema: { type: 'object', properties: { total: { type: 'number' }, id: { type: 'number' } } } }] }] };
      const a = (json: object) => mock('a', { match: { methods: ['GET'], url: { type: 'exact', value: '/a' } }, sequence: { pick: 'order', cues: [{ type: 'response', status: 200, json }] } });
      const saved = a({ total: '1.5' });
      const { store } = fake(fileOf([saved]));
      await must(store.keepApi(api));
      const { ids } = await must(store.importFile(fileOf([saved]), fileOf([a({ total: '1.5', id: '2' })]), { 'mock:a': 'copy' }));
      const { mocks } = await must(store.read());
      const marks = (await store.readApi())!.marks;
      const checks = checksOf(mocks, api.endpoints);
      expect(mocks.map((m) => verdictOf(m, checks.get(m.id), marks))).toEqual(['purpose', 'bad']);
      expect(marks.filter((m) => m.mock === ids[0])).toEqual([mark(ids[0]!)]);
    });

    it('#275 AC-4: "add", "skip" and "replace" leave the marks as they are', async () => {
      const saved = [mock('a'), mock('b')];
      const { store, data } = fake(fileOf(saved));
      await must(store.keepApi(open([mark('a'), mark('b')])));
      await must(store.importFile(fileOf(saved), fileOf([renamed(saved[0]!), renamed(saved[1]!), mock('n')]), { 'mock:a': 'replace', 'mock:b': 'skip', 'mock:n': 'add' }));
      expect(marksOf(data)).toEqual([mark('a'), mark('b')]);
    });

    it('#275 AC-5: marks go to the file of the kind of the copy', async () => {
      const socket = mark('w', 'steps[0]', 0);
      const r = await imported([ws('w')], [renamed(ws('w'))], [], [socket]);
      expect(r.socketMarks).toEqual([socket, mark(r.copies[0]!, 'steps[0]', 0)]);
      expect(r.marks).toEqual([]);
    });

    it.each([
      ['HTTP', 'WebSocket', mock('a'), ws('a')],
      ['WebSocket', 'HTTP', ws('a'), mock('a')],
    ])('#275 AC-5: a %s mock copied from a %s version gets no marks', async (_, __, saved, incoming) => {
      const r = await imported([saved], [incoming], [mark('a')], [mark('a', 'steps[0]', 0)]);
      expect([r.marks, r.socketMarks]).toEqual([[mark('a')], [mark('a', 'steps[0]', 0)]]);
    });

    it('#275 AC-6: a refused import or a failed write stores nothing', async () => {
      const { store, data, state } = fake(fileOf([mock('a')]));
      await must(store.keepApi(open([mark('a')])));
      const before = structuredClone([...data]);
      const incoming = fileOf([renamed(mock('a'))]);
      expect(await store.importFile(fileOf([mock('b')]), incoming, { 'mock:a': 'copy' })).toMatchObject({ ok: false, error: { type: 'conflict' } });
      state.failWith = new Error('QUOTA_BYTES quota exceeded');
      expect(await store.importFile(fileOf([mock('a')]), incoming, { 'mock:a': 'copy' })).toMatchObject({ ok: false, error: { type: 'storage-full' } });
      expect([...data]).toEqual(before);
    });

    it('#275 AC-6: with no API file or no marks, the API file value is not written', async () => {
      const { store, data } = fake(fileOf([mock('a')]));
      await must(store.importFile(fileOf([mock('a')]), fileOf([renamed(mock('a'))]), { 'mock:a': 'copy' }));
      expect(data.has(API_KEY)).toBe(false);
      const saved = await must(store.read());
      await must(store.keepApi(open([])));
      const before = data.get(API_KEY);
      await must(store.importFile(saved, fileOf([renamed(mock('a'))]), { 'mock:a': 'copy' }));
      expect(data.get(API_KEY)).toBe(before);
    });
  });
});
