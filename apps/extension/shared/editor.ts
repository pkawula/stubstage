import { FORMAT_VERSION, loadMockFile, type LoadError, type MockDef, type MockFile, type SceneDef } from '@stubstage/core/format';
import { deepEqual } from './store';
import type { Choice } from './api-check';
import { DRAFT_PREFIX, draftKey } from './keys';
import { withLock } from './lock';
import { newStreamCue } from './stream-editor';
import { wordsOf } from './problem-text';
import { text as ui } from './text/text';
import { cuePath, stepPath } from './text/compose';

/** A mock as the editor holds it: plain JSON that may be wrong halfway through an edit. The loader judges it on save. */
export type J = { [key: string]: unknown };
export type Path = readonly (string | number)[];

export const isRecord = (x: unknown): x is J => typeof x === 'object' && x !== null && !Array.isArray(x);

// --- the ways to start ---
export type StartKind = 'answer' | 'order' | 'stream' | 'slow' | 'fail' | 'change';
/** The ways to start, with their words in the active language: read when it is drawn, never kept (the language can change). */
export const starts = (): readonly { kind: StartKind; label: string; hint: string }[] =>
  (['answer', 'order', 'stream', 'slow', 'fail', 'change'] as const).map((kind) => ({ kind, label: kind === 'change' ? ui.common.changeSent : ui.editor.starts[kind], hint: ui.editor.startHints[kind] }));

/** A starting mock: valid for the loader, and for saving once the address is filled in. */
export function startMock(kind: StartKind, id: string): MockDef {
  const base = { id, name: ui.common.newMock, enabled: true };
  const url = { type: 'exact', value: '' } as const;
  switch (kind) {
    case 'answer':
      return { ...base, match: { methods: ['GET'], url }, sequence: { pick: 'order', cues: [{ type: 'response', status: 200, json: {} }] } };
    case 'order':
      return { ...base, match: { methods: ['GET'], url }, sequence: { pick: 'order', cues: [{ type: 'response', status: 200, json: {} }, { type: 'response', status: 500, json: {} }] } };
    case 'stream':
      return { ...base, match: { methods: ['GET'], url }, sequence: { pick: 'order', cues: [newStreamCue() as never] } };
    case 'slow':
      return { ...base, match: { methods: ['GET'], url }, sequence: { pick: 'order', cues: [{ type: 'response', status: 200, json: {}, delay: 2000 }] } };
    case 'fail':
      return { ...base, match: { methods: ['GET'], url }, sequence: { pick: 'order', cues: [{ type: 'fault', kind: 'network-error' }] } };
    case 'change':
      return { ...base, match: { methods: ['POST'], url }, request: { body: { type: 'replace', text: '' } } };
  }
}

// --- reading and changing the plain JSON, without touching what the form does not show ---
export function getIn(root: unknown, path: Path): unknown {
  let at = root;
  for (const key of path) {
    if (Array.isArray(at)) at = at[key as number];
    else if (isRecord(at)) at = at[key as string];
    else return undefined;
  }
  return at;
}

/** A copy with the value set (undefined removes the key). Every other part is kept as it is. */
export function setIn(root: unknown, path: Path, value: unknown): unknown {
  if (path.length === 0) return value;
  const [head, ...rest] = path as [string | number, ...(string | number)[]];
  if (Array.isArray(root)) {
    const copy = [...root];
    copy[head as number] = setIn(root[head as number], rest, value);
    return copy;
  }
  const obj = isRecord(root) ? root : {};
  const next = setIn(obj[head as string], rest, value);
  const copy = { ...obj };
  if (next === undefined) delete copy[head as string];
  else copy[head as string] = next;
  return copy;
}

/** Drops an empty `request` or `response` when something else still makes the mock valid. */
export function tidy(mock: J): J {
  const out = { ...mock };
  for (const key of ['request', 'response'] as const) {
    const part = out[key];
    if (isRecord(part) && Object.keys(part).length === 0 && ['sequence', 'request', 'response'].some((k) => k !== key && out[k] !== undefined)) delete out[key];
  }
  return out;
}

// --- cues ---
const COMMON = ['repeat', 'weight', 'calls', 'time', 'delay'] as const;
const pick = (cue: J, keys: readonly string[]): J => Object.fromEntries(keys.filter((k) => cue[k] !== undefined).map((k) => [k, cue[k]]));

export const cuesOf = (mock: J): J[] => (isRecord(mock.sequence) && Array.isArray(mock.sequence.cues) ? (mock.sequence.cues as J[]) : []);
const withCues = (mock: J, cues: J[]): J => setIn(mock, ['sequence', 'cues'], cues) as J;

export const newCue = (): J => ({ type: 'response', status: 200, json: {} });
export const addCue = (mock: J): J => withCues(mock, [...cuesOf(mock), newCue()]);
export const copyCue = (mock: J, i: number): J => {
  const cues = [...cuesOf(mock)];
  if (cues[i] === undefined) return mock;
  cues.splice(i + 1, 0, structuredClone(cues[i]!));
  return withCues(mock, cues);
};
/** The last cue stays: a sequence needs at least one. */
export const deleteCue = (mock: J, i: number): J => {
  const cues = cuesOf(mock);
  return cues.length <= 1 || cues[i] === undefined ? mock : withCues(mock, cues.filter((_, k) => k !== i));
};
export const moveCue = (mock: J, i: number, by: -1 | 1): J => {
  const cues = [...cuesOf(mock)];
  const to = i + by;
  if (cues[i] === undefined || to < 0 || to >= cues.length) return mock;
  [cues[i], cues[to]] = [cues[to]!, cues[i]!];
  return withCues(mock, cues);
};

export type CueKind = 'response' | 'fault' | 'real' | 'stream';
/** Changes the type of a cue and keeps what every cue has (repeat, weight, calls, time, delay). */
export function retypeCue(cue: J, type: CueKind): J {
  const keep = pick(cue, COMMON);
  if (type === 'response') return { type, status: 200, ...keep };
  if (type === 'stream') return newStreamCue(keep);
  if (type === 'fault') return { type, kind: 'network-error', ...keep };
  return { type, ...keep };
}
const BODY = ['json', 'text', 'base64'] as const;
export type BodyKind = 'none' | (typeof BODY)[number];
export const bodyKindOf = (x: unknown): BodyKind => (isRecord(x) ? (BODY.find((k) => x[k] !== undefined) ?? 'none') : 'none');
/** One body at most: the others go. */
export function withBody(holder: J, kind: BodyKind): J {
  const out = { ...holder };
  for (const k of BODY) delete out[k];
  if (kind === 'json') out.json = {};
  else if (kind === 'text' || kind === 'base64') out[kind] = '';
  return out;
}
export type FaultKind = 'network-error' | 'timeout' | 'block' | 'cut-body';
export function refault(cue: J, kind: FaultKind): J {
  const keep = pick(cue, COMMON);
  return kind === 'cut-body' ? { type: 'fault', kind, bytes: 10, ...keep, ...pick(cue, ['status', 'headers', ...BODY]) } : { type: 'fault', kind, ...keep };
}

// --- mistakes of JSON boxes (#235) ---
/** What a broken box holds: it is kept with the error, so both move and go together. */
export interface Bad {
  message: string;
  text: string;
}
const CUE_JSON = /^sequence\.cues\.(\d+)\.json$/;
const CHANGE_BOX = /^(request|response)\.body\.(json|ops|patch)$/;
const CHANGE_TYPE: Record<string, string> = { json: 'replace', ops: 'json-patch', patch: 'merge-patch' };

/**
 * The mistakes to hold after the mock changed shape from `before` to `after`, keyed by the path of their box. A cue's mistake
 * follows the cue (moving, copying and deleting keep the cue objects); a mistake goes with its box. Body match boxes keep theirs
 * here: picking another type clears them (gh-51).
 */
export function keptBad<T>(bad: Readonly<Record<string, T>>, before: J, after: J): Record<string, T> {
  const old = cuesOf(before);
  const now = cuesOf(after);
  const out: Record<string, T> = {};
  for (const [path, mistake] of Object.entries(bad)) {
    const cue = CUE_JSON.exec(path);
    const change = CHANGE_BOX.exec(path);
    if (cue) {
      const i = Number(cue[1]);
      let k = now.indexOf(old[i]!);
      // Not the same object: the cue was edited where it is (same number of cues, same body), or it is gone.
      if (k < 0 && old.length === now.length && Object.is(old[i]?.json, now[i]?.json)) k = i;
      const at = now[k];
      if (at && (at.type === 'response' || (at.type === 'fault' && at.kind === 'cut-body')) && at.json !== undefined) out[`sequence.cues.${k}.json`] = mistake;
    } else if (change) {
      const body = getIn(after, [change[1]!, 'body']);
      if (isRecord(body) && body.type === CHANGE_TYPE[change[2]!] && body[change[2]!] !== undefined) out[path] = mistake;
    } else if (path.startsWith('match.body.')) out[path] = mistake;
  }
  return out;
}

// --- the body condition (gh-51) ---
/** `kept`: a condition the form cannot show (anything other than exactly `{ json }`). */
export type BodyMatch = 'any' | 'graphql' | 'json' | 'kept';
const onlyJson = (body: unknown): body is J => isRecord(body) && Object.keys(body).join() === 'json';

export function bodyMatchOf(body: unknown): BodyMatch {
  if (body === undefined) return 'any';
  if (!onlyJson(body)) return 'kept';
  const json = body.json;
  return isRecord(json) && typeof json.operationName === 'string' && Object.keys(json).every((k) => k === 'operationName' || k === 'variables') ? 'graphql' : 'json';
}

/** The type the form shows: "JSON body", once picked, stays also when the JSON typed in it has the GraphQL shape. */
export const bodyMatchType = (body: unknown, picked: BodyMatch | undefined): BodyMatch => (picked === 'json' && onlyJson(body) ? 'json' : bodyMatchOf(body));

/** Leaves one condition of the new type (or none); nothing else of the mock changes. */
export function switchBodyMatch(mock: J, type: Exclude<BodyMatch, 'kept'>): J {
  const body = getIn(mock, ['match', 'body']);
  const at = (value: unknown) => setIn(mock, ['match', 'body'], value) as J;
  if (type === 'any') return at(undefined);
  if (type === 'json') return onlyJson(body) ? mock : at({ json: {} });
  const json = onlyJson(body) && isRecord(body.json) ? body.json : {};
  const kept = Object.entries(json).filter(([k, v]) => k === 'variables' || (k === 'operationName' && typeof v === 'string'));
  const named = kept.some(([k]) => k === 'operationName');
  return at({ json: Object.fromEntries(named ? kept : [['operationName', ''], ...kept]) });
}

// --- what a pick uses ---
export const usesRepeat = (pick: unknown) => pick === 'order' || pick === undefined;
export const usesWeight = (pick: unknown) => pick === 'random';
export const usesCalls = (pick: unknown) => pick === 'call';
export const usesTime = (pick: unknown) => pick === 'time';

// --- checking ---
export interface FieldError {
  /** Dotted path inside the mock (`sequence.cues.0.status`), or '' for the mock as a whole. */
  path: string;
  message: string;
  /** What the loader found, when it is the loader's finding: the form decides by this, not by the words. */
  code?: LoadError['code'];
}

/** `mocks[0].sequence.cues[1].status` -> `sequence.cues.1.status`. Undefined for a path outside the mock. */
function relative(path: string): string | undefined {
  if (!path.startsWith('mocks[0]')) return undefined;
  return path.slice('mocks[0]'.length).replace(/\[(\d+)\]/g, '.$1').replace(/^\./, '');
}

/** The existing loader's verdict on one mock, with the paths made relative to it. */
export function loaderErrors(mock: unknown, scenes: readonly SceneDef[]): FieldError[] {
  const loaded = loadMockFile({ version: FORMAT_VERSION, mocks: [mock], scenes });
  if (loaded.ok) return [];
  const out: FieldError[] = [];
  for (const e of loaded.errors) {
    const path = relative(e.path);
    if (path !== undefined) out.push({ path, message: wordsOf(e), code: e.code });
  }
  return out;
}

/** Everything a save refuses: the loader's errors, a changed id, an address left empty, and, under "GraphQL operation", an empty name. */
export function saveErrors(mock: unknown, scenes: readonly SceneDef[], id: string, body?: BodyMatch): FieldError[] {
  const errors = loaderErrors(mock, scenes);
  if (!isRecord(mock)) return errors;
  if (mock.id !== id) errors.push({ path: 'id', message: ui.common.idCannotChange({ what: 'mock' }) });
  const url = getIn(mock, ['match', 'url', 'value']);
  if (typeof url === 'string' && url.trim() === '' && !errors.some((e) => e.path === 'match.url.value')) errors.push({ path: 'match.url.value', message: ui.editor.fillAddress });
  const operation = getIn(mock, ['match', 'body', 'json', 'operationName']);
  if (body === 'graphql' && typeof operation === 'string' && operation.trim() === '') errors.push({ path: 'match.body.json.operationName', message: ui.editor.fillOperation });
  return errors;
}

/** A path in words, for the summary. */
export function describe(path: string): string {
  if (path === '') return ui.common.mock;
  if (path === 'match.url.value') return ui.common.address;
  if (path === 'match.url.type') return ui.form.addressType;
  if (path === 'match.body') return ui.form.bodyMatch;
  if (path === 'match.body.json') return ui.form.bodyHasJson;
  if (path === 'match.body.json.operationName') return ui.form.operationName;
  if (path === 'match.body.json.variables') return ui.form.variables;
  const step = /^sequence\.cues\.(\d+)\.steps\.(\d+)(?:\.(.+))?$/.exec(path);
  if (step) return stepPath(Number(step[1]) + 1, Number(step[2]) + 1, step[3]?.replace(/\./g, ' '));
  const cue = /^sequence\.cues\.(\d+)(?:\.(.+))?$/.exec(path);
  if (cue) return cuePath(Number(cue[1]) + 1, cue[2]?.replace(/\./g, ' '));
  return path.replace(/\./g, ' ');
}

// --- JSON view ---
export const pretty = (mock: unknown) => JSON.stringify(mock, null, 2);
export function parseText(text: string): { ok: true; value: J } | { ok: false; message: string } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (e) {
    return { ok: false, message: ui.common.notValidJson({ message: e instanceof Error ? e.message : String(e) }) };
  }
  return isRecord(value) ? { ok: true, value } : { ok: false, message: ui.editor.mustBeObject };
}

// --- the draft ---
export interface Draft {
  id: string;
  /** Not saved yet: "Save" creates it. */
  isNew: boolean;
  /** What the editor opened with (the saved mock, or the starting mock): the base of the save and of "Unsaved changes". */
  start: J;
  mock: J;
  view: 'form' | 'json';
  /** The box of the JSON view, bad JSON included. */
  text?: string;
  /** The JSON boxes of the form that do not parse, by path (#247). The key is there only when one does. */
  bad?: Record<string, Bad>;
  /** "Keep on purpose" and "Undo" not saved yet (#254, #257). The key is there only when there is one. */
  choices?: Choice[];
}

/** The draft with these mistakes in place of its own. */
export function withBad(draft: Draft, bad: Record<string, Bad>): Draft {
  const d = { ...draft };
  if (Object.keys(bad).length > 0) d.bad = bad;
  else delete d.bad;
  return d;
}

/** The draft with these choices in place of its own. */
export function withChoices(draft: Draft, choices: Choice[]): Draft {
  const d = { ...draft };
  if (choices.length > 0) d.choices = choices;
  else delete d.choices;
  return d;
}

export function isDirty(d: Draft): boolean {
  if (!deepEqual(d.mock, d.start) || Object.keys(d.bad ?? {}).length > 0 || (d.choices?.length ?? 0) > 0) return true;
  return d.view === 'json' && d.text !== undefined && !parseText(d.text).ok;
}

export type Conflict = 'none' | 'changed' | 'deleted';
/** Did the saved mock change, or go, since the editor opened it? A new mock cannot conflict. */
export function conflictOf(file: MockFile | undefined, d: Pick<Draft, 'id' | 'isNew' | 'start'>): Conflict {
  if (!file || d.isNew) return 'none';
  const saved = file.mocks.find((m) => m.id === d.id);
  return !saved ? 'deleted' : deepEqual(saved, d.start) ? 'none' : 'changed';
}

export function parseDraft(value: unknown): Draft | undefined {
  if (!isRecord(value)) return undefined;
  const { id, isNew, start, mock, view, text } = value;
  if (typeof id !== 'string' || typeof isNew !== 'boolean' || !isRecord(start) || !isRecord(mock) || (view !== 'form' && view !== 'json') || (text !== undefined && typeof text !== 'string')) return undefined;
  return withChoices(withBad({ id, isNew, start, mock, view, ...(text === undefined ? {} : { text }) }, parseBad(value.bad)), parseChoices(value.choices, id));
}

/** The well formed choices of a stored draft, for its own mock. */
function parseChoices(value: unknown, id: string): Choice[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((c) => (isRecord(c) && c.mock === id && typeof c.status === 'number' && typeof c.field === 'string' && typeof c.keep === 'boolean' ? [{ mock: id, status: c.status, field: c.field, keep: c.keep }] : []));
}

/** The well formed mistakes of a stored draft. */
function parseBad(value: unknown): Record<string, Bad> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value).flatMap(([path, b]) => (isRecord(b) && typeof b.message === 'string' && typeof b.text === 'string' ? [[path, { message: b.message, text: b.text }]] : [])));
}

/** The session area, as far as the draft needs it. */
export interface DraftArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}
/** A session area that can also give everything it keeps (`null`). */
export type DraftsArea = Omit<DraftArea, 'get'> & { get(key: string | null): Promise<Record<string, unknown>> };
/**
 * The kept value of this window, under `<prefix><window id>`. Without one of its own, it takes over that of a window that is
 * closed (not among `openWindows`), under a lock, so only one panel takes it (#282, #286). The new entry is written before the
 * old one is removed, so a refused write loses nothing. Without a window id nothing is read.
 */
export async function readOfWindow<T>(area: DraftsArea, prefix: string, windowId: number | undefined, openWindows: () => Promise<number[]>, parse: (value: unknown) => T | undefined): Promise<T | undefined> {
  if (windowId === undefined) return undefined;
  const own = `${prefix}${windowId}`;
  return withLock(prefix.slice(0, -1), async () => {
    const mine = parse((await area.get(own))[own]);
    if (mine) return mine;
    const all = await area.get(null);
    const ids = await openWindows().catch(() => undefined);
    if (!ids) return undefined;
    const open = new Set(ids);
    for (const [key, value] of Object.entries(all)) {
      if (!key.startsWith(prefix) || open.has(Number(key.slice(prefix.length)))) continue;
      const kept = parse(value);
      if (!kept) continue;
      await area.set({ [own]: value });
      // A refused removal leaves a second copy; it is this window's now.
      await area.remove(key).catch(() => {});
      return kept;
    }
    return undefined;
  });
}
/** The draft of this window, or the one it takes over (`readOfWindow`). */
export const readDraft = (area: DraftsArea, windowId: number | undefined, openWindows: () => Promise<number[]>): Promise<Draft | undefined> => readOfWindow(area, DRAFT_PREFIX, windowId, openWindows, parseDraft);
/**
 * Keeps a draft with unsaved changes (also when a choice is the only one) for this window; removes the window's key for none
 * or a clean one. Throws when storage refuses, or when there are changes and the window is not known.
 */
export async function keepDraft(area: DraftArea, windowId: number | undefined, d: Draft | undefined): Promise<void> {
  const dirty = d && isDirty(d);
  if (windowId === undefined) {
    if (dirty) throw new Error('windows.getCurrent');
  } else if (dirty) await area.set({ [draftKey(windowId)]: d });
  else await area.remove(draftKey(windowId));
}
