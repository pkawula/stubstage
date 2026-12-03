/** Where the mock file lives. A new key: the proof-phase `mocks` key is ignored (nothing was released). */
export const DATA_KEY = 'stubstage:data';

/**
 * A checked, ready-to-send copy of the mocks that are on (JSON text). Written by the code that saves, in the same
 * `set()` call as the data, so the bridge can read it without the validator and without waking the worker.
 * Missing means: the stored data is broken, or no copy has been made yet.
 */
export const LIVE_KEY = 'stubstage:live';
