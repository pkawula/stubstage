import { offSiteOf, sensitiveHeadersOf, type MockDef, type MockFile } from '@stubstage/core/format';

// Confirmed destinations (gh-55, D1): a list of `<mock id>|<destination origin>` in `storage.local` (`CONFIRM_KEY`), never in the
// mock file. A mock that may send requests to another site gets no Chrome rule until its id and its current destination are in it.

/** The stored list; anything else counts as nothing confirmed. */
export const parseConfirmed = (x: unknown): string[] => (Array.isArray(x) ? [...new Set(x.filter((e): e is string => typeof e === 'string'))] : []);

export const entryOf = (id: string, key: string): string => `${id}|${key}`;

/** The entries the mock needs now: its destination (gh-55) and its sensitive header changes (150c, F-05). Empty when it needs none. */
export function neededEntries(m: MockDef): string[] {
  const o = offSiteOf(m);
  const h = sensitiveHeadersOf(m);
  return [...(o ? [entryOf(m.id, o.key)] : []), ...(h ? [entryOf(m.id, h.key)] : [])];
}

/** The mocks that may send requests to another site or change sensitive headers, and are not confirmed for what they do now. */
export function heldIds(file: MockFile, confirmed: readonly string[]): Set<string> {
  const have = new Set(confirmed);
  const out = new Set<string>();
  for (const m of file.mocks) {
    if (neededEntries(m).some((e) => !have.has(e))) out.add(m.id);
  }
  return out;
}

const idOf = (entry: string): string => entry.slice(0, entry.lastIndexOf('|'));

/**
 * The list after a save (Amendment A2): a mock may have several entries (one per destination or header set confirmed). The mocks in `touched`
 * (saved or deleted by this save) keep only the entry that fits where they go now; other mocks are never touched. `add` is a new
 * confirmation.
 */
export function pruned(file: MockFile, confirmed: readonly string[], touched: readonly string[], add?: string | readonly string[]): string[] {
  const touch = new Set(touched);
  const now = new Map(file.mocks.map((m) => [m.id, neededEntries(m)]));
  const kept = confirmed.filter((e) => !touch.has(idOf(e)) || (now.get(idOf(e)) ?? []).includes(e));
  const more = (add === undefined ? [] : typeof add === 'string' ? [add] : add).filter((e) => !kept.includes(e));
  return more.length === 0 ? kept : [...kept, ...more];
}
