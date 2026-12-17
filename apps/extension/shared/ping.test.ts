import { AI_HOSTS } from './ai/types';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { pingReply } from './ping';
import { manifestFor } from './manifest';

describe('gh-68 AC-4: only the exact ping is answered', () => {
  it('answers { version } and nothing else', () => {
    expect(pingReply({ type: 'ping' }, '1.2.3')).toEqual({ version: '1.2.3' });
    expect(Object.keys(pingReply({ type: 'ping' }, '1.2.3')!)).toEqual(['version']);
    expect(pingReply(JSON.parse('{"type":"ping"}'), '1')).toEqual({ version: '1' });
  });
  it('ignores everything else', () => {
    const bad: unknown[] = [
      { type: 'ping', x: 1 }, { type: 'log' }, { type: 'restart' }, { type: 'Ping' }, {}, { x: 'ping' }, 'ping', null, undefined, 5, true, ['ping'], [{ type: 'ping' }],
      JSON.parse('{"type":"ping","__proto__":{"a":1}}'), JSON.parse('{"__proto__":{"type":"ping"}}'),
      Object.create({ type: 'ping' }), Object.assign(Object.create({ a: 1 }), { type: 'ping' }), new Map([['type', 'ping']]),
      { type: 'ping', [Symbol('s')]: 1 },
    ];
    for (const m of bad) expect(pingReply(m, '1'), String(JSON.stringify(m))).toBeUndefined();
  });
  it('ignores a message over 4 KB', () => {
    expect(pingReply({ type: 'x'.repeat(5000) }, '1')).toBeUndefined();
  });
});

describe('gh-68 AC-1, AC-7: manifest', () => {
  it('chrome: lab origin (plus test sites in e2e), no new permissions', () => {
    for (const mode of ['production', 'development', 'e2e']) {
      const m = manifestFor({ mode, browser: 'chrome' });
      // 150c AC-1, AC-2: test origins only in the e2e build
      expect(m.externally_connectable).toEqual({ matches: mode === 'e2e' ? ['https://lab.stubstage.com/*', 'http://127.0.0.1/*', 'http://two.localhost/*'] : ['https://lab.stubstage.com/*'] });
      expect(m.permissions).toEqual(['storage', 'scripting', 'sidePanel', 'activeTab', 'declarativeNetRequestWithHostAccess', 'offscreen']); // + offscreen (#32 D-1, no install warning)
      expect(m.optional_host_permissions).toEqual(['http://*/*', 'https://*/*', ...AI_HOSTS]); // + AI providers (#30)
      expect('host_permissions' in m).toBe(mode === 'e2e');
    }
  });
  it('firefox: no externally_connectable key', () => {
    expect('externally_connectable' in manifestFor({ mode: 'production', browser: 'firefox' })).toBe(false);
  });
});

describe('150c AC-3: the built production manifest has no test origins', () => {
  const built = new URL('../.output/chrome-mv3/manifest.json', import.meta.url);
  // Only after `pnpm build` (the e2e build goes to another folder); CI's gate builds first.
  it.skipIf(!existsSync(built))('has neither 127.0.0.1 nor two.localhost', () => {
    const text = readFileSync(built, 'utf8');
    expect(text).not.toContain('127.0.0.1');
    expect(text).not.toContain('two.localhost');
  });
});
