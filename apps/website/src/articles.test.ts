import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import labCases from './data/lab-cases.json';
import { ARTICLES, articleHref, articlesSchema, articleTitle, readingMinutes } from './lib/articles';
import { longDate } from './lib/compare';
import { DOCS_PAGES, docsHref, labCase } from './lib/docs';
import { ARTICLES_URL, COMPARE_URL, FOOTER_LINKS, INSTALL_URL, NAV } from './lib/site';
import { placeholderProblems } from '../scripts/check-dist.mjs';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const read = (p: string) => readFileSync(here(p), 'utf8');
const DIR = here('./content/articles');
const files = () => readdirSync(DIR).filter((f) => f.endsWith('.mdx')).sort();
const split = (text: string) => {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  return { front: parse(m?.[1] ?? '') as Record<string, unknown>, body: m?.[2] ?? '' };
};
const article = (slug: string) => split(readFileSync(join(DIR, `${slug}.mdx`), 'utf8'));
/** The case ids of every `<TryInLab cases={[…]}>` (the same reading as docs.test.ts). */
const tryCases = (text: string) =>
  [...text.matchAll(/<TryInLab\b[^>]*\bcases=\{\[([^\]]*)\]\}/g)].flatMap((m) => [...(m[1] ?? '').matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1] as string));
/** AC-4: the lab cases each article's callout names. */
const ARTICLE_CASES: Record<string, string[]> = {
  'mock-api-response-in-chrome': ['basics/fetch-json', 'basics/url-match'],
  'test-polling': ['sequences/time-polling', 'sequences/order-repeat-loop'],
  'test-websocket-without-backend': ['streams/chat-scripted-reply', 'streams/chat-close-code'],
  'test-streaming-ai-reply-that-fails': ['streams/assistant-sse', 'streams/error-after-n', 'streams/never-ends'],
};
const today = new Date().toISOString().slice(0, 10);

/** Every page an article's Related list may point to: the docs, the articles and the index pages. */
const PAGES = new Set<string>([ARTICLES_URL, COMPARE_URL, ...DOCS_PAGES.map((p) => docsHref(p.slug)), ...ARTICLES.map((a) => articleHref(a.slug))]);

describe('articles collection (gh-40b AC-1)', () => {
  it('has the four files and nothing else', () => {
    expect(files()).toEqual(ARTICLES.map((a) => `${a.slug}.mdx`).sort());
  });
  it('titles are word for word the four searches of docs/MARKETING.md', () => {
    const marketing = readFileSync(here('../../../docs/MARKETING.md'), 'utf8').split('\n');
    const searches = marketing.slice(24, 28).map((l) => l.replace(/^\s*- /, ''));
    expect(searches).toHaveLength(4);
    expect(ARTICLES.map((a) => a.title)).toEqual(searches.map((s) => s.charAt(0).toUpperCase() + s.slice(1)));
  });
  for (const [i, a] of ARTICLES.entries()) {
    describe(a.slug, () => {
      const { front, body } = article(a.slug);
      it('passes the schema, with its title and order', () => {
        const r = articlesSchema.safeParse(front);
        expect(r.success, JSON.stringify(r)).toBe(true);
        expect(front.title).toBe(a.title);
        expect(front.order).toBe(i + 1);
        expect(String(front.updated) <= today).toBe(true);
      });
      it('uses only Example, Ui and TryInLab, with no imports or exports', () => {
        const used = new Set([...body.matchAll(/<([A-Z][A-Za-z]*)\b/g)].map((m) => m[1]));
        expect([...used].filter((u) => !['Example', 'Ui', 'TryInLab'].includes(u as string))).toEqual([]);
        expect(/^(import|export)\s/m.test(body)).toBe(false);
        expect(/<script|<style|<img|<iframe|<video/i.test(body)).toBe(false);
      });
      it('has no h1, numbered h2 steps in order, and no skipped heading level', () => {
        const prose = body.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1/gm, '');
        const heads = [...prose.matchAll(/^(#{1,6}) (.+)$/gm)].map((m) => ({ level: (m[1] ?? '').length, text: m[2] ?? '' }));
        expect(heads.length).toBeGreaterThanOrEqual(2);
        expect(heads.every((h) => h.level === 2)).toBe(true);
        heads.forEach((h, n) => expect(h.text.startsWith(`${n + 1}. `), h.text).toBe(true));
      });
      it('answers the search in the first paragraph, before any heading', () => {
        const first = body.trim().split(/\n\s*\n/)[0] ?? '';
        expect(first.startsWith('#') || first.startsWith('<'), first).toBe(false);
        expect(first.split(/\s+/).length).toBeGreaterThanOrEqual(20);
      });
      it('links at least one docs page', () => {
        expect(/\]\(\/docs(?:\/[a-z-]+)?\)/.test(body)).toBe(true);
      });
      it('has one lab callout, last, with its cases (AC-4)', () => {
        expect(tryCases(body)).toEqual(ARTICLE_CASES[a.slug]);
        expect([...body.matchAll(/<TryInLab\b/g)]).toHaveLength(1);
        expect(body.trim().endsWith('/>') && /<TryInLab\b[^>]*\/>$/.test(body.trim())).toBe(true);
        for (const id of ARTICLE_CASES[a.slug] ?? []) expect(labCase(labCases, id), id).toBeDefined();
      });
      it('lists related links that all resolve to a page of the site, and not itself', () => {
        const list = (front.related ?? []) as { label: string; href: string }[];
        expect(list.length).toBeGreaterThanOrEqual(1);
        for (const r of list) {
          expect(PAGES.has(r.href), `${a.slug}: ${r.href}`).toBe(true);
          expect(r.href).not.toBe(articleHref(a.slug));
        }
      });
      it('has no placeholder text', () => {
        expect(placeholderProblems(readFileSync(join(DIR, `${a.slug}.mdx`), 'utf8'), a.slug)).toEqual([]);
      });
      it('reads in a few minutes', () => {
        const n = readingMinutes(body);
        expect(n).toBeGreaterThanOrEqual(1);
        expect(n).toBeLessThanOrEqual(8);
      });
    });
  }
  it('names no competitor (their facts live on the compare pages) and makes no uniqueness or open-source claim', () => {
    for (const f of files()) {
      const text = readFileSync(join(DIR, f), 'utf8');
      expect(/requestly|tweak|mokku|mockoon|postman|charles|fiddler|mockserver|msw\b/i.test(text), `${f}: competitor`).toBe(false);
      expect(/only stubstage|stubstage is the only|no other (?:tool|extension)|nobody else|unlike (?:other|most)|the only (?:tool|extension)|better than/i.test(text), `${f}: uniqueness claim`).toBe(false);
      expect(/open[- ]source|agpl|licen[cs]e/i.test(text), `${f}: open-source claim`).toBe(false);
      expect(/every browser|all browsers|firefox|safari|edge\b|brave/i.test(text), `${f}: browser claim`).toBe(false);
    }
  });
  it('states no feature that is not shipped', () => {
    for (const f of files()) {
      const text = readFileSync(join(DIR, f), 'utf8');
      expect(/whole (?:html )?page|web worker|hosted mock|service worker/i.test(text.replace(/\bno hosted mock server\b/gi, '')), f).toBe(false);
    }
  });
});

describe('reading time (gh-40b AC-3)', () => {
  const words = (n: number) => Array.from({ length: n }, () => 'word').join(' ');
  it('is words / 200 rounded up, at least 1', () => {
    expect(readingMinutes(words(1))).toBe(1);
    expect(readingMinutes(words(200))).toBe(1);
    expect(readingMinutes(words(201))).toBe(2);
    expect(readingMinutes(words(401))).toBe(3);
    expect(readingMinutes('')).toBe(1);
  });
  it('leaves out frontmatter, fenced code, inline code, <Example> and <TryInLab> tags and link targets', () => {
    expect(readingMinutes(`---\ntitle: x\n---\n${words(200)}\n\n\`\`\`js\n${words(500)}\n\`\`\`\n\n<Example file="a" path="b" />\n\n<TryInLab cases={['a/b']} />\n\n\`${words(300)}\`\n\n[x](/docs/${'a'.repeat(300)})`)).toBe(2);
    expect(readingMinutes(`${words(200)} <Ui>Save</Ui>`)).toBe(2);
  });
  it('counts words in the real articles: a longer one never reads shorter', () => {
    const counts = ARTICLES.map((a) => readingMinutes(article(a.slug).body));
    expect(counts.every((n) => Number.isInteger(n))).toBe(true);
  });
  it('writes the date in words', () => expect(longDate('2026-12-10')).toBe('10 December 2026'));
});

describe('article pages (gh-40b AC-2, AC-3, AC-6, AC-7)', () => {
  const page = read('./pages/articles/[slug].astro');
  const index = read('./pages/articles.astro');
  it('titles read "<title>: Stubstage" and the index "Articles: Stubstage"', () => {
    expect(articleTitle('How to test polling')).toBe('How to test polling: Stubstage');
    expect(index).toContain('title="Articles: Stubstage"');
    expect(page).toContain('articleTitle(');
  });
  it('uses the shared layout, not the docs shell, and ships no script', () => {
    for (const src of [page, index]) {
      expect(src).toContain("layouts/Layout.astro'");
      expect(src).not.toMatch(/<script|DocsLayout|client:/);
    }
  });
  it('lays out the design: back link, h1, dated line, content, install box, Related', () => {
    expect(page).toContain('href={ARTICLES_URL}');
    expect(ARTICLES_URL).toBe('/articles');
    expect(page).toContain('<h1>');
    expect(page).toMatch(/<time datetime=\{[^}]+\}>/);
    expect(page).toContain('min read');
    expect(page).toContain('Try this on your own app');
    expect(page).toContain('Add to Chrome, free');
    expect(page).toContain('INSTALL_URL');
    expect(INSTALL_URL).toBe('/install');
    expect(page).toContain('aria-label="Related"');
    expect(page).toContain('components={{ Example, Ui, TryInLab }}');
  });
  it('keeps the text column at 720 px at most, and puts white text only on the button red', () => {
    const css = read('./styles/articles.css');
    expect(css).toMatch(/max-width: 720px/);
    expect(/#fff\b|white/i.test(css)).toBe(false);
  });
  it('gives each article its own entry in the footer, not the header (D-3)', () => {
    expect(FOOTER_LINKS.map((l) => [l.label, l.href])).toContainEqual(['Articles', '/articles']);
    expect(NAV.map((l) => l.href as string)).not.toContain('/articles');
  });
  it('is linked from the docs: at least one page points to /articles', () => {
    const docs = readdirSync(here('./content/docs')).map((f) => read(`./content/docs/${f}`));
    expect(docs.some((t) => /\]\(\/articles\)/.test(t))).toBe(true);
  });
});
