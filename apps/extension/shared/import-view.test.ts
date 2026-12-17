import { describe, expect, it } from 'vitest';
import { detectImport } from '@stubstage/core/detect';
import { problem } from '@stubstage/core/format';
import { byteSize, chipOf, detectText, errorLine, excerpt, looksLike, shortVersion, uniqueScenes, PASTE_BOX_MAX } from './import-view';

describe('detectText (AC-13: binary and empty)', () => {
  it('a binary text is unknown, not a YAML error', () => {
    expect(detectText('\u0089PNG\r\n\u001a\n\u0000\u0000\u0000\rIHDR').kind).toBe('unknown');
    expect(detectText('���abc���:\n\t x').kind).toBe('unknown');
  });
  it('empty is empty; known kinds pass through', () => {
    expect(detectText('').kind).toBe('empty');
    expect(detectText('  \n ').kind).toBe('empty');
    expect(detectText('openapi: 3.1.0\npaths: {}\n').kind).toBe('openapi');
    expect(detectText('{"log":{"entries":[]}}').kind).toBe('har');
  });
});

describe('looks like and chips (AC-7, AC-11)', () => {
  it('short versions', () => {
    expect(shortVersion('3.1.0')).toBe('3.1');
    expect(shortVersion('2.0')).toBe('2.0');
    expect(shortVersion('3')).toBe('3');
    expect(shortVersion('')).toBe('');
  });
  it('names what a text looks like when it is known', () => {
    expect(looksLike(detectImport('openapi: 3.1.0\npaths: {}\n'))).toBe('OpenAPI 3.1');
    expect(looksLike(detectImport('{"swagger":"2.0","paths":{}}'))).toBe('Swagger 2.0');
    expect(looksLike(detectImport('asyncapi: 2.6.0\n'))).toBe('AsyncAPI 2.6');
    expect(looksLike(detectImport('{"log":{}}'))).toBe('HAR');
    expect(looksLike(detectImport('{"version":1,"mocks":[],"scenes":[]}'))).toBe('a Stubstage file');
    expect(looksLike(detectImport('hello'))).toBeUndefined();
    expect(looksLike(detectImport(''))).toBeUndefined();
  });
  it('the paste chip says the type and syntax; bad kinds get the bad tone', () => {
    expect(chipOf(detectImport('openapi: 3.1.0\npaths: {}\n'))).toEqual({ label: 'OpenAPI 3.1 · YAML', tone: 'ok' });
    expect(chipOf(detectImport('{"log":{}}'))).toEqual({ label: 'HAR · JSON', tone: 'ok' });
    expect(chipOf(detectImport('{"version":1,"mocks":[]}'))).toEqual({ label: 'Stubstage file · JSON', tone: 'ok' });
    expect(chipOf(detectImport('asyncapi: 3.0.0\n'))).toEqual({ label: 'AsyncAPI 3.0 · YAML', tone: 'plain' });
    expect(chipOf(detectImport('Order:\n  type: object\n'))).toEqual({ label: 'Part of an API file', tone: 'bad' });
    expect(chipOf(detectImport('hello'))).toEqual({ label: 'Not a file Stubstage knows', tone: 'bad' });
    expect(chipOf(detectImport('{"a": 1,\n "b": }'))).toEqual({ label: 'Not valid JSON', tone: 'bad' });
    expect(chipOf(detectImport(''))).toBeUndefined();
  });
});

describe('error line and excerpt (AC-11)', () => {
  it('finds the line in a path or in the values of a syntax problem', () => {
    expect(errorLine([problem('line 4, column 1', 'SYNTAX_AT', { syntax: 'YAML', line: 4, col: 1, detail: 'Tabs' })])).toBe(4);
    expect(errorLine([problem('(file)', 'SYNTAX_AT', { syntax: 'JSON', line: 2, col: 7, detail: 'x' })])).toBe(2);
    expect(errorLine([problem('paths./a', 'REF_MISSING', { ref: '#/nope' })])).toBeUndefined();
    expect(errorLine([problem('a', 'UNREADABLE'), problem('line 3', 'UNREADABLE')])).toBeUndefined();
  });
  it('up to 3 lines around the line, the bad one marked; tabs shown', () => {
    const text = 'a\r\nb\r\n\tc\r\nd\r\ne';
    expect(excerpt(text, 3)).toEqual([
      { n: 2, text: 'b', bad: false },
      { n: 3, text: '→   c', bad: true },
      { n: 4, text: 'd', bad: false },
    ]);
    expect(excerpt(text, 1).map((l) => l.n)).toEqual([1, 2]);
    expect(excerpt(text, 5).map((l) => l.n)).toEqual([4, 5]);
    expect(excerpt(text, 9)).toEqual([]);
    expect(excerpt('x'.repeat(500), 1)[0]!.text.length).toBeLessThanOrEqual(121);
  });
});

describe('paste rules (AC-8)', () => {
  // isTextField needs real elements: e2e import.spec 'reads at once; a text field keeps its paste' covers it (no DOM in unit tests).
  it('over 1 MB is counted in bytes', () => {
    expect(PASTE_BOX_MAX).toBe(1024 * 1024);
    expect(byteSize('abc')).toBe(3);
    expect(byteSize('ż')).toBe(2);
  });
});

describe('#92 AC-11 uniqueScenes: an import never makes a second scene with a name already taken', () => {
  const file = (...names: string[]) => ({ version: 1, mocks: [{ id: 'm', name: 'm', enabled: false, sceneId: 's0', match: { url: { type: 'exact' as const, value: '/a' } } }], scenes: names.map((name, i) => ({ id: `s${i}`, name, enabled: true })) });
  it('a free name stays; a taken one gets (2), (3)…; trimmed, case-sensitive', () => {
    expect(uniqueScenes(file('Shop API'), []).scenes.map((s) => s.name)).toEqual(['Shop API']);
    expect(uniqueScenes(file('Shop API'), [{ name: 'Shop API' }]).scenes.map((s) => s.name)).toEqual(['Shop API (2)']);
    expect(uniqueScenes(file('Shop API'), [{ name: ' Shop API ' }, { name: 'Shop API (2)' }]).scenes.map((s) => s.name)).toEqual(['Shop API (3)']);
    expect(uniqueScenes(file(' Shop API '), [{ name: 'Shop API' }]).scenes.map((s) => s.name)).toEqual(['Shop API (2)']);
    expect(uniqueScenes(file('shop api'), [{ name: 'Shop API' }]).scenes.map((s) => s.name)).toEqual(['shop api']);
  });
  it('several new scenes do not take each other\'s names; ids, mocks and other fields are kept', () => {
    const f = file('A', 'A');
    const out = uniqueScenes(f, [{ name: 'A' }]);
    expect(out.scenes).toEqual([
      { id: 's0', name: 'A (2)', enabled: true },
      { id: 's1', name: 'A (3)', enabled: true },
    ]);
    expect(out.mocks).toBe(f.mocks);
    expect(f.scenes[0]!.name).toBe('A');
  });
});
