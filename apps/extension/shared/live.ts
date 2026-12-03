import { activeMocks, encode } from '@stubstage/core';
import { parseStored, type StoreError } from './store';

/** What the page gets for a stored value: only mocks that are on, in scenes that are on. */
export function pagePayload(stored: unknown): { ok: true; detail: string } | { ok: false; error: StoreError } {
  const parsed = parseStored(stored);
  return parsed.ok ? { ok: true, detail: encode(activeMocks(parsed.value)) } : parsed;
}
