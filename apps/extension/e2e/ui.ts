import type { Locator } from '@playwright/test';
import { expect, type Page } from './fixtures';

// #211: steps the tests of the panel share, in the words of its screens.

/** Opens a "…" menu by its name and picks an item. */
export async function pick(page: Page, menu: string | RegExp, item: string) {
  await openMore(page, menu);
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}
/** The "…" button with this name. */
export const more = (page: Page, menu: string | RegExp) => page.getByRole('button', { name: menu, exact: true });
export async function openMore(page: Page, menu: string | RegExp) {
  await more(page, menu).click();
  await expect(page.getByRole('menuitem').first()).toBeVisible();
}
const editorMore = (page: Page) => page.getByRole('region', { name: 'Mock editor' }).locator('.ed-head').getByRole('button', { name: /^More for / });
/** An item of the "…" menu of the mock editor. */
export async function editorMenu(page: Page, item: 'Edit as JSON' | 'Edit as form' | 'Start from cue 1') {
  await editorMore(page).click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}
/** Items of the "…" menu of the log. */
export const LOG_MENU = 'Clear, copy or export the log';
/** The mark of a mock with changes that are not saved. */
export const unsaved = (page: Page) => page.getByText('Unsaved', { exact: true });
/** The message at the foot of the panel that says a save worked. */
export const savedNote = (page: Page) => page.getByRole('status').filter({ hasText: /^Saved “/ });
/** Opens every closed part of the form (delay, repeat, headers, order, changes) and the list of methods. */
export async function unfold(scope: Page | Locator) {
  await expect(scope.locator('.fold-head').first()).toBeVisible();
  for (const closed = scope.locator('.fold-head[aria-expanded="false"]'); (await closed.count()) > 0; ) await closed.first().click();
}
/** "New mock", then one way to start. */
export async function startMock(page: Page, way: string) {
  await page.getByRole('button', { name: 'New mock' }).first().click();
  await page.getByRole('button', { name: new RegExp(`^${way} `) }).click();
  await expect(page.getByRole('region', { name: 'Mock editor' })).toBeVisible();
}
