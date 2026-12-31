import { describe, expect, it } from 'vitest';
import { keepEdit, readKeptEdit } from './ai-draft';
import { applyChoices, choose, type Mark } from './api-check';
import { isDirty, keepDraft, parseDraft, readDraft, type Draft, type DraftArea, type J } from './editor';

// #254, #257: the Keep on purpose and Undo not saved yet, without the DOM.

const total: Mark = { mock: 'g', status: 200, field: 'total' };
const id: Mark = { mock: 'g', status: 200, field: 'id' };
const mock: J = { id: 'g', name: 'g', enabled: true };
const draft = (over: Partial<Draft> = {}): Draft => ({ id: 'g', isNew: false, start: mock, mock, view: 'form', ...over });
function area() {
  const data = new Map<string, unknown>();
  const a: DraftArea = {
    get: async (k) => Object.fromEntries([...data].filter(([key]) => k === null || key === k).map(([key, v]) => [key, structuredClone(v)])),
    set: async (items) => void Object.entries(items).forEach(([k, v]) => data.set(k, structuredClone(v))),
    remove: async (k) => void data.delete(k),
  };
  return { a, data };
}

describe('#257: choices in the draft', () => {
  const chosen = draft({ choices: [{ ...total, keep: true }] });

  it('#257 AC-14: a choice as the only change is unsaved, and both session keys keep it', async () => {
    expect(isDirty(chosen)).toBe(true);
    expect(isDirty(draft({ choices: [{ ...total, keep: false }] }))).toBe(true);
    const mocks = area();
    await keepDraft(mocks.a, 1, chosen);
    expect(await readDraft(mocks.a, 1, async () => [1])).toStrictEqual(chosen);
    const review = area();
    await keepEdit(review.a, 1, { packId: 'p', draft: chosen });
    expect(await readKeptEdit(review.a, 1, async () => [1])).toStrictEqual({ packId: 'p', draft: chosen });
  });

  it('#257 AC-15: Keep then Undo, or Undo then Keep of a stored mark, leaves no choice', async () => {
    expect(choose(choose([], total, true, []), total, false, [])).toEqual([]);
    expect(choose(choose([], total, false, [total]), total, true, [total])).toEqual([]);
    expect(choose([], total, true, [])).toEqual([{ ...total, keep: true }]);
    expect(choose([], total, false, [total])).toEqual([{ ...total, keep: false }]);
    expect(choose([{ ...id, keep: true }], total, true, [])).toEqual([{ ...id, keep: true }, { ...total, keep: true }]);
    const { a, data } = area();
    await keepDraft(a, 1, chosen);
    await keepDraft(a, 1, draft({ choices: [] }));
    expect(data.size).toBe(0);
  });

  it('#257 AC-17: a stored draft without choices opens as before', () => {
    expect(parseDraft(draft())).toStrictEqual(draft());
    expect(isDirty(draft())).toBe(false);
  });

  it('#257 AC-18: malformed choices are dropped and the good ones stay', () => {
    const good = { ...total, keep: true };
    for (const wrong of [null, 'x', 7, {}, [], [null, 'x', 7, []]]) expect(parseDraft({ ...draft(), choices: wrong })).toStrictEqual(draft());
    const mixed = [good, null, { ...total }, { ...total, keep: 'yes' }, { ...total, status: '200', keep: true }, { ...total, field: 1, keep: true }, { ...total, mock: 'other', keep: true }];
    expect(parseDraft({ ...draft(), choices: mixed })).toStrictEqual(draft({ choices: [good] }));
    expect(isDirty(parseDraft({ ...draft(), choices: mixed.slice(1) })!)).toBe(false);
  });

  it('#257 AC-22: only the problems chosen about change', () => {
    expect(applyChoices([id], [{ ...total, keep: true }])).toEqual([id, total]);
    expect(applyChoices([total, id], [{ ...total, keep: false }])).toEqual([id]);
    expect(applyChoices([total], [{ ...total, keep: true }])).toEqual([total]);
    expect(applyChoices([id], [])).toEqual([id]);
  });
});
