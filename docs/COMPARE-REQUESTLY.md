# Requestly facts for the comparison page

The published table is `apps/website/src/content/compare/requestly.yaml`; recheck it with `pnpm --filter @stubstage/website facts`. The figures below are older and some are unconfirmed.

Checked on 2026-12-03. Check again before publishing. Our competitor is Requestly's **HTTP Interceptor** (the browser extension). Its **API Client** is a separate product, so never mix the two.

## Safe to publish, with the source linked

| Topic | Requestly Interceptor | Source |
|---|---|---|
| Free plan | 5 rules, 3 active. 5 hosted mock endpoints | [Pricing](https://app.requestly.io/pricing) |
| Paid plans, billed yearly | Lite $90, Basic $180, Professional $270 | [Pricing](https://app.requestly.io/pricing) |
| Paid plans, billed monthly | Basic $19, Professional $29. Lite is yearly only | [Pricing](https://app.requestly.io/pricing) |
| Ordered responses | Counter script is the documented way. No built-in sequence mode documented | [Guide](https://interceptor-docs.requestly.com/guides/how-to-conditionally-fail-requests-based-on-request-counts) |
| WebSocket | Open feature request | [Issue](https://github.com/requestly/interceptor/issues/45) |
| Live events and streamed replies | Not documented | No page found |
| Which rules ran | Shows a list of rules that ran on the page | [Docs](https://interceptor-docs.requestly.com/http-rules/advanced-usage/validate-rules-execution) |
| Delay in the extension | Up to 5 s for XHR and fetch | [Docs](https://interceptor-docs.requestly.com/http-rules/rule-types/delay-network-requests) |
| GraphQL | Matches by operation. Stubstage v1 does not | [Docs](https://interceptor-docs.requestly.com/http-rules/advanced-usage/graphql-modify-request-response) |
| Hosted mocks | Yes | [Docs](https://interceptor-docs.requestly.com/mock-server/overview) |
| Team workspaces, desktop app | Yes | [Docs](https://interceptor-docs.requestly.com/getting-started/difference-between-desktop-app-and-browser-extension) |
| Browsers | Chrome, Firefox, Edge, Brave, Arc, Vivaldi, Opera. Safari is limited | [Docs](https://interceptor-docs.requestly.com/interceptor/browser-extension) |
| License | AGPLv3, except the `ee/` folder and third-party parts | [License](https://github.com/requestly/interceptor/blob/master/LICENSE) |
| Owner | BrowserStack announced the purchase in May 2025 | [Press](https://www.browserstack.com/press/browserstack-acquires-requestly-a-ycombinator-startup-for-http-interception-mocking-debugging-network-requests) |

## Needs a check first

- Response rules start at the Lite plan. Requestly's public code says so; nobody tested it in the app.
- Permissions asked at install. Seen in the public code, not in the store build.

## Do not publish

- Free is for non-commercial use only. No evidence found.
- Requestly cannot mock streams or has no sequences. Say "not documented".
- Chrome Web Store numbers, price changes, body size limits or account needs.
- Anything about bringing your own AI key.
- The extension itself sends analytics. The [trust page](https://requestly.com/trust/) covers the extension, desktop app and website together.
- HAR import in the extension. Their docs disagree with each other.
