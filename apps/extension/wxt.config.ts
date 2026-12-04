import { defineConfig } from 'wxt';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: ({ mode }) => ({
    name: 'Stubstage',
    description: 'Decide what your API says next.',
    minimum_chrome_version: '116',
    permissions: ['storage', 'scripting', 'sidePanel', 'activeTab', 'declarativeNetRequestWithHostAccess'],
    optional_host_permissions: ['http://*/*', 'https://*/*'],
    // Browser tests cannot answer Chrome's permission question, so the test build has two sites allowed (127.0.0.1 and two.localhost; localhost stays not allowed).
    ...(mode === 'e2e' ? { host_permissions: ['http://127.0.0.1/*', 'http://two.localhost/*'] } : {}),
  }),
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
