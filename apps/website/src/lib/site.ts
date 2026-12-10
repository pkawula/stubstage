export const SITE = 'https://stubstage.com';
export const LAB_URL = 'https://lab.stubstage.com';
/** Every "Read how" link goes here: the docs start at Install. */
export const DOCS_URL = '/docs';
/** The comparison pages live under this path. */
export const COMPARE_URL = '/compare';
/** The how-to articles live under this path (gh-40b). Linked from the footer, not the header. */
export const ARTICLES_URL = '/articles';
/** "How the lab works" goes to the docs page about the lab. */
export const DOCS_LAB_URL = '/docs/test-lab';
/** Counted redirect to the store listing (#41). */
export const INSTALL_URL = '/install';
export const OG_IMAGE = 'https://stubstage.com/og.png';
export const OG_IMAGE_ALT = 'Stubstage: decide what your API says next';
export const SOURCE_URL = 'https://github.com/pkawula/stubstage';

/** Header nav (AC-3). The Lab link is external; the others are pages of this site. */
export const NAV = [
  { label: 'Playground', href: '/playground' },
  { label: 'Docs', href: DOCS_URL },
  { label: 'Compare', href: COMPARE_URL },
  { label: 'Lab', href: LAB_URL },
] as const;

/**
 * The repo is private until the first public release (D-15). While false the site makes no
 * open-source or licence claim and has no Source code link. Flip on release day, together with
 * the compare "Open source" cells and the README licence (see README "Release day").
 */
export const OPEN_SOURCE = false;

/** Footer links (AC-3; Articles: gh-40b D-3). No Donate link until a donation URL exists (D-6). */
export function footerLinks(openSource: boolean = OPEN_SOURCE): { label: string; href: string }[] {
  return [
    { label: 'Articles', href: ARTICLES_URL },
    { label: 'Privacy', href: '/privacy' },
    ...(openSource ? [{ label: 'Source code', href: SOURCE_URL }] : []),
  ];
}

/** The footer note, or null while the repo is private. */
export const footerNote = (openSource: boolean = OPEN_SOURCE): string | null =>
  openSource ? 'Open source under AGPL-3.0.' : null;

export const FOOTER_LINKS = footerLinks();

/** Canonical URL for a request path: no `.html`, no trailing slash except the home page. */
export function canonicalUrl(pathname: string): string {
  const path = pathname.replace(/\.html$/, '').replace(/\/index$/, '').replace(/\/+$/, '');
  return `${SITE}${path || '/'}`;
}

/** Sections whose pages all mark their nav link: every page under /docs counts as Docs, every page under /compare as Compare. */
const SECTIONS = [DOCS_URL, COMPARE_URL];

/** True when `href` is the page at `pathname` (build paths end in `.html`; the home page is `/`). */
export const isCurrent = (pathname: string, href: string): boolean =>
  canonicalUrl(pathname) === canonicalUrl(href) || (SECTIONS.includes(href) && canonicalUrl(pathname).startsWith(`${canonicalUrl(href)}/`));
