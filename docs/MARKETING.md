# Marketing plan

## Message

**Decide what your API says next.**

Stubstage is a free and open source (AGPL-3.0) browser extension that answers an app's requests with the responses you choose. It is for anyone who builds, maintains or tests a web product.

| Who | Their problem | What we show |
|---|---|---|
| Developers | The backend is not ready, or the bug is hard to trigger | A mock working in under a minute |
| Testers | A rare case cannot be repeated | Good, bad, then good again |
| Maintainers and support | A user's bug cannot be reproduced | The user's HAR file turned into mocks |
| AI app builders | Broken chat replies are hard to test | A stream that stops halfway |

Reasons to choose us: answers in order, WebSocket, checks against your API file, AI with your own key, no tracking, free and open source (AGPL-3.0).

Do not claim: mocking of whole HTML pages, requests from web workers, a hosted mock server, or support on every browser. Support is Chrome 116 or newer.

## Before launch

- Publish the website, the docs and the playground.
- Publish 3 comparison pages: Requestly, Tweak and Mokku. Check every fact on the day. Say honestly when the other tool is the better choice.
- Publish 4 how-to articles, each about one search:
  - how to mock an API response in Chrome
  - how to test polling
  - how to test a WebSocket without a backend
  - how to test a streaming AI reply that fails
- Ask 10 people to try it on their own app. Fix what stops them.
- Make the store listing, 5 screenshots and one short demo.

## Launch

1. **Chrome Web Store:** go live first and check that install works.
2. **Hacker News:** "Show HN: Stubstage, a browser extension that mocks API responses in sequence". Piotr posts and answers. Explain how the first request is caught.
3. **Product Hunt:** on a different day, so there is time to answer on both. Lead with the playground.

Never ask for votes. Both sites forbid it.

## After launch

- Turn each repeated question into a docs page or article.
- Add comparison pages when people search for another tool.
- Recheck comparison facts before every release.
- Ask for a store review only after someone has used a mock several times. One request, easy to dismiss.

## How we know it works

The extension sends us nothing, so we use only:

- Store: installs, uninstalls, ratings
- Website: cookie-free visit counts, clicks on "Add to Chrome"
- Search Console: searches that show and open our pages
- GitHub: issues, stars, donations

Set goals after the first month, when there are real numbers.

## Money

v1 is free and open source (AGPL-3.0), with optional donations. Built-in AI, where users need no key, may become a paid product. That decision comes after v1.
