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
  - `fault`: `kind` `network-error | timeout | block | cut-body` (`cut-body` needs `bytes`).
  - `real`: send to the real server.
- **request**: `body` change, `headers` ops, `redirect`, `replaceUrl` {find, with}, `query` {set, remove}.
- **response**: `status`, `body` change, `headers` ops.
- **Body change**: `{type: replace, json|text|base64}`, `{type: json-patch, ops}`, `{type: merge-patch, patch}`.
- **Header op**: `{op: add|set|remove, name, value}` (no value for `remove`).

Regex (any `regex` field) runs on a linear-time engine: max 1,000 characters, no lookaround, no backreferences.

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
