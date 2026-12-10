# Where API keys are kept

Decision: the key stays in memory until the browser closes. A user may choose to save it on their computer, encrypted with a passphrase. Stubstage runs no server, so it never receives the key.

## What other tools do

| Tool | Where the key is kept |
|---|---|
| Claude Code | macOS: the system Keychain. Linux: a file only the user can read. Windows: a file in the user profile. [Source](https://code.claude.com/docs/en/authentication) |
| Codex | The system key store or a plain-text file, by setting. [Source](https://developers.openai.com/codex/auth) (read through search results only) |
| Cline | VS Code's secret storage. [Source](https://netwrix.com/en/resources/blog/ai-coding-assistant-credential-storage-risks/) (third party) |
| Several Chrome extensions | Chrome's local storage. [One example](https://chromewebstore.google.com/detail/kpnnpgmiffingimalhghalijkgghchkm) |
| t3.chat | Not confirmed |

A browser extension cannot use the system key store without a separate helper app. We skip that: it adds an installer for little gain.

## Rules

1. Default: `chrome.storage.session`. It is in memory, and web pages' content scripts cannot read it unless we allow that.
2. Optional: save in the extension's own IndexedDB (extension origin, not `chrome.storage.local`, which content scripts can read), encrypted with AES-GCM-256. The encryption key comes from the passphrase through PBKDF2-SHA256 (600,000 rounds, 16-byte random salt, 12-byte random nonce per key). The passphrase is never saved. While unlocked, the derived key is kept in `chrome.storage.session` until "Lock now" or the browser closes.
3. Never use `storage.sync`. Never send the key to a page or content script. The extension's own screens show at most the last 4 characters of a key ("Key ending …4f2a"), and nothing of it while it is locked.
4. Only the extension's background code calls AI providers.
5. The extension connects only to the AI providers it supports (Anthropic, OpenAI, OpenRouter), and calls only the one the user chose. This is enforced in code (each call is checked against that provider's one origin before it is sent) and by optional host grants (the extension asks for one provider's host when the user chooses it, and calls fail before any request without that grant). The one local provider that makes network calls, Ollama, is called on this computer only: its address is `http://localhost:11434` unless the user sets another loopback address (`localhost`, `127.0.0.1` or `[::1]`, `http`, a port, no path or credentials). The address is kept with the AI settings (not with keys), and the worker checks it again before every call, so a changed stored value that is not loopback is refused before any request (the panel shows it as invalid). The extension's own content scripts can write `storage.local` (rule 2), so the worst a tampered value can do is point AI prompts at another loopback port. There is no content security policy limit on connections. One would also block importing OpenAPI files that point to files on other sites, which the user may choose to load (owner's decision, issue 30). The policy is one constant in `apps/extension/shared/manifest.ts`.
6. OpenRouter users can [sign in](https://openrouter.ai/docs/guides/overview/auth/oauth) instead of pasting a key, and can set a spending limit. OpenRouter still returns a key, and the rules above apply to it.
   - Callback check (#30, 2026-12-09), for #31. Question: does `https://openrouter.ai/auth?callback_url=...` accept the Chrome callback `https://lcbebgocohhmkefplkbcjjfaghdekncp.chromiumapp.org/` (from `identity.launchWebAuthFlow`) and Firefox's `https://<id>.extensions.allizom.org/`?
   - Docs (OAuth PKCE page, read 2026-12-09): `callback_url` is any URL "pointing back to your site". No app registration or allowed list is mentioned. `https://` is advised, localhost works on any port, and with no `callback_url` the code is shown on screen to copy. Nothing names `chromiumapp.org` or `allizom.org`, for or against.
   - Signed-out try (2026-12-09): `/auth` with either callback, and also with a broken `ftp://` one, sends the browser to sign-up and keeps the full callback in `redirect_url`. So any check happens after sign-in. We have no account in this session, so it is not tested.
   - Finding: probably accepted (medium confidence), because the docs accept any `https://` callback without registration. `launchWebAuthFlow` catches the redirect to the `chromiumapp.org` address, so that host never has to load. Fallback if it is refused: the no-callback flow (the user pastes the code). #31 must confirm this with a signed-in try on both browsers before building on it.

## What this cannot protect against

Malware running as the user can read the key while it is unlocked. A bad update could also leak it. Open code, few permissions and no analytics reduce that second risk.
