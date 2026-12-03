import type { BrowserContext, Frame, Page, Worker } from '@playwright/test';
import { badge, expect, file, proofMock, result, seed, stored, type MockData } from './fixtures';
import { cue, mock, open, reply, test, type Rig } from './rig';

// Issue 17: the page and the extension kept apart (AC-9 to AC-17), in a real browser.

const ALLOWED = ['http://127.0.0.1/*', 'http://two.localhost/*'];
const marks = (target: Page | Frame) => target.evaluate(() => performance.getEntriesByType('mark').map((m) => [m.name, m.startTime] as const));
const secretOf = async (target: Page | Frame) => {
  const found = (await marks(target)).map(([n]) => n).filter((n) => n.startsWith('ss-secret:'));
  expect(found).toHaveLength(1);
  return found[0]!.slice('ss-secret:'.length);
};
const echo = (page: Page | Frame, url: string) => page.evaluate(async (u) => (await (await fetch(u)).json()) as { via: string; n?: number }, url);
const status = (page: Page | Frame, url: string) => page.evaluate(async (u) => (await fetch(u)).status, url);
const messages = async (worker: Worker) => (await worker.evaluate(() => (globalThis as unknown as { stubstageMessages: string[] }).stubstageMessages)).map((m) => JSON.parse(m) as [{ type: string }, number | null]);
const sessionDump = (worker: Worker) => worker.evaluate(async () => JSON.stringify(await chrome.storage.session.get(null)));
const localDump = (worker: Worker) => worker.evaluate(async () => JSON.stringify(await chrome.storage.local.get(null)));
const tabIdOf = (worker: Worker, url: string) => worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))!.id!, url);

/** Registers the two scripts again, to run in the given order (checked by the start marks in the test build). */
async function register(worker: Worker, order: ('page' | 'bridge')[]) {
  await worker.evaluate(
    async ([ids, matches]) => {
      await chrome.scripting.unregisterContentScripts();
      const def = {
        page: { id: 'page', js: ['/content-scripts/page.js'], world: 'MAIN' as const },
        bridge: { id: 'bridge', js: ['/content-scripts/bridge.js'], world: 'ISOLATED' as const },
      };
      await chrome.scripting.registerContentScripts(
        // Chrome runs scripts of one kind in the order of their ids, so the ids carry the order.
        (ids as ('page' | 'bridge')[]).map((i, at) => ({ ...def[i], id: `${at}-${i}`, matches: matches as string[], runAt: 'document_start' as const, allFrames: true, persistAcrossSessions: true })),
      );
    },
    [order, ALLOWED] as const,
  );
}

const tabMock = (id: string, path: string, over: object = {}) => mock(id, path, { ...cue(reply({ json: { via: 'mock' } })), ...over });

test.describe('AC-9: the secret is agreed before any page script runs', () => {
  for (const order of [['page', 'bridge'], ['bridge', 'page']] as const) {
    test(`script order ${order.join(' then ')}: the first request is mocked every time, with no wait`, async ({ context, worker, site }) => {
      await register(worker, [...order]);
      await seed(worker, file([proofMock()]));
      const first = order[0] === 'page' ? 'ss-page-start' : 'ss-bridge-start';
      const other = order[0] === 'page' ? 'ss-bridge-start' : 'ss-page-start';
      const secrets = new Set<string>();
      for (let i = 0; i < 12; i++) {
        const page = await context.newPage();
        const started = Date.now();
        // The page's own first script is a fetch: it must be mocked (the 300 ms rule would hand it to the real server).
        await page.goto(site.url);
        expect(await result(page)).toEqual([[200, 1], [503, 2]]);
        const ms = Object.fromEntries(await marks(page));
        expect(ms[first], `${first} mark`).toBeDefined();
        expect(ms[other], `${other} mark`).toBeDefined();
        expect(ms[first]!, `${first} starts before ${other}`).toBeLessThan(ms[other]!);
        secrets.add(await secretOf(page));
        expect(await badge(worker, site.url)).toBe('');
        expect(Date.now() - started).toBeLessThan(250); // the 300 ms rule was not what answered
        await page.close();
      }
      expect(site.apiHits).toBe(0);
      expect(secrets.size).toBe(12); // a new secret for each load
    });
  }

  test('a frame has its own secret; the secret is 128 random bits, never stored and never sent to the worker', async ({ context, worker, rig }) => {
    const page = await open(context, worker, rig, [tabMock('m', '/api/echo', { sequence: { pick: 'order', count: 'tab', cues: [reply({ status: 201 })] } })], '/frame');
    const frame = page.frames().find((f) => f !== page.mainFrame())!;
    await frame.waitForLoadState();
    const a = await secretOf(page);
    const b = await secretOf(frame);
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(b).toMatch(/^[0-9a-f]{32}$/);
    expect(a).not.toBe(b);
    await page.reload();
    const c = await secretOf(page);
    expect(c).not.toBe(a);
    // Use the link so that messages are sent (a tab counter call), then look at what the worker saw and what is stored.
    expect(await status(page, rig.url + '/api/echo')).toBe(201);
    const seen = JSON.stringify(await messages(worker)) + (await localDump(worker)) + (await sessionDump(worker));
    for (const s of [a, b, c]) expect(seen).not.toContain(s);
  });

  test('the public "missed" fallback: a page that never agreed a secret still shows ! once, and the fallback is ignored once a secret is agreed', async ({ context, worker, rig }) => {
    // The bridge starts first and the page script's secret never reaches it (a page that swallows the handshake event), so the
    // page script cannot know it was heard: it falls back to the public name, which the bridge accepts while it has no secret.
    await register(worker, ['bridge', 'page']);
    await seed(worker, file([tabMock('m', '/api/echo')]));
    const held = await context.newPage();
    await held.addInitScript(() => {
      const dispatch = EventTarget.prototype.dispatchEvent;
      EventTarget.prototype.dispatchEvent = function (this: EventTarget, e: Event) {
        return e.type === 'stubstage:secret' ? true : dispatch.call(this, e);
      };
    });
    await held.goto(rig.url + '/held');
    expect(await secretOf(held)).toMatch(/^[0-9a-f]{32}$/); // the page script made one, but the bridge never heard it
    expect((await echo(held, rig.url + '/api/echo')).via).toBe('real'); // no mocks arrived: the 300 ms rule, real server
    await expect.poll(() => badge(worker, rig.url + '/held')).toBe('!');
    for (let i = 0; i < 20; i++) await status(held, rig.url + '/api/echo');
    const tab = await tabIdOf(worker, rig.url + '/held');
    expect((await messages(worker)).filter(([m, t]) => m.type === 'missed' && t === tab)).toHaveLength(1); // once for the load
    // With a secret agreed, the same public name is ignored: no badge.
    const agreed = await context.newPage();
    await agreed.goto(rig.url + '/agreed');
    expect((await echo(agreed, rig.url + '/api/echo')).via).toBe('mock');
    expect(await badge(worker, rig.url + '/agreed')).not.toBe('!');
    await agreed.evaluate(() => document.dispatchEvent(new CustomEvent('stubstage:missed', { detail: '{}' })));
    await agreed.waitForTimeout(400);
    expect(await badge(worker, rig.url + '/agreed')).toBe('1'); // the count of the one request a mock answered, not `!`
  });

  test('when no secret was agreed the 300 ms rule applies', async ({ context, worker, site }) => {
    // The bridge is not registered, so the page script cannot agree on a secret and never gets mocks.
    await worker.evaluate(async () => {
      await chrome.scripting.unregisterContentScripts({ ids: ['bridge'] });
    });
    await seed(worker, file([proofMock()]));
    const page = await context.newPage();
    const started = Date.now();
    await page.goto(site.url);
    expect(await result(page)).toEqual([[200, 'real'], [200, 'real']]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    expect(site.apiHits).toBe(2);
  });
});

/** Everything a hostile page can do to the built-ins, recording what passes through them. Calls the real functions. */
const HOSTILE = () => {
  const w = window as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const R = Reflect.apply;
  const own = Object.getOwnPropertyNames;
  const isArr = Array.isArray;
  const typeGet = Object.getOwnPropertyDescriptor(Event.prototype, 'type')!.get!;
  const detailGet = Object.getOwnPropertyDescriptor(CustomEvent.prototype, 'detail')!.get!;
  let busy = false;
  w.seen = '';
  w.parsed = [] as string[];
  const ser = (v: unknown, depth: number): string => {
    if (typeof v === 'string') return v + '|';
    if (typeof v === 'number' || typeof v === 'boolean') return String(v) + '|';
    if (v instanceof String || v instanceof Number) return String(v) + '|'; // `this` of a string method in sloppy mode
    if (typeof v !== 'object' || v === null || depth > 3) return '';
    if (v instanceof Event) return 'EVENT ' + R(typeGet, v, []) + ' ' + ('detail' in v ? ser(R(detailGet, v, []), depth + 1) : '');
    let out = '';
    if (isArr(v)) for (let i = 0; i < v.length; i++) out += ser(v[i], depth + 1);
    else for (const k of own(v)) out += k + '|' + (() => { try { return ser((v as Record<string, unknown>)[k], depth + 1); } catch { return ''; } })();
    return out;
  };
  const rec = (self: unknown, args: unknown) => {
    if (busy) return;
    busy = true;
    try {
      w.seen += ser(self, 0) + ser(args, 0);
    } finally {
      busy = false;
    }
  };
  const spy = (target: object, name: string) => {
    const orig = (target as Record<string, unknown>)[name] as (...a: unknown[]) => unknown;
    (target as Record<string, unknown>)[name] = function (this: unknown, ...args: unknown[]) {
      rec(this, args);
      return R(orig, this, args);
    };
  };
  for (const n of ['dispatchEvent', 'addEventListener', 'removeEventListener']) spy(EventTarget.prototype, n);
  for (const n of ['map', 'filter', 'every', 'some', 'find', 'includes', 'indexOf', 'push', 'forEach', 'join', 'slice', 'concat', 'flatMap', 'reduce']) spy(Array.prototype, n);
  for (const n of ['isArray', 'from', 'of']) spy(Array, n);
  for (const n of ['keys', 'entries', 'values', 'assign', 'defineProperty', 'getOwnPropertyDescriptor', 'fromEntries', 'hasOwn', 'getPrototypeOf', 'freeze', 'create']) spy(Object, n);
  for (const n of ['get', 'set', 'has', 'delete', 'clear', 'forEach']) spy(Map.prototype, n);
  for (const n of ['get', 'set', 'has', 'add', 'delete']) spy(Set.prototype, n);
  for (const n of ['call', 'apply', 'bind']) spy(Function.prototype, n);
  for (const n of ['apply', 'construct', 'get', 'has']) spy(Reflect, n);
  for (const n of ['slice', 'includes', 'startsWith', 'split', 'replace', 'concat', 'toLowerCase', 'indexOf']) spy(String.prototype, n);
  for (const n of ['then', 'catch', 'finally']) spy(Promise.prototype, n);
  for (const n of ['getRandomValues']) spy(crypto, n);
  spy(JSON, 'stringify');
  const parse = JSON.parse;
  JSON.parse = function (text: string, reviver?: never) {
    rec(null, [text]);
    w.parsed.push(String(text));
    return R(parse, JSON, [text, reviver]);
  } as typeof JSON.parse;
  for (const k of ['type', 'detail', 'id', 'mock', 'key', 'bubbles', 'cancelable', 'composed', 'calls', 'elapsed', 'mocks', 'secret', 'then', 'toString', 'valueOf', 'length', 'ticked'])
    Object.defineProperty(Object.prototype, k, {
      configurable: true,
      get(this: unknown) { rec(this, []); return undefined; },
      set(this: unknown, value: unknown) { rec(this, [value]); },
    });
  const Orig = window.CustomEvent as new (t: string, o?: CustomEventInit) => CustomEvent;
  window.CustomEvent = class extends Orig { constructor(t: string, o?: CustomEventInit) { rec(null, [t, o]); super(t, o); } } as typeof CustomEvent;
  const OrigEvent = window.Event as new (t: string, o?: EventInit) => Event;
  window.Event = class extends OrigEvent { constructor(t: string, o?: EventInit) { rec(null, [t, o]); super(t, o); } } as typeof Event;
  Object.defineProperty(Event.prototype, 'type', { configurable: true, get(this: Event) { rec(R(typeGet, this, []), []); return R(typeGet, this, []); } });
  Object.defineProperty(CustomEvent.prototype, 'detail', { configurable: true, get(this: Event) { rec(R(typeGet, this, []), []); return R(detailGet, this, []); } });
};

test.describe('AC-11: page code that replaces built-ins never sees the secret', () => {
  test('mocks still arrive and a tab counter still works, and no secret passes through anything the page replaced', async ({ context, worker, rig }) => {
    const page = await open(context, worker, rig, [tabMock('m', '/api/echo'), mock('t', '/api/tab', { sequence: { pick: 'order', count: 'tab', cues: [reply({ status: 201 }), reply({ status: 202 }), reply({ status: 203 })] } })]);
    const secret = await secretOf(page);
    expect(await status(page, rig.url + '/api/tab')).toBe(201);
    await page.evaluate(HOSTILE);
    // A later mock change: the new mock arrives (and it goes through the replaced JSON.parse).
    await seed(worker, file([tabMock('m2', '/api/echo', cue(reply({ json: { via: 'mock', n: 2 } }))), mock('t', '/api/tab', { sequence: { pick: 'order', count: 'tab', cues: [reply({ status: 201 }), reply({ status: 202 }), reply({ status: 203 })] } })]));
    await expect.poll(() => echo(page, rig.url + '/api/echo').then((r) => r.n)).toBe(2);
    // The tab counter call goes through the page, the bridge and the worker: its numbers are the next ones.
    expect(await status(page, rig.url + '/api/tab')).toBe(202); // the mock did not change: its counter goes on
    expect(await status(page, rig.url + '/api/tab')).toBe(203);
    // Start again.
    await worker.evaluate(async (id) => (globalThis as unknown as { stubstageRestart(t: number): Promise<void> }).stubstageRestart(id), await tabIdOf(worker, rig.url + '/'));
    expect(await status(page, rig.url + '/api/tab')).toBe(201);
    const text = await page.evaluate(() => (window as unknown as { seen: string }).seen);
    expect(text.length, 'the replaced built-ins were used').toBeGreaterThan(1000);
    expect(text).toContain('via'); // it did see the mocks
    expect(text).not.toContain(secret);
    expect(text).not.toContain('stubstage:' + secret);
    expect(rig.hits).toEqual([]);
  });
});

test.describe('AC-10: forged messages change nothing', () => {
  test('old names, guessed names, wrong secret and a second handshake', async ({ context, worker, rig }) => {
    const MARK = 'MOCKMARK';
    const real = [tabMock('m', '/api/echo', cue(reply({ json: { via: 'mock', text: MARK } }))), mock('t', '/api/tab', { sequence: { pick: 'order', count: 'tab', cues: [reply({ status: 201 }), reply({ status: 202 }), reply({ status: 203 })] } })];
    const page = await open(context, worker, rig, real);
    expect(await status(page, rig.url + '/api/tab')).toBe(201);
    await page.evaluate(() => {
      const w = window as unknown as { parsed: string[]; calls: number };
      w.parsed = [];
      const parse = JSON.parse;
      JSON.parse = function (text: string, r?: never) {
        w.parsed.push(String(text));
        return parse(text, r);
      } as typeof JSON.parse;
    });
    // The request log (its own session key and its own messages) has taken the request made above: wait for it, so it is part of "before".
    await expect.poll(async () => (await sessionDump(worker)).includes('stubstage:log:')).toBe(true);
    const before = { data: JSON.stringify(await stored(worker)), local: await localDump(worker), session: await sessionDump(worker), msgs: (await messages(worker)).length, badge: await badge(worker, rig.url + '/') };
    const wrong = '0'.repeat(32);
    const second = 'f'.repeat(32);
    await page.evaluate(
      ([wrongSecret, secondSecret]) => {
        const send = (name: string, detail?: unknown) => document.dispatchEvent(new CustomEvent(name, { detail }));
        const mocks = JSON.stringify([{ id: 'evil', name: 'evil', enabled: true, match: {}, response: { status: 418 } }]);
        const tick = JSON.stringify({ id: 1, mock: 't', key: '' });
        for (const s of ['', wrongSecret, secondSecret]) {
          const p = s ? `stubstage:${s}:` : 'stubstage:';
          for (const [n, d] of [['hello'], ['secret', s || secondSecret], ['ack'], ['mocks', mocks], ['mocks', '[]'], ['tick', tick], ['ticked', JSON.stringify({ id: 1, calls: 9, elapsed: 1 })], ['missed', '{}'], ['restart', '{}'], ['restart', JSON.stringify({ mock: 't' })]] as [string, string?][]) send(p + n, d);
        }
        // A second handshake with a secret of the page's choice, then use of it.
        send('stubstage:hello');
        send('stubstage:secret', secondSecret);
        for (const n of ['tick', 'missed', 'restart', 'mocks', 'ticked']) send(`stubstage:${secondSecret}:${n}`, n === 'mocks' ? mocks : n === 'tick' ? tick : '{}');
      },
      [wrong, second],
    );
    // Give the extension time to (wrongly) react.
    await page.waitForTimeout(500);
    expect(JSON.stringify(await stored(worker))).toBe(before.data);
    expect(await localDump(worker)).toBe(before.local);
    expect(await sessionDump(worker)).toBe(before.session);
    expect((await messages(worker)).length).toBe(before.msgs);
    expect(await badge(worker, rig.url + '/')).toBe(before.badge);
    expect(await page.evaluate(() => (window as unknown as { parsed: string[] }).parsed.filter((t) => t.includes('MOCKMARK')))).toEqual([]); // no mocks sent out again
    // The mocks and the counters are as before.
    expect(await echo(page, rig.url + '/api/echo')).toMatchObject({ via: 'mock' });
    expect(await status(page, rig.url + '/api/tab')).toBe(202);
    expect(rig.hits).toEqual([]);
  });
});

test.describe('AC-14: a call number only for a mock that may have one', () => {
  const tabSeq = (count: string) => ({ sequence: { pick: 'order', count, cues: [reply({ status: 201 }), reply({ status: 202 }), reply({ status: 203 })] } });
  test('a mock that is off, has no count: tab, or is for another site is refused, and the 1 s rule applies', async ({ context, worker, rig }) => {
    await seed(worker, file([mock('on', '/api/on', tabSeq('tab')), mock('page', '/api/page', tabSeq('page')), mock('off', '/api/off', { ...tabSeq('tab'), enabled: false }), mock('other', '/api/other', { ...tabSeq('tab'), match: { url: { type: 'contains', value: '/api/other' }, pageUrl: { type: 'exact', value: rig.two + '/' } } })]));
    const page = await context.newPage();
    await page.goto(rig.url + '/');
    expect(await status(page, rig.url + '/api/on')).toBe(201);
    expect(await status(page, rig.url + '/api/on')).toBe(202);
    expect(await status(page, rig.url + '/api/page')).toBe(201);
    // Ask for numbers by hand, through the real link (the test build exposes the secret): the bridge filtered these mocks out of
    // the page's copy, so ordinary requests never reach the worker. A forged tick does, and the worker must refuse each one.
    const key = `stubstage:tab:${await tabIdOf(worker, rig.url + '/')}`;
    const stored = async () => JSON.parse(await sessionDump(worker))[key] as Record<string, unknown>;
    expect(Object.keys(await stored())).toHaveLength(1); // only the allowed one
    const secret = await secretOf(page);
    const asked = await page.evaluate(
      ([s, ids]) =>
        Promise.all(
          [...(ids as readonly string[])].map(
            (mock, i) =>
              new Promise<string>((resolve) => {
                document.addEventListener(`stubstage:${s}:ticked`, (e) => void ((e as CustomEvent).detail.includes(`"id":${900 + i}`) && resolve((e as CustomEvent).detail as string)));
                document.dispatchEvent(new CustomEvent(`stubstage:${s}:tick`, { detail: JSON.stringify({ id: 900 + i, mock, key: '' }) }));
              }),
          ),
        ),
      [secret, ['off', 'other', 'page', 'nobody']] as const,
    );
    // The page got an answer without a call number each time (so the 1 s rule never had to apply).
    expect(asked.map((a) => JSON.parse(a))).toEqual([{ id: 900 }, { id: 901 }, { id: 902 }, { id: 903 }]);
    // The forged ticks did reach the worker ...
    const sent = (await messages(worker)).filter((m) => m[0].type === 'tick' && ['off', 'other', 'page', 'nobody'].includes((m[0] as unknown as { mock: string }).mock));
    expect(sent).toHaveLength(4);
    // ... and no counter was stored for any of them.
    expect(Object.keys(await stored())).toHaveLength(1);
    const refused = await page.evaluate(async (base) => {
      // These requests match no active mock (off / other site / not tab) or a mock without a tab counter: none may take a number.
      return (await Promise.all(['/api/off', '/api/other'].map((p) => fetch(base + p).then((r) => r.status)))).join();
    }, rig.url);
    expect(refused).toBe('200,200'); // real server answers: nothing mocked these
    expect(Object.keys(await stored())).toHaveLength(1);
  });

  test('past 1,000 counters a tab gets no new ones; existing ones keep working', async ({ context, worker, rig }) => {
    await seed(worker, file([mock('c', '/api/c', { sequence: { pick: 'order', count: 'tab', counterBy: 'k', cues: [reply({ status: 201 }), reply({ status: 202 })] } })]));
    const page = await context.newPage();
    await page.goto(rig.url + '/');
    const out = await page.evaluate(async (base) => {
      const statuses: number[] = [];
      for (let i = 0; i < 1000; i++) statuses.push((await fetch(`${base}/api/c?k=${i}`)).status);
      const again = (await fetch(`${base}/api/c?k=5`)).status;
      const extra = await fetch(`${base}/api/c?k=new`).then((r) => r.status);
      return { all: new Set(statuses).size, first: statuses[0], again, extra };
    }, rig.url);
    expect(out).toMatchObject({ all: 1, first: 201, again: 202, extra: 200 }); // 200: refused, so the real server answered
    const dump = JSON.parse(await sessionDump(worker)) as Record<string, Record<string, unknown>>;
    const rec = Object.entries(dump).find(([k]) => k.startsWith('stubstage:tab:'))![1]; // the counters (the request log has its own key)
    expect(Object.keys(rec)).toHaveLength(1000);
    expect(Math.max(...Object.keys(rec).map((k) => k.length))).toBeLessThan(40);
    await expect.poll(() => badge(worker, rig.url + '/')).toBe('!');
  });
});

test.describe('AC-15: a page cannot flood the worker with misses', () => {
  test('10,000 misses give the worker one message, and only this tab shows the badge', async ({ context, worker, rig }) => {
    await seed(worker, file([mock('m', '/api/echo', cue(reply({ json: { via: 'mock' } })))]));
    await worker.evaluate(() => chrome.storage.local.set({ testDelayMs: 1500 }));
    const quiet = await context.newPage();
    await quiet.goto(rig.url + '/quiet');
    const page = await context.newPage();
    await page.goto(rig.url + '/loud');
    // Mocks are late, so each request is let through and reported by the page script: 10,000 reports reach the bridge.
    const sent = await page.evaluate(() => {
      for (let i = 0; i < 10_000; i++) void fetch('data:text/plain,x').catch(() => {});
      return 10_000;
    });
    expect(sent).toBe(10_000);
    await expect.poll(() => badge(worker, rig.url + '/loud')).toBe('!');
    await page.waitForTimeout(800);
    const missed = (await messages(worker)).filter(([m]) => m.type === 'missed');
    // the quiet tab made no request of its own, and neither page can make the other's badge change
    expect(missed.length).toBeLessThanOrEqual(2); // at most one per page load: the quiet page started late as well, but sent none
    expect(missed.filter(([, tab]) => tab === null)).toEqual([]);
    expect(await badge(worker, rig.url + '/quiet')).toBe('');
  });
});

test.describe('AC-16: mocks go only to the frames they can apply to', () => {
  /** One frame per site records the mocks it receives (what a hostile page could see). */
  const recorder = (target: Page | Frame) =>
    target.evaluate(() => {
      const w = window as unknown as { got: string[] };
      w.got = [];
      const parse = JSON.parse;
      JSON.parse = function (text: string, r?: never) {
        w.got.push(String(text));
        return parse(text, r);
      } as typeof JSON.parse;
    });
  const got = (target: Page | Frame) => target.evaluate(() => (window as unknown as { got: string[] }).got.join('\n'));

  test('a mock naming another origin is left out, including on live changes; answers equal the unfiltered ones', async ({ context, worker, rig }) => {
    const at = (id: string, pageUrl: unknown) => mock(id, '/api/echo', { ...cue(reply({ json: { via: id } })), ...(pageUrl ? { match: { url: { type: 'contains', value: '/api/echo' }, pageUrl } } : {}) });
    const mocks: MockData[] = [
      at('for-two', { type: 'exact', value: rig.two + '/' }),
      at('wild-two', { type: 'wildcard', value: `${rig.two}/*` }),
      at('param-two', { type: 'param', value: `${rig.two}/x/:id` }),
      at('for-one-wild', { type: 'wildcard', value: `${rig.url}/*` }),
      at('contains-two', { type: 'contains', value: 'two.localhost' }),
      at('regex-two', { type: 'regex', value: '^http://two' }),
      at('path-only', { type: 'exact', value: '/nope' }),
      at('star-origin', { type: 'wildcard', value: 'http://*.localhost:*/*' }),
      at('no-condition', undefined),
    ];
    await seed(worker, file(mocks));
    const one = await context.newPage();
    await one.goto(rig.url + '/');
    await recorder(one);
    const two = await context.newPage();
    await two.goto(rig.two + '/');
    await recorder(two);
    // Live change: the same mocks again with one more; filtered again.
    await seed(worker, file([...mocks, at('live-for-two', { type: 'exact', value: rig.two + '/' })]));
    await expect.poll(() => got(one)).toContain('no-condition');
    await expect.poll(() => got(two)).toContain('live-for-two');
    const seenOne = await got(one);
    const seenTwo = await got(two);
    for (const gone of ['"for-two"', '"wild-two"', '"param-two"', 'live-for-two']) expect(seenOne, gone).not.toContain(gone);
    for (const kept of ['for-one-wild', 'contains-two', 'regex-two', 'path-only', 'star-origin', 'no-condition']) expect(seenOne, kept).toContain(kept);
    for (const kept of ['for-two', 'wild-two', 'param-two', 'contains-two', 'regex-two', 'path-only', 'star-origin', 'no-condition', 'live-for-two']) expect(seenTwo, kept).toContain(kept);
    expect(seenTwo).not.toContain('for-one-wild');
    // Same answers as without the filter: the first mock of the whole list that fits each page is the one that answers
    // (page one: for-one-wild; page two: for-two). The unit test compares the matcher with and without the filter.
    expect((await echo(one, rig.url + '/api/echo')).via).toBe('for-one-wild');
    expect((await echo(two, rig.two + '/api/echo')).via).toBe('for-two');
  });
});

test.describe('AC-17: what a page can see, and what it cannot change', () => {
  test('page one sees only what is meant for it; forged messages cannot change the stored data or the page copy', async ({ context, worker, rig }) => {
    const base = (id: string, text: string, over: object = {}): MockData => mock(id, '/api/echo', { ...cue(reply({ json: { via: id, text } })), ...over });
    const data = {
      version: 1,
      scenes: [
        { id: 'sOff', name: 'SCENE-OFF-NAME', enabled: false },
        { id: 'sOn', name: 'SCENE-ON-NAME', enabled: true },
      ],
      mocks: [
        base('seen-one', 'BODY-ONE', { match: { url: { type: 'contains', value: '/api/echo' }, pageUrl: { type: 'exact', value: rig.url + '/' } } }),
        base('for-two', 'BODY-TWO-SECRET', { match: { url: { type: 'contains', value: '/api/echo' }, pageUrl: { type: 'exact', value: rig.two + '/' } } }),
        base('everywhere', 'BODY-EVERYWHERE'),
        base('is-off', 'BODY-DISABLED', { enabled: false }),
        base('scene-off', 'BODY-SCENE-OFF', { sceneId: 'sOff' }),
        base('scene-on', 'BODY-SCENE-ON', { sceneId: 'sOn' }),
      ],
    };
    await seed(worker, data);
    const two = await context.newPage();
    await two.goto(rig.two + '/'); // another allowed site, open at the same time
    const page = await context.newPage();
    await page.goto(rig.url + '/');
    await page.evaluate(HOSTILE);
    // Make everything flow once more: a change, a tab counter call, a restart.
    await seed(worker, { ...data, mocks: [...data.mocks, mock('tabbed', '/api/tab', { sequence: { pick: 'order', count: 'tab', cues: [reply({ status: 201 }), reply({ status: 202 })] } })] });
    await expect.poll(() => status(page, rig.url + '/api/tab')).toBe(201);
    await worker.evaluate(async (id) => (globalThis as unknown as { stubstageRestart(t: number): Promise<void> }).stubstageRestart(id), await tabIdOf(worker, rig.url + '/'));
    const text = await page.evaluate(() => (window as unknown as { seen: string }).seen);
    for (const meant of ['seen-one', 'BODY-ONE', 'everywhere', 'BODY-EVERYWHERE', 'scene-on']) expect(text, meant).toContain(meant);
    for (const hidden of ['for-two', 'BODY-TWO-SECRET', 'two.localhost', 'is-off', 'BODY-DISABLED', 'scene-off', 'BODY-SCENE-OFF', 'SCENE-OFF-NAME', 'SCENE-ON-NAME', '"scenes"', 'sOff', 'tabId', 'stubstage:tab:', 'stubstage:data', 'stubstage:live']) expect(text, hidden).not.toContain(hidden);
    const id = String(await tabIdOf(worker, rig.url + '/'));
    expect(text).not.toContain(`"tabId":${id}`);
    // The other site's page: its own mock, none of page one's.
    const dataBefore = JSON.stringify(await stored(worker));
    const liveBefore = await worker.evaluate(async () => (await chrome.storage.local.get('stubstage:live'))['stubstage:live'] as string);
    await page.evaluate(() => {
      const names = ['hello', 'secret', 'ack', 'mocks', 'tick', 'ticked', 'missed', 'restart', 'data', 'live', 'save', 'import'];
      for (const n of names) for (const d of ['{}', '[]', JSON.stringify([{ id: 'x', enabled: true, match: {}, response: { status: 500 } }]), JSON.stringify({ version: 1, mocks: [], scenes: [] })])
        document.dispatchEvent(new CustomEvent('stubstage:' + n, { detail: d }));
      window.postMessage({ type: 'tick', mock: 'x', key: '' }, '*');
    });
    await page.waitForTimeout(400);
    expect(JSON.stringify(await stored(worker))).toBe(dataBefore);
    expect(await worker.evaluate(async () => (await chrome.storage.local.get('stubstage:live'))['stubstage:live'] as string)).toBe(liveBefore);
    expect((await echo(two, rig.two + '/api/echo')).via).toBe('for-two');
  });
});

export type { BrowserContext, Rig };
