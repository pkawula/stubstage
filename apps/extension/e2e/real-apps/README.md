# Real test apps + local Conduit API

Harness for testing Stubstage on real Vue, Angular, React and plain JS apps, offline, against one deterministic local API.
Not part of `pnpm test:e2e`. No tests for these scripts.

```sh
node apps/extension/e2e/real-apps/prepare.mjs [vue|angular|react|plain]   # fetch + build into apps/extension/.cache/real-apps/<name>/<sha>; cached runs do nothing
node apps/extension/e2e/real-apps/serve.mjs <vue|angular|react|plain>     # http://127.0.0.1:<random port>, app + /api; Ctrl-C to stop
```

From TS: `const s = await start('vue')` -> `{ url, journal(), reset(), close() }` (types in `serve.d.mts`).

- Seeded login: `jake@example.com` / `jakejake` (also `anna@example.com` / `annaanna`).
- API: `api.mjs`, in memory. `GET /__journal`, `POST /__reset` (restores seed). `/api/live` is Server-Sent Events (one notice on connect, a "new article" notice every 3 s).
- Pins and patches are in `apps.lock.json` (full SHAs; installs use `--ignore-scripts`, no exceptions).
  - vue: build env `VITE_API_URL=/api`; CDN `<link>`s stripped from `index.html`.
  - angular: `api.interceptor.ts` base URL patched to `/api`; CDN `<link>`s stripped. Needs the `realworld` submodule (fetched).
  - react: `src/config/settings.ts` base URL patched to `/api/`; CDN `<link>`s stripped (unstyled). Hash routing (`/#/article/<slug>`).
  - vue and angular ship a `bun.lock` (new format), so installs run `npx bun@1.3.5` to honour it; needs network at prepare time only.
- React decision: built from the pinned fork (CRA 4) on Node 24. Needs `NODE_OPTIONS=--openssl-legacy-provider`, `SKIP_PREFLIGHT_CHECK=true` (the pnpm workspace root has a newer eslint) and `TSC_COMPILE_ON_ERROR=true` (a `@types/react` JSX error in `HashRouter`; build output is fine). No fallback app needed.
- plain: `plain/`, no build. List via `fetch`, article via `XMLHttpRequest`, login via `fetch` POST, live banner via `EventSource`.
- plain: also fetches `/api/tags` into an `#tags` list ("Tags unavailable" on an error), used by the sequence and redirect flows of `test:real-apps`.
- `pnpm -C apps/extension test:real-apps` (`TARGET=chromium|brave|edge|chrome-store`) runs the main flows on these apps; results in `apps/extension/test-results/real-apps/<target>.{json,md}`.

## Prepare apps

`node apps/extension/e2e/real-apps/prepare.mjs` (see above). Needs network once; cached after.

## Run flows per target

`TARGET=chromium|brave|edge|chrome-store pnpm -C apps/extension test:real-apps`. Brave and Edge need the apps in `/Applications` (`BRAVE_PATH`, `EDGE_PATH` override). `chrome-store` needs the store profile below.

## Speed check

`TARGET=<target> pnpm -C apps/extension speed:real-apps`: builds, prepares apps, then compares app-ready time of each app with and without the extension (site allowed, no mocks). Fails when the median is more than 5.0% slower.

- Env: `SPEED_N` (measured loads per arm per app, 30), `SPEED_WARMUP` (unrecorded loads per arm, 3), `SPEED_FAIL_PCT` (threshold, 5; `-100` forces FAIL), `SPEED_APPS` (e.g. `vue,plain`).
- Exit codes: 0 = all apps within threshold, 1 = at least one over, 2 = could not measure (extension not loaded, site not allowed, app list not shown in 30 s, profile in use). One-line reason on stderr, no files written.
- Method: each load is a new page with the cache disabled; arms alternate A/B/A/B (`chrome-store`: blocks of 5 with a relaunch, one profile cannot be open twice). app-ready = ms from navigation start until the first seeded title is visible.
- Unpacked targets use the e2e build (auto-allows `127.0.0.1`, test-only hooks), so their numbers include those hooks. `chrome-store` is the true store-build measurement.
- Noise: when the 1-min load average is above 0.7 x cores (before and after each app) it prints `WARNING: machine busy (load x / y cores); results may be noisy` and marks the app `noisy`. The verdict and exit code stay. Rerun when idle before trusting a number.

### Stability record

Target: chromium, back-to-back pairs, app-ready diff % (react / vue / angular / plain). Goal was < 2 pp between runs with no `noisy`; not met.

- N=100: run 1 23.1 / 16.9 / 13.6 / 90.4 (all noisy); run 2 22.7 / 14.7 / 17.5 / 92.8 (react, vue noisy; angular, plain not). Largest gap 3.9 pp (angular).
- N=30: run 1 40.2 / 33.1 / 31.9 / 130.9 (angular, plain noisy); run 2 30.4 / 18.0 / 25.3 / 121.5 (all noisy).
- Why: shared, busy machine (1-min load 7 to 12 on 12 cores) while other sessions ran. Method kept; rerun on an idle machine pending. Treat any `noisy` number as indicative only.

## Reading results

`apps/extension/test-results/real-apps/speed-<target>.{json,md}`: target, browser, extension name + version, N, warm-ups, threshold, machine load, per-app stats and verdict (JSON also has every sample). Columns: median and p90 app-ready (without / with), % diff of medians (decides the verdict), median `loadEventEnd` (without / with) and % diff (reported only), `noisy`. Flow results are `<target>.{json,md}` in the same folder.

## Store profile setup

`chrome-store` runs on a dedicated profile (`~/Library/Application Support/stubstage-test-chrome`, or `STUBSTAGE_CHROME_PROFILE`; never your real Chrome profile).

1. Start Chrome once on that profile (`--user-data-dir=<dir>`), install Stubstage from the Chrome Web Store.
2. In the extension's details, allow site access for `http://127.0.0.1`.
3. Close that Chrome completely (the runs refuse a profile that is in use).

Mock-keychain gotcha: Playwright's `--use-mock-keychain` and `--password-store=basic` make Chrome drop the store extension, hence `STORE_IGNORE_ARGS` in `targets.ts`.
