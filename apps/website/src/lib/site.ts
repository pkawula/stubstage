import { DONATE_URL } from '@stubstage/core/donate-link';
import { requestLanguageUrl } from '@stubstage/core/issue-link';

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
/** The npm package, and the section of the Install page about it. */
export const NPM_URL = 'https://www.npmjs.com/package/stubstage';
export const DOCS_NPM_URL = `${DOCS_URL}#install-the-npm-package`;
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

/** Footer links (AC-3; Articles: gh-40b D-3). Source code: D-23. Donate: #48, always last. */
export const FOOTER_LINKS: { label: string; href: string; external?: boolean }[] = [
  { label: 'Articles', href: ARTICLES_URL },
  { label: 'Privacy', href: '/privacy' },
  { label: 'Source code', href: SOURCE_URL },
  // gh-58f: a prefilled GitHub issue, opened in a new tab (no extension context on the website).
  { label: 'Request a language', href: requestLanguageUrl(), external: true },
  { label: 'Donate', href: DONATE_URL, external: true },
];

/** The footer note. */
export const FOOTER_NOTE = 'Open source under AGPL-3.0.';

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
