import { defineConfig } from '@playwright/test';

// No retries: a flaky result must fail the run.
export default defineConfig({ testDir: 'e2e', testIgnore: 'real-apps/**', workers: 1, retries: 0, timeout: 300_000, forbidOnly: !!process.env.CI });
