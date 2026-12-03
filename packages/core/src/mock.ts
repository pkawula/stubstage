/** Proof-sized model. The versioned file format is issue #3. */
export interface Cue {
  status: number;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface Mock {
  id: string;
  match: { method: string; path: string };
  cues: Cue[];
}

export function findMock(mocks: readonly Mock[], method: string, url: string): Mock | undefined {
  const { pathname } = new URL(url);
  return mocks.find((m) => m.match.method === method.toUpperCase() && m.match.path === pathname);
}

/** Plays cues in order and stays on the last one. */
export function cueForCall(mock: Mock, call: number): Cue | undefined {
  return mock.cues[Math.min(call, mock.cues.length - 1)];
}

/** Hard-coded sequence used to prove interception. Removed when issue #4 lands. */
export const PROOF_MOCKS: Mock[] = [
  {
    id: 'proof',
    match: { method: 'GET', path: '/api/stubstage-proof' },
    cues: [
      { status: 200, body: { cue: 1 } },
      { status: 503, body: { cue: 2 } },
    ],
  },
];
