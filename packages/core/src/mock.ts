import type { MockDef } from './format';
import { matches } from './match';

/** Proof-sized model. The versioned file format is issue #3. */
export interface Cue {
  status: number;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface Mock {
  id: string;
  match: { method: string; path: string; pageUrl?: NonNullable<MockDef['match']['pageUrl']> };
  cues: Cue[];
}

/** Proof mocks go through the real matcher: method, path on any host, and the page address when given. */
export function findMock(mocks: readonly Mock[], method: string, url: string, pageUrl?: string): Mock | undefined {
  const sample = { method, url, ...(pageUrl === undefined ? {} : { pageUrl }) };
  return mocks.find((m) =>
    matches(
      {
        methods: [m.match.method],
        url: { type: 'exact', value: m.match.path },
        ...(m.match.pageUrl ? { pageUrl: m.match.pageUrl } : {}),
      },
      sample,
    ),
  );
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
