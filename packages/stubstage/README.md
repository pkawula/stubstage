# stubstage

Play a [Stubstage](https://stubstage.com) mock file in Playwright or [Cypress](#cypress) tests. The page gets the answers you chose in the Stubstage extension: a slow reply, an error, an empty list. Your tests need no extension, no proxy and no mock server.

## Install

```bash
npm install --save-dev stubstage @playwright/test
npx playwright install chromium
```

Needs Node 22 or newer and Playwright 1.66 or newer.

## Use

Save this as `mocks.stubstage.json`, or export a file from the extension:

```json
{
  "version": 1,
  "mocks": [
    {
      "id": "cart-error",
      "name": "Cart fails",
      "enabled": true,
      "match": { "url": { "type": "contains", "value": "/api/cart" } },
      "sequence": { "pick": "order", "cues": [{ "type": "response", "status": 500, "text": "no cart today" }] }
    }
  ],
  "scenes": []
}
```

Then call `stubstage` before you open the page:

```ts
import { test, expect } from '@playwright/test';
import { stubstage } from 'stubstage/playwright';

test('the cart answers with an error', async ({ page }) => {
  const stage = await stubstage(page, { file: 'mocks.stubstage.json' });
  await page.goto('https://example.com');

  const status = await page.evaluate(async () => (await fetch('/api/cart')).status);
  expect(status).toBe(500);

  const log = await stage.log(); // every request, and which mock answered it
  expect(log.entries.map((entry) => entry.who)).toEqual(['mock']);
});
```

Pass a browser context instead of a page to cover all its new pages and popups. Add `scene: 'Checkout fails'` to switch on one scene of the file.

## Cypress

The same file works in Cypress end-to-end tests. Needs Cypress 16 and stubstage 0.5.0 or newer; Playwright is not needed.

```bash
npm install --save-dev stubstage cypress
```

```ts
import 'stubstage/cypress'; // in the support file, or in the spec

it('the cart answers with an error', () => {
  cy.stubstage('mocks.stubstage.json').as('stage'); // before cy.visit
  cy.visit('http://localhost:3000/cart');
  cy.get('[role=alert]').should('be.visible');
  cy.get('@stage').invoke('log'); // every request, and which mock answered it
});
```

A relative path starts at the Cypress project folder. Add `{ scene: 'Checkout fails' }` to switch on one scene of the file.

Requests a mock answers do not show in `cy.intercept`. Redirects, address, query and header changes are not applied, and iframes are not mocked. The [Cypress guide](https://stubstage.com/docs/cypress) lists all limits.

## Command line

Check a mock file, see what is in it, fill it from a HAR or OpenAPI file, or open a page with it, with no test:

```sh
npx stubstage validate mocks.stubstage.json
npx stubstage list mocks.stubstage.json
npx stubstage import shop.har mocks.stubstage.json [--only "GET /api/cart"]... [--on]
npx stubstage open mocks.stubstage.json http://localhost:3000 --log log.json [--scene "Checkout fails"] [--headed]
npx stubstage --help
```

Each command writes one JSON object on one line to stdout, errors too. Only `--help` writes plain text. `validate`, `list` and `import` need neither Playwright nor a browser.

`validate` checks the file. A mock that is skipped as a whole is a warning, not an error:

```json
{"ok":true,"file":"/work/mocks.stubstage.json","warnings":[]}
```

`list` shows scenes and mocks in file order. `active` means the mock is on, and its scene, if it has one, is on:

```json
{"ok":true,"file":"/work/mocks.stubstage.json","scenes":[{"id":"s1","name":"Down","enabled":true}],"mocks":[{"id":"m1","name":"Cart","enabled":true,"active":true,"sceneId":"s1","methods":["GET"],"url":{"type":"exact","value":"/api/cart"}}]}
```

`import` turns a HAR, OpenAPI 3.0 to 3.2 or Swagger 2.0 file (JSON or YAML) into the mocks the side panel would make. It needs version 0.4.0 or newer. The mocks go in a new scene, last in the mock file; with no file at the path, one is made:

```json
{"ok":true,"file":"/work/mocks.stubstage.json","created":true,"kind":"har","on":false,"scene":{"id":"s1","name":"shop.har","enabled":true},"site":"shop.test","added":[{"id":"m1","name":"GET /api/cart","enabled":false,"active":false,"sceneId":"s1","methods":["GET"],"url":{"type":"param","value":"/api/cart"}}],"skipped":[{"code":"NOT_NAMED","message":"Requests not named in --only","count":4}],"removed":[{"mock":"m1","where":"response body at user.token","name":"token"}]}
```

- The new mocks are off. Pass `--on` to switch them on.
- `--only "<METHOD> <path>"` imports only that request. Repeat it for more. For OpenAPI, write the path as in the file: `"GET /users/{id}"`. For a HAR, leave out host and query. `"POST /graphql GetCart"` is one GraphQL operation, `"POST /graphql"` all of them. When a value fits no request, nothing is written.
- Mocks already in the file come first, so they win over new ones for the same request.
- HAR mocks answer only on the site the file was recorded on: the `site` of the result. It is `null` when the file does not name one, and then they answer on every site.
- Secrets found in a HAR (cookies, sign-in tokens, passwords) are removed. `removed` says what and where, with the id of the mock. There is no option to keep them. Check a file for other private data before you share it.
- Examples in an OpenAPI file are copied as they are.
- Nothing is downloaded, and no other file is read. A part of an OpenAPI file that is in another file is in `skipped`, with its `ref` and the ids of the `mocks` that use it.
- `skipped` also counts what was left out of a HAR: entries that are not web requests (`BAD_ENTRY`), calls with status 1xx or 304 (`NO_ANSWER`), and answers whose body is not in the file (`NO_BODY`; the `mock` is still added).
- A HAR can be up to 100 MB, other files and the mock file up to 10 MB. AsyncAPI files are not supported here; the side panel reads them.

`open` starts Chromium, headless unless you pass `--headed`, and prints this line once the HTML of the page is loaded:

```json
{"ok":true,"url":"http://localhost:3000/","status":200,"scene":null,"endpoint":"/tmp/pw-1a2b/browser/x.sock","log":"/work/log.json","pid":4242,"warnings":[]}
```

It then runs until the browser closes, or until you stop it with Ctrl+C, SIGTERM or SIGHUP (the `pid` of the line). Start it in the background when you want to go on.

An error looks the same for every command. `problems` is there only with `BAD_FILE`:

```json
{"ok":false,"error":{"code":"BAD_FILE","message":"Cannot load /work/mocks.stubstage.json: 1 problem","problems":[{"path":"mocks[0].sequence.cues[0].status","code":"WRONG_TYPE","message":"..."}]}}
```

| Exit code | Meaning | `error.code` |
| --- | --- | --- |
| 0 | done | |
| 1 | a file, scene or `--only` value is not usable | `UNREADABLE_FILE`, `BAD_FILE`, `BAD_SCENE`, `BAD_ONLY` |
| 2 | wrong command, argument or option | `USAGE` |
| 3 | `open` could not start or go on, or `import` could not write the mock file | `NO_PLAYWRIGHT`, `NO_BROWSER`, `OPEN_FAILED`, `LOG_FAILED`, `STOPPED`, `WRITE_FAILED`, `FAILED` |

### The request log

`--log` is needed: mocked requests show only in this file, not in the browser's own network events. It has the same shape as the log of the side panel, and is up to date within a second while the browser is open. The file at `--log` is replaced only when it is empty or an earlier Stubstage log. Any other content is left as it is, so do not name a file that holds something else. Its folder must exist.

### Join with Playwright MCP

An agent's Playwright MCP can use the opened browser. Give it the `endpoint` of the start line:

```sh
npx @playwright/mcp@latest --endpoint /tmp/pw-1a2b/browser/x.sock
```

Its tabs and popups are mocked from their first request. The mocks and the scene stay as they were at the start.

- The endpoint gives control of the browser. Do not share it.
- `browser_close` closes the mocked browser and ends the run.

## MCP server

`stubstage mcp` gives an agent tools to change mocks in an open browser and to read its log. The agent drives the page with Playwright MCP. In Claude Code:

```sh
claude mcp add stubstage -- npx stubstage mcp mocks.stubstage.json
claude mcp add playwright -- npx @playwright/mcp@latest --endpoint stubstage
```

Changes are written to the mock file. Setup for Codex CLI, the tools and the limits are in the [MCP server guide](https://stubstage.com/docs/mcp). `mcp` needs version 0.3.0 or newer.

## For AI agents

The package ships a [short guide for AI agents](https://github.com/pkawula/stubstage/blob/main/packages/stubstage/skills/stubstage/SKILL.md) to the file format, tests, the command line and the MCP server. Once installed, it is at `node_modules/stubstage/skills/stubstage/SKILL.md`.

Add it to your agents as a skill with the [`skills` CLI](https://github.com/vercel-labs/skills):

```sh
npx skills sync                     # recommended: fits the installed version
npx skills add pkawula/stubstage    # follows `main`, which can be ahead of npm
```

For other agents, paste this line in `AGENTS.md`:

```md
To mock API answers in Playwright tests with Stubstage, read `node_modules/stubstage/skills/stubstage/SKILL.md` first.
```

## Limits

These are for Playwright. Those of Cypress are in the [Cypress guide](https://stubstage.com/docs/cypress#limits).

- Chromium only.
- Requests made inside web workers, shared workers and service workers get no mocked answers.
- Only fetch, XHR, EventSource and WebSocket requests are mocked, not the HTML page, images or other files.
- Requests a mock answers itself do not show in Playwright's own network events. Use `stage.log()`.
- Redirects and header changes in a file apply to every site the page asks. Check a file that is not yours before you use it.

## More

- [Playwright guide](https://stubstage.com/docs/playwright)
- [Cypress guide](https://stubstage.com/docs/cypress)
- [File format](https://github.com/pkawula/stubstage/blob/main/docs/FORMAT.md)
- [Report a problem](https://github.com/pkawula/stubstage/issues)

## License

[AGPL-3.0-only](https://github.com/pkawula/stubstage/blob/main/LICENSE). Copyright (C) 2026 Piotr Kawula. The licences of bundled packages are in `THIRD_PARTY_NOTICES.txt`.
