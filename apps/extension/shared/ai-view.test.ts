import { afterEach, describe, expect, it, vi } from 'vitest';
import { keyStore, type KeyStatus, type SessionArea, type Vault, type VaultArea } from './key-store';
import { activeOf, addKey, changePassphrase, replacesLocked, saveStepOf, saveWithNewPassphrase, screenOf, unlock, unlockAndSave } from './ai-view';
import { UNLOCK_SESSION_KEY } from './keys';
import { text } from './text/text';

const t = text.ai;
const PASS = 'correct horse battery';
const KEY = 'sk-or-v1-0123456789abcdef';

function setup() {
  let data: Record<string, unknown> = {};
  let record: Vault | undefined;
  const session: SessionArea = {
    get: async (keys) => Object.fromEntries(keys.filter((k) => k in data).map((k) => [k, structuredClone(data[k])])),
    set: async (items) => void (data = { ...data, ...structuredClone(items) }),
    remove: async (keys) => void (data = Object.fromEntries(Object.entries(data).filter(([k]) => !keys.includes(k)))),
  };
  const vault: VaultArea = {
    read: async () => structuredClone(record),
    write: async (v) => void (record = structuredClone(v)),
    remove: async () => void (record = undefined),
  };
  return { store: keyStore({ session, vault }), session: () => data, vault: () => record };
}

const st = (providers: KeyStatus['providers'], hasVault = false, locked = false): KeyStatus => ({ providers, hasVault, locked });

afterEach(() => vi.restoreAllMocks());

describe('AI screens', { timeout: 60_000 }, () => {
  it('AC-26: create-passphrase-and-save is refused before any PBKDF2 derivation when there is no key, a short passphrase or a mismatch', async () => {
    const s = setup();
    const derive = vi.spyOn(crypto.subtle, 'deriveBits');
    expect(await saveWithNewPassphrase(s.store, 'openrouter', PASS, PASS)).toEqual({ form: t.noKey });
    ok(await s.store.setKey('openrouter', KEY));
    expect(await saveWithNewPassphrase(s.store, 'openrouter', 'short', 'short')).toEqual({ pass: t.tooShort({ n: 5 }) });
    expect(await saveWithNewPassphrase(s.store, 'openrouter', PASS, `${PASS}!`)).toEqual({ repeat: t.mismatch });
    expect(derive).not.toHaveBeenCalled();
    expect(s.session()[UNLOCK_SESSION_KEY]).toBeUndefined();
    expect(s.vault()).toBeUndefined();
    // all good: one derivation, the key is saved
    expect(await saveWithNewPassphrase(s.store, 'openrouter', PASS, PASS)).toBeUndefined();
    expect(derive).toHaveBeenCalledTimes(1);
    expect(Object.keys(s.vault()!.items)).toEqual(['openrouter']);
  });

  it('AC-2, AC-27: an empty key is refused under the key field; a write error is a form error', async () => {
    const s = setup();
    expect(await addKey(s.store, 'openrouter', '   ', false)).toEqual({ key: t.emptyKey });
    expect(await addKey(s.store, 'openrouter', KEY, false)).toBeUndefined();
    expect(ok(await s.store.getKey('openrouter'))).toBe(KEY);
    expect(await addKey(s.store, 'openrouter', KEY, true)).toEqual({ form: t.needPassphrase });
  });

  it('AC-8, AC-22: wrong passphrases go under their field; the new one is checked before the store is asked', async () => {
    const s = setup();
    ok(await s.store.setKey('openrouter', KEY));
    expect(await saveWithNewPassphrase(s.store, 'openrouter', PASS, PASS)).toBeUndefined();
    ok(await s.store.lock());
    expect(await unlock(s.store, 'not the passphrase')).toEqual({ pass: t.wrongPassphrase });
    expect(await unlock(s.store, PASS)).toBeUndefined();
    const derive = vi.spyOn(crypto.subtle, 'deriveBits');
    expect(await changePassphrase(s.store, PASS, 'short', 'short')).toEqual({ next: t.tooShort({ n: 5 }) });
    expect(await changePassphrase(s.store, PASS, 'a new long passphrase', 'another one!!')).toEqual({ repeat: t.mismatch });
    expect(derive).not.toHaveBeenCalled();
    expect(await changePassphrase(s.store, 'wrong passphrase!', 'a new long passphrase', 'a new long passphrase')).toEqual({ current: t.wrongPassphrase });
    expect(await changePassphrase(s.store, PASS, 'a new long passphrase', 'a new long passphrase')).toBeUndefined();
  });

  it('AC-3, AC-20: a new key asks first only when it replaces a locked saved key of the same provider', () => {
    const locked = st([{ id: 'anthropic', inMemory: false, saved: true }, { id: 'openai', inMemory: true, saved: false, ending: 'abcd' }], true, true);
    expect(replacesLocked(locked, 'anthropic')).toBe(true);
    expect(replacesLocked(locked, 'openai')).toBe(false);
    expect(replacesLocked(locked, 'openrouter')).toBe(false);
    expect(replacesLocked(st([{ id: 'anthropic', inMemory: true, saved: true, ending: 'abcd' }], true), 'anthropic')).toBe(false);
    expect(replacesLocked(st([]), 'anthropic')).toBe(false);
  });

  it('AC-20, AC-21: the screen follows the store; the active provider is the last one set or unlocked', () => {
    expect(screenOf(st([]), undefined)).toBe('entry');
    expect(screenOf(st([{ id: 'anthropic', inMemory: false, saved: true }], true, true), 'anthropic')).toBe('unlock');
    expect(screenOf(st([{ id: 'anthropic', inMemory: false, saved: true }], true, true), 'anthropic', 'entry')).toBe('entry');
    expect(screenOf(st([{ id: 'anthropic', inMemory: true, saved: true, ending: 'abcd' }], true), 'anthropic')).toBe('manage');
    expect(screenOf(st([{ id: 'anthropic', inMemory: true, saved: false, ending: 'abcd' }]), 'anthropic', 'passphrase')).toBe('passphrase');
    // a memory-only key while the saved one is locked: the key in use is managed
    expect(screenOf(st([{ id: 'anthropic', inMemory: false, saved: true }, { id: 'openai', inMemory: true, saved: false, ending: 'abcd' }], true, true), 'openai')).toBe('manage');
    // the active one is kept while it has a key; otherwise the first in memory, then the first saved
    const both = st([{ id: 'anthropic', inMemory: true, saved: false, ending: 'abcd' }, { id: 'openai', inMemory: true, saved: false, ending: 'efgh' }]);
    expect(activeOf(both, 'openai')).toBe('openai');
    expect(activeOf(both, 'openrouter')).toBe('anthropic');
    expect(activeOf(st([{ id: 'openai', inMemory: false, saved: true }], true, true), undefined)).toBe('openai');
    expect(activeOf(st([]), 'openai')).toBe('openai');
  });
  it('#31 keep choice: after a sign-in with "On this computer", the #29 save flow goes on from the store state', () => {
    const or = { id: 'openrouter', inMemory: true, saved: false, ending: 'cdef' };
    expect(saveStepOf(st([or]))).toBe('passphrase');
    expect(saveStepOf(st([or, { id: 'anthropic', inMemory: true, saved: true, ending: 'abcd' }], true, false))).toBe('save');
    expect(saveStepOf(st([or, { id: 'anthropic', inMemory: false, saved: true }], true, true))).toBe('unlock');
  });

  it('#31 keep choice: a signed-in key (memory only) is saved encrypted by the passphrase step, or by unlocking the existing vault', async () => {
    // no vault yet: a new passphrase saves it
    const a = setup();
    ok(await a.store.setKey('openrouter', KEY));
    expect(saveStepOf(ok(await a.store.status()))).toBe('passphrase');
    expect(await saveWithNewPassphrase(a.store, 'openrouter', PASS, PASS)).toBeUndefined();
    expect(Object.keys(a.vault()!.items)).toEqual(['openrouter']);
    expect(JSON.stringify(a.vault()) + new TextDecoder().decode(a.vault()!.items.openrouter!.data)).not.toContain(KEY);
    // a locked vault of another provider: unlock, then save; a wrong passphrase saves nothing
    const b = setup();
    ok(await b.store.setKey('anthropic', 'sk-ant-0123456789'));
    expect(await saveWithNewPassphrase(b.store, 'anthropic', PASS, PASS)).toBeUndefined();
    ok(await b.store.lock());
    ok(await b.store.setKey('openrouter', KEY));
    expect(saveStepOf(ok(await b.store.status()))).toBe('unlock');
    expect(await unlockAndSave(b.store, 'openrouter', 'not the passphrase')).toEqual({ pass: t.wrongPassphrase });
    expect(Object.keys(b.vault()!.items)).toEqual(['anthropic']);
    expect(await unlockAndSave(b.store, 'openrouter', PASS)).toBeUndefined();
    expect(Object.keys(b.vault()!.items).sort()).toEqual(['anthropic', 'openrouter']);
    expect(ok(await b.store.status()).providers.find((p) => p.id === 'openrouter')).toMatchObject({ inMemory: true, saved: true });
  });
});

function ok<T>(r: { ok: true; value: T } | { ok: false; error: string }): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.value;
}
