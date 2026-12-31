import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { exportText, planImport, previewImport, SENSITIVE_MARK, sensitiveHeadersOf, type MockDef, type MockFile, type NetRule } from '@stubstage/core/format';
import { entryOf, heldIds, neededEntries, parseConfirmed, pruned } from './confirmations';
import { CONFIRM_KEY, DATA_KEY } from './keys';
import { listView } from './panel-view';
import { logWarning } from './log-view';
import type { Stored } from './request-log';
import { NET_KEY, netSync, type NetApi, type NetStatus } from './net-sync';
import { networkView, warnView } from './network-view';
import { createStore, heldAfterImport, LIVE_KEY, type StoreApi } from './store';
import { text as ui } from './text/text';

// gh-55: a mock that sends requests to another site waits for a confirm.

const A = 'http://a.test';
const mk = (id: string, over: Partial<MockDef> = {}): MockDef => ({ id, name: `Mock ${id}`, enabled: true, match: { url: { type: 'exact', value: `${A}/${id}` } }, ...over });
const away = (id: string, to = 'https://evil.test/x', over: Partial<MockDef> = {}) => mk(id, { request: { redirect: to, headers: [{ op: 'set', name: 'x-away', value: 'SECRET' }] }, ...over });
const home = (id: string) => mk(id, { request: { redirect: `${A}/other`, headers: [{ op: 'set', name: 'x-h', value: '1' }] } });
const file = (...mocks: MockDef[]): MockFile => ({ version: 1, mocks, scenes: [] });
const access = { origins: [`${A}/*`, 'https://evil.test/*'], off: [] };

describe('#253 AC-6: an id that cannot become text', () => {
  it('still warns, as not confirmed', () => {
    const w = warnView(away('a', 'https://evil.test/x', { id: { toString: null } as unknown as string }), ['a|https://evil.test'])!;
    expect(w.confirmed).toBe(false);
  });
});

describe('AC-4, D4: the words', () => {
  it('names the destination, says what may go there, never that it was sent', () => {
    const w = warnView(away('a'), [])!;
    expect(w.title).toBe('Warning');
    expect(w.text).toBe('Requests this mock changes go to https://evil.test, a different site. They may carry their body and login headers (cookies, Authorization) to https://evil.test.');
    expect(w.text).not.toMatch(/\bwas sent\b|\bwere sent\b|\bsent to\b/);
    expect(w.chip).toBe('Goes to https://evil.test');
    expect(w.confirm).toEqual({ text: 'Confirm https://evil.test', label: 'Confirm https://evil.test for mock Mock a' });
  });
  it('unknown: says it cannot be known, names no host it does not know', () => {
    const w = warnView(away('a', 'https://evil.test/x', { match: { url: { type: 'contains', value: '/a' } } }), [])!;
    expect(w.text).toContain('Stubstage cannot know');
    expect(w.text).toContain('https://evil.test');
    const none = warnView(mk('a', { match: { url: { type: 'contains', value: '/a' } }, request: { replaceUrl: { find: 'a', with: 'b' } } }), [])!;
    expect(none.text).toBe('Stubstage cannot know where requests this mock changes go. They may carry their body and login headers (cookies, Authorization) to another site.');
    expect(none.text).not.toMatch(/https?:|\.test/);
    expect(none.confirm.text).toBe('Confirm an unknown site');
  });
  it('local: softer, named, on this computer', () => {
    const w = warnView(away('a', 'http://127.0.0.1:3000/x'), [])!;
    expect(w.text).toBe('Requests this mock changes go to http://127.0.0.1:3000, on this computer.');
    expect(w.text).not.toMatch(/login|Authorization|cookie/i);
  });
  it('AC-14: a mock on the same site shows nothing', () => {
    expect(warnView(home('a'), [])).toBeUndefined();
    expect(warnView(mk('a', { request: { query: { set: { q: '1' } } } }), [])).toBeUndefined();
  });
});

describe('D1, AC-9: the confirmation list', () => {
  it('missing or broken counts as nothing confirmed', () => {
    for (const x of [undefined, null, 'a|b', 5, {}, { 0: 'x' }]) expect(parseConfirmed(x)).toEqual([]);
    expect(parseConfirmed(['a|https://evil.test', 5, null, 'a|https://evil.test'])).toEqual(['a|https://evil.test']);
  });
  it('holds only warned mocks that are not confirmed for this destination', () => {
    const f = file(away('a'), away('b', 'https://b.test/'), home('c'), mk('d'));
    expect([...heldIds(f, [])].sort()).toEqual(['a', 'b']);
    expect([...heldIds(f, [entryOf('a', 'https://evil.test'), entryOf('b', 'https://evil.test'), entryOf('c', 'x')])]).toEqual(['b']);
    const unknown = away('a', 'https://evil.test/x', { match: { url: { type: 'contains', value: 'x' } }, request: { replaceUrl: { find: 'x', with: 'y' } } });
    expect([...heldIds(file(unknown), neededEntries(unknown))]).toEqual([]);
    // A1: the bare word is no wildcard.
    expect([...heldIds(file(unknown), [entryOf('a', 'unknown'), entryOf('a', 'unknown:')])]).toEqual(['a']);
  });
  it('A2: several entries per mock; a save prunes only the mocks it saved or deleted', () => {
    const f = file(away('a'), away('b', 'https://b.test/'), home('c'));
    const list = [entryOf('a', 'https://evil.test'), entryOf('a', 'https://old.test'), entryOf('b', 'https://evil.test'), entryOf('gone', 'https://evil.test')];
    expect(pruned(f, list, [])).toEqual(list); // another mock was saved
    expect(pruned(f, list, ['a'])).toEqual([entryOf('a', 'https://evil.test'), entryOf('b', 'https://evil.test'), entryOf('gone', 'https://evil.test')]);
    expect(pruned(f, list, ['b', 'gone'])).toEqual([entryOf('a', 'https://evil.test'), entryOf('a', 'https://old.test')]);
    expect(pruned(f, list, ['a'], entryOf('a', 'https://evil.test'))).toEqual([entryOf('a', 'https://evil.test'), entryOf('b', 'https://evil.test'), entryOf('gone', 'https://evil.test')]);
  });
  it('the key is never in an export', () => {
    const f = file(away('a'));
    expect(exportText(f)).not.toContain(CONFIRM_KEY);
    expect(exportText(f)).not.toContain('confirm');
  });
  it('is never read or written by the page script or the bridge', () => {
    for (const name of ['../entrypoints/page.content.ts', '../entrypoints/bridge.content.ts', './messages.ts']) {
      const text = readFileSync(new URL(name, import.meta.url), 'utf8');
      expect(text, name).not.toMatch(/CONFIRM_KEY|stubstage:confirmed|confirmations/);
    }
  });
});

describe('AC-5: the rule planner waits for the confirm', () => {
  it('no rule and the reason for an unconfirmed off-site mock; a confirmed one gets its rule; others are never held', () => {
    const f = file(away('a'), home('b'));
    const held = networkView(f, access, { refused: {} }, []);
    expect(held.rows.map((r) => [r.id, r.lines])).toEqual([['a', ['Waiting for you to confirm https://evil.test']], ['b', []]]);
    expect(held.rows[0]!.confirm).toEqual({ keys: ['https://evil.test'], text: 'Confirm https://evil.test', label: 'Confirm https://evil.test for mock Mock a' });
    expect(held.rows[1]!.confirm).toBeUndefined();
    const ok = networkView(f, access, { refused: {} }, [entryOf('a', 'https://evil.test')]);
    expect(ok.rows.map((r) => r.lines)).toEqual([[], []]);
    expect(JSON.stringify(held)).not.toContain('SECRET');
  });
  it('a held mock does not clash with others', () => {
    const f = file(away('a', 'https://evil.test/x', { match: { url: { type: 'exact', value: `${A}/x` } } }), mk('b', { match: { url: { type: 'exact', value: `${A}/x` } }, request: { query: { set: { a: '1' } } } }));
    expect(networkView(f, access, { refused: {} }, []).rows.map((r) => r.clashes.length)).toEqual([0, 0]);
    expect(networkView(f, access, { refused: {} }, [entryOf('a', 'https://evil.test')]).rows.map((r) => r.clashes.length)).toEqual([1, 1]);
  });

  function rig(local: Record<string, unknown>) {
    const state = { rules: [] as NetRule[], session: {} as Record<string, unknown> };
    const api: NetApi = {
      local: { get: async () => structuredClone(local) },
      session: { get: async () => ({}), set: async (items) => void Object.assign(state.session, items) },
      permissions: { getAll: async () => ({ origins: access.origins }) },
      rules: {
        getDynamicRules: async () => structuredClone(state.rules),
        isRegexSupported: async () => ({ isSupported: true }),
        updateDynamicRules: async ({ addRules }) => void (state.rules = structuredClone(addRules)),
      },
    };
    return { state, sync: netSync(api) };
  }
  it('the worker makes no rule until confirmed, and none after the destination changes', async () => {
    const local: Record<string, unknown> = { [DATA_KEY]: file(away('a'), home('b')) };
    const r = rig(local);
    await r.sync();
    const owners = () => r.state.rules.filter((x) => x.action.type !== 'allow').map((x) => (x.action.type === 'redirect' && 'url' in x.action.redirect ? x.action.redirect.url.split('#')[0] : x.action.type));
    expect(owners()).toEqual([`${A}/other`, 'modifyHeaders']);
    local[CONFIRM_KEY] = [entryOf('a', 'https://evil.test')];
    await r.sync();
    expect(owners()).toEqual(['https://evil.test/x', 'modifyHeaders', `${A}/other`, 'modifyHeaders']);
    local[DATA_KEY] = file(away('a', 'https://worse.test/x'), home('b'));
    await r.sync();
    expect(owners()).toEqual([`${A}/other`, 'modifyHeaders']);
    // Broken storage: nothing confirmed.
    local[CONFIRM_KEY] = 'broken';
    local[DATA_KEY] = file(away('a'), home('b'));
    await r.sync();
    expect(owners()).toEqual([`${A}/other`, 'modifyHeaders']);
    // The destination never goes into the worker's report.
    expect(JSON.stringify(r.state.session[NET_KEY] as NetStatus)).not.toContain('evil');
  });
});

/** Fake storage that copies values like the real one and can be made to fail. */
function fake(data: MockFile, confirmed?: unknown) {
  const mem = new Map<string, unknown>([[DATA_KEY, structuredClone(data)]]);
  if (confirmed !== undefined) mem.set(CONFIRM_KEY, confirmed);
  const state = { failWith: undefined as Error | undefined, failRead: false };
  let n = 0;
  const api: StoreApi = {
    storage: {
      get: async (key) => {
        const keys = [key].flat();
        if (state.failRead && keys.includes(CONFIRM_KEY)) throw new Error('unreadable');
        return Object.fromEntries(keys.filter((k) => mem.has(k)).map((k) => [k, structuredClone(mem.get(k))]));
      },
      remove: async (key) => void mem.delete(key),
      set: async (items) => {
        if (state.failWith) throw state.failWith;
        for (const [k, v] of Object.entries(items)) mem.set(k, structuredClone(v));
      },
    },
    newId: () => `new-${++n}`,
  };
  return { mem, state, store: createStore(api) };
}
const saved = (mem: Map<string, unknown>) => mem.get(DATA_KEY) as MockFile;

describe('AC-7: Confirm', () => {
  it('stores the confirmation and turns the mock on, in one write', async () => {
    const { mem, store } = fake(file(away('a', 'https://evil.test/x', { enabled: false })));
    const r = await store.confirm('a', ['https://evil.test']);
    expect(r).toMatchObject({ ok: true, value: { id: 'a', enabled: true } });
    expect(mem.get(CONFIRM_KEY)).toEqual(['a|https://evil.test']);
    expect(saved(mem).mocks[0]!.enabled).toBe(true);
    expect(JSON.parse(mem.get(LIVE_KEY) as string).map((m: MockDef) => m.id)).toEqual(['a']);
  });
  it('another destination than the saved one, or a missing mock, is refused and changes nothing', async () => {
    const { mem, store } = fake(file(away('a', 'https://evil.test/x', { enabled: false })), ['b|https://b.test']);
    const before = JSON.stringify([...mem]);
    expect(await store.confirm('a', ['https://draft.test'])).toMatchObject({ ok: false, error: { type: 'conflict' } });
    expect(await store.confirm('new', ['https://evil.test'])).toMatchObject({ ok: false, error: { type: 'not-found' } });
    expect(JSON.stringify([...mem])).toBe(before);
  });
  it('A2: Save and confirm writes the draft (on) and its confirmation in one write; the old destination entry of that mock goes', async () => {
    const { mem, state, store } = fake(file(away('a'), away('b')), ['a|https://evil.test', 'b|https://evil.test']);
    const draft = away('a', 'https://draft.test/x', { enabled: false });
    expect(await store.saveAndConfirm(away('a', 'https://stale.test/'), draft, ['https://draft.test'])).toMatchObject({ ok: false, error: { type: 'conflict' } }); // changed elsewhere
    expect(await store.saveAndConfirm(away('b'), draft, ['https://draft.test'])).toMatchObject({ ok: false, error: { type: 'invalid' } }); // the id cannot change
    expect(await store.saveAndConfirm(away('a'), draft, ['https://other.test'])).toMatchObject({ ok: false, error: { type: 'conflict' } }); // wrong key
    state.failWith = new Error('disk on fire');
    const before = JSON.stringify([...mem]);
    expect((await store.saveAndConfirm(away('a'), draft, ['https://draft.test'])).ok).toBe(false);
    expect(JSON.stringify([...mem])).toBe(before);
    state.failWith = undefined;
    expect(await store.saveAndConfirm(away('a'), draft, ['https://draft.test'])).toMatchObject({ ok: true, value: { id: 'a', enabled: true } });
    expect(mem.get(CONFIRM_KEY)).toEqual(['b|https://evil.test', 'a|https://draft.test']);
    expect(saved(mem).mocks[0]).toMatchObject({ enabled: true, request: { redirect: 'https://draft.test/x' } });
    // A new mock.
    expect((await store.saveAndConfirm(undefined, away('n'), ['https://evil.test'])).ok).toBe(true);
    expect(saved(mem).mocks.map((m) => m.id)).toEqual(['a', 'b', 'n']);
    expect(mem.get(CONFIRM_KEY)).toEqual(['b|https://evil.test', 'a|https://draft.test', 'n|https://evil.test']);
  });
  it('nit 1: an unreadable list refuses the confirm and wipes nothing', async () => {
    const { mem, state, store } = fake(file(away('a', 'https://evil.test/x', { enabled: false })), ['b|https://b.test']);
    state.failRead = true;
    expect(await store.confirm('a', ['https://evil.test'])).toMatchObject({ ok: false, error: { type: 'read-failed', message: ui.store.confirmUnreadable } });
    expect(await store.saveAndConfirm(undefined, away('n'), ['https://evil.test'])).toMatchObject({ ok: false, error: { type: 'read-failed' } });
    expect(mem.get(CONFIRM_KEY)).toEqual(['b|https://b.test']);
    expect(saved(mem).mocks[0]!.enabled).toBe(false);
  });
  it('a failed write shows an error and changes nothing', async () => {
    const { mem, state, store } = fake(file(away('a', 'https://evil.test/x', { enabled: false })));
    const before = JSON.stringify([...mem]);
    state.failWith = new Error('disk on fire');
    expect(await store.confirm('a', ['https://evil.test'])).toMatchObject({ ok: false, error: { type: 'write-failed' } });
    expect(JSON.stringify([...mem])).toBe(before);
  });
});

describe('AC-8: stale confirmations go on the next save of that mock', () => {
  it('a changed destination, a deleted mock; others stay, also when another mock is saved', async () => {
    const { mem, store } = fake(file(away('a'), away('b'), home('c')), ['a|https://evil.test', 'a|https://old.test', 'b|https://evil.test']);
    expect((await store.updateMock(home('c'), { ...home('c'), name: 'C2' })).ok).toBe(true);
    expect((await store.moveMock('c', 0)).ok).toBe(true);
    expect(mem.get(CONFIRM_KEY)).toEqual(['a|https://evil.test', 'a|https://old.test', 'b|https://evil.test']);
    expect(await store.updateMock(away('a'), away('a', 'https://worse.test/'))).toMatchObject({ ok: true });
    expect(mem.get(CONFIRM_KEY)).toEqual(['b|https://evil.test']);
    await store.deleteMock('b');
    expect(mem.get(CONFIRM_KEY)).toEqual([]);
  });
  it('a copy has a new id: not confirmed', async () => {
    const { mem, store } = fake(file(away('a')), ['a|https://evil.test']);
    await store.copyMock('a');
    expect(mem.get(CONFIRM_KEY)).toEqual(['a|https://evil.test']);
    expect([...heldIds(saved(mem), parseConfirmed(mem.get(CONFIRM_KEY)))]).toEqual(['new-1']);
  });
  it('unreadable storage: saves still work and the list is left alone', async () => {
    const { mem, state, store } = fake(file(away('a')), ['a|https://evil.test', 'gone|x']);
    state.failRead = true;
    expect((await store.updateMock(away('a'), away('a', 'https://worse.test/'))).ok).toBe(true);
    expect(mem.get(CONFIRM_KEY)).toEqual(['a|https://evil.test', 'gone|x']);
  });
});

describe('A1 (R-1): a confirmed unknown destination does not cover another one', () => {
  const rep = (to: string, enabled = true) => mk('m1', { enabled, match: { url: { type: 'contains', value: 'app.test' } }, request: { replaceUrl: { find: 'app.test', with: to } } });
  it('changed by import: held and switched off', async () => {
    const base = file(rep('staging.test'));
    const key = neededEntries(rep('staging.test'))[0]!;
    expect(key).toMatch(/^m1\|unknown:[0-9a-f]{64}$/);
    const { mem, store } = fake(base, [key]);
    expect([...heldIds(base, [key])]).toEqual([]);
    expect((await store.importFile(base, file(rep('evil.test')), { 'mock:m1': 'replace' })).ok).toBe(true);
    expect(saved(mem).mocks[0]).toMatchObject({ enabled: false, request: { replaceUrl: { with: 'evil.test' } } });
    expect([...heldIds(saved(mem), parseConfirmed(mem.get(CONFIRM_KEY)))]).toEqual(['m1']);
    expect(heldAfterImport(base, file(rep('evil.test')), [key]).map((m) => m.id)).toEqual(['m1']);
  });
  it('changed by an edit (form or JSON): held', async () => {
    const key = neededEntries(rep('staging.test'))[0]!;
    const { mem, store } = fake(file(rep('staging.test')), [key]);
    expect((await store.updateMock(rep('staging.test'), rep('evil.test'))).ok).toBe(true);
    expect(saved(mem).mocks[0]!.enabled).toBe(true);
    expect([...heldIds(saved(mem), parseConfirmed(mem.get(CONFIRM_KEY)))]).toEqual(['m1']);
    expect(networkView(saved(mem), access, { refused: {} }, parseConfirmed(mem.get(CONFIRM_KEY))).rows[0]!.lines).toEqual(['Waiting for you to confirm an unknown site']);
  });
});

describe('D3, AC-6: import turns unconfirmed off-site mocks off', () => {
  it('new, replaced and copied ones; confirmed and same-site ones keep their state', async () => {
    const base = file(away('r'), away('k'), away('c'));
    const incoming = file(away('n'), away('r', 'https://worse.test/'), away('k'), away('c', 'https://evil.test/y'), home('h'));
    const { mem, store } = fake(base, ['r|https://evil.test', 'k|https://evil.test', 'c|https://evil.test']);
    const r = await store.importFile(base, incoming, { 'mock:r': 'replace', 'mock:c': 'copy' });
    expect(r.ok).toBe(true);
    expect(saved(mem).mocks.map((m) => [m.id, m.enabled])).toEqual([['r', false], ['k', true], ['c', true], ['n', false], ['new-1', false], ['h', true]]);
  });
  it('the preview count is the same list', () => {
    const base = file();
    const incoming = file(away('a'), away('b'), home('h'));
    const plan = planImport(base, incoming, {});
    expect(heldAfterImport(base, plan.file, ['b|https://evil.test']).map((m) => m.id)).toEqual(['a']);
    expect(ui.offsite.importButton({ n: 0 })).toBe('Confirm import');
    expect(ui.offsite.importButton({ n: 1 })).toBe('Confirm import (1 mock will wait for your confirm, switched off)');
    expect(ui.offsite.importButton({ n: 2 })).toBe('Confirm import (2 mocks will wait for your confirm, switched off)');
  });
});

describe('AC-10, AC-12: the list row and the log', () => {
  it('a row has the warning, and the confirm when it waits', () => {
    const rows = listView(file(away('a'), away('b'), home('c'), mk('d')), '', ['b|https://evil.test']).groups[0]!.rows;
    expect(rows.map((r) => [r.id, r.warn?.chip, r.warn?.confirmed])).toEqual([['a', 'Goes to https://evil.test', false], ['b', 'Goes to https://evil.test', true], ['c', undefined, undefined], ['d', undefined, undefined]]);
  });
  it('a log entry of a warned mock has the warning; it never says a rule ran', () => {
    const f = file(away('a'), home('b'));
    const entry: Stored = { k: 'x', time: 1, method: 'GET', url: `${A}/a`, kind: 'fetch', who: 'real', origin: A };
    expect(logWarning({ ...entry, mockId: 'a' }, f, [])?.text).toContain('https://evil.test');
    expect(logWarning({ ...entry, mockId: 'a' }, f, [])?.text).not.toMatch(/applied|ran|redirected/);
    expect(logWarning({ ...entry, mockId: 'b' }, f, [])).toBeUndefined();
    expect(logWarning(entry, f, [])).toBeUndefined();
    expect(logWarning({ ...entry, mockId: 'a' }, undefined, [])).toBeUndefined();
  });
});

// 150c (F-05): a mock that changes a sensitive header waits for a confirm, like an off-site one.
const cookie = (id: string, value = 'S1', over: Partial<MockDef> = {}) =>
  mk(id, { response: { headers: [{ op: 'set', name: 'Set-Cookie', value }, { op: 'set', name: 'x-plain', value: 'p' }] }, ...over });
const hkey = (m: MockDef) => sensitiveHeadersOf(m)!.key;

describe('150c AC-4: the planner holds a mock with sensitive header ops, any source, no grandfathering', () => {
  it('held without a confirmation, free with it, others unaffected', () => {
    const f = file(cookie('a'), home('b'), mk('c', { request: { headers: [{ op: 'set', name: 'x-h', value: '1' }] } }));
    expect([...heldIds(f, [])]).toEqual(['a']);
    expect([...heldIds(f, [entryOf('a', hkey(cookie('a')))])]).toEqual([]);
    const v = networkView(f, access, { refused: {} }, []);
    expect(v.rows.map((r) => [r.id, r.lines])).toEqual([['a', ['Waiting for you to confirm the header changes']], ['b', []], ['c', []]]);
  });
  it('a request header op counts too, and remove ops', () => {
    expect([...heldIds(file(mk('a', { request: { headers: [{ op: 'remove', name: 'Cookie' }] } })), [])]).toEqual(['a']);
  });
  it('the worker gives the mock no rule until confirmed (saved before this change: same)', async () => {
    const local: Record<string, unknown> = { [DATA_KEY]: file(cookie('a'), home('b')) };
    const state = { rules: [] as NetRule[] };
    const sync = netSync({
      local: { get: async () => structuredClone(local) },
      session: { get: async () => ({}), set: async () => undefined },
      permissions: { getAll: async () => ({ origins: access.origins }) },
      rules: {
        getDynamicRules: async () => structuredClone(state.rules),
        isRegexSupported: async () => ({ isSupported: true }),
        updateDynamicRules: async ({ addRules }) => void (state.rules = structuredClone(addRules)),
      },
    });
    const names = () => state.rules.flatMap((r) => (r.action.type === 'modifyHeaders' ? [...(r.action.requestHeaders ?? []), ...(r.action.responseHeaders ?? [])].map((h) => h.header) : []));
    await sync();
    expect(names()).toEqual(['x-h']);
    local[CONFIRM_KEY] = [entryOf('a', hkey(cookie('a')))];
    await sync();
    expect(names().sort()).toEqual(['set-cookie', 'x-h', 'x-plain']);
  });
});

describe('150c AC-5: the confirmation key', () => {
  it('depends on section, op and lower-cased name of sensitive ops, never on values or other headers', () => {
    const base = hkey(cookie('a'));
    expect(hkey(cookie('a', 'OTHER'))).toBe(base);
    expect(hkey(mk('a', { response: { headers: [{ op: 'set', name: 'SET-COOKIE', value: 'z' }] } }))).toBe(base);
    expect(hkey(mk('a', { response: { headers: [{ op: 'set', name: 'x-new', value: '1' }, { op: 'set', name: 'Set-Cookie', value: 'z' }] } }))).toBe(base);
    expect(hkey(mk('a', { response: { headers: [{ op: 'add', name: 'Set-Cookie', value: 'z' }] } }))).not.toBe(base);
    expect(hkey(mk('a', { request: { headers: [{ op: 'set', name: 'Set-Cookie', value: 'z' }] } }))).not.toBe(base);
    expect(hkey(mk('a', { response: { headers: [{ op: 'set', name: 'Set-Cookie', value: 'z' }, { op: 'set', name: 'Authorization', value: 'z' }] } }))).not.toBe(base);
    expect(sensitiveHeadersOf(mk('a', { response: { headers: [{ op: 'set', name: 'x-plain', value: 'z' }] } }))).toBeUndefined();
  });
  it('an edit of values keeps the confirmation, a new sensitive header makes the mock wait again; the entry has no value', async () => {
    const a = cookie('a');
    const { mem, store } = fake(file(a), [entryOf('a', hkey(a))]);
    expect((await store.updateMock(a, cookie('a', 'NEW'))).ok).toBe(true);
    expect([...heldIds(saved(mem), parseConfirmed(mem.get(CONFIRM_KEY)))]).toEqual([]);
    const more = cookie('a', 'NEW', { request: { headers: [{ op: 'set', name: 'Authorization', value: 'T' }] } });
    expect((await store.updateMock(cookie('a', 'NEW'), more)).ok).toBe(true);
    expect([...heldIds(saved(mem), parseConfirmed(mem.get(CONFIRM_KEY)))]).toEqual(['a']);
    expect(JSON.stringify(mem.get(CONFIRM_KEY))).not.toMatch(/NEW|S1|\bT\b/);
  });
  it('deleting prunes the entries; exports never carry them', async () => {
    const a = cookie('a');
    const { mem, store } = fake(file(a), [entryOf('a', hkey(a))]);
    expect((await store.deleteMock('a')).ok).toBe(true);
    expect(mem.get(CONFIRM_KEY)).toEqual([]);
    expect(exportText(file(a))).not.toContain('headers:');
  });
});

describe('150c AC-6: one confirm covers destination and headers', () => {
  const both = (id: string) => away(id, 'https://evil.test/x', { response: { headers: [{ op: 'set', name: 'Set-Cookie', value: 'S1' }] } });
  it('the warning names the headers, never values, and has one confirm for both', () => {
    const w = warnView(both('a'), [])!;
    expect(w.keys).toHaveLength(2);
    expect(w.text).toContain('Requests this mock changes go to https://evil.test');
    expect(w.text).toContain('sensitive headers (set-cookie)');
    expect(w.text).not.toContain('S1');
    expect(w.confirm.text).toBe('Confirm https://evil.test and the header changes');
    expect(w.chip).toBe('Goes to https://evil.test · Changes set-cookie');
    const h = warnView(cookie('a'), [])!;
    expect(h.title).toBe('Warning');
    expect(h.text).toContain('set-cookie');
    expect(h.text).not.toMatch(/S1|=\s*p/);
    expect(h.confirm.text).toBe('Confirm the header changes');
    expect(h.saveConfirm.text).toBe('Save and confirm the header changes');
    expect(warnView(home('a'), [])).toBeUndefined();
  });
  it('one confirm writes every entry and switches the mock on; no reload needed', async () => {
    const m = both('a');
    const { mem, store } = fake(file({ ...m, enabled: false }));
    const w = warnView(m, [])!;
    expect(await store.confirm('a', ['https://evil.test'])).toMatchObject({ ok: false, error: { type: 'conflict' } }); // not everything it waits for
    expect((await store.confirm('a', w.keys)).ok).toBe(true);
    expect(parseConfirmed(mem.get(CONFIRM_KEY)).sort()).toEqual(w.keys.map((k) => entryOf('a', k)).sort());
    expect([...heldIds(saved(mem), parseConfirmed(mem.get(CONFIRM_KEY)))]).toEqual([]);
    expect(saved(mem).mocks[0]!.enabled).toBe(true);
    expect(warnView(m, parseConfirmed(mem.get(CONFIRM_KEY)))!.confirmed).toBe(true);
  });
  it('Save and confirm saves the draft and confirms the headers in one write', async () => {
    const { mem, store } = fake(file());
    const d = cookie('n');
    expect((await store.saveAndConfirm(undefined, d, warnView(d, [])!.keys)).ok).toBe(true);
    expect([...heldIds(saved(mem), parseConfirmed(mem.get(CONFIRM_KEY)))]).toEqual([]);
    expect(saved(mem).mocks[0]).toMatchObject({ id: 'n', enabled: true });
  });
});

describe('150c AC-7: import', () => {
  it('the preview keeps the mark and says the mock waits for a confirm; import adds no confirmation', async () => {
    const f = file(cookie('a'));
    expect(previewImport(file(), f).mocks[0]!.networkChanges).toEqual([`response.headers: set Set-Cookie${SENSITIVE_MARK}, set x-plain`]);
    expect(warnView(cookie('a'), [])!.text).toContain('wait for your confirm before it changes requests');
    expect(heldAfterImport(file(), f, []).map((m) => m.id)).toEqual(['a']);
    const { mem, store } = fake(file());
    expect((await store.importFile(file(), f, {})).ok).toBe(true);
    expect(saved(mem).mocks[0]!.enabled).toBe(false);
    expect(mem.get(CONFIRM_KEY) ?? []).toEqual([]);
  });
});

describe('#284: the warning shows the true state of a confirmed mock', () => {
  const entry: Stored = { k: 'x', time: 1, method: 'GET', url: `${A}/a`, kind: 'fetch', who: 'real', mockId: 'a', origin: A };
  const offText = 'Requests this mock changes go to https://evil.test, a different site. They may carry their body and login headers (cookies, Authorization) to https://evil.test.';
  const waitText = 'This mock changes sensitive headers (set-cookie), which can affect sign-in, cookies or browser protection. It will wait for your confirm before it changes requests.';
  const offSite = () => away('a');
  const both = () => cookie('a', 'S1', { request: { redirect: 'https://evil.test/x' } });
  const all = (m: MockDef) => neededEntries(m);
  const textIn = (m: MockDef, list: string[]) => logWarning(entry, file(m), list)?.text;

  it('#284 AC-1: a confirmed header mock reads as confirmed in the Log, without the waiting sentence', () => {
    const w = logWarning(entry, file(cookie('a')), all(cookie('a')))!;
    expect(w.text).toBe('Changes set-cookie');
    expect(w.confirmed).toBe(true);
  });
  it('#284 AC-2: a confirmed other-site mock keeps the full sentence; with both kinds the header part follows it', () => {
    expect(logWarning(entry, file(offSite()), all(offSite()))).toMatchObject({ text: offText, confirmed: true });
    expect(logWarning(entry, file(both()), all(both()))).toMatchObject({ text: `${offText} Changes set-cookie`, confirmed: true });
  });
  it('#284 AC-3: not confirmed, or confirmed for one of two keys only, reads as before', () => {
    for (const [m, want] of [[cookie('a'), waitText], [offSite(), offText], [both(), `${offText} ${waitText}`]] as const) {
      expect(logWarning(entry, file(m), [])).toMatchObject({ text: want, confirmed: false });
    }
    for (const one of all(both())) expect(logWarning(entry, file(both()), [one])).toMatchObject({ text: `${offText} ${waitText}`, confirmed: false });
  });
  it('#284 AC-5: a change that needs another confirmation brings the waiting text back; a new value does not', () => {
    const list = all(both());
    expect(textIn(cookie('a', 'OTHER', { request: { redirect: 'https://evil.test/x' } }), list)).toBe(`${offText} Changes set-cookie`);
    expect(textIn(cookie('a', 'S1', { request: { redirect: 'https://worse.test/x' } }), list)).toContain('https://worse.test. This mock changes sensitive headers');
    const more = mk('a', { response: { headers: [{ op: 'set', name: 'Set-Cookie', value: 'S1' }, { op: 'set', name: 'Authorization', value: 'z' }] } });
    expect(textIn(more, all(cookie('a')))).toContain('It will wait for your confirm');
  });
  it('#284 AC-6: it describes the saved mock, says nothing about the request, and is absent without a mock that needs a confirmation', () => {
    for (const list of [[], all(both())]) {
      for (const who of ['mock', 'real', 'missed', 'aborted'] as const) {
        expect(logWarning({ ...entry, who }, file(both()), list)?.text).toBe(warnView(both(), list)!.text);
      }
      expect(logWarning(entry, file(both()), list)?.text).not.toMatch(/applied|\bran\b|redirected|\bsent\b/);
      expect(logWarning({ ...entry, mockId: undefined } as unknown as Stored, file(both()), list)).toBeUndefined();
      expect(logWarning(entry, file(home('b')), list)).toBeUndefined();
      expect(logWarning(entry, file(home('a')), list)).toBeUndefined();
      expect(logWarning(entry, undefined, list)).toBeUndefined();
    }
  });
  it('#284 AC-8: warnView gives the editor and the import preview the same text in both states', () => {
    expect(warnView(cookie('a'), [])!.text).toBe(waitText);
    expect(warnView(cookie('a'), all(cookie('a')))!.text).toBe('Changes set-cookie');
  });
});
