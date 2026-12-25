# Stubstage MCP server

For QA of a running page: change mocks while it is open, click through it, and read which requests they answered. `stubstage mcp` starts the mocked browser. Playwright MCP drives the page.

## Set up

In the project, with `stubstage` and `@playwright/test` installed. Claude Code:

```sh
claude mcp add stubstage -- npx stubstage mcp mocks.stubstage.json --name stubstage
claude mcp add playwright -- npx @playwright/mcp@latest --endpoint stubstage
```

Codex CLI:

```sh
codex mcp add stubstage -- npx stubstage mcp mocks.stubstage.json --name stubstage
codex mcp add playwright -- npx @playwright/mcp@latest --endpoint stubstage
```

- `--name` and `--endpoint` take the same name.
- `mocks.stubstage.json` is the one file the server uses. The first mock creates it; its folder must exist.
- `--headed` shows the browser. New servers usually show up only in a new agent session.
- `mcp` needs a version newer than 0.2.0. If `npx stubstage mcp` answers `Unknown command`, update the package (`npm install --save-dev stubstage@latest`). If it is still unknown, use a test or the command line.
- If the MCP tools are not available, use a test or the command line (`SKILL.md`). Do not wait for them.

## Tools

| Tool | Arguments |
| --- | --- |
| `open_browser` | none |
| `list_mocks` | none (scenes and mocks, 50 a page, no bodies), `offset`, or `id` for one whole mock |
| `create_mock` | `mock`, `before` (a mock id; else it goes last) |
| `update_mock` | `id`, then any of `name`, `enabled`, `sceneId`, `match`, `sequence`, `request`, `response`. Each replaces the whole field, null removes an optional one |
| `delete_mock` | `id` |
| `switch_scene` | `scene` (id or exact name; it goes on, all others off; null: all off) |
| `read_log` | `url` (part of the address), `status`, `unmatched`, `limit` (1 to 100, default 20), `cursor` (the `next` of an answer) |
| `validate_file` | none, or `path` of another file |

Each answer has `ok`; a failure has `error` with `code` and `message`, and changes nothing unless its message says the change is in the file. Changes are written to the mock file and reach open pages without a reload. `live` false means no browser is open: only the file changed.

## QA flow

Call `open_browser` before the first `browser_navigate`, and again after `browser_close` (it closes the mocked browser; the next one has an empty log). Example: the product list must show an error, then recover.

1. Mock: `list_mocks`, then `create_mock`. `mock` has the fields of one item of `mocks` in `SKILL.md`; `id` and `enabled` may be left out. Give it one `response` cue with `status` 500. The first match wins, so use `before` to get ahead of a mock that matches the same request.
2. Run: `open_browser`, `browser_navigate`, `browser_snapshot` to see the error. Then `update_mock` with a new `sequence` (status 200, the body in the shape of a real answer) and click Retry. Do not turn the mock off instead: then the real server answers. A changed mock starts again at cue 1.
3. Read the log: `read_log` with `url` `/api/products`, after the last page action.
4. Assert: newest first, so the first entry is `who` `mock` with `status` 200, and an older one `mock` with 500. The `warnings` of the tools are empty. Cite these entries in your answer.

## Reading `read_log`

- Entries are newest first: `time`, `method`, `url`, `who`, `status`, `mock` (its id), `cue`, `reason` (why missed), `notes` (such as a change not made). `who` is as in `SKILL.md`.
- The answer also has `total` (all that pass the filters) and, when there are older ones, `next`.
- Only mocked answers have a `status`. A `status` filter leaves out real ones.
- `unmatched` true: requests no mock matched, sent to the real server.
- Mocked requests are not in the network list of Playwright MCP. Use `read_log`.

## Limits

- The endpoint gives control of the browser: any program of your user account can join it by its name.
- Two agents that change one file can undo each other's changes. Use two files.
- Close an open alert, confirm or prompt before you change a mock.
- No tool creates a scene or moves a mock. Edit the file; hand edits reach the browser with the next change.
- `NAME_IN_USE`: another browser has the name. Pass another one in `--name` and `--endpoint`.
