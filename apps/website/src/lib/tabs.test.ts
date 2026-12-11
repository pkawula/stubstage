import { describe, expect, it } from 'vitest';
import { nextTab } from './tabs';

describe('tab keys (AC-5)', () => {
  it('moves right and left and wraps', () => {
    expect(nextTab('ArrowRight', 0, 6)).toBe(1);
    expect(nextTab('ArrowRight', 5, 6)).toBe(0);
    expect(nextTab('ArrowLeft', 3, 6)).toBe(2);
    expect(nextTab('ArrowLeft', 0, 6)).toBe(5);
  });
  it('Home and End jump', () => {
    expect(nextTab('Home', 4, 6)).toBe(0);
    expect(nextTab('End', 1, 6)).toBe(5);
  });
  it('ignores other keys', () => {
    for (const k of ['Enter', ' ', 'Tab', 'ArrowUp', 'ArrowDown', 'a']) expect(nextTab(k, 2, 6)).toBeNull();
  });
});
