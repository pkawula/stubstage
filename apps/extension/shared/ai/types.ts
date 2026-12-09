// The AI provider interface (#30), used by the worker. Pages never import the adapters; they reach them through the worker port (#30b).

/**
 * The one origin of each supported AI provider. Requests and keys go to these origins only (KEY-STORAGE rule 5). The manifest's
 * optional hosts, the "not a site" filters and #32 (Ollama) use this list.
 */
export const AI_ORIGINS = {
  anthropic: 'https://api.anthropic.com',
  openai: 'https://api.openai.com',
  openrouter: 'https://openrouter.ai',
} as const;
/** The providers that need a key and live on `AI_ORIGINS`. The manifest and the 30b filters use only these. */
export type RemoteProviderId = keyof typeof AI_ORIGINS;
/** The default Ollama address (#32). Deliberately not in `AI_ORIGINS`: the user may change the port (`ollamaAddress`), nothing else. */
export const OLLAMA_ORIGIN = 'http://localhost:11434';
const LOOPBACK = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):(\d{1,5})\/?$/i;
/**
 * The Ollama address as a normalized origin, or undefined when it is not allowed. Only this computer: `http`, `localhost`,
 * `127.0.0.1` or `[::1]`, a required port 1-65535, no path, query, fragment or credentials (KEY-STORAGE rule 5: AI data never
 * leaves this computer). Port 80 is left out (as `URL.origin` does).
 */
export function ollamaAddress(x: unknown): string | undefined {
  if (typeof x !== 'string') return undefined;
  const m = LOOPBACK.exec(x.trim());
  if (!m) return undefined;
  const port = Number(m[2]);
  if (port < 1 || port > 65535) return undefined;
  return `http://${m[1]!.toLowerCase()}${port === 80 ? '' : `:${port}`}`;
}
/** Providers that run on this computer and need no key: Ollama (HTTP) and Chrome's built-in model (no origin). */
export type LocalProviderId = 'ollama' | 'chrome';
/** Providers that make HTTP calls through `Call`. */
export type NetProviderId = RemoteProviderId | 'ollama';
export type AiProviderId = RemoteProviderId | LocalProviderId;
/** The remote providers (key + host grant). The local ones are `LOCAL_PROVIDERS`. */
export const AI_PROVIDERS = Object.keys(AI_ORIGINS) as RemoteProviderId[];
export const LOCAL_PROVIDERS: readonly LocalProviderId[] = ['ollama', 'chrome'];
export const isRemoteProvider = (x: unknown): x is RemoteProviderId => typeof x === 'string' && Object.hasOwn(AI_ORIGINS, x);
export const isLocalProvider = (x: unknown): x is LocalProviderId => x === 'ollama' || x === 'chrome';
export const isAiProvider = (x: unknown): x is AiProviderId => isRemoteProvider(x) || isLocalProvider(x);

/** The model preselected when the provider lists it (and used when the list cannot load and nothing was picked). */
export const SUGGESTED_MODELS: Record<AiProviderId, string> = {
  anthropic: 'claude-sonnet-5-5',
  openai: 'gpt-5-mini',
  openrouter: 'openai/gpt-5-mini',
  ollama: 'qwen3:30b-a3b',
  chrome: 'chrome-built-in',
};

/** The host permission pattern of a provider (an optional host grant, never a site: #30 AC-9). */
export const hostOf = (id: RemoteProviderId): string => `${AI_ORIGINS[id]}/*`;
export const AI_HOSTS: readonly string[] = AI_PROVIDERS.map(hostOf);
export const isAiHost = (pattern: string): boolean => AI_HOSTS.includes(pattern);
/** Chrome's granted origins without the AI provider grants: what counts as sites (scripts, network rules, popup, sites list). */
export const siteGrants = (origins: readonly string[]): string[] => origins.filter((o) => !isAiHost(o));

/** What went wrong, as a value. Never holds provider text or a key: the UI shows its own words for each kind. */
export interface AiError {
  kind: 'key' | 'credit' | 'limit' | 'offline' | 'model' | 'noKey' | 'locked' | 'noAccess' | 'output' | 'provider' | 'download' | 'addressInvalid';
  /** Seconds until a `limit` lifts, when the provider says. */
  retryAfterS?: number;
  /** The HTTP status, for errors that came with one. */
  status?: number;
}

export interface GenerateRequest {
  model: string;
  system: string;
  prompt: string;
  /** JSON schema of the answer: an object schema. */
  schema: Record<string, unknown>;
  /** A short name for the schema (`^[a-zA-Z0-9_-]{1,64}$`), used as the tool / json_schema name. */
  schemaName: string;
  /** Provenance seed (#34): passed on by adapters whose API takes one (Ollama); the others ignore it. Not a promise to replay. */
  seed?: number;
}

/** `progress` (characters of the answer so far) any number of times, then exactly one `result` or `error`, unless the caller cancels. */
export type AiEvent = { type: 'progress'; chars: number } | { type: 'result'; value: Record<string, unknown> } | { type: 'error'; error: AiError };

export interface AiModel {
  id: string;
  name: string;
}
/** The usable models, sorted by name; `preselected` is the suggested model when listed, else the first (none when empty). */
export type ModelList = { ok: true; models: AiModel[]; preselected?: string } | { ok: false; error: AiError };

export type AiResult = { ok: true } | { ok: false; error: AiError };

export interface AiAdapter {
  id: AiProviderId;
  /** The only origin this adapter calls; none for the Chrome built-in model. */
  origin?: string;
  /** Whether a key is needed: false for local providers, which ignore the `key` argument. */
  needsKey: boolean;
  suggestedModel: string;
  /**
   * All usable models (structured output). Never throws. When `signal` is aborted it resolves `{ ok: false, error: { kind: 'offline' } }`
   * (same for `checkKey`): the caller must drop results that arrive after it cancelled.
   */
  listModels(key: string, signal: AbortSignal): Promise<ModelList>;
  /** Streams one structured answer. Never throws. Aborting `signal` (or stopping the iteration) aborts the request; no event follows. */
  generate(req: GenerateRequest, key: string, signal: AbortSignal): AsyncIterable<AiEvent>;
  /** Checks a key without generating (OpenRouter only). */
  checkKey?(key: string, signal: AbortSignal): Promise<AiResult>;
}

/** What the adapters need from outside: `fetch` (fakes in tests) and a clock for rate limit reset times. */
export interface AiDeps {
  fetch: typeof fetch;
  /** Chrome's built-in `LanguageModel` (Prompt API), when the browser has it. */
  languageModel?: LanguageModelApi;
  now?: () => number;
  /** The stored Ollama address, read before every Ollama call and checked again (never trusted). Nothing stored: the default. */
  ollamaAddress?: () => Promise<unknown>;
}

/** The part of Chrome's Prompt API used here. */
export interface LanguageModelSession {
  promptStreaming(input: string, options?: { signal?: AbortSignal; responseConstraint?: Record<string, unknown> }): ReadableStream<string>;
  destroy(): void;
}
export interface LanguageModelApi {
  availability(options?: Record<string, unknown>): Promise<'unavailable' | 'downloadable' | 'downloading' | 'available'>;
  create(options?: { signal?: AbortSignal; monitor?: (m: EventTarget) => void; initialPrompts?: { role: 'system' | 'user' | 'assistant'; content: string }[]; expectedInputs?: unknown[]; expectedOutputs?: unknown[] }): Promise<LanguageModelSession>;
}
