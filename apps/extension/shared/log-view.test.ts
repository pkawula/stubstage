import { describe, expect, it } from 'vitest';
import { loadMockFile } from '@stubstage/core/format';
import { createStore, DATA_KEY, LIVE_KEY, type StoreApi } from './store';
import { createFromEntry, details, filterEntries, MAX_ROWS, mockFromEntry, NO_FILTER, answerOf, shortUrl, viewOf, warning } from './log-view';
import { MAX_ENTRIES, type LogRecord, type Stored } from './request-log';
import { text } from './text/text';
import { helpText } from './text/compose';

const e = (n: number, over: Partial<Stored> = {}): Stored => ({ k: `d:${n}`, time: n, method: 'GET', url: `https://shop.test/api/${n}`, kind: 'fetch', who: 'real', origin: 'https://shop.test', ...over });
const record = (entries: Stored[], over: Partial<LogRecord> = {}): LogRecord => ({ seen: entries.length, dropped: 0, entries, ...over });

describe('AC-16 the list', () => {
  it('lists newest first and filters by text, method and who answered', () => {
    const list = [e(1, { method: 'POST', who: 'mock', mockId: 'm', mockName: 'Login mock' }), e(2), e(3, { who: 'missed', reason: 'The mocks had not arrived in time' }), e(4, { url: 'https://other.test/x?q=hello' })];
    expect(filterEntries(list, NO_FILTER).map((x) => x.k)).toEqual(['d:4', 'd:3', 'd:2', 'd:1']);
    expect(filterEntries(list, { ...NO_FILTER, text: 'HELLO' }).map((x) => x.k)).toEqual(['d:4']);
    expect(filterEntries(list, { ...NO_FILTER, text: 'login' }).map((x) => x.k)).toEqual(['d:1']);
    expect(filterEntries(list, { ...NO_FILTER, text: 'arrived in time' }).map((x) => x.k)).toEqual(['d:3']);
    expect(filterEntries(list, { ...NO_FILTER, method: 'POST' }).map((x) => x.k)).toEqual(['d:1']);
    expect(filterEntries(list, { ...NO_FILTER, who: 'missed' }).map((x) => x.k)).toEqual(['d:3']);
    expect(filterEntries(list, { text: 'shop', method: 'GET', who: 'real' }).map((x) => x.k)).toEqual(['d:4', 'd:2']);
    expect(filterEntries(list, { ...NO_FILTER, text: 'nothing like this' })).toEqual([]);
  });
  it('says "No requests yet" or "No requests fit the filter"', () => {
    expect(viewOf(record([]), NO_FILTER).state).toBe('empty');
    expect(text.log.empty).toBe('No requests yet');
    expect(viewOf(record([e(1)]), { ...NO_FILTER, text: 'zzz' }).state).toBe('filtered');
    expect(text.log.filtered).toBe('No requests fit the filter');
    expect(viewOf(record([e(1)]), NO_FILTER).state).toBe('rows');
  });
  it('shows a warning with the reason for a missed request, and counts them (also with a filter)', () => {
    const list = [e(1, { who: 'missed', reason: 'A sync request cannot wait for the mocks' }), e(2), e(3, { who: 'missed', reason: 'late' })];
    expect(warning(list[0]!)).toBe('Not mocked: A sync request cannot wait for the mocks');
    expect(warning(list[1]!)).toBeUndefined();
    expect(viewOf(record(list), { ...NO_FILTER, method: 'DELETE' }).missed).toBe(2);
    expect(answerOf(list[0]!)).toBe('Missed');
  });
  it("a row shows the path of an address on the page's own site, and all of any other", () => {
    expect(shortUrl('https://shop.test/api/a?x=1', 'https://shop.test/cart')).toBe('/api/a?x=1');
    expect(shortUrl('https://api.shop.test/a', 'https://shop.test/cart')).toBe('https://api.shop.test/a');
    expect(shortUrl('https://shop.test/a', undefined)).toBe('https://shop.test/a');
    expect(shortUrl('not an address', 'https://shop.test/')).toBe('not an address');
  });
  it('shows total seen and dropped, and the methods for the filter', () => {
    const v = viewOf(record([e(1, { method: 'POST' }), e(2)], { seen: 1500, dropped: 1498 }), NO_FILTER);
    expect([v.seen, v.dropped, v.methods]).toEqual([1500, 1498, ['GET', 'POST']]);
  });
});

describe('issue 266: the methods offered by the filter', () => {
  const offered = (entries: Stored[], method: string) => viewOf(record(entries), { ...NO_FILTER, method }).methods;
  const list = [e(1, { method: 'PUT' }), e(2), e(3, { method: 'PUT' }), e(4)];
  it('#266 AC-4: a picked method that no entry has is offered too, sorted, each once (also with an empty log)', () => {
    expect(offered(list, 'POST')).toEqual(['GET', 'POST', 'PUT']);
    expect(offered([], 'POST')).toEqual(['POST']);
  });
  it('#266 AC-5: with no method filter, or one that is in the log, only the methods of the log are offered', () => {
    expect(offered(list, '')).toEqual(['GET', 'PUT']);
    expect(offered(list, 'PUT')).toEqual(['GET', 'PUT']);
    expect(offered([], '')).toEqual([]);
  });
});

describe('AC-14 the panel draws at most 200 rows', () => {
  it('cuts to the newest 200 of 1,000', () => {
    const v = viewOf(record(Array.from({ length: 1000 }, (_, i) => e(i + 1))), NO_FILTER);
    expect(MAX_ROWS).toBe(200);
    expect(v.rows).toHaveLength(200);
    expect(v.rows[0]!.k).toBe('d:1000');
    expect(v.rows[199]!.k).toBe('d:801');
    expect(v.fit).toBe(1000);
  });
});

describe('AC-16 details', () => {
  it('lists what the log keeps and nothing else', () => {
    const rows = details(e(1, { who: 'mock', mockId: 'm', mockName: 'M', cue: 2, cueType: 'response', status: 503, notes: ['Request body not changed'] }));
    expect(rows.map(([k]) => k)).toEqual(['Time', 'Method', 'Address', 'Frame', 'Kind', 'Answered by', 'Mock', 'Cue', 'Mocked status', 'Note']);
    expect(details(e(2)).map(([k]) => k)).not.toContain('Mocked status');
  });
});

describe('AC-17 Create mock', () => {
  it('makes a switched-off mock with the method, exact host and path (no query) and an empty 200 text answer', () => {
    const m = mockFromEntry({ kind: 'fetch', method: 'POST', url: 'https://shop.test:8443/api/items/7?token=***&q=1' }, 'new-id')!;
    expect(m).toEqual({
      id: 'new-id',
      name: 'POST shop.test:8443/api/items/7',
      enabled: false,
      match: { methods: ['POST'], url: { type: 'exact', value: 'https://shop.test:8443/api/items/7' } },
      sequence: { pick: 'order', cues: [{ type: 'response', status: 200, text: '' }] },
    });
    expect(loadMockFile({ version: 1, mocks: [m], scenes: [] }).ok).toBe(true);
  });
  it('gives nothing for an address that cannot be a mock', () => {
    for (const url of ['data:', 'blob:', 'nonsense', '']) expect(mockFromEntry({ kind: 'fetch', method: 'GET', url }, 'x'), url).toBeUndefined();
  });
  it.each([
    ['AC-1', 'websocket', 'wss://shop.test:8443'],
    ['AC-1', 'websocket', 'ws://shop.test:8443'],
    ['AC-2', 'eventsource', 'https://shop.test:8443'],
    ['AC-2', 'eventsource', 'http://shop.test:8443'],
  ] as const)('#267 %s: a %s entry at %s gives a switched-off stream mock with no steps that stays open', (_ac, kind, origin) => {
    const m = mockFromEntry({ kind, method: 'GET', url: `${origin}/live?token=***&q=1` }, 'new-id')!;
    expect(m).toEqual({
      id: 'new-id',
      name: 'GET shop.test:8443/live',
      enabled: false,
      match: { methods: ['GET'], url: { type: 'exact', value: `${origin}/live` } },
      sequence: { pick: 'order', cues: [{ type: 'stream', kind, steps: [], end: 'never' }] },
    });
    expect(loadMockFile({ version: 1, mocks: [m], scenes: [] }).ok).toBe(true);
  });
  it('#267 AC-3: an xhr entry gives the same 200 text answer as a fetch entry', () => {
    expect(mockFromEntry({ kind: 'xhr', method: 'DELETE', url: 'http://shop.test/a?x=1' }, 'i')).toEqual({
      id: 'i',
      name: 'DELETE shop.test/a',
      enabled: false,
      match: { methods: ['DELETE'], url: { type: 'exact', value: 'http://shop.test/a' } },
      sequence: { pick: 'order', cues: [{ type: 'response', status: 200, text: '' }] },
    });
  });
  it('#267 AC-4: an address that does not fit the kind saves nothing and gives the address error', async () => {
    const bad = [
      ...(['fetch', 'xhr', 'eventsource'] as const).flatMap((kind) => ['ws://shop.test/x', 'wss://shop.test/x'].map((url) => ({ kind, url }))),
      ...['http://shop.test/x', 'https://shop.test/x'].map((url) => ({ kind: 'websocket' as const, url })),
      ...(['fetch', 'xhr', 'eventsource', 'websocket'] as const).flatMap((kind) => ['data:', 'blob:', 'blob:https://shop.test/1', 'nonsense', ''].map((url) => ({ kind, url }))),
    ];
    const saved: unknown[] = [];
    for (const b of bad) {
      const r = await createFromEntry(async (m) => (saved.push(m), { ok: true, value: undefined }), { ...b, method: 'GET' }, 'x');
      expect(r, `${b.kind} ${b.url}`).toEqual({ ok: false, errors: ['The address of this request cannot be used for a mock'] });
    }
    expect(saved).toEqual([]);
  });
  it('saves one mock through the store, switched off, and shows its errors', async () => {
    const data = new Map<string, unknown>();
    const api: StoreApi = {
      storage: {
        get: async (key) => Object.fromEntries([key].flat().filter((k) => data.has(k)).map((k) => [k, structuredClone(data.get(k))])),
        set: async (items) => void Object.entries(items).forEach(([k, v]) => data.set(k, structuredClone(v))),
        remove: async (key) => void data.delete(key),
      },
    };
    const store = createStore(api);
    const first = await createFromEntry((m) => store.createMock(m), { kind: 'fetch', method: 'GET', url: 'https://shop.test/api/items?x=1' }, 'a');
    expect(first).toEqual({ ok: true, message: 'Mock "GET shop.test/api/items" created, switched off' });
    const saved = data.get(DATA_KEY) as { mocks: { id: string; enabled: boolean }[] };
    expect(saved.mocks.map((m) => [m.id, m.enabled])).toEqual([['a', false]]);
    expect(data.get(LIVE_KEY)).toBe('[]'); // switched off: pages do not get it
    // the same id again, a bad address, a broken store: errors are shown
    const again = await createFromEntry((m) => store.createMock(m), { kind: 'fetch', method: 'GET', url: 'https://shop.test/api/items' }, 'a');
    expect(again.ok).toBe(false);
    expect((await createFromEntry((m) => store.createMock(m), { kind: 'fetch', method: 'GET', url: 'nonsense' }, 'b')).ok).toBe(false);
    data.set(DATA_KEY, { version: 99 });
    const broken = await createFromEntry((m) => store.createMock(m), { kind: 'fetch', method: 'GET', url: 'https://shop.test/x' }, 'c');
    expect(broken).toMatchObject({ ok: false });
    expect((broken as { errors: string[] }).errors.length).toBeGreaterThan(0);
  });
  it('the help says where mocked requests show and what the log keeps, where and how long', () => {
    const help = helpText(MAX_ENTRIES, MAX_ROWS).join('\n');
    expect(help).toContain('Mocked requests do not show in DevTools Network');
    expect(help).toContain('Stubstage cannot always see whether Chrome applied a redirect or header change.');
    // The chosen mock is named; that its rule ran is never claimed.
    expect(answerOf({ who: 'real', method: 'GET', url: 'http://a.test/', mockId: 'm', mockName: 'M' } as never)).toBe('Real server (mock "M" chosen)');
    expect(help).toMatch(/never keeps headers, bodies or response data/);
    expect(help).toMatch(/browser memory/);
    expect(help).toMatch(/Clear, when the tab closes or when the browser closes/);
    expect(help).toMatch(/Secrets in the path, or under other names, are not hidden/);
    expect(help).toMatch(/token, key, secret, password, auth, code, session or sig/);
  });
});
