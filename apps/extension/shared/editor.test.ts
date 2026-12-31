import { describe, expect, it } from 'vitest';
import type { MockDef } from '@stubstage/core/format';
import {
  addCue, bodyKindOf, bodyMatchOf, bodyMatchType, switchBodyMatch, conflictOf, copyCue, cuesOf, deleteCue, describe as words, getIn, isDirty, keepDraft, loaderErrors, moveCue, parseDraft, parseText, pretty, readDraft, refault, retypeCue, saveErrors, setIn,
  startMock, starts, tidy, withBody, keptBad, type Draft, type DraftArea, type J,
} from './editor';
import { draftKey } from './keys';

const filled = (kind: Parameters<typeof startMock>[0]): J => setIn(startMock(kind, 'n1'), ['match', 'url', 'value'], '/api/x') as J;
const scenes = [{ id: 's1', name: 'Scene', enabled: true }];

describe('gh-13-14 AC-16 and gh-21 AC-1: the starts', () => {
  it('offers exactly the six, in order', () => {
    expect(starts().map((s) => s.label)).toEqual(['Answer it', 'Answer in order', 'Stream an answer', 'Slow it down', 'Make it fail', 'Change what is sent']);
  });
  it.each(starts().map((s) => s.kind))('%s is valid for the loader and for a save once the address is filled', (kind) => {
    expect(loaderErrors(startMock(kind, 'n1'), [])).toEqual([]);
    expect(saveErrors(startMock(kind, 'n1'), [], 'n1')).toEqual([{ path: 'match.url.value', message: 'Fill in the address' }]);
    expect(saveErrors(filled(kind), [], 'n1')).toEqual([]);
  });
  it('each start has its own shape', () => {
    expect(cuesOf(startMock('order', 'a'))).toHaveLength(2);
    expect(cuesOf(startMock('slow', 'a'))[0]).toMatchObject({ delay: 2000 });
    expect(cuesOf(startMock('fail', 'a'))[0]).toMatchObject({ type: 'fault' });
    expect(startMock('change', 'a')).toMatchObject({ request: { body: { type: 'replace' } } });
    expect(startMock('change', 'a').sequence).toBeUndefined();
    expect(startMock('answer', 'a').enabled).toBe(true);
  });
});

describe('gh-13-14 AC-17: plain JSON edits keep what they do not touch', () => {
  it('setIn copies, sets and removes, and leaves the original alone', () => {
    const a: J = { match: { url: { type: 'exact', value: 'x' }, query: { q: { present: true } } }, name: 'n' };
    const b = setIn(a, ['match', 'url', 'value'], 'y') as J;
    expect(getIn(b, ['match', 'url', 'value'])).toBe('y');
    expect(getIn(b, ['match', 'query'])).toEqual({ q: { present: true } });
    expect(getIn(a, ['match', 'url', 'value'])).toBe('x');
    expect(setIn(b, ['name'], undefined)).not.toHaveProperty('name');
    expect(getIn(setIn({}, ['a', 'b', 0], 1), ['a', 'b', 0])).toBe(1);
  });
  it('cues can be added, copied, deleted and moved; the last one stays', () => {
    let m = startMock('order', 'a') as J;
    m = addCue(m);
    expect(cuesOf(m).map((c) => c.status)).toEqual([200, 500, 200]);
    m = copyCue(m, 1);
    expect(cuesOf(m).map((c) => c.status)).toEqual([200, 500, 500, 200]);
    expect(cuesOf(m)[1]).not.toBe(cuesOf(m)[2]);
    m = moveCue(m, 1, -1);
    expect(cuesOf(m).map((c) => c.status)).toEqual([500, 200, 500, 200]);
    expect(moveCue(m, 0, -1)).toBe(m);
    m = deleteCue(m, 0);
    expect(cuesOf(m).map((c) => c.status)).toEqual([200, 500, 200]);
    let one = startMock('answer', 'a') as J;
    one = deleteCue(one, 0);
    expect(cuesOf(one)).toHaveLength(1);
  });
  it('a cue changes type and keeps repeat, weight, calls, time and delay', () => {
    const cue: J = { type: 'response', status: 200, json: {}, repeat: 2, weight: 3, calls: { from: 1 }, time: { to: 5 }, delay: 100 };
    expect(retypeCue(cue, 'fault')).toEqual({ type: 'fault', kind: 'network-error', repeat: 2, weight: 3, calls: { from: 1 }, time: { to: 5 }, delay: 100 });
    expect(retypeCue(cue, 'real')).toEqual({ type: 'real', repeat: 2, weight: 3, calls: { from: 1 }, time: { to: 5 }, delay: 100 });
    expect(retypeCue({ type: 'real', delay: 5 }, 'response')).toEqual({ type: 'response', status: 200, delay: 5 });
  });
  it('a fault kind drops what only cut-body uses, and cut-body asks for bytes', () => {
    const cut = refault({ type: 'fault', kind: 'network-error' }, 'cut-body');
    expect(cut).toEqual({ type: 'fault', kind: 'cut-body', bytes: 10 });
    expect(refault({ ...cut, status: 200, text: 'x' }, 'timeout')).toEqual({ type: 'fault', kind: 'timeout' });
    expect(loaderErrors({ ...(startMock('fail', 'a') as J), sequence: { pick: 'order', cues: [cut] } }, [])).toEqual([]);
  });
  it('a body has one kind at most', () => {
    const c: J = { type: 'response', status: 200, json: { a: 1 } };
    expect(bodyKindOf(c)).toBe('json');
    expect(withBody(c, 'text')).toEqual({ type: 'response', status: 200, text: '' });
    expect(withBody(c, 'none')).toEqual({ type: 'response', status: 200 });
    expect(bodyKindOf({})).toBe('none');
  });
  it('tidy drops an empty request or response only when the mock stays valid', () => {
    expect(tidy({ sequence: {}, request: {} })).toEqual({ sequence: {} });
    expect(tidy({ request: {} })).toEqual({ request: {} });
  });
});

describe('gh-13-14 AC-18: the JSON view', () => {
  it('parses an object, and says why when it is not one', () => {
    expect(parseText('{"a":1}')).toEqual({ ok: true, value: { a: 1 } });
    expect(parseText('{"a":')).toMatchObject({ ok: false });
    expect(parseText('[1]')).toEqual({ ok: false, message: 'A mock must be a JSON object' });
    expect(parseText('null').ok).toBe(false);
  });
  it('form edits and back change nothing: parts the form does not show are kept', () => {
    const m: J = { ...filled('answer'), match: { methods: ['GET'], url: { type: 'exact', value: '/x' }, query: { a: { equals: '1' } }, headers: { h: { present: true } }, body: { contains: 'q' }, pageUrl: { type: 'contains', value: 'app' } } };
    const edited = setIn(setIn(m, ['name'], 'Renamed'), ['sequence', 'cues', 0, 'status'], 201) as J;
    expect(edited.match).toEqual(m.match);
    const text = pretty(edited);
    const back = parseText(text);
    expect(back.ok && back.value).toEqual(edited);
    expect(loaderErrors(edited, [])).toEqual([]);
  });
});

describe('gh-13-14 AC-19: checking with the existing loader', () => {
  it('maps loader errors to paths inside the mock', () => {
    const m = setIn(filled('answer'), ['sequence', 'cues', 0, 'status'], 99) as J;
    const errors = loaderErrors(m, []);
    expect(errors.map((e) => e.path)).toEqual(['sequence.cues.0.status']);
    expect(words('sequence.cues.0.status')).toBe('Cue 1 status');
    expect(words('match.url.value')).toBe('Address');
  });
  it('an unknown field, a missing scene and a changed id are refused with their path', () => {
    expect(loaderErrors({ ...filled('answer'), extra: 1 }, []).map((e) => e.path)).toEqual(['extra']);
    expect(loaderErrors({ ...filled('answer'), sceneId: 'gone' }, scenes).map((e) => e.path)).toEqual(['sceneId']);
    expect(saveErrors({ ...filled('answer'), id: 'other' }, [], 'n1')).toEqual([{ path: 'id', message: 'The id of a mock cannot change' }]);
  });
  it('a regex the engine cannot run is an error at its field', () => {
    const m = setIn(filled('answer'), ['match', 'url'], { type: 'regex', value: '(?=a)' }) as J;
    expect(saveErrors(m, [], 'n1').map((e) => e.path)).toEqual(['match.url.value']);
  });
  it('something that is not a mock gives errors for the whole mock, not a throw', () => {
    expect(loaderErrors(5, []).length).toBeGreaterThan(0);
    expect(loaderErrors({}, []).length).toBeGreaterThan(0);
  });
});

const draft = (over: Partial<Draft> = {}): Draft => ({ id: 'n1', isNew: true, start: filled('answer'), mock: filled('answer'), view: 'form', ...over });
describe('gh-13-14 AC-20: the draft', () => {
  it('is dirty only when it differs from where it started, or the JSON box is bad', () => {
    expect(isDirty(draft())).toBe(false);
    expect(isDirty(draft({ mock: setIn(filled('answer'), ['name'], 'x') as J }))).toBe(true);
    expect(isDirty(draft({ view: 'json', text: '{"a"' }))).toBe(true);
    expect(isDirty(draft({ view: 'json', text: pretty(filled('answer')) }))).toBe(false);
  });
  const fake = () => {
    const data = new Map<string, unknown>();
    const area: DraftArea = {
      get: async (k) => Object.fromEntries([...data].filter(([key]) => k === null || key === k).map(([key, v]) => [key, structuredClone(v)])),
      set: async (items) => void Object.entries(items).forEach(([k, v]) => data.set(k, structuredClone(v))),
      remove: async (k) => void data.delete(k),
    };
    return { area, data };
  };
  it('is kept in the session area only while dirty, and read back', async () => {
    const { area, data } = fake();
    const d = draft({ mock: setIn(filled('answer'), ['name'], 'x') as J });
    await keepDraft(area, 1, d);
    expect([...data.keys()]).toEqual([draftKey(1)]);
    expect(await readDraft(area, 1, async () => [1])).toEqual(d);
    await keepDraft(area, 1, draft());
    expect(data.size).toBe(0);
    await keepDraft(area, 1, d);
    await keepDraft(area, 1, undefined);
    expect(await readDraft(area, 1, async () => [1])).toBeUndefined();
  });
  it('a failing area throws, so the panel can say the draft cannot be kept', async () => {
    const area: DraftArea = { get: async () => ({}), set: async () => Promise.reject(new Error('quota')), remove: async () => {} };
    await expect(keepDraft(area, 1, draft({ mock: setIn(filled('answer'), ['name'], 'x') as J }))).rejects.toThrow('quota');
  });
  it('a stored value of the wrong shape is no draft', () => {
    expect(parseDraft(undefined)).toBeUndefined();
    expect(parseDraft({ id: 1 })).toBeUndefined();
    expect(parseDraft({ id: 'a', isNew: true, start: {}, mock: {}, view: 'x' })).toBeUndefined();
    expect(parseDraft({ id: 'a', isNew: true, start: {}, mock: {}, view: 'json', text: 5 })).toBeUndefined();
    expect(parseDraft({ id: 'a', isNew: true, start: {}, mock: {}, view: 'json', text: '{}' })).toBeDefined();
  });
});

describe('#247: invalid texts of JSON boxes in the draft', () => {
  const bad = { 'sequence.cues.0.json': { message: 'Not valid JSON', text: '{"id":' } };
  const area = () => {
    const data = new Map<string, unknown>();
    const a: DraftArea = {
      get: async (k) => Object.fromEntries([...data].filter(([key]) => k === null || key === k).map(([key, v]) => [key, structuredClone(v)])),
      set: async (items) => void Object.entries(items).forEach(([k, v]) => data.set(k, structuredClone(v))),
      remove: async (k) => void data.delete(k),
    };
    return { a, data };
  };

  it('#247 AC-10: a stored draft without invalid texts opens as before', () => {
    expect(parseDraft(draft())).toStrictEqual(draft());
  });
  it('#247 AC-10: malformed invalid texts are dropped, and the rest of the draft is kept', () => {
    const d = draft({ mock: setIn(filled('answer'), ['name'], 'x') as J });
    for (const wrong of [null, 'x', 7, [], [bad['sequence.cues.0.json']]]) expect(parseDraft({ ...d, bad: wrong })).toStrictEqual(d);
    const mixed = { ...bad, a: null, b: 'x', c: { message: 'm' }, d: { text: 't' }, e: { message: 1, text: 't' }, f: { message: 'm', text: 2 } };
    expect(parseDraft({ ...d, bad: mixed })).toStrictEqual({ ...d, bad });
  });
  it('#247 AC-11: a draft whose only change is invalid text is dirty and kept; fixed back, the key is removed', async () => {
    const { a, data } = area();
    const d = draft({ bad });
    expect(isDirty(d)).toBe(true);
    await keepDraft(a, 1, d);
    expect(await readDraft(a, 1, async () => [1])).toStrictEqual(d);
    expect(isDirty(draft({ bad: {} }))).toBe(false);
    await keepDraft(a, 1, draft());
    expect(data.size).toBe(0);
  });
});

describe('gh-13-14 AC-21: changed or deleted elsewhere', () => {
  const saved = filled('answer') as unknown as MockDef;
  const file = (mocks: MockDef[]) => ({ version: 1 as const, mocks, scenes: [] });
  it('a mock saved as it was opened has no conflict; changed or gone has', () => {
    const d = { id: 'n1', isNew: false, start: saved as unknown as J };
    expect(conflictOf(file([saved]), d)).toBe('none');
    expect(conflictOf(file([{ ...saved, name: 'other' }]), d)).toBe('changed');
    expect(conflictOf(file([]), d)).toBe('deleted');
    expect(conflictOf(undefined, d)).toBe('none');
    expect(conflictOf(file([]), { ...d, isNew: true })).toBe('none');
  });
});

describe('gh-51: the body condition', () => {
  const withMatch = (body: unknown): J => {
    const m = filled('answer');
    return (body === undefined ? m : setIn(m, ['match', 'body'], body)) as J;
  };
  const GRAPHQL = [{ json: { operationName: 'A' } }, { json: { variables: { id: 1 }, operationName: '' } }, { json: { operationName: 'A', variables: null } }];
  const JSON_BODY = [
    { json: { operationName: 'A', query: 'q' } },
    { json: { operationName: 'A', extensions: {} } },
    { json: { variables: {} } },
    { json: { operationName: null } },
    { json: { operationName: 1 } },
    { json: { operationName: {} } },
    { json: {} },
    { json: [{ operationName: 'A' }] },
    { json: 's' },
    { json: 0 },
    { json: false },
    { json: null },
  ];
  const KEPT = [{ equals: 'a' }, { contains: 'a' }, { regex: 'a' }, { json: { operationName: 'A' }, contains: 'a' }, {}];

  it('AC-7, AC-8, AC-9: reads each shape', () => {
    expect(bodyMatchOf(undefined)).toBe('any');
    for (const b of GRAPHQL) expect(bodyMatchOf(b), JSON.stringify(b)).toBe('graphql');
    for (const b of JSON_BODY) expect(bodyMatchOf(b), JSON.stringify(b)).toBe('json');
    for (const b of KEPT) expect(bodyMatchOf(b), JSON.stringify(b)).toBe('kept');
  });
  it('AC-11: "JSON body" stays picked whatever is typed in it; other picks follow the condition', () => {
    const shaped = { json: { operationName: 'X' } };
    expect(bodyMatchType(shaped, 'json')).toBe('json');
    expect(bodyMatchType(shaped, undefined)).toBe('graphql');
    expect(bodyMatchType({ json: { operationName: '' } }, 'graphql')).toBe('graphql');
    expect(bodyMatchType(undefined, 'json')).toBe('any');
    expect(bodyMatchType({ contains: 'a' }, 'json')).toBe('kept');
  });
  it('AC-12: switching leaves one condition of the new type', () => {
    const to = (body: unknown, type: 'any' | 'graphql' | 'json') => getIn(switchBodyMatch(withMatch(body), type), ['match', 'body']);
    for (const b of [...GRAPHQL, ...JSON_BODY, ...KEPT]) expect(to(b, 'any')).toBeUndefined();
    for (const b of GRAPHQL) expect(JSON.stringify(to(b, 'json'))).toBe(JSON.stringify(b));
    expect(to({ json: { query: 'q', variables: [1], operationName: 'A' } }, 'graphql')).toEqual({ json: { variables: [1], operationName: 'A' } });
    expect(to({ json: { operationName: 5, variables: { id: 1 }, query: 'q' } }, 'graphql')).toEqual({ json: { operationName: '', variables: { id: 1 } } });
    for (const b of [{ json: [1] }, { json: null }, undefined, { contains: 'a' }]) expect(to(b, 'graphql')).toEqual({ json: { operationName: '' } });
    for (const b of [undefined, ...KEPT]) expect(to(b, 'json')).toEqual({ json: {} });
  });
  it('AC-13: nothing else of the mock changes', () => {
    const rich = { ...withMatch({ contains: 'a' }), match: { methods: ['POST'], url: { type: 'exact', value: '/g' }, query: { a: { equals: '1' } }, headers: { x: { present: true } }, body: { contains: 'a' }, pageUrl: { type: 'contains', value: 'h' } } };
    for (const type of ['any', 'graphql', 'json'] as const) {
      const next = switchBodyMatch(rich, type);
      expect(setIn(next.match, ['body'], undefined)).toEqual(setIn(rich.match, ['body'], undefined));
      expect({ ...next, match: null }).toEqual({ ...rich, match: null });
    }
  });
  it('AC-14: an empty operation name stops a save only when GraphQL operation is picked', () => {
    for (const name of ['', '   ']) {
      const m = withMatch({ json: { operationName: name } });
      expect(saveErrors(m, [], 'n1', 'graphql')).toEqual([{ path: 'match.body.json.operationName', message: 'Fill in the operation name' }]);
      expect(saveErrors(m, [], 'n1', 'json')).toEqual([]);
      expect(saveErrors(m, [], 'n1')).toEqual([]);
    }
    expect(saveErrors(withMatch({ json: { operationName: 'A' } }), [], 'n1', 'graphql')).toEqual([]);
  });
  it('the three fields have their names in the list of mistakes', () => {
    expect(words('match.body.json.operationName')).toBe('Operation name');
    expect(words('match.body.json.variables')).toBe('Variables (JSON, optional)');
    expect(words('match.body.json')).toBe('Body has this JSON');
  });
});

describe('#235: mistakes of JSON boxes follow their boxes', () => {
  const reply = (json: unknown): J => ({ type: 'response', status: 200, json });
  const of = (...cues: J[]): J => ({ sequence: { pick: 'order', cues } });
  const at = (i: number) => `sequence.cues.${i}.json`;
  const three = of(reply(null), reply(null), reply(null));

  it('#235 AC-4 AC-7: an error follows its cue through delete and move, also with equal bodies', () => {
    expect(keptBad({ [at(1)]: 'x' }, three, deleteCue(three, 0))).toEqual({ [at(0)]: 'x' });
    expect(keptBad({ [at(1)]: 'x' }, three, moveCue(three, 1, -1))).toEqual({ [at(0)]: 'x' });
    expect(keptBad({ [at(1)]: 'x' }, three, moveCue(three, 1, 1))).toEqual({ [at(2)]: 'x' });
    expect(keptBad({ [at(1)]: 'x' }, three, moveCue(three, 2, -1))).toEqual({ [at(2)]: 'x' });
  });
  it('#235 AC-5: the error of a deleted cue goes', () => {
    expect(keptBad({ [at(1)]: 'x' }, three, deleteCue(three, 1))).toEqual({});
  });
  it('#235 AC-6: a copy before moves the error; the copy of a broken cue gets none', () => {
    expect(keptBad({ [at(1)]: 'x' }, three, copyCue(three, 0))).toEqual({ [at(2)]: 'x' });
    expect(keptBad({ [at(1)]: 'x' }, three, copyCue(three, 1))).toEqual({ [at(1)]: 'x' });
  });
  it('#235 AC-8: two errors swap places or lose one', () => {
    const two = { [at(0)]: 'a', [at(1)]: 'b' };
    expect(keptBad(two, three, moveCue(three, 0, 1))).toEqual({ [at(1)]: 'a', [at(0)]: 'b' });
    expect(keptBad(two, three, deleteCue(three, 0))).toEqual({ [at(0)]: 'b' });
  });
  it('#235 AC-3: an error stays when another part changes', () => {
    const bad = { [at(0)]: 'x', 'match.body.json': 'm' };
    expect(keptBad(bad, three, addCue(three))).toEqual(bad);
    expect(keptBad(bad, three, setIn(three, ['sequence', 'cues', 0, 'delay'], 0) as J)).toEqual(bad);
    expect(keptBad(bad, three, setIn(three, ['sequence', 'cues', 1], retypeCue(reply(null), 'real')) as J)).toEqual(bad);
    const cut = of({ type: 'fault', kind: 'cut-body', bytes: 1, json: {} });
    expect(keptBad({ [at(0)]: 'x' }, cut, addCue(cut))).toEqual({ [at(0)]: 'x' });
  });
  it('#235 AC-9: an error goes with its box', () => {
    const bad = { [at(0)]: 'x', [at(1)]: 'y' };
    for (const next of [retypeCue(reply(null), 'real'), withBody(reply(null), 'text')]) {
      expect(keptBad(bad, three, setIn(three, ['sequence', 'cues', 0], next) as J)).toEqual({ [at(1)]: 'y' });
    }
    expect(keptBad(bad, three, setIn(three, ['sequence'], undefined) as J)).toEqual({});
    const change: J = { request: { body: { type: 'replace', json: {} } }, response: { body: { type: 'json-patch', ops: [] } } };
    const both = { 'request.body.json': 'a', 'response.body.ops': 'b' };
    expect(keptBad(both, change, change)).toEqual(both);
    expect(keptBad(both, change, setIn(change, ['request', 'body'], { type: 'merge-patch', patch: {} }) as J)).toEqual({ 'response.body.ops': 'b' });
    expect(keptBad(both, change, setIn(change, ['response', 'body'], undefined) as J)).toEqual({ 'request.body.json': 'a' });
    expect(keptBad({ 'response.body.patch': 'p' }, change, setIn(change, ['response', 'body'], { type: 'merge-patch', patch: {} }) as J)).toEqual({ 'response.body.patch': 'p' });
  });
});
