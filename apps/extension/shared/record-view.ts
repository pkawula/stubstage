import { maskPath, operationName } from '@stubstage/core/har';
import type { HarGroupSummary } from './har-session';
import type { HeaderState } from './panel-view';
import type { CallHead } from './recording';
import { text } from './text/text';
import { cutBody, liveCut, sceneName } from './text/compose';

// What the panel shows of a recording (#22): the live rows while recording, the rows of the pick view, why it cannot start.
// Pure: no browser API.

export interface Chip {
  text: string;
  kind: 'ok' | 'bad' | 'cue' | 'n';
}
export interface RecordRow {
  key: string;
  /** `METHOD path` (plus ` Operation`, #227), host left out, a JWT in the path as `:jwt` (as the mocks will be named). */
  label: string;
  sub: string;
  chips: Chip[];
}

const statusChip = (s: number): Chip => ({ text: String(s), kind: s < 300 ? 'ok' : s >= 400 ? 'bad' : 'n' });
const MAX_CHIPS = 3;

/** Why "Record this page" cannot start for this site, or undefined when it can. */
export function recordBlocked(state: HeaderState | undefined): string | undefined {
  if (state?.kind === 'allowed' || state?.kind === 'wider') return state.off ? text.record.blockedOff : undefined;
  if (state?.kind === 'allow') return text.record.blockedNotOn;
  return text.record.blockedCannot;
}

/** The path of a pick row as the mock will be named: with its GraphQL operation. */
export const shownPath = (g: Pick<HarGroupSummary, 'path' | 'operationName'>): string => (g.operationName === undefined ? g.path : `${g.path} ${g.operationName}`);
/** "Filter by path": the path or the operation name, any case. */
export function fitsFilter(g: Pick<HarGroupSummary, 'path' | 'operationName'>, filter: string): boolean {
  const q = filter.trim().toLowerCase();
  return q === '' || g.path.toLowerCase().includes(q) || (g.operationName?.toLowerCase().includes(q) ?? false);
}

/** The live rows: one per method, path and GraphQL operation (a socket on its own), in the order first seen. */
export function liveRows(heads: readonly CallHead[]): RecordRow[] {
  type Slot = { label: string; calls: number; statuses: number[]; failed: boolean; steps?: number; cut?: { size?: number } };
  const slots = new Map<string, Slot>();
  for (const h of heads) {
    let url: URL;
    try {
      url = new URL(h.url);
    } catch {
      continue;
    }
    if (!/^(http|ws)s?:$/.test(url.protocol)) continue;
    const method = h.method.toUpperCase();
    const path = maskPath(url.pathname);
    const operation = h.kind === 'websocket' ? undefined : operationName(method, h.operationName);
    const key = `${h.kind === 'websocket' ? 'WS' : method} ${path}${operation === undefined ? '' : ` ${operation}`}`;
    let slot = slots.get(key);
    // A socket is named as its pick row and mock are: `WS /path` (#92).
    if (!slot) slots.set(key, (slot = { label: key, calls: 0, statuses: [], failed: false }));
    slot.calls++;
    if (h.status === 0) slot.failed = true;
    else if (!slot.statuses.includes(h.status)) slot.statuses.push(h.status);
    if (h.steps !== undefined) slot.steps = (slot.steps ?? 0) + h.steps;
    if (h.cut && !slot.cut) slot.cut = h.size === undefined ? {} : { size: h.size };
  }
  return [...slots].map(([key, s]) => {
    const statuses = s.statuses.sort((a, b) => a - b);
    const chips: Chip[] = s.steps !== undefined ? [{ text: text.common.stream, kind: 'n' }] : statuses.slice(0, MAX_CHIPS).map(statusChip);
    if (s.steps === undefined && statuses.length > MAX_CHIPS) chips.push({ text: `+${statuses.length - MAX_CHIPS}`, kind: 'n' });
    if (s.failed) chips.push({ text: text.ai.gen.chip.failed, kind: 'bad' });
    const sub = s.steps !== undefined ? text.record.liveStream({ n: s.steps }) : s.cut ? liveCut(s.calls, s.cut.size) : text.common.calls({ n: s.calls });
    return { key, label: s.label, sub, chips };
  });
}

/** A row of the pick view: what the group becomes, in the words of the design. */
export function pickRow(g: HarGroupSummary): Pick<RecordRow, 'sub' | 'chips'> {
  const chips: Chip[] = [];
  let sub: string;
  if (g.cut) {
    sub = cutBody(g.cut.size);
    chips.push({ text: text.record.cutChip, kind: 'bad' });
  } else if (g.calls > 1) {
    sub = text.record.sequence({ n: g.calls });
    chips.push({ text: text.common.cues({ n: g.calls }), kind: 'cue' });
  } else if (g.steps !== undefined) {
    sub = g.streamCut ? text.record.streamCut({ n: g.steps }) : text.record.streamSteps({ n: g.steps });
    chips.push({ text: text.common.stream, kind: 'n' });
    if (g.streamCut) chips.push({ text: text.record.cutChip, kind: 'bad' });
  } else sub = text.record.oneCall;
  if (g.failed) chips.push({ text: text.ai.gen.chip.failed, kind: 'bad' });
  return { sub, chips };
}

/** The scene name the pick view starts with: "<page title or host>, recorded <d Mon>". */
export function recordSceneName(title: string | undefined, host: string, when: Date): string {
  const name = title?.replace(/\s+/g, ' ').trim() || host;
  return sceneName(name.length > 80 ? `${name.slice(0, 79)}…` : name, when);
}
