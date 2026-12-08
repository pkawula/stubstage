import { describe, expect, it, vi } from 'vitest';
import { fetchRemote, groupEndpoints } from './openapi-remote';

const res = (body: string, init: ResponseInit = {}) => new Response(body, init);

describe('fetchRemote (AC-12)', () => {
  it('fetches each URL once, without credentials', async () => {
    const f = vi.fn(async () => res('a: 1'));
    const r = await fetchRemote(['https://x.test/a.yaml', 'https://x.test/b.yaml'], f as unknown as typeof fetch);
    expect(f).toHaveBeenCalledTimes(2);
    for (const call of f.mock.calls as unknown as [string, RequestInit][]) expect(call[1].credentials).toBe('omit');
    expect(r.texts).toEqual({ 'https://x.test/a.yaml': 'a: 1', 'https://x.test/b.yaml': 'a: 1' });
    expect(r.failed).toEqual([]);
  });
  it('lists failures in plain words and keeps going', async () => {
    const f = vi.fn(async (u: string) => {
      if (u.includes('down')) throw new TypeError('Failed to fetch');
      if (u.includes('gone')) return res('no', { status: 404 });
      return res('ok');
    });
    const r = await fetchRemote(['https://x.test/down', 'https://x.test/gone', './local.yaml', 'https://x.test/ok'], f as unknown as typeof fetch);
    expect(Object.keys(r.texts)).toEqual(['https://x.test/ok']);
    expect(r.failed.map((x) => x.url)).toEqual(['https://x.test/down', 'https://x.test/gone', './local.yaml']);
    expect(r.failed.every((x) => x.reason.length > 5)).toBe(true);
    expect(f).toHaveBeenCalledTimes(3);
  });
  it('refuses a body over 10 MB', async () => {
    const big = 'x'.repeat(10 * 1024 * 1024 + 1);
    const r = await fetchRemote(['https://x.test/big'], (async () => res(big)) as unknown as typeof fetch);
    expect(r.failed[0]?.reason).toContain('10 MB');
  });
  it('times out', async () => {
    const f = ((_u: string, init: RequestInit) => new Promise((_, rej) => init.signal!.addEventListener('abort', () => rej(new DOMException('x', 'AbortError'))))) as unknown as typeof fetch;
    const r = await fetchRemote(['https://x.test/slow'], f, 20);
    expect(r.failed[0]?.reason).toContain('answer');
  });
});

describe('groupEndpoints (AC-10)', () => {
  it('groups by first tag, untagged last', () => {
    const e = (id: string, tags: string[]) => ({ id, tags }) as never;
    const g = groupEndpoints([e('a', []), e('b', ['users', 'x']), e('c', ['pets']), e('d', ['users'])]);
    expect(g.map((x) => [x.tag, x.endpoints.map((y) => y.id)])).toEqual([['users', ['b', 'd']], ['pets', ['c']], [undefined, ['a']]]);
  });
});
