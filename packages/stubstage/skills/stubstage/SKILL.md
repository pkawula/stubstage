---
name: stubstage
description: Use Stubstage to mock API answers for QA of a page or in a Playwright test (errors, delays, sequences, scenes), through the `stubstage` npm package, `stubstage open` or the Stubstage MCP server, and check the log. Use when a page or test needs chosen answers from fetch or XHR instead of the real server, when Stubstage MCP tools are used, or to write or edit a Stubstage mock file (`.stubstage.json`).
---

# Stubstage: mocks for tests and QA

The `stubstage` package plays a mock file (plain JSON) in a Chromium page driven by Playwright.

```sh
npm install --save-dev stubstage @playwright/test
npx playwright install chromium
```

Which one to use: a Playwright test for a check that must run again; `open` for one page load; the MCP server to click through a page and change mocks as you go.

For MCP, read `mcp.md` (next to this file) before you set it up or call its tools.

## QA with a test

1. Mock: write the file (below).
2. Run: `npx playwright test`.
3. Read the log: `await stage.log()`, after `expect` has seen the result on the page.
4. Assert: the whole list of calls with `who` and `status`, and `stage.warnings`.

```ts
import { test, expect } from '@playwright/test';
import { stubstage } from 'stubstage/playwright';

test('the product list recovers after a server error', async ({ page }) => {
  const stage = await stubstage(page, { file: 'shop.stubstage.json' });
  await page.goto('/'); // needs use.baseURL in the Playwright config

  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByRole('listitem')).toHaveText(['Mug']);

  const { entries } = await stage.log();
  const calls = entries.filter((e) => new URL(e.url).pathname === '/api/products');
  expect(calls.map((e) => [e.who, e.status])).toEqual([['mock', 500], ['mock', 200]]);
  expect(stage.warnings).toEqual([]);
});
```

- Call `stubstage` before `page.goto`, or the mocks wait for the next load.
- Pass a page, or a browser context to cover popups and later `context.newPage()` pages. One call per page or context; a page of a mocked context needs none (a second call is refused).
- `file` is relative to where you run the tests, not to the test file.
- A bad file makes `stubstage` reject, naming each problem.

## QA with `open`

1. Mock: the file. Check a file you wrote or edited with `npx stubstage validate shop.stubstage.json`.
2. Run: start `open` in the background and wait for its line.
3. Read the log: `log.json`, up to date within a second.
4. Assert: `ok` and empty `warnings` in the line; in `entries` of the log, each call you expect with `who` and `status`.

```sh
rm -f open.json
npx stubstage open shop.stubstage.json http://localhost:3000 --log log.json > open.json &
until [ -s open.json ]; do sleep 1; done; sleep 2
cat open.json log.json
kill "$(node -p "require('./open.json').pid")"
```

- Options: `--scene <id or exact name>`, `--headed`. The line has `ok`, `url`, `status`, `scene`, `endpoint`, `log`, `pid` and `warnings`. `open` runs until the browser closes or `pid` gets SIGTERM.
- `open` only loads the page. To click in it, let Playwright MCP join with `--endpoint` and the `endpoint` value, which gives control of the browser; `browser_close` ends the run.
- `--log` replaces only an empty file or an earlier log.
- `npx stubstage list shop.stubstage.json` shows scenes and mocks. `validate` and `list` print one JSON line each. Exit codes: 0 done, 1 bad file or scene (`error.code`, `problems`), 2 wrong usage, 3 `open` failed.
- `npx stubstage mcp <file>` starts MCP.

## Mock file

`shop.stubstage.json`, used by the test above. Copy the shape of a real answer you can see (call the API or read a saved answer), and make one scene for each test case.

```json
{
  "version": 1,
  "scenes": [
    { "id": "flaky", "name": "Fails once", "enabled": true },
    { "id": "offline", "name": "Offline", "enabled": false }
  ],
  "mocks": [
    {
      "id": "products-flaky",
      "name": "Products fail once",
      "enabled": true,
      "sceneId": "flaky",
      "match": { "methods": ["GET"], "url": { "type": "exact", "value": "/api/products" } },
      "sequence": {
        "pick": "order",
        "cues": [
          { "type": "response", "status": 500, "json": { "error": "down" }, "delay": 300 },
          { "type": "response", "status": 200, "json": [{ "id": 1, "name": "Mug" }] }
        ]
      }
    },
    {
      "id": "products-offline",
      "name": "Products unreachable",
      "enabled": true,
      "sceneId": "offline",
      "match": { "url": { "type": "exact", "value": "/api/products" } },
      "sequence": { "pick": "order", "cues": [{ "type": "fault", "kind": "network-error" }] }
    }
  ]
}
```

- Required: `version` (1), `mocks`, `scenes` (may be empty). A scene: `id`, `name`, `enabled`. A mock: `id`, `name`, `enabled`, `match`, and at least one of `sequence`, `request`, `response`.
- Unknown fields are refused. Ids must be unique; `sceneId` must name a scene. No comments or trailing commas.
- The first active mock in the list whose conditions all hold wins, so put narrow mocks first. No match: the request goes to the real server.
- A mock is active when it is on and, if it has a `sceneId`, that scene is on too.

### match

Conditions: `methods`, `url`, `query`, `headers`, `body`, `pageUrl`; an omitted one accepts anything.

- `url` and `pageUrl` take `type` and `value`. Types:
  - `exact` and `wildcard` (`*`): a value that starts with `/` is compared with the path on any site, else with the full address. The query counts only if the value has `?`.
  - `contains` and `regex`: tried on the full address with its query. Regex has no lookaround or backreferences.
  - `param`: a path such as `/api/users/:id`.
- `query` and `headers`: each name has one or more of `equals`, `contains`, `regex`, `present` (true), `absent` (true).
- `headers` on fetch and XHR sees only headers the page code set, not the browser's own (`Cookie`, `User-Agent`, `Referer`, `Origin`, `Accept`). So `absent` on `cookie` always holds and `present` never does.
- `body`: one or more of `equals`, `contains`, `regex`, `json`; all given must hold. `json`: each listed key must be there with that value (objects may have more keys, arrays must be exactly equal).

### sequence and cues

`pick` is required, normally `order`: each matching request takes the next cue. Every request counts, also a double fetch or a retry.

- `after` (when the cues are used up): `last` (default, repeats the last cue), `loop`, `real` (real server).
- A cue may have `repeat` (times it plays) and `delay` (ms, or an object with `min` and `max`).
- Counters start again in every new document (reload, `goto`, a full page load), unless `count` is `tab`. Each page counts alone.
- To assert a loading state, give the cue a `delay` such as 1000.
- Other values of `pick`: `random` (cue `weight`), `call` (cue `calls`), `time` (cue `time`). `calls` and `time` are ranges with `from` and `to`, ends included: calls count from 1, time is ms since the first call. With `call` and `time`, the first cue that fits plays (one without a range always fits), none means the real server, and `repeat` and `after` do nothing.

Cue `type`:

- `response`: `status` (200 to 599, required), `headers` (an object, name to value), and at most one of `json`, `text`, `base64`. `json` sets the JSON content type, `text` sets none. Status 204, 205 and 304 send no body.
- `fault`: `kind` is `network-error` or `block` (the request fails), `timeout` (no answer until the page aborts) or `cut-body` (needs `bytes`; the body breaks off after them). `cut-body` may have `json`, `text` or `base64`, and then `status` and `headers`. Without a body it calls the real server and cuts that answer.
- `real`: this call goes to the real server.

A mock's own `response` field is not an answer: it changes what the real server sends. For a made-up answer use a `response` cue.

## Scenes

A scene named by id or exact name is switched on and all others off; mocks without a scene stay as saved.

```ts
const stage = await stubstage(page, { file: 'shop.stubstage.json', scene: 'offline' });
```

## Log

`entries` has one item for each fetch, XHR, EventSource or WebSocket request, oldest first: `method`, `url` (full address, secret query values masked), `who`, `status` (`response` and `stream` cues only), `mock.id` and `mock.cue` (when a mock matched; counted from 1), `scene` (`id` and `name`). It keeps them across reloads (the newest 1,000 of each page).

`who` says who answered:

- `mock`: a mock of the file, also for a `timeout` fault or a request cancelled during `delay`.
- `real`: the real server.
- `missed`: meant for a mock that was not ready, so the real server answered.
- `aborted`: the page stopped the request before a cue was chosen.

Assert the whole list of one path: `entries.every(...)` passes on an empty log. `warnings` lists mocks that are skipped as a whole, and redirect, query and header changes that cannot be made.

## Gaps

Chromium only.

- Requests inside web workers, shared workers and service workers get no mocked answers.
- Only fetch, XHR, EventSource and WebSocket are mocked. Not the HTML page, images and other files, form posts, `sendBeacon` or server-side requests.
- `about:blank`, `page.setContent` pages and popups of a mocked page are not mocked. Open a page from a local server; for popups pass the context.
- A request a mock answers itself (not `real`, not `cut-body` without a body) is not in `page.on('request')`, `waitForResponse`, traces or HAR. Use the log.
- Redirects and header changes apply to every site the page asks. Check a file that is not yours first.

## More

Streams (`stream` cues for fetch and EventSource), WebSocket (`stream` cues of kind `websocket`) and changes to real requests and responses (the mock's `request` and `response` fields): see https://github.com/pkawula/stubstage/blob/main/docs/FORMAT.md
