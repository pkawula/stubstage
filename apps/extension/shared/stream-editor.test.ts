import { describe, expect, it } from 'vitest';
import { exportText, loadMockFile, type MockFile } from '@stubstage/core/format';
import { FULL } from '../../../packages/core/src/share.fixture';
import { cuesOf, describe as words, getIn, loaderErrors, retypeCue, saveErrors, setIn, startMock, type J } from './editor';
import { atTimes, canonStreams, matchModeOf, newStep, newStreamCue, stepTypes, switchKind, totalMs, withMatchMode, withSendData } from './stream-editor';
import { applyPaste, readRecording } from './paste';

const filled = (): J => setIn(startMock('stream', 'n1'), ['match', 'url', 'value'], '/api/x') as J;

describe('gh-21 AC-1: Stream an answer', () => {
  it('starts as a fetch SSE cue with one send and end close, valid once the address is filled', () => {
    expect(cuesOf(startMock('stream', 'a'))).toEqual([{ type: 'stream', kind: 'fetch', format: 'sse', steps: [{ do: 'send', text: '' }], end: 'close' }]);
    expect(saveErrors(filled(), [], 'n1')).toEqual([]);
  });
  it('the cue type Stream keeps what every cue has', () => {
    const cue = retypeCue({ type: 'response', status: 200, delay: 5, repeat: 2 }, 'stream');
    expect(cue).toMatchObject({ type: 'stream', delay: 5, repeat: 2, kind: 'fetch' });
    expect(Object.keys(cue)).toEqual(['repeat', 'delay', 'type', 'kind', 'format', 'steps', 'end']);
  });
});

describe('gh-21 AC-3: the time column', () => {
  it('is the sum of the waits before each step', () => {
    const steps = [{ do: 'send', text: 'a' }, { do: 'wait', ms: 120 }, { do: 'send', text: 'b' }, { do: 'wait', ms: 180 }, { do: 'error' }];
    expect(atTimes(steps)).toEqual([0, 0, 120, 120, 300]);
    expect(totalMs(steps)).toBe(300);
  });
  it('ignores a wait that is not a number', () => {
    expect(atTimes([{ do: 'wait', ms: 'x' }, { do: 'send' }])).toEqual([0, 0]);
  });
  it('step types depend on the kind, and always include the one the step has', () => {
    expect(stepTypes('fetch').map(([t]) => t)).toEqual(['send', 'wait', 'error']);
    expect(stepTypes('websocket').map(([t]) => t)).toContain('receive');
    expect(stepTypes('eventsource').map(([t]) => t)).toContain('reconnect');
    expect(stepTypes('fetch', 'receive').map(([t]) => t)).toContain('receive');
  });
  it('text and base64 convert both ways', () => {
    const b = withSendData({ do: 'send', text: 'héllo', event: 'e' }, 'base64');
    expect(b).toEqual({ do: 'send', base64: 'aMOpbGxv', event: 'e' });
    expect(withSendData(b, 'text')).toEqual({ do: 'send', text: 'héllo', event: 'e' });
    expect(withSendData({ do: 'send', base64: '/w==' }, 'text')).toEqual({ do: 'send', text: '' });
  });
  it('a receive match moves its pattern between modes and keeps the others', () => {
    expect(matchModeOf({ contains: 'a' })).toBe('contains');
    expect(withMatchMode({ contains: 'a', regex: 'b' }, 'equals')).toEqual({ equals: 'a', regex: 'b' });
  });
});

describe('gh-21 AC-4: switching kind', () => {
  const fetchCue = (): J => ({ type: 'stream', kind: 'fetch', status: 201, headers: { a: 'b' }, format: 'ndjson', steps: [{ do: 'send', text: 'x' }, { do: 'reconnect' }], end: 'never' });
  it('drops what no longer applies, keeps the steps', () => {
    const ws = switchKind({ ...fetchCue(), delay: 3 }, 'websocket');
    expect(ws).toEqual({ delay: 3, type: 'stream', kind: 'websocket', steps: fetchCue().steps, end: 'never' });
    expect(switchKind(fetchCue(), 'eventsource')).not.toHaveProperty('status');
  });
  it('real goes when leaving websocket; format sse comes when switching to fetch', () => {
    const back = switchKind({ type: 'stream', kind: 'websocket', real: true, steps: [], end: 'close' }, 'fetch');
    expect(back).toEqual({ type: 'stream', kind: 'fetch', format: 'sse', steps: [], end: 'close' });
    expect(switchKind({ type: 'stream', kind: 'websocket', real: true, steps: [], end: 'close' }, 'eventsource')).not.toHaveProperty('real');
    expect(switchKind(fetchCue(), 'fetch')).toEqual(fetchCue());
  });
  it('a step that does not fit the new kind gets the loader error on save', () => {
    const mock = setIn(filled(), ['sequence', 'cues', 0], { type: 'stream', kind: 'websocket', steps: [{ do: 'receive', match: { equals: 'a' } }], end: 'close' }) as J;
    expect(loaderErrors(mock, [])).toEqual([]);
    const bad = setIn(mock, ['sequence', 'cues', 0], switchKind(getIn(mock, ['sequence', 'cues', 0]) as J, 'fetch')) as J;
    expect(loaderErrors(bad, []).map((e) => e.message)).toEqual(['real and receive apply only to kind websocket']);
  });
});

describe('gh-21 AC-5: round trip', () => {
  const file = (FULL() as { mocks: unknown[] });
  const loaded = loadMockFile(file);
  const streams = (loaded.ok ? (loaded.file.mocks as unknown as J[]) : []).flatMap((m) => cuesOf(m).filter((c) => c.type === 'stream'));
  it('the fixture has all three kinds', () => {
    expect(streams.map((c) => c.kind)).toEqual(['fetch', 'eventsource', 'websocket']);
  });
  it('the exported file goes through the form edits and back byte-equal in field order', () => {
    const f = loaded.ok ? (loaded.file as MockFile) : undefined;
    const text = exportText(f!)!;
    const exported = JSON.parse(text) as { mocks: J[] };
    const m = exported.mocks.find((x) => cuesOf(x).some((c) => c.type === 'stream'))!;
    // an edit the form makes and undoes
    let edited = m;
    cuesOf(m).forEach((c, i) => {
      if (c.type !== 'stream') return;
      edited = setIn(edited, ['sequence', 'cues', i, 'end'], 'error') as J;
      edited = setIn(edited, ['sequence', 'cues', i, 'end'], c.end) as J;
      edited = setIn(edited, ['sequence', 'cues', i, 'steps'], (c.steps as J[]).map((s) => ({ ...s }))) as J;
    });
    expect(JSON.stringify(edited)).toBe(JSON.stringify(m));
    expect(loaderErrors(edited, f!.scenes)).toEqual([]);
  });
  it('a cue built in the form equals the JSON typed for it, in field order', () => {
    let cue = newStreamCue({ delay: 5 });
    cue = switchKind(cue, 'websocket');
    cue = { ...cue, real: true };
    cue = (canonStreams({ sequence: { cues: [cue] } }).sequence as { cues: J[] }).cues[0]!;
    cue = { ...cue, steps: [newStep('send'), newStep('wait'), { do: 'receive', match: { regex: 'a+' }, reply: { text: 'r' } }, { do: 'close', code: 4001 }] };
    const typed = { delay: 5, type: 'stream', kind: 'websocket', real: true, steps: [{ do: 'send', text: '' }, { do: 'wait', ms: 100 }, { do: 'receive', match: { regex: 'a+' }, reply: { text: 'r' } }, { do: 'close', code: 4001 }], end: 'close' };
    expect(JSON.stringify(cue)).toBe(JSON.stringify(typed));
  });
});

describe('gh-21 AC-6: step errors reach the form', () => {
  const mockWith = (steps: unknown[], extra: object = {}): J => setIn(filled(), ['sequence', 'cues', 0], { type: 'stream', kind: 'websocket', steps, end: 'close', ...extra }) as J;
  it.each([
    [[{ do: 'send' }], 'sequence.cues.0.steps.0', 'Use exactly one of text, base64'],
    [[{ do: 'send', text: 'a', base64: 'AA==' }], 'sequence.cues.0.steps.0', 'Use exactly one of text, base64'],
    [[{ do: 'wait', ms: -1 }], 'sequence.cues.0.steps.0.ms', undefined],
    [[{ do: 'receive', match: {} }], 'sequence.cues.0.steps.0.match', 'Needs at least one of equals, contains, regex'],
    [[{ do: 'receive', match: { regex: '(' } }], 'sequence.cues.0.steps.0.match.regex', undefined],
  ])('%j', (steps, path, message) => {
    const errors = saveErrors(mockWith(steps), [], 'n1');
    const hit = errors.find((e) => e.path === path);
    expect(hit, JSON.stringify(errors)).toBeDefined();
    if (message) expect(hit!.message).toBe(message);
  });
  it('the summary names the step', () => {
    expect(words('sequence.cues.0.steps.1.match.regex')).toBe('Cue 1, step 2 match regex');
    expect(words('sequence.cues.2.steps.0')).toBe('Cue 3, step 1');
  });
});

describe('gh-21 AC-8: paste', () => {
  const sse = 'event: token\ndata: {"token":"Hel"}\nid: 7\n\n: comment\nevent: token\nretry: 500\ndata: lo\ndata: there\n\n';
  it('(a) SSE text gives send steps, drops comments, sets the format of a fetch cue', () => {
    const r = readRecording(sse, 'fetch');
    expect(r).toMatchObject({ ok: true, how: 'sse', messages: 2, format: 'sse' });
    expect(r.ok && r.steps).toEqual([
      { do: 'send', text: '{"token":"Hel"}', event: 'token', id: '7' },
      { do: 'send', text: 'lo\nthere', event: 'token', retry: 500 },
    ]);
    const cue = applyPaste({ type: 'stream', kind: 'fetch', format: 'plain', steps: [], end: 'close' }, r.ok ? r : (undefined as never));
    expect(cue.format).toBe('sse');
  });
  it('SSE for a websocket keeps only the text', () => {
    const r = readRecording(sse, 'websocket');
    expect(r.ok && r.steps).toEqual([{ do: 'send', text: '{"token":"Hel"}' }, { do: 'send', text: 'lo\nthere' }]);
  });
  it('(b) lines: ndjson when each is JSON, else plain; blank lines skipped', () => {
    const a = readRecording('{"a":1}\n\n{"b":2}\r\n', 'fetch');
    expect(a).toMatchObject({ ok: true, how: 'lines', format: 'ndjson', steps: [{ do: 'send', text: '{"a":1}' }, { do: 'send', text: '{"b":2}' }] });
    const b = readRecording('hello\n{"b":2}', 'fetch');
    expect(b).toMatchObject({ ok: true, format: 'plain' });
    expect(readRecording('{"token":"x"}', 'fetch')).toMatchObject({ ok: true, format: 'ndjson' });
  });
  it('(c) a HAR entry or its message list: server messages send, page messages receive, gaps become waits', () => {
    const msgs = [
      { type: 'send', time: 100, opcode: 1, data: '{"type":"hello"}' },
      { type: 'receive', time: 100.0004, opcode: 1, data: 'welcome' },
      { type: 'receive', time: 100.5, opcode: 2, data: 'AAEC' },
      { type: 'receive', time: 100.5014, opcode: 9, data: 'ping' },
    ];
    const want = [{ do: 'receive', match: { equals: '{"type":"hello"}' } }, { do: 'send', text: 'welcome' }, { do: 'wait', ms: 500 }, { do: 'send', base64: 'AAEC' }];
    const entry = readRecording(JSON.stringify({ request: { method: 'GET' }, _webSocketMessages: msgs }), 'websocket');
    expect(entry).toMatchObject({ ok: true, how: 'har', messages: 3 });
    expect(entry.ok && entry.steps).toEqual(want);
    const list = readRecording(JSON.stringify(msgs), 'websocket');
    expect(list.ok && list.steps).toEqual(want);
    expect(entry.ok && 'format' in entry && entry.format).toBeFalsy();
  });
  it('a HAR entry with no WebSocket messages, and empty text, change nothing', () => {
    expect(readRecording('{\n  "request": { "method": "GET" },\n  "response": { "status": 200 }\n}', 'websocket')).toMatchObject({ ok: false, reason: expect.stringContaining('no WebSocket messages') });
    expect(readRecording('{"request":{},"_webSocketMessages":[]}', 'websocket').ok).toBe(false);
    expect(readRecording('  \n ', 'fetch').ok).toBe(false);
  });
});
