import { z } from 'astro/zod';
import { DOCS_PAGES } from './docs';

/** The comparisons, in index order. The id of each is the name of its file in `src/content/compare`. */
export const COMPARE_TOOLS = ['requestly', 'tweak', 'mokku'] as const;

const DOCS_SLUGS = DOCS_PAGES.map((p) => p.slug).filter(Boolean) as [string, ...string[]];
/** Stubstage cells that say a plain "no" or "free" need no docs page. */
const NO_DOCS_NEEDED = new Set(['Free', 'No', 'Not yet']);

export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'want YYYY-MM-DD').refine((d) => { const t = new Date(`${d}T00:00:00Z`); return !Number.isNaN(t.getTime()) && t.toISOString().startsWith(d); }, 'not a real date');
const httpsUrl = z.string().url().startsWith('https://');

/** The competitor's side of a row: its text links to `source`; "Not documented" has no source but lists the pages searched. */
export const them = z
  .object({ text: z.string().min(1), source: httpsUrl.optional(), checked: isoDate, searched: z.array(httpsUrl).optional() })
  .strict()
  .superRefine((v, ctx) => {
    if (v.checked > new Date().toISOString().slice(0, 10)) ctx.addIssue({ code: 'custom', message: 'checked is after today', path: ['checked'] });
    if (v.source) return;
    if (v.text !== 'Not documented') ctx.addIssue({ code: 'custom', message: 'a cell without a source must say "Not documented"', path: ['source'] });
    else if (!v.searched?.length) ctx.addIssue({ code: 'custom', message: '"Not documented" must list the pages searched', path: ['searched'] });
  });

export const row = z
  .object({
    need: z.string().min(1),
    stubstage: z.object({ text: z.string().min(1), docs: z.enum(DOCS_SLUGS).optional(), href: z.union([httpsUrl, z.literal('/docs')]).optional() }).strict(),
    them,
    edge: z.enum(['us', 'them', 'same']),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (!v.stubstage.docs && !v.stubstage.href && !NO_DOCS_NEEDED.has(v.stubstage.text)) ctx.addIssue({ code: 'custom', message: 'the Stubstage cell needs a docs page', path: ['stubstage', 'docs'] });
  });

export const compareSchema = z.object({
  tool: z.string().min(1),
  product: z.string().min(1),
  title: z.string().min(1),
  description: z.string().min(1),
  intro: z.string().regex(/^Pick .+ if .+ Pick Stubstage if /, 'want "Pick <Tool> if … Pick Stubstage if …"'),
  rows: z.array(row).min(1),
});
export type Compare = z.infer<typeof compareSchema>;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** "2026-12-10" as "10 December 2026". */
export const longDate = (iso: string): string => {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return `${d} ${MONTHS[m - 1]} ${y}`;
};

/** The oldest `checked` date among the rows. */
export const oldestChecked = (rows: Compare['rows']): string => rows.map((r) => r.them.checked).sort()[0] ?? '';

/** The line under the table (AC-3). The price sentence appears only when the table has a price row. */
export function checkedLine(c: Pick<Compare, 'tool' | 'rows'>): string {
  const price = c.rows.some((r) => r.need === 'Price') ? ' Prices are in US dollars, billed yearly.' : '';
  return `${c.tool} facts checked on ${longDate(oldestChecked(c.rows))} from its own pages.${price} “Not documented” means we found no page about it.`;
}

/** The h1 of a comparison page. */
export const compareHeading = (tool: string): string => `Stubstage or ${tool}?`;
