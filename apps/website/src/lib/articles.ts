import { z } from 'astro/zod';
import { isoDate } from './compare';

/** The how-to articles, in index order (gh-40b AC-1). The slug is the name of the file in `src/content/articles`; the title is word for word from docs/MARKETING.md. */
export const ARTICLES = [
  { slug: 'mock-api-response-in-chrome', title: 'How to mock an API response in Chrome' },
  { slug: 'test-polling', title: 'How to test polling' },
  { slug: 'test-websocket-without-backend', title: 'How to test a WebSocket without a backend' },
  { slug: 'test-streaming-ai-reply-that-fails', title: 'How to test a streaming AI reply that fails' },
] as const;

export const articleHref = (slug: string): string => `/articles/${slug}`;

/** `<title>` of an article page: "<title>: Stubstage". */
export const articleTitle = (title: string): string => `${title}: Stubstage`;

/** A link in the "Related" list: a page of this site. */
export const related = z.object({ label: z.string().min(1), href: z.string().regex(/^\/[a-z0-9/-]*$/, 'want a path of this site') }).strict();

export const articlesSchema = z
  .object({
    title: z.string().min(1),
    description: z.string().min(20),
    updated: isoDate,
    order: z.number().int().min(1),
    related: z.array(related).min(1),
  })
  .strict();
export type Article = z.infer<typeof articlesSchema>;

/** Minutes to read: words / 200 rounded up, at least 1. Code (fenced and inline), the `<Example>` and `<TryInLab>` tags and the markup are not words. */
export function readingMinutes(body: string): number {
  const text = body
    .replace(/^---[\s\S]*?^---/m, '')
    .replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1/gm, ' ')
    .replace(/<(?:Example|TryInLab)\b[^>]*\/>/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\]\([^)]*\)/g, ' ');
  const words = text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  return Math.max(1, Math.ceil(words.length / 200));
}
