import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AI_HOSTS } from './ai/types';
import { EXTENSION_KEY, EXTENSION_PAGES_CSP, manifestFor } from './manifest';

// The Chrome Web Store public key (issue 29 decision), so dev, test and store builds share one extension ID.
const TICKET_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEApuhh29huKQVXR6KyGRfN7J+u6yRRrMEv3A8qaE/XpSSi1lpnnBnjzpwgJeed+l+j5E94c8yqOeyxk+bO1fpMjSQ4czRF6SlwI2UOlReYiOOv929qX+fLDROJTSGGZX5tVgg1hQxVI3qLjMr5dPVX290j8uCnEuYiQZRImoohTfIMWTRJqT3Vzg/HoYhwsM6mFoafEmyL+ya9QSepgWBYUIF4cUfjclTrOu+jb474kLWF55WtfD+dhRC93V62NsRul1nrVNi3/Nv/kEG2q69M/dHLkT7K3NI9wkXqt5OXBvernYHAS4KxLp12L3PJnRwrcDRynCoThu9uQ4HSMqK+9wIDAQAB';

/** Chrome's rule: SHA-256 of the decoded key, first 32 hex characters, 0-f mapped to a-p. */
const idOf = (key: string) =>
  createHash('sha256')
    .update(Buffer.from(key, 'base64'))
    .digest('hex')
    .slice(0, 32)
    .replace(/[0-9a-f]/g, (c) => String.fromCharCode(97 + parseInt(c, 16)));

describe('issue 29 AC-17: fixed extension ID', () => {
  it('chrome builds (prod and e2e) carry the store key, whose ID is lcbebgocohhmkefplkbcjjfaghdekncp', () => {
    expect(EXTENSION_KEY).toBe(TICKET_KEY);
    for (const mode of ['production', 'e2e', 'development']) expect(manifestFor({ mode, browser: 'chrome' }).key, mode).toBe(TICKET_KEY);
    expect(idOf(TICKET_KEY)).toBe('lcbebgocohhmkefplkbcjjfaghdekncp');
  });
  it('firefox has no key', () => {
    for (const mode of ['production', 'e2e']) expect('key' in manifestFor({ mode, browser: 'firefox' })).toBe(false);
  });
});

describe('#30 AC-7: AI provider hosts are optional; nothing else changes', () => {
  const PERMISSIONS = ['storage', 'scripting', 'sidePanel', 'activeTab', 'declarativeNetRequestWithHostAccess'];
  const PROVIDER_HOSTS = ['https://api.anthropic.com/*', 'https://api.openai.com/*', 'https://openrouter.ai/*'];
  for (const browser of ['chrome', 'firefox'])
    for (const mode of ['production', 'e2e'])
      it(`${browser} ${mode}: provider hosts only in optional_host_permissions, same permissions, no CSP`, () => {
        const m = manifestFor({ mode, browser }) as Record<string, unknown> & { optional_host_permissions: string[]; host_permissions?: string[] };
        expect(m.optional_host_permissions).toEqual(['http://*/*', 'https://*/*', ...PROVIDER_HOSTS]);
        expect(m.optional_host_permissions.filter((h) => PROVIDER_HOSTS.includes(h))).toEqual(AI_HOSTS);
        for (const h of PROVIDER_HOSTS) expect(m.host_permissions ?? []).not.toContain(h);
        expect(m.permissions).toEqual(browser === 'firefox' ? PERMISSIONS : [...PERMISSIONS, 'offscreen']);
        // #31 AC-15: `identity` is optional only (sign in with OpenRouter); never in `permissions`.
        expect(m.optional_permissions).toEqual(['identity']);
        expect(m.permissions).not.toContain('identity');
        // The CSP is unchanged: the manifest has none today (MV3 default). A later connect-src limit is a change to EXTENSION_PAGES_CSP only (A-1).
        expect(EXTENSION_PAGES_CSP).toBeUndefined();
        expect('content_security_policy' in m).toBe(false);
      });
  it('the CSP lives in one place', () => {
    const src = readFileSync(new URL('./manifest.ts', import.meta.url), 'utf8');
    expect(src.match(/content_security_policy/g)).toHaveLength(1);
  });
});

describe('58d AC-1: manifest texts come from _locales', () => {
  for (const browser of ['chrome', 'firefox'])
    for (const mode of ['production', 'development', 'e2e'])
      it(`${browser} ${mode}: name, description and toolbar title are __MSG_ references, default locale en`, () => {
        const m = manifestFor({ mode, browser }) as unknown as { name: string; description: string; default_locale: string; action: { default_title: string } };
        expect(m.name).toBe('__MSG_manifest_name__');
        expect(m.description).toBe('__MSG_manifest_description__');
        expect(m.action.default_title).toBe('__MSG_manifest_actionTitle__');
        expect(m.default_locale).toBe('en');
      });
  it('no English literal for them is left in manifest.ts', () => {
    const src = readFileSync(new URL('./manifest.ts', import.meta.url), 'utf8');
    expect(src).not.toContain('Decide what your API says next');
    expect(src).not.toMatch(/(name|description|default_title): '(?!__MSG_)/);
  });
});
