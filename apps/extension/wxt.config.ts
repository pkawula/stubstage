import { defineConfig } from 'wxt';
import { manifestFor } from './shared/manifest';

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
  outDirTemplate: '{{browser}}-mv{{manifestVersion}}{{modeSuffix}}',
});
