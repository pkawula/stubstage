import type { CueDef, MockDef } from './format';

export type ResponseCue = Extract<CueDef, { type: 'response' }>;

/** Plays cues in order and stays on the last one (`pick: order`, `after: last`). Undefined when the mock has no sequence (it goes to the real server). */
export function cueForCall(mock: MockDef, call: number): CueDef | undefined {
  const cues = mock.sequence?.cues;
  if (!cues || cues.length === 0) return undefined;
  return cues[Math.min(call, cues.length - 1)];
}
