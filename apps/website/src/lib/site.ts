export const SITE = 'https://stubstage.com';
export const LAB_URL = 'https://lab.stubstage.com';
/** Every "Read how" and "How the lab works" link goes here until the docs exist (#39). */
export const DOCS_URL = '/docs';
/** Counted redirect to the store listing (#41). */
export const INSTALL_URL = '/install';
export const OG_IMAGE = 'https://stubstage.com/og.png';
export const OG_IMAGE_ALT = 'Stubstage: decide what your API says next';
export const SOURCE_URL = 'https://github.com/pkawula/stubstage';

/** Header nav (AC-3). The Lab link is external; the others are pages of this site. */
export const NAV = [
  { label: 'Playground', href: '/playground' },
  { label: 'Docs', href: DOCS_URL },
  { label: 'Compare', href: '/compare' },
  { label: 'Lab', href: LAB_URL },
] as const;

/** Footer links (AC-3). No Donate link until a donation URL exists (D-6). */
export const FOOTER_LINKS = [
  { label: 'Privacy', href: '/privacy' },
  { label: 'Source code', href: SOURCE_URL },
] as const;

/** Canonical URL for a request path: no `.html`, no trailing slash except the home page. */
export function canonicalUrl(pathname: string): string {
  const path = pathname.replace(/\.html$/, '').replace(/\/index$/, '').replace(/\/+$/, '');
  return `${SITE}${path || '/'}`;
}

/** True when `href` is the page at `pathname` (build paths end in `.html`; the home page is `/`). */
export const isCurrent = (pathname: string, href: string): boolean => canonicalUrl(pathname) === canonicalUrl(href);
