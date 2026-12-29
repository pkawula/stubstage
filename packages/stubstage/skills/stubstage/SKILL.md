---
name: stubstage
description: Use Stubstage to mock API answers for QA of a page or in a Playwright test or Cypress test (errors, delays, sequences, scenes), through the `stubstage` npm package, `stubstage open` or the Stubstage MCP server, and check the log. Use when a page or test needs chosen answers from fetch or XHR instead of the real server, when Stubstage MCP tools are used, or to write, edit or import (HAR, OpenAPI) a Stubstage mock file (`.stubstage.json`).
---

# Stubstage: mocks for tests and QA

The `stubstage` package plays a mock file (JSON) in a Playwright page (Chromium only) or a Cypress test.

```sh
npm install --save-dev stubstage @playwright/test
npx playwright install chromium
```

In a Cypress project, install as in `cypress.md` instead. `open` and the MCP server still need `@playwright/test`.

Which one: a Playwright test (or a Cypress test, where the project uses Cypress) for a check to run again; `open` for one page load; the MCP server to click through a page and change mocks.

For MCP, read `mcp.md` (next to this file) before you use it.

## Files

They are next to this file. Read the one for your task.

- `playwright.md`: when you write or run a Playwright test.
- `cypress.md`: when you write or run a Cypress test.
- `cli.md`: when you use `open` or another command, or import a HAR or OpenAPI file.
- `mock-file.md`: before you write or edit a mock file, or choose a scene.
- `log.md`: when you read a log or its `who`, when a request was not mocked, and before you use a mock file that is not yours.
- `mcp.md`: before you use the MCP server.
