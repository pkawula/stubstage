import type { PendingPack } from '@stubstage/core/ai-scenarios';
import { AI_PENDING_KEY } from './keys';
import type { LocalArea } from './off';

// The pending scenario pack (issue 34): one at a time in `storage.local`, until #35 adds or discards it. Like `off.ts`.

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const text = (x: unknown): boolean => typeof x === 'string';

/** The stored pack; anything that is not a version 1 pack (missing, broken, newer) is no pack. */
export function parsePending(value: unknown): PendingPack | undefined {
  if (!isObj(value) || value.v !== 1) return undefined;
  const ok =
    ['packId', 'site', 'endpoint', 'apiName', 'provider', 'model', 'promptHash', 'at'].every((k) => text(value[k])) &&
    Number.isInteger(value.seed) &&
    Array.isArray(value.scenarios) &&
    value.scenarios.every((s) => isObj(s) && text(s.id) && text(s.name) && text(s.kind) && isObj(s.mock)) &&
    Array.isArray(value.dropped) &&
    value.dropped.every((d) => isObj(d) && text(d.name) && text(d.kind) && (d.slot === undefined || Number.isInteger(d.slot))) &&
    // `failed` (#109) is optional: older packs have none.
    (value.failed === undefined || (Array.isArray(value.failed) && value.failed.every((f) => isObj(f) && Number.isInteger(f.slot) && text(f.kind) && text(f.reason))));
  return ok ? (value as unknown as PendingPack) : undefined;
}

/** The pending pack, if any. A read that fails is no pack (a save still refuses to replace one it can read). */
export async function readPending(area: Pick<LocalArea, 'get'>): Promise<PendingPack | undefined> {
  try {
    return parsePending((await area.get(AI_PENDING_KEY))[AI_PENDING_KEY]);
  } catch {
    return undefined;
  }
}

const locked = <T>(fn: () => Promise<T>): Promise<T> => (typeof navigator !== 'undefined' && navigator.locks ? navigator.locks.request('stubstage-ai-pending', fn) : fn());

/** `exists`: another pack is waiting (one at a time), nothing was written. */
export type PendingSave = 'saved' | 'exists' | 'failed';

/** Keeps a pack when none is waiting (and `keep()` still holds). Read and written under a lock, so two panels cannot both keep one. */
export function savePending(area: LocalArea, pack: PendingPack, keep: () => boolean = () => true): Promise<PendingSave> {
  return locked(async (): Promise<PendingSave> => {
    try {
      // `keep` is asked once the lock is ours and again right before the write: a panel that closed meanwhile stores nothing.
      if (!keep()) return 'failed';
      const have = (await area.get(AI_PENDING_KEY))[AI_PENDING_KEY];
      if (have !== undefined && parsePending(have) !== undefined) return 'exists';
      if (!keep()) return 'failed';
      await area.set({ [AI_PENDING_KEY]: pack });
      return 'saved';
    } catch {
      return 'failed';
    }
  });
}

/** Clears the pack (Discard). False when it could not be removed. */
export async function discardPending(area: { remove(key: string): Promise<void> }): Promise<boolean> {
  try {
    await area.remove(AI_PENDING_KEY);
    return true;
  } catch {
    return false;
  }
}

/** `gone`: no pack is there any more (discarded elsewhere). `changed`: `change` declined (returned undefined, e.g. another pack is waiting now). Nothing was written in both. */
export type PendingUpdate = 'saved' | 'gone' | 'changed' | 'failed';

/** Replaces the waiting pack with `change(pack)` (the review's edit, #35). Read and written under the same lock as `savePending`. */
export function updatePending(area: LocalArea, change: (pack: PendingPack) => PendingPack | undefined, keep: () => boolean = () => true): Promise<PendingUpdate> {
  return locked(async (): Promise<PendingUpdate> => {
    try {
      if (!keep()) return 'failed';
      const have = parsePending((await area.get(AI_PENDING_KEY))[AI_PENDING_KEY]);
      if (!have) return 'gone';
      if (!keep()) return 'failed';
      const next = change(have);
      if (!next) return 'changed';
      await area.set({ [AI_PENDING_KEY]: next });
      return 'saved';
    } catch {
      return 'failed';
    }
  });
}
