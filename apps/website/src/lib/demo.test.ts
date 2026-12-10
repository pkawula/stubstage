import { describe, expect, it } from 'vitest';
import { pickCue } from '@stubstage/core/mock';
import { CHOOSE, DEMO_MOCK, initialDemo, resetDemo, sendDemo, chooseDemo, viewDemo } from './demo';

const ui = (s: ReturnType<typeof viewDemo>) => s.ui;

describe('hero demo (AC-3)', () => {
  it('builds a MockDef with the 4 design cues, pick order, after last', () => {
    expect(DEMO_MOCK.sequence?.pick).toBe('order');
    expect(DEMO_MOCK.sequence?.after).toBe('last');
    expect(DEMO_MOCK.sequence?.cues).toHaveLength(4);
    expect(CHOOSE).toHaveLength(4);
  });
  it('takes each answer from pickCue', () => {
    for (let calls = 0; calls < 6; calls++) {
      const cue = pickCue(DEMO_MOCK, { calls, elapsed: 0 });
      const v = viewDemo({ calls: calls + 1 });
      expect(v.cue).toBe(cue);
    }
  });
  it('starts on cue 1, then shows 2, 3, 4 and stays on 4', () => {
    let s = initialDemo();
    const seen = [viewDemo(s).n];
    for (let i = 0; i < 5; i++) {
      s = sendDemo(s);
      seen.push(viewDemo(s).n);
    }
    expect(seen).toEqual([1, 2, 3, 4, 4, 4]);
  });
  it('choosing cue n shows it and the next send continues from n', () => {
    for (let n = 1; n <= 4; n++) {
      const s = chooseDemo(n);
      expect(viewDemo(s).n).toBe(n);
      expect(viewDemo(sendDemo(s)).n).toBe(Math.min(n + 1, 4));
    }
  });
  it('start over shows cue 1', () => {
    const s = resetDemo();
    expect(viewDemo(s).n).toBe(1);
    expect(viewDemo(sendDemo(s)).n).toBe(2);
  });
  it('shows the design text in every state, with no real wait for cue 3', () => {
    const rows = [1, 2, 3, 4].map((n) => viewDemo(chooseDemo(n)));
    expect(rows.map(ui)).toEqual([
      'Your order is being prepared',
      'Status is not available yet',
      'Could not load. We will try again',
      'Your order has arrived',
    ]);
    expect(rows.map((r) => r.status)).toEqual(['200 OK', '200 OK', '500 error', '200 OK']);
    expect(rows.map((r) => r.body)).toEqual([
      '{ "status": "preparing" }',
      '{ "status": null }',
      '{ "error": "timeout" }',
      '{ "status": "delivered" }',
    ]);
    expect(rows.map((r) => r.what)).toEqual(['Order is being prepared', 'Status is missing', 'Server fails after 2 s', 'Order has arrived']);
    expect(rows.every((r) => r.request === 'GET /api/orders/1042')).toBe(true);
    expect(rows[2]?.cue).toMatchObject({ type: 'response', status: 500, delay: 2000 });
  });
});
