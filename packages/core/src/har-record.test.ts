import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as v from 'valibot';
import { MockFileSchema } from './format-entry';
import { chunkOf, sseParser, type SendStep, type SseEvent } from './stream';
import { websocketReasons } from './match';
import { MAX_RECORD_BODY, MAX_STREAM_BYTES, MAX_STREAM_STEPS, REMOVED, canMerge, harCues, harToMockFile, readHar, readRecording, type HarFile, type HarGroup, type RecordedCall } from './har';

type Rec = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const visible = (x: unknown) => JSON.stringify(x, (k, val: unknown) => (k === 'restore' ? undefined : val));
let n = 0;
const newId = () => `id${++n}`;
const JWT = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiI3In0.ZmFrZS1zaWduYXR1cmU';
const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const binOf = (u: Uint8Array) => {
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return s;
};
const b64Big = (s: string) => btoa(binOf(new TextEncoder().encode(s)));
const T0 = Date.UTC(2026, 11, 1, 10, 0, 0);

const call = (c: Partial<RecordedCall> = {}): RecordedCall => ({
  kind: 'fetch',
  method: 'GET',
  url: 'https://a.test/x',
  start: T0,
  status: 200,
  headers: [['content-type', 'application/json']],
  requestHeaderNames: [],
  body: { text: '1' },
  ...c,
});
const read = (calls: RecordedCall[]): HarFile => {
  const r = readRecording(calls);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.file;
};
const one = (c: Partial<RecordedCall>): HarGroup => read([call(c)]).groups[0]!;
const cueOf = (c: Partial<RecordedCall>, keep?: string[]): Rec => {
  const g = one(c);
  return harCues(g, { keep: keep ?? [] })[0];
};
const asMock = (g: HarGroup, file: HarFile) => harToMockFile(file, [g.id], { newId });

describe('AC-1 recorded calls read like HAR entries', () => {
  // The same traffic as a HAR file and as recorded calls.
  const traffic = [
    { method: 'POST', url: `https://a.test/api/${JWT}/login?x=1`, at: 2, status: 200, mime: 'application/json', text: JSON.stringify({ user: { accessToken: 'tok_abc123' }, ok: true }), headers: [['Content-Type', 'application/json'], ['Set-Cookie', 'sid=abc123'], ['X-Trace', 'ok'], ['Content-Length', '9']] as [string, string][], req: [['Cookie', 'c=1'], ['Authorization', 'Bearer x']] as [string, string][] },
    { method: 'get', url: 'https://a.test/api/orders', at: 1, status: 200, mime: 'text/plain', text: `hi ${JWT}`, headers: [['Content-Type', 'text/plain']] as [string, string][], req: [] as [string, string][] },
    { method: 'GET', url: 'https://b.test/api/orders#f', at: 3, status: 503, mime: 'text/plain', text: 'down', headers: [['content-type', 'text/plain']] as [string, string][], req: [] as [string, string][] },
    { method: 'GET', url: 'https://a.test/api/orders', at: 4, status: 304, mime: '', text: '', headers: [] as [string, string][], req: [] as [string, string][] },
    { method: 'GET', url: 'https://a.test/api/ping', at: 5, status: 0, mime: '', text: '', headers: [] as [string, string][], req: [] as [string, string][] },
  ];
  const harText = JSON.stringify({
    log: {
      creator: { name: 'T', version: '1' },
      entries: traffic.map((t) => ({
        startedDateTime: new Date(T0 + t.at * 1000).toISOString(),
        request: { method: t.method, url: t.url, headers: t.req.map(([name, value]) => ({ name, value })), cookies: [] },
        response: { status: t.status, statusText: '', headers: t.headers.map(([name, value]) => ({ name, value })), cookies: [], content: { size: t.text.length, mimeType: t.mime, text: t.text } },
      })),
    },
  });
  const calls: RecordedCall[] = traffic.map((t) => ({
    kind: 'fetch',
    method: t.method,
    url: t.url,
    start: T0 + t.at * 1000,
    status: t.status,
    headers: t.headers,
    requestHeaderNames: t.req.map(([name]) => name),
    body: { text: t.text },
  }));

  it('an equivalent HAR entry and recorded call give equal groups', () => {
    const fromHar = readHar(harText);
    if (!fromHar.ok) throw new Error('har');
    const file = read(calls);
    expect(file.groups).toEqual(fromHar.file.groups);
    expect(file.dropped).toBe(1);
    expect(file.entries).toBe(5);
    expect(file.groups.map((g) => g.id)).toEqual(['GET /api/orders', 'POST /api/:jwt/login', 'GET /api/ping']);
  });

  it('removes secrets with the HAR rules; request header values are never needed', () => {
    const file = read(calls);
    for (const s of ['abc123', JWT, 'tok_abc123']) expect(visible(file)).not.toContain(s);
    const login = file.groups.find((g) => g.method === 'POST')!;
    expect(login.removed.map((r) => `${r.name} @ ${r.where}`)).toEqual(['JWT @ request path', 'cookie @ request header', 'authorization @ request header', 'set-cookie @ response header', 'accessToken @ response body at user.accessToken']);
    expect(login.calls[0]!.headers).toEqual({ 'content-type': 'application/json', 'x-trace': 'ok' });
  });

  it('status 0 is a failed call; 1xx and 304 are dropped', () => {
    const file = read(calls);
    expect(harCues(file.groups.find((g) => g.path === '/api/ping')!)).toEqual([{ type: 'fault', kind: 'network-error' }]);
    expect(file.groups[0]!.dropped).toBe(1);
  });

  it('a body the page cannot read is "body not in file"; no calls is the usual empty error', () => {
    expect(one({ body: undefined, bodyMissing: true }).calls[0]).toMatchObject({ bodyMissing: true });
    expect(one({ body: undefined }).calls[0]).toMatchObject({ bodyMissing: false });
    expect(one({ body: { base64: b64('\u0000ÿ') }, headers: [['content-type', 'image/png']] }).calls[0]!.body).toEqual({ base64: b64('\u0000ÿ') });
    expect(readRecording([]).ok).toBe(false);
  });

  it('odd input is skipped, never thrown', () => {
    const file = read([call(), { ...call(), url: 'javascript:1' }, { ...call(), method: '' }, null as unknown as RecordedCall, { ...call(), stream: { start: 'x', parts: 'y' } as unknown as RecordedCall['stream'] }]);
    expect(file.skipped).toBe(3);
    expect(file.groups[0]!.calls).toHaveLength(2);
  });
});

describe('AC-2 body cap', () => {
  it('keeps the first 1 MB, flags cut with the original size, still removes secrets', () => {
    const text = `${JWT} ${'a'.repeat(MAX_RECORD_BODY)}`;
    const c = one({ headers: [['content-type', 'text/plain']], body: { text } }).calls[0]!;
    expect(c.cut).toEqual({ size: text.length });
    expect(new TextEncoder().encode((c.body as Rec).text).length).toBeLessThanOrEqual(MAX_RECORD_BODY);
    expect(visible(c)).not.toContain(JWT);
  });

  it('cuts at a character boundary', () => {
    const text = 'é'.repeat(MAX_RECORD_BODY);
    const kept = (one({ headers: [['content-type', 'text/plain']], body: { text } }).calls[0]!.body as Rec).text as string;
    expect(kept).toBe('é'.repeat(MAX_RECORD_BODY / 2));
  });

  it('a cut JSON body is kept as text with secret keys removed, and can be kept', () => {
    const text = `{"user":{"token":"abc123","n":1},"api_key":"k-999","session":{"a":"s-1"},"ok":true,"secret":"","list":[${'1,'.repeat(MAX_RECORD_BODY)}1]}`;
    const g = one({ body: { text } });
    const c = g.calls[0]!;
    expect(c.body).toHaveProperty('text');
    expect(c.cut).toEqual({ size: text.length });
    for (const s of ['abc123', 'k-999', 's-1']) expect(visible(c)).not.toContain(s);
    expect((c.body as Rec).text.startsWith(`{"user":{"token":"${REMOVED}","n":1},"api_key":"${REMOVED}","session":"${REMOVED}","ok":true,"secret":""`)).toBe(true);
    expect(g.removed.map((r) => r.id)).toEqual(['response body: token, api_key, session']);
    const kept = harCues(g, { keep: [g.removed[0]!.id] })[0] as Rec;
    expect(kept.text).toContain('abc123');
  });

  it('keeping one item of a cut body or a stream step never brings back another', () => {
    const text = `{"token":"abc123","note":"${JWT}","pad":"${'z'.repeat(MAX_RECORD_BODY)}`;
    const g = one({ body: { text } });
    const ids = g.removed.map((r) => r.id);
    expect(ids).toEqual(['response body: token', 'response body: JWT']);
    expect(visible(harCues(g, { keep: [ids[0]!] }))).not.toMatch(/abc123|eyJhbGci/);
    expect(visible(harCues(g, { keep: [ids[1]!] }))).not.toMatch(/abc123|eyJhbGci/);
    expect(visible(harCues(g, { keep: ids }))).toMatch(/abc123[\s\S]*eyJhbGci/);
    const s = one({ headers: [['content-type', 'text/event-stream']], body: undefined, stream: { start: T0, parts: [{ at: T0, text: `data: {"token":"abc123","n":"${JWT}"}\n\n` }], end: 'close' } });
    const sids = s.removed.map((r) => r.id);
    expect(sids).toHaveLength(2);
    expect(visible(harCues(s, { keep: [sids[0]!] }))).not.toMatch(/abc123|eyJhbGci/);
    expect(visible(harCues(s, { keep: sids }))).toMatch(/abc123/);
  });

  it('a cut JSON body that happens to parse is still text', () => {
    expect(one({ body: { text: '123' }, cut: true, size: 9999 }).calls[0]).toMatchObject({ body: { text: '123' }, cut: { size: 9999 } });
  });

  it('a secret value cut in the middle is removed', () => {
    const text = `${'x'.repeat(MAX_RECORD_BODY - 12)}{"token":"abc123abc123abc123"}`;
    const c = one({ headers: [['content-type', 'text/plain']], body: { text } }).calls[0]!;
    expect((c.body as Rec).text.endsWith(`{"token":"${REMOVED}"`)).toBe(true);
  });

  it('cuts base64 bodies by bytes; small bodies are not flagged', () => {
    const big = new Uint8Array(MAX_RECORD_BODY + 5).fill(255);
    let bin = '';
    for (let i = 0; i < big.length; i += 0x8000) bin += String.fromCharCode(...big.subarray(i, i + 0x8000));
    const c = one({ headers: [['content-type', 'image/png']], body: { base64: btoa(bin) } }).calls[0]!;
    expect(atob((c.body as Rec).base64).length).toBe(MAX_RECORD_BODY);
    expect(c.cut).toEqual({ size: MAX_RECORD_BODY + 5 });
    expect(one({}).calls[0]!.cut).toBeUndefined();
    expect(one({ cut: true }).calls[0]!.cut).toEqual({});
  });

  it('a cut base64 body is cleaned whatever character the cut splits (2- and 3-byte text, every shift)', () => {
    for (const ch of ['é', '中'])
      for (let shift = 0; shift < 3; shift++) {
        const text = `${'b'.repeat(shift)}{"token":"SECRET1","n":"${JWT}","pad":"${ch.repeat(MAX_RECORD_BODY / 2)}"}`;
        const g = one({ body: { base64: b64Big(text) } });
        const c = g.calls[0]!;
        const kept = atob((c.body as Rec).base64);
        expect(kept, `${ch} ${shift}`).not.toMatch(/SECRET1|eyJhbGci/);
        expect(g.removed.map((r) => r.id)).toEqual(['response body: token', 'response body: JWT']);
        // The split character at the end is kept as received.
        // Backed off to a character boundary: the kept bytes are whole UTF-8.
        expect(new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(kept, (x) => x.charCodeAt(0)))).toMatch(new RegExp(`${ch}$`));
      }
    // Cut before it got here (by the page), ending inside a character: still cleaned, split bytes kept as received.
    const pageCut = new TextEncoder().encode(`{"token":"SECRET1","pad":"中`).slice(0, -1);
    const c = one({ body: { base64: btoa(binOf(pageCut)) }, cut: true, size: 999 }).calls[0]!;
    const kept = atob((c.body as Rec).base64);
    expect(kept).not.toContain('SECRET1');
    expect(kept.slice(-2)).toBe(binOf(pageCut).slice(-2));
  });

  it('a cut text body ending inside a JWT before its signature still removes it', () => {
    for (const cutAt of [5, 20, 37, 45]) {
      const text = `${'x'.repeat(MAX_RECORD_BODY - cutAt)}${JWT}${'z'.repeat(100)}`;
      const c = one({ headers: [['content-type', 'text/plain']], body: { text } }).calls[0]!;
      expect((c.body as Rec).text.endsWith(REMOVED), String(cutAt)).toBe(true);
      expect((c.body as Rec).text).not.toContain('eyJhbGci');
    }
  });
});

describe('AC-3 streams become stream cues', () => {
  const sse = (parts: { at: number; text: string }[], end: 'close' | 'error' | 'never' = 'close', endAt?: number): Partial<RecordedCall> => ({
    headers: [['content-type', 'text/event-stream; charset=utf-8']],
    body: undefined,
    stream: { start: T0 + 50, parts: parts.map((p) => ({ at: T0 + 50 + p.at, text: p.text })), end, ...(endAt !== undefined ? { endAt: T0 + 50 + endAt } : {}) },
  });
  const valid = (g: HarGroup, file: HarFile) => {
    const out = asMock(g, file);
    expect(v.safeParse(MockFileSchema, out).success).toBe(true);
    expect(websocketReasons(out.mocks[0]!)).toEqual([]);
    return out.mocks[0]!;
  };

  it('a fetch SSE stream: send steps in order with measured gaps from response start', () => {
    const file = read([call(sse([{ at: 120.4, text: 'data: a\n\n' }, { at: 150.2, text: 'data: b\n\n' }, { at: 150.4, text: 'data: c\n\n' }], 'close', 200))]);
    const g = file.groups[0]!;
    expect(g.calls[0]!.stream?.steps.length).toBe(6);
    const m = valid(g, file);
    expect(m.sequence!.cues[0]).toEqual({
      type: 'stream',
      kind: 'fetch',
      format: 'sse',
      status: 200,
      headers: { 'content-type': 'text/event-stream; charset=utf-8' },
      steps: [
        { do: 'wait', ms: 120 },
        { do: 'send', text: 'a' },
        { do: 'wait', ms: 30 },
        { do: 'send', text: 'b' },
        { do: 'send', text: 'c' },
        { do: 'wait', ms: 50 },
      ],
      end: 'close',
    });
  });

  it('recorded SSE -> mock -> stream playback gives the same events as the wire (step text is the event data)', () => {
    const played = (wire: string[]) => {
      const file = read([call(sse(wire.map((text, i) => ({ at: i + 1, text }))))]);
      const cue = valid(file.groups[0]!, file).sequence!.cues[0] as Rec;
      return (cue.steps as Rec[]).filter((x) => x.do === 'send').map((x) => new TextDecoder().decode(chunkOf(x as SendStep, cue.format)));
    };
    const events = (text: string) => {
      const out: (SseEvent & { retry?: number })[] = [];
      const p = sseParser({ event: (e) => out.push(e), retry: (ms) => out.push({ type: 'retry', data: String(ms), lastEventId: '' }) });
      p.push(new TextEncoder().encode(text));
      return out;
    };
    // Canonical frames come back byte for byte, event by event (the prod bug played `data: data: {...}` here).
    const wire = ['data: {"delta":"Hello "}\n\n', 'data: {"delta":"world"}\n\n', 'event: done\nid: 7\nretry: 2000\ndata: line 1\ndata: line 2\n\n', 'data: \n\n'];
    expect(played(wire)).toEqual(wire);
    // Chunks split anywhere, comments, CRLF, `data:` without a space, an event with no data: the same events play.
    const odd = ': ping\r\n\r\nid: 1\n\ndata:x\r\nevent: message\r\n\r\ndata: {"a":\n\n';
    const split = [odd.slice(0, 5), odd.slice(5, 20), odd.slice(20)];
    expect(events(played(split).join(''))).toEqual(events(odd));
    expect(events(odd)).toEqual([
      { type: 'message', data: 'x', lastEventId: '1' },
      { type: 'message', data: '{"a":', lastEventId: '1' },
    ]);
  });

  it('SSE fields as the browser reads them: BOM, data-less id/retry go to the next event once, empty id kept, bad retry and NUL id ignored', () => {
    const wire = '\ufeffretry: 500\nid: 4\n\ndata: a\n\nid\ndata: b\n\nretry: 1.5\nid: x\0y\ndata: c\n\nid: 9\nretry: 70\n\nid: 10\ndata: d\n\n';
    const sends = one(sse([{ at: 1, text: wire }])).calls[0]!.stream!.steps.filter((x) => x.do === 'send');
    expect(sends).toEqual([
      { do: 'send', text: 'a', id: '4', retry: 500 },
      { do: 'send', text: 'b', id: '' },
      { do: 'send', text: 'c' },
      { do: 'send', text: 'd', id: '10', retry: 70 },
    ]);
  });

  it('SSE step data keeps the secret rules: a token or JWT in the data is removed and comes back when kept', () => {
    const g = one(sse([{ at: 1, text: 'id: 1\ndata: {"token":' }, { at: 2, text: `"SECRET1"}\n\nid: ${JWT}\ndata: x ${JWT.slice(0, 20)}` }, { at: 3, text: `${JWT.slice(20)}\n\nevent: ${JWT}\ndata: y\n\n` }]));
    expect(visible(g)).not.toMatch(/SECRET1|eyJhbGci/);
    const sends = g.calls[0]!.stream!.steps.filter((x) => x.do === 'send');
    expect(sends).toEqual([
      { do: 'send', text: `{"token":"${REMOVED}"}`, id: '1' },
      { do: 'send', text: `x ${REMOVED}`, id: REMOVED },
      { do: 'send', text: 'y', event: REMOVED },
    ]);
    const kept = harCues(g, { keep: g.removed.map((r) => r.id) })[0] as Rec;
    expect(kept.steps.filter((x: Rec) => x.do === 'send')).toEqual([
      { do: 'send', text: '{"token":"SECRET1"}', id: '1' },
      { do: 'send', text: `x ${JWT}`, id: JWT },
      { do: 'send', text: 'y', event: JWT },
    ]);
  });

  it('rounded gaps do not drift', () => {
    const parts = Array.from({ length: 10 }, (_, i) => ({ at: (i + 1) * 10.4, text: `data: ${i}\n\n` }));
    const steps = (cueOf(sse(parts, 'never')) as Rec).steps as Rec[];
    const total = steps.filter((s) => s.do === 'wait').reduce((a, s) => a + s.ms, 0);
    expect(total).toBe(104);
  });

  it('ndjson and jsonl mimes are ndjson; other streamed fetch is plain', () => {
    for (const mime of ['application/x-ndjson', 'application/jsonl', 'application/x-jsonl']) expect(cueOf({ ...sse([]), headers: [['content-type', mime]] })).toMatchObject({ format: 'ndjson' });
    expect(cueOf({ ...sse([]), headers: [['content-type', 'text/plain']] })).toMatchObject({ format: 'plain' });
  });

  it('stream text is cleaned with the body secret rules, and a kept step comes back whole', () => {
    const g = one(sse([{ at: 1, text: 'data: {"token":"abc123","n":1}\n\n' }, { at: 2, text: `data: ${JWT}\n\n` }, { at: 3, text: 'data: {"api_key":"k-9","q":"' }]));
    expect(visible(g)).not.toMatch(/abc123|eyJhbGci|k-9/);
    expect(g.removed.map((r) => r.id)).toEqual(['response body at token: token', 'response body: JWT', 'response body: api_key']);
    const cue = harCues(g, { keep: ['response body at token: token'] })[0] as Rec;
    expect(cue.steps[1]).toEqual({ do: 'send', text: '{"token":"abc123","n":1}' });
    expect(visible(cue)).not.toMatch(/eyJhbGci|k-9/);
  });

  it('a base64 step whose chunk edges split a character is still cleaned (2- and 3-byte text, every cut)', () => {
    const bytes = new TextEncoder().encode(`中é{"token":"SECRET2","n":"${JWT}"}é中`);
    const plain = (base64: string) => one({ headers: [['content-type', 'application/octet-stream']], body: undefined, stream: { start: T0, parts: [{ at: T0 + 1, base64 }], end: 'close' } });
    for (let k = 0; k <= 5; k++)
      for (const part of [bytes.subarray(k), bytes.subarray(0, bytes.length - k)]) {
        const g = plain(btoa(binOf(part)));
        const send = g.calls[0]!.stream!.steps.find((x) => x.do === 'send') as Rec;
        const kept = atob(send.base64);
        expect(kept, String(k)).not.toMatch(/SECRET2|eyJhbGci/);
        expect(g.removed.map((r) => r.id)).toEqual(['response body: token', 'response body: JWT']);
        // The split bytes at the edges are kept as received.
        const raw = binOf(part);
        if (raw.charCodeAt(0) >= 0x80) expect(kept.slice(0, 3)).toBe(raw.slice(0, 3));
        if (raw.charCodeAt(raw.length - 1) >= 0x80) expect(kept.slice(-3)).toBe(raw.slice(-3));
      }
  });

  it('fetch SSE chunks are regrouped into whole events before cleaning, each at the time of the chunk that completes it', () => {
    const g = one(
      sse([
        { at: 1, text: 'data: {"token":' },
        { at: 2, text: '"SECRET3"}\n\ndata: ' + JWT.slice(0, 30) },
        { at: 5, text: JWT.slice(30, 50) },
        { at: 9, text: JWT.slice(50) + '\n\ndata: {"password":"P' },
        { at: 12, text: 'W1' },
      ]),
    );
    const steps = g.calls[0]!.stream!.steps;
    expect(visible(g)).not.toMatch(/SECRET3|PW1|eyJhbGci|ZmFrZS1zaWduYXR1cmU/);
    expect(steps).toEqual([
      { do: 'wait', ms: 2 },
      { do: 'send', text: `{"token":"${REMOVED}"}` },
      { do: 'wait', ms: 7 },
      { do: 'send', text: REMOVED },
      { do: 'wait', ms: 3 },
      { do: 'send', base64: b64(`data: {"password":"${REMOVED}"`) },
    ]);
    expect(g.removed.map((r) => r.id)).toEqual(['response body at token: token', 'response body: JWT', 'response body: password']);
    // Kept, each event comes back whole as received.
    const kept = harCues(g, { keep: g.removed.map((r) => r.id) })[0] as Rec;
    expect(kept.steps.filter((x: Rec) => x.do === 'send').map((x: Rec) => x.text ?? atob(x.base64))).toEqual(['{"token":"SECRET3"}', JWT, 'data: {"password":"PW1']);
  });

  it('SSE events end at any blank line (\\r\\n, \\r); ndjson splits per line and drops each newline (playback adds it)', () => {
    const ev = one(sse([{ at: 1, text: 'data: a\r\n\r' }, { at: 2, text: '\ndata: b\r\rdata: c' }]));
    expect(ev.calls[0]!.stream!.steps.filter((x) => x.do === 'send').map((x: Rec) => x.text ?? atob(x.base64))).toEqual(['a', 'b', 'data: c']);
    const nd = one({ ...sse([{ at: 1, text: '{"token":"S6"}\n{"auth":{"x":' }, { at: 4, text: '"S7"}}\r\n{"a":1}' }]), headers: [['content-type', 'application/x-ndjson']] });
    expect(nd.calls[0]!.stream!.steps).toEqual([
      { do: 'wait', ms: 1 },
      { do: 'send', text: `{"token":"${REMOVED}"}` },
      { do: 'wait', ms: 3 },
      { do: 'send', base64: b64(`{"auth":"${REMOVED}"}\r\n`) },
      { do: 'send', base64: b64('{"a":1}') },
    ]);
  });

  it('recorded ndjson -> mock -> stream playback gives the same lines as the wire (step text is the line)', () => {
    const played = (wire: string[]) => {
      const file = read([call({ ...sse(wire.map((text, i) => ({ at: i + 1, text }))), headers: [['content-type', 'application/x-ndjson']] })]);
      const cue = valid(file.groups[0]!, file).sequence!.cues[0] as Rec;
      expect(cue.format).toBe('ndjson');
      return (cue.steps as Rec[]).filter((x) => x.do === 'send').map((x) => new TextDecoder().decode(chunkOf(x as SendStep, cue.format)));
    };
    const wire = ['{"delta":"Hello "}\n', '{"delta":"world"}\n', '\n', '{"done":true}\n'];
    expect(played(wire)).toEqual(wire);
    // Chunks split anywhere come back as whole lines, the same bytes in all.
    const text = wire.join('');
    expect(played([text.slice(0, 7), text.slice(7, 30), text.slice(30)])).toEqual(wire);
  });

  it('a plain fetch stream without newlines keeps every chunk and its gap', () => {
    const parts = Array.from({ length: 20 }, (_, i) => ({ at: (i + 1) * 100, text: `word${i} ` }));
    const steps = one({ ...sse(parts), headers: [['content-type', 'text/plain']] }).calls[0]!.stream!.steps;
    expect(steps.filter((x) => x.do === 'send')).toHaveLength(20);
    expect(steps.filter((x) => x.do === 'wait').map((x: Rec) => x.ms)).toEqual(Array(20).fill(100));
  });

  it('plain fetch streams join only the chunks a split token or JWT spans, timed at the last of them', () => {
    const plain = (parts: { at: number; text?: string; base64?: string }[]) =>
      one({ headers: [['content-type', 'text/plain']], body: undefined, stream: { start: T0, parts: parts.map((p) => ({ ...p, at: T0 + p.at })), end: 'never' } });
    const g = plain([
      { at: 1, text: 'hello ' },
      { at: 2, text: 'world {"to' },
      { at: 3, text: 'ken":"SEC' },
      { at: 4, text: 'RET9"} and ' },
      { at: 5, text: 'more ' },
      { at: 6, text: `x ${JWT.slice(0, 12)}` },
      { at: 7, text: `${JWT.slice(12)} bye` },
      { at: 8, text: ' end' },
    ]);
    expect(visible(g)).not.toMatch(/SEC|RET9|eyJhbGci|ZmFrZS1zaWduYXR1cmU/);
    expect(g.calls[0]!.stream!.steps).toEqual([
      { do: 'wait', ms: 1 },
      { do: 'send', text: 'hello ' },
      { do: 'wait', ms: 3 },
      { do: 'send', text: `world {"token":"${REMOVED}"} and ` },
      { do: 'wait', ms: 1 },
      { do: 'send', text: 'more ' },
      { do: 'wait', ms: 2 },
      { do: 'send', text: `x ${REMOVED} bye` },
      { do: 'wait', ms: 1 },
      { do: 'send', text: ' end' },
    ]);
    // The same with base64 chunks that also split a character.
    const bytes = new TextEncoder().encode(`é {"token":"SECRET9"} é`);
    const b = plain([
      { at: 1, base64: btoa(binOf(bytes.subarray(0, 1))) },
      { at: 2, base64: btoa(binOf(bytes.subarray(1, 8))) },
      { at: 3, base64: btoa(binOf(bytes.subarray(8, 16))) },
      { at: 4, base64: btoa(binOf(bytes.subarray(16))) },
    ]);
    const sends = b.calls[0]!.stream!.steps.filter((x) => x.do === 'send') as Rec[];
    expect(sends).toHaveLength(2);
    expect(sends[0].base64).toBe(btoa(binOf(bytes.subarray(0, 1))));
    expect(sends.map((x) => atob(x.base64)).join('')).not.toContain('SECRET9');
  });

  it('a binary plain stream is kept as received: never split on 0x0A', () => {
    const chunk = (n: number) => btoa(String.fromCharCode(...Array.from({ length: 64 }, (_, i) => [0x0a, 0xff, 0x80, 0x00][(i + n) % 4]!)));
    const parts = Array.from({ length: 5 }, (_, i) => ({ at: T0 + i + 1, base64: chunk(i) }));
    const st = one({ headers: [['content-type', 'application/octet-stream']], body: undefined, stream: { start: T0, parts, end: 'never' } }).calls[0]!.stream!;
    expect(st.steps.filter((x) => x.do === 'send').map((x: Rec) => x.base64)).toEqual(parts.map((p) => p.base64));    // Not text: chunks are never joined, even around something that reads like a JWT.
    const odd = [btoa(`\xff\x00${JWT.slice(0, 20)}`), btoa(`${JWT.slice(20)}\xff`)].map((base64, i) => ({ at: T0 + i + 1, base64 }));
    const ost = one({ headers: [['content-type', 'application/octet-stream']], body: undefined, stream: { start: T0, parts: odd, end: 'never' } }).calls[0]!.stream!;
    const osends = ost.steps.filter((x) => x.do === 'send') as Rec[];
    expect(osends).toHaveLength(2);
    expect(osends[0].base64).toBe(odd[0]!.base64);
  });

  it('base64 SSE chunks are regrouped by bytes, so a character or a secret split across chunks is whole again', () => {
    const bytes = new TextEncoder().encode(`data: {"é":"中","token":"SECRET4"}\n\n`);
    for (let k = 1; k < bytes.length; k++) {
      const g = one({ ...sse([]), stream: { start: T0, parts: [{ at: T0 + 1, base64: btoa(binOf(bytes.subarray(0, k))) }, { at: T0 + 2, base64: btoa(binOf(bytes.subarray(k))) }], end: 'never' } });
      const sends = g.calls[0]!.stream!.steps.filter((x) => x.do === 'send') as Rec[];
      expect(sends.map((x) => x.text), String(k)).toEqual([`{"é":"中","token":"${REMOVED}"}`]);
    }
  });

  it('one SSE event or ndjson line over the stream cap is cut at the cap on a character boundary, cleaned and flagged cut', () => {
    const big = `data: {"token":"SECRET5","n":"${JWT}","pad":"${'é'.repeat(MAX_STREAM_BYTES)}"}\n\n`;
    const g = one(sse([{ at: 1, text: 'data: a\n\n' }, { at: 2, text: big.slice(0, 100) }, { at: 3, text: big.slice(100) }, { at: 4, text: 'data: b\n\n' }]));
    const st = g.calls[0]!.stream!;
    expect(st.cut).toBe(true);
    const sends = st.steps.filter((x) => x.do === 'send') as Rec[];
    expect(sends).toHaveLength(2);
    expect(visible(g)).not.toMatch(/SECRET5|eyJhbGci/);
    const cutRaw = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(sends[1].base64), (x) => x.charCodeAt(0)));
    expect(cutRaw).toMatch(/^data: \{"token":"\[removed\]".*é$/);
    expect(9 + new TextEncoder().encode(cutRaw).length).toBeLessThanOrEqual(MAX_STREAM_BYTES);
    const nd = one({ ...sse([]), headers: [['content-type', 'application/x-ndjson']], stream: { start: T0, parts: [{ at: T0, base64: b64Big(`{"pad":"${'中'.repeat(MAX_STREAM_BYTES / 2)}"}\n`) }], end: 'close' } });
    expect(nd.calls[0]!.stream!.cut).toBe(true);
    const raw = atob((nd.calls[0]!.stream!.steps.find((x) => x.do === 'send') as Rec).base64);
    expect(raw.length).toBeLessThanOrEqual(MAX_STREAM_BYTES);
    expect(new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(raw, (c) => c.charCodeAt(0)))).toMatch(/中$/);
  });

  it('the loose scan reads escaped and single-quoted keys, bare values and long numbers', () => {
    const g = one({
      ...sse([]),
      headers: [['content-type', 'text/plain']],
      stream: {
        start: T0,
        parts: [{ at: T0 + 1, text: `{"to\\u006ben":"SECRET6","b":` }, { at: T0 + 2, text: `{'apiKey':'SECRET7', "password": ${'9'.repeat(100)}, "secret": abc-SECRET8, "session": null, "x": 1` }],
        end: 'never',
      },
    });
    const sends = g.calls[0]!.stream!.steps.filter((x) => x.do === 'send').map((x: Rec) => x.text);
    expect(visible(g)).not.toMatch(/SECRET6|SECRET7|SECRET8|99/);
    expect(sends[1]).toBe(`{'apiKey':"${REMOVED}", "password": "${REMOVED}", "secret": "${REMOVED}", "session": null, "x": 1`);
    expect(g.removed.map((r) => r.id)).toEqual(['response body: token', 'response body: apiKey, password, secret']);
  });

  it('EventSource and socket header removals are listed but not keepable (their cues hold no headers)', () => {
    const headers: [string, string][] = [['set-cookie', 'sid=S8'], ['x-auth', 'S9']];
    for (const kind of ['eventsource', 'websocket'] as const) {
      const g = one({ kind, headers, body: undefined, stream: { start: T0, parts: [], end: 'never' } });
      expect(g.removed.map((r) => [r.id, r.canKeep])).toEqual([
        ['response header: set-cookie', false],
        ['response header: x-auth', false],
      ]);
      expect(g.calls[0]!.restore).toEqual([]);
    }
    expect(one({ ...sse([]), headers: [['content-type', 'text/event-stream'], ...headers] }).removed.every((r) => r.canKeep)).toBe(true);
  });

  it('an EventSource: events with type and id, end never when still open', () => {
    const file = read([
      call({
        kind: 'eventsource',
        headers: [],
        body: undefined,
        stream: { start: T0, parts: [{ at: T0 + 10, text: 'hi', event: 'message' }, { at: T0 + 25, text: '{"secret":"s-1"}', event: 'note', id: '7' }], end: 'never' },
      }),
    ]);
    const m = valid(file.groups[0]!, file);
    expect(m.sequence!.cues[0]).toEqual({
      type: 'stream',
      kind: 'eventsource',
      steps: [{ do: 'wait', ms: 10 }, { do: 'send', text: 'hi' }, { do: 'wait', ms: 15 }, { do: 'send', text: `{"secret":"${REMOVED}"}`, event: 'note', id: '7' }],
      end: 'never',
    });
  });

  it('a socket: text and binary messages, observed close code; its own group and a valid mock', () => {
    const file = read([
      call({ url: 'https://a.test/chat', start: T0 }),
      call({
        kind: 'websocket',
        url: 'wss://a.test/chat?room=1',
        start: T0 + 1,
        status: 101,
        headers: [],
        body: undefined,
        stream: { start: T0 + 1, parts: [{ at: T0 + 5, text: '{"token":"abc123"}' }, { at: T0 + 9, base64: b64(JWT) }, { at: T0 + 10, base64: btoa('\u0000ÿ') }], end: 'close', code: 4001, reason: 'bye' },
      }),
    ]);
    expect(file.groups.map((g) => g.id)).toEqual(['GET /chat', 'WS /chat']);
    const g = file.groups[1]!;
    expect(visible(g)).not.toMatch(/abc123|eyJhbGci/);
    const m = valid(g, file);
    expect(m.match).toEqual({ methods: ['GET'], url: { type: 'param', value: '/chat' } });
    expect(m.sequence!.cues[0]).toEqual({
      type: 'stream',
      kind: 'websocket',
      steps: [
        { do: 'wait', ms: 4 },
        { do: 'send', text: `{"token":"${REMOVED}"}` },
        { do: 'wait', ms: 4 },
        { do: 'send', base64: b64(REMOVED) },
        { do: 'wait', ms: 1 },
        { do: 'send', base64: btoa('\u0000ÿ') },
        { do: 'close', code: 4001, reason: 'bye' },
      ],
      end: 'close',
    });
  });

  it('a socket closed with 1006 or an error ends as observed; a socket that never opened is a network error', () => {
    const ws = (end: 'close' | 'error', code?: number): Partial<RecordedCall> => ({ kind: 'websocket', url: 'ws://a.test/s', status: 101, headers: [], body: undefined, stream: { start: T0, parts: [], end, ...(code ? { code } : {}) } });
    expect(cueOf(ws('close', 1006))).toEqual({ type: 'stream', kind: 'websocket', steps: [], end: 'close' });
    expect(cueOf(ws('error'))).toEqual({ type: 'stream', kind: 'websocket', steps: [], end: 'error' });
    const failed = read([call({ ...ws('error'), status: 0 })]);
    expect(harCues(failed.groups[0]!)).toEqual([{ type: 'fault', kind: 'network-error' }]);
    expect(websocketReasons(asMock(failed.groups[0]!, failed).mocks[0]!)).toEqual([]);
  });

  it('a stream over 2000 steps or 1 MB stops there and is flagged cut', () => {
    const many = one(sse(Array.from({ length: 3000 }, (_, i) => ({ at: i, text: 'data: x\n\n' }))));
    expect(many.calls[0]!.stream!.steps.length).toBeLessThanOrEqual(MAX_STREAM_STEPS);
    expect(many.calls[0]!.stream!.cut).toBe(true);
    const chunk = `data: ${'y'.repeat(300 * 1024 - 8)}\n\n`;
    const big = one(sse(Array.from({ length: 5 }, (_, i) => ({ at: i, text: chunk })), 'close', 10));
    const sends = big.calls[0]!.stream!.steps.filter((s) => s.do === 'send');
    expect(sends).toHaveLength(4);
    expect(sends.reduce((a, x) => a + chunkOf(x as SendStep, 'sse').length, 0)).toBe(MAX_STREAM_BYTES);
    expect(big.calls[0]!.stream!.cut).toBe(true);
    expect(one(sse([{ at: 1, text: 'x' }])).calls[0]!.stream!.cut).toBeUndefined();
  });
});

describe('AC-4 repeated calls become a sequence', () => {
  const file = read([
    call({ start: T0 + 30, body: { text: '{"n":2,"token":"t-2"}' } }),
    call({ start: T0 + 10, body: { text: '{"n":1,"token":"t-1"}' } }),
    call({ start: T0 + 20, body: { text: '{"n":1,"token":"t-1"}' } }),
  ]);
  const g = file.groups[0]!;

  it('one mock, one cue per call in time order, pick order, after last', () => {
    const out = harToMockFile(file, [g.id], { newId, sceneName: 'a.test, recorded 8 Dec' });
    expect(v.safeParse(MockFileSchema, out).success).toBe(true);
    expect(out.mocks).toHaveLength(1);
    expect(out.mocks[0]!.sequence).toMatchObject({ pick: 'order', after: 'last' });
    expect(out.mocks[0]!.sequence!.cues.map((c: Rec) => c.json.n)).toEqual([1, 1, 2]);
    expect(out.scenes[0]!.name).toBe('a.test, recorded 8 Dec');
  });

  it('merge, keep and the removed list work as for HAR', () => {
    expect(canMerge(g)).toBe(true);
    expect(harCues(g, { merge: true }).map((c) => c.repeat)).toEqual([2, undefined]);
    expect(g.removed.map((r) => r.id)).toEqual(['response body at token: token']);
    expect(visible(file)).not.toMatch(/t-1|t-2/);
    const kept = harCues(g, { keep: [g.removed[0]!.id] }) as Rec[];
    expect(kept.map((c) => c.json.token)).toEqual(['t-1', 't-1', 't-2']);
    const streams = read([call({ ...{ headers: [['content-type', 'text/event-stream']], body: undefined }, stream: { start: T0, parts: [{ at: T0 + 5, text: 'data: 1\n\n' }], end: 'close' } }), call({ start: T0 + 100, headers: [['content-type', 'text/event-stream']], body: undefined, stream: { start: T0 + 100, parts: [{ at: T0 + 105, text: 'data: 1\n\n' }], end: 'close' } })]);
    expect(harCues(streams.groups[0]!, { merge: true })).toHaveLength(1);
  });

  it('the recording modules use no browser API, network or timers, and the page script does not import them', () => {
    for (const f of ['har-record.ts', 'har-read.ts', 'har-mocks.ts']) {
      const src = readFileSync(new URL(`./${f}`, import.meta.url), 'utf8');
      expect(src, f).not.toMatch(/\b(browser|chrome)\.|\bfetch\(|XMLHttpRequest|WebSocket|setTimeout|setInterval|requestAnimationFrame|import\(/);
    }
    const index = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
    expect(index).not.toMatch(/\.\/har/);
  });
});

describe('#92 AC-3 per-response headers are not replayed', () => {
  const VOLATILE = ['date', 'age', 'cf-ray', 'cf-cache-status', 'report-to', 'nel', 'alt-svc', 'server-timing', 'x-request-id', 'x-correlation-id', 'x-amzn-requestid', 'x-amzn-trace-id', 'x-amz-request-id', 'x-amz-id-2', 'x-amz-cf-id', 'x-amz-cf-pop', 'x-cache', 'x-served-by', 'x-timer', 'via', 'traceparent', 'tracestate', 'x-cloud-trace-context', 'x-vercel-id', 'x-vercel-cache', 'x-runtime'];
  const mixed = (n: string) => n.replace(/(^|-)([a-z])/g, (_, d: string, c: string) => d + c.toUpperCase());
  const KEPT: [string, string][] = [
    ['Content-Type', 'application/json'],
    ['Expires', 'Wed, 21 Oct 2026 07:28:00 GMT'],
    ['Last-Modified', 'Tue, 01 Dec 2026 10:00:00 GMT'],
    ['ETag', 'W/"abc"'],
    ['Cache-Control', 'no-store'],
    ['X-Custom', 'yes'],
    ['X-Request-Ids', 'not on the list'],
  ];
  const headers: [string, string][] = [...VOLATILE.flatMap((n, i): [string, string][] => [[i % 2 ? n.toUpperCase() : mixed(n), `v-${i}`]]), ...KEPT, ['Set-Cookie', 'sid=S1']];
  const want = Object.fromEntries(KEPT.map(([n, v]) => [n.toLowerCase(), v]));

  it('a recorded call: the listed headers are dropped silently, others kept as they were, secrets still listed with keep', () => {
    const g = one({ headers, body: { text: '{"a":1}' } });
    expect(g.calls[0]!.headers).toEqual(want);
    expect(g.removed.map((r) => [r.id, r.canKeep])).toEqual([['response header: set-cookie', true]]);
    const cue = harCues(g, { keep: ['response header: set-cookie'] })[0] as Rec;
    expect(cue.headers).toEqual({ ...want, 'set-cookie': 'sid=S1' });
    for (const n of VOLATILE) expect(JSON.stringify(g)).not.toContain(`"${n}"`);
  });

  it('a HAR entry: the same', () => {
    const har = JSON.stringify({ log: { entries: [{ startedDateTime: new Date(T0).toISOString(), request: { method: 'GET', url: 'https://a.test/x', headers: [] }, response: { status: 200, statusText: '', headers: headers.map(([name, value]) => ({ name, value })), content: { size: 7, mimeType: 'application/json', text: '{"a":1}' } } }] } });
    const r = readHar(har);
    if (!r.ok) throw new Error('har');
    const g = r.file.groups[0]!;
    expect(g.calls[0]!.headers).toEqual(want);
    expect(g.removed.map((x) => x.id)).toEqual(['response header: set-cookie']);
  });

  it('a recorded stream: the same', () => {
    const g = one({ headers: [['content-type', 'text/event-stream'], ['Date', 'x'], ['X-Request-Id', 'r-1'], ['X-Custom', 'yes']], body: undefined, stream: { start: T0, parts: [{ at: T0 + 1, text: 'data: a\n\n' }], end: 'close' } });
    expect((harCues(g)[0] as Rec).headers).toEqual({ 'content-type': 'text/event-stream', 'x-custom': 'yes' });
    expect(g.removed).toEqual([]);
  });
});

describe('#92 AC-5 recorded fetch streams replay the bytes the page got', () => {
  const enc = (s: string) => new TextEncoder().encode(s);
  const concat = (list: Uint8Array[]) => {
    const out = new Uint8Array(list.reduce((a, u) => a + u.length, 0));
    let at = 0;
    for (const u of list) {
      out.set(u, at);
      at += u.length;
    }
    return out;
  };
  type Part = { text: string } | { base64: string };
  const rec = (mime: string, parts: Part[], at?: (i: number) => number): Partial<RecordedCall> => ({
    headers: [['content-type', mime]],
    body: undefined,
    stream: { start: T0, parts: parts.map((p, i) => ({ at: T0 + (at ? at(i) : i + 1), ...p })), end: 'close' },
  });
  const sse = (parts: Part[], at?: (i: number) => number) => rec('text/event-stream', parts, at);
  const nd = (parts: Part[], at?: (i: number) => number) => rec('application/x-ndjson', parts, at);
  /** The mock made from the call (valid), its send steps and the bytes playback sends for each. */
  const replay = (c: Partial<RecordedCall>, keep?: (g: HarGroup) => string[]) => {
    const file = read([call(c)]);
    const g = file.groups[0]!;
    const cue = (keep ? harCues(g, { keep: keep(g) })[0] : asMock(g, file).mocks[0]!.sequence!.cues[0]) as Rec;
    if (!keep) expect(v.safeParse(MockFileSchema, asMock(g, file)).success).toBe(true);
    const sends = (cue.steps as Rec[]).filter((x) => x.do === 'send') as SendStep[];
    const chunks = sends.map((x) => chunkOf(x, cue.format));
    return { g, cue, sends, chunks, bytes: concat(chunks) };
  };
  /** What a browser SSE parser sees in `bytes`: events, the last event id and the last retry. */
  const parse = (bytes: Uint8Array, split?: Uint8Array[]) => {
    const events: SseEvent[] = [];
    let id: string | undefined;
    let retry: number | undefined;
    const p = sseParser({ event: (e) => events.push(e), id: (x) => (id = x), retry: (ms) => (retry = ms) });
    for (const b of split ?? [bytes]) p.push(b);
    return { events, id, retry };
  };
  const splitText = (s: string, cuts: number[]) => [0, ...cuts].map((a, i) => s.slice(a, [...cuts, s.length][i]));

  it('AC-5a: an unfinished last SSE event is one raw step of its recorded bytes; no event is dispatched for it', () => {
    const wire = 'data: {"a":1}\n\nevent: x\nid: 3\ndata: {"b":"é';
    for (const parts of [splitText(wire, [4, 20]).map((text) => ({ text })), [{ base64: btoa(binOf(enc(wire).subarray(0, 10))) }, { base64: btoa(binOf(enc(wire).subarray(10, -1))) }, { base64: btoa(binOf(enc(wire).subarray(-1))) }]]) {
      const r = replay(sse(parts));
      expect(r.sends.length).toBe(2);
      expect(r.sends[0]).toEqual({ do: 'send', text: '{"a":1}' });
      expect(r.sends[1]!.base64).toBeDefined();
      expect(r.chunks[1]).toEqual(enc('event: x\nid: 3\ndata: {"b":"é'));
      expect(r.bytes).toEqual(enc(wire));
      expect(parse(r.bytes).events).toEqual([{ type: 'message', data: '{"a":1}', lastEventId: '' }]);
    }
    // A last event ended by one newline only is unfinished too.
    const one1 = replay(sse([{ text: 'data: a\n\ndata: b\n' }]));
    expect(one1.bytes).toEqual(enc('data: a\n\ndata: b\n'));
    expect(parse(one1.bytes).events.map((e) => e.data)).toEqual(['a']);
  });

  it('AC-5b: a last data-less event with id and/or retry sets the same last event id and retry, and dispatches nothing', () => {
    for (const wire of ['data: a\n\nid: 7\nretry: 300\n\n', 'data: a\n\nid: 7\n\nretry: 300\n\n', 'id: 7\n\n', 'retry: 300\n\n', 'data: a\n\nid: 7\n\ndata: b', 'data: a\n\n: note\nid: 7\n\n']) {
      const r = replay(sse([{ text: wire }]));
      const want = parse(enc(wire));
      const got = parse(r.bytes);
      expect(got, wire).toEqual(want);
      expect(got.events.length, wire).toBe(wire.split('data:').length - 1 - (wire.endsWith('data: b') ? 1 : 0));
    }
    // Mid-stream, a data-less event still carries over to the next event, as one text step.
    const mid = replay(sse([{ text: 'id: 4\nretry: 9\n\ndata: b\n\n' }]));
    expect(mid.sends).toEqual([{ do: 'send', text: 'b', id: '4', retry: 9 }]);
  });

  it('AC-5c: ndjson with LF, CRLF and CR ends and an unfinished last line replays the same bytes', () => {
    const wire = '{"a":1}\n{"b":2}\r\n{"c":3}\r\n{"d":"é"}\r{"e":5}';
    for (const parts of [splitText(wire, [3, 16, 17, 30]).map((text) => ({ text })), [{ text: wire }]]) {
      const r = replay(nd(parts));
      expect(r.cue.format).toBe('ndjson');
      expect(r.bytes).toEqual(enc(wire));
      expect(r.sends[0]).toEqual({ do: 'send', text: '{"a":1}' });
      expect(r.sends.slice(1).map((x) => x.base64 !== undefined)).toEqual([true, true, true, true]);
      expect(r.chunks.at(-1)).toEqual(enc('{"e":5}'));
    }
    // LF-only lines stay text without the LF, as before.
    expect(replay(nd([{ text: '{"a":1}\n\n{"b":2}\n' }])).sends).toEqual([
      { do: 'send', text: '{"a":1}' },
      { do: 'send', text: '' },
      { do: 'send', text: '{"b":2}' },
    ]);
  });

  it('AC-5d: SSE and ndjson over the cap send at most MAX_STREAM_BYTES in all; the event or line over the budget keeps its start, cut on a character', () => {
    const ev = `data: ${'é'.repeat(500)}\n\n`; // 1008 bytes
    const n = Math.floor((MAX_STREAM_BYTES - 9) / 1008);
    const wire = 'data: z\n\n' + ev.repeat(n + 5);
    const r = replay(sse([{ text: wire }]));
    expect(r.g.calls[0]!.stream!.cut).toBe(true);
    expect(r.bytes.length).toBeLessThanOrEqual(MAX_STREAM_BYTES);
    expect(r.bytes.length).toBeGreaterThan(MAX_STREAM_BYTES - 4);
    expect(r.sends.length).toBe(n + 2);
    const last = r.chunks.at(-1)!;
    expect(r.sends.at(-1)!.base64).toBeDefined();
    expect(new TextDecoder('utf-8', { fatal: true }).decode(last)).toMatch(/^data: é+$/);
    expect(r.bytes).toEqual(enc(wire).subarray(0, r.bytes.length));
    expect(parse(r.bytes).events).toHaveLength(n + 1);
    // ndjson: each text step plays its line and newline.
    const line = `{"p":"${'é'.repeat(500)}"}\n`; // 1009 bytes
    const m = Math.floor(MAX_STREAM_BYTES / 1009);
    const nwire = line.repeat(m + 3);
    const ndr = replay(nd([{ text: nwire.slice(0, 5000) }, { text: nwire.slice(5000) }], () => 1));
    expect(ndr.g.calls[0]!.stream!.cut).toBe(true);
    expect(ndr.bytes.length).toBeLessThanOrEqual(MAX_STREAM_BYTES);
    expect(ndr.bytes.length).toBeGreaterThan(MAX_STREAM_BYTES - 4);
    expect(ndr.bytes).toEqual(enc(nwire).subarray(0, ndr.bytes.length));
    expect(ndr.sends.at(-1)!.base64).toBeDefined();
    // The step limit is unchanged.
    const many = replay(sse([{ text: 'data: x\n\n'.repeat(MAX_STREAM_STEPS + 10) }]));
    expect(many.cue.steps.length).toBe(MAX_STREAM_STEPS);
    expect(many.g.calls[0]!.stream!.cut).toBe(true);
  });

  it('AC-6: canonical events and lines are still text steps, byte for byte', () => {
    const wire = 'data: {"delta":"Hello "}\n\nevent: done\nid: 7\nretry: 2000\ndata: line 1\ndata: line 2\n\n';
    const r = replay(sse([{ text: wire }]));
    expect(r.sends.every((x) => x.text !== undefined)).toBe(true);
    expect(r.bytes).toEqual(enc(wire));
  });

  it('AC-15 N-2: an event cut at the cap after a data-less id/retry event sends those bytes first, so the last event id and retry match the recording', () => {
    const big = `data: ${'x'.repeat(MAX_STREAM_BYTES)}\n\n`;
    for (const head of ['id: 7\nretry: 300\n\n', 'id: 7\n\nretry: 300\n\n', ': note\nid: 7\n\n', 'retry: 300\n\n']) {
      const wire = 'data: a\n\n' + head + big;
      for (const parts of [[{ text: wire }], [{ base64: btoa(binOf(enc(wire))) }]] as Part[][]) {
        const r = replay(sse(parts));
        expect(r.g.calls[0]!.stream!.cut, head).toBe(true);
        expect(r.bytes.length).toBeLessThanOrEqual(MAX_STREAM_BYTES);
        expect(r.bytes.length).toBeGreaterThan(MAX_STREAM_BYTES - 4);
        expect(r.bytes).toEqual(enc(wire).subarray(0, r.bytes.length));
        const want = parse(enc(wire));
        const got = parse(r.bytes);
        expect([got.id, got.retry], head).toEqual([want.id, want.retry]);
        expect(got.events.map((e) => e.data)).toEqual(['a']);
      }
    }
  });

  it('AC-15 N-3: after a non-UTF-8 event sends pending id/retry raw, the next event does not repeat them; bytes equal the recording', () => {
    const bytes = concat([enc('data: a\n\nid: 7\nretry: 300\n\n'), Uint8Array.of(0x64, 0x61, 0x74, 0x61, 0x3a, 0x20, 0xff, 0x0a, 0x0a), enc('data: b\n\ndata: c\n\n')]);
    const r = replay(sse([{ base64: btoa(binOf(bytes)) }]));
    expect(r.bytes).toEqual(bytes);
    expect(r.sends.slice(-2)).toEqual([
      { do: 'send', text: 'b' },
      { do: 'send', text: 'c' },
    ]);
    const want = parse(bytes);
    const got = parse(r.bytes);
    expect(got).toEqual(want);
    expect(got.id).toBe('7');
  });
});

describe('#92 AC-7 raw stream steps get the loose secret scan', () => {
  const sse = (parts: { at: number; text?: string; base64?: string }[]): Partial<RecordedCall> => ({ headers: [['content-type', 'text/event-stream']], body: undefined, stream: { start: T0, parts: parts.map((p) => ({ ...p, at: T0 + p.at })), end: 'close' } });
  const rawOf = (s: Rec) => new TextDecoder().decode(Uint8Array.from(atob(s.base64), (c) => c.charCodeAt(0)));

  it('a JSON secret in an unfinished SSE event (text or base64 chunks) is removed, listed, and comes back whole only when kept', () => {
    const tail = `data: {"user":"u","password":"PW-9","note":"${JWT}","x":1`;
    for (const parts of [[{ at: 1, text: 'data: ok\n\n' }, { at: 2, text: tail }], [{ at: 1, base64: b64('data: ok\n\n') }, { at: 2, base64: b64(tail) }]]) {
      const g = one(sse(parts));
      expect(visible(g)).not.toMatch(/PW-9|eyJhbGci/);
      const sends = g.calls[0]!.stream!.steps.filter((x) => x.do === 'send') as Rec[];
      expect(rawOf(sends[1])).toBe(`data: {"user":"u","password":"${REMOVED}","note":"${REMOVED}","x":1`);
      expect(g.removed.map((r) => r.id)).toEqual(['response body: password', 'response body: JWT']);
      expect(visible(harCues(g, { keep: [g.removed[0]!.id] }))).not.toMatch(/PW-9|eyJhbGci/);
      const kept = harCues(g, { keep: g.removed.map((r) => r.id) })[0] as Rec;
      expect(rawOf(kept.steps.filter((x: Rec) => x.do === 'send')[1])).toBe(tail);
    }
  });

  it('a JSON secret in an SSE event cut at the cap is removed and listed', () => {
    const big = `data: {"password":"PW-8","pad":"${'x'.repeat(MAX_STREAM_BYTES)}"}\n\n`;
    const g = one(sse([{ at: 1, text: 'data: a\n\n' }, { at: 2, text: big }]));
    expect(g.calls[0]!.stream!.cut).toBe(true);
    expect(visible(g)).not.toContain('PW-8');
    const sends = g.calls[0]!.stream!.steps.filter((x) => x.do === 'send') as Rec[];
    expect(rawOf(sends[1]).startsWith(`data: {"password":"${REMOVED}","pad":"xxx`)).toBe(true);
    expect(g.removed.map((r) => r.id)).toEqual(['response body: password']);
    const kept = harCues(g, { keep: ['response body: password'] })[0] as Rec;
    expect(rawOf(kept.steps.filter((x: Rec) => x.do === 'send')[1]).startsWith('data: {"password":"PW-8"')).toBe(true);
  });

  it('#92 N-2: a JWT in the id of a data-less event before an event cut at the cap is removed from the raw head and listed', () => {
    const big = `data: ${'x'.repeat(MAX_STREAM_BYTES)}\n\n`;
    const g = one(sse([{ at: 1, text: 'data: a\n\n' }, { at: 2, text: `id: ${JWT}\n\n` + big }]));
    expect(g.calls[0]!.stream!.cut).toBe(true);
    expect(visible(g)).not.toContain('eyJhbGci');
    const sends = g.calls[0]!.stream!.steps.filter((x) => x.do === 'send') as Rec[];
    expect(rawOf(sends[1]).startsWith(`id: ${REMOVED}\n\ndata: xxx`)).toBe(true);
    expect(g.removed.map((r) => r.id)).toEqual(['response body: JWT']);
    const kept = harCues(g, { keep: ['response body: JWT'] })[0] as Rec;
    expect(rawOf(kept.steps.filter((x: Rec) => x.do === 'send')[1]).startsWith(`id: ${JWT}\n\ndata: xxx`)).toBe(true);
  });

  it('a JSON secret in a CRLF or unfinished ndjson line is removed and listed', () => {
    const g = one({ headers: [['content-type', 'application/x-ndjson']], body: undefined, stream: { start: T0, parts: [{ at: T0 + 1, text: '{"token":"T-1"}\r\n{"secret":"T-2","n":' }], end: 'close' } });
    expect(visible(g)).not.toMatch(/T-1|T-2/);
    const sends = g.calls[0]!.stream!.steps.filter((x) => x.do === 'send') as Rec[];
    expect(sends.map(rawOf)).toEqual([`{"token":"${REMOVED}"}\r\n`, `{"secret":"${REMOVED}","n":`]);
    expect(g.removed.map((r) => r.id)).toEqual(['response body at token: token', 'response body: secret']);
  });
});

describe('#227 AC-8 GraphQL operations in a recording', () => {
  const url = 'https://a.test/graphql';
  const names = ['GetCart', undefined, 'GetUser', 'GetCart'];
  const harText = JSON.stringify({
    log: {
      creator: { name: 'T', version: '1' },
      entries: names.map((name, i) => ({
        startedDateTime: new Date(T0 + i * 1000).toISOString(),
        request: { method: 'POST', url, headers: [], cookies: [], ...(name ? { postData: { mimeType: 'application/json', text: JSON.stringify({ operationName: name }) } } : {}) },
        response: { status: 200, statusText: '', headers: [], cookies: [], content: { size: 1, mimeType: '', text: String(i) } },
      })),
    },
  });
  const calls = names.map((name, i) => call({ method: 'POST', url, start: T0 + i * 1000, headers: [], body: { text: String(i) }, ...(name ? { operationName: name } : {}) }));

  it('the same traffic as a HAR and as recorded calls gives equal groups and mocks', () => {
    const fromHar = readHar(harText);
    if (!fromHar.ok) throw new Error('har');
    const file = read(calls);
    expect(file.groups.map((g) => g.id)).toEqual(['POST /graphql GetCart', 'POST /graphql', 'POST /graphql GetUser']);
    expect(file.groups).toEqual(fromHar.file.groups);
    const mocks = (f: HarFile) => {
      let i = 0;
      return harToMockFile(f, f.groups.map((g) => g.id), { newId: () => `m${++i}` }).mocks;
    };
    expect(mocks(file)).toEqual(mocks(fromHar.file));
  });

  it('a recorded call without the field, or with one the rule refuses, reads as before', () => {
    expect(one({ method: 'POST', url }).id).toBe('POST /graphql');
    for (const over of [{ operationName: '  ' }, { operationName: 'x'.repeat(201) }, { operationName: JWT }, { operationName: 'A', method: 'GET' }]) {
      const g = one({ method: 'POST', url, ...over });
      expect([g.id, g.operationName]).toEqual([`${over.method ?? 'POST'} /graphql`, undefined]);
    }
  });
});
