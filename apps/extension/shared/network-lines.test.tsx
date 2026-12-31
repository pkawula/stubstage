import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, describe, expect, it } from 'vitest';
import { isSensitiveHeader, previewImport, type MockFile } from '@stubstage/core/format';
import de from './text/compiled/de.json' with { type: 'json' };
import es from './text/compiled/es.json' with { type: 'json' };
import ja from './text/compiled/ja.json' with { type: 'json' };
import pl from './text/compiled/pl.json' with { type: 'json' };
import { NetworkLines } from './NetworkLines';
import { i18n, type Catalog } from './text/text';

const SENSITIVE = ['Authorization', 'Proxy-Authorization', 'WWW-Authenticate', 'Cookie', 'Set-Cookie', 'Origin', 'Referer', 'Referrer-Policy', 'Permissions-Policy', 'Content-Security-Policy-Report-Only', 'Strict-Transport-Security', 'X-Frame-Options', 'X-Content-Type-Options', 'X-XSS-Protection', 'Access-Control-Allow-Origin', 'Cross-Origin-Opener-Policy', 'Sec-Fetch-Mode'];
const headers = SENSITIVE.flatMap((name) => (['add', 'set', 'remove'] as const).map((op) => ({ op, name })));
const file = { version: 1, scenes: [], mocks: [{ id: 'a', name: 'a', enabled: true, request: { headers }, response: { headers } }] } as unknown as MockFile;
const parts = previewImport({ version: 1, scenes: [], mocks: [] } as unknown as MockFile, file).mocks[0]!.networkParts;
const marks = () => [...renderToStaticMarkup(<NetworkLines parts={parts} />).matchAll(/<strong>(.*?)<\/strong>/g)].map((x) => x[1]);
const SHIPPED = { pl, de, es, ja } as unknown as Record<string, Catalog>;

afterAll(() => i18n.switchTo('en', {}));

describe('#280 AC-6: the mark on a security header', () => {
  it('#280 AC-6: every sensitive header has a mark in every language, for every op, in request and response', () => {
    expect(SENSITIVE.every(isSensitiveHeader)).toBe(true);
    for (const [tag, catalog] of Object.entries(SHIPPED)) {
      i18n.switchTo(tag, catalog);
      const shown = marks();
      expect(shown, tag).toHaveLength(headers.length * 2);
      for (const mark of shown) {
        expect(mark?.trim(), tag).toBeTruthy();
        expect(mark, tag).not.toBe('(security header: check)');
      }
    }
  });

  it('#280 AC-6: a language without the mark shows the English one', () => {
    const without = Object.fromEntries(Object.entries(SHIPPED.pl!).filter(([id]) => id !== 'share.securityMark'));
    i18n.switchTo('pl', without);
    expect(new Set(marks())).toEqual(new Set(['(security header: check)']));
  });
});

describe('#280 N-1: a message that is only the value', () => {
  it('#280 AC-7: a change message that is only {name}, plain or in a select branch, still renders the name', () => {
    const value = [{ type: 1, value: 'name' }];
    for (const ast of [value, [{ type: 5, value: 'op', options: { add: { value }, other: { value } } }]]) {
      i18n.switchTo('pl', { ...SHIPPED.pl!, 'share.change': ast } as unknown as Catalog);
      const html = renderToStaticMarkup(<NetworkLines parts={parts} />);
      expect(html).not.toContain('[object Object]');
      expect(html).toContain('<bdi>Cookie</bdi>');
    }
  });
});
