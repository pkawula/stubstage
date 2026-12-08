/** The manifest parts that depend on the build (kept apart from wxt.config.ts so tests can read them). */
export const LAB_ORIGINS = ['https://lab.stubstage.com/*', 'http://127.0.0.1/*', 'http://two.localhost/*'];

export function manifestFor({ mode, browser }: { mode: string; browser: string }) {
  return {
    name: 'Stubstage',
    description: 'Decide what your API says next.',
    minimum_chrome_version: '116',
    permissions: ['storage', 'scripting', 'sidePanel', 'activeTab', 'declarativeNetRequestWithHostAccess'],
    optional_host_permissions: ['http://*/*', 'https://*/*'],
    // Browser tests cannot answer Chrome's permission question, so the test build has two sites allowed (127.0.0.1 and two.localhost; localhost stays not allowed).
    ...(mode === 'e2e' ? { host_permissions: ['http://127.0.0.1/*', 'http://two.localhost/*'] } : {}),
    // The lab pings the worker to learn Stubstage is installed (gh-68). Chromium only: Firefox has no such key.
    ...(browser === 'firefox' ? {} : { externally_connectable: { matches: LAB_ORIGINS } }),
  };
}
