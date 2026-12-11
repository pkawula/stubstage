// The counted "Add to Chrome" redirect (#41). Pure logic, no Cloudflare imports, so it can be unit-tested.
// It stores the time (added by Analytics Engine) and one label: the page or site the click came from. Nothing else:
// never the IP address, User-Agent, cookies, query string, geo fields or any other header.

/** The part of the Analytics Engine binding that we use. */
export interface InstallsBinding {
  writeDataPoint(point: { indexes: string[]; blobs: string[]; doubles: number[] }): void;
}

export interface InstallEnv {
  INSTALLS?: InstallsBinding;
  INSTALL_TARGET?: string;
}

/** Only this host is counted: previews (*.workers.dev), localhost and www are not. */
export const COUNTED_HOST = 'stubstage.com';
const STORE_HOST = 'chromewebstore.google.com';
const MAX_FROM = 100;

/** The redirect target when `INSTALL_TARGET` is `/` or an https Chrome Web Store listing, else `/` (no open redirect). */
export function safeTarget(value: string | undefined): string {
  if (value === '/') return '/';
  if (!value) return '/';
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && url.hostname === STORE_HOST && !url.username && !url.password && url.pathname.startsWith('/detail/')) return url.href;
  } catch {
    // not a URL: falls through to home
  }
  return '/';
}

/** Where the click came from: this site's path (no query or hash, 100 characters at most), another site's host only, else `direct`. */
export function fromOf(referer: string | null | undefined, ownHost: string = COUNTED_HOST): string {
  if (!referer) return 'direct';
  let url: URL;
  try {
    url = new URL(referer);
  } catch {
    return 'direct';
  }
  if (!url.hostname) return 'direct';
  if (url.hostname === ownHost) return url.pathname.slice(0, MAX_FROM);
  return url.hostname;
}

/** True for a browser prefetch or prerender, which is not a click. */
export function isPrefetch(headers: Headers): boolean {
  return /prefetch|prerender/i.test(`${headers.get('sec-purpose') ?? ''} ${headers.get('purpose') ?? ''}`);
}

function redirect(location: string): Response {
  return new Response(null, { status: 302, headers: { location, 'cache-control': 'no-store' } });
}

/** GET /install: count one click when it is a real one on stubstage.com, always redirect. */
export function handleInstall(request: Request, env: InstallEnv): Response {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, HEAD', 'cache-control': 'no-store' } });
  }
  const target = safeTarget(env.INSTALL_TARGET);
  const binding = env.INSTALLS;
  if (binding && request.method === 'GET' && new URL(request.url).hostname === COUNTED_HOST && !isPrefetch(request.headers)) {
    try {
      binding.writeDataPoint({ indexes: ['install'], blobs: [fromOf(request.headers.get('referer'))], doubles: [1] });
    } catch {
      // a failed count never breaks the click
    }
  }
  return redirect(target);
}
