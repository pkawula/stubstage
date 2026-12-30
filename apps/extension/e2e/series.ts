import type { Locator } from '@playwright/test';
import type { Page } from './fixtures';

// #259: the mouse as the browser sees a double or triple click, with the later clicks over a control of our choice.

/** The mouse moves onto `target` and clicks there, as click number `n` of its series. */
export async function clickAs(page: Page, target: Locator, ...ns: number[]) {
  await target.hover();
  for (const clickCount of ns) {
    await page.mouse.down({ clickCount });
    await page.mouse.up({ clickCount });
  }
}
/** A triple click on `button`, whose 2nd and 3rd clicks land on `under` (what shows once the dialog is gone). */
export async function tripleOver(page: Page, button: Locator, under: Locator) {
  await clickAs(page, button, 1);
  await clickAs(page, under, 2, 3);
}
