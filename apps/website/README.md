# @stubstage/website

stubstage.com: an Astro static site on Cloudflare Workers static assets. No cookies, no browser storage. The only Worker code is one Worker route: /install (counts "Add to Chrome" clicks, then redirects). Everything else is served as static files.

## Commands

From the repo root (or `pnpm --filter @stubstage/website <script>`):

- `pnpm build:website` builds to `apps/website/dist/client` (prerendered HTML) and writes the Worker config to `apps/website/dist/server/wrangler.json` (the Astro adapter; `.wrangler/deploy/config.json` points `wrangler deploy` at it).
- `pnpm --filter @stubstage/website dev` runs `astro dev` on port 4322.
- `node apps/website/scripts/check-dist.mjs` checks the build (own fonts, no third-party hosts, shared head tags, Worker config, sitemap, robots).
- `pnpm --filter @stubstage/website smoke` serves the build with `wrangler dev` on a free port, checks every page, `/install` (302, no cookie, nothing counted on a non-`stubstage.com` host), `/does-not-exist` (404 page) and stops it.
- `pnpm typecheck` runs `astro check`; `pnpm test` runs the unit tests.

`/install` is the one Worker route (`src/pages/install.ts`, logic in `src/lib/install.ts`). `wrangler.jsonc` runs the Worker first for `/install` only (`run_worker_first`), so every other path is served by static assets as before. It writes one Analytics Engine data point (binding `INSTALLS`, dataset `stubstage_installs`): the time and where the click came from (a path of this site, another site's host, or `direct`). It never stores the IP address, browser details, a cookie or the query string. Only requests to host `stubstage.com` are counted (not previews or localhost). `INSTALL_TARGET` in `wrangler.jsonc` is where it redirects: `/` until the store listing exists, then the listing URL (`https://chromewebstore.google.com/detail/...`; anything else is ignored and goes to `/`). `public/_redirects` has no rules.

Visit counts come from Cloudflare Web Analytics, which Cloudflare adds at the edge (step 8). No script or token is in this repo.

## Going live: steps for Piotr (Cloudflare dashboard)

Nothing here is done by code or CI. Do the steps in order.

1. **Enable Analytics Engine first, then create the Worker from Git (Workers Builds).** Before the first deploy: Workers & Pages > Analytics Engine > enable it (free plan is enough); the deploy needs it for the `INSTALLS` binding (dataset `stubstage_installs`, created by the first deploy). Then Workers & Pages > Create > Import a repository > `pkawula/stubstage`. Set:
   - Project name: `stubstage-website` (must match `name` in `apps/website/wrangler.jsonc`).
   - Root directory: `/`
   - Build command: `pnpm install --frozen-lockfile && pnpm --filter @stubstage/website build`
   - Deploy command: `cd apps/website && npx wrangler deploy`
   - Non-production branch deploy command: `cd apps/website && npx wrangler versions upload`
   - Production branch: `main`
   - Builds for non-production branches: on. Pull request comments: on.

   You should see: a Worker `stubstage-website` in the Workers list with a Git connection to `pkawula/stubstage`, and a first build running or finished. Do not merge anything to `main` yet if you do not want stubstage.com to switch.
2. **Free stubstage.com from what serves `coming-soon/` today.** Check the Cloudflare dashboard, then the Pages list and the Workers list, for a project that has `stubstage.com` as a custom domain (or a route). Remove `stubstage.com` from that project's domains. Change nothing else on it. If nothing is found, write that in the PR and skip this step.

   You should see: the old project no longer lists `stubstage.com`, and DNS for the apex has no leftover record that points to it.
3. **Deploy `main`.** After the M5 batch merges to `main`, Workers Builds deploys it. `wrangler.jsonc` attaches the custom domain `stubstage.com` (`routes` with `custom_domain: true`). Cloudflare creates the DNS record and certificate.

   You should see: in the Worker > Settings > Domains & Routes, `stubstage.com` as a Custom domain; `https://stubstage.com` loads over HTTPS with a valid certificate.
4. **www redirect (no Worker code).**
   - DNS > Records > Add: type `AAAA`, name `www`, content `100::`, Proxy status: Proxied.
   - Rules > Redirect Rules > Create rule (Single Redirect): When incoming requests match, Hostname equals `www.stubstage.com`. Then: Dynamic, expression `concat("https://stubstage.com", http.request.uri.path)`, status code 301, Preserve query string: on.

   You should see: the `www` record with an orange cloud, and the rule listed and enabled.
5. **SSL/TLS.** SSL/TLS > Edge Certificates: Always Use HTTPS = On; Minimum TLS Version = TLS 1.2.

   You should see: both settings saved with those values.
6. **No cookies.** Make sure Security > Bot Fight Mode is off and no other zone feature that sets cookies or injects scripts is on (keep Rocket Loader off, and any similar add-ons). Cloudflare Web Analytics is the one exception and is turned on in step 8, not now.

   You should see: all of them off. The site must send no `Set-Cookie` (checked in step 7).
7. **Checks.** Run, and compare with the expected result:
   - `curl -sI "https://www.stubstage.com/x?y=1"` gives `301` and `location: https://stubstage.com/x?y=1`.
   - `curl -sI http://stubstage.com` gives a redirect (301 or 308) to `https://stubstage.com/`.
   - `curl -sI https://stubstage.com` gives `200` and no `set-cookie` header.
   - `curl -sI https://stubstage.com/nope` gives `404`.
   - `curl -sI https://stubstage.com/install` gives `302`, `location: /` (until the store listing exists), `cache-control: no-store` and no `set-cookie` header.
   - Open a pull request: the Workers Builds comment shows a `*.workers.dev` preview URL that serves the site, and `stubstage.com` is unchanged.
8. **Web Analytics (only after the privacy text is live).** First open `https://stubstage.com/privacy`. Only when section 3 "The website" shows the new text (it names Cloudflare Web Analytics and `/install`), go on. Turn on Web Analytics for the site: Analytics & Logs > Web Analytics > Add a site, hostname `stubstage.com`, setup: Automatic ("Enable"). Do not copy any script into the repo.

   You should see: `stubstage.com` listed in Web Analytics. After a page view of `https://stubstage.com/`, its HTML source contains a `cloudflareinsights.com` beacon script, and the visit shows in Web Analytics within a few minutes. In your browser's DevTools > Application, Cookies, Local storage and Session storage for `stubstage.com` are empty. If the beacon is missing, stop and tell the maintainers; never add a script by hand.
9. **Count "Add to Chrome" clicks (Analytics Engine).** Analytics Engine was enabled in step 1; the first deploy created the dataset `stubstage_installs` (binding `INSTALLS`). To read the counts, make an API token in the dashboard (My Profile > API Tokens, permission Account > Account Analytics > Read) and keep it to yourself: it is your token, never put it in this repo, a PR or CI. Then run the query (replace `ACCOUNT_ID` and `TOKEN`):

   ```sh
   curl -s "https://api.cloudflare.com/client/v4/accounts/ACCOUNT_ID/analytics_engine/sql" \
     -H "Authorization: Bearer TOKEN" \
     --data "SELECT toDate(timestamp) AS day, blob1 AS clicked_from, SUM(_sample_interval) AS clicks FROM stubstage_installs GROUP BY day, clicked_from ORDER BY day DESC, clicks DESC"
   ```

   You should see: after clicking "Add to Chrome" on `https://stubstage.com/compare/mokku`, a row with `clicked_from` = `/compare/mokku` within 5 minutes. Clicks from other sites show only the host (for example `github.com`), clicks with no referrer show `direct`.

## Release day

Set "Last updated" in `src/pages/privacy.astro` (and `coming-soon/privacy.html`) to the ship date.

`coming-soon/privacy.html` describes the new site (Web Analytics, `/install`). Do not upload it to the old coming-soon host: the live host stays as is until the new site replaces it.

When the Chrome Web Store listing exists: set `INSTALL_TARGET` in `wrangler.jsonc` to the listing URL (`https://chromewebstore.google.com/detail/...`), update the check in `src/site.test.ts` ("INSTALL_TARGET is "/" until the store listing exists") in the same PR, open the PR and deploy. Then `curl -sI https://stubstage.com/install` gives `location:` with that URL.

When the repo goes public, flip these together:

- [ ] `OPEN_SOURCE = true` in `src/lib/site.ts` (footer licence note and Source code link).
- [ ] The "Open source" row in `src/content/compare/*.yaml`: change Stubstage's "Not yet" to the real licence and the `edge`.
- [ ] `src/content/docs/where-keys-are-kept.mdx`: add "Open code," back to the last sentence of "What this cannot protect against".
- [ ] `src/pages/privacy.astro` section 4 (and `coming-soon/privacy.html`, kept word for word) says "open an issue on GitHub" while the repo is private: when the repo goes public it is true; until then, if the repo stays private past launch, reword both together.
- [ ] Add the licence to the repo `README.md` and a `LICENSE` file.

## Previews

Every pull request build runs `wrangler versions upload`; `preview_urls: true` gives it a `*.workers.dev` URL. Production changes only when `main` deploys.
