import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { channel, checkLogItem, decodeLog, installStage, LOG_KEYS, maskUrl, MAX_URL, safeNote, type CueDef, type LogNote, type LogPost, type MockDef } from './index';

// Issue 15 (the request log): what the page script reports, and how it masks it.
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('AC-11 masking an address', () => {
  it('removes login details and the fragment', () => {
    expect(maskUrl('https://user:pass@shop.test:8080/a/b?x=1#frag')).toBe('https://shop.test:8080/a/b?x=1');
    expect(maskUrl('https://shop.test/a#only-fragment')).toBe('https://shop.test/a');
  });
  it('hides the value of a query name that contains token, key, secret, password, auth, code, session or sig (any case)', () => {
    for (const name of ['token', 'API_KEY', 'Secret', 'passwordHash', 'oauth', 'Code', 'sessionid', 'x-sig', 'signature', 'apikey']) {
      expect(maskUrl(`https://a.test/p?${name}=abc123&keep=1`), name).toBe(`https://a.test/p?${name}=***&keep=1`);
    }
    expect(maskUrl('https://a.test/p?page=2&q=hello&sort=asc')).toBe('https://a.test/p?page=2&q=hello&sort=asc');
  });
  it('sees a masked name through percent-encoding and plus signs, and masks each repeat', () => {
    expect(maskUrl('https://a.test/?%74oken=abc&a%20key=1&k=1&token=2&token=3')).toBe('https://a.test/?%74oken=***&a%20key=***&k=1&token=***&token=***');
    expect(maskUrl('https://a.test/?access+token=abc')).toBe('https://a.test/?access+token=***');
    expect(maskUrl('https://a.test/?%E0%A4%A=1&key=2')).toBe('https://a.test/?%E0%A4%A=1&key=***'); // an unreadable name is tested as written
  });
  it('keeps a name without a value and an empty query', () => {
    expect(maskUrl('https://a.test/p?token')).toBe('https://a.test/p?token');
    expect(maskUrl('https://a.test/p?')).toBe('https://a.test/p');
  });
  it('cuts at 2,000 characters after masking, so a long secret never leaves in pieces', () => {
    const long = `https://a.test/p?token=${'s'.repeat(5000)}&other=${'o'.repeat(5000)}`;
    const out = maskUrl(long);
    expect(out).toBe(`https://a.test/p?token=***&other=${'o'.repeat(2000 - 'https://a.test/p?token=***&other='.length)}`);
    expect(out).toHaveLength(MAX_URL);
    expect(out).not.toContain('sss');
  });
  it('keeps only the kind of a data: or blob: address, and gives nothing for one that cannot be read', () => {
    expect(maskUrl('data:text/plain;base64,c2VjcmV0')).toBe('data:');
    expect(maskUrl('blob:https://a.test/1234')).toBe('blob:');
    expect(maskUrl('not a url')).toBe('');
  });
  it('does not hide secrets in the path or under other names (said in the help)', () => {
    expect(maskUrl('https://a.test/users/abc123/data?n=abc123')).toBe('https://a.test/users/abc123/data?n=abc123');
  });
});

describe('AC-11 notes never quote values', () => {
  it('keeps the known harmless reasons whole and cuts any other at its first ": "', () => {
    expect(safeNote('Request body not changed: GET has no body')).toBe('Request body not changed: GET has no body');
    expect(safeNote('Request body not changed: the body cannot be read in a sync request')).toBe('Request body not changed: the body cannot be read in a sync request');
    expect(safeNote('Request body not changed: Unexpected token \'s\', "secret-body" is not valid JSON')).toBe('Request body not changed');
    expect(safeNote('Response body not changed: path /a/b has "pw"')).toBe('Response body not changed');
  });
});

describe('AC-10 and AC-15 checking an item from the page', () => {
  const entry = (over: object = {}) => ({ n: 1, time: 5, method: 'GET', url: 'https://a.test/x', kind: 'fetch', who: 'real', ...over });
  it('accepts an entry and a note, and returns only the allowed fields', () => {
    expect(checkLogItem(entry())).toEqual({ entry: entry() });
    const full = entry({ who: 'mock', mockId: 'm', mockName: 'M', cue: 2, cueType: 'response', status: 503, next: 0 });
    expect(checkLogItem(full)).toEqual({ entry: full });
    expect(checkLogItem(entry({ who: 'missed', reason: 'late' }))).toEqual({ entry: entry({ who: 'missed', reason: 'late' }) });
    expect(checkLogItem({ n: 3, note: 'Request body not changed' })).toEqual({ note: { n: 3, note: 'Request body not changed' } });
  });
  it('refuses headers, bodies and any other key, wrong types, sizes and impossible combinations', () => {
    const bad: unknown[] = [
      null, 5, 'x', [], {}, { n: 1 },
      entry({ headers: { a: 'b' } }), entry({ body: 'x' }), entry({ response: {} }), entry({ origin: 'http://x.test' }), entry({ tabId: 1 }), entry({ notes: ['x'] }),
      entry({ n: -1 }), entry({ n: 1.5 }), entry({ n: '1' }), entry({ time: 'now' }), entry({ time: Infinity }), entry({ method: 'GE T' }), entry({ method: '' }), entry({ method: 'X'.repeat(21) }),
      entry({ url: 5 }), entry({ url: 'x'.repeat(2001) }), entry({ kind: 'beacon' }), entry({ who: 'nobody' }), entry({ who: 'mock' }), entry({ who: 'missed' }),
      entry({ mockId: '' }), entry({ mockId: 'x'.repeat(201) }), entry({ mockName: 5 }), entry({ cue: 0 }), entry({ cueType: 'x' }), entry({ status: 99 }), entry({ status: 600 }), entry({ reason: '' }), entry({ next: -1 }), entry({ next: 1.5 }), entry({ next: '1' }),
      { n: 1, note: '' }, { n: 1, note: 'x'.repeat(201) }, { n: 1, note: 5 }, { n: 1, note: 'a', url: 'x' },
    ];
    for (const b of bad) expect(checkLogItem(b), JSON.stringify(b)?.slice(0, 80)).toBeUndefined();
  });
  it('refuses a __proto__ key and ignores inherited values', () => {
    expect(checkLogItem(JSON.parse('{"n":1,"time":1,"method":"GET","url":"https://a.test/","kind":"fetch","who":"real","__proto__":{"x":1}}'))).toBeUndefined();
    const inherited = Object.create({ n: 1, time: 1, method: 'GET', url: 'https://a.test/', kind: 'fetch', who: 'real' });
    expect(checkLogItem(inherited)).toBeUndefined();
  });
  it('the bridge passes on only text of at most 4 KB with allowed keys, and says its size', () => {
    const text = JSON.stringify(entry());
    expect(decodeLog(text)).toEqual({ item: entry(), bytes: text.length });
    expect(decodeLog(JSON.stringify(entry({ headers: {} })))).toBeUndefined();
    expect(decodeLog(JSON.stringify(entry({ url: 'x'.repeat(5000) })))).toBeUndefined();
    for (const d of [undefined, 5, {}, 'not json', '[]', 'null', '"x"', '{"__proto__":{}}']) expect(decodeLog(d)).toBeUndefined();
    expect(LOG_KEYS).toContain('note');
    expect(channel('a'.repeat(32)).log).toBe(`stubstage:${'a'.repeat(32)}:log`);
  });
});

// --- the engine's entries ---
const API = 'https://shop.test/api/items';
const mk = (id: string, cues: CueDef[], over: Partial<MockDef> = {}): MockDef => ({ id, name: `Mock ${id}`, enabled: true, match: { url: { type: 'contains', value: '/api/' } }, sequence: { pick: 'order', cues }, ...over });
const r = (status: number, over: object = {}): CueDef => ({ type: 'response', status, ...over }) as CueDef;

function setup(mocks: MockDef[] | undefined, options: Parameters<typeof installStage>[1] = {}) {
  const items: (LogPost | LogNote)[] = [];
  const real = vi.fn<typeof fetch>(async () => new Response('real'));
  const page = { fetch: real as typeof fetch, location: { href: 'https://shop.test/page?token=abc' } };
  const stage = installStage(page, { onLog: (i) => void items.push(i), now: () => 42, ...options });
  if (mocks) stage.setMocks(mocks);
  const entries = () => items.filter((i): i is LogPost => 'who' in i);
  const notes = () => items.filter((i): i is LogNote => 'note' in i);
  return { page, real, stage, items, entries, notes };
}

describe('gh-13-14 AC-4 the next cue in the entry', () => {
  const nexts = (entries: LogPost[]) => entries.map((e) => e.next);
  it('order: the cue the next call plays, with repeat, loop, last and real', async () => {
    const a = setup([mk('a', [r(200, { repeat: 2 }), r(201)], { sequence: { pick: 'order', after: 'loop', cues: [r(200, { repeat: 2 }), r(201)] } })]);
    for (let i = 0; i < 4; i++) await a.page.fetch(API);
    expect(nexts(a.entries())).toEqual([1, 2, 1, 1]);
    const b = setup([mk('a', [r(200), r(201)], { sequence: { pick: 'order', after: 'real', cues: [r(200), r(201)] } })]);
    for (let i = 0; i < 3; i++) await b.page.fetch(API);
    expect(nexts(b.entries())).toEqual([2, 0, 0]);
    const c = setup([mk('a', [r(200), r(201)])]);
    for (let i = 0; i < 3; i++) await c.page.fetch(API);
    expect(nexts(c.entries())).toEqual([2, 2, 2]);
  });
  it('call: the cue whose range fits the next call, or the real server', async () => {
    const { page, entries } = setup([mk('a', [], { sequence: { pick: 'call', cues: [r(200, { calls: { from: 1, to: 1 } }), r(201, { calls: { from: 2, to: 2 } })] } })]);
    for (let i = 0; i < 3; i++) await page.fetch(API);
    expect(nexts(entries())).toEqual([2, 0, 0]);
  });
  it('random and time give no next, and neither does a mock without cues', async () => {
    const rnd = setup([mk('a', [r(200), r(201)], { sequence: { pick: 'random', cues: [r(200), r(201)] } })]);
    await rnd.page.fetch(API);
    const time = setup([mk('a', [], { sequence: { pick: 'time', cues: [r(200, { time: { from: 0 } })] } })]);
    await time.page.fetch(API);
    const plain = setup([{ id: 'p', name: 'P', enabled: true, match: { url: { type: 'contains', value: '/api/' } }, response: { status: 200 } } as MockDef]);
    await plain.page.fetch(API);
    for (const s of [rnd, time, plain]) expect(s.entries()[0]).not.toHaveProperty('next');
  });
  it('a real or missed request without a mock has no next', async () => {
    const { page, entries } = setup([mk('a', [r(200)])]);
    await page.fetch('https://shop.test/other');
    expect(entries()[0]).not.toHaveProperty('next');
  });
  it('tab counter: the next is the tally plus one, from the number handed out', async () => {
    const tab = vi.fn(async () => ({ calls: 1, elapsed: 0 }));
    const { page, entries } = setup([mk('a', [r(200), r(201), r(202)], { sequence: { pick: 'order', count: 'tab', cues: [r(200), r(201), r(202)] } })], { tab });
    await page.fetch(API);
    expect(entries()[0]).toMatchObject({ cue: 2, next: 3 });
  });
});

describe('AC-9 and AC-10 one entry for each fetch', () => {
  it('a mocked call says mock, cue number and type, status; nothing else', async () => {
    const { page, entries, real } = setup([mk('a', [r(200, { json: { secret: 1 }, headers: { 'x-s': '1' } }), r(503)])]);
    await page.fetch(`${API}?token=abc&q=1#frag`, { method: 'post', headers: { authorization: 'Bearer x' }, body: 'body-secret' });
    await page.fetch(API);
    expect(entries()).toEqual([
      { n: 1, time: 42, method: 'POST', url: `${API}?token=***&q=1`, kind: 'fetch', who: 'mock', mockId: 'a', mockName: 'Mock a', cue: 1, cueType: 'response', status: 200, next: 2 },
      { n: 2, time: 42, method: 'GET', url: API, kind: 'fetch', who: 'mock', mockId: 'a', mockName: 'Mock a', cue: 2, cueType: 'response', status: 503, next: 2 },
    ]);
    expect(JSON.stringify(entries())).not.toMatch(/Bearer|body-secret|x-s|"secret"/);
    expect(real).not.toHaveBeenCalled();
  });
  it('a call no mock fits goes to the real server and says real, with no status', async () => {
    const { page, entries, real } = setup([mk('a', [r(200)])]);
    const init = { method: 'GET' };
    await page.fetch('https://shop.test/other', init);
    expect(entries()).toEqual([{ n: 1, time: 42, method: 'GET', url: 'https://shop.test/other', kind: 'fetch', who: 'real' }]);
    expect(real).toHaveBeenCalledWith('https://shop.test/other', init);
  });
  it('a call with no mocks at all is logged and not touched', async () => {
    const { page, entries, real } = setup([]);
    const plain = { method: 'put' };
    await page.fetch(new URL('https://shop.test/a?key=1'), plain);
    await page.fetch(new Request('https://shop.test/b', { method: 'DELETE' }));
    expect(entries().map((e) => [e.method, e.url, e.who])).toEqual([['PUT', 'https://shop.test/a?key=***', 'real'], ['DELETE', 'https://shop.test/b', 'real']]);
    expect(real.mock.calls[0]).toEqual([expect.any(URL), plain]);
    expect(real.mock.calls[0]![1]).toBe(plain);
  });
  it('a call that waited for the mocks and got none in 300 ms says missed with the reason, once', async () => {
    const { page, entries, stage } = setup(undefined);
    const first = page.fetch(API);
    await vi.advanceTimersByTimeAsync(300);
    await first;
    expect(entries()).toMatchObject([{ n: 1, who: 'missed', reason: 'The mocks had not arrived in time' }]);
    stage.setMocks([]);
    await page.fetch(API);
    expect(entries().map((e) => e.who)).toEqual(['missed', 'real']);
  });
  it('a call that waited for the mocks and then found no mock, or none at all, says real', async () => {
    const { page, entries, stage } = setup(undefined);
    const a = page.fetch(API);
    const b = page.fetch('https://shop.test/x');
    stage.setMocks([mk('a', [r(200)], { match: { url: { type: 'contains', value: '/api/' } } })]);
    await Promise.all([a, b]);
    expect(entries().map((e) => [e.url, e.who]).sort()).toEqual([[API, 'mock'], ['https://shop.test/x', 'real']]);
    const later = setup(undefined);
    const c = later.page.fetch(API);
    later.stage.setMocks([]);
    await c;
    expect(later.entries().map((e) => e.who)).toEqual(['real']);
  });
  it('a call stopped before a choice says aborted: at once, while waiting for the mocks, and while waiting for a tab counter', async () => {
    const { page, entries, stage } = setup(undefined);
    const done = new AbortController();
    done.abort();
    await expect(page.fetch(API, { signal: done.signal })).rejects.toBeDefined();
    const waiting = new AbortController();
    const p = page.fetch(API, { signal: waiting.signal });
    waiting.abort();
    await expect(p).rejects.toBeDefined();
    expect(entries().map((e) => e.who)).toEqual(['aborted', 'aborted']);
    void stage;
    const slow = setup([mk('t', [r(200)], { sequence: { pick: 'order', count: 'tab', cues: [r(200)] } })], { tab: () => new Promise(() => {}) });
    const counter = new AbortController();
    const q = slow.page.fetch(API, { signal: counter.signal });
    await vi.advanceTimersByTimeAsync(10);
    counter.abort();
    await expect(q).rejects.toBeDefined();
    expect(slow.entries().map((e) => e.who)).toEqual(['aborted']);
  });
  it('a tab counter that does not answer says missed (with the mock) and the request goes to the real server', async () => {
    const { page, entries, real } = setup([mk('t', [r(200)], { sequence: { pick: 'order', count: 'tab', cues: [r(200)] } })], { tab: () => new Promise(() => {}) });
    const p = page.fetch(API);
    await vi.advanceTimersByTimeAsync(1000);
    await p;
    expect(entries()).toMatchObject([{ who: 'missed', mockId: 't', reason: 'The tab counter did not answer in time' }]);
    expect(real).toHaveBeenCalledTimes(1);
  });
  it('a mock whose cue goes to the real server says real, with the mock and cue; faults say mock', async () => {
    const { page, entries } = setup([mk('a', [{ type: 'real' }, { type: 'fault', kind: 'network-error' }])]);
    await page.fetch(API);
    await expect(page.fetch(API)).rejects.toThrow();
    expect(entries()).toMatchObject([
      { who: 'real', mockId: 'a', cue: 1, cueType: 'real' },
      { who: 'mock', mockId: 'a', cue: 2, cueType: 'fault' },
    ]);
    expect(entries()[1]).not.toHaveProperty('status');
  });
  it('parallel calls have one entry each, with their own numbers', async () => {
    const { page, entries } = setup([mk('a', [r(200)])]);
    await Promise.all(Array.from({ length: 50 }, (_, i) => page.fetch(`${API}?i=${i}`)));
    expect(entries().map((e) => e.n).sort((a, b) => a - b)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    expect(new Set(entries().map((e) => e.url)).size).toBe(50);
  });
  it('a note that comes later goes with the same number, and never quotes a value', async () => {
    const { page, entries, notes } = setup([mk('a', [{ type: 'real' }], { request: { body: { type: 'json-patch', ops: [{ op: 'replace', path: '/a', value: 1 }] } } })]);
    await page.fetch(API, { method: 'POST', body: 'not json at all: secret-token-value' });
    expect(entries()).toHaveLength(1);
    expect(notes()).toHaveLength(1);
    expect(notes()[0]!.n).toBe(entries()[0]!.n);
    expect(notes()[0]!.note).toBe('Request body not changed');
    expect(JSON.stringify(notes())).not.toContain('secret-token-value');
  });
  it('a failing log never changes a request', async () => {
    const { page } = setup([mk('a', [r(201)])], {
      onLog: () => {
        throw new Error('log broke');
      },
    });
    expect((await page.fetch(API)).status).toBe(201);
    expect((await page.fetch('https://shop.test/other')).status).toBe(200);
  });
  it('built-ins the page replaced cannot make a request fail (the entry is just not logged)', async () => {
    const { page, entries } = setup([mk('a', [r(204)])]);
    const upper = String.prototype.toUpperCase;
    String.prototype.toUpperCase = () => {
      throw new Error('hostile');
    };
    try {
      expect((await page.fetch(API)).status).toBe(204);
      expect((await page.fetch('https://shop.test/other')).status).toBe(200);
    } finally {
      String.prototype.toUpperCase = upper;
    }
    expect(entries()).toEqual([]);
  });
  it('with no log nothing is tracked and requests behave as before', async () => {
    const real = vi.fn<typeof fetch>(async () => new Response('real'));
    const page = { fetch: real as typeof fetch };
    const stage = installStage(page, {});
    stage.setMocks([mk('a', [r(202)])]);
    expect((await page.fetch(API)).status).toBe(202);
  });
});
