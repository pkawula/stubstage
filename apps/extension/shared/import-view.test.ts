import { describe, expect, it } from 'vitest';
import { detectImport } from '@stubstage/core/detect';
import { byteSize, chipOf, detectText, errorLine, excerpt, isTextField, looksLike, shortVersion, PASTE_BOX_MAX } from './import-view';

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
  it('finds the line in a path or a message', () => {
    expect(errorLine([{ path: 'line 4, column 1', message: 'Not valid YAML at line 4, column 1: Tabs' }])).toBe(4);
    expect(errorLine([{ path: '(file)', message: 'Not valid JSON at line 2, column 7: x' }])).toBe(2);
    expect(errorLine([{ path: 'paths./a', message: 'The reference #/nope points to something that does not exist' }])).toBeUndefined();
    expect(errorLine([{ path: 'a', message: 'x' }, { path: 'line 3', message: 'y' }])).toBeUndefined();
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
  it('text fields keep their own paste', () => {
    const el = (tag: string, attrs: Record<string, string> = {}) => ({ closest: (sel: string) => (sel.split(',').some((s) => s.trim() === tag || (s.includes('contenteditable') && attrs.contenteditable === 'true')) ? {} : null) });
    expect(isTextField(el('textarea') as unknown as EventTarget)).toBe(true);
    expect(isTextField(el('input') as unknown as EventTarget)).toBe(true);
    expect(isTextField(el('div', { contenteditable: 'true' }) as unknown as EventTarget)).toBe(true);
    expect(isTextField(el('button') as unknown as EventTarget)).toBe(false);
    expect(isTextField(null)).toBe(false);
  });
  it('over 1 MB is counted in bytes', () => {
    expect(PASTE_BOX_MAX).toBe(1024 * 1024);
    expect(byteSize('abc')).toBe(3);
    expect(byteSize('ż')).toBe(2);
  });
});
