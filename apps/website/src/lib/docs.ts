import { canonicalUrl } from './site';

/** The docs menu in design order (Docs.dc.html). `slug` is the path after /docs; Install is /docs itself. */
export const DOCS_PAGES = [
  { label: 'Install', slug: '' },
  { label: 'Your first mock', slug: 'first-mock' },
  { label: 'Test lab', slug: 'test-lab' },
  { label: 'Sequences', slug: 'sequences' },
  { label: 'Streams', slug: 'streams' },
  { label: 'Match requests', slug: 'match-requests' },
  { label: 'Record and import', slug: 'record-and-import' },
  { label: 'API checks', slug: 'api-checks' },
  { label: 'AI scenarios', slug: 'ai-scenarios' },
  { label: 'Where keys are kept', slug: 'where-keys-are-kept' },
  { label: 'Playwright', slug: 'playwright' },
  { label: 'Cypress', slug: 'cypress' },
  { label: 'MCP server', slug: 'mcp' },
  { label: 'Limits', slug: 'limits' },
] as const;

export const docsHref = (slug: string): string => (slug ? `/docs/${slug}` : '/docs');

/** `<title>` of a docs page: "<Label>: Stubstage docs"; Install reads "Install Stubstage: docs". */
export const docsTitle = (label: string): string => (label === 'Install' ? 'Install Stubstage: docs' : `${label}: Stubstage docs`);

/** True when the nav link `href` is the page at `pathname` (build paths end in `.html`). */
export const isDocsCurrent = (pathname: string, href: string): boolean => canonicalUrl(pathname) === canonicalUrl(href);

/** The part of a JSON value at a path like `mocks[0].sequence`, or undefined when the path does not resolve. */
export function pick(value: unknown, path: string): unknown {
  const steps = [...path.matchAll(/([^.[\]]+)|\[(\d+)\]/g)].map((m) => (m[2] !== undefined ? Number(m[2]) : (m[1] as string)));
  let at: unknown = value;
  for (const step of steps) {
    if (typeof step === 'number') {
      if (!Array.isArray(at) || step >= at.length) return undefined;
      at = at[step];
    } else {
      if (typeof at !== 'object' || at === null || Array.isArray(at) || !Object.hasOwn(at, step)) return undefined;
      at = (at as Record<string, unknown>)[step];
    }
  }
  return at;
}

/** What an `<Example>` shows: the whole file text, or the part at `path` as 2-space JSON. Undefined when the path does not resolve. */
export function exampleText(fileText: string, path?: string): string | undefined {
  if (!path) return fileText.replace(/\n$/, '');
  const part = pick(JSON.parse(fileText), path);
  return part === undefined ? undefined : JSON.stringify(part, null, 2);
}

/** The shape of a lab case list (src/data/lab-cases.json). */
export interface LabCases {
  commit: string;
  cases: { path: string; title: string }[];
}

/** URL of a lab case by its `<section>/<id>`. */
export const labCaseUrl = (id: string): string => `https://lab.stubstage.com/cases/${id}/`;

/** The case at `<section>/<id>`, or undefined when the lab list has none. */
export const labCase = (list: LabCases, id: string) => list.cases.find((c) => c.path === `/cases/${id}/`);

/** Every string the extension shows, read from `en.json` (`shared/text/locales`). A value of a message (`{host}`, a plural) matches any text. */
export function uiPatterns(source: string): RegExp[] {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const strings = (tree: unknown): string[] => (typeof tree === 'string' ? [tree] : tree && typeof tree === 'object' ? Object.values(tree).flatMap(strings) : []);
  // a message that is one `select` shows one of its texts, so each of them counts
  const branches = (message: string): string[] => {
    const select = /^\{\w+, select, ([\s\S]*)\}$/.exec(message);
    if (!select) return [message];
    const texts: string[] = [];
    let depth = 0;
    let here = '';
    for (const c of select[1] ?? '') {
      if (c === '}' && --depth === 0) {
        texts.push(here);
        here = '';
      }
      if (depth > 0) here += c;
      if (c === '{') depth++;
    }
    return texts;
  };
  const out: RegExp[] = [];
  for (const message of strings(JSON.parse(source)).flatMap(branches)) {
    if (message.includes('{')) {
      // the text between the `{…}` parts of an ICU message; each part stands for any text
      const fixed: string[] = [];
      let depth = 0;
      let here = '';
      for (const c of message) {
        if (c === '{') {
          if (depth === 0) {
            fixed.push(here);
            here = '';
          }
          depth++;
        } else if (c === '}') depth--;
        else if (depth === 0) here += c;
      }
      fixed.push(here);
      if (fixed.join('').trim().length < 3) continue; // `{a}` or `{a}{b}` would match any text
      out.push(new RegExp(`^${fixed.map(esc).join('.+')}$`));
    } else out.push(new RegExp(`^${esc(message)}$`));
  }
  return out;
}
