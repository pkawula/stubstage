import { maskPath } from '@stubstage/core/har';
import type { HarGroupSummary } from './har-session';
import type { HeaderState } from './panel-view';
import type { CallHead } from './recording';
import { en } from './text/en';

// What the panel shows of a recording (#22): the live rows while recording, the rows of the pick view, why it cannot start.
// Pure: no browser API.

export interface Chip {
  text: string;
  kind: 'ok' | 'bad' | 'cue' | 'n';
}
export interface RecordRow {
  key: string;
  /** `METHOD path`, host left out, a JWT in the path as `:jwt` (as the mocks will be named). */
  label: string;
  sub: string;
  chips: Chip[];
}

const statusChip = (s: number): Chip => ({ text: String(s), kind: s < 300 ? 'ok' : s >= 400 ? 'bad' : 'n' });
const MAX_CHIPS = 3;

/** Why "Record this page" cannot start for this site, or undefined when it can. */
export function recordBlocked(state: HeaderState | undefined): string | undefined {
  if (state?.kind === 'allowed' || state?.kind === 'wider') return state.off ? en.record.blockedOff : undefined;
  if (state?.kind === 'allow') return en.record.blockedNotOn;
  return en.record.blockedCannot;
}

/** The live rows: one per method and path (a socket on its own), in the order first seen. */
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
    const key = h.kind === 'websocket' ? `WS ${path}` : `${method} ${path}`;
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
    const chips: Chip[] = s.steps !== undefined ? [{ text: en.record.streamChip, kind: 'n' }] : statuses.slice(0, MAX_CHIPS).map(statusChip);
    if (s.steps === undefined && statuses.length > MAX_CHIPS) chips.push({ text: `+${statuses.length - MAX_CHIPS}`, kind: 'n' });
    if (s.failed) chips.push({ text: en.har.failedChip, kind: 'bad' });
    const sub = s.steps !== undefined ? en.record.liveStream(s.steps) : s.cut ? en.record.liveCut(s.calls, s.cut.size) : en.record.calls(s.calls);
    return { key, label: s.label, sub, chips };
  });
}

/** A row of the pick view: what the group becomes, in the words of the design. */
export function pickRow(g: HarGroupSummary): Pick<RecordRow, 'sub' | 'chips'> {
  const chips: Chip[] = [];
  let sub: string;
  if (g.cut) {
    sub = en.record.cutBody(g.cut.size);
    chips.push({ text: en.record.cutChip, kind: 'bad' });
  } else if (g.calls > 1) {
    sub = en.record.sequence(g.calls);
    chips.push({ text: en.record.cuesChip(g.calls), kind: 'cue' });
  } else if (g.steps !== undefined) {
    sub = g.streamCut ? en.record.streamCut(g.steps) : en.record.streamSteps(g.steps);
    chips.push({ text: en.record.streamChip, kind: 'n' });
    if (g.streamCut) chips.push({ text: en.record.cutChip, kind: 'bad' });
  } else sub = en.record.oneCall;
  if (g.failed) chips.push({ text: en.har.failedChip, kind: 'bad' });
  return { sub, chips };
}

/** The scene name the pick view starts with: "<page title or host>, recorded <d Mon>". */
export function recordSceneName(title: string | undefined, host: string, when: Date): string {
  const name = title?.replace(/\s+/g, ' ').trim() || host;
  return en.record.sceneName(name.length > 80 ? `${name.slice(0, 79)}…` : name, when);
}
