import type { MockDef, MockFile, SceneDef } from '@stubstage/core/format';
import { isSupported, websocketReasons } from '@stubstage/core';
import type { PopupState } from './site';
import type { StoreError } from './store';
import { warnView, type WarnView } from './network-view';
import type { MockCheck } from '@stubstage/core/check';
import { verdictOf, type Mark } from './api-check';
import { text } from './text/text';

/** The chip of a mock row: status, number of cues, or the type. `kind` only picks the color; the text always says it too. */
export interface Chip { text: string; kind: 'ok' | 'bad' | 'cue' | 'n' }

export function chipOf(mock: MockDef): Chip {
  const cues = mock.sequence?.cues;
  if (!cues) return { text: text.mocks.chipChanges, kind: 'n' };
  if (cues.length > 1) return { text: text.ai.gen.reviewScreen.cues({ n: cues.length }), kind: 'cue' };
  const cue = cues[0]!;
  if (cue.type === 'response') return { text: String(cue.status), kind: cue.status >= 400 ? 'bad' : 'ok' };
  if (cue.type === 'fault') return { text: text.mocks.faults[cue.kind] ?? text.mocks.chipFault, kind: 'bad' };
  if (cue.type === 'stream') return { text: text.common.stream, kind: 'n' };
  return { text: text.common.realServer, kind: 'n' };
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
  /** Against the kept API file (issue 26): "Doesn't match", "On purpose" or "Not in API file". None when not checked or fine. */
  check?: Chip;
  /** The place (in the whole file) the mock goes to for "up" or "down": that of the next shown mock of its group; undefined at the ends. */
  up?: number;
  down?: number;
}
export interface Group {
  key: string;
  name: string;
  scene?: SceneDef;
  /** Scene moves: the index in the scene list of the next shown scene. */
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
  /** An "On purpose" chip shows: the note under the list explains it. */
  onPurpose: boolean;
  /** The rows are not in the order the mocks win (scenes mix): each row then shows its number. */
  mixed: boolean;
}

/** The kept API file's verdicts (issue 26). */
export interface ListChecks {
  checks: ReadonlyMap<string, MockCheck>;
  marks: readonly Mark[];
}

/** The API file label of a row (AC-12). */
export function checkChip(mock: MockDef, api: ListChecks): Chip | undefined {
  switch (verdictOf(mock, api.checks.get(mock.id), api.marks)) {
    case 'bad':
      return { text: text.check.chipBad, kind: 'bad' };
    case 'purpose':
      return { text: text.check.chipPurpose, kind: 'n' };
    case 'missing':
      return { text: text.check.chipMissing, kind: 'n' };
    default:
      return undefined;
  }
}

const NO_SCENE = '';

/** Name, method and address as one lowercase text for the search. */
const haystack = (m: MockDef) => `${m.name}\n${(m.match.methods ?? []).join(' ')}\n${m.match.url?.value ?? ''}`.toLowerCase();

/**
 * The Mocks tab as plain data: all mocks in scene groups, then "No scene". `query` is the search (any case). `confirmed`: see
 * `CONFIRM_KEY`. `api`: the checks against the kept API file; none means no labels.
 */
export function listView(file: MockFile, query: string, confirmed: readonly string[] = [], api?: ListChecks): ListView {
  const words = query.trim().toLowerCase();
  const sceneIds = new Set(file.scenes.map((s) => s.id));
  const groupOf = (m: MockDef) => (m.sceneId !== undefined && sceneIds.has(m.sceneId) ? m.sceneId : NO_SCENE);
  const members = new Map<string, number[]>();
  file.mocks.forEach((m, i) => {
    const key = groupOf(m);
    members.set(key, [...(members.get(key) ?? []), i]);
  });
  // `list`: the shown mocks of the group, so a move always changes what is on the screen.
  const rowOf = (i: number, at: number, list: number[]): Row => {
    const m = file.mocks[i]!;
    const scene = file.scenes.find((s) => s.id === m.sceneId);
    const warn = warnView(m, confirmed);
    const check = api && checkChip(m, api);
    return {
      id: m.id,
      name: m.name,
      methods: m.match.methods?.join(', ') ?? text.mocks.anyMethod,
      address: m.match.url?.value ?? text.common.anyAddress,
      enabled: m.enabled,
      priority: i + 1,
      chip: chipOf(m),
      unsupported: !isSupported(m) || websocketReasons(m).length > 0,
      sceneOff: m.enabled && scene?.enabled === false,
      ...(warn ? { warn } : {}),
      ...(check ? { check } : {}),
      ...(at > 0 ? { up: list[at - 1]! } : {}),
      ...(at < list.length - 1 ? { down: list[at + 1]! } : {}),
    };
  };
  const make = (key: string, name: string, scene?: SceneDef): Group => {
    const all = members.get(key) ?? [];
    const rows = all.filter((i) => words === '' || haystack(file.mocks[i]!).includes(words)).map(rowOf);
    return {
      key,
      name,
      ...(scene ? { scene } : {}),
      rows,
      size: all.length,
    };
  };
  const groups = [...file.scenes.map((s) => make(s.id, s.name, s)), ...(members.has(NO_SCENE) ? [make(NO_SCENE, text.common.noScene)] : [])];
  const visible = words === '' ? groups : groups.filter((g) => g.rows.length > 0);
  visible.forEach((g, i) => {
    if (!g.scene) return;
    const above = visible[i - 1]?.scene;
    const below = visible[i + 1]?.scene;
    if (above) g.sceneUp = file.scenes.indexOf(above);
    if (below) g.sceneDown = file.scenes.indexOf(below);
  });
  const shown = groups.reduce((n, g) => n + g.rows.length, 0);
  const onPurpose = visible.some((g) => g.rows.some((r) => r.check?.text === text.check.chipPurpose));
  const played = groups.flatMap((g) => members.get(g.key) ?? []);
  const mixed = played.some((at, i) => i > 0 && at < played[i - 1]!);
  return { state: file.mocks.length === 0 && file.scenes.length === 0 ? 'empty' : words !== '' && shown === 0 ? 'nomatch' : 'list', groups: visible, shown, total: file.mocks.length, onPurpose, mixed };
}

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
export function headerView(state: HeaderState, error?: string): HeaderView {
  const bad = error ? { error } : {};
  if (state.kind === 'hidden') return { text: text.header.hidden };
  if (state.kind === 'none' || state.kind === 'unsupported') return { text: text.site.cannotRun };
  const { host } = state.site;
  if (state.kind === 'allow') return { host, text: text.header.notOn, allow: { text: text.site.turnOnReload, label: text.site.turnOnReloadLabel({ host }) }, ...bad };
  const on = !state.off;
  return { host, switch: { on, text: on ? text.common.on : text.common.off, label: on ? text.header.switchOn({ host }) : text.header.switchOff({ host }) }, ...bad };
}

// --- storage problems ---
export interface Problem { text: string; /** Every save control is off, and nothing is written. */ locked: boolean }

/** A plain message for a storage error. Broken or newer data locks every save control. */
export function problemOf(error: StoreError): Problem {
  switch (error.type) {
    case 'newer-version':
      return { text: text.panel.newerData, locked: true };
    case 'broken':
      return { text: text.panel.broken({ message: error.message }), locked: true };
    case 'read-failed':
      return { text: error.message, locked: false };
    default:
      return { text: error.message, locked: false };
  }
}
