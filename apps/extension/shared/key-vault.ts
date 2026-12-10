import { VAULT_DB } from './keys';
import type { Vault, VaultArea } from './key-store';

const STORE = 'vault';
const RECORD = 'vault';

const done = <T>(req: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

function open(): Promise<IDBDatabase> {
  const req = indexedDB.open(VAULT_DB, 1);
  req.onupgradeneeded = () => req.result.createObjectStore(STORE);
  return done(req);
}

/** One step in a transaction that has to finish (commit) before the promise resolves. */
async function step<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    const tx = db.transaction(STORE, mode);
    const result = done(fn(tx.objectStore(STORE)));
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('aborted'));
    });
    return await result;
  } finally {
    db.close();
  }
}

/** The saved keys in the extension's own IndexedDB (extension origin; content scripts cannot reach it). One record, replaced whole. */
export const idbVault = (): VaultArea => ({
  read: () => step('readonly', (s) => s.get(RECORD) as IDBRequest<unknown>),
  write: async (vault: Vault) => void (await step('readwrite', (s) => s.put(vault, RECORD))),
  remove: async () => void (await step('readwrite', (s) => s.delete(RECORD))),
});
