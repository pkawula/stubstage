import type { MockDef, MockFile, SceneDef } from '@stubstage/core/format';
import { isSupported, websocketReasons } from '@stubstage/core';
import type { PopupState } from './site';
import type { StoreError } from './store';
import { warnView, type WarnView } from './network-view';

/** The chip of a mock row: status, number of cues, or the type. `kind` only picks the color; the text always says it too. */
export interface Chip { text: string; kind: 'ok' | 'bad' | 'cue' | 'n' }

const FAULTS: Record<string, string> = { 'network-error': 'Network error', timeout: 'Timeout', block: 'Blocked', 'cut-body': 'Cut short' };

export function chipOf(mock: MockDef): Chip {
  const cues = mock.sequence?.cues;
  if (!cues) return { text: 'Changes', kind: 'n' };
  if (cues.length > 1) return { text: `${cues.length} cues`, kind: 'cue' };
  const cue = cues[0]!;
  if (cue.type === 'response') return { text: String(cue.status), kind: cue.status >= 400 ? 'bad' : 'ok' };
  if (cue.type === 'fault') return { text: FAULTS[cue.kind] ?? 'Fault', kind: 'bad' };
  if (cue.type === 'stream') return { text: 'Stream', kind: 'n' };
  return { text: 'Real server', kind: 'n' };
}

export interface Row {
  id: string;
  name: string;
  methods: string;
  address: string;
  enabled: boolean;
  /** 1 is the first mock in the file; an earlier mock wins. */
  priority: number;
  chip: Chip;
  /** The mock uses something that is not built yet. */
  unsupported: boolean;
  /** The mock is on but its scene is off. */
  sceneOff: boolean;
  /** It may send requests to another site (gh-55). */
  warn?: WarnView;
  /** The place (in the whole file) the mock goes to for "up" or "down" inside its group; undefined at the ends. */
  up?: number;
  down?: number;
}
export interface Group {
  key: string;
  name: string;
  scene?: SceneDef;
  /** Scene moves: the index in the scene list. */
  sceneUp?: number;
  sceneDown?: number;
  rows: Row[];
  /** Mocks in the group before the search. */
  size: number;
}
export interface ListView {
  /** 'empty': no mocks at all. 'nomatch': the search found nothing. */
  state: 'empty' | 'nomatch' | 'list';
  groups: Group[];
  shown: number;
  total: number;
}

const NO_SCENE = '';
export const NO_SCENE_NAME = 'No scene';

/** Name, method and address as one lowercase text for the search. */
const haystack = (m: MockDef) => `${m.name}\n${(m.match.methods ?? []).join(' ')}\n${m.match.url?.value ?? ''}`.toLowerCase();

/** The Mocks tab as plain data: all mocks in scene groups, then "No scene". `query` is the search (any case). `confirmed`: see `CONFIRM_KEY`. */
export function listView(file: MockFile, query: string, confirmed: readonly string[] = []): ListView {
  const words = query.trim().toLowerCase();
  const sceneIds = new Set(file.scenes.map((s) => s.id));
  const groupOf = (m: MockDef) => (m.sceneId !== undefined && sceneIds.has(m.sceneId) ? m.sceneId : NO_SCENE);
  const members = new Map<string, number[]>();
  file.mocks.forEach((m, i) => {
    const key = groupOf(m);
    members.set(key, [...(members.get(key) ?? []), i]);
  });
  const rowOf = (i: number): Row => {
    const m = file.mocks[i]!;
    const list = members.get(groupOf(m))!;
    const at = list.indexOf(i);
    const scene = file.scenes.find((s) => s.id === m.sceneId);
    const warn = warnView(m, confirmed);
    return {
      id: m.id,
      name: m.name,
      methods: m.match.methods?.join(', ') ?? 'Any method',
      address: m.match.url?.value ?? 'Any address',
      enabled: m.enabled,
      priority: i + 1,
      chip: chipOf(m),
      unsupported: !isSupported(m) || websocketReasons(m).length > 0,
      sceneOff: m.enabled && scene?.enabled === false,
      ...(warn ? { warn } : {}),
      ...(at > 0 ? { up: list[at - 1]! } : {}),
      ...(at < list.length - 1 ? { down: list[at + 1]! } : {}),
    };
  };
  const make = (key: string, name: string, scene?: SceneDef, sceneAt?: number): Group => {
    const all = members.get(key) ?? [];
    const rows = all.filter((i) => words === '' || haystack(file.mocks[i]!).includes(words)).map(rowOf);
    return {
      key,
      name,
      ...(scene ? { scene } : {}),
      ...(sceneAt !== undefined && sceneAt > 0 ? { sceneUp: sceneAt - 1 } : {}),
      ...(sceneAt !== undefined && sceneAt < file.scenes.length - 1 ? { sceneDown: sceneAt + 1 } : {}),
      rows,
      size: all.length,
    };
  };
  const groups = [...file.scenes.map((s, i) => make(s.id, s.name, s, i)), ...(members.has(NO_SCENE) ? [make(NO_SCENE, NO_SCENE_NAME)] : [])];
  const visible = words === '' ? groups : groups.filter((g) => g.rows.length > 0);
  const shown = groups.reduce((n, g) => n + g.rows.length, 0);
  return { state: file.mocks.length === 0 && file.scenes.length === 0 ? 'empty' : words !== '' && shown === 0 ? 'nomatch' : 'list', groups: visible, shown, total: file.mocks.length };
}

export const EMPTY_MOCKS = 'No mocks yet';
export const NO_MATCH = 'No mocks fit the search';
export const PRIORITY_NOTE = 'Earlier mocks win when more than one fits a request.';
export const NOT_SUPPORTED = 'Not supported yet';
export const SCENE_OFF = 'Scene is off';

// --- the header ---
export type HeaderState = PopupState | { kind: 'hidden' } | { kind: 'none' };
export interface HeaderView {
  /** The site, when there is one. */
  host?: string;
  /** What the header says when there is no switch. */
  text?: string;
  /** On/off switch of an allowed site. */
  switch?: { on: boolean; label: string; text: string };
  /** "Turn on and reload" for a site that is not allowed. */
  allow?: { text: string; label: string };
  error?: string;
}
export const HIDDEN_TEXT = 'Click the Stubstage icon to use this page';
export const CANNOT_TEXT = 'Stubstage cannot run on this page';

export function headerView(state: HeaderState, error?: string): HeaderView {
  const bad = error ? { error } : {};
  if (state.kind === 'hidden') return { text: HIDDEN_TEXT };
  if (state.kind === 'none' || state.kind === 'unsupported') return { text: CANNOT_TEXT };
  const { host } = state.site;
  if (state.kind === 'allow') return { host, text: 'Not turned on for this site', allow: { text: 'Turn on and reload', label: `Turn on and reload: ${host}` }, ...bad };
  const on = !state.off;
  return { host, switch: { on, text: on ? 'On' : 'Off', label: on ? `Mocking is on for ${host}` : `Mocking is off for ${host}` }, ...bad };
}

// --- storage problems ---
export const NEWER_TEXT = 'These mocks were saved by a newer Stubstage. Update Stubstage to use them. Saving is off, so they stay as they are.';
export interface Problem { text: string; /** Every save control is off, and nothing is written. */ locked: boolean }

/** A plain message for a storage error. Broken or newer data locks every save control. */
export function problemOf(error: StoreError): Problem {
  switch (error.type) {
    case 'newer-version':
      return { text: NEWER_TEXT, locked: true };
    case 'broken':
      return { text: `${error.message}. Saving is off, so the data stays as it is.`, locked: true };
    case 'read-failed':
      return { text: error.message, locked: false };
    default:
      return { text: error.message, locked: false };
  }
}
