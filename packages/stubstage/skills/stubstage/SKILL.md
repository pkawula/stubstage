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
- Pass a page, or a browser context to cover every page opened later and popups. One call for each; a second call is refused.
- `file` is relative to the working directory (where you run the tests), not to the test file.
- A bad file makes `stubstage` reject with each problem and its path in the file. This is how to check a file.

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
- `body`: `equals`, `contains`, `regex`, or `json` (the listed object keys must be in the body; arrays must be equal).

### sequence and cues

`pick` is required, normally `order`: each matching request takes the next cue. Every request counts, also a double fetch of a dev build or an automatic retry.

- `after` (when the cues are used up): `last` (default, repeats the last cue), `loop`, `real` (real server).
- A cue may have `repeat` (times it plays) and `delay` (ms, or an object with `min` and `max`).
- Counters restart on reload, unless the sequence has `count` set to `tab`.
- Other values of `pick`: `random` (cue `weight`), `call` (cue `calls`), `time` (cue `time`); `calls` and `time` are ranges with `from` and `to`.

Cue `type`:

- `response`: `status` (200 to 599, required), `headers`, and at most one of `json`, `text`, `base64`. `json` sets the JSON content type.
- `fault`: `kind` is `network-error` or `block` (the request fails), `timeout` (no answer until the page aborts) or `cut-body` (also needs `bytes`; the body breaks off).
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

`await stage.log()` returns an object with `entries`, one for each fetch, XHR, EventSource or WebSocket request, oldest first: `method`, `url` (secret query values are masked), `who`, `status`, `mock.id`, `mock.cue` (counted from 1), `scene`.

`who` says who answered:

- `mock`: a mock of the file.
- `real`: the real server.
- `missed`: meant for a mock that was not ready, so the real server answered.
- `aborted`: the page stopped the request first.

Wait for the UI with `expect` before you read the log. Assert `who` is `mock`, so a mock that did not match cannot pass unseen. Also read `stage.warnings`: it lists what cannot be applied.

## Gaps

- Chromium only.
- Requests inside web workers, shared workers and service workers get no mocked answers.
- The HTML page itself is not mocked, only the requests it makes.
- `about:blank` and `page.setContent` pages are not mocked. Open a page from a local server.
- Popups of a page are not mocked: pass the context.
- Mocked requests never reach the network: they are not in `page.on('request')`, `waitForResponse`, traces or HAR. Use the log.
- Redirects and header changes in a file apply to every site the page asks. Check a file that is not yours before you use it.

## More

- Streams (`stream` cues for chunked fetch and EventSource answers): see https://github.com/pkawula/stubstage/blob/main/docs/FORMAT.md
- WebSocket (`stream` cues of kind `websocket`): see https://github.com/pkawula/stubstage/blob/main/docs/FORMAT.md
- Changes to real requests and responses (the mock's `request` and `response` fields): see https://github.com/pkawula/stubstage/blob/main/docs/FORMAT.md
