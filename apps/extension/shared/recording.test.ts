import { describe, expect, it, vi } from 'vitest';
import { readRecording } from '@stubstage/core/har';
import { recordTab, type RecordApi, type RecordSender } from './recording';

// Issue 22b: the panel side of a recording (start, receive, stop). The UI is 22c.
const ID = 'ext-id';
const BASE = 'chrome-extension://ext-id/';
const TAB = 7;
const page = (over: Partial<RecordSender> = {}): RecordSender => ({ id: ID, url: 'https://shop.test/', tab: { id: TAB }, frameId: 0, documentId: 'doc-1', ...over });
/** A call as it arrives (messages are JSON: a key set to undefined is not there). */
const call = (url: string, over: object = {}) => JSON.parse(JSON.stringify({ kind: 'fetch', method: 'GET', url, start: 1000, status: 200, headers: [['content-type', 'application/json']], requestHeaderNames: [], body: { text: '{"a":1}' }, ...over }));

function fake() {
  let listener: Parameters<RecordApi['onMessage']['addListener']>[0] | undefined;
  const sent: [number, unknown][] = [];
  const api: RecordApi = {
    id: ID,
    base: BASE,
    sendToTab: async (tabId, message) => void sent.push([tabId, message]),
    onMessage: { addListener: (fn) => void (listener = fn), removeListener: (fn) => void (listener === fn && (listener = undefined)) },
  };
  /** A message as the browser hands it to the panel, and the answer the panel gave. */
  const deliver = (message: unknown, sender = page()) => {
    let answer: unknown = 'none';
    listener?.(message, sender, (a) => void (answer = a));
    return answer;
  };
  return { api, sent, deliver, listening: () => listener !== undefined };
}

describe('recordTab', () => {
  it('starts and stops the tab, answers its frames, and keeps calls by document and id', () => {
    const { api, sent, deliver, listening } = fake();
    const changed = vi.fn();
    const rec = recordTab(api, TAB, changed);
    expect(sent).toEqual([[TAB, { type: 'record', on: true }]]);
    // A frame that loads (also after a reload) asks, and is told to record.
    expect(deliver({ type: 'recordAsk' })).toEqual({ on: true });
    expect(
      deliver({
        type: 'recorded',
        items: [
          { op: 'call', id: 1, call: call('https://shop.test/api/a') },
          { op: 'call', id: 2, call: call('https://shop.test/sse', { body: undefined, headers: [['content-type', 'text/event-stream']], stream: { start: 1010, parts: [], end: 'never' } }) },
          { op: 'part', id: 2, part: { at: 1020, text: 'data: 1\n\n' } },
        ],
      }),
    ).toEqual({ on: true });
    // The same ids from another document (a reload or a frame) are other calls.
    deliver({ type: 'recorded', items: [{ op: 'call', id: 1, call: call('https://shop.test/api/b') }, { op: 'part', id: 2, part: { at: 1, text: 'x' } }] }, page({ documentId: 'doc-2' }));
    deliver({ type: 'recorded', items: [{ op: 'part', id: 2, part: { at: 1050, text: 'data: 2\n\n' } }, { op: 'end', id: 2, end: 'close', endAt: 1060 }, { op: 'part', id: 2, part: { at: 1070, text: 'late' } }] });
    expect(changed).toHaveBeenCalledTimes(3);
    const calls = rec.calls();
    expect(calls.map((c) => c.url)).toEqual(['https://shop.test/api/a', 'https://shop.test/sse', 'https://shop.test/api/b']);
    expect(calls[1]!.stream).toEqual({ start: 1010, parts: [{ at: 1020, text: 'data: 1\n\n' }, { at: 1050, text: 'data: 2\n\n' }], end: 'close', endAt: 1060 });
    const done = rec.stop();
    expect(sent.at(-1)).toEqual([TAB, { type: 'record', on: false }]);
    expect([listening(), rec.recording, done.length]).toEqual([false, false, 3]);
    // After stop, nothing is heard and frames are not told to record.
    expect(deliver({ type: 'recordAsk' })).toBe('none');
    const read = readRecording(done);
    expect(read.ok && read.file.groups.map((g) => `${g.method} ${g.path}`)).toEqual(['GET /api/a', 'GET /sse', 'GET /api/b']);
  });

  it('hears only content scripts of its own tab, and only exact shapes', () => {
    const { api, deliver } = fake();
    const rec = recordTab(api, TAB);
    const item = { op: 'call', id: 1, call: call('https://shop.test/x') };
    const senders = [page({ id: 'other' }), page({ tab: { id: 8 } }), page({ tab: undefined }), page({ url: `${BASE}sidepanel.html` }), page({ url: undefined })];
    for (const s of senders) {
      expect(deliver({ type: 'recordAsk' }, s)).toBe('none');
      deliver({ type: 'recorded', items: [item] }, s);
    }
    for (const m of [null, [], { type: 'recorded', items: item }, { type: 'recorded', items: [item], x: 1 }, { type: 'recordAsk', x: 1 }]) expect(deliver(m)).toBe('none');
    deliver({ type: 'recorded', items: [{ ...item, call: { ...item.call, requestHeaderNames: ['x-api-key'] } }, { op: 'part', id: 1, part: { at: 1, text: 'x' } }] });
    expect(rec.calls()).toEqual([]);
  });

  it('discard drops everything; open streams say never; calls() is a copy', () => {
    const { api, deliver } = fake();
    const rec = recordTab(api, TAB);
    deliver({ type: 'recorded', items: [{ op: 'call', id: 1, call: call('wss://shop.test/ws', { kind: 'websocket', status: 101, body: undefined, headers: [], stream: { start: 5, parts: [], end: 'never' } }) }] });
    const copy = rec.calls();
    copy[0]!.url = 'changed';
    expect(rec.calls()[0]!.stream!.end).toBe('never');
    expect(rec.calls()[0]!.url).toBe('wss://shop.test/ws');
    rec.discard();
    expect(rec.calls()).toEqual([]);
  });
});
