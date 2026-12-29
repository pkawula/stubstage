// The project of `pnpm test:cypress`, which starts the server and passes its address as `baseUrl`.
import { resolve } from 'node:path';

const here = import.meta.dirname;

/** What the same steps give in Playwright: the page's answers after each load, and the log without its times. */
async function playwright({ url, path, file, scene }) {
  const { chromium } = await import('@playwright/test');
  const { stubstage } = await import('stubstage/playwright');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const stage = await stubstage(page, { file: resolve(here, file), scene });
    const answers = [];
    const read = async () => {
      await page.waitForFunction(() => window.out);
      answers.push(await page.evaluate(() => window.out));
    };
    await page.goto(url + path);
    await read();
    if (path === '/steps') {
      await page.reload();
      await read();
      await page.click('a');
      await page.waitForURL('**/steps2');
      await read();
    }
    const entries = (await stage.log()).entries.map((entry) => ({ ...entry, time: undefined }));
    // As it arrives in the spec: with no undefined values.
    return JSON.parse(JSON.stringify({ answers, entries }));
  } finally {
    await browser.close();
  }
}

/** The message Playwright users get for this file and scene. The file is read before the target is touched. */
async function playwrightError({ file, scene }) {
  const { stubstage } = await import('stubstage/playwright');
  return stubstage({ pages: () => [] }, { file: resolve(here, file), scene }).then(
    () => null,
    (error) => error.message,
  );
}

export default {
  e2e: {
    specPattern: 'e2e/*.cy.js',
    supportFile: 'support.js',
    video: false,
    screenshotOnRunFailure: false,
    setupNodeEvents(on) {
      on('task', { playwright, playwrightError });
    },
  },
};
