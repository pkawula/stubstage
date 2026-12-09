import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { EXTENSION_KEY, manifestFor } from './manifest';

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
