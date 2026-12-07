import { describe, expect, it } from 'vitest';
import { chunkOf, sseEvent, sseParser, type SseEvent } from './index';

const enc = (s: string) => new TextEncoder().encode(s);
function parse(chunks: (string | Uint8Array)[], seed = ''): { events: SseEvent[]; retry: number[] } {
  const events: SseEvent[] = [];
  const retry: number[] = [];
  const p = sseParser({ event: (e) => events.push(e), retry: (ms) => retry.push(ms) }, seed);
  for (const c of chunks) p.push(typeof c === 'string' ? enc(c) : c);
  return { events, retry };
}

describe('SSE parser (issue 19)', () => {
  it('reads fields, comments, multi-line data, default type', () => {
    const { events } = parse([': hi\nevent: tick\nid: 7\ndata: a\ndata: b\n\ndata:c\n\n']);
    expect(events).toEqual([
      { type: 'tick', data: 'a\nb', lastEventId: '7' },
      { type: 'message', data: 'c', lastEventId: '7' },
    ]);
  });
  it('accepts CRLF, LF and CR, also split between chunks', () => {
    expect(parse(['data: a\r\n\r\ndata: b\r\rdata: c\n\n']).events.map((e) => e.data)).toEqual(['a', 'b', 'c']);
    expect(parse(['data: a\r', '\n\r', '\ndata: b\n', '\n']).events.map((e) => e.data)).toEqual(['a', 'b']);
    expect(parse(['data: a\r', '\n', '\n']).events.map((e) => e.data)).toEqual(['a']);
  });
  it('skips an event without data, drops an unfinished one, ignores a leading BOM', () => {
    expect(parse(['event: x\n\n', 'data: a\n\ndata: b\n']).events.map((e) => e.data)).toEqual(['a']);
    expect(parse(['﻿data: a\n\n']).events).toHaveLength(1);
    expect(parse([new Uint8Array([0xef, 0xbb, 0xbf]), enc('data: a\n\n')]).events).toHaveLength(1);
  });
  it('id is sticky, empty id resets, NUL id is ignored, seed counts', () => {
    const { events } = parse(['id: 1\ndata: a\n\ndata: b\n\nid\ndata: c\n\nid: x\0y\ndata: d\n\n']);
    expect(events.map((e) => e.lastEventId)).toEqual(['1', '1', '', '']);
    expect(parse(['data: a\n\n'], 'S').events[0]!.lastEventId).toBe('S');
  });
  it('an id in a block without data is reported at the blank line, no event', () => {
    const ids: string[] = [];
    const events: SseEvent[] = [];
    const p = sseParser({ event: (e) => events.push(e), id: (v) => ids.push(v) });
    p.push(enc('id: 9\n\nid: 10\n'));
    p.push(enc('\nid\n\ndata: a\n\n'));
    expect(ids).toEqual(['9', '10', '', '']);
    expect(events.map((e) => e.lastEventId)).toEqual(['']);
  });
  it('value: one leading space only; field without colon; unknown fields ignored', () => {
    expect(parse(['data:  a\ndata\nfoo: bar\n\n']).events[0]!.data).toBe(' a\n');
  });
  it('retry takes digits only', () => {
    expect(parse(['retry: 500\nretry: 5x\nretry: -1\ndata: a\n\n']).retry).toEqual([500]);
  });
  it('decodes UTF-8 split across chunks without U+FFFD', () => {
    const bytes = [...enc('data: é€😀\n\n')];
    for (let i = 1; i < bytes.length; i++) {
      const { events } = parse([new Uint8Array(bytes.slice(0, i)), new Uint8Array(bytes.slice(i))]);
      expect(events[0]!.data).toBe('é€😀');
    }
    expect(parse(bytes.map((b) => new Uint8Array([b]))).events[0]!.data).toBe('é€😀');
  });
  it('reads what the framing writes', () => {
    const { events } = parse([enc(sseEvent({ text: 'a\nb', event: 'e', id: '3', retry: 9 })), chunkOf({ do: 'send', text: 'z' }, 'sse')]);
    expect(events).toEqual([
      { type: 'e', data: 'a\nb', lastEventId: '3' },
      { type: 'message', data: 'z', lastEventId: '3' },
    ]);
  });
});
