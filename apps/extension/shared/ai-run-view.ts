import type { ApiEndpoint } from '@stubstage/core/check';
import { KINDS, MAX_COUNT, MAX_TRIES, MIN_COUNT, endpointLabel, kindAvailable, streamOnly, type Kind, type SlotState } from '@stubstage/core/ai-scenarios';
import { errorText, type Connection } from './ai-settings-view';
import type { AiError } from './ai/types';
import { fieldAt, fieldParts } from './field-words';
import { text } from './text/text';

// The AI tab's screens without the DOM (issue 34): AiHome's form, AiProgress's rows. `AiGenerate.tsx` shows them.

const t = text.ai.gen;

/** What the form holds. `endpoint` is the label (`GET /users/:id`), so a replaced API file keeps the pick when it still lists it. */
export interface RunForm {
  endpoint: string;
  kinds: Kind[];
  count: string;
}
export const DEFAULT_KINDS: readonly Kind[] = ['normal', 'missing', 'edge', 'error'];
export const defaultForm = (): RunForm => ({
  endpoint: '',
  kinds: [...DEFAULT_KINDS],
  count: '6',
});

/** The endpoint the form means: the picked one when the file lists it, else the first. */
export const endpointOf = (endpoints: readonly ApiEndpoint[], form: RunForm): ApiEndpoint | undefined =>
  endpoints.find((e) => endpointLabel(e) === form.endpoint) ?? endpoints[0];

export interface KindRow {
  kind: Kind;
  label: string;
  checked: boolean;
  disabled: boolean;
  /** Why it is disabled. */
  reason?: string;
}
export interface FormView {
  endpoints: { value: string; label: string }[];
  selected: string;
  from: string;
  kinds: KindRow[];
  /** The kinds that will be written: ticked and not disabled. */
  chosen: Kind[];
  count: number | undefined;
  countError?: string;
  canCheck: boolean;
  /** Why "Check what will be sent" is off (shown under the field or the list). */
  reason?: string;
}

/** AC-2, AC-3. */
export function formView(endpoints: readonly ApiEndpoint[], form: RunForm, connection: Connection, apiName: string): FormView {
  const endpoint = endpointOf(endpoints, form);
  const kinds = KINDS.map((kind): KindRow => {
    const available = endpoint ? kindAvailable(kind, endpoint) : false;
    return {
      kind,
      label: t.kind[kind]!,
      checked: available && form.kinds.includes(kind),
      disabled: !available,
      ...(available ? {} : { reason: kind === 'stream' ? t.streamOnly : endpoint && streamOnly(endpoint) && kind !== 'error' ? t.plainNeedsJson : t.noStatus }),
    };
  });
  const chosen = kinds.filter((k) => k.checked).map((k) => k.kind);
  const n = /^\d{1,3}$/.test(form.count.trim()) ? Number(form.count.trim()) : NaN;
  const countOk = Number.isInteger(n) && n >= MIN_COUNT && n <= MAX_COUNT;
  const reason = connection !== 'ready' ? t.notReady : chosen.length === 0 ? (form.kinds.length > 0 && endpoint ? t.noKindHere : t.noKind) : !countOk ? t.badCount : undefined;
  return {
    endpoints: endpoints.map((e) => ({
      value: endpointLabel(e),
      label: endpointLabel(e),
    })),
    selected: endpoint ? endpointLabel(endpoint) : '',
    from: t.from({ name: apiName }),
    kinds,
    chosen,
    count: countOk ? n : undefined,
    ...(countOk ? {} : { countError: t.badCount }),
    canCheck: !!endpoint && reason === undefined,
    ...(reason ? { reason } : {}),
  };
}

export type ChipTone = 'ok' | 'warn' | 'plain';
export interface ProgressRow {
  slot: number;
  name: string;
  chip: { text: string; tone: ChipTone };
  /** "Try 2 of 3: total must be a number". */
  note?: string;
}
export interface ProgressView {
  title: string;
  percent: number;
  label: string;
  rows: ProgressRow[];
  /** Slots not reached yet. */
  more?: string;
  /** What changed last, for the polite live region. */
  announce: string;
}

/** The slot's reason for a retry: a rule's sentence (it holds the field), or the field and the words, or just the text. */
const why = (field: string, message: string, whole: boolean): string => {
  if (!field) return message;
  return whole && (fieldAt(message, field) !== -1 || fieldParts(field, message, whole).bare) ? message : `${field} ${message}`;
};

/** Why a slot ended `failed` (#109), in our words: the error kind of the call, or `stopped`. `name` is the provider's name. */
export function failReason(reason: string, name: string): string {
  if (reason === 'stopped') return t.failReason.stopped;
  if (reason === 'output') return t.failReason.output;
  if (reason === 'provider') return t.failReason.provider({ name });
  return errorText({ kind: reason } as AiError, name).title;
}

/** AC-11. `states` holds the latest state of each slot reached so far, in any order. `provider` is the provider's name for the failed rows. */
export function progressView(total: number, states: readonly SlotState[], model: string, provider = ''): ProgressView {
  const rowOf = (s: SlotState): ProgressRow => {
    const label = t.kind[s.kind] ?? s.kind;
    if (s.state === 'kept')
      return {
        slot: s.slot,
        name: s.name,
        chip: {
          text: s.broken ? t.chip.broken : t.chip.kept,
          tone: s.broken ? 'warn' : 'ok',
        },
      };
    if (s.state === 'failed')
      return {
        slot: s.slot,
        name: label,
        chip: { text: t.chip.failed, tone: 'plain' },
        note: failReason(s.reason, provider),
      };
    if (s.state === 'dropped')
      return {
        slot: s.slot,
        name: s.name === s.kind ? label : s.name,
        chip: { text: t.chip.dropped, tone: 'plain' },
      };
    return {
      slot: s.slot,
      name: label,
      chip: { text: t.chip.checking, tone: 'plain' },
      ...(s.failure
        ? {
            note: t.tryOf({ n: Math.min(s.tries, MAX_TRIES), why: why(s.failure.field, s.failure.message, s.failure.sentence === true) }),
          }
        : {}),
    };
  };
  const rows = [...states].sort((a, b) => a.slot - b.slot).map(rowOf);
  const finished = states.filter((s) => s.state !== 'checking').length;
  const more = total - rows.length;
  const last = states.length > 0 ? rowOf(states[states.length - 1]!) : undefined;
  return {
    title: t.writing({ n: total }),
    percent: total > 0 ? Math.round((finished / total) * 100) : 0,
    label: t.checked({ k: finished, n: total, model }),
    rows,
    ...(more > 0 ? { more: t.more({ n: more }) } : {}),
    announce: last ? t.announce({ name: last.name, chip: last.chip.text }) : '',
  };
}

/** Keeps the latest state of each slot. */
export function withSlot(states: readonly SlotState[], next: SlotState): SlotState[] {
  return [...states.filter((s) => s.slot !== next.slot), next];
}
