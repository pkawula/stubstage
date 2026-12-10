import { KEYS_SESSION_KEY, UNLOCK_SESSION_KEY } from './keys';
import { en } from './text/en';

/**
 * The user's AI provider keys (issue 29, docs/KEY-STORAGE.md). Only for extension pages and the worker: the memory copy and
 * the unlocked derived key live in `storage.session` (trusted contexts only), the saved copy in the extension's own IndexedDB,
 * encrypted with AES-GCM-256 from PBKDF2-SHA256. Nothing here goes to `storage.local`, `storage.sync`, a page or the console.
 * Every call returns a result and never throws; no error text holds a key or a passphrase.
 */

/** An AI provider id (the list belongs to issue 30). */
export type Provider = string;
export type KeyResult<T> = { ok: true; value: T } | { ok: false; error: string };

/** The part of `storage.session` used here, so tests can pass a fake. */
export interface SessionArea {
  get(keys: string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string[]): Promise<void>;
}

type Bytes = Uint8Array<ArrayBuffer>;

/** The saved, encrypted keys: one record, replaced whole (so a failed write leaves the previous one). */
export interface Vault {
  v: 1;
  /** 16 random bytes, new for each passphrase. */
  salt: Bytes;
  iterations: number;
  /** One item per provider: 12 random bytes of iv and the AES-GCM output (the provider id is the additional data). */
  items: Record<Provider, { iv: Bytes; data: Bytes }>;
}

/** Where the vault is kept (IndexedDB in the extension, a fake in tests). `read` gives undefined when there is none. */
export interface VaultArea {
  read(): Promise<unknown>;
  write(vault: Vault): Promise<void>;
  remove(): Promise<void>;
}

export interface KeyStatus {
  /** `ending` is the last 4 characters of the key, only while it is in memory (the AI screens show "Key ending …XXXX"). */
  providers: { id: Provider; inMemory: boolean; saved: boolean; ending?: string }[];
  hasVault: boolean;
  locked: boolean;
}

export const ITERATIONS = 600_000;
export const MIN_PASSPHRASE = 12;
const PROVIDER = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

/** The unlocked state kept in session: the vault's salt (base64) and the derived AES key bits (base64). */
interface Unlocked {
  salt: string;
  key: string;
}

const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (b: Bytes) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const isBytes = (x: unknown, n?: number): x is Bytes => x instanceof Uint8Array && (n === undefined || x.length === n);
const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** A stored vault, 'broken' when it is not one this code can read. */
function parseVault(x: unknown): Vault | 'broken' | undefined {
  if (x === undefined || x === null) return undefined;
  if (!isRecord(x) || x.v !== 1 || !isBytes(x.salt, 16) || typeof x.iterations !== 'number' || x.iterations < 100_000 || x.iterations > 10_000_000) return 'broken';
  if (!isRecord(x.items) || Object.keys(x.items).length === 0) return 'broken';
  for (const [p, item] of Object.entries(x.items)) if (!PROVIDER.test(p) || !isRecord(item) || !isBytes(item.iv, 12) || !isBytes(item.data)) return 'broken';
  return x as unknown as Vault;
}

const parseKeys = (x: unknown): Record<Provider, string> =>
  isRecord(x) ? Object.fromEntries(Object.entries(x).filter((e): e is [string, string] => PROVIDER.test(e[0]) && typeof e[1] === 'string')) : {};
const parseUnlocked = (x: unknown): Unlocked | undefined => (isRecord(x) && typeof x.salt === 'string' && typeof x.key === 'string' ? { salt: x.salt, key: x.key } : undefined);

async function deriveBits(passphrase: string, salt: Bytes, iterations: number): Promise<Bytes> {
  const base = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, 256));
}
const aesKey = (bits: Bytes) => crypto.subtle.importKey('raw', bits, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);

async function seal(key: CryptoKey, provider: Provider, text: string) {
  const iv = random(12);
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(provider) }, key, enc.encode(text)));
  return { iv, data };
}

/** Every saved key, or undefined when the key does not open them all (a wrong passphrase). */
async function openAll(key: CryptoKey, vault: Vault): Promise<Record<Provider, string> | undefined> {
  const out: Record<Provider, string> = {};
  try {
    for (const [p, item] of Object.entries(vault.items)) {
      out[p] = dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: item.iv, additionalData: enc.encode(p) }, key, item.data));
    }
  } catch {
    return undefined;
  }
  return out;
}

/** Thrown inside to stop with a user message; never holds a secret. */
class Refused extends Error {}
const refuse = (message: string): never => {
  throw new Refused(message);
};

const lengthOf = (s: string) => [...s].length;
const has = (o: object, k: string) => Object.hasOwn(o, k);
/** The last 4 characters (code points) of a key: all the screens may show of it. */
const endingOf = (key: string) => [...key].slice(-4).join('');
const checkNew = (p: string) => {
  if (lengthOf(p) < MIN_PASSPHRASE) refuse(en.ai.tooShort(lengthOf(p)));
};
const checkProvider = (p: Provider) => {
  if (typeof p !== 'string' || !PROVIDER.test(p) || p === '__proto__') refuse(en.ai.badProvider);
};

const locked = <T>(fn: () => Promise<T>): Promise<T> => (typeof navigator !== 'undefined' && navigator.locks ? navigator.locks.request('stubstage-keys', fn) : fn());

export function keyStore({ session, vault: area }: { session: SessionArea; vault: VaultArea }) {
  const readKeys = async () => parseKeys((await session.get([KEYS_SESSION_KEY]))[KEYS_SESSION_KEY]);
  const readAll = async () => {
    const got = await session.get([KEYS_SESSION_KEY, UNLOCK_SESSION_KEY]);
    return { keys: parseKeys(got[KEYS_SESSION_KEY]), unlocked: parseUnlocked(got[UNLOCK_SESSION_KEY]), vault: parseVault(await area.read()) };
  };
  /** The derived key, when it belongs to this vault (or there is no vault yet). */
  const keyFor = async (unlocked: Unlocked | undefined, vault: Vault | 'broken' | undefined) => {
    if (!unlocked || vault === 'broken' || (vault && unlocked.salt !== b64(vault.salt))) return undefined;
    return { salt: unb64(unlocked.salt), key: await aesKey(unb64(unlocked.key)) };
  };

  /**
   * Writes the vault (a record, or undefined to remove it), then the session (set, then remove). If any step fails, the
   * session keys it touched and the previous vault are put back, so memory, session and saved keys stay as they were.
   * `before` is the stored record as read (also a broken one), put back as it was. `still`, when given, is asked right before
   * the first write, in the same tick: false writes nothing (a caller that gave up meanwhile, #31 AC-8).
   */
  const commit = async (before: unknown, next: Vault | undefined | 'keep', sessionSet: Record<string, unknown>, sessionRemove: string[] = [], still?: () => boolean) => {
    const touched = [...Object.keys(sessionSet), ...sessionRemove];
    const was = await session.get(touched);
    if (still && !still()) refuse(en.ai.storeFailed);
    try {
      if (next !== 'keep') await (next ? area.write(next) : area.remove());
      if (Object.keys(sessionSet).length) await session.set(sessionSet);
      if (sessionRemove.length) await session.remove(sessionRemove);
    } catch (e) {
      const gone = touched.filter((k) => !has(was, k));
      if (Object.keys(was).length) await session.set(was).catch(() => {});
      if (gone.length) await session.remove(gone).catch(() => {});
      if (next !== 'keep') await (before !== undefined ? area.write(before as Vault) : area.remove()).catch(() => {});
      throw e;
    }
  };

  /** Puts a provider's key in memory and, with `save`, in the vault; without, any saved copy goes (one key per provider). */
  const put = async (provider: Provider, text: string, save: boolean, { keys, unlocked, vault }: Awaited<ReturnType<typeof readAll>>, still?: () => boolean) => {
    const before = vault === 'broken' ? undefined : vault;
    let next: Vault | undefined | 'keep' = 'keep';
    const remove: string[] = [];
    if (save) {
      if (vault === 'broken') refuse(en.ai.broken);
      const k = await keyFor(unlocked, vault);
      if (!k) refuse(vault ? en.ai.unlockFirst : en.ai.needPassphrase);
      next = { v: 1, salt: k!.salt, iterations: before?.iterations ?? ITERATIONS, items: { ...before?.items, [provider]: await seal(k!.key, provider, text) } };
    } else if (before && has(before.items, provider)) {
      const { [provider]: _gone, ...rest } = before.items;
      void _gone;
      next = Object.keys(rest).length ? { ...before, items: rest } : undefined;
      if (!next) remove.push(UNLOCK_SESSION_KEY);
    }
    await commit(before, next, { [KEYS_SESSION_KEY]: { ...keys, [provider]: text } }, remove, still);
  };

  const run = <T>(fn: () => Promise<T>, lock = true): Promise<KeyResult<T>> =>
    (lock ? locked : (f: () => Promise<KeyResult<T>>) => f())(async (): Promise<KeyResult<T>> => {
      try {
        return { ok: true, value: await fn() };
      } catch (e) {
        return { ok: false, error: e instanceof Refused ? e.message : en.ai.storeFailed };
      }
    });

  return {
    /** Which providers have a key, in memory or saved, and whether the saved ones are locked. No key values. */
    status: () =>
      run(async (): Promise<KeyStatus> => {
        const { keys, unlocked, vault } = await readAll();
        const saved = vault && vault !== 'broken' ? Object.keys(vault.items) : [];
        const ids = [...new Set([...Object.keys(keys), ...saved])].sort();
        return {
          providers: ids.map((id) => ({ id, inMemory: has(keys, id), saved: saved.includes(id), ...(has(keys, id) ? { ending: endingOf(keys[id]!) } : {}) })),
          hasVault: vault !== undefined,
          locked: vault !== undefined && (vault === 'broken' || !unlocked || unlocked.salt !== b64(vault.salt)),
        };
      }),

    /**
     * Sets the one key of a provider (trimmed). With `save`, also in the vault (needs a passphrase and the store unlocked);
     * without, any saved one goes. `still` false right before the first write stores nothing (sign-in cancelled, #31).
     */
    setKey: (provider: Provider, key: string, { save = false, still }: { save?: boolean; still?: () => boolean } = {}) =>
      run(async () => {
        checkProvider(provider);
        const text = typeof key === 'string' ? key.trim() : '';
        if (!text) refuse(en.ai.emptyKey);
        await put(provider, text, save, await readAll(), still);
      }),

    /**
     * Keeps the provider's key that is in memory: with `save`, also in the vault (needs a passphrase and the store unlocked);
     * without, the saved copy goes and the key stays in memory. The key never leaves the store (the screens do not read it).
     */
    keep: (provider: Provider, { save }: { save: boolean }) =>
      run(async () => {
        checkProvider(provider);
        const state = await readAll();
        if (!has(state.keys, provider)) refuse(en.ai.noKey);
        await put(provider, state.keys[provider]!, save, state);
      }),

    /** The key of a provider, or undefined when there is none in memory (missing or locked). Only the worker calls it. */
    getKey: (provider: Provider) =>
      run(async (): Promise<string | undefined> => {
        const keys = await readKeys();
        return typeof provider === 'string' && has(keys, provider) ? keys[provider] : undefined;
      }, false),

    /** Sets the passphrase for saving (the vault is written with the first saved key). */
    createPassphrase: (passphrase: string) =>
      run(async () => {
        checkNew(passphrase);
        if ((await area.read()) !== undefined) refuse(en.ai.hasPassphrase);
        const salt = random(16);
        const bits = await deriveBits(passphrase, salt, ITERATIONS);
        await session.set({ [UNLOCK_SESSION_KEY]: { salt: b64(salt), key: b64(bits) } satisfies Unlocked });
      }),

    /** Opens the saved keys: all of them go back to memory and the derived key is kept in session until lock or browser close. */
    unlock: (passphrase: string) =>
      run(async () => {
        const { keys, vault } = await readAll();
        if (vault === undefined) refuse(en.ai.noVault);
        if (vault === 'broken') refuse(en.ai.broken);
        const v = vault as Vault;
        const bits = await deriveBits(String(passphrase), v.salt, v.iterations);
        const opened = await openAll(await aesKey(bits), v);
        if (!opened) refuse(en.ai.wrongPassphrase);
        await session.set({ [KEYS_SESSION_KEY]: { ...keys, ...opened }, [UNLOCK_SESSION_KEY]: { salt: b64(v.salt), key: b64(bits) } satisfies Unlocked });
      }),

    /** Every key leaves memory (memory-only ones too) and the derived key goes. The vault stays. */
    lock: () => run(() => session.remove([KEYS_SESSION_KEY, UNLOCK_SESSION_KEY])),

    /** Re-encrypts every saved key under a new passphrase, new salt and new ivs. */
    changePassphrase: (old: string, next: string) =>
      run(async () => {
        const { keys, vault } = await readAll();
        if (vault === undefined) refuse(en.ai.noVault);
        if (vault === 'broken') refuse(en.ai.broken);
        const v = vault as Vault;
        checkNew(String(next));
        const opened = await openAll(await aesKey(await deriveBits(String(old), v.salt, v.iterations)), v);
        if (!opened) refuse(en.ai.wrongPassphrase);
        const salt = random(16);
        const bits = await deriveBits(next, salt, ITERATIONS);
        const key = await aesKey(bits);
        const items: Vault['items'] = {};
        for (const [p, text] of Object.entries(opened!)) items[p] = await seal(key, p, text);
        await commit(v, { v: 1, salt, iterations: ITERATIONS, items }, { [KEYS_SESSION_KEY]: { ...keys, ...opened }, [UNLOCK_SESSION_KEY]: { salt: b64(salt), key: b64(bits) } satisfies Unlocked });
      }),

    /** Removes one provider's key from memory and the vault (the vault goes with its last item). No passphrase needed. */
    forget: (provider: Provider) =>
      run(async () => {
        const { keys, vault } = await readAll();
        const before = vault === 'broken' ? undefined : vault;
        const savedHere = !!before && has(before.items, provider);
        // nothing of this provider: nothing to write
        if (!has(keys, provider) && !savedHere) return;
        const { [provider]: _key, ...rest } = keys;
        void _key;
        let next: Vault | undefined | 'keep' = 'keep';
        const remove: string[] = [];
        if (before && savedHere) {
          const { [provider]: _item, ...items } = before.items;
          void _item;
          next = Object.keys(items).length ? { ...before, items } : undefined;
          if (!next) remove.push(UNLOCK_SESSION_KEY);
        }
        await commit(before, next, { [KEYS_SESSION_KEY]: rest }, remove);
      }),

    /** Removes the vault without a passphrase (a forgotten one) and every key from memory: back to no keys. */
    forgetAllSaved: () =>
      run(async () => {
        const raw = await area.read();
        await commit(raw, raw === undefined ? 'keep' : undefined, {}, [KEYS_SESSION_KEY, UNLOCK_SESSION_KEY]);
      }),
  };
}

export type KeyStore = ReturnType<typeof keyStore>;
