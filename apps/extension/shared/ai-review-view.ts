import type { MockCheck, Rule } from '@stubstage/core/check';
import type { MockDef, MockFile } from '@stubstage/core/format';
import type { ApiEndpoint } from '@stubstage/core/check';
import { endpointLabel, KINDS, openSlots, scenesFromPack, type Kind, type PackScenario, type PendingPack, type Slot } from '@stubstage/core/ai-scenarios';
import { updatePending, type PendingUpdate } from './ai-pending';
import type { LocalArea } from './off';
import { deepEqual } from './store';
import { nameOf, type Connection } from './ai-settings-view';
import { isMarked, markOf, type KeptApi, type Mark } from './api-check';
import { checkOne } from './api-keep';
import { failReason, type RunForm } from './ai-run-view';
import { fieldParts } from './field-words';
import { text } from './text/text';

// The review of a pending pack (issue 35) without the DOM: the rows and their chips, the dropped entries, an edit saved into
// the pack, and the scenes (with their marks) that "Add" writes. `AiReview.tsx` shows it.

const t = text.ai.gen.reviewScreen;

export interface Found {
  field: string;
  rule: Rule;
}
export interface Chip {
  text: string;
  tone: 'ok' | 'bad' | 'warn' | 'plain';
}

/** What checking the scenario against the API file should give: the problems kept on purpose, and the ones left open (Save anyway). */
export function expectedOf(s: PackScenario): { marked: Found[]; open: Found[] } {
  if (s.edit) return { marked: s.edit.marked, open: s.edit.open };
  return { marked: s.breaks ? [s.breaks] : [], open: [] };
}

/** The `{ field, rule }` list a check gave. An endpoint the file no longer lists counts as one problem, so it never matches. */
export function foundOf(check: MockCheck | undefined): Found[] {
  if (!check || check.state === 'not-checked') return [];
  if (check.state === 'not-in-api') return [{ field: 'path', rule: 'other' }];
  return check.problems.map((p) => ({ field: p.field, rule: p.rule }));
}

const keyOf = (f: Found) => `${f.field}\u0000${f.rule}`;
const sameSet = (a: readonly Found[], b: readonly Found[]): boolean => {
  const x = new Set(a.map(keyOf));
  const y = new Set(b.map(keyOf));
  return x.size === y.size && [...x].every((k) => y.has(k));
};

/** The mock of a pack scenario as the checker and the editor take it (the scenario id is its id). */
export const mockOf = (s: PackScenario): MockDef => ({ ...structuredClone(s.mock), id: s.id }) as MockDef;

const checkScenario = (s: PackScenario, api: KeptApi | undefined): MockCheck | undefined => (api ? checkOne(mockOf(s), { openapi: api }) : undefined);

const firstStatus = (s: PackScenario): number | undefined => {
  const c = s.mock.sequence?.cues[0];
  return c && c.type === 'response' ? c.status : c && c.type === 'stream' && c.kind === 'fetch' ? c.status : undefined;
};
const stepCount = (s: PackScenario): number => {
  const c = s.mock.sequence?.cues[0];
  return c && c.type === 'stream' ? c.steps.length : 0;
};

/** AC-2: the chip of a row. */
export function chipOf(s: PackScenario, api: KeptApi | undefined, check: MockCheck | undefined): { chip: Chip; drift: boolean } {
  const want = expectedOf(s);
  if (!api || !check) return { chip: { text: t.chipNotChecked, tone: 'plain' }, drift: false };
  const drift = !sameSet(foundOf(check), [...want.marked, ...want.open]);
  if (drift || want.open.length > 0) return { chip: { text: text.check.chipBad, tone: 'bad' }, drift };
  if (want.marked.length > 0) return { chip: { text: text.ai.gen.chip.broken, tone: 'warn' }, drift };
  if (s.kind === 'error') {
    const status = firstStatus(s);
    return { chip: { text: status === undefined ? text.ai.gen.chip.kept : String(status), tone: status === undefined ? 'ok' : 'bad' }, drift };
  }
  if (s.kind === 'goodBadGood') return { chip: { text: t.cues({ n: 3 }), tone: 'ok' }, drift };
  if (s.kind === 'stream') return { chip: { text: text.common.steps({ n: stepCount(s) }), tone: 'ok' }, drift };
  return { chip: { text: text.ai.gen.chip.kept, tone: 'ok' }, drift };
}

export interface RowView {
  id: string;
  name: string;
  chip: Chip;
  /** The API file no longer gives the expected result: starts unticked. */
  drift: boolean;
}
export interface DroppedView {
  key: string;
  name: string;
  /** Empty when the sentence needs no field in front of it (#297). */
  field: string;
  /** The words before the field, usually none ("" in English: "total must be a number."). */
  before: string;
  /** The words after the field: " must be a number." (a full stop at the end). */
  after: string;
}
const parts = (field: string, message: string, whole: boolean): { field: string; before: string; after: string } => {
  const p = fieldParts(field, message, whole);
  return { field: p.bare ? '' : field, before: p.before, after: /[.!?。]$/.test(p.after) ? p.after : `${p.after}.` };
};
/** A slot that ended with nothing written and was not dropped (#109): no checkbox, no Edit. */
export interface FailedView {
  key: string;
  /** The kind label. */
  name: string;
  chip: string;
  reason: string;
}
export interface ReviewView {
  title: string;
  rows: RowView[];
  dropped: DroppedView[];
  failed: FailedView[];
}

/** AC-1..4, AC-12. */
export function reviewView(pack: PendingPack, api: KeptApi | undefined): ReviewView {
  return {
    title: t.title({ n: pack.scenarios.length, endpoint: pack.endpoint }),
    rows: pack.scenarios.map((s) => {
      const { chip, drift } = chipOf(s, api, checkScenario(s, api));
      return { id: s.id, name: s.name, chip, drift };
    }),
    dropped: pack.dropped.map((d, i) => ({ key: `${i}|${d.name}`, name: d.name, ...parts(d.field, d.message, d.sentence === true) })),
    failed: (pack.failed ?? []).map((f) => ({ key: `${f.slot}|${f.kind}`, name: text.ai.gen.kind[f.kind] ?? f.kind, chip: text.ai.gen.chip.failed, reason: failReason(f.reason, nameOf(pack.provider)) })),
  };
}

export interface RetryView {
  /** The slots a retry round asks: failed and dropped ones. */
  open: Slot[];
  /** "Retry 3 slots"; no button when `open` is empty. */
  label: string;
  /** Why the button is off, shown with it. */
  disabled?: string;
  /** The pack's endpoint in the kept API file, when it is still listed. */
  endpoint?: ApiEndpoint;
}

/** #109 AC-9, AC-10: the "Retry F" button. Off when the connection is not ready, the provider or model changed, the API file no longer lists the endpoint, or a run is going. */
export function retryView(pack: PendingPack, api: KeptApi | undefined, conn: { provider: string; model: string; state: Connection } | undefined, running: boolean): RetryView {
  const open = openSlots(pack);
  const endpoint = api?.endpoints.find((e) => endpointLabel(e) === pack.endpoint);
  const disabled = !conn || conn.state !== 'ready' ? text.ai.gen.notReady : conn.provider !== pack.provider || conn.model !== pack.model ? t.retryWhy.modelChanged : !endpoint ? t.retryWhy.endpointGone : running ? t.retryWhy.running : undefined;
  return { open, label: t.retry({ n: open.length }), ...(disabled ? { disabled } : {}), ...(endpoint ? { endpoint } : {}) };
}

/** The ids ticked when the review opens: all, except the ones that drifted (AC-12). */
export const defaultTicks = (view: ReviewView): string[] => view.rows.filter((r) => !r.drift).map((r) => r.id);

/** The ticks once the API file has loaded after the pack showed: re-seeded (drifted rows off) unless the user already changed them. */
export const ticksAfterApi = (current: ReadonlySet<string>, touched: boolean, view: ReviewView): ReadonlySet<string> => (touched ? current : new Set(defaultTicks(view)));

/** Add's outcome: `failed` added nothing; `stuck` added the scenes but the pack could not be cleared (Add must not run again). */
export async function addThenClear(add: () => Promise<{ ok: boolean }>, clear: () => Promise<boolean>): Promise<'failed' | 'added' | 'stuck'> {
  const r = await add();
  if (!r.ok) return 'failed';
  return (await clear()) ? 'added' : 'stuck';
}

/**
 * Saves an edit into the pack it was made in. `gone` or `changed`: at the moment of the write no pack, another pack or one
 * without the scenario was waiting. `conflict`: the scenario's mock is no longer the one the edit started from (`start`), e.g.
 * another window saved it (#286). Nothing was written in all three.
 */
export async function saveScenario(area: LocalArea, packId: string, id: string, start: unknown, draft: MockDef, marks: readonly Mark[], check: MockCheck | undefined): Promise<PendingUpdate | 'conflict'> {
  let conflict = false;
  const result = await updatePending(area, (cur) => {
    const s = cur.packId === packId ? cur.scenarios.find((x) => x.id === id) : undefined;
    if (!s) return undefined;
    conflict = !deepEqual(mockOf(s), start);
    return conflict ? undefined : editedPack(cur, id, draft, marks, check);
  });
  return conflict ? 'conflict' : result;
}

/** The marks the editor opens a scenario with: its problems kept on purpose, with the status of each cue. */
export function marksOfScenario(s: PackScenario, api: KeptApi | undefined): Mark[] {
  const check = checkScenario(s, api);
  if (!check) return [];
  const mock = mockOf(s);
  const marked = expectedOf(s).marked.map(keyOf);
  return check.problems.filter((p) => marked.includes(keyOf(p))).map((p) => markOf(mock, p));
}

/**
 * AC-6: the pack with one scenario replaced by the saved draft. The check decides what it is: no problems -> valid; only problems
 * kept on purpose -> broken; problems left open ("Save anyway") are noted in `edit.open`. Without a check (no API file) the
 * expected result stays as it was. The scene name keeps the pack's endpoint (the conversion builds it).
 */
export function editedPack(pack: PendingPack, id: string, draft: MockDef, marks: readonly Mark[], check: MockCheck | undefined): PendingPack {
  return {
    ...pack,
    scenarios: pack.scenarios.map((s): PackScenario => {
      if (s.id !== id) return s;
      const { id: _id, sceneId: _scene, ...rest } = structuredClone(draft) as MockDef & { sceneId?: string };
      void _id;
      void _scene;
      const name = rest.name.trim() || s.name;
      const out: PackScenario = { ...s, name, mock: { ...rest, name } };
      if (!check) return out;
      delete out.breaks;
      delete out.edit;
      const problems = check.state === 'checked' ? check.problems : [];
      const marked = problems.filter((p) => isMarked(marks, draft, p)).map((p) => ({ field: p.field, rule: p.rule }));
      const open = check.state === 'checked' ? problems.filter((p) => !isMarked(marks, draft, p)).map((p) => ({ field: p.field, rule: p.rule })) : foundOf(check);
      if (marked[0]) out.breaks = marked[0];
      if (open.length > 0 || marked.length > 1) out.edit = { marked, open };
      return out;
    }),
  };
}

/** AC-8: the scenes of the ticked scenarios (review order, with edits) and the marks of the broken ones, by the new mock ids. */
export function scenesToAdd(pack: PendingPack, ids: readonly string[], api: KeptApi | undefined, newId?: () => string): { file: MockFile; marks: Mark[] } {
  const file = scenesFromPack(pack, ids, newId);
  const chosen = pack.scenarios.filter((s) => ids.includes(s.id));
  const marks: Mark[] = [];
  file.mocks.forEach((mock, i) => {
    const s = chosen[i];
    if (!s || !api) return;
    const wanted = expectedOf(s).marked.map(keyOf);
    if (wanted.length === 0) return;
    for (const p of checkOne(mock, { openapi: api }).problems) if (wanted.includes(keyOf(p))) marks.push(markOf(mock, p));
  });
  return { file, marks };
}

/** AC-11: what AiHome opens with after "Try again": the pack's endpoint, the kinds it had, and as many scenarios. */
export function formOf(pack: PendingPack): RunForm {
  const used = new Set<Kind>([...pack.scenarios.map((s) => s.kind), ...pack.dropped.map((d) => d.kind), ...(pack.failed ?? []).map((f) => f.kind)]);
  return { endpoint: pack.endpoint, kinds: KINDS.filter((k) => used.has(k)), count: String(Math.min(12, Math.max(1, pack.scenarios.length + pack.dropped.length + (pack.failed?.length ?? 0)))) };
}
