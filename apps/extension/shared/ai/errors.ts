import type { AiError, NetProviderId, RemoteProviderId } from './types';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : undefined);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Seconds from now until `at` (ms), at least 1 (a time already past gives 1); undefined when `at` is not a finite number. */
const until = (at: number, now: number): number | undefined => (Number.isFinite(at) ? Math.max(1, Math.ceil((at - now) / 1000)) : undefined);

/** `retry-after`: seconds or an HTTP date. */
function retryAfter(v: string | null, now: number): number | undefined {
  if (!v) return undefined;
  if (/^\d+$/.test(v.trim())) return Math.max(1, Number(v.trim()));
  const at = Date.parse(v);
  return Number.isNaN(at) ? undefined : until(at, now);
}

/** OpenAI reset durations: "1s", "6m0s", "1h2m3s", "20ms", "0.5s". */
function duration(v: string): number | undefined {
  const parts = [...v.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)];
  if (!parts.length || parts.map((p) => p[0]).join('') !== v.trim()) return undefined;
  const ms = parts.reduce((t, [, n, u]) => t + Number(n) * (u === 'ms' ? 1 : u === 's' ? 1000 : u === 'm' ? 60_000 : 3_600_000), 0);
  return Math.max(1, Math.ceil(ms / 1000));
}

const max = (xs: (number | undefined)[]): number | undefined => {
  const ok = xs.filter((x): x is number => x !== undefined);
  return ok.length ? Math.max(...ok) : undefined;
};

/** Each provider's documented reset time, when there is no `retry-after`. The latest one wins (the limit that was hit lifts by then). */
function resetAfter(provider: RemoteProviderId, headers: Headers, body: Obj | undefined, now: number): number | undefined {
  if (provider === 'anthropic') return max(['requests', 'tokens', 'input-tokens', 'output-tokens'].map((k) => headers.get(`anthropic-ratelimit-${k}-reset`)).map((v) => (v ? until(Date.parse(v), now) : undefined)));
  if (provider === 'openai') return max(['requests', 'tokens'].map((k) => headers.get(`x-ratelimit-reset-${k}`)).map((v) => (v ? duration(v) : undefined)));
  const meta = obj(obj(obj(obj(body?.error)?.metadata)?.headers));
  const v = headers.get('x-ratelimit-reset') ?? str(meta?.['X-RateLimit-Reset'] ?? meta?.['x-ratelimit-reset']);
  return v && /^\d+$/.test(v) ? until(Number(v), now) : undefined;
}

/**
 * A provider's HTTP error as an AiError. The body is only looked at to tell credit and model errors apart; none of its text is kept.
 * 401/403 key; no credit (Anthropic 400 credit balance, OpenAI 429 insufficient_quota, 402) credit; other 429 limit; 404 or
 * OpenRouter's invalid model model; anything else provider.
 */
export function httpError(provider: NetProviderId, status: number, headers: Headers, body: unknown, now: number): AiError {
  const b = obj(body);
  const err = obj(b?.error);
  const message = str(err?.message);
  // Ollama has no key: 403 means it refused this origin (OLLAMA_ORIGINS), not a bad key.
  if (provider === 'ollama') return status === 403 ? { kind: 'noAccess', status } : status === 404 ? { kind: 'model', status } : { kind: 'provider', status };
  if (status === 401 || status === 403) return { kind: 'key', status };
  if (status === 402) return { kind: 'credit', status };
  if (provider === 'anthropic' && status === 400 && /credit balance/i.test(message)) return { kind: 'credit', status };
  if (provider === 'openai' && status === 429 && (err?.code === 'insufficient_quota' || err?.type === 'insufficient_quota')) return { kind: 'credit', status };
  if (status === 429) {
    const s = retryAfter(headers.get('retry-after'), now) ?? resetAfter(provider, headers, b, now);
    return s === undefined ? { kind: 'limit', status } : { kind: 'limit', status, retryAfterS: s };
  }
  if (status === 404) return { kind: 'model', status };
  if (provider === 'openrouter' && status === 400 && /not a valid model|no endpoints found/i.test(message)) return { kind: 'model', status };
  return { kind: 'provider', status };
}

/** Anthropic's error types (in streams) to the status the same error has over HTTP. */
const ANTHROPIC_STATUS: Record<string, number> = { invalid_request_error: 400, authentication_error: 401, permission_error: 403, not_found_error: 404, request_too_large: 413, rate_limit_error: 429, api_error: 500, overloaded_error: 529 };

/**
 * An error event in the middle of a stream: always `provider`, with a status when one can be told. OpenRouter's code may be a
 * string (e.g. `server_error`): then no status is given (AC-14 "with status" only where the provider sends one).
 */
export function streamError(provider: RemoteProviderId, error: unknown): AiError {
  const e = obj(error);
  const status = provider === 'anthropic' ? ANTHROPIC_STATUS[str(e?.type)] : typeof e?.code === 'number' ? e.code : undefined;
  return status === undefined ? { kind: 'provider' } : { kind: 'provider', status };
}
