# Mock file format, version 1

One JSON file holds `version`, `mocks` and `scenes`. Order of `mocks` is priority (first active match wins). Bodies are data only: no field holds code or templates. Unknown fields are refused (except a top-level `$schema`). The loader adds no defaults.

The committed JSON Schema is `packages/core/schema/mock-file.v1.schema.json`, generated from the Valibot schema in `packages/core/src/format.ts` (the single source). A test fails when they differ; refresh with `UPDATE_SCHEMA=1 pnpm test`. Rules a JSON Schema cannot express (repeated ids, scene exists, regex support, one-of rules) are enforced only by the loader.

## Parts

- **Scene**: `id`, `name`, `enabled`.
- **Mock**: `id`, `name`, `enabled`, optional `sceneId` (one scene at most), `match`, and at least one of `sequence`, `request`, `response`.
- **match** (all given conditions must hold): `methods`, `url`, `query`, `headers`, `body`, `pageUrl`.
  - `url`, `pageUrl`: `{ type: exact | contains | wildcard | regex | param, value }`.
  - `query`, `headers`: name -> `{ equals, contains, regex, present, absent }`.
  - `body`: `{ equals, contains, regex, json }`.
- **sequence**: `pick` (`order | random | call | time`), optional `after` (`last | loop | real`), `count` (`page | tab`), `counterBy` (`path` or a query key), `cues` (1 or more).
- **Cue**: optional `repeat`, `weight`, `calls` {from,to}, `time` {from,to} (ms), `delay` (ms, or {min,max}), and `type`:
  - `response`: `status` 200-599, `headers`, one of `json`, `text`, `base64`.
  - `stream`: `kind` (`fetch | eventsource | websocket`), `steps` (`send`, `wait`, `close`, `error`, `reconnect`, `receive`), `end` (`close | error | never`); `fetch` also needs `format` (`sse | ndjson | plain`), may have `status`, `headers`; websocket may have `real: true`.
  - `fault`: `kind` `network-error | timeout | block | cut-body` (`cut-body` needs `bytes`; it may also have `status`, `headers` and one of `json`, `text`, `base64` as its own body; `status` or `headers` without a body are refused on load, with the path).
    - `network-error` and `block` look the same to the page (`TypeError: Failed to fetch`); only the name differs for the log. `timeout` never answers until the page aborts.
    - `cut-body` with a body: the page gets `status` (200 by default), `headers` and the first `bytes` bytes of that body, without calling the server. Without a body: the real response is cut after `bytes` bytes. Then reading fails with a `TypeError` (also when `bytes` is at least the body length, after the whole body).
  - `real`: send to the real server.
- **request**: `body` change, `headers` ops, `redirect`, `replaceUrl` {find, with}, `query` {set, remove}.
- **response**: `status`, `body` change, `headers` ops.
- **Body change**: `{type: replace, json|text|base64}`, `{type: json-patch, ops}`, `{type: merge-patch, patch}`.
- **Header op**: `{op: add|set|remove, name, value}` (no value for `remove`).

Regex (any `regex` field) runs on a linear-time engine: max 1,000 characters, no lookaround, no backreferences.

## How a mock plays (fetch)

1. The first active mock whose conditions hold and whose options are all supported is used. A body condition is read only when the mock's other conditions hold; `FormData`, `ReadableStream` and unreadable bodies do not match.
2. Its sequence picks a cue. A mock without a sequence goes to the real server.
3. The cue's `delay` runs first (any length; a random delay is evenly spread between `min` and `max`), then the cue plays.
4. `request` changes apply only when the request goes to the real server, `response` changes only to a real response. A body change that cannot be made (not JSON, bad path, failed `test`; JSON Patch is all or nothing) leaves that body as it is and reports a note (mock id and reason). GET and HEAD requests are sent unchanged with a note. A JSON `replace` sets `content-type: application/json` unless the page set one; patches keep the page's. Outdated `content-length` and `content-encoding` are dropped from a changed response body. Opaque responses and real failures are unchanged.

Not supported yet, so the mock is skipped (the test API says "not supported yet"): `stream` cues of kind `fetch` and `eventsource` (issues 18, 19). `stream` cues of kind `websocket` play (next section). Everything else in the format plays.

### Redirects and headers (network changes)

`request.headers`, `request.redirect`, `request.replaceUrl`, `request.query` and `response.headers` are made by Chrome's own rules on real `fetch` and XHR requests from allowed sites that are on. A response cue sends nothing, so nothing applies.

- **Address**: `redirect` goes to a full http(s) address (its own `query` changes are applied to it). `replaceUrl` changes the first place `find` is in the address. `query.remove` removes all values of a name; `query.set` removes them and adds one at the end. Names are compared as Chrome writes them, so `%61` is not `a`; Chrome also writes `?x` as `?x=`.
- **Headers**: ops are done in order; `add` after `set` gives both, after `remove` it sets. All headers Chrome allows can be changed, also `Authorization`, `Cookie` and security headers (the import preview marks them).
- **Conditions**: only `methods`, `url` and `pageUrl`. `pageUrl` may not need a port, path or query, because Chrome rules see only the host of a page: use `/*`, a wildcard that ends right after the host (`http://app.test*`, `*://app.test*`) or `contains` with a host. `http://app.test/*` is refused: the rule would also fit `http://app.test:8080/`. Methods outside GET, HEAD, POST, PUT, PATCH, DELETE, CONNECT cannot be picked.
- **Skipped as a whole**, with a reason in the test API and panel: any other condition; a request `add` Chrome cannot do (it can for Accept, Cookie, Cache-Control and similar list headers, not for Authorization or custom ones); a header name or value that is not valid; a redirect that is not http(s) or fits its own `url`; `replaceUrl` with another address change, with a regex `url`, with `find` outside the fixed text of `url`, or with `with` containing `find`; header changes with `replaceUrl` when `url` names no host (exact, wildcard, param); header changes with `query` when `url` looks at the query (`contains`, `regex` or a `?`).
- **Several mocks**: when two may fit the same request and change the address or the same header in the same direction, both show a clash and the earlier one wins (a later `add` to that header is left out everywhere, because Chrome would add both). Different headers combine.

### Sequences

- **`order`** (default): each cue plays `repeat` times (1 by default), then `after` applies: `last` (default) stays on the last cue, `loop` starts again, `real` goes to the real server.
- **`random`**: each cue is drawn by `weight` (1 by default). Weight 0 never plays; if all are 0 the request goes to the real server.
- **`call`** and **`time`**: the first cue whose `calls` range (call number, counted from 1) or `time` range (ms since this counter's first call) fits plays; both ends are included and a cue without the range always fits. If none fits, the request goes to the real server. `repeat` and `after` are ignored outside `order`.
- **`counterBy`**: with `path`, each path has its own counter; with another name, each value of that query key does (a missing key is the empty value). Fetch and XHR of a page share the counters. Calls made at the same time each get their own cue.
- **`count`**: `page` (default) counts per page and frame, and restarts on reload. `tab` is kept per browser tab: it survives a reload and a service worker stop, is shared by the tab's frames, differs between tabs and goes when the tab closes. If the tab counter does not answer within 1 s, the request goes to the real server and the `!` shows.
- An edited, removed or switched-off mock starts again (page and tab counters); an unchanged one does not. The extension can also start one mock, or all, of a tab again without a reload (the side panel has "Start all from cue 1" and, in the editor, "Start from cue 1").
- A sync XHR cannot wait: it skips a mock whose next cue has a delay or is a `timeout` fault, or that uses `count: tab`, and tries the next one (no `!`).

Mocked responses do not imitate `type`, CORS checks or cookies (`Set-Cookie` has no effect). Browsers may slow timers in hidden tabs, so delays can run longer there.

## How a mock plays (WebSocket)

A **WebSocket mock** is a mock whose sequence has at least one `stream` cue with `kind: websocket`. It plays only for `new WebSocket(...)`; fetch and XHR never use it, and a socket never uses a mock without a websocket cue.

1. The address is the `ws:` or `wss:` address (`http:` and `https:` become `ws:` and `wss:`, as in the browser). The first active WebSocket mock whose `url`, `pageUrl` and `query` conditions hold is used. The method counts as `GET`, `headers` conditions see no headers (so only `absent` can hold), and a `body` condition never matches. No mock fits, or mocks arrived and there are none: the browser's own socket is made with the page's own arguments, untouched, and the log gets one `real` entry.
2. Each new connection is one call: `order`/`random`/`call`/`time`, `repeat`, `after`, `counterBy` and `count: page|tab` work as for fetch. A `real` cue (also `after: real`, or no cue that fits) passes the socket through as in step 1. `fault`: `network-error` and `block` give `error` then `close` with 1006 (not clean), without connecting; `timeout` keeps the socket CONNECTING until the page closes it. The cue's `delay` delays `open`.
3. A `stream` cue plays its `steps` in order after `open`. Every event is its own task, never inside the constructor, `send()` or `close()`. `send` gives a `message`: `text` as a string, `base64` as a `Blob` (`binaryType` `blob`, the default) or an `ArrayBuffer` (`binaryType` `arraybuffer`, read when the message is sent); `origin` is the address's origin. `wait` pauses `ms` from the previous step. `receive` waits, with no limit, for a page message that satisfies `match` (`equals`, `contains`, `regex`; all that are given must hold; text as it is, binary as its base64 text), then sends `reply` (if any) and goes on. Page messages since the last `receive` (or `open`) are checked in order; those that do not match are dropped. Replies are in order, one per `receive` step. `close` closes with `code` and `reason` (without `code`: 1005 and an empty reason), clean; later steps do not run. A `close` code outside 1000-4999 skips the whole mock at play time (the test API gives the reason "close code must be 1000-4999"). `error` fires `error`, then `close` with 1006, not clean. When the steps run out, `end` applies: `close` closes with 1000, `error` as the `error` step, `never` keeps the socket open until the page closes it.
4. The page's `close(code, reason)` checks its arguments as the browser does (`InvalidAccessError`, `SyntaxError`), then ends the script: `close` fires with the page's code (1005 without). Closing before `open` gives `error` then `close` 1006. `send()` while CONNECTING throws `InvalidStateError`; after closing it is ignored and adds to `bufferedAmount`. The `protocol` of a mocked socket is the first protocol the page asked for, or an empty string.
5. `real: true` opens the real socket to the same address and protocols. The page sees its open, messages, errors and close, and every page `send()` reaches the server (also messages a `receive` matched). The steps start after the real `open`; their messages (and replies) are added for the page only. A `close`, `error` or `end` of the script closes the real socket too (the code is passed only when it is 1000 or 3000-4999). A close of the real socket ends the script.
6. A WebSocket mock with a cue of another type (`response`, `cut-body`, a `fetch` or `eventsource` stream) or with `request` or `response` changes is skipped (the test API says why), and the next mock is tried.
7. Mocks that have not arrived: the socket stays CONNECTING until they do, or 300 ms pass; then it goes through to the real server and the `!` shows. A `close()` in that time acts as closing before `open`, and the log says `aborted`.

The request log has one entry per socket (`kind: websocket`, method `GET`, masked address, who, mock and cue); message contents are never logged. Not covered: WebSockets in workers, `WebSocketStream`, socket.io long-polling, automatic Engine.IO ping and pong (script them). Events the page script makes are not `isTrusted`.

## Files: export and import

Export writes a valid version 1 file without `$schema`: one mock (with its scene), one scene (with its mocks) or everything, keeping order and on/off state. Equal data gives equal bytes: UTF-8, 2-space indent, LF, one final newline; fields in the order of the Valibot schema, JSON bodies and header, query names sorted by key, arrays in their order. Header values and bodies are written as they are, so check for secrets before sharing.

Import accepts a file of at most 10 MB with no `__proto__` key anywhere, then loads it as above (up to 50 errors, each with a path). Items are matched by `id`: new, same or different. New items are added (or skipped); same items are skipped; different items are replaced in place, added as a copy with a new id (the name gets " (copy)"), or skipped. A copied scene takes its mocks along; a mock whose scene is skipped and missing is added without a scene. The file's `enabled` values are kept. A file with nothing in it says "Nothing to import".

## Mocks made from the request log

The side panel's "Create mock" turns a logged request into a normal version 1 mock, so the file format does not change: `enabled: false`, `match.methods` with that method, `match.url` of type `exact` with the origin and path of the request (no query, so any query matches), and a sequence of one `response` cue with `status: 200` and `text: ''`. It is saved like any other mock and opens in the side panel's editor, or shows the store's errors if it is refused. The side panel's mock list, scenes, editor and Import tab only read and write this format through the store; they add no field. The editor's form shows name, scene, methods, address, `pick`, `after`, `count`, `counterBy`, cues (response, fault, real) and request body and response status and body changes; everything else (query, header, body and page conditions, redirect, replaceUrl, query and header changes, stream cues) is kept as it is and edited in the JSON view. An unsaved draft is kept only in session storage, never in the file. The log itself (and the off list of sites, which only says which sites are paused) is not part of the format and is never saved to a file (see `docs/ARCHITECTURE.md`, "Request log").

## Versions

A file with a newer version is refused with a message to update Stubstage. An older one runs registered migration steps in order, then is validated. v1 is the first version, so none exist yet.

## Example

```json
{
  "$schema": "./mock-file.v1.schema.json",
  "version": 1,
  "scenes": [{ "id": "s1", "name": "Checkout down", "enabled": true }],
  "mocks": [
    {
      "id": "m1",
      "name": "Orders flaky",
      "enabled": true,
      "sceneId": "s1",
      "match": {
        "methods": ["GET"],
        "url": { "type": "param", "value": "/api/orders/:id" },
        "headers": { "Authorization": { "present": true } }
      },
      "sequence": {
        "pick": "order",
        "after": "last",
        "count": "page",
        "cues": [
          { "type": "response", "status": 200, "json": { "ok": true } },
          { "type": "response", "status": 503, "text": "down", "delay": { "min": 100, "max": 300 } }
        ]
      }
    },
    {
      "id": "m2",
      "name": "Patch profile",
      "enabled": false,
      "match": { "url": { "type": "contains", "value": "/profile" } },
      "response": { "status": 200, "body": { "type": "merge-patch", "patch": { "plan": "free" } } }
    }
  ]
}
```
