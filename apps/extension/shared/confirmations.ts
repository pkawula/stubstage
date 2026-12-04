import { offSiteOf, type MockDef, type MockFile } from '@stubstage/core/format';

// Confirmed destinations (gh-55, D1): a list of `<mock id>|<destination origin>` in `storage.local` (`CONFIRM_KEY`), never in the
// mock file. A mock that may send requests to another site gets no Chrome rule until its id and its current destination are in it.

/** The stored list; anything else counts as nothing confirmed. */
export const parseConfirmed = (x: unknown): string[] => (Array.isArray(x) ? [...new Set(x.filter((e): e is string => typeof e === 'string'))] : []);

export const entryOf = (id: string, key: string): string => `${id}|${key}`;

/** The entry the mock needs now, or undefined when it needs none. */
export function neededEntry(m: MockDef): string | undefined {
  const o = offSiteOf(m);
  return o ? entryOf(m.id, o.key) : undefined;
}

/** The mocks that may send requests to another site and are not confirmed for where they send them now. */
export function heldIds(file: MockFile, confirmed: readonly string[]): Set<string> {
  const have = new Set(confirmed);
  const out = new Set<string>();
  for (const m of file.mocks) {
    const need = neededEntry(m);
    if (need !== undefined && !have.has(need)) out.add(m.id);
  }
  return out;
}

const idOf = (entry: string): string => entry.slice(0, entry.lastIndexOf('|'));

/**
 * The list after a save (Amendment A2): a mock may have several entries (one per destination confirmed). The mocks in `touched`
 * (saved or deleted by this save) keep only the entry that fits where they go now; other mocks are never touched. `add` is a new
 * confirmation.
 */
export function pruned(file: MockFile, confirmed: readonly string[], touched: readonly string[], add?: string): string[] {
  const touch = new Set(touched);
  const now = new Map(file.mocks.map((m) => [m.id, neededEntry(m)]));
  const kept = confirmed.filter((e) => !touch.has(idOf(e)) || now.get(idOf(e)) === e);
  return add === undefined || kept.includes(add) ? kept : [...kept, add];
}
