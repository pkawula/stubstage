import { createRequire } from 'node:module';
import { defineConfig } from 'wxt';
import { manifestFor } from './shared/manifest';

// Messages reach the runtime already compiled (scripts/i18n.mjs), so no ICU parser is bundled: `intl-messageformat` gets the parser without its parser.
const noParser = createRequire(createRequire(import.meta.url).resolve('intl-messageformat')).resolve('@formatjs/icu-messageformat-parser/no-parser.js');

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: ({ mode, browser }) => manifestFor({ mode, browser }),
  hooks: {
    // The test bed page exists only in the test build.
    'entrypoints:resolved': (wxt, entrypoints) => {
      if (wxt.config.mode === 'e2e') return;
      const at = entrypoints.findIndex((e) => e.name === 'testbed');
      if (at !== -1) entrypoints.splice(at, 1);
    },
  },
  vite: () => ({ resolve: { alias: [{ find: /^@formatjs\/icu-messageformat-parser$/, replacement: noParser }] } }),
  outDirTemplate: '{{browser}}-mv{{manifestVersion}}{{modeSuffix}}',
});
