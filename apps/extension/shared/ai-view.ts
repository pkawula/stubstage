import { MIN_PASSPHRASE, type KeyResult, type KeyStatus, type KeyStore, type Provider } from './key-store';
import { text } from './text/text';

/**
 * What the AI screens (issue 29, side panel AI tab) show and check, apart from React. The screens never read a key: they set
 * one, and show the `ending` from `status()`.
 */

export type Screen = 'entry' | 'unlock' | 'manage' | 'passphrase' | 'change';
/** A screen the user opened, over the one the store state gives. */
export type Nav = 'entry' | 'passphrase' | 'change' | 'unlock';
export type Field = 'key' | 'pass' | 'repeat' | 'current' | 'next' | 'keep' | 'form';
export type Errors = Partial<Record<Field, string>>;

const t = text.ai;
const lengthOf = (s: string) => [...s].length;

/** The active provider: the current one while it has a key in memory, else the first in memory, else the first saved. */
export function activeOf(status: KeyStatus, current: Provider | undefined): Provider | undefined {
  const inMemory = status.providers.filter((p) => p.inMemory);
  if (current && inMemory.some((p) => p.id === current)) return current;
  return inMemory[0]?.id ?? status.providers.find((p) => p.saved)?.id ?? current;
}

/** Which screen shows: an opened one, else AI settings for a key in memory, else Unlock for a locked vault, else key entry. */
export function screenOf(status: KeyStatus, active: Provider | undefined, nav?: Nav): Screen {
  if (nav) return nav;
  if (status.providers.some((p) => p.id === active && p.inMemory)) return 'manage';
  if (status.hasVault && status.locked) return 'unlock';
  return 'entry';
}

/** A new key for this provider would replace its saved key while the vault is locked (asked first). */
export function replacesLocked(status: KeyStatus, provider: Provider): boolean {
  return status.hasVault && status.locked && status.providers.some((p) => p.id === provider && p.saved);
}

/** A new passphrase and its repeat, checked before any (slow) derivation. */
export function checkNew(pass: string, repeat: string, fields: { pass: Field; repeat: Field } = { pass: 'pass', repeat: 'repeat' }): Errors | undefined {
  if (lengthOf(pass) < MIN_PASSPHRASE) return { [fields.pass]: t.tooShort({ n: lengthOf(pass) }) };
  if (pass !== repeat) return { [fields.repeat]: t.mismatch };
  return undefined;
}

/** A store error put under the field it is about; the rest goes at the form. */
const errorsOf = (r: KeyResult<unknown>, passField: Field): Errors | undefined => {
  if (r.ok) return undefined;
  if (r.error === t.wrongPassphrase) return { [passField]: r.error };
  if (r.error === t.emptyKey) return { key: r.error };
  return { form: r.error };
};

/** Key entry: an empty key is refused under the key field. */
export async function addKey(store: Pick<KeyStore, 'setKey'>, provider: Provider, key: string, save: boolean): Promise<Errors | undefined> {
  if (!key.trim()) return { key: t.emptyKey };
  return errorsOf(await store.setKey(provider, key, { save }), 'pass');
}

/**
 * "Save key" on "Save the key on this computer": the key in memory, the passphrase and its repeat are all checked before the
 * passphrase is derived (AC-26), then the passphrase is set and the key saved.
 */
export async function saveWithNewPassphrase(store: Pick<KeyStore, 'status' | 'createPassphrase' | 'keep'>, provider: Provider, pass: string, repeat: string): Promise<Errors | undefined> {
  const st = await store.status();
  if (!st.ok) return { form: st.error };
  if (!st.value.providers.some((p) => p.id === provider && p.inMemory)) return { form: t.noKey };
  const bad = checkNew(pass, repeat);
  if (bad) return bad;
  const made = await store.createPassphrase(pass);
  if (!made.ok) return made.error === t.tooShort({ n: lengthOf(pass) }) ? { pass: made.error } : { form: made.error };
  return errorsOf(await store.keep(provider, { save: true }), 'pass');
}

export async function unlock(store: Pick<KeyStore, 'unlock'>, pass: string): Promise<Errors | undefined> {
  return errorsOf(await store.unlock(pass), 'pass');
}

/** What saving a key in memory needs next (#31, "On this computer" chosen before sign-in): a passphrase, an unlock, or nothing. */
export type SaveStep = 'passphrase' | 'unlock' | 'save';
export function saveStepOf(status: KeyStatus): SaveStep {
  if (!status.hasVault) return 'passphrase';
  return status.locked ? 'unlock' : 'save';
}

/** Unlocks the saved keys, then saves the provider's key in memory with them (#31, over a locked vault). */
export async function unlockAndSave(store: Pick<KeyStore, 'unlock' | 'keep'>, provider: Provider, pass: string): Promise<Errors | undefined> {
  return (await unlock(store, pass)) ?? errorsOf(await store.keep(provider, { save: true }), 'pass');
}

/** Change passphrase: the new one and its repeat are checked first; a wrong current one goes under its field. */
export async function changePassphrase(store: Pick<KeyStore, 'changePassphrase'>, current: string, next: string, repeat: string): Promise<Errors | undefined> {
  const bad = checkNew(next, repeat, { pass: 'next', repeat: 'repeat' });
  if (bad) return bad;
  return errorsOf(await store.changePassphrase(current, next), 'current');
}
