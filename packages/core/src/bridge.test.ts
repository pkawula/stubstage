import { describe, expect, it } from 'vitest';
import { channel, decodeMissed, decodeRestart, decodeTick, decodeTicked, forOrigin, isSecret, LIMIT } from './bridge';
import type { MockDef } from './format';
import { matches } from './match';

const SECRET = '0123456789abcdef0123456789abcdef';

describe('page messages toward the extension (AC-12)', () => {
  const tick = JSON.stringify({ id: 1, mock: 'm', key: 'k' });
  it('accepts exactly the right shape', () => {
    expect(decodeTick(tick)).toEqual({ id: 1, mock: 'm', key: 'k' });
    expect(decodeMissed('{}')).toBe(true);
    expect(decodeRestart('{}')).toEqual({});
    expect(decodeRestart('{"mock":"a"}')).toEqual({ mock: 'a' });
    expect(decodeTicked('{"id":3,"calls":2,"elapsed":10}')).toEqual({ id: 3, tally: { calls: 2, elapsed: 10 } });
  });
  it('ignores anything that is not a string, not JSON, the wrong shape, has unknown or __proto__ keys, or is too big', () => {
    const bad: unknown[] = [
      undefined, null, 1, true, {}, [], ['a'], { id: 1, mock: 'm', key: 'k' }, new String(tick),
      'not json', '[]', 'null', '1', '"x"',
      '{"id":"1","mock":"m","key":"k"}', '{"id":1.5,"mock":"m","key":"k"}', '{"id":-1,"mock":"m","key":"k"}', '{"id":1,"mock":1,"key":"k"}',
      '{"id":1,"mock":"m"}', '{"id":1,"mock":"m","key":"k","extra":1}',
      '{"id":1,"mock":"m","key":"k","__proto__":{"x":1}}', '{"__proto__":{"id":1,"mock":"m","key":"k"}}',
      JSON.stringify({ id: 1, mock: 'm', key: 'k'.repeat(LIMIT) }),
      JSON.stringify({ id: 1, mock: 'm', key: 'é'.repeat(LIMIT / 2 + 1) }), // under the limit in characters, over in bytes
    ];
    for (const b of bad) expect(decodeTick(b), String(b).slice(0, 40)).toBeUndefined();
    expect(decodeMissed('{"a":1}')).toBe(false);
    expect(decodeMissed('[]')).toBe(false);
    expect(decodeMissed(undefined)).toBe(false);
    expect(decodeRestart('{"mock":1}')).toBeNull();
    expect(decodeRestart('{"mock":"a","x":1}')).toBeNull();
    expect(decodeRestart('{"__proto__":{"mock":"a"}}')).toBeNull();
    expect(decodeRestart(5)).toBeNull();
    expect(decodeTicked('{"id":"x"}')).toBeUndefined();
    expect(decodeTicked('{"id":1,"other":1}')).toBeUndefined();
  });
  it('does not read keys from Object.prototype', () => {
    Object.defineProperty(Object.prototype, 'mock', { value: 'polluted', configurable: true });
    try {
      expect(decodeTick('{"id":1,"key":"k"}')).toBeUndefined();
      expect(decodeRestart('{}')).toEqual({});
    } finally {
      delete (Object.prototype as { mock?: string }).mock;
    }
  });
  it('knows a secret by its shape and puts it into every channel name', () => {
    expect(isSecret(SECRET)).toBe(true);
    for (const s of ['', 'x', SECRET + '0', SECRET.toUpperCase(), 5, undefined]) expect(isSecret(s)).toBe(false);
    for (const name of Object.values(channel(SECRET))) expect(name).toContain(SECRET);
    expect(new Set(Object.values(channel(SECRET))).size).toBe(8);
  });
});

describe('leaving out mocks that cannot apply to a frame (AC-16)', () => {
  const mk = (id: string, pageUrl?: { type: string; value: string }): MockDef => ({ id, enabled: true, match: pageUrl ? { pageUrl } : {} }) as MockDef;
  const A = 'http://a.test:3000';
  const patterns: { type: string; value: string }[] = [
    { type: 'exact', value: 'http://a.test:3000/' }, { type: 'exact', value: 'http://A.test:3000/x?y=1#f' }, { type: 'exact', value: 'http://b.test/' },
    { type: 'exact', value: 'https://a.test:3000/' }, { type: 'exact', value: 'http://a.test/' }, { type: 'exact', value: '/x' }, { type: 'exact', value: 'a.test:3000/x' }, { type: 'exact', value: 'not a url' },
    { type: 'wildcard', value: 'http://a.test:3000/*' }, { type: 'wildcard', value: 'http://*.test:3000/*' }, { type: 'wildcard', value: 'http://b.test/*' },
    { type: 'wildcard', value: '*' }, { type: 'wildcard', value: '*://a.test:3000/*' }, { type: 'wildcard', value: 'http://a.test:3000' }, { type: 'wildcard', value: '/x*' },
    { type: 'wildcard', value: 'http://a.test:3000*' }, { type: 'wildcard', value: 'HTTP://a.test:3000/*' }, { type: 'wildcard', value: 'http://b.test/#a*' },
    { type: 'param', value: 'http://a.test:3000/users/:id' }, { type: 'param', value: 'http://b.test/users/:id' }, { type: 'param', value: 'HTTP://A.TEST:3000/u/:id' }, { type: 'param', value: '/users/:id' },
    { type: 'contains', value: 'b.test' }, { type: 'contains', value: 'a.test' }, { type: 'regex', value: '^http://b\\.test' }, { type: 'regex', value: '.*' },
  ];
  const pages = [`${A}/`, `${A}/x?y=1`, `${A}/users/7`, `${A}/u/7`, `${A}/xyz`, 'http://b.test/', 'http://b.test/users/7', 'https://a.test:3000/', 'http://a.test/'];
  it('drops a mock only when its exact, wildcard or param pattern names another origin; keeps it when unsure', () => {
    const all = patterns.map((p, i) => mk(`p${i}`, p));
    const kept = forOrigin(all, A).map((m) => m.id);
    const dropped = (p: { type: string; value: string }) => !kept.includes(`p${patterns.findIndex((q) => q.type === p.type && q.value === p.value)}`);
    expect(dropped({ type: 'exact', value: 'http://b.test/' })).toBe(true);
    expect(dropped({ type: 'exact', value: 'https://a.test:3000/' })).toBe(true);
    expect(dropped({ type: 'exact', value: 'http://a.test:3000/' })).toBe(false);
    expect(dropped({ type: 'exact', value: 'http://A.test:3000/x?y=1#f' })).toBe(false); // the browser spells the host in lower case
    expect(dropped({ type: 'wildcard', value: 'http://b.test/*' })).toBe(true);
    expect(dropped({ type: 'wildcard', value: 'http://*.test:3000/*' })).toBe(false); // * in the origin: unsure
    expect(dropped({ type: 'wildcard', value: '*' })).toBe(false);
    expect(dropped({ type: 'param', value: 'http://b.test/users/:id' })).toBe(true);
    expect(dropped({ type: 'param', value: '/users/:id' })).toBe(false);
    expect(dropped({ type: 'exact', value: '/x' })).toBe(false); // path only
    expect(dropped({ type: 'contains', value: 'b.test' })).toBe(false);
    expect(dropped({ type: 'regex', value: '^http://b\\.test' })).toBe(false);
    expect(forOrigin([mk('none')], A)).toHaveLength(1); // no page URL condition
  });
  it('gives the same answers as without the filter, and keeps the order', () => {
    const all = [mk('none'), ...patterns.map((p, i) => mk(`p${i}`, p))];
    const kept = forOrigin(all, A);
    expect(kept.map((m) => m.id)).toEqual(all.filter((m) => kept.includes(m)).map((m) => m.id));
    for (const page of pages) {
      const inFrame = new URL(page).origin === A;
      const first = (list: MockDef[]) => list.find((m) => matches(m.match, { method: 'GET', url: 'http://x.test/', pageUrl: page }))?.id;
      if (inFrame) expect(first(kept), page).toBe(first(all));
      for (const m of all) {
        // whatever was left out would not have matched on any page of this origin
        if (!kept.includes(m) && inFrame) expect(matches(m.match, { method: 'GET', url: 'http://x.test/', pageUrl: page }), `${m.id} ${page}`).toBe(false);
      }
    }
  });
  it('does not filter for an opaque origin', () => {
    expect(forOrigin([mk('a', { type: 'exact', value: 'http://b.test/' })], 'null')).toHaveLength(1);
  });
});
