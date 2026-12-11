import { describe, expect, it } from 'vitest';
import { CURTAIN_MAX, CURTAIN_W_CSS, curtainWidth, textInset } from './curtain';

describe('curtain layout (AC-2)', () => {
  it('keeps header and hero text clear of the curtain at every width 320-1440', () => {
    for (let vw = 320; vw <= 1440; vw++) {
      const w = curtainWidth(vw);
      expect(w).toBeLessThanOrEqual(CURTAIN_MAX);
      expect(textInset(vw)).toBeGreaterThanOrEqual(w + 16);
      // Centered text column (header max 1120, hero 1120): its left edge is at least the inset.
      const left = Math.max(textInset(vw), (vw - 1120) / 2 + 24);
      expect(left).toBeGreaterThanOrEqual(w);
    }
  });
  it('leaves room for text at 320px', () => {
    expect(320 - 2 * textInset(320)).toBeGreaterThanOrEqual(240);
  });
  it('uses the same formula in CSS', () => {
    expect(CURTAIN_W_CSS).toContain('6vw');
    expect(CURTAIN_W_CSS).toContain('0.2');
  });
});
