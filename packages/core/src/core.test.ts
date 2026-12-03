import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cueForCall, decode, encode, findMock, installFetch, PROOF_MOCKS } from './index';

const URL_ = 'https://shop.test/api/stubstage-proof';

describe('mocks', () => {
  it('matches method and path', () => {
    expect(findMock(PROOF_MOCKS, 'get', URL_ + '?a=1')?.id).toBe('proof');
    expect(findMock(PROOF_MOCKS, 'POST', URL_)).toBeUndefined();
    expect(findMock(PROOF_MOCKS, 'GET', URL_ + '/x')).toBeUndefined();
  });
  it('stays on the last cue', () => {
    expect([0, 1, 2, 9].map((n) => cueForCall(PROOF_MOCKS[0]!, n)?.status)).toEqual([200, 503, 503, 503]);
  });
  it('refuses bad bridge messages', () => {
    expect(decode(encode(PROOF_MOCKS))).toEqual(PROOF_MOCKS);
    for (const bad of [null, {}, '{', '{}', '[null]', '[{"id":"x"}]']) expect(decode(bad)).toBeUndefined();
  });
});

describe('installFetch', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function setup() {
    const real = vi.fn<typeof fetch>(async () => new Response("real"));
    const onMissed = vi.fn();
    const page = { fetch: real as typeof fetch };
    return { real, onMissed, page, stage: installFetch(page, { onMissed }) };
  }

  it('holds the first request until mocks arrive', async () => {
    const { page, stage, real } = setup();
    const first = page.fetch(URL_);
    await vi.advanceTimersByTimeAsync(200);
    stage.setMocks(PROOF_MOCKS);
    const res = await first;
    expect(await res.json()).toEqual({ cue: 1 });
    expect(res.url).toBe(URL_);
    expect((await page.fetch(URL_)).status).toBe(503);
    expect(real).not.toHaveBeenCalled();
  });

  it('gives parallel first calls one cue each', async () => {
    const { page, stage } = setup();
    const both = Promise.all([page.fetch(URL_), page.fetch(URL_)]);
    stage.setMocks(PROOF_MOCKS);
    expect((await both).map((r) => r.status)).toEqual([200, 503]);
  });

  it('lets requests through and reports them when mocks are late', async () => {
    const { page, stage, onMissed } = setup();
    const first = page.fetch(URL_);
    await vi.advanceTimersByTimeAsync(300);
    expect(await (await first).text()).toBe('real');
    expect(onMissed).toHaveBeenCalledWith('GET', URL_);
    stage.setMocks(PROOF_MOCKS);
    expect((await page.fetch(URL_)).status).toBe(200);
  });

  it('copies a waiting request, so later page changes do not matter', async () => {
    const { page, stage, real } = setup();
    const headers = new Headers({ x: 'before' });
    const first = page.fetch('https://shop.test/other', { method: 'POST', body: 'a', headers });
    headers.set('x', 'after');
    stage.setMocks(PROOF_MOCKS);
    await first;
    const sent = real.mock.calls[0]![0] as Request;
    expect([sent.headers.get('x'), await sent.text()]).toEqual(['before', 'a']);
  });

  it('passes unmatched requests through unchanged', async () => {
    const { page, stage, real } = setup();
    stage.setMocks(PROOF_MOCKS);
    const init = { method: 'POST' };
    await page.fetch(URL_, init);
    expect(real).toHaveBeenCalledWith(URL_, init);
    expect(real.mock.contexts[0]).toBe(page);
  });

  it('stays on the last cue and restarts after a reload', async () => {
    const { page, stage } = setup();
    stage.setMocks(PROOF_MOCKS);
    const statuses = [];
    for (let i = 0; i < 4; i++) statuses.push((await page.fetch(URL_)).status);
    expect(statuses).toEqual([200, 503, 503, 503]);
    const reloaded = setup();
    reloaded.stage.setMocks(PROOF_MOCKS);
    expect((await reloaded.page.fetch(URL_)).status).toBe(200);
  });

  it('goes to the real server after 300 ms if mocks never arrive', async () => {
    const { page, real, onMissed } = setup();
    const first = page.fetch(URL_);
    await vi.advanceTimersByTimeAsync(299);
    expect(real).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await (await first).text()).toBe('real');
    expect(onMissed).toHaveBeenCalledTimes(1);
  });

  it('ignores bad mocks data and still lets requests through after 300 ms', async () => {
    const { page, stage, onMissed } = setup();
    const first = page.fetch(URL_);
    const mocks = decode('[{"id":1}]');
    if (mocks) stage.setMocks(mocks);
    await vi.advanceTimersByTimeAsync(300);
    expect(await (await first).text()).toBe('real');
    expect(onMissed).toHaveBeenCalled();
  });

  it('rejects an already aborted request at once', async () => {
    const { page, real } = setup();
    await expect(page.fetch(URL_, { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' });
    expect(real).not.toHaveBeenCalled();
  });

  it('rejects an aborted request and keeps the cue', async () => {
    const { page, stage } = setup();
    const control = new AbortController();
    const first = page.fetch(URL_, { signal: control.signal });
    control.abort();
    // Rejects at once, before mocks arrive or the 300 ms pass.
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    stage.setMocks(PROOF_MOCKS);
    expect((await page.fetch(URL_)).status).toBe(200);
  });
});
