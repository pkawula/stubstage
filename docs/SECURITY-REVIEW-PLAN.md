# Security review plan (#43)

Brief for one Fable 5.2 run. Read-only on code; output is a findings report, not fixes.

## Inputs
- Repo at the commit under review (after #42 lands).
- `apps/extension` (WXT, MV3), `packages/core`, `apps/website` (privacy page, playground), `.github/workflows`.
- Privacy claims: `apps/website/src/pages/privacy.astro`, store listing text (#44), README.

## Threat model (say what we protect)
- **Assets**: user's mocks (may contain tokens, PII from recorded traffic), AI keys / OpenRouter token, request log, allowed-site list.
- **Attackers**: malicious web page on an allowed or non-allowed site; malicious imported file (mock JSON, HAR, OpenAPI, AsyncAPI); compromised dependency; another extension; local model / AI provider returning hostile output; lab origin abusing `externally_connectable`.
- **Out of scope**: attacker with local OS access; Chrome itself.

## Checklist

### 1. Permissions and manifest
- Every permission in `shared/manifest.ts` used? Find call sites per permission; flag unused (`activeTab`, `scripting`, `offscreen`…).
- `host_permissions` never in prod build (only `mode === 'e2e'`). Verify built `manifest.json` of prod zip.
- `optional_host_permissions` `http://*/*`: requested only per site, by user gesture.
- `externally_connectable` / `LAB_ORIGINS`: what messages are accepted, are they validated, can a lab page read mocks/keys or change state?
- `key` in manifest: fine for ID pinning; confirm no private key in repo.
- CSP `extension_pages`: no `unsafe-eval`, no remote script; check `EXTENSION_PAGES_CSP` value and why it exists.

### 2. Page ↔ extension boundary (highest risk)
- Main-world injected script (fetch/XHR/WebSocket/EventSource patching) and its bridge to content script: `postMessage` origin + source checks, message schema validation, nonce/secret per page.
- Can a page forge "mock hit" / log entries, read other tabs' mocks, or trigger rule changes via the bridge?
- Can a page detect Stubstage or fingerprint the user beyond the lab ping (#68)?
- Does mocking run on non-allowed sites? Test the allow-list gate in content script and DNR rules.
- Prototype pollution / patched globals: page overriding `Response`, `JSON`, `Object.defineProperty` before injection.

### 3. Untrusted input parsing
- Importers: mock JSON (`@stubstage/core` loader), HAR, OpenAPI 3.x, AsyncAPI. Look for: prototype pollution (`__proto__` keys), ReDoS in matchers/regex from files, huge files (memory), `$ref` loops/remote `$ref` fetches.
- Rule matchers using user regex on every request: catastrophic backtracking.
- Templating / sample-data generation: any `eval`, `new Function`, dynamic import.

### 4. Rendering / XSS in extension pages
- Side panel, popup, options: `dangerouslySetInnerHTML`, `innerHTML`, markdown renderers, `href` from data (`javascript:` URLs), response-body previews (HTML/SVG bodies rendered?).
- AI output shown in UI: treated as text only.

### 5. Secrets and key handling
- Where AI keys / OpenRouter token are stored (`storage.local` vs `sync`), never in `sync`, never in exports, never in logs, never sent to non-provider hosts.
- OpenRouter OAuth (PKCE) via `identity`: state/verifier checks, redirect URI.
- Local model endpoint: user-set URL; can it be pointed at internal hosts to exfiltrate? (SSRF-like from extension.)
- Export/share mocks: header values redacted by default; check `Authorization`, `Cookie`, `Set-Cookie`, custom `x-*-token`.

### 6. Network rules
- DNR redirect/header rules: scoped to allowed sites only; can a rule from an imported file redirect to an attacker host or strip security headers (CSP, CORS) on a site the user did not intend?
- Rules cleaned up when a site is removed / extension disabled.

### 7. Privacy claims ↔ code
- For each sentence on the privacy page: link to code or test that proves it, or mark "unproven". Specifically "collects nothing", "keys stay on computer", "no server".
- Grep for any outbound `fetch` from extension code; list every host contacted and why.

### 8. Supply chain and CI
- `pnpm audit` / known CVEs in prod deps; unpinned deps in extension bundle.
- Bundle contents: no source maps with secrets, no dev deps shipped.
- GitHub workflows: `pull_request_target`, untrusted input in `run:`, token permissions, third-party actions pinned by SHA.
- Secrets in git history (`git log -p` scan for keys).

### 9. Website / playground
- Playground executes user mocks? Sandboxed iframe, CSP headers on stubstage.com, no third-party trackers (matches privacy page).

## Output format
`docs/security-review-<date>.md` with:
- Table: id, severity (critical/high/medium/low/info), area, file:line, issue, exploit scenario, fix suggestion.
- Privacy-claims table: claim → proof (code/test link) or "unproven".
- Unused-permissions list.
- No fixes in the same run; each high+ finding becomes its own issue in milestone 6.

## Run rules
- Read-only. May run `pnpm build`, `pnpm audit`, unit tests; no network except package registry.
- Every finding needs a file:line and a concrete exploit path; mark speculative ones "unverified".
- Second pass (Opus, cheap) verifies each high/critical finding before issues are filed.
