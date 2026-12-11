import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportText, loadMockFile, type MockFile } from '@stubstage/core/format';
import { pickCue, type ResponseCue } from '@stubstage/core/mock';
import { appText, designCues } from './demo';
import {
  cardView,
  checkEdit,
  choosePlay,
  createPlayground,
  editInput,
  fileText,
  initialPlay,
  MESSAGES,
  playMock,
  saveCue,
  sendPlay,
  setAfter,
  startOver,
  viewPlay,
  type After,
  type EditInput,
  type PlayState,
} from './playground';

const shownN = (s: PlayState) => viewPlay(s).n;
const sends = (s: PlayState, n: number) => Array.from({ length: n }).reduce<PlayState>((acc) => sendPlay(acc), s);

describe('playground sequence (AC-2)', () => {
  it('starts on cue 1 and plays 2, 3, 4 through pickCue', () => {
    let s = initialPlay();
    const seen = [shownN(s)];
    for (let i = 0; i < 3; i++) {
      s = sendPlay(s);
      seen.push(shownN(s));
    }
    expect(seen).toEqual([1, 2, 3, 4]);
    for (let calls = 1; calls < 10; calls++) {
      const st = { ...initialPlay(), calls };
      expect(viewPlay(st).cue).toBe(pickCue(playMock(st), { calls: calls - 1, elapsed: 0 }));
    }
  });
  it('after cue 4: last stays, loop goes to 1, real shows the real server', () => {
    const at4 = (after: After) => sendPlay(setAfter(choosePlay(initialPlay(), 4), after));
    expect(shownN(at4('last'))).toBe(4);
    expect(shownN(at4('loop'))).toBe(1);
    const real = viewPlay(at4('real'));
    expect(real.ui).toBe('The real server answers');
    expect(real.status).toBe('real server');
    expect(real.body).toBe('');
    expect(real.index).toBe(-1);
    expect(shownN(sends(setAfter(initialPlay(), 'loop'), 5))).toBe(2);
  });
  it('choosing card n shows n and the next send continues from n', () => {
    for (let n = 1; n <= 4; n++) {
      const s = choosePlay(initialPlay(), n);
      expect(shownN(s)).toBe(n);
      expect(shownN(sendPlay(s))).toBe(Math.min(n + 1, 4));
    }
  });
  it('start over goes back to cue 1 and keeps edits', () => {
    const edited = checkEdit({ status: '404', body: '', delay: '0' });
    if (!edited.ok) throw new Error('edit');
    const s = startOver(sendPlay(saveCue(initialPlay(), 2, edited.cue)));
    expect(shownN(s)).toBe(1);
    expect(s.cues[1]).toEqual({ type: 'response', status: 404 });
  });
});

describe('"Your app" text (AC-3)', () => {
  it('gives the 4 design texts', () => {
    expect([1, 2, 3, 4].map((n) => viewPlay(choosePlay(initialPlay(), n)).ui)).toEqual([
      'Your order is being prepared',
      'Status is not available yet',
      'Could not load. We will try again',
      'Your order has arrived',
    ]);
  });
  it('decides by status first, then by json.status', () => {
    expect(appText(400, { status: 'delivered' })).toBe('Could not load. We will try again');
    expect(appText(599, undefined)).toBe('Could not load. We will try again');
    expect(appText(399, { status: 'preparing' })).toBe('Your order is being prepared');
    for (const body of [null, undefined, 'x', 5, [], [{ status: 'delivered' }], {}, { status: null }, { status: 3 }, { status: { a: 1 } }]) {
      expect(appText(200, body)).toBe('Status is not available yet');
    }
    expect(appText(201, { status: 'shipped' })).toBe('Order status: shipped');
    expect(appText(200, { status: 'Delivered' })).toBe('Order status: Delivered');
  });
  it('does not read status from the prototype', () => {
    expect(appText(200, Object.create({ status: 'delivered' }))).toBe('Status is not available yet');
  });
});

describe('editing a cue (AC-4)', () => {
  const ok = (i: EditInput) => {
    const r = checkEdit(i);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    return r.cue;
  };
  const bad = (i: EditInput) => {
    const r = checkEdit(i);
    if (r.ok) throw new Error('expected errors');
    return r;
  };
  const base: EditInput = { status: '200', body: '', delay: '0' };

  it('takes status 200 to 599 whole numbers only', () => {
    for (const s of ['200', '599', ' 404 ']) expect(ok({ ...base, status: s }).status).toBe(Number(s));
    for (const s of ['199', '600', '', '20.5', '2e2', '-200', '+200', 'abc', '0x10', '２００']) expect(bad({ ...base, status: s }).errors.status).toBe(MESSAGES.status);
  });
  it('takes delay 0 to 10000 and leaves 0 out of the cue', () => {
    expect(ok(base)).toEqual({ type: 'response', status: 200 });
    expect(ok({ ...base, delay: '10000' }).delay).toBe(10000);
    expect(ok({ ...base, delay: '1' }).delay).toBe(1);
    for (const d of ['10001', '-1', '', '1.5', '1e3', 'x']) expect(bad({ ...base, delay: d }).errors.delay).toBe('Delay must be 0 to 10000 ms');
  });
  it('takes JSON or empty for the body', () => {
    expect(ok({ ...base, body: '' })).not.toHaveProperty('json');
    expect(ok({ ...base, body: '  \n ' })).not.toHaveProperty('json');
    expect(ok({ ...base, body: 'null' }).json).toBeNull();
    expect(ok({ ...base, body: '[1, {"a": true}]' }).json).toEqual([1, { a: true }]);
    expect(ok({ ...base, body: '"text"' }).json).toBe('text');
    for (const b of ['{', 'undefined', "{'a':1}", '1e999', '[1e999]', '{"a": NaN}', 'abc']) expect(bad({ ...base, body: b }).errors.body).toBe('Body must be JSON, or empty');
  });
  it('refuses the key __proto__ anywhere in the body', () => {
    for (const b of ['{"__proto__": {}}', '{"a": [{"__proto__": 1}]}', '[{"x": {"__proto__": null}}]']) expect(bad({ ...base, body: b }).errors.body).toBe('Body must not use the key __proto__');
    expect(ok({ ...base, body: '{"proto": 1, "__proto": 2}' }).json).toEqual({ proto: 1, __proto: 2 });
  });
  it('survives a very deep body', () => {
    const deep = '['.repeat(200000) + ']'.repeat(200000);
    const r = checkEdit({ ...base, body: deep });
    if (r.ok) expect(() => fileText({ ...initialPlay(), cues: [r.cue] })).not.toThrow();
    else expect(r.errors.body).toBe('Body must be JSON, or empty');
  });
  it('reports every error and the first invalid field in form order', () => {
    const r = bad({ status: 'x', body: '{', delay: '-1' });
    expect(Object.keys(r.errors)).toEqual(['status', 'body', 'delay']);
    expect(r.first).toBe('status');
    expect(bad({ ...base, body: '{', delay: '-1' }).first).toBe('body');
    expect(bad({ ...base, delay: '-1' }).first).toBe('delay');
  });
  it('gives the form its start values', () => {
    const [c1, , c3] = designCues();
    expect(editInput(c1!)).toEqual({ status: '200', body: '{\n  "status": "preparing"\n}', delay: '0' });
    expect(editInput(c3!)).toMatchObject({ status: '500', delay: '2000' });
    expect(editInput({ type: 'response', status: 204 })).toEqual({ status: '204', body: '', delay: '0' });
  });
  it('saving plays the edited cue and the next send continues after it', () => {
    const s = saveCue(initialPlay(), 2, ok({ status: '201', body: '{"status":"shipped"}', delay: '0' }));
    expect(viewPlay(s).n).toBe(2);
    expect(viewPlay(s).ui).toBe('Order status: shipped');
    expect(viewPlay(sendPlay(s)).n).toBe(3);
  });
  it('words the cards', () => {
    const s = initialPlay();
    expect(cardView(s, 0, 'Order is being prepared')).toMatchObject({ what: 'Order is being prepared', status: '200 OK', edited: false });
    expect(cardView(s, 2, 'Server fails after 2 s')).toMatchObject({ what: 'Server fails after 2 s', status: '500 error' });
    const e = saveCue(s, 3, ok({ status: '503', body: '', delay: '1500' }));
    expect(cardView(e, 2, 'x')).toMatchObject({ what: 'Edited cue', status: '503 error, after 1.5 s', edited: true });
    const e2 = saveCue(s, 1, ok({ status: '200', body: '{"status":"preparing"}', delay: '0' }));
    expect(cardView(e2, 0, 'Order is being prepared').edited).toBe(false);
    const e3 = saveCue(s, 1, ok({ status: '201', body: '{"status":"preparing"}', delay: '0' }));
    expect(cardView(e3, 0, 'x')).toMatchObject({ what: 'Edited cue', status: '201 OK' });
  });
});

describe('waiting and cancelling (AC-5)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const make = () => {
    const log: string[] = [];
    const p = createPlayground((_s, shown) => log.push(shown.waiting === null ? shown.ui : `Waiting ${shown.waiting} s…`));
    return { p, log, last: () => log[log.length - 1] };
  };
  it('shows Waiting 2 s… then the answer after the real delay', () => {
    const { p, last } = make();
    p.choose(3);
    expect(last()).toBe('Waiting 2 s…');
    vi.advanceTimersByTime(1999);
    expect(last()).toBe('Waiting 2 s…');
    vi.advanceTimersByTime(1);
    expect(last()).toBe('Could not load. We will try again');
  });
  it('answers at once when a cue has no delay', () => {
    const { p, last } = make();
    p.send();
    expect(last()).toBe('Status is not available yet');
  });
  it('a send, choose, start over or reset cancels the wait; only the newest answer shows', () => {
    const acts: ((p: ReturnType<typeof make>['p']) => void)[] = [(p) => p.send(), (p) => p.choose(1), (p) => p.startOver(), (p) => p.reset()];
    for (const act of acts) {
      const { p, log, last } = make();
      p.choose(3);
      vi.advanceTimersByTime(1000);
      act(p);
      const after = log.length;
      vi.advanceTimersByTime(10000);
      expect(log.length).toBe(after);
      expect(log).not.toContain('Could not load. We will try again');
      expect(last()).not.toMatch(/Waiting/);
    }
  });
  it('two waits in a row: the first answer never shows', () => {
    const { p, log } = make();
    p.choose(3);
    vi.advanceTimersByTime(500);
    p.choose(3);
    vi.advanceTimersByTime(1600);
    expect(log.at(-1)).toBe('Waiting 2 s…');
    vi.advanceTimersByTime(400);
    expect(log.at(-1)).toBe('Could not load. We will try again');
    expect(log.filter((l) => l.startsWith('Could')).length).toBe(1);
  });
  it('waits for an edited delay, up to the 10 s cap', () => {
    const { p, last } = make();
    const r = checkEdit({ status: '200', body: '{"status":"delivered"}', delay: '10000' });
    if (!r.ok) throw new Error('edit');
    p.save(1, r.cue);
    expect(last()).toBe('Waiting 10 s…');
    vi.advanceTimersByTime(9999);
    expect(last()).toBe('Waiting 10 s…');
    vi.advanceTimersByTime(1);
    expect(last()).toBe('Your order has arrived');
  });
  it('changing the Then rule while waiting does not cancel or change what shows', () => {
    const { p, last } = make();
    p.choose(3);
    p.setAfter('loop');
    expect(last()).toBe('Waiting 2 s…');
    vi.advanceTimersByTime(2000);
    expect(last()).toBe('Could not load. We will try again');
  });
});

describe('the Then rule and reset (AC-6, AC-7)', () => {
  it('sets sequence.after and keeps pick order', () => {
    for (const after of ['last', 'loop', 'real'] as const) {
      const m = playMock(setAfter(initialPlay(), after));
      expect(m.sequence?.after).toBe(after);
      expect(m.sequence?.pick).toBe('order');
    }
  });
  it('reset restores cues, after and the counter', () => {
    vi.useFakeTimers();
    const p = createPlayground(() => {});
    p.save(2, { type: 'response', status: 500, delay: 100 });
    p.setAfter('real');
    p.reset();
    expect(p.state).toEqual(initialPlay());
    expect(p.shown.n).toBe(1);
    expect(p.shown.waiting).toBeNull();
    vi.useRealTimers();
  });
});

describe('the mock file (AC-8)', () => {
  const edits = (): PlayState[] => {
    const out: PlayState[] = [];
    const bodies = ['', '{"b": 1, "a": {"z": [3, {"y": 1, "x": 2}], "c": null}}', 'null', '[]', '"s"', '0', '-0', 'true', '{"": 1, "10": 2, "2": 3}', '12345678901234567890', '{"é": "ü\\n"}'];
    for (const status of ['200', '599', '404']) {
      for (const delay of ['0', '1', '10000']) {
        for (const body of bodies) {
          const r = checkEdit({ status, body, delay });
          if (!r.ok) throw new Error(JSON.stringify(r));
          for (const after of ['last', 'loop', 'real'] as const) {
            out.push(setAfter(saveCue(initialPlay(), 2, r.cue), after));
          }
        }
      }
    }
    return out;
  };

  const check = (s: PlayState) => {
    const text = fileText(s);
    const file: MockFile = { version: 1, mocks: [playMock(s)], scenes: [] };
    expect(text).toBe(exportText(file));
    const loaded = loadMockFile(JSON.parse(text));
    expect(loaded.ok).toBe(true);
    return text;
  };

  it('is the default file, equal to core exportText and loadable', () => {
    const text = check(initialPlay());
    const file = JSON.parse(text);
    expect(file.scenes).toEqual([]);
    expect(file.mocks).toHaveLength(1);
    expect(file.mocks[0]).toMatchObject({
      id: 'playground-order',
      name: 'Order status',
      enabled: true,
      match: { methods: ['GET'], url: { type: 'contains', value: '/api/orders/' } },
      sequence: { pick: 'order', after: 'last' },
    });
    expect(file.mocks[0].sequence.cues).toHaveLength(4);
    expect(text).not.toContain('$schema');
    expect(text.endsWith('}\n')).toBe(true);
  });
  it('matches core and loads for a table of edits at min, max and default', () => {
    const all = edits();
    expect(all.length).toBeGreaterThan(200);
    for (const s of all) check(s);
  });
  it('matches core when every cue is edited and after the state moves', () => {
    let s = initialPlay();
    for (let n = 1; n <= 4; n++) {
      const r = checkEdit({ status: String(200 + n * 90), body: `{"n": ${n}, "status": "s${n}"}`, delay: String(n * 1000) });
      if (!r.ok) throw new Error('edit');
      s = sendPlay(saveCue(s, n, r.cue));
      check(s);
    }
  });
  it('keeps the exported default cue order: delay, type, status, json', () => {
    const text = fileText(initialPlay());
    expect(text).toMatch(/"delay": 2000,\s+"type": "response",\s+"status": 500,\s+"json": \{/);
  });
  it('is the same text the default page shows (cues are copies, never shared)', () => {
    const a = initialPlay();
    const b = initialPlay();
    expect(a.cues[0]).not.toBe(b.cues[0]);
    (a.cues[0] as ResponseCue).status = 500;
    expect(initialPlay().cues[0]?.status).toBe(200);
  });
});
