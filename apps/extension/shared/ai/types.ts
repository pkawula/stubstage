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
export type AiProviderId = keyof typeof AI_ORIGINS;
export const AI_PROVIDERS = Object.keys(AI_ORIGINS) as AiProviderId[];
export const isAiProvider = (x: unknown): x is AiProviderId => typeof x === 'string' && Object.hasOwn(AI_ORIGINS, x);

/** The model preselected when the provider lists it (and used when the list cannot load and nothing was picked). */
export const SUGGESTED_MODELS: Record<AiProviderId, string> = {
  anthropic: 'claude-sonnet-5-5',
  openai: 'gpt-5-mini',
  openrouter: 'openai/gpt-5-mini',
};

/** The host permission pattern of a provider (an optional host grant, never a site: #30 AC-9). */
export const hostOf = (id: AiProviderId): string => `${AI_ORIGINS[id]}/*`;
export const AI_HOSTS: readonly string[] = AI_PROVIDERS.map(hostOf);
export const isAiHost = (pattern: string): boolean => AI_HOSTS.includes(pattern);
/** Chrome's granted origins without the AI provider grants: what counts as sites (scripts, network rules, popup, sites list). */
export const siteGrants = (origins: readonly string[]): string[] => origins.filter((o) => !isAiHost(o));

/** What went wrong, as a value. Never holds provider text or a key: the UI shows its own words for each kind. */
export interface AiError {
  kind: 'key' | 'credit' | 'limit' | 'offline' | 'model' | 'noKey' | 'locked' | 'noAccess' | 'output' | 'provider';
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
  /** The only origin this adapter calls. */
  origin: string;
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
  now?: () => number;
}
