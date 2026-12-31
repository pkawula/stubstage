import { afterAll, describe, expect, it } from 'vitest';
import { offSiteOf, sensitiveHeadersOf, type MockDef } from '@stubstage/core/format';
import pl from './text/compiled/pl.json' with { type: 'json' };
import { warnView, type WarnView } from './network-view';
import { i18n, text, type Catalog } from './text/text';

const CHARS = ['\u061C', '\u200E', '\u200F', '\u202A', '\u202B', '\u202C', '\u202D', '\u202E', '\u2066', '\u2067', '\u2068', '\u2069'];
const DIRECTION = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
const mock = (name: string, header: string, redirect = 'https://api.example.com/v2') =>
  ({ id: 'a', name, enabled: true, match: { url: { type: 'contains', value: '/api' } }, request: { redirect, headers: [{ op: 'set', name: header, value: 'v' }] } }) as unknown as MockDef;
const shown = (w: WarnView) => [w.title, w.text, w.to, w.chip, w.confirm.text, w.confirm.label, w.saveConfirm.text, w.saveConfirm.label];
const LANGUAGES: [string, Catalog][] = [['en', {}], ['pl', pl as unknown as Catalog]];

afterAll(() => i18n.switchTo('en', {}));

describe('#280 AC-9: direction characters in the warning', () => {
  it('#280 AC-9: they show as their code, in every text of the warning, and the confirm keys stay', () => {
    for (const [tag, catalog] of LANGUAGES) {
      i18n.switchTo(tag, catalog);
      for (const ch of CHARS) {
        const code = `[U+${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}]`;
        const m = mock(`n${ch}m`, `Sec-a${ch}b`);
        const before = structuredClone(m);
        const w = warnView(m, [])!;
        for (const s of shown(w)) expect(s, `${tag} ${code}`).not.toMatch(DIRECTION);
        for (const s of [w.text, w.chip]) expect(s).toContain(`sec-a${code}b`);
        for (const s of [w.confirm.label, w.saveConfirm.label]) expect(s).toContain(`n${code}m`);
        expect(w.keys).toEqual([offSiteOf(m)!.key, sensitiveHeadersOf(m)!.key]);
        expect(m).toEqual(before);
      }
    }
  });

  it('#280 AC-9: an address with them leaves none in the warning', () => {
    for (const s of shown(warnView(mock('n', 'x-a', 'https://a\u202Eb.example.com/v2'), [])!)) expect(s).not.toMatch(DIRECTION);
  });

  it('#280 AC-9: other names are not changed', () => {
    const w = warnView(mock('żółć 名前', 'Sec-Ząb'), [])!;
    expect(w.text).toContain(text.offsite.headersWarn({ names: 'sec-ząb' }));
    expect(w.confirm.label).toContain('żółć 名前');
  });
});
