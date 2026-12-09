import { describe, expect, it } from 'vitest';
import { encode } from '@stubstage/core';
import { handleMessage, type MessageDeps, type Sender } from './messages';

const ID = 'ext';
const BASE = 'chrome-extension://ext/';
const mk = (id: string, over: object = {}) => ({ id, enabled: true, match: {}, sequence: { pick: 'order', count: 'tab', cues: [{ type: 'response', status: 200 }] }, ...over });

function deps(live: unknown = encode([mk('t')] as never), extra: Partial<MessageDeps> = {}) {
  const calls: string[] = [];
  const d: MessageDeps = {
    id: ID,
    base: BASE,
    readLive: async () => live,
    readOff: async () => [],
    answered: (tab, from, items) => void calls.push(`answered ${tab} ${from.frame} ${from.doc ?? '-'} ${from.parent ?? '-'} ${from.site ?? '-'} ${items.length}`),
    tick: async (tab, mock, key) => (calls.push(`tick ${tab} ${mock} ${key}`), { calls: 0, elapsed: 0 }),
    restart: async (tab, mock) => void calls.push(`restart ${tab} ${mock ?? '*'}`),
    missed: (tab, from) => void calls.push(`missed ${tab} ${from.frame}`),
    log: (tab, frame, origin, items) => void calls.push(`log ${tab} ${frame} ${origin} ${items.length}`),
    clearLog: async (tab) => void calls.push(`clearLog ${tab}`),
    ...extra,
  };
  return { d, calls };
}
const script: Sender = { id: ID, url: 'http://a.test/page', tab: { id: 7 } };
const extPage: Sender = { id: ID, url: BASE + 'popup.html' };

describe('worker messages (AC-13)', () => {
  it('ignores a sender that is not this extension', async () => {
    const { d, calls } = deps();
    for (const sender of [{ ...script, id: 'other' }, { ...script, id: undefined }, { ...extPage, id: 'other' }] as Sender[]) {
      for (const m of [{ type: 'missed' }, { type: 'tick', mock: 't', key: '' }, { type: 'restart', tabId: 7 }]) expect(handleMessage(m, sender, d)).toBeUndefined();
    }
    expect(calls).toEqual([]);
  });
  it('ignores unknown types and wrong shapes', async () => {
    const { d, calls } = deps();
    for (const m of [undefined, null, 'missed', 5, [], {}, { type: 'x' }, { type: 5 }, { type: 'store' }, { type: 'save', file: {} }, { type: 'missed', extra: 1 }, { type: 'tick', mock: 't' }, { type: 'tick', mock: 1, key: '' }, { type: 'tick', mock: 't', key: '', extra: 1 }, { type: 'tick', mock: 't', key: '', tabId: 9 }])
      expect(handleMessage(m, script, d), JSON.stringify(m)).toBeUndefined();
    for (const m of [{ type: 'restart' }, { type: 'restart', tabId: '7' }, { type: 'restart', tabId: 1.5 }, { type: 'restart', tabId: 7, mock: 1 }, { type: 'restart', tabId: 7, x: 1 }])
      expect(handleMessage(m, extPage, d), JSON.stringify(m)).toBeUndefined();
    expect(calls).toEqual([]);
  });
  it('lets a content script send only missed and tick; the tab comes from the sender', async () => {
    const { d, calls } = deps();
    expect(handleMessage({ type: 'missed' }, script, d)).toBeUndefined();
    expect(calls).toEqual(['missed 7 0']);
    await expect(handleMessage({ type: 'tick', mock: 't', key: 'k' }, script, d)).resolves.toEqual({ calls: 0, elapsed: 0 });
    expect(calls).toEqual(['missed 7 0', 'tick 7 t k']);
    // no tab: nothing
    expect(handleMessage({ type: 'missed' }, { id: ID, url: 'http://a.test/' }, d)).toBeUndefined();
    expect(handleMessage({ type: 'tick', mock: 't', key: 'k' }, { id: ID, url: 'http://a.test/' }, d)).toBeUndefined();
  });
  it('lets a content script send "log" in batches: tab, frame and origin come from the sender (AC-15)', () => {
    const { d, calls } = deps();
    const entries = [{ n: 1 }, { n: 2 }];
    expect(handleMessage({ type: 'log', entries }, { ...script, frameId: 3, documentId: 'doc-a' }, d)).toBeUndefined();
    expect(handleMessage({ type: 'log', entries }, { ...script, frameId: 3 }, d)).toBeUndefined();
    // a tab, frame or origin written into the message is not allowed, and the sender's are used anyway
    expect(handleMessage({ type: 'log', entries, tabId: 9 }, script, d)).toBeUndefined();
    expect(handleMessage({ type: 'log', entries, origin: 'http://evil.test' }, script, d)).toBeUndefined();
    expect(calls.filter((c) => c.startsWith('log'))).toEqual(['log 7 doc-a http://a.test 2', 'log 7 3 http://a.test 2']);
  });
  it('ignores badly shaped, too many or too big log messages, and log from other senders (AC-15)', () => {
    const { d, calls } = deps();
    for (const m of [{ type: 'log' }, { type: 'log', entries: 'x' }, { type: 'log', entries: {} }, { type: 'log', entries: [], more: 1 }, { type: 'log', entries: new Array(2001).fill({ n: 1 }) }, { type: 'log', entries: ['x'.repeat(65536)] }])
      expect(handleMessage(m, script, d), JSON.stringify(m).slice(0, 40)).toBeUndefined();
    expect(handleMessage({ type: 'log', entries: [] }, { id: ID, url: 'http://a.test/' }, d)).toBeUndefined(); // no tab
    expect(handleMessage({ type: 'log', entries: [] }, { ...script, id: 'other' }, d)).toBeUndefined();
    expect(handleMessage({ type: 'log', entries: [] }, { ...script, url: undefined }, d)).toBeUndefined();
    expect(handleMessage({ type: 'log', entries: [] }, { ...extPage, tab: { id: 1 } }, d)).toBeUndefined(); // an extension page does not write the log
    expect(handleMessage({ type: 'log', entries: [] }, { ...script, url: 'not a url' }, d)).toBeUndefined();
    expect(calls).toEqual([]);
    // exactly 64 KB is the largest message
    expect(handleMessage({ type: 'log', entries: ['x'.repeat(65536 - 29)] }, script, d)).toBeUndefined();
    expect(calls).toEqual(['answered 7 0 - - http://a.test/* 1', 'log 7 0 http://a.test 1']);
  });
  it('lets only an extension page clear the log (AC-12, AC-15)', async () => {
    const { d, calls } = deps();
    expect(handleMessage({ type: 'clearLog', tabId: 7 }, script, d)).toBeUndefined();
    for (const m of [{ type: 'clearLog' }, { type: 'clearLog', tabId: '7' }, { type: 'clearLog', tabId: 7, x: 1 }]) expect(handleMessage(m, extPage, d)).toBeUndefined();
    expect(calls).toEqual([]);
    await handleMessage({ type: 'clearLog', tabId: 7 }, extPage, d);
    expect(calls).toEqual(['clearLog 7']);
  });
  it('refuses "start again" from a content script and accepts it from an extension page (the restart guard)', async () => {
    const { d, calls } = deps();
    expect(handleMessage({ type: 'restart', tabId: 7 }, script, d)).toBeUndefined();
    expect(handleMessage({ type: 'restart', tabId: 7, mock: 't' }, { ...script, url: 'http://a.test/' + BASE }, d)).toBeUndefined();
    expect(handleMessage({ type: 'restart', tabId: 7 }, { id: ID, tab: { id: 7 } }, d)).toBeUndefined(); // no address
    expect(calls).toEqual([]);
    await handleMessage({ type: 'restart', tabId: 7, mock: 't' }, extPage, d);
    await handleMessage({ type: 'restart', tabId: 8 }, extPage, d);
    expect(calls).toEqual(['restart 7 t', 'restart 8 *']);
    // an extension page is not a content script: it may not report or take call numbers
    expect(handleMessage({ type: 'missed' }, { ...extPage, tab: { id: 3 } }, d)).toBeUndefined();
    expect(handleMessage({ type: 'tick', mock: 't', key: '' }, { ...extPage, tab: { id: 3 } }, d)).toBeUndefined();
  });
});

describe('taking a call number (AC-14)', () => {
  const ask = (live: unknown, sender: Sender = script, mock = 't') => {
    const { d, calls } = deps(live);
    return { calls, result: handleMessage({ type: 'tick', mock, key: 'k' }, sender, d)! };
  };
  it('refuses a mock that is not there (off or in a scene that is off), has no count: tab, or is unknown', async () => {
    for (const live of [encode([] as never), encode([mk('t', { enabled: false })] as never), encode([mk('t', { sequence: { pick: 'order', cues: [{ type: 'response', status: 200 }] } })] as never), encode([mk('t', { sequence: { pick: 'order', count: 'page', cues: [{ type: 'response', status: 200 }] } })] as never), encode([mk('t', { sequence: undefined })] as never), null, 'garbage', 5]) {
      const { calls, result } = ask(live);
      await expect(result).resolves.toBeUndefined();
      expect(calls).toEqual([]);
    }
    const { calls, result } = ask(encode([mk('t')] as never), script, 'other');
    await expect(result).resolves.toBeUndefined();
    expect(calls).toEqual([]);
  });
  it('refuses a mock that would not be sent to the sender site', async () => {
    const other = encode([mk('t', { match: { pageUrl: { type: 'exact', value: 'http://b.test/' } } })] as never);
    const { calls, result } = ask(other);
    await expect(result).resolves.toBeUndefined();
    expect(calls).toEqual([]);
    const same = ask(encode([mk('t', { match: { pageUrl: { type: 'wildcard', value: 'http://a.test/*' } } })] as never));
    await expect(same.result).resolves.toEqual({ calls: 0, elapsed: 0 });
    // a sender address that is not a URL
    await expect(ask(encode([mk('t')] as never), { ...script, url: 'nonsense' }).result).resolves.toBeUndefined();
  });
  it('does not wait for ever when the page copy cannot be read', async () => {
    const hang = deps(undefined, { readLive: () => new Promise(() => {}) });
    await expect(handleMessage({ type: 'tick', mock: 't', key: 'k' }, script, hang.d)).resolves.toBeUndefined();
    const bad = deps(undefined, { readLive: () => Promise.reject(new Error('no')) });
    await expect(handleMessage({ type: 'tick', mock: 't', key: 'k' }, script, bad.d)).resolves.toBeUndefined();
    expect([...hang.calls, ...bad.calls]).toEqual([]);
  });
});

describe('gh-13-14 messages', () => {
  it('AC-3: a tab call number is refused for a site that is off, and each frame follows its own site', async () => {
    const off = deps(encode([mk('t')] as never), { readOff: async () => ['http://a.test/*'] });
    await expect(handleMessage({ type: 'tick', mock: 't', key: 'k' }, script, off.d)).resolves.toBeUndefined();
    expect(off.calls).toEqual([]);
    // a frame of another site, in the same tab, still gets numbers; so does the same host on another port
    await expect(handleMessage({ type: 'tick', mock: 't', key: 'k' }, { ...script, url: 'http://b.test/x', frameId: 2 }, off.d)).resolves.toEqual({ calls: 0, elapsed: 0 });
    await expect(handleMessage({ type: 'tick', mock: 't', key: 'k' }, { ...script, url: 'http://a.test:8080/x' }, off.d)).resolves.toBeUndefined();
    await expect(handleMessage({ type: 'tick', mock: 't', key: 'k' }, { ...script, url: 'https://a.test/x' }, off.d)).resolves.toEqual({ calls: 0, elapsed: 0 });
  });
  it('AC-3: an unreadable off list counts as empty', async () => {
    const { d } = deps(encode([mk('t')] as never), { readOff: () => Promise.reject(new Error('x')) });
    await expect(handleMessage({ type: 'tick', mock: 't', key: 'k' }, script, d)).resolves.toEqual({ calls: 0, elapsed: 0 });
  });
  it('AC-8: the counts get the frame, document, parent document and site from the sender only', () => {
    const { d, calls } = deps();
    handleMessage({ type: 'log', entries: [] }, { ...script, frameId: 2, documentId: 'd2', parentDocumentId: 'd1' }, d);
    handleMessage({ type: 'missed' }, { ...script, frameId: 0, documentId: 'd1' }, d);
    expect(calls).toContain('answered 7 2 d2 d1 http://a.test/* 0');
    expect(calls).toContain('missed 7 0');
    // forged: a document or tab in the message is not allowed
    expect(handleMessage({ type: 'log', entries: [], documentId: 'x' }, script, d)).toBeUndefined();
    expect(handleMessage({ type: 'missed', documentId: 'x' }, script, d)).toBeUndefined();
  });
  it('AC-8: an extension page cannot send counts', () => {
    const { d, calls } = deps();
    handleMessage({ type: 'log', entries: [{ n: 1 }] }, { ...extPage, tab: { id: 1 } }, d);
    expect(calls).toEqual([]);
  });
});

describe('issue 29 AC-15: no message reaches the key store', () => {
  it('key-store messages get no reply and no effect, from a content script or an extension page', () => {
    const { d, calls } = deps();
    const kinds = ['status', 'setKey', 'getKey', 'createPassphrase', 'unlock', 'lock', 'changePassphrase', 'forget', 'forgetAllSaved', 'key', 'keys'];
    for (const type of kinds)
      for (const sender of [script, extPage])
        for (const m of [{ type }, { type, provider: 'openrouter' }, { type, provider: 'openrouter', key: 'sk-x', save: true }, { type, passphrase: 'x'.repeat(12) }])
          expect(handleMessage(m, sender, d), `${type} ${sender.url}`).toBeUndefined();
    expect(calls).toEqual([]);
  });
});
