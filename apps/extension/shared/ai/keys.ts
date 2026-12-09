import type { AiError } from './types';

type Result<T> = { ok: true; value: T } | { ok: false; error: unknown };
/** The part of the #29 key store used here (worker only). */
export interface KeySource {
  getKey(provider: string): Promise<Result<string | undefined>>;
  status(): Promise<Result<{ providers: { id: string; saved: boolean }[]; locked: boolean }>>;
}

/** The key for a call, or why there is none: `locked` when it is saved in a locked vault, else `noKey`. Never throws. */
export async function keyFor(store: KeySource, provider: string): Promise<{ ok: true; key: string } | { ok: false; error: AiError }> {
  try {
    const got = await store.getKey(provider);
    if (got.ok && got.value) return { ok: true, key: got.value };
    const s = await store.status();
    if (s.ok && s.value.locked && s.value.providers.some((p) => p.id === provider && p.saved)) return { ok: false, error: { kind: 'locked' } };
  } catch {
    // treated as no key
  }
  return { ok: false, error: { kind: 'noKey' } };
}
