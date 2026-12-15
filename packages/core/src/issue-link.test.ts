import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SOURCE_URL as WEBSITE_SOURCE_URL } from '../../../apps/website/src/lib/site';
import { REPO_URL, requestLanguageUrl, translationProblemUrl } from './issue-link';

const params = (url: string) => new URL(url).searchParams;
const PUBLIC = 'This issue is public. Do not include personal or private data.';

describe('issue-link (gh-58f)', () => {
  it('AC-1: a language request is a prefilled new-issue URL that round-trips', () => {
    const url = requestLanguageUrl({ version: '1.2.3', uiLanguage: 'pl' });
    expect(url.startsWith('https://github.com/pkawula/stubstage/issues/new?')).toBe(true);
    const p = params(url);
    expect([...p.keys()].sort()).toEqual(['body', 'labels', 'title']);
    expect(p.get('labels')).toBe('language');
    expect(p.get('title')).toBeTruthy();
    expect(p.get('body')).toBeTruthy();
  });

  it('AC-2: the body has the fill-in line, version, language, checklist and public note', () => {
    const body = params(requestLanguageUrl({ version: '1.2.3', uiLanguage: 'pl' })).get('body')!;
    expect(body).toContain('Language I would like:');
    expect(body).toContain('Extension version: 1.2.3');
    expect(body).toContain('Extension language: pl');
    expect(body).toContain('- [ ] I can help translate');
    expect(body).toContain(PUBLIC);
  });

  it('AC-3: without extension context the version and language lines are left out, the rest is the same', () => {
    const withCtx = params(requestLanguageUrl({ version: '1.2.3', uiLanguage: 'pl' })).get('body')!;
    const without = params(requestLanguageUrl()).get('body')!;
    expect(without).not.toMatch(/Extension version|Extension language/);
    expect(without).toContain('Language I would like:');
    expect(without).toContain('- [ ] I can help translate');
    expect(without).toContain(PUBLIC);
    const lines = (b: string) => b.split('\n').filter((l) => l.trim() && !/^Extension (version|language)/.test(l));
    expect(lines(withCtx)).toEqual(lines(without));
    expect(params(requestLanguageUrl()).get('title')).toBe(params(requestLanguageUrl({ version: '1.2.3', uiLanguage: 'pl' })).get('title'));
  });

  it('AC-4: a translation problem names the language and version', () => {
    const p = params(translationProblemUrl({ language: 'pl', version: '1.2.3' }));
    expect(p.get('title')).toBe('Translation problem: pl');
    expect(p.get('labels')).toBe('language');
    const body = p.get('body')!;
    expect(body).toContain('Language: pl');
    expect(body).toContain('Extension version: 1.2.3');
    expect(body).toContain('What is wrong (text and where you saw it):');
    expect(body).toContain(PUBLIC);
  });

  it('AC-5: hostile and oversized input is cleaned, cut to 64 chars and cannot add query params', () => {
    const hostile = ['\ud800lone', 'a\u0000b\u001b[31m\nc\r&labels=evil#frag', '😀'.repeat(100), 'x'.repeat(5000), '&title=pwn&body=pwn', '\n\n- [x] injected'];
    for (const h of hostile) {
      for (const url of [requestLanguageUrl({ version: h, uiLanguage: h }), translationProblemUrl({ language: h, version: h })]) {
        expect(url.length).toBeLessThan(2000);
        const p = params(url);
        expect([...p.keys()].sort()).toEqual(['body', 'labels', 'title']);
        expect(p.get('labels')).toBe('language');
        expect(new URL(url).hash).toBe('');
        const body = p.get('body')!;
        expect(`${body.replace(/\n/g, '')}${p.get('title')}`).not.toMatch(/[\u0000-\u001f\u007f]/);
        for (const line of body.split('\n').filter((l) => /^(Extension version|Extension language|Language): /.test(l))) expect(Array.from(line.split(': ')[1]!).length).toBeLessThanOrEqual(64);
        expect(body).not.toContain('\n- [x]');
      }
    }
    expect((params(translationProblemUrl({ language: 'x'.repeat(5000), version: '1' })).get('title') ?? '').length).toBeLessThanOrEqual('Translation problem: '.length + 64);
  });

  it('AC-6: the builders take only version and language (no free-form data)', () => {
    const url = requestLanguageUrl({ version: '1.0.0', uiLanguage: 'de' });
    const body = params(url).get('body')!;
    expect(body.split('\n').filter((l) => l.trim() && !l.startsWith('- [ ]')).map((l) => l.split(':')[0])).toEqual(['Language I would like', 'Extension version', 'Extension language', 'This issue is public. Do not include personal or private data.'.split(':')[0]]);
    // @ts-expect-error free-form properties are not accepted
    requestLanguageUrl({ version: '1', uiLanguage: 'de', mocks: [] });
  });

  it('keeps one repository URL with the website', () => {
    expect(REPO_URL).toBe(WEBSITE_SOURCE_URL);
  });

  it('AC-12: the issue template has the front matter and the body fields of the builder', () => {
    const tpl = readFileSync(new URL('../../../.github/ISSUE_TEMPLATE/language-request.md', import.meta.url), 'utf8');
    const front = /^---\n([\s\S]*?)\n---\n/.exec(tpl)?.[1] ?? '';
    expect(front).toMatch(/^name: \S/m);
    expect(front).toMatch(/^about: \S/m);
    expect(front).toMatch(/^labels: language$/m);
    const body = tpl.slice(tpl.indexOf('\n---\n', 4) + 5);
    const built = params(requestLanguageUrl({ version: '1.2.3', uiLanguage: 'pl' })).get('body')!;
    const labels = (s: string) => s.split('\n').filter((l) => l.trim() && !/^Extension (version|language)/.test(l)).map((l) => l.replace(/:.*$/, ':').trim());
    expect(labels(body)).toEqual(labels(built));
    expect(body).toContain(PUBLIC);
  });
});
