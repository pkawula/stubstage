import { describe, expect, it } from 'vitest';
import { activeMocks, encode } from '@stubstage/core';
import { exportText, loadMockFile, parseImport, previewImport, type Choices, type MockDef, type MockFile, type SceneDef } from '@stubstage/core/format';
import { createStore, DATA_KEY, LIVE_KEY, type StoreApi } from './store';
import { text as ui } from './text/text';

const mock = (id: string, over: Partial<MockDef> = {}): MockDef => ({ id, name: `Mock ${id}`, enabled: true, match: { url: { type: 'exact', value: `/${id}` } }, response: { status: 200 }, ...over });
const scene = (id: string, enabled = true): SceneDef => ({ id, name: `Scene ${id}`, enabled });
const file = (mocks: MockDef[], scenes: SceneDef[] = []): MockFile => ({ version: 1, mocks, scenes });

/** Fake storage that copies values, counts set calls and can fail. */
function fake(initial?: unknown, withCopy = true) {
  const mem = new Map<string, unknown>();
  if (initial !== undefined) {
    mem.set(DATA_KEY, structuredClone(initial));
    const f = loadMockFile(initial);
    if (withCopy && f.ok) mem.set(LIVE_KEY, encode(activeMocks(f.file)));
  }
  const state = { failWith: undefined as Error | undefined, sets: 0 };
  let n = 0;
  const api: StoreApi = {
    storage: {
      get: async (key) => Object.fromEntries([key].flat().filter((k) => mem.has(k)).map((k) => [k, structuredClone(mem.get(k))])),
      remove: async (key) => void mem.delete(key),
      set: async (items) => {
        if (state.failWith) throw state.failWith;
        state.sets++;
        for (const [k, v] of Object.entries(items)) mem.set(k, structuredClone(v));
      },
    },
    newId: () => `new-${++n}`,
  };
  const snapshot = () => JSON.stringify([...mem.entries()]);
  return { mem, state, snapshot, store: createStore(api) };
}

const incomingOf = (f: MockFile): MockFile => {
  const r = parseImport(exportText(f)!);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.file;
};
const must = async <T>(p: Promise<{ ok: true; value: T } | { ok: false; error: unknown }>): Promise<T> => {
  const r = await p;
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.value;
};

describe('AC-4: nothing is saved before Confirm', () => {
  it('reading a file and its preview write nothing', async () => {
    const { store, snapshot, state } = fake(file([mock('a')], [scene('s')]));
    const before = snapshot();
    const base = await must(store.read());
    const incoming = incomingOf(file([mock('a', { name: 'Changed' }), mock('n')]));
    const preview = previewImport(base, incoming);
    expect(preview.mocks.map((m) => m.status)).toEqual(['different', 'new']);
    expect(state.sets).toBe(0);
    expect(snapshot()).toBe(before);
  });

  it('the file state is kept on import (on and off)', async () => {
    const { store, mem } = fake(file([]));
    const base = await must(store.read());
    await must(store.importFile(base, incomingOf(file([mock('on'), mock('off', { enabled: false })], [scene('s', false)])), {}));
    const saved = (mem.get(DATA_KEY) as MockFile);
    expect(saved.mocks.map((m) => m.enabled)).toEqual([true, false]);
    expect(saved.scenes[0]?.enabled).toBe(false);
  });
});

describe('AC-5: import applies the choices through the store', () => {
  it('adds, replaces in place and copies, and saves the page copy of what is on', async () => {
    const { store, mem } = fake(file([mock('a'), mock('b'), mock('c')]));
    const base = await must(store.read());
    const incoming = incomingOf(file([mock('b', { name: 'B2' }), mock('c', { name: 'C2' }), mock('n')]));
    const choices: Choices = { 'mock:b': 'replace', 'mock:c': 'copy' };
    const result = await must(store.importFile(base, incoming, choices));
    expect(result.counts).toEqual({ added: 1, replaced: 1, copied: 1, skipped: 0 });
    expect(result.ids).toEqual(['b', 'new-1', 'n']); // what the file brought, so it can be shown and switched on (#211)
    const saved = mem.get(DATA_KEY) as MockFile;
    expect(saved.mocks.map((m) => [m.id, m.name])).toEqual([['a', 'Mock a'], ['b', 'B2'], ['c', 'Mock c'], ['new-1', 'C2 (copy)'], ['n', 'Mock n']]);
    expect(mem.get(LIVE_KEY)).toBe(encode(activeMocks(saved)));
  });

  it('reports the mocks added without a scene', async () => {
    const { store } = fake(file([]));
    const base = await must(store.read());
    const incoming = incomingOf(file([mock('n', { sceneId: 't' })], [scene('t')]));
    const result = await must(store.importFile(base, incoming, { 'scene:t': 'skip' }));
    expect(result.notes['mock:n']).toMatch(/without a scene/);
  });
});

describe('AC-6: a refused or failed import leaves data and page copy byte for byte', () => {
  const start = () => fake(file([mock('a')], [scene('s')]));

  it('refused files change nothing (parsing never touches storage)', () => {
    const { snapshot } = start();
    const before = snapshot();
    for (const text of ['', '{nope', '{"version":2,"mocks":[],"scenes":[]}', '{"__proto__":{},"version":1,"mocks":[],"scenes":[]}']) expect(parseImport(text).ok).toBe(false);
    expect(snapshot()).toBe(before);
  });

  it('a full storage gives the storage-full error and keeps everything', async () => {
    const { store, state, snapshot } = start();
    const base = await must(store.read());
    const before = snapshot();
    state.failWith = new Error('QUOTA_BYTES quota exceeded');
    const r = await store.importFile(base, incomingOf(file([mock('n')])), {});
    expect(r).toEqual({ ok: false, error: { type: 'storage-full', message: ui.store.full } });
    expect(snapshot()).toBe(before);
  });

  it('any failed write gives an error and keeps everything', async () => {
    const { store, state, snapshot } = start();
    const base = await must(store.read());
    const before = snapshot();
    state.failWith = new Error('disk on fire');
    const r = await store.importFile(base, incomingOf(file([mock('n')])), {});
    expect(r).toMatchObject({ ok: false, error: { type: 'write-failed' } });
    expect(snapshot()).toBe(before);
  });

  it('cancel is not calling the store: nothing changes', async () => {
    const { store, snapshot } = start();
    const before = snapshot();
    previewImport(await must(store.read()), incomingOf(file([mock('n')])));
    expect(snapshot()).toBe(before);
  });
});

describe('AC-7: confirm checks the data again and saves once', () => {
  it('refuses when the data changed after the preview, with the existing error', async () => {
    const { store, snapshot } = fake(file([mock('a')]));
    const base = await must(store.read());
    await must(store.createMock(mock('other')));
    const before = snapshot();
    const r = await store.importFile(base, incomingOf(file([mock('n')])), {});
    expect(r).toEqual({ ok: false, error: { type: 'conflict', message: ui.store.changedElsewhere } });
    expect(snapshot()).toBe(before);
  });

  it('refuses when the data is broken or newer, and never writes over it', async () => {
    for (const [bad, type] of [[{ version: 1, mocks: [{ id: 'x' }], scenes: [] }, 'broken'], [{ version: 2, mocks: [], scenes: [] }, 'newer-version']] as const) {
      const { store, snapshot } = fake(bad);
      const before = snapshot();
      const r = await store.importFile(file([]), incomingOf(file([mock('n')])), {});
      expect(r).toMatchObject({ ok: false, error: { type } });
      expect(snapshot()).toBe(before);
    }
  });

  it('is one save of data and page copy together', async () => {
    const { store, state, mem } = fake(file([mock('a')]));
    const base = await must(store.read());
    state.sets = 0;
    await must(store.importFile(base, incomingOf(file([mock('n'), mock('off', { enabled: false })])), {}));
    expect(state.sets).toBe(1);
    const live = JSON.parse(mem.get(LIVE_KEY) as string) as unknown;
    expect(JSON.stringify(live)).toContain('"n"');
    expect(JSON.stringify(live)).not.toContain('"off"');
  });

  it('runs under the shared lock, one after another with other saves', async () => {
    const { store, mem } = fake(file([mock('a')]));
    const base = await must(store.read());
    const order: string[] = [];
    const [imported, created] = await Promise.all([
      store.importFile(base, incomingOf(file([mock('n')])), {}).then((r) => (order.push('import'), r)),
      store.createMock(mock('z')).then((r) => (order.push('create'), r)),
    ]);
    // Whichever ran second saw the other's result: either the import went first and the create kept it, or the import was refused as outdated.
    expect(imported.ok || (!imported.ok && imported.error.type === 'conflict')).toBe(true);
    expect(created.ok).toBe(true);
    const saved = mem.get(DATA_KEY) as MockFile;
    expect(saved.mocks.map((m) => m.id)).toContain('z');
    expect(mem.get(LIVE_KEY)).toBe(encode(activeMocks(saved)));
  });
});
