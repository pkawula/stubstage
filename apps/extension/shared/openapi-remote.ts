import { MAX_IMPORT_BYTES } from '@stubstage/core/format';
import type { OpenApiEndpoint } from '@stubstage/core/openapi';
import { text } from './text/text';

export const REMOTE_TIMEOUT_MS = 10_000;

export interface Fetched {
  texts: Record<string, string>;
  failed: { url: string; reason: string }[];
}

async function bodyOf(res: Response): Promise<string> {
  const declared = Number(res.headers.get('content-length'));
  if (declared > MAX_IMPORT_BYTES) throw new RangeError('big');
  if (!res.body) {
    const t = await res.text();
    if (t.length > MAX_IMPORT_BYTES) throw new RangeError('big');
    return t;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_IMPORT_BYTES) {
      void reader.cancel();
      throw new RangeError('big');
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.length;
  }
  return new TextDecoder().decode(all);
}

/** Plain CORS fetch of each web address once: no cookies, no permission request, a time limit and a size cap. Failures are listed, never thrown. */
export async function fetchRemote(urls: readonly string[], fetchFn: typeof fetch = fetch, timeoutMs = REMOTE_TIMEOUT_MS): Promise<Fetched> {
  const out: Fetched = { texts: {}, failed: [] };
  for (const url of urls) {
    if (!/^https?:\/\//i.test(url)) {
      out.failed.push({ url, reason: text.openapi.notWeb });
      continue;
    }
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeoutMs);
    try {
      const res = await fetchFn(url, { credentials: 'omit', signal: abort.signal });
      if (!res.ok) out.failed.push({ url, reason: text.openapi.httpFailed({ status: res.status }) });
      else out.texts[url] = await bodyOf(res);
    } catch (e) {
      out.failed.push({ url, reason: e instanceof RangeError ? text.openapi.tooBigRemote : abort.signal.aborted ? text.openapi.noAnswer : text.openapi.unreachable });
    } finally {
      clearTimeout(timer);
    }
  }
  return out;
}

export interface Group {
  tag: string | undefined;
  endpoints: OpenApiEndpoint[];
}

/** By first tag in order of appearance; untagged last. */
export function groupEndpoints(endpoints: readonly OpenApiEndpoint[]): Group[] {
  const tagged = new Map<string, OpenApiEndpoint[]>();
  const none: OpenApiEndpoint[] = [];
  for (const e of endpoints) {
    const t = e.tags[0];
    if (t === undefined) none.push(e);
    else tagged.set(t, [...(tagged.get(t) ?? []), e]);
  }
  const groups: Group[] = [...tagged].map(([tag, list]) => ({ tag, endpoints: list }));
  if (none.length) groups.push({ tag: undefined, endpoints: none });
  return groups;
}
