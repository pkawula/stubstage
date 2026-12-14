import { linkMock, listedResponse, type ApiEndpoint } from '@stubstage/core/check';
import type { MockDef } from '@stubstage/core/format';
import { MAX_SEED, sample, type SampleMode, type SampleResult, type Unfilled } from '@stubstage/core/sample';
import { isRecord, withBody, type J } from './editor';
import { text as ui } from './text/text';

// The "Fill body" menu of a response cue (issue 27): which schema the cue answers with, the five modes, and the draft after a pick.
// Runs the generator and `linkMock` (the check module), so only the side panel imports this file.

type Obj = Record<string, unknown>;

/** The schema the kept API file lists for cue `cue` of the draft, or undefined (not linked, no such status, no schema, not a response). */
export function fillSchema(mock: J, endpoints: readonly ApiEndpoint[], cue: number): Obj | undefined {
  if (endpoints.length === 0) return undefined;
  const seq = mock.sequence;
  if (!isRecord(seq) || !Array.isArray(seq.cues)) return undefined;
  const c: unknown = seq.cues[cue];
  if (!isRecord(c) || c.type !== 'response' || typeof c.status !== 'number') return undefined;
  const match = mock.match;
  if (!isRecord(match) || !Array.isArray(match.methods) || !match.methods.every((m) => typeof m === 'string')) return undefined;
  if (!isRecord(match.url) || typeof match.url.value !== 'string' || typeof match.url.type !== 'string') return undefined;
  let endpoint: ApiEndpoint | undefined;
  try {
    endpoint = linkMock(mock as unknown as MockDef, endpoints);
  } catch {
    return undefined;
  }
  if (!endpoint) return undefined;
  return listedResponse(endpoint, c.status)?.schema;
}

export interface FillItem {
  mode: SampleMode;
  label: string;
  /** What it does, or why it cannot be used now. */
  hint: string;
  disabled?: boolean;
  result: SampleResult;
}

export const MODES: readonly SampleMode[] = ['valid', 'empty', 'enum', 'minmax', 'required'];
const SHOWN_VALUES = 6;
const shown = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));

/** The five menu items for `schema` with `seed`, in menu order. */
export function fillItems(schema: unknown, seed: number): FillItem[] {
  return MODES.map((mode) => {
    const result = sample(schema, mode, seed);
    const { label, hint } = ui.sample.modes[mode];
    if (!result.available || result.bodies.length === 0) {
      const why = mode === 'empty' ? ui.sample.noNull : mode === 'enum' ? ui.sample.noEnum : mode === 'minmax' && result.unfilled.length === 0 ? ui.sample.noBounds : ui.sample.none;
      return { mode, label, hint: why, disabled: true, result };
    }
    if (mode === 'enum') {
      const values = result.values ?? [];
      const list = values.slice(0, SHOWN_VALUES).map(shown).join(', ') + (values.length > SHOWN_VALUES ? ` ${ui.sample.andMore({ n: values.length - SHOWN_VALUES })}` : '');
      return { mode, label, hint: ui.sample.enumHint({ field: result.field ?? '', shown: list }), result };
    }
    return { mode, label, hint, result };
  });
}

type Range = { from?: number; to?: number };
const isRange = (r: unknown): r is Range => isRecord(r);

/**
 * `calls`/`time` of copy `k` of `n` of cue `old`, so that with pick `call`/`time` each copy answers in turn: `call` gives one call
 * each from the cue's first call (1), `time` one second each from the cue's start (0). The last copy keeps the cue's end.
 * Other picks (order, random) ignore the two, so the copies keep what the cue had.
 */
function ranges(old: Obj, pick: unknown, k: number, n: number): Obj {
  const key = pick === 'call' ? 'calls' : pick === 'time' ? 'time' : undefined;
  if (!key) return {};
  const was = isRange(old[key]) ? old[key] : {};
  const start = (was.from ?? (key === 'calls' ? 1 : 0)) + k * (key === 'calls' ? 1 : 1000);
  const end = k === n - 1 ? was.to : start + (key === 'calls' ? 0 : 999);
  return { [key]: { from: start, ...(end === undefined ? {} : { to: end }) } };
}

/** The draft with cue `cue` given `bodies`: one body replaces its body (as JSON); several replace the cue with one copy per body. */
export function applyFill(mock: J, cue: number, bodies: readonly unknown[]): J {
  const seq = mock.sequence;
  if (bodies.length === 0 || !isRecord(seq) || !Array.isArray(seq.cues)) return mock;
  const old: unknown = seq.cues[cue];
  if (!isRecord(old)) return mock;
  const filled = bodies.map((body, k) => ({ ...withBody(old, 'none'), ...(bodies.length > 1 ? ranges(old, seq.pick, k, bodies.length) : {}), json: body }) as J);
  const cues = [...seq.cues.slice(0, cue), ...filled, ...seq.cues.slice(cue + 1)];
  return { ...mock, sequence: { ...seq, cues } };
}

/** "Could not fill: items[0].sku (pattern)", or undefined when every field was filled. */
export const unfilledText = (unfilled: readonly Unfilled[]): string | undefined =>
  unfilled.length === 0 ? undefined : ui.sample.couldNot({ fields: unfilled.map((u) => `${u.path} (${ui.sample.reasons[u.reason]})`).join(', ') });

/** A typed seed: a whole number 0..2^32-1, or undefined. */
export function parseSeed(text: string): number | undefined {
  const t = text.trim();
  if (!/^\d{1,10}$/.test(t)) return undefined;
  const n = Number(t);
  return n <= MAX_SEED ? n : undefined;
}

/** A random seed for "New seed". */
export function newSeed(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0]!;
}
