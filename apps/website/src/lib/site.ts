export const SITE = 'https://stubstage.com';
export const SOURCE_URL = 'https://github.com/pkawula/stubstage';

/** Header nav (AC-3). The Lab link is external; the others are pages of this site. */
export const NAV = [
  { label: 'Playground', href: '/playground' },
  { label: 'Docs', href: '/docs' },
  { label: 'Compare', href: '/compare' },
  { label: 'Lab', href: 'https://lab.stubstage.com' },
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
