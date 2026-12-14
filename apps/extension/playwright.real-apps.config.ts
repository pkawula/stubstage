import { defineConfig } from '@playwright/test';

// One run per TARGET (chromium, brave, edge, chrome-store). No retries: a flaky result must fail the run.
// The store build cannot run the lab suite (it needs the e2e build), so that file is left out there.
const store = process.env.TARGET === 'chrome-store';
export default defineConfig({
  testDir: 'e2e',
  testMatch: store ? ['real-apps/**/*.spec.ts'] : ['real-apps/**/*.spec.ts', 'lab.spec.ts'],
  workers: 1,
  retries: 0,
  timeout: 300_000,
  expect: { timeout: 20_000 },
  forbidOnly: !!process.env.CI,
  // Its own folder: the run clears it, and must not clear the matrices written next to it.
  outputDir: 'test-results/real-apps/pw-output',
  globalSetup: './e2e/real-apps/global-setup.ts',
  globalTeardown: './e2e/real-apps/global-teardown.ts',
  reporter: [['list'], ['./e2e/real-apps/reporter.ts']],
});
