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

/**
 * The one unsaved mock the editor of a browser window holds (gh-13-14 AC-20), with its choices about the API check (#257). One
 * entry per window (#282): `stubstage:draft:<window id>`. Only in `storage.session`: it survives a panel close, not a browser close.
 */
export const DRAFT_PREFIX = 'stubstage:draft:';
export const draftKey = (windowId: number) => `${DRAFT_PREFIX}${windowId}`;

/**
 * The one unsaved edit of a scenario in the AI review (#252) a browser window holds: `{ packId, draft }`, the draft as the Mocks draft
 * (`draftKey`), its id the scenario's, so it holds the choices too. One entry per window (#286): `stubstage:ai-draft:<window id>`. Only in `storage.session`: it survives a panel close, not a browser close. Removed when clean, saved or
 * discarded, and when the waiting pack is another one, is gone or no longer has the scenario. Never exported, never read by
 * the bridge or the page script. Read and written by the panel only (`shared/ai-draft.ts`).
 */
export const AI_DRAFT_PREFIX = 'stubstage:ai-draft:';
export const aiDraftKey = (windowId: number) => `${AI_DRAFT_PREFIX}${windowId}`;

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
 * The AI provider keys in memory (issue 29): `{ [provider]: key }`. Only in `storage.session` (trusted contexts only, gone
 * when the browser closes); never in `storage.local`, never exported. Read and written by `shared/key-store.ts` only.
 */
export const KEYS_SESSION_KEY = 'stubstage:ai-keys';

/**
 * The unlocked saved keys (issue 29): the vault's salt and the AES key bits derived from the passphrase, both base64. Only in
 * `storage.session`, removed by "Lock now" and when the browser closes; never exported. Used by `shared/key-store.ts` only.
 */
export const UNLOCK_SESSION_KEY = 'stubstage:ai-unlock';

/**
 * The extension's own IndexedDB database holding the saved, encrypted keys (issue 29): one record in the `vault` store,
 * `{ v, salt, iterations, items: { [provider]: { iv, data } } }`. Not `storage.local`, so content scripts cannot read it; never
 * exported. Used by `shared/key-vault.ts` only.
 */
export const VAULT_DB = 'stubstage-keys';

/**
 * The AI settings (#30): `{ provider, models: { [provider]: modelId } }`, the chosen provider (set when its host grant is
 * given) and the model picked for each provider. In `storage.local`, never a key; not part of the mock file, never exported.
 * Read and written by the panel's AI settings (`shared/ai-settings-view.ts`). Missing or broken means nothing chosen.
 */
export const AI_KEY = 'stubstage:ai';

/**
 * Fields the user left out of what is sent to an AI (issue 33): a JSON object of site pattern (`http://host/*`) -> field
 * paths (`user.email`, `items[].sku`, `[]`). Not part of the mock file, never exported, never in the page copy. Read and
 * written by the panel only; the page script and the bridge never use it. Missing or broken counts as nothing left out;
 * a failed read is an error (nothing may be sent then).
 */
export const AI_LEFT_OUT_KEY = 'stubstage:ai-left-out';

/**
 * The pending scenario pack (issue 34): what an AI run kept and dropped, waiting for review (#35). One at a time:
 * `{ v: 1, packId, site, endpoint, apiName, provider, model, promptHash, seed, at, scenarios, dropped }` (`PendingPack` in
 * `@stubstage/core/ai-scenarios`). Not part of the mock file, never exported, never read by the bridge or the page script.
 * Read and written by the panel only (`shared/ai-pending.ts`). Missing or broken means no pack.
 */
export const AI_PENDING_KEY = 'stubstage:ai-pending';

/**
 * The language the user picked in settings (gh-58c2): `auto` (follow the browser) or a language tag that has a file in
 * `shared/text/locales` (`pl`, `pt-BR`). In `storage.local`; not part of the mock file, never exported, never read by the
 * bridge or the page script. Read by every page and the worker, and followed live (`storage.onChanged`). Missing, broken or
 * a tag with no file counts as `auto`.
 */
export const LANG_KEY = 'stubstage:lang';
