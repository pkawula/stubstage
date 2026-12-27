---
name: stubstage
description: Use Stubstage to mock API answers for QA of a page or in a Playwright test (errors, delays, sequences, scenes), through the `stubstage` npm package, `stubstage open` or the Stubstage MCP server, and check the log. Use when a page or test needs chosen answers from fetch or XHR instead of the real server, when Stubstage MCP tools are used, or to write, edit or import (HAR, OpenAPI) a Stubstage mock file (`.stubstage.json`).
---

# Stubstage: mocks for tests and QA

The `stubstage` package plays a mock file (JSON) in a Playwright page, Chromium only.

```sh
npm install --save-dev stubstage @playwright/test
npx playwright install chromium
```

Which one: a Playwright test for a check to run again; `open` for one page load; the MCP server to click through a page and change mocks.

For MCP, read `mcp.md` (next to this file) before you use it.

## QA with a test

1. Mock: write the file (below).
2. Run: `npx playwright test`.
3. Read the log: `await stage.log()`, after `expect` has seen the result.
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
- Pass a page, or a browser context to cover popups and later pages. One call per page or context (a second is refused); a page of a mocked context needs none.
- `file` is relative to where you run the tests, not to the test file.
- A bad file makes `stubstage` reject, naming each problem.

## QA with `open`

1. Mock. Check a file you wrote or edited with `npx stubstage validate <file>`.
2. Run: start `open` in the background and wait for its line.
3. Read the log: `log.json`, up to date within a second.
4. Assert: `ok` and empty `warnings` in the line; in `entries` of the log, each expected call with `who` and `status`.

```sh
rm -f open.json
npx stubstage open shop.stubstage.json http://localhost:3000 --log log.json > open.json &
until [ -s open.json ]; do sleep 1; done; sleep 2
cat open.json log.json
kill "$(node -p "require('./open.json').pid")"
```

- Options: `--scene <id or exact name>`, `--headed`. The line has `ok`, `url`, `status`, `scene`, `endpoint`, `log`, `pid` and `warnings`. `open` runs until the browser closes or `pid` gets SIGTERM.
- `open` only loads the page. To click in it, let Playwright MCP join with `--endpoint` and the `endpoint` value (it gives control of the browser); `browser_close` ends the run.
- `--log` replaces only an empty file or earlier log.
- `npx stubstage list <file>` shows scenes and mocks. `validate`, `list` and `import` print one JSON line. Exit codes: 0 done, 1 bad file, scene or `--only` (`error.code`, `problems`), 2 wrong usage, 3 `open` or writing failed.
- `npx stubstage mcp <file>` starts MCP.

## Import a HAR or OpenAPI file

```sh
npx stubstage import shop.har shop.stubstage.json --only "GET /api/products" --on
```

- Adds a new scene of mocks; makes the file if needed. Needs version 0.4.0 or newer.
- New mocks are off without `--on`. Repeat `--only` for more; without it, all come in. Path: as in the OpenAPI file; for a HAR, no host or query.
- Mocks already in the file come first and win for the same request.
- HAR mocks answer only on the recorded site; secrets are removed. Nothing is downloaded: `$ref`s to other files are in `skipped`.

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
- The first active mock whose conditions all hold wins, so put narrow mocks first. No match: the real server answers.
- A mock is active when it and its scene, if any, are on.

### match

`methods`, `url`, `query`, `headers`, `body`, `pageUrl`; an omitted one accepts anything.

- `url` and `pageUrl` take `type` and `value`. Types:
  - `exact` and `wildcard` (`*`): a value starting with `/` is compared with the path on any site, else with the full address. The query counts only if the value has `?`.
  - `contains` and `regex`: on the full address with its query. Regex has no lookaround or backreferences.
  - `param`: a path such as `/api/users/:id`.
- `query` and `headers`: each name has one or more of `equals`, `contains`, `regex`, `present` (true), `absent` (true).
- `headers` on fetch and XHR sees only headers the page code set, not the browser's own (`Cookie`, `User-Agent`, `Referer`, `Origin`, `Accept`): `absent` on `cookie` always holds, `present` never.
- `body`: one or more of `equals`, `contains`, `regex`, `json`; all given must hold. `json`: each listed key must be there with that value (objects may have more keys, arrays must be equal).

### sequence and cues

`pick` is required, normally `order`: each matching request takes the next cue. Double fetches and retries count too.

- `after` (when cues run out): `last` (default, repeats the last cue), `loop`, `real` (real server).
- A cue may have `repeat` (times it plays) and `delay` (ms, or an object with `min` and `max`).
- Counters start again in every new document (reload, `goto`) unless `count` is `tab`. Each page counts alone.
- For a loading state, use `delay`, such as 1000.
- Other values of `pick`: `random` (cue `weight`), `call` (cue `calls`), `time` (cue `time`). `calls` and `time` are ranges with `from` and `to`, ends included: calls count from 1, time is ms since the first call. With `call` and `time`, the first cue that fits plays (one without a range always fits; none: the real server), and `repeat` and `after` do nothing.

Cue `type`:

- `response`: `status` (200 to 599, required), `headers` (an object, name to value), and at most one of `json`, `text`, `base64`. `json` sets the JSON content type, `text` none. 204, 205 and 304 send no body.
- `fault`: `kind` is `network-error` or `block` (the request fails), `timeout` (no answer until the page aborts) or `cut-body` (needs `bytes`; the body ends after them). `cut-body` may have `json`, `text` or `base64`, and then `status` and `headers`; without a body it cuts the real answer.
- `real`: goes to the real server.

A mock's own `response` field is not an answer (use a `response` cue): it changes what the real server sends.

## Scenes

A scene named by id or exact name is switched on and all others off; mocks without a scene stay as saved.

```ts
const stage = await stubstage(page, { file: 'shop.stubstage.json', scene: 'offline' });
```

## Log

`entries` has one item for each fetch, XHR, EventSource or WebSocket request, oldest first: `method`, `url` (full address, secret query values masked), `who`, `status` (`response` and `stream` cues only), `mock.id` and `mock.cue` (from 1) when a mock matched, `scene` (`id`, `name`). Reloads keep them (the newest 1,000 of each page).

`who` says who answered:

- `mock`: a mock of the file, also for a `timeout` fault or a request cancelled during `delay`.
- `real`: the real server.
- `missed`: the mock was not ready, so the real server answered.
- `aborted`: the page stopped it before a cue was chosen.

Assert the whole list of one path: `entries.every(...)` passes on an empty log. `warnings` lists mocks skipped as a whole, and redirect, query and header changes that cannot be made.

## Gaps

- Only fetch, XHR, EventSource and WebSocket are mocked. Not the HTML page, other files, form posts, `sendBeacon`, server-side requests or requests in web, shared and service workers.
- `about:blank`, `page.setContent` pages and popups of a mocked page are not mocked. Use a local server; for popups pass the context.
- A request a mock answers itself (not `real`, not `cut-body` without a body) is not in `page.on('request')`, `waitForResponse`, traces or HAR. Use the log.
- Redirects and header changes apply to every site. Check a file that is not yours first.

## More

Streams and WebSocket (`stream` cues) and changes to real traffic (`request`, `response`): see https://github.com/pkawula/stubstage/blob/main/docs/FORMAT.md
