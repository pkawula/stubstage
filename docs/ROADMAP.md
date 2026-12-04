# Roadmap

Phases run in order, with no dates or estimates. The website (phase 5) may run beside phases 2 to 4. v1 is phases 0 to 6.

- Board: https://github.com/users/pkawula/projects/2
- Designs (private): https://claude.ai/artifact/4RvDdGsTqpPGEYPnF3jafd

## 0. Proof

Prove that the first request on page load can be mocked.

- [Set up the extension project](https://github.com/pkawula/stubstage/issues/1)
- [Prove the first request can be mocked](https://github.com/pkawula/stubstage/issues/2)

## 1. Core mocking

Rules, matching, sequences, faults, side panel and log.

- [Define the mock file format](https://github.com/pkawula/stubstage/issues/3)
- [Save mocks and scenes](https://github.com/pkawula/stubstage/issues/4)
- [Turn Stubstage on for one site](https://github.com/pkawula/stubstage/issues/5)
- [Match requests](https://github.com/pkawula/stubstage/issues/6)
- [Mock fetch](https://github.com/pkawula/stubstage/issues/7)
- [Mock XMLHttpRequest](https://github.com/pkawula/stubstage/issues/8)
- [Play responses in sequence](https://github.com/pkawula/stubstage/issues/9)
- [Delays, failures and blocking](https://github.com/pkawula/stubstage/issues/10)
- [Change the request body](https://github.com/pkawula/stubstage/issues/11)
- [Redirect requests and change headers](https://github.com/pkawula/stubstage/issues/12)
- [Build the side panel](https://github.com/pkawula/stubstage/issues/13)
- [Build the popup and toolbar badge](https://github.com/pkawula/stubstage/issues/14)
- [Show who answered each request](https://github.com/pkawula/stubstage/issues/15)
- [Export and import mocks as JSON](https://github.com/pkawula/stubstage/issues/16)
- [Keep page and extension apart](https://github.com/pkawula/stubstage/issues/17)

## 2. Streams

Mock streamed replies, live events and WebSockets.

- [Stream a fetch response](https://github.com/pkawula/stubstage/issues/18)
- [Mock EventSource](https://github.com/pkawula/stubstage/issues/19)
- [Mock WebSocket](https://github.com/pkawula/stubstage/issues/20)
- [Build the stream editor](https://github.com/pkawula/stubstage/issues/21)

## 3. Import and API checks

Record traffic, import HAR and API files, check mocks.

- [Record a page into mocks](https://github.com/pkawula/stubstage/issues/22)
- [Import HAR files](https://github.com/pkawula/stubstage/issues/23)
- [Import OpenAPI files](https://github.com/pkawula/stubstage/issues/24)
- [Import AsyncAPI and OpenAPI 3.2 streams](https://github.com/pkawula/stubstage/issues/25)
- [Check mocks against the API file](https://github.com/pkawula/stubstage/issues/26)
- [Generate sample data without AI](https://github.com/pkawula/stubstage/issues/27)
- [Build the import screen](https://github.com/pkawula/stubstage/issues/28)

## 4. AI with your own key

Generate checked test scenarios. Keys stay on the computer.

- [Keep API keys on the user’s computer](https://github.com/pkawula/stubstage/issues/29)
- [Connect AI providers](https://github.com/pkawula/stubstage/issues/30)
- [Sign in with OpenRouter](https://github.com/pkawula/stubstage/issues/31)
- [Use a model on this computer](https://github.com/pkawula/stubstage/issues/32)
- [Show what will be sent to the AI](https://github.com/pkawula/stubstage/issues/33)
- [Generate test scenarios](https://github.com/pkawula/stubstage/issues/34)
- [Review AI scenarios](https://github.com/pkawula/stubstage/issues/35)

## 5. Website

Landing page, docs, articles, playground.

- [Set up the website](https://github.com/pkawula/stubstage/issues/36)
- [Build the landing page](https://github.com/pkawula/stubstage/issues/37)
- [Build the playground](https://github.com/pkawula/stubstage/issues/38)
- [Write the docs](https://github.com/pkawula/stubstage/issues/39)
- [Add articles and comparison pages](https://github.com/pkawula/stubstage/issues/40)
- [Count visits without cookies](https://github.com/pkawula/stubstage/issues/41)

## 6. v1 launch

Hardening, store listing, open source, marketing launch.

- [Test v1 on real apps](https://github.com/pkawula/stubstage/issues/42)
- [Review security and privacy](https://github.com/pkawula/stubstage/issues/43)
- [Prepare the Chrome Web Store listing](https://github.com/pkawula/stubstage/issues/44)
- [Open the source code](https://github.com/pkawula/stubstage/issues/45)
- [Try it with 10 people](https://github.com/pkawula/stubstage/issues/46)
- [Launch on Hacker News and Product Hunt](https://github.com/pkawula/stubstage/issues/47)
- [Accept donations](https://github.com/pkawula/stubstage/issues/48)

## 7. After v1

Nothing in v1 depends on these.

- [Use mocks in Playwright tests](https://github.com/pkawula/stubstage/issues/49)
- [Support Firefox](https://github.com/pkawula/stubstage/issues/50)
- [Match GraphQL by operation](https://github.com/pkawula/stubstage/issues/51)
- [Explore cloud workspaces](https://github.com/pkawula/stubstage/issues/52)
- [Decide on paid built-in AI](https://github.com/pkawula/stubstage/issues/53)

## Decisions

| Topic | Choice |
|---|---|
| Audience | Anyone who builds, maintains or tests web products |
| Price | Free in v1, donations welcome. Paid built-in AI is decided after v1 |
| API keys | Never leave the user's computer except to call the chosen AI provider. See [KEY-STORAGE.md](KEY-STORAGE.md) |
| Code | AGPL-3.0, published at launch. Private until then |
| Extension | WXT, React, TypeScript. Side panel and popup. Access per site |
| Browsers | Chromium in v1, Firefox after |
| Website | Astro on Cloudflare: landing page, docs, articles, playground |
| Tracking | None in the extension. Cookie-free counts on the website |
| Team sharing | JSON files in git. Cloud is explored after v1 |
| Publisher | Piotr, as an individual. Domain: stubstage.com |

## Known limits

- Mocked requests do not show in DevTools Network. Stubstage has its own log.
- Web workers and the HTML page itself are not mocked.
- If rules load too slowly, a request goes to the real server and a warning shows.
