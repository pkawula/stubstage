import { encode } from '@stubstage/core';
import { DATA_KEY, LIVE_KEY } from './keys';
import { FORMAT_VERSION, loadMockFile, pageMocks, planImport, type Choices, type ImportPlan, type LoadError, type MockDef, type MockFile, type SceneDef } from '@stubstage/core/format';

export { DATA_KEY, LIVE_KEY };

export const STORAGE_FULL_MESSAGE = 'Storage is full. Delete some mocks and try again.';
export const CHANGED_ELSEWHERE_MESSAGE = 'This item changed elsewhere. Reload it and try again.';

export type StoreError =
  | { type: 'storage-full'; message: string }
  | { type: 'write-failed'; message: string }
  | { type: 'read-failed'; message: string }
  /** Stored data is broken. Writes are refused so it is never overwritten. */
  | { type: 'broken'; message: string; errors: LoadError[] }
  | { type: 'newer-version'; message: string; errors: LoadError[] }
  /** The change would make the file invalid. */
  | { type: 'invalid'; message: string; errors: LoadError[] }
  | { type: 'conflict'; message: string }
  | { type: 'not-found'; message: string };

export type StoreResult<T> = { ok: true; value: T } | { ok: false; error: StoreError };

/** The parts of the browser API used here, so tests can pass a fake. */
export interface StoreApi {
  storage: {
    get(key: string | string[]): Promise<Record<string, unknown>>;
    set(items: Record<string, unknown>): Promise<void>;
    remove(key: string): Promise<void>;
  };
  /** Runs `fn` with all other saves (any extension page or the worker) held back. Defaults to Web Locks, shared by the whole extension. */
  lock?: <T>(fn: () => Promise<T>) => Promise<T>;
  newId?: () => string;
}

const emptyFile = (): MockFile => ({ version: FORMAT_VERSION, mocks: [], scenes: [] });
const fail = (error: StoreError): { ok: false; error: StoreError } => ({ ok: false, error });
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Turns a stored value into a file or an error. Nothing stored reads as an empty file. */
export function parseStored(value: unknown): StoreResult<MockFile> {
  if (value === undefined) return { ok: true, value: emptyFile() };
  const loaded = loadMockFile(value);
  if (loaded.ok) return { ok: true, value: loaded.file };
  const newer = typeof value === 'object' && value !== null && typeof (value as { version?: unknown }).version === 'number' && (value as { version: number }).version > FORMAT_VERSION;
  const first = loaded.errors[0]?.message ?? 'Stored data is not valid';
  return newer
    ? fail({ type: 'newer-version', message: first, errors: loaded.errors })
    : fail({ type: 'broken', message: `Stored data is broken: ${first}`, errors: loaded.errors });
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

let localQueue: Promise<unknown> = Promise.resolve();
const defaultLock: NonNullable<StoreApi['lock']> = (fn) => {
  if (typeof navigator !== 'undefined' && navigator.locks) return navigator.locks.request('stubstage-store', fn);
  const run = localQueue.then(fn, fn);
  localQueue = run.catch(() => {});
  return run;
};

/** Move the item with `id` to `index` (clamped). */
function moved<T extends { id: string }>(list: readonly T[], id: string, index: number): T[] | undefined {
  const from = list.findIndex((x) => x.id === id);
  if (from === -1) return undefined;
  const out = [...list];
  const [item] = out.splice(from, 1);
  out.splice(Math.max(0, Math.min(index, out.length)), 0, item!);
  return out;
}

export function createStore(api: StoreApi) {
  const lock = api.lock ?? defaultLock;
  const newId = api.newId ?? (() => crypto.randomUUID());

  async function readRaw(): Promise<StoreResult<MockFile>> {
    let raw: Record<string, unknown>;
    try {
      raw = await api.storage.get(DATA_KEY);
    } catch (e) {
      return fail({ type: 'read-failed', message: `Could not read storage: ${messageOf(e)}` });
    }
    return parseStored(raw[DATA_KEY]);
  }

  /** Reads, changes and writes under the shared lock. A broken or newer file is never written over. */
  function change<T>(edit: (file: MockFile) => StoreResult<{ file: MockFile; value: T }>): Promise<StoreResult<T>> {
    return lock(async (): Promise<StoreResult<T>> => {
      const current = await readRaw();
      if (!current.ok) return current;
      const edited = edit(structuredClone(current.value));
      if (!edited.ok) return edited;
      const checked = loadMockFile(edited.value.file);
      if (!checked.ok) {
        return fail({ type: 'invalid', message: `The change is not valid: ${checked.errors[0]?.path ?? ''} ${checked.errors[0]?.message ?? ''}`.trim(), errors: checked.errors });
      }
      try {
        // The page copy goes in the same call, so the two can never disagree.
        await api.storage.set({ [DATA_KEY]: checked.file, [LIVE_KEY]: encode(pageMocks(checked.file)) });
      } catch (e) {
        const message = messageOf(e);
        return fail(/quota/i.test(message) ? { type: 'storage-full', message: STORAGE_FULL_MESSAGE } : { type: 'write-failed', message: `Could not save: ${message}` });
      }
      return { ok: true, value: edited.value.value };
    });
  }

  /** Makes the page copy match the data: for installs, startups and data saved before the copy existed. Broken data leaves no copy. */
  function syncLive(): Promise<StoreResult<void>> {
    return lock(async (): Promise<StoreResult<void>> => {
      let raw: Record<string, unknown>;
      try {
        raw = await api.storage.get([DATA_KEY, LIVE_KEY]);
      } catch (e) {
        return fail({ type: 'read-failed', message: `Could not read storage: ${messageOf(e)}` });
      }
      const parsed = parseStored(raw[DATA_KEY]);
      try {
        if (!parsed.ok) {
          if (LIVE_KEY in raw) await api.storage.remove(LIVE_KEY);
          return parsed;
        }
        const live = encode(pageMocks(parsed.value));
        if (raw[LIVE_KEY] !== live) await api.storage.set({ [LIVE_KEY]: live });
        return { ok: true, value: undefined };
      } catch (e) {
        return fail({ type: 'write-failed', message: `Could not save: ${messageOf(e)}` });
      }
    });
  }

  const ok = <T>(file: MockFile, value: T) => ({ ok: true as const, value: { file, value } });
  const missing = (what: string) => fail({ type: 'not-found', message: `${what} does not exist` });
  const conflict = () => fail({ type: 'conflict', message: CHANGED_ELSEWHERE_MESSAGE });

  return {
    /** Mocks and scenes as saved. Empty storage is an empty file. */
    read: readRaw,
    syncLive,

    /**
     * One locked save of data and page copy. `base` is the data the preview was made from: if what is saved differs, nothing is saved.
     * Broken or newer data is refused with the usual error.
     */
    importFile: (base: MockFile, incoming: MockFile, choices: Choices) =>
      change<Pick<ImportPlan, 'counts' | 'notes'>>((file) => {
        if (!deepEqual(file, base)) return conflict();
        const plan = planImport(file, incoming, choices, newId);
        return ok(plan.file, { counts: plan.counts, notes: plan.notes });
      }),

    createMock: (mock: MockDef, index?: number) =>
      change((file) => {
        const mocks = [...file.mocks, mock];
        const at = index === undefined ? mocks.length - 1 : index;
        return ok({ ...file, mocks: moved(mocks, mock.id, at) ?? mocks }, mock);
      }),

    /** `base` is the copy the editor started from. If the saved item differs, nothing is saved. */
    updateMock: (base: MockDef, next: MockDef) =>
      change((file) => {
        const at = file.mocks.findIndex((m) => m.id === base.id);
        if (at === -1) return conflict();
        if (!deepEqual(file.mocks[at], base)) return conflict();
        if (next.id !== base.id) return fail({ type: 'invalid', message: 'The id of a mock cannot change', errors: [{ path: 'id', message: 'The id of a mock cannot change' }] });
        const mocks = [...file.mocks];
        mocks[at] = next;
        return ok({ ...file, mocks }, next);
      }),

    /** The copy has a new id, sits right after the original and keeps its scene. */
    copyMock: (id: string) =>
      change((file) => {
        const at = file.mocks.findIndex((m) => m.id === id);
        const original = file.mocks[at];
        if (!original) return missing('Mock');
        const copy: MockDef = { ...structuredClone(original), id: newId(), name: `${original.name} (copy)` };
        const mocks = [...file.mocks];
        mocks.splice(at + 1, 0, copy);
        return ok({ ...file, mocks }, copy);
      }),

    deleteMock: (id: string) =>
      change((file) => (file.mocks.some((m) => m.id === id) ? ok({ ...file, mocks: file.mocks.filter((m) => m.id !== id) }, undefined) : missing('Mock'))),

    /** Puts one mock at a new place in the priority order. */
    moveMock: (id: string, index: number) =>
      change((file) => {
        const mocks = moved(file.mocks, id, index);
        return mocks ? ok({ ...file, mocks }, undefined) : missing('Mock');
      }),

    createScene: (scene: SceneDef) => change((file) => ok({ ...file, scenes: [...file.scenes, scene] }, scene)),

    updateScene: (base: SceneDef, next: SceneDef) =>
      change((file) => {
        const at = file.scenes.findIndex((s) => s.id === base.id);
        if (at === -1 || !deepEqual(file.scenes[at], base)) return conflict();
        if (next.id !== base.id) return fail({ type: 'invalid', message: 'The id of a scene cannot change', errors: [{ path: 'id', message: 'The id of a scene cannot change' }] });
        const scenes = [...file.scenes];
        scenes[at] = next;
        return ok({ ...file, scenes }, next);
      }),

    /** Its mocks stay, without a scene. */
    deleteScene: (id: string) =>
      change((file) => {
        if (!file.scenes.some((s) => s.id === id)) return missing('Scene');
        const mocks = file.mocks.map((m) => {
          if (m.sceneId !== id) return m;
          const rest = { ...m };
          delete rest.sceneId;
          return rest;
        });
        return ok({ ...file, mocks, scenes: file.scenes.filter((s) => s.id !== id) }, undefined);
      }),

    moveScene: (id: string, index: number) =>
      change((file) => {
        const scenes = moved(file.scenes, id, index);
        return scenes ? ok({ ...file, scenes }, undefined) : missing('Scene');
      }),
  };
}

export type Store = ReturnType<typeof createStore>;

/** The store on the real browser storage. */
export const store = (): Store =>
  createStore({
    storage: {
      get: (key) => browser.storage.local.get(key),
      set: (items) => browser.storage.local.set(items),
      remove: (key) => browser.storage.local.remove(key),
    },
  });
