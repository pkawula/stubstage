import type { CueDef, MockDef } from './format';

export type ResponseCue = Extract<CueDef, { type: 'response' }>;

/** Plays cues in order and stays on the last one (`pick: order`, `after: last`). Undefined when the mock has no plain response cue there. */
export function cueForCall(mock: MockDef, call: number): ResponseCue | undefined {
  const cues = mock.sequence?.cues;
  if (!cues || cues.length === 0) return undefined;
  const cue = cues[Math.min(call, cues.length - 1)];
  return cue?.type === 'response' ? cue : undefined;
}
