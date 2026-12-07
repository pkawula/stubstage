import { expect } from './fixtures';
import { cue, mock, open, test } from './rig';

// Issue 19 in a real browser: a mocked EventSource plays scripted events; an unmatched one is the browser's own (AC-3, AC-13, AC-15).
interface Seen { type: string; data?: string; id?: string; origin?: string; state: number; at: number }

/** Opens an EventSource in the page and records its events for `ms`. */
const watch = (page: import('@playwright/test').Page, url: string, ms: number, types: string[] = ['open', 'message', 'error', 'tick']) =>
  page.evaluate(
    async ([u, ms, types]) => {
      const es = new EventSource(u);
      const t0 = performance.now();
      const seen: Seen[] = [];
      for (const type of types)
        es.addEventListener(type, (e) => seen.push({ type: e.type, ...(e instanceof MessageEvent ? { data: e.data, id: e.lastEventId, origin: e.origin } : {}), state: es.readyState, at: performance.now() - t0 }));
      await new Promise((r) => setTimeout(r, ms));
      const state = es.readyState;
      es.close();
      return { seen, state, closed: es.readyState, shape: [Object.prototype.toString.call(es), es instanceof EventTarget, EventSource.CLOSED, es.url] };
    },
    [url, ms, types] as const,
  );

test('AC-3: scripted events arrive in order, a named event 100 ms later', async ({ context, worker, rig }) => {
  const steps = [{ do: 'send', text: 'a' }, { do: 'wait', ms: 100 }, { do: 'send', text: 'b', event: 'tick', id: '7' }];
  const page = await open(context, worker, rig, [mock('s', '/api/events', cue({ type: 'stream', kind: 'eventsource', steps, end: 'never' }))]);
  const out = await watch(page, `${rig.url}/api/events`, 400);
  expect(out.seen.map((e) => [e.type, e.data ?? null, e.id ?? null, e.origin ?? null, e.state])).toEqual([
    ['open', null, null, null, 1],
    ['message', 'a', '', rig.url, 1],
    ['tick', 'b', '7', rig.url, 1],
  ]);
  expect(out.seen[2]!.at - out.seen[1]!.at).toBeGreaterThanOrEqual(90);
  expect([out.state, out.closed, out.shape]).toEqual([1, 2, ['[object EventSource]', true, 2, `${rig.url}/api/events`]]);
  expect(rig.hits).toEqual([]);
});

test('AC-13: an unmatched EventSource is the real one: events, reconnect with Last-Event-ID, close', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [mock('s', '/api/other', cue({ type: 'stream', kind: 'eventsource', steps: [], end: 'never' }))]);
  const out = await watch(page, `${rig.url}/api/sse`, 700);
  const msgs = out.seen.filter((e) => e.type === 'message');
  expect(out.seen[0]!.type).toBe('open');
  expect(msgs.slice(0, 2).map((e) => [e.data, e.id])).toEqual([['real first', '1'], ['real 1', '2']]);
  expect(rig.hits.map((h) => h.path)).toContain('/api/sse');
  expect(rig.hits.find((h) => h.headers['last-event-id'] === '1')).toBeTruthy();
  expect(out.closed).toBe(2);
});

test('AC-15: the log shows an eventsource entry (mocked and real)', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [mock('s', '/api/events', cue({ type: 'stream', kind: 'eventsource', steps: [{ do: 'send', text: 'a' }], end: 'never' }))]);
  await watch(page, `${rig.url}/api/events`, 100);
  await watch(page, `${rig.url}/api/sse`, 50);
  const tab = await worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))!.id!, rig.url + '/');
  const read = () => worker.evaluate(async (k) => ((await chrome.storage.session.get(k))[k] as { entries: { kind: string; method: string; who: string; mockId?: string; cue?: number; cueType?: string }[] } | undefined)?.entries ?? [], `stubstage:log:${tab}`);
  await expect.poll(async () => (await read()).length).toBeGreaterThanOrEqual(2);
  const entries = (await read()).slice(0, 2);
  expect(entries.map((e) => [e.kind, e.method, e.who, e.mockId ?? null, e.cue ?? null, e.cueType ?? null])).toEqual([
    ['eventsource', 'GET', 'mock', 's', 1, 'stream'],
    ['eventsource', 'GET', 'real', null, null, null],
  ]);
});
