---
name: stubstage
description: Write a Stubstage mock file and use it to mock API answers in a Playwright test (errors, delays, sequences, scenes) with the `stubstage` npm package. Use when a Playwright test or script needs chosen answers from fetch or XHR instead of the real server, or when you edit a `.stubstage.json` file.
---

# Stubstage mocks in Playwright

A mock file is plain JSON. The `stubstage` package plays it in a Chromium page driven by Playwright, so the requests a page makes get the answers from the file. Install it next to `@playwright/test`.

## Test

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

- Call `stubstage` before `page.goto`. After a load, the mocks apply only from the next navigation or reload.
- Pass a page, or a browser context to cover every page opened later and popups. One call per page or context; a page of a mocked context needs none (a second call is refused).
- `file` is relative to the working directory (where you run the tests), not to the test file.
- A bad file makes `stubstage` reject with each problem and its path in the file.

## Mock file

`shop.stubstage.json`, used by the test above:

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

Conditions: `methods`, `url`, `query`, `headers`, `body`, `pageUrl`. An omitted one accepts anything.

- `url` and `pageUrl` take `type` and `value`. Types:
  - `exact` and `wildcard` (`*`): a value that starts with `/` is compared with the path on any site, else with the full address. The query counts only if the value has `?`.
  - `contains` and `regex`: tried on the full address with its query. Regex has no lookaround or backreferences.
  - `param`: a path such as `/api/users/:id`.
- `query` and `headers`: each name has one or more of `equals`, `contains`, `regex`, `present` (true), `absent` (true).
- `headers` on fetch and XHR sees only headers the page code set, not those the browser adds (`Cookie`, `User-Agent`, `Referer`, `Origin`, `Accept`). So `absent` on `cookie` always holds and `present` never does.
- `body`: one or more of `equals`, `contains`, `regex`, `json`; all given must hold. `json`: each listed key must be there with that value (objects may have more keys, arrays must be exactly equal).

### sequence and cues

`pick` is required, normally `order`: each matching request takes the next cue. Every request counts, also a double fetch of a dev build or an automatic retry.

- `after` (when the cues are used up): `last` (default, repeats the last cue), `loop`, `real` (real server).
- A cue may have `repeat` (times it plays) and `delay` (ms, or an object with `min` and `max`).
- Counters start again in every new document (reload, `goto`, a full page load), unless `count` is `tab`. Each page counts alone.
- To assert a loading state, give the cue a `delay` such as 1000 and `expect` the loading text before the result.
- Other values of `pick`: `random` (cue `weight`), `call` (cue `calls`), `time` (cue `time`). `calls` and `time` are ranges with `from` and `to`, ends included: calls count from 1, time is ms since the first call. With `call` and `time`, the first cue that fits plays (one without a range always fits), none means the real server, and `repeat` and `after` are ignored.

Cue `type`:

- `response`: `status` (200 to 599, required), `headers` (an object, name to value), and at most one of `json`, `text`, `base64`. `json` sets the JSON content type, `text` sets none. Status 204, 205 and 304 send no body.
- `fault`: `kind` is `network-error` or `block` (the request fails), `timeout` (no answer until the page aborts) or `cut-body` (needs `bytes`; the body breaks off after them). `cut-body` may have `json`, `text` or `base64`, and then `status` and `headers`. Without a body it calls the real server and cuts that answer.
- `real`: this call goes to the real server.

A mock's own `response` field (next to `sequence`) is not an answer: it changes what the real server sends. For a made-up answer use a `response` cue.

## Scenes

One scene for each situation of the app. To run a test with one scene, name it by id or exact name. It is switched on and all other scenes off; mocks without a scene stay as saved.

```ts
const stage = await stubstage(page, { file: 'shop.stubstage.json', scene: 'offline' });
```

With a context:

```ts
const stage = await stubstage(context, { file: 'shop.stubstage.json' });
const page = await context.newPage();
```

## Log

`await stage.log()` returns an object with `entries`, one for each fetch, XHR, EventSource or WebSocket request, oldest first: `method`, `url` (full address, secret query values masked), `who`, `status` (mocked `response` and `stream` cues only), `mock.id` and `mock.cue` (when a mock matched; counted from 1), `scene` (`id` and `name`). It keeps entries across reloads and navigations (the newest 1,000 of each page). The types `Stage`, `LogExport` and `LogExportEntry` are exported from `stubstage/playwright`.

`who` says who answered:

- `mock`: a mock of the file.
- `real`: the real server.
- `missed`: meant for a mock that was not ready, so the real server answered.
- `aborted`: the page stopped the request before a cue was chosen.

`mock` is logged when the cue is chosen, before `delay`: it is also the value for a `timeout` fault or a request cancelled during the delay.

Wait for the UI with `expect` before you read the log. Filter entries by path and assert the whole list with `who`, as the test above does: `entries.every(...)` passes on an empty log. Also assert `stage.warnings`. It lists mocks that are skipped as a whole, and redirect, query and header changes that cannot be made.

## Command line

Check a file you wrote or edited with `npx stubstage validate shop.stubstage.json`. `npx stubstage list shop.stubstage.json` shows its scenes and mocks. Each prints one JSON line. Exit codes: 0 done, 1 bad file or scene (`error.code`, `problems`), 2 wrong usage, 3 `open` failed.

To try a page without a test, run this in the background: `npx stubstage open shop.stubstage.json http://localhost:3000 --log log.json` (options `--scene`, `--headed`). It prints a line with `ok`, `url`, `status`, `scene`, `endpoint`, `log`, `pid` and `warnings`, then runs until the browser closes or `pid` gets SIGTERM. The log file holds the entries described above, and is the only place where mocked requests show. It replaces only an empty file or an earlier log. Playwright MCP joins with `--endpoint` and the `endpoint` value, which gives control of the browser; `browser_close` ends the run.

`npx stubstage mcp <file>` is an MCP server that changes mocks live: https://stubstage.com/docs/mcp.

## Gaps

- Chromium only.
- Requests inside web workers, shared workers and service workers get no mocked answers.
- Only fetch, XHR, EventSource and WebSocket are mocked. Not the HTML page, images, scripts, styles, form posts, navigations, `sendBeacon` or server-side requests (SSR).
- `about:blank` and `page.setContent` pages are not mocked. Open a page from a local server.
- Popups of a page are not mocked: pass the context.
- A request a mock answers itself (not `real`, not `cut-body` without a body) never reaches the network: it is not in `page.on('request')`, `waitForResponse`, traces or HAR. Use the log.
- Redirects and header changes in a file apply to every site the page asks. Check a file that is not yours before you use it.

## More

- Streams (`stream` cues for chunked fetch and EventSource answers): see https://github.com/pkawula/stubstage/blob/main/docs/FORMAT.md
- WebSocket (`stream` cues of kind `websocket`): see https://github.com/pkawula/stubstage/blob/main/docs/FORMAT.md
- Changes to real requests and responses (the mock's `request` and `response` fields): see https://github.com/pkawula/stubstage/blob/main/docs/FORMAT.md
