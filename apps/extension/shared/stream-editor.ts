import { FIELD_ORDERS } from '@stubstage/core/format';
import type { J } from './editor';
import { text } from './text/text';
import { stepLabel } from './text/compose';

// The plain-JSON side of the stream cue form: new steps, switching kind, the "at N ms" sum. No DOM.

export type StreamKind = 'fetch' | 'eventsource' | 'websocket';
export type StepType = 'send' | 'wait' | 'receive' | 'reconnect' | 'close' | 'error';
export type EndKind = 'close' | 'error' | 'never';

// The option lists are read when drawn: their words follow the language.
export const kinds = (): readonly (readonly [StreamKind, string])[] => [
  ['fetch', text.stream.kinds.fetch],
  ['eventsource', text.common.eventSource],
  ['websocket', text.common.webSocket],
];
export const formats = (): readonly (readonly [string, string])[] => [
  ['sse', text.stream.formats.sse],
  ['ndjson', text.stream.formats.ndjson],
  ['plain', text.stream.formats.plain],
];
export const ends = (): readonly (readonly [EndKind, string])[] => [
  ['close', text.common.close],
  ['error', text.common.fail],
  ['never', text.stream.ends.never],
];
const STEP_TYPES: readonly string[] = ['send', 'wait', 'receive', 'reconnect', 'close', 'error'];
const rec = (x: unknown): x is J => typeof x === 'object' && x !== null && !Array.isArray(x);

/** Keys in the order of the format (the order of an export); other keys follow as they were. */
export function inOrder(x: J, order: readonly string[]): J {
  const out: J = {};
  for (const k of order) if (x[k] !== undefined) out[k] = x[k];
  for (const k of Object.keys(x)) if (!(k in out)) out[k] = x[k];
  return out;
}
const cueOrder = (cue: J): J => inOrder(cue, FIELD_ORDERS.cue);
export const stepOrder = (step: J): J => inOrder(step, FIELD_ORDERS.step);

/** The mock with every stream cue (and its steps) in the field order of an export, so a cue built in the form saves the same as the JSON typed for it. */
export function canonStreams(mock: J): J {
  const seq = mock.sequence;
  if (!rec(seq) || !Array.isArray(seq.cues) || !seq.cues.some((c) => rec(c) && c.type === 'stream')) return mock;
  const step = (x: unknown): unknown => {
    if (!rec(x)) return x;
    const out = stepOrder(x);
    if (rec(out.match)) out.match = inOrder(out.match, FIELD_ORDERS.receive);
    if (rec(out.reply)) out.reply = inOrder(out.reply, FIELD_ORDERS.reply);
    return out;
  };
  const cues = seq.cues.map((c) => (rec(c) && c.type === 'stream' ? { ...cueOrder(c), ...(Array.isArray(c.steps) ? { steps: c.steps.map(step) } : {}) } : c));
  return { ...mock, sequence: { ...seq, cues } };
}

export const newStep = (type: StepType): J => {
  switch (type) {
    case 'send':
      return { do: 'send', text: '' };
    case 'wait':
      return { do: 'wait', ms: 100 };
    case 'receive':
      return { do: 'receive', match: {} };
    default:
      return { do: type };
  }
};

/** A stream cue as "Stream an answer" and the cue type "Stream" start it: fetch, SSE, one `send`, then close. `keep` is what every cue has. */
export const newStreamCue = (keep: J = {}): J => cueOrder({ ...keep, type: 'stream', kind: 'fetch', format: 'sse', steps: [newStep('send')], end: 'close' });

export const stepsOf = (cue: J): J[] => (Array.isArray(cue.steps) ? cue.steps.map((s) => (rec(s) ? s : {})) : []);
export const kindOf = (cue: J): StreamKind => (cue.kind === 'eventsource' || cue.kind === 'websocket' ? cue.kind : 'fetch');

/** What a kind drops when it is switched to. A step is never dropped: the loader says on save which one does not fit. */
export function switchKind(cue: J, to: StreamKind): J {
  if (cue.kind === to) return cue;
  const out: J = { ...cue, kind: to };
  for (const k of to === 'fetch' ? ['real'] : to === 'websocket' ? ['status', 'headers', 'format'] : ['status', 'headers', 'format', 'real']) delete out[k];
  if (to === 'fetch') out.format = 'sse';
  return cueOrder(out);
}

/** The step types a row can change to for a kind (the type the step has now is always there). */
export function stepTypes(kind: StreamKind, now?: unknown): (readonly [StepType, string])[] {
  const all: StepType[] = kind === 'websocket' ? ['send', 'wait', 'receive', 'close', 'error'] : kind === 'eventsource' ? ['send', 'wait', 'reconnect', 'close', 'error'] : ['send', 'wait', 'error'];
  if (typeof now === 'string' && STEP_TYPES.includes(now) && !all.includes(now as StepType)) all.push(now as StepType);
  return all.map((t) => [t, stepLabel(t)]);
}

export const sendHasFraming = (cue: J): boolean => cue.kind === 'eventsource' || (cue.kind === 'fetch' && cue.format === 'sse');

const ms = (s: J): number => (s.do === 'wait' && typeof s.ms === 'number' && Number.isFinite(s.ms) && s.ms > 0 ? s.ms : 0);
/** When each step plays: the sum of the waits before it, in ms. */
export function atTimes(steps: readonly J[]): number[] {
  let t = 0;
  return steps.map((s) => {
    const at = t;
    t += ms(s);
    return at;
  });
}
export const totalMs = (steps: readonly J[]): number => steps.reduce((t, s) => t + ms(s), 0);

const utf8 = new TextEncoder();
/** `send` data as text or base64: the same bytes in the other form (text that is not valid UTF-8 as bytes becomes empty). */
export function withSendData(step: J, as: 'text' | 'base64'): J {
  const from = as === 'text' ? 'base64' : 'text';
  const value = step[from];
  if (step[as] !== undefined || typeof value !== 'string') return step;
  let converted = '';
  try {
    if (as === 'base64') converted = btoa(String.fromCharCode(...utf8.encode(value)));
    else converted = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(value), (c) => c.charCodeAt(0)));
  } catch {
    // not convertible: starts empty
  }
  const out: J = { ...step, [as]: converted };
  delete out[from];
  return stepOrder(out);
}

const MODES = ['equals', 'contains', 'regex'] as const;
export type MatchMode = (typeof MODES)[number];
export const matchModes = (): readonly (readonly [MatchMode, string])[] => [
  ['equals', text.stream.matchModes.equals],
  ['contains', text.common.contains],
  ['regex', text.stream.matchModes.regex],
];
export const matchModeOf = (match: unknown): MatchMode => (rec(match) ? (MODES.find((m) => match[m] !== undefined) ?? 'equals') : 'equals');
/** Moves the pattern to another mode; the other modes of the match stay. */
export function withMatchMode(match: unknown, to: MatchMode): J {
  const m = rec(match) ? match : {};
  const from = matchModeOf(m);
  if (from === to || m[from] === undefined) return m;
  const out: J = { ...m, [to]: m[from] };
  delete out[from];
  return inOrder(out, FIELD_ORDERS.receive);
}
