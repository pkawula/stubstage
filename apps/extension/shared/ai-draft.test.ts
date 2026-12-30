import { describe, expect, it } from 'vitest';
import type { MockDef } from '@stubstage/core/format';
import type { PackScenario, PendingPack } from '@stubstage/core/ai-scenarios';
import { dropStaleEdit, keepEdit, parseKeptEdit, readKeptEdit, type KeptEdit } from './ai-draft';
import { saveScenario } from './ai-review-view';
import type { DraftArea, J } from './editor';
import { AI_DRAFT_KEY, AI_PENDING_KEY } from './keys';

// #252: the kept edit of the AI review, without the DOM.

function area(initial: Record<string, unknown> = {}) {
  const items = { ...initial };
  const a: DraftArea & { items: Record<string, unknown> } = {
    items,
    get: async (k) => (k in items ? { [k]: structuredClone(items[k]) } : {}),
    set: async (i) => void Object.assign(items, structuredClone(i)),
    remove: async (k) => void delete items[k],
  };
  return a;
}
const mock = (name: string) => ({ id: 'm', name, enabled: true, match: { url: { type: 'exact', value: '/a' } }, sequence: { pick: 'order', cues: [{ type: 'response', status: 200 }] } }) as unknown as MockDef;
const scenario = (id: string, name = id): PackScenario => ({ id, name, kind: 'normal', intent: '', mock: mock(name) }) as unknown as PackScenario;
const pack = (packId: string, ...scenarios: PackScenario[]): PendingPack => ({ v: 1, packId, site: '', endpoint: 'GET /a', apiName: 'a', provider: 'ollama', model: 'm', promptHash: 'h', seed: 1, at: 'now', scenarios, dropped: [] }) as unknown as PendingPack;
const edit = (packId: string, id: string, name = 'changed'): KeptEdit => {
  const start = mock(id) as unknown as J;
  return { packId, draft: { id, isNew: false, start, mock: { ...start, name }, view: 'form' } };
};

describe('#252 AC-5: the edit goes with its pack', () => {
  it.each([
    ['the pack is gone (added or discarded)', undefined],
    ['another pack waits, with the same scenario id', pack('p2', scenario('s1'))],
    ['the stored pack is broken', { v: 9 }],
  ])('%s', async (_why, waiting) => {
    const session = area({ [AI_DRAFT_KEY]: edit('p1', 's1') });
    expect(await dropStaleEdit(session, area(waiting ? { [AI_PENDING_KEY]: waiting } : {}), edit('p1', 's1'))).toBe(true);
    expect(session.items).toEqual({});
  });

  it('a stale held edit does not take away the stored edit of the waiting pack', async () => {
    const session = area({ [AI_DRAFT_KEY]: edit('p2', 's1') });
    expect(await dropStaleEdit(session, area({ [AI_PENDING_KEY]: pack('p2', scenario('s1')) }), edit('p1', 's1'))).toBe(true);
    expect(session.items[AI_DRAFT_KEY]).toEqual(edit('p2', 's1'));
  });

  it('a pack that cannot be read drops nothing', async () => {
    const session = area({ [AI_DRAFT_KEY]: edit('p1', 's1') });
    const broken = { get: async () => Promise.reject(new Error('no')) };
    await expect(dropStaleEdit(session, broken, undefined)).rejects.toThrow('no');
    expect(session.items[AI_DRAFT_KEY]).toEqual(edit('p1', 's1'));
  });
});

describe('#252 AC-6: a save writes only into its own pack', () => {
  const save = (local: DraftArea) => saveScenario(local, 'p1', 's1', mock('new'), [], undefined);
  it.each([
    ['another pack', pack('p2', scenario('s1')), 'changed'],
    ['no scenario', pack('p1', scenario('s2')), 'changed'],
    ['no pack', undefined, 'gone'],
  ])('%s: nothing is written', async (_why, waiting, result) => {
    const local = area(waiting ? { [AI_PENDING_KEY]: waiting } : {});
    const before = structuredClone(local.items);
    expect(await save(local)).toBe(result);
    expect(local.items).toEqual(before);
  });

  it('#252 AC-7: the other changes of the same pack stay', async () => {
    const local = area({ [AI_PENDING_KEY]: pack('p1', scenario('s1'), scenario('s2', 'renamed elsewhere'), scenario('s3')) });
    expect(await save(local)).toBe('saved');
    expect((local.items[AI_PENDING_KEY] as PendingPack).scenarios.map((s) => s.name)).toEqual(['new', 'renamed elsewhere', 's3']);
  });
});

describe('#252 AC-7: a pack that changed and still has the scenario keeps the edit', () => {
  it('a retry round adds scenarios', async () => {
    const session = area({ [AI_DRAFT_KEY]: edit('p1', 's1') });
    expect(await dropStaleEdit(session, area({ [AI_PENDING_KEY]: pack('p1', scenario('s1', 'other'), scenario('s2')) }), edit('p1', 's1'))).toBe(false);
    expect(session.items[AI_DRAFT_KEY]).toEqual(edit('p1', 's1'));
  });
});

describe('#252 AC-8: a stored value that cannot open is removed', () => {
  const good = edit('p1', 's1');
  it.each([
    ['not an object', 'x'],
    ['null', null],
    ['no packId', { draft: good.draft }],
    ['no draft', { packId: 'p1' }],
    ['a bad draft', { packId: 'p1', draft: { ...good.draft, view: 'grid' } }],
  ])('%s', async (_why, value) => {
    expect(parseKeptEdit(value)).toBeUndefined();
    const session = area({ [AI_DRAFT_KEY]: value });
    expect(await readKeptEdit(session)).toBeUndefined();
    expect(session.items).toEqual({});
  });

  it('a scenario that is not in the pack', async () => {
    const session = area({ [AI_DRAFT_KEY]: edit('p1', 's9') });
    await dropStaleEdit(session, area({ [AI_PENDING_KEY]: pack('p1', scenario('s1')) }), undefined);
    expect(session.items).toEqual({});
  });

  it('keeps only a changed edit, stored whole', async () => {
    const session = area();
    await keepEdit(session, good);
    expect(await readKeptEdit(session)).toEqual(good);
    await keepEdit(session, edit('p1', 's1', 's1'));
    expect(session.items).toEqual({});
  });
});
