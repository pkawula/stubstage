# Chrome Web Store listing

## Name
Stubstage: mock API responses

## Summary (max 132 characters)
Decide what your API says next. Mock fetch and XHR responses on the sites you choose, in order, slow or failing.

## Description
(Generated per language by `pnpm store:listing` into `store-assets/<lang>/listing.md` from the `listing.*` keys; the text below is the English source. The summary is `manifest.description`.)

Stubstage answers your page's requests with the responses you choose. Test a slow server, an error, an empty list or a rare case in under a minute, with no proxy, no server and no code changes.

WHAT YOU CAN DO
• Answer a request with your own status, headers and body
• Answer in order: success the first time, an error the second, success again after that. Or pick a reply at random
• Slow a request down, or make it fail: a network error, a timeout or a cut-off reply
• Change what is sent: edit the request body before it reaches the server, or the real response's status and body before the page sees it
• Redirect requests and add, change or remove headers
• Group mocks into scenes, such as "Checkout fails", and switch a whole scene on or off
• See in the log which mock answered each request, and which went to the real server
• Turn any request in the log into a mock with one click
• Share mocks as plain JSON files, for example in git

MADE TO STAY OUT OF YOUR WAY
• Works for fetch and XMLHttpRequest, also on the first request of the page
• Turned on one site at a time. Chrome asks you first, and other sites stay off
• Turn a site off with one click. The icon shows how many requests were mocked
• Works in a side panel next to your page, in light and dark

PRIVATE BY DESIGN
• No account and no sign-up
• No tracking and no analytics
• Your mocks stay on your computer. Stubstage has no server of ours and sends us nothing
• AI is optional. If you turn it on, data goes to the provider you pick, only when you press Send
• No remote code

GOOD TO KNOW
• Stubstage mocks requests made by the page. It does not mock whole HTML pages or requests from web workers.
• Redirects and header changes use Chrome's own rules, so Stubstage cannot always see whether Chrome applied them. They can also affect requests from workers, live event streams and server redirects.

Free. Website and docs: https://stubstage.com

## Category
Developer Tools

## Language
English

## Privacy practices tab

### Single purpose
Stubstage lets web developers and testers mock API responses on sites they choose: it answers or changes the page's fetch and XHR requests with responses the user defines, to test how the page behaves.

### Permission justifications
- **activeTab:** When the user clicks the toolbar icon, Stubstage reads the current tab's address to show whether mocking is on for that site and to offer to turn it on. It does not read other tabs.
- **declarativeNetRequestWithHostAccess:** Used only for redirects and header changes that the user sets up in a mock, and only on sites the user has allowed. The rules are made from the user's own mocks and are removed when the site is removed.
- **scripting:** Adds Stubstage's own packaged script to pages of sites the user has allowed, so it can answer their fetch and XHR requests with the user's mocks. No remote code is used.
- **sidePanel:** The side panel is the main screen, where the user creates and edits mocks and sees the request log next to the page.
- **storage:** Saves the user's mocks and settings on the user's own computer. The request log is kept only for the browser session.
- **Host permissions (optional, http and https):** Asked for one site at a time, only when the user clicks "Turn on and reload" for that site. Stubstage never asks for all sites at once.

### Remote code
No, I am not using remote code. All code is included in the package.

### Data usage
Stubstage has no server of ours and sends us nothing. Mocks stay on the user's computer. The AI feature is optional and sends data to the provider the user picks, only when the user presses Send.
- Website content: tick. Mock and API-file data (method, path, field names and types) goes to the chosen AI provider on request.
- Authentication information: do NOT tick. The user's AI key goes only to its own provider, never to us.
- Leave the other items unticked. Then tick all three statements.
Note: the owner confirms these ticks before #44 submits.
