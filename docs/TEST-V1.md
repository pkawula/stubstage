# v1 test on real apps (issue 42)

Final pass, 2026-12-16, on `batch/6-ready-for-v1` at `61b4e49` (extension 0.0.3, all of milestone 6 merged).
Harness: `apps/extension/e2e/real-apps/README.md`.

## Result

- **No known data loss or page-breaking bug.** No extension bug found on any target. Nothing filed.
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

Lab: stubstage-lab `79aed18` (v0.0.2), 68 cases, 13 of them manual.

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
- The 13 manual lab cases.

## Store profile update (how)

The test profile only gets the published store version, not a draft. To update it, launch the profile with Playwright and also leave out `--disable-background-networking` and `--disable-component-update` (otherwise Chrome never fetches the update), open `chrome://extensions`, call `chrome.developerPrivate.autoUpdate()` and wait about a minute.
