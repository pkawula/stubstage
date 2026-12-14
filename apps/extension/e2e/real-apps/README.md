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
- plain: also fetches `/api/tags` into an `#tags` list ("Tags unavailable" on an error), used by the sequence and redirect flows of `test:real-apps`.
- `pnpm -C apps/extension test:real-apps` (`TARGET=chromium|brave|edge|chrome-store`) runs the main flows on these apps; results in `apps/extension/test-results/real-apps/<target>.{json,md}`.
