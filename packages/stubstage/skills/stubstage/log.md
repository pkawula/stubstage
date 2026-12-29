# The log and the gaps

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
