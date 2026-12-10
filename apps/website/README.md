# @stubstage/website

stubstage.com: an Astro static site on Cloudflare Workers static assets. No client JS, no cookies, no Worker code.

## Commands

From the repo root (or `pnpm --filter @stubstage/website <script>`):

- `pnpm build:website` builds to `apps/website/dist/client` (prerendered HTML) and writes the Worker config next to it.
- `pnpm --filter @stubstage/website dev` runs `astro dev` on port 4322.
- `node apps/website/scripts/check-dist.mjs` checks the build (own fonts, no third-party hosts, shared head tags, Worker config, sitemap, robots).
- `pnpm --filter @stubstage/website smoke` serves the build with `wrangler dev` on a free port, checks `/`, `/privacy`, `/install`, `/does-not-exist` (status, 404 page, redirect, no cookies), and stops it.
- `pnpm typecheck` runs `astro check`; `pnpm test` runs the unit tests.

Redirects live in `public/_redirects` (one place). `/install` goes to `/` until #41 gives a store listing.

## Going live: steps for Piotr (Cloudflare dashboard)

Nothing here is done by code or CI. Do the steps in order.

1. **Create the Worker from Git (Workers Builds).** Workers & Pages > Create > Import a repository > `pkawula/stubstage`. Set:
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
6. **No cookies.** Make sure Security > Bot Fight Mode is off, Web Analytics auto-injection (Analytics & Logs > Web Analytics, and any "automatic setup" on the site) is off, and no other zone feature that sets cookies is on (keep Rocket Loader off, and any similar add-ons).

   You should see: all of them off. The site must send no `Set-Cookie` (checked in step 7).
7. **Checks.** Run, and compare with the expected result:
   - `curl -sI "https://www.stubstage.com/x?y=1"` gives `301` and `location: https://stubstage.com/x?y=1`.
   - `curl -sI http://stubstage.com` gives a redirect (301 or 308) to `https://stubstage.com/`.
   - `curl -sI https://stubstage.com` gives `200` and no `set-cookie` header.
   - `curl -sI https://stubstage.com/nope` gives `404`.
   - `curl -sI https://stubstage.com/install` gives `302` and `location: /`.
   - Open a pull request: the Workers Builds comment shows a `*.workers.dev` preview URL that serves the site, and `stubstage.com` is unchanged.

## Release day

When the repo goes public, flip these together:

- [ ] `OPEN_SOURCE = true` in `src/lib/site.ts` (footer licence note and Source code link).
- [ ] The "Open source" row in `src/content/compare/*.yaml`: change Stubstage's "Not yet" to the real licence and the `edge`.
- [ ] `src/content/docs/where-keys-are-kept.mdx`: add "Open code," back to the last sentence of "What this cannot protect against".
- [ ] `src/pages/privacy.astro` section 4 (and `coming-soon/privacy.html`, kept word for word) says "open an issue on GitHub" while the repo is private: when the repo goes public it is true; until then, if the repo stays private past launch, reword both together.
- [ ] Add the licence to the repo `README.md` and a `LICENSE` file.

## Previews

Every pull request build runs `wrangler versions upload`; `preview_urls: true` gives it a `*.workers.dev` URL. Production changes only when `main` deploys.
