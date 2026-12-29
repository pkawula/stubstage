import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { checkedLine, COMPARE_TOOLS, compareHeading, compareSchema, longDate, oldestChecked, type Compare } from './lib/compare';
import { isCurrent } from './lib/site';
import { placeholderProblems } from '../scripts/check-dist.mjs';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const DIR = here('./content/compare');
const load = (tool: string): unknown => parse(readFileSync(join(DIR, `${tool}.yaml`), 'utf8'));
const today = new Date().toISOString().slice(0, 10);

/** The Requestly data without its price rows, so rows[0] has a docs page and rows[2] is "Not documented". */
const good = (): Compare => {
  const c = structuredClone(compareSchema.parse(load('requestly')));
  c.rows = c.rows.filter((r) => r.need !== 'Price' && r.need !== 'Free plan limit');
  return c;
};

describe('compare data (gh-40a AC-1)', () => {
  it('has one file per comparison and nothing else', () => {
    expect(readdirSync(DIR).sort()).toEqual(COMPARE_TOOLS.map((t) => `${t}.yaml`).sort());
  });
  for (const tool of COMPARE_TOOLS) {
    describe(tool, () => {
      const data = compareSchema.parse(load(tool));
      it('passes the schema', () => expect(compareSchema.safeParse(load(tool)).success).toBe(true));
      it('has a valid check date on every row, not after today', () => {
        for (const r of data.rows) {
          expect(r.them.checked, r.need).toMatch(/^\d{4}-\d{2}-\d{2}$/);
          expect(r.them.checked <= today, r.need).toBe(true);
        }
      });
      it('has a source or "Not documented" with searched pages on every row', () => {
        for (const r of data.rows) {
          if (r.them.source) expect(r.them.source, r.need).toMatch(/^https:\/\//);
          else {
            expect(r.them.text, r.need).toBe('Not documented');
            expect(r.them.searched?.length, r.need).toBeGreaterThanOrEqual(1);
          }
        }
      });
      it('links every Stubstage cell to a docs page or the repo unless it is Free, No or Not yet', () => {
        for (const r of data.rows) if (!r.stubstage.docs && !r.stubstage.href) expect(['Free', 'No', 'Not yet'], r.need).toContain(r.stubstage.text);
      });
      it('is titled and headed "Stubstage or <Tool>?"', () => {
        expect(data.title).toBe(`${compareHeading(data.tool)} Compared`);
        expect(data.product.startsWith(data.tool)).toBe(true);
      });
    });
  }
});

describe('compare data is fair (gh-40a AC-4)', () => {
  for (const tool of COMPARE_TOOLS) {
    const data = compareSchema.parse(load(tool));
    it(`${tool}: the intro reads "Pick ${data.tool} if … Pick Stubstage if …"`, () => {
      expect(data.intro.startsWith(`Pick ${data.tool} if `)).toBe(true);
      expect(data.intro).toMatch(/ Pick Stubstage if /);
    });
    const wins = tool === 'tweak' ? 1 : 2;
    it(`#234 AC-6: ${tool}: at least ${wins} row(s) are a win for the other tool`, () => {
      expect(data.rows.filter((r) => r.edge === 'them').length).toBeGreaterThanOrEqual(wins);
    });
    it(`${tool}: makes no claim MARKETING.md forbids, no rule limit, no "only Stubstage"`, () => {
      const text = JSON.stringify(data);
      expect(/every browser|all browsers|works in firefox|hosted mock server|web worker|html page/i.test(text), 'forbidden claim').toBe(false);
      expect(/no rule limit|no cap|\bonly stubstage\b|\bonly we\b|\bonly one\b/i.test(text), 'unbacked claim').toBe(false);
      expect(data.rows.some((r) => r.stubstage.text === 'Chromium')).toBe(false);
    });
  }
  it('#234 AC-1: the Tweak intro no longer sends people there for GraphQL', () => {
    expect(compareSchema.parse(load('tweak')).intro).toBe('Pick Tweak if you need Firefox or Edge. Pick Stubstage if you need answers that change over time, WebSocket messages, or a tool with no paid plans.');
  });
  it('#234 AC-2: the Requestly intro no longer sends people there for GraphQL', () => {
    expect(compareSchema.parse(load('requestly')).intro).toBe('Pick Requestly if you need hosted mocks, team workspaces or Firefox today. Pick Stubstage if you need answers that change over time, streams, or your mocks kept on your own computer.');
  });
  const graphql = { tweak: 'GraphQL by operation', requestly: 'GraphQL by operation', mokku: 'GraphQL' } as const;
  const graphqlRows = (tool: (typeof COMPARE_TOOLS)[number]) => compareSchema.parse(load(tool)).rows.filter((r) => /graphql/i.test(r.need));
  it('#234 AC-3: one GraphQL row per tool says Stubstage matches by operation name, linked to Match requests', () => {
    for (const tool of COMPARE_TOOLS) {
      const rows = graphqlRows(tool);
      expect(rows.map((r) => r.need), tool).toEqual([graphql[tool]]);
      expect(rows[0]!.stubstage, tool).toEqual({ text: 'By operation name, with optional variables', docs: 'match-requests' });
    }
  });
  it('#234 AC-4: each GraphQL row has edge same', () => {
    for (const tool of COMPARE_TOOLS) expect(graphqlRows(tool).map((r) => r.edge), tool).toEqual(['same']);
  });
  it('#234 AC-5: no intro mentions GraphQL and no GraphQL row is a win for the other tool', () => {
    for (const tool of COMPARE_TOOLS) {
      expect(compareSchema.parse(load(tool)).intro, tool).not.toMatch(/graphql/i);
      expect(graphqlRows(tool).filter((r) => r.edge === 'them'), tool).toEqual([]);
    }
  });
  it('says browsers are "Chrome 116 or newer", linked to Limits', () => {
    for (const tool of COMPARE_TOOLS) {
      for (const r of compareSchema.parse(load(tool)).rows.filter((x) => x.need === 'Browsers')) {
        expect(r.stubstage).toEqual({ text: 'Chrome 116 or newer', docs: 'limits' });
      }
    }
  });
  it('has the Requestly price and free-plan rows from the pricing page, checked 2026-12-25 (D-24)', () => {
    const rows = compareSchema.parse(load('requestly')).rows;
    const price = rows.find((r) => r.need === 'Price')!;
    expect(price.them.text).toBe('Free; Lite $90 a year; Basic $180 a year for each member; Professional $270 a year for each member');
    expect(price.them.source).toBe('https://app.requestly.io/pricing');
    expect(price.them.checked).toBe('2026-12-25');
    expect(price.stubstage).toEqual({ text: 'Free', href: '/docs' });
    const limit = rows.find((r) => r.need === 'Free plan limit')!;
    expect(limit.them.text).toBe('5 rules (3 active) and 5 API mock endpoints');
    expect(limit.them.checked).toBe('2026-12-25');
    expect(limit.stubstage).toEqual({ text: 'No limit on the number of mocks', docs: 'limits' });
  });
  it('says Stubstage is AGPL-3.0, linked to the repo, with edges same / us (D-23)', () => {
    const edge = { requestly: 'same', mokku: 'same', tweak: 'us' } as const;
    for (const tool of COMPARE_TOOLS) {
      const r = compareSchema.parse(load(tool)).rows.find((x) => x.need === 'Open source')!;
      expect(r.stubstage).toEqual({ text: 'Yes, AGPL-3.0', href: 'https://github.com/pkawula/stubstage' });
      expect(r.edge, tool).toBe(edge[tool]);
    }
  });
  it('gives Mokku a confirmed win without open source (D-23)', () => {
    const r = compareSchema.parse(load('mokku')).rows.find((x) => x.need === 'Where it lives')!;
    expect(r.edge).toBe('them');
    expect(r.them.source).toBe('https://github.com/mukuljainx/Mokku');
  });
  it('rejects a Stubstage cell with neither a docs page nor a link', () => {
    const c = good();
    c.rows[0]!.stubstage = { text: 'Yes' };
    expect(compareSchema.safeParse(c).success).toBe(false);
  });
});

describe('the schema rejects bad data (gh-40a AC-1)', () => {
  const bad = (edit: (c: Compare) => void) => {
    const c = good();
    edit(c);
    return compareSchema.safeParse(c).success;
  };
  it('accepts the good data', () => expect(bad(() => {})).toBe(true));
  it('rejects a missing, malformed or future date', () => {
    expect(bad((c) => { c.rows[0]!.them.checked = '10 December 2026'; })).toBe(false);
    expect(bad((c) => { c.rows[0]!.them.checked = '2026-02-31'; })).toBe(false);
    expect(bad((c) => { c.rows[0]!.them.checked = '2999-01-01'; })).toBe(false);
  });
  it('rejects a cell with neither a source nor "Not documented" with searched pages', () => {
    expect(bad((c) => { delete c.rows[0]!.them.source; })).toBe(false);
    expect(bad((c) => { c.rows[0]!.them.source = 'http://example.com/a'; })).toBe(false);
    expect(bad((c) => { const t = c.rows[2]!.them; t.searched = []; })).toBe(false);
    expect(bad((c) => { delete c.rows[2]!.them.searched; })).toBe(false);
  });
  it('rejects a Stubstage cell without a docs page, or with an unknown one', () => {
    expect(bad((c) => { delete c.rows[0]!.stubstage.docs; })).toBe(false);
    expect(bad((c) => { c.rows[0]!.stubstage.docs = 'nope'; })).toBe(false);
    expect(bad((c) => { c.rows[0]!.stubstage = { text: 'No' }; })).toBe(true);
  });
  it('rejects an unknown edge and an intro without both halves', () => {
    expect(bad((c) => { (c.rows[0] as { edge: string }).edge = 'draw'; })).toBe(false);
    expect(bad((c) => { c.intro = 'Pick Requestly if you like it.'; })).toBe(false);
  });
});

describe('the checked line (gh-40a AC-3)', () => {
  it('formats a date', () => expect(longDate('2026-12-03')).toBe('3 December 2026'));
  it('uses the oldest date and adds the price sentence only with a price row', () => {
    const c = good();
    c.rows[0]!.them.checked = '2026-12-03';
    expect(oldestChecked(c.rows)).toBe('2026-12-03');
    expect(checkedLine(c)).toBe('Requestly facts checked on 3 December 2026 from its own pages. “Not documented” means we found no page about it.');
    c.rows[1]!.need = 'Price';
    expect(checkedLine(c)).toBe('Requestly facts checked on 3 December 2026 from its own pages. Prices are in US dollars, billed yearly. “Not documented” means we found no page about it.');
  });
});

describe('no placeholder text (gh-40a AC-8)', () => {
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
  it('has none in src/content', () => {
    for (const file of walk(here('./content'))) expect(placeholderProblems(readFileSync(file, 'utf8'), file), file).toEqual([]);
  });
  it('is found by the checker', () => {
    for (const s of ['[CHECK] x', 'on [DATE]', '[N] rows', 'TODO fix', 'TBD']) expect(placeholderProblems(s, 'f.html'), s).toHaveLength(1);
    expect(placeholderProblems('Nothing to see', 'f.html')).toEqual([]);
  });
});

describe('the header marks Compare on every comparison page (gh-40a AC-2)', () => {
  it('matches /compare/*', () => {
    expect(isCurrent('/compare', '/compare')).toBe(true);
    expect(isCurrent('/compare/requestly', '/compare')).toBe(true);
    expect(isCurrent('/compare/mokku.html', '/compare')).toBe(true);
    expect(isCurrent('/comparex', '/compare')).toBe(false);
    expect(isCurrent('/compare/tweak', '/docs')).toBe(false);
    expect(isCurrent('/docs/limits', '/compare')).toBe(false);
  });
});
