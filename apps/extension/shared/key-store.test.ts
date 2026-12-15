import { afterEach, describe, expect, it } from 'vitest';
import { keyStore, ITERATIONS, type SessionArea, type Vault, type VaultArea } from './key-store';
import { KEYS_SESSION_KEY, UNLOCK_SESSION_KEY } from './keys';
import { text } from './text/text';

/** `storage.session` as JSON (like Chrome), with switches to make the next writes fail. */
function fakeSession() {
  let data: Record<string, unknown> = {};
  const writes: Record<string, unknown>[] = [];
  const s = {
    failSet: 0,
    failRemove: 0,
    dump: () => JSON.parse(JSON.stringify(data)) as Record<string, unknown>,
    writes,
    async get(keys: string[]) {
      const out: Record<string, unknown> = {};
      for (const k of keys) if (k in data) out[k] = JSON.parse(JSON.stringify(data[k]));
      return out;
    },
    async set(items: Record<string, unknown>) {
      if (s.failSet > 0) {
        s.failSet--;
        throw new Error('session full');
      }
      writes.push(JSON.parse(JSON.stringify(items)));
      data = { ...data, ...JSON.parse(JSON.stringify(items)) };
    },
    async remove(keys: string[]) {
      if (s.failRemove > 0) {
        s.failRemove--;
        throw new Error('session gone');
      }
      data = Object.fromEntries(Object.entries(data).filter(([k]) => !keys.includes(k)));
    },
  };
  return s satisfies SessionArea;
}

/** The IndexedDB vault (structured clone), with switches to make the next writes fail. */
function fakeVault() {
  let record: unknown;
  const v = {
    failWrite: 0,
    failRemove: 0,
    writes: 0,
    peek: () => (record === undefined ? undefined : (structuredClone(record) as Vault)),
    put: (r: unknown) => void (record = structuredClone(r)),
    async read() {
      return record === undefined ? undefined : structuredClone(record);
    },
    async write(r: Vault) {
      if (v.failWrite > 0) {
        v.failWrite--;
        throw new Error('disk full');
      }
      v.writes++;
      record = structuredClone(r);
    },
    async remove() {
      if (v.failRemove > 0) {
        v.failRemove--;
        throw new Error('disk gone');
      }
      record = undefined;
    },
  };
  return v satisfies VaultArea;
}

const setup = () => {
  const session = fakeSession();
  const vault = fakeVault();
  return { session, vault, store: keyStore({ session, vault }) };
};

const PASS = 'correct horse battery';
const PASS2 = 'another long passphrase';
const KEY = 'sk-or-v1-0123456789abcdef';
const KEY2 = 'sk-ant-api03-zyxwvutsrq';

const ok = <T>(r: { ok: true; value: T } | { ok: false; error: string }): T => {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.value;
};
const err = (r: { ok: boolean; error?: string }) => {
  expect(r.ok).toBe(false);
  return r.error;
};
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');

/** Decrypts one vault item independently, with plain WebCrypto, to prove the format. */
async function openItem(vault: Vault, provider: string, pass: string) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: vault.salt, iterations: vault.iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const item = vault.items[provider]!;
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: item.iv, additionalData: new TextEncoder().encode(provider) }, key, item.data);
  return new TextDecoder().decode(plain);
}

/** Saves one key with a fresh passphrase (the UI's create-then-save step). */
async function saved(store: ReturnType<typeof keyStore>, provider = 'openrouter', key = KEY, pass = PASS) {
  ok(await store.createPassphrase(pass));
  ok(await store.setKey(provider, key, { save: true }));
}

describe('key store', { timeout: 60_000 }, () => {
  it('AC-1: a key entered without saving is in memory only (session), never in the vault', async () => {
    const { store, session, vault } = setup();
    expect(ok(await store.status())).toEqual({ providers: [], hasVault: false, locked: false });
    ok(await store.setKey('openrouter', KEY));
    expect(ok(await store.status())).toEqual({ providers: [{ id: 'openrouter', inMemory: true, saved: false, ending: 'cdef' }], hasVault: false, locked: false });
    expect(ok(await store.getKey('openrouter'))).toBe(KEY);
    expect(ok(await store.getKey('anthropic'))).toBeUndefined();
    expect(vault.peek()).toBeUndefined();
    expect(vault.writes).toBe(0);
    // Only the memory copy key is written, and only to session storage (the store has no local/sync access at all).
    expect(Object.keys(session.dump())).toEqual([KEYS_SESSION_KEY]);
  });

  it('#31 AC-8: `still` false right before the write stores nothing (a cancelled sign-in); true stores', async () => {
    const { store, session, vault } = setup();
    await saved(store, 'openrouter', KEY);
    ok(await store.lock());
    const before = session.dump();
    const writesBefore = vault.writes;
    let asked = 0;
    expect(err(await store.setKey('openrouter', KEY2, { still: () => (asked++, false) }))).toBe(text.ai.storeFailed);
    expect(asked).toBe(1);
    expect(session.dump()).toEqual(before);
    expect(vault.writes).toBe(writesBefore);
    expect(ok(await store.status()).providers).toEqual([{ id: 'openrouter', inMemory: false, saved: true }]);
    ok(await store.setKey('openrouter', KEY2, { still: () => true }));
    expect(ok(await store.getKey('openrouter'))).toBe(KEY2);
  });

  it('AC-2: surrounding whitespace is trimmed; an empty key is refused and nothing is stored', async () => {
    const { store, session, vault } = setup();
    ok(await store.setKey('openrouter', `  \n${KEY}\t `));
    expect(ok(await store.getKey('openrouter'))).toBe(KEY);
    const before = session.dump();
    for (const empty of ['', '   ', '\n\t']) {
      expect(err(await store.setKey('anthropic', empty))).toBe(text.ai.emptyKey);
      expect(err(await store.setKey('anthropic', empty, { save: true }))).toBe(text.ai.emptyKey);
    }
    expect(session.dump()).toEqual(before);
    expect(vault.peek()).toBeUndefined();
  });

  it('AC-3: a new key replaces the old one, in memory and in the vault', async () => {
    const { store, vault } = setup();
    ok(await store.setKey('openrouter', KEY));
    ok(await store.setKey('openrouter', KEY2));
    expect(ok(await store.getKey('openrouter'))).toBe(KEY2);
    expect(ok(await store.status()).providers).toHaveLength(1);

    await saved(store, 'anthropic', KEY);
    ok(await store.setKey('anthropic', KEY2, { save: true }));
    expect(ok(await store.getKey('anthropic'))).toBe(KEY2);
    expect(Object.keys(vault.peek()!.items)).toEqual(['anthropic']);
    expect(await openItem(vault.peek()!, 'anthropic', PASS)).toBe(KEY2);
    // after a lock and unlock the new one comes back, not the old one
    ok(await store.lock());
    ok(await store.unlock(PASS));
    expect(ok(await store.getKey('anthropic'))).toBe(KEY2);
    // a new key without saving replaces the saved one too (one key per provider): the old one cannot come back
    ok(await store.setKey('anthropic', KEY));
    expect(vault.peek()).toBeUndefined();
    expect(ok(await store.getKey('anthropic'))).toBe(KEY);
  });

  it('AC-4: a passphrase shorter than 12 characters is refused with its length; nothing is saved', async () => {
    const { store, session, vault } = setup();
    for (const [p, n] of [['', 0], ['short', 5], ['elevenchars', 11], ['ééééééééééé', 11]] as const) {
      expect(err(await store.createPassphrase(p))).toBe(`Use at least 12 characters. This one has ${n}.`);
    }
    expect(session.dump()).toEqual({});
    expect(err(await store.setKey('openrouter', KEY, { save: true }))).toBe(text.ai.needPassphrase);
    expect(vault.peek()).toBeUndefined();
    expect(session.dump()).toEqual({});
    ok(await store.createPassphrase('twelve chars'));
  });

  it('AC-5: the vault holds only the documented shape (AES-GCM-256 from PBKDF2-SHA256); salt and ivs are random', async () => {
    const one = setup();
    await saved(one.store);
    ok(await one.store.setKey('anthropic', KEY2, { save: true }));
    const v = one.vault.peek()!;
    expect(Object.keys(v).sort()).toEqual(['items', 'iterations', 'salt', 'v']);
    expect(v.v).toBe(1);
    expect(v.iterations).toBe(600_000);
    expect(ITERATIONS).toBe(600_000);
    expect(v.salt).toBeInstanceOf(Uint8Array);
    expect(v.salt).toHaveLength(16);
    for (const item of Object.values(v.items)) {
      expect(Object.keys(item).sort()).toEqual(['data', 'iv']);
      expect(item.iv).toBeInstanceOf(Uint8Array);
      expect(item.iv).toHaveLength(12);
      // 16 bytes of tag on top of the text: AES-GCM
      expect(item.data.length).toBeGreaterThan(16);
    }
    expect(await openItem(v, 'openrouter', PASS)).toBe(KEY);
    expect(await openItem(v, 'anthropic', PASS)).toBe(KEY2);
    // a vault from another save has another salt; every iv differs, also when the same key is saved again
    ok(await one.store.setKey('openrouter', KEY, { save: true }));
    const again = one.vault.peek()!;
    const two = setup();
    await saved(two.store);
    const ivs = [...Object.values(v.items), again.items.openrouter!, ...Object.values(two.vault.peek()!.items)].map((i) => hex(i.iv));
    expect(new Set(ivs).size).toBe(ivs.length);
    expect(hex(two.vault.peek()!.salt)).not.toBe(hex(v.salt));
    // neither the passphrase nor the derived key bits are in the vault
    const unlockRec = one.session.dump()[UNLOCK_SESSION_KEY] as { key: string };
    const bits = hex(Uint8Array.from(atob(unlockRec.key), (c) => c.charCodeAt(0)));
    const all = [hex(v.salt), ...Object.values(v.items).flatMap((i) => [hex(i.iv), hex(i.data)])].join('|');
    expect(all).not.toContain(bits);
    expect(all).not.toContain(hex(new TextEncoder().encode(PASS)));
    expect(JSON.stringify(one.session.dump())).not.toContain(PASS);
  });

  it('AC-6: several saved providers open with one passphrase; saved and memory-only can mix', async () => {
    const { store, vault } = setup();
    await saved(store, 'openrouter', KEY);
    ok(await store.setKey('anthropic', KEY2, { save: true }));
    ok(await store.setKey('openai', 'sk-memory-only'));
    expect(ok(await store.status()).providers).toEqual([
      { id: 'anthropic', inMemory: true, saved: true, ending: 'tsrq' },
      { id: 'openai', inMemory: true, saved: false, ending: 'only' },
      { id: 'openrouter', inMemory: true, saved: true, ending: 'cdef' },
    ]);
    expect(await openItem(vault.peek()!, 'openrouter', PASS)).toBe(KEY);
    expect(await openItem(vault.peek()!, 'anthropic', PASS)).toBe(KEY2);
  });

  it('AC-8: the right passphrase unlocks every saved key and keeps the derived key in session; a wrong one changes nothing', async () => {
    const { store, session, vault } = setup();
    await saved(store, 'openrouter', KEY);
    ok(await store.setKey('anthropic', KEY2, { save: true }));
    ok(await store.lock());
    expect(ok(await store.status())).toEqual({
      providers: [
        { id: 'anthropic', inMemory: false, saved: true },
        { id: 'openrouter', inMemory: false, saved: true },
      ],
      hasVault: true,
      locked: true,
    });
    expect(ok(await store.getKey('openrouter'))).toBeUndefined();
    const before = vault.peek();
    expect(err(await store.unlock('wrong passphrase!!'))).toBe('Wrong passphrase. Try again.');
    expect(err(await store.unlock('short'))).toBe('Wrong passphrase. Try again.');
    expect(vault.peek()).toEqual(before);
    expect(ok(await store.status()).locked).toBe(true);
    expect(session.dump()).toEqual({});
    ok(await store.unlock(PASS));
    expect(ok(await store.status()).locked).toBe(false);
    expect(ok(await store.getKey('openrouter'))).toBe(KEY);
    expect(ok(await store.getKey('anthropic'))).toBe(KEY2);
    expect(session.dump()[UNLOCK_SESSION_KEY]).toMatchObject({ key: expect.any(String), salt: expect.any(String) });
    expect(vault.peek()).toEqual(before);
    // unlocked: saving needs no passphrase
    ok(await store.setKey('openai', 'sk-third', { save: true }));
    expect(await openItem(vault.peek()!, 'openai', PASS)).toBe('sk-third');
  });

  it('AC-9: lock removes every key from memory (memory-only too) and the derived key; the vault stays', async () => {
    const { store, session, vault } = setup();
    await saved(store);
    ok(await store.setKey('openai', 'sk-memory-only'));
    const before = vault.peek();
    ok(await store.lock());
    expect(session.dump()).toEqual({});
    expect(vault.peek()).toEqual(before);
    expect(ok(await store.status())).toEqual({ providers: [{ id: 'openrouter', inMemory: false, saved: true }], hasVault: true, locked: true });
    expect(ok(await store.getKey('openai'))).toBeUndefined();
    // locked: saving is refused until unlocked
    expect(err(await store.setKey('openai', 'sk-x', { save: true }))).toBe(text.ai.unlockFirst);
  });

  it('AC-10: changing the passphrase re-encrypts with a new salt and ivs; the old one stops working; a wrong old one changes nothing', async () => {
    const { store, vault } = setup();
    await saved(store, 'openrouter', KEY);
    ok(await store.setKey('anthropic', KEY2, { save: true }));
    const before = vault.peek()!;
    expect(err(await store.changePassphrase('not the passphrase', PASS2))).toBe('Wrong passphrase. Try again.');
    expect(vault.peek()).toEqual(before);
    expect(err(await store.changePassphrase(PASS, 'too short'))).toBe('Use at least 12 characters. This one has 9.');
    expect(vault.peek()).toEqual(before);
    ok(await store.changePassphrase(PASS, PASS2));
    const after = vault.peek()!;
    expect(hex(after.salt)).not.toBe(hex(before.salt));
    for (const p of ['openrouter', 'anthropic']) expect(hex(after.items[p]!.iv)).not.toBe(hex(before.items[p]!.iv));
    expect(await openItem(after, 'openrouter', PASS2)).toBe(KEY);
    expect(await openItem(after, 'anthropic', PASS2)).toBe(KEY2);
    expect(ok(await store.status()).locked).toBe(false);
    // still unlocked with the new derived key: saving works and uses the new passphrase
    ok(await store.setKey('openai', 'sk-third', { save: true }));
    expect(await openItem(vault.peek()!, 'openai', PASS2)).toBe('sk-third');
    ok(await store.lock());
    expect(err(await store.unlock(PASS))).toBe('Wrong passphrase. Try again.');
    ok(await store.unlock(PASS2));
    expect(ok(await store.getKey('openrouter'))).toBe(KEY);
  });

  it('AC-11: forget removes a key from memory and the vault (the vault goes with its last item), with no passphrase', async () => {
    const { store, session, vault } = setup();
    await saved(store, 'openrouter', KEY);
    ok(await store.setKey('anthropic', KEY2, { save: true }));
    ok(await store.setKey('openai', 'sk-memory-only'));
    ok(await store.forget('openai'));
    expect(ok(await store.getKey('openai'))).toBeUndefined();
    ok(await store.forget('anthropic'));
    expect(Object.keys(vault.peek()!.items)).toEqual(['openrouter']);
    expect(ok(await store.getKey('anthropic'))).toBeUndefined();
    ok(await store.forget('openrouter'));
    expect(vault.peek()).toBeUndefined();
    expect(ok(await store.status())).toEqual({ providers: [], hasVault: false, locked: false });
    expect(session.dump()).toEqual({ [KEYS_SESSION_KEY]: {} });
    // forgetting a saved key while locked needs no passphrase either
    await saved(store, 'openrouter', KEY);
    ok(await store.setKey('anthropic', KEY2, { save: true }));
    ok(await store.lock());
    ok(await store.forget('anthropic'));
    expect(Object.keys(vault.peek()!.items)).toEqual(['openrouter']);
    ok(await store.unlock(PASS));
    expect(ok(await store.getKey('openrouter'))).toBe(KEY);
  });

  it('AC-12: forget saved keys removes a locked vault without the passphrase and returns to no keys', async () => {
    const { store, session, vault } = setup();
    await saved(store);
    ok(await store.lock());
    ok(await store.setKey('openai', 'sk-memory-only'));
    ok(await store.forgetAllSaved());
    expect(vault.peek()).toBeUndefined();
    expect(session.dump()).toEqual({});
    expect(ok(await store.status())).toEqual({ providers: [], hasVault: false, locked: false });
    // a new passphrase can be set after that
    await saved(store, 'openrouter', KEY2, PASS2);
    expect(ok(await store.getKey('openrouter'))).toBe(KEY2);
  });

  describe('AC-13: a failed write keeps the previous vault intact and readable', () => {
    const intact = async (s: ReturnType<typeof setup>, before: Vault | undefined, pass = PASS) => {
      expect(s.vault.peek()).toEqual(before);
      if (!before) return;
      for (const p of Object.keys(before.items)) expect(await openItem(s.vault.peek()!, p, pass)).toBeTypeOf('string');
    };
    it('save: vault write fails, or the session write after it fails', async () => {
      const s = setup();
      await saved(s.store);
      const before = s.vault.peek();
      s.vault.failWrite = 1;
      expect(err(await s.store.setKey('anthropic', KEY2, { save: true }))).toBe(text.ai.storeFailed);
      await intact(s, before);
      expect(ok(await s.store.getKey('anthropic'))).toBeUndefined();
      s.session.failSet = 1;
      expect(err(await s.store.setKey('anthropic', KEY2, { save: true }))).toBe(text.ai.storeFailed);
      await intact(s, before);
      // first save of a new vault: nothing is left behind
      const fresh = setup();
      ok(await fresh.store.createPassphrase(PASS));
      fresh.session.failSet = 1;
      expect(err(await fresh.store.setKey('openrouter', KEY, { save: true }))).toBe(text.ai.storeFailed);
      expect(fresh.vault.peek()).toBeUndefined();
    });
    it('change: vault write fails, or the session write after it fails', async () => {
      const s = setup();
      await saved(s.store);
      ok(await s.store.setKey('anthropic', KEY2, { save: true }));
      const before = s.vault.peek();
      s.vault.failWrite = 1;
      expect(err(await s.store.changePassphrase(PASS, PASS2))).toBe(text.ai.storeFailed);
      await intact(s, before);
      s.session.failSet = 1;
      expect(err(await s.store.changePassphrase(PASS, PASS2))).toBe(text.ai.storeFailed);
      await intact(s, before);
      ok(await s.store.lock());
      ok(await s.store.unlock(PASS));
      // and saving afterwards still uses the old (current) passphrase
      ok(await s.store.setKey('openai', 'sk-third', { save: true }));
      expect(await openItem(s.vault.peek()!, 'openai', PASS)).toBe('sk-third');
    });
    it('forget: vault write or remove fails, or the session write after it fails', async () => {
      const s = setup();
      await saved(s.store);
      ok(await s.store.setKey('anthropic', KEY2, { save: true }));
      const before = s.vault.peek();
      s.vault.failWrite = 1;
      expect(err(await s.store.forget('anthropic'))).toBe(text.ai.storeFailed);
      await intact(s, before);
      expect(ok(await s.store.getKey('anthropic'))).toBe(KEY2);
      s.session.failSet = 1;
      expect(err(await s.store.forget('anthropic'))).toBe(text.ai.storeFailed);
      await intact(s, before);
      expect(ok(await s.store.getKey('anthropic'))).toBe(KEY2);
      ok(await s.store.forget('anthropic'));
      const one = s.vault.peek();
      s.vault.failRemove = 1;
      expect(err(await s.store.forget('openrouter'))).toBe(text.ai.storeFailed);
      await intact(s, one);
      s.session.failSet = 1;
      expect(err(await s.store.forget('openrouter'))).toBe(text.ai.storeFailed);
      await intact(s, one);
      expect(ok(await s.store.getKey('openrouter'))).toBe(KEY);
      s.vault.failRemove = 1;
      expect(err(await s.store.forgetAllSaved())).toBe(text.ai.storeFailed);
      await intact(s, one);
    });
    it('a read that fails gives an error, never a throw', async () => {
      const s = setup();
      s.vault.read = () => Promise.reject(new Error('blocked'));
      for (const r of [await s.store.status(), await s.store.unlock(PASS), await s.store.forget('x'), await s.store.setKey('x', 'k', { save: true })]) expect(err(r)).toBe(text.ai.storeFailed);
    });
  });

  it('no error text holds a key or passphrase, and nothing throws', async () => {
    const { store, session, vault } = setup();
    const errors: string[] = [];
    const collect = (r: { ok: boolean; error?: string }) => void (r.ok || errors.push(r.error!));
    collect(await store.createPassphrase('short'));
    collect(await store.setKey('openrouter', KEY, { save: true }));
    await saved(store);
    collect(await store.unlock(`${PASS}x`));
    collect(await store.changePassphrase(`${PASS}x`, PASS2));
    vault.failWrite = 1;
    collect(await store.setKey('anthropic', KEY2, { save: true }));
    session.failSet = 1;
    collect(await store.setKey('anthropic', KEY2));
    vault.put({ v: 1, salt: 'nope', items: {} });
    collect(await store.unlock(PASS));
    expect(errors.length).toBeGreaterThan(5);
    for (const e of errors) for (const secret of [KEY, KEY2, PASS, PASS2, 'short']) expect(e).not.toContain(secret);
  });

  it('a broken vault is reported, still counts as saved keys, and can be forgotten', async () => {
    const { store, vault } = setup();
    vault.put({ v: 1, salt: 'nope', items: {} });
    expect(ok(await store.status())).toEqual({ providers: [], hasVault: true, locked: true });
    expect(err(await store.unlock(PASS))).toBe(text.ai.broken);
    expect(err(await store.createPassphrase(PASS))).toBe(text.ai.hasPassphrase);
    ok(await store.forgetAllSaved());
    expect(ok(await store.status()).hasVault).toBe(false);
  });

  it('provider ids must be plain non-empty strings', async () => {
    const { store } = setup();
    for (const bad of ['', ' x', '__proto__', 'a'.repeat(65), 'a b'] as const) expect(err(await store.setKey(bad, KEY))).toBe(text.ai.badProvider);
  });
  it('AC-16: status gives only the last 4 characters of a key in memory, and nothing when locked', async () => {
    const { store } = setup();
    ok(await store.setKey('openrouter', `  ${KEY}  `));
    ok(await store.setKey('anthropic', 'sk-ключ-🔑abc'));
    const st = ok(await store.status());
    expect(st.providers).toEqual([
      { id: 'anthropic', inMemory: true, saved: false, ending: '🔑abc' },
      { id: 'openrouter', inMemory: true, saved: false, ending: KEY.slice(-4) },
    ]);
    expect(JSON.stringify(st)).not.toContain(KEY.slice(-5));
    await saved(store, 'openai', KEY2);
    ok(await store.lock());
    const locked = ok(await store.status());
    expect(locked.providers).toEqual([{ id: 'openai', inMemory: false, saved: true }]);
    expect(JSON.stringify(locked)).not.toContain(KEY2.slice(-4));
  });

  it('keep: the key in memory is saved into the vault or loses its saved copy, without the page passing it again', async () => {
    const { store, vault } = setup();
    expect(err(await store.keep('openrouter', { save: true }))).toBe(text.ai.noKey);
    ok(await store.setKey('openrouter', KEY));
    expect(err(await store.keep('openrouter', { save: true }))).toBe(text.ai.needPassphrase);
    ok(await store.createPassphrase(PASS));
    ok(await store.keep('openrouter', { save: true }));
    expect(await openItem(vault.peek()!, 'openrouter', PASS)).toBe(KEY);
    expect(ok(await store.status()).providers).toEqual([{ id: 'openrouter', inMemory: true, saved: true, ending: 'cdef' }]);
    ok(await store.keep('openrouter', { save: false }));
    expect(vault.peek()).toBeUndefined();
    expect(ok(await store.getKey('openrouter'))).toBe(KEY);
    expect(ok(await store.status())).toEqual({ providers: [{ id: 'openrouter', inMemory: true, saved: false, ending: 'cdef' }], hasVault: false, locked: false });
  });

  it('AC-24: provider ids that are Object.prototype names have no key and forgetting them writes nothing', async () => {
    const { store, session, vault } = setup();
    for (const p of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) expect(ok(await store.getKey(p))).toBeUndefined();
    await saved(store);
    const writes = vault.writes;
    const sessionWrites = session.writes.length;
    const before = vault.peek();
    for (const p of ['constructor', 'toString', '__proto__']) expect((await store.forget(p)).ok).toBe(true);
    expect(vault.writes).toBe(writes);
    expect(session.writes.length).toBe(sessionWrites);
    expect(vault.peek()).toEqual(before);
    expect(ok(await store.status()).providers.map((p) => p.id)).toEqual(['openrouter']);
    // a key set for one of them is its own key, not the prototype's
    ok(await store.setKey('constructor', KEY2));
    expect(ok(await store.getKey('constructor'))).toBe(KEY2);
    expect(ok(await store.getKey('toString'))).toBeUndefined();
  });

  describe('AC-25: when one step of a commit fails, memory, session and vault all stay as they were', () => {
    type S = ReturnType<typeof setup>;
    const snap = (s: S) => ({ session: s.session.dump(), vault: s.vault.peek() });
    const cases: [string, (s: S) => Promise<void>, (s: S) => Promise<{ ok: boolean }>][] = [
      ['forget the last saved key', async (s) => void (await saved(s.store)), (s) => s.store.forget('openrouter')],
      ['forget one of two', async (s) => (await saved(s.store), void ok(await s.store.setKey('anthropic', KEY2, { save: true }))), (s) => s.store.forget('anthropic')],
      ['keep: drop the last saved copy', async (s) => void (await saved(s.store)), (s) => s.store.keep('openrouter', { save: false })],
      ['keep: save', async (s) => (await saved(s.store), void ok(await s.store.setKey('anthropic', KEY2))), (s) => s.store.keep('anthropic', { save: true })],
      ['set a key without saving over the last saved one', async (s) => void (await saved(s.store)), (s) => s.store.setKey('openrouter', KEY2)],
      ['set a key without saving over the last saved one, while locked', async (s) => (await saved(s.store), void ok(await s.store.lock())), (s) => s.store.setKey('openrouter', KEY2)],
      ['save a new key', async (s) => void (await saved(s.store)), (s) => s.store.setKey('anthropic', KEY2, { save: true })],
      ['change the passphrase', async (s) => void (await saved(s.store)), (s) => s.store.changePassphrase(PASS, PASS2)],
      ['forget every saved key', async (s) => (await saved(s.store), void ok(await s.store.setKey('openai', 'sk-memory-only'))), (s) => s.store.forgetAllSaved()],
    ];
    for (const [name, arrange, act] of cases) {
      for (const step of ['failWrite', 'failRemove', 'failSet', 'failSessionRemove'] as const) {
        it(`${name}: ${step}`, async () => {
          const s = setup();
          await arrange(s);
          const before = snap(s);
          if (step === 'failSet') s.session.failSet = 1;
          else if (step === 'failSessionRemove') s.session.failRemove = 1;
          else s.vault[step] = 1;
          const r = await act(s);
          const used = step === 'failSet' ? s.session.failSet : step === 'failSessionRemove' ? s.session.failRemove : s.vault[step];
          // a step the operation does not take cannot fail; then it simply succeeds
          if (used === 1) return expect(r.ok).toBe(true);
          expect(r.ok).toBe(false);
          expect(snap(s)).toEqual(before);
          const st = ok(await s.store.status());
          for (const p of st.providers) expect(ok(await s.store.getKey(p.id)) !== undefined).toBe(p.inMemory);
          if (before.vault) for (const p of Object.keys(before.vault.items)) expect(await openItem(s.vault.peek()!, p, PASS)).toBeTypeOf('string');
        });
      }
    }
  });
});

describe('gh-121: key-store writes share one lock', { timeout: 60_000 }, () => {
  const real = globalThis.navigator;
  const setNavigator = (value: unknown) => Object.defineProperty(globalThis, 'navigator', { configurable: true, value });
  afterEach(() => setNavigator(real));
  const KEY3 = 'sk-proj-openai-9876543210';

  it('AC-10: without Web Locks, two saves at once keep both providers in session and in the vault', async () => {
    setNavigator({});
    const { store, session, vault } = setup();
    await saved(store);
    ok(await store.setKey('anthropic', KEY2));
    ok(await store.setKey('openai', KEY3));
    const out = await Promise.all([store.keep('anthropic', { save: true }), store.keep('openai', { save: true })]);
    expect(out.every((r) => r.ok)).toBe(true);
    expect(session.dump()[KEYS_SESSION_KEY]).toEqual({ openrouter: KEY, anthropic: KEY2, openai: KEY3 });
    const v = vault.peek()!;
    expect(Object.keys(v.items).sort()).toEqual(['anthropic', 'openai', 'openrouter']);
    expect(await openItem(v, 'anthropic', PASS)).toBe(KEY2);
    expect(await openItem(v, 'openai', PASS)).toBe(KEY3);
    expect(await openItem(v, 'openrouter', PASS)).toBe(KEY);
  });

  it('AC-10: writes take the stubstage-keys lock; getKey stays unlocked', async () => {
    const names: string[] = [];
    setNavigator({ locks: { request: (name: string, fn: () => Promise<unknown>) => (names.push(name), fn()) } });
    const { store } = setup();
    ok(await store.setKey('openrouter', KEY));
    expect(names).toEqual(['stubstage-keys']);
    expect(ok(await store.getKey('openrouter'))).toBe(KEY);
    expect(names).toEqual(['stubstage-keys']);
    ok(await store.status());
    expect(names).toEqual(['stubstage-keys', 'stubstage-keys']);
  });

  it('AC-11: without Web Locks, a write that fails inside the lock rolls back and the write queued behind it still completes', async () => {
    setNavigator({});
    const { store, session, vault } = setup();
    await saved(store);
    const before = vault.peek();
    vault.failWrite = 1;
    const [failed, next] = await Promise.all([store.setKey('anthropic', KEY2, { save: true }), store.setKey('openai', KEY3, { save: true })]);
    expect(err(failed)).toBe(text.ai.storeFailed);
    expect(ok(next)).toBeUndefined();
    expect(session.dump()[KEYS_SESSION_KEY]).toEqual({ openrouter: KEY, openai: KEY3 });
    const v = vault.peek()!;
    expect(Object.keys(v.items).sort()).toEqual(['openai', 'openrouter']);
    expect(v.salt).toEqual(before!.salt);
    expect(await openItem(v, 'openrouter', PASS)).toBe(KEY);
    expect(await openItem(v, 'openai', PASS)).toBe(KEY3);
  });
});
