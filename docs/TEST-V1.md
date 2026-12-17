# v1 test on real apps (issue 42)

Final pass, 2026-12-16, on `batch/6-ready-for-v1` at `61b4e49` (extension 0.0.3, all of milestone 6 merged).
Harness: `apps/extension/e2e/real-apps/README.md`.

## Result

- **No known data loss or page-breaking bug.** One page-breaking bug was found by the manual lab cases and fixed: #147 (a mocked WebSocket dropped a message sent in `onopen`), merged in #148. Nothing else found on any target.
- **Speed: PASS on the store build.** A site with no mocks loads within 5% (worst: plain, +4.3%). The machine was busy during the run, so the numbers are indicative (see Speed).

## What ran

| Check | Target | Result |
|---|---|---|
| `pnpm test:e2e` (full suite, includes lab cases) | Chromium, e2e build | 497 pass, 1 fail (flaky, see below), 13 skip |
| `test:real-apps` | Chromium (unpacked, e2e build) | 28 pass, 1 fail, 3 skip; lab 55 pass |
| `test:real-apps` | Brave (unpacked, e2e build) | 28 pass, 1 fail, 3 skip; lab 55 pass |
| `test:real-apps` | Edge (unpacked, e2e build) | 28 pass, 1 fail, 3 skip; lab 55 pass |
| `test:real-apps` | Chrome 159, store build 0.0.3 | 28 pass, 1 fail, 3 skip; lab skipped (needs the e2e build) |
| `speed:real-apps` | Chrome 159, store build 0.0.3 | PASS, all 4 apps |
| `speed:real-apps` | Chromium, e2e build | FAIL (reference only, see Speed) |

Lab: stubstage-lab `79aed18` (v0.0.2), 68 cases: 55 automatic (pass on Chromium, Brave, Edge), 13 manual (see Manual lab cases).

## Matrix (same on all 4 targets)

| app | 1 no mocks | 2 mock list | 3 sequence | 4 delay | 5 request + response | 6 event stream | 7 redirect | 8 site off |
|---|---|---|---|---|---|---|---|---|
| react | pass | pass | FAIL | pass | pass | skip | pass* | pass |
| vue | pass | pass | pass | pass | pass | skip | pass* | pass |
| angular | pass | pass | pass | pass | pass | skip | pass* | pass |
| plain | pass | pass | pass | pass | pass* | pass | pass* | pass |

- **react / 3 sequence: FAIL, caused by the app.** The React app throws on an unhandled 500 even without the extension. Known since the baseline in #135.
- **6 event stream: skip** on react, vue and angular. Only the plain app uses an event stream.
- **7 redirect (pass\*)**: the tests use full URLs. A redirect with only a path makes no rule until the user confirms the origin. Decision (2026-12-16): keep it that way.
- **plain / 5 (pass\*)**: only the request half runs; the app never calls `GET /api/user`.

## Flaky test

`e2e/asyncapi.spec.ts:259` (AC-11, reader error alert) failed once: `page.goto` got an error from the local test server. The whole file then passed 5 times in a row (`--repeat-each=5`, 50/50). Not an extension bug.

## Manual lab cases

The 13 cases the lab marks manual, run with a one-off Playwright script (not in the repo) on the e2e build in Chromium, lab served by `wrangler dev` on port 4321.

Final run, 2026-12-16: batch at `637a2c0` (with #148), lab `main` at `ad81fb1` (with stubstage-lab#50). **12 pass; redirect-other-site passes for the extension, its host check fails for a lab reason.**

| case | result | how |
|---|---|---|
| headers/redirect | pass | lab on port 4321 |
| streams/chat-binary | pass | Run (failed before #148) |
| streams/chat-close-code | pass | Run (failed before #148) |
| streams/chat-scripted-reply | pass | Run (failed before #148) |
| streams/chat-real-plus-mock | pass | Run |
| streams/chat-socketio | pass | Run |
| streams/order-status-events | pass | Run |
| streams/order-status-reconnect | pass | Run |
| streams/order-status-retry-close | pass | Run (lab case fixed in stubstage-lab#50) |
| sequences/count-tab | pass | Run, then Run again in the second tab the page opens |
| sequences/edit-restarts-counters | pass | Run pass, Run fail, rename the mock in the panel (opened as a tab), Run pass |
| limits/hidden-tab-timers | pass\* | hidden state simulated on the page (Playwright keeps pages visible); real timer slowing not measured |
| headers/redirect-other-site | pass\* (extension) | the browser gets `200` from `http://two.localhost:4321/api/cors/simple`. The lab's `$.host` check still reads `lab.stubstage.com`: stubstage-lab#50 fixed the host for `pnpm dev` only, and `wrangler dev` (the e2e harness) rewrites the host |

First run (before #148, lab `79aed18`): 10 pass, 3 fail (#147).

## Speed

Store build, Chrome 159, N=30 per arm, 3 warm-ups, threshold 5%. App-ready median in ms:

| app | without | with | diff | verdict |
|---|---|---|---|---|
| react | 35.3 | 34.6 | −2.0% | PASS |
| vue | 41.6 | 41.6 | 0% | PASS |
| angular | 58.9 | 57.5 | −2.5% | PASS |
| plain | 25.4 | 26.5 | +4.3% | PASS |

- All 4 apps were marked `noisy`: 1-min load 4 to 13 on 12 cores while other work ran. Plain is close to the limit; rerun on an idle machine before release to confirm.
- The Chromium e2e-build run (react +22.6%, vue +10.5%, angular +16.2%, plain +90.4%) is not a verdict. That build carries test-only hooks and overstates the cost, as found in #137.

## Not covered

- Firefox (out of scope for v1).
- Lab suite on the store build (needs the e2e build's test hooks); it ran on Chromium, Brave and Edge.
- A real hidden tab (timer slowing) and the real side panel: worth one look by a person.

## Store profile update (how)

The test profile only gets the published store version, not a draft. To update it, launch the profile with Playwright and also leave out `--disable-background-networking` and `--disable-component-update` (otherwise Chrome never fetches the update), open `chrome://extensions`, call `chrome.developerPrivate.autoUpdate()` and wait about a minute.
