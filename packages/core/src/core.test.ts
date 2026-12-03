import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { activeMocks, cueForCall, decode, encode, installFetch, selectMock, type MockDef } from './index';

const URL_ = 'https://shop.test/api/stubstage-proof';

const mock = (over: Partial<MockDef> = {}): MockDef => ({
  id: 'proof',
  name: 'Proof',
  enabled: true,
  match: { methods: ['GET'], url: { type: 'exact', value: '/api/stubstage-proof' } },
  sequence: {
    pick: 'order',
    cues: [
      { type: 'response', status: 200, json: { cue: 1 } },
      { type: 'response', status: 503, json: { cue: 2 } },
    ],
  },
  ...over,
});
const SAMPLE_MOCKS = [mock()];

describe('mocks', () => {
  it('matches method and path', () => {
    const sample = (method: string, url: string) => ({ method, url });
    expect(selectMock(SAMPLE_MOCKS, [], sample('get', URL_ + '?a=1'))?.id).toBe('proof');
    expect(selectMock(SAMPLE_MOCKS, [], sample('POST', URL_))).toBeUndefined();
    expect(selectMock(SAMPLE_MOCKS, [], sample('GET', URL_ + '/x'))).toBeUndefined();
  });
  it('stays on the last cue', () => {
    expect([0, 1, 2, 9].map((n) => (cueForCall(SAMPLE_MOCKS[0]!, n) as { status: number }).status)).toEqual([200, 503, 503, 503]);
  });
  it('keeps only active mocks', () => {
    const file = {
      mocks: [mock({ id: 'a' }), mock({ id: 'b', enabled: false }), mock({ id: 'c', sceneId: 's' }), mock({ id: 'd', sceneId: 't' })],
      scenes: [{ id: 's', name: 'S', enabled: false }, { id: 't', name: 'T', enabled: true }],
    };
    expect(activeMocks(file).map((m) => m.id)).toEqual(['a', 'd']);
  });
  it('refuses bad bridge messages', () => {
    expect(decode(encode(SAMPLE_MOCKS))).toEqual(SAMPLE_MOCKS);
    for (const bad of [null, {}, '{', '{}', '[null]', '[{"id":"x"}]', '[{"id":"x","enabled":true,"match":[]}]', '[{"id":"x","enabled":true,"match":{},"sequence":{"cues":[1]}}]']) {
      expect(decode(bad)).toBeUndefined();
    }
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
    stage.setMocks(SAMPLE_MOCKS);
    const res = await first;
    expect(await res.json()).toEqual({ cue: 1 });
    expect(res.url).toBe(URL_);
    expect((await page.fetch(URL_)).status).toBe(503);
    expect(real).not.toHaveBeenCalled();
  });

  it('gives parallel first calls one cue each', async () => {
    const { page, stage } = setup();
    const both = Promise.all([page.fetch(URL_), page.fetch(URL_)]);
    stage.setMocks(SAMPLE_MOCKS);
    expect((await both).map((r) => r.status)).toEqual([200, 503]);
  });

  it('lets requests through and reports them when mocks are late', async () => {
    const { page, stage, onMissed } = setup();
    const first = page.fetch(URL_);
    await vi.advanceTimersByTimeAsync(300);
    expect(await (await first).text()).toBe('real');
    expect(onMissed).toHaveBeenCalledWith('GET', URL_);
    stage.setMocks(SAMPLE_MOCKS);
    expect((await page.fetch(URL_)).status).toBe(200);
  });

  it('copies a waiting request, so later page changes do not matter', async () => {
    const { page, stage, real } = setup();
    const headers = new Headers({ x: 'before' });
    const first = page.fetch('https://shop.test/other', { method: 'POST', body: 'a', headers });
    headers.set('x', 'after');
    stage.setMocks(SAMPLE_MOCKS);
    await first;
    const sent = real.mock.calls[0]![0] as Request;
    expect([sent.headers.get('x'), await sent.text()]).toEqual(['before', 'a']);
  });

  it('passes unmatched requests through unchanged', async () => {
    const { page, stage, real } = setup();
    stage.setMocks(SAMPLE_MOCKS);
    const init = { method: 'POST' };
    await page.fetch(URL_, init);
    expect(real).toHaveBeenCalledWith(URL_, init);
    expect(real.mock.contexts[0]).toBe(page);
  });

  it('stays on the last cue and restarts after a reload', async () => {
    const { page, stage } = setup();
    stage.setMocks(SAMPLE_MOCKS);
    const statuses = [];
    for (let i = 0; i < 4; i++) statuses.push((await page.fetch(URL_)).status);
    expect(statuses).toEqual([200, 503, 503, 503]);
    const reloaded = setup();
    reloaded.stage.setMocks(SAMPLE_MOCKS);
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
    stage.setMocks(SAMPLE_MOCKS);
    expect((await page.fetch(URL_)).status).toBe(200);
  });

  describe('live changes and bodies', () => {
    const seq = (...statuses: number[]): MockDef['sequence'] => ({
      pick: 'order',
      cues: statuses.map((status) => ({ type: 'response' as const, status, json: { status } })),
    });

    it('keeps the cue position of unchanged mocks, restarts edited, removed and re-added ones', async () => {
      const { page, stage } = setup();
      const a = mock({ id: 'a', match: { url: { type: 'exact', value: '/a' } }, sequence: seq(201, 202, 203) });
      const b = mock({ id: 'b', match: { url: { type: 'exact', value: '/b' } }, sequence: seq(301, 302, 303) });
      stage.setMocks([a, b]);
      const status = async (path: string) => (await page.fetch('https://shop.test' + path)).status;
      expect([await status('/a'), await status('/a'), await status('/b'), await status('/b')]).toEqual([201, 202, 301, 302]);
      stage.setMocks([a, { ...b, name: 'edited' }]);
      expect([await status('/a'), await status('/b')]).toEqual([203, 301]);
      stage.setMocks([a]);
      stage.setMocks([a, b]);
      expect(await status('/b')).toBe(301);
    });

    it('does not change answers already given', async () => {
      const { page, stage } = setup();
      stage.setMocks(SAMPLE_MOCKS);
      const first = await page.fetch(URL_);
      stage.setMocks([]);
      expect(await first.json()).toEqual({ cue: 1 });
    });

    it('builds json, text and base64 bodies and drops bodies for 204', async () => {
      const { page, stage } = setup();
      const cue = (over: object) => mock({ sequence: { pick: 'order', cues: [{ type: 'response', status: 200, ...over }] } });
      stage.setMocks([cue({ text: 'hello', headers: { 'x-a': '1' } })]);
      const text = await page.fetch(URL_);
      expect([await text.text(), text.headers.get('x-a')]).toEqual(['hello', '1']);
      stage.setMocks([cue({ base64: btoa('bin') })]);
      expect(await (await page.fetch(URL_)).text()).toBe('bin');
      stage.setMocks([cue({ json: [1] })]);
      const json = await page.fetch(URL_);
      expect([await json.json(), json.headers.get('content-type')]).toEqual([[1], 'application/json']);
      stage.setMocks([cue({ status: 204, json: 1 })]);
      expect(await (await page.fetch(URL_)).text()).toBe('');
    });

    it('skips mocks with behavior not built yet, and tries the next', async () => {
      const { page, stage, real } = setup();
      const skipped = [
        mock({ id: 'stream', sequence: { pick: 'order', cues: [{ type: 'stream', kind: 'fetch', format: 'sse', steps: [], end: 'close' }] } }),
        mock({ id: 'later', sequence: { pick: 'random', cues: [{ type: 'response', status: 500 }] } }),
      ];
      stage.setMocks([...skipped, mock({ id: 'next', match: {} })]);
      expect((await page.fetch(URL_, { method: 'POST', body: 'x' })).status).toBe(200);
      stage.setMocks(skipped);
      await page.fetch(URL_);
      expect(real).toHaveBeenCalledTimes(1);
    });

    it('matches headers and the page address of the requesting frame', async () => {
      const real = vi.fn<typeof fetch>(async () => new Response('real'));
      const frame = { fetch: real as typeof fetch, location: { href: 'https://shop.test/frame' } };
      const stage = installFetch(frame);
      stage.setMocks([mock({ match: { headers: { 'x-t': { equals: '1' } }, pageUrl: { type: 'exact', value: '/frame' } } })]);
      expect((await frame.fetch(URL_, { headers: { 'X-T': '1' } })).status).toBe(200);
      expect(await (await frame.fetch(URL_)).text()).toBe('real');
      frame.location.href = 'https://shop.test/other';
      expect(await (await frame.fetch(URL_, { headers: { 'x-t': '1' } })).text()).toBe('real');
    });
  });
});
