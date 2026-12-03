# Architecture

Stubstage answers a page's `fetch` calls with mocks. The hard part: the very first request a page makes must already get the mock, even though the extension runs in another process and loads its rules asynchronously.

## The four parts

1. **Page script** (`apps/extension/entrypoints/page.content.ts`, `MAIN` world, `document_start`). Replaces `window.fetch` before any page script runs. Holds the mock logic from `packages/core` (`installFetch`). It sees only the page, not extension APIs.
2. **Bridge** (`bridge.content.ts`, `ISOLATED` world, `document_start`). Reads the rules from `chrome.storage` and sends them to the page script as a DOM event. Reports a miss back to the background. Only rules cross; no secrets (`packages/core/src/bridge.ts`).
3. **Background** (`background.ts`, service worker). Writes the proof rule on install, keeps the script registration in line with the allowed sites, and shows the `!` on a tab's toolbar icon when a request was missed.
4. **Rules** (`packages/core`). Pure TypeScript with no extension APIs: matching, cue order (step 1, step 2, stay on the last), the fetch replacement, and message checking.

## Why scripts are registered ahead

A script injected after a page starts (`executeScript` on tab updates) runs too late: the page's first script may already have sent its request. So both scripts are registered with `scripting.registerContentScripts`, `runAt: document_start` and `persistAcrossSessions: true`. Chrome then injects them as the document is created, with no round trip to our background. Nothing is listed in `content_scripts` and there are no `host_permissions`; sites are optional permissions, and `apps/extension/shared/register.ts` makes the registration match the allowed sites (both scripts removed when none are left).

## The 300 ms rule

Rules reach the page script a moment after it starts. Until then every `fetch` waits. It goes on when the rules arrive, or 300 ms after the page start, whichever is first. The request is copied when it is sent, so changes the page makes while it waits do not change it. A waiting request that is aborted rejects with `AbortError` at once and uses up no step. If the 300 ms pass first, the request goes to the real server and the bridge tells the background, which sets a red `!` with hover text on that tab. A page must still work when our rules are late, and the miss must be visible. A reload that gets rules in time clears the `!`.

## Known limits

- Only `fetch`. Not XMLHttpRequest, streams, workers, WebSocket or the HTML page itself.
- Pages open before access was granted are not covered until reloaded.
- Frames without a normal web address (such as `about:blank`) are not covered.
- The page can see and fake the page messages; protection against hostile pages is not built yet (issue 17).
- Chrome 116 or newer (`sidePanel.open()`).
- The browser test uses an unpacked extension. Chrome drops persisted registrations whenever an unpacked extension is loaded, so the test cannot prove that the saved registration alone serves the first page after a restart (AC-13). That strict proof is deferred to issue 44 (an installed unlisted build).
- The browser test build allows one site (`http://127.0.0.1/*`) because tests cannot answer Chrome's permission question. The real grant flow comes with issue 5.

## Measured result

- Date: 2026-12-03
- Chrome: Google Chrome for Testing 156.0.8078.4 (Playwright 1.64.1 Chromium)
- Result: 101 of 101 loads (the first load and 100 reloads) got step 1 then step 2, with 0 requests reaching the server and no `!` (`pnpm test:e2e`, run locally, no retries). The pass count out of 100 reloads is 100/100.
