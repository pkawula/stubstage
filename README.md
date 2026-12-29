<p align="center"><img src="brand/logo-mark.svg" width="96" height="96" alt="Stubstage logo"></p>

<h1 align="center">Stubstage</h1>

<p align="center"><strong>Decide what your API says next.</strong></p>

Stubstage is a free Chrome extension that answers a page's requests with the responses you choose. Test a slow server, an error, an empty list or a rare case in under a minute, with no proxy, no server and no code changes.

<p align="center"><img src="store-assets/en/screenshot-2.png" width="720" alt="Stubstage side panel showing a mock that answers in order, next to the caption Replies in order"></p>

## What it does

- **Answer a request** with your own status, headers and body.
- **Answer in order**: success, then an error, then success again. Or pick a reply at random.
- **Slow it down or make it fail**: a delay, a network error, a timeout or a reply cut off halfway.
- **Change what is sent**: edit the request body, or the real response's status and body.
- **Redirect requests and change headers** on the request or the response.
- **Scenes**: group mocks, such as "Checkout fails", and switch them on or off together.
- **Request log**: see which mock answered each request, and turn any request into a mock.
- **Share mocks as JSON files**, for example in git.

Stubstage works for `fetch` and `XMLHttpRequest`, also on the very first request of a page. It runs only on sites you turn on, one at a time.

## Private by design

No account, no tracking, no analytics, no remote code. Mocks stay on your computer. There is no server of ours and nothing is sent to us. The optional AI feature sends data to the provider you choose, and only when you press Send. See the [privacy policy](https://stubstage.com/privacy).

## Status

Early development. [Install it from the Chrome Web Store](https://stubstage.com/install). See [docs/ROADMAP.md](docs/ROADMAP.md) for what comes next.

## Development

Needs Node 22+ and pnpm 11.

```bash
pnpm install
pnpm dev        # extension in a dev browser
pnpm build      # production build in apps/extension/.output/chrome-mv3
pnpm check      # lint, typecheck, unit tests, build, browser tests and the package install check
```

To try a build, open `chrome://extensions`, turn on Developer mode, click **Load unpacked** and choose `apps/extension/.output/chrome-mv3`.

| Folder | What is in it |
|---|---|
| `apps/extension` | The Chrome extension: WXT, React 19, TypeScript |
| `packages/core` | Matching, mocks, the file format and the page engine, without browser APIs |
| `packages/stubstage` | The `stubstage` package: a mock file in Playwright or Cypress, without the extension ([Playwright docs](https://stubstage.com/docs/playwright), [Cypress docs](https://stubstage.com/docs/cypress)). On [npm](https://www.npmjs.com/package/stubstage); `pnpm check:pack` checks an install from the tarball |
| `docs` | [Architecture](docs/ARCHITECTURE.md), [file format](docs/FORMAT.md), roadmap and research |
| `brand` | Logo and icons |
| `store-assets` | Chrome Web Store images and listing text per language (`pnpm store:assets`) |
| `store-screenshots` | Chrome Web Store dashboard fields that are not translated (`LISTING.md`) |

## Words we use

- **Mock**: a rule that decides what happens to matching requests.
- **Cue**: one step of a mock, such as a response, a fault or "go to the real server".
- **Scene**: a group of mocks you switch on or off together.

## Contributing

Bug reports and ideas are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems privately: see [SECURITY.md](SECURITY.md).

## License

Copyright (C) 2026 Piotr Kawula

Stubstage is licensed under the GNU Affero General Public License, version 3 only (AGPL-3.0-only). See [LICENSE](LICENSE).
