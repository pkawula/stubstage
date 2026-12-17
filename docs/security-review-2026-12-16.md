# Security and privacy review (#43)

- **Date**: 2026-12-16
- **Commit reviewed**: `1525f84` (`batch/6-ready-for-v1`)
- **Plan**: [SECURITY-REVIEW-PLAN.md](SECURITY-REVIEW-PLAN.md)
- **Run**: one Fable 5.2 pass (read-only on code), then an Opus check of the high finding.
- **Scope**: `apps/extension`, `packages/core`, `apps/website`, `.github/workflows`, privacy page and README.

## Result in short

No critical finding. One high finding, and it is about words, not code: the privacy page says nothing leaves the browser and never mentions AI, while v1 ships the AI tab. Two medium findings (a slow-regex hang from a hostile API file; mocks without a page URL are readable by every allowed site). The rest is low or info.

The code paths the plan calls highest risk (page ↔ extension bridge, worker messages, network rules, key storage, importers) held up: no way was found for a page to read storage, keys, the log or other tabs, to change mocks or rules, or to run code in extension pages.

| Severity | Count |
|---|---|
| Critical | 0 |
| High | 1 |
| Medium | 2 |
| Low | 5 |
| Info | 4 |

**Opus check of F-01**: confirmed. The AI tab has no build-mode gate, sends are user-started with a preview, and the policy has no word about them. It rated the finding high as a launch blocker (store rules ask the policy to name data sent to third parties), not as a weakness in the code. Two corrections from it are in the table: the website docs do describe AI and key storage, and the README has a stale "planned" line.

## Threat model used

- **Assets**: the user's mocks (may hold tokens or personal data from recorded traffic), AI keys and the OpenRouter key, the request log, the list of allowed sites.
- **Attackers**: a hostile page on an allowed or not-allowed site; a hostile imported file (mock JSON, HAR, OpenAPI, AsyncAPI); a compromised dependency; another extension; an AI provider or local model returning hostile output; a lab origin using `externally_connectable`.
- **Out of scope**: an attacker with local OS access; Chrome itself.

## Findings

Paths are relative to the repo root. "Unverified" means the exploit path was reasoned from the code, not run.

| Id | Severity | Area | Where | Issue | Exploit scenario | Fix suggestion |
|---|---|---|---|---|---|---|
| F-01 | **High** | Privacy claims | `apps/website/src/pages/privacy.astro:10,18,25`, `README.md:26` | The policy says the extension "collects nothing", that all data "stays in your browser" and that Stubstage "does not send any of this to us or to anyone else". It never mentions AI (the website docs do: `apps/website/src/content/docs/ai-scenarios.mdx`, `where-keys-are-kept.mdx`). `README.md:30` still calls AI scenarios "planned", and `docs/MARKETING.md:49` repeats "collects nothing". The production build has the AI tab (`apps/extension/entrypoints/sidepanel/main.tsx:28`), which on the user's request sends data made from their mocks and API file to Anthropic, OpenAI or OpenRouter (`apps/extension/shared/ai/types.ts:7`, `packages/core/src/ai-payload.ts`), keeps provider keys (`shared/key-store.ts`) and offers OpenRouter sign-in (`shared/openrouter-signin.ts`). Also not mentioned: recording real responses (#22), the kept API file, loading remote `$ref` files (`shared/openapi-remote.ts:53`), the Ollama call on this computer. | No attacker needed. A user reads "nothing is sent to anyone", turns on AI and ticks "also send example values" (off by default; token-like values are filtered), and real values from a recorded response go to a third party. Every send is started by the user and shown first (`entrypoints/sidepanel/AiPreview.tsx`), so the code is careful; the policy is what is wrong. The Chrome Web Store also checks the listing's data-use statements against behaviour; a mismatch can get the listing refused or taken down. | Add an "AI (optional)" section to the policy: off by default, user's own key, which providers, what is sent (shape only by default; example values only when ticked), shown before sending, keys in memory or encrypted on disk, provider's own policy applies. Mention recording, the kept API file and remote `$ref` loading. Soften the absolute sentences ("…unless you turn on AI"). Same wording in README (`:26`, and the stale `:30`), `docs/MARKETING.md:49` and the store listing (#44). |
| F-02 | Medium | Untrusted input | `packages/core/src/sample.ts:590-594`, `packages/core/src/check.ts:221` (patterns kept for `@cfworker/json-schema`) | Mock-file regexes go through RE2 (linear time, `regex.ts`), but JSON Schema `pattern` values from an API file run on the browser's own backtracking `RegExp`. Limits are 256 characters for the pattern and 10,000 for the value, which does not stop backtracking. | A hostile OpenAPI file has `pattern: "^(a+)+$"` and a `default` of 30 `a` plus `!`. **Verified**: reading the file took 1 s at 25 characters and doubles per character (the bare regex took 31 s at 30). The side panel freezes on file read; the same pattern runs again in the mock check. Whether the kept API file makes the freeze come back on every panel open is unverified. Effect is a hang only: no data is read or changed. | Run schema patterns through RE2JS too (drop a pattern it refuses, as long patterns already are), in `patternOk` and before handing schemas to the validator. Or read and check API files in a worker with a time limit, as HAR already does. |
| F-03 | Medium | Page ↔ extension | `apps/extension/entrypoints/bridge.content.ts:60`, `packages/core/src/bridge.ts:203` | A mock without a page URL condition is sent to the page script of every allowed site. A page can read what it gets (for example by replacing `JSON.parse`). This is known and written down in `docs/ARCHITECTURE.md` ("What the page can see"), but nothing tells the user, and recorded, HAR-imported and AI-made mocks get no page URL by default. | User records site A (response bodies with personal data become mocks, no page URL). Later they allow site B, which runs a hostile or compromised script. That script reads the names, conditions and bodies of site A's active mocks. Header values of network changes are not exposed (`withoutNetworkChanges`). | Give mocks made by Record and HAR import a page URL for the site they came from (wildcard on its host). Say in the docs and the policy that an allowed site can see the mocks that apply to it. Optional: a note in the editor on mocks with no page URL when more than one site is allowed. |
| F-04 | Low | Manifest | `apps/extension/shared/manifest.ts:4` | The production manifest lists the test origins `http://127.0.0.1/*` and `http://two.localhost/*` in `externally_connectable` (confirmed in the built `manifest.json`). | Any page served from `127.0.0.1` on any port (another local tool, a dev server running someone else's code) can ping the worker and learn that Stubstage is installed, and its version. Nothing else: the ping handler (`shared/ping.ts`) answers one exact message with `{ version }`. | Keep only `https://lab.stubstage.com/*` in production; add the two test origins when `mode === 'e2e'`, as `host_permissions` already does. |
| F-05 | Low | Network rules | `packages/core/src/network.ts:505-510`, `packages/core/src/share.ts:230` | An imported mock that redirects to another site is held until the user confirms (gh-55). An imported mock that changes headers is not: `Set-Cookie`, `Access-Control-*`, `Authorization` and the like only get the text "(security header: check)" in the import preview. | Unverified. The user imports a shared mock file and turns its mocks on. One sets `Set-Cookie` on every XHR response of an allowed site (session fixation on the API's host), or sets `Access-Control-Allow-Origin` so the page can read answers it should not. Needs the user to import and enable a hostile file; rules apply to XHR and fetch from allowed sites only. | Hold imported mocks that set or remove a sensitive header the same way as off-site redirects (one confirm), or import them switched off with the reason shown. |
| F-06 | Low | Process | repo root | `SECURITY.md` does not exist. The #43 decision (2026-12-14) asks for it, for GitHub private vulnerability reporting, and for a link from the privacy page. Private reporting cannot be turned on while the repo is private. | A finder has no stated private channel once the code is public (#45). | Add `SECURITY.md` (hello@stubstage.com, supported version, what to expect). Turn on private vulnerability reporting when the repo goes public (#45). Link it from the privacy page. |
| F-07 | Low | CI | `.github/workflows/ci.yml:15-17` | Actions are pinned by tag (`@v4`), not by commit, and the workflow has no `permissions:` block. The repo default is read-only (checked), there is no `pull_request_target`, no secrets and no untrusted input in `run:`. | A moved tag on a third-party action (`pnpm/action-setup`) would run its code in CI. Today that gets a read-only token and no secrets, so the gain is small; it grows when a publish step with a store token is added. | Pin the three actions by commit SHA and add `permissions: contents: read`. Do it before any workflow gets a secret. |
| F-08 | Low | Website | `apps/website/public/` (no `_headers`) | The site sets no security headers of its own: no CSP, `X-Content-Type-Options`, `Referrer-Policy` or `frame-ancestors`. Unverified against the live site (no network in this run; Cloudflare may add some). | The site is static, has no user content and no cookies, so the risk is small: clickjacking of the install button, and no second line of defence if a script bug appears later. | Add `public/_headers` with a CSP for own scripts and styles (plus Cloudflare Web Analytics), `nosniff`, `Referrer-Policy: strict-origin-when-cross-origin` and `frame-ancestors 'none'`. Add a line to `check-dist.mjs`. |
| F-09 | Info | Supply chain | `pnpm audit` | Production tree: 3 moderate advisories, all `css-what` under `astro > svgo` (build time only, never shipped). All deps: 1 high, `ws` under `socket.io-client` (a dev dependency of the extension for tests). Nothing in the extension bundle is affected. Extension runtime deps are pinned to exact versions except `react` and `react-dom` (`^19.3.1`); the lockfile fixes them. | None in shipped code. | Update when Astro and socket.io-client pick up fixed versions. Add `pnpm audit --prod` to the release checklist. |
| F-10 | Info | Storage | `docs/ARCHITECTURE.md` ("Keys must never be where the bridge can read") | Content scripts can read all of `storage.local`: every mock, the off list, AI settings (provider and model, no key), left-out field names, the kept API file. Accepted and written down; keys are in `storage.session` and IndexedDB, which content scripts cannot read (a test build check proves the session area is closed). | Only with a compromised renderer process of an allowed site (out of scope). | None for v1. Later: move what the bridge does not need out of `storage.local`. |
| F-11 | Info | Manifest | `apps/extension/shared/manifest.ts:18` | Extension pages use Chrome's default CSP (`script-src 'self'`): no `unsafe-eval`, no remote script. There is no `connect-src` limit, by the owner's decision (#30), because remote `$ref` loading runs in the panel. | None found. A limit would only matter after a bug in an extension page. | After v1: move remote `$ref` loading to the worker and set `connect-src` to the AI origins. |
| F-12 | Info | Importers | `apps/extension/shared/openapi-remote.ts:53` | Remote `$ref` addresses in an API file are loaded only after the user says so, with the addresses listed, no cookies, a 10 s limit and a size cap. They may point at hosts inside the user's network. | A hostile file lists `http://192.168.0.1/…`; if the user clicks load, one GET goes there. The answer is only used as schema text. | None for v1. Could mark private and loopback addresses in the list. |

## Checked and found sound

- **Bridge** (`packages/core/src/bridge.ts`, `entrypoints/bridge.content.ts`, `entrypoints/page.content.ts`): 128-bit secret per page load, only inside event names, private copies of the DOM functions, first secret wins, strict message shapes with size limits, own-key reads. A page cannot forge log entries, counters or a second handshake, and cannot reach the worker.
- **Worker messages** (`shared/messages.ts`): sender id checked, tab and frame taken from the sender, content scripts limited to `missed`, `tick` and `log`; `restart` and `clearLog` only from extension pages. AI and sign-in ports refuse anything but the extension's own pages (`shared/ai-port.ts`).
- **External messages** (`shared/ping.ts`): one exact message, one constant answer; `onConnectExternal` not handled.
- **Allow-list**: scripts are registered only for granted site origins (`shared/register.ts`), AI hosts are never sites, rules are scoped by initiator host and the off list (`packages/core/src/network.ts`), XHR and fetch only. Removing a grant updates scripts and rules. Off-site redirects wait for a confirm (`shared/confirmations.ts`).
- **Keys** (`shared/key-store.ts`, `docs/KEY-STORAGE.md`): memory copy in `storage.session`, saved copy in the extension's IndexedDB under AES-GCM-256 with PBKDF2-SHA256 (600,000 rounds, 12-character minimum passphrase). Never in `storage.local` or `storage.sync`, never in exports, never logged (one `console.warn` in the code base, for a failed language load). Calls are checked against the provider's one origin, with no cookies and no redirects (`shared/ai/call.ts`). Ollama is limited to loopback addresses (`shared/ai/types.ts`), so it cannot be pointed at another host.
- **OpenRouter sign-in** (`shared/openrouter-signin.ts`): PKCE S256 in the worker, redirect origin and path checked, a code is never sent twice, the key never crosses the port. OpenRouter's flow has no `state` value; PKCE covers that case.
- **Importers**: mock files go through a strict schema, all or nothing (`packages/core/src/load.ts`); mock regexes use RE2; `__proto__` keys, depth, node count, YAML aliases and file size are limited in the HAR, OpenAPI and AsyncAPI readers; HAR import and recording strip secret-looking headers, query values and tokens. No `eval`, `new Function` or remote code (a test, `shared/no-eval.ts`, guards it).
- **Rendering**: no `dangerouslySetInnerHTML` or `innerHTML` in the extension; links are fixed addresses or blob downloads; AI output and response bodies are shown as text.
- **Request log** (`packages/core/src/log.ts`): method, masked address, time, who answered. No headers or bodies. In `storage.session` only.
- **Build**: the production `manifest.json` has no `host_permissions`, no test bed page, no test hooks and no source maps. `key` is the public key only; no private key or real secret in the tree or in git history (pattern scan over all 292 commits found test sentinels only).
- **Website**: static pages; `/install` cannot be used as an open redirect (`src/lib/install.ts`) and stores a time and a referrer label only; the playground runs a fixed demo, no user code; `check-dist.mjs` fails the build on third-party scripts, fonts or images.

## Privacy claims against the code

| Claim (privacy page) | Proof | Status |
|---|---|---|
| "The extension collects nothing… no account, no tracking and no server" | No analytics or error-reporting code; outbound calls in the extension are only: own language files, the chosen AI provider, OpenRouter sign-in, Ollama on loopback, user-approved remote `$ref` files (`grep fetch` over `apps/extension`) | True for the maker. Misleading without the AI section (F-01) |
| "All of it stays in your browser, on your computer" | Same list | **Not true once AI is used** (F-01) |
| "Stubstage does not send any of this to us or to anyone else" | `shared/ai/*`, `packages/core/src/ai-payload.ts` | **Not true once AI is used** (F-01) |
| Mocks are saved in extension storage until deleted | `shared/store.ts`, `shared/keys.ts` (`stubstage:data`) | Proven |
| Chrome keeps the allowed sites; only switched-off sites are saved | `shared/site.ts`, `shared/off.ts` | Proven |
| Request log: address, method, time, which mock; memory only; gone on browser close, tab close or Clear | `packages/core/src/log.ts`, `shared/request-log.ts`, `entrypoints/background.ts` (`tabs.onRemoved`) | Proven |
| Unsaved editor changes: memory only | `shared/keys.ts` (`DRAFT_KEY` in `storage.session`) | Proven |
| "No analytics, no error reporting and no remote code" | Bundle scan, `shared/no-eval.ts` test, default MV3 CSP | Proven |
| "Works only on sites you allow one by one, and Chrome asks you first" | `shared/site.ts` (`permissions.request` from the click), `shared/register.ts` | Proven. A wider grant made in Chrome's own settings also counts |
| Exported files contain header values | `packages/core/src/share.ts`, export warning in `shared/Share.tsx:191` | Proven |
| Redirects send requests to the address the user chose | `packages/core/src/network.ts`, confirm in `shared/confirmations.ts` | Proven |
| Website: no cookies, no browser storage, no ads | `scripts/check-dist.mjs` | Proven for the built files. Cloudflare Web Analytics is added by Cloudflare, not in the repo: unproven here |
| `/install` stores only time and referrer label | `apps/website/src/lib/install.ts` | Proven |
| "Feedback… Stubstage sends nothing" | `entrypoints/sidepanel/Feedback.tsx`, `packages/core/src/feedback.ts` (opens a prefilled GitHub or mailto link) | Proven |
| Not on the page at all: AI providers, keys, OpenRouter sign-in, recording, kept API file, remote `$ref` loading, language choice | — | **Missing** (F-01) |
| README: "Mocks stay on your computer" | F-01, F-03 | Needs the same care as the policy |

## Unused permissions

None. Every permission in `shared/manifest.ts` has a use:

| Permission | Used by |
|---|---|
| `storage` | `shared/store.ts`, `shared/key-store.ts`, log, counters |
| `scripting` | `shared/register.ts` (register page and bridge scripts for allowed sites) |
| `sidePanel` | `shared/site.ts` (`openPanel`) |
| `activeTab` | Popup and panel read the active tab's address before the site is allowed (`entrypoints/popup/main.tsx:37`, `entrypoints/sidepanel/hooks.ts:28`) |
| `declarativeNetRequestWithHostAccess` | `shared/net-sync.ts` |
| `offscreen` (Chrome) | `entrypoints/background.ts` (Chrome's built-in model needs a window) |
| `identity` (optional) | `shared/openrouter-signin.ts`, asked for at sign-in only |
| Optional hosts `http://*/*`, `https://*/*` | Asked per site from the popup click |
| Optional AI hosts | Asked one at a time in AI settings |

`host_permissions` appears only in the test build (`mode === 'e2e'`).

## Limits of this review

- Static reading plus `pnpm build`, `pnpm audit` and one throwaway timing test (not committed). No browser run, no live-site check, no network beyond the package registry.
- The request patching in the page world (`fetch.ts`, `xhr.ts`, `websocket.ts`, `eventsource.ts`, about 1,900 lines) was spot-checked, not read line by line. A page can always break or bypass its own mocks; what was checked is that nothing there reaches the extension except through the bridge.
- The store listing text (#44) does not exist yet, so it was not compared.

## Follow-up

- F-01: [#149](https://github.com/pkawula/stubstage/issues/149) (milestone 6).
- F-02 to F-08: [#150](https://github.com/pkawula/stubstage/issues/150) (milestone 6).
- F-09 to F-12: no action for v1 (reasons in the table).
