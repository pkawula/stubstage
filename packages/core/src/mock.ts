import type { CueDef, MockDef } from './format';

export type ResponseCue = Extract<CueDef, { type: 'response' }>;

/** What a counter says at the time of a call: calls made before this one, and ms since its first call. */
export interface Tally {
  calls: number;
  elapsed: number;
}

const REAL: CueDef = { type: 'real' };
const inside = (n: number, r: { from?: number; to?: number } | undefined): boolean => r === undefined || ((r.from === undefined || n >= r.from) && (r.to === undefined || n <= r.to));

/**
 * The cue a call plays. A mock without a sequence, or a sequence that has no cue for this call, goes to the real server.
 * `order` plays each cue `repeat` times, then `after` (last, loop, real); `random` follows `weight`;
 * `call` (from 1) and `time` (ms since the first call, both ends included) take the first cue whose range fits.
 */
export function pickCue(mock: MockDef, { calls, elapsed }: Tally, random: () => number = Math.random): CueDef {
  const seq = mock.sequence;
  const cues = seq?.cues;
  if (!seq || !cues || cues.length === 0) return REAL;
  if (seq.pick === 'call') return cues.find((c) => inside(calls + 1, c.calls)) ?? REAL;
  if (seq.pick === 'time') return cues.find((c) => inside(elapsed, c.time)) ?? REAL;
  if (seq.pick === 'random') {
    const weights = cues.map((c) => c.weight ?? 1);
    const sum = weights.reduce((a, b) => a + b, 0);
    if (sum <= 0) return REAL;
    let r = random() * sum;
    let last = 0;
    for (const [i, w] of weights.entries()) {
      if (w <= 0) continue;
      last = i;
      if ((r -= w) < 0) break;
    }
    return cues[last]!;
  }
  const total = cues.reduce((a, c) => a + (c.repeat ?? 1), 0);
  let n = calls;
  if (n >= total) {
    const after = seq.after ?? 'last';
    if (after === 'real') return REAL;
    if (after === 'last') return cues[cues.length - 1]!;
    n %= total;
  }
  for (const c of cues) {
    n -= c.repeat ?? 1;
    if (n < 0) return c;
  }
  return cues[cues.length - 1]!;
}

/** The cue for call number `call` (0 is the first) of a plain, page-counted sequence. */
export const cueForCall = (mock: MockDef, call: number): CueDef | undefined => (mock.sequence ? pickCue(mock, { calls: call, elapsed: 0 }) : undefined);
