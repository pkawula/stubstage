import { defineConfig } from 'wxt';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: ({ mode }) => ({
    name: 'Stubstage',
    description: 'Decide what your API says next.',
    minimum_chrome_version: '116',
    permissions: ['storage', 'scripting', 'sidePanel'],
    optional_host_permissions: ['http://*/*', 'https://*/*'],
    // Browser tests cannot answer Chrome's permission question, so the test build has one site allowed.
    ...(mode === 'e2e' ? { host_permissions: ['http://127.0.0.1/*'] } : {}),
  }),
  outDirTemplate: '{{browser}}-mv{{manifestVersion}}{{modeSuffix}}',
});
