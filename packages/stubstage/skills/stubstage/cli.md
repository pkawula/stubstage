# Stubstage on the command line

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
