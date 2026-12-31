import { describe, expect, it } from 'vitest';
import { keepDraft, readDraft, type Draft, type DraftsArea } from './editor';
import { draftKey } from './keys';

const draft = (name: string): Draft => ({ id: name, isNew: false, start: { id: name, name: 'saved' }, mock: { id: name, name }, view: 'form' });
const clean: Draft = { ...draft('c'), mock: { id: 'c', name: 'saved' } };
/** A session area whose every step takes a turn, so two readers really interleave. */
function fake(items: Record<string, unknown> = {}) {
  const data = new Map(Object.entries(items));
  const turn = () => new Promise((r) => setTimeout(r, 1));
  const area: DraftsArea = {
    get: async (k) => (await turn(), Object.fromEntries([...data].filter(([key]) => k === null || key === k).map(([key, v]) => [key, structuredClone(v)]))),
    set: async (next) => (await turn(), void Object.entries(next).forEach(([k, v]) => data.set(k, structuredClone(v)))),
    remove: async (k) => (await turn(), void data.delete(k)),
  };
  return { area, data };
}
const open = (...ids: number[]) => async () => ids;
const [A, B, C] = [1, 2, 3];

describe('#282: one unsaved mock per window', () => {
  it("#282 AC-2: no write of one window touches another window's draft", async () => {
    const { area, data } = fake({ [draftKey(A)]: draft('a') });
    for (const value of [draft('b'), clean, undefined]) {
      await keepDraft(area, B, value);
      expect(data.get(draftKey(A))).toEqual(draft('a'));
    }
    expect([...data.keys()]).toEqual([draftKey(A)]);
  });

  it('#282 AC-4: the draft of an open window is not shown elsewhere', async () => {
    const { area, data } = fake({ [draftKey(A)]: draft('a') });
    expect(await readDraft(area, B, open(A, B))).toBeUndefined();
    expect([...data.keys()]).toEqual([draftKey(A)]);
  });

  it('#282 AC-5: the draft of a closed window moves to the window that reads it', async () => {
    const { area, data } = fake({ [draftKey(A)]: draft('a') });
    expect(await readDraft(area, B, open(B))).toEqual(draft('a'));
    expect([...data.keys()]).toEqual([draftKey(B)]);
    expect(await readDraft(area, B, open(B))).toEqual(draft('a'));
  });

  it('#282 AC-6: an own draft comes first; several closed windows give one per opening', async () => {
    const { area, data } = fake({ [draftKey(A)]: draft('a'), [draftKey(B)]: draft('b') });
    expect(await readDraft(area, B, open(B))).toEqual(draft('b'));
    expect(data.size).toBe(2);
    data.set(draftKey(C), draft('c3'));
    data.delete(draftKey(B));
    const first = await readDraft(area, B, open(B));
    expect(data.size).toBe(2);
    await keepDraft(area, B, undefined);
    const second = await readDraft(area, B, open(B));
    expect([first?.id, second?.id].sort()).toEqual(['a', 'c3']);
    expect([...data.keys()]).toEqual([draftKey(B)]);
  });

  it('#282 AC-7: two panels opening at once: one takes it', async () => {
    const { area, data } = fake({ [draftKey(A)]: draft('a') });
    const got = await Promise.all([readDraft(area, B, open(B, C)), readDraft(area, C, open(B, C))]);
    expect(got.filter(Boolean)).toEqual([draft('a')]);
    expect(data.size).toBe(1);
  });

  it('#282 AC-7: a refused write while it is taken over leaves it stored', async () => {
    for (const refused of ['set', 'remove'] as const) {
      const { area, data } = fake({ [draftKey(A)]: draft('a') });
      area[refused] = async () => Promise.reject(new Error('quota'));
      await readDraft(area, B, open(B)).catch(() => undefined);
      expect(data.get(draftKey(A))).toEqual(draft('a'));
    }
  });

  it('#282: nothing is taken when the open windows cannot be listed', async () => {
    const { area, data } = fake({ [draftKey(A)]: draft('a') });
    expect(await readDraft(area, B, async () => Promise.reject(new Error('no')))).toBeUndefined();
    expect([...data.keys()]).toEqual([draftKey(A)]);
  });

  it('#282: without a window id nothing is written or removed, and a change says it is not kept', async () => {
    const { area, data } = fake({ [draftKey(A)]: draft('a') });
    expect(await readDraft(area, undefined, open(B))).toBeUndefined();
    await keepDraft(area, undefined, undefined);
    await keepDraft(area, undefined, clean);
    await expect(keepDraft(area, undefined, draft('b'))).rejects.toThrow();
    expect([...data.keys()]).toEqual([draftKey(A)]);
  });
});
