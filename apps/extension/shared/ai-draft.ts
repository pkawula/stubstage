import type { PendingPack } from '@stubstage/core/ai-scenarios';
import { parsePending } from './ai-pending';
import { isDirty, isRecord, parseDraft, type Draft, type DraftArea } from './editor';
import { AI_DRAFT_KEY, AI_PENDING_KEY } from './keys';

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

/** The stored edit. A malformed value is removed. */
export async function readKeptEdit(area: DraftArea): Promise<KeptEdit | undefined> {
  const value = (await area.get(AI_DRAFT_KEY))[AI_DRAFT_KEY];
  const edit = parseKeptEdit(value);
  if (!edit && value !== undefined) await area.remove(AI_DRAFT_KEY);
  return edit;
}

/** Keeps an edit with unsaved changes; removes the key for none or a clean one. Throws when storage refuses. */
export async function keepEdit(area: DraftArea, e: KeptEdit | undefined): Promise<void> {
  if (e && isDirty(e.draft)) await area.set({ [AI_DRAFT_KEY]: e });
  else await area.remove(AI_DRAFT_KEY);
}

/**
 * Against the pack that waits now: removes a stored edit that no longer fits (also one another window wrote), and says whether
 * the held one no longer fits. A pack that cannot be read throws: nothing is dropped then.
 */
export async function dropStaleEdit(area: DraftArea, local: Pick<DraftArea, 'get'>, held: KeptEdit | undefined): Promise<boolean> {
  // The edit is read first: it is only written while its pack waits, so the pack read after it is at least as new.
  const stored = await readKeptEdit(area);
  const pack = parsePending((await local.get(AI_PENDING_KEY))[AI_PENDING_KEY]);
  if (stored && !fitsPack(stored, pack)) await area.remove(AI_DRAFT_KEY);
  return held !== undefined && !fitsPack(held, pack);
}
