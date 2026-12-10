import { describe, expect, it } from 'vitest';
import { collectClaims, isSkipped } from './facts.mjs';

describe('facts script (gh-40a AC-6)', () => {
  it('lists each claim with its source, or with the pages searched', () => {
    const claims = collectClaims({
      tool: 'T',
      rows: [
        { need: 'A', them: { text: 'x', source: 'https://a.test/1', checked: '2026-12-10' } },
        { need: 'B', them: { text: 'Not documented', checked: '2026-12-10', searched: ['https://a.test/2', 'https://a.test/3'] } },
      ],
    });
    expect(claims.map((c) => [c.need, c.urls, c.searched])).toEqual([['A', ['https://a.test/1'], false], ['B', ['https://a.test/2', 'https://a.test/3'], true]]);
  });

  it('never fetches app.requestly.io (automation prohibited)', () => {
    expect(isSkipped('https://app.requestly.io/pricing')).toBe(true);
    expect(isSkipped('https://interceptor-docs.requestly.com/x')).toBe(false);
  });
});
