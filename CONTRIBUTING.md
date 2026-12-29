# Contributing

## Bugs and ideas

Open an [issue](https://github.com/pkawula/stubstage/issues/new/choose) and pick a template: bug report, feature request, feedback or language request. Issues are public, so leave out personal data, keys and private data.

Do not report a security problem in an issue. Follow [SECURITY.md](SECURITY.md).

## Code contributions

The terms for code contributions are not settled yet. Please open an issue first, and do not send pull requests for now.

## Setup and checks

Needs Node 22+ and pnpm 11.

```bash
pnpm install
pnpm --filter @stubstage/extension exec playwright install chromium   # once, for the browser tests
pnpm dev         # extension in a dev browser
pnpm lint
pnpm typecheck
pnpm test        # unit tests
pnpm test:e2e    # browser tests of the extension
pnpm check       # lint, typecheck, unit tests, build and browser tests
```

One check is run by hand, not by `pnpm check` or CI: `pnpm test:cypress` tests `stubstage/cypress` in a real Cypress. Run it before a release of the package, and after a change to it. It needs the Cypress app (`pnpm --filter stubstage exec cypress install`, or `CYPRESS_CACHE_FOLDER` pointing to one) and Playwright's Chromium. To use another browser, add `--browser`.

## Conventions

- Unit tests are `*.test.ts` files next to the code and run with Vitest. In the extension they must be in `apps/extension/shared`. Browser tests are in `apps/extension/e2e` and run with Playwright.
- `packages/core` has no browser APIs.
- Texts in the extension are not written in the code. English is the source, in `apps/extension/shared/text/locales/en.json`. `pnpm typecheck` regenerates `messages.generated.ts`: commit it with your change to `en.json`. See [docs/I18N.md](docs/I18N.md).
- How it is built: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Mock file format: [docs/FORMAT.md](docs/FORMAT.md).
