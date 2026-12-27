import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HarGroupSummary } from './har-session';
import { fitsFilter, liveRows, pickRow, recordBlocked, recordSceneName, shownPath } from './record-view';
import { clock, recordFacts } from './text/compose';

// Issue 22c: the words of the recording screens (AC-9, AC-10, AC-11).
const JWT = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiI3In0.ZmFrZS1zaWduYXR1cmU';
const site = { pattern: 'https://shop.test/*', host: 'shop.test' };

describe('recordBlocked (AC-9)', () => {
  it('can start only on an allowed site that is on; says why otherwise', () => {
    expect(recordBlocked({ kind: 'allowed', site, off: false })).toBeUndefined();
    expect(recordBlocked({ kind: 'wider', site, off: false })).toBeUndefined();
    expect(recordBlocked({ kind: 'allowed', site, off: true })).toBe('Turn Stubstage on for this site to record it.');
    expect(recordBlocked({ kind: 'allow', site, off: false })).toBe('Stubstage is not on for this site. Turn it on to record it.');
    for (const s of [{ kind: 'unsupported' }, { kind: 'hidden' }, { kind: 'none' }, undefined] as const) expect(recordBlocked(s)).toBe('Stubstage cannot record this page.');
  });
});

describe('liveRows (AC-10)', () => {
  it('one row per method and path in first-seen order, with calls, statuses, streams and cut bodies', () => {
    const rows = liveRows([
      { kind: 'fetch', method: 'post', url: 'https://shop.test/api/chat?x=1', status: 200, steps: 38 },
      { kind: 'fetch', method: 'GET', url: 'https://shop.test/api/orders/1042', status: 200 },
      { kind: 'xhr', method: 'GET', url: 'https://shop.test/api/orders/1042?fresh=1', status: 503 },
      { kind: 'fetch', method: 'GET', url: 'https://shop.test/api/orders/1042', status: 200 },
      { kind: 'fetch', method: 'GET', url: 'https://shop.test/api/cart', status: 200 },
      { kind: 'fetch', method: 'POST', url: 'https://shop.test/api/payment', status: 402, cut: true, size: 2.4 * 1024 * 1024 },
      { kind: 'fetch', method: 'GET', url: 'https://shop.test/api/ping', status: 0 },
      { kind: 'websocket', method: 'GET', url: 'wss://shop.test/ws', status: 101, steps: 0 },
      { kind: 'fetch', method: 'GET', url: 'chrome-extension://x/y', status: 200 },
    ]);
    expect(rows.map((r) => [r.label, r.sub, r.chips.map((c) => `${c.kind}:${c.text}`)])).toEqual([
      ['POST /api/chat', 'Stream · 38 steps so far, timing kept', ['n:Stream']],
      ['GET /api/orders/1042', '3 calls', ['ok:200', 'bad:503']],
      ['GET /api/cart', '1 call', ['ok:200']],
      ['POST /api/payment', '1 call · body 2.4 MB, cut at 1 MB', ['bad:402']],
      ['GET /api/ping', '1 call', ['bad:Failed']],
      ['WS /ws', 'Stream · 0 steps so far, timing kept', ['n:Stream']],
    ]);
  });

  it('a JWT in the path is never shown; the query is never shown', () => {
    const rows = liveRows([{ kind: 'fetch', method: 'GET', url: `https://shop.test/reset/${JWT}/ok?token=SECRET`, status: 200 }]);
    expect(rows[0]!.label).toBe('GET /reset/:jwt/ok');
    expect(JSON.stringify(rows)).not.toMatch(/SECRET|eyJ/);
  });
});

describe('pickRow (AC-11)', () => {
  const g = (over: Partial<HarGroupSummary>): HarGroupSummary => ({ id: 'x', method: 'GET', path: '/x', calls: 1, statuses: [200], failed: false, removed: [], dropped: 0, ...over });
  it('says what each group becomes, as the design', () => {
    expect(pickRow(g({ steps: 38 }))).toEqual({ sub: '38 steps, timing kept', chips: [{ text: 'Stream', kind: 'n' }] });
    expect(pickRow(g({ calls: 3 }))).toEqual({ sub: 'Same call 3 times, becomes a sequence', chips: [{ text: '3 cues', kind: 'cue' }] });
    expect(pickRow(g({ cut: { size: 2.4 * 1024 * 1024 } }))).toEqual({ sub: 'Body was 2.4 MB, first 1 MB kept', chips: [{ text: 'Cut', kind: 'bad' }] });
    expect(pickRow(g({ cut: {} })).sub).toBe('Body was over 1 MB, first 1 MB kept');
    expect(pickRow(g({}))).toEqual({ sub: '1 call', chips: [] });
    expect(pickRow(g({ steps: 2000, streamCut: true }))).toEqual({ sub: 'First 2000 steps kept, timing kept', chips: [{ text: 'Stream', kind: 'n' }, { text: 'Cut', kind: 'bad' }] });
    expect(pickRow(g({ failed: true, statuses: [] })).chips).toEqual([{ text: 'Failed', kind: 'bad' }]);
  });
});

describe('recordSceneName and the clock (AC-10, AC-11)', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('"<page title or host>, recorded <d Mon>"; the date order follows the browser region (AC-10 of gh-58c2)', () => {
    const when = new Date(2026, 11, 8, 12);
    vi.stubGlobal('navigator', { languages: ['en-US'], language: 'en-US' });
    expect(recordSceneName('Checkout', 'shop.test', when)).toBe('Checkout, recorded Dec 8');
    vi.stubGlobal('navigator', { languages: ['en-GB'], language: 'en-GB' });
    expect(recordSceneName('  Checkout\n – Shop ', 'shop.test', when)).toBe('Checkout – Shop, recorded 8 Dec');
    expect(recordSceneName('', 'shop.test', when)).toBe('shop.test, recorded 8 Dec');
    expect(recordSceneName(undefined, 'shop.test', when)).toBe('shop.test, recorded 8 Dec');
    expect(recordSceneName('x'.repeat(200), 'h', when)).toMatch(/^x{79}…, recorded 8 Dec$/);
  });
  it('m:ss', () => {
    expect([0, 999, 42_000, 58_900, 61_000, 3_600_000].map(clock)).toEqual(['0:00', '0:00', '0:42', '0:58', '1:01', '60:00']);
    expect(recordFacts(58_000, 23, 6)).toBe('0:58 · 23 requests · 6 kinds');
    expect(recordFacts(1_000, 1, 1)).toBe('0:01 · 1 request · 1 kind');
  });
});

describe('#227 AC-16 GraphQL rows', () => {
  const head = (operationName?: string, method = 'POST') => ({ kind: 'fetch' as const, method, url: 'https://shop.test/graphql', status: 200, ...(operationName === undefined ? {} : { operationName }) });
  it('one live row per operation, labelled as the mock will be named', () => {
    const rows = liveRows([head('GetCart'), head('GetUser'), head('GetCart'), head()]);
    expect(rows.map((r) => [r.key, r.label, r.sub])).toEqual([
      ['POST /graphql GetCart', 'POST /graphql GetCart', '2 calls'],
      ['POST /graphql GetUser', 'POST /graphql GetUser', '1 call'],
      ['POST /graphql', 'POST /graphql', '1 call'],
    ]);
  });
  it('a name the rule refuses does not split the row', () => {
    expect(liveRows([head(JWT), head('  '), head('A', 'GET')]).map((r) => r.label)).toEqual(['POST /graphql', 'GET /graphql']);
  });
  it('the filter matches the path and the operation name, any case (AC-17)', () => {
    const g: HarGroupSummary = { id: 'POST /graphql GetCart', method: 'POST', path: '/graphql', operationName: 'GetCart', calls: 1, statuses: [200], failed: false, removed: [], dropped: 0 };
    expect(['', ' getcart ', 'GRAPH', 'user'].map((q) => fitsFilter(g, q))).toEqual([true, true, true, false]);
    expect(shownPath(g)).toBe('/graphql GetCart');
    expect(shownPath({ ...g, operationName: undefined })).toBe('/graphql');
  });
});
