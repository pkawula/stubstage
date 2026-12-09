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
5. The extension may connect only to the AI providers it supports. This is enforced in its content security policy.
6. OpenRouter users can [sign in](https://openrouter.ai/docs/guides/overview/auth/oauth) instead of pasting a key, and can set a spending limit. OpenRouter still returns a key, and the rules above apply to it.

## What this cannot protect against

Malware running as the user can read the key while it is unlocked. A bad update could also leak it. Open code, few permissions and no analytics reduce that second risk.
