# Stubstage in a Playwright test

## QA with a test

1. Mock: write the file (`mock-file.md`).
2. Run: `npx playwright test`.
3. Read the log: `await stage.log()`, after `expect` has seen the result.
4. Assert: the whole list of calls with `who` and `status`, and `stage.warnings`.

```ts
import { test, expect } from '@playwright/test';
import { stubstage } from 'stubstage/playwright';

test('the product list recovers after a server error', async ({ page }) => {
  const stage = await stubstage(page, { file: 'shop.stubstage.json' });
  await page.goto('/'); // needs use.baseURL in the Playwright config

  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByRole('listitem')).toHaveText(['Mug']);

  const { entries } = await stage.log();
  const calls = entries.filter((e) => new URL(e.url).pathname === '/api/products');
  expect(calls.map((e) => [e.who, e.status])).toEqual([['mock', 500], ['mock', 200]]);
  expect(stage.warnings).toEqual([]);
});
```

- Call `stubstage` before `page.goto`, or the mocks wait for the next load.
- Pass a page, or a browser context to cover popups and later pages. One call per page or context (a second is refused); a page of a mocked context needs none.
- `file` is relative to where you run the tests, not to the test file.
- A bad file makes `stubstage` reject, naming each problem.

## Scenes

```ts
const stage = await stubstage(page, { file: 'shop.stubstage.json', scene: 'offline' });
```
