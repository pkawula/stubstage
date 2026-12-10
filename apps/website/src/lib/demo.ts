import { pickCue } from '@stubstage/core/mock';
import type { CueDef, MockDef } from '@stubstage/core/format';
import type { ResponseCue } from '@stubstage/core/mock';

/** The design's four order cues. `what` is the card text. cue 3 waits 2 s in the real extension. */
const ROWS = [
  { what: 'Order is being prepared', cue: { type: 'response', status: 200, json: { status: 'preparing' } } },
  { what: 'Status is missing', cue: { type: 'response', status: 200, json: { status: null } } },
  { what: 'Server fails after 2 s', cue: { type: 'response', status: 500, delay: 2000, json: { error: 'timeout' } } },
  { what: 'Order has arrived', cue: { type: 'response', status: 200, json: { status: 'delivered' } } },
] as const satisfies readonly { what: string; cue: ResponseCue }[];

/** The design's cues as plain data. Copies, so a page may edit its own. */
export const designCues = (): ResponseCue[] => structuredClone(ROWS.map((r) => r.cue)) as ResponseCue[];

/** What "Your app" shows for an answer. One pure function of the response (status and JSON body). */
export function appText(status: number, json: unknown): string {
  if (status >= 400) return 'Could not load. We will try again';
  const own = typeof json === 'object' && json !== null && !Array.isArray(json) && Object.hasOwn(json, 'status');
  const s = own ? (json as Record<string, unknown>)['status'] : undefined;
  if (s === 'preparing') return 'Your order is being prepared';
  if (s === 'delivered') return 'Your order has arrived';
  if (typeof s === 'string') return `Order status: ${s}`;
  return 'Status is not available yet';
}

/** `200 OK`, `500 error`; with `delay` the wait is added: `500 error, after 2 s`. */
export function statusLine(cue: CueDef, withDelay = false): string {
  if (cue.type !== 'response') return 'real server';
  const wait = withDelay && typeof cue.delay === 'number' && cue.delay > 0 ? `, after ${seconds(cue.delay)} s` : '';
  return `${cue.status} ${cue.status < 400 ? 'OK' : 'error'}${wait}`;
}

/** Milliseconds as seconds for people: 2000 is "2", 1500 is "1.5". */
export const seconds = (ms: number): string => String(ms / 1000);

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

export const REQUEST = 'GET /api/orders/1042';

/** A JSON body on one line: `{ "status": "preparing" }`. */
export const bodyText = (json: unknown): string => {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return JSON.stringify(json) ?? '';
  const entries = Object.entries(json).map(([k, v]) => `"${k}": ${JSON.stringify(v)}`);
  return entries.length ? `{ ${entries.join(', ')} }` : '{}';
};

/** What the page shows for call number `calls` (1 is the first): the answer comes from pickCue. `index` is -1 when the real server answers. */
export function showCue(mock: MockDef, calls: number) {
  const cue = pickCue(mock, { calls: calls - 1, elapsed: 0 });
  const index = mock.sequence?.cues.indexOf(cue) ?? -1;
  const response = cue.type === 'response';
  return {
    cue,
    index,
    n: index + 1,
    request: REQUEST,
    ui: response ? appText(cue.status, cue.json) : 'The real server answers',
    status: statusLine(cue),
    body: response && cue.json !== undefined ? bodyText(cue.json) : '',
  };
}

/** What the demo shows now. The answer comes from pickCue; cue 3's 2 s delay is shown at once. */
export function viewDemo(s: DemoState) {
  const v = showCue(DEMO_MOCK, s.calls);
  return { ...v, what: ROWS[Math.max(v.index, 0)]?.what ?? ROWS[0].what };
}
