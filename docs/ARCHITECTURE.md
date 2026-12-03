# Architecture

Stubstage answers a page's `fetch` calls with mocks. The hard part: the very first request a page makes must already get the mock, even though the extension runs in another process and loads its rules asynchronously.

## The four parts

1. **Page script** (`apps/extension/entrypoints/page.content.ts`, `MAIN` world, `document_start`). Replaces `window.fetch` before any page script runs. Holds the mock logic from `packages/core` (`installStage`). It sees only the page, not extension APIs. It keeps private copies of the DOM and JSON functions it needs, taken before any page script runs.
2. **Bridge** (`bridge.content.ts`, `ISOLATED` world, `document_start`). Reads one key, `stubstage:live`: a checked, ready-to-send copy (JSON text) of the active mocks (on, and in a scene that is on). It guards only its shape, leaves out mocks that cannot apply to this frame (see "Page and extension kept apart"), and sends the rest to the page script as a DOM event, again on every change of that key (new value from the change event, so no change is skipped). It never reads the full data and never loads the validator or regex engine, so it stays under 15,000 bytes and never waits for the worker. A missing or unusable copy means nothing is sent and the 300 ms rule applies. Reports a miss back to the background (at most once per page load). Only active mocks cross; no keys (`packages/core/src/bridge.ts`).
3. **Background** (`background.ts`, service worker). Makes the page copy match the data on install, update, startup and whenever the data key changes (a fresh install gets an empty copy, data saved before the copy existed gets one, broken data has its copy removed). Keeps the script registration in line with the allowed sites, and shows the `!` on a tab's toolbar icon when a request was missed.
4. **Rules** (`packages/core`). Pure TypeScript with no extension APIs: the mock file format and loader (`format.ts`, `load.ts`), matching on a linear-time regex engine (`match.ts`), sequences and counters (`order`, `random`, `call`, `time`, with `repeat`, `weight`, `after` and `counterBy`; `mock.ts`, `engine.ts`), the shared engine (the 300 ms gate, the matcher, cue counters, delays; `engine.ts`), the fetch replacement (`fetch.ts`), the XHR replacement (`xhr.ts`), the one installer that gives both the same engine (`stage.ts`), request and response body changes (RFC 6902 JSON Patch and RFC 7396 merge patch, written in house and safe against `__proto__`; `patch.ts`), and message checking. The page script imports only the matcher and types, never the validator.
5. **Store** (`apps/extension/shared/store.ts`). Saves the mock file under one `chrome.storage.local` key (`stubstage:data`) and, in the same `set()` call, the page copy under `stubstage:live`, so the two never disagree. Every change reads, edits, validates and writes under a Web Lock shared by all extension pages and the worker, so saves never interleave. An edit names the copy it started from; if the saved item differs it is refused as "changed elsewhere". A full storage gives a `storage-full` error and leaves the old data. Broken or newer data is returned as an error and never written over; the page then gets no mocks (300 ms rule and `!`). A fresh install stores nothing: there are no built-in mocks.

## Live changes

The page script keeps counters per mock (one per `counterBy` value). When new mocks arrive, a mock that is unchanged keeps its counters; an edited mock, or one that was removed and added again, starts again. Answered requests are not touched. On a live page a mock plays when every option it uses is supported (see `docs/FORMAT.md`, "How a mock plays"); one that needs something not built yet is skipped and the next one is tried.

## Counters and `count: tab`

`engine.next(mock)` is the one place that counts a call and picks the cue (`pickCue` in `mock.ts`); fetch and XHR both call it, so they share the counters. Time and random numbers can be replaced in tests. A `page` counter lives in the page script, so a reload or a new frame starts it at call 1. A `tab` counter cannot live there: the page script asks the bridge (a `tick` event on the secret channel), the bridge asks the background (`tick` message), and the background hands out call numbers one at a time from `storage.session` (key `stubstage:tab:<tab id>`; session storage stays closed to content scripts). The tab id comes from the message sender, never from the page. The counter value (`counterBy`) is stored as a short fixed-size hash, a tab has at most 1,000 counters (new ones are refused, so the request goes to the real server with the `!`; existing ones keep working), and a storage step that takes over 400 ms is given up, so one hung read cannot block the later calls. Because the numbers are in session storage, they survive a reload and a worker stop; a tab closing removes them; a changed or removed mock has its tab counters dropped when the page copy changes (`apps/extension/shared/tab-counters.ts`). If no answer comes within 1 s, the request goes to the real server and the `!` shows. Start again: the background clears the tab counters of one mock (or all) of a tab and sends a `restart` message to all frames of that tab, whose bridges tell the page scripts to clear their page counters. Answered requests are untouched. The Start again button comes with issue 13; extension pages can send it as a `restart` message (`tabId`, optional `mock`); the test build also exposes the worker function.

## Page and extension kept apart (issue 17)

The page can see and fake every DOM event and can replace any built-in after load. So nothing the page can reach is trusted.

**Handshake (`connectPage` in `packages/core/src/bridge.ts`).** Both scripts run at `document_start`, before any page script. The page script makes a random 128-bit secret (`crypto.getRandomValues`) for each page load and frame. Bridge first: the page script offers the secret in a `stubstage:secret` event and the bridge answers `stubstage:ack`. Page first: the bridge says `stubstage:hello` and the page script answers with the secret, once. The bridge takes the first secret only; later hello, secret and ack events are ignored. The secret is not stored, not sent to the worker, and never in an event's data: every later message uses an event name that contains it (`stubstage:<secret>:mocks`, `:restart`, `:ticked`, `:tick`, `:missed`). A page that does not know the name cannot send or listen. The page script uses private copies of `dispatchEvent`, `addEventListener`, `CustomEvent`, the `detail` getter and `Reflect.apply`, taken at start, and builds each name once; the secret never passes through `JSON`, `Array`, `Object`, `Map`, `String` or `Function` methods the page may have replaced. The bridge runs in the isolated world, so the page cannot replace its built-ins at all. If no secret was agreed (a script started after page code, which Chrome does not do), the 300 ms rule applies and the page script reports a miss on the public name, which the bridge accepts only while it has no secret.

**Page to extension messages** are JSON text of at most 4 KB, a plain object with exactly the allowed keys and no `__proto__` key; anything else is ignored without an error. Keys are read as own properties only. Mocks toward the page have no added limit.

**Worker messages (`apps/extension/shared/messages.ts`).** Ignored unless the sender is this extension, the type is known and the shape is exact. A content script (its sender address is the web page) may send only `missed` and `tick`; `restart` is accepted only from the extension's own pages, so a content script cannot restart counters, and there is no store action over messages. Tab and frame come from the sender only. A `tick` is answered only when the mock is in the active page copy, uses `count: tab` and would be sent to the sender's site; otherwise it is refused and the 1 s rule applies. The bridge sends at most one `missed` per page load, so a page cannot flood the worker, and a miss only changes the badge of the sender's own tab.

**Mocks sent per frame.** The bridge leaves out a mock whose page URL condition (`exact`, `wildcard` or `param`) names an origin that cannot be this frame's. When unsure (`contains`, `regex`, path only, a `*` in the origin) the mock is sent. The order is kept and answers are the same as without the filter (`forOrigin`, tested against the matcher). The worker applies the same filter to `tick`.

**What the page can see.** The active mocks meant for its site (their names, conditions and bodies), including a mock without a page URL condition, which goes to every allowed site; a hostile page can read them by replacing `JSON.parse`. Not seen: mocks left out for its origin, mocks that are off, scenes, stored data, tab ids, other allowed sites.

**What the page can fake.** Its own `fetch` and XHR (it can bypass or break its own mocks), its own counters, and its own `!` (once). Forged events with old, guessed or wrong-secret names, or a second handshake, change nothing (no mocks sent again, no counter, no badge, `stubstage:data` and `stubstage:live` unchanged).

**What the page can never reach.** `storage.local` and `storage.session`, the worker, other tabs and frames, and other sites' mocks (it can still see the mocks sent to it, above).

**Keys must never be where the bridge can read.** The bridge reads all of `storage.local` (`stubstage:live` is the one key it uses, but the extension API does not limit it), so a hacked browser process could read everything there. That is accepted for mocks. Keys, when built, must live where content scripts cannot read (`storage.session` or the background only) and must never be put into the page copy.

**Limits.** 4 KB per page message; 1 `missed` per load toward the worker; 1,000 counters per tab; hash of 11 characters per counter value; 400 ms per counter storage step and per page-copy read in the worker; 1 s page wait for a counter (gh-7-11); `page.js` 200,000 bytes and `bridge.js` 15,000 bytes.

## How fetch plays a mock

The request is described at the time of the call (method, address, headers, signal, and the body when some mock has a body condition; buffers and `URLSearchParams` are copied then, so later changes by the page do not matter). The first mock whose other conditions hold is chosen, and a body is read (from a copy, once) only then. The cue's delay runs, then the cue: a response (built from the cue, its body read through a stream that fails when the page aborts), a fault, or the real server. `request` changes build a changed copy of the request (method, credentials, headers other than the content type, and abort are kept); `response` changes rebuild the real response (`url`, `redirected` and other headers are kept). A request that matches nothing is passed on with the page's own arguments, untouched: a `ReadableStream` body is never read.

## How XHR plays a mock

`window.XMLHttpRequest` is replaced by a subclass, so `instanceof`, the constants, subclassing and the property and listener handlers keep working. `open`, headers, `responseType`, `timeout` and `withCredentials` go to the real object. At `send()` the same engine decides (same gate, matcher and counters as fetch). A request that matches nothing is handed to the real object (its own `send`), with the same headers, body, credentials and events; only the first `loadstart` is ours, and the real one is hidden. A request a mock answers is played by the subclass itself: `readyState`, `status`, `statusText`, `response*` and the header getters are ours from `send()` until the next `open()`, and the events come in the order of the standard (`loadstart`, upload events, `readystatechange`, `progress`, `load`, `loadend`; abort, timeout and error end it the same way). The page's `timeout` runs from `send()`, also while we wait for the mocks or for a delay; a real request that follows gets the time that is left. An answer that changes a real response (`response` changes, or `cut-body` without a body) is read through a hidden real XHR and then played. `statusText` comes from a small table of standard reason phrases.

**Sync XHR cannot wait.** Before the mocks arrived, it goes to the real server at once and the `!` shows (there is no 300 ms wait). After they arrived, a mock that would have to wait is skipped and the next one is tried, with no `!` and without using up a cue: a mock whose next cue has a delay or is a `timeout` fault, one with a body condition when the body is a `Blob` (it cannot be read at once), and one that uses `count: tab`. A sync XHR counts the call of the mock it uses at once, with the cue it picked. If none is left the request goes to the real server. `network-error`, `block` and `cut-body` make `send()` throw a `NetworkError`.

## Why scripts are registered ahead

A script injected after a page starts (`executeScript` on tab updates) runs too late: the page's first script may already have sent its request. So both scripts are registered with `scripting.registerContentScripts`, `runAt: document_start` and `persistAcrossSessions: true`. Chrome then injects them as the document is created, with no round trip to our background. Nothing is listed in `content_scripts` and there are no `host_permissions`; sites are optional permissions, and `apps/extension/shared/register.ts` makes the registration match the allowed sites (both scripts removed when none are left).

## The 300 ms rule

Rules reach the page script a moment after it starts. Until then every `fetch` waits. It goes on when the rules arrive, or 300 ms after the page start, whichever is first. The request is copied when it is sent, so changes the page makes while it waits do not change it. A waiting request that is aborted rejects with `AbortError` at once and uses up no step. If the 300 ms pass first, the request goes to the real server and the bridge tells the background, which sets a red `!` with hover text on that tab. A page must still work when our rules are late, and the miss must be visible. A reload that gets rules in time clears the `!`.

## Known limits

- Only `fetch` and `XMLHttpRequest`. Not streams, workers, WebSocket or the HTML page itself.
- Mocked responses do not imitate `type`, CORS checks or cookies (`Set-Cookie` has no effect). Browsers may slow timers in hidden tabs, so delays can run longer there.
- Pages open before access was granted are not covered until reloaded.
- Frames without a normal web address (such as `about:blank`) are not covered.
- A hostile page can still see the mocks sent to it and break its own mocks (see "Page and extension kept apart").
- Chrome 116 or newer (`sidePanel.open()`).
- The browser test uses an unpacked extension. Chrome drops persisted registrations whenever an unpacked extension is loaded, so the test cannot prove that the saved registration alone serves the first page after a restart (AC-13). That strict proof is deferred to issue 44 (an installed unlisted build).
- The browser test build allows two sites (`http://127.0.0.1/*` and `http://two.localhost/*`) because tests cannot answer Chrome's permission question; the grant flow is tested with a fake API and a manual check (issue 5).

## Test build

Size limits (tests in `e2e/no-eval.spec.ts`, run by `pnpm test:e2e`, which builds both modes): `page.js` at most 200,000 bytes (about 150,000 of it is the regex library), `bridge.js` at most 15,000 bytes; the no-eval scan covers the production and the test build.

The test build (`--mode e2e`) adds a `testbed.html` page that exposes the store, so browser tests can act as two panels, storage fault switches in the bridge, start marks (`performance.mark`) and the secret as a mark name in the scripts, and a log of worker messages. These let tests prove the start order and that no secret reaches the worker. Other builds contain neither. Every browser test seeds its own mocks into storage.

## Measured result

- Date: 2026-12-03
- Chrome: Google Chrome for Testing 156.0.8078.4 (Playwright 1.64.1 Chromium)
- Result: 101 of 101 loads (the first load and 100 reloads) got step 1 then step 2, with 0 requests reaching the server and no `!` (`pnpm test:e2e`, run locally, no retries). The pass count out of 100 reloads is 100/100.
