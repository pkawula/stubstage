import { encode } from '@stubstage/core';
import { API_KEY, CONFIRM_KEY, DATA_KEY, LIVE_KEY } from './keys';
import { kindOfMock, keptSize, MAX_API_BYTES, parseKeptFiles, pruneMarks, type ApiKind, type KeptApi, type KeptFiles, type Mark } from './api-check';
import { entryOf, neededEntries, parseConfirmed, pruned } from './confirmations';
import { text } from './text/text';
import { couldNotSave, storeInvalid } from './text/compose';
import { lineOf, wordsOf, type ProblemLine } from './problem-text';
import { FORMAT_VERSION, loadMockFile, pageMocks, planImport, type Choices, type ImportPlan, type MockDef, type MockFile, type SceneDef } from '@stubstage/core/format';
import { withLock } from './lock';

export { DATA_KEY, LIVE_KEY };

export type StoreError =
  | { type: 'storage-full'; message: string }
  | { type: 'write-failed'; message: string }
  | { type: 'read-failed'; message: string }
  /** Stored data is broken. Writes are refused so it is never overwritten. */
  | { type: 'broken'; message: string; errors: ProblemLine[] }
  | { type: 'newer-version'; message: string; errors: ProblemLine[] }
  /** The change would make the file invalid. */
  | { type: 'invalid'; message: string; errors: ProblemLine[] }
  | { type: 'conflict'; message: string }
  /** The derived API file is over 4 MB (issue 26). */
  | { type: 'too-big'; message: string }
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
  const first = loaded.errors[0] ? wordsOf(loaded.errors[0]) : text.store.notValid;
  const errors = loaded.errors.map(lineOf);
  return newer ? fail({ type: 'newer-version', message: first, errors }) : fail({ type: 'broken', message: text.store.broken({ first }), errors });
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** Mocks an import brings in (new, replaced or copied) that may send requests to another site and are not confirmed (gh-55, D3). */
export const heldAfterImport = (base: MockFile, next: MockFile, confirmed: readonly string[]): MockDef[] =>
  next.mocks.filter((m) => {
    const before = base.mocks.find((x) => x.id === m.id);
    return neededEntries(m).some((e) => !confirmed.includes(e)) && !(before && deepEqual(before, m));
  });

/** The keys the caller saw are exactly what the mock needs now. */
const sameEntries = (need: readonly string[], id: string, keys: readonly string[]): boolean => need.length === keys.length && keys.every((k) => need.includes(entryOf(id, k)));

/** The marks one save sets for its mock: the given list, or those stored for the mock it is a copy of (`from`). */
type MarksOf = { id: string; list: readonly Mark[] } | { id: string; from: string };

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
  const lock: NonNullable<StoreApi['lock']> = api.lock ?? ((fn) => withLock('stubstage-store', fn));
  const newId = api.newId ?? (() => crypto.randomUUID());

  async function readRaw(): Promise<StoreResult<MockFile>> {
    let raw: Record<string, unknown>;
    try {
      raw = await api.storage.get(DATA_KEY);
    } catch (e) {
      return fail({ type: 'read-failed', message: text.common.couldNotRead({ message: messageOf(e) }) });
    }
    return parseStored(raw[DATA_KEY]);
  }

  /** The confirmed destinations (gh-55); undefined when they cannot be read (then they count as none, and are not written over). */
  async function readConfirmed(): Promise<string[] | undefined> {
    try {
      return parseConfirmed((await api.storage.get(CONFIRM_KEY))[CONFIRM_KEY]);
    } catch {
      return undefined;
    }
  }

  /**
   * Reads, changes and writes under the shared lock. A broken or newer file is never written over. In the same write, the
   * confirmations of the mocks the edit saved or deleted (`touched`) keep only the one that fits where each goes now (gh-55, A2);
   * `add` is a new one, and is refused when the list cannot be read (it would wipe the others).
   */
  function change<T>(
    edit: (file: MockFile, confirmed: readonly string[]) => StoreResult<{ file: MockFile; value: T; touched?: readonly string[]; marks?: MarksOf | readonly MarksOf[] }>,
    add?: string | readonly string[],
    marks?: MarksOf | readonly MarksOf[],
  ): Promise<StoreResult<T>> {
    return lock(async (): Promise<StoreResult<T>> => {
      const current = await readRaw();
      if (!current.ok) return current;
      const confirmed = await readConfirmed();
      if (confirmed === undefined && add !== undefined) return fail({ type: 'read-failed', message: text.store.confirmUnreadable });
      const edited = edit(structuredClone(current.value), confirmed ?? []);
      if (!edited.ok) return edited;
      const checked = loadMockFile(edited.value.file);
      if (!checked.ok) {
        return fail({ type: 'invalid', message: storeInvalid(checked.errors[0]?.path ?? '', checked.errors[0] ? wordsOf(checked.errors[0]) : ''), errors: checked.errors.map(lineOf) });
      }
      const after = confirmed === undefined ? undefined : pruned(checked.file, confirmed, edited.value.touched ?? [], add);
      const write = after !== undefined && !deepEqual(after, confirmed) ? { [CONFIRM_KEY]: after } : {};
      const apiWrite = await marksAfter(checked.file, edited.value.marks ?? marks);
      try {
        // The page copy goes in the same call, so the two can never disagree.
        await api.storage.set({ [DATA_KEY]: checked.file, [LIVE_KEY]: encode(pageMocks(checked.file)), ...write, ...apiWrite });
      } catch (e) {
        const message = messageOf(e);
        return fail(/quota/i.test(message) ? { type: 'storage-full', message: text.store.full } : { type: 'write-failed', message: couldNotSave(message) });
      }
      return { ok: true, value: edited.value.value };
    });
  }

  /** The stored API files (issue 26; one per kind since issue 25) as they are, or undefined when there is none or they cannot be read. */
  async function readApiRaw(): Promise<{ raw: Record<string, unknown>; files: KeptFiles } | undefined> {
    try {
      const raw = (await api.storage.get(API_KEY))[API_KEY];
      const files = parseKeptFiles(raw);
      // A stored `asyncapi` value that does not read (corrupt) still counts: OpenAPI writes keep it as it is.
      const corrupt = typeof raw === 'object' && raw !== null && Object.hasOwn(raw, 'asyncapi');
      return files.openapi || files.asyncapi || corrupt ? { raw: raw as Record<string, unknown>, files } : undefined;
    } catch {
      return undefined;
    }
  }

  /** The stored value of one kind as it was written (unknown fields kept). An `asyncapi` value is returned even when it does not read. */
  const rawOf = (raw: Record<string, unknown>, files: KeptFiles, kind: ApiKind): Record<string, unknown> | undefined => {
    if (kind === 'asyncapi') return Object.hasOwn(raw, 'asyncapi') ? (raw.asyncapi as Record<string, unknown>) : undefined;
    if (!files[kind]) return undefined;
    const top = { ...raw };
    delete top.asyncapi;
    return top;
  };
  /** The stored value: the OpenAPI file at the top, as issue 26 wrote it, and the AsyncAPI file under `asyncapi`. */
  const valueOf = (openapi: Record<string, unknown> | undefined, asyncapi: Record<string, unknown> | undefined): Record<string, unknown> | undefined =>
    openapi || asyncapi ? { ...(openapi ?? {}), ...(asyncapi ? { asyncapi } : {}) } : undefined;

  /**
   * The API file write that goes with a data write: marks of deleted mocks are dropped (AC-17), and the saved mock's marks
   * are set when the editor gives them (AC-14), in the file of the mock's kind. Nothing when there is no API file or nothing changes.
   */
  async function marksAfter(file: MockFile, given?: MarksOf | readonly MarksOf[]): Promise<Record<string, unknown>> {
    const groups: readonly MarksOf[] = given === undefined ? [] : Array.isArray(given) ? given : [given as MarksOf];
    const got = await readApiRaw();
    if (!got) return {};
    const ids = new Set(file.mocks.map((m) => m.id));
    let changed = false;
    const parts: Partial<Record<ApiKind, Record<string, unknown>>> = {};
    for (const kind of ['openapi', 'asyncapi'] as const) {
      const kept = got.files[kind];
      const raw = rawOf(got.raw, got.files, kind);
      if (!raw) continue;
      if (!kept) {
        parts[kind] = raw;
        continue;
      }
      let next = pruneMarks(kept.marks, ids);
      const ofKind = (id: string) => file.mocks.some((m) => m.id === id && kindOfMock(m) === kind);
      for (const marks of groups) {
        // A copy takes the marks of its original only when both are of this file's kind (#275).
        const list = !('from' in marks)
          ? marks.list.filter((m) => m.mock === marks.id)
          : ofKind(marks.from)
            ? next.filter((m) => m.mock === marks.from).map((m) => ({ ...m, mock: marks.id }))
            : [];
        next = [...next.filter((m) => m.mock !== marks.id), ...(ofKind(marks.id) ? list : [])];
      }
      if (!deepEqual(next, kept.marks)) changed = true;
      parts[kind] = deepEqual(next, kept.marks) ? raw : { ...raw, marks: next };
    }
    return changed ? { [API_KEY]: valueOf(parts.openapi, parts.asyncapi) } : {};
  }

  /** Makes the page copy match the data: for installs, startups and data saved before the copy existed. Broken data leaves no copy. */
  function syncLive(): Promise<StoreResult<void>> {
    return lock(async (): Promise<StoreResult<void>> => {
      let raw: Record<string, unknown>;
      try {
        raw = await api.storage.get([DATA_KEY, LIVE_KEY]);
      } catch (e) {
        return fail({ type: 'read-failed', message: text.common.couldNotRead({ message: messageOf(e) }) });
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
        return fail({ type: 'write-failed', message: couldNotSave(messageOf(e)) });
      }
    });
  }

  const ok = <T>(file: MockFile, value: T, touched: readonly string[] = [], marks?: MarksOf | readonly MarksOf[]) => ({ ok: true as const, value: { file, value, touched, marks } });
  const add = (file: MockFile, mock: MockDef, index?: number) => {
    const mocks = [...file.mocks, mock];
    const at = index === undefined ? mocks.length - 1 : index;
    return ok({ ...file, mocks: moved(mocks, mock.id, at) ?? mocks }, mock, [mock.id]);
  };
  const update = (file: MockFile, base: MockDef, next: MockDef) => {
    const at = file.mocks.findIndex((m) => m.id === base.id);
    if (at === -1) return conflict();
    if (!deepEqual(file.mocks[at], base)) return conflict();
    if (next.id !== base.id) return fail({ type: 'invalid', message: text.common.idCannotChange({ what: 'mock' }), errors: [{ path: 'id', message: text.common.idCannotChange({ what: 'mock' }) }] });
    const mocks = [...file.mocks];
    mocks[at] = next;
    return ok({ ...file, mocks }, next, [next.id]);
  };
  const missing = (what: string) => fail({ type: 'not-found', message: text.store.notFound({ what }) });
  const conflict = () => fail({ type: 'conflict', message: text.store.changedElsewhere });

  return {
    /** Mocks and scenes as saved. Empty storage is an empty file. */
    read: readRaw,
    syncLive,

    /**
     * One locked save of data and page copy. `base` is the data the preview was made from: if what is saved differs, nothing is saved.
     * Broken or newer data is refused with the usual error. `ids`: the mocks it added or replaced.
     */
    importFile: (base: MockFile, incoming: MockFile, choices: Choices) =>
      change<Pick<ImportPlan, 'counts' | 'notes'> & { ids: string[] }>((file, confirmed) => {
        if (!deepEqual(file, base)) return conflict();
        const plan = planImport(file, incoming, choices, newId);
        // Mocks that may send requests to another site come in switched off until confirmed (gh-55, D3).
        const held = new Set(heldAfterImport(file, plan.file, confirmed).map((m) => m.id));
        const mocks = plan.file.mocks.map((m) => (held.has(m.id) ? { ...m, enabled: false } : m));
        const touched = mocks.filter((m) => !file.mocks.some((x) => x.id === m.id && deepEqual(x, m))).map((m) => m.id);
        return ok({ ...plan.file, mocks }, { counts: plan.counts, notes: plan.notes, ids: touched }, touched, plan.copies);
      }),

    /**
     * Confirms where saved mock `id` sends requests now (`keys`: its destination origin or `unknown:` and a hash, and its header key `headers:` and a hash, as the warning lists them) and switches it
     * on, in one write: a failure changes nothing. Refused as changed elsewhere when the mock now goes somewhere else.
     */
    confirm: (id: string, keys: readonly string[]) =>
      change<MockDef>((file) => {
        const at = file.mocks.findIndex((m) => m.id === id);
        const saved = file.mocks[at];
        if (!saved) return missing(text.common.mock);
        if (!sameEntries(neededEntries(saved), id, keys)) return conflict();
        const mocks = [...file.mocks];
        mocks[at] = { ...saved, enabled: true };
        return ok({ ...file, mocks }, mocks[at]!, [id]);
      }, keys.map((k) => entryOf(id, k))),

    /**
     * The editor's "Save and confirm" (gh-55, A2): saves the draft switched on (a new mock when `base` is undefined, else like
     * `updateMock`) and confirms where it goes, in one write.
     */
    saveAndConfirm: (base: MockDef | undefined, next: MockDef, keys: readonly string[], marks?: readonly Mark[]) =>
      change<MockDef>(
        (file) => {
          const mock = { ...next, enabled: true };
          if (!sameEntries(neededEntries(mock), mock.id, keys)) return conflict();
          return base === undefined ? add(file, mock) : update(file, base, mock);
        },
        keys.map((k) => entryOf(next.id, k)),
        marks && { id: next.id, list: marks },
      ),

    /**
     * The AI review's "Add" (#35): the scenes and their mocks of `incoming` (as `scenesFromPack` made them) at the end, and the
     * marks of the mocks that break the API file on purpose, in one write: a failure adds nothing.
     */
    addScenes: (incoming: MockFile, marks: readonly Mark[]) =>
      change<void>(
        (file) => ok({ ...file, scenes: [...file.scenes, ...incoming.scenes], mocks: [...file.mocks, ...incoming.mocks] }, undefined, incoming.mocks.map((m) => m.id)),
        undefined,
        incoming.mocks.map((m) => ({ id: m.id, list: marks.filter((x) => x.mock === m.id) })),
      ),

    /** `marks`: the problems of this mock kept on purpose (issue 26), written with it when an API file is kept. */
    createMock: (mock: MockDef, index?: number, marks?: readonly Mark[]) => change((file) => add(file, mock, index), undefined, marks && { id: mock.id, list: marks }),

    /** `base` is the copy the editor started from. If the saved item differs, nothing is saved. `marks`: as in `createMock`. */
    updateMock: (base: MockDef, next: MockDef, marks?: readonly Mark[]) => change((file) => update(file, base, next), undefined, marks && { id: next.id, list: marks }),

    /** The copy has a new id, sits right after the original and keeps its scene and its "Keep on purpose" choices (#268). */
    copyMock: (id: string) =>
      change((file) => {
        const at = file.mocks.findIndex((m) => m.id === id);
        const original = file.mocks[at];
        if (!original) return missing(text.common.mock);
        const copy: MockDef = { ...structuredClone(original), id: newId(), name: text.store.copyName({ name: original.name }) };
        const mocks = [...file.mocks];
        mocks.splice(at + 1, 0, copy);
        return ok({ ...file, mocks }, copy, [], { id: copy.id, from: id });
      }),

    deleteMock: (id: string) =>
      change((file) => (file.mocks.some((m) => m.id === id) ? ok({ ...file, mocks: file.mocks.filter((m) => m.id !== id) }, undefined, [id]) : missing(text.common.mock))),

    /** Switches mocks on in one write (after an import). A mock that is gone by now is left out. */
    enableMocks: (ids: readonly string[]) => change((file) => ok({ ...file, mocks: file.mocks.map((m) => (ids.includes(m.id) ? { ...m, enabled: true } : m)) }, undefined)),

    /** Puts one mock at a new place in the priority order. */
    moveMock: (id: string, index: number) =>
      change((file) => {
        const mocks = moved(file.mocks, id, index);
        return mocks ? ok({ ...file, mocks }, undefined) : missing(text.common.mock);
      }),

    createScene: (scene: SceneDef) => change((file) => ok({ ...file, scenes: [...file.scenes, scene] }, scene)),

    updateScene: (base: SceneDef, next: SceneDef) =>
      change((file) => {
        const at = file.scenes.findIndex((s) => s.id === base.id);
        if (at === -1 || !deepEqual(file.scenes[at], base)) return conflict();
        if (next.id !== base.id) return fail({ type: 'invalid', message: text.common.idCannotChange({ what: 'scene' }), errors: [{ path: 'id', message: text.common.idCannotChange({ what: 'scene' }) }] });
        const scenes = [...file.scenes];
        scenes[at] = next;
        return ok({ ...file, scenes }, next);
      }),

    /** Its mocks stay, without a scene. */
    deleteScene: (id: string) =>
      change((file) => {
        if (!file.scenes.some((s) => s.id === id)) return missing(text.common.scene);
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
        return scenes ? ok({ ...file, scenes }, undefined) : missing(text.common.scene);
      }),

    /** The kept API file of a kind (issue 26; OpenAPI unless said); undefined when there is none. */
    readApi: async (kind: ApiKind = 'openapi'): Promise<KeptApi | undefined> => (await readApiRaw())?.files[kind],

    /**
     * Keeps an API file, replacing any kept one of the same kind (AC-10, AC-15; issue 25 AC-15: the other kind stays). Marks of mocks
     * that no longer exist are dropped. Over 4 MB or full storage: a plain error, and nothing is written (AC-17). Given a function, it
     * builds the value from the kept file and the saved mocks read under the lock, so a mark saved meanwhile (another panel) is not
     * lost; mocks are undefined when unreadable.
     */
    keepApi: (make: KeptApi | ((old: KeptApi | undefined, mocks: readonly MockDef[] | undefined) => KeptApi), kind: ApiKind = 'openapi') =>
      lock(async (): Promise<StoreResult<KeptApi>> => {
        const data = await readRaw();
        const got = await readApiRaw();
        const kept = typeof make === 'function' ? make(got?.files[kind], data.ok ? data.value.mocks : undefined) : make;
        const value = data.ok ? { ...kept, marks: pruneMarks(kept.marks, new Set(data.value.mocks.map((m) => m.id))) } : kept;
        if (keptSize(value) > MAX_API_BYTES) return fail({ type: 'too-big', message: text.check.tooBig });
        const other: ApiKind = kind === 'openapi' ? 'asyncapi' : 'openapi';
        const otherRaw = got ? rawOf(got.raw, got.files, other) : undefined;
        const stored = kind === 'openapi' ? valueOf(value as unknown as Record<string, unknown>, otherRaw) : valueOf(otherRaw, value as unknown as Record<string, unknown>);
        try {
          await api.storage.set({ [API_KEY]: stored });
        } catch (e) {
          const message = messageOf(e);
          return fail(/quota/i.test(message) ? { type: 'storage-full', message: text.store.full } : { type: 'write-failed', message: couldNotSave(message) });
        }
        return { ok: true, value };
      }),

    /** Deletes the kept API file of a kind and all its marks (AC-16); the other kind stays. Mocks are not touched. */
    removeApi: (kind: ApiKind = 'openapi') =>
      lock(async (): Promise<StoreResult<void>> => {
        try {
          const got = await readApiRaw();
          const other: ApiKind = kind === 'openapi' ? 'asyncapi' : 'openapi';
          const otherRaw = got ? rawOf(got.raw, got.files, other) : undefined;
          if (otherRaw) await api.storage.set({ [API_KEY]: other === 'openapi' ? valueOf(otherRaw, undefined) : valueOf(undefined, otherRaw) });
          else await api.storage.remove(API_KEY);
        } catch (e) {
          return fail({ type: 'write-failed', message: couldNotSave(messageOf(e)) });
        }
        return { ok: true, value: undefined };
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
