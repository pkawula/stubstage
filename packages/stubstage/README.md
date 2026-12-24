# stubstage

Play a [Stubstage](https://stubstage.com) mock file in Playwright. The page gets the answers you chose in the Stubstage extension: a slow reply, an error, an empty list. Your tests need no extension, no proxy and no mock server.

## Install

```bash
npm install --save-dev stubstage @playwright/test
npx playwright install chromium
```

Needs Node 22 or newer.

## Use

Save this as `mocks.stubstage.json`, or export a file from the extension:

```json
{
  "version": 1,
  "mocks": [
    {
      "id": "cart-error",
      "name": "Cart fails",
      "enabled": true,
      "match": { "url": { "type": "contains", "value": "/api/cart" } },
      "sequence": { "pick": "order", "cues": [{ "type": "response", "status": 500, "text": "no cart today" }] }
    }
  ],
  "scenes": []
}
```

Then call `stubstage` before you open the page:

```ts
import { test, expect } from '@playwright/test';
import { stubstage } from 'stubstage/playwright';

test('the cart answers with an error', async ({ page }) => {
  const stage = await stubstage(page, { file: 'mocks.stubstage.json' });
  await page.goto('https://example.com');

  const status = await page.evaluate(async () => (await fetch('/api/cart')).status);
  expect(status).toBe(500);

  const log = await stage.log(); // every request, and which mock answered it
  expect(log.entries.map((entry) => entry.who)).toEqual(['mock']);
});
```

Pass a browser context instead of a page to cover all its new pages and popups. Add `scene: 'Checkout fails'` to switch on one scene of the file.

## For AI agents

The package ships a [short guide for AI agents](https://github.com/pkawula/stubstage/blob/main/packages/stubstage/skills/stubstage/SKILL.md) to the file format and its use here. Once installed, it is at `node_modules/stubstage/skills/stubstage/SKILL.md` and fits your version.

For Claude Code, link it as a skill. It then updates with the package:

```sh
mkdir -p .claude/skills && ln -s ../../node_modules/stubstage/skills/stubstage .claude/skills/stubstage
```

For other agents, paste this line in `AGENTS.md`:

```md
To mock API answers in Playwright tests with Stubstage, read `node_modules/stubstage/skills/stubstage/SKILL.md` first.
```

On Windows, or without symlinks, use that line or copy the folder.

## Limits

- Chromium only.
- Requests made inside web workers, shared workers and service workers get no mocked answers.
- Only fetch, XHR, EventSource and WebSocket requests are mocked, not the HTML page, images or other files.
- Requests a mock answers itself do not show in Playwright's own network events. Use `stage.log()`.
- Redirects and header changes in a file apply to every site the page asks. Check a file that is not yours before you use it.

## More

- [Playwright guide](https://stubstage.com/docs/playwright)
- [File format](https://github.com/pkawula/stubstage/blob/main/docs/FORMAT.md)
- [Report a problem](https://github.com/pkawula/stubstage/issues)

## License

[AGPL-3.0-only](https://github.com/pkawula/stubstage/blob/main/LICENSE). Copyright (C) 2026 Piotr Kawula. The licences of bundled packages are in `THIRD_PARTY_NOTICES.txt`.
