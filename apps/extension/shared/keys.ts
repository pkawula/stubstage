/** Where the mock file lives. A new key: the proof-phase `mocks` key is ignored (nothing was released). */
export const DATA_KEY = 'stubstage:data';

/**
 * A checked, ready-to-send copy of the mocks that are on (JSON text). Written by the code that saves, in the same
 * `set()` call as the data, so the bridge can read it without the validator and without waking the worker.
 * Missing means: the stored data is broken, or no copy has been made yet.
 */
export const LIVE_KEY = 'stubstage:live';

/**
 * The sites switched off (gh-13-14): a JSON array of site patterns (`http://host/*`), nothing else. Only what is off is
 * stored, never a list of allowed sites. The bridge reads it in the same read as `stubstage:live`. Missing, broken or
 * unreadable counts as empty (every allowed site is on).
 */
export const OFF_KEY = 'stubstage:off';

/** The one unsaved mock the editor holds (gh-13-14 AC-20). Only in `storage.session`: it survives a panel close, not a browser close. */
export const DRAFT_KEY = 'stubstage:draft';

/**
 * The destinations the user confirmed (gh-55): a JSON array of `<mock id>|<destination origin>` (or `|unknown`), at most one
 * per mock. Not part of the mock file, never exported. Read by the worker and the panel; the page script and the bridge never
 * use it. Missing, broken or unreadable counts as nothing confirmed.
 */
export const CONFIRM_KEY = 'stubstage:confirmed';

/**
 * The kept API file (issue 26): its name, format, when it was kept, the derived endpoints (method, full path, statuses with
 * schemas), the problems kept on purpose (mock id + cue status + field) and the mocks the last replace made stop matching.
 * Derived data only, never the file text; at most 4 MB. Not part of the mock file, never exported. Read and written by the
 * panel; the page script and the bridge never use it. Missing or unreadable means no API file.
 */
export const API_KEY = 'stubstage:api';

/**
 * Fields the user left out of what is sent to an AI (issue 33): a JSON object of site pattern (`http://host/*`) -> field
 * paths (`user.email`, `items[].sku`, `[]`). Not part of the mock file, never exported, never in the page copy. Read and
 * written by the panel only; the page script and the bridge never use it. Missing or broken counts as nothing left out;
 * a failed read is an error (nothing may be sent then).
 */
export const AI_LEFT_OUT_KEY = 'stubstage:ai-left-out';
