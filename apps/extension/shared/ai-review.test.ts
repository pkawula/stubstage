import { describe, expect, it } from 'vitest';
import { checkMock } from '@stubstage/core/check';
import { loadMockFile } from '@stubstage/core/format';
import { runScenarios, standInPayload, type AskResult, type PendingPack } from '@stubstage/core/ai-scenarios';
import { askResultOf, ENDPOINTS, loadFixtures, type ScenarioFixture } from './ai-scenario-fixtures';
import { editedPack, defaultTicks, expectedOf, formOf, marksOfScenario, mockOf, reviewView, scenesToAdd, addThenClear, ticksAfterApi } from './ai-review-view';
import { checkOne } from './api-keep';
import type { KeptApi } from './api-check';
import { createStore, DATA_KEY, type StoreApi } from './store';
import { API_KEY } from './keys';
import { discardPending, savePending } from './ai-pending';
import { text } from './text/text';
import { checkText, scenarioWords } from './text/compose';

// #35 AC-1..4, 6, 8..12, 14: the review of a pending pack built from the #34 recorded fixtures, without the DOM.

const fixtures = loadFixtures();
const named = (file: string) => fixtures.find((f) => f.file === file)!.fixture;
async function packOf(fx: ScenarioFixture): Promise<PendingPack> {
  const endpoint = ENDPOINTS[fx.endpoint]!;
  let n = 0;
  const ask = async (): Promise<AskResult> => askResultOf(fx.replies[Math.min(n++, fx.replies.length - 1)]!);
  const r = await runScenarios(
    { endpoint, kinds: fx.kinds, count: fx.count, model: fx.model, provider: 'ollama', site: 'localhost', apiName: 'orders-api.yaml', payloadText: standInPayload(endpoint).text, text: checkText, words: scenarioWords },
    { ask, now: () => new Date('2026-12-09T12:00:00Z'), uuid: () => 'pack-fixture', seed: () => 7 },
  );
  return r.pack;
}
const api = (key: keyof typeof ENDPOINTS = 'users', over: Partial<KeptApi> = {}): KeptApi => ({ name: 'orders-api.yaml', format: 'OpenAPI 3.1', updated: 1, endpoints: [ENDPOINTS[key]!], notLoaded: 0, marks: [], newly: [], ...over });

describe('AC-1, AC-2: rows and chips', () => {
  it('title, one row per kept scenario in pack order, chips by kind', async () => {
    const pack = await packOf(named('users-default.json'));
    const v = reviewView(pack, api());
    expect(v.title).toBe('6 scenarios for GET /api/users/:id');
    expect(v.rows.map((r) => r.name)).toEqual(pack.scenarios.map((s) => s.name));
    expect(v.rows.map((r) => r.chip.text)).toEqual(['Matches API', 'Breaks on purpose', 'Matches API', '404', 'Matches API', 'Breaks on purpose']);
    expect(v.rows.find((r) => r.chip.text === '404')!.chip.tone).toBe('bad');
    expect(defaultTicks(v)).toEqual(pack.scenarios.map((s) => s.id));
  });
  it('good-bad-good reads "3 cues", a stream "N steps"', async () => {
    // the recorded gbg run was dropped whole, so the scenario is made here: valid, 200, 404, 200
    const base = await packOf(named('users-default.json'));
    const good = { id: 1, name: 'A', email: 'a@b.c', role: 'admin' };
    const made = { ...base.scenarios[0]!, id: 's9', kind: 'goodBadGood' as const, mock: { ...base.scenarios[0]!.mock, sequence: { pick: 'order' as const, cues: [{ type: 'response' as const, status: 200, json: good }, { type: 'response' as const, status: 404, json: { message: 'no' } }, { type: 'response' as const, status: 200, json: good }] } } };
    const gbg = reviewView({ ...base, scenarios: [made] }, api());
    expect(gbg.rows.map((r) => r.chip.text)).toEqual(['3 cues']);
    const sse = reviewView(await packOf(named('made-sse-ok.json')), api('feed'));
    expect(sse.rows[0]!.chip.text).toMatch(/^\d+ steps?$/);
  });
  it('singular title for one scenario', async () => {
    const pack = await packOf(named('made-missing-400-then-ok.json'));
    expect(reviewView(pack, api()).title).toBe('1 scenario for GET /api/users/:id');
  });
});

describe('AC-3, AC-4: dropped', () => {
  it('a dropped qwen3 case carries the message of the last failure', async () => {
    const pack = await packOf(named('made-missing-400.json'));
    const v = reviewView(pack, api());
    expect(v.title).toBe('No scenarios to add');
    expect(v.rows).toEqual([]);
    expect(v.dropped).toHaveLength(1);
    expect(v.dropped[0]!.field).toBe(pack.dropped[0]!.field);
    expect(`${v.dropped[0]!.before}${v.dropped[0]!.field}${v.dropped[0]!.after}`).toBe(`${pack.dropped[0]!.message.startsWith(pack.dropped[0]!.field + ' ') ? pack.dropped[0]!.message : pack.dropped[0]!.field + ' ' + pack.dropped[0]!.message}.`);
    expect(v.dropped[0]!.after.endsWith('.')).toBe(true);
  });
  it('a users-missing run that keeps two and drops two', async () => {
    const pack = await packOf(named('made-missing-two-dropped.json'));
    const v = reviewView(pack, api());
    expect(v.rows).toHaveLength(2);
    expect(v.dropped).toHaveLength(2);
  });
});

describe('AC-6: an edit is checked again and replaces the scenario', () => {
  it('a valid edit of a broken scenario makes it valid', async () => {
    const pack = await packOf(named('users-default.json'));
    const s = pack.scenarios.find((x) => x.breaks)!;
    const mock = mockOf(s);
    const cue = mock.sequence!.cues[0]! as { json: Record<string, unknown> };
    cue.json = { id: 1, name: 'A', email: 'a@b.c', role: 'admin' };
    mock.name = '  Fixed one ';
    const next = editedPack(pack, s.id, mock, [], checkOne(mock, { openapi: api() }));
    const got = next.scenarios.find((x) => x.id === s.id)!;
    expect(got.name).toBe('Fixed one');
    expect(got.mock.name).toBe('Fixed one');
    expect(got.breaks).toBeUndefined();
    expect(got.edit).toBeUndefined();
    expect(expectedOf(got)).toEqual({ marked: [], open: [] });
    expect(next.scenarios.map((x) => x.id)).toEqual(pack.scenarios.map((x) => x.id));
    expect(pack.scenarios.find((x) => x.id === s.id)!.breaks).toBeDefined();
  });
  it('only problems kept on purpose -> broken with those marks; open ones -> "Doesn\'t match"', async () => {
    const pack = await packOf(named('users-default.json'));
    const s = pack.scenarios.find((x) => x.kind === 'normal')!;
    const mock = mockOf(s);
    const cue = mock.sequence!.cues[0]! as { json: Record<string, unknown> };
    delete cue.json.email;
    cue.json.role = 'boss';
    const result = checkOne(mock, { openapi: api() });
    expect(result.problems.map((p) => p.field).sort()).toEqual(['email', 'role']);
    const email = result.problems.find((p) => p.field === 'email')!;
    const marks = [{ mock: mock.id, status: 200, field: 'email' }];
    const some = editedPack(pack, s.id, mock, marks, result).scenarios.find((x) => x.id === s.id)!;
    expect(some.breaks).toEqual({ field: 'email', rule: email.rule });
    expect(some.edit).toEqual({ marked: [{ field: 'email', rule: 'required' }], open: [{ field: 'role', rule: 'enum' }] });
    const view = reviewView(editedPack(pack, s.id, mock, marks, result), api());
    const row = view.rows.find((r) => r.id === s.id)!;
    expect(row.chip).toEqual({ text: text.check.chipBad, tone: 'bad' });
    expect(row.drift).toBe(false);
    const both = editedPack(pack, s.id, mock, [...marks, { mock: mock.id, status: 200, field: 'role' }], result).scenarios.find((x) => x.id === s.id)!;
    expect(both.edit).toEqual({ marked: [{ field: 'email', rule: 'required' }, { field: 'role', rule: 'enum' }], open: [] });
    const chip = reviewView(editedPack(pack, s.id, mock, [...marks, { mock: mock.id, status: 200, field: 'role' }], result), api()).rows.find((r) => r.id === s.id)!.chip;
    expect(chip.text).toBe(text.ai.gen.chip.broken);
  });
  it('without an API file the expected result stays; the name still changes', async () => {
    const pack = await packOf(named('users-default.json'));
    const s = pack.scenarios.find((x) => x.breaks)!;
    const mock = { ...mockOf(s), name: 'Renamed' };
    const got = editedPack(pack, s.id, mock, [], undefined).scenarios.find((x) => x.id === s.id)!;
    expect(got.name).toBe('Renamed');
    expect(got.breaks).toEqual(s.breaks);
  });
  it('the marks the editor opens with are the problems kept on purpose', async () => {
    const pack = await packOf(named('users-default.json'));
    const s = pack.scenarios.find((x) => x.breaks)!;
    expect(marksOfScenario(s, api())).toEqual([{ mock: s.id, status: 200, field: s.breaks!.field }]);
    expect(marksOfScenario(s, undefined)).toEqual([]);
  });
});

describe('#296 a list field broken on purpose in several items', () => {
  it('#296 AC-4: "Breaks on purpose", ticked, no drift; Edit keeps each problem; Add saves one mark per problem', async () => {
    const list = { method: 'GET', path: '/api/users/{id}', responses: [{ status: 200, schema: { type: 'object', properties: { items: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } } }, required: ['items'] } }] };
    const reply = { scenarios: [{ slot: 0, kind: 'missing', name: 'No names', intent: 'x', marked: 'broken', breaksField: 'items[].name', breaksRule: 'required', cues: [{ status: 200, body: '{"items":[{},{}]}', delayMs: null }], streamStatus: null, steps: [] }] };
    const run = await runScenarios(
      { endpoint: list, kinds: ['missing'], count: 1, model: 'm', provider: 'ollama', site: 'localhost', apiName: 'a', payloadText: standInPayload(list).text, text: checkText, words: scenarioWords },
      { ask: async () => ({ ok: true, value: reply }) },
    );
    const kept = api('users', { endpoints: [list] });
    const view = reviewView(run.pack, kept);
    expect(view.rows.map((r) => [r.chip.text, r.drift])).toEqual([[text.ai.gen.chip.broken, false]]);
    expect(defaultTicks(view)).toEqual([run.pack.scenarios[0]!.id]);
    const fields = ['items[0].name', 'items[1].name'];
    expect(marksOfScenario(run.pack.scenarios[0]!, kept).map((m) => m.field)).toEqual(fields);
    expect(scenesToAdd(run.pack, [run.pack.scenarios[0]!.id], kept).marks.map((m) => m.field)).toEqual(fields);
  });
});

describe('AC-12: the API file changed', () => {
  it('a replaced file that no longer agrees: "Doesn\'t match", unticked; the rest stays ticked', async () => {
    const pack = await packOf(named('users-default.json'));
    const looser = { ...ENDPOINTS.users!, responses: ENDPOINTS.users!.responses.map((r) => (r.status === 200 ? { ...r, schema: { ...(r.schema as object), required: ['id', 'email', 'role'] } } : r)) };
    const v = reviewView(pack, api('users', { endpoints: [looser] }));
    const bad = v.rows.filter((r) => r.chip.text === text.check.chipBad);
    expect(bad.length).toBeGreaterThan(0);
    expect(bad.every((r) => r.drift)).toBe(true);
    expect(defaultTicks(v)).toEqual(v.rows.filter((r) => !r.drift).map((r) => r.id));
    expect(defaultTicks(v).length).toBeLessThan(v.rows.length);
  });
  it('an endpoint the file no longer lists: every row differs', async () => {
    const pack = await packOf(named('users-default.json'));
    const v = reviewView(pack, api('feed'));
    expect(v.rows.every((r) => r.drift && r.chip.text === text.check.chipBad)).toBe(true);
    expect(defaultTicks(v)).toEqual([]);
  });
  it('no API file: "Not checked", all ticked', async () => {
    const pack = await packOf(named('users-default.json'));
    const v = reviewView(pack, undefined);
    expect(v.rows.every((r) => r.chip.text === 'Not checked' && !r.drift)).toBe(true);
    expect(defaultTicks(v)).toHaveLength(6);
  });
});

describe('AC-11: Try again', () => {
  it('the form comes back with the endpoint, the kinds and the count of the run', async () => {
    expect(formOf(await packOf(named('users-default.json')))).toEqual({ endpoint: 'GET /api/users/:id', kinds: ['normal', 'missing', 'edge', 'error'], count: '6' });
    expect(formOf(await packOf(named('users-missing.json')))).toEqual({ endpoint: 'GET /api/users/:id', kinds: ['missing'], count: '4' });
  });
});

describe('AC-8, AC-9, AC-10: Add writes in one go', () => {
  const memory = (initial: Record<string, unknown> = {}) => {
    const data = new Map<string, unknown>(Object.entries(structuredClone(initial)));
    const state = { fail: false, writes: 0 };
    const storage: StoreApi['storage'] = {
      get: async (key) => Object.fromEntries([key].flat().filter((k) => data.has(k)).map((k) => [k, structuredClone(data.get(k))])),
      remove: async (key) => void data.delete(key),
      set: async (items) => {
        if (state.fail) throw new Error('disk full of nothing');
        state.writes++;
        for (const [k, v] of Object.entries(items)) data.set(k, structuredClone(v));
      },
    };
    return { data, state, storage, store: createStore({ storage }) };
  };
  it('the ticked scenarios become scenes, the broken ones get marks by the new mock id, in one write', async () => {
    const pack = await packOf(named('users-default.json'));
    const m = memory({ [API_KEY]: api() });
    const ids = pack.scenarios.filter((s) => s.id !== 's1').map((s) => s.id);
    let n = 0;
    const { file, marks } = scenesToAdd(pack, ids, api(), () => `new-${++n}`);
    expect(file.scenes).toHaveLength(5);
    expect(file.scenes.map((s) => s.enabled)).toEqual([true, false, false, false, false]);
    expect(marks).toHaveLength(pack.scenarios.filter((s) => s.id !== 's1' && s.breaks).length);
    expect(marks.every((x) => file.mocks.some((mm) => mm.id === x.mock))).toBe(true);
    const r = await m.store.addScenes(file, marks);
    expect(r.ok).toBe(true);
    expect(m.state.writes).toBe(1);
    const saved = (await m.store.read()) as { ok: true; value: { scenes: unknown[]; mocks: { id: string }[] } };
    expect(saved.value.scenes).toHaveLength(5);
    expect((await m.store.readApi())!.marks).toEqual(marks);
    expect(loadMockFile(JSON.parse(JSON.stringify(saved.value))).ok).toBe(true);
    // every added scenario checks as the pack said
    for (const mm of file.mocks) {
      const c = checkMock(mm, [ENDPOINTS.users!], checkText);
      expect(c.state).toBe('checked');
    }
  });
  it('nit 1: the scenes added but the pack not cleared is `stuck` (Add locks); a failed add is `failed`', async () => {
    const ok = async () => ({ ok: true });
    expect(await addThenClear(ok, async () => false)).toBe('stuck');
    expect(await addThenClear(ok, async () => true)).toBe('added');
    let cleared = false;
    expect(await addThenClear(async () => ({ ok: false }), async () => ((cleared = true), true))).toBe('failed');
    expect(cleared).toBe(false);
  });
  it('nit 2: when the API file loads after the pack, drifted rows are unticked unless the user already ticked', async () => {
    const pack = await packOf(named('users-default.json'));
    const withApi = reviewView(pack, api('users', { updated: 2 }));
    const withoutApi = reviewView(pack, undefined);
    const drifted = withApi.rows.filter((r) => r.drift).map((r) => r.id);
    const before = new Set(defaultTicks(withoutApi));
    expect(ticksAfterApi(before, false, withApi)).toEqual(new Set(defaultTicks(withApi)));
    for (const id of drifted) expect(ticksAfterApi(before, false, withApi).has(id)).toBe(false);
    expect(ticksAfterApi(before, true, withApi)).toBe(before);
  });
  it('a failed write adds nothing: no scenes, no marks; the pack stays', async () => {
    const pack = await packOf(named('users-default.json'));
    const m = memory({ [API_KEY]: api() });
    expect(await savePending({ get: m.storage.get, set: m.storage.set, remove: m.storage.remove } as never, pack)).toBe('saved');
    const before = JSON.stringify([...m.data]);
    m.state.fail = true;
    const { file, marks } = scenesToAdd(pack, pack.scenarios.map((s) => s.id), api());
    const r = await m.store.addScenes(file, marks);
    expect(r.ok).toBe(false);
    expect(JSON.stringify([...m.data])).toBe(before);
    expect(m.data.has('stubstage:ai-pending')).toBe(true);
    expect(m.data.has(DATA_KEY)).toBe(false);
  });
  it('a data file that is broken refuses the add', async () => {
    const pack = await packOf(named('users-default.json'));
    const m = memory({ [DATA_KEY]: { version: 1, mocks: 'nope', scenes: [] } });
    const { file, marks } = scenesToAdd(pack, ['s1'], undefined);
    expect((await m.store.addScenes(file, marks)).ok).toBe(false);
    expect(await discardPending(m.storage)).toBe(true);
  });
  it('without an API file nothing is marked and Add still works', async () => {
    const pack = await packOf(named('users-default.json'));
    const m = memory();
    const { file, marks } = scenesToAdd(pack, pack.scenarios.map((s) => s.id), undefined);
    expect(marks).toEqual([]);
    expect((await m.store.addScenes(file, marks)).ok).toBe(true);
  });
});

describe('AC-10: reviewing never writes', () => {
  it('the view and the edit of a pack are pure: the pack passed in is unchanged', async () => {
    const pack = await packOf(named('users-default.json'));
    const copy = structuredClone(pack);
    reviewView(pack, api());
    const s = pack.scenarios[0]!;
    editedPack(pack, s.id, { ...mockOf(s), name: 'x' }, [], undefined);
    scenesToAdd(pack, [s.id], api());
    expect(pack).toEqual(copy);
  });
});
