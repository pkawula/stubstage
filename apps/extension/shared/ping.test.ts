import { AI_HOSTS } from './ai/types';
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
  it('chrome: exactly the three lab origins, no new permissions', () => {
    for (const mode of ['production', 'e2e']) {
      const m = manifestFor({ mode, browser: 'chrome' });
      expect(m.externally_connectable).toEqual({ matches: ['https://lab.stubstage.com/*', 'http://127.0.0.1/*', 'http://two.localhost/*'] });
      expect(m.permissions).toEqual(['storage', 'scripting', 'sidePanel', 'activeTab', 'declarativeNetRequestWithHostAccess', 'offscreen']); // + offscreen (#32 D-1, no install warning)
      expect(m.optional_host_permissions).toEqual(['http://*/*', 'https://*/*', ...AI_HOSTS]); // + AI providers (#30)
      expect('host_permissions' in m).toBe(mode === 'e2e');
    }
  });
  it('firefox: no externally_connectable key', () => {
    expect('externally_connectable' in manifestFor({ mode: 'production', browser: 'firefox' })).toBe(false);
  });
});
