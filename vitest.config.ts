import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['packages/**/*.test.ts', 'apps/extension/shared/*.test.ts', 'apps/website/**/*.test.ts'],
    globalSetup: ['apps/extension/scripts/i18n-vitest-setup.mjs'],
    setupFiles: ['packages/core/src/test-setup.ts'],
  },
});
