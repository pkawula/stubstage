import { describe, expect, it } from 'vitest';
import type { MockDef, NetRule } from '@stubstage/core/format';
import { CONFIRM_KEY, DATA_KEY, OFF_KEY } from './keys';
import { LIMITS, MARK_KEY, NET_KEY, netSync, type NetApi, type NetStatus } from './net-sync';
import { allowTarget, networkView, parseStatus } from './network-view';
import { RETRY_DELAYS_MS, syncWithRetry, type Timers } from './sync-retry';
import { text } from './text/text';

const mk = (id: string, value = '/x', over: Partial<MockDef> = {}): MockDef => ({ id, name: id, enabled: true, match: { url: { type: 'exact', value } }, request: { headers: [{ op: 'set', name: `x-${id}`, value: 'SECRET' }] }, ...over });
const file = (...mocks: MockDef[]) => ({ version: 1 as const, mocks, scenes: [] });

function rig(data?: unknown, origins = ['http://a.test/*']) {
  const local: Record<string, unknown> = data === undefined ? {} : { [DATA_KEY]: data };
  const state = { rules: [] as NetRule[], origins, updates: 0, failRead: 0, failUpdate: 0, refuse: (() => undefined) as (rule: NetRule) => string | undefined, regexOk: (() => true) as (regex: string) => boolean, session: {} as Record<string, unknown>, busy: 0, most: 0 };
  const api: NetApi = {
    local: { get: async () => {
      if (state.failRead > 0) { state.failRead--; throw new Error('read failed'); }
      return structuredClone(local);
    } },
    session: { get: async (keys) => Object.fromEntries(keys.filter((k) => k in state.session).map((k) => [k, state.session[k]])), set: async (items) => void Object.assign(state.session, items) },
    permissions: { getAll: async () => ({ origins: state.origins }) },
    rules: {
      getDynamicRules: async () => structuredClone(state.rules),
      isRegexSupported: async ({ regex }) => ({ isSupported: state.regexOk(regex) }),
      updateDynamicRules: async ({ removeRuleIds, addRules }) => {
        state.updates++;
        state.most = Math.max(state.most, ++state.busy);
        await new Promise((r) => setTimeout(r, 0));
        state.busy--;
        if (state.failUpdate > 0) { state.failUpdate--; throw new Error('update failed'); }
        for (const r of addRules) {
          const why = state.refuse(r);
          if (why) throw new Error(`Rule with id ${r.id} ${why}`);
        }
        // All or nothing, like Chrome.
        state.rules = [...state.rules.filter((r) => !removeRuleIds.includes(r.id)), ...structuredClone(addRules)];
        if (new Set(state.rules.map((r) => r.id)).size !== state.rules.length) throw new Error('two rules with the same id');
      },
    },
  };
  const sync = netSync(api);
  const status = () => state.session[NET_KEY] as NetStatus;
  const names = () => state.rules.map((r) => (r.action.type === 'modifyHeaders' ? r.action.requestHeaders![0]!.header : r.action.type));
  return { local, state, api, sync, status, names };
}

describe('rules follow the saved data, the grants and the off list', () => {
  it('makes, changes and removes rules; nothing is done when nothing changed', async () => {
    const r = rig(file(mk('a'), mk('b')));
    expect(await r.sync()).toEqual({ ok: true, value: undefined });
    expect(r.names()).toEqual(['x-a', 'x-b']);
    await r.sync();
    expect(r.state.updates).toBe(1);
    r.local[DATA_KEY] = file(mk('b'));
    await r.sync();
    expect(r.names()).toEqual(['x-b']);
    r.local[OFF_KEY] = ['http://a.test/*'];
    await r.sync();
    expect(r.names()).toEqual([]);
    delete r.local[OFF_KEY];
    await r.sync();
    expect(r.names()).toEqual(['x-b']);
    r.state.origins = [];
    await r.sync();
    expect(r.names()).toEqual([]);
  });
  it('a removed site goes, others stay', async () => {
    const r = rig(file(mk('a')), ['http://a.test/*', 'http://b.test/*']);
    await r.sync();
    expect(r.state.rules[0]!.condition.initiatorDomains).toEqual(['a.test', 'b.test']);
    r.state.origins = ['http://b.test/*'];
    await r.sync();
    expect(r.state.rules[0]!.condition.initiatorDomains).toEqual(['b.test']);
  });
  it('broken, newer or missing data means no rules', async () => {
    const r = rig(file(mk('a')));
    for (const bad of [{ version: 1, mocks: 5 }, { version: 99, mocks: [], scenes: [] }, undefined]) {
      r.local[DATA_KEY] = file(mk('a'));
      await r.sync();
      expect(r.names()).toEqual(['x-a']);
      r.local[DATA_KEY] = bad;
      expect((await r.sync()).ok).toBe(true);
      expect(r.names()).toEqual([]);
    }
  });
  it('one queue: updates never overlap and the newest data wins', async () => {
    const r = rig(file(mk('a')));
    const first = r.sync();
    r.local[DATA_KEY] = file(mk('b'));
    const second = r.sync();
    r.local[DATA_KEY] = file(mk('c'));
    await Promise.all([first, second, r.sync()]);
    expect(r.state.most).toBe(1);
    expect(r.names()).toEqual(['x-c']);
  });
});

describe('the nit: markers carry a key of the worker', () => {
  it('made once per browser session, kept when the worker starts again, never in what the panel reads', async () => {
    const r = rig(file(mk('a', '/a', { request: { redirect: 'http://b.test/', headers: [{ op: 'set', name: 'x-a', value: '1' }] } })));
    r.local[CONFIRM_KEY] = ['a|http://b.test']; // gh-55: confirmed
    await r.sync();
    const key = r.state.session[MARK_KEY] as string;
    expect(key).toMatch(/^\.[a-z0-9]{12}$/);
    expect(r.state.rules[0]!.action).toEqual({ type: 'redirect', redirect: { url: `http://b.test/#~r0${key}` } });
    await netSync(r.api)(); // the worker started again
    expect([r.state.updates, r.state.session[MARK_KEY]]).toEqual([1, key]);
    r.state.session[MARK_KEY] = 'broken';
    await netSync(r.api)();
    expect(r.state.session[MARK_KEY]).not.toBe(key);
    expect(r.state.updates).toBe(2);
    expect(JSON.stringify(r.status())).not.toContain(key.slice(1));
  });
});

describe('AC-22: Chrome refuses a rule; the other mocks keep theirs', () => {
  it('a regex it cannot use', async () => {
    const r = rig(file(mk('a', '/a'), mk('b', '/b'), mk('c', '/c')));
    r.state.regexOk = (x) => !x.includes('/b');
    expect((await r.sync()).ok).toBe(true);
    expect(r.names()).toEqual(['x-a', 'x-c']);
    expect(r.status()).toEqual({ refused: { b: text.network.regexReason } });
  });
  it('a rule named in the error', async () => {
    const r = rig(file(mk('a', '/a'), mk('b', '/b'), mk('c', '/c')));
    r.state.refuse = (x) => (x.condition.regexFilter?.includes('/b') ? 'is no good' : undefined);
    expect((await r.sync()).ok).toBe(true);
    expect(r.names()).toEqual(['x-a', 'x-c']);
    expect(r.status()).toEqual({ refused: { b: text.network.refusedReason } });
    expect(JSON.stringify(r.state.session)).not.toContain('SECRET');
    r.state.refuse = () => undefined;
    await r.sync();
    expect([r.names(), r.status()]).toEqual([['x-a', 'x-b', 'x-c'], { refused: {} }]);
  });
  it('all rules of a mock go together', async () => {
    const r = rig(file(mk('a', '/a', { request: { redirect: 'http://b.test/', headers: [{ op: 'set', name: 'x-a', value: '1' }] } }), mk('b', '/b')));
    r.local[CONFIRM_KEY] = ['a|http://b.test']; // gh-55: confirmed
    r.state.regexOk = (x) => !x.includes('b\\.test');
    await r.sync();
    expect(r.names()).toEqual(['x-b']);
  });
  it('the limits: earlier mocks keep theirs, later ones are named', async () => {
    expect(LIMITS).toEqual({ rules: 5000, regex: 1000 });
    const r = rig(file(mk('a', '/a'), mk('b', '/b'), mk('c', '/c'), mk('d', '/d', { match: {} })));
    const sync = netSync(r.api, { rules: 5000, regex: 2 });
    await sync();
    expect([r.names(), r.status()]).toEqual([['x-a', 'x-b', 'x-d'], { refused: { c: text.network.limitReason } }]);
    await netSync(r.api, { rules: 1, regex: 1000 })();
    expect([r.names(), Object.keys(r.status().refused)]).toEqual([['x-a'], ['b', 'c', 'd']]);
    // The rule that keeps address changes apart counts too.
    const q = rig(file(mk('a', '/a', { request: { query: { remove: ['x'] } } }), mk('b', '/b')));
    await netSync(q.api, { rules: 2, regex: 1000 })();
    expect([q.names(), q.status().refused]).toEqual([['redirect', 'allow'], { b: text.network.limitReason }]);
  });
  it('1,200 mocks: the first 1,000 have a rule', async () => {
    const r = rig(file(...Array.from({ length: 1200 }, (_, i) => mk(`m${i}`, `/${i}`))));
    await r.sync();
    expect(r.state.rules).toHaveLength(1000);
    expect(Object.keys(r.status().refused)).toHaveLength(200);
  });
});

describe('AC-20: a failed update', () => {
  it('keeps the old rules whole, shows an error, retries after 1, 5 and 30 seconds with the newest data', async () => {
    const r = rig(file(mk('a')));
    await r.sync();
    const timers: { fn: () => void; ms: number }[] = [];
    const clock: Timers = { set: (fn, ms) => timers.push({ fn, ms }), clear: () => void timers.splice(0) };
    const flush = () => new Promise((d) => setTimeout(d, 20));
    const trigger = syncWithRetry(r.sync, clock);
    r.local[DATA_KEY] = file(mk('b'), mk('c'));
    r.state.failUpdate = 2;
    r.state.failRead = 1;
    trigger();
    for (const ms of RETRY_DELAYS_MS) {
      await flush();
      expect(r.names()).toEqual(['x-a']);
      expect(r.status().error).toMatch(/not up to date: (read|update) failed/);
      expect(timers.map((t) => t.ms)).toEqual([ms]);
      r.local[DATA_KEY] = file(mk('d'));
      timers.splice(0)[0]!.fn();
    }
    await flush();
    expect(r.names()).toEqual(['x-d']);
    expect(r.status()).toEqual({ refused: {} });
    expect(timers).toEqual([]);
  });
});

describe('AC-21, 22, 23 and 25: what the panel says', () => {
  const access = { origins: ['http://a.test/*'], off: [] };
  // gh-55: the mocks that redirect elsewhere here are confirmed.
  const view = (mocks: MockDef[], status: NetStatus = { refused: {} }, a = access) => networkView(file(...mocks), a, status, mocks.map((m) => `${m.id}|http://b.test`));
  it('reasons, refused rules, missing sites, clashes and the error', () => {
    expect(view([mk('a', '/a', { match: { body: { contains: 'x' } } })]).rows[0]!.lines).toEqual([expect.stringMatching(/^Skipped: match\.body/)]);
    expect(view([mk('a')], { refused: { a: 'why' }, error: 'E' })).toMatchObject({ error: 'E', rows: [{ lines: ['No rule: why'] }] });
    expect(view([mk('a')], undefined, { origins: [], off: [] }).rows[0]!.lines).toEqual([text.network.noSite]);
    expect(view([mk('a')], undefined, { origins: ['http://a.test/*'], off: ['http://a.test/*'] as never }).rows[0]!.lines).toEqual([text.network.noSite]);
    const two = [mk('a', '/a', { request: { query: { remove: ['q'] } } }), mk('b', '/a', { request: { redirect: 'http://b.test/' } })];
    expect(view(two).rows.map((r) => r.clashes.join())).toEqual([expect.stringContaining('"b"'), expect.stringContaining('"a"')]);
    expect(view(two, { refused: { b: 'x' } }).rows.map((r) => r.clashes)).toEqual([[], []]);
    expect(JSON.stringify(view([mk('a')]))).not.toContain('SECRET');
    expect(view([mk('a', '/a', { request: undefined, response: { status: 200 } })]).rows).toEqual([]);
  });
  it('C2: the warning about requests Chrome cannot tell apart', () => {
    expect(text.network.warning).toBe('Redirects and header changes can also affect requests from workers, live event streams and server redirects. A login header may then reach another site you allowed.');
  });
  it('names the host it needs and why; the note stays until access is given', () => {
    const api = mk('a', 'https://api.test/x');
    const [need] = view([api]).rows[0]!.needs;
    expect(need).toEqual({ pattern: 'https://api.test/*', host: 'api.test', label: 'Allow api.test', text: 'This rule needs access to api.test: Chrome changes a request only when Stubstage may use the site it goes to.' });
    expect(view([api], undefined, { origins: [...access.origins, 'https://api.test/*'], off: [] }).rows[0]!.needs).toEqual([]);
  });
  it('Allow asks for only that host, straight from the click; refusing changes nothing', async () => {
    const asked: unknown[] = [];
    const api = (answer: () => Promise<boolean>) => ({ permissions: { request: (p: { origins: string[] }) => (asked.push(p), answer()) } });
    const pending = allowTarget(api(async () => true), 'https://api.test/*');
    expect(asked).toEqual([{ origins: ['https://api.test/*'] }]); // before any wait
    expect(await pending).toBe('granted');
    expect(await allowTarget(api(async () => false), 'https://api.test/*')).toBe('refused');
    expect(await allowTarget(api(() => Promise.reject(new Error('x'))), 'https://api.test/*')).toBe('failed');
    expect(await allowTarget(api(() => { throw new Error('x'); }), 'https://api.test/*')).toBe('failed');
  });
  it('a badly shaped report is ignored', () => {
    for (const x of [undefined, null, 5, [], { refused: [] }, { refused: { a: 5 }, error: 5 }]) expect(parseStatus(x)).toEqual({ refused: {} });
  });
});
