# Mock file

`shop.stubstage.json`, used by the test in `playwright.md`. Copy the shape of a real answer you can see (call the API or read a saved answer), and make one scene for each test case.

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

## match

`methods`, `url`, `query`, `headers`, `body`, `pageUrl`; an omitted one accepts anything.

- `url` and `pageUrl` take `type` and `value`. Types:
  - `exact` and `wildcard` (`*`): a value starting with `/` is compared with the path on any site, else with the full address. The query counts only if the value has `?`.
  - `contains` and `regex`: on the full address with its query. Regex has no lookaround or backreferences.
  - `param`: a path such as `/api/users/:id`.
- `query` and `headers`: each name has one or more of `equals`, `contains`, `regex`, `present` (true), `absent` (true).
- `headers` on fetch and XHR sees only headers the page code set, not the browser's own (`Cookie`, `User-Agent`, `Referer`, `Origin`, `Accept`): `absent` on `cookie` always holds, `present` never.
- `body`: one or more of `equals`, `contains`, `regex`, `json`; all given must hold. `json`: each listed key must be there with that value (objects may have more keys, arrays must be equal).

## sequence and cues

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

## More

Streams and WebSocket (`stream` cues) and changes to real traffic (`request`, `response`): see https://github.com/pkawula/stubstage/blob/main/docs/FORMAT.md
