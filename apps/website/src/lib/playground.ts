// The playground's model: pure state, the edit rules and the mock file text. No DOM, so tests run it as it is.
// It must not import `@stubstage/core/format` or `share` (valibot and re2js would ship to the browser). The edit rules mirror
// core (Status format.ts:31, Ms format.ts:29, JSON data format.ts:9, no `__proto__` docs/FORMAT.md:107); tests prove every
// reachable file passes core's `loadMockFile` and equals `exportText`.
import type { MockDef } from '@stubstage/core/format';
import type { ResponseCue } from '@stubstage/core/mock';
import { designCues, seconds, showCue, statusLine } from './demo';

export type After = 'last' | 'loop' | 'real';
export const AFTERS: readonly { value: After; label: string }[] = [
  { value: 'last', label: 'Stay on the last cue' },
  { value: 'loop', label: 'Start again from cue 1' },
  { value: 'real', label: 'Let the real server answer' },
];

export const DELAY_MAX = 10000;
export const MOCK_ID = 'playground-order';

/** `calls` = requests answered so far, counting the one on screen. */
export interface PlayState {
  cues: ResponseCue[];
  after: After;
  calls: number;
}

export const initialPlay = (): PlayState => ({ cues: designCues(), after: 'last', calls: 1 });
export const sendPlay = (s: PlayState): PlayState => ({ ...s, calls: s.calls + 1 });
/** Show cue `n` (1 to 4). The next send plays cue n + 1. */
export const choosePlay = (s: PlayState, n: number): PlayState => ({ ...s, calls: n });
/** "Start over": the request counter only. Edits stay. */
export const startOver = (s: PlayState): PlayState => ({ ...s, calls: 1 });
export const setAfter = (s: PlayState, after: After): PlayState => ({ ...s, after });
/** Save an edit: cue `n` replaced, and shown (so it plays). */
export const saveCue = (s: PlayState, n: number, cue: ResponseCue): PlayState => ({ ...s, cues: s.cues.map((c, i) => (i === n - 1 ? cue : c)), calls: n });

/** The mock the page plays and exports. `pick` is always `order`. */
export const playMock = (s: PlayState): MockDef => ({
  id: MOCK_ID,
  name: 'Order status',
  enabled: true,
  match: { methods: ['GET'], url: { type: 'contains', value: '/api/orders/' } },
  sequence: { pick: 'order', after: s.after, cues: s.cues },
});

export const viewPlay = (s: PlayState) => showCue(playMock(s), s.calls);

// --- Edit rules ---
export interface EditInput {
  status: string;
  body: string;
  delay: string;
}
export type EditField = keyof EditInput;
export const EDIT_FIELDS: readonly EditField[] = ['status', 'body', 'delay'];
export const MESSAGES = {
  status: 'Status must be a whole number from 200 to 599',
  body: 'Body must be JSON, or empty',
  delay: `Delay must be 0 to ${DELAY_MAX} ms`,
  proto: 'Body must not use the key __proto__',
} as const;

const WHOLE = /^\d{1,9}$/;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Found = { ok: true; value: Json } | { ok: false; proto: boolean };

/** Walks parsed JSON with a stack of its own (deep data cannot overflow the call stack). JSON.parse gives plain data only,
 *  so the checks are: finite numbers (1e999 parses to Infinity) and no own `__proto__` key. */
function inspect(root: unknown): { finite: boolean; proto: boolean } {
  const stack: unknown[] = [root];
  let finite = true;
  let proto = false;
  while (stack.length > 0) {
    const x = stack.pop();
    if (typeof x === 'number') finite &&= Number.isFinite(x);
    else if (Array.isArray(x)) for (const item of x) stack.push(item);
    else if (typeof x === 'object' && x !== null) {
      if (Object.hasOwn(x, '__proto__')) proto = true;
      for (const item of Object.values(x)) stack.push(item);
    }
  }
  return { finite, proto };
}

/** Object keys sorted, as core writes JSON bodies. */
function sortDeep(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(sortDeep);
  if (typeof x !== 'object' || x === null) return x;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(x).sort()) out[k] = sortDeep((x as Record<string, unknown>)[k]);
  return out;
}

function parseBody(text: string): Found {
  try {
    const value: unknown = JSON.parse(text);
    const { finite, proto } = inspect(value);
    if (proto) return { ok: false, proto: true };
    if (!finite) return { ok: false, proto: false };
    sortDeep(value); // proves the export can walk it (a very deep body throws here, not later)
    return { ok: true, value: value as Json };
  } catch {
    return { ok: false, proto: false };
  }
}

export type EditResult = { ok: true; cue: ResponseCue } | { ok: false; errors: Partial<Record<EditField, string>>; first: EditField };

/** Checks the three fields. Empty body = no body. A delay of 0 is left out of the cue. */
export function checkEdit(input: EditInput): EditResult {
  const errors: Partial<Record<EditField, string>> = {};
  const status = input.status.trim();
  const delay = input.delay.trim();
  const body = input.body.trim();
  if (!WHOLE.test(status) || Number(status) < 200 || Number(status) > 599) errors.status = MESSAGES.status;
  let json: Json | undefined;
  if (body !== '') {
    const found = parseBody(body);
    if (found.ok) json = found.value;
    else errors.body = found.proto ? MESSAGES.proto : MESSAGES.body;
  }
  if (!WHOLE.test(delay) || Number(delay) > DELAY_MAX) errors.delay = MESSAGES.delay;
  const first = EDIT_FIELDS.find((f) => errors[f] !== undefined);
  if (first) return { ok: false, errors, first };
  const ms = Number(delay);
  const cue: ResponseCue = { type: 'response', status: Number(status) };
  if (ms > 0) cue.delay = ms;
  if (json !== undefined) cue.json = json;
  return { ok: true, cue };
}

/** The form's start values for a cue. */
export const editInput = (cue: ResponseCue): EditInput => ({
  status: String(cue.status),
  body: cue.json === undefined ? '' : JSON.stringify(cue.json, null, 2),
  delay: String(typeof cue.delay === 'number' ? cue.delay : 0),
});

// --- Cards ---
const DEFAULTS = designCues().map((c) => JSON.stringify(c));
export const isEdited = (cue: ResponseCue, i: number): boolean => JSON.stringify(cue) !== DEFAULTS[i];

/** Card text: the design's label, or "Edited cue"; and the status line (with the delay, once edited). */
export function cardView(s: PlayState, i: number, label: string) {
  const cue = s.cues[i]!;
  const edited = isEdited(cue, i);
  return { n: i + 1, what: edited ? 'Edited cue' : label, status: statusLine(cue, edited), edited };
}

// --- The mock file ---
/** The file text: the same bytes as core's `exportText` (field order of the format, bodies sorted, 2 spaces, final newline). */
export function fileText(s: PlayState): string {
  const cues = s.cues.map((c) => {
    const out: Record<string, unknown> = {};
    if (c.delay !== undefined) out['delay'] = c.delay;
    out['type'] = 'response';
    out['status'] = c.status;
    if (c.json !== undefined) out['json'] = sortDeep(c.json);
    return out;
  });
  const mock = {
    id: MOCK_ID,
    name: 'Order status',
    enabled: true,
    match: { methods: ['GET'], url: { type: 'contains', value: '/api/orders/' } },
    sequence: { pick: 'order', after: s.after, cues },
  };
  return `${JSON.stringify({ version: 1, mocks: [mock], scenes: [] }, null, 2)}\n`;
}

// --- Playing: what "Your app" shows, including the real wait ---
export interface Timers {
  set: (fn: () => void, ms: number) => unknown;
  clear: (id: unknown) => void;
}
const realTimers: Timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>) };

/** `waiting` is the seconds text while a delayed cue waits ("2"), else null. */
export type Shown = ReturnType<typeof viewPlay> & { waiting: string | null };

/**
 * Holds the state and what is on screen. A cue with a delay shows "Waiting N s…" first, then its answer after the real delay.
 * Any send, choose, save or reset cancels a wait in progress, so only the newest answer shows. `change` runs after every change.
 */
export function createPlayground(change: (state: PlayState, shown: Shown) => void, timers: Timers = realTimers) {
  let state = initialPlay();
  let shown: Shown = { ...viewPlay(state), waiting: null };
  let timer: unknown;
  const emit = () => change(state, shown);
  const play = (next: PlayState) => {
    if (timer !== undefined) timers.clear(timer);
    timer = undefined;
    state = next;
    const v = viewPlay(state);
    const delay = v.cue.delay;
    if (typeof delay === 'number' && delay > 0) {
      shown = { ...v, waiting: seconds(delay), status: '', body: '' };
      const answer: Shown = { ...v, waiting: null };
      timer = timers.set(() => {
        timer = undefined;
        shown = answer;
        emit();
      }, delay);
    } else {
      shown = { ...v, waiting: null };
    }
    emit();
  };
  return {
    get state() {
      return state;
    },
    get shown() {
      return shown;
    },
    send: () => play(sendPlay(state)),
    choose: (n: number) => play(choosePlay(state, n)),
    startOver: () => play(startOver(state)),
    reset: () => play(initialPlay()),
    save: (n: number, cue: ResponseCue) => play(saveCue(state, n, cue)),
    /** Changes the rule for later sends. What is on screen stays. */
    setAfter: (after: After) => {
      state = setAfter(state, after);
      emit();
    },
  };
}
