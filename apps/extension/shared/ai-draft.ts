import type { PendingPack } from '@stubstage/core/ai-scenarios';
import { parsePending } from './ai-pending';
import { isDirty, isRecord, parseDraft, readOfWindow, type Draft, type DraftArea, type DraftsArea } from './editor';
import { AI_DRAFT_PREFIX, AI_PENDING_KEY, aiDraftKey } from './keys';

// The unsaved edit of the AI review (#252), kept like the draft of the Mocks tab but under its own key and tied to its pack.

export interface KeptEdit {
  packId: string;
  draft: Draft;
}

export function parseKeptEdit(value: unknown): KeptEdit | undefined {
  if (!isRecord(value) || typeof value.packId !== 'string') return undefined;
  const draft = parseDraft(value.draft);
  return draft ? { packId: value.packId, draft } : undefined;
}

/** The pack is the edit's own and still has its scenario (scenario ids repeat from pack to pack). */
export const fitsPack = (e: KeptEdit, pack: PendingPack | undefined): boolean => pack?.packId === e.packId && pack.scenarios.some((s) => s.id === e.draft.id);

/** This window's own stored edit. A malformed value is removed. */
async function ownEdit(area: DraftArea, windowId: number): Promise<KeptEdit | undefined> {
  const key = aiDraftKey(windowId);
  const value = (await area.get(key))[key];
  const edit = parseKeptEdit(value);
  if (!edit && value !== undefined) await area.remove(key);
  return edit;
}

/** The edit of this window, or the one it takes over from a closed window (#286). Without a window id nothing is read. */
export async function readKeptEdit(area: DraftsArea, windowId: number | undefined, openWindows: () => Promise<number[]>): Promise<KeptEdit | undefined> {
  if (windowId === undefined) return undefined;
  await ownEdit(area, windowId);
  return readOfWindow(area, AI_DRAFT_PREFIX, windowId, openWindows, parseKeptEdit);
}

/**
 * Keeps an edit with unsaved changes for this window; removes the window's key for none or a clean one. Throws when storage
 * refuses, or when there are changes and the window is not known.
 */
export async function keepEdit(area: DraftArea, windowId: number | undefined, e: KeptEdit | undefined): Promise<void> {
  const dirty = e && isDirty(e.draft);
  if (windowId === undefined) {
    if (dirty) throw new Error('windows.getCurrent');
  } else if (dirty) await area.set({ [aiDraftKey(windowId)]: e });
  else await area.remove(aiDraftKey(windowId));
}

/**
 * Against the pack that waits now: removes this window's stored edit when it no longer fits (never another window's). `stale`:
 * the held edit no longer fits. `lost`: unsaved changes went with their scenario, held or only stored. A pack that cannot be
 * read throws: nothing is dropped then.
 */
export async function dropStaleEdit(area: DraftArea, windowId: number | undefined, local: Pick<DraftArea, 'get'>, held: KeptEdit | undefined): Promise<{ stale: boolean; lost: boolean }> {
  // The edit is read first: it is only written while its pack waits, so the pack read after it is at least as new.
  const stored = windowId === undefined ? undefined : await ownEdit(area, windowId);
  const pack = parsePending((await local.get(AI_PENDING_KEY))[AI_PENDING_KEY]);
  if (stored && !fitsPack(stored, pack)) await area.remove(aiDraftKey(windowId!));
  const work = held ?? stored;
  return { stale: held !== undefined && !fitsPack(held, pack), lost: work !== undefined && isDirty(work.draft) && !fitsPack(work, pack) };
}
