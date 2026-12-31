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

/**
 * Counts the panel's writes of `key`. `hold`: they wait until `release()`, which can make them fail (a slow write).
 */
export async function watchWrites(page: Page, key: string, hold = false) {
  await page.evaluate(
    ([watched, held]) => {
      const w = window as unknown as { writes: number; release: (fail: boolean) => void };
      const real = chrome.storage.local.set.bind(chrome.storage.local);
      let gate = Promise.resolve(false);
      if (held) gate = new Promise<boolean>((resolve) => (w.release = resolve));
      w.writes = 0;
      Object.defineProperty(chrome.storage.local, 'set', {
        configurable: true,
        value: async (items: Record<string, unknown>) => {
          if (watched in items) {
            w.writes++;
            const waiting = gate;
            // Only the first write waits or fails.
            gate = Promise.resolve(false);
            if (await waiting) throw new Error('the write failed');
          }
          return real(items);
        },
      });
    },
    [key, hold] as const,
  );
  return {
    count: () => page.evaluate(() => (window as unknown as { writes: number }).writes),
    release: (fail = false) => page.evaluate((f) => (window as unknown as { release(fail: boolean): void }).release(f), fail),
  };
}
/** A real double click on the left 10% of `target`. */
export async function dblclickLeft(target: Locator) {
  const box = (await target.boundingBox())!;
  await target.dblclick({ position: { x: box.width * 0.1, y: box.height / 2 } });
}
/** A double click as a person makes it (#263): two clicks of one series at the same point of `target` (its middle, or `fx`, `fy` of its width and height), 140 ms apart. */
export async function doubleAt(page: Page, target: Locator, fx = 0.5, fy = 0.5) {
  await target.hover();
  const box = (await target.boundingBox())!;
  await page.mouse.move(box.x + box.width * fx, box.y + box.height * fy);
  await page.mouse.down({ clickCount: 1 });
  await page.mouse.up({ clickCount: 1 });
  await page.waitForTimeout(140);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
}
/** One new click where the mouse already is. */
export async function clickHere(page: Page) {
  await page.mouse.down({ clickCount: 1 });
  await page.mouse.up({ clickCount: 1 });
}
