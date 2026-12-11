import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withLock } from './lock';

const real = globalThis.navigator;
const setNavigator = (value: unknown) => Object.defineProperty(globalThis, 'navigator', { configurable: true, value });
afterEach(() => setNavigator(real));

/** A promise to settle by hand. */
function gate<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('gh-121 withLock without Web Locks', () => {
  beforeEach(() => setNavigator({}));

  it('AC-1: same-name calls run one at a time, in call order, each with its own value', async () => {
    const log: string[] = [];
    const gates = [gate<void>(), gate<void>(), gate<void>()];
    const calls = gates.map((g, i) =>
      withLock('t-fifo', async () => {
        log.push(`start ${i}`);
        await g.promise;
        log.push(`end ${i}`);
        return i * 10;
      }),
    );
    await flush();
    expect(log).toEqual(['start 0']);
    gates[2]!.resolve();
    gates[1]!.resolve();
    await flush();
    expect(log).toEqual(['start 0']);
    gates[0]!.resolve();
    expect(await Promise.all(calls)).toEqual([0, 10, 20]);
    expect(log).toEqual(['start 0', 'end 0', 'start 1', 'end 1', 'start 2', 'end 2']);
  });

  it('AC-1: also works with no navigator at all', async () => {
    setNavigator(undefined);
    const log: number[] = [];
    const calls = [1, 2].map((i) => withLock('t-none', async () => (log.push(i), await flush(), log.push(-i), i)));
    expect(await Promise.all(calls)).toEqual([1, 2]);
    expect(log).toEqual([1, -1, 2, -2]);
  });

  it('AC-2: a throw or rejection reaches that caller unchanged and the queue keeps going', async () => {
    const boom = new Error('boom');
    const odd = { not: 'an error' };
    const a = withLock('t-err', async () => {
      throw boom;
    });
    const b = withLock('t-err', () => Promise.reject(odd));
    const c = withLock('t-err', (() => {
      throw boom;
    }) as () => Promise<never>);
    const d = withLock('t-err', async () => 'still runs');
    await expect(a).rejects.toBe(boom);
    await expect(b).rejects.toBe(odd);
    await expect(c).rejects.toBe(boom);
    expect(await d).toBe('still runs');
    expect(await withLock('t-err', async () => 'later too')).toBe('later too');
  });

  it('AC-3: different names do not wait for each other', async () => {
    const held = gate<void>();
    const first = withLock('t-a', () => held.promise.then(() => 'a'));
    let ran = false;
    expect(await withLock('t-b', async () => ((ran = true), 'b'))).toBe('b');
    expect(ran).toBe(true);
    held.resolve();
    expect(await first).toBe('a');
  });
});

describe('gh-121 withLock with Web Locks', () => {
  it('AC-4: calls navigator.locks.request(name, fn) once, with no options, and returns its result; the queue is not used', async () => {
    const request = vi.fn<(name: string, fn: () => Promise<unknown>) => Promise<unknown>>(() => Promise.resolve('from locks'));
    setNavigator({ locks: { request } });
    const fn = vi.fn(async () => 'from fn');
    expect(await withLock('t-web', fn)).toBe('from locks');
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]).toHaveLength(2);
    expect(request.mock.calls[0]![0]).toBe('t-web');
    expect(request.mock.calls[0]![1]).toBe(fn);
    // request never ran fn: the in-module queue did not run it either
    expect(fn).not.toHaveBeenCalled();
    // a held Web Lock call does not block a later call through the queue for the same name
    const pending = gate<string>();
    request.mockImplementationOnce(() => pending.promise);
    const held = withLock('t-web', fn);
    setNavigator({});
    expect(await withLock('t-web', async () => 'queue free')).toBe('queue free');
    pending.resolve('done');
    expect(await held).toBe('done');
  });
});
