import { AI_HOSTS } from './ai/types';

/** The manifest parts that depend on the build (kept apart from wxt.config.ts so tests can read them). */
export const LAB_ORIGINS = ['https://lab.stubstage.com/*'];
/** The e2e build's two test sites (F-04: never in a store or dev manifest). */
export const TEST_ORIGINS = ['http://127.0.0.1/*', 'http://two.localhost/*'];

/**
 * The Chrome Web Store public key (issue 29). With it, dev, test and store builds share the ID `lcbebgocohhmkefplkbcjjfaghdekncp`,
 * so the extension's own storage (saved AI keys in its IndexedDB) and the lab's allowed ID stay the same.
 */
export const EXTENSION_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEApuhh29huKQVXR6KyGRfN7J+u6yRRrMEv3A8qaE/XpSSi1lpnnBnjzpwgJeed+l+j5E94c8yqOeyxk+bO1fpMjSQ4czRF6SlwI2UOlReYiOOv929qX+fLDROJTSGGZX5tVgg1hQxVI3qLjMr5dPVX290j8uCnEuYiQZRImoohTfIMWTRJqT3Vzg/HoYhwsM6mFoafEmyL+ya9QSepgWBYUIF4cUfjclTrOu+jb474kLWF55WtfD+dhRC93V62NsRul1nrVNi3/Nv/kEG2q69M/dHLkT7K3NI9wkXqt5OXBvernYHAS4KxLp12L3PJnRwrcDRynCoThu9uQ4HSMqK+9wIDAQAB';

/**
 * The extension pages' CSP (#30, owner's decision: no connect-src limit, so OpenAPI files that point to other sites can still be loaded): none, so the browser's MV3 default applies, as before #30.
 * AI calls are limited to the chosen provider in code and by optional host grants. A later `connect-src` limit to the AI
 * provider origins is a change here only (remote `$ref` import, `shared/openapi-remote.ts`, must move first).
 */
export const EXTENSION_PAGES_CSP: string | undefined = undefined;

export function manifestFor({ mode, browser }: { mode: string; browser: string }) {
  return {
    // The texts come from `_locales` (made from shared/text/locales by scripts/i18n.mjs) and follow Chrome's UI language, not the in-app setting (docs/I18N.md).
    name: '__MSG_manifest_name__',
    description: '__MSG_manifest_description__',
    default_locale: 'en',
    // WXT copies the popup `<title>` here; this sets it itself.
    action: { default_title: '__MSG_manifest_actionTitle__' },
    minimum_chrome_version: '116',
    // `offscreen` (Chrome only, no install warning): the window that runs Chrome's built-in model for the worker (#32 D-1).
    permissions: ['storage', 'scripting', 'sidePanel', 'activeTab', 'declarativeNetRequestWithHostAccess', ...(browser === 'firefox' ? [] : ['offscreen'])],
    // Sign in with OpenRouter (#31): `identity` is asked for with the OpenRouter host in the same click, never required.
    optional_permissions: ['identity'],
    // AI providers (#30): asked for one at a time in AI settings, never required, never treated as sites.
    optional_host_permissions: ['http://*/*', 'https://*/*', ...AI_HOSTS],
    // Browser tests cannot answer Chrome's permission question, so the test build has two sites allowed (127.0.0.1 and two.localhost; localhost stays not allowed).
    ...(mode === 'e2e' ? { host_permissions: TEST_ORIGINS } : {}),
    // The lab pings the worker to learn Stubstage is installed (gh-68), and the fixed ID (issue 29). Chromium only: Firefox has no such keys.
    ...(EXTENSION_PAGES_CSP === undefined ? {} : { content_security_policy: { extension_pages: EXTENSION_PAGES_CSP } }),
    ...(browser === 'firefox' ? {} : { externally_connectable: { matches: mode === 'e2e' ? [...LAB_ORIGINS, ...TEST_ORIGINS] : LAB_ORIGINS }, key: EXTENSION_KEY }),
  };
}
