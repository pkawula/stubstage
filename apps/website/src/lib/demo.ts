import { pickCue } from '@stubstage/core/mock';
import type { CueDef, MockDef } from '@stubstage/core/format';

/** The design's four order cues. `what` is the card text, `ui` what "Your app" shows. cue 3 waits 2 s in the real extension. */
const ROWS = [
  { what: 'Order is being prepared', ui: 'Your order is being prepared', cue: { type: 'response', status: 200, json: { status: 'preparing' } } },
  { what: 'Status is missing', ui: 'Status is not available yet', cue: { type: 'response', status: 200, json: { status: null } } },
  { what: 'Server fails after 2 s', ui: 'Could not load. We will try again', cue: { type: 'response', status: 500, delay: 2000, json: { error: 'timeout' } } },
  { what: 'Order has arrived', ui: 'Your order has arrived', cue: { type: 'response', status: 200, json: { status: 'delivered' } } },
] as const satisfies readonly { what: string; ui: string; cue: CueDef }[];

export const DEMO_MOCK: MockDef = {
  id: 'hero-demo',
  name: 'Order status',
  enabled: true,
  match: { methods: ['GET'] },
  sequence: { pick: 'order', after: 'last', cues: ROWS.map((r) => r.cue) },
};

/** Cue cards, in order: number and label for the buttons. */
export const CHOOSE = ROWS.map((r, i) => ({ n: i + 1, what: r.what }));

/** `calls` = requests answered so far, counting the one on screen. */
export interface DemoState {
  calls: number;
}

export const initialDemo = (): DemoState => ({ calls: 1 });
export const resetDemo = initialDemo;
export const sendDemo = (s: DemoState): DemoState => ({ calls: s.calls + 1 });
/** Show cue `n` (1 to 4). The next send plays cue n + 1. */
export const chooseDemo = (n: number): DemoState => ({ calls: n });

const REQUEST = 'GET /api/orders/1042';

const bodyText = (json: unknown): string => {
  const entries = Object.entries(json as Record<string, unknown>).map(([k, v]) => `"${k}": ${JSON.stringify(v)}`);
  return `{ ${entries.join(', ')} }`;
};

/** What the demo shows now. The answer comes from pickCue; cue 3's 2 s delay is shown at once. */
export function viewDemo(s: DemoState) {
  const cue = pickCue(DEMO_MOCK, { calls: s.calls - 1, elapsed: 0 });
  const index = DEMO_MOCK.sequence?.cues.indexOf(cue) ?? 0;
  const row = ROWS[index] ?? ROWS[0];
  const status = cue.type === 'response' ? cue.status : 0;
  return {
    cue,
    index,
    n: index + 1,
    request: REQUEST,
    ui: row.ui,
    what: row.what,
    status: `${status} ${status < 400 ? 'OK' : 'error'}`,
    body: cue.type === 'response' ? bodyText(cue.json) : '',
  };
}
