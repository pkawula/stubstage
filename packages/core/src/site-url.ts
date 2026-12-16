// The page URL condition that keeps a mock to the site it was made on (#150). Pure; no extension APIs.

const HOST = /^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$/;

/**
 * `<scheme>://<host>*` (every port, any path) for a site, or undefined when none can be told. `site` is a URL, an origin, a match
 * pattern (`http://host/*`) or a bare host (`host`, then the scheme is `*`). Scheme and host come out lower case; port, path, query,
 * fragment and login are never kept (a HAR or recording may hold secrets there).
 */
export function sitePageUrl(site: string | undefined): string | undefined {
  if (!site) return undefined;
  const s = site.trim();
  const m = /^([a-z][a-z0-9+.-]*|\*):\/\/([^/?#]*)/i.exec(s);
  const scheme = m ? m[1]!.toLowerCase() : '*';
  let host = m ? m[2]! : s.split(/[/?#]/, 1)[0]!;
  host = host.slice(host.lastIndexOf('@') + 1);
  // Drops a port. An IPv6 literal (`[::1]`) is no host this accepts, so it gets no page URL (the mocks then reach every allowed site).
  host = host.replace(/:\d*$/, '').toLowerCase();
  if (scheme !== '*' && scheme !== 'http' && scheme !== 'https') return undefined;
  return HOST.test(host) ? `${scheme}://${host}*` : undefined;
}

/** The host of a site page URL (`http://127.0.0.1*` → `127.0.0.1`), for words. */
export const siteHost = (pageUrl: string | undefined): string | undefined => pageUrl?.slice(pageUrl.indexOf('://') + 3, -1);
